// Structural compatibility checks between the generated manifest shape and
// schemas/manifest.schema.json. Deliberately hand-rolled (no JSON-schema
// validator dependency) — checks required keys, additionalProperties:false
// (no unknown keys), regex/length constraints, files max, and the
// upsert/delete discriminated-union shape.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildManifest } from '../src/manifest.js';
import { LIMITS } from '../src/limits.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const schemaPath = path.join(here, '..', 'schemas', 'manifest.schema.json');
const schema = JSON.parse(readFileSync(schemaPath, 'utf8'));

const BINDING_ID = '85e454ce1183656f73c14ddec982feed20d540f13bbcabb03e474a11beaf344c';
const PATH_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
const HASH_RE = /^[0-9a-f]{64}$/;
const IDEMPOTENCY_RE = /^[A-Za-z0-9._:-]+$/;

function tempFile(content, name) {
  const dir = mkdtempSync(path.join(tmpdir(), 'doc-sync-compat-'));
  const abs = path.join(dir, name);
  writeFileSync(abs, content, 'utf8');
  return { dir, abs };
}

/** Lightweight structural check mirroring schemas/manifest.schema.json. */
function assertManifestMatchesSchema(manifest) {
  const topKeys = Object.keys(manifest);
  assert.deepEqual(
    [...topKeys].sort(),
    ['files', 'idempotencyKey', 'mode', 'revision', 'schemaVersion', 'source'],
    'no unknown top-level keys (additionalProperties:false)'
  );

  assert.strictEqual(manifest.schemaVersion, 1);

  assert.equal(typeof manifest.idempotencyKey, 'string');
  assert.ok(manifest.idempotencyKey.length >= 8 && manifest.idempotencyKey.length <= 128);
  assert.match(manifest.idempotencyKey, IDEMPOTENCY_RE);

  assert.deepEqual([...Object.keys(manifest.source)].sort(), ['adapterId', 'pathScope', 'ref', 'repo'].sort());
  assert.equal(manifest.source.adapterId, 'ci-manifest');
  assert.ok(manifest.source.repo.length >= 1 && manifest.source.repo.length <= 200);
  assert.ok(manifest.source.ref.length >= 1 && manifest.source.ref.length <= 100);
  if (manifest.source.pathScope !== undefined) {
    assert.ok(manifest.source.pathScope.length <= 300);
  }

  assert.deepEqual([...Object.keys(manifest.revision)].sort(), ['at', 'id']);
  assert.match(manifest.revision.id, /^[A-Za-z0-9._-]{1,64}$/);
  assert.match(manifest.revision.at, /(Z|[+-]\d{2}:\d{2})$/);

  assert.ok(['full', 'incremental'].includes(manifest.mode));

  assert.ok(Array.isArray(manifest.files));
  assert.ok(manifest.files.length <= LIMITS.MAX_FILES, 'files within MAX_FILES');

  const seenPaths = new Set();
  for (const file of manifest.files) {
    assert.ok(!seenPaths.has(file.path), 'no duplicate paths anywhere in files');
    seenPaths.add(file.path);
    assert.match(file.path, PATH_RE);
    assert.ok(file.path.length <= 300);
    assert.ok(!file.path.includes('//'));
    assert.ok(!file.path.split('/').includes('..'));

    if (file.action === 'upsert') {
      const keys = [...Object.keys(file)].sort();
      assert.ok(
        keys.every((k) => ['path', 'action', 'contentHash', 'content', 'renamedFrom'].includes(k)),
        'upsertEntry has no unknown keys'
      );
      assert.ok(['path', 'action', 'contentHash', 'content'].every((k) => k in file), 'upsertEntry required keys present');
      assert.match(file.contentHash, HASH_RE);
      assert.equal(typeof file.content, 'string');
      if (file.renamedFrom !== undefined) assert.match(file.renamedFrom, PATH_RE);
    } else if (file.action === 'delete') {
      const keys = [...Object.keys(file)].sort();
      assert.ok(
        keys.every((k) => ['path', 'action', 'renamedFrom'].includes(k)),
        'deleteEntry has no unknown keys'
      );
      assert.ok(!('contentHash' in file), 'deleteEntry must not carry contentHash');
      assert.ok(!('content' in file), 'deleteEntry must not carry content');
    } else {
      assert.fail(`unknown files[].action: ${file.action}`);
    }
  }

  if (manifest.mode === 'full') {
    assert.ok(
      manifest.files.every((f) => f.action === 'upsert'),
      'full mode never emits delete entries'
    );
  }
}

test('compatibility: a full-mode generated manifest matches the schema structurally', () => {
  const a = tempFile('# a', 'a.md');
  const b = tempFile('# b', 'b.md');
  try {
    const { manifest } = buildManifest({
      config: { bindingId: BINDING_ID, pathScope: 'docs/handbook/', mode: 'full' },
      context: {
        repository: 'acme/widgets',
        ref: 'refs/heads/main',
        revision: '0123456789abcdef0123456789abcdef01234567',
        revisionTimestamp: '2024-01-01T00:00:00Z',
      },
      entries: [
        { path: 'docs/handbook/a.md', absPath: a.abs },
        { path: 'docs/handbook/b.md', absPath: b.abs },
      ],
    });
    assertManifestMatchesSchema(manifest);
  } finally {
    rmSync(a.dir, { recursive: true, force: true });
    rmSync(b.dir, { recursive: true, force: true });
  }
});

test('compatibility: an incremental-mode generated manifest (upsert + delete + rename) matches the schema structurally', () => {
  const added = tempFile('# added', 'added.md');
  const renamed = tempFile('# renamed', 'renamed.md');
  try {
    const { manifest } = buildManifest({
      config: { bindingId: BINDING_ID, pathScope: 'docs/handbook/', mode: 'incremental' },
      context: {
        repository: 'acme/widgets',
        ref: 'main',
        revision: '0123456789abcdef0123456789abcdef01234567',
        revisionTimestamp: '2024-01-01T00:00:00-05:00',
      },
      entries: [
        { path: 'docs/handbook/added.md', status: 'added', absPath: added.abs, renamedFrom: null },
        { path: 'docs/handbook/gone.md', status: 'deleted', absPath: null, renamedFrom: null },
        {
          path: 'docs/handbook/renamed.md',
          status: 'renamed',
          absPath: renamed.abs,
          renamedFrom: 'docs/handbook/old.md',
        },
      ],
    });
    assertManifestMatchesSchema(manifest);
  } finally {
    rmSync(added.dir, { recursive: true, force: true });
    rmSync(renamed.dir, { recursive: true, force: true });
  }
});

// --- schema file itself: parses and its declared constraints match LIMITS + contract regexes ---

test('compatibility: schemas/manifest.schema.json parses as valid JSON', () => {
  assert.equal(typeof schema, 'object');
  assert.equal(schema.type, 'object');
});

test('compatibility: schema declares additionalProperties:false at every relevant object level', () => {
  assert.equal(schema.additionalProperties, false, 'top level');
  assert.equal(schema.properties.source.additionalProperties, false, 'source');
  assert.equal(schema.properties.revision.additionalProperties, false, 'revision');
  assert.equal(schema.$defs.upsertEntry.additionalProperties, false, 'upsertEntry');
  assert.equal(schema.$defs.deleteEntry.additionalProperties, false, 'deleteEntry');
});

test('compatibility: schema.properties.files.maxItems matches LIMITS.MAX_FILES', () => {
  assert.equal(schema.properties.files.maxItems, LIMITS.MAX_FILES);
  assert.equal(schema.properties.files.maxItems, 64);
});

test('compatibility: schema.properties.schemaVersion.const is the number 1', () => {
  assert.strictEqual(schema.properties.schemaVersion.const, 1);
});

test('compatibility: schema contentHash pattern is 64 lowercase hex', () => {
  assert.equal(schema.$defs.upsertEntry.properties.contentHash.pattern, '^[0-9a-f]{64}$');
});

test('compatibility: schema path pattern matches the alphanumeric-start rule used by discover.js/changes.js', () => {
  assert.equal(schema.$defs.path.pattern, '^[A-Za-z0-9][A-Za-z0-9._/-]*$');
  assert.equal(schema.$defs.path.maxLength, 300);
});

test('compatibility: schema requires the frozen top-level key set', () => {
  assert.deepEqual(
    [...schema.required].sort(),
    ['files', 'idempotencyKey', 'mode', 'revision', 'schemaVersion', 'source'].sort()
  );
});

test('compatibility: schema has no integration-metadata field (identity travels only via User-Agent)', () => {
  assert.ok(!('integration' in schema.properties));
});
