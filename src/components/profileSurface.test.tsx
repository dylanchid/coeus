import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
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

const React = await import("react");
const { cleanup, render, screen } = await import("@testing-library/react");
const { AppRouterContext } = await import("next/dist/shared/lib/app-router-context.shared-runtime");
const { PathnameContext } = await import("next/dist/shared/lib/hooks-client-context.shared-runtime");
const { fireEvent } = await import("@testing-library/react");
const { ProfileTabs } = await import("./ProfileTabs");
const { ProfileSidebar } = await import("./ProfileSidebar");
const { ProfileFollowList } = await import("./ProfileFollowList");
const { VisibilitySelect } = await import("./VisibilitySelect");
const { DiscoverViewTabs } = await import("./DiscoverViewTabs");
const { FollowingFeed } = await import("./FollowingFeed");
const { AppProviders } = await import("./AppProviders");
const { PostPublishPanel } = await import("./PostPublishPanel");

interface FetchLog { url: string; method: string; body: unknown; }
function stubPostFetch(status: (url: string) => number) {
  const log: FetchLog[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    log.push({ url, method: (init?.method ?? "GET").toUpperCase(), body: init?.body ? JSON.parse(String(init.body)) : null });
    return new Response(null, { status: status(url) });
  }) as typeof fetch;
  return log;
}

function follower(overrides = {}) {
  return {
    id: `id-${Math.random().toString(36).slice(2)}`,
    handle: "grace",
    displayName: "Grace Hopper",
    avatarUrl: null,
    bio: "Compiler pioneer",
    ...overrides,
  };
}
const { deriveProfileView, DEFAULT_SECTION_SWITCHES } = await import("@/lib/profiles/publicProfile");

const PROFILE_ID = "00000000-0000-0000-0000-000000000abc";

let fetchCalls = 0;
const noFetch = (async () => {
  fetchCalls += 1;
  return new Response(null, { status: 200 });
}) as typeof fetch;

afterEach(() => {
  cleanup();
  fetchCalls = 0;
  globalThis.fetch = noFetch;
});

function profile(overrides = {}) {
  return {
    id: PROFILE_ID,
    handle: "ada",
    displayName: "Ada Lovelace",
    bio: null,
    location: null,
    links: [],
    avatarUrl: null,
    coverUrl: null,
    pinnedCollectionSlugs: [],
    sections: DEFAULT_SECTION_SWITCHES,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function renderWithRouter(ui: React.ReactElement) {
  const router = {
    push: test.mock.fn(),
    replace: test.mock.fn(),
    refresh: test.mock.fn(),
    back: test.mock.fn(),
    forward: test.mock.fn(),
    prefetch: test.mock.fn(),
  };
  return render(
    <AppRouterContext.Provider value={router as never}>
      <PathnameContext.Provider value="/@ada">{ui}</PathnameContext.Provider>
    </AppRouterContext.Provider>
  );
}

// ── ProfileTabs: the follow button ─────────────────────────────────────────

test("ProfileTabs renders the follow button for a signed-in non-owner, seeded and with no fetch on mount", () => {
  globalThis.fetch = noFetch;
  renderWithRouter(
    <ProfileTabs
      handle="ada"
      isOwner={false}
      follow={{ profileId: PROFILE_ID, initialFollowing: true }}
    />
  );
  const button = screen.getByRole("button", { name: /following/i });
  assert.equal(button.getAttribute("aria-pressed"), "true");
  assert.equal(fetchCalls, 0);
  assert.ok(screen.getByRole("link", { name: "RSS ↗" }));
  assert.ok(screen.getByRole("button", { name: "Copy link" }));
});

test("ProfileTabs shows the owner an Edit link and no follow button", () => {
  renderWithRouter(<ProfileTabs handle="ada" isOwner follow={null} />);
  assert.ok(screen.getByRole("link", { name: /edit profile/i }));
  assert.equal(screen.queryByRole("button", { name: /follow/i }), null);
  assert.equal(screen.queryByRole("link", { name: /follow @/i }), null);
  assert.ok(screen.getByRole("link", { name: "RSS ↗" }));
});

test("ProfileTabs shows a logged-out visitor a Follow @handle sign-in link", () => {
  renderWithRouter(<ProfileTabs handle="ada" isOwner={false} follow={null} />);
  const link = screen.getByRole("link", { name: "Follow @ada" });
  assert.equal(link.getAttribute("href"), "/signin?next=%2F%40ada");
  assert.ok(link.classList.contains("follow-control"));
  assert.ok(link.classList.contains("follow-control--secondary"));
  assert.equal(screen.queryByRole("button", { name: /follow/i }), null);
  assert.equal(screen.queryByRole("link", { name: /edit profile/i }), null);
});

// ── ProfileSidebar: section switches + person-follow figure ────────────────

test("ProfileSidebar renders SectionSwitches for the owner only", () => {
  const view = deriveProfileView(profile(), [], { kind: "owner", id: PROFILE_ID }, {
    sections: DEFAULT_SECTION_SWITCHES,
    followers: 3,
    following: 1,
  });
  const { rerender } = render(
    <ProfileSidebar view={view} sectionSwitches={DEFAULT_SECTION_SWITCHES} />
  );
  assert.ok(screen.getByRole("group", { name: /show on profile/i }));

  const visitorView = deriveProfileView(profile(), [], { kind: "anonymous" }, {
    sections: DEFAULT_SECTION_SWITCHES,
    followers: 3,
    following: 1,
  });
  rerender(<ProfileSidebar view={visitorView} sectionSwitches={null} />);
  assert.equal(screen.queryByRole("group", { name: /show on profile/i }), null);
});

test("ProfileSidebar hides follower figures from visitors on the shelf", () => {
  const view = deriveProfileView(profile(), [], { kind: "anonymous" }, {
    sections: DEFAULT_SECTION_SWITCHES,
    followers: 9,
    following: 2,
  });
  render(<ProfileSidebar view={view} sectionSwitches={null} />);
  assert.equal(screen.queryByText("Followers"), null);
  assert.equal(screen.queryByText("Following"), null);
  assert.ok(screen.getByText("Collections"));
});

test("ProfileSidebar shows the owner a quiet followers and following line", () => {
  const view = deriveProfileView(profile(), [], { kind: "owner", id: PROFILE_ID }, {
    sections: DEFAULT_SECTION_SWITCHES,
    followers: 9,
    following: 2,
  });
  render(<ProfileSidebar view={view} sectionSwitches={DEFAULT_SECTION_SWITCHES} />);
  assert.ok(screen.getByRole("link", { name: "9 followers" }));
  assert.ok(screen.getByRole("link", { name: "2 following" }));
});

test("ProfileTabs has no legacy tab navigation links", () => {
  renderWithRouter(<ProfileTabs handle="ada" isOwner={false} follow={null} />);
  assert.equal(screen.queryByRole("link", { name: "Overview" }), null);
  assert.equal(screen.queryByRole("link", { name: "Collections" }), null);
});

test("the profile page loader does not import conversation or post publication stores", () => {
  const pagePath = fileURLToPath(new URL("../app/(public)/(site)/u/[handle]/page.tsx", import.meta.url));
  const source = readFileSync(pagePath, "utf8");
  assert.equal(source.includes("postPublicationStore"), false);
  assert.equal(source.includes("conversationProfileStore"), false);
});

// ── VisibilitySelect ───────────────────────────────────────────────────────

test("VisibilitySelect offers all four tiers with plain-word accessible names", () => {
  const changes: string[] = [];
  render(<VisibilitySelect value="unlisted" onChange={(v) => changes.push(v)} />);
  for (const name of [/^Private$/, /^Followers only$/, /link only/i, /discoverable/i]) {
    assert.ok(screen.getByRole("option", { name }));
  }
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "followers" } });
  assert.deepEqual(changes, ["followers"]);
});

test("VisibilitySelect option text carries the glyph even though the a11y name does not", () => {
  render(<VisibilitySelect value="public" onChange={() => {}} />);
  const option = screen.getByRole("option", { name: /^Private$/ });
  assert.match(option.textContent ?? "", /●/);
});

test("VisibilitySelect narrows to the allowed set", () => {
  render(<VisibilitySelect value="public" onChange={() => {}} allow={["unlisted", "public"]} />);
  assert.equal(screen.queryByRole("option", { name: /^Private$/ }), null);
  assert.ok(screen.getByRole("option", { name: /discoverable/i }));
});

// ── ProfileFollowList ──────────────────────────────────────────────────────

test("ProfileFollowList headings match the direction and count", () => {
  const { rerender } = renderWithRouter(
    <ProfileFollowList
      handle="ada" direction="followers" isOwner={false} hiddenFromProfile={false}
      count={1} items={[follower()]} hasMore={false} nextCursor={null} onCursor={false}
    />
  );
  assert.ok(screen.getByRole("heading", { name: "1 follower" }));

  rerender(
    <AppRouterContext.Provider value={{} as never}>
      <PathnameContext.Provider value="/@ada/following">
        <ProfileFollowList
          handle="ada" direction="following" isOwner={false} hiddenFromProfile={false}
          count={4} items={[follower()]} hasMore={false} nextCursor={null} onCursor={false}
        />
      </PathnameContext.Provider>
    </AppRouterContext.Provider>
  );
  assert.ok(screen.getByRole("heading", { name: "Following 4" }));
});

test("ProfileFollowList shows the owner a hidden-from-profile note, a visitor never sees it", () => {
  const { rerender } = renderWithRouter(
    <ProfileFollowList
      handle="ada" direction="followers" isOwner hiddenFromProfile
      count={2} items={[follower(), follower()]} hasMore={false} nextCursor={null} onCursor={false}
    />
  );
  assert.ok(screen.getByText(/hidden from your profile/i));

  rerender(
    <AppRouterContext.Provider value={{} as never}>
      <PathnameContext.Provider value="/@ada/followers">
        <ProfileFollowList
          handle="ada" direction="followers" isOwner={false} hiddenFromProfile={false}
          count={2} items={[follower()]} hasMore={false} nextCursor={null} onCursor={false}
        />
      </PathnameContext.Provider>
    </AppRouterContext.Provider>
  );
  assert.equal(screen.queryByText(/hidden from your profile/i), null);
});

test("ProfileFollowList renders an Older link only when there is a next page", () => {
  const { rerender } = renderWithRouter(
    <ProfileFollowList
      handle="ada" direction="followers" isOwner={false} hiddenFromProfile={false}
      count={40} items={[follower()]} hasMore nextCursor="2026-05-05T00:00:00.000Z" onCursor={false}
    />
  );
  const older = screen.getByRole("link", { name: /older/i });
  assert.match(older.getAttribute("href") ?? "", /cursor=2026-05-05/);
  assert.equal(screen.queryByRole("link", { name: /newest/i }), null);

  rerender(
    <AppRouterContext.Provider value={{} as never}>
      <PathnameContext.Provider value="/@ada/followers">
        <ProfileFollowList
          handle="ada" direction="followers" isOwner={false} hiddenFromProfile={false}
          count={40} items={[follower()]} hasMore={false} nextCursor={null} onCursor
        />
      </PathnameContext.Provider>
    </AppRouterContext.Provider>
  );
  assert.ok(screen.getByRole("link", { name: /newest/i }));
  assert.equal(screen.queryByRole("link", { name: /older/i }), null);
});

test("ProfileFollowList empty state names the direction", () => {
  renderWithRouter(
    <ProfileFollowList
      handle="ada" direction="following" isOwner={false} hiddenFromProfile={false}
      count={0} items={[]} hasMore={false} nextCursor={null} onCursor={false}
    />
  );
  assert.ok(screen.getByText(/@ada isn’t following anyone yet/i));
});

// ── Discover: Following view ───────────────────────────────────────────────

test("DiscoverViewTabs marks the active view with aria-current", () => {
  const { rerender } = renderWithRouter(<DiscoverViewTabs current="everyone" />);
  assert.equal(screen.getByRole("link", { name: "Everyone" }).getAttribute("aria-current"), "page");
  assert.equal(screen.getByRole("link", { name: "Following" }).getAttribute("aria-current"), null);

  rerender(
    <AppRouterContext.Provider value={{} as never}>
      <PathnameContext.Provider value="/discover">
        <DiscoverViewTabs current="following" />
      </PathnameContext.Provider>
    </AppRouterContext.Provider>
  );
  assert.equal(screen.getByRole("link", { name: "Following" }).getAttribute("aria-current"), "page");
});

test("FollowingFeed renders collections with Follow collection, entries copy, and an empty state", () => {
  const { rerender } = renderWithRouter(
    <AppProviders>
      <FollowingFeed
        items={[
          {
            kind: "collection",
            publishedAt: "2026-06-06T00:00:00.000Z",
            publicationId: "pub-field-notes",
            slug: "notes",
            name: "Field Notes",
            description: "d",
            curatorNote: "",
            attribution: "",
            itemCount: 2,
          },
        ]}
        hasMore
        offset={0}
        pageSize={20}
      />
    </AppProviders>,
  );
  assert.ok(screen.getByRole("link", { name: "Field Notes" }));
  assert.ok(screen.getByText("2 entries"));
  assert.ok(screen.getByRole("button", { name: "Follow collection" }));
  assert.ok(screen.getByRole("link", { name: /older/i }));

  rerender(
    <AppRouterContext.Provider value={{} as never}>
      <PathnameContext.Provider value="/discover">
        <FollowingFeed items={[]} hasMore={false} offset={0} pageSize={20} />
      </PathnameContext.Provider>
    </AppRouterContext.Provider>
  );
  assert.ok(screen.getByText(/haven’t published a collection you can see yet/i));
});

// ── PostPublishPanel ───────────────────────────────────────────────────────

test("PostPublishPanel publishes an unpublished item with only the three allowed fields", async () => {
  const log = stubPostFetch(() => 201);
  render(<PostPublishPanel itemLocalId="item-9" initialPost={null} />);
  assert.ok(screen.getByText("Publish as post"));

  fireEvent.change(screen.getByRole("textbox"), { target: { value: "read this" } });
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "followers" } });
  fireEvent.click(screen.getByRole("button", { name: /publish post/i }));

  await screen.findByText("Published.");
  assert.equal(log.length, 1);
  assert.equal(log[0].url, "/api/posts/publish");
  assert.deepEqual(log[0].body, { itemLocalId: "item-9", visibility: "followers", commentary: "read this" });
});

test("PostPublishPanel surfaces a 404 as a sync hint, not a generic error", async () => {
  stubPostFetch(() => 404);
  render(<PostPublishPanel itemLocalId="item-x" initialPost={null} />);
  fireEvent.click(screen.getByRole("button", { name: /publish post/i }));
  await screen.findByText(/sync this item first/i);
});

test("PostPublishPanel shows a published item's tier and unpublishes it", async () => {
  const log = stubPostFetch(() => 204);
  render(<PostPublishPanel itemLocalId="item-2" initialPost={{ visibility: "public", commentary: "hi" }} />);
  assert.ok(screen.getByText("Published post"));
  assert.ok(screen.getByText("Public — discoverable"));

  fireEvent.click(screen.getByRole("button", { name: /unpublish/i }));
  await screen.findByText("Unpublished.");
  assert.equal(log[0].url, "/api/posts/unpublish");
  assert.deepEqual(log[0].body, { itemLocalId: "item-2" });
  assert.equal(screen.queryByRole("button", { name: /unpublish/i }), null);
});

test("the derived view handed to the sidebar never serialises the profile UUID", () => {
  const view = deriveProfileView(profile(), [], { kind: "anonymous" }, {
    sections: DEFAULT_SECTION_SWITCHES,
    followers: 1,
    following: 1,
  });
  assert.equal(JSON.stringify(view).includes(PROFILE_ID), false);
});

