import { mergeWithDefaults } from "./prefs";
import type { KeywordRule, SourceDef, UserPrefs } from "./types";

/**
 * Synced subset of UserPrefs. `lastSearch` is intentionally excluded so each
 * device keeps its own ephemeral filter/search box state.
 */
export type SyncedPrefsPayload = Omit<UserPrefs, "lastSearch">;

export interface PreferencesSyncGetResponse {
  prefs: SyncedPrefsPayload | null;
  revision: number;
  updatedAt: string | null;
}

export interface PreferencesSyncPutRequest {
  baseRevision: number;
  prefs: SyncedPrefsPayload;
}

export interface PreferencesSyncPutResponse {
  revision: number;
  prefs: SyncedPrefsPayload;
  updatedAt: string | null;
}

const SCALAR_KEYS = [
  "theme",
  "limit",
  "hours",
  "showSummaries",
  "showAuthors",
  "showAges",
  "showEngagement",
  "columns",
  "homeView",
  "storyRepresentation",
  "articlePreviewMode",
  "font",
  "palette",
  "density",
  "measure",
  "lineHeight",
  "hideSeen",
] as const;

export function toSyncedPrefs(prefs: UserPrefs): SyncedPrefsPayload {
  const sanitized = mergeWithDefaults(prefs);
  const { lastSearch: _ignored, ...rest } = sanitized;
  void _ignored;
  return rest;
}

export function applySyncedPrefs(
  synced: SyncedPrefsPayload,
  localLastSearch = ""
): UserPrefs {
  return mergeWithDefaults({
    ...synced,
    lastSearch: localLastSearch,
  });
}

export function parseSyncedPrefsPayload(
  raw: unknown
): { ok: true; value: SyncedPrefsPayload } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "Preferences payload must be an object" };
  }
  const candidate = raw as Partial<UserPrefs>;
  if (candidate.version !== 1) {
    return { ok: false, error: "Preferences version must be 1" };
  }
  return { ok: true, value: toSyncedPrefs(mergeWithDefaults(candidate)) };
}

export function parsePreferencesPutRequest(
  raw: unknown
): { ok: true; value: PreferencesSyncPutRequest } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "Request body must be an object" };
  }
  const body = raw as { baseRevision?: unknown; prefs?: unknown };
  if (
    typeof body.baseRevision !== "number" ||
    !Number.isInteger(body.baseRevision) ||
    body.baseRevision < 0
  ) {
    return { ok: false, error: "baseRevision must be a non-negative integer" };
  }
  const parsedPrefs = parseSyncedPrefsPayload(body.prefs);
  if (!parsedPrefs.ok) return parsedPrefs;
  return {
    ok: true,
    value: {
      baseRevision: body.baseRevision,
      prefs: parsedPrefs.value,
    },
  };
}

function keywordRuleKey(rule: KeywordRule): string {
  return `${rule.term.toLowerCase()}\0${rule.sourceId ?? ""}`;
}

function unionCustomSources(remote: SourceDef[], local: SourceDef[]): SourceDef[] {
  const merged = [...remote];
  const seenIds = new Set(remote.map((source) => source.id));
  const seenUrls = new Set(remote.map((source) => source.feedUrl.toLowerCase()));
  for (const source of local) {
    if (seenIds.has(source.id) || seenUrls.has(source.feedUrl.toLowerCase())) continue;
    seenIds.add(source.id);
    seenUrls.add(source.feedUrl.toLowerCase());
    merged.push(source);
  }
  return merged;
}

function unionKeywordRules(remote: KeywordRule[], local: KeywordRule[]): KeywordRule[] {
  const merged = [...remote];
  const seen = new Set(remote.map(keywordRuleKey));
  for (const rule of local) {
    const key = keywordRuleKey(rule);
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(rule);
  }
  return merged.slice(0, 100);
}

function unionStringsCaseInsensitive(remote: string[], local: string[], max = 20): string[] {
  const merged = [...remote];
  const seen = new Set(remote.map((s) => s.toLowerCase()));
  for (const item of local) {
    const key = item.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(item);
    if (merged.length >= max) break;
  }
  return merged;
}

/**
 * First-sign-in merge when both local and cloud preferences exist:
 * cloud scalars win, while additive lists/maps are unioned non-destructively.
 */
export function mergeFirstSignInPrefs(
  remote: SyncedPrefsPayload,
  local: SyncedPrefsPayload
): SyncedPrefsPayload {
  const customSources = unionCustomSources(remote.customSources, local.customSources);
  const sourceOrderSet = new Set(remote.sourceOrder);
  const sourceOrder = [...remote.sourceOrder];
  for (const id of local.sourceOrder) {
    if (!sourceOrderSet.has(id)) {
      sourceOrderSet.add(id);
      sourceOrder.push(id);
    }
  }
  const hiddenSources = Array.from(new Set([...remote.hiddenSources, ...local.hiddenSources]));
  const collapsedSources = Array.from(new Set([...remote.collapsedSources, ...local.collapsedSources]));
  const keywordWatches = unionStringsCaseInsensitive(remote.keywordWatches, local.keywordWatches);
  const keywordRules = unionKeywordRules(remote.keywordRules, local.keywordRules);
  const sourceWeights = { ...local.sourceWeights, ...remote.sourceWeights };
  const sourceRatings = { ...local.sourceRatings, ...remote.sourceRatings };

  return toSyncedPrefs(
    mergeWithDefaults({
      ...remote,
      customSources,
      sourceOrder,
      hiddenSources,
      collapsedSources,
      keywordWatches,
      keywordRules,
      sourceWeights,
      sourceRatings,
    })
  );
}

function rebaseRecord(
  base: Record<string, number>,
  local: Record<string, number>,
  remote: Record<string, number>
): Record<string, number> {
  const result = { ...remote };
  const keys = new Set([...Object.keys(base), ...Object.keys(local)]);
  for (const key of keys) {
    if (local[key] === base[key]) continue;
    if (local[key] === undefined) delete result[key];
    else result[key] = local[key];
  }
  return result;
}

/**
 * Rebase local edits (relative to `base`) onto a newer `remote` snapshot after a 409 conflict.
 */
export function rebasePrefsDelta(
  base: SyncedPrefsPayload,
  local: SyncedPrefsPayload,
  remote: SyncedPrefsPayload
): SyncedPrefsPayload {
  const next: SyncedPrefsPayload = {
    ...remote,
    customSources: [...remote.customSources],
    sourceOrder: [...remote.sourceOrder],
    hiddenSources: [...remote.hiddenSources],
    collapsedSources: [...remote.collapsedSources],
    keywordWatches: [...remote.keywordWatches],
    keywordRules: [...remote.keywordRules],
    sourceWeights: { ...remote.sourceWeights },
    sourceRatings: { ...remote.sourceRatings },
  };

  for (const key of SCALAR_KEYS) {
    if (local[key] !== base[key]) {
      (next as Record<string, unknown>)[key] = local[key];
    }
  }

  // Custom sources: apply additions, removals, and local-only edits
  const baseSources = new Map(base.customSources.map((s) => [s.id, s]));
  const localSources = new Map(local.customSources.map((s) => [s.id, s]));
  const remoteSources = new Map(remote.customSources.map((s) => [s.id, s]));
  for (const [id, src] of localSources) {
    const prev = baseSources.get(id);
    if (!prev) {
      if (!remoteSources.has(id)) remoteSources.set(id, src);
    } else if (JSON.stringify(prev) !== JSON.stringify(src)) {
      remoteSources.set(id, src);
    }
  }
  for (const id of baseSources.keys()) {
    if (!localSources.has(id)) remoteSources.delete(id);
  }
  next.customSources = Array.from(remoteSources.values());

  // Hidden sources: apply additions & removals
  const baseHidden = new Set(base.hiddenSources);
  const localHidden = new Set(local.hiddenSources);
  const remoteHidden = new Set(remote.hiddenSources);
  for (const id of localHidden) if (!baseHidden.has(id)) remoteHidden.add(id);
  for (const id of baseHidden) if (!localHidden.has(id)) remoteHidden.delete(id);
  next.hiddenSources = Array.from(remoteHidden);

  // Collapsed sources: apply additions & removals
  const baseCollapsed = new Set(base.collapsedSources);
  const localCollapsed = new Set(local.collapsedSources);
  const remoteCollapsed = new Set(remote.collapsedSources);
  for (const id of localCollapsed) if (!baseCollapsed.has(id)) remoteCollapsed.add(id);
  for (const id of baseCollapsed) if (!localCollapsed.has(id)) remoteCollapsed.delete(id);
  next.collapsedSources = Array.from(remoteCollapsed);

  // Keyword watches: apply additions & removals (case-insensitive)
  const baseWatches = new Set(base.keywordWatches.map((w) => w.toLowerCase()));
  const localWatches = new Map(local.keywordWatches.map((w) => [w.toLowerCase(), w]));
  const remoteWatches = new Map(remote.keywordWatches.map((w) => [w.toLowerCase(), w]));
  for (const [key, term] of localWatches) if (!baseWatches.has(key)) remoteWatches.set(key, term);
  for (const key of baseWatches) if (!localWatches.has(key)) remoteWatches.delete(key);
  next.keywordWatches = Array.from(remoteWatches.values());

  // Source order: if user reordered locally, keep local order + any newly added remote sources
  if (JSON.stringify(local.sourceOrder) !== JSON.stringify(base.sourceOrder)) {
    const baseOrderSet = new Set(base.sourceOrder);
    const localOrderSet = new Set(local.sourceOrder);
    const mergedOrder = [...local.sourceOrder];
    for (const id of remote.sourceOrder) {
      if (!baseOrderSet.has(id) && !localOrderSet.has(id)) {
        mergedOrder.push(id);
      }
    }
    next.sourceOrder = mergedOrder;
  }

  // Keyword rules: apply additions, removals, and edits
  const baseRules = new Map(base.keywordRules.map((r) => [keywordRuleKey(r), r]));
  const localRules = new Map(local.keywordRules.map((r) => [keywordRuleKey(r), r]));
  const remoteRules = new Map(remote.keywordRules.map((r) => [keywordRuleKey(r), r]));
  for (const [key, rule] of localRules) {
    const prev = baseRules.get(key);
    if (!prev || JSON.stringify(prev) !== JSON.stringify(rule)) {
      remoteRules.set(key, rule);
    }
  }
  for (const key of baseRules.keys()) {
    if (!localRules.has(key)) remoteRules.delete(key);
  }
  next.keywordRules = Array.from(remoteRules.values());

  next.sourceWeights = rebaseRecord(base.sourceWeights, local.sourceWeights, remote.sourceWeights);
  next.sourceRatings = rebaseRecord(base.sourceRatings, local.sourceRatings, remote.sourceRatings);

  return toSyncedPrefs(mergeWithDefaults(next));
}

export function syncedPrefsEqual(a: SyncedPrefsPayload, b: SyncedPrefsPayload): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
