import {
  LocalPrefsStore,
  PREFS_STORAGE_KEY,
  readStoredPrefsSnapshot,
} from "./prefs";
import {
  applySyncedPrefs,
  mergeFirstSignInPrefs,
  parseSyncedPrefsPayload,
  rebasePrefsDelta,
  syncedPrefsEqual,
  toSyncedPrefs,
  type PreferencesSyncGetResponse,
  type PreferencesSyncPutResponse,
  type SyncedPrefsPayload,
} from "./prefsSync";
import {
  backoffMs,
  classifyStatus,
  isPermanent,
  type BackoffConfig,
  type SyncFailureClass,
} from "./archive/syncFailure";
import type { PrefsStore, UserPrefs } from "./types";

const SYNC_META_KEY = "coeus.prefs.sync-state.v1";
const MAX_CONFLICT_RETRIES = 3;

type StorageLike = Pick<Storage, "getItem" | "setItem">;
type PrefsListener = (prefs: UserPrefs) => void;

export type PrefsSyncStatus =
  | "local"
  | "syncing"
  | "synced"
  | "offline"
  | "error"
  | "auth_required";

export interface PrefsSyncState {
  status: PrefsSyncStatus;
  dirty: boolean;
  paused: boolean;
  message?: string;
}

interface SyncMeta {
  baseRevision?: number;
  basePrefs?: SyncedPrefsPayload;
  dirty: boolean;
}

export interface SyncedPrefsStoreOptions {
  scheduler?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  backoff?: Partial<BackoffConfig>;
}

class PrefsSyncError extends Error {
  readonly kind: SyncFailureClass;
  readonly retryAfter: string | null;

  constructor(kind: SyncFailureClass, message: string, retryAfter: string | null = null) {
    super(message);
    this.name = "PrefsSyncError";
    this.kind = kind;
    this.retryAfter = retryAfter;
  }
}

function defaultStorage(): StorageLike | undefined {
  return typeof window === "undefined" ? undefined : window.localStorage;
}

/**
 * Local-first PrefsStore that syncs user preferences to `/api/preferences`
 * when authenticated, while keeping `lastSearch` device-local.
 */
export class SyncedPrefsStore implements PrefsStore {
  private readonly local: LocalPrefsStore;
  private readonly store?: StorageLike;
  private readonly scheduler: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  private readonly backoffConfig?: Partial<BackoffConfig>;
  private readonly listeners = new Set<PrefsListener>();
  private meta: SyncMeta;
  private last?: UserPrefs;
  private hadStoredLocalOnLoad = false;
  private status: PrefsSyncStatus = "local";
  private message?: string;
  private running?: Promise<void>;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private retryAttempt = 0;
  private paused?: { status: "error" | "auth_required"; message: string };
  private syncEnabled = false;

  constructor(
    local = new LocalPrefsStore(),
    persistentStorage = defaultStorage(),
    options: SyncedPrefsStoreOptions = {}
  ) {
    this.local = local;
    this.store = persistentStorage;
    this.scheduler = options.scheduler ?? ((fn, ms) => setTimeout(fn, ms));
    this.backoffConfig = options.backoff;
    this.meta = this.readMeta();
  }

  async load(): Promise<UserPrefs> {
    if (this.store && !this.last) {
      this.hadStoredLocalOnLoad = readStoredPrefsSnapshot(this.store).hasStoredPrefs;
    }
    const loaded = await this.local.load();
    this.last = loaded;
    void this.synchronize();
    return loaded;
  }

  async save(prefs: UserPrefs): Promise<void> {
    await this.local.save(prefs);
    this.last = prefs;

    const nextSynced = toSyncedPrefs(prefs);
    if (!this.meta.basePrefs || !syncedPrefsEqual(nextSynced, this.meta.basePrefs)) {
      this.meta.dirty = true;
      this.persistMeta();
      void this.synchronize();
    }
  }

  subscribe(listener: PrefsListener): () => void {
    this.listeners.add(listener);
    if (typeof window === "undefined") {
      return () => {
        this.listeners.delete(listener);
      };
    }
    const onStorage = (event: StorageEvent) => {
      if (event.key !== PREFS_STORAGE_KEY) return;
      void this.local.load().then((loaded) => {
        this.last = loaded;
        listener(loaded);
      });
    };
    window.addEventListener("storage", onStorage);
    return () => {
      this.listeners.delete(listener);
      window.removeEventListener("storage", onStorage);
    };
  }

  setSyncEnabled(enabled: boolean): void {
    if (this.syncEnabled === enabled) return;
    this.syncEnabled = enabled;
    if (!enabled) {
      this.clearRetryTimer();
      this.paused = undefined;
      this.retryAttempt = 0;
      this.status = "local";
      this.message = undefined;
      this.publishState();
      return;
    }
    void this.synchronize();
  }

  getSyncState(): PrefsSyncState {
    return {
      status: this.status,
      dirty: this.meta.dirty,
      paused: Boolean(this.paused),
      message: this.message,
    };
  }

  retrySync(): void {
    this.paused = undefined;
    this.retryAttempt = 0;
    this.clearRetryTimer();
    void this.synchronize();
  }

  private notifyListeners(prefs: UserPrefs): void {
    for (const listener of this.listeners) {
      listener(prefs);
    }
  }

  private publishState(): void {
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("coeus:prefs-sync", { detail: this.getSyncState() }));
    }
  }

  private readMeta(): SyncMeta {
    try {
      const raw = this.store?.getItem(SYNC_META_KEY);
      if (!raw) return { dirty: false };
      const parsed = JSON.parse(raw) as Partial<SyncMeta>;
      const baseRevision =
        typeof parsed.baseRevision === "number" &&
        Number.isInteger(parsed.baseRevision) &&
        parsed.baseRevision >= 0
          ? parsed.baseRevision
          : undefined;
      const basePrefsParsed = parsed.basePrefs
        ? parseSyncedPrefsPayload(parsed.basePrefs)
        : null;
      return {
        baseRevision,
        basePrefs: basePrefsParsed?.ok ? basePrefsParsed.value : undefined,
        dirty: Boolean(parsed.dirty),
      };
    } catch {
      return { dirty: false };
    }
  }

  private persistMeta(): void {
    try {
      this.store?.setItem(SYNC_META_KEY, JSON.stringify(this.meta));
    } catch {
      // Ignore storage quota errors for sync metadata; local prefs remain primary.
    }
  }

  private clearRetryTimer(): void {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = undefined;
    }
  }

  private async synchronize(): Promise<void> {
    if (!this.syncEnabled || this.paused) return;
    if (this.running || (typeof navigator !== "undefined" && navigator.onLine === false)) {
      if (!this.running) {
        this.status = "offline";
        this.message = "You are offline.";
        this.publishState();
      }
      return;
    }
    this.running = this.syncLoop().finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  private async syncLoop(): Promise<void> {
    this.status = "syncing";
    this.message = undefined;
    this.publishState();

    try {
      const response = await fetch("/api/preferences", {
        credentials: "same-origin",
        cache: "no-store",
      });
      if (response.status === 401) {
        this.status = "local";
        this.message = undefined;
        this.retryAttempt = 0;
        this.publishState();
        return;
      }
      if (response.status === 403) {
        throw new PrefsSyncError(
          "auth",
          "This account is not permitted to sync preferences.",
          response.headers.get("retry-after")
        );
      }
      if (!response.ok) {
        throw new PrefsSyncError(
          classifyStatus(response.status),
          `Preferences read failed (${response.status})`,
          response.headers.get("retry-after")
        );
      }

      const remote = (await this.readJson(response)) as PreferencesSyncGetResponse;
      const currentLocal = this.last ?? (await this.local.load());
      const localSynced = toSyncedPrefs(currentLocal);

      if (remote.prefs === null || remote.revision === 0) {
        await this.commitWithRebase(0, localSynced, currentLocal.lastSearch, localSynced);
      } else {
        const parsedRemote = parseSyncedPrefsPayload(remote.prefs);
        if (!parsedRemote.ok) {
          throw new PrefsSyncError(
            "malformed",
            `Server sent unreadable preferences: ${parsedRemote.error}`
          );
        }
        const remoteSynced = parsedRemote.value;

        if (this.meta.baseRevision === undefined) {
          // First sign-in on this device: cloud scalars win; additive lists unioned
          // only if this browser already had stored/dirty preferences.
          const merged =
            this.meta.dirty || this.hadStoredLocalOnLoad
              ? mergeFirstSignInPrefs(remoteSynced, localSynced)
              : remoteSynced;

          await this.applyRemoteToLocal(merged, currentLocal.lastSearch);

          if (syncedPrefsEqual(merged, remoteSynced)) {
            this.meta = {
              baseRevision: remote.revision,
              basePrefs: remoteSynced,
              dirty: false,
            };
            this.persistMeta();
          } else {
            await this.commitWithRebase(
              remote.revision,
              merged,
              currentLocal.lastSearch,
              remoteSynced
            );
          }
        } else if (!this.meta.dirty) {
          if (remote.revision !== this.meta.baseRevision) {
            await this.applyRemoteToLocal(remoteSynced, currentLocal.lastSearch);
            this.meta = {
              baseRevision: remote.revision,
              basePrefs: remoteSynced,
              dirty: false,
            };
            this.persistMeta();
          }
        } else {
          const candidate =
            remote.revision === this.meta.baseRevision
              ? localSynced
              : rebasePrefsDelta(
                  this.meta.basePrefs ?? remoteSynced,
                  localSynced,
                  remoteSynced
                );
          await this.commitWithRebase(
            remote.revision,
            candidate,
            currentLocal.lastSearch,
            this.meta.basePrefs ?? remoteSynced
          );
        }
      }

      this.retryAttempt = 0;
      this.clearRetryTimer();
      this.status = "synced";
      this.message = undefined;
      this.publishState();
    } catch (error) {
      this.handleFailure(error);
    }
  }

  private async commitWithRebase(
    initialBaseRevision: number,
    initialPayload: SyncedPrefsPayload,
    localLastSearch: string,
    deltaBase: SyncedPrefsPayload
  ): Promise<void> {
    let baseRevision = initialBaseRevision;
    let payload = initialPayload;

    for (let attempt = 0; attempt <= MAX_CONFLICT_RETRIES; attempt += 1) {
      const res = await fetch("/api/preferences", {
        method: "PUT",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ baseRevision, prefs: payload }),
      });

      if (res.status === 409) {
        if (attempt === MAX_CONFLICT_RETRIES) {
          throw new PrefsSyncError(
            "retryable",
            "Preferences changed concurrently; will retry."
          );
        }
        const conflict = (await this.readJson(res)) as {
          revision?: number;
          prefs?: unknown;
        };
        const parsedConflict = parseSyncedPrefsPayload(conflict.prefs);
        if (!parsedConflict.ok || typeof conflict.revision !== "number") {
          throw new PrefsSyncError(
            "malformed",
            "Server returned an unreadable preferences conflict."
          );
        }
        baseRevision = conflict.revision;
        payload = rebasePrefsDelta(deltaBase, payload, parsedConflict.value);
        continue;
      }

      if (res.status === 401) {
        throw new PrefsSyncError("auth", "Sign in again to sync preferences.");
      }
      if (!res.ok) {
        throw new PrefsSyncError(
          classifyStatus(res.status),
          `Preferences sync failed (${res.status})`,
          res.headers.get("retry-after")
        );
      }

      const saved = (await this.readJson(res)) as PreferencesSyncPutResponse;
      const parsedSaved = parseSyncedPrefsPayload(saved.prefs);
      if (!parsedSaved.ok || typeof saved.revision !== "number") {
        throw new PrefsSyncError(
          "malformed",
          "Server returned an unreadable preferences response."
        );
      }
      await this.applyRemoteToLocal(parsedSaved.value, localLastSearch);
      this.meta = {
        baseRevision: saved.revision,
        basePrefs: parsedSaved.value,
        dirty: false,
      };
      this.persistMeta();
      return;
    }
  }

  private async applyRemoteToLocal(
    remote: SyncedPrefsPayload,
    localLastSearch: string
  ): Promise<void> {
    const next = applySyncedPrefs(remote, localLastSearch);
    if (this.last && JSON.stringify(this.last) === JSON.stringify(next)) {
      return;
    }
    await this.local.save(next);
    this.last = next;
    this.notifyListeners(next);
  }

  private handleFailure(error: unknown): void {
    const failure =
      error instanceof PrefsSyncError
        ? error
        : new PrefsSyncError(
            "retryable",
            error instanceof Error ? error.message : "Network request failed"
          );
    this.persistMeta();

    if (isPermanent(failure.kind)) {
      const status = failure.kind === "auth" ? "auth_required" : "error";
      this.paused = { status, message: failure.message };
      this.status = status;
      this.message = failure.message;
      this.clearRetryTimer();
      this.publishState();
      return;
    }

    this.status = "offline";
    this.message = failure.message;
    this.publishState();
    const delay = backoffMs(this.retryAttempt, failure.retryAfter, {
      baseMs: this.backoffConfig?.baseMs ?? 1_000,
      maxMs: this.backoffConfig?.maxMs ?? 5 * 60_000,
      random: this.backoffConfig?.random,
    });
    this.retryAttempt += 1;
    if (!this.retryTimer) {
      this.retryTimer = this.scheduler(() => {
        this.retryTimer = undefined;
        void this.synchronize();
      }, delay);
    }
  }

  private async readJson(response: Response): Promise<unknown> {
    try {
      return await response.json();
    } catch {
      throw new PrefsSyncError("malformed", "Server response was not valid JSON.");
    }
  }
}
