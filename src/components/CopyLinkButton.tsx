"use client";

import { useCallback, useRef, useState } from "react";

function copyViaTransientInput(text: string): boolean {
  const field = document.createElement("textarea");
  field.value = text;
  field.setAttribute("readonly", "");
  field.className = "public-collection-copy-fallback";
  document.body.appendChild(field);
  try {
    field.select();
    field.setSelectionRange(0, text.length);
    return document.execCommand("copy");
  } finally {
    field.remove();
  }
}

/**
 * Copy the collection's canonical URL. Shows a short confirmation and falls back
 * to a transient textarea when the Clipboard API is unavailable.
 */
export function CopyLinkButton({ url, className }: { url: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTimer = useCallback(() => {
    if (timer.current !== null) {
      clearTimeout(timer.current);
      timer.current = null;
    }
  }, []);

  const copy = useCallback(async () => {
    clearTimer();
    let ok = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
        ok = true;
      } else {
        ok = copyViaTransientInput(url);
      }
    } catch {
      ok = copyViaTransientInput(url);
    }
    if (!ok) return;
    setCopied(true);
    timer.current = setTimeout(() => {
      timer.current = null;
      setCopied(false);
    }, 2000);
  }, [clearTimer, url]);

  const label = copied ? "Copied ✓" : "Copy link";

  return (
    <button
      type="button"
      className={className ?? "follow-control follow-control--secondary"}
      onClick={() => void copy()}
      aria-live="polite"
    >
      {label}
    </button>
  );
}