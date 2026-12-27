"use client";

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import type { Topic } from "@/lib/feeds/sources";
import type { SettingsTab } from "./SettingsPanel";
import type { SourceFeed } from "@/lib/types";

/**
 * Feed-specific slash-menu commands the Reader registers while it is mounted.
 * Other pages leave this null and the menu simply omits those groups.
 */
export type ReaderSlashContext = {
  topic: Topic;
  sources: SourceFeed[];
  busy: boolean;
  onTopic: (topic: Topic) => void;
  onSearch: (query: string) => void;
  onRefresh: () => void;
  onFocusSearch: () => void;
};

type ChromeValue = {
  settingsOpen: boolean;
  /** Opens Settings; pass a tab to land on it (anything else keeps the last tab). */
  openSettings: (tab?: SettingsTab) => void;
  settingsTab: SettingsTab | null;
  closeSettings: () => void;
  toggleSettings: () => void;
  readerSlash: ReaderSlashContext | null;
  setReaderSlash: Dispatch<SetStateAction<ReaderSlashContext | null>>;
};

const ChromeContext = createContext<ChromeValue | null>(null);

export function ChromeProvider({ children }: { children: ReactNode }) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab | null>(null);
  const [readerSlash, setReaderSlash] = useState<ReaderSlashContext | null>(null);

  const openSettings = useCallback((tab?: SettingsTab) => {
    setSettingsTab(typeof tab === "string" ? tab : null);
    setSettingsOpen(true);
  }, []);
  const closeSettings = useCallback(() => setSettingsOpen(false), []);
  const toggleSettings = useCallback(() => {
    setSettingsOpen((open) => !open);
  }, []);

  const value = useMemo(
    () => ({
      settingsOpen,
      openSettings,
      settingsTab,
      closeSettings,
      toggleSettings,
      readerSlash,
      setReaderSlash,
    }),
    [
      settingsOpen,
      openSettings,
      settingsTab,
      closeSettings,
      toggleSettings,
      readerSlash,
      setReaderSlash,
    ]
  );

  return <ChromeContext.Provider value={value}>{children}</ChromeContext.Provider>;
}

export function useChrome(): ChromeValue {
  const value = useContext(ChromeContext);
  if (!value) throw new Error("useChrome must be used inside ChromeProvider");
  return value;
}
