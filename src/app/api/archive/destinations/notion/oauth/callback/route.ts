import { after } from "next/server";
import { SupabaseArchiveSyncStore } from "@/lib/archive/archiveSyncStore.server";
import { logDelivery } from "@/lib/deliveryLog";
import { enqueueDestinationDelivery, newDestinationDeliveryRequest } from "@/lib/destinations/destinationQueue.server";
import { runDestinationWorkerTick } from "@/lib/destinations/destinationWorker.server";
import { handleNotionOAuthCallback } from "@/lib/destinations/notionOAuthApi";
import { SupabaseDestinationsStore } from "@/lib/destinations/destinationsStore.server";
import { SupabaseNotionOAuthStateStore } from "@/lib/destinations/notionOAuthStateStore.server";
import { instrument, requestCorrelationId } from "@/lib/serverLog";
import { authenticateArchiveRequest, createAdminSupabaseClient, requiredEnvironment } from "@/lib/supabase.server";

export const dynamic = "force-dynamic";

/** Deterministic provider boundary for the disposable Playwright environment.
 * This is unreachable in production: the test-session gate itself rejects
 * production deployments, and no real Notion credential is ever used. */
const e2eNotionFetcher: typeof fetch = async (input) => {
  const url = String(input);
  if (url.endsWith("/oauth/token")) {
    return Response.json({ access_token: "e2e-notion-token", workspace_name: "E2E Workspace" });
  }
  if (url.endsWith("/search")) return Response.json({ results: [{ id: "e2e-notion-database" }] });
  return new Response(null, { status: 404 });
};

export async function GET(request: Request): Promise<Response> {
  const correlationId = requestCorrelationId(request);
  return instrument({ route: "notion_oauth.callback", operation: "handleNotionOAuthCallback", correlationId }, () =>
  handleNotionOAuthCallback(request, {
    stateSecret: requiredEnvironment("DESTINATION_OAUTH_STATE_SECRET"),
    clientId: requiredEnvironment("NOTION_OAUTH_CLIENT_ID"),
    clientSecret: requiredEnvironment("NOTION_OAUTH_CLIENT_SECRET"),
    redirectUri: requiredEnvironment("NOTION_OAUTH_REDIRECT_URI"),
    store: new SupabaseDestinationsStore(createAdminSupabaseClient(), requiredEnvironment("DESTINATION_TOKEN_ENCRYPTION_KEY")),
    authenticate: authenticateArchiveRequest,
    ...(process.env.E2E_TEST_LOGIN === "1" ? { fetcher: e2eNotionFetcher } : {}),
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
          await runDestinationWorkerTick(new SupabaseArchiveSyncStore(admin), workerStore, { ownerId, correlationId, kind: "notion" });
        });
      }
    },
  }));
}
