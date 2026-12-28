"use client";

import { createContext, useContext, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { SiteHeader } from "./SiteHeader";
import { SiteFooter } from "./SiteFooter";
import type { AppSection } from "./PrimaryNav";

const PersistentShellContext = createContext(false);

function sectionFromPathname(pathname: string | null): AppSection {
  if (!pathname || pathname === "/") return "reader";
  if (pathname === "/discover" || pathname.startsWith("/discover/") || pathname === "/c" || pathname.startsWith("/c/")) {
    return "discover";
  }
  if (pathname === "/archive" || pathname.startsWith("/archive/")) return "archive";
  if (pathname === "/sources" || pathname.startsWith("/sources/")) return "sources";
  if (pathname === "/about" || pathname.startsWith("/about/")) return "about";
  return "account";
}

export function PersistentAppShell({ children }: { children: ReactNode }) {
  const section = sectionFromPathname(usePathname());
  return (
    <PersistentShellContext.Provider value={true}>
      <div className="app-shell">
        <SiteHeader section={section} />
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
