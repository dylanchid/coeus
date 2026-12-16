import type {
  ColumnCount,
  ArticlePreviewMode,
  DensityId,
  FontId,
  HomeViewId,
  KeywordRule,
  LineHeightId,
  MeasureId,
  PaletteId,
  PrefsStore,
  StoryRepresentationId,
  ThemeMode,
  UserPrefs,
} from "./types";
import {
  allSources,
  catalogSourceIds,
  defaultSourceOrder,
  sanitizeCustomSources,
  starterSourceOrder,
  storedSourceOrder,
} from "./feeds/sources";

export const PREFS_STORAGE_KEY = "coeus.prefs.v1";
const STORAGE_KEY = PREFS_STORAGE_KEY;
export const LEGACY_BAREAGA_PREFS_KEY = "bareaga.prefs.v1";
const LEGACY_BAREAGA_STORAGE_KEY = LEGACY_BAREAGA_PREFS_KEY;
export const LEGACY_BRP_PREFS_KEY = "brp.prefs.v1";
const LEGACY_STORAGE_KEY = LEGACY_BRP_PREFS_KEY;

const THEMES: ThemeMode[] = ["system", "light", "dark"];
const FONTS: FontId[] = ["mono", "sans", "serif", "slab"];
const PALETTES: PaletteId[] = ["ink", "paper", "terminal", "copper", "rose"];
const DENSITIES: DensityId[] = ["comfortable", "compact"];
const MEASURES: MeasureId[] = ["narrow", "standard", "wide"];
const LINE_HEIGHTS: LineHeightId[] = ["tight", "normal", "relaxed"];
const COLUMNS: ColumnCount[] = [1, 2, 3, 4];
const HOME_VIEWS: HomeViewId[] = ["grid", "top", "focus", "ranked"];
const STORY_REPRESENTATIONS: StoryRepresentationId[] = ["compact", "detailed"];
const ARTICLE_PREVIEW_MODES: ArticlePreviewMode[] = ["ask", "preview", "external"];

export const DEFAULT_PREFS: UserPrefs = {
  version: 1,
  customSources: [],
  sourceOrder: defaultSourceOrder(),
  hiddenSources: [],
  theme: "system",
  limit: 10,
  hours: 24,
  lastSearch: "",
  showSummaries: false,
  showAuthors: false,
  showAges: true,
  showEngagement: true,
  columns: 3,
  homeView: "grid",
  storyRepresentation: "detailed",
  articlePreviewMode: "ask",
  font: "mono",
  palette: "ink",
  density: "comfortable",
  measure: "standard",
  lineHeight: "normal",
  keywordRules: [],
  sourceWeights: {},
  sourceRatings: {},
  hideSeen: false,
  collapsedSources: [],
  keywordWatches: [],
};

export const HOME_VIEW_OPTIONS: { id: HomeViewId; label: string }[] = [
  { id: "grid", label: "Grid" },
  { id: "top", label: "Top" },
  { id: "focus", label: "Focus" },
  { id: "ranked", label: "Ranked" },
];

function sanitizeKeywordRules(value: unknown): KeywordRule[] {
  if (!Array.isArray(value)) return [];
  const known = new Set(catalogSourceIds());
  return value.flatMap((candidate): KeywordRule[] => {
    if (!candidate || typeof candidate !== "object") return [];
    const raw = candidate as Partial<KeywordRule>;
    const term = typeof raw.term === "string" ? raw.term.trim().slice(0, 80) : "";
    const weight = Number(raw.weight);
    if (!term || !Number.isFinite(weight) || weight === 0) return [];
    const sourceId =
      typeof raw.sourceId === "string" && known.has(raw.sourceId)
        ? raw.sourceId
        : undefined;
    return [{ term, weight: Math.max(-10, Math.min(10, weight)), sourceId }];
  }).slice(0, 100);
}

function sanitizeSourceWeights(value: unknown): Record<string, number> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const raw = value as Record<string, unknown>;
  const weights: Record<string, number> = {};
  for (const id of catalogSourceIds()) {
    const weight = Number(raw[id]);
    if (Number.isFinite(weight) && weight !== 1) {
      weights[id] = Math.max(0.5, Math.min(1.5, weight));
    }
  }
  return weights;
}

function sanitizeSourceRatings(value: unknown): Record<string, number> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const raw = value as Record<string, unknown>;
  const ratings: Record<string, number> = {};
  for (const id of catalogSourceIds()) {
    const rating = Number(raw[id]);
    // Half-star steps: 0.5, 1, … 5. Older whole-number ratings stay valid.
    if (Number.isInteger(rating * 2) && rating >= 0.5 && rating <= 5) {
      ratings[id] = rating;
    }
  }
  return ratings;
}

function sanitizeKeywordWatches(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const watches: string[] = [];
  for (const candidate of value) {
    if (typeof candidate !== "string") continue;
    const term = candidate.trim().slice(0, 80);
    if (!term) continue;
    const key = term.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    watches.push(term);
    if (watches.length >= 20) break;
  }
  return watches;
}

export const STORY_REPRESENTATION_OPTIONS: {
  id: StoryRepresentationId;
  label: string;
  hint: string;
}[] = [
  { id: "compact", label: "Compact", hint: "Headline and essential metadata" },
  { id: "detailed", label: "Detailed", hint: "Headline, metadata, and summary" },
];

function pick<T extends string | number>(
  value: unknown,
  allowed: readonly T[],
  fallback: T
): T {
  return allowed.includes(value as T) ? (value as T) : fallback;
}

/** Raw browser snapshot from the three preference keys, without parsing or migration side effects. */
export function readStoredPrefsSnapshot(
  storage: Pick<Storage, "getItem"> = typeof window === "undefined" ? { getItem: () => null } : window.localStorage
): { hasStoredPrefs: boolean; raw: string | null; hasLegacyBareagaKey: boolean; hasLegacyBrpKey: boolean } {
  const hasCoeus = storage.getItem(STORAGE_KEY);
  const hasLegacyBareagaKey = storage.getItem(LEGACY_BAREAGA_STORAGE_KEY) !== null;
  const hasLegacyBrpKey = storage.getItem(LEGACY_STORAGE_KEY) !== null;
  const raw =
    hasCoeus ??
    (hasLegacyBareagaKey ? storage.getItem(LEGACY_BAREAGA_STORAGE_KEY) : null) ??
    (hasLegacyBrpKey ? storage.getItem(LEGACY_STORAGE_KEY) : null);
  return {
    hasStoredPrefs: Boolean(hasCoeus || hasLegacyBareagaKey || hasLegacyBrpKey),
    raw,
    hasLegacyBareagaKey,
    hasLegacyBrpKey,
  };
}

/** Sanitize partial prefs (load, import). Unknown ids/values fall back to defaults. */
export function mergeWithDefaults(raw: Partial<UserPrefs> | null): UserPrefs {
  const base: UserPrefs = {
    ...DEFAULT_PREFS,
    sourceOrder: starterSourceOrder(false),
    hiddenSources: [],
    customSources: [],
  };
  // No stored record is a first visit. A stored record from before v1 keeps
  // every other default, but stays on the frozen legacy starter set.
  if (!raw) return base;
  if (raw.version !== 1) {
    return { ...base, sourceOrder: starterSourceOrder(true) };
  }

  const customSources = sanitizeCustomSources(raw.customSources);
  const known = new Set(allSources(customSources).map((source) => source.id));
  const order = storedSourceOrder(raw.sourceOrder, customSources) ?? starterSourceOrder(true);

  const legacy = raw as Omit<Partial<UserPrefs>, "homeView"> & {
    homeView?: HomeViewId | "grid" | "gallery";
    galleryObjectBar?: string;
  };
  const homeView =
    legacy.homeView === "gallery"
      ? "focus"
      : pick(legacy.homeView as HomeViewId, HOME_VIEWS, "grid");
  const legacyRepresentation = ["rows", "index", "ticks"].includes(
    legacy.galleryObjectBar ?? ""
  )
    ? "compact"
    : "detailed";

  return {
    version: 1,
    customSources,
    sourceOrder: order,
    hiddenSources: (raw.hiddenSources ?? []).filter((id) => known.has(id)),
    theme: pick(raw.theme, THEMES, "system"),
    limit: [5, 10, 15, 25, 50].includes(raw.limit as number)
      ? (raw.limit as number)
      : 10,
    hours: [1, 3, 6, 12, 24, 48, 72].includes(raw.hours as number)
      ? (raw.hours as number)
      : 24,
    lastSearch: typeof raw.lastSearch === "string" ? raw.lastSearch : "",
    showSummaries:
      typeof raw.showSummaries === "boolean"
        ? raw.showSummaries
        : DEFAULT_PREFS.showSummaries,
    showAuthors:
      typeof raw.showAuthors === "boolean"
        ? raw.showAuthors
        : DEFAULT_PREFS.showAuthors,
    showAges:
      typeof raw.showAges === "boolean" ? raw.showAges : DEFAULT_PREFS.showAges,
    showEngagement:
      typeof raw.showEngagement === "boolean"
        ? raw.showEngagement
        : DEFAULT_PREFS.showEngagement,
    columns: pick(raw.columns as ColumnCount, COLUMNS, 3),
    homeView,
    storyRepresentation: pick(
      raw.storyRepresentation,
      STORY_REPRESENTATIONS,
      legacy.galleryObjectBar
        ? legacyRepresentation
        : DEFAULT_PREFS.storyRepresentation
    ),
    articlePreviewMode: pick(
      raw.articlePreviewMode,
      ARTICLE_PREVIEW_MODES,
      DEFAULT_PREFS.articlePreviewMode
    ),
    font: pick(raw.font, FONTS, "mono"),
    palette: pick(raw.palette, PALETTES, "ink"),
    density: pick(raw.density, DENSITIES, "comfortable"),
    measure: pick(raw.measure, MEASURES, "standard"),
    lineHeight: pick(raw.lineHeight, LINE_HEIGHTS, "normal"),
    keywordRules: sanitizeKeywordRules(raw.keywordRules),
    sourceWeights: sanitizeSourceWeights(raw.sourceWeights),
    sourceRatings: sanitizeSourceRatings(raw.sourceRatings),
    hideSeen: typeof raw.hideSeen === "boolean" ? raw.hideSeen : DEFAULT_PREFS.hideSeen,
    collapsedSources: Array.isArray(raw.collapsedSources)
      ? Array.from(new Set(raw.collapsedSources.filter((id): id is string => typeof id === "string" && known.has(id))))
      : [],
    keywordWatches: sanitizeKeywordWatches(raw.keywordWatches),
  };
}

/** Browser localStorage adapter. Swap for CloudPrefsStore when accounts land. */
export class LocalPrefsStore implements PrefsStore {
  async load(): Promise<UserPrefs> {
    if (typeof window === "undefined") return { ...DEFAULT_PREFS };
    try {
      const raw =
        window.localStorage.getItem(STORAGE_KEY) ??
        window.localStorage.getItem(LEGACY_BAREAGA_STORAGE_KEY) ??
        window.localStorage.getItem(LEGACY_STORAGE_KEY);
      const prefs = mergeWithDefaults(
        raw ? (JSON.parse(raw) as Partial<UserPrefs>) : null
      );
      // Migrate legacy key(s) once
      if (
        !window.localStorage.getItem(STORAGE_KEY) &&
        (window.localStorage.getItem(LEGACY_BAREAGA_STORAGE_KEY) ??
          window.localStorage.getItem(LEGACY_STORAGE_KEY))
      ) {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
      }
      return prefs;
    } catch {
      // A value was stored, so this is a returning visitor even though it
      // cannot be parsed. Keep the desk they already had.
      return { ...DEFAULT_PREFS, sourceOrder: starterSourceOrder(true) };
    }
  }

  async save(prefs: UserPrefs): Promise<void> {
    if (typeof window === "undefined") return;
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  }
}

let store: PrefsStore | null = null;

/** Prefs backend. UI only depends on PrefsStore — swap implementation when cloud sync lands. */
export function getPrefsStore(): PrefsStore {
  if (!store) store = new LocalPrefsStore();
  return store;
}

export const FONT_OPTIONS: { id: FontId; label: string }[] = [
  { id: "mono", label: "Mono" },
  { id: "sans", label: "Sans" },
  { id: "serif", label: "Serif" },
  { id: "slab", label: "Slab" },
];

export const PALETTE_OPTIONS: { id: PaletteId; label: string }[] = [
  { id: "ink", label: "Ink" },
  { id: "paper", label: "Paper" },
  { id: "terminal", label: "Terminal" },
  { id: "copper", label: "Copper" },
  { id: "rose", label: "Rose" },
];

export const MEASURE_OPTIONS: { id: MeasureId; label: string }[] = [
  { id: "narrow", label: "Narrow" },
  { id: "standard", label: "Standard" },
  { id: "wide", label: "Wide" },
];

export const LINE_HEIGHT_OPTIONS: { id: LineHeightId; label: string }[] = [
  { id: "tight", label: "Tight" },
  { id: "normal", label: "Normal" },
  { id: "relaxed", label: "Relaxed" },
];
