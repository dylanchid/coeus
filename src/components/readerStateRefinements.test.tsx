import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import { JSDOM } from "jsdom";

const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  pretendToBeVisual: true,
  url: "http://localhost/",
});

Object.assign(globalThis, {
  window: dom.window,
  self: dom.window,
  document: dom.window.document,
  HTMLElement: dom.window.HTMLElement,
  Node: dom.window.Node,
  localStorage: dom.window.localStorage,
  IS_REACT_ACT_ENVIRONMENT: true,
});
Object.defineProperty(globalThis, "navigator", { configurable: true, value: dom.window.navigator });

await import("react");
const { cleanup, fireEvent, render, screen } = await import("@testing-library/react");
const { DEFAULT_PREFS } = await import("@/lib/prefs");
const { mergeFirstSignInPrefs, rebasePrefsDelta, toSyncedPrefs } = await import("@/lib/prefsSync");
const { markSeenRecords, pruneSeenRecords, toggleSeenRecord } = await import("@/lib/seenStories");
const { SourceColumn } = await import("./SourceColumn");
const { ReaderFeedback } = await import("./ReaderFeedback");

afterEach(() => {
  cleanup();
});

test("seenStories prunes expired records and toggles seen state", () => {
  const now = 1_700_000_000_000;
  const old = now - 15 * 24 * 60 * 60 * 1000;
  const pruned = pruneSeenRecords(
    [
      { id: "old", seenAt: old },
      { id: "fresh", seenAt: now - 1000 },
    ],
    now
  );
  assert.deepEqual(
    pruned.map((r) => r.id),
    ["fresh"]
  );

  const marked = markSeenRecords(pruned, ["a1", "fresh"], now);
  assert.equal(marked.length, 2);

  const toggledOff = toggleSeenRecord(marked, "a1", now);
  assert.deepEqual(
    toggledOff.map((r) => r.id),
    ["fresh"]
  );
});

test("prefsSync merges and rebases hideSeen, collapsedSources, and keywordWatches", () => {
  const remote = toSyncedPrefs({
    ...DEFAULT_PREFS,
    hideSeen: true,
    collapsedSources: ["hn"],
    keywordWatches: ["rust"],
  });
  const local = toSyncedPrefs({
    ...DEFAULT_PREFS,
    hideSeen: false,
    collapsedSources: ["verge"],
    keywordWatches: ["Rust", "sqlite"],
  });

  const merged = mergeFirstSignInPrefs(remote, local);
  assert.equal(merged.hideSeen, true);
  assert.deepEqual(merged.collapsedSources.sort(), ["hn", "verge"]);
  assert.deepEqual(merged.keywordWatches, ["rust", "sqlite"]);

  const base = toSyncedPrefs(DEFAULT_PREFS);
  const rebased = rebasePrefsDelta(
    base,
    toSyncedPrefs({ ...DEFAULT_PREFS, collapsedSources: ["hn"], keywordWatches: ["ai"] }),
    toSyncedPrefs({ ...DEFAULT_PREFS, hideSeen: true, collapsedSources: ["verge"] })
  );
  assert.equal(rebased.hideSeen, true);
  assert.deepEqual(rebased.collapsedSources.sort(), ["hn", "verge"]);
  assert.deepEqual(rebased.keywordWatches, ["ai"]);
});

test("SourceColumn collapses stories and toggles story read state", () => {
  const source = {
    id: "hn",
    name: "Hacker News",
    topic: "tech",
    homeUrl: "https://news.ycombinator.com",
    articles: [
      {
        id: "s1",
        sourceId: "hn",
        title: "First story",
        url: "https://example.com/1",
        summary: "",
        author: "",
        publishedAt: null,
        ageLabel: "1h",
      },
    ],
  };

  let collapsedId = "";
  let toggledStoryId = "";
  const { rerender } = render(
    <SourceColumn
      source={source}
      highlightQuery=""
      showSummaries={false}
      showAuthors={false}
      showAges={true}
      showEngagement={false}
      collapsed={false}
      onToggleCollapse={(id) => {
        collapsedId = id;
      }}
      savedArticleIds={new Set()}
      seenArticleIds={new Set(["s1"])}
      onToggleSeen={(id) => {
        toggledStoryId = id;
      }}
      onSave={() => {}}
      onShare={() => {}}
      onOpen={() => {}}
    />
  );

  assert.ok(screen.getByText("First story"));
  fireEvent.click(screen.getByRole("button", { name: "Collapse Hacker News" }));
  assert.equal(collapsedId, "hn");

  fireEvent.click(screen.getByRole("button", { name: "unread" }));
  assert.equal(toggledStoryId, "s1");

  rerender(
    <SourceColumn
      source={source}
      highlightQuery=""
      showSummaries={false}
      showAuthors={false}
      showAges={true}
      showEngagement={false}
      collapsed={true}
      onToggleCollapse={() => {}}
      savedArticleIds={new Set()}
      seenArticleIds={new Set(["s1"])}
      onToggleSeen={() => {}}
      onSave={() => {}}
      onShare={() => {}}
      onOpen={() => {}}
    />
  );

  assert.equal(screen.queryByText("First story"), null);
  assert.ok(screen.getByText("1"));
});

test("ReaderFeedback renders watch chips and hidden-read indicator", () => {
  let selected = "";
  let removed = "";
  let saved = false;
  let showed = false;

  render(
    <ReaderFeedback
      statusText="10 stories from 2 sources"
      loading={false}
      refreshing={false}
      activeCategories={[]}
      clearCategories={() => {}}
      search="sqlite"
      matchCount={2}
      matchSourceCount={1}
      hiddenSeenCount={4}
      hideSeen={true}
      onShowRead={() => {
        showed = true;
      }}
      watchMatches={[{ term: "rust", count: 3 }]}
      canSaveWatch={true}
      onSaveWatch={() => {
        saved = true;
      }}
      onSelectWatch={(term) => {
        selected = term;
      }}
      onRemoveWatch={(term) => {
        removed = term;
      }}
      error={null}
      refresh={() => {}}
      failedSources={[]}
    />
  );

  fireEvent.click(screen.getByRole("button", { name: "+ save watch" }));
  assert.equal(saved, true);

  fireEvent.click(screen.getByRole("button", { name: "show" }));
  assert.equal(showed, true);

  fireEvent.click(screen.getByRole("button", { name: "rust (3)" }));
  assert.equal(selected, "rust");

  fireEvent.click(screen.getByRole("button", { name: "Remove watch rust" }));
  assert.equal(removed, "rust");
});
