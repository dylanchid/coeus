import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleDevFeatures } from './devRoutes.server.ts';
test('all dev actions are hidden in production without creating a database', async () => {
  const before = process.env.NODE_ENV;
  const dir = mkdtempSync(join(tmpdir(),'verification-production-')); const cwd = process.cwd();
  try {
    process.env.NODE_ENV = 'production'; process.chdir(dir);
    for (const action of [['data'],['snapshot'],['crawl'],['proposals','1','approve']]) {
      const response = await handleDevFeatures(new Request('http://localhost/api/dev/features/'+action.join('/')),action);
      assert.equal(response.status,404);
    }
    assert.equal(existsSync('.verification'),false);
  } finally { process.chdir(cwd); if (before === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = before; rmSync(dir,{ recursive:true,force:true }); }
});
test('snapshot endpoint rejects traversal and symlink escapes', async () => {
  const before = process.env.NODE_ENV; const vercel = process.env.VERCEL_ENV;
  const dir = mkdtempSync(join(tmpdir(),'verification-snapshot-')); const cwd = process.cwd();
  try {
    process.env.NODE_ENV = 'development'; delete process.env.VERCEL_ENV; process.chdir(dir);
    mkdirSync('.verification/snapshots',{ recursive:true }); writeFileSync('.verification/snapshots/capture.png',Buffer.from([137,80,78,71]));
    writeFileSync('secret.png','secret'); symlinkSync(join(dir,'secret.png'),'.verification/snapshots/link.png');
    const response = await handleDevFeatures(new Request('http://localhost/api/dev/features/snapshot?path=capture.png'),['snapshot']);
    assert.equal(response.status,200); assert.equal(response.headers.get('content-type'),'image/png');
    for (const path of ['../../secret.png','link.png','/etc/passwd','missing.png']) {
      const denied = await handleDevFeatures(new Request('http://localhost/api/dev/features/snapshot?path='+encodeURIComponent(path)),['snapshot']);
      assert.equal(denied.status,404);
    }
  } finally { process.chdir(cwd); if (before === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV=before; if (vercel === undefined) delete process.env.VERCEL_ENV; else process.env.VERCEL_ENV=vercel; rmSync(dir,{ recursive:true,force:true }); }
});
test('batch dismiss and crawl log endpoints validate inputs and enforce same-origin', async () => {
  const before = process.env.NODE_ENV; const vercel = process.env.VERCEL_ENV;
  const dir = mkdtempSync(join(tmpdir(), 'verification-batch-')); const cwd = process.cwd();
  try {
    process.env.NODE_ENV = 'development'; delete process.env.VERCEL_ENV; process.chdir(dir);
    const { SqliteVerificationStore } = await import('./verificationStore.server.ts');
    const store = new SqliteVerificationStore();
    const p1 = store.stageProposal({ targetId: 's1', fingerprint: 'fp-1', proposedTitle: 'A', proposedType: 'bug', proposedPriority: 2, diagnosticsMd: 'x' });
    const p2 = store.stageProposal({ targetId: 's2', fingerprint: 'fp-2', proposedTitle: 'B', proposedType: 'bug', proposedPriority: 2, diagnosticsMd: 'y' });
    store.close();
    const crossOrigin = await handleDevFeatures(new Request('http://localhost/api/dev/features/proposals/dismiss-batch', {
      method: 'POST', headers: { origin: 'https://evil.example', 'content-type': 'application/json' }, body: JSON.stringify({ ids: [p1.id] }),
    }), ['proposals', 'dismiss-batch']);
    assert.equal(crossOrigin.status, 403);
    const ok = await handleDevFeatures(new Request('http://localhost/api/dev/features/proposals/dismiss-batch', {
      method: 'POST', headers: { origin: 'http://localhost', 'content-type': 'application/json' }, body: JSON.stringify({ ids: [p1.id, p2.id] }),
    }), ['proposals', 'dismiss-batch']);
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { dismissed: 2 });
    const logRes = await handleDevFeatures(new Request('http://localhost/api/dev/features/crawl/log'), ['crawl', 'log']);
    assert.equal(logRes.status, 200);
    assert.deepEqual(await logRes.json(), { crawling: false, lines: [] });
  } finally { process.chdir(cwd); if (before === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = before; if (vercel === undefined) delete process.env.VERCEL_ENV; else process.env.VERCEL_ENV = vercel; rmSync(dir, { recursive: true, force: true }); }
});
