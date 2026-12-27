"use client";

import { createContext, useContext, type ReactNode } from "react";
import { SiteHeader } from "./SiteHeader";
import { SiteFooter } from "./SiteFooter";
import type { AppSection } from "./PrimaryNav";

const PersistentShellContext = createContext(false);

export function PersistentAppShell({ children }: { children: ReactNode }) {
  return (
    <PersistentShellContext.Provider value={true}>
      <div className="app-shell">
        <SiteHeader section="reader" />
        <main id="main-content" tabIndex={-1}>{children}</main>
        <SiteFooter />
      </div>
    </PersistentShellContext.Provider>
  );
}

export function AppShell({
  section,
  subline,
  footerNote,
  children,
}: {
  section: AppSection;
  subline?: ReactNode;
  footerNote?: ReactNode;
  children: ReactNode;
}) {
  const insidePersistentShell = useContext(PersistentShellContext);
  if (insidePersistentShell) {
    return <>{children}</>;
  }
  return (
    <div className="app-shell">
      <SiteHeader section={section} subline={subline} />
      {children}
      <SiteFooter note={footerNote} />
    </div>
  );
}
