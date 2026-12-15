"use client";

import { useMemo } from "react";
import { visibleSourceIds } from "@/lib/feeds/feedQuery";
import { countMatches, filterSources } from "@/lib/feeds/search";
import type { Topic } from "@/lib/feeds/sources";
import type { SourceFeed, UserPrefs } from "@/lib/types";

export interface WatchMatch {
  term: string;
  count: number;
}

export function useReaderResults({
  sources,
  scopedSources,
  search,
  prefs,
  topic,
  loading,
  seenIds,
}: {
  sources: SourceFeed[];
  scopedSources: SourceFeed[];
  search: string;
  prefs: UserPrefs | null;
  topic: Topic;
  loading: boolean;
  seenIds?: Set<string>;
}) {
  const hideSeen = Boolean(prefs?.hideSeen);

  const { unseenScoped, hiddenSeenCount } = useMemo(() => {
    if (!hideSeen || !seenIds || seenIds.size === 0) {
      return { unseenScoped: scopedSources, hiddenSeenCount: 0 };
    }
    let hidden = 0;
    const filtered: SourceFeed[] = [];
    for (const source of scopedSources) {
      const remaining = source.articles.filter((article) => !seenIds.has(article.id));
      hidden += source.articles.length - remaining.length;
      if (remaining.length > 0 || source.error) {
        filtered.push(
          remaining.length === source.articles.length
            ? source
            : { ...source, articles: remaining }
        );
      }
    }
    return { unseenScoped: filtered, hiddenSeenCount: hidden };
  }, [scopedSources, hideSeen, seenIds]);

  const visible = useMemo(
    () => filterSources(unseenScoped, search),
    [unseenScoped, search]
  );
  const totalCount = useMemo(
    () => sources.reduce((count, source) => count + source.articles.length, 0),
    [sources]
  );
  const matchCount = useMemo(
    () => countMatches(unseenScoped, search),
    [unseenScoped, search]
  );
  const matchSourceCount = useMemo(
    () => visible.filter((source) => source.articles.length > 0).length,
    [visible]
  );
  const failedSources = useMemo(
    () => sources.filter((source) => Boolean(source.error)),
    [sources]
  );

  const watchMatches = useMemo<WatchMatch[]>(() => {
    const watches = prefs?.keywordWatches ?? [];
    if (!watches.length) return [];
    return watches.map((term) => ({
      term,
      count: countMatches(unseenScoped, term),
    }));
  }, [prefs?.keywordWatches, unseenScoped]);

  const configuredSourceCount = prefs
    ? visibleSourceIds(prefs.sourceOrder, new Set(prefs.hiddenSources), topic).length
    : 0;
  const loadedSourceCount = sources.length - failedSources.length;
  // Lead with what loaded; unavailable sources get a quiet disclosure in
  // ReaderFeedback and an inline note on their own column, not the headline.
  const statusText = `${totalCount} ${totalCount === 1 ? "story" : "stories"} from ${loadedSourceCount} ${loadedSourceCount === 1 ? "source" : "sources"}`;

  const emptyMessage = useMemo(() => {
    if (!prefs) return undefined;
    const hidden = new Set(prefs.hiddenSources);
    const remaining = visibleSourceIds(prefs.sourceOrder, hidden, topic);
    if (
      sources.length === 0 &&
      prefs.sourceOrder.length > 0 &&
      prefs.sourceOrder.every((id) => hidden.has(id))
    ) {
      return "All sources are hidden. Open Settings → Sources.";
    }
    if (sources.length === 0 && prefs.sourceOrder.length === 0 && !loading) {
      return "No sources enabled. Open Settings → Sources.";
    }
    if (sources.length === 0 && topic !== "all" && remaining.length === 0 && !loading) {
      return `No visible sources for “${topic}”. Adjust Sources in Settings.`;
    }
    if (search.trim()) {
      return "No sources match this search. Try different keywords or clear.";
    }
    if (hideSeen && hiddenSeenCount > 0 && visible.length === 0) {
      return "All loaded stories are marked read. Show read stories or refresh.";
    }
    if (!loading && sources.length === 0) {
      return "No sources loaded yet. Try Refresh.";
    }
    return undefined;
  }, [prefs, topic, search, loading, sources.length, hideSeen, hiddenSeenCount, visible.length]);

  return {
    visible,
    totalCount,
    matchCount,
    matchSourceCount,
    failedSources,
    configuredSourceCount,
    statusText,
    emptyMessage,
    hiddenSeenCount,
    watchMatches,
  };
}
