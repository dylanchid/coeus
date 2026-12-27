import "server-only";

import Parser from "rss-parser";
import {
  enrichHnEngagement,
  extractEngagementFromRssItem,
} from "../conversations/engagement.server";
import {
  collectionFeedUrls,
  collectionSourceColumnName,
  collectionSourceId,
  isCollectionSourceId,
  parseCollectionSourceId,
} from "./collectionSource.ts";
import type { CollectionPublication, CollectionPublicationItem } from "../publications/collectionPublication";
import { SupabaseCollectionPublicationStore } from "../publications/collectionPublicationStore.server";
import { SupabaseProfileStore } from "../profiles/profileStore.server";
import { createAdminSupabaseClient } from "../supabase.server";
import { sourceByIdMap } from "./sources";
import type { Article, Engagement, SourceDef, SourceFeed } from "../types";
import { fetchFeedText } from "../safeFeedFetch.server";
import {
  decodeHtmlEntities,
  extractSummary,
  stripHtmlFast,
  vetCachedSummary,
} from "./summary";
import { BoundedCache, feedCacheKey } from "./feedCache";
import { SupabaseFeedCacheStore, type SharedFeedCacheStore } from "./feedCacheStore.server";

let sharedCacheStore: SharedFeedCacheStore | null | undefined;

function getSharedFeedCacheStore(): SharedFeedCacheStore | null {
  if (sharedCacheStore !== undefined) return sharedCacheStore;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY ?? process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    sharedCacheStore = null;
    return null;
  }
  try {
    sharedCacheStore = new SupabaseFeedCacheStore(createAdminSupabaseClient());
  } catch {
    sharedCacheStore = null;
  }
  return sharedCacheStore;
}

const parser = new Parser({
  timeout: 6_000,
  headers: {
    "User-Agent": "coeus/1.0 (+local news reader)",
    Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml, */*",
  },
  customFields: {
    item: ["description", "media:description", "comments"],
  },
});

/** Keep up to this many items per feed in cache (slice later by limit/hours). */
const CACHE_MAX_ITEMS = 50;
/** Fresh cache: serve without network. */
const CACHE_FRESH_MS = 3 * 60 * 1000;
/** Short fresh window for collection:* feeds so updates appear quickly while collapsing bursts. */
const COLLECTION_CACHE_FRESH_MS = 60 * 1000;
/** Short negative-cache window for transient empty feed errors. */
const CACHE_ERROR_FRESH_MS = 30 * 1000;
/** Stale-but-usable: serve immediately, revalidate in background. */
const CACHE_STALE_MS = 20 * 60 * 1000;
/** Bound process memory even if clients submit endlessly distinct custom URLs. */
const CACHE_MAX_FEEDS = 250;
const FETCH_CONCURRENCY = 8;
/** Bump when summary quality / engagement fields change so process cache isn't sticky garbage. */
const SUMMARY_QUALITY_VERSION = 5;

type CachedArticle = {
  id: string;
  sourceId: string;
  title: string;
  url: string;
  summary: string;
  author: string;
  publishedAt: string | null;
  engagement?: Engagement;
};

function itemAuthor(item: Parser.Item): string {
  const ext = item as Parser.Item & {
    author?: string;
    creator?: string;
    "dc:creator"?: string;
  };
  const raw = ext.creator || ext.author || ext["dc:creator"] || "";
  if (!raw) return "";
  // Strip emails in "Name <email>" or bare emails
  const cleaned = stripHtmlFast(String(raw))
    .replace(/<[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned || (cleaned.includes("@") && cleaned.split(/\s+/).length === 1)) {
    return cleaned.includes("@") ? "" : cleaned;
  }
  return cleaned.replace(/\s*<[^>]+>\s*/g, "").trim();
}

type CacheEntry = {
  fetchedAt: number;
  articles: CachedArticle[];
  error?: string;
  summaryQuality?: number;
  displayName?: string;
  homeUrl?: string;
  curatorHandle?: string;
  collectionKind?: "collection";
  collectionUpdatedAt?: number;
};

export type CollectionFeedReader = {
  loadBySlug(slug: string): Promise<CollectionPublication | null>;
  curatorHandle(ownerId: string): Promise<string | null>;
};

let collectionFeedReader: CollectionFeedReader | null = null;
let cachedDefaultCollectionReader: CollectionFeedReader | null = null;

export function setCollectionFeedReader(reader: CollectionFeedReader | null): void {
  collectionFeedReader = reader;
}

function defaultCollectionFeedReader(): CollectionFeedReader {
  const supabase = createAdminSupabaseClient();
  const publications = new SupabaseCollectionPublicationStore(supabase);
  const profiles = new SupabaseProfileStore(supabase);
  return {
    loadBySlug: (slug) => publications.getBySlug(slug),
    curatorHandle: async (ownerId) => (await profiles.get(ownerId))?.handle ?? null,
  };
}

function getCollectionFeedReader(): CollectionFeedReader {
  if (collectionFeedReader) return collectionFeedReader;
  cachedDefaultCollectionReader ??= defaultCollectionFeedReader();
  return cachedDefaultCollectionReader;
}

function collectionItemSummary(item: CollectionPublicationItem): string {
  return (item.curatorComment || item.excerpt || "").trim();
}

async function networkFetchCollection(slug: string, sourceId: string): Promise<CacheEntry> {
  const reader = getCollectionFeedReader();
  try {
    const publication = await reader.loadBySlug(slug);
    if (!publication) {
      return {
        fetchedAt: Date.now(),
        articles: [],
        error: "Open it on Coeus to read it",
        summaryQuality: SUMMARY_QUALITY_VERSION,
      };
    }
    if (publication.visibility !== "public" && publication.visibility !== "unlisted") {
      return {
        fetchedAt: Date.now(),
        articles: [],
        error: "This collection is no longer published",
        summaryQuality: SUMMARY_QUALITY_VERSION,
      };
    }
    const curatorHandle = await reader.curatorHandle(publication.ownerId);
    const articles: CachedArticle[] = publication.items.map((item) => ({
      id: `${sourceId}:${item.url}`,
      sourceId,
      title: item.title,
      url: item.url,
      summary: collectionItemSummary(item),
      author: item.author || item.sourceName || "",
      publishedAt: publication.updatedAt,
    }));

    const parsedUpdatedAt = Date.parse(publication.updatedAt);
    return {
      fetchedAt: Date.now(),
      articles,
      summaryQuality: SUMMARY_QUALITY_VERSION,
      displayName: collectionSourceColumnName(publication.name, curatorHandle ?? undefined),
      homeUrl: `/c/${publication.slug}`,
      curatorHandle: curatorHandle ?? undefined,
      collectionKind: "collection",
      ...(Number.isFinite(parsedUpdatedAt) ? { collectionUpdatedAt: parsedUpdatedAt } : {}),
    };
  } catch {
    return {
      fetchedAt: Date.now(),
      articles: [],
      error: "This collection is no longer published",
      summaryQuality: SUMMARY_QUALITY_VERSION,
    };
  }
}

/** Process-local feed cache (survives across requests in Node). */
const feedCache = new BoundedCache<string, CacheEntry>(CACHE_MAX_FEEDS);
/** In-flight de-dupe so concurrent requests share one network fetch. */
const inflight = new BoundedCache<string, Promise<CacheEntry>>(CACHE_MAX_FEEDS);

const collectionInvalidatedAt = new Map<string, number>();

/** Drop a published collection feed from the L1 cache after publish/unpublish. */
export function invalidateCollectionFeedCache(slug: string): void {
  const id = collectionSourceId(slug);
  const { feedUrl } = collectionFeedUrls(slug);
  const key = feedCacheKey({ id, feedUrl });
  feedCache.delete(key);
  inflight.delete(key);
  collectionInvalidatedAt.set(slug, Date.now());
}

function ageLabel(iso: string | null): string {
  if (!iso) return "";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const mins = Math.max(0, Math.floor((Date.now() - t) / 60_000));
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 48) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

function itemDate(item: Parser.Item): Date | null {
  const raw = item.isoDate || item.pubDate;
  if (!raw) return null;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d;
}

function itemSummary(item: Parser.Item, title: string): string {
  const ext = item as Parser.Item & {
    description?: string;
    "media:description"?: string;
  };
  return extractSummary(
    {
      contentSnippet: item.contentSnippet,
      summary: item.summary,
      content: typeof item.content === "string" ? item.content : undefined,
      description:
        ext.description ||
        (typeof ext["media:description"] === "string"
          ? ext["media:description"]
          : undefined),
    },
    title
  );
}

function humanizeFeedError(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  if (/timed?\s*out|timeout|abort/i.test(message)) {
    return "the publisher took too long to respond";
  }
  if (/ENOTFOUND|getaddrinfo|name resolution/i.test(message)) {
    return "the publisher’s server could not be found";
  }
  if (/ECONNREFUSED|ECONNRESET|socket hang up/i.test(message)) {
    return "the publisher closed the connection";
  }
  const status = message.match(/status(?: code)?\s*(\d{3})/i)?.[1];
  if (status) {
    if (status === "404") return "the publisher no longer provides this feed";
    if (status === "403") return "the publisher blocked the feed request";
    if (status.startsWith("5")) return "the publisher’s server is unavailable";
    return `the publisher returned HTTP ${status}`;
  }
  if (/XML|RSS|Atom|parse|unexpected/i.test(message)) {
    return "the publisher returned an unreadable feed";
  }
  return "the publisher’s feed is temporarily unavailable";
}

async function networkFetch(sourceId: string, sourceById: Map<string, SourceDef>): Promise<CacheEntry> {
  const def = sourceById.get(sourceId);
  if (!def) {
    return {
      fetchedAt: Date.now(),
      articles: [],
      error: "Unknown source",
      summaryQuality: SUMMARY_QUALITY_VERSION,
    };
  }

  try {
    const feed = await parser.parseString(await fetchFeedText(def.feedUrl));
    const articles: CachedArticle[] = [];

    for (const item of feed.items) {
      const published = itemDate(item);
      const title = decodeHtmlEntities(stripHtmlFast(item.title || "")).trim();
      const url = (item.link || "").trim();
      if (!title || !url) continue;

      const engagement = extractEngagementFromRssItem(item, def.id);

      articles.push({
        id: `${def.id}:${url}`,
        sourceId: def.id,
        title,
        url,
        summary: itemSummary(item, title),
        author: itemAuthor(item),
        publishedAt: published ? published.toISOString() : null,
        ...(engagement ? { engagement } : {}),
      });

      if (articles.length >= CACHE_MAX_ITEMS) break;
    }

    // Fresher HN points/comments via Firebase API (cached 8m); keep RSS on failure
    if (def.id === "hn") {
      try {
        await enrichHnEngagement(articles, { concurrency: 8 });
      } catch {
        // RSS snapshot already attached
      }
    }

    return {
      fetchedAt: Date.now(),
      articles,
      summaryQuality: SUMMARY_QUALITY_VERSION,
    };
  } catch (err) {
    return {
      fetchedAt: Date.now(),
      articles: [],
      error: humanizeFeedError(err),
      summaryQuality: SUMMARY_QUALITY_VERSION,
    };
  }
}

type BackgroundScheduler = (task: () => Promise<void>) => void;

function persistToSharedCache(
  cacheKey: string,
  entry: CacheEntry,
  scheduleBackground?: BackgroundScheduler,
): void {
  if (entry.error && !entry.articles.length) return;
  const shared = getSharedFeedCacheStore();
  if (!shared) return;
  const write = () => shared.write(cacheKey, entry, entry.fetchedAt).catch(() => {});
  if (scheduleBackground) {
    scheduleBackground(write);
  } else {
    void write();
  }
}

async function hydrateL1FromSharedCache(
  sourceIds: string[],
  sourceById: Map<string, SourceDef>
): Promise<void> {
  const shared = getSharedFeedCacheStore();
  if (!shared) return;

  const missingKeys: string[] = [];
  const now = Date.now();
  for (const id of sourceIds) {
    if (parseCollectionSourceId(id)) continue;
    const def = sourceById.get(id);
    if (!def) continue;
    const key = feedCacheKey(def);
    const existing = feedCache.get(key);
    if (existing && existing.summaryQuality === SUMMARY_QUALITY_VERSION && now - existing.fetchedAt < CACHE_STALE_MS) {
      continue;
    }
    missingKeys.push(key);
  }

  if (!missingKeys.length) return;
  const minFetchedAt = now - CACHE_STALE_MS;
  const rows = await shared.readMany(missingKeys, minFetchedAt).catch(() => new Map<string, unknown>());
  for (const [key, raw] of rows) {
    if (!raw || typeof raw !== "object") continue;
    const entry = raw as Partial<CacheEntry>;
    if (
      entry.summaryQuality !== SUMMARY_QUALITY_VERSION ||
      typeof entry.fetchedAt !== "number" ||
      now - entry.fetchedAt >= CACHE_STALE_MS ||
      !Array.isArray(entry.articles)
    ) {
      continue;
    }
    feedCache.set(key, entry as CacheEntry);
  }
}

function getOrFetchEntry(
  sourceId: string,
  forceRefresh: boolean,
  sourceById: Map<string, SourceDef>,
  scheduleBackground?: BackgroundScheduler,
): {
  entry: CacheEntry | null;
  promise: Promise<CacheEntry> | null;
  fromCache: boolean;
  revalidating: boolean;
} {
  const now = Date.now();
  const def = sourceById.get(sourceId);
  if (!def) {
    return {
      entry: null,
      promise: Promise.resolve({
        fetchedAt: Date.now(), articles: [], error: "Unknown source", summaryQuality: SUMMARY_QUALITY_VERSION,
      }),
      fromCache: false,
      revalidating: false,
    };
  }
  const cacheKey = feedCacheKey(def);
  const collectionSlug = parseCollectionSourceId(sourceId);
  if (collectionSlug) {
    const cached = feedCache.get(cacheKey);
    if (!forceRefresh && cached && now - cached.fetchedAt < COLLECTION_CACHE_FRESH_MS) {
      return { entry: cached, promise: null, fromCache: true, revalidating: false };
    }
    let promise = inflight.get(cacheKey);
    if (!promise) {
      const fetchStartedAt = Date.now();
      promise = networkFetchCollection(collectionSlug, sourceId).then((entry) => {
        const invalidatedAt = collectionInvalidatedAt.get(collectionSlug) ?? 0;
        if (invalidatedAt <= fetchStartedAt) {
          feedCache.set(cacheKey, entry);
        }
        return entry;
      }).finally(() => {
        inflight.delete(cacheKey);
      });
      inflight.set(cacheKey, promise);
    }
    return { entry: null, promise, fromCache: false, revalidating: false };
  }

  const cached = feedCache.get(cacheKey);
  // Invalidate entries built before current summary quality rules
  const cacheUsable =
    cached && cached.summaryQuality === SUMMARY_QUALITY_VERSION;

  if (!forceRefresh && cacheUsable && cached) {
    const age = now - cached.fetchedAt;
    const isEmptyError = Boolean(cached.error && !cached.articles.length);
    const freshWindow = isEmptyError ? CACHE_ERROR_FRESH_MS : CACHE_FRESH_MS;
    if (age < freshWindow) {
      return { entry: cached, promise: null, fromCache: true, revalidating: false };
    }
    if (!isEmptyError && age < CACHE_STALE_MS) {
      // Stale-while-revalidate
      let promise = inflight.get(cacheKey) ?? null;
      if (!promise) {
        promise = networkFetch(sourceId, sourceById).then((entry) => {
          // Keep previous good data if revalidate fails empty with error, but
          // allow revalidation again after CACHE_ERROR_FRESH_MS instead of masking forever.
          if (entry.error && cached.articles.length && !entry.articles.length) {
            const backoffFetchedAt = Math.max(
              cached.fetchedAt,
              Date.now() - CACHE_FRESH_MS + CACHE_ERROR_FRESH_MS
            );
            const merged = { ...cached, fetchedAt: backoffFetchedAt };
            feedCache.set(cacheKey, merged);
            return merged;
          }
          feedCache.set(cacheKey, entry);
          persistToSharedCache(cacheKey, entry, scheduleBackground);
          return entry;
        }).finally(() => {
          inflight.delete(cacheKey);
        });
        inflight.set(cacheKey, promise);
      }
      return { entry: cached, promise, fromCache: true, revalidating: true };
    }
  }

  let promise = inflight.get(cacheKey);
  if (!promise) {
    promise = networkFetch(sourceId, sourceById).then((entry) => {
      feedCache.set(cacheKey, entry);
      persistToSharedCache(cacheKey, entry, scheduleBackground);
      return entry;
    }).finally(() => {
      inflight.delete(cacheKey);
    });
    inflight.set(cacheKey, promise);
  }

  return { entry: null, promise, fromCache: false, revalidating: false };
}

function materialize(
  sourceId: string,
  entry: CacheEntry,
  limit: number,
  hours: number,
  sourceById: Map<string, SourceDef>
): SourceFeed {
  const def = sourceById.get(sourceId);
  const collectionSource = isCollectionSourceId(sourceId);
  const cutoff = Date.now() - hours * 60 * 60 * 1000;
  const articles: Article[] = [];

  for (const a of entry.articles) {
    if (!collectionSource && a.publishedAt) {
      const t = Date.parse(a.publishedAt);
      if (!Number.isNaN(t) && t < cutoff) continue;
    }
    articles.push({
      ...a,
      author: a.author ?? "",
      // Re-vet on read so upgrades apply even if cache wasn't version-bumped
      summary: vetCachedSummary(a.summary ?? "", a.title),
      ageLabel: ageLabel(a.publishedAt),
    });
    if (articles.length >= limit) break;
  }

  return {
    id: sourceId,
    name: entry.displayName ?? def?.name ?? sourceId,
    topic: def?.topic ?? "all",
    homeUrl: entry.homeUrl ?? def?.homeUrl,
    articles,
    error: entry.error,
    kind: entry.collectionKind ?? (collectionSource ? "collection" : undefined),
    curatorHandle: entry.curatorHandle,
  };
}

async function mapPool<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;

  async function worker() {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  }

  const workers = Array.from(
    { length: Math.min(concurrency, items.length) },
    () => worker()
  );
  await Promise.all(workers);
  return results;
}

export async function fetchFeeds(options: {
  sourceIds: string[];
  limit: number;
  hours: number;
  forceRefresh?: boolean;
  customSources?: SourceDef[];
  scheduleBackground?: BackgroundScheduler;
}): Promise<{
  sources: SourceFeed[];
  updatedAt: string;
  cache: { hits: number; misses: number; revalidating: number };
}> {
  const { sourceIds, limit, hours, forceRefresh = false, customSources = [], scheduleBackground } = options;
  const sourceById = sourceByIdMap(customSources);
  if (!forceRefresh) {
    await hydrateL1FromSharedCache(sourceIds, sourceById);
  }
  let hits = 0;
  let misses = 0;
  let revalidating = 0;

  const sources = await mapPool(sourceIds, FETCH_CONCURRENCY, async (id) => {
    const { entry, promise, fromCache, revalidating: rev } = getOrFetchEntry(
      id,
      forceRefresh,
      sourceById,
      scheduleBackground,
    );
    if (fromCache && entry) {
      hits++;
      if (rev) {
        revalidating++;
        if (promise && scheduleBackground) {
          scheduleBackground(() => promise.then(() => undefined).catch(() => undefined));
        }
      }
      // Fire-and-forget revalidation; don't wait
      return materialize(id, entry, limit, hours, sourceById);
    }
    misses++;
    const resolved = promise ? await promise : feedCache.get(feedCacheKey(sourceById.get(id)!))!;
    return materialize(id, resolved, limit, hours, sourceById);
  });

  const newest = Math.max(
    0,
    ...sourceIds.map((id) => {
      const def = sourceById.get(id);
      if (!def) return 0;
      const cached = feedCache.get(feedCacheKey(def));
      return Math.max(cached?.fetchedAt ?? 0, cached?.collectionUpdatedAt ?? 0);
    })
  );

  return {
    sources,
    updatedAt: new Date(newest || Date.now()).toISOString(),
    cache: { hits, misses, revalidating },
  };
}
