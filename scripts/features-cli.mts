import { readdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { loadRegistry } from '../src/lib/verification/context.server.ts';
import { SqliteVerificationStore } from '../src/lib/verification/verificationStore.server.ts';
import { dashboardData } from '../src/lib/verification/dashboard.server.ts';
import { createProposalBead } from '../src/lib/verification/proposals.server.ts';
const [command = 'status', ...args] = process.argv.slice(2);
const registry = loadRegistry();
if (command === 'audit-routes') {
  const routes = new Set(registry.screens.flatMap((s) => s.routes));
  const files = readdirSync('src/app', { recursive: true }) as string[];
  const unmapped = files.filter((f) => /(^|\/)page\.[jt]sx?$/.test(f)).map((f) => '/'+dirname(f).split('/').filter((s) => s !== '.' && !s.startsWith('(')).join('/'))
    .filter((route) => !route.startsWith('/dev/') && !routes.has(route));
  console.log(unmapped.length ? `Unmapped routes:\n${unmapped.join('\n')}` : 'All product pages are mapped.');
  if (unmapped.length) process.exitCode = 1;
} else {
  const store = new SqliteVerificationStore();
  try {
    if (command === 'status') {
      const report = dashboardData(store);
      const counts: Record<string,number> = {};
      for (const entry of report.entries) {
        counts[entry.health] = (counts[entry.health] ?? 0)+1;
        console.log(`${entry.health.padEnd(9)} ${entry.id}${entry.codeStale ? ' [code stale]' : ''}${entry.figmaStale ? ' [Figma stale]' : ''}`);
      }
      console.log('Health totals:', JSON.stringify(counts));
    } else if (command === 'proposals' && !args.length) {
      console.log(JSON.stringify(store.proposals('pending'), null, 2));
    } else {
      const action = command === 'proposals' ? args[0]?.replace(/^--/,'') : command;
      const rawId = command === 'proposals' ? args[1] : args[0];
      const id = Number(rawId);
      if (!['approve','dismiss'].includes(action) || !Number.isSafeInteger(id) || id <= 0 || args.length > (command === 'proposals' ? 2 : 1)) throw Error('Usage: status | audit-routes | proposals [--approve ID | --dismiss ID] | approve ID | dismiss ID');
      if (action === 'approve') console.log(JSON.stringify(store.approveWithCreation(id, createProposalBead), null, 2));
      else if (!store.dismissProposal(id)) throw Error('Proposal missing or already resolved');
      else console.log(`Dismissed proposal ${id}`);
    }
  } finally { store.close(); }
}
