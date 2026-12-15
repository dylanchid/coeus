import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import { JSDOM } from "jsdom";
import type { UserPrefs } from "@/lib/types";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://coeus.example/sources" });
Object.assign(globalThis, {
  window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement,
  DOMParser: dom.window.DOMParser, IS_REACT_ACT_ENVIRONMENT: true,
});
const { cleanup, fireEvent, render, screen, waitFor } = await import("@testing-library/react");
const { OpmlControls } = await import("./OpmlControls");
const { DEFAULT_PREFS } = await import("@/lib/prefs");
afterEach(cleanup);

test("the OPML picker adds subscriptions to shared preferences", async () => {
  const state: { patch: Partial<UserPrefs> | null } = { patch: null };
  render(<OpmlControls prefs={{ ...DEFAULT_PREFS, sourceOrder: [] }} onChange={(next) => { state.patch = next; }} />);
  const xml = '<opml version="2.0"><body><outline text="New blog" xmlUrl="https://new.example.com/feed"/></body></opml>';
  const file = { size: xml.length, text: async () => xml };
  fireEvent.change(screen.getByLabelText("Import OPML"), { target: { files: [file] } });
  await waitFor(() => assert.ok(state.patch));
  assert.deepEqual(state.patch?.sourceOrder, ["new-blog"]);
  assert.equal(state.patch?.customSources?.length, 1);
  assert.match(screen.getByRole("status").textContent ?? "", /Imported 1 feeds/);
});
