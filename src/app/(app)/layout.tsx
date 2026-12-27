import { DM_Sans, Newsreader, Pochaevsk, Roboto_Slab, Syne } from "next/font/google";
import { AppProviders } from "@/components/AppProviders";
import { PersistentAppShell } from "@/components/AppShell";
import "@/styles/reader.css";
import "@/styles/archive-social.css";
import "@/styles/discover.css";
import "@/styles/account.css";
import "@/styles/profile.css";
import "@/styles/setup.css";

const dmSans = DM_Sans({ subsets: ["latin"], variable: "--font-dm-sans" });
const newsreader = Newsreader({ subsets: ["latin"], variable: "--font-newsreader" });
const pochaevsk = Pochaevsk({
  subsets: ["latin"],
  weight: "400",
  variable: "--font-pochaevsk",
  fallback: ["Georgia", "serif"],
  adjustFontFallback: false,
});
const robotoSlab = Roboto_Slab({ subsets: ["latin"], variable: "--font-roboto-slab" });
const syne = Syne({ subsets: ["latin"], variable: "--font-syne" });

const appFontVariables = [
  dmSans.variable,
  newsreader.variable,
  pochaevsk.variable,
  robotoSlab.variable,
  syne.variable,
].join(" ");

export default function AppGroupLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className={appFontVariables}>
      <AppProviders>
        <PersistentAppShell>{children}</PersistentAppShell>
      </AppProviders>
    </div>
  );
}
