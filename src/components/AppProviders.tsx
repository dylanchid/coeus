"use client";

import { createContext, useContext, useMemo } from "react";
import { AuthProvider, type AuthClientLike } from "./AuthProvider";
import { ChromeProvider } from "./ChromeProvider";
import { ProfileGate } from "./ProfileGate";
import { FollowedCollectionsProvider, FollowedCollectionsSync } from "./FollowedCollectionsSync";
import {
  usePreferencesProvider,
  type PreferencesActionsValue,
  type PreferencesContextValue,
  type PreferencesDataValue,
  type PreferencesStatusValue,
} from "./usePreferencesProvider";
import {
  useArchiveProvider,
  type ArchiveActionsValue,
  type ArchiveContextValue,
  type ArchiveDataValue,
  type ArchiveStatusValue,
} from "./useArchiveProvider";

export type { PrefsUpdate } from "./usePreferencesProvider";

const PreferencesDataContext = createContext<PreferencesDataValue | null>(null);
const PreferencesActionsContext = createContext<PreferencesActionsValue | null>(null);
const PreferencesStatusContext = createContext<PreferencesStatusValue | null>(null);

const ArchiveDataContext = createContext<ArchiveDataValue | null>(null);
const ArchiveActionsContext = createContext<ArchiveActionsValue | null>(null);
const ArchiveStatusContext = createContext<ArchiveStatusValue | null>(null);

function InnerAppProviders({ children }: { children: React.ReactNode }) {
  const preferences = usePreferencesProvider();
  const archive = useArchiveProvider();
  return (
    <PreferencesDataContext.Provider value={preferences.data}>
      <PreferencesActionsContext.Provider value={preferences.actions}>
        <PreferencesStatusContext.Provider value={preferences.status}>
          <ArchiveDataContext.Provider value={archive.data}>
            <ArchiveActionsContext.Provider value={archive.actions}>
              <ArchiveStatusContext.Provider value={archive.status}>
                <FollowedCollectionsProvider>
                  <ChromeProvider>
                    <FollowedCollectionsSync />
                    {children}
                    <ProfileGate />
                  </ChromeProvider>
                </FollowedCollectionsProvider>
              </ArchiveStatusContext.Provider>
            </ArchiveActionsContext.Provider>
          </ArchiveDataContext.Provider>
        </PreferencesStatusContext.Provider>
      </PreferencesActionsContext.Provider>
    </PreferencesDataContext.Provider>
  );
}

function InnerPublicProviders({ children }: { children: React.ReactNode }) {
  const preferences = usePreferencesProvider();
  return (
    <PreferencesDataContext.Provider value={preferences.data}>
      <PreferencesActionsContext.Provider value={preferences.actions}>
        <PreferencesStatusContext.Provider value={preferences.status}>
          <FollowedCollectionsProvider>
            <ChromeProvider>
              <FollowedCollectionsSync />
              {children}
            </ChromeProvider>
          </FollowedCollectionsProvider>
        </PreferencesStatusContext.Provider>
      </PreferencesActionsContext.Provider>
    </PreferencesDataContext.Provider>
  );
}

/**
 * The root UI integration point for preferences and archive state. It is a
 * composition shell: the two workflows live in `usePreferencesProvider` and
 * `useArchiveProvider` (each already memoizes its split Data/Actions/Status
 * slices); this component wires the providers together in the required order.
 */
export function AppProviders({
  children,
  authClient,
}: {
  children: React.ReactNode;
  /** Test seam: in-memory auth client passed through to AuthProvider. */
  authClient?: AuthClientLike;
}) {
  return (
    <AuthProvider client={authClient}>
      <InnerAppProviders>{children}</InnerAppProviders>
    </AuthProvider>
  );
}

/** Lightweight provider shell for `(public)` routes without eager archive sync. */
export function PublicProviders({
  children,
  authClient,
}: {
  children: React.ReactNode;
  authClient?: AuthClientLike;
}) {
  return (
    <AuthProvider client={authClient}>
      <InnerPublicProviders>{children}</InnerPublicProviders>
    </AuthProvider>
  );
}

export function usePreferencesData(): PreferencesDataValue {
  const value = useContext(PreferencesDataContext);
  if (!value) throw new Error("usePreferencesData must be used inside AppProviders");
  return value;
}

export function usePreferencesActions(): PreferencesActionsValue {
  const value = useContext(PreferencesActionsContext);
  if (!value) throw new Error("usePreferencesActions must be used inside AppProviders");
  return value;
}

export function usePreferencesStatus(): PreferencesStatusValue {
  const value = useContext(PreferencesStatusContext);
  if (!value) throw new Error("usePreferencesStatus must be used inside AppProviders");
  return value;
}

export function usePreferences(): PreferencesContextValue {
  const data = usePreferencesData();
  const actions = usePreferencesActions();
  const status = usePreferencesStatus();
  return useMemo(() => ({ ...data, ...actions, ...status }), [data, actions, status]);
}

export function useArchiveData(): ArchiveDataValue {
  const value = useContext(ArchiveDataContext);
  if (!value) throw new Error("useArchiveData must be used inside AppProviders");
  return value;
}

export function useArchiveActions(): ArchiveActionsValue {
  const value = useContext(ArchiveActionsContext);
  if (!value) throw new Error("useArchiveActions must be used inside AppProviders");
  return value;
}

export function useArchiveStatus(): ArchiveStatusValue {
  const value = useContext(ArchiveStatusContext);
  if (!value) throw new Error("useArchiveStatus must be used inside AppProviders");
  return value;
}

export function useArchive(): ArchiveContextValue {
  const data = useArchiveData();
  const actions = useArchiveActions();
  const status = useArchiveStatus();
  return useMemo(() => ({ ...data, ...actions, ...status }), [data, actions, status]);
}

export function useOptionalArchive(): ArchiveContextValue | null {
  const data = useContext(ArchiveDataContext);
  const actions = useContext(ArchiveActionsContext);
  const status = useContext(ArchiveStatusContext);
  return useMemo(
    () => (data && actions && status ? { ...data, ...actions, ...status } : null),
    [data, actions, status],
  );
}
