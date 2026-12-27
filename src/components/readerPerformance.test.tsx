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
  CustomEvent: dom.window.CustomEvent,
  localStorage: dom.window.localStorage,
  IS_REACT_ACT_ENVIRONMENT: true,
});
Object.defineProperty(globalThis, "navigator", { configurable: true, value: dom.window.navigator });

await import("react");
const { act, cleanup, render, screen } = await import("@testing-library/react");
const { DEFAULT_PREFS } = await import("@/lib/prefs");
const { SupabaseFeedCacheStore } = await import("@/lib/feeds/feedCacheStore.server");
const { useSearchField } = await import("@/hooks/useSearchField");
const { StoryFeed } = await import("./StoryFeed");
const { SourceColumn } = await import("./SourceColumn");

afterEach(() => {
  cleanup();
});

test("SupabaseFeedCacheStore readMany and write interact with feed_cache", async () => {
  const upserts: unknown[] = [];
  const fakeSupabase = {
    from: (table: string) => {
      assert.equal(table, "feed_cache");
      return {
        select: () => ({
          in: async (_col: string, keys: string[]) => ({
            data: keys.map((k) => ({ feed_key: k, entry: { fetchedAt: 100, articles: [] } })),
            error: null,
          }),
        }),
        upsert: async (row: unknown) => {
          upserts.push(row);
          return { error: null };
        },
      };
    },
  };

  const store = new SupabaseFeedCacheStore(fakeSupabase as never);
  const read = await store.readMany(["k1", "k2"]);
  assert.equal(read.size, 2);
  assert.deepEqual(read.get("k1"), { fetchedAt: 100, articles: [] });

  await store.write("k1", { fetchedAt: 200, articles: [] }, 200);
  assert.equal(upserts.length, 1);
});

test("useSearchField debounces onSearchChange while clearing flushes immediately", async () => {
  const persisted: string[] = [];
  let api: ReturnType<typeof useSearchField> | null = null;

  function Harness() {
    api = useSearchField({
      prefs: DEFAULT_PREFS,
      onSearchChange: (v) => persisted.push(v),
      closeSlash: () => {},
      slashOpen: false,
      refresh: () => {},
    });
    return <span>{api.deferredSearch}</span>;
  }

  render(<Harness />);
  act(() => {
    api!.changeSearch("r");
    api!.changeSearch("ru");
    api!.changeSearch("rust");
  });
  assert.equal(persisted.length, 0);

  await new Promise((resolve) => setTimeout(resolve, 450));
  assert.deepEqual(persisted, ["rust"]);

  act(() => {
    api!.changeSearch("");
  });
  assert.deepEqual(persisted, ["rust", ""]);
});

test("StoryFeed highlights query and matched keyword rules with memoized regex", () => {
  const { container } = render(
    <StoryFeed
      sources={[
        {
          id: "hn",
          name: "Hacker News",
          topic: "tech",
          articles: [
            {
              id: "a1",
              sourceId: "hn",
              title: "Rust compiler internals",
              url: "https://example.com/rust",
              summary: "Deep dive into borrow checker",
              author: "",
              publishedAt: new Date().toISOString(),
              ageLabel: "1h",
            },
          ],
        },
      ]}
      view="ranked"
      representation="detailed"
      highlightQuery="compiler"
      keywordRules={[{ term: "Rust", weight: 5 }]}
      sourceWeights={{}}
      savedArticleIds={new Set()}
      onSave={() => {}}
      onShare={() => {}}
      onOpen={() => {}}
    />
  );

  const marks = Array.from(container.querySelectorAll("mark")).map((el) => el.textContent);
  assert.ok(marks.includes("Rust"));
  assert.ok(marks.includes("compiler"));
  assert.ok(screen.getByText(/Why this score/));
});

test("SourceColumn highlights punctuation tokens like c++ via compileHighlightRegex", () => {
  const { container } = render(
    <SourceColumn
      source={{
        id: "hn",
        name: "Hacker News",
        topic: "tech",
        articles: [
          {
            id: "a1",
            sourceId: "hn",
            title: "Modern c++ templates",
            url: "https://example.com/cpp",
            summary: "Using c++20 concepts",
            author: "",
            publishedAt: new Date().toISOString(),
            ageLabel: "1h",
          },
        ],
      }}
      highlightQuery="c++"
      showSummaries={true}
      showAuthors={false}
      showAges={false}
      showEngagement={false}
      savedArticleIds={new Set()}
      onSave={() => {}}
      onShare={() => {}}
      onOpen={() => {}}
    />
  );

  const marks = Array.from(container.querySelectorAll("mark")).map((el) => el.textContent);
  assert.deepEqual(marks, ["c++", "c++"]);
});
