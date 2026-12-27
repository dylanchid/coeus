"use client";

import type { ReactNode } from "react";
import { useCallback, useEffect, useMemo } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { UserPrefs } from "@/lib/types";
import { useOptionalArchive, usePreferences } from "./AppProviders";
import { useChrome } from "./ChromeProvider";
import { PrimaryNav, type AppSection } from "./PrimaryNav";
import { HeaderSearch, FOCUS_HEADER_SEARCH_EVENT } from "./HeaderSearch";
import { SettingsMenu } from "./SettingsMenu";
import { NotificationsButton } from "./NotificationsButton";
import { AccountMenu } from "./AccountMenu";

const SettingsPanel = dynamic(
  () => import("./SettingsPanel").then((mod) => mod.SettingsPanel),
  { ssr: false }
);
import { useAuth } from "./AuthProvider";

function focusHeaderSearch(command: boolean) {
  window.dispatchEvent(new CustomEvent(FOCUS_HEADER_SEARCH_EVENT, { detail: { command } }));
}

function downloadPrefs(prefs: UserPrefs) {
  const blob = new Blob([JSON.stringify(prefs, null, 2)], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "coeus-prefs.json";
  anchor.click();
  URL.revokeObjectURL(url);
}

export function SiteHeader({
  section,
  subline,
}: {
  section: AppSection;
  /** Optional muted line under the header bar (Reader's "Updated…" status). */
  subline?: ReactNode;
}) {
  const { prefs, updatePrefs, persistence: prefsPersistence, retryPersistence: retryPrefs } = usePreferences();
  const archiveState = useOptionalArchive();
  const archive = archiveState?.archive ?? null;
  const archivePersistence = archiveState?.persistence ?? { status: "idle" as const };
  const retryArchive = archiveState?.retryPersistence;
  const chrome = useChrome();
  const router = useRouter();
  const { status: authStatus } = useAuth();

  const { toggleSettings } = chrome;


  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!prefs) return;
      const el = event.target as HTMLElement | null;
      const typing =
        !!el &&
        (el.tagName === "INPUT" ||
          el.tagName === "TEXTAREA" ||
          el.tagName === "SELECT" ||
          el.isContentEditable);

      // ⌘K / Ctrl+K jumps to the search box in command mode, even while typing.
      if (
        (event.key === "k" || event.key === "K") &&
        (event.metaKey || event.ctrlKey) &&
        !event.altKey
      ) {
        event.preventDefault();
        focusHeaderSearch(true);
        return;
      }

      if (typing || event.metaKey || event.ctrlKey || event.altKey) return;

      if (event.key === "/") {
        event.preventDefault();
        focusHeaderSearch(true);
      } else if (event.key === ",") {
        event.preventDefault();
        toggleSettings();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [prefs, toggleSettings]);

  const archiveCount = archive?.items.length ?? undefined;
  const persistenceError = prefsPersistence.status === "error"
    ? prefsPersistence.message
    : archivePersistence.status === "error"
      ? archivePersistence.message
      : null;
  const saving = prefsPersistence.status === "saving" || archivePersistence.status === "saving";

  const retryPersistence = () => {
    if (prefsPersistence.status === "error") retryPrefs();
    if (archivePersistence.status === "error" && retryArchive) void retryArchive();
  };

  const handleExportPrefs = useCallback(() => {
    if (prefs) downloadPrefs(prefs);
  }, [prefs]);

  const handleNavigate = useCallback((href: string) => {
    router.push(href);
  }, [router]);

  const commandContext = useMemo(
    () =>
      prefs
        ? {
            prefs,
            currentSection: section,
            onPrefs: updatePrefs,
            onOpenSettings: chrome.openSettings,
            onExportPrefs: handleExportPrefs,
            onNavigate: handleNavigate,
            reader: chrome.readerSlash ?? undefined,
          }
        : null,
    [prefs, section, updatePrefs, chrome.openSettings, handleExportPrefs, handleNavigate, chrome.readerSlash],
  );

  return (
    <header className="site-header">
      <div className="site-header-bar">
        <Link className="site-identity" href="/" aria-label="Coeus — home">
          <span className="site-wordmark">Coeus</span>
        </Link>

        <PrimaryNav section={section} archiveCount={archiveCount} />

        <HeaderSearch commandContext={commandContext} />

        <div className="site-tools">
          <AccountMenu />
          {/* Notifications only mean something to a signed-in account; Messages
              is frozen (product review §5), so it has no header entry. */}
          {authStatus === "ready" ? <NotificationsButton /> : null}
          {prefs && commandContext ? (
            <>
              <SettingsMenu onOpenSettings={chrome.openSettings} onExportPrefs={() => downloadPrefs(prefs)} />
              {chrome.settingsOpen ? (
                <SettingsPanel
                  open={chrome.settingsOpen}
                  prefs={prefs}
                  onClose={chrome.closeSettings}
                  onChange={updatePrefs}
                  initialTab={section === "reader" ? "reading" : "appearance"}
                  tab={chrome.settingsTab}
                />
              ) : null}
            </>
          ) : null}
        </div>
      </div>

      {subline ? <p className="site-subline">{subline}</p> : null}
      {persistenceError ? (
        <p className="persistence-status is-error" role="alert">
          {persistenceError} <button type="button" onClick={retryPersistence}>Retry</button>
        </p>
      ) : saving ? (
        <p className="persistence-status" role="status">Saving changes…</p>
      ) : null}
    </header>
  );
}
