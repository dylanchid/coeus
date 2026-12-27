"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  loadSeenRecords,
  markSeenRecords,
  saveSeenRecords,
  SEEN_STORAGE_KEY,
  toggleSeenRecord,
  type SeenRecord,
} from "@/lib/seenStories";

export function useSeenStories() {
  const [records, setRecords] = useState<SeenRecord[]>(() => loadSeenRecords());

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === SEEN_STORAGE_KEY) {
        setRecords(loadSeenRecords());
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  const seenIds = useMemo(
    () => new Set(records.map((entry) => entry.id)),
    [records]
  );

  const markSeen = useCallback((id: string) => {
    setRecords((current) => {
      if (current.some((entry) => entry.id === id)) return current;
      return saveSeenRecords(markSeenRecords(current, [id]));
    });
  }, []);

  const markManySeen = useCallback((ids: string[]) => {
    if (!ids.length) return;
    setRecords((current) => saveSeenRecords(markSeenRecords(current, ids)));
  }, []);

  const toggleSeen = useCallback((id: string) => {
    setRecords((current) => saveSeenRecords(toggleSeenRecord(current, id)));
  }, []);

  return { seenIds, markSeen, markManySeen, toggleSeen };
}
