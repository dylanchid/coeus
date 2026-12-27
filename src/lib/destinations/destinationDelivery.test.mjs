import assert from "node:assert/strict";
import test from "node:test";

import { applyArchiveSyncBatch, createInitialSyncSnapshot } from "../archive/archiveSync.ts";
import { createDemoArchive } from "../archive/archiveFixtures.ts";
import { computeDirtyItems, NOTION_DELIVERED_FIELDS, runDestinationDelivery } from "./destinationDelivery.ts";

function delivery(itemId, lastDeliveredRevision, externalRef, status = "delivered") {
  return {
    destinationId: "dest-1",
    itemId,
    externalRef,
    lastDeliveredRevision,
    status,
    lastAttemptedAt: null,
    lastError: null,
    lastHttpStatus: null,
  };
}

function upsert(operationId, value, changedFields) {
  return { operationId, action: "upsert", entityKind: "item", entityId: value.id, changedFields, value };
}

function deleteOp(operationId, entityId) {
  return { operationId, action: "delete", entityKind: "item", entityId };
}

function batch(baseRevision, operations) {
  return { syncVersion: 1, archiveId: "archive-1", clientId: "device-a", baseRevision, operations };
}

test("failed delivery statuses retry items even when the archive revision is zero", () => {
  const snapshot = createInitialSyncSnapshot(createDemoArchive());
  const deliveries = snapshot.archive.items.map((item) => delivery(item.id, 0, null, "failed_auth"));
  const actions = computeDirtyItems(snapshot, deliveries);
  assert.equal(actions.length, 4);
  assert.equal(actions[0].targetRevision, 0);
});

test("a newly connected destination is dirty for every existing item, even at revision 0", () => {
  const snapshot = createInitialSyncSnapshot(createDemoArchive());
  const actions = computeDirtyItems(snapshot, []);
  assert.equal(actions.length, 4);
  for (const action of actions) {
    assert.equal(action.kind, "upsert");
    assert.equal(action.targetRevision, 0);
    assert.equal(action.existingExternalRef, null);
  }
});

test("nothing is dirty once every item is delivered at its current revision", () => {
  const snapshot = createInitialSyncSnapshot(createDemoArchive());
  const deliveries = snapshot.archive.items.map((item) => delivery(item.id, 0, `ext-${item.id}`));
  assert.deepEqual(computeDirtyItems(snapshot, deliveries), []);
});

test("editing one item's field only marks that item dirty", () => {
  const initial = createInitialSyncSnapshot(createDemoArchive());
  const deliveries = initial.archive.items.map((item) => delivery(item.id, 0, `ext-${item.id}`));
  const original = initial.archive.items.find((item) => item.id === "demo-links");
  const { snapshot } = applyArchiveSyncBatch(initial, batch(0, [
    upsert("op-note", { ...original, note: "Updated note" }, ["note"]),
  ]));

  const actions = computeDirtyItems(snapshot, deliveries);
  assert.equal(actions.length, 1);
  assert.deepEqual(actions[0], {
    kind: "upsert",
    itemId: "demo-links",
    item: snapshot.archive.items.find((item) => item.id === "demo-links"),
    targetRevision: 1,
    existingExternalRef: "ext-demo-links",
  });
});

test("NOTION_DELIVERED_FIELDS skips isRead, starred, and collectionIds edits on already-delivered items", () => {
  const initial = createInitialSyncSnapshot(createDemoArchive());
  const deliveries = initial.archive.items.map((item) => delivery(item.id, 0, `ext-${item.id}`));
  const original = initial.archive.items.find((item) => item.id === "demo-links");
  const { snapshot } = applyArchiveSyncBatch(initial, batch(0, [
    upsert("op-read", { ...original, isRead: !original.isRead, starred: !original.starred, collectionIds: ["c-new"] }, ["isRead", "starred", "collectionIds"]),
  ]));

  assert.deepEqual(computeDirtyItems(snapshot, deliveries, NOTION_DELIVERED_FIELDS), []);
  assert.equal(computeDirtyItems(snapshot, deliveries).length, 1, "obsidian_git still sees full field diff");
});

test("deleting a previously delivered item produces a delete action", () => {
  const initial = createInitialSyncSnapshot(createDemoArchive());
  const deliveries = initial.archive.items.map((item) => delivery(item.id, 0, `ext-${item.id}`));
  const { snapshot } = applyArchiveSyncBatch(initial, batch(0, [deleteOp("op-delete", "demo-gardens")]));

  const actions = computeDirtyItems(snapshot, deliveries);
  assert.deepEqual(actions, [{
    kind: "delete",
    itemId: "demo-gardens",
    targetRevision: 1,
    existingExternalRef: "ext-demo-gardens",
  }]);
});

test("deleting an item that was never delivered produces no action", () => {
  const initial = createInitialSyncSnapshot(createDemoArchive());
  const deliveries = initial.archive.items
    .filter((item) => item.id !== "demo-links")
    .map((item) => delivery(item.id, 0, `ext-${item.id}`));
  const { snapshot } = applyArchiveSyncBatch(initial, batch(0, [deleteOp("op-delete", "demo-links")]));
  assert.deepEqual(computeDirtyItems(snapshot, deliveries), []);
});

test("runDestinationDelivery stops the batch on the first auth failure", async () => {
  const snapshot = createInitialSyncSnapshot(createDemoArchive());
  const calls = [];
  const adapter = {
    async pushUpsert(item) {
      calls.push(item.id);
      if (calls.length === 2) return { ok: false, authError: true, httpStatus: 401 };
      return { ok: true, externalRef: `ext-${item.id}` };
    },
    async pushDelete() {
      throw new Error("not expected in this test");
    },
  };

  const outcomes = await runDestinationDelivery(snapshot, [], adapter);
  assert.equal(calls.length, 2);
  assert.equal(outcomes.length, 2);
  assert.equal(outcomes[0].result.ok, true);
  assert.equal(outcomes[1].result.authError, true);
});

test("runDestinationDelivery stops immediately on 429 rate limit or 5xx error", async () => {
  for (const httpStatus of [429, 503]) {
    const snapshot = createInitialSyncSnapshot(createDemoArchive());
    const calls = [];
    const adapter = {
      async pushUpsert(item) {
        calls.push(item.id);
        if (calls.length === 2) return { ok: false, httpStatus, error: `HTTP ${httpStatus}` };
        return { ok: true, externalRef: `ext-${item.id}` };
      },
      async pushDelete() {
        throw new Error("not expected in this test");
      },
    };

    const outcomes = await runDestinationDelivery(snapshot, [], adapter);
    assert.equal(calls.length, 2);
    assert.equal(outcomes.length, 2);
    assert.equal(outcomes[0].result.ok, true);
    assert.equal(outcomes[1].result.httpStatus, httpStatus);
  }
});
