"use client";

import { useMemo } from "react";
import Link from "next/link";
import type { ArchiveCollection, ArchiveData, CollectionVisibility } from "@/lib/archive";
import type { ContentSnapshotSummary, ArchiveRevisionSummary } from "@/lib/archive/archiveRecovery";
import type { ArchiveSyncState } from "@/lib/archive/syncedArchiveRepository";
import type { AuthStatus, AuthUser } from "./AuthProvider";
import { ArchivePublishPanel } from "./ArchivePublishPanel";
import { DestinationsPanel } from "./DestinationsPanel";
import { VisibilitySelect } from "./VisibilitySelect";
import type { CollectionPublication } from "@/lib/publications/collectionPublication";

type SidebarAuth = { status: AuthStatus; user: AuthUser | null; profile: { handle: string } | null };

/** Collection navigation and account/recovery controls; state remains in ArchiveApp. */
export function ArchiveSidebar({
  data, collectionId, setCollectionId, selectedCollection, newCollection, setNewCollection,
  newCollectionVisibility, setNewCollectionVisibility,
  composerOpen, setComposerOpen, createCollection, exportMarkdown, exportCsv, exportArchiveJson,
  publication, publishBusy, publishCollection, unpublishCollection, sync, retrySync, revisions,
  contentSnapshots, recoveryBusy, refreshRecovery, restoreRevision, auth, accountBusy, signOut,
  deleteAccount, onNotice, onPasteLinks, onOpenImport, onOpenMobilePublish,
}: {
  data: ArchiveData;
  collectionId: string;
  setCollectionId: (id: string) => void;
  selectedCollection: ArchiveCollection | undefined;
  newCollection: string;
  setNewCollection: (value: string) => void;
  newCollectionVisibility: CollectionVisibility;
  setNewCollectionVisibility: (value: CollectionVisibility) => void;
  composerOpen: boolean;
  setComposerOpen: (open: boolean) => void;
  createCollection: () => void;
  exportMarkdown: () => void;
  exportCsv: () => void;
  exportArchiveJson: () => Promise<void>;
  publication: CollectionPublication | undefined;
  publishBusy: boolean;
  publishCollection: (visibility: CollectionPublication["visibility"], curatorNote: string, attribution: string) => void;
  unpublishCollection: () => void;
  sync: ArchiveSyncState;
  retrySync: () => void;
  revisions: ArchiveRevisionSummary[];
  contentSnapshots: ContentSnapshotSummary[];
  recoveryBusy: boolean;
  refreshRecovery: () => Promise<void>;
  restoreRevision: (revision: number) => Promise<void>;
  auth: SidebarAuth;
  accountBusy: boolean;
  signOut: () => Promise<void>;
  deleteAccount: () => Promise<void>;
  onNotice: (message: string) => void;
  onPasteLinks?: () => void;
  onOpenImport?: () => void;
  onOpenMobilePublish?: () => void;
}) {
  const namedCollections = useMemo(
    () => data.collections.filter((collection) => collection.id !== "inbox"),
    [data.collections]
  );
  const inbox = useMemo(
    () => data.collections.find((collection) => collection.id === "inbox"),
    [data.collections]
  );
  const itemCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of data.items) {
      for (const cid of item.collectionIds) {
        counts.set(cid, (counts.get(cid) ?? 0) + 1);
      }
    }
    return counts;
  }, [data.items]);
  const itemCountIn = (id: string) => itemCounts.get(id) ?? 0;
  const signedIn = auth.status === "ready" || auth.status === "needs-profile";
  return <aside className="archive-sidebar" aria-label="Archive collections">
    <div className="archive-sidebar-head"><span>Browse library</span><span>{data.items.length} saved</span></div>
    <nav className="archive-collection-nav" aria-label="Library views">
      <button className={collectionId === "all" ? "is-active" : ""} aria-current={collectionId === "all" ? "page" : undefined} onClick={() => setCollectionId("all")}><span><i aria-hidden="true">⌂</i>Everything</span><small>{data.items.length}</small></button>
      {inbox ? <button className={collectionId === inbox.id ? "is-active" : ""} aria-current={collectionId === inbox.id ? "page" : undefined} onClick={() => setCollectionId(inbox.id)}><span><i aria-hidden="true">↓</i>{inbox.name}</span><small>{itemCountIn(inbox.id)}</small></button> : null}
    </nav>
    <div className="archive-collection-label"><span>Collections</span><span>{namedCollections.length}</span></div>
    <nav className="archive-collection-nav" aria-label="Collections">
      {namedCollections.map((collection) => <button key={collection.id} className={collectionId === collection.id ? "is-active" : ""} aria-current={collectionId === collection.id ? "page" : undefined} onClick={() => setCollectionId(collection.id)}><span><i aria-hidden="true">{collection.kind === "community" ? "◎" : "◇"}</i>{collection.name}</span><small>{itemCountIn(collection.id)}</small></button>)}
    </nav>
    {composerOpen ? <form className="collection-composer" onSubmit={(event) => { event.preventDefault(); createCollection(); }}>
      <label htmlFor="new-collection">Collection name</label><input id="new-collection" autoFocus value={newCollection} onChange={(event) => setNewCollection(event.target.value)} placeholder="e.g. Local futures" />

      <label htmlFor="collection-visibility">Visibility</label><VisibilitySelect id="collection-visibility" value={newCollectionVisibility} onChange={setNewCollectionVisibility} />
      <div><button type="submit">Create</button><button type="button" onClick={() => setComposerOpen(false)}>Cancel</button></div>
    </form> : <button className="new-collection-button" onClick={() => setComposerOpen(true)}><span aria-hidden="true">＋</span> New collection</button>}
    <details className="archive-portability"><summary>Import, export &amp; share</summary><div className="archive-sidebar-actions" aria-label="Archive portability">
      {onOpenImport ? <button type="button" onClick={onOpenImport}>Import Obsidian / Notion…</button> : null}
      <button type="button" onClick={exportMarkdown}>Markdown <span aria-hidden="true">↓</span></button><button type="button" onClick={exportCsv}>Notion CSV <span aria-hidden="true">↓</span></button><button type="button" onClick={() => void exportArchiveJson()}>Full JSON archive <span aria-hidden="true">↓</span></button>
    </div></details>
    {selectedCollection && selectedCollection.id !== "inbox" && selectedCollection.id !== "all" ? (
      <div className="archive-collection-tools">
        {onPasteLinks ? <button type="button" className="archive-paste-links" onClick={onPasteLinks}>Paste links</button> : null}
        <ArchivePublishPanel key={selectedCollection.id} collectionId={selectedCollection.id} collectionVisibility={selectedCollection.visibility} waitingForSync={sync.status === "syncing" || (sync.status === "synced" && sync.pending > 0)} publication={publication} busy={publishBusy} onPublish={publishCollection} onUnpublish={unpublishCollection} onOpenMobileSheet={onOpenMobilePublish} />
      </div>
    ) : null}
    <details className="archive-portability"><summary>Sync, recovery &amp; account</summary><div className="archive-sidebar-actions" aria-label="Archive sync and recovery">
      <p className="archive-sync-state" role="status">Sync: {sync.status}{sync.pending ? ` · ${sync.pending} queued` : ""}{sync.conflicts ? ` · ${sync.conflicts} conflicts retained` : ""}</p>
      {sync.message && sync.status !== "synced" ? <p className="archive-sync-state" role="status">{sync.message}</p> : null}{sync.recoveredCorruptQueue ? <p className="archive-sync-state" role="alert">A damaged offline queue was set aside for recovery; export your archive if recent edits are missing.</p> : null}{sync.paused ? <button type="button" onClick={retrySync}>Retry sync now</button> : null}
      <button type="button" disabled={recoveryBusy} onClick={() => void refreshRecovery()}>Refresh recovery history</button>{revisions.map((revision) => <button key={revision.revision} type="button" disabled={recoveryBusy} onClick={() => void restoreRevision(revision.revision)}>Restore revision {revision.revision}</button>)}
      {contentSnapshots.length ? <div className="archive-snapshot-list">{contentSnapshots.map((snapshot) => <a key={snapshot.id} href={`/api/archive/snapshots/${snapshot.id}`}>Captured {snapshot.itemId} · {snapshot.status}</a>)}</div> : null}
      {auth.status === "signed-out" ? <><p className="archive-account-state" role="status">Not signed in — this archive stays on this device.</p><Link href="/signin?next=/archive">Sign in to sync ↗</Link></> : auth.status === "loading" ? <p className="archive-account-state" role="status">Checking sign-in…</p> : <><p className="archive-account-state" role="status">{auth.profile ? <>Signed in as <strong>@{auth.profile.handle}</strong></> : "Signed in"}{auth.user?.email ? ` · ${auth.user.email}` : ""}</p>{auth.profile ? <Link href={`/@${auth.profile.handle}?edit=1`}>Edit profile</Link> : null}<button type="button" onClick={() => void signOut()}>Sign out — keep local copy</button><button type="button" className="archive-danger" disabled={recoveryBusy || accountBusy} onClick={() => void deleteAccount()}>Delete cloud account…</button></>}
    </div></details>
    <DestinationsPanel onNotice={onNotice} signedIn={signedIn} />
  </aside>;
}
