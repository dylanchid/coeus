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
const { cleanup, fireEvent, render, screen, waitFor } = await import("@testing-library/react");
const { parseObsidianMarkdownFiles } = await import("@/lib/archive/obsidianImport");
const { importNotionDatabase, notionPageToLink } = await import("@/lib/destinations/notionImport.server");
const { handleNotionImport } = await import("@/lib/destinations/notionImportApi");
const { ImportReadingLifeDialog } = await import("./ImportReadingLifeDialog");

afterEach(() => {
  cleanup();
});

test("parseObsidianMarkdownFiles extracts frontmatter and body links and skips notes without URLs", () => {
  const result = parseObsidianMarkdownFiles([
    {
      name: "local-first.md",
      content: [
        "---",
        'title: "Local-first software"',
        'url: "https://inkandswitch.com/local-first"',
        'author: "Martin Kleppmann"',
        'summary: "Owning your data across devices."',
        "---",
        "# Notes",
      ].join("\n"),
    },
    {
      name: "sqlite-note.md",
      content: "# SQLite Tricks\n\nCheck out [SQLite WAL mode](https://sqlite.org/wal.html) for speed.",
    },
    {
      name: "journal.md",
      content: "# Daily journal\n\nNo links here.",
    },
    {
      name: "duplicate.md",
      content: "Same link [again](https://sqlite.org/wal.html).",
    },
  ]);

  assert.equal(result.skipped, 1);
  assert.equal(result.links.length, 2);
  assert.equal(result.links[0].title, "Local-first software");
  assert.equal(result.links[0].author, "Martin Kleppmann");
  assert.equal(result.links[1].url, "https://sqlite.org/wal.html");
  assert.equal(result.links[1].title, "SQLite WAL mode");
});

test("notionPageToLink and importNotionDatabase parse Notion properties", async () => {
  const link = notionPageToLink({
    id: "page-1",
    properties: {
      Name: { type: "title", title: [{ plain_text: "Designing Data-Intensive Apps" }] },
      URL: { type: "url", url: "https://dataintensive.net/" },
      Author: { type: "rich_text", rich_text: [{ plain_text: "Martin Kleppmann" }] },
      Source: { type: "select", select: { name: "O'Reilly" } },
    },
  });
  assert.ok(link);
  assert.equal(link.title, "Designing Data-Intensive Apps");
  assert.equal(link.sourceName, "O'Reilly");

  const imported = await importNotionDatabase({
    token: "secret",
    databaseId: "db-1",
    fetcher: async () =>
      Response.json({
        results: [
          {
            id: "p1",
            properties: {
              Title: { type: "title", title: [{ plain_text: "Article One" }] },
              Link: { type: "url", url: "https://example.com/one" },
            },
          },
          {
            id: "p2",
            properties: {
              Title: { type: "title", title: [{ plain_text: "No URL" }] },
            },
          },
        ],
        has_more: false,
        next_cursor: null,
      }),
  });

  assert.equal(imported.links.length, 1);
  assert.equal(imported.skipped, 1);
});

test("handleNotionImport enforces auth and connected destination", async () => {
  const unauth = await handleNotionImport(
    new Request("http://localhost/api/archive/import/notion", { method: "POST", body: "{}" }),
    {
      authenticate: async () => null,
      findNotionDestination: async () => null,
    }
  );
  assert.equal(unauth.status, 401);

  const missing = await handleNotionImport(
    new Request("http://localhost/api/archive/import/notion", { method: "POST", body: "{}" }),
    {
      authenticate: async () => "user-1",
      findNotionDestination: async () => null,
    }
  );
  assert.equal(missing.status, 404);

  const ok = await handleNotionImport(
    new Request("http://localhost/api/archive/import/notion", { method: "POST", body: "{}" }),
    {
      authenticate: async () => "user-1",
      findNotionDestination: async () => ({
        ownerId: "user-1",
        archiveId: "arch-1",
        destinationId: "dest-1",
        kind: "notion",
        config: { databaseId: "db-1", workspaceName: "Workspace" },
        secret: "notion-token",
      }),
      importDatabase: async () => ({
        links: [
          {
            url: "https://example.com/a",
            title: "Example",
            sourceName: "example.com",
            author: "",
            excerpt: "",
            ok: true,
          },
        ],
        skipped: 0,
        databaseId: "db-1",
      }),
    }
  );
  assert.equal(ok.status, 200);
  const body = (await ok.json()) as { links: unknown[] };
  assert.equal(body.links.length, 1);
});

test("ImportReadingLifeDialog imports from Notion into a new collection", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    Response.json({
      links: [
        {
          url: "https://example.com/imported",
          title: "Imported Story",
          sourceName: "example.com",
          author: "",
          excerpt: "",
          ok: true,
        },
      ],
      skipped: 0,
      databaseId: "db-1",
    });

  let archiveState = {
    version: 1 as const,
    items: [],
    collections: [{ id: "inbox", name: "Inbox", description: "", visibility: "private" as const, kind: "personal" as const, createdAt: "2026-01-01T00:00:00Z" }],
    socialPosts: [],
  };
  let notice = "";
  let closed = false;

  try {
    render(
      <ImportReadingLifeDialog
        open={true}
        onClose={() => {
          closed = true;
        }}
        data={archiveState}
        onApply={async (recipe) => {
          archiveState = recipe(archiveState) as typeof archiveState;
          return true;
        }}
        onNotice={(msg) => {
          notice = msg;
        }}
      />
    );

    fireEvent.click(screen.getByRole("tab", { name: "Notion database" }));
    fireEvent.click(screen.getByRole("button", { name: "Import from Notion" }));

    await waitFor(() => {
      assert.equal(closed, true);
    });
    assert.equal(archiveState.items.length, 1);
    assert.equal(archiveState.collections.length, 2);
    assert.match(notice, /Imported 1 link/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
