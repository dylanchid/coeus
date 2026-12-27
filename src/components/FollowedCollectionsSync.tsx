"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  mergeFollowedCollections,
  type FollowedCollectionRow,
} from "@/lib/feeds/collectionSource";
import { useAuth } from "./AuthProvider";
import { usePreferencesActions, usePreferencesData } from "./AppProviders";

export interface FollowedCollectionEntry {
  id: string;
  slug: string;
  name: string;
}

export interface FollowedCollectionsContextValue {
  publications: FollowedCollectionEntry[];
  loaded: boolean;
  addFollowed(entry: FollowedCollectionEntry): void;
  removeFollowed(publicationId: string): void;
}

const FollowedCollectionsContext = createContext<FollowedCollectionsContextValue | null>(null);

export function FollowedCollectionsProvider({ children }: { children: React.ReactNode }) {
  const { status, user } = useAuth();
  const signedIn = status === "ready" || status === "needs-profile";
  const userId = user?.id ?? null;
  const [publications, setPublications] = useState<FollowedCollectionEntry[]>([]);
  const [loaded, setLoaded] = useState(false);
  const fetchedForUser = useRef<string | null>(null);

  useEffect(() => {
    if (!signedIn || !userId) {
      fetchedForUser.current = null;
      let active = true;
      queueMicrotask(() => {
        if (active) {
          setPublications([]);
          setLoaded(false);
        }
      });
      return () => { active = false; };
    }
    if (fetchedForUser.current === userId) return;
    fetchedForUser.current = userId;
    let active = true;

    void (async () => {
      try {
        const response = await fetch("/api/collections/followed?summary=1", {
          credentials: "same-origin",
          cache: "no-store",
        });
        if (!active) return;
        if (!response.ok) {
          fetchedForUser.current = null;
          setLoaded(true);
          return;
        }
        const body = (await response.json()) as {
          publications: Array<{ id: string; slug: string; name: string }>;
        };
        if (!active) return;
        setPublications(
          body.publications.map((entry) => ({
            id: entry.id,
            slug: entry.slug,
            name: entry.name,
          }))
        );
        setLoaded(true);
      } catch {
        if (active) fetchedForUser.current = null;
      }
    })();

    return () => {
      active = false;
    };
  }, [signedIn, userId]);

  const addFollowed = useCallback((entry: FollowedCollectionEntry) => {
    setPublications((current) =>
      current.some((row) => row.id === entry.id) ? current : [entry, ...current]
    );
  }, []);

  const removeFollowed = useCallback((publicationId: string) => {
    setPublications((current) => current.filter((row) => row.id !== publicationId));
  }, []);

  const value = useMemo<FollowedCollectionsContextValue>(
    () => ({ publications, loaded, addFollowed, removeFollowed }),
    [publications, loaded, addFollowed, removeFollowed],
  );

  return (
    <FollowedCollectionsContext.Provider value={value}>
      {children}
    </FollowedCollectionsContext.Provider>
  );
}

export function useFollowedCollections(): FollowedCollectionsContextValue | null {
  return useContext(FollowedCollectionsContext);
}

/**
 * Once per session, reconcile Reader collection sources with collection_follows
 * for signed-in users after auth, followed-collections, and prefs are ready.
 */
export function FollowedCollectionsSync() {
  const { status } = useAuth();
  const { prefs } = usePreferencesData();
  const { updatePrefs } = usePreferencesActions();
  const followed = useFollowedCollections();
  const synced = useRef(false);

  useEffect(() => {
    if (synced.current) return;
    if (status !== "ready" && status !== "needs-profile") return;
    if (!prefs || !followed?.loaded) return;
    synced.current = true;

    const rows: FollowedCollectionRow[] = followed.publications.map((entry) => ({
      id: entry.id,
      slug: entry.slug,
      name: entry.name,
    }));
    updatePrefs((current) => {
      const next = mergeFollowedCollections(current, rows);
      if (
        JSON.stringify(next.customSources) === JSON.stringify(current.customSources) &&
        JSON.stringify(next.sourceOrder) === JSON.stringify(current.sourceOrder)
      ) {
        return current;
      }
      return next;
    });
  }, [status, prefs, followed?.loaded, followed?.publications, updatePrefs]);

  return null;
}
