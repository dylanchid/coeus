import assert from "node:assert/strict";
import test from "node:test";

import { l2FeedCacheKey, SupabaseFeedCacheStore } from "./feedCacheStore.server.ts";
import { feedCacheKey } from "./feedCache.ts";

test("l2FeedCacheKey eliminates NUL bytes and bounds key length for Postgres text", () => {
  const raw = feedCacheKey({
    id: "custom-1",
    feedUrl: `https://example.com/${"a".repeat(800)}.xml`,
  });
  assert.ok(raw.includes("\u0000"));
  const hashed = l2FeedCacheKey(raw);
  assert.equal(hashed.includes("\u0000"), false);
  assert.equal(hashed.length, 64);
  assert.match(hashed, /^[0-9a-f]{64}$/);
});

test("readMany maps hashed L2 keys back to original keys and forwards minFetchedAt", async () => {
  const rawKey = feedCacheKey({ id: "hn", feedUrl: "https://news.ycombinator.com/rss" });
  const hashed = l2FeedCacheKey(rawKey);
  let capturedIn = null;
  let capturedGte = null;

  const fakeSupabase = {
    from() {
      return {
        select() {
          return this;
        },
        in(_col, values) {
          capturedIn = values;
          return this;
        },
        gte(col, value) {
          capturedGte = [col, value];
          return Promise.resolve({
            data: [{ feed_key: hashed, entry: { fetchedAt: value + 10, articles: [] } }],
            error: null,
          });
        },
      };
    },
  };

  const store = new SupabaseFeedCacheStore(fakeSupabase);
  const result = await store.readMany([rawKey], 12345);
  assert.deepEqual(capturedIn, [hashed]);
  assert.deepEqual(capturedGte, ["fetched_at", 12345]);
  assert.deepEqual(result.get(rawKey), { fetchedAt: 12355, articles: [] });
});

test("write logs Supabase upsert errors without throwing", async () => {
  const rawKey = feedCacheKey({ id: "hn", feedUrl: "https://news.ycombinator.com/rss" });
  const errors = [];
  const originalError = console.error;
  console.error = (line) => errors.push(String(line));

  const fakeSupabase = {
    from() {
      return {
        upsert() {
          return Promise.resolve({ error: { message: "db write failed" } });
        },
      };
    },
  };

  try {
    const store = new SupabaseFeedCacheStore(fakeSupabase);
    await store.write(rawKey, { fetchedAt: 1, articles: [] }, 1);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /feed_cache\.write\.error/);
  } finally {
    console.error = originalError;
  }
});
