import { decodeHtmlEntities } from "../feeds/summary.ts";
import { inferArticleIndex, type ArticleIndex } from "./articleIndex.ts";

/**
 * The publisher-supplied card shown when a page cannot be framed. Every field is
 * derived from the article HTML that the preview path already fetched — there is
 * no browser and no second document request.
 */
export interface ArticleCard {
  title: string;
  description: string;
  siteName: string;
  domain: string;
  /** Absolute https URL, or null when the page declares no usable image. */
  imageUrl: string | null;
  /** Absolute https URL for the site icon, or null. */
  faviconUrl: string | null;
  index: ArticleIndex;
}

const HEAD_FALLBACK_CHARS = 64 * 1024;
const META_TAG_RE = /<meta\b[^>]*>/gi;
const LINK_TAG_RE = /<link\b[^>]*>/gi;
const TITLE_TAG_RE = /<title[^>]*>([\s\S]*?)<\/title>/i;
const ATTR_PROPERTY_RE = /\bproperty\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i;
const ATTR_NAME_RE = /\bname\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i;
const ATTR_ITEMPROP_RE = /\bitemprop\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i;
const ATTR_CONTENT_RE = /\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i;
const ATTR_REL_RE = /\brel\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i;
const ATTR_HREF_RE = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i;

/** Reads one attribute using a precompiled regex, tolerating quote style and order. */
function readAttr(tag: string, regex: RegExp): string | null {
  const match = regex.exec(tag);
  if (!match) return null;
  return decodeHtmlEntities((match[1] ?? match[2] ?? match[3] ?? "").trim());
}

/** Slices `<head>` (or leading chunk when `</head>` is absent) so 5 MB body scans are avoided. */
function extractHeadSlice(html: string): string {
  const endHead = html.search(/<\/head\s*>/i);
  if (endHead !== -1) return html.slice(0, endHead);
  return html.length > HEAD_FALLBACK_CHARS ? html.slice(0, HEAD_FALLBACK_CHARS) : html;
}

/** Collects `<meta>` map plus `article:tag` and `keywords` lists in one pass. */
function scanMetaTags(headHtml: string): {
  entries: Map<string, string>;
  articleTags: string[];
  keywords: string[];
} {
  const entries = new Map<string, string>();
  const articleTags: string[] = [];
  const keywords: string[] = [];
  META_TAG_RE.lastIndex = 0;
  for (const match of headHtml.matchAll(META_TAG_RE)) {
    const tag = match[0];
    const key = (
      readAttr(tag, ATTR_PROPERTY_RE) ??
      readAttr(tag, ATTR_NAME_RE) ??
      readAttr(tag, ATTR_ITEMPROP_RE)
    )?.toLowerCase();
    const content = readAttr(tag, ATTR_CONTENT_RE);
    if (!key || !content) continue;
    if (!entries.has(key)) entries.set(key, content);
    if (key === "article:tag") articleTags.push(content);
    else if (key === "keywords") keywords.push(content);
  }
  return { entries, articleTags, keywords };
}

function firstNonEmpty(...values: (string | null | undefined)[]): string {
  for (const value of values) {
    const trimmed = value?.trim();
    if (trimmed) return trimmed;
  }
  return "";
}

/** Resolves a possibly-relative reference against the article URL; keeps https only. */
function absoluteHttps(reference: string | null | undefined, baseUrl: string): string | null {
  if (!reference) return null;
  try {
    const resolved = new URL(reference, baseUrl);
    return resolved.protocol === "https:" ? resolved.toString() : null;
  } catch {
    return null;
  }
}

function documentTitle(headHtml: string): string {
  const match = TITLE_TAG_RE.exec(headHtml);
  return match ? decodeHtmlEntities(match[1].replace(/\s+/g, " ").trim()) : "";
}

/** Picks the best `<link rel="…icon…">` href, preferring an explicit apple-touch icon. */
function iconHref(headHtml: string): string | null {
  let icon: string | null = null;
  LINK_TAG_RE.lastIndex = 0;
  for (const match of headHtml.matchAll(LINK_TAG_RE)) {
    const tag = match[0];
    const rel = readAttr(tag, ATTR_REL_RE)?.toLowerCase() ?? "";
    if (!/\b(?:icon|shortcut icon|apple-touch-icon)\b/.test(rel)) continue;
    const href = readAttr(tag, ATTR_HREF_RE);
    if (!href) continue;
    if (rel.includes("apple-touch-icon")) return href;
    icon ??= href;
  }
  return icon;
}

export function extractArticleCard(html: string, baseUrl: string): ArticleCard {
  const headHtml = extractHeadSlice(html);
  const { entries: meta, articleTags, keywords } = scanMetaTags(headHtml);
  let domain = "";
  try {
    domain = new URL(baseUrl).hostname.replace(/^www\./, "");
  } catch {
    domain = "";
  }

  const title = firstNonEmpty(
    meta.get("og:title"),
    meta.get("twitter:title"),
    documentTitle(headHtml),
  );
  const description = firstNonEmpty(
    meta.get("og:description"),
    meta.get("twitter:description"),
    meta.get("description"),
  );
  const siteName = firstNonEmpty(meta.get("og:site_name"), domain);
  const imageUrl = absoluteHttps(
    firstNonEmpty(
      meta.get("og:image:secure_url"),
      meta.get("og:image"),
      meta.get("twitter:image"),
      meta.get("twitter:image:src"),
    ),
    baseUrl,
  );
  const faviconUrl =
    absoluteHttps(iconHref(headHtml), baseUrl) ??
    absoluteHttps("/favicon.ico", baseUrl);

  const publisherTags = [
    ...articleTags,
    ...keywords.flatMap((value) => value.split(",")),
  ];
  return { title, description, siteName, domain, imageUrl, faviconUrl, index: inferArticleIndex({ title, description, publisherTags }) };
}
