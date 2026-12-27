import { createEmptyArchive, stripUntouchedDemoContent } from "./archiveFixtures.ts";
import { migrateArchiveData } from "./archiveValidation.ts";
import type { ArchiveData, ArchiveRepository } from "./archiveTypes";

export const LOCAL_ARCHIVE_STORAGE_KEY = "coeus.archive.v1";
const LEGACY_LOCAL_ARCHIVE_STORAGE_KEY = "bareaga.archive.v1";

interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const CORRUPT_LOCAL_ARCHIVE_STORAGE_KEY = `${LOCAL_ARCHIVE_STORAGE_KEY}.corrupt`;

function preserveCorruptArchive(storage: KeyValueStorage, raw: string): void {
  try {
    if (!storage.getItem(CORRUPT_LOCAL_ARCHIVE_STORAGE_KEY)) {
      storage.setItem(CORRUPT_LOCAL_ARCHIVE_STORAGE_KEY, raw);
    }
  } catch {
    /* storage full or unavailable */
  }
}

export class LocalStorageArchiveRepository implements ArchiveRepository {
  private readonly storage?: KeyValueStorage;

  constructor(storage?: KeyValueStorage) {
    this.storage = storage;
  }

  async load(): Promise<ArchiveData> {
    const storage = this.storage ?? (typeof window === "undefined" ? undefined : window.localStorage);
    if (!storage) return createEmptyArchive();
    const fromLegacyKey =
      !storage.getItem(LOCAL_ARCHIVE_STORAGE_KEY) &&
      !!storage.getItem(LEGACY_LOCAL_ARCHIVE_STORAGE_KEY);
    const raw =
      storage.getItem(LOCAL_ARCHIVE_STORAGE_KEY) ??
      storage.getItem(LEGACY_LOCAL_ARCHIVE_STORAGE_KEY);
    if (!raw) {
      const seed = createEmptyArchive();
      storage.setItem(LOCAL_ARCHIVE_STORAGE_KEY, JSON.stringify(seed));
      return seed;
    }
    try {
      const result = migrateArchiveData(JSON.parse(raw));
      if (!result.valid) {
        preserveCorruptArchive(storage, raw);
        return result.data;
      }
      const data = stripUntouchedDemoContent(result.data);
      if (result.migrated || fromLegacyKey || data !== result.data) {
        storage.setItem(LOCAL_ARCHIVE_STORAGE_KEY, JSON.stringify(data));
      }
      return data;
    } catch {
      preserveCorruptArchive(storage, raw);
      return createEmptyArchive();
    }
  }

  async save(data: ArchiveData): Promise<void> {
    const validated = migrateArchiveData(data);
    if (!validated.valid) throw new Error("Refusing to persist invalid archive data");
    const storage = this.storage ?? (typeof window === "undefined" ? undefined : window.localStorage);
    if (!storage) return;
    storage.setItem(LOCAL_ARCHIVE_STORAGE_KEY, JSON.stringify(validated.data));
  }

  subscribe(listener: (data: ArchiveData) => void): () => void {
    if (typeof window === "undefined") return () => undefined;
    const refresh = () => void this.load().then(listener);
    const onStorage = (event: StorageEvent) => {
      if (
        event.key === LOCAL_ARCHIVE_STORAGE_KEY ||
        event.key === LEGACY_LOCAL_ARCHIVE_STORAGE_KEY
      )
        refresh();
    };
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener("storage", onStorage);
    };
  }
}
