import test from 'node:test';
import assert from 'node:assert/strict';
import { SqliteVerificationStore } from './verificationStore.server.ts';
import { handleVerificationRuns, handleVerificationRun, handleVerificationProposals, handleVerificationDismiss } from './verificationApi.ts';
const origin = 'http://localhost:3000';
const request = (path = '/', init) => new Request(origin + path, init);
function fixture(t) {
  const store = new SqliteVerificationStore(':memory:');
  t.after(() => store.close());
  const deps = { environment: { nodeEnv: 'development' }, store: () => store };
  return { store, deps };
}
test('production guard rejects all handlers before opening storage', () => {
  for (const environment of [{ nodeEnv: 'production' }, { nodeEnv: 'development', vercelEnv: 'production' }]) {
    const deps = { environment, store: () => { throw Error('must not open'); } };
    for (const response of [handleVerificationRuns(request(), deps), handleVerificationRun('bad', deps), handleVerificationProposals(request(), deps), handleVerificationDismiss(request(), 1, deps)]) {
      assert.equal(response.status, 404);
      assert.match(response.headers.get('cache-control'), /no-store/);
    }
  }
});
test('reads stored history, evidence and proposal filters', async (t) => {
  const { store, deps } = fixture(t);
  const id = store.startRun({ source: 'smoke', gitSha: 'abc', gitDirty: false, viewports: ['all'] });
  const runs = handleVerificationRuns(request('/?limit=1'), deps);
  assert.equal((await runs.json()).runs[0].id, id);
  assert.equal(handleVerificationRun(id, deps).status, 200);
  assert.equal(handleVerificationRun('00000000-0000-0000-0000-000000000000', deps).status, 404);
  assert.equal(handleVerificationRun('invalid', deps).status, 400);
  assert.equal(handleVerificationRuns(request('/?limit=NaN'), deps).status, 400);
  assert.equal(handleVerificationProposals(request('/?status=bogus'), deps).status, 400);
  assert.deepEqual(await handleVerificationProposals(request('/?status=pending'), deps).json(), { proposals: [] });
});
test('dismissal requires same-origin POST and only resolves pending proposals', async (t) => {
  const { store, deps } = fixture(t);
  const proposal = store.stageProposal({ targetId: 'screen.reader', fingerprint: 'x', proposedTitle: 'Fix error', proposedType: 'bug', proposedPriority: 2, diagnosticsMd: 'details' });
  const post = request('/', { method: 'POST', headers: { origin } });
  assert.equal(handleVerificationDismiss(request(), proposal.id, deps).status, 405);
  assert.equal(handleVerificationDismiss(request('/', { method: 'POST' }), proposal.id, deps).status, 403);
  assert.equal(handleVerificationDismiss(request('/', { method: 'POST', headers: { origin: 'https://other.test' } }), proposal.id, deps).status, 403);
  assert.equal(handleVerificationDismiss(post, -1, deps).status, 400);
  assert.equal(handleVerificationDismiss(post, 999, deps).status, 404);
  assert.equal((await handleVerificationDismiss(post, proposal.id, deps).json()).proposal.status, 'dismissed');
  assert.equal(handleVerificationDismiss(post, proposal.id, deps).status, 409);
});
test('storage failures return generic errors', async () => {
  const deps = { environment: {}, store: () => { throw Error('/private/secret/path'); } };
  const response = handleVerificationRuns(request(), deps);
  assert.equal(response.status, 503);
  assert.doesNotMatch(await response.text(), /secret/);
});
