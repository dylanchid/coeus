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
const { AppearancePanel } = await import("./settings/AppearancePanel");
const { RankingControls } = await import("./settings/RankingControls");
const { ProfileView } = await import("./ProfileView");

afterEach(() => {
  cleanup();
});

test("AppearancePanel updates measure and lineHeight controls", () => {
  const patches: Array<Partial<typeof DEFAULT_PREFS>> = [];
  render(
    <AppearancePanel
      prefs={DEFAULT_PREFS}
      onChange={(patch) => patches.push(patch)}
    />
  );

  fireEvent.click(screen.getByRole("button", { name: "Narrow" }));
  fireEvent.click(screen.getByRole("button", { name: "Relaxed" }));

  assert.deepEqual(patches, [{ measure: "narrow" }, { lineHeight: "relaxed" }]);
});

test("RankingControls applies templates and previews live ranking tester", () => {
  const patches: Array<Partial<typeof DEFAULT_PREFS>> = [];
  render(
    <RankingControls
      prefs={DEFAULT_PREFS}
      orderedSources={[]}
      onChange={(patch) => patches.push(patch)}
    />
  );

  fireEvent.click(screen.getByRole("button", { name: "+ Deep technical" }));
  assert.equal(patches.length, 1);
  assert.ok((patches[0].keywordRules?.length ?? 0) >= 4);

  fireEvent.click(screen.getByRole("button", { name: "Live tester" }));
  assert.ok(screen.getByLabelText("Live ranking tester"));
  assert.ok(screen.getByText(/Postgres migration/));
});

test("ProfileView applies inherited curator theme and palette tokens", () => {
  const { container } = render(
    <ProfileView
      view={{
        handle: "ada",
        displayName: "Ada",
        bio: "Curator",
        location: null,
        links: [],
        avatarUrl: null,
        coverUrl: null,
        collections: [],
        figures: { collections: 0, followers: 0, following: 0 },
        visibleSections: {},
        isOwner: false,
      }}
      tab="collections"
      paginatedCollections={{ cards: [], hasMore: false, nextCursor: null }}
      inheritedTheme={{ theme: "light", palette: "copper" }}
    />
  );

  const root = container.querySelector(".profile-theme-scope");
  assert.ok(root);
  assert.equal(root.getAttribute("data-theme"), "light");
  assert.equal(root.getAttribute("data-palette"), "copper");
});
