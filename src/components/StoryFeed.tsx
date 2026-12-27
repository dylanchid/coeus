"use client";

import { memo, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useWindowVirtualizer } from "@tanstack/react-virtual";
import { formatEngagement } from "@/lib/conversations/engagement";
import { rankStories, type RankingReason } from "@/lib/feeds/ranking";
import { compileHighlightRegex, splitHighlightParts } from "@/lib/feeds/search";
import type {
  Article,
  HomeViewId,
  KeywordRule,
  SourceFeed,
  StoryRepresentationId,
} from "@/lib/types";
import { ExternalLinkHint } from "./ExternalLinkHint";

type Story = {
  key: string;
  article: Article;
  sourceId: string;
  sourceName: string;
  sourceTopic: string;
  sourceHomeUrl?: string;
  sourceIndex: number;
  articleIndex: number;
  score?: number;
  reasons?: RankingReason[];
  matchedTerms?: string[];
};

type Props = {
  sources: SourceFeed[];
  view: Exclude<HomeViewId, "grid">;
  representation: StoryRepresentationId;
  highlightQuery: string;
  keywordRules: KeywordRule[];
  sourceWeights: Record<string, number>;
  emptyMessage?: string;
  savedArticleIds: Set<string>;
  seenArticleIds?: Set<string>;
  onToggleSeen?: (articleId: string) => void;
  onSave: (article: Article, sourceName: string, topic: string) => void;
  onShare: (article: Article, sourceName: string, topic: string) => void;
  onOpen: (article: Article, sourceName: string, sourceHomeUrl: string | undefined, sourceTopic: string) => void;
};

function storyTime(story: Story): number {
  if (!story.article.publishedAt) return Number.NEGATIVE_INFINITY;
  const time = Date.parse(story.article.publishedAt);
  return Number.isNaN(time) ? Number.NEGATIVE_INFINITY : time;
}

function compareRecent(a: Story, b: Story): number {
  return (
    storyTime(b) - storyTime(a) ||
    a.sourceIndex - b.sourceIndex ||
    a.articleIndex - b.articleIndex ||
    a.key.localeCompare(b.key)
  );
}

function flatten(sources: SourceFeed[]): Story[] {
  return sources.flatMap((source, sourceIndex) =>
    source.error
      ? []
      : source.articles.map((article, articleIndex) => ({
          key: `${source.id}:${article.id}`,
          article,
          sourceId: source.id,
          sourceName: source.name,
          sourceTopic: source.topic,
          sourceHomeUrl: source.homeUrl,
          sourceIndex,
          articleIndex,
        }))
  );
}

/** Strict global recency ordering used by Focus. */
export function sortStoriesByRecency(sources: SourceFeed[]): Story[] {
  return flatten(sources).sort(compareRecent);
}

/**
 * Top is deliberately score-free: rotate categories, then sources within each
 * category, while taking each source's newest remaining story.
 */
export function balanceStories(sources: SourceFeed[]): Story[] {
  const stories = flatten(sources);
  const topics = [...new Set(stories.map((story) => story.sourceTopic))].sort();
  const queues = new Map<string, Story[]>();
  const sourcesByTopic = new Map<string, string[]>();

  for (const story of stories) {
    const queue = queues.get(story.sourceId) ?? [];
    queue.push(story);
    queues.set(story.sourceId, queue);
    const ids = sourcesByTopic.get(story.sourceTopic) ?? [];
    if (!ids.includes(story.sourceId)) ids.push(story.sourceId);
    sourcesByTopic.set(story.sourceTopic, ids);
  }
  for (const queue of queues.values()) queue.sort(compareRecent);

  const sourceCursor = new Map(topics.map((topic) => [topic, 0]));
  const queueCursor = new Map<string, number>();
  const result: Story[] = [];
  while (result.length < stories.length) {
    let added = false;
    for (const topic of topics) {
      const ids = sourcesByTopic.get(topic) ?? [];
      if (!ids.length) continue;
      const start = sourceCursor.get(topic) ?? 0;
      for (let offset = 0; offset < ids.length; offset += 1) {
        const index = (start + offset) % ids.length;
        const sourceId = ids[index]!;
        const queue = queues.get(sourceId)!;
        const head = queueCursor.get(sourceId) ?? 0;
        const story = queue[head];
        if (!story) continue;
        queueCursor.set(sourceId, head + 1);
        result.push(story);
        sourceCursor.set(topic, (index + 1) % ids.length);
        added = true;
        break;
      }
    }
    if (!added) break;
  }
  return result;
}

function highlightWithRegex(text: string, re: RegExp | null) {
  if (!re) return text;
  return splitHighlightParts(text, re).map((part, index) =>
    part.match ? (
      <mark key={index}>{part.text}</mark>
    ) : (
      <span key={index}>{part.text}</span>
    )
  );
}

const STORY_VIRTUALIZE_THRESHOLD = 40;
const STORY_ESTIMATED_ROW_HEIGHT = 120;
const STORY_OVERSCAN_ROWS = 6;

function StoryFeedInner({
  sources,
  view,
  representation,
  highlightQuery,
  keywordRules,
  sourceWeights,
  emptyMessage,
  savedArticleIds,
  seenArticleIds,
  onToggleSeen,
  onSave,
  onShare,
  onOpen,
}: Props) {
  const stories = useMemo(
    () =>
      view === "focus"
        ? sortStoriesByRecency(sources)
        : view === "ranked"
          ? rankStories(sources, keywordRules, sourceWeights)
          : balanceStories(sources),
    [sources, view, keywordRules, sourceWeights]
  );
  const detailed = representation === "detailed";
  const queryTerms = useMemo(
    () => highlightQuery.trim().split(/\s+/).filter(Boolean),
    [highlightQuery]
  );
  const highlightRegexByStory = useMemo(() => {
    const compiled = new Map<string, RegExp | null>();
    const perStory = new Map<string, RegExp | null>();
    for (const story of stories) {
      const matched = story.matchedTerms ?? [];
      const cacheKey = matched.length ? matched.join("\0") : "";
      let re = compiled.get(cacheKey);
      if (re === undefined) {
        re = compileHighlightRegex([...queryTerms, ...matched]);
        compiled.set(cacheKey, re);
      }
      perStory.set(story.key, re);
    }
    return perStory;
  }, [stories, queryTerms]);

  const listRef = useRef<HTMLOListElement>(null);
  const [scrollMargin, setScrollMargin] = useState(0);
  const virtualized = stories.length > STORY_VIRTUALIZE_THRESHOLD;

  useLayoutEffect(() => {
    if (!virtualized || !listRef.current) return;
    const top = listRef.current.getBoundingClientRect().top + window.scrollY;
    setScrollMargin((current) => (Math.abs(current - top) < 1 ? current : top));
  }, [virtualized, stories.length]);

  const virtualizer = useWindowVirtualizer({
    count: virtualized ? stories.length : 0,
    estimateSize: () => STORY_ESTIMATED_ROW_HEIGHT,
    overscan: STORY_OVERSCAN_ROWS,
    scrollMargin,
    initialOffset: 0,
    initialRect: { width: 1000, height: 1600 },
    getItemKey: (index) => stories[index]?.key ?? index,
  });

  if (!stories.length) {
    return (
      <p className="empty-grid">
        {emptyMessage ?? "No stories are available for this selection."}
      </p>
    );
  }

  const renderStoryRow = (
    story: Story,
    index: number,
    measureRef?: (element: HTMLElement | null) => void,
    rowStart?: number,
  ) => {
    const engagement = story.article.engagement
      ? formatEngagement(story.article.engagement)
      : null;
    const highlightRe = highlightRegexByStory.get(story.key) ?? null;
    const isSeen = seenArticleIds?.has(story.article.id) ?? false;
    const style = rowStart === undefined
      ? undefined
      : { position: "absolute" as const, top: 0, left: 0, width: "100%", transform: `translateY(${rowStart}px)` };
    return (
      <li key={story.key} ref={measureRef} data-index={index} style={style} className={`story-item${isSeen ? " is-seen" : ""}`}>
        <div className="story-meta">
          {story.sourceHomeUrl ? (
            <a href={story.sourceHomeUrl} target="_blank" rel="noreferrer">
              {story.sourceName}<ExternalLinkHint />
            </a>
          ) : (
            <span>{story.sourceName}</span>
          )}
          <span aria-hidden="true"> · </span>
          <span>{story.sourceTopic}</span>
          {story.article.ageLabel ? (
            <><span aria-hidden="true"> · </span><span>{story.article.ageLabel}</span></>
          ) : null}
          {detailed && story.article.author ? (
            <><span aria-hidden="true"> · </span><span>{story.article.author}</span></>
          ) : null}
          {detailed && engagement ? (
            <><span aria-hidden="true"> · </span><span>{engagement}</span></>
          ) : null}
          {view === "ranked" ? (
            <>
              <span aria-hidden="true"> · </span>
              <strong className="story-score">Score {story.score ?? 0}</strong>
              <details className="story-rank-details">
                <summary>Why this score</summary>
                <span>{(story.reasons ?? []).map((reason, reasonIndex) => (
                  <span key={`${reason.label}:${reasonIndex}`}>
                    {reasonIndex ? <span aria-hidden="true"> · </span> : null}
                    {reason.label} {reason.points > 0 ? "+" : ""}{reason.points}
                  </span>
                ))}</span>
              </details>
            </>
          ) : null}
        </div>
        <h2 className="story-title">
          <a href={story.article.url} target="_blank" rel="noreferrer" onClick={(event) => {
            if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            onOpen(story.article, story.sourceName, story.sourceHomeUrl, story.sourceTopic);
          }}>
            {highlightWithRegex(story.article.title, highlightRe)}<ExternalLinkHint />
          </a>
        </h2>
        {detailed && story.article.summary ? (
          <p className="story-summary">
            {highlightWithRegex(story.article.summary, highlightRe)}
          </p>
        ) : null}
        <span className="story-actions">
          {onToggleSeen ? (
            <button
              type="button"
              className="story-save story-seen-btn"
              aria-pressed={isSeen}
              onClick={() => onToggleSeen(story.article.id)}
            >
              {isSeen ? "mark unread" : "mark read"}
            </button>
          ) : null}
          <button
            type="button"
            className="story-save"
            aria-pressed={savedArticleIds.has(story.article.id)}
            onClick={() => onSave(story.article, story.sourceName, story.sourceTopic)}
            disabled={savedArticleIds.has(story.article.id)}
          >
            {savedArticleIds.has(story.article.id) ? "saved to archive" : "+ save to archive"}
          </button>
          <button type="button" className="story-save" onClick={() => onShare(story.article, story.sourceName, story.sourceTopic)}>share ↗</button>
        </span>
      </li>
    );
  };

  return (
    <section className={`story-feed is-${representation}`} aria-label={`${view === "top" ? "Top" : view === "focus" ? "Focus" : "Ranked"} stories`}>
      <p className="story-method">
        {view === "top"
          ? "Balanced Top: recent stories rotate across categories, then sources. No popularity score or hidden ranking."
          : view === "focus"
            ? "Focus: every story is ordered by published time, newest first."
            : "Ranked: keyword relevance, source preference, recency, normalized engagement, and diversity. Every point is shown below."}
      </p>
      {virtualized ? (
        <ol
          ref={listRef}
          className="story-list"
          style={{ height: `${virtualizer.getTotalSize()}px`, position: "relative" }}
        >
          {virtualizer.getVirtualItems().map((row) => {
            const story = stories[row.index];
            if (!story) return null;
            return renderStoryRow(
              story,
              row.index,
              virtualizer.measureElement,
              row.start - virtualizer.options.scrollMargin,
            );
          })}
        </ol>
      ) : (
        <ol ref={listRef} className="story-list">
          {stories.map((story, index) => renderStoryRow(story, index))}
        </ol>
      )}
    </section>
  );
}

export const StoryFeed = memo(StoryFeedInner);
