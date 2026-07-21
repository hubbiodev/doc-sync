// Repo-hygiene scan: no Hubbio-internal/production constants may leak into
// the OSS action tree. Prose leaks as readily as code, so this walks the
// documentation alongside src/, action.yml, schemas/ and examples/.
//
// test/ is deliberately NOT scanned: its fixtures legitimately carry
// synthetic 64-hex binding ids and DOC_SYNC_SECRET references, and loosening
// those two rules enough to admit them would blunt the scan everywhere else.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.join(here, '..');

function walkFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const abs = path.join(dir, name);
    const st = statSync(abs);
    if (st.isDirectory()) out.push(...walkFiles(abs));
    else out.push(abs);
  }
  return out;
}

const SCAN_ROOTS = ['src', 'action.yml', 'schemas', 'examples', 'docs', 'README.md', 'CHANGELOG.md'].map(
  (p) => path.join(repoRoot, p)
);

function collectScanTargets() {
  const files = [];
  // This file necessarily contains every needle it searches for.
  const self = path.join(here, 'constants.test.js');
  for (const root of SCAN_ROOTS) {
    const st = statSync(root);
    if (st.isDirectory()) files.push(...walkFiles(root));
    else files.push(root);
  }
  return files.filter((f) => f !== self);
}

const files = collectScanTargets();

test('constants scan: found at least one file in each of src/, action.yml, schemas/, examples/', () => {
  assert.ok(files.length >= 5, `expected several files, found ${files.length}`);
  assert.ok(files.some((f) => f.endsWith('action.yml')));
  assert.ok(files.some((f) => f.includes(`${path.sep}src${path.sep}`)));
  assert.ok(files.some((f) => f.includes(`${path.sep}schemas${path.sep}`)));
  assert.ok(files.some((f) => f.includes(`${path.sep}examples${path.sep}`)));
});

for (const needle of ['ioio', 'docs/roadmap', 'run.app', 'hubbio.web.app', 'telemetry']) {
  test(`constants scan: no file contains "${needle}" (case-insensitive)`, () => {
    const offenders = [];
    for (const file of files) {
      const content = readFileSync(file, 'utf8');
      if (content.toLowerCase().includes(needle.toLowerCase())) offenders.push(file);
    }
    assert.deepEqual(offenders, [], `unexpected occurrences of "${needle}"`);
  });
}

test('constants scan: no literal 64-hex-character binding id anywhere', () => {
  const hex64 = /\b[0-9a-f]{64}\b/i;
  const offenders = [];
  for (const file of files) {
    const content = readFileSync(file, 'utf8');
    if (hex64.test(content)) offenders.push(file);
  }
  assert.deepEqual(offenders, []);
});

// The Action never reads DOC_SYNC_SECRET itself — it is the caller's own
// workflow secret. So the name may appear in prose (docs/, README), but never
// in the code surface, where it could only be a hardcoded constant.
test('constants scan: DOC_SYNC_SECRET only appears inside examples/, as secrets.DOC_SYNC_SECRET', () => {
  const offendersOutsideExamples = [];
  const examplesDir = path.join(repoRoot, 'examples');
  const proseFiles = [path.join(repoRoot, 'README.md'), path.join(repoRoot, 'CHANGELOG.md')];
  const docsDir = path.join(repoRoot, 'docs');
  for (const file of files) {
    if (file.startsWith(docsDir) || proseFiles.includes(file)) continue;
    const content = readFileSync(file, 'utf8');
    if (!content.includes('DOC_SYNC_SECRET')) continue;
    if (!file.startsWith(examplesDir)) {
      offendersOutsideExamples.push(file);
      continue;
    }
    // Inside examples/, every occurrence must be the caller's-own-choice
    // secrets.DOC_SYNC_SECRET form, not a bare/hardcoded constant.
    const matches = content.match(/.{0,20}DOC_SYNC_SECRET/g) || [];
    for (const m of matches) {
      assert.match(m, /secrets\.\s*DOC_SYNC_SECRET$/, `unexpected DOC_SYNC_SECRET usage in ${file}: ${m}`);
    }
  }
  assert.deepEqual(offendersOutsideExamples, [], 'DOC_SYNC_SECRET must not appear outside examples/');
});
