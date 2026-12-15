import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteVerificationStore } from './verificationStore.server.ts';
const input = { source: 'crawler', gitSha: 'abc', gitDirty: true, viewports: ['desktop', 'mobile'] };
const result = { targetType: 'feature', targetId: 'feature.reader.save', viewport: 'desktop', status: 'verified', durationMs: 12, assertionSummary: 'Saved item appears', snapshotPath: 'screens/reader/saved-desktop.png' };
const diagnostic = { targetId: result.targetId, viewport: 'desktop', route: '/', kind: 'pageerror', message: 'Unhandled failure', stack: 'test stack', url: 'http://localhost:3100/', statusCode: 500 };
const proposal = { targetId: result.targetId, fingerprint: 'stable', proposedTitle: 'Fix reader error', proposedType: 'bug', proposedPriority: 2, diagnosticsMd: 'Evidence from desktop' };
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'coeus-verification-'));
  const filename = join(dir, 'nested', 'history.sqlite');
  const store = new SqliteVerificationStore(filename);
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  return { store, filename };
}
test('persists run metadata, result artifacts, telemetry and summary across connections', (t) => {
  const { store, filename } = fixture(t);
  const id = store.startRun(input);
  store.recordResult(id, result);
  const fingerprint = store.recordTelemetry(id, diagnostic);
  store.finishRun(id);
  const reader = new SqliteVerificationStore(filename);
  try {
    assert.deepEqual(reader.run(id), store.run(id));
    assert.equal(reader.run(id).gitDirty, true);
    assert.ok(reader.run(id).finishedAt);
    assert.deepEqual(reader.run(id).summary, { verified: 1 });
    assert.equal(reader.results(id)[0].snapshotPath, result.snapshotPath);
    assert.equal(reader.telemetry(id)[0].stack, diagnostic.stack);
    assert.equal(reader.telemetry(id)[0].fingerprint, fingerprint);
  } finally { reader.close(); }
});
test('results upsert per target and viewport without losing other viewport evidence', (t) => {
  const { store } = fixture(t); const id = store.startRun(input);
  store.recordResult(id, result);
  store.recordResult(id, { ...result, status: 'broken' });
  store.recordResult(id, { ...result, viewport: 'mobile' });
  assert.deepEqual(store.results(id).map((r) => r.status), ['broken', 'verified']);
  store.finishRun(id);
  assert.deepEqual(store.run(id).summary, { broken: 1, verified: 1 });
  assert.throws(() => store.recordResult(id, result), /already finished/);
  assert.throws(() => store.recordTelemetry(id, diagnostic), /already finished/);
  assert.throws(() => store.finishRun(id), /already finished/);
});
test('invalid writes roll back and unknown run IDs cannot create orphan evidence', (t) => {
  const { store } = fixture(t); const id = store.startRun(input);
  assert.throws(() => store.recordResult('missing', result));
  assert.throws(() => store.recordResult(id, { ...result, durationMs: -1 }));
  assert.throws(() => store.recordTelemetry(id, { ...diagnostic, kind: 'invalid' }));
  assert.deepEqual(store.results(id), []);
  assert.deepEqual(store.telemetry(id), []);
  store.recordResult(id, result);
  assert.equal(store.results(id).length, 1);
});
test('proposals deduplicate across writers and retain dismissal or approval on recurrence', (t) => {
  const { store, filename } = fixture(t);
  const second = new SqliteVerificationStore(filename);
  try {
    const first = store.stageProposal(proposal);
    assert.equal(second.stageProposal(proposal).id, first.id);
    assert.equal(store.proposal(first.id).occurrences, 2);
    assert.equal(store.dismissProposal(first.id), true);
    assert.equal(store.dismissProposal(first.id), false);
    assert.equal(second.stageProposal(proposal).status, 'dismissed');
    assert.equal(store.proposals('pending').length, 0);
    const next = store.stageProposal({ ...proposal, fingerprint: 'other' });
    assert.throws(() => store.approveProposal(next.id, 'bad id'));
    assert.equal(store.approveProposal(next.id, 'bareaga_web-abc.1'), true);
    assert.equal(store.approveProposal(next.id, 'bareaga_web-abc.2'), false);
    assert.equal(second.stageProposal({ ...proposal, fingerprint: 'other' }).createdBeadId, 'bareaga_web-abc.1');
    assert.equal(store.proposal(999), null);
  } finally { second.close(); }
});
test('bounded reads and missing run lookups are predictable', (t) => {
  const { store } = fixture(t);
  store.startRun(input); store.startRun(input);
  assert.equal(store.runs(1).length, 1);
  assert.equal(store.runs(NaN).length, 2);
  assert.equal(store.run('missing'), null);
});
test('explicit approval creates once and leaves pending proposals intact on command failure', (t) => {
  const { store } = fixture(t);
  const staged = store.stageProposal(proposal);
  assert.throws(() => store.approveWithCreation(staged.id, () => { throw Error('bd unavailable'); }), /bd unavailable/);
  assert.equal(store.proposal(staged.id).status, 'pending');
  let calls = 0;
  assert.equal(store.approveWithCreation(staged.id, () => { calls++; return 'bareaga_web-test'; }).createdBeadId, 'bareaga_web-test');
  assert.throws(() => store.approveWithCreation(staged.id, () => { calls++; return 'bareaga_web-test'; }));
  assert.equal(calls, 1);
});
test('dismissProposals batch-dismisses pending proposals transactionally', (t) => {
  const { store } = fixture(t);
  const a = store.stageProposal({ ...proposal, fingerprint: 'batch-a' });
  const b = store.stageProposal({ ...proposal, fingerprint: 'batch-b' });
  const c = store.stageProposal({ ...proposal, fingerprint: 'batch-c' });
  store.approveProposal(c.id, 'bareaga_web-xyz');
  assert.equal(store.dismissProposals([a.id, b.id, b.id, c.id, -1]), 2);
  assert.equal(store.proposal(a.id).status, 'dismissed');
  assert.equal(store.proposal(b.id).status, 'dismissed');
  assert.equal(store.proposal(c.id).status, 'approved');
});
