import { PublicProviders } from "@/components/AppProviders";

/** Interactive public pages (profiles, collections, sign-in). Metadata routes stay outside this shell. */
export default function PublicSiteLayout({ children }: { children: React.ReactNode }) {
  return <PublicProviders>{children}</PublicProviders>;
}