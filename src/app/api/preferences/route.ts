import { handlePreferencesGet, handlePreferencesPut } from "@/lib/prefsApi";
import { SupabasePreferencesSyncStore } from "@/lib/prefsSyncStore.server";
import { instrument, newCorrelationId, requestCorrelationId } from "@/lib/serverLog";
import { authenticateArchiveRequest, createAdminSupabaseClient } from "@/lib/supabase.server";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  return instrument(
    { route: "preferences", operation: "handlePreferencesGet", correlationId: newCorrelationId() },
    () =>
      handlePreferencesGet({
        authenticate: authenticateArchiveRequest,
        store: new SupabasePreferencesSyncStore(createAdminSupabaseClient()),
      })
  );
}

export async function PUT(request: Request): Promise<Response> {
  return instrument(
    { route: "preferences.sync", operation: "handlePreferencesPut", correlationId: requestCorrelationId(request) },
    () =>
      handlePreferencesPut(request, {
        authenticate: authenticateArchiveRequest,
        store: new SupabasePreferencesSyncStore(createAdminSupabaseClient()),
      })
  );
}
