import { lookup } from "node:dns/promises";

import { BoundedCache } from "../feeds/feedCache.ts";
import { extractArticleCard, type ArticleCard } from "./articleMetadata.ts";
import { extractReaderView } from "./readerExtract.server.ts";
import { cacheReaderView, getCachedReaderView, READER_VIEW_CACHE_MS } from "./readerViewCache.server.ts";
import type { ReaderView } from "./readerView.ts";
import { compatibilityFromHeaders, embedCompatibilityCache } from "./embedCompatibility.server.ts";
import { fetchSafeContent } from "../safeContentFetch.server.ts";
import { fetchValidatedHttps, validatedHttpsUrl, type AddressResolver } from "../safeOutboundFetch.server.ts";
import {
  isPreviewOptedOut,
  pageAppearsAccessRestricted,
  pageDisallowsPreview,
  PREVIEW_AGENT,
  RobotsPolicyCache,
} from "./articlePreviewPolicy.ts";

// This module deliberately omits `import "server-only"`: its policy functions
// are unit-tested by Node's strip-types runner. Keep browser/network callers server-only.

const ROBOTS_MAX_BYTES = 512 * 1024;
const ROBOTS_CACHE_MS = 60 * 60 * 1_000;
const ROBOTS_FAILURE_CACHE_MS = 60 * 1_000;
const MAX_PREVIEW_IMAGE_BYTES = 2 * 1024 * 1024;
const CARD_CACHE_MS = 60 * 60 * 1_000;
const cardCache = new BoundedCache<string, { createdAt: number; card: ArticleCard }>(200);
const readerCache = new BoundedCache<string, { createdAt: number; view: ReaderView }>(200);
const cardInflight = new Map<string, Promise<ArticleCardResult>>();
const readerInflight = new Map<string, Promise<ReaderViewResult>>();
const robotsPolicyCache = new RobotsPolicyCache(ROBOTS_CACHE_MS, ROBOTS_FAILURE_CACHE_MS);

export type PreviewDecision =
  | { allowed: true }
  | { allowed: false; reason: "opted-out" | "robots" | "page-directive" | "unavailable" };

export type PreviewBackgroundScheduler = (task: () => Promise<void>) => void;

export type ArticleCardResult = { decision: PreviewDecision; card?: ArticleCard };
export type ReaderViewResult = { decision: PreviewDecision; reader?: ReaderView; card?: ArticleCard };

let cachedOptOutRaw: string | undefined;
let cachedOptOutDomains: string[] = [];

function configuredOptOutDomains(): string[] {
  const raw = process.env.COEUS_PREVIEW_OPTOUT_DOMAINS ?? "";
  if (raw !== cachedOptOutRaw) {
    cachedOptOutRaw = raw;
    cachedOptOutDomains = raw
      .split(/[\s,]+/)
      .map((value) => value.trim().toLowerCase().replace(/^\./, ""))
      .filter(Boolean);
  }
  return cachedOptOutDomains;
}

function defaultSchedule(task: () => Promise<void>): void {
  void task().catch(() => undefined);
}

async function robotsAllows(url: URL, resolve: AddressResolver = lookup): Promise<boolean> {
  return robotsPolicyCache.allows(url, async (targetUrl) => {
    let { url: robotsUrl, address, family } = await validatedHttpsUrl(new URL("/robots.txt", targetUrl).toString(), resolve);
    for (let redirects = 0; redirects <= 5; redirects += 1) {
      const response = await fetchValidatedHttps(robotsUrl, address, family, {
        redirect: "manual",
        signal: AbortSignal.timeout(5_000),
        headers: { "User-Agent": `${PREVIEW_AGENT}/1.0 (+https://coeuscoeus.com/source-preview-opt-out)`, Accept: "text/plain,*/*;q=0.1" },
      }, ROBOTS_MAX_BYTES);
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get("location");
        if (!location || redirects === 5) break;
        ({ url: robotsUrl, address, family } = await validatedHttpsUrl(new URL(location, robotsUrl).toString(), resolve));
        continue;
      }
      return response;
    }
    throw new Error("Too many robots.txt redirects");
  });
}

function parsePreviewUrl(urlValue: string): { ok: true; url: URL } | { ok: false; reason: "opted-out" | "unavailable" } {
  let url: URL;
  try { url = new URL(urlValue); } catch { return { ok: false, reason: "unavailable" }; }
  if (url.protocol !== "https:" || url.username || url.password || isPreviewOptedOut(url.hostname, configuredOptOutDomains())) {
    return { ok: false, reason: "opted-out" };
  }
  return { ok: true, url };
}

/**
 * The blocked-embed fallback: a publisher metadata card built from the same HTML
 * the reader path fetched — no browser, works in production. Enforces the
 * identical policy gates (opt-out, robots, page directives, paywall heuristic).
 */
export async function createArticleCard(
  urlValue: string,
): Promise<ArticleCardResult> {
  const parsed = parsePreviewUrl(urlValue);
  if (!parsed.ok) return { decision: { allowed: false, reason: parsed.reason } };
  const key = parsed.url.toString();

  const cached = cardCache.get(key);
  if (cached && Date.now() - cached.createdAt < CARD_CACHE_MS) {
    return { decision: { allowed: true }, card: cached.card };
  }

  const existing = cardInflight.get(key);
  if (existing) return existing;

  const task = (async (): Promise<ArticleCardResult> => {
    if (!await robotsAllows(parsed.url)) return { decision: { allowed: false, reason: "robots" } };
    try {
      const captured = await fetchSafeContent(key);
      embedCompatibilityCache.remember(key, compatibilityFromHeaders(captured.responseHeaders));
      const html = new TextDecoder().decode(captured.body);
      if (pageDisallowsPreview(html, captured.responseHeaders) || pageAppearsAccessRestricted(html, captured.responseHeaders)) {
        return { decision: { allowed: false, reason: "page-directive" } };
      }
      const card = extractArticleCard(html, captured.fetchedUrl);
      cardCache.set(key, { createdAt: Date.now(), card });
      return { decision: { allowed: true }, card };
    } catch {
      return { decision: { allowed: false, reason: "unavailable" } };
    }
  })().finally(() => {
    cardInflight.delete(key);
  });

  cardInflight.set(key, task);
  return task;
}

/**
 * SPIKE (bareaga_web-0bs.3): an in-Coeus reader view for a blocked / unknown
 * embed. Same policy gates and HTML source as the metadata card; the extracted
 * content is sanitised and truncated to an excerpt in readerExtract.server.ts.
 * Populates `cardCache` from the same HTML and can return the card fallback when
 * reader extraction returns null so callers avoid a second fetch waterfall.
 */
export async function createReaderView(
  urlValue: string,
  options: { scheduleBackground?: PreviewBackgroundScheduler; includeCardFallback?: boolean } = {},
): Promise<ReaderViewResult> {
  const parsed = parsePreviewUrl(urlValue);
  if (!parsed.ok) return { decision: { allowed: false, reason: parsed.reason } };
  const key = parsed.url.toString();
  const schedule = options.scheduleBackground ?? defaultSchedule;

  const localCached = readerCache.get(key);
  if (localCached && Date.now() - localCached.createdAt < READER_VIEW_CACHE_MS) {
    return { decision: { allowed: true }, reader: localCached.view };
  }

  let task = readerInflight.get(key);
  if (!task) {
    task = (async (): Promise<ReaderViewResult> => {
      const [robotsAllowed, blobCached] = await Promise.all([
        robotsAllows(parsed.url),
        getCachedReaderView(key, { scheduleBackground: schedule }),
      ]);
      if (!robotsAllowed) return { decision: { allowed: false, reason: "robots" } };
      if (blobCached) {
        readerCache.set(key, { createdAt: Date.now(), view: blobCached });
        return { decision: { allowed: true }, reader: blobCached };
      }

      try {
        const captured = await fetchSafeContent(key);
        embedCompatibilityCache.remember(key, compatibilityFromHeaders(captured.responseHeaders));
        const html = new TextDecoder().decode(captured.body);
        if (pageDisallowsPreview(html, captured.responseHeaders) || pageAppearsAccessRestricted(html, captured.responseHeaders)) {
          return { decision: { allowed: false, reason: "page-directive" } };
        }
        const card = extractArticleCard(html, captured.fetchedUrl);
        cardCache.set(key, { createdAt: Date.now(), card });

        const view = await extractReaderView(html, captured.fetchedUrl);
        if (!view) {
          return { decision: { allowed: false, reason: "unavailable" }, card };
        }
        // Defuddle does not consistently retain article:tag metadata, so combine
        // its extracted text with the publisher labels from the original document.
        view.index = card.index;
        readerCache.set(key, { createdAt: Date.now(), view });
        schedule(() => cacheReaderView(key, view));
        return { decision: { allowed: true }, reader: view, card };
      } catch {
        return { decision: { allowed: false, reason: "unavailable" } };
      }
    })().finally(() => {
      readerInflight.delete(key);
    });
    readerInflight.set(key, task);
  }

  const result = await task;
  if (!options.includeCardFallback && result.card && !result.reader) {
    return { decision: result.decision };
  }
  return result;
}

/**
 * Streams a single publisher image through our origin so the card's <img> stays
 * same-origin (img-src 'self') and every hop is DNS-pinned and size-capped. SVG
 * is refused because it executes when rendered inline.
 */
export async function fetchPreviewImage(
  initialUrl: string,
): Promise<{ body: Uint8Array; contentType: string }> {
  let { url, address, family } = await validatedHttpsUrl(initialUrl);
  for (let redirects = 0; redirects <= 5; redirects += 1) {
    const response = await fetchValidatedHttps(url, address, family, {
      redirect: "manual",
      signal: AbortSignal.timeout(5_000),
      headers: {
        "User-Agent": `${PREVIEW_AGENT}/1.0 (+https://coeuscoeus.com/source-preview-opt-out)`,
        Accept: "image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8",
      },
    }, MAX_PREVIEW_IMAGE_BYTES);
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location || redirects === 5) throw new Error("Too many preview image redirects");
      ({ url, address, family } = await validatedHttpsUrl(new URL(location, url).toString()));
      continue;
    }
    if (!response.ok) throw new Error("Preview image request failed");
    const contentType = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() ?? "";
    if (!contentType.startsWith("image/") || contentType.includes("svg")) {
      throw new Error("Unsupported preview image type");
    }
    return { body: new Uint8Array(await response.arrayBuffer()), contentType };
  }
  throw new Error("Too many preview image redirects");
}
