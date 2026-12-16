"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SyncedPrefsStore, type PrefsSyncState } from "@/lib/syncedPrefsStore";
import { useAuth } from "./AuthProvider";
import type { UserPrefs } from "@/lib/types";
import type { PersistenceState } from "@/lib/persistenceQueue";

export type PrefsUpdate = Partial<UserPrefs> | ((current: UserPrefs) => UserPrefs);

export interface PreferencesContextValue {
  prefs: UserPrefs | null;
  updatePrefs(update: PrefsUpdate): void;
  sync: PrefsSyncState;
  persistence: PersistenceState;
  retryPersistence(): void;
  retrySync(): void;
  flushPersistence(): void;
}

const prefsStore = new SyncedPrefsStore();

/**
 * Owns preference state: hydration from the store, the theme/layout dataset
 * attributes derived from it, auth-gated cloud sync, and debounced write-back.
 * `skipNextSave` prevents initial load and remote/cross-tab hydrations from
 * echoing straight back to storage.
 */
export function usePreferencesProvider(): PreferencesContextValue {
  const { status: authStatus } = useAuth();
  const syncEnabled = authStatus === "ready" || authStatus === "needs-profile";
  const [prefs, setPrefs] = useState<UserPrefs | null>(null);
  const [sync, setSync] = useState<PrefsSyncState>(() => prefsStore.getSyncState());
  const [persistence, setPersistence] = useState<PersistenceState>({ status: "idle" });
  const skipNextSave = useRef(true);
  const prefsRef = useRef<UserPrefs | null>(null);
  const saveTimeout = useRef<number | null>(null);

  const savePrefs = useCallback((next: UserPrefs, errorMessage: string) => {
    setPersistence({ status: "saving" });
    void prefsStore.save(next)
      .then(() => setPersistence({ status: "saved" }))
      .catch(() => setPersistence({ status: "error", message: errorMessage }));
  }, []);

  useEffect(() => {
    prefsStore.setSyncEnabled(syncEnabled);
    setSync(prefsStore.getSyncState());
  }, [syncEnabled]);

  useEffect(() => {
    let active = true;
    void prefsStore.load()
      .then((loaded) => {
        if (!active) return;
        skipNextSave.current = true;
        prefsRef.current = loaded;
        setPrefs(loaded);
      })
      .catch(() => active && setPersistence({ status: "error", message: "Preferences could not be loaded." }));

    const unsubscribe = prefsStore.subscribe((loaded) => {
      if (!active) return;
      skipNextSave.current = true;
      prefsRef.current = loaded;
      setPrefs(loaded);
    });
    const syncUpdate = () => active && setSync(prefsStore.getSyncState());
    window.addEventListener("coeus:prefs-sync", syncUpdate);
    return () => {
      active = false;
      unsubscribe();
      window.removeEventListener("coeus:prefs-sync", syncUpdate);
    };
  }, []);

  useEffect(() => {
    if (!prefs) return;
    const root = document.documentElement;
    root.dataset.theme = prefs.theme;
    root.dataset.palette = prefs.palette;
    root.dataset.font = prefs.font;
    root.dataset.density = prefs.density;
    root.dataset.measure = prefs.measure;
    root.dataset.lineHeight = prefs.lineHeight;
    root.dataset.homeView = prefs.homeView;
    root.dataset.storyRepresentation = prefs.storyRepresentation;
    root.style.setProperty("--cols", String(prefs.columns));
    if (skipNextSave.current) {
      skipNextSave.current = false;
      return;
    }
    setPersistence({ status: "saving" });
    saveTimeout.current = window.setTimeout(() => {
      saveTimeout.current = null;
      savePrefs(prefs, "Preferences were not saved. Your previous choices remain on disk.");
    }, 200);
    return () => {
      if (saveTimeout.current !== null) window.clearTimeout(saveTimeout.current);
    };
  }, [prefs, savePrefs]);

  const updatePrefs = useCallback((update: PrefsUpdate) => {
    setPrefs((current) => {
      if (!current) return current;
      const next = typeof update === "function" ? update(current) : { ...current, ...update };
      prefsRef.current = next;
      return next;
    });
  }, []);

  const flushPersistence = useCallback(() => {
    if (saveTimeout.current !== null) {
      window.clearTimeout(saveTimeout.current);
      saveTimeout.current = null;
    }
    if (prefsRef.current) {
      savePrefs(prefsRef.current, "Preferences were not saved. Your previous choices remain on disk.");
    }
  }, [savePrefs]);

  const retryPersistence = useCallback(() => {
    if (!prefs) return;
    savePrefs(prefs, "Preferences still could not be saved.");
  }, [prefs, savePrefs]);

  const retrySync = useCallback(() => {
    prefsStore.retrySync();
    setSync(prefsStore.getSyncState());
  }, []);

  return useMemo(
    () => ({ prefs, updatePrefs, sync, persistence, retryPersistence, retrySync, flushPersistence }),
    [prefs, updatePrefs, sync, persistence, retryPersistence, retrySync, flushPersistence],
  );
}
