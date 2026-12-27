import type { SupabaseClient } from "@supabase/supabase-js";
import {
  parseSyncedPrefsPayload,
  type PreferencesSyncGetResponse,
  type SyncedPrefsPayload,
} from "./prefsSync";

export interface CommitPreferencesResult {
  committed: boolean;
  revision: number;
  prefs: SyncedPrefsPayload;
  updatedAt: string | null;
}

export interface PreferencesSyncStore {
  get(ownerId: string): Promise<PreferencesSyncGetResponse>;
  commit(
    ownerId: string,
    baseRevision: number,
    prefs: SyncedPrefsPayload
  ): Promise<CommitPreferencesResult>;
}

interface StoredPrefsRow {
  revision: number;
  prefs: unknown;
  updated_at: string | null;
}

interface CommitRpcRow {
  committed: boolean;
  current_revision: number;
  prefs: unknown;
  updated_at: string | null;
}

function checkedPrefs(raw: unknown): SyncedPrefsPayload {
  const parsed = parseSyncedPrefsPayload(raw);
  if (!parsed.ok) {
    throw new Error(`Stored preferences are corrupt: ${parsed.error}`);
  }
  return parsed.value;
}

export class SupabasePreferencesSyncStore implements PreferencesSyncStore {
  private readonly supabase: SupabaseClient;

  constructor(supabase: SupabaseClient) {
    this.supabase = supabase;
  }

  async get(ownerId: string): Promise<PreferencesSyncGetResponse> {
    const { data, error } = await this.supabase
      .from("user_preferences")
      .select("revision,prefs,updated_at")
      .eq("owner_id", ownerId)
      .maybeSingle();
    if (error) throw error;
    if (!data) {
      return { prefs: null, revision: 0, updatedAt: null };
    }
    const row = data as unknown as StoredPrefsRow;
    return {
      prefs: checkedPrefs(row.prefs),
      revision: Number(row.revision),
      updatedAt: row.updated_at,
    };
  }

  async commit(
    ownerId: string,
    baseRevision: number,
    prefs: SyncedPrefsPayload
  ): Promise<CommitPreferencesResult> {
    const { data, error } = await this.supabase
      .rpc("commit_preferences_sync", {
        p_owner_id: ownerId,
        p_base_revision: baseRevision,
        p_prefs: prefs,
      })
      .single();
    if (error) throw error;
    const row = data as unknown as CommitRpcRow;
    return {
      committed: Boolean(row.committed),
      revision: Number(row.current_revision),
      prefs: row.prefs ? checkedPrefs(row.prefs) : prefs,
      updatedAt: row.updated_at,
    };
  }
}
