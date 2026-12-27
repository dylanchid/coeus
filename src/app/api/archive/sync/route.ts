import { after } from "next/server";
import { handleArchiveSync } from "@/lib/archive/archiveApi";
import { SupabaseArchiveSyncStore } from "@/lib/archive/archiveSyncStore.server";
import { logDelivery } from "@/lib/deliveryLog";
import { enqueueDestinationDelivery, newDestinationDeliveryRequest } from "@/lib/destinations/destinationQueue.server";
import { SupabaseDestinationsStore } from "@/lib/destinations/destinationsStore.server";
import { runDestinationWorkerTick } from "@/lib/destinations/destinationWorker.server";
import { instrument, requestCorrelationId } from "@/lib/serverLog";
import { authenticateArchiveRequest, createAdminSupabaseClient } from "@/lib/supabase.server";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function POST(request: Request): Promise<Response> {
  const supabase = createAdminSupabaseClient();
  const correlationId = requestCorrelationId(request);

  // Authenticate once, here, before after() is scheduled. The post-response
  // hook must never call cookies()/getClaims() again: a token refresh inside
  // after() emits Set-Cookie after the response is already flushed, so the
  // rotated Supabase refresh token is dropped and the client's session breaks
  // on its next call (F-27). Capture ownerId and hand the hook a closure.
  const ownerId = await authenticateArchiveRequest();

  const response = await instrument(
    { route: "archive.sync", operation: "handleArchiveSync", correlationId },
    () => handleArchiveSync(request, {
      authenticate: async () => ownerId,
      store: new SupabaseArchiveSyncStore(supabase),
    })
  );

  // Queue publication is deliberately before return (not inside after()), so
  // Vercel can durably accept the wake-up even if this function is reclaimed.
  // A failed publish never makes an already-committed archive sync fail; cron
  // remains the reconciliation path and the failure is observable.
  let enqueued = false;
  if (response.ok && ownerId) {
    try {
      enqueued = await enqueueDestinationDelivery(newDestinationDeliveryRequest(ownerId, correlationId));
    } catch (error) {
      logDelivery("destination_delivery.queue.enqueue.error", {
        correlationId,
        ownerId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  // Push to any connected destinations without delaying the sync response when the
  // durable queue did not already accept the delivery wake-up.
  // Vercel Hobby cron only runs the /destinations/worker route once a day,
  // so this is the fallback immediate trigger; that route is the catch-up.
  if (!enqueued) {
    after(async () => {
      try {
        const encryptionKey = process.env.DESTINATION_TOKEN_ENCRYPTION_KEY;
        if (!encryptionKey || !ownerId) return;
        const store = new SupabaseDestinationsStore(supabase, encryptionKey);
        // The lease's minimum-interval check collapses a burst of syncs into one
        // delivery run per window, so this hook is safe to fire on every sync.
        await runDestinationWorkerTick(new SupabaseArchiveSyncStore(supabase), store, { ownerId, correlationId });
      } catch (error) {
        // Delivery must never fail or delay the sync response; surface it in logs
        // with the correlation id instead of swallowing it silently.
        logDelivery("destination_delivery.after_hook.error", {
          correlationId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    });
  }

  return response;
}
