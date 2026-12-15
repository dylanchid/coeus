import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_PREFS } from "@/lib/prefs";
import {
  applySyncedPrefs,
  mergeFirstSignInPrefs,
  parsePreferencesPutRequest,
  rebasePrefsDelta,
  toSyncedPrefs,
  type SyncedPrefsPayload,
} from "@/lib/prefsSync";
import { handlePreferencesGet, handlePreferencesPut } from "@/lib/prefsApi";
import type { PreferencesSyncStore } from "@/lib/prefsSyncStore.server";
import { SyncedPrefsStore } from "@/lib/syncedPrefsStore";
import type { SourceDef } from "@/lib/types";

function customSource(
  id: string,
  name: string,
  feedUrl: string,
  homeUrl: string,
  topic: SourceDef["topic"]
): SourceDef {
  return {
    id,
    name,
    feedUrl,
    homeUrl,
    topic,
    topics: [topic],
    tags: [],
    description: name,
    language: "en",
    sourceType: "independent",
    cadence: "daily",
    depth: "medium",
    defaultRank: 99,
  } as unknown as SourceDef;
}

test("toSyncedPrefs excludes lastSearch and applySyncedPrefs restores local lastSearch", () => {
  const synced = toSyncedPrefs({ ...DEFAULT_PREFS, theme: "dark", lastSearch: "rust" });
  assert.equal("lastSearch" in synced, false);
  assert.equal(synced.theme, "dark");

  const restored = applySyncedPrefs(synced, "local query");
  assert.equal(restored.theme, "dark");
  assert.equal(restored.lastSearch, "local query");
});

test("mergeFirstSignInPrefs lets cloud scalars win and unions additive lists", () => {
  const remote = toSyncedPrefs({
    ...DEFAULT_PREFS,
    theme: "dark",
    palette: "terminal",
    customSources: [
      customSource("c-remote", "Remote Feed", "https://remote.example/rss", "https://remote.example/", "tech"),
    ],
    keywordRules: [{ term: "rust", weight: 5 }],
    sourceWeights: { hn: 1.5 },
  });
  const local = toSyncedPrefs({
    ...DEFAULT_PREFS,
    theme: "light",
    palette: "paper",
    customSources: [
      customSource("c-local", "Local Feed", "https://local.example/rss", "https://local.example/", "science"),
      customSource("c-dup", "Dup URL", "https://remote.example/rss", "https://remote.example/", "tech"),
    ],
    keywordRules: [
      { term: "rust", weight: 2 },
      { term: "ai", weight: -3 },
    ],
    sourceWeights: { hn: 0.5, verge: 1.2 },
  });

  const merged = mergeFirstSignInPrefs(remote, local);
  assert.equal(merged.theme, "dark");
  assert.equal(merged.palette, "terminal");
  assert.deepEqual(
    merged.customSources.map((s) => s.id),
    ["c-remote", "c-local"]
  );
  assert.deepEqual(
    merged.keywordRules.map((r) => ({ term: r.term, weight: r.weight })),
    [
      { term: "rust", weight: 5 },
      { term: "ai", weight: -3 },
    ]
  );
  assert.equal(merged.sourceWeights.hn, 1.5);
  assert.equal(merged.sourceWeights.verge, 1.2);
});

test("rebasePrefsDelta applies local changes onto newer remote state", () => {
  const base = toSyncedPrefs({ ...DEFAULT_PREFS, theme: "system", font: "mono" });
  const local = toSyncedPrefs({
    ...DEFAULT_PREFS,
    theme: "dark",
    font: "mono",
    keywordRules: [{ term: "sqlite", weight: 4 }],
  });
  const remote = toSyncedPrefs({
    ...DEFAULT_PREFS,
    theme: "system",
    font: "serif",
    palette: "copper",
  });

  const rebased = rebasePrefsDelta(base, local, remote);
  assert.equal(rebased.theme, "dark");
  assert.equal(rebased.font, "serif");
  assert.equal(rebased.palette, "copper");
  assert.deepEqual(
    rebased.keywordRules.map((r) => ({ term: r.term, weight: r.weight })),
    [{ term: "sqlite", weight: 4 }]
  );
});

test("parsePreferencesPutRequest validates baseRevision and prefs", () => {
  assert.equal(parsePreferencesPutRequest(null).ok, false);
  assert.equal(parsePreferencesPutRequest({ baseRevision: -1, prefs: DEFAULT_PREFS }).ok, false);
  const valid = parsePreferencesPutRequest({
    baseRevision: 0,
    prefs: toSyncedPrefs(DEFAULT_PREFS),
  });
  assert.equal(valid.ok, true);
});

test("handlePreferencesGet and handlePreferencesPut enforce auth and CAS", async () => {
  const unauth = await handlePreferencesGet({
    authenticate: async () => null,
    store: {
      get: async () => ({ prefs: null, revision: 0, updatedAt: null }),
      commit: async () => {
        throw new Error("unused");
      },
    },
  });
  assert.equal(unauth.status, 401);

  let serverRevision = 0;
  let serverPrefs: SyncedPrefsPayload | null = null;
  const store: PreferencesSyncStore = {
    get: async () => ({ prefs: serverPrefs, revision: serverRevision, updatedAt: null }),
    commit: async (_ownerId, baseRevision, prefs) => {
      if (baseRevision !== serverRevision) {
        return {
          committed: false,
          revision: serverRevision,
          prefs: serverPrefs ?? prefs,
          updatedAt: null,
        };
      }
      serverRevision += 1;
      serverPrefs = prefs;
      return {
        committed: true,
        revision: serverRevision,
        prefs: serverPrefs,
        updatedAt: "2026-12-15T00:00:00Z",
      };
    },
  };

  const put1 = await handlePreferencesPut(
    new Request("http://localhost/api/preferences", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        baseRevision: 0,
        prefs: toSyncedPrefs({ ...DEFAULT_PREFS, theme: "dark" }),
      }),
    }),
    { authenticate: async () => "user-1", store }
  );
  assert.equal(put1.status, 200);
  const body1 = (await put1.json()) as { revision: number };
  assert.equal(body1.revision, 1);

  const stalePut = await handlePreferencesPut(
    new Request("http://localhost/api/preferences", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        baseRevision: 0,
        prefs: toSyncedPrefs({ ...DEFAULT_PREFS, theme: "light" }),
      }),
    }),
    { authenticate: async () => "user-1", store }
  );
  assert.equal(stalePut.status, 409);
  const staleBody = (await stalePut.json()) as { revision: number; prefs: SyncedPrefsPayload };
  assert.equal(staleBody.revision, 1);
  assert.equal(staleBody.prefs.theme, "dark");
});

test("SyncedPrefsStore syncs remote prefs on fresh device and rebases on 409", async () => {
  const memory = new Map<string, string>();
  const storage = {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => {
      memory.set(key, value);
    },
  };
  const local = {
    load: async () => {
      const raw = storage.getItem("coeus.prefs.v1");
      return raw ? JSON.parse(raw) : { ...DEFAULT_PREFS };
    },
    save: async (prefs: typeof DEFAULT_PREFS) => {
      storage.setItem("coeus.prefs.v1", JSON.stringify(prefs));
    },
  };

  const originalFetch = globalThis.fetch;
  let serverRevision = 2;
  let serverPrefs = toSyncedPrefs({ ...DEFAULT_PREFS, theme: "dark", palette: "copper" });

  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url === "/api/preferences" && (!init?.method || init.method === "GET")) {
      return Response.json({ prefs: serverPrefs, revision: serverRevision, updatedAt: null });
    }
    if (url === "/api/preferences" && init?.method === "PUT") {
      const body = JSON.parse(String(init.body)) as {
        baseRevision: number;
        prefs: SyncedPrefsPayload;
      };
      if (body.baseRevision !== serverRevision) {
        return Response.json(
          { error: "conflict", revision: serverRevision, prefs: serverPrefs, updatedAt: null },
          { status: 409 }
        );
      }
      serverRevision += 1;
      serverPrefs = body.prefs;
      return Response.json({ revision: serverRevision, prefs: serverPrefs, updatedAt: null });
    }
    return new Response(null, { status: 404 });
  };

  try {
    const store = new SyncedPrefsStore(local, storage);
    const hydrated: Array<typeof DEFAULT_PREFS> = [];
    store.subscribe((p) => hydrated.push(p));

    await store.load();
    store.setSyncEnabled(true);

    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(hydrated.length, 1);
    assert.equal(hydrated[0].theme, "dark");
    assert.equal(hydrated[0].palette, "copper");
    assert.equal(store.getSyncState().status, "synced");

    // Simulate another device advancing serverRevision to 3 before local edit
    serverRevision = 3;
    serverPrefs = toSyncedPrefs({
      ...DEFAULT_PREFS,
      theme: "dark",
      palette: "copper",
      font: "serif",
    });

    await store.save({ ...hydrated[0], density: "compact" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(serverRevision, 4);
    assert.equal(serverPrefs.density, "compact");
    assert.equal(serverPrefs.font, "serif");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
