import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { validateRegistry } from './registry.ts';
const root = new URL('../../../', import.meta.url);
const registry = JSON.parse(fs.readFileSync(new URL('features/registry.json', root), 'utf8'));
test('seed registry has valid references and existing owning files and test references', () => {
  assert.deepEqual(validateRegistry(registry), []);
  const entries = [...registry.screens, ...registry.features, ...registry.primitives];
  for (const entry of entries) {
    for (const file of [...entry.owningFiles, ...(entry.e2eSpecs ?? []), ...(entry.unitTests ?? [])]) {
      assert.ok(fs.existsSync(new URL(file, root)), `${entry.id}: ${file}`);
    }
  }
  assert.ok(registry.features.length >= 35);
});
test('every product page is inventoried, including frozen and redirect routes', () => {
  const routes = new Set(registry.screens.flatMap((s) => s.routes));
  const app = new URL('src/app/', root);
  for (const file of fs.readdirSync(app, { recursive: true })) {
    if (path.basename(file) !== 'page.tsx') continue;
    const route = '/' + path.dirname(file).split(path.sep).filter((s) => s !== '.' && !s.startsWith('(')).join('/');
    if (route.startsWith('/dev/')) continue;
    assert.ok(routes.has(route), `Missing product route ${route}`);
  }
});
test('flagship specifies five ordered steps at both canonical viewports', () => {
  const workflow = registry.workflows.find((w) => w.id === 'workflow.first-visit-to-archive');
  assert.equal(workflow.execution, 'flagship');
  assert.equal(workflow.steps.length, 5);
  assert.deepEqual(workflow.viewports, ['desktop', 'mobile']);
  assert.ok(workflow.steps.every((s) => s.assertions.length > 0));
});
test('invalid references and duplicate IDs fail validation', () => {
  const invalid = structuredClone(registry);
  invalid.features[0].id = invalid.screens[0].id;
  invalid.features[0].workflowIds.push('workflow.missing');
  invalid.workflows[0].steps[0].stateId = 'missing';
  const errors = validateRegistry(invalid);
  assert.ok(errors.some((e) => e.includes('Duplicate')));
  assert.ok(errors.some((e) => e.includes('Unknown workflow')));
  assert.ok(errors.some((e) => e.includes('Unknown step state')));
});
