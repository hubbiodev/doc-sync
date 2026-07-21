import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LIMITS, preflight, LimitError } from '../src/limits.js';

function upsertFile(path, content = '# x') {
  return { path, action: 'upsert', contentHash: 'a'.repeat(64), content };
}

test('LIMITS: exact numeric values (fails on any drift from the server contract)', () => {
  assert.equal(LIMITS.MAX_FILES, 64);
  assert.equal(LIMITS.MAX_FILE_BYTES, 262144);
  assert.equal(LIMITS.MAX_REQUEST_BYTES, 2097152);
  assert.equal(LIMITS.MAX_FULL_RECONCILIATION_SCOPE, 64);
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

test('preflight: exactly MAX_REQUEST_BYTES does not throw E_LIMIT_REQUEST_BYTES', () => {
  const manifest = { mode: 'incremental', files: [upsertFile('docs/handbook/a.md')] };
  const result = preflight({ manifest, manifestBytes: LIMITS.MAX_REQUEST_BYTES });
  assert.equal(result.manifestBytes, LIMITS.MAX_REQUEST_BYTES);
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
  const oversizedBytes = LIMITS.MAX_REQUEST_BYTES + 1;
  assert.throws(
    () => preflight({ manifest, manifestBytes: oversizedBytes }),
    (err) => {
      assert.ok(err instanceof LimitError);
      assert.equal(err.code, 'E_LIMIT_REQUEST_BYTES');
      assert.equal(err.limitName, 'maximum request size');
      assert.equal(err.measured, oversizedBytes);
      assert.equal(err.supported, LIMITS.MAX_REQUEST_BYTES);
      return true;
    }
  );
});

// Limit messages are surfaced verbatim to users, so every threshold they
// quote must be interpolated from LIMITS rather than written out by hand —
// a hardcoded unit silently goes stale the next time a limit moves.
test('preflight: limit messages quote the live limit and hardcode no unit that could drift', () => {
  const cases = [
    () => preflight({ manifest: { mode: 'incremental', files: [] }, manifestBytes: LIMITS.MAX_REQUEST_BYTES + 1 }),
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
