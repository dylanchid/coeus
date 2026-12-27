// Node tooling and dev routes only; no server-only guard because tests import this module.
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import type { Registry } from './types.ts';
import { validateRegistry } from './registry.ts';
export function loadRegistry(): Registry {
  const registry: Registry = JSON.parse(readFileSync('features/registry.json', 'utf8'));
  const errors = validateRegistry(registry);
  if (errors.length) throw new Error(errors.join('\n'));
  return registry;
}
export function gitInfo() {
  const gitSha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const gitDirty = !!execFileSync('git', ['-c','core.fsmonitor=false','status','--porcelain'], { encoding: 'utf8' }).trim();
  return { gitSha, gitDirty };
}
export function changedSince(sha: string): string[] {
  // No shell; a registry SHA cannot inject arguments or execute commands.
  if (!/^[a-f0-9]{7,40}$/i.test(sha)) throw new Error('Invalid git SHA');
  return execFileSync('git', ['diff', '--name-only', sha, '--'], { encoding: 'utf8' }).trim().split('\n').filter(Boolean);
}
