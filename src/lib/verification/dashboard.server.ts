// Dev tooling only; tests may import without server-only.
import { loadRegistry, changedSince } from './context.server.ts';
import { SqliteVerificationStore } from './verificationStore.server.ts';
import { deriveDrift, deriveHealth } from './health.ts';
import { registryEntries } from './proposals.server.ts';
export function dashboardData(store: SqliteVerificationStore) {
  const registry = loadRegistry(); const runs = store.runs(100).filter((r) => r.finishedAt);
  const results = runs.flatMap((run) => store.results(run.id));
  const telemetry = runs.flatMap((run) => store.telemetry(run.id));
  const diffs = new Map<string,string[]>();
  function changed(sha: string) { if (!diffs.has(sha)) diffs.set(sha, changedSince(sha)); return diffs.get(sha)!; }
  const entries = registryEntries(registry).map((entry) => {
    const children = registry.screens.find((s) => s.id === entry.id)?.states.map((s) => s.id)
      ?? registry.workflows.find((w) => w.id === entry.id)?.steps.map((s) => s.id) ?? [];
    const history = results.filter((r) => r.targetId === entry.id || children.includes(r.targetId));
    const latest = ['desktop','mobile','all'].flatMap((viewport) => {
      if (!children.length) return history.find((r) => r.viewport === viewport) ?? [];
      const childResults = children.flatMap((id) => history.find((r) => r.targetId === id && r.viewport === viewport) ?? []);
      if (!childResults.length) return [];
      const status = childResults.some((r) => r.status === 'broken') ? 'broken' : childResults.every((r) => r.status === 'skipped') ? 'skipped'
        : childResults.length < children.length || childResults.some((r) => r.status !== 'verified') ? 'degraded' : 'verified';
      return { ...childResults[0], targetId: entry.id, status, assertionSummary: childResults.map((r) => `${r.targetId}: ${r.status}`).join('\n') } as typeof childResults[number];
    });
    const evidence = latest.map((r) => ({ ...r, diagnostics: telemetry.filter((e) => e.runId === r.runId && (e.targetId === entry.id || children.includes(e.targetId)) && e.viewport === r.viewport) }));
    const baseline = runs.find((r) => r.id === history[0]?.runId)?.gitSha;
    let drift: { codeStale: boolean|null; figmaStale: boolean|null } = { codeStale: null, figmaStale: null };
    try { drift = deriveDrift(entry, { baselineSha: baseline, changedFiles: baseline ? changed(baseline) : [] }, entry.figma?.lastSyncedSha ? changed(entry.figma.lastSyncedSha) : []); } catch { /* Baseline unavailable locally. */ }
    return { ...entry, ...drift, health: deriveHealth(entry,evidence,!!drift.codeStale), latest, history: history.slice(0,20), events: evidence.flatMap((r) => r.diagnostics) };
  });
  return { registry, runs, entries, proposals: store.proposals() };
}
export type DashboardData = ReturnType<typeof dashboardData>;
