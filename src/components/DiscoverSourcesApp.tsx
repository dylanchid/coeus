"use client";

import { Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import dynamic from "next/dynamic";
import { useWindowVirtualizer } from "@tanstack/react-virtual";
import { useSearchParams } from "next/navigation";
import { SOURCE_CATALOG } from "@/lib/feeds/sources";
import { DEFAULT_PREFS } from "@/lib/prefs";
import type { SourceDef, UserPrefs } from "@/lib/types";
import { AddSourceForm } from "./AddSourceForm";
import { OpmlControls } from "./OpmlControls";
import { isValidSlug } from "@/lib/publications/collectionPublication";
import { usePreferencesActions, usePreferencesData } from "./AppProviders";
import { AppShell } from "./AppShell";
import { ExternalLinkHint } from "./ExternalLinkHint";
import { StarRating } from "./StarRating";

const SourceDetail = dynamic(
  () => import("./SourceDetail").then((mod) => mod.SourceDetail),
  { ssr: false }
);

const DIRECTORY_VIRTUALIZE_THRESHOLD = 40;
const DIRECTORY_ESTIMATED_ROW_HEIGHT = 128;
const DIRECTORY_OVERSCAN_ROWS = 5;

const CATEGORY_GROUPS = [
  { id: "tech", label: "Technology", items: ["AI", "security", "open source", "hardware", "programming"] },
  { id: "news", label: "News & politics", items: ["world", "US", "politics", "policy", "conflict", "local"] },
  { id: "business", label: "Business & economy", items: ["markets", "labor", "energy", "startups"] },
  { id: "science", label: "Science & health", items: ["climate", "space", "medicine", "biology", "physics"] },
  { id: "culture", label: "Culture", items: ["books", "literature", "music", "film", "ideas"] },
  { id: "arts", label: "Arts & design", items: ["art", "photography", "architecture", "design", "theater", "dance"] },
  { id: "history", label: "History", items: ["archaeology", "archives", "museums", "heritage"] },
  { id: "research", label: "Research", items: ["primary sources", "education", "philosophy"] },
] as const;

export function SourcesCategoryHub({
  category,
  onSelect,
}: {
  category: string;
  onSelect: (category: string) => void;
}) {
  return (
    <nav className="sources-topic-grid" aria-label="Browse sources by category">
      {CATEGORY_GROUPS.map((group) => (
        <section className="sources-topic-group" key={group.id} aria-labelledby={`source-topic-${group.id}`}>
          <h2 id={`source-topic-${group.id}`}>
            <button
              type="button"
              aria-pressed={category === group.id}
              onClick={() => onSelect(category === group.id ? "all" : group.id)}
            >
              {group.label}<span aria-hidden="true">↘</span>
            </button>
          </h2>
          <div>
            {group.items.map((item) => (
              <button
                key={item}
                type="button"
                aria-pressed={category === item}
                onClick={() => onSelect(category === item ? "all" : item)}
              >
                {item}
              </button>
            ))}
          </div>
        </section>
      ))}
    </nav>
  );
}

type SortMode = "featured" | "fresh" | "deep" | "undiscovered" | "rated" | "az";

const SORT_OPTIONS: { id: SortMode; label: string }[] = [
  { id: "featured", label: "Featured" },
  { id: "rated", label: "Your rating" },
  { id: "fresh", label: "Freshest" },
  { id: "deep", label: "Deepest" },
  { id: "undiscovered", label: "Undiscovered" },
  { id: "az", label: "A–Z" },
];

const SORT_EXPLANATIONS: Record<SortMode, string> = {
  featured: "Editorial directory order.",
  rated: "Your highest-rated sources first.",
  fresh: "Frequently updated sources first.",
  deep: "Long-form and analytical sources first.",
  undiscovered: "Sources not yet in your Reader first.",
  az: "Source names in alphabetical order.",
};

function unique(field: (source: SourceDef) => string): string[] {
  return [...new Set(SOURCE_CATALOG.map(field))].sort((a, b) => a.localeCompare(b));
}

const LANGUAGES = unique((source) => source.language);
const REGIONS = unique((source) => source.region);
const SOURCE_TYPES = unique((source) => source.sourceType);

function matchesCategory(source: SourceDef, category: string): boolean {
  if (category === "all") return true;
  if (category === "primary sources") return source.sourceType === "primary-source";
  if (category === "research") return source.sourceType === "research" || source.topic === "research";
  const normalizedCategory = category.toLowerCase();
  return source.topic.toLowerCase() === normalizedCategory
    || source.topics.some((topic) => topic.toLowerCase() === normalizedCategory);
}

function compareSources(a: SourceDef, b: SourceDef, sort: SortMode, prefs: UserPrefs) {
  if (sort === "az") return a.name.localeCompare(b.name);
  if (sort === "fresh") {
    const cadence = { live: 0, daily: 1, weekly: 2 };
    return cadence[a.cadence] - cadence[b.cadence] || a.defaultRank - b.defaultRank;
  }
  if (sort === "deep") {
    const depth = { deep: 0, mixed: 1, brief: 2 };
    return depth[a.depth] - depth[b.depth] || a.defaultRank - b.defaultRank;
  }
  if (sort === "undiscovered") {
    const aAdded = prefs.sourceOrder.includes(a.id) ? 1 : 0;
    const bAdded = prefs.sourceOrder.includes(b.id) ? 1 : 0;
    return aAdded - bAdded || a.defaultRank - b.defaultRank;
  }
  if (sort === "rated") {
    return (prefs.sourceRatings[b.id] ?? 0) - (prefs.sourceRatings[a.id] ?? 0) || a.defaultRank - b.defaultRank;
  }
  return a.defaultRank - b.defaultRank;
}

function AddSourceFromSearch(props: React.ComponentProps<typeof AddSourceForm>) {
  const feeds = useSearchParams().getAll("feed");
  const path = feeds.length === 1 ? feeds[0] : "";
  const slug = /^\/c\/([^/]+)\/rss\.xml$/.exec(path)?.[1];
  const feed = slug && isValidSlug(slug) ? path : "";
  return <AddSourceForm key={feed} {...props} initialFeed={feed} />;
}

function SearchQuerySync({ onInitialQuery }: { onInitialQuery: (q: string) => void }) {
  const q = useSearchParams().get("q") ?? "";
  const applied = useRef("");
  useEffect(() => {
    const trimmed = q.trim();
    if (trimmed && applied.current !== trimmed) {
      applied.current = trimmed;
      onInitialQuery(trimmed);
    }
  }, [q, onInitialQuery]);
  return null;
}

export function SourcesApp() {
  const { prefs } = usePreferencesData();
  const { updatePrefs: setSharedPrefs } = usePreferencesActions();
  const view = prefs ?? DEFAULT_PREFS;
  const ready = prefs !== null;
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("all");
  const [sort, setSort] = useState<SortMode>("featured");
  const [language, setLanguage] = useState("all");
  const [region, setRegion] = useState("all");
  const [sourceType, setSourceType] = useState("all");
  const [cadence, setCadence] = useState("all");
  const [advancedFiltersOpen, setAdvancedFiltersOpen] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);

  const updatePrefs = (update: (current: UserPrefs) => UserPrefs) => {
    setSharedPrefs(update);
  };

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return SOURCE_CATALOG.filter((source) => {
      if (!matchesCategory(source, category)) return false;
      if (language !== "all" && source.language !== language) return false;
      if (region !== "all" && source.region !== region) return false;
      if (sourceType !== "all" && source.sourceType !== sourceType) return false;
      if (cadence !== "all" && source.cadence !== cadence) return false;
      if (!needle) return true;
      return [
        source.name,
        source.description,
        source.region,
        source.language,
        source.sourceType,
        ...source.topics,
        ...source.tags,
      ].some((value) => value.toLowerCase().includes(needle));
    }).sort((a, b) => compareSources(a, b, sort, view));
  }, [view, query, category, language, region, sourceType, cadence, sort]);

  const enabled = ready ? new Set(prefs.sourceOrder) : new Set<string>();
  const hydrated = useSyncExternalStore(() => () => {}, () => true, () => false);
  const directoryRef = useRef<HTMLOListElement>(null);
  const [directoryScrollMargin, setDirectoryScrollMargin] = useState(0);
  const virtualizeDirectory = hydrated && filtered.length > DIRECTORY_VIRTUALIZE_THRESHOLD;

  useLayoutEffect(() => {
    if (!virtualizeDirectory || !directoryRef.current) return;
    const top = directoryRef.current.getBoundingClientRect().top + window.scrollY;
    setDirectoryScrollMargin((current) => (Math.abs(current - top) < 1 ? current : top));
  }, [virtualizeDirectory, filtered.length]);

  const virtualizer = useWindowVirtualizer({
    count: virtualizeDirectory ? filtered.length : 0,
    estimateSize: () => DIRECTORY_ESTIMATED_ROW_HEIGHT,
    overscan: DIRECTORY_OVERSCAN_ROWS,
    scrollMargin: directoryScrollMargin,
    initialOffset: 0,
    initialRect: { width: 1000, height: 1600 },
    getItemKey: (index) => filtered[index]?.id ?? index,
  });

  const renderDirectoryRow = (
    source: SourceDef,
    index: number,
    measureRef?: (element: HTMLElement | null) => void,
    rowStart?: number,
  ) => {
    const isEnabled = ready ? enabled.has(source.id) : view.sourceOrder.includes(source.id);
    const rating = view.sourceRatings[source.id] ?? 0;
    const style = rowStart === undefined
      ? undefined
      : { position: "absolute" as const, top: 0, left: 0, width: "100%", transform: `translateY(${rowStart}px)` };
    return (
      <li key={source.id} ref={measureRef} data-index={index} style={style} className={isEnabled ? "is-added" : undefined}>
        <span className="source-directory-rank">{String(index + 1).padStart(2, "0")}</span>
        <div className="source-directory-main">
          <div className="source-directory-title">
            <h2>
              <button type="button" className="source-directory-name" aria-haspopup="dialog" onClick={() => setDetailId(source.id)}>{source.name}</button>
            </h2>
            <span>{source.region} · {source.language}</span>
          </div>
          <p>{source.description}</p>
          <div className="source-directory-tags">
            {source.topics.slice(0, 3).map((topic) => <button key={topic} type="button" onClick={() => setCategory(topic)}>{topic}</button>)}
            {source.tags.slice(0, 2).map((tag) => <span key={tag}>#{tag}</span>)}
          </div>
        </div>
        <div className="source-directory-meta">
          <span className="feed-ready"><i aria-hidden="true" /> Feed available</span>
          <span>{source.cadence} · {source.depth}</span>
          <div className="source-directory-rating">
            <span>Your rating</span>
            <fieldset disabled={!ready}>
              <StarRating size="compact" value={rating} onChange={(value) => rateSource(source.id, value)} label={`Your rating for ${source.name}`} />
            </fieldset>
          </div>
        </div>
        <div className="source-directory-actions">
          <button
            type="button"
            className={isEnabled ? "is-added" : undefined}
            aria-disabled={!ready}
            onClick={() => toggleSource(source.id)}
          >
            {isEnabled ? "Added ✓" : "+ Add"}
          </button>
          <a href={source.homeUrl} target="_blank" rel="noreferrer">Preview ↗<ExternalLinkHint /></a>
        </div>
      </li>
    );
  };
  const activeFilterCount = [language, region, sourceType, cadence].filter(
    (value) => value !== "all"
  ).length;

  const detailSource = detailId ? SOURCE_CATALOG.find((source) => source.id === detailId) : undefined;

  const toggleSource = (id: string) => {
    if (!ready) return;
    updatePrefs((current) => {
      const isEnabled = current.sourceOrder.includes(id);
      if (!isEnabled) {
        return {
          ...current,
          sourceOrder: [...current.sourceOrder, id],
          hiddenSources: current.hiddenSources.filter((sourceId) => sourceId !== id),
        };
      }
      const sourceWeights = { ...current.sourceWeights };
      delete sourceWeights[id];
      return {
        ...current,
        sourceOrder: current.sourceOrder.filter((sourceId) => sourceId !== id),
        hiddenSources: current.hiddenSources.filter((sourceId) => sourceId !== id),
        sourceWeights,
      };
    });
  };

  const rateSource = (id: string, rating: number) => {
    if (!ready) return;
    updatePrefs((current) => {
      const sourceRatings = { ...current.sourceRatings };
      if (rating === 0) delete sourceRatings[id];
      else sourceRatings[id] = rating;
      return { ...current, sourceRatings };
    });
  };

  return (
    <AppShell section="sources">
      <div className="discover-page">
      <Suspense fallback={null}>
        <SearchQuerySync onInitialQuery={setQuery} />
      </Suspense>
      <SourcesCategoryHub category={category} onSelect={setCategory} />
      <section className="discover-toolbar" aria-label="Search and add sources">
        <label className="discover-search">
          <span>Search</span>
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Source, topic, tag, or region"
          />
        </label>
        <label className="discover-sort">
          <span>Sort</span>
          <select
            value={sort}
            onChange={(event) => setSort(event.target.value as SortMode)}
            title={SORT_EXPLANATIONS[sort]}
          >
            {SORT_OPTIONS.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
          </select>
        </label>
        <Suspense fallback={<AddSourceForm prefs={view} onChange={setSharedPrefs} />}>
          <AddSourceFromSearch prefs={view} onChange={setSharedPrefs} />
        </Suspense>
      </section>
      <OpmlControls prefs={view} onChange={setSharedPrefs} disabled={!ready} />

      <button
        type="button"
        className="discover-filters-toggle"
        aria-expanded={advancedFiltersOpen}
        aria-controls="advanced-source-filters"
        onClick={() => setAdvancedFiltersOpen((open) => !open)}
      >
        Advanced filters{activeFilterCount ? ` · ${activeFilterCount} active` : ""}
      </button>

      <div className="discover-workspace">
        <aside id="advanced-source-filters" className={`discover-filters${advancedFiltersOpen ? " is-open" : ""}`}>
          <div>
            <strong>Filters</strong>
            <span>{activeFilterCount || "—"}</span>
          </div>
          <label><span>Language</span><select value={language} onChange={(event) => setLanguage(event.target.value)}><option value="all">All languages</option>{LANGUAGES.map((value) => <option key={value}>{value}</option>)}</select></label>
          <label><span>Region</span><select value={region} onChange={(event) => setRegion(event.target.value)}><option value="all">All regions</option>{REGIONS.map((value) => <option key={value}>{value}</option>)}</select></label>
          <label><span>Source type</span><select value={sourceType} onChange={(event) => setSourceType(event.target.value)}><option value="all">All types</option>{SOURCE_TYPES.map((value) => <option key={value} value={value}>{value.replace("-", " ")}</option>)}</select></label>
          <label><span>Update cadence</span><select value={cadence} onChange={(event) => setCadence(event.target.value)}><option value="all">Any cadence</option><option value="live">Live</option><option value="daily">Daily</option><option value="weekly">Weekly</option></select></label>
          <button
            type="button"
            disabled={!activeFilterCount}
            onClick={() => { setLanguage("all"); setRegion("all"); setSourceType("all"); setCadence("all"); }}
          >Clear filters</button>
          <p>{ready ? enabled.size : view.sourceOrder.length} sources in your reader.</p>
        </aside>

        <section className="discover-results" aria-live="polite">
          <header>
            <p><strong>{filtered.length}</strong> {filtered.length === 1 ? "source" : "sources"}</p>
            <p>Community ratings need a sign-in · Directory ranks are editorial</p>
          </header>
          {filtered.length ? (
            virtualizeDirectory ? (
              <ol
                ref={directoryRef}
                className="source-directory"
                style={{ height: `${virtualizer.getTotalSize()}px`, position: "relative" }}
              >
                {virtualizer.getVirtualItems().map((row) => {
                  const source = filtered[row.index];
                  if (!source) return null;
                  return renderDirectoryRow(
                    source,
                    row.index,
                    virtualizer.measureElement,
                    row.start - virtualizer.options.scrollMargin,
                  );
                })}
              </ol>
            ) : (
              <ol ref={directoryRef} className="source-directory">
                {filtered.map((source, index) => renderDirectoryRow(source, index))}
              </ol>
            )
          ) : (
            <div className="discover-empty">
              <h2>No matching sources.</h2>
              <p>Try a broader category or clear one of the directory filters.</p>
            </div>
          )}
        </section>
      </div>
      </div>
      {detailSource ? (
        <SourceDetail
          source={detailSource}
          isAdded={ready ? enabled.has(detailSource.id) : view.sourceOrder.includes(detailSource.id)}
          rating={view.sourceRatings[detailSource.id] ?? 0}
          onToggle={() => toggleSource(detailSource.id)}
          onRate={(value) => rateSource(detailSource.id, value)}
          onClose={() => setDetailId(null)}
        />
      ) : null}
    </AppShell>
  );
}
