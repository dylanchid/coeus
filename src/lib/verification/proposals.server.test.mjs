import test from 'node:test';
import assert from 'node:assert/strict';
import { SqliteVerificationStore } from './verificationStore.server.ts';
import { stageRunProposals } from './proposals.server.ts';
test('staging deduplicates diagnostics within a run and suppresses frozen targets', () => {
  const store = new SqliteVerificationStore(':memory:');
  try {
    const run = store.startRun({ source: 'crawler', gitSha: 'abc', gitDirty: false, viewports: ['desktop'] });
    const feature = { id: 'feature.reader', title: 'Reader', lifecycle: 'live', scopePolicy: 'keep', owningFiles: ['src/app/page.tsx'], beadsIds: [] };
    const registry = { version: 1, screens: [], workflows: [], features: [feature, { ...feature, id: 'feature.frozen', scopePolicy: 'frozen' }], primitives: [] };
    for (const targetId of ['feature.reader','feature.frozen']) {
      store.recordResult(run, { targetId, targetType: 'feature', viewport: 'desktop', status: 'broken', durationMs: 1, assertionSummary: 'failure' });
      for (let i=0;i<2;i++) store.recordTelemetry(run, { targetId, viewport: 'desktop', kind: 'pageerror', message: 'failure', route: '/' });
    }
    stageRunProposals(store,registry,run);
    assert.equal(store.proposals().length,1);
    assert.equal(store.proposals()[0].occurrences,1);
    assert.match(store.proposals()[0].diagnosticsMd,/src\/app\/page.tsx/);
  } finally { store.close(); }
});
