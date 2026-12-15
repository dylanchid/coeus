import { parsePreferencesPutRequest } from "./prefsSync";
import type { PreferencesSyncStore } from "./prefsSyncStore.server";

const MAX_PREFS_BODY_BYTES = 128 * 1024;

export interface PreferencesApiDependencies {
  authenticate(): Promise<string | null>;
  store: PreferencesSyncStore;
}

function responseHeaders(revision?: number): HeadersInit {
  return {
    "Cache-Control": "private, no-store, max-age=0",
    ...(revision === undefined ? {} : { ETag: `"prefs-revision-${revision}"` }),
  };
}

function errorResponse(error: string, status: number, details?: Record<string, unknown>): Response {
  return Response.json(
    { error, ...(details ?? {}) },
    { status, headers: responseHeaders() }
  );
}

export async function handlePreferencesGet(
  dependencies: PreferencesApiDependencies
): Promise<Response> {
  const ownerId = await dependencies.authenticate();
  if (!ownerId) return errorResponse("Authentication required", 401);
  try {
    const state = await dependencies.store.get(ownerId);
    return Response.json(state, { headers: responseHeaders(state.revision) });
  } catch {
    return errorResponse("Preferences storage is unavailable", 503);
  }
}

export async function handlePreferencesPut(
  request: Request,
  dependencies: PreferencesApiDependencies
): Promise<Response> {
  const ownerId = await dependencies.authenticate();
  if (!ownerId) return errorResponse("Authentication required", 401);

  const declaredLength = Number(request.headers.get("content-length") ?? 0);
  if (declaredLength > MAX_PREFS_BODY_BYTES) {
    return errorResponse("Preferences payload is too large", 413);
  }

  let raw: unknown;
  try {
    const text = await request.text();
    if (new TextEncoder().encode(text).byteLength > MAX_PREFS_BODY_BYTES) {
      return errorResponse("Preferences payload is too large", 413);
    }
    raw = JSON.parse(text);
  } catch {
    return errorResponse("Request body must be valid JSON", 400);
  }

  const parsed = parsePreferencesPutRequest(raw);
  if (!parsed.ok) return errorResponse(parsed.error, 400);

  try {
    const result = await dependencies.store.commit(
      ownerId,
      parsed.value.baseRevision,
      parsed.value.prefs
    );
    if (!result.committed) {
      return Response.json(
        {
          error: "Preferences changed on another device",
          revision: result.revision,
          prefs: result.prefs,
          updatedAt: result.updatedAt,
        },
        { status: 409, headers: responseHeaders(result.revision) }
      );
    }
    return Response.json(
      {
        revision: result.revision,
        prefs: result.prefs,
        updatedAt: result.updatedAt,
      },
      { headers: responseHeaders(result.revision) }
    );
  } catch {
    return errorResponse("Preferences synchronization failed", 503);
  }
}
