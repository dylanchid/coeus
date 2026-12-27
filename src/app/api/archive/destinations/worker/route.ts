import { timingSafeEqual } from "node:crypto";
import { ARCHIVE_BUDGET } from "@/lib/archive/archiveBudget";
import { SupabaseArchiveSyncStore } from "@/lib/archive/archiveSyncStore.server";
import {
  destinationQueueEnabled,
  enqueueDestinationDelivery,
  newDestinationDeliveryRequest,
} from "@/lib/destinations/destinationQueue.server";
import { runDestinationWorkerTick } from "@/lib/destinations/destinationWorker.server";
import { SupabaseDestinationsStore } from "@/lib/destinations/destinationsStore.server";
import { instrument, requestCorrelationId } from "@/lib/serverLog";
import { createAdminSupabaseClient, requiredEnvironment } from "@/lib/supabase.server";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

function isAuthorized(request: Request, secret: string): boolean {
  const provided = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  const expected = Buffer.from(secret);
  const actual = Buffer.from(provided);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

/**
 * Cron fallback for the fire-and-forget delivery kicked off after every archive sync
 * (Vercel Hobby cron is once/day). Must read CRON_SECRET specifically: Vercel only
 * attaches the `Authorization: Bearer $CRON_SECRET` header for a variable with that
 * exact name (see vercel.json's crons entry for this route).
 */
export async function GET(request: Request): Promise<Response> {
  if (!isAuthorized(request, requiredEnvironment("CRON_SECRET"))) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  const correlationId = requestCorrelationId(request);
  return instrument(
    { route: "archive.destinations.worker", operation: "cronTick", correlationId },
    () => runWorkerTick(correlationId),
  );
}

async function runHygieneSweeps(supabase: ReturnType<typeof createAdminSupabaseClient>) {
  const [orphanRes, retentionRes, operationalRes] = await Promise.all([
    supabase.rpc("sweep_conversation_orphans").single(),
    supabase.rpc("prune_all_archive_revisions", {
      p_keep_count: ARCHIVE_BUDGET.retention.keepRevisions,
      p_keep_days: ARCHIVE_BUDGET.retention.keepDays,
    }),
    supabase.rpc("prune_stale_operational_rows"),
  ]);

  const prunedRevisions = Array.isArray(retentionRes.data)
    ? (retentionRes.data as { deleted: number }[]).reduce((total, row) => total + (row.deleted ?? 0), 0)
    : 0;

  return {
    orphanSweep: orphanRes.error ? { error: orphanRes.error.message } : orphanRes.data,
    retention: retentionRes.error ? { error: retentionRes.error.message } : { prunedRevisions },
    operationalPrune: operationalRes.error ? { error: operationalRes.error.message } : operationalRes.data,
  };
}

async function runDeliveryDispatch(
  supabase: ReturnType<typeof createAdminSupabaseClient>,
  store: SupabaseDestinationsStore,
  correlationId: string
) {
  if (destinationQueueEnabled()) {
    const targets = await store.activeDestinations();
    const ownerIds = [...new Set(targets.map((target) => target.ownerId))];
    let enqueued = 0;
    const failures: { ownerId: string; kind: string; error: string }[] = [];
    for (const ownerId of ownerIds) {
      try {
        if (await enqueueDestinationDelivery(newDestinationDeliveryRequest(ownerId, correlationId))) {
          enqueued += 1;
        }
      } catch (error) {
        failures.push({
          ownerId,
          kind: "*",
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return { correlationId, mode: "queue_fanout", enqueued, processed: 0, skipped: 0, failures, results: [] };
  }

  return runDestinationWorkerTick(new SupabaseArchiveSyncStore(supabase), store, {
    correlationId,
    concurrency: 4,
  });
}

async function runWorkerTick(correlationId: string): Promise<Response> {
  const supabase = createAdminSupabaseClient();
  const store = new SupabaseDestinationsStore(supabase, requiredEnvironment("DESTINATION_TOKEN_ENCRYPTION_KEY"));

  // Run DB hygiene sweeps independently of destination delivery so a long Notion
  // run cannot starve orphan/retention/TTL cleanup.
  const [deliveryResult, hygiene] = await Promise.all([
    runDeliveryDispatch(supabase, store, correlationId),
    runHygieneSweeps(supabase),
  ]);

  return Response.json({
    ...deliveryResult,
    ...hygiene,
  });
}
