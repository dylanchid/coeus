import test from 'node:test';
import assert from 'node:assert/strict';
import { deriveHealth, deriveDrift, diagnosticFingerprint, shouldPropose } from './health.ts';
const entry = { lifecycle: 'live', scopePolicy: 'keep', owningFiles: ['src/reader.ts'] };
const result = (viewport, status = 'verified', diagnostics = []) => ({ viewport, status, diagnostics });
test('health requires both viewports and preserves severity', () => {
  assert.equal(deriveHealth(entry, []), 'untested');
  assert.equal(deriveHealth(entry, [result('all', 'skipped')]), 'untested');
  assert.equal(deriveHealth(entry, [result('desktop')]), 'degraded');
  assert.equal(deriveHealth(entry, [result('desktop'), result('mobile')]), 'verified');
  assert.equal(deriveHealth(entry, [result('all')], true), 'degraded');
  for (const kind of ['pageerror', 'http_5xx']) {
    assert.equal(deriveHealth(entry, [result('all', 'verified', [{ kind, message: 'failure' }])]), 'broken');
  }
  for (const kind of ['console_error', 'http_4xx', 'layout_overflow', 'a11y_target_size']) {
    assert.equal(deriveHealth(entry, [result('all', 'verified', [{ kind, message: 'warning' }])]), 'degraded');
  }
  assert.equal(deriveHealth(entry, [result('desktop', 'broken'), result('mobile')], true), 'broken');
});
test('frozen scope suppresses health and proposals independently of lifecycle', () => {
  for (const frozen of [{ ...entry, lifecycle: 'frozen' }, { ...entry, scopePolicy: 'frozen' }]) {
    assert.equal(deriveHealth(frozen, [result('all', 'broken')]), 'frozen');
    assert.equal(shouldPropose(frozen), false);
  }
  assert.equal(shouldPropose(entry), true);
});
test('code and Figma drift use independent baselines and exact owning paths', () => {
  assert.deepEqual(deriveDrift(entry, { changedFiles: [] }, []), { codeStale: null, figmaStale: null });
  assert.deepEqual(deriveDrift({ ...entry, figma: { lastSyncedSha: 'design' } },
    { baselineSha: 'tested', changedFiles: ['src/reader.ts'] }, ['src/reader.tsx']), { codeStale: true, figmaStale: false });
});
test('fingerprints deduplicate transient data while distinguishing target, kind and selector', () => {
  const diagnostic = { kind: 'http_5xx', message: 'Failed https://example.com/feed?nonce=123', selector: '#retry' };
  const fingerprint = diagnosticFingerprint('feature.reader', diagnostic);
  assert.equal(fingerprint, diagnosticFingerprint('feature.reader', { ...diagnostic, message: 'Failed https://example.com/feed?nonce=456' }));
  for (const variant of [{ ...diagnostic, kind: 'http_4xx' }, { ...diagnostic, selector: '#save' }, { ...diagnostic, message: 'Failed https://example.com/other' }]) {
    assert.notEqual(fingerprint, diagnosticFingerprint('feature.reader', variant));
  }
  assert.notEqual(fingerprint, diagnosticFingerprint('feature.sources', diagnostic));
});
