import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildManifest, computeIdempotencyKey, ManifestError } from '../src/manifest.js';

const BINDING_ID_A = '85e454ce1183656f73c14ddec982feed20d540f13bbcabb03e474a11beaf344c';
const BINDING_ID_B = 'd7b58f46955feaf4b8cf82a0045ed42466f73b55eff65bf1fafa91eea49d7271';
const REVISION_ID = '0123456789abcdef0123456789abcdef01234567';
const REVISION_AT = '2024-01-01T00:00:00Z';

function sha256Hex(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function tempFile(content, name = 'a.md') {
  const dir = mkdtempSync(path.join(tmpdir(), 'doc-sync-manifest-'));
  const abs = path.join(dir, name);
  writeFileSync(abs, content, 'utf8');
  return { dir, abs };
}

function baseConfig(overrides = {}) {
  return { bindingId: BINDING_ID_A, pathScope: 'docs/handbook/', mode: 'full', ...overrides };
}

function baseContext(overrides = {}) {
  return {
    repository: 'acme/widgets',
    ref: 'refs/heads/main',
    revision: REVISION_ID,
    revisionTimestamp: REVISION_AT,
    ...overrides,
  };
}

test('buildManifest: exact top-level key order', () => {
  const { dir, abs } = tempFile('# Readme');
  try {
    const { manifest } = buildManifest({
      config: baseConfig(),
      context: baseContext(),
      entries: [{ path: 'docs/handbook/a.md', absPath: abs }],
    });
    assert.deepEqual(Object.keys(manifest), ['schemaVersion', 'idempotencyKey', 'source', 'revision', 'mode', 'files']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('buildManifest: schemaVersion is the JSON number 1, not a string', () => {
  const { dir, abs } = tempFile('# Readme');
  try {
    const { manifest } = buildManifest({
      config: baseConfig(),
      context: baseContext(),
      entries: [{ path: 'docs/handbook/a.md', absPath: abs }],
    });
    assert.strictEqual(manifest.schemaVersion, 1);
    assert.strictEqual(typeof manifest.schemaVersion, 'number');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('buildManifest: source.adapterId is the literal "ci-manifest"', () => {
  const { dir, abs } = tempFile('# Readme');
  try {
    const { manifest } = buildManifest({
      config: baseConfig(),
      context: baseContext(),
      entries: [{ path: 'docs/handbook/a.md', absPath: abs }],
    });
    assert.equal(manifest.source.adapterId, 'ci-manifest');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('buildManifest: source.pathScope has its trailing slash stripped', () => {
  const { dir, abs } = tempFile('# Readme');
  try {
    const { manifest } = buildManifest({
      config: baseConfig({ pathScope: 'docs/handbook/' }),
      context: baseContext(),
      entries: [{ path: 'docs/handbook/a.md', absPath: abs }],
    });
    assert.equal(manifest.source.pathScope, 'docs/handbook');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('buildManifest: ref shortening strips refs/heads/ and refs/tags/, keeps other refs as-is', () => {
  const { dir, abs } = tempFile('# Readme');
  try {
    const entries = [{ path: 'docs/handbook/a.md', absPath: abs }];
    const cases = [
      ['refs/heads/main', 'main'],
      ['refs/tags/v1', 'v1'],
      ['refs/pull/12/merge', 'refs/pull/12/merge'],
      ['main', 'main'],
    ];
    for (const [ref, expected] of cases) {
      const { manifest } = buildManifest({ config: baseConfig(), context: baseContext({ ref }), entries });
      assert.equal(manifest.source.ref, expected, `ref ${ref} should shorten to ${expected}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('buildManifest: full mode emits only upserts, never delete entries', () => {
  const f1 = tempFile('# One', 'one.md');
  const f2 = tempFile('# Two', 'two.md');
  try {
    const { manifest } = buildManifest({
      config: baseConfig({ mode: 'full' }),
      context: baseContext(),
      entries: [
        { path: 'docs/handbook/one.md', absPath: f1.abs },
        { path: 'docs/handbook/two.md', absPath: f2.abs },
      ],
    });
    assert.equal(manifest.files.length, 2);
    for (const file of manifest.files) {
      assert.equal(file.action, 'upsert');
    }
  } finally {
    rmSync(f1.dir, { recursive: true, force: true });
    rmSync(f2.dir, { recursive: true, force: true });
  }
});

test('buildManifest: incremental delete entries carry only {path, action} — no contentHash/content', () => {
  const { manifest } = buildManifest({
    config: baseConfig({ mode: 'incremental' }),
    context: baseContext(),
    entries: [{ path: 'docs/handbook/gone.md', status: 'deleted', absPath: null, renamedFrom: null }],
  });
  assert.equal(manifest.files.length, 1);
  const [file] = manifest.files;
  assert.deepEqual(Object.keys(file), ['path', 'action']);
  assert.equal(file.action, 'delete');
});

test('buildManifest: renamedFrom appears only on renamed upsert entries', () => {
  const added = tempFile('# added', 'added.md');
  const renamed = tempFile('# renamed', 'renamed.md');
  try {
    const { manifest } = buildManifest({
      config: baseConfig({ mode: 'incremental' }),
      context: baseContext(),
      entries: [
        { path: 'docs/handbook/added.md', status: 'added', absPath: added.abs, renamedFrom: null },
        {
          path: 'docs/handbook/renamed.md',
          status: 'renamed',
          absPath: renamed.abs,
          renamedFrom: 'docs/handbook/old-name.md',
        },
      ],
    });
    const byPath = Object.fromEntries(manifest.files.map((f) => [f.path, f]));
    assert.deepEqual(Object.keys(byPath['docs/handbook/added.md']), ['path', 'action', 'contentHash', 'content']);
    assert.deepEqual(Object.keys(byPath['docs/handbook/renamed.md']), [
      'path',
      'action',
      'contentHash',
      'content',
      'renamedFrom',
    ]);
    assert.equal(byPath['docs/handbook/renamed.md'].renamedFrom, 'docs/handbook/old-name.md');
  } finally {
    rmSync(added.dir, { recursive: true, force: true });
    rmSync(renamed.dir, { recursive: true, force: true });
  }
});

test('buildManifest: contentHash is sha256(content, utf8) lowercase hex against a known vector', () => {
  const content = '# Readme';
  const expected = sha256Hex(content);
  const { dir, abs } = tempFile(content);
  try {
    const { manifest } = buildManifest({
      config: baseConfig(),
      context: baseContext(),
      entries: [{ path: 'docs/handbook/a.md', absPath: abs }],
    });
    assert.equal(manifest.files[0].contentHash, expected);
    assert.match(manifest.files[0].contentHash, /^[0-9a-f]{64}$/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('buildManifest: files are sorted by path regardless of input order', () => {
  const b = tempFile('# b', 'b.md');
  const a = tempFile('# a', 'a.md');
  const c = tempFile('# c', 'c.md');
  try {
    const { manifest } = buildManifest({
      config: baseConfig(),
      context: baseContext(),
      entries: [
        { path: 'docs/handbook/c.md', absPath: c.abs },
        { path: 'docs/handbook/a.md', absPath: a.abs },
        { path: 'docs/handbook/b.md', absPath: b.abs },
      ],
    });
    assert.deepEqual(
      manifest.files.map((f) => f.path),
      ['docs/handbook/a.md', 'docs/handbook/b.md', 'docs/handbook/c.md']
    );
  } finally {
    rmSync(a.dir, { recursive: true, force: true });
    rmSync(b.dir, { recursive: true, force: true });
    rmSync(c.dir, { recursive: true, force: true });
  }
});

test('buildManifest: duplicate path across entries throws ManifestError', () => {
  const f1 = tempFile('# One', 'one.md');
  const f2 = tempFile('# Also one', 'also-one.md');
  try {
    assert.throws(
      () =>
        buildManifest({
          config: baseConfig(),
          context: baseContext(),
          entries: [
            { path: 'docs/handbook/dup.md', absPath: f1.abs },
            { path: 'docs/handbook/dup.md', absPath: f2.abs },
          ],
        }),
      (err) => {
        assert.ok(err instanceof ManifestError);
        assert.equal(err.code, 'E_MANIFEST_DUPLICATE_PATH');
        return true;
      }
    );
  } finally {
    rmSync(f1.dir, { recursive: true, force: true });
    rmSync(f2.dir, { recursive: true, force: true });
  }
});

// --- idempotencyKey ----------------------------------------------------------

test('idempotencyKey: is 64 lowercase hex characters', () => {
  const { dir, abs } = tempFile('# Readme');
  try {
    const { manifest } = buildManifest({
      config: baseConfig(),
      context: baseContext(),
      entries: [{ path: 'docs/handbook/a.md', absPath: abs }],
    });
    assert.match(manifest.idempotencyKey, /^[0-9a-f]{64}$/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('idempotencyKey: deterministic — same logical input yields the same key', () => {
  const { dir, abs } = tempFile('# Readme');
  try {
    const entries = [{ path: 'docs/handbook/a.md', absPath: abs }];
    const m1 = buildManifest({ config: baseConfig(), context: baseContext(), entries }).manifest;
    const m2 = buildManifest({ config: baseConfig(), context: baseContext(), entries }).manifest;
    assert.equal(m1.idempotencyKey, m2.idempotencyKey);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('idempotencyKey: sensitive to bindingId', () => {
  const { dir, abs } = tempFile('# Readme');
  try {
    const entries = [{ path: 'docs/handbook/a.md', absPath: abs }];
    const mA = buildManifest({ config: baseConfig({ bindingId: BINDING_ID_A }), context: baseContext(), entries }).manifest;
    const mB = buildManifest({ config: baseConfig({ bindingId: BINDING_ID_B }), context: baseContext(), entries }).manifest;
    assert.notEqual(mA.idempotencyKey, mB.idempotencyKey);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('idempotencyKey: sensitive to content changes', () => {
  const f1 = tempFile('# v1', 'a.md');
  const f2 = tempFile('# v2', 'a.md');
  try {
    const m1 = buildManifest({
      config: baseConfig(),
      context: baseContext(),
      entries: [{ path: 'docs/handbook/a.md', absPath: f1.abs }],
    }).manifest;
    const m2 = buildManifest({
      config: baseConfig(),
      context: baseContext(),
      entries: [{ path: 'docs/handbook/a.md', absPath: f2.abs }],
    }).manifest;
    assert.notEqual(m1.idempotencyKey, m2.idempotencyKey);
  } finally {
    rmSync(f1.dir, { recursive: true, force: true });
    rmSync(f2.dir, { recursive: true, force: true });
  }
});

test('idempotencyKey: matches independent recomputation via exported computeIdempotencyKey', () => {
  const { dir, abs } = tempFile('# Readme');
  try {
    const { manifest } = buildManifest({
      config: baseConfig(),
      context: baseContext(),
      entries: [{ path: 'docs/handbook/a.md', absPath: abs }],
    });
    const withoutKey = {
      schemaVersion: manifest.schemaVersion,
      source: manifest.source,
      revision: manifest.revision,
      mode: manifest.mode,
      files: manifest.files,
    };
    const recomputed = computeIdempotencyKey(BINDING_ID_A, withoutKey);
    assert.equal(recomputed, manifest.idempotencyKey);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// --- derived-field validation --------------------------------------------------

test('buildManifest: revision.at without a timezone offset throws ManifestError', () => {
  const { dir, abs } = tempFile('# Readme');
  try {
    assert.throws(
      () =>
        buildManifest({
          config: baseConfig(),
          context: baseContext({ revisionTimestamp: '2024-01-01T00:00:00' }),
          entries: [{ path: 'docs/handbook/a.md', absPath: abs }],
        }),
      (err) => {
        assert.ok(err instanceof ManifestError);
        assert.equal(err.code, 'E_MANIFEST_FIELD');
        assert.match(err.message, /revision\.at/);
        return true;
      }
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('buildManifest: source.repo over 200 characters throws ManifestError', () => {
  const { dir, abs } = tempFile('# Readme');
  try {
    assert.throws(
      () =>
        buildManifest({
          config: baseConfig(),
          context: baseContext({ repository: 'a'.repeat(201) }),
          entries: [{ path: 'docs/handbook/a.md', absPath: abs }],
        }),
      (err) => {
        assert.ok(err instanceof ManifestError);
        assert.match(err.message, /source\.repo/);
        return true;
      }
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('buildManifest: source.ref over 100 characters throws ManifestError', () => {
  const { dir, abs } = tempFile('# Readme');
  try {
    assert.throws(
      () =>
        buildManifest({
          config: baseConfig(),
          context: baseContext({ ref: `refs/heads/${'a'.repeat(101)}` }),
          entries: [{ path: 'docs/handbook/a.md', absPath: abs }],
        }),
      (err) => {
        assert.ok(err instanceof ManifestError);
        assert.match(err.message, /source\.ref/);
        return true;
      }
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('buildManifest: an invalid revision id throws ManifestError', () => {
  const { dir, abs } = tempFile('# Readme');
  try {
    assert.throws(
      () =>
        buildManifest({
          config: baseConfig(),
          context: baseContext({ revision: 'not a valid sha!' }),
          entries: [{ path: 'docs/handbook/a.md', absPath: abs }],
        }),
      (err) => {
        assert.ok(err instanceof ManifestError);
        assert.match(err.message, /revision\.id/);
        return true;
      }
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
