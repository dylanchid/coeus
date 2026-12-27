import type { ArchiveItem } from "../archive/archiveTypes.ts";
import type { DestinationAdapter, DestinationPushResult } from "./destinationAdapter.ts";
import type { NotionConfig } from "./destinations.ts";
import { fetchWithRetry, type RetryOptions } from "../httpRetry.ts";

const NOTION_API = "https://api.notion.com/v1";
const NOTION_VERSION = "2022-06-28";
// Stable per-item key so a redelivered create finds the page the first attempt made.
const ITEM_ID_PROPERTY = "Coeus ID";

function notionHeaders(token: string): HeadersInit {
  return {
    Authorization: `Bearer ${token}`,
    "Notion-Version": NOTION_VERSION,
    "Content-Type": "application/json",
  };
}

function titleProperty(item: ArchiveItem) {
  return { Name: { title: [{ text: { content: item.title.slice(0, 2000) } }] } };
}

function paragraphPayload(item: ArchiveItem) {
  const text = [item.summary, item.note].filter(Boolean).join("\n\n") || item.url;
  return {
    rich_text: [{ type: "text" as const, text: { content: text.slice(0, 2000), link: { url: item.url } } }],
  };
}

function itemIdProperty(item: ArchiveItem) {
  return { [ITEM_ID_PROPERTY]: { rich_text: [{ text: { content: item.id } }] } };
}

function bodyBlocks(item: ArchiveItem) {
  return [{ object: "block" as const, type: "paragraph" as const, paragraph: paragraphPayload(item) }];
}

async function mappedFailure(response: Response): Promise<DestinationPushResult | null> {
  if (response.ok) return null;
  if (response.status === 401 || response.status === 403) {
    return { ok: false, httpStatus: response.status, authError: true, error: "Notion authentication failed" };
  }
  if (response.status === 429) {
    return { ok: false, httpStatus: 429, error: "Notion rate limit exceeded" };
  }
  let error = `Notion request failed with status ${response.status}`;
  try {
    const body = (await response.json()) as { message?: string };
    if (body.message) error = body.message;
  } catch {
    // Non-JSON error body; keep the generic message.
  }
  return { ok: false, httpStatus: response.status, error };
}

/**
 * Notion has no hard delete: pushDelete archives the page (archived: true)
 * rather than removing it, matching Notion's own trash semantics. A 401
 * here (expired/revoked OAuth token) must never be silently retried — the
 * caller flips the destination to auth_error, distinct from a transient
 * failed_retryable error.
 */
export class NotionAdapter implements DestinationAdapter {
  private readonly config: NotionConfig;
  private readonly token: string;
  private readonly fetcher: typeof fetch;
  private readonly retryOptions: RetryOptions;
  private idPropertyReady: Promise<DestinationPushResult | null> | null = null;
  private preloadedPages = new Map<string, string>();
  private indexLoaded = false;

  constructor(config: NotionConfig, token: string, fetcher: typeof fetch = fetch, retryOptions: RetryOptions = {}) {
    this.config = config;
    this.token = token;
    this.fetcher = fetcher;
    this.retryOptions = retryOptions;
  }

  private request(url: string, init: RequestInit): Promise<Response> {
    return fetchWithRetry(this.fetcher, url, init, this.retryOptions);
  }

  // PATCH /databases is a no-op when the property exists, so it is safe to repeat.
  // Cached per adapter so a batch pays for it at most once; failures are not cached.
  private ensureIdProperty(): Promise<DestinationPushResult | null> {
    if (!this.idPropertyReady) {
      const attempt = this.request(`${NOTION_API}/databases/${this.config.databaseId}`, {
        method: "PATCH",
        headers: notionHeaders(this.token),
        body: JSON.stringify({ properties: { [ITEM_ID_PROPERTY]: { rich_text: {} } } }),
      }).then(mappedFailure);
      this.idPropertyReady = attempt.then(
        (failure) => {
          if (failure) this.idPropertyReady = null;
          return failure;
        },
        (error: unknown) => {
          this.idPropertyReady = null;
          throw error;
        },
      );
    }
    return this.idPropertyReady;
  }

  // Notion answers a filter on a missing property with 400 validation_error.
  private async isMissingPropertyResponse(response: Response): Promise<boolean> {
    if (response.status !== 400) return false;
    try {
      const body = (await response.clone().json()) as { code?: string };
      return body.code === "validation_error";
    } catch {
      return false;
    }
  }

  private queryByItemId(itemId: string): Promise<Response> {
    return this.request(`${NOTION_API}/databases/${this.config.databaseId}/query`, {
      method: "POST",
      headers: notionHeaders(this.token),
      body: JSON.stringify({
        filter: { property: ITEM_ID_PROPERTY, rich_text: { equals: itemId } },
        page_size: 1,
      }),
    });
  }

  // The lookup is the common path, so it runs first; the property is only
  // added (once, then retried) when Notion says it does not exist yet.
  private async findPageByItemId(itemId: string): Promise<{ id: string } | null | DestinationPushResult> {
    let response = await this.queryByItemId(itemId);
    if (await this.isMissingPropertyResponse(response)) {
      const propertyFailure = await this.ensureIdProperty();
      if (propertyFailure) return propertyFailure;
      response = await this.queryByItemId(itemId);
    }
    const failure = await mappedFailure(response);
    if (failure) return failure;
    const body = (await response.json()) as { results?: { id: string }[] };
    return body.results?.[0] ?? null;
  }

  /**
   * Batch-index every existing `Coeus ID -> page_id` mapping in the target
   * Notion database once per tick so fresh connects avoid N per-item queries.
   */
  async preloadExistingPages(): Promise<DestinationPushResult | null> {
    if (this.indexLoaded) return null;
    const index = new Map<string, string>();
    let cursor: string | undefined;

    for (;;) {
      const payload: Record<string, unknown> = {
        filter: { property: ITEM_ID_PROPERTY, rich_text: { is_not_empty: true } },
        page_size: 100,
        ...(cursor ? { start_cursor: cursor } : {}),
      };
      let response = await this.request(`${NOTION_API}/databases/${this.config.databaseId}/query`, {
        method: "POST",
        headers: notionHeaders(this.token),
        body: JSON.stringify(payload),
      });
      if (await this.isMissingPropertyResponse(response)) {
        const propertyFailure = await this.ensureIdProperty();
        if (propertyFailure) return propertyFailure;
        response = await this.request(`${NOTION_API}/databases/${this.config.databaseId}/query`, {
          method: "POST",
          headers: notionHeaders(this.token),
          body: JSON.stringify(payload),
        });
      }
      const failure = await mappedFailure(response);
      if (failure) return failure;

      const body = (await response.json()) as {
        results?: { id: string; properties?: Record<string, { rich_text?: { plain_text?: string; text?: { content?: string } }[] }> }[];
        has_more?: boolean;
        next_cursor?: string | null;
      };
      for (const page of body.results ?? []) {
        const richText = page.properties?.[ITEM_ID_PROPERTY]?.rich_text;
        const itemId = richText?.map((part) => part.plain_text ?? part.text?.content ?? "").join("").trim();
        if (itemId) index.set(itemId, page.id);
      }
      if (!body.has_more || !body.next_cursor) break;
      cursor = body.next_cursor;
    }

    this.preloadedPages = index;
    this.indexLoaded = true;
    return null;
  }

  async pushUpsert(item: ArchiveItem, existingExternalRef: string | null): Promise<DestinationPushResult> {
    if (!existingExternalRef) {
      if (this.indexLoaded) {
        existingExternalRef = this.preloadedPages.get(item.id) ?? null;
      } else {
        const found = await this.findPageByItemId(item.id);
        if (found && "ok" in found) return found;
        if (found) {
          // A previous attempt created this page but never recorded its ref.
          existingExternalRef = found.id;
        }
      }
      if (!existingExternalRef) {
        const response = await this.request(`${NOTION_API}/pages`, {
          method: "POST",
          headers: notionHeaders(this.token),
          body: JSON.stringify({
            parent: { database_id: this.config.databaseId },
            properties: { ...titleProperty(item), ...itemIdProperty(item) },
            children: bodyBlocks(item),
          }),
        });
        const failure = await mappedFailure(response);
        if (failure) return failure;
        const body = (await response.json()) as { id: string };
        return { ok: true, externalRef: body.id, httpStatus: response.status };
      }
    }

    const response = await this.request(`${NOTION_API}/pages/${existingExternalRef}`, {
      method: "PATCH",
      headers: notionHeaders(this.token),
      body: JSON.stringify({ archived: false, properties: titleProperty(item) }),
    });
    const titleFailure = await mappedFailure(response);
    if (titleFailure) return titleFailure;

    // PATCH /pages updates properties only — children sent there are ignored.
    // Rewrite the first paragraph (the block we created) or append one.
    const bodyFailure = await this.replaceBody(existingExternalRef, item);
    if (bodyFailure) return bodyFailure;
    return { ok: true, externalRef: existingExternalRef, httpStatus: response.status };
  }

  private async replaceBody(pageId: string, item: ArchiveItem): Promise<DestinationPushResult | null> {
    const listed = await this.request(`${NOTION_API}/blocks/${pageId}/children?page_size=1`, {
      method: "GET",
      headers: notionHeaders(this.token),
    });
    const listFailure = await mappedFailure(listed);
    if (listFailure) return listFailure;
    const list = (await listed.json()) as { results?: { id: string; type: string }[] };
    const first = list.results?.[0];

    if (first?.type === "paragraph") {
      const updated = await this.request(`${NOTION_API}/blocks/${first.id}`, {
        method: "PATCH",
        headers: notionHeaders(this.token),
        body: JSON.stringify({ paragraph: paragraphPayload(item) }),
      });
      return mappedFailure(updated);
    }

    const appended = await this.request(`${NOTION_API}/blocks/${pageId}/children`, {
      method: "PATCH",
      headers: notionHeaders(this.token),
      body: JSON.stringify({ children: bodyBlocks(item) }),
    });
    return mappedFailure(appended);
  }

  async pushDelete(_itemId: string, existingExternalRef: string): Promise<DestinationPushResult> {
    const response = await this.request(`${NOTION_API}/pages/${existingExternalRef}`, {
      method: "PATCH",
      headers: notionHeaders(this.token),
      body: JSON.stringify({ archived: true }),
    });
    if (response.status === 404) {
      return { ok: true, httpStatus: 404 };
    }
    const failure = await mappedFailure(response);
    if (failure) return failure;
    return { ok: true, httpStatus: response.status };
  }
}
