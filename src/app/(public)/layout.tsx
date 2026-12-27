import { Newsreader } from "next/font/google";
import { PublicProviders } from "@/components/AppProviders";
import "@/styles/product.css";
import "@/styles/public-collection.css";
import "@/styles/discover.css";
import "@/styles/account.css";
import "@/styles/profile.css";

const newsreader = Newsreader({ subsets: ["latin"], variable: "--font-newsreader" });

export default function PublicGroupLayout({ children }: { children: React.ReactNode }) {
  return (
    <PublicProviders>
      <div className={`surface-public ${newsreader.variable}`}>
        <main id="main-content" tabIndex={-1}>{children}</main>
      </div>
    </PublicProviders>
  );
}
