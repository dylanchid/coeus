export const SEEN_STORAGE_KEY = "coeus.seen.v1";
const MAX_SEEN_ENTRIES = 1000;
const SEEN_TTL_MS = 14 * 24 * 60 * 60 * 1000;

export interface SeenRecord {
  id: string;
  seenAt: number;
}

type StorageLike = Pick<Storage, "getItem" | "setItem">;

function defaultStorage(): StorageLike | undefined {
  return typeof window === "undefined" ? undefined : window.localStorage;
}

export function pruneSeenRecords(
  records: SeenRecord[],
  now = Date.now()
): SeenRecord[] {
  const cutoff = now - SEEN_TTL_MS;
  const deduped = new Map<string, number>();
  for (const entry of records) {
    if (!entry || typeof entry.id !== "string" || typeof entry.seenAt !== "number") continue;
    if (!Number.isFinite(entry.seenAt) || entry.seenAt < cutoff) continue;
    const prev = deduped.get(entry.id) ?? 0;
    if (entry.seenAt > prev) deduped.set(entry.id, entry.seenAt);
  }
  return Array.from(deduped.entries())
    .map(([id, seenAt]) => ({ id, seenAt }))
    .sort((a, b) => b.seenAt - a.seenAt)
    .slice(0, MAX_SEEN_ENTRIES);
}

export function loadSeenRecords(
  storage: StorageLike | undefined = defaultStorage(),
  now = Date.now()
): SeenRecord[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(SEEN_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return pruneSeenRecords(parsed as SeenRecord[], now);
  } catch {
    return [];
  }
}

export function saveSeenRecords(
  records: SeenRecord[],
  storage: StorageLike | undefined = defaultStorage(),
  now = Date.now()
): SeenRecord[] {
  const pruned = pruneSeenRecords(records, now);
  if (storage) {
    try {
      storage.setItem(SEEN_STORAGE_KEY, JSON.stringify(pruned));
    } catch {
      // Ignore storage quota errors
    }
  }
  return pruned;
}

export function markSeenRecords(
  records: SeenRecord[],
  ids: string[],
  now = Date.now()
): SeenRecord[] {
  const next = [...records];
  for (const id of ids) {
    if (id) next.push({ id, seenAt: now });
  }
  return pruneSeenRecords(next, now);
}

export function toggleSeenRecord(
  records: SeenRecord[],
  id: string,
  now = Date.now()
): SeenRecord[] {
  const exists = records.some((entry) => entry.id === id);
  if (exists) {
    return pruneSeenRecords(
      records.filter((entry) => entry.id !== id),
      now
    );
  }
  return markSeenRecords(records, [id], now);
}
