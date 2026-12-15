import type { WatchMatch } from "@/hooks/useReaderResults";
import type { SourceFeed } from "@/lib/types";

export function ReaderFeedback({
  statusText,
  loading,
  refreshing,
  activeCategories,
  clearCategories,
  search,
  matchCount,
  matchSourceCount,
  hiddenSeenCount,
  hideSeen,
  onShowRead,
  watchMatches,
  canSaveWatch,
  onSaveWatch,
  onSelectWatch,
  onRemoveWatch,
  error,
  refresh,
  failedSources,
}: {
  statusText: string;
  loading: boolean;
  refreshing: boolean;
  activeCategories: string[];
  clearCategories: () => void;
  search: string;
  matchCount: number;
  matchSourceCount: number;
  hiddenSeenCount?: number;
  hideSeen?: boolean;
  onShowRead?: () => void;
  watchMatches?: WatchMatch[];
  canSaveWatch?: boolean;
  onSaveWatch?: () => void;
  onSelectWatch?: (term: string) => void;
  onRemoveWatch?: (term: string) => void;
  error: string | null;
  refresh: () => void;
  failedSources: SourceFeed[];
}) {
  const normalizedSearch = search.trim().toLowerCase();

  return (
    <>
      <p className="feed-status" role="status" aria-live="polite" aria-atomic="true">
        <span>{statusText}</span>
        {loading || refreshing ? <span className="status-working">Loading next batch…</span> : null}
        {activeCategories.length ? (
          <span>
            Filtered to {activeCategories.join(", ")} ·{" "}
            <button type="button" onClick={clearCategories}>
              clear
            </button>
          </span>
        ) : null}
        {search.trim() ? (
          <span>
            {matchCount} shown across {matchSourceCount} sources
            {canSaveWatch && onSaveWatch ? (
              <>
                {" · "}
                <button type="button" onClick={onSaveWatch}>
                  + save watch
                </button>
              </>
            ) : null}
          </span>
        ) : null}
        {hideSeen && hiddenSeenCount && hiddenSeenCount > 0 ? (
          <span>
            {hiddenSeenCount} read hidden
            {onShowRead ? (
              <>
                {" · "}
                <button type="button" onClick={onShowRead}>
                  show
                </button>
              </>
            ) : null}
          </span>
        ) : null}
      </p>
      {watchMatches && watchMatches.length > 0 ? (
        <div className="watch-strip" role="group" aria-label="Saved keyword watches">
          <span className="watch-strip-label">Watches</span>
          {watchMatches.map((watch) => {
            const active = normalizedSearch === watch.term.toLowerCase();
            return (
              <span key={watch.term} className={`watch-chip${active ? " is-active" : ""}`}>
                <button
                  type="button"
                  className="watch-chip-select"
                  aria-pressed={active}
                  onClick={() => onSelectWatch?.(active ? "" : watch.term)}
                >
                  {watch.term} ({watch.count})
                </button>
                {onRemoveWatch ? (
                  <button
                    type="button"
                    className="watch-chip-remove"
                    aria-label={`Remove watch ${watch.term}`}
                    onClick={() => onRemoveWatch(watch.term)}
                  >
                    ×
                  </button>
                ) : null}
              </span>
            );
          })}
        </div>
      ) : null}
      {error ? (
        <p className="banner-error" role="alert">
          {error}{" "}
          <button type="button" onClick={refresh}>
            Try again
          </button>
        </p>
      ) : null}
      {failedSources.length > 0 ? (
        <details className="feed-failures">
          <summary>
            {failedSources.length} {failedSources.length === 1 ? "source" : "sources"} unavailable right now
          </summary>
          <ul>
            {failedSources.map((source) => (
              <li key={source.id}>
                {source.name} — {source.error}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </>
  );
}
