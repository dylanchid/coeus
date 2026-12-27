"use client";

import Link from "next/link";
import { memo, useMemo, useState } from "react";
import { isCollectionSourceId, parseCollectionSourceId } from "@/lib/feeds/collectionSource";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { formatEngagement } from "@/lib/conversations/engagement";
import { compileHighlightRegex, splitHighlightParts } from "@/lib/feeds/search";
import type { Article, SourceFeed } from "@/lib/types";
import { ExternalLinkHint } from "./ExternalLinkHint";

type Props = {
  source: SourceFeed;
  highlightQuery: string;
  showSummaries: boolean;
  showAuthors: boolean;
  showAges: boolean;
  showEngagement: boolean;
  onRetry?: (sourceId: string) => Promise<void> | void;
  collapsed?: boolean;
  onToggleCollapse?: (sourceId: string) => void;
  savedArticleIds: Set<string>;
  seenArticleIds?: Set<string>;
  onToggleSeen?: (articleId: string) => void;
  onSave: (article: Article, sourceName: string, topic: string) => void;
  onShare: (article: Article, sourceName: string, topic: string) => void;
  onOpen: (article: Article, sourceName: string, sourceHomeUrl: string | undefined, sourceTopic: string) => void;
};

function EngagementChip({
  engagement,
}: {
  engagement: NonNullable<SourceFeed["articles"][number]["engagement"]>;
}) {
  const label = formatEngagement(engagement);
  if (!label) return null;
  const href = engagement.discussionUrl;
  if (href) {
    return (
      <a
        className="engagement"
        href={href}
        target="_blank"
        rel="noreferrer"
        title="Discussion"
      >
        {label}<ExternalLinkHint />
      </a>
    );
  }
  return <span className="engagement">{label}</span>;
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

function SourceColumnInner({
  source,
  highlightQuery,
  showSummaries,
  showAuthors,
  showAges,
  showEngagement,
  onRetry,
  collapsed = false,
  onToggleCollapse,
  savedArticleIds,
  seenArticleIds,
  onToggleSeen,
  onSave,
  onShare,
  onOpen,
}: Props) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: source.id });
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState<string | null>(null);

  const style = useMemo(
    () => ({
      transform: CSS.Transform.toString(transform),
      transition,
      opacity: isDragging ? 0.55 : 1,
    }),
    [transform, transition, isDragging]
  );

  const highlightRe = useMemo(() => {
    const terms = highlightQuery.trim().split(/\s+/).filter(Boolean);
    return compileHighlightRegex(terms);
  }, [highlightQuery]);
  const isCollectionColumn = source.kind === "collection" || isCollectionSourceId(source.id);
  const collectionSlug = isCollectionColumn ? parseCollectionSourceId(source.id) : null;

  const handleRetry = async () => {
    if (!onRetry || retrying) return;
    setRetrying(true);
    setRetryError(null);
    try {
      await onRetry(source.id);
    } catch {
      setRetryError("Retry failed. Check your connection and try again.");
    } finally {
      setRetrying(false);
    }
  };

  return (
    <section
      ref={setNodeRef}
      style={style}
      className={`source-col${isDragging ? " dragging" : ""}${collapsed ? " is-collapsed" : ""}`}
      data-source={source.id}
    >
      <header className="source-head">
        <button
          type="button"
          className="drag-handle"
          title="Drag to reorder"
          aria-label={`Reorder ${source.name}`}
          {...attributes}
          {...listeners}
        >
          ⋮⋮
        </button>
        {isCollectionColumn ? (
          <p className="source-collection-kicker" aria-hidden="true">[COLLECTION]</p>
        ) : null}
        <h3>
          {collectionSlug ? (
            <Link href={`/c/${collectionSlug}`}>{source.name}</Link>
          ) : source.homeUrl ? (
            <a href={source.homeUrl} target="_blank" rel="noreferrer">
              {source.name}<ExternalLinkHint />
            </a>
          ) : (
            source.name
          )}
        </h3>
        {collapsed ? (
          <span className="source-collapsed-count">{source.articles.length}</span>
        ) : null}
        {onToggleCollapse ? (
          <button
            type="button"
            className="source-collapse"
            aria-expanded={!collapsed}
            aria-label={collapsed ? `Expand ${source.name}` : `Collapse ${source.name}`}
            title={collapsed ? "Expand column" : "Collapse column"}
            onClick={() => onToggleCollapse(source.id)}
          >
            {collapsed ? "+" : "−"}
          </button>
        ) : null}
      </header>

      {collapsed ? null : <>
      {source.error ? (
        <p className="source-error">
          Couldn’t load feed: {source.error}
          {onRetry ? (
            <>
              {" "}
              <button
                type="button"
                className="source-retry"
                onClick={() => void handleRetry()}
                disabled={retrying}
              >
                {retrying ? "Retrying…" : "Retry"}
              </button>
            </>
          ) : null}
        </p>
      ) : null}

      {retryError ? (
        <p className="source-error" role="alert">
          {retryError}
        </p>
      ) : null}

      {!source.error && source.articles.length === 0 ? (
        <p className="source-empty">No matching articles.</p>
      ) : null}

      <ul>
        {source.articles.map((a) => {
          const isSeen = seenArticleIds?.has(a.id) ?? false;
          return (
          <li key={a.id} className={isSeen ? "is-seen" : undefined}>
            <a className="story-link" href={a.url} target="_blank" rel="noreferrer" onClick={(event) => {
              if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
              event.preventDefault();
              onOpen(a, source.name, source.homeUrl, source.topic);
            }}>
              {highlightRe ? highlightWithRegex(a.title, highlightRe) : a.title}<ExternalLinkHint />
            </a>
            <div className="story-row-meta">
              {showAges && a.ageLabel ? (
                <span className="age">{a.ageLabel}</span>
              ) : null}
              {showAuthors && a.author ? (
                <span className="author">{a.author}</span>
              ) : null}
              {showEngagement && a.engagement ? (
                <EngagementChip engagement={a.engagement} />
              ) : null}
              <span className="story-actions">
                {onToggleSeen ? (
                  <button
                    type="button"
                    className="story-save story-seen-btn"
                    aria-pressed={isSeen}
                    onClick={() => onToggleSeen(a.id)}
                  >
                    {isSeen ? "unread" : "read"}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="story-save"
                  aria-pressed={savedArticleIds.has(a.id)}
                  onClick={() => onSave(a, source.name, source.topic)}
                  disabled={savedArticleIds.has(a.id)}
                >
                  {savedArticleIds.has(a.id) ? "saved" : "+ save"}
                </button>
                <button type="button" className="story-save" onClick={() => onShare(a, source.name, source.topic)}>share ↗</button>
              </span>
            </div>
            {showSummaries && a.summary ? (
              <p className="summary">
                {highlightRe ? highlightWithRegex(a.summary, highlightRe) : a.summary}
              </p>
            ) : null}
          </li>
          );
        })}
      </ul>
      </>}
    </section>
  );
}

function setsEqualForSource(
  source: SourceFeed,
  prevSet: Set<string> | undefined,
  nextSet: Set<string> | undefined
): boolean {
  if (prevSet === nextSet) return true;
  if (!prevSet || !nextSet) return false;
  for (const article of source.articles) {
    if (prevSet.has(article.id) !== nextSet.has(article.id)) return false;
  }
  return true;
}

function sourceColumnPropsEqual(prev: Props, next: Props): boolean {
  return (
    prev.source === next.source &&
    prev.highlightQuery === next.highlightQuery &&
    prev.showSummaries === next.showSummaries &&
    prev.showAuthors === next.showAuthors &&
    prev.showAges === next.showAges &&
    prev.showEngagement === next.showEngagement &&
    prev.onRetry === next.onRetry &&
    prev.collapsed === next.collapsed &&
    prev.onToggleCollapse === next.onToggleCollapse &&
    prev.onToggleSeen === next.onToggleSeen &&
    prev.onSave === next.onSave &&
    prev.onShare === next.onShare &&
    prev.onOpen === next.onOpen &&
    setsEqualForSource(next.source, prev.savedArticleIds, next.savedArticleIds) &&
    setsEqualForSource(next.source, prev.seenArticleIds, next.seenArticleIds)
  );
}

export const SourceColumn = memo(SourceColumnInner, sourceColumnPropsEqual);
