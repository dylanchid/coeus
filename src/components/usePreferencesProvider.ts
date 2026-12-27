"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SyncedPrefsStore, type PrefsSyncState } from "@/lib/syncedPrefsStore";
import { useAuth } from "./AuthProvider";
import type { UserPrefs } from "@/lib/types";
import type { PersistenceState } from "@/lib/persistenceQueue";

export type PrefsUpdate = Partial<UserPrefs> | ((current: UserPrefs) => UserPrefs);

export interface PreferencesDataValue {
  prefs: UserPrefs | null;
}

export interface PreferencesActionsValue {
  updatePrefs(update: PrefsUpdate): void;
  retryPersistence(): void;
  retrySync(): void;
  flushPersistence(): void;
}

export interface PreferencesStatusValue {
  sync: PrefsSyncState;
  persistence: PersistenceState;
}

export type PreferencesContextValue = PreferencesDataValue & PreferencesActionsValue & PreferencesStatusValue;

export interface PreferencesProviderSlices {
  data: PreferencesDataValue;
  actions: PreferencesActionsValue;
  status: PreferencesStatusValue;
}

const prefsStore = new SyncedPrefsStore();

/**
 * Owns preference state: hydration from the store, the theme/layout dataset
 * attributes derived from it, auth-gated cloud sync, and debounced write-back.
 * `skipNextSave` prevents initial load and remote/cross-tab hydrations from
 * echoing straight back to storage.
 */
export function usePreferencesProvider(): PreferencesProviderSlices {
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
    queueMicrotask(() => setSync(prefsStore.getSyncState()));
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
    if (root.dataset.theme !== prefs.theme) root.dataset.theme = prefs.theme;
    if (root.dataset.palette !== prefs.palette) root.dataset.palette = prefs.palette;
    if (root.dataset.font !== prefs.font) root.dataset.font = prefs.font;
    if (root.dataset.density !== prefs.density) root.dataset.density = prefs.density;
    if (root.dataset.measure !== prefs.measure) root.dataset.measure = prefs.measure;
    if (root.dataset.lineHeight !== prefs.lineHeight) root.dataset.lineHeight = prefs.lineHeight;
    if (root.dataset.homeView !== prefs.homeView) root.dataset.homeView = prefs.homeView;
    if (root.dataset.storyRepresentation !== prefs.storyRepresentation) {
      root.dataset.storyRepresentation = prefs.storyRepresentation;
    }
    const cols = String(prefs.columns);
    if (root.style.getPropertyValue("--cols") !== cols) root.style.setProperty("--cols", cols);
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
    if (!prefsRef.current) return;
    savePrefs(prefsRef.current, "Preferences still could not be saved.");
  }, [savePrefs]);

  const retrySync = useCallback(() => {
    prefsStore.retrySync();
    setSync(prefsStore.getSyncState());
  }, []);

  const data = useMemo<PreferencesDataValue>(() => ({ prefs }), [prefs]);
  const actions = useMemo<PreferencesActionsValue>(
    () => ({ updatePrefs, retryPersistence, retrySync, flushPersistence }),
    [updatePrefs, retryPersistence, retrySync, flushPersistence],
  );
  const status = useMemo<PreferencesStatusValue>(() => ({ sync, persistence }), [sync, persistence]);

  return useMemo(() => ({ data, actions, status }), [data, actions, status]);
}
