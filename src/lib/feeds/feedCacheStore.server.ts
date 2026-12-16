import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminSupabaseClient } from "../supabase.server";

export interface SharedFeedCacheStore {
  readMany(keys: string[]): Promise<Map<string, unknown>>;
  write(key: string, entry: unknown, fetchedAt: number): Promise<void>;
}

export class SupabaseFeedCacheStore implements SharedFeedCacheStore {
  private readonly supabase: SupabaseClient;

  constructor(supabase: SupabaseClient) {
    this.supabase = supabase;
  }

  async readMany(keys: string[]): Promise<Map<string, unknown>> {
    const out = new Map<string, unknown>();
    if (!keys.length) return out;
    const { data, error } = await this.supabase
      .from("feed_cache")
      .select("feed_key,entry")
      .in("feed_key", keys);
    if (error || !data) return out;
    for (const row of data as Array<{ feed_key: string; entry: unknown }>) {
      if (row.feed_key && row.entry) {
        out.set(row.feed_key, row.entry);
      }
    }
    return out;
  }

  async write(key: string, entry: unknown, fetchedAt: number): Promise<void> {
    await this.supabase
      .from("feed_cache")
      .upsert(
        {
          feed_key: key,
          entry,
          fetched_at: fetchedAt,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "feed_key" }
      );
  }
}

let cachedStore: SharedFeedCacheStore | null | undefined;

/**
 * Returns the shared Supabase L2 feed cache when server credentials are present,
 * or null in test/local environments without Supabase config.
 */
export function getSharedFeedCacheStore(): SharedFeedCacheStore | null {
  if (cachedStore !== undefined) return cachedStore;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY ?? process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    cachedStore = null;
    return null;
  }
  try {
    cachedStore = new SupabaseFeedCacheStore(createAdminSupabaseClient());
  } catch {
    cachedStore = null;
  }
  return cachedStore;
}
