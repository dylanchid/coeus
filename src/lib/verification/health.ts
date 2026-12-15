import type { Diagnostic, DriftInput, RegistryEntry, VerificationEvidence, Viewport } from "./types.ts";

export function owningFilesChanged(owningFiles: readonly string[], changedFiles: readonly string[]): boolean {
  const changed = new Set(changedFiles);
  return owningFiles.some((file) => changed.has(file));
}

/** Missing baselines are unknown, never falsely reported as clean or stale. */
export function deriveDrift(entry: RegistryEntry, code: DriftInput, figmaChangedFiles: readonly string[]) {
  return {
    codeStale: code.baselineSha ? owningFilesChanged(entry.owningFiles, code.changedFiles) : null,
    figmaStale: entry.figma?.lastSyncedSha ? owningFilesChanged(entry.owningFiles, figmaChangedFiles) : null,
  };
}

export type Health = "verified" | "degraded" | "broken" | "untested" | "frozen";
export function deriveHealth(
  entry: Pick<RegistryEntry, "lifecycle" | "scopePolicy">,
  latestResults: readonly VerificationEvidence[],
  codeStale = false,
  requiredViewports: readonly Viewport[] = ["desktop", "mobile"],
): Health {
  if (entry.lifecycle === "frozen" || entry.scopePolicy === "frozen") return "frozen";
  const tested = latestResults.filter((result) => result.status !== "skipped");
  if (!tested.length) return "untested";
  if (tested.some((result) => result.status === "broken" || result.diagnostics.some(
    (event) => event.kind === "pageerror" || event.kind === "http_5xx",
  ))) return "broken";
  if (codeStale || tested.some((result) => result.status === "degraded" || result.diagnostics.length > 0)) return "degraded";
  if (requiredViewports.some((viewport) => !tested.some((result) => result.viewport === viewport || result.viewport === "all"))) return "degraded";
  return "verified";
}

/** Normalize transient IDs and URL query noise without collapsing status codes or selectors. */
export function normalizeMessage(message: string): string {
  return message.replace(/https?:\/\/[^\s"'<>]+/g, (raw) => {
    try { const url = new URL(raw); return `${url.origin}${url.pathname}`; } catch { return raw; }
  }).replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/gi, "<uuid>")
    .replace(/\b\d{4}-\d{2}-\d{2}T[\d:.]+Z\b/g, "<timestamp>")
    .replace(/\s+/g, " ").trim();
}

/** Collision-free structured key; deliberately portable to browser and Node. */
export function diagnosticFingerprint(targetId: string, diagnostic: Diagnostic): string {
  return JSON.stringify([targetId, diagnostic.kind, normalizeMessage(diagnostic.message), diagnostic.selector?.trim() ?? ""]);
}

export function shouldPropose(entry: Pick<RegistryEntry, "lifecycle" | "scopePolicy">): boolean {
  return entry.lifecycle !== "frozen" && entry.scopePolicy !== "frozen";
}
