import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { INTEGRATION_NAME } from '../src/version.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.join(here, '..');

const actionYml = parse(readFileSync(path.join(repoRoot, 'action.yml'), 'utf8'));
const exampleYml = parse(readFileSync(path.join(repoRoot, 'examples/github-actions/managed-notes-sync.yml'), 'utf8'));
const pkg = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));

const EXPECTED_INPUT_IDS = [
  'endpoint',
  'binding-id',
  'token',
  'mode',
  'path-scope',
  'include',
  'exclude',
  'validation-mode',
  'timeout-seconds',
  'base-sha',
  'on-no-change',
];

const EXPECTED_OUTPUT_IDS = [
  'result',
  'run-id',
  'created',
  'updated',
  'unchanged',
  'archived',
  'failed',
  'drift-repaired',
  'warning-count',
  'file-count',
  'manifest-bytes',
  'integration-version',
  'resolved-action-ref',
];

// --- action.yml ------------------------------------------------------------------

test('action.yml: name is exactly "Hubbio Managed Notes Sync"', () => {
  assert.equal(actionYml.name, 'Hubbio Managed Notes Sync');
});

test('action.yml: runs on node24 with main src/main.js', () => {
  assert.equal(actionYml.runs.using, 'node24');
  assert.equal(actionYml.runs.main, 'src/main.js');
});

test('release consistency: package version is 1.0.3 and engines require node >= 24', () => {
  assert.equal(pkg.version, '1.0.3');
  assert.equal(pkg.engines.node, '>=24');
});

test('release consistency: CI workflow tests on the same Node major the Action runtime declares', () => {
  const ci = parse(readFileSync(path.join(repoRoot, '.github/workflows/ci.yml'), 'utf8'));
  const setupNode = ci.jobs.test.steps.find((s) => s.uses && s.uses.startsWith('actions/setup-node'));
  assert.equal(String(setupNode.with['node-version']), '24');
  assert.equal(actionYml.runs.using, 'node24');
});

test('action.yml: branding is present', () => {
  assert.equal(typeof actionYml.branding, 'object');
  assert.ok(actionYml.branding.icon);
  assert.ok(actionYml.branding.color);
});

test('action.yml: input id set matches the frozen spec exactly', () => {
  assert.deepEqual([...Object.keys(actionYml.inputs)].sort(), [...EXPECTED_INPUT_IDS].sort());
});

test('action.yml: output id set matches the frozen spec exactly', () => {
  assert.deepEqual([...Object.keys(actionYml.outputs)].sort(), [...EXPECTED_OUTPUT_IDS].sort());
});

test('action.yml: every input has a non-empty description', () => {
  for (const [id, def] of Object.entries(actionYml.inputs)) {
    assert.ok(typeof def.description === 'string' && def.description.trim().length > 0, `input "${id}" missing description`);
  }
});

test('action.yml: every output has a non-empty description', () => {
  for (const [id, def] of Object.entries(actionYml.outputs)) {
    assert.ok(typeof def.description === 'string' && def.description.trim().length > 0, `output "${id}" missing description`);
  }
});

test('action.yml: token input is required and has NO default', () => {
  const token = actionYml.inputs.token;
  assert.equal(token.required, true);
  assert.ok(!('default' in token), 'token must not have a default value');
});

test('action.yml: endpoint/binding-id/path-scope are required with no default', () => {
  for (const id of ['endpoint', 'binding-id', 'path-scope']) {
    const def = actionYml.inputs[id];
    assert.equal(def.required, true, `${id} should be required`);
    assert.ok(!('default' in def), `${id} should have no default`);
  }
});

test('action.yml: optional inputs declare a default', () => {
  for (const id of ['mode', 'include', 'exclude', 'validation-mode', 'timeout-seconds', 'base-sha', 'on-no-change']) {
    const def = actionYml.inputs[id];
    assert.equal(def.required, false, `${id} should be optional`);
    assert.ok('default' in def, `${id} should declare a default`);
  }
});

// --- examples/github-actions/managed-notes-sync.yml -------------------------------

test('example workflow: uses hubbiodev/doc-sync@v1', () => {
  const step = exampleYml.jobs.sync.steps.find((s) => typeof s.uses === 'string' && s.uses.startsWith('hubbiodev/doc-sync'));
  assert.ok(step, 'expected a step using hubbiodev/doc-sync');
  assert.equal(step.uses, 'hubbiodev/doc-sync@v1');
});

test('example workflow: token comes from a secrets.* context expression, never a literal', () => {
  const step = exampleYml.jobs.sync.steps.find((s) => typeof s.uses === 'string' && s.uses.startsWith('hubbiodev/doc-sync'));
  const tokenValue = step.with.token;
  assert.match(tokenValue, /^\$\{\{\s*secrets\./, 'token must be a ${{ secrets.* }} expression');
});

test('example workflow: endpoint comes from a vars.* context expression, not a private/production literal', () => {
  const step = exampleYml.jobs.sync.steps.find((s) => typeof s.uses === 'string' && s.uses.startsWith('hubbiodev/doc-sync'));
  const endpointValue = step.with.endpoint;
  assert.match(endpointValue, /^\$\{\{\s*vars\./, 'endpoint must be a ${{ vars.* }} expression');
  assert.ok(!/^https?:\/\//.test(endpointValue), 'endpoint must not be a literal URL');
});

test('example workflow: fetch-depth 0 is set for incremental-mode-friendly history', () => {
  const checkout = exampleYml.jobs.sync.steps.find((s) => typeof s.uses === 'string' && s.uses.startsWith('actions/checkout'));
  assert.equal(checkout.with['fetch-depth'], 0);
});

// --- package.json -----------------------------------------------------------------

test('package.json: version is strict semver', () => {
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
});

test('package.json: name is @hubbiodev/doc-sync', () => {
  assert.equal(pkg.name, '@hubbiodev/doc-sync');
});

test('package.json: zero runtime dependencies', () => {
  assert.ok(!pkg.dependencies || Object.keys(pkg.dependencies).length === 0);
});

test('package.json: has a test script', () => {
  assert.equal(typeof pkg.scripts, 'object');
  assert.equal(typeof pkg.scripts.test, 'string');
  assert.ok(pkg.scripts.test.length > 0);
});

// --- cross-checks -------------------------------------------------------------------

test('cross-check: version.js INTEGRATION_NAME matches the repository identity', () => {
  assert.equal(INTEGRATION_NAME, 'hubbiodev/doc-sync');
});
