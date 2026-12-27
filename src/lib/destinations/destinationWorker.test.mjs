import assert from "node:assert/strict";
import test from "node:test";

import { createInitialSyncSnapshot } from "../archive/archiveSync.ts";
import { createDemoArchive } from "../archive/archiveFixtures.ts";
import { MAX_ITEMS_PER_TICK, runDestinationWorkerTick } from "./destinationWorker.server.ts";

const SNAPSHOT = createInitialSyncSnapshot(createDemoArchive());
const ITEM_COUNT = SNAPSHOT.archive.items.length;

function notionTarget(ownerId = "owner-1") {
  return {
    ownerId,
    archiveId: `archive-${ownerId}`,
    destinationId: `destination-${ownerId}`,
    kind: "notion",
    config: { databaseId: "db-1", workspaceName: "WS" },
    secret: "notion-token",
  };
}

const okReader = { async snapshot() { return SNAPSHOT; } };

/** A fetch stub that makes every Notion page create/patch succeed. */
const notionOkFetcher = async () => new Response(JSON.stringify({ id: "page-x" }), { status: 200 });

function fakeStore(overrides = {}) {
  const calls = { acquire: [], release: [], outcomes: [], status: [], deliveries: [] };
  const store = {
    calls,
    async activeDestinations() {
      return overrides.targets ?? [notionTarget()];
    },
    async deliveries(ownerId, kind, destinationId) {
      calls.deliveries.push({ ownerId, kind, destinationId });
      return [];
    },
    async recordOutcomes(ownerId, kind, outcomes, archiveId) {
      calls.outcomes.push({ ownerId, kind, outcomes, archiveId });
    },
    async markStatus(ownerId, kind, status, archiveId) {
      calls.status.push({ ownerId, kind, status, archiveId });
    },
    async acquireDeliveryLease(ownerId, kind, token, ttl, minInterval, archiveId) {
      calls.acquire.push({ ownerId, kind, token, ttl, minInterval, archiveId });
      if (typeof overrides.acquire === "function") return overrides.acquire(calls.acquire.length);
      return overrides.acquire ?? true;
    },
    async releaseDeliveryLease(ownerId, kind, token, outcome, archiveId) {
      calls.release.push({ ownerId, kind, token, outcome, archiveId });
    },
  };
  return store;
}

test("a held lease means the destination is skipped, not delivered", async () => {
  const store = fakeStore({ acquire: false });
  const result = await runDestinationWorkerTick(okReader, store, { fetcher: notionOkFetcher });

  assert.equal(result.skipped, 1);
  assert.equal(result.processed, 0);
  assert.equal(result.results[0].status, "skipped");
  assert.equal(store.calls.outcomes.length, 0);
  assert.equal(store.calls.release.length, 0, "nothing to release when the lease was never acquired");
});

test("two overlapping runs: the second destination whose lease is denied is skipped", async () => {
  const store = fakeStore({
    targets: [notionTarget("owner-1"), notionTarget("owner-2")],
    acquire: (n) => n === 1,
  });
  const result = await runDestinationWorkerTick(okReader, store, { fetcher: notionOkFetcher });

  assert.equal(result.processed, 1);
  assert.equal(result.skipped, 1);
  assert.deepEqual(result.results.map((r) => r.status).sort(), ["delivered", "skipped"]);
  assert.equal(store.calls.release.length, 1, "only the run that took the lease releases it");
});

test("a successful run records every item and releases the lease with an outcome", async () => {
  const store = fakeStore();
  const result = await runDestinationWorkerTick(okReader, store, { fetcher: notionOkFetcher });

  assert.equal(result.processed, 1);
  assert.equal(result.results[0].status, "delivered");
  assert.equal(result.results[0].delivered, ITEM_COUNT);
  assert.equal(store.calls.outcomes.length, 1, "outcomes are written in one batch RPC");
  assert.equal(store.calls.outcomes[0].outcomes.length, ITEM_COUNT);
  assert.equal(store.calls.release.length, 1);
  assert.equal(store.calls.release[0].token, store.calls.acquire[0].token);
  assert.equal(store.calls.release[0].outcome.status, "delivered");
  assert.equal(store.calls.release[0].outcome.correlationId, result.correlationId);
});

test("a manual sync passes minIntervalSeconds:0 through to the lease", async () => {
  const store = fakeStore();
  await runDestinationWorkerTick(okReader, store, { fetcher: notionOkFetcher, minIntervalSeconds: 0 });
  assert.equal(store.calls.acquire[0].minInterval, 0);
});

test("a default lease covers the route budget and a tick sends no more than 100 items", async () => {
  const manyItems = Array.from({ length: MAX_ITEMS_PER_TICK + 1 }, (_, index) => ({
    ...SNAPSHOT.archive.items[index % ITEM_COUNT],
    id: `item-${index}`,
  }));
  const snapshot = {
    ...SNAPSHOT,
    archive: { ...SNAPSHOT.archive, items: manyItems },
    entityVersions: Object.fromEntries(manyItems.map((item) => [`item:${item.id}`, { fields: { title: 1 } }])),
  };
  const store = fakeStore();
  const result = await runDestinationWorkerTick({ async snapshot() { return snapshot; } }, store, { fetcher: notionOkFetcher });

  assert.equal(store.calls.acquire[0].ttl, 300);
  assert.equal(result.results[0].delivered, MAX_ITEMS_PER_TICK);
  assert.equal(store.calls.outcomes[0].outcomes.length, MAX_ITEMS_PER_TICK);
});

test("a delivery that throws is captured, the lease is released, and the tick never throws", async () => {
  const throwingReader = { async snapshot() { throw new Error("snapshot unavailable"); } };
  const store = fakeStore();
  const result = await runDestinationWorkerTick(throwingReader, store, { fetcher: notionOkFetcher });

  assert.equal(result.processed, 0);
  assert.equal(result.results[0].status, "failed");
  assert.match(result.results[0].error, /snapshot unavailable/);
  assert.equal(result.failures.length, 1);
  assert.equal(store.calls.release.length, 1, "the lease is released even after a failure");
});

test("an auth failure records failed_auth and disables further delivery", async () => {
  const store = fakeStore();
  const result = await runDestinationWorkerTick(okReader, store, {
    fetcher: async () => new Response("unauthorized", { status: 401 }),
    retryOptions: { retries: 0 },
  });

  assert.equal(result.results[0].authError, true);
  assert.equal(store.calls.outcomes[0].outcomes[0].status, "failed_auth");
  assert.deepEqual(store.calls.status, [
    { ownerId: "owner-1", kind: "notion", status: "auth_error", archiveId: "archive-owner-1" },
  ]);
});

test("a final network failure records failed_retryable for the next queue wake-up", async () => {
  const store = fakeStore();
  const result = await runDestinationWorkerTick(okReader, store, {
    fetcher: async () => { throw new Error("provider unavailable"); },
    retryOptions: { retries: 0 },
  });

  assert.equal(result.results[0].status, "failed");
  assert.equal(result.results[0].failed, 1);
  assert.equal(store.calls.outcomes[0].outcomes[0].status, "failed_retryable");
  assert.deepEqual(store.calls.status, []);
});

test("an enumeration failure is reported without throwing", async () => {
  const store = fakeStore();
  store.activeDestinations = async () => {
    throw new Error("db down");
  };
  const result = await runDestinationWorkerTick(okReader, store, { fetcher: notionOkFetcher });
  assert.equal(result.failures.length, 1);
  assert.match(result.failures[0].error, /db down/);
  assert.equal(result.results.length, 0);
});

test("the known archive and destination ids are passed through so the store skips its lookups", async () => {
  const store = fakeStore();
  await runDestinationWorkerTick(okReader, store, { fetcher: notionOkFetcher });

  assert.equal(store.calls.acquire[0].archiveId, "archive-owner-1");
  assert.deepEqual(store.calls.deliveries, [{ ownerId: "owner-1", kind: "notion", destinationId: "destination-owner-1" }]);
  assert.equal(store.calls.outcomes[0].archiveId, "archive-owner-1");
  assert.equal(store.calls.release[0].archiveId, "archive-owner-1");
});

test("the snapshot and watermark reads start together rather than back to back", async () => {
  const order = [];
  const reader = { async snapshot() { order.push("snapshot:start"); await Promise.resolve(); order.push("snapshot:end"); return SNAPSHOT; } };
  const store = fakeStore();
  const deliveries = store.deliveries;
  store.deliveries = async (...args) => { order.push("deliveries:start"); return deliveries(...args); };
  await runDestinationWorkerTick(reader, store, { fetcher: notionOkFetcher });

  assert.deepEqual(order.slice(0, 2), ["snapshot:start", "deliveries:start"]);
});

test("Notion tick preloads existing pages once instead of N per-item database/query calls", async () => {
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push({ url: String(url), method: init?.method ?? "GET" });
    if (String(url).endsWith("/query")) {
      return new Response(JSON.stringify({ results: [], has_more: false }), { status: 200 });
    }
    if (String(url).endsWith("/pages")) {
      return new Response(JSON.stringify({ id: `page-${calls.length}` }), { status: 200 });
    }
    return new Response(JSON.stringify({}), { status: 200 });
  };
  const store = fakeStore();
  const result = await runDestinationWorkerTick(okReader, store, { fetcher });

  assert.equal(result.results[0].delivered, 4);
  const queries = calls.filter((c) => c.url.endsWith("/query"));
  const creates = calls.filter((c) => c.url.endsWith("/pages"));
  assert.equal(queries.length, 1, "one batch preload query instead of 4 per-item queries");
  assert.equal(creates.length, 4);
});
