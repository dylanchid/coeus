import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { logEvent, scrubMessage } from "../serverLog.ts";

export interface SharedFeedCacheStore {
  readMany(keys: string[], minFetchedAt?: number): Promise<Map<string, unknown>>;
  write(key: string, entry: unknown, fetchedAt: number): Promise<void>;
}

/** Hash cache keys for Postgres `text` storage so NUL separators and long URLs never fail. */
export function l2FeedCacheKey(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

export class SupabaseFeedCacheStore implements SharedFeedCacheStore {
  private readonly supabase: SupabaseClient;

  constructor(supabase: SupabaseClient) {
    this.supabase = supabase;
  }

  async readMany(keys: string[], minFetchedAt?: number): Promise<Map<string, unknown>> {
    const out = new Map<string, unknown>();
    if (!keys.length) return out;
    const keyByHash = new Map<string, string>();
    for (const key of keys) {
      keyByHash.set(l2FeedCacheKey(key), key);
    }
    let query = this.supabase
      .from("feed_cache")
      .select("feed_key,entry")
      .in("feed_key", [...keyByHash.keys()]);
    if (minFetchedAt !== undefined) {
      query = query.gte("fetched_at", minFetchedAt);
    }
    const { data, error } = await query;
    if (error) {
      logEvent("feed_cache.read.error", {
        correlationId: "feed-cache",
        errorMessage: scrubMessage(error.message),
      });
      return out;
    }
    if (!data) return out;
    for (const row of data as Array<{ feed_key: string; entry: unknown }>) {
      const originalKey = row.feed_key ? keyByHash.get(row.feed_key) : undefined;
      if (originalKey && row.entry) {
        out.set(originalKey, row.entry);
      }
    }
    return out;
  }

  async write(key: string, entry: unknown, fetchedAt: number): Promise<void> {
    const { error } = await this.supabase
      .from("feed_cache")
      .upsert(
        {
          feed_key: l2FeedCacheKey(key),
          entry,
          fetched_at: fetchedAt,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "feed_key" }
      );
    if (error) {
      logEvent("feed_cache.write.error", {
        correlationId: "feed-cache",
        errorMessage: scrubMessage(error.message),
      });
    }
  }
}
