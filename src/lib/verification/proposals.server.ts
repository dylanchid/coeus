// Imported by Node tooling and tests, so intentionally no server-only guard.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { diagnosticFingerprint, shouldPropose } from './health.ts';
import type { Registry, RegistryEntry } from './types.ts';
import type { Proposal } from './storeTypes.ts';
import type { SqliteVerificationStore } from './verificationStore.server.ts';
export function registryEntries(registry: Registry): RegistryEntry[] {
  return [...registry.screens, ...registry.screens.flatMap((s) => s.states), ...registry.workflows,
    ...registry.workflows.flatMap((w) => w.steps), ...registry.features, ...registry.primitives];
}
export function stageRunProposals(store: SqliteVerificationStore, registry: Registry, runId: string): void {
  const entries = registryEntries(registry); const run = store.run(runId);
  if (!run) throw Error('Run not found');
  const events = store.telemetry(runId);
  for (const result of store.results(runId)) {
    const entry = entries.find((e) => e.id === result.targetId);
    if (!entry || !shouldPropose(entry) || result.status === 'skipped') continue;
    const diagnostics = events.filter((e) => e.targetId === result.targetId && e.viewport === result.viewport);
    if (result.status === 'broken' && !diagnostics.length) diagnostics.push({ id: 0, runId, targetId: result.targetId, viewport: result.viewport,
      kind: 'pageerror', message: result.assertionSummary, fingerprint: diagnosticFingerprint(result.targetId, { kind: 'pageerror', message: result.assertionSummary }) });
    const seen = new Set<string>();
    for (const event of diagnostics) {
      if (seen.has(event.fingerprint)) continue; seen.add(event.fingerprint);
      store.stageProposal({ targetId: entry.id, fingerprint: event.fingerprint, proposedTitle: `${entry.title}: ${event.kind}`,
        proposedType: 'bug', proposedPriority: result.status === 'broken' ? 1 : 2,
        diagnosticsMd: [`Target: ${entry.id}`, `Route: ${event.route ?? '(workflow)'}`, `Viewport: ${event.viewport}`, `Run: ${runId}`, `Commit: ${run.gitSha} (dirty: ${run.gitDirty})`,
          `Owning files: ${entry.owningFiles.join(', ')}`, entry.figma?.url ? `Figma: ${entry.figma.url}` : '', `Diagnostic: ${event.kind}`, event.message,
          event.selector ? `Selector: ${event.selector}` : '', event.url ?? '', event.stack ?? ''].filter(Boolean).join('\n\n') });
    }
  }
}
/** Only called by explicit approve actions. argv and stdin avoid shell interpretation. */
export function createProposalBead(proposal: Proposal): string {
  const ref = 'verification-'+createHash('sha256').update(proposal.fingerprint).digest('hex');
  // Stable external reference allows recovering a bead created before a local DB write failed.
  const existing = JSON.parse(execFileSync('bd', ['list','--all','--external-ref',ref,'--json'], { encoding: 'utf8' })) as { id: string }[];
  if (existing.length) return existing[0].id;
  const created = JSON.parse(execFileSync('bd', ['create','--title',proposal.proposedTitle,'--type',proposal.proposedType,
    '--priority',String(proposal.proposedPriority),'--external-ref',ref,'--body-file','-','--json'], { input: proposal.diagnosticsMd, encoding: 'utf8' })) as { id: string };
  return created.id;
}
