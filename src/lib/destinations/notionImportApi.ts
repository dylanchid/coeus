import { importNotionDatabase, NotionImportError, type NotionImportResult } from "./notionImport.server";
import type { NotionConfig } from "./destinations";
import type { WorkerDestination } from "./destinationsStore.server";

export interface NotionImportApiDependencies {
  authenticate(): Promise<string | null>;
  findNotionDestination(ownerId: string): Promise<WorkerDestination | null>;
  importDatabase?(input: {
    token: string;
    databaseId: string;
    maxPages?: number;
  }): Promise<NotionImportResult>;
}

const UUID_RE = /^[0-9a-f]{32}$|^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function jsonError(error: string, status: number): Response {
  return Response.json(
    { error },
    { status, headers: { "Cache-Control": "private, no-store, max-age=0" } }
  );
}

export async function handleNotionImport(
  request: Request,
  dependencies: NotionImportApiDependencies
): Promise<Response> {
  const ownerId = await dependencies.authenticate();
  if (!ownerId) return jsonError("Authentication required", 401);

  let requestedDbId = "";
  try {
    const text = await request.text();
    if (text.trim()) {
      const body = JSON.parse(text) as { databaseId?: unknown };
      if (typeof body.databaseId === "string") {
        requestedDbId = body.databaseId.trim();
      }
    }
  } catch {
    return jsonError("Request body must be valid JSON", 400);
  }

  if (requestedDbId && !UUID_RE.test(requestedDbId)) {
    return jsonError("databaseId must be a valid Notion database ID", 400);
  }

  const destination = await dependencies.findNotionDestination(ownerId);
  if (!destination) {
    return jsonError("Connect Notion in Archive destinations first.", 404);
  }

  const config = destination.config as NotionConfig;
  const databaseId = requestedDbId || config.databaseId;
  if (!databaseId) {
    return jsonError("No Notion database ID is configured.", 400);
  }

  const importer = dependencies.importDatabase ?? importNotionDatabase;
  try {
    const result = await importer({
      token: destination.secret,
      databaseId,
    });
    return Response.json(result, {
      headers: { "Cache-Control": "private, no-store, max-age=0" },
    });
  } catch (error) {
    if (error instanceof NotionImportError) {
      return jsonError(error.message, error.status);
    }
    return jsonError("Notion import failed.", 502);
  }
}
