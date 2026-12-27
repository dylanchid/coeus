// Next route wrapper delegates IO here; tests can import in Node.
import { readFile, realpath, open, mkdir, writeFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { spawn } from 'node:child_process';
import { SqliteVerificationStore } from './verificationStore.server.ts';
import { verificationEnabled, handleVerificationRuns, handleVerificationRun, handleVerificationProposals, handleVerificationDismiss } from './verificationApi.ts';
import { createProposalBead } from './proposals.server.ts';
import { dashboardData } from './dashboard.server.ts';
let crawling = false;
export async function handleDevFeatures(request: Request, action: string[]): Promise<Response> {
  const environment = { nodeEnv: process.env.NODE_ENV, vercelEnv: process.env.VERCEL_ENV };
  const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });
  if (!verificationEnabled(environment)) return json({ error: 'Not found' },404);
  if (request.method !== 'GET' && (request.method !== 'POST' || request.headers.get('origin') !== new URL(request.url).origin)) return json({ error: 'Same-origin POST required' },403);
  if (action[0] === 'snapshot' && request.method === 'GET') {
    try {
      const root = await realpath('.verification/snapshots');
      const path = new URL(request.url).searchParams.get('path') ?? '';
      if (!path.endsWith('.png') || path.includes('\0')) return json({ error: 'Not found' },404);
      const file = await realpath(resolve(root,path));
      if (!file.startsWith(root+sep)) return json({ error: 'Not found' },404);
      return new Response(await readFile(file), { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' } });
    } catch { return json({ error: 'Not found' },404); }
  }
  if (action[0] === 'crawl' && action[1] === 'log' && request.method === 'GET') {
    try {
      const text = await readFile('.verification/artifacts/crawl.log', 'utf8');
      const lines = text.split('\n').filter(Boolean).slice(-80);
      return json({ crawling, lines });
    } catch {
      return json({ crawling, lines: [] });
    }
  }
  if (action[0] === 'crawl' && !action[1] && request.method === 'POST') {
    if (crawling) return json({ error: 'Crawl already running' },409);
    const crawlArgs = ['--import','tsx','scripts/features-crawl.mts'];
    try {
      const raw = await request.text();
      if (raw.trim()) {
        const body = JSON.parse(raw) as { only?: unknown; viewport?: unknown };
        if (body.only !== undefined) {
          if (body.only !== 'workflows' && body.only !== 'screens') return json({ error: 'Invalid crawl scope' }, 400);
          crawlArgs.push(`--only=${body.only}`);
        }
        if (body.viewport !== undefined) {
          if (body.viewport !== 'all' && body.viewport !== 'desktop' && body.viewport !== 'mobile') return json({ error: 'Invalid viewport' }, 400);
          crawlArgs.push(`--viewport=${body.viewport}`);
        }
      }
    } catch {
      return json({ error: 'Invalid crawl options' }, 400);
    }
    crawling = true;
    try {
      await mkdir('.verification/artifacts', { recursive: true });
      await writeFile('.verification/artifacts/crawl.log', '');
      const log = await open('.verification/artifacts/crawl.log','a');
      try {
        const child = spawn(process.execPath, crawlArgs, { cwd: process.cwd(), stdio: ['ignore',log.fd,log.fd], env: { ...process.env, FEATURES_BASE_URL: new URL(request.url).origin } });
        child.on('exit',() => { crawling = false; }); child.on('error',() => { crawling = false; });
      } finally { await log.close(); }
      return json({ started: true },202);
    } catch { crawling = false; return json({ error: 'Could not start crawler' },503); }
  }
  const store = new SqliteVerificationStore(); const deps = { environment, store: () => store };
  try {
    if (request.method === 'GET') {
      if (action[0] === 'data') return json({ ...dashboardData(store), crawling });
      if (action[0] === 'runs') return action[1] ? handleVerificationRun(action[1], deps) : handleVerificationRuns(request,deps);
      if (action[0] === 'proposals') return handleVerificationProposals(request,deps);
    } else if (action[0] === 'proposals' && action[1] === 'dismiss-batch' && action.length === 2) {
      let body: { ids?: unknown };
      try { body = (await request.json()) as { ids?: unknown }; }
      catch { return json({ error: 'Invalid JSON body' }, 400); }
      if (!Array.isArray(body.ids) || body.ids.length === 0 || body.ids.length > 2000 || body.ids.some((id) => !Number.isSafeInteger(id) || Number(id) <= 0)) {
        return json({ error: 'ids must be a non-empty array of positive integers (max 2000)' }, 400);
      }
      return json({ dismissed: store.dismissProposals(body.ids as number[]) });
    } else if (action[0] === 'proposals' && action.length === 3) {
      const id = Number(action[1]);
      if (!Number.isSafeInteger(id) || id <= 0) return json({ error: 'Invalid proposal id' },400);
      if (action[2] === 'dismiss') return handleVerificationDismiss(request,id,deps);
      if (action[2] === 'approve') {
        if (store.proposal(id)?.status !== 'pending') return json({ error: 'Proposal missing or already resolved' },409);
        return json({ proposal: store.approveWithCreation(id,createProposalBead) });
      }
    }
    return json({ error: 'Not found' },404);
  } catch { return json({ error: 'Verification action failed' },503); }
  finally { store.close(); }
}
