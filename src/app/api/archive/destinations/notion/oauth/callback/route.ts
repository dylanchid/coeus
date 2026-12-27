import { after } from "next/server";
import { SupabaseArchiveSyncStore } from "@/lib/archive/archiveSyncStore.server";
import { logDelivery } from "@/lib/deliveryLog";
import { enqueueDestinationDelivery, newDestinationDeliveryRequest } from "@/lib/destinations/destinationQueue.server";
import { runDestinationWorkerTick } from "@/lib/destinations/destinationWorker.server";
import { e2eNotionFetchOrUndefined } from "@/lib/destinations/e2eNotionFetch.server";
import { handleNotionOAuthCallback } from "@/lib/destinations/notionOAuthApi";
import { SupabaseDestinationsStore } from "@/lib/destinations/destinationsStore.server";
import { SupabaseNotionOAuthStateStore } from "@/lib/destinations/notionOAuthStateStore.server";
import { instrument, requestCorrelationId } from "@/lib/serverLog";
import { authenticateArchiveRequest, createAdminSupabaseClient, requiredEnvironment } from "@/lib/supabase.server";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const correlationId = requestCorrelationId(request);
  const e2eFetcher = e2eNotionFetchOrUndefined();
  return instrument({ route: "notion_oauth.callback", operation: "handleNotionOAuthCallback", correlationId }, () =>
  handleNotionOAuthCallback(request, {
    stateSecret: requiredEnvironment("DESTINATION_OAUTH_STATE_SECRET"),
    clientId: requiredEnvironment("NOTION_OAUTH_CLIENT_ID"),
    clientSecret: requiredEnvironment("NOTION_OAUTH_CLIENT_SECRET"),
    redirectUri: requiredEnvironment("NOTION_OAUTH_REDIRECT_URI"),
    store: new SupabaseDestinationsStore(createAdminSupabaseClient(), requiredEnvironment("DESTINATION_TOKEN_ENCRYPTION_KEY")),
    authenticate: authenticateArchiveRequest,
    ...(e2eFetcher ? { fetcher: e2eFetcher } : {}),
    stateStore: new SupabaseNotionOAuthStateStore(createAdminSupabaseClient()),
    onConnected: async (ownerId) => {
      let enqueued = false;
      try {
        enqueued = await enqueueDestinationDelivery(newDestinationDeliveryRequest(ownerId, correlationId));
      } catch (error) {
        logDelivery("destination_delivery.queue.enqueue.error", {
          correlationId,
          ownerId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
      if (!enqueued) {
        after(async () => {
          const admin = createAdminSupabaseClient();
          const workerStore = new SupabaseDestinationsStore(admin, requiredEnvironment("DESTINATION_TOKEN_ENCRYPTION_KEY"));
          await runDestinationWorkerTick(new SupabaseArchiveSyncStore(admin), workerStore, {
            ownerId,
            correlationId,
            kind: "notion",
            fetcher: e2eFetcher,
          });
        });
      }
    },
  }));
}
