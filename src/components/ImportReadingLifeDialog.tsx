"use client";

import { useCallback, useId, useRef, useState } from "react";
import { checkArchiveBudget } from "@/lib/archive/archiveBudget";
import { addLinksToCollection } from "@/lib/archive/archiveDomain";
import { parseObsidianMarkdownFiles } from "@/lib/archive/obsidianImport";
import type { ResolvedPasteLink } from "@/lib/archive/pasteLinks";
import type { ArchiveCollection, ArchiveData } from "@/lib/archive";
import { useModalDialog } from "@/hooks/useModalDialog";

type ImportTab = "obsidian" | "notion";

export function ImportReadingLifeDialog({
  open,
  onClose,
  data,
  onApply,
  onNotice,
  onSelectCollection,
}: {
  open: boolean;
  onClose: () => void;
  data: ArchiveData;
  onApply: (recipe: (current: ArchiveData) => ArchiveData) => Promise<boolean>;
  onNotice: (message: string) => void;
  onSelectCollection?: (collectionId: string) => void;
}) {
  const titleId = useId();
  const dialogRef = useRef<HTMLElement>(null);
  const [tab, setTab] = useState<ImportTab>("obsidian");
  const [targetCollectionId, setTargetCollectionId] = useState<string>("__new__");
  const [newCollectionName, setNewCollectionName] = useState("Imported reading");
  const [notionDatabaseId, setNotionDatabaseId] = useState("");
  const [busy, setBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");

  useModalDialog({ active: open, containerRef: dialogRef, onClose });

  const namedCollections = data.collections.filter((c) => c.id !== "inbox");

  const commitLinks = useCallback(
    async (links: ResolvedPasteLink[], skipped: number, defaultName: string) => {
      if (!links.length) {
        setStatusMessage("No http/https links were found to import.");
        return;
      }
      let createdId: string | null = null;
      let rejected = "";

      const saved = await onApply((current) => {
        let next = current;
        let colId = targetCollectionId;
        if (colId === "__new__") {
          const name = newCollectionName.trim() || defaultName;
          const collection: ArchiveCollection = {
            id: `collection-${Date.now()}`,
            name,
            description: "",
            visibility: "private",
            kind: "personal",
            createdAt: new Date().toISOString(),
          };
          next = { ...next, collections: [...next.collections, collection] };
          colId = collection.id;
          createdId = colId;
        }
        next = addLinksToCollection(next, links, colId);
        const budget = checkArchiveBudget({
          syncVersion: 1,
          revision: 0,
          generatedAt: new Date().toISOString(),
          archive: next,
          entityVersions: {},
        });
        if (budget) {
          rejected = budget.message;
          return current;
        }
        return next;
      });

      if (rejected) {
        setStatusMessage(rejected);
        return;
      }
      if (!saved) {
        setStatusMessage("Could not save imported links locally.");
        return;
      }

      if (createdId) onSelectCollection?.(createdId);
      const summary = `Imported ${links.length} ${links.length === 1 ? "link" : "links"}${skipped ? ` (${skipped} skipped)` : ""}.`;
      onNotice(summary);
      onClose();
    },
    [targetCollectionId, newCollectionName, onApply, onSelectCollection, onNotice, onClose]
  );

  const handleObsidianFiles = useCallback(
    async (fileList: FileList | null) => {
      if (!fileList || !fileList.length) return;
      setBusy(true);
      setStatusMessage("");
      try {
        const files = await Promise.all(
          Array.from(fileList)
            .slice(0, 500)
            .map(async (file) => ({
              name: file.name,
              content: await file.text(),
            }))
        );
        const result = parseObsidianMarkdownFiles(files);
        await commitLinks(result.links, result.skipped, "Obsidian import");
      } catch {
        setStatusMessage("Could not read the selected Markdown files.");
      } finally {
        setBusy(false);
      }
    },
    [commitLinks]
  );

  const handleNotionImport = useCallback(async () => {
    setBusy(true);
    setStatusMessage("");
    try {
      const response = await fetch("/api/archive/import/notion", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          notionDatabaseId.trim() ? { databaseId: notionDatabaseId.trim() } : {}
        ),
      });
      const body = (await response.json().catch(() => null)) as
        | { links?: ResolvedPasteLink[]; skipped?: number; error?: string }
        | null;
      if (!response.ok || !body) {
        setStatusMessage(body?.error ?? `Notion import failed (${response.status}).`);
        return;
      }
      await commitLinks(body.links ?? [], body.skipped ?? 0, "Notion import");
    } catch {
      setStatusMessage("Notion import failed. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }, [notionDatabaseId, commitLinks]);

  if (!open) return null;

  return (
    <div
      className="paste-links-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        ref={dialogRef}
        className="paste-links-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <header className="paste-links-head">
          <h2 id={titleId}>Import reading life</h2>
          <button type="button" onClick={onClose} aria-label="Close import dialog">
            ×
          </button>
        </header>

        <div className="paste-links-tabs" role="tablist" aria-label="Import source">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "obsidian"}
            onClick={() => {
              setTab("obsidian");
              setStatusMessage("");
            }}
          >
            Obsidian folder
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "notion"}
            onClick={() => {
              setTab("notion");
              setStatusMessage("");
            }}
          >
            Notion database
          </button>
        </div>

        <div className="paste-links-target">
          <label>
            <span>Destination collection</span>
            <select
              value={targetCollectionId}
              onChange={(event) => setTargetCollectionId(event.target.value)}
            >
              <option value="__new__">New collection…</option>
              {namedCollections.map((col) => (
                <option key={col.id} value={col.id}>
                  {col.name}
                </option>
              ))}
            </select>
          </label>
          {targetCollectionId === "__new__" ? (
            <label>
              <span>Collection name</span>
              <input
                type="text"
                value={newCollectionName}
                onChange={(event) => setNewCollectionName(event.target.value)}
                placeholder="Imported reading"
              />
            </label>
          ) : null}
        </div>

        {tab === "obsidian" ? (
          <div className="paste-links-body">
            <p className="paste-links-hint">
              Choose an Obsidian vault folder or Markdown files. Notes with a{" "}
              <code>url</code> frontmatter field or an <code>http(s)</code> link will be
              imported.
            </p>
            <label className="import-file-picker">
              <span>Select Markdown files</span>
              <input
                type="file"
                multiple
                accept=".md,.markdown,text/markdown"
                disabled={busy}
                onChange={(event) => void handleObsidianFiles(event.target.files)}
              />
            </label>
          </div>
        ) : (
          <div className="paste-links-body">
            <p className="paste-links-hint">
              Pulls pages with URLs from your connected Notion destination database (up to
              100 pages).
            </p>
            <label>
              <span>Database ID (optional override)</span>
              <input
                type="text"
                value={notionDatabaseId}
                onChange={(event) => setNotionDatabaseId(event.target.value)}
                placeholder="Uses connected Notion database by default"
                disabled={busy}
              />
            </label>
            <div className="paste-links-actions">
              <button type="button" disabled={busy} onClick={() => void handleNotionImport()}>
                {busy ? "Importing…" : "Import from Notion"}
              </button>
            </div>
          </div>
        )}

        {statusMessage ? (
          <p className="paste-links-error" role="status">
            {statusMessage}
          </p>
        ) : null}
      </section>
    </div>
  );
}
