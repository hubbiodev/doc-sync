import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LIMITS, preflight, LimitError } from '../src/limits.js';

function upsertFile(path, content = '# x') {
  return { path, action: 'upsert', contentHash: 'a'.repeat(64), content };
}

test('LIMITS: exact numeric values (fails on any drift from the server contract)', () => {
  assert.equal(LIMITS.MAX_FILES, 64);
  assert.equal(LIMITS.MAX_FILE_BYTES, 262144);
  assert.equal(LIMITS.MAX_AGGREGATE_CONTENT_BYTES, 2097152);
  assert.equal(LIMITS.MAX_SERIALIZED_REQUEST_BYTES, 12648448);
  assert.equal(LIMITS.MAX_FULL_RECONCILIATION_SCOPE, 64);

  // The two are separate axes over different quantities. Collapsing them
  // rejects the largest corpus the product supports, because a manifest
  // carrying exactly the content budget always serializes past it.
  assert.ok(
    LIMITS.MAX_SERIALIZED_REQUEST_BYTES > LIMITS.MAX_AGGREGATE_CONTENT_BYTES,
    'transport bound must exceed the content bound'
  );
});

test('preflight: more than 64 files -> E_LIMIT_FILES', () => {
  const files = Array.from({ length: 65 }, (_, i) => upsertFile(`docs/handbook/f${i}.md`));
  const manifest = { mode: 'incremental', files };
  assert.throws(
    () => preflight({ manifest, manifestBytes: 100 }),
    (err) => {
      assert.ok(err instanceof LimitError);
      assert.equal(err.code, 'E_LIMIT_FILES');
      assert.equal(err.limitName, 'maximum files per manifest');
      assert.equal(err.measured, 65);
      assert.equal(err.supported, LIMITS.MAX_FILES);
      assert.ok(err.remediation && err.remediation.length > 0);
      return true;
    }
  );
});

test('preflight: exactly 64 files does not throw E_LIMIT_FILES', () => {
  const files = Array.from({ length: 64 }, (_, i) => upsertFile(`docs/handbook/f${i}.md`));
  const manifest = { mode: 'incremental', files };
  const result = preflight({ manifest, manifestBytes: 100 });
  assert.equal(result.fileCount, 64);
});

test('preflight: exactly MAX_SERIALIZED_REQUEST_BYTES does not throw E_LIMIT_REQUEST_BYTES', () => {
  const manifest = { mode: 'incremental', files: [upsertFile('docs/handbook/a.md')] };
  const result = preflight({ manifest, manifestBytes: LIMITS.MAX_SERIALIZED_REQUEST_BYTES });
  assert.equal(result.manifestBytes, LIMITS.MAX_SERIALIZED_REQUEST_BYTES);
});

test('preflight: a file of exactly MAX_FILE_BYTES does not throw E_LIMIT_FILE_BYTES', () => {
  const exact = 'a'.repeat(LIMITS.MAX_FILE_BYTES);
  const manifest = { mode: 'incremental', files: [upsertFile('docs/handbook/exact.md', exact)] };
  const result = preflight({ manifest, manifestBytes: LIMITS.MAX_FILE_BYTES + 200 });
  assert.equal(result.largestFileBytes, LIMITS.MAX_FILE_BYTES);
});

// Multibyte content must be measured in UTF-8 bytes, not UTF-16 code units:
// a string of MAX_FILE_BYTES/2 + 1 two-byte characters is under the cap by
// `.length` but over it by `Buffer.byteLength`, and must be rejected.
test('preflight: per-file size is counted in UTF-8 bytes, not string length', () => {
  const multibyte = 'é'.repeat(LIMITS.MAX_FILE_BYTES / 2 + 1);
  assert.ok(multibyte.length < LIMITS.MAX_FILE_BYTES, 'precondition: under the cap by .length');
  const manifest = { mode: 'incremental', files: [upsertFile('docs/handbook/utf8.md', multibyte)] };
  assert.throws(
    () => preflight({ manifest, manifestBytes: 100 }),
    (err) => {
      assert.ok(err instanceof LimitError);
      assert.equal(err.code, 'E_LIMIT_FILE_BYTES');
      assert.equal(err.measured, Buffer.byteLength(multibyte, 'utf8'));
      return true;
    }
  );
});

test('preflight: oversized single file content -> E_LIMIT_FILE_BYTES naming the path', () => {
  const oversized = 'a'.repeat(LIMITS.MAX_FILE_BYTES + 1);
  const manifest = { mode: 'incremental', files: [upsertFile('docs/handbook/big.md', oversized)] };
  assert.throws(
    () => preflight({ manifest, manifestBytes: oversized.length + 200 }),
    (err) => {
      assert.ok(err instanceof LimitError);
      assert.equal(err.code, 'E_LIMIT_FILE_BYTES');
      assert.equal(err.limitName, 'maximum file size');
      assert.equal(err.measured, LIMITS.MAX_FILE_BYTES + 1);
      assert.equal(err.supported, LIMITS.MAX_FILE_BYTES);
      assert.match(err.message, /docs\/handbook\/big\.md/);
      assert.match(err.remediation, /docs\/handbook\/big\.md/);
      return true;
    }
  );
});

test('preflight: oversized serialized manifest -> E_LIMIT_REQUEST_BYTES', () => {
  const manifest = { mode: 'incremental', files: [] };
  const oversizedBytes = LIMITS.MAX_SERIALIZED_REQUEST_BYTES + 1;
  assert.throws(
    () => preflight({ manifest, manifestBytes: oversizedBytes }),
    (err) => {
      assert.ok(err instanceof LimitError);
      assert.equal(err.code, 'E_LIMIT_REQUEST_BYTES');
      assert.equal(err.limitName, 'maximum serialized request size');
      assert.equal(err.measured, oversizedBytes);
      assert.equal(err.supported, LIMITS.MAX_SERIALIZED_REQUEST_BYTES);
      return true;
    }
  );
});

// Limit messages are surfaced verbatim to users, so every threshold they
// quote must be interpolated from LIMITS rather than written out by hand —
// a hardcoded unit silently goes stale the next time a limit moves.
test('preflight: limit messages quote the live limit and hardcode no unit that could drift', () => {
  const cases = [
    () => preflight({ manifest: { mode: 'incremental', files: [] }, manifestBytes: LIMITS.MAX_SERIALIZED_REQUEST_BYTES + 1 }),
    () => preflight({ manifest: { mode: 'incremental', files: filesAtAggregateBound(1) }, manifestBytes: 100 }),
    () => preflight({ manifest: { mode: 'incremental', files: Array.from({ length: LIMITS.MAX_FILES + 1 }, (_, i) => upsertFile(`docs/handbook/f${i}.md`)) }, manifestBytes: 100 }),
    () => preflight({ manifest: { mode: 'incremental', files: [upsertFile('docs/handbook/big.md', 'a'.repeat(LIMITS.MAX_FILE_BYTES + 1))] }, manifestBytes: 100 }),
  ];

  for (const run of cases) {
    assert.throws(run, (err) => {
      assert.ok(err instanceof LimitError);
      assert.ok(
        err.message.includes(String(err.supported)),
        `message should quote the live limit ${err.supported}: ${err.message}`
      );
      assert.doesNotMatch(
        err.message,
        /\d+\s*(MiB|KiB|MB|KB)/,
        `message should not hardcode a unit that can drift: ${err.message}`
      );
      return true;
    });
  }
});

test('preflight: warnings array is empty on a small, well-under-limits full-mode manifest', () => {
  const files = Array.from({ length: 3 }, (_, i) => upsertFile(`docs/handbook/f${i}.md`));
  const manifest = { mode: 'full', files };
  const result = preflight({ manifest, manifestBytes: 500 });
  assert.deepEqual(result.warnings, []);
});

// MAX_FILES and MAX_FULL_RECONCILIATION_SCOPE are now both 64, and the
// `fileCount > MAX_FILES` check runs first, so E_LIMIT_SCOPE remains
// unreachable via preflight(): any count that would trip it has already
// tripped E_LIMIT_FILES. The branch is retained deliberately — it stays
// correct if a later release raises MAX_FILES above the reconciliation
// scope. What DID become reachable with MAX_FILES at 64 is the
// approaching-cap warning at >48 full-mode files, exercised below.
test('preflight: full-mode counts above the cap report E_LIMIT_FILES; E_LIMIT_SCOPE stays unreachable while MAX_FILES <= MAX_FULL_RECONCILIATION_SCOPE', () => {
  const files = Array.from({ length: 65 }, (_, i) => upsertFile(`docs/handbook/f${i}.md`));
  const manifest = { mode: 'full', files };
  assert.throws(
    () => preflight({ manifest, manifestBytes: 100 }),
    (err) => {
      assert.ok(err instanceof LimitError);
      assert.equal(err.code, 'E_LIMIT_FILES');
      return true;
    }
  );
});

test('preflight: a full-mode manifest above 75% of the reconciliation scope warns without failing', () => {
  const files = Array.from({ length: 49 }, (_, i) => upsertFile(`docs/handbook/f${i}.md`));
  const result = preflight({ manifest: { mode: 'full', files }, manifestBytes: 500 });
  assert.equal(result.fileCount, 49);
  assert.equal(result.warnings.length, 1);
  assert.match(result.warnings[0], /approaching the server-side reconciliation cap of 64/);
});

test('preflight: an incremental manifest above 75% of the reconciliation scope does not warn', () => {
  const files = Array.from({ length: 49 }, (_, i) => upsertFile(`docs/handbook/f${i}.md`));
  const result = preflight({ manifest: { mode: 'incremental', files }, manifestBytes: 500 });
  assert.deepEqual(result.warnings, []);
});

// --- Content vs transport ---
//
// v1.0.2 measured only the serialized body and capped it at the content
// figure, so the largest corpus the server accepts could never leave the
// runner. These two bounds measure different quantities and are checked
// independently.

/**
 * Builds `MAX_AGGREGATE_CONTENT_BYTES + extra` bytes of content spread over
 * files that each stay inside MAX_FILE_BYTES, so the aggregate bound is the
 * one under test rather than the per-file bound. The aggregate bound is an
 * exact multiple of the per-file bound, which makes the boundary reachable
 * from both sides.
 */
function filesAtAggregateBound(extra = 0) {
  const count = LIMITS.MAX_AGGREGATE_CONTENT_BYTES / LIMITS.MAX_FILE_BYTES;
  const files = Array.from({ length: count }, (_, i) =>
    upsertFile(`docs/handbook/f${i}.md`, 'a'.repeat(LIMITS.MAX_FILE_BYTES))
  );
  if (extra > 0) files.push(upsertFile('docs/handbook/extra.md', 'a'.repeat(extra)));
  return files;
}

test('preflight: exactly the aggregate content bound is accepted', () => {
  const files = filesAtAggregateBound();
  const manifest = { mode: 'incremental', files };
  const result = preflight({ manifest });
  assert.equal(result.aggregateContentBytes, LIMITS.MAX_AGGREGATE_CONTENT_BYTES);
});

test('preflight: one byte over the aggregate bound -> E_LIMIT_AGGREGATE_BYTES', () => {
  const manifest = { mode: 'incremental', files: filesAtAggregateBound(1) };
  assert.throws(
    () => preflight({ manifest }),
    (err) => {
      assert.ok(err instanceof LimitError);
      assert.equal(err.code, 'E_LIMIT_AGGREGATE_BYTES');
      assert.equal(err.limitName, 'maximum aggregate source content');
      assert.equal(err.measured, LIMITS.MAX_AGGREGATE_CONTENT_BYTES + 1);
      assert.equal(err.supported, LIMITS.MAX_AGGREGATE_CONTENT_BYTES);
      return true;
    }
  );
});

test('preflight: a manifest at the exact content bound still fits transport (the v1.0.2 regression)', () => {
  const manifest = {
    schemaVersion: 1,
    idempotencyKey: 'a'.repeat(64),
    source: { adapterId: 'ci-manifest', repo: 'example-org/example-docs', ref: 'main', pathScope: 'docs/handbook/' },
    revision: { id: 'f'.repeat(40), at: '2026-07-21T10:00:00.000Z' },
    mode: 'incremental',
    files: filesAtAggregateBound(),
  };
  const manifestBytes = Buffer.byteLength(JSON.stringify(manifest), 'utf8');

  // The exact condition that made v1.0.2 wrong: even all-ASCII content
  // serializes past the content budget once the envelope is added.
  assert.ok(
    manifestBytes > LIMITS.MAX_AGGREGATE_CONTENT_BYTES,
    'serialized body must exceed the content bound'
  );

  const result = preflight({ manifest, manifestBytes });
  assert.equal(result.aggregateContentBytes, LIMITS.MAX_AGGREGATE_CONTENT_BYTES);
  assert.equal(result.manifestBytes, manifestBytes);
});

test('preflight: escape-heavy content at the content bound still fits transport', () => {
  const count = LIMITS.MAX_AGGREGATE_CONTENT_BYTES / LIMITS.MAX_FILE_BYTES;
  const files = Array.from({ length: count }, (_, i) =>
    upsertFile(`docs/handbook/f${i}.md`, '\\'.repeat(LIMITS.MAX_FILE_BYTES))
  );
  const manifest = { mode: 'incremental', files };
  const manifestBytes = Buffer.byteLength(JSON.stringify(manifest), 'utf8');

  // Each backslash doubles, so this is the same permitted content at ~2x
  // the wire size — still inside the derived transport bound.
  assert.ok(manifestBytes > 2 * LIMITS.MAX_AGGREGATE_CONTENT_BYTES);
  const result = preflight({ manifest, manifestBytes });
  assert.equal(result.aggregateContentBytes, LIMITS.MAX_AGGREGATE_CONTENT_BYTES);
});

test('preflight: the transport bound covers worst-case JSON escape expansion', () => {
  // A C0 control character costs six bytes as \u00XX — the worst expansion
  // JSON.stringify can produce. The derived bound must still clear it.
  const worstCase = Buffer.byteLength(
    JSON.stringify('\u000b'.repeat(LIMITS.MAX_AGGREGATE_CONTENT_BYTES)),
    'utf8'
  );
  assert.ok(
    worstCase <= LIMITS.MAX_SERIALIZED_REQUEST_BYTES,
    `worst-case ${worstCase} must fit the transport bound ${LIMITS.MAX_SERIALIZED_REQUEST_BYTES}`
  );
});

test('preflight: aggregate is counted in UTF-8 bytes, not string length', () => {
  // Each euro sign is three UTF-8 bytes; the corpus is under the bound by
  // .length and over it by byte length, so a UTF-16 count would accept it.
  const perFile = Math.floor(LIMITS.MAX_FILE_BYTES / 3);
  const count = LIMITS.MAX_AGGREGATE_CONTENT_BYTES / LIMITS.MAX_FILE_BYTES + 1;
  const files = Array.from({ length: count }, (_, i) =>
    upsertFile(`docs/handbook/f${i}.md`, '€'.repeat(perFile))
  );
  const totalLength = files.reduce((sum, f) => sum + f.content.length, 0);
  assert.ok(totalLength < LIMITS.MAX_AGGREGATE_CONTENT_BYTES, 'under the bound by .length');
  assert.throws(
    () => preflight({ manifest: { mode: 'incremental', files } }),
    (err) => err.code === 'E_LIMIT_AGGREGATE_BYTES'
  );
});

test('preflight: delete entries consume no aggregate budget', () => {
  const files = [
    ...filesAtAggregateBound(),
    { path: 'docs/handbook/gone.md', action: 'delete' },
  ];
  const result = preflight({ manifest: { mode: 'incremental', files } });
  assert.equal(result.aggregateContentBytes, LIMITS.MAX_AGGREGATE_CONTENT_BYTES);
});
