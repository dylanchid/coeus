"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { useWindowVirtualizer } from "@tanstack/react-virtual";
import Link from "next/link";
import { notifyNotificationsRead } from "./NotificationsButton";
import type { NotificationItem, NotificationPage } from "@/lib/notifications/notifications";

const DATE_FORMAT = new Intl.DateTimeFormat("en-CA", { timeZone: "UTC" });
const VIRTUALIZE_THRESHOLD = 40;
const ESTIMATED_ROW_HEIGHT = 64;
const OVERSCAN_ROWS = 5;

function formatNotificationDate(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso.slice(0, 10) : DATE_FORMAT.format(date);
}

function eventCopy(item: NotificationItem) {
  const actor = item.actor ? `@${item.actor.handle}` : "Someone";
  const verb = item.kind === "like" ? "liked" : item.kind === "reply" ? "replied to" : "reposted";
  if (item.kind === "follow") return <><strong>{actor}</strong> followed you.</>;
  const noun = item.targetType === "collection" ? "collection" : "post";
  return (
    <>
      <strong>{actor}</strong> {verb} your {noun}{" "}
      {item.target ? <Link href={item.target.href}>{item.target.label}</Link> : null}.
    </>
  );
}

function NotificationRow({
  item,
  measureRef,
  rowIndex,
  rowStart,
}: {
  item: NotificationItem;
  measureRef?: (element: HTMLElement | null) => void;
  rowIndex?: number;
  rowStart?: number;
}) {
  const style = rowStart === undefined
    ? undefined
    : { position: "absolute" as const, top: 0, left: 0, width: "100%", transform: `translateY(${rowStart}px)` };
  return (
    <li
      ref={measureRef}
      data-index={rowIndex}
      style={style}
      className={`notification-row${item.readAt ? " is-read" : " is-unread"}`}
    >
      <p className="notification-copy">{eventCopy(item)}</p>
      <time dateTime={item.createdAt}>{formatNotificationDate(item.createdAt)}</time>
    </li>
  );
}

export function NotificationsInbox({ initialPage }: { initialPage: NotificationPage }) {
  const [items, setItems] = useState(initialPage.items);
  const [nextCursor, setNextCursor] = useState(initialPage.nextCursor);
  const [hasMore, setHasMore] = useState(initialPage.hasMore);
  const [unreadCount, setUnreadCount] = useState(initialPage.unreadCount);
  const [pending, setPending] = useState<"read" | "more" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const listRef = useRef<HTMLOListElement>(null);
  const [scrollMargin, setScrollMargin] = useState(0);
  const virtualized = items.length > VIRTUALIZE_THRESHOLD;

  useLayoutEffect(() => {
    if (!virtualized || !listRef.current) return;
    const top = listRef.current.getBoundingClientRect().top + window.scrollY;
    setScrollMargin((current) => (Math.abs(current - top) < 1 ? current : top));
  }, [virtualized, items.length]);

  const virtualizer = useWindowVirtualizer({
    count: virtualized ? items.length : 0,
    estimateSize: () => ESTIMATED_ROW_HEIGHT,
    overscan: OVERSCAN_ROWS,
    scrollMargin,
    initialOffset: 0,
    initialRect: { width: 1000, height: 1600 },
    getItemKey: (index) => items[index]?.id ?? index,
  });

  const markRead = async () => {
    if (!unreadCount || pending) return;
    setPending("read");
    setError(null);
    try {
      const response = await fetch("/api/notifications", { method: "POST", credentials: "same-origin" });
      if (!response.ok) throw new Error("request failed");
      const body = (await response.json()) as { unreadCount?: unknown };
      setItems((current) => current.map((item) => ({ ...item, readAt: item.readAt ?? new Date().toISOString() })));
      setUnreadCount(typeof body.unreadCount === "number" ? body.unreadCount : 0);
      notifyNotificationsRead();
    } catch {
      setError("Notifications could not be marked read. Try again.");
    } finally {
      setPending(null);
    }
  };

  const loadMore = async () => {
    if (!nextCursor || pending) return;
    setPending("more");
    setError(null);
    try {
      const response = await fetch(`/api/notifications?limit=20&cursor=${encodeURIComponent(nextCursor)}`, { credentials: "same-origin", cache: "no-store" });
      if (!response.ok) throw new Error("request failed");
      const body = (await response.json()) as { notifications: NotificationItem[]; nextCursor: string | null; hasMore: boolean; unreadCount: number };
      setItems((current) => {
        const seen = new Set(current.map((item) => item.id));
        const additions = body.notifications.filter((item) => !seen.has(item.id));
        return additions.length ? [...current, ...additions] : current;
      });
      setNextCursor(body.nextCursor);
      setHasMore(body.hasMore);
      setUnreadCount(body.unreadCount);
    } catch {
      setError("More notifications could not be loaded. Try again.");
    } finally {
      setPending(null);
    }
  };

  return (
    <section className="notifications-inbox" aria-labelledby="notifications-heading">
      <div className="notifications-toolbar">
        <p className="notifications-count">{unreadCount ? `${unreadCount} unread` : "All caught up"}</p>
        <button type="button" className="notifications-read-button" onClick={() => void markRead()} disabled={!unreadCount || pending !== null}>
          {pending === "read" ? "Marking read…" : "Mark all as read"}
        </button>
      </div>
      {error ? <p className="notifications-error" role="alert">{error}</p> : null}
      {items.length ? (
        virtualized ? (
          <ol
            ref={listRef}
            className="notification-list"
            style={{ height: `${virtualizer.getTotalSize()}px`, position: "relative" }}
          >
            {virtualizer.getVirtualItems().map((row) => {
              const item = items[row.index];
              if (!item) return null;
              return (
                <NotificationRow
                  key={item.id}
                  item={item}
                  measureRef={virtualizer.measureElement}
                  rowIndex={row.index}
                  rowStart={row.start - virtualizer.options.scrollMargin}
                />
              );
            })}
          </ol>
        ) : (
          <ol ref={listRef} className="notification-list">
            {items.map((item) => (
              <NotificationRow key={item.id} item={item} />
            ))}
          </ol>
        )
      ) : (
        <p className="notifications-empty">Nothing here yet. New follows and conversation activity will appear here.</p>
      )}
      {hasMore ? (
        <button type="button" className="notifications-more" onClick={() => void loadMore()} disabled={pending !== null}>
          {pending === "more" ? "Loading…" : "Load older notifications"}
        </button>
      ) : null}
    </section>
  );
}
