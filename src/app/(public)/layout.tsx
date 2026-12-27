import { Newsreader } from "next/font/google";
import "@/styles/product.css";
import "@/styles/public-collection.css";
import "@/styles/discover.css";
import "@/styles/account.css";
import "@/styles/profile.css";

const newsreader = Newsreader({ subsets: ["latin"], variable: "--font-newsreader" });

/** Server shell shared by public pages and metadata routes (OG images, RSS). */
export default function PublicGroupLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className={`surface-public ${newsreader.variable}`}>
      <main id="main-content" tabIndex={-1}>{children}</main>
    </div>
  );
}
