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
  Element: dom.window.Element,
  Node: dom.window.Node,
  DOMException: dom.window.DOMException,
  CustomEvent: dom.window.CustomEvent,
  Event: dom.window.Event,
  KeyboardEvent: dom.window.KeyboardEvent,
  MouseEvent: dom.window.MouseEvent,
  getComputedStyle: dom.window.getComputedStyle,
  localStorage: dom.window.localStorage,
  IS_REACT_ACT_ENVIRONMENT: true,
});
Object.defineProperty(globalThis, "navigator", { configurable: true, value: dom.window.navigator });
dom.window.HTMLElement.prototype.scrollIntoView = () => undefined;
dom.window.requestAnimationFrame = (callback) => {
  callback(0);
  return 1;
};
dom.window.cancelAnimationFrame = () => undefined;
globalThis.requestAnimationFrame = dom.window.requestAnimationFrame;
globalThis.cancelAnimationFrame = dom.window.cancelAnimationFrame;
globalThis.fetch = async () => new Response(null, { status: 401 });

const React = await import("react");
const { useState } = React;
const { act, cleanup, fireEvent, render, screen, waitFor } = await import("@testing-library/react");
const { DEFAULT_PREFS } = await import("@/lib/prefs");
const { SlashMenu } = await import("./SlashMenu");
const { SettingsPanel } = await import("./SettingsPanel");
const { AppProviders, useArchive } = await import("./AppProviders");
const { ShareSheet } = await import("./ShareSheet");
const { ArticlePreview, ArticlePreviewChoice } = await import("./ArticlePreview");
const { SourcesCategoryHub } = await import("./DiscoverSourcesApp");
const { DestinationsPanel } = await import("./DestinationsPanel");
const { AuthProvider } = await import("./AuthProvider");
const { SignInPanel } = await import("./SignInPanel");
const { WelcomeForm } = await import("./WelcomeForm");
const { ProfileGate } = await import("./ProfileGate");
const { AccountMenu } = await import("./AccountMenu");
const { ArchiveList } = await import("./ArchiveList");
const { ProfileFollowButton } = await import("./ProfileFollowButton");
const { FollowButton } = await import("./FollowButton");
const { SectionSwitches } = await import("./SectionSwitches");
const { ChromeProvider, useChrome } = await import("./ChromeProvider");
const { AppRouterContext } = await import(
  "next/dist/shared/lib/app-router-context.shared-runtime"
);
const { PathnameContext } = await import(
  "next/dist/shared/lib/hooks-client-context.shared-runtime"
);
const { LOCAL_ARCHIVE_STORAGE_KEY } = await import("@/lib/archive/localArchiveRepository");
const { buildArticleSlashItems } = await import("@/lib/feeds/slashCommands");

const defaultFetch = globalThis.fetch;
afterEach(() => {
  cleanup();
  localStorage.clear();
  document.body.style.overflow = "";
  globalThis.fetch = defaultFetch;
});

/** Stubs the two endpoints DestinationsPanel reads: the destinations list and per-kind deliveries. */
function stubDestinations(destinations: unknown[], deliveries: Record<string, unknown[]> = {}) {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.endsWith("/api/archive/destinations")) {
      return new Response(JSON.stringify({ destinations }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    const match = url.match(/\/api\/archive\/destinations\/([a-z_]+)\/deliveries$/);
    if (match) {
      return new Response(JSON.stringify({ deliveries: deliveries[match[1]] ?? [] }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return new Response(null, { status: 404 });
  }) as typeof fetch;
}

function slashContext(overrides: Record<string, unknown> = {}) {
  return {
    prefs: DEFAULT_PREFS,
    currentSection: "reader",
    onPrefs: () => undefined,
    onOpenSettings: () => undefined,
    onExportPrefs: () => undefined,
    onNavigate: () => undefined,
    ...overrides,
  };
}

test("slash headlines are only built for a headline-like query", () => {
  const reader = {
    topic: "all",
    sources: [{ name: "Example", articles: [{ id: "article-1", title: "A durable headline", url: "https://example.com/article" }] }],
    busy: false,
    onTopic: () => undefined,
    onSearch: () => undefined,
    onRefresh: () => undefined,
    onFocusSearch: () => undefined,
  } as never;
  assert.deepEqual(buildArticleSlashItems(reader, "a"), []);
  assert.equal(buildArticleSlashItems(reader, "dur").length, 1);
});

test("Slash Menu traps focus, leaves button Enter alone, and restores its opener", async (context) => {
  const navigate = context.mock.fn();
  function Harness() {
    const [open, setOpen] = useState(false);
    return <div>
      <button type="button" onClick={() => setOpen(true)}>Open commands</button>
      <SlashMenu open={open} onClose={() => setOpen(false)} context={slashContext({ onNavigate: navigate })} />
    </div>;
  }

  render(<Harness />);
  const opener = screen.getByRole("button", { name: "Open commands" });
  opener.focus();
  fireEvent.click(opener);
  const dialog = await screen.findByRole("dialog", { name: "Slash menu" });
  await waitFor(() => assert.equal(document.activeElement, screen.getByRole("combobox")));
  assert.equal(opener.inert, true);

  const close = screen.getByRole("button", { name: "Close commands" });
  close.focus();
  fireEvent.keyDown(close, { key: "Enter" });
  assert.equal(navigate.mock.callCount(), 0);
  assert.equal(dialog.contains(document.activeElement), true);

  fireEvent.keyDown(close, { key: "Escape" });
  await waitFor(() => assert.equal(screen.queryByRole("dialog"), null));
  assert.equal(document.activeElement, opener);
  assert.equal(Boolean(opener.inert), false);
  assert.equal(document.body.style.overflow, "");
});

test("Slash Menu surfaces command failures without closing", async () => {
  render(<SlashMenu open onClose={() => undefined} context={slashContext({ onExportPrefs: () => { throw new Error("blocked"); } })} />);
  const option = await screen.findByRole("option", { name: /Export preferences JSON/ });
  fireEvent.click(option);
  assert.match((await screen.findByRole("alert")).textContent ?? "", /failed/i);
  assert.ok(screen.getByRole("dialog"));
});

test("mobile Settings behaves as a modal sheet", async () => {
  const originalMatchMedia = window.matchMedia;
  window.matchMedia = () => ({
    matches: true,
    media: "(max-width: 700px)",
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => true,
  });

  function Harness() {
    const [open, setOpen] = useState(false);
    return <div>
      <button type="button" onClick={() => setOpen(true)}>Open settings</button>
      <SettingsPanel open={open} prefs={DEFAULT_PREFS} onClose={() => setOpen(false)} onChange={() => undefined} />
    </div>;
  }

  render(
    <AuthProvider client={fakeAuthClient(null) as never}>
      <Harness />
    </AuthProvider>,
  );
  const opener = screen.getByRole("button", { name: "Open settings" });
  opener.focus();
  fireEvent.click(opener);
  const dialog = await screen.findByRole("dialog", { name: "Settings" });
  await waitFor(() => assert.equal(document.activeElement, screen.getByRole("button", { name: "Done" })));
  assert.equal(dialog.getAttribute("aria-modal"), "true");
  assert.equal(document.body.style.overflow, "hidden");
  fireEvent.keyDown(dialog, { key: "Escape" });
  await waitFor(() => assert.equal(screen.queryByRole("dialog", { name: "Settings" }), null));
  assert.equal(document.activeElement, opener);
  window.matchMedia = originalMatchMedia;
});

test("Settings keeps tab content and import feedback when switching sections", async () => {
  const originalMatchMedia = window.matchMedia;
  window.matchMedia = () => ({
    matches: true,
    media: "(max-width: 700px)",
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => true,
  });

  render(
    <AuthProvider client={fakeAuthClient(null) as never}>
      <SettingsPanel open prefs={DEFAULT_PREFS} onClose={() => undefined} onChange={() => undefined} />
    </AuthProvider>,
  );
  const dialog = await screen.findByRole("dialog", { name: "Settings" });
  fireEvent.click(screen.getByRole("button", { name: "Advanced" }));
  assert.ok(screen.getByRole("heading", { name: "Feed window" }));
  assert.equal(screen.queryByRole("heading", { name: "Reading" }), null);

  const file = new File(["not-json"], "invalid.json", { type: "application/json" });
  Object.defineProperty(file, "text", { value: async () => "not-json" });
  const input = dialog.querySelector<HTMLInputElement>('input[type="file"]');
  assert.ok(input);
  fireEvent.change(input, { target: { files: [file] } });
  await waitFor(() => assert.match(dialog.querySelector(".settings-import-status")?.textContent ?? "", /Import failed: choose a valid Coeus JSON file/));

  fireEvent.click(screen.getByRole("button", { name: "Reading" }));
  assert.ok(screen.getByRole("heading", { name: "Reading" }));
  fireEvent.click(screen.getByRole("button", { name: "Advanced" }));
  assert.match(dialog.querySelector(".settings-import-status")?.textContent ?? "", /Import failed/);
  window.matchMedia = originalMatchMedia;
});

test("mobile Settings traps reverse Tab within the dialog", async () => {
  const originalMatchMedia = window.matchMedia;
  window.matchMedia = () => ({
    matches: true,
    media: "(max-width: 700px)",
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => true,
  });

  render(
    <AuthProvider client={fakeAuthClient(null) as never}>
      <SettingsPanel open prefs={DEFAULT_PREFS} onClose={() => undefined} onChange={() => undefined} />
    </AuthProvider>,
  );
  const dialog = await screen.findByRole("dialog", { name: "Settings" });
  const done = screen.getByRole("button", { name: "Done" });
  done.focus();
  fireEvent.keyDown(done, { key: "Tab", shiftKey: true });
  assert.equal(dialog.contains(document.activeElement), true);
  assert.notEqual(document.activeElement, done);
  window.matchMedia = originalMatchMedia;
});

test("desktop Settings stays a popover and returns focus after Escape", async () => {
  const originalMatchMedia = window.matchMedia;
  window.matchMedia = () => ({
    matches: false,
    media: "(max-width: 700px)",
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => true,
  });

  function Harness() {
    const [open, setOpen] = useState(false);
    return <div>
      <button type="button" onClick={() => setOpen(true)}>Open settings</button>
      <SettingsPanel open={open} prefs={DEFAULT_PREFS} onClose={() => setOpen(false)} onChange={() => undefined} />
    </div>;
  }

  render(
    <AuthProvider client={fakeAuthClient(null) as never}>
      <Harness />
    </AuthProvider>,
  );
  const opener = screen.getByRole("button", { name: "Open settings" });
  opener.focus();
  fireEvent.click(opener);
  const region = await screen.findByRole("region", { name: "Settings" });
  fireEvent.click(screen.getByRole("button", { name: "Appearance" }));
  assert.ok(screen.getByRole("heading", { name: "Appearance" }));
  fireEvent.keyDown(region, { key: "Escape" });
  await waitFor(() => assert.equal(screen.queryByRole("region", { name: "Settings" }), null));
  assert.equal(document.activeElement, opener);
  window.matchMedia = originalMatchMedia;
});

const article = {
  id: "article-1",
  sourceId: "source-1",
  title: "A durable link",
  url: "https://example.com/article",
  summary: "A useful excerpt.",
  author: "Author",
  publishedAt: "2026-09-01T00:00:00.000Z",
  ageLabel: "4d",
};

function archiveWith(collections: unknown[]) {
  return { version: 1, collections, items: [], socialPosts: [] };
}

function ShareHarness({ onDone }: { onDone: (message: string) => void }) {
  const { archive } = useArchive();
  const [open, setOpen] = useState(false);
  if (!archive) return <p>Loading</p>;
  return <div>
    <button type="button" onClick={() => setOpen(true)}>Open share</button>
    {open ? <ShareSheet article={article} sourceName="Example" topic="ideas" onClose={() => setOpen(false)} onDone={onDone} /> : null}
  </div>;
}

test("Share Sheet blocks a collection destination when none exists", async () => {
  localStorage.setItem(LOCAL_ARCHIVE_STORAGE_KEY, JSON.stringify(archiveWith([])));
  render(<AppProviders><ShareHarness onDone={() => undefined} /></AppProviders>);
  const opener = await screen.findByRole("button", { name: "Open share" });
  opener.focus();
  fireEvent.click(opener);
  const publicRadio = screen.getByRole("radio", { name: /Public collection/ });
  fireEvent.click(publicRadio);
  assert.ok(screen.getByRole("link", { name: /Create one in Archive/ }));
  assert.equal((screen.getByRole("button", { name: "Save here" }) as HTMLButtonElement).disabled, true);
  fireEvent.keyDown(publicRadio, { key: "ArrowRight" });
  assert.equal(screen.getByRole("radio", { name: /A friend/ }).getAttribute("aria-checked"), "true", "arrow keys wrap from the last destination to the first");
  assert.equal(screen.queryByRole("radio", { name: /Discover|Community collection/ }), null, "frozen destinations are not offered");
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  assert.equal(screen.queryByRole("dialog"), null);
  assert.equal(document.activeElement, opener);
});

test("Share Sheet reports success only after a valid collection is persisted", async () => {
  const collection = { id: "public", name: "Public notes", description: "", visibility: "public", kind: "personal", createdAt: "2026-09-01T00:00:00.000Z" };
  localStorage.setItem(LOCAL_ARCHIVE_STORAGE_KEY, JSON.stringify(archiveWith([collection])));
  let notice = "";
  render(<AppProviders><ShareHarness onDone={(message) => { notice = message; }} /></AppProviders>);
  fireEvent.click(await screen.findByRole("button", { name: "Open share" }));
  fireEvent.click(screen.getByRole("radio", { name: /Public collection/ }));
  fireEvent.click(screen.getByRole("button", { name: "Save here" }));
  await waitFor(() => assert.equal(notice, "Saved to Public notes"));
  const saved = JSON.parse(localStorage.getItem(LOCAL_ARCHIVE_STORAGE_KEY) ?? "null");
  assert.deepEqual(saved.items[0].collectionIds, ["public"]);
});

test("article preview lets a reader choose the familiar external-link behavior", (context) => {
  const preview = context.mock.fn();
  const external = context.mock.fn();
  render(<ArticlePreviewChoice article={article} sourceName="Example" onClose={() => undefined} onChoosePreview={preview} onChooseExternal={external} />);
  assert.ok(screen.getByRole("dialog", { name: /Preview.*Coeus/i }));
  fireEvent.click(screen.getByRole("button", { name: "Always open original ↗" }));
  assert.equal(external.mock.callCount(), 1);
  assert.equal(preview.mock.callCount(), 0);
});

test("article preview retains a clear original-source exit and preference switch", (context) => {
  const original = context.mock.fn();
  const external = context.mock.fn();
  render(<ArticlePreview article={article} sourceName="Example" compatibility="allowed" onClose={() => undefined} onOpenOriginal={original} onPreferExternal={external} />);
  assert.ok(screen.getByTitle("Preview of A durable link"));
  fireEvent.click(screen.getByRole("button", { name: /Read at example.com/ }));
  fireEvent.click(screen.getByRole("button", { name: "Always open originals" }));
  assert.equal(original.mock.callCount(), 1);
  assert.equal(external.mock.callCount(), 1);
});

test("only a confirmed allowed publisher is framed inline", () => {
  render(<ArticlePreview article={article} sourceName="Example" compatibility="allowed" onClose={() => undefined} onOpenOriginal={() => undefined} onPreferExternal={() => undefined} />);
  assert.ok(screen.getByTitle("Preview of A durable link"));
});

test("a blocked publisher gets the source-preview fallback, never an inline frame", async () => {
  render(<ArticlePreview article={article} sourceName="Example" compatibility="blocked" onClose={() => undefined} onOpenOriginal={() => undefined} onPreferExternal={() => undefined} />);
  await waitFor(() => assert.ok(screen.getByText("Source preview")));
  assert.equal(screen.queryByTitle("Preview of A durable link"), null);
});

test("an unknown framing verdict still opens the modal with the fallback, not an inline frame", async () => {
  render(<ArticlePreview article={article} sourceName="Example" compatibility="unknown" onClose={() => undefined} onOpenOriginal={() => undefined} onPreferExternal={() => undefined} />);
  assert.ok(screen.getByRole("dialog", { name: /A durable link/i }));
  await waitFor(() => assert.ok(screen.getByText("Source preview")));
  assert.equal(screen.queryByTitle("Preview of A durable link"), null);
});

test("the source-preview card renders the publisher's metadata when the endpoint resolves it", async () => {
  globalThis.fetch = async (input) => {
    if (String(input).startsWith("/api/article-preview/card")) {
      return new Response(JSON.stringify({
        ok: true,
        card: {
          title: "Publisher headline",
          description: "The standfirst from OpenGraph.",
          siteName: "Example News",
          domain: "example.com",
          imageUrl: "/api/article-preview/image?url=https%3A%2F%2Fexample.com%2Flead.jpg",
          faviconUrl: null,
          index: { publisherTags: ["public interest"], topics: ["culture"], keywords: ["archives", "publishing"] },
        },
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(null, { status: 401 });
  };
  const { container } = render(<ArticlePreview article={article} sourceName="Example" compatibility="blocked" onClose={() => undefined} onOpenOriginal={() => undefined} onPreferExternal={() => undefined} />);
  await waitFor(() => assert.ok(screen.getByText("Publisher headline")));
  assert.ok(screen.getByText("The standfirst from OpenGraph."));
  assert.ok(screen.getByText("Example News"));
  assert.ok(screen.getByText("Publisher labels"));
  assert.ok(screen.getByText("#public interest"));
  assert.ok(screen.getByText("#archives"));
  const image = container.querySelector(".article-preview-card-image");
  assert.equal(image?.getAttribute("src"), "/api/article-preview/image?url=https%3A%2F%2Fexample.com%2Flead.jpg");
});

test("SPIKE: the reader view renders when extraction succeeds, ahead of the metadata card", async () => {
  globalThis.fetch = async (input) => {
    if (String(input).startsWith("/api/article-preview/reader")) {
      return new Response(JSON.stringify({
        ok: true,
        reader: {
          title: "The extracted headline",
          byline: "By A. Reporter",
          excerpt: "Lead sentence.",
          contentHtml: "<p>First extracted paragraph of the article body.</p>",
          wordCount: 320,
          leadImage: null,
          truncated: true,
        },
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(null, { status: 401 });
  };
  render(<ArticlePreview article={article} sourceName="Example" compatibility="blocked" onClose={() => undefined} onOpenOriginal={() => undefined} onPreferExternal={() => undefined} />);
  await waitFor(() => assert.ok(screen.getByText("The extracted headline")));
  assert.ok(screen.getByText("By A. Reporter"));
  assert.ok(screen.getByText(/First extracted paragraph/));
  assert.ok(screen.getByRole("link", { name: /Read the full article at example.com/ }));
  assert.ok(screen.getByText(/Excerpt shown/));
});

test("the source-preview card degrades to a clear unavailable message when the endpoint fails", async () => {
  globalThis.fetch = async () => new Response(null, { status: 404 });
  render(<ArticlePreview article={article} sourceName="Example" compatibility="blocked" onClose={() => undefined} onOpenOriginal={() => undefined} onPreferExternal={() => undefined} />);
  await waitFor(() => assert.ok(screen.getByText(/Preview unavailable or disallowed/i)));
  assert.equal(screen.queryByTitle("Preview of A durable link"), null);
});

test("ArticlePreview uses card fallback returned inline by /reader without a second /card fetch", async () => {
  const calls: string[] = [];
  globalThis.fetch = async (input) => {
    const url = String(input);
    calls.push(url);
    if (url.startsWith("/api/article-preview/reader")) {
      return new Response(JSON.stringify({
        ok: true,
        kind: "card",
        card: {
          title: "Single-trip card fallback",
          description: "Returned directly from reader endpoint.",
          siteName: "Example News",
          domain: "example.com",
          imageUrl: null,
          faviconUrl: null,
          index: { publisherTags: [], topics: [], keywords: [] },
        },
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(null, { status: 500 });
  };
  render(<ArticlePreview article={article} sourceName="Example" compatibility="blocked" onClose={() => undefined} onOpenOriginal={() => undefined} onPreferExternal={() => undefined} />);
  await waitFor(() => assert.ok(screen.getByText("Single-trip card fallback")));
  assert.equal(calls.length, 1);
  assert.match(calls[0], /^\/api\/article-preview\/reader\?/);
});

test("Destinations panel surfaces a Notion auth_error as a distinct Reconnect action", async () => {
  stubDestinations(
    [{ id: "d1", kind: "notion", displayName: "Notion — Smoke", status: "auth_error", config: { databaseId: "db1", workspaceName: "Smoke" }, createdAt: "2026-09-05T00:00:00.000Z" }],
    { notion: [{ destinationId: "d1", itemId: "item-7", externalRef: null, lastDeliveredRevision: 0, status: "failed_auth", lastAttemptedAt: "2026-09-05T00:01:00.000Z", lastError: "token expired", lastHttpStatus: 401 }] },
  );
  render(<DestinationsPanel />);
  fireEvent.click(screen.getByText("Sync destinations"));

  const reconnect = await screen.findByRole("link", { name: "Reconnect Notion ↗" });
  assert.equal(reconnect.getAttribute("href"), "/api/archive/destinations/notion/oauth/start");
  assert.ok(screen.getByText("Needs reconnect"));
  // failed_auth items read as an auth problem, not a transient "will retry" one.
  fireEvent.click(screen.getByText(/need attention/));
  assert.match(screen.getByText(/Auth expired/).textContent ?? "", /reconnect Notion to retry/);
  assert.equal(screen.queryByText("Will retry automatically"), null);
});

test("Destinations panel shows an active Notion destination without a Reconnect prompt", async () => {
  stubDestinations([
    { id: "d2", kind: "notion", displayName: "Notion — Smoke", status: "active", config: { databaseId: "db1", workspaceName: "Smoke" }, createdAt: "2026-09-05T00:00:00.000Z" },
  ]);
  render(<DestinationsPanel />);
  fireEvent.click(screen.getByText("Sync destinations"));

  assert.ok(await screen.findByText("Connected"));
  assert.equal(screen.queryByRole("link", { name: "Reconnect Notion ↗" }), null);
  assert.ok(screen.getByRole("button", { name: "Sync now" }));
});

test("Destinations panel makes 0 requests when collapsed or signed out", async () => {
  const fetchCalls = [];
  globalThis.fetch = async (url) => {
    fetchCalls.push(String(url));
    return new Response(JSON.stringify({ destinations: [] }), { status: 200 });
  };
  const { rerender } = render(<DestinationsPanel signedIn={true} />);
  await Promise.resolve();
  assert.equal(fetchCalls.length, 0, "0 requests while collapsed");

  rerender(<DestinationsPanel signedIn={false} />);
  fireEvent.click(screen.getByText("Sync destinations"));
  await Promise.resolve();
  assert.equal(fetchCalls.length, 0, "0 requests when signed out even if expanded");
});

test("Sources category hub reports category selection and exposes its selected state", () => {
  const select = test.mock.fn();
  const view = render(<SourcesCategoryHub category="all" onSelect={select} />);
  const aiCategory = screen.getByRole("button", { name: "AI" });
  fireEvent.click(aiCategory);
  assert.deepEqual(select.mock.calls[0].arguments, ["AI"]);

  view.rerender(<SourcesCategoryHub category="AI" onSelect={select} />);
  const activeAiCategory = screen.getByRole("button", { name: "AI" });
  assert.equal(activeAiCategory.getAttribute("aria-pressed"), "true");
  fireEvent.click(activeAiCategory);
  assert.deepEqual(select.mock.calls[1].arguments, ["all"]);
});

// —— Auth: sign-in + onboarding ——————————————————————————————————————————

type OAuthCall = { provider: string; options?: { redirectTo?: string } };
type FakeSession = { user: { id: string; email: string | null; user_metadata?: Record<string, unknown> } } | null;

/** In-memory stand-in for the slice of the Supabase client AuthProvider touches. */
function fakeAuthClient(session: FakeSession, oauthCalls: OAuthCall[] = [], signOutCalls: number[] = []) {
  return {
    auth: {
      getSession: async () => ({ data: { session } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => undefined } } }),
      signInWithOAuth: async (options: OAuthCall) => {
        oauthCalls.push(options);
        return { error: null };
      },
      signOut: async () => {
        signOutCalls.push(1);
        return { error: null };
      },
    },
  };
}

function renderWithRouter(ui: React.ReactElement, pathname = "/archive") {
  const router = {
    push: test.mock.fn(),
    replace: test.mock.fn(),
    refresh: test.mock.fn(),
    back: test.mock.fn(),
    forward: test.mock.fn(),
    prefetch: test.mock.fn(),
  };
  const view = render(
    <AppRouterContext.Provider value={router as never}>
      <PathnameContext.Provider value={pathname}>{ui}</PathnameContext.Provider>
    </AppRouterContext.Provider>,
  );
  return { router, ...view };
}

/** Routes every fetch call to `handler(url, method)`. */
function stubFetch(handler: (url: string, method: string) => Response | Promise<Response>) {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    return handler(url, (init?.method ?? "GET").toUpperCase());
  }) as typeof fetch;
}

test("Sign-in panel hands each provider button off to Supabase OAuth with a callback redirect", async () => {
  const calls: OAuthCall[] = [];
  render(
    <AuthProvider client={fakeAuthClient(null, calls) as never}>
      <SignInPanel next="/archive" />
    </AuthProvider>,
  );

  fireEvent.click(await screen.findByRole("button", { name: "Continue with GitHub" }));
  await waitFor(() => assert.equal(calls.length, 1));
  assert.equal(calls[0].provider, "github");
  assert.match(calls[0].options?.redirectTo ?? "", /\/auth\/callback\?next=%2Farchive$/);
});

test("Sign-in panel hides the dev shortcut by default and mints a session through /api/test/session when enabled", async () => {
  render(
    <AuthProvider client={fakeAuthClient(null, []) as never}>
      <SignInPanel next="/archive" />
    </AuthProvider>,
  );
  assert.equal(screen.queryByRole("button", { name: "Dev sign in" }), null);

  const requests: { url: string; body: unknown }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push({ url: input.toString(), body: init?.body ? JSON.parse(String(init.body)) : null });
    return new Response(JSON.stringify({ userId: "u1", email: "ada@e2e.coeus.local" }), { status: 200 });
  }) as typeof fetch;

  cleanup();
  render(
    <AuthProvider client={fakeAuthClient(null, []) as never}>
      <SignInPanel next="/archive" devSignIn />
    </AuthProvider>,
  );
  fireEvent.change(screen.getByRole("textbox", { name: /Test account name/ }), { target: { value: "Ada L" } });
  fireEvent.click(screen.getByRole("button", { name: "Dev sign in" }));

  // A hard nav to `next` follows on success (like the OAuth callback) — not
  // asserted here because jsdom's window.location is non-configurable.
  await waitFor(() => assert.equal(requests.length, 1));
  assert.equal(requests[0].url, "/api/test/session");
  assert.deepEqual(requests[0].body, { email: "ada-l@e2e.coeus.local", userMetadata: { user_name: "Ada L", full_name: "Ada L" } });
});

test("Sign-in panel is inert when no auth client can be constructed", async () => {
  // AuthProvider builds a real browser client when NEXT_PUBLIC_SUPABASE_* are
  // present; clear them so this test is deterministic regardless of the
  // ambient environment (a dev shell, or CI's build-step placeholders).
  const saved = { url: process.env.NEXT_PUBLIC_SUPABASE_URL, key: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, anon: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY };
  delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  try {
    render(
      <AuthProvider>
        <SignInPanel />
      </AuthProvider>,
    );
    const github = await screen.findByRole("button", { name: "Continue with GitHub" });
    assert.equal(github.hasAttribute("disabled"), true);
    assert.ok(screen.getByText(/isn’t configured in this environment/));
  } finally {
    if (saved.url !== undefined) process.env.NEXT_PUBLIC_SUPABASE_URL = saved.url;
    if (saved.key !== undefined) process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = saved.key;
    if (saved.anon !== undefined) process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = saved.anon;
  }
});

test("Welcome form shows the onboarding form for a signed-in account with no profile", async () => {
  stubFetch((url, method) =>
    url.endsWith("/api/account/profile") && method === "GET"
      ? new Response(JSON.stringify({ profile: null }), { status: 200 })
      : new Response(null, { status: 404 }),
  );
  renderWithRouter(
    <AuthProvider client={fakeAuthClient({ user: { id: "u1", email: "ada@example.com" } }) as never}>
      <WelcomeForm next="/archive" />
    </AuthProvider>,
  );
  assert.ok(await screen.findByRole("heading", { name: "Choose your handle" }));
});

test("Welcome form blocks an invalid handle before it reaches the API", async () => {
  let puts = 0;
  stubFetch((url, method) => {
    if (url.endsWith("/api/account/profile") && method === "PUT") puts += 1;
    return new Response(JSON.stringify({ profile: null }), { status: 200 });
  });
  renderWithRouter(
    <AuthProvider client={fakeAuthClient({ user: { id: "u1", email: null } }) as never}>
      <WelcomeForm />
    </AuthProvider>,
  );
  fireEvent.change(await screen.findByLabelText("Handle"), { target: { value: "no" } });
  fireEvent.change(screen.getByLabelText("Display name"), { target: { value: "Ada" } });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  assert.ok(await screen.findByText(/and underscores only/));
  assert.equal(puts, 0);
});

test("Welcome form surfaces a taken handle returned by the API as a field error", async () => {
  stubFetch((url, method) => {
    if (method === "PUT") {
      return new Response(JSON.stringify({ error: "That handle is already taken.", field: "handle" }), { status: 409 });
    }
    return new Response(JSON.stringify({ profile: null }), { status: 200 });
  });
  renderWithRouter(
    <AuthProvider client={fakeAuthClient({ user: { id: "u1", email: null } }) as never}>
      <WelcomeForm />
    </AuthProvider>,
  );
  fireEvent.change(await screen.findByLabelText("Handle"), { target: { value: "taken" } });
  fireEvent.change(screen.getByLabelText("Display name"), { target: { value: "Ada Impostor" } });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  assert.ok(await screen.findByText("That handle is already taken."));
});

test("Welcome form applies the saved profile and routes onward", async () => {
  const saved = { id: "u1", handle: "ada", displayName: "Ada", bio: null, createdAt: "t", updatedAt: "t" };
  stubFetch((_url, method) =>
    method === "PUT"
      ? new Response(JSON.stringify({ profile: saved }), { status: 200 })
      : new Response(JSON.stringify({ profile: null }), { status: 200 }),
  );
  const { router } = renderWithRouter(
    <AuthProvider client={fakeAuthClient({ user: { id: "u1", email: null } }) as never}>
      <WelcomeForm next="/archive" />
    </AuthProvider>,
  );
  fireEvent.change(await screen.findByLabelText("Handle"), { target: { value: "ada" } });
  fireEvent.change(screen.getByLabelText("Display name"), { target: { value: "Ada" } });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  await waitFor(() => assert.equal(router.replace.mock.calls.at(-1)?.arguments[0], "/archive"));
});

test("Profile gate shows profile creation as a modal over the current page", async () => {
  stubFetch((url) =>
    url.endsWith("/api/account/profile")
      ? new Response(JSON.stringify({ profile: null }), { status: 200 })
      : new Response(null, { status: 404 }),
  );
  const { router } = renderWithRouter(
    <AuthProvider client={fakeAuthClient({ user: { id: "u1", email: "ada@example.com" } }) as never}>
      <button type="button">Page action behind modal</button>
      <ProfileGate />
    </AuthProvider>,
    "/discover",
  );

  const dialog = await screen.findByRole("dialog", { name: "Choose your handle" });
  assert.equal(dialog.getAttribute("aria-modal"), "true");
  assert.ok(screen.getByRole("button", { name: "Page action behind modal" }));
  assert.equal(router.replace.mock.calls.length, 0);
});

// —— Header account menu ————————————————————————————————————————————————

function ChromeProbe() {
  const { settingsOpen } = useChrome();
  return <span data-testid="settings-open">{String(settingsOpen)}</span>;
}

function renderAccountMenu(session: FakeSession, profile: unknown, signOutCalls: number[] = []) {
  stubFetch((url) =>
    url.endsWith("/api/account/profile")
      ? new Response(JSON.stringify({ profile }), { status: 200 })
      : new Response(null, { status: 204 }),
  );
  return renderWithRouter(
    <AuthProvider client={fakeAuthClient(session, [], signOutCalls) as never}>
      <ChromeProvider>
        <ChromeProbe />
        <AccountMenu />
      </ChromeProvider>
    </AuthProvider>,
  );
}

test("Account menu opens sign-in as a modal over the current page", async () => {
  renderAccountMenu(null, null);
  const trigger = await screen.findByRole("button", { name: "Sign in" });
  fireEvent.click(trigger);
  const dialog = await screen.findByRole("dialog", { name: "Sign in to Coeus" });
  assert.equal(dialog.getAttribute("aria-modal"), "true");
  assert.ok(screen.getByRole("button", { name: "Continue with GitHub" }));
  assert.ok(screen.getByRole("button", { name: "Close sign-in" }));

  fireEvent.keyDown(document, { key: "Escape" });
  await waitFor(() => assert.equal(screen.queryByRole("dialog", { name: "Sign in to Coeus" }), null));
  assert.equal(document.activeElement, trigger);
});

test("Account menu shows the avatar trigger and opens View / Edit profile / Sign out", async () => {
  const profile = { id: "u1", handle: "theman", displayName: "bareaga", bio: "Traveller", createdAt: "t", updatedAt: "t" };
  const signOutCalls: number[] = [];
  const { router } = renderAccountMenu({ user: { id: "u1", email: "u1@example.com" } }, profile, signOutCalls);

  const trigger = await screen.findByRole("button", { name: /@theman/ });
  assert.equal(screen.queryByRole("menu"), null);

  fireEvent.click(trigger);
  const menu = await screen.findByRole("menu", { name: "Account" });
  assert.ok(menu);
  assert.ok(screen.getByRole("menuitem", { name: "Edit profile" }));
  assert.ok(screen.getByRole("menuitem", { name: "View profile" }));
  assert.equal(screen.queryByRole("menuitem", { name: "Settings" }), null); // lives in the ⋯ menu

  // Both profile items route to /@handle (Edit just opens the inline editor).
  fireEvent.click(screen.getByRole("menuitem", { name: "View profile" }));
  assert.equal(router.push.mock.calls.at(-1)?.arguments[0], "/@theman");
  fireEvent.click(trigger);
  fireEvent.click(await screen.findByRole("menuitem", { name: "Edit profile" }));
  assert.equal(router.push.mock.calls.at(-1)?.arguments[0], "/@theman?edit=1");

  assert.equal(screen.queryByRole("menu"), null); // menu closes on selection

  fireEvent.click(trigger);
  fireEvent.click(await screen.findByRole("menuitem", { name: "Sign out" }));
  await waitFor(() => assert.equal(signOutCalls.length, 1));
});

test("Account menu supports menu keyboard navigation and restores trigger focus on Escape", async () => {
  const profile = { id: "u1", handle: "theman", displayName: "bareaga", bio: "Traveller", createdAt: "t", updatedAt: "t" };
  renderAccountMenu({ user: { id: "u1", email: "u1@example.com" } }, profile);

  const trigger = await screen.findByRole("button", { name: /@theman/ });
  trigger.focus();
  fireEvent.keyDown(trigger, { key: "ArrowUp" });
  const signOut = await screen.findByRole("menuitem", { name: "Sign out" });
  assert.equal(document.activeElement, signOut);

  fireEvent.keyDown(signOut, { key: "Home" });
  assert.equal(document.activeElement, screen.getByRole("menuitem", { name: "View profile" }));
  fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
  assert.equal(document.activeElement, signOut);
  fireEvent.keyDown(signOut, { key: "Escape" });
  await waitFor(() => assert.equal(screen.queryByRole("menu"), null));
  assert.equal(document.activeElement, trigger);
});

test("Archive list virtualizes 5,000 items and defers collection options until Organize is opened", async () => {
  const visible = Array.from({ length: 5000 }, (_, index) => ({
    id: `item-${index}`,
    articleId: `article-${index}`,
    title: `Item ${index}`,
    url: `https://example.com/${index}`,
    sourceName: "Example",
    topic: "Technology",
    summary: "",
    author: "",
    publishedAt: null,
    savedAt: "2026-01-01T00:00:00.000Z",
    state: "unread" as const,
    starred: false,
    collectionIds: [],
    tags: [],
    note: "",
  }));
  const collections = Array.from({ length: 3 }, (_, index) => ({ id: `collection-${index}`, name: `Collection ${index}`, description: "", visibility: "private" as const, kind: "personal" as const, createdAt: "2026-01-01T00:00:00.000Z" }));
  // jsdom has no layout, so every row would measure 0px tall and the window
  // would keep filling with rows. Give cards a realistic height instead.
  const rect = Object.getOwnPropertyDescriptor(window.Element.prototype, "getBoundingClientRect")!;
  window.Element.prototype.getBoundingClientRect = function (this: Element) {
    return this.classList.contains("archive-item") ? ({ width: 800, height: 230, top: 0, left: 0, right: 800, bottom: 230, x: 0, y: 0, toJSON() {} } as DOMRect) : this.classList.contains("archive-list") ? ({ width: 800, height: 0, top: -window.scrollY, left: 0, right: 800, bottom: 0, x: 0, y: -window.scrollY, toJSON() {} } as DOMRect) : (rect.value as () => DOMRect).call(this);
  };
  const offset = Object.getOwnPropertyDescriptor(window.HTMLElement.prototype, "offsetHeight")!;
  Object.defineProperty(window.HTMLElement.prototype, "offsetHeight", { configurable: true, get(this: HTMLElement) { return this.classList.contains("archive-item") ? 230 : 0; } });
  try {
  render(<ArchiveList data={{ version: 1, items: visible, collections, socialPosts: [] }} query="" setQuery={() => undefined} filter="all" setFilter={() => undefined} sort="newest" setSort={() => undefined} counts={{ all: 5000, unread: 5000, starred: 0, annotated: 0 }} visible={visible} patchItem={() => undefined} recoveryBusy={false} captureContent={async () => undefined} onNotice={() => undefined} shareNotice="" showPostPanels={false} postsByItem={new Map()} />);

  const mounted = screen.getAllByRole("listitem");
  assert.ok(mounted.length > 0 && mounted.length < 50, `expected a windowed subset, mounted ${mounted.length}`);
  assert.equal(mounted[0]!.getAttribute("aria-setsize"), "5000");
  assert.equal(mounted[0]!.getAttribute("aria-posinset"), "1");
  assert.equal(document.querySelectorAll(".archive-item-tools option").length, mounted.length); // one "No collection" option per mounted card
  const organize = screen.getAllByText("Organize")[0]!.closest("details")!;
  organize.open = true;
  fireEvent(organize, new Event("toggle", { bubbles: true }));
  assert.equal(document.querySelectorAll(".archive-item-tools option").length, mounted.length + 3);
  assert.equal(screen.queryByRole("button", { name: /more pieces/ }), null);

  // A row holding focus stays mounted after it scrolls out of the window.
  const star = screen.getByRole("button", { name: "Star Item 0" });
  star.focus();
  await waitFor(() => assert.equal(document.activeElement, star));
  Object.defineProperty(window, "scrollY", { configurable: true, value: 100_000 });
  await act(async () => { window.dispatchEvent(new window.Event("scroll")); await new Promise((r) => setTimeout(r, 50)); });
  await waitFor(() => assert.ok(screen.getAllByRole("listitem").some((li) => Number(li.getAttribute("aria-posinset")) > 400)));
  assert.ok(screen.getByRole("button", { name: "Star Item 0" }).isConnected);
  } finally {
    window.Element.prototype.getBoundingClientRect = rect.value;
    Object.defineProperty(window.HTMLElement.prototype, "offsetHeight", offset);
  }
});

test("Account menu prompts an onboarding-incomplete account to finish its profile", async () => {
  renderAccountMenu({ user: { id: "u1", email: "u1@example.com", user_metadata: { user_name: "octocat" } } }, null);
  const trigger = await screen.findByRole("button", { name: /octocat/ });
  fireEvent.click(trigger);
  assert.ok(await screen.findByRole("menuitem", { name: "Finish your profile" }));
});

// ── ProfileFollowButton ────────────────────────────────────────────────────

test("Profile follow button paints its initial state from props with no fetch on mount", async () => {
  let fetchCalls = 0;
  globalThis.fetch = (async () => { fetchCalls += 1; return new Response(null, { status: 204 }); }) as typeof fetch;

  render(<ProfileFollowButton profileId="p1" handle="ada" initialFollowing />);
  const button = screen.getByRole("button", { name: "Following @ada ✓" });
  assert.equal(button.getAttribute("aria-pressed"), "true");
  assert.ok(button.classList.contains("follow-control--secondary"));
  assert.equal(fetchCalls, 0);

  fireEvent.click(button);
  await waitFor(() => assert.equal(screen.getByRole("button", { name: "Follow @ada" }).getAttribute("aria-pressed"), "false"));
  assert.equal(fetchCalls, 1);
  assert.equal(screen.queryByRole("button", { name: "Undo" }), null);
});

test("Profile follow button confirms a new follow and Undo calls unfollow", async () => {
  const calls: { url: string; method: string }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), method: (init?.method ?? "GET").toUpperCase() });
    return new Response(null, { status: 204 });
  }) as typeof fetch;

  render(<ProfileFollowButton profileId="p1" handle="ada" initialFollowing={false} />);
  fireEvent.click(screen.getByRole("button", { name: "Follow @ada" }));

  const undo = await screen.findByRole("button", { name: "Undo" });
  assert.equal(screen.getByRole("button", { name: "Following @ada ✓" }).getAttribute("aria-pressed"), "true");
  assert.match(screen.getByRole("status").textContent ?? "", /You’ll hear about @ada’s new collections in Discover\./);
  fireEvent.click(undo);
  await waitFor(() => assert.ok(screen.getByRole("button", { name: "Follow @ada" })));
  assert.equal(screen.queryByRole("button", { name: "Undo" }), null);
  assert.deepEqual(calls.map((call) => `${call.method} ${call.url}`), [
    "POST /api/profiles/follow",
    "POST /api/profiles/unfollow",
  ]);
});

test("Profile follow button hides Undo after 8 seconds and clears that timer on unmount", async () => {
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  const cleared: unknown[] = [];
  let undoCallback: (() => void) | null = null;
  globalThis.setTimeout = ((fn: TimerHandler, ms?: number, ...args: unknown[]) => {
    if (ms === 8_000 && typeof fn === "function") {
      undoCallback = () => fn(...(args as []));
      return 82 as unknown as ReturnType<typeof setTimeout>;
    }
    return originalSetTimeout(fn, ms, ...args);
  }) as typeof setTimeout;
  globalThis.clearTimeout = ((id?: unknown) => {
    cleared.push(id);
    return originalClearTimeout(id as never);
  }) as typeof clearTimeout;

  try {
    globalThis.fetch = (async () => new Response(null, { status: 204 })) as typeof fetch;
    const { unmount } = render(<ProfileFollowButton profileId="p1" handle="ada" initialFollowing={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Follow @ada" }));
    await screen.findByRole("button", { name: "Undo" });
    assert.equal(typeof undoCallback, "function");
    await act(async () => { undoCallback!(); });
    assert.equal(screen.queryByRole("button", { name: "Undo" }), null);
    assert.match(screen.getByRole("status").textContent ?? "", /You’ll hear about @ada’s new collections in Discover\./);

    fireEvent.click(screen.getByRole("button", { name: "Following @ada ✓" }));
    await screen.findByRole("button", { name: "Follow @ada" });
    fireEvent.click(screen.getByRole("button", { name: "Follow @ada" }));
    await screen.findByRole("button", { name: "Undo" });
    unmount();
    assert.ok(cleared.includes(82));
  } finally {
    globalThis.setTimeout = originalSetTimeout;
    globalThis.clearTimeout = originalClearTimeout;
  }
});

test("Profile follow button shows a sign-in prompt on a 401, linking back to the current path", async () => {
  window.history.pushState({}, "", "/@ada");
  try {
    stubFetch(() => new Response(JSON.stringify({ error: "Authentication required" }), { status: 401 }));
    render(<ProfileFollowButton profileId="p1" handle="ada" initialFollowing={false} />);

    fireEvent.click(screen.getByRole("button", { name: "Follow @ada" }));
    const link = await screen.findByRole("link", { name: "Sign in" });
    assert.equal(link.getAttribute("href"), "/signin?next=%2F%40ada");
    assert.match(screen.getByRole("status").textContent ?? "", /Sign in to follow @ada\./);
    assert.equal(screen.getByRole("button", { name: "Follow @ada" }).getAttribute("aria-pressed"), "false");
  } finally {
    window.history.pushState({}, "", "/");
  }
});

// ── FollowButton ───────────────────────────────────────────────────────────

const FOLLOW_BUTTON_PROPS = {
  publicationId: "pub-1",
  slug: "field-notes",
  name: "Field Notes",
  curatorHandle: "ada",
};

function renderFollowButton(props: Partial<typeof FOLLOW_BUTTON_PROPS> = {}, session: FakeSession = null) {
  return render(
    <AppProviders authClient={session ? fakeAuthClient(session) as never : undefined}>
      <FollowButton {...FOLLOW_BUTTON_PROPS} {...props} />
    </AppProviders>,
  );
}

function stubCollectionsFetch(
  handler: (url: string, method: string, body: unknown) => Response | Promise<Response>,
) {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    if (url.endsWith("/api/account/profile")) {
      return new Response(JSON.stringify({ profile: { handle: "ada", displayName: "Ada", bio: "" } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    return handler(url, method, body);
  }) as typeof fetch;
}

test("FollowButton takes its label from the followed list", async () => {
  stubCollectionsFetch(() => new Response(JSON.stringify({ publications: [{ id: "pub-1" }] }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  }));

  renderFollowButton({}, { user: { id: "u1", email: "ada@example.com" } });
  const button = await screen.findByRole("button", { name: "Following collection ✓" });
  assert.equal(button.getAttribute("aria-pressed"), "true");
  assert.ok(button.classList.contains("follow-control--primary"));
  assert.equal(button.hasAttribute("disabled"), false);
});

test("FollowButton stays disabled until preferences resolve", async () => {
  renderFollowButton();
  const button = screen.getByRole("button", { name: "Follow collection" });
  assert.equal(button.hasAttribute("disabled"), true);
  await waitFor(() => assert.equal(button.hasAttribute("disabled"), false));
  assert.equal(button.getAttribute("aria-pressed"), "false");
});

test("FollowButton follow shows Undo, and Undo calls unfollow", async () => {
  const calls: { url: string; method: string; body: unknown }[] = [];
  stubCollectionsFetch((url, method, body) => {
    calls.push({ url, method, body });
    if (url.includes("/api/collections/followed")) {
      return new Response(JSON.stringify({ publications: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response(null, { status: 204 });
  });

  renderFollowButton({}, { user: { id: "u1", email: "ada@example.com" } });
  const follow = await screen.findByRole("button", { name: "Follow collection" });
  await waitFor(() => assert.equal(follow.hasAttribute("disabled"), false));
  fireEvent.click(follow);

  const undo = await screen.findByRole("button", { name: "Undo" });
  const followed = screen.getByRole("button", { name: "Following collection ✓" });
  assert.equal(followed.getAttribute("aria-pressed"), "true");
  assert.match(screen.getByRole("status").textContent ?? "", /New entries will appear in your Reader\./);
  fireEvent.click(undo);

  await waitFor(() => assert.ok(screen.getByRole("button", { name: "Follow collection" })));
  assert.equal(screen.queryByRole("button", { name: "Undo" }), null);
  assert.equal(screen.getByRole("button", { name: "Follow collection" }).getAttribute("aria-pressed"), "false");
  assert.deepEqual(
    calls.filter((call) => call.method === "POST").map((call) => ({ url: call.url, body: call.body })),
    [
      { url: "/api/collections/follow", body: { publicationId: "pub-1" } },
      { url: "/api/collections/unfollow", body: { publicationId: "pub-1" } },
    ],
  );
});

test("FollowButton unfollow from the done state is one click and shows no Undo", async () => {
  const calls: string[] = [];
  let following = true;
  stubCollectionsFetch((url, method) => {
    calls.push(`${method} ${url}`);
    if (method === "POST" && url.endsWith("/api/collections/unfollow")) following = false;
    if (url.includes("/api/collections/followed")) {
      return new Response(JSON.stringify({ publications: following ? [{ id: "pub-1" }] : [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response(null, { status: 204 });
  });

  renderFollowButton({}, { user: { id: "u1", email: "ada@example.com" } });
  const followed = await screen.findByRole("button", { name: "Following collection ✓" });
  fireEvent.click(followed);
  await waitFor(() => assert.ok(screen.getByRole("button", { name: "Follow collection" })));
  assert.equal(screen.queryByRole("button", { name: "Undo" }), null);
  assert.equal(screen.queryByRole("dialog"), null);
  assert.ok(calls.includes("POST /api/collections/unfollow"));
});

test("FollowButton hides Undo when the 8 second timer fires and keeps the confirmation", async () => {
  const originalSetTimeout = globalThis.setTimeout;
  let undoCallback: (() => void) | null = null;
  globalThis.setTimeout = ((fn: TimerHandler, ms?: number, ...args: unknown[]) => {
    if (ms === 8_000 && typeof fn === "function") {
      undoCallback = () => fn(...(args as []));
      return 1 as unknown as ReturnType<typeof setTimeout>;
    }
    return originalSetTimeout(fn, ms, ...args);
  }) as typeof setTimeout;

  try {
    stubCollectionsFetch((url) => {
      if (url.includes("/api/collections/followed")) {
        return new Response(JSON.stringify({ publications: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(null, { status: 204 });
    });

    renderFollowButton({}, { user: { id: "u1", email: "ada@example.com" } });
    const follow = await screen.findByRole("button", { name: "Follow collection" });
    await waitFor(() => assert.equal(follow.hasAttribute("disabled"), false));
    fireEvent.click(follow);
    await screen.findByRole("button", { name: "Undo" });
    assert.equal(typeof undoCallback, "function");

    await act(async () => { undoCallback!(); });
    assert.equal(screen.queryByRole("button", { name: "Undo" }), null);
    assert.match(screen.getByRole("status").textContent ?? "", /New entries will appear in your Reader\./);
    assert.equal(screen.getByRole("button", { name: "Following collection ✓" }).getAttribute("aria-pressed"), "true");
  } finally {
    globalThis.setTimeout = originalSetTimeout;
  }
});

test("FollowButton clears the undo timer on unmount", async () => {
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  const cleared: unknown[] = [];
  globalThis.setTimeout = ((fn: TimerHandler, ms?: number, ...args: unknown[]) => {
    if (ms === 8_000 && typeof fn === "function") return 81 as unknown as ReturnType<typeof setTimeout>;
    return originalSetTimeout(fn, ms, ...args);
  }) as typeof setTimeout;
  globalThis.clearTimeout = ((id?: unknown) => {
    cleared.push(id);
    return originalClearTimeout(id as never);
  }) as typeof clearTimeout;

  try {
    stubCollectionsFetch((url) => {
      if (url.includes("/api/collections/followed")) {
        return new Response(JSON.stringify({ publications: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(null, { status: 204 });
    });

    const { unmount } = renderFollowButton({}, { user: { id: "u1", email: "ada@example.com" } });
    const follow = await screen.findByRole("button", { name: "Follow collection" });
    await waitFor(() => assert.equal(follow.hasAttribute("disabled"), false));
    fireEvent.click(follow);
    await screen.findByRole("button", { name: "Undo" });
    unmount();
    assert.ok(cleared.includes(81));
  } finally {
    globalThis.setTimeout = originalSetTimeout;
    globalThis.clearTimeout = originalClearTimeout;
  }
});

test("FollowButton signed-out follow adds a Reader source locally", async () => {
  const calls: string[] = [];
  stubCollectionsFetch((url, method) => {
    calls.push(`${method} ${url}`);
    return new Response(JSON.stringify({ publications: [] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  });

  renderFollowButton();
  const follow = await screen.findByRole("button", { name: "Follow collection" });
  await waitFor(() => assert.equal(follow.hasAttribute("disabled"), false));
  fireEvent.click(follow);

  await screen.findByRole("button", { name: "Following collection ✓" });
  assert.match(screen.getByRole("status").textContent ?? "", /New entries will appear in your Reader\./);
  assert.match(screen.getByRole("status").textContent ?? "", /Sign in to keep it on every device\./);
  await waitFor(() => {
    const saved = JSON.parse(localStorage.getItem("coeus.prefs.v1") ?? "{}");
    assert.ok(saved.customSources?.some((source: { id: string }) => source.id === "c:field-notes"));
  });
  assert.ok(!calls.some((entry) => entry.startsWith("POST /api/collections/follow")));
});

// ── SectionSwitches ────────────────────────────────────────────────────────

const SECTIONS_ALL_ON = {
  showFollowers: true,
  showFollowing: true,
  showReposts: true,
  showReplies: true,
  showLikes: true,
  likesVisibility: "public" as const,
};

test("Section switches are not rendered for a visitor", () => {
  const { container } = render(<SectionSwitches isOwner={false} initial={SECTIONS_ALL_ON} />);
  assert.equal(container.innerHTML, "");
});

test("Section switches offer only Followers and Following toggles", () => {
  render(<SectionSwitches isOwner initial={SECTIONS_ALL_ON} />);
  assert.ok(screen.getByRole("switch", { name: "Followers" }));
  assert.ok(screen.getByRole("switch", { name: "Following" }));
  assert.equal(screen.queryByRole("switch", { name: "Reposts" }), null);
  assert.equal(screen.queryByRole("switch", { name: "Replies" }), null);
  assert.equal(screen.queryByRole("switch", { name: "Likes" }), null);
  assert.equal(screen.queryByText(/who sees your likes/i), null);
});

test("Section switches toggle optimistically and roll back only the failed one", async () => {
  const bodies: Record<string, unknown>[] = [];
  globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    bodies.push(body);
    return new Response(null, { status: "showFollowers" in body ? 503 : 204 });
  }) as typeof fetch;

  render(<SectionSwitches isOwner initial={SECTIONS_ALL_ON} />);
  const followers = screen.getByRole("switch", { name: "Followers" });
  const following = screen.getByRole("switch", { name: "Following" });

  fireEvent.click(following);
  fireEvent.click(followers);

  await waitFor(() => assert.equal(followers.getAttribute("aria-checked"), "true"));
  assert.equal(following.getAttribute("aria-checked"), "false");
  assert.ok(screen.getByRole("status").textContent?.includes("Couldn’t save"));
  assert.deepEqual(bodies, [{ showFollowing: false }, { showFollowers: false }]);
});

test("Section switches PATCH just the one changed field", async () => {
  const bodies: string[] = [];
  globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
    bodies.push(String(init?.body ?? ""));
    return new Response(null, { status: 204 });
  }) as typeof fetch;

  render(<SectionSwitches isOwner initial={SECTIONS_ALL_ON} />);
  fireEvent.click(screen.getByRole("switch", { name: "Followers" }));
  await waitFor(() => assert.equal(bodies.length, 1));
  assert.deepEqual(JSON.parse(bodies[0]), { showFollowers: false });
});
