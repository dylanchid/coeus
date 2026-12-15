import { expect, type Page } from "@playwright/test";

type RemoteArchive = { archiveId: string; snapshot: { revision: number } };

export async function seedCollection(page: Page, suffix: string) {
  const collectionId = `e2e-reader-collection-${suffix}`;
  const name = `Reader picks ${suffix}`;
  const initial = await page.request.get("/api/archive");
  expect(initial.ok(), await initial.text()).toBeTruthy();
  const remote = await initial.json() as RemoteArchive;
  const now = new Date().toISOString();
  const synced = await page.request.post("/api/archive/sync", {
    data: {
      syncVersion: 1,
      archiveId: remote.archiveId,
      clientId: `playwright-reader-${suffix}`,
      baseRevision: remote.snapshot.revision,
      operations: [
        {
          operationId: `collection-${suffix}`,
          action: "upsert",
          entityKind: "collection",
          entityId: collectionId,
          changedFields: ["id", "name", "description", "visibility", "kind", "createdAt"],
          value: { id: collectionId, name, description: "Reader follow fixture.", visibility: "public", kind: "personal", createdAt: now },
        },
        entryOperation(suffix, collectionId),
      ],
    },
  });
  expect(synced.ok(), await synced.text()).toBeTruthy();

  return {
    collectionId,
    name,
    append: async (entrySuffix: string) => {
      const fresh = await page.request.get("/api/archive");
      expect(fresh.ok(), await fresh.text()).toBeTruthy();
      const data = await fresh.json() as RemoteArchive;
      const response = await page.request.post("/api/archive/sync", {
        data: {
          syncVersion: 1,
          archiveId: data.archiveId,
          clientId: `playwright-reader-${suffix}`,
          baseRevision: data.snapshot.revision,
          operations: [entryOperation(entrySuffix, collectionId)],
        },
      });
      expect(response.ok(), await response.text()).toBeTruthy();
    },
    publish: (visibility: "public" | "private") => publishCollection(page, collectionId, visibility),
  };
}

function entryOperation(suffix: string, collectionId: string) {
  const itemId = `e2e-reader-item-${suffix}`;
  const now = new Date().toISOString();
  return {
    operationId: `item-${suffix}`,
    action: "upsert",
    entityKind: "item",
    entityId: itemId,
    changedFields: ["id", "articleId", "title", "url", "sourceName", "topic", "summary", "author", "publishedAt", "savedAt", "state", "starred", "collectionIds", "tags", "note"],
    value: {
      id: itemId, articleId: `article-${suffix}`, title: `Reader entry ${suffix}`,
      url: `https://example.com/reader-${suffix}`, sourceName: "Example", topic: "Testing",
      summary: "Fixture summary.", author: "E2E", publishedAt: now, savedAt: now, state: "kept",
      starred: false, collectionIds: [collectionId], tags: [], note: "",
    },
  };
}

async function publishCollection(page: Page, collectionLocalId: string, visibility: "public" | "private") {
  const published = await page.request.post("/api/collections/publish", {
    data: { collectionLocalId, visibility, curatorNote: "Fixture lede", attribution: "" },
  });
  expect(published.status(), await published.text()).toBe(201);
  return await published.json() as { id: string; slug: string; name: string };
}
