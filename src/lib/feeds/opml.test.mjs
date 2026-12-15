import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import { SOURCE_CATALOG, sanitizeCustomSources, storedSourceOrder } from "./sources.ts";
import { exportSourcesOpml, importSourcesOpml } from "./opml.ts";

globalThis.DOMParser = new JSDOM("").window.DOMParser;

const hn = SOURCE_CATALOG.find((source) => source.id === "hn");
const custom = { ...hn, id: "my-blog", name: "Me & You", feedUrl: "https://blog.example.com/rss", homeUrl: "https://blog.example.com", topic: "all" };
const base = { version: 1, sourceOrder: [], customSources: [], hiddenSources: [] };
const prefs = { ...base, sourceOrder: ["hn", "my-blog"], customSources: [custom] };

test("OPML export includes enabled catalog and custom feeds in Reader order", () => {
  const output = exportSourcesOpml(prefs);
  const doc = new DOMParser().parseFromString(output, "application/xml");
  assert.equal(doc.querySelector("parsererror"), null);
  const outlines = [...doc.getElementsByTagName("outline")];
  assert.deepEqual(outlines.map((entry) => entry.getAttribute("xmlUrl")), [hn.feedUrl, custom.feedUrl]);
  assert.equal(outlines[1].getAttribute("text"), "Me & You", "names are XML escaped");
  assert.equal(output.includes("&amp;"), true);
});

test("OPML import adds known and custom feeds, skips duplicates and unsafe URLs", () => {
  const input = `<?xml version="1.0"?><opml version="2.0"><body>
    <outline text="Folder"><outline text="Hacker News" xmlUrl="${hn.feedUrl}"/>
    <outline text="New &amp; useful" xmlUrl="https://new.example.com/feed/" htmlUrl="https://new.example.com/"/>
    <outline text="Duplicate" xmlUrl="https://new.example.com/feed"/>
    <outline text="Insecure" xmlUrl="http://local.example.com/rss"/></outline>
  </body></opml>`;
  const result = importSourcesOpml(input, { ...base, hiddenSources: ["hn"] });
  assert.deepEqual(result.prefs.sourceOrder, ["hn", "new-useful"]);
  assert.equal(result.prefs.customSources[0].name, "New & useful");
  assert.equal(result.prefs.customSources[0].feedUrl, "https://new.example.com/feed/");
  assert.deepEqual(result.prefs.hiddenSources, []);
  assert.deepEqual([result.addedBuiltIn, result.addedCustom, result.enabledCustom, result.alreadyPresent, result.skipped], [1, 1, 0, 0, 2]);
  const sanitized = sanitizeCustomSources(result.prefs.customSources);
  assert.deepEqual(storedSourceOrder(result.prefs.sourceOrder, sanitized), result.prefs.sourceOrder, "all imported ids survive preference validation");
  const again = importSourcesOpml(input, result.prefs);
  assert.deepEqual([again.addedBuiltIn, again.addedCustom, again.alreadyPresent], [0, 0, 2]);
  assert.equal(again.prefs.customSources.length, 1);
});

test("OPML import re-enables a custom feed already saved but removed from Reader", () => {
  const input = `<opml version="2.0"><body><outline text="Me &amp; You" xmlUrl="${custom.feedUrl}"/></body></opml>`;
  const result = importSourcesOpml(input, { ...base, customSources: [custom] });
  assert.deepEqual(result.prefs.sourceOrder, ["my-blog"]);
  assert.equal(result.enabledCustom, 1);
  assert.equal(result.addedCustom, 0);
});

test("OPML import refuses malformed XML and entity declarations", () => {
  assert.throws(() => importSourcesOpml("<opml><body>", prefs), /valid OPML/);
  assert.throws(() => importSourcesOpml('<!DOCTYPE opml [<!ENTITY x "y">]><opml><body/></opml>', prefs), /document definitions/);
});

test("OPML exports portable collection links and recognizes them on re-import", () => {
  const collection = {
    ...custom, id: "c:reader-picks", feedUrl: "/c/reader-picks/rss.xml", homeUrl: "/c/reader-picks",
  };
  const collectionPrefs = { ...base, sourceOrder: [collection.id], customSources: [collection] };
  const origin = "https://coeus.example";
  const output = exportSourcesOpml(collectionPrefs, origin);
  const outline = new DOMParser().parseFromString(output, "application/xml").querySelector("outline");
  assert.equal(outline.getAttribute("xmlUrl"), "https://coeus.example/c/reader-picks/rss.xml");
  assert.equal(outline.getAttribute("htmlUrl"), "https://coeus.example/c/reader-picks");

  const added = importSourcesOpml(output, base, origin);
  assert.equal(added.prefs.customSources[0].feedUrl, "https://coeus.example/c/reader-picks/rss.xml");
  const existing = importSourcesOpml(output, collectionPrefs, origin);
  assert.equal(existing.alreadyPresent, 1);
  assert.equal(existing.prefs.customSources.length, 1);
});
