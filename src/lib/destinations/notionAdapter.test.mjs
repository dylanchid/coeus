import assert from "node:assert/strict";
import test from "node:test";

import { NotionAdapter } from "./notionAdapter.server.ts";
import { createDemoArchive } from "../archive/archiveFixtures.ts";

const CONFIG = { databaseId: "db-1", workspaceName: "Acme" };
const ITEM = createDemoArchive().items[0];
const BODY_TEXT = [ITEM.summary, ITEM.note].filter(Boolean).join("\n\n") || ITEM.url;

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

function fetcherFromScript(script) {
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push({ url: String(url), method: init?.method ?? "GET", body: init?.body ? JSON.parse(init.body) : undefined });
    const next = script[calls.length - 1];
    if (!next) throw new Error(`Unexpected call ${calls.length}: ${String(url)}`);
    return next;
  };
  return { fetcher, calls };
}

test("pushUpsert looks the item up first, then POSTs a new page keyed by item id (no property PATCH)", async () => {
  const { fetcher, calls } = fetcherFromScript([
    jsonResponse({ results: [] }),
    jsonResponse({ id: "page-1" }),
  ]);
  const adapter = new NotionAdapter(CONFIG, "token", fetcher);
  const result = await adapter.pushUpsert(ITEM, null);

  assert.equal(calls.length, 2);
  assert.equal(calls[0].method, "POST");
  assert.match(calls[0].url, /\/v1\/databases\/db-1\/query$/);
  assert.deepEqual(calls[0].body.filter, { property: "Coeus ID", rich_text: { equals: ITEM.id } });
  assert.equal(calls[1].method, "POST");
  assert.match(calls[1].url, /\/v1\/pages$/);
  assert.deepEqual(calls[1].body.parent, { database_id: "db-1" });
  assert.equal(calls[1].body.properties["Coeus ID"].rich_text[0].text.content, ITEM.id);
  assert.equal(calls[1].body.children[0].type, "paragraph");
  assert.equal(calls[1].body.children[0].paragraph.rich_text[0].text.content, BODY_TEXT.slice(0, 2000));
  assert.deepEqual(result, { ok: true, externalRef: "page-1", httpStatus: 200 });
});

test("a missing Coeus ID property is added once, then the lookup is retried", async () => {
  const { fetcher, calls } = fetcherFromScript([
    jsonResponse({ code: "validation_error", message: "Could not find property with name or id: Coeus ID" }, 400),
    jsonResponse({ id: "db-1" }),
    jsonResponse({ results: [] }),
    jsonResponse({ id: "page-1" }),
    jsonResponse({ results: [] }),
    jsonResponse({ id: "page-2" }),
  ]);
  const adapter = new NotionAdapter(CONFIG, "token", fetcher);
  const first = await adapter.pushUpsert(ITEM, null);
  const second = await adapter.pushUpsert({ ...ITEM, id: "other-item" }, null);

  assert.equal(calls[1].method, "PATCH");
  assert.match(calls[1].url, /\/v1\/databases\/db-1$/);
  assert.deepEqual(calls[1].body, { properties: { "Coeus ID": { rich_text: {} } } });
  assert.equal(calls.filter((call) => /\/v1\/databases\/db-1$/.test(call.url)).length, 1, "ensured once per adapter");
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
});

test("a failed property add stops the create so it cannot write a page without its key", async () => {
  const { fetcher, calls } = fetcherFromScript([
    jsonResponse({ code: "validation_error", message: "Could not find property" }, 400),
    jsonResponse({ message: "forbidden" }, 403),
  ]);
  const adapter = new NotionAdapter(CONFIG, "token", fetcher, { retries: 0 });
  const result = await adapter.pushUpsert(ITEM, null);
  assert.equal(result.ok, false);
  assert.equal(result.authError, true);
  assert.equal(calls.length, 2, "no POST /pages after a failed property add");
});

test("a redelivered create adopts the page a timed-out attempt already made instead of duplicating it", async () => {
  const { fetcher, calls } = fetcherFromScript([
    jsonResponse({ results: [{ id: "page-orphan" }] }),
    jsonResponse({ id: "page-orphan" }),
    jsonResponse({ results: [{ id: "block-1", type: "paragraph" }] }),
    jsonResponse({ id: "block-1" }),
  ]);
  const adapter = new NotionAdapter(CONFIG, "token", fetcher);
  const result = await adapter.pushUpsert(ITEM, null);

  assert.ok(!calls.some((call) => call.method === "POST" && /\/v1\/pages$/.test(call.url)), "no second page is created");
  assert.match(calls[1].url, /\/v1\/pages\/page-orphan$/);
  assert.deepEqual(result, { ok: true, externalRef: "page-orphan", httpStatus: 200 });
});

test("a failed lookup stops the create so it cannot duplicate", async () => {
  const { fetcher, calls } = fetcherFromScript([
    jsonResponse({ message: "boom" }, 500),
  ]);
  const adapter = new NotionAdapter(CONFIG, "token", fetcher, { retries: 0 });
  const result = await adapter.pushUpsert(ITEM, null);
  assert.equal(result.ok, false);
  assert.equal(calls.length, 1, "no POST /pages after a failed lookup");
});

test("pushUpsert PATCHes title and rewrites the first paragraph when an externalRef is known", async () => {
  const { fetcher, calls } = fetcherFromScript([
    jsonResponse({ id: "page-1" }),
    jsonResponse({ results: [{ id: "block-1", type: "paragraph" }] }),
    jsonResponse({ id: "block-1" }),
  ]);
  const adapter = new NotionAdapter(CONFIG, "token", fetcher);
  const result = await adapter.pushUpsert(ITEM, "page-1");

  assert.equal(calls.length, 3);
  assert.equal(calls[0].method, "PATCH");
  assert.match(calls[0].url, /\/v1\/pages\/page-1$/);
  assert.equal(calls[0].body.properties.Name.title[0].text.content, ITEM.title.slice(0, 2000));
  assert.equal(calls[0].body.children, undefined, "PATCH /pages cannot rewrite children");
  assert.equal(calls[1].method, "GET");
  assert.match(calls[1].url, /\/v1\/blocks\/page-1\/children/);
  assert.equal(calls[2].method, "PATCH");
  assert.match(calls[2].url, /\/v1\/blocks\/block-1$/);
  assert.equal(calls[2].body.paragraph.rich_text[0].text.content, BODY_TEXT.slice(0, 2000));
  assert.deepEqual(calls[2].body.paragraph.rich_text[0].text.link, { url: ITEM.url });
  assert.deepEqual(result, { ok: true, externalRef: "page-1", httpStatus: 200 });
});

test("pushUpsert appends a body paragraph when the page has no paragraph child", async () => {
  const { fetcher, calls } = fetcherFromScript([
    jsonResponse({ id: "page-1" }),
    jsonResponse({ results: [] }),
    jsonResponse({ results: [] }),
  ]);
  const adapter = new NotionAdapter(CONFIG, "token", fetcher);
  const result = await adapter.pushUpsert(ITEM, "page-1");

  assert.equal(calls[2].method, "PATCH");
  assert.match(calls[2].url, /\/v1\/blocks\/page-1\/children$/);
  assert.equal(calls[2].body.children[0].type, "paragraph");
  assert.equal(calls[2].body.children[0].paragraph.rich_text[0].text.content, BODY_TEXT.slice(0, 2000));
  assert.deepEqual(result, { ok: true, externalRef: "page-1", httpStatus: 200 });
});

test("a failed body rewrite is not reported as a successful update", async () => {
  const { fetcher } = fetcherFromScript([
    jsonResponse({ id: "page-1" }),
    jsonResponse({ results: [{ id: "block-1", type: "paragraph" }] }),
    jsonResponse({ message: "Could not update block" }, 400),
  ]);
  const adapter = new NotionAdapter(CONFIG, "token", fetcher);
  const result = await adapter.pushUpsert(ITEM, "page-1");
  assert.deepEqual(result, { ok: false, httpStatus: 400, error: "Could not update block" });
});

test("pushDelete archives the page rather than deleting it", async () => {
  const { fetcher, calls } = fetcherFromScript([jsonResponse({ id: "page-1", archived: true })]);
  const adapter = new NotionAdapter(CONFIG, "token", fetcher);
  const result = await adapter.pushDelete(ITEM.id, "page-1");

  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "PATCH");
  assert.deepEqual(calls[0].body, { archived: true });
  assert.deepEqual(result, { ok: true, httpStatus: 200 });
});

test("a 401 is mapped to an authError, distinct from a 429 rate limit", async () => {
  const unauthorized = fetcherFromScript([jsonResponse({ message: "API token is invalid." }, 401)]);
  const unauthorizedAdapter = new NotionAdapter(CONFIG, "bad-token", unauthorized.fetcher);
  const authFailure = await unauthorizedAdapter.pushUpsert(ITEM, null);
  assert.deepEqual(authFailure, { ok: false, httpStatus: 401, authError: true, error: "Notion authentication failed" });

  // retries:0 isolates the status mapping from the retry/backoff behaviour,
  // which is covered in httpRetry.test.mjs.
  const rateLimited = fetcherFromScript([jsonResponse({ message: "rate limited" }, 429)]);
  const rateLimitedAdapter = new NotionAdapter(CONFIG, "token", rateLimited.fetcher, { retries: 0 });
  const rateLimitFailure = await rateLimitedAdapter.pushUpsert(ITEM, null);
  assert.deepEqual(rateLimitFailure, { ok: false, httpStatus: 429, error: "Notion rate limit exceeded" });
  assert.equal(rateLimitFailure.authError, undefined);
});

test("a 429 is retried before it is finally mapped to a retryable failure", async () => {
  const script = [
    jsonResponse({ message: "rate limited" }, 429),
    jsonResponse({ message: "rate limited" }, 429),
    jsonResponse({ message: "rate limited" }, 429),
  ];
  const { fetcher, calls } = fetcherFromScript(script);
  const adapter = new NotionAdapter(CONFIG, "token", fetcher, { retries: 2, sleep: async () => {} });
  const result = await adapter.pushUpsert(ITEM, null);
  assert.equal(calls.length, 3, "the first attempt plus two retries");
  assert.deepEqual(result, { ok: false, httpStatus: 429, error: "Notion rate limit exceeded" });
});

test("pushUpsert un-archives and updates existing pages and rewrites body", async () => {
  const { fetcher, calls } = fetcherFromScript([
    jsonResponse({ id: "page-1" }),
    jsonResponse({ results: [{ id: "block-1", type: "paragraph" }] }),
    jsonResponse({ id: "block-1" }),
  ]);
  const adapter = new NotionAdapter(CONFIG, "token", fetcher);
  const result = await adapter.pushUpsert(ITEM, "page-1");

  assert.equal(calls[0].method, "PATCH");
  assert.deepEqual(calls[0].body, {
    archived: false,
    properties: { Name: { title: [{ text: { content: ITEM.title } }] } },
  });
  assert.deepEqual(result, { ok: true, externalRef: "page-1", httpStatus: 200 });
});

test("pushDelete treats 404 as already archived", async () => {
  const { fetcher } = fetcherFromScript([jsonResponse({ message: "Could not find page" }, 404)]);
  const adapter = new NotionAdapter(CONFIG, "token", fetcher);
  const result = await adapter.pushDelete(ITEM.id, "page-missing");
  assert.deepEqual(result, { ok: true, httpStatus: 404 });
});

test("a 5xx surfaces Notion's error message without an auth flag", async () => {
  const { fetcher } = fetcherFromScript([jsonResponse({ message: "Internal server error" }, 500)]);
  const adapter = new NotionAdapter(CONFIG, "token", fetcher);
  const result = await adapter.pushUpsert(ITEM, null);
  assert.deepEqual(result, { ok: false, httpStatus: 500, error: "Internal server error" });
});
