import { handleNotionImport } from "@/lib/destinations/notionImportApi";
import { SupabaseDestinationsStore } from "@/lib/destinations/destinationsStore.server";
import { instrument, requestCorrelationId } from "@/lib/serverLog";
import { authenticateArchiveRequest, createAdminSupabaseClient, requiredEnvironment } from "@/lib/supabase.server";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  const store = new SupabaseDestinationsStore(
    createAdminSupabaseClient(),
    requiredEnvironment("DESTINATION_TOKEN_ENCRYPTION_KEY")
  );
  return instrument(
    { route: "archive.import.notion", operation: "handleNotionImport", correlationId: requestCorrelationId(request) },
    () =>
      handleNotionImport(request, {
        authenticate: authenticateArchiveRequest,
        findNotionDestination: async (ownerId) => {
          const active = await store.activeDestinations(ownerId);
          return active.find((dest) => dest.kind === "notion") ?? null;
        },
      })
  );
}
