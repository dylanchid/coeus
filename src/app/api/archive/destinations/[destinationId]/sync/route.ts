import { handleTriggerSync } from "@/lib/destinations/destinationsApi";
import { runDestinationWorkerTick } from "@/lib/destinations/destinationWorker.server";
import { SupabaseArchiveSyncStore } from "@/lib/archive/archiveSyncStore.server";
import { SupabaseDestinationsStore } from "@/lib/destinations/destinationsStore.server";
import { instrument, requestCorrelationId } from "@/lib/serverLog";
import { authenticateArchiveRequest, createAdminSupabaseClient, requiredEnvironment } from "@/lib/supabase.server";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * The browser journey uses a deterministic provider response so the manual
 * delivery path is exercised without sending a fixture archive to Notion.
 * E2E_TEST_LOGIN is only armed by the disposable Playwright server; the
 * production test-session route refuses to run.
 */
const e2eNotionDeliveryFetcher: typeof fetch = async (input) => {
  const url = String(input);
  // Create is preceded by an item-id lookup; the Coeus ID property is only added if the lookup reports it missing.
  if (/^https:\/\/api\.notion\.com\/v1\/databases\/[^/]+$/.test(url)) return Response.json({ id: "e2e-database" });
  if (/^https:\/\/api\.notion\.com\/v1\/databases\/[^/]+\/query$/.test(url)) return Response.json({ results: [] });
  if (url.startsWith("https://api.notion.com/v1/pages")) {
    return Response.json({ id: `e2e-page-${url.split("/").at(-1) ?? "new"}` });
  }
  return new Response(null, { status: 404 });
};

export async function POST(request: Request, context: { params: Promise<{ destinationId: string }> }): Promise<Response> {
  const { destinationId } = await context.params;
  const supabase = createAdminSupabaseClient();
  const store = new SupabaseDestinationsStore(supabase, requiredEnvironment("DESTINATION_TOKEN_ENCRYPTION_KEY"));
  const reader = new SupabaseArchiveSyncStore(supabase);
  return instrument(
    { route: "archive.destinations.sync", operation: "handleTriggerSync", correlationId: requestCorrelationId(request) },
    () =>
      handleTriggerSync(destinationId, {
        authenticate: authenticateArchiveRequest,
        triggerSync: async (ownerId, kind) => {
          // A manual "sync now" is user-initiated, so bypass the rate-limit window
          // (the lease still enforces one run at a time across instances).
          const tick = await runDestinationWorkerTick(reader, store, {
            ownerId,
            kind,
            minIntervalSeconds: 0,
            ...(process.env.E2E_TEST_LOGIN === "1" ? { fetcher: e2eNotionDeliveryFetcher } : {}),
          });
          return {
            correlationId: tick.correlationId,
            processed: tick.processed,
            skipped: tick.skipped,
            results: tick.results,
          };
        },
      }),
  );
}
