"use client";

import { useCallback, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import type { ArchiveCollection, ArchiveData, ArchiveItem, CollectionVisibility } from "@/lib/archive";
import { addItemsToCollection } from "@/lib/archive/archiveDomain";
import { checkArchiveBudget } from "@/lib/archive/archiveBudget";
import { archiveToCsv, archiveToMarkdown } from "@/lib/archive/archiveExport";
import { useArchive } from "./AppProviders";
import { useAuth } from "./AuthProvider";
import { AppShell } from "./AppShell";
import { ArchiveSidebar } from "./ArchiveSidebar";
import { ArchiveList } from "./ArchiveList";
import { useArchiveFilters } from "./useArchiveFilters";
import { usePublications } from "./usePublications";
import { useArchiveRecovery } from "./useArchiveRecovery";

const PasteLinksDialog = dynamic(
  () => import("./PasteLinksDialog").then((mod) => mod.PasteLinksDialog),
  { ssr: false }
);
const ImportReadingLifeDialog = dynamic(
  () => import("./ImportReadingLifeDialog").then((mod) => mod.ImportReadingLifeDialog),
  { ssr: false }
);
const MobilePublishSheet = dynamic(
  () => import("./MobilePublishSheet").then((mod) => mod.MobilePublishSheet),
  { ssr: false }
);

/** Archive workflows plus the page body, exported as a focused UI-test seam. */
export function ArchiveWorkspace() {
  const { archive: data, updateArchive, sync, retrySync, replaceArchiveFromServer } = useArchive();
  const auth = useAuth();
  const [collectionId, setCollectionId] = useState("all");
  const [newCollection, setNewCollection] = useState("");
  const [newCollectionVisibility, setNewCollectionVisibility] = useState<CollectionVisibility>("private");
  const [composerOpen, setComposerOpen] = useState(false);
  const [shareNotice, setShareNotice] = useState("");
  const [accountBusy, setAccountBusy] = useState(false);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [mobilePublishOpen, setMobilePublishOpen] = useState(false);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [bulkTargetCollectionId, setBulkTargetCollectionId] = useState("");

  const update = (recipe: (current: ArchiveData) => ArchiveData) => { void updateArchive(recipe); };
  const applyArchive = useCallback(
    (recipe: (current: ArchiveData) => ArchiveData) => updateArchive(recipe),
    [updateArchive],
  );
  const requestJson = async (url: string, init?: RequestInit) => {
    const response = await fetch(url, { credentials: "same-origin", cache: "no-store", ...init });
    if (response.status === 401) throw new Error("Sign in to sync, publish or restore your archive.");
    if (!response.ok) {
      const body = await response.json().catch(() => null) as { error?: string } | null;
      throw new Error(body?.error ?? `Request failed (${response.status})`);
    }
    return response;
  };
  const signedIn = auth.status === "ready" || auth.status === "needs-profile";
  const { publications, publishBusy, publishCollection, unpublishCollection } = usePublications(requestJson, setShareNotice, signedIn);
  const recovery = useArchiveRecovery({ requestJson, replaceArchiveFromServer, onNotice: setShareNotice });

  const filters = useArchiveFilters(data?.items ?? [], collectionId);
  const selectedCollection = data?.collections.find((collection) => collection.id === collectionId);
  const currentPublication = selectedCollection ? publications.find((publication) => publication.collectionLocalId === selectedCollection.id && !publication.unpublishedAt) : undefined;
  const patchItem = (id: string, patch: Partial<ArchiveItem>) => update((current) => ({ ...current, items: current.items.map((item) => item.id === id ? { ...item, ...patch } : item) }));
  const createCollection = () => {
    const name = newCollection.trim();
    if (!name) return;
    // Community collections are frozen (product review §5): new collections are personal.
    const collection: ArchiveCollection = { id: `collection-${Date.now()}`, name, description: "", visibility: newCollectionVisibility, kind: "personal", createdAt: new Date().toISOString() };
    update((current) => ({ ...current, collections: [...current.collections, collection] }));
    setCollectionId(collection.id); setNewCollection(""); setNewCollectionVisibility("private"); setComposerOpen(false);
  };
  const createCollectionByName = (name: string) => {
    const collection: ArchiveCollection = { id: `collection-${Date.now()}`, name, description: "", visibility: "private", kind: "personal", createdAt: new Date().toISOString() };
    update((current) => ({ ...current, collections: [...current.collections, collection] }));
    setCollectionId(collection.id);
  };
  const toggleSelected = useCallback((id: string) => {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);
  const selectAllVisible = useCallback(() => {
    const ids = filters.visible.map((item) => item.id);
    const allSelected = ids.length > 0 && ids.every((id) => selectedIds.has(id));
    setSelectedIds((current) => {
      const next = new Set(current);
      if (allSelected) ids.forEach((id) => next.delete(id));
      else ids.forEach((id) => next.add(id));
      return next;
    });
  }, [filters.visible, selectedIds]);
  const bulkAddToCollection = useCallback(() => {
    if (!bulkTargetCollectionId || !selectedIds.size || !data) return;
    const next = addItemsToCollection(data, [...selectedIds], bulkTargetCollectionId);
    const violation = checkArchiveBudget({
      syncVersion: 1,
      revision: 0,
      generatedAt: new Date().toISOString(),
      archive: next,
      entityVersions: {},
    });
    if (violation) {
      setShareNotice(violation.message);
      return;
    }
    void updateArchive(() => next).then((ok) => {
      if (ok) {
        const target = data.collections.find((collection) => collection.id === bulkTargetCollectionId)?.name ?? "collection";
        setShareNotice(`Added ${selectedIds.size} saved items to ${target}`);
        setSelectedIds(new Set());
        setSelectMode(false);
      }
    });
  }, [bulkTargetCollectionId, data, selectedIds, updateArchive]);
  const selectedIdsReadonly = useMemo(() => selectedIds as ReadonlySet<string>, [selectedIds]);
  const canPaste = Boolean(selectedCollection && selectedCollection.id !== "all" && selectedCollection.id !== "inbox");
  // Publishing is the moment visibility is decided, so the archive collection
  // follows it; otherwise the sidebar can say "public" while /c lists nothing.
  const publishSelected = async (visibility: CollectionVisibility, note: string, attribution: string) => {
    const id = selectedCollection!.id;
    const published = await publishCollection(id, visibility, note, attribution);
    if (published) update((current) => ({ ...current, collections: current.collections.map((collection) => collection.id === id ? { ...collection, visibility } : collection) }));
  };
  const download = (contents: string, filename: string, type: string) => {
    const url = URL.createObjectURL(new Blob([contents], { type }));
    const anchor = document.createElement("a"); anchor.href = url; anchor.download = filename; anchor.click(); URL.revokeObjectURL(url);
  };
  const exportItems = selectedCollection ? data?.items.filter((item) => item.collectionIds.includes(selectedCollection.id)) ?? [] : data?.items ?? [];
  const exportMarkdown = () => { download(archiveToMarkdown(exportItems, selectedCollection), `coeus-${selectedCollection?.id ?? "archive"}.md`, "text/markdown;charset=utf-8"); setShareNotice("Markdown exported for Obsidian or Notion"); };
  const exportCsv = () => { if (data) { download(archiveToCsv(exportItems, data.collections), `coeus-${selectedCollection?.id ?? "archive"}.csv`, "text/csv;charset=utf-8"); setShareNotice("CSV exported for Notion"); } };
  const exportArchiveJson = async () => { try { const response = await requestJson("/api/archive/export"); download(await response.text(), "coeus-archive.json", "application/json;charset=utf-8"); setShareNotice("Lossless archive export downloaded"); } catch (error) { setShareNotice(error instanceof Error ? error.message : "Archive export failed"); } };
  const signOut = async () => { try { await auth.signOut(); setShareNotice("Signed out. This device's labeled local archive remains here."); } catch (error) { setShareNotice(error instanceof Error ? error.message : "Sign out failed"); } };
  const deleteAccount = async () => {
    if (window.prompt("Type DELETE to permanently delete your cloud archive and account. This does not erase the labeled local copy on this device.") !== "DELETE") return;
    setAccountBusy(true);
    try { await requestJson("/api/account", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ confirmation: "DELETE" }) }); setShareNotice("Cloud account and private snapshots deleted. The local device copy was kept."); }
    catch (error) { setShareNotice(error instanceof Error ? error.message : "Account deletion failed"); } finally { setAccountBusy(false); }
  };

  if (!data) return <p className="boot">Opening your archive…</p>;
  return <div className="archive-page"><section className="archive-overview" aria-labelledby="archive-title"><div className="archive-overview-copy"><p className="archive-eyebrow">{selectedCollection ? `${selectedCollection.kind} collection · ${selectedCollection.visibility}` : "Personal library"}</p><h1 id="archive-title">{selectedCollection?.name ?? "Everything worth returning to."}</h1>{selectedCollection?.description ? <p>{selectedCollection.description}</p> : null}</div></section>
      <div className="archive-workspace"><ArchiveSidebar data={data} collectionId={collectionId} setCollectionId={setCollectionId} selectedCollection={selectedCollection} newCollection={newCollection} setNewCollection={setNewCollection} newCollectionVisibility={newCollectionVisibility} setNewCollectionVisibility={setNewCollectionVisibility} composerOpen={composerOpen} setComposerOpen={setComposerOpen} createCollection={createCollection} exportMarkdown={exportMarkdown} exportCsv={exportCsv} exportArchiveJson={exportArchiveJson} publication={currentPublication} publishBusy={publishBusy} publishCollection={(visibility, note, attribution) => void publishSelected(visibility, note, attribution)} unpublishCollection={() => void unpublishCollection(selectedCollection!.id)} onOpenMobilePublish={() => setMobilePublishOpen(true)} onPasteLinks={canPaste ? () => setPasteOpen(true) : undefined} onOpenImport={() => setImportOpen(true)} sync={sync} retrySync={retrySync} revisions={recovery.revisions} contentSnapshots={recovery.contentSnapshots} recoveryBusy={recovery.recoveryBusy} refreshRecovery={recovery.refreshRecovery} restoreRevision={recovery.restoreRevision} auth={auth} accountBusy={accountBusy} signOut={signOut} deleteAccount={deleteAccount} onNotice={setShareNotice} />
        <ArchiveList data={data} query={filters.query} setQuery={filters.setQuery} filter={filters.filter} setFilter={filters.setFilter} sort={filters.sort} setSort={filters.setSort} counts={filters.counts} visible={filters.visible} patchItem={patchItem} recoveryBusy={recovery.recoveryBusy} captureContent={recovery.captureContent} onNotice={setShareNotice} shareNotice={shareNotice} selectMode={selectMode} setSelectMode={setSelectMode} selectedIds={selectedIdsReadonly} onToggleSelected={toggleSelected} onSelectAllVisible={selectAllVisible} bulkTargetCollectionId={bulkTargetCollectionId} setBulkTargetCollectionId={setBulkTargetCollectionId} onBulkAddToCollection={bulkAddToCollection} />
      </div>
      {canPaste && selectedCollection && pasteOpen ? (
        <PasteLinksDialog
          open={pasteOpen}
          onClose={() => setPasteOpen(false)}
          collectionId={selectedCollection.id}
          collectionName={selectedCollection.name}
          data={data}
          onApply={applyArchive}
          onNotice={setShareNotice}
        />
      ) : null}
      {importOpen ? (
        <ImportReadingLifeDialog
          open={importOpen}
          onClose={() => setImportOpen(false)}
          data={data}
          onApply={applyArchive}
          onNotice={setShareNotice}
          onSelectCollection={setCollectionId}
        />
      ) : null}
      {mobilePublishOpen ? (
        <MobilePublishSheet
          open={mobilePublishOpen}
        onClose={() => setMobilePublishOpen(false)}
        data={data}
        collectionId={collectionId}
        setCollectionId={setCollectionId}
        selectedCollection={selectedCollection}
        onCreateCollection={createCollectionByName}
        onOpenPasteLinks={() => { setMobilePublishOpen(false); if (canPaste) setPasteOpen(true); }}
        onOpenSelectItems={() => { setMobilePublishOpen(false); setSelectMode(true); }}
        authSignedIn={auth.status !== "signed-out" && auth.status !== "loading"}
        waitingForSync={sync.status === "syncing" || (sync.status === "synced" && sync.pending > 0)}
        publication={currentPublication}
        busy={publishBusy}
        onPublish={async (visibility, note, attribution) => {
          const id = selectedCollection?.id ?? collectionId;
          if (!selectedCollection || id === "all" || id === "inbox") return null;
          const published = await publishCollection(id, visibility, note, attribution);
          if (published) {
            update((current) => ({
              ...current,
              collections: current.collections.map((collection) =>
                collection.id === id ? { ...collection, visibility } : collection,
              ),
            }));
          }
          return published;
        }}
        signInHref="/signin?next=/archive"
      />
      ) : null}
  </div>;
}

/** Page shell: layout chrome intentionally stays separate from archive workflows. */
export function ArchiveApp() {
  return <AppShell section="archive" footerNote={<><strong>Private by default.</strong> Your archive lives on this device, and syncs when you sign in. Nothing is public until you publish a collection.</>}><ArchiveWorkspace /></AppShell>;
}
