"use client";

import { useEffect, useRef, useState } from "react";
import { exportSourcesOpml, importSourcesOpml, MAX_OPML_BYTES } from "@/lib/feeds/opml";
import type { UserPrefs } from "@/lib/types";

export function OpmlControls({ prefs, onChange, disabled = false }: {
  prefs: UserPrefs;
  disabled?: boolean;
  onChange: (patch: Partial<UserPrefs>) => void;
}) {
  const latestPrefs = useRef(prefs);
  useEffect(() => {
    latestPrefs.current = prefs;
  }, [prefs]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null);

  const importFile = async (file: File) => {
    setBusy(true);
    setNotice(null);
    try {
      if (file.size > MAX_OPML_BYTES) throw new Error("Choose an OPML file under 1 MB.");
      const result = importSourcesOpml(await file.text(), latestPrefs.current, window.location.origin);
      onChange({
        customSources: result.prefs.customSources,
        sourceOrder: result.prefs.sourceOrder,
        hiddenSources: result.prefs.hiddenSources,
      });
      setNotice({
        text: `Imported ${result.addedBuiltIn + result.addedCustom + result.enabledCustom} feeds (${result.addedBuiltIn} from the directory, ${result.addedCustom} new custom, ${result.enabledCustom} existing custom). ${result.alreadyPresent} already in your Reader${result.skipped ? ` · ${result.skipped} skipped` : ""}.`,
        error: false,
      });
    } catch (error) {
      setNotice({ text: error instanceof Error ? error.message : "Could not read that OPML file.", error: true });
    } finally {
      setBusy(false);
    }
  };

  const exportFile = () => {
    const url = URL.createObjectURL(new Blob([exportSourcesOpml(prefs, window.location.origin)], { type: "text/xml;charset=utf-8" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "coeus-sources.opml";
    anchor.click();
    URL.revokeObjectURL(url);
    setNotice({ text: "Exported your Reader sources.", error: false });
  };

  return <section className="opml-controls" aria-label="Move your sources">
    <div><strong>Move your RSS sources</strong></div>
    <label className="opml-import">Import OPML
      <input type="file" accept=".opml,.xml,text/xml,application/xml" disabled={busy || disabled}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          if (file) void importFile(file);
          event.currentTarget.value = "";
        }} />
    </label>
    <button type="button" onClick={exportFile} disabled={busy || disabled}>Export OPML</button>
    {notice ? <p role={notice.error ? "alert" : "status"}>{notice.text}</p> : null}
  </section>;
}
