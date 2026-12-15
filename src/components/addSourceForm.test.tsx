import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import { JSDOM } from "jsdom";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://coeus.example/sources" });
Object.assign(globalThis, {
  window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement,
  IS_REACT_ACT_ENVIRONMENT: true,
});
const { cleanup, fireEvent, render, screen, waitFor } = await import("@testing-library/react");
const { AddSourceForm } = await import("./AddSourceForm");
const { DEFAULT_PREFS } = await import("@/lib/prefs");
const originalFetch = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = originalFetch; });

test("a collection link prefills its RSS feed for an anonymous reader", async () => {
  let submittedUrl = "";
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    submittedUrl = JSON.parse(String(init?.body)).url;
    return Response.json({ ok: true, preview: {
      id: "new-shelf", name: "New shelf", feedUrl: submittedUrl,
      homeUrl: "https://coeus.example/c/new-shelf", description: "", itemCount: 0,
    } });
  }) as typeof fetch;
  render(<AddSourceForm prefs={DEFAULT_PREFS} onChange={() => undefined} initialFeed="/c/new-shelf/rss.xml" />);
  assert.equal((screen.getByPlaceholderText("https://example.substack.com") as HTMLInputElement).value, "/c/new-shelf/rss.xml");
  fireEvent.click(screen.getByRole("button", { name: "Preview" }));
  await waitFor(() => assert.equal(submittedUrl, "https://coeus.example/c/new-shelf/rss.xml"));
  assert.ok(await screen.findByRole("button", { name: "Add to reader" }));
});
