import type { ResolvedPasteLink } from "../archive/pasteLinks";

const NOTION_API = "https://api.notion.com/v1";
const NOTION_VERSION = "2022-06-28";

type NotionRichText = { plain_text?: string };
type NotionProperty = {
  type?: string;
  title?: NotionRichText[];
  rich_text?: NotionRichText[];
  url?: string | null;
  select?: { name?: string } | null;
};

interface NotionPage {
  id: string;
  properties?: Record<string, NotionProperty>;
}

interface NotionQueryResponse {
  results?: NotionPage[];
  has_more?: boolean;
  next_cursor?: string | null;
}

export interface NotionImportResult {
  links: ResolvedPasteLink[];
  skipped: number;
  databaseId: string;
}

export class NotionImportError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "NotionImportError";
    this.status = status;
  }
}

function richTextToString(items: NotionRichText[] | undefined): string {
  if (!Array.isArray(items)) return "";
  return items.map((t) => t.plain_text ?? "").join("").trim();
}

function isHttpUrl(candidate: string): boolean {
  try {
    const parsed = new URL(candidate);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "") || "Notion";
  } catch {
    return "Notion";
  }
}

function extractUrlFromProperties(properties: Record<string, NotionProperty>): string | null {
  for (const prop of Object.values(properties)) {
    if (prop.type === "url" && typeof prop.url === "string" && isHttpUrl(prop.url)) {
      return prop.url;
    }
  }
  for (const prop of Object.values(properties)) {
    if (prop.type === "rich_text") {
      const text = richTextToString(prop.rich_text);
      const match = text.match(/https?:\/\/[^\s)>\]]+/i);
      if (match && isHttpUrl(match[0])) return match[0];
    }
  }
  return null;
}

function namedTextProperty(
  properties: Record<string, NotionProperty>,
  names: string[]
): string {
  const wanted = new Set(names.map((n) => n.toLowerCase()));
  for (const [key, prop] of Object.entries(properties)) {
    if (!wanted.has(key.toLowerCase())) continue;
    if (prop.type === "rich_text") return richTextToString(prop.rich_text);
    if (prop.type === "select" && prop.select?.name) return prop.select.name.trim();
  }
  return "";
}

export function notionPageToLink(page: NotionPage): ResolvedPasteLink | null {
  const properties = page.properties ?? {};
  const url = extractUrlFromProperties(properties);
  if (!url) return null;

  let title = "";
  for (const prop of Object.values(properties)) {
    if (prop.type === "title") {
      title = richTextToString(prop.title);
      if (title) break;
    }
  }

  const sourceName =
    namedTextProperty(properties, ["source", "publication", "site"]) ||
    hostnameOf(url);
  const author = namedTextProperty(properties, ["author", "by"]);
  const excerpt = namedTextProperty(properties, ["summary", "excerpt", "notes", "description"]);

  return {
    url,
    title: (title || url).slice(0, 300),
    sourceName: sourceName.slice(0, 120),
    author: author.slice(0, 120),
    excerpt: excerpt.slice(0, 280),
    ok: true,
  };
}

export async function importNotionDatabase({
  token,
  databaseId,
  maxPages = 100,
  fetcher = fetch,
}: {
  token: string;
  databaseId: string;
  maxPages?: number;
  fetcher?: typeof fetch;
}): Promise<NotionImportResult> {
  const links: ResolvedPasteLink[] = [];
  const seenUrls = new Set<string>();
  let skipped = 0;
  let cursor: string | undefined;

  while (links.length < maxPages) {
    const response = await fetcher(`${NOTION_API}/databases/${encodeURIComponent(databaseId)}/query`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Notion-Version": NOTION_VERSION,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        page_size: Math.min(100, maxPages - links.length),
        ...(cursor ? { start_cursor: cursor } : {}),
      }),
    });

    if (response.status === 401 || response.status === 403) {
      throw new NotionImportError(
        "Notion authentication failed. Reconnect Notion and try again.",
        401
      );
    }
    if (response.status === 404) {
      throw new NotionImportError(
        "Notion database not found or not shared with this integration.",
        404
      );
    }
    if (response.status === 429) {
      throw new NotionImportError("Notion rate limit reached. Try again shortly.", 429);
    }
    if (!response.ok) {
      throw new NotionImportError(`Notion query failed (${response.status}).`, 502);
    }

    const body = (await response.json()) as NotionQueryResponse;
    for (const page of body.results ?? []) {
      const link = notionPageToLink(page);
      if (!link) {
        skipped += 1;
        continue;
      }
      const key = link.url.toLowerCase();
      if (seenUrls.has(key)) continue;
      seenUrls.add(key);
      links.push(link);
      if (links.length >= maxPages) break;
    }

    if (!body.has_more || !body.next_cursor) break;
    cursor = body.next_cursor;
  }

  return { links, skipped, databaseId };
}
