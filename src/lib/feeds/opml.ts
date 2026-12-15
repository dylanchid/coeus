import { SOURCE_CATALOG, allSources, slugifyId } from "./sources.ts";
import type { SourceDef, UserPrefs } from "../types.ts";

export const MAX_OPML_BYTES = 1_000_000;
const MAX_OUTLINES = 1_000;
const MAX_CUSTOM_SOURCES = 100;

function xml(value: string): string {
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

function safeHttpsUrl(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    url.hash = "";
    return url.toString();
  } catch {
    return null;
  }
}

function feedKey(value: string): string | null {
  const safe = safeHttpsUrl(value);
  if (!safe) return null;
  const url = new URL(safe);
  if (url.pathname !== "/") url.pathname = url.pathname.replace(/\/$/, "");
  return url.toString();
}

function sourceUrl(value: string, origin?: string): string {
  return origin && value.startsWith("/") ? new URL(value, origin).href : value;
}

/** Export only enabled subscriptions, in Reader order, including custom feeds. */
export function exportSourcesOpml(prefs: UserPrefs, origin?: string): string {
  const byId = new Map(allSources(prefs.customSources).map((source) => [source.id, source]));
  const outlines = [...new Set(prefs.sourceOrder)].flatMap((id) => {
    const source = byId.get(id);
    if (!source) return [];
    return [`    <outline text="${xml(source.name)}" title="${xml(source.name)}" type="rss" xmlUrl="${xml(sourceUrl(source.feedUrl, origin))}" htmlUrl="${xml(sourceUrl(source.homeUrl, origin))}"/>`];
  });
  return ['<?xml version="1.0" encoding="UTF-8"?>', '<opml version="2.0">', '  <head><title>Coeus sources</title></head>', '  <body>', ...outlines, '  </body>', '</opml>', ''].join("\n");
}

export interface OpmlImportResult {
  prefs: UserPrefs;
  addedBuiltIn: number;
  addedCustom: number;
  enabledCustom: number;
  alreadyPresent: number;
  skipped: number;
}

/** Add valid RSS subscriptions without replacing the reader's existing list. */
export function importSourcesOpml(text: string, prefs: UserPrefs, origin?: string): OpmlImportResult {
  if (new TextEncoder().encode(text).length > MAX_OPML_BYTES) throw new Error("Choose an OPML file under 1 MB.");
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(text)) throw new Error("OPML files with document definitions are not supported.");
  const document = new DOMParser().parseFromString(text, "application/xml");
  if (document.querySelector("parsererror") || document.documentElement.localName.toLowerCase() !== "opml") {
    throw new Error("That file is not valid OPML.");
  }
  const body = document.getElementsByTagName("body")[0];
  if (!body) throw new Error("That OPML file has no source list.");
  const outlines = [...body.getElementsByTagName("outline")];
  if (outlines.length > MAX_OUTLINES) throw new Error("This OPML file has too many entries.");

  const knownByFeed = new Map(SOURCE_CATALOG.map((source) => [feedKey(source.feedUrl), source.id]));
  const existingByFeed = new Map(prefs.customSources.map((source) => [feedKey(sourceUrl(source.feedUrl, origin)), source.id]));
  const usedIds = new Set(allSources(prefs.customSources).map((source) => source.id));
  const seenFeeds = new Set<string>();
  const sourceOrder = [...prefs.sourceOrder];
  const hidden = new Set(prefs.hiddenSources);
  const customSources: SourceDef[] = [...prefs.customSources];
  let addedBuiltIn = 0;
  let addedCustom = 0;
  let enabledCustom = 0;
  let alreadyPresent = 0;
  let skipped = 0;

  for (const outline of outlines) {
    const rawFeed = outline.getAttribute("xmlUrl")?.trim() ?? "";
    if (!rawFeed) continue; // folder outline
    const feedUrl = rawFeed.length <= 2_000 ? safeHttpsUrl(rawFeed) : null;
    const key = feedUrl && feedKey(feedUrl);
    if (!feedUrl || !key || seenFeeds.has(key)) {
      skipped += 1;
      continue;
    }
    seenFeeds.add(key);
    let id = knownByFeed.get(key) ?? existingByFeed.get(key);
    if (!id) {
      if (customSources.length >= MAX_CUSTOM_SOURCES) { skipped += 1; continue; }
      const name = (outline.getAttribute("text")?.trim() || outline.getAttribute("title")?.trim() || new URL(key).hostname).slice(0, 120);
      const rawHome = outline.getAttribute("htmlUrl")?.trim() ?? "";
      const homeUrl = (rawHome.length <= 2_000 && safeHttpsUrl(rawHome)) || new URL(key).origin;
      const base = slugifyId(name);
      id = base;
      for (let suffix = 2; usedIds.has(id); suffix += 1) id = `${base.slice(0, 60 - String(suffix).length - 1)}-${suffix}`;
      usedIds.add(id);
      customSources.push({
        id, name, feedUrl, homeUrl, topic: "all", topics: [], tags: ["custom"],
        description: "Imported from OPML", language: "Unknown", region: "Global",
        sourceType: "publisher", cadence: "daily", depth: "mixed", defaultRank: 50,
      });
      existingByFeed.set(key, id);
      addedCustom += 1;
    } else if (sourceOrder.includes(id)) {
      alreadyPresent += 1;
    } else if (knownByFeed.has(key)) {
      addedBuiltIn += 1;
    } else {
      enabledCustom += 1;
    }
    if (!sourceOrder.includes(id)) sourceOrder.push(id);
    hidden.delete(id);
  }
  return {
    prefs: { ...prefs, customSources, sourceOrder, hiddenSources: [...hidden] },
    addedBuiltIn, addedCustom, enabledCustom, alreadyPresent, skipped,
  };
}
