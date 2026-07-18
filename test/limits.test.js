import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LIMITS, preflight, LimitError } from '../src/limits.js';

function upsertFile(path, content = '# x') {
  return { path, action: 'upsert', contentHash: 'a'.repeat(64), content };
}

test('LIMITS: exact numeric values (fails on any drift from the server contract)', () => {
  assert.equal(LIMITS.MAX_FILES, 16);
  assert.equal(LIMITS.MAX_FILE_BYTES, 262144);
  assert.equal(LIMITS.MAX_REQUEST_BYTES, 1048576);
  assert.equal(LIMITS.MAX_FULL_RECONCILIATION_SCOPE, 64);
});

test('preflight: more than 16 files -> E_LIMIT_FILES', () => {
  const files = Array.from({ length: 17 }, (_, i) => upsertFile(`docs/handbook/f${i}.md`));
  const manifest = { mode: 'incremental', files };
  assert.throws(
    () => preflight({ manifest, manifestBytes: 100 }),
    (err) => {
      assert.ok(err instanceof LimitError);
      assert.equal(err.code, 'E_LIMIT_FILES');
      assert.equal(err.limitName, 'maximum files per manifest');
      assert.equal(err.measured, 17);
      assert.equal(err.supported, LIMITS.MAX_FILES);
      assert.ok(err.remediation && err.remediation.length > 0);
      return true;
    }
  );
});

test('preflight: exactly 16 files does not throw E_LIMIT_FILES', () => {
  const files = Array.from({ length: 16 }, (_, i) => upsertFile(`docs/handbook/f${i}.md`));
  const manifest = { mode: 'incremental', files };
  const result = preflight({ manifest, manifestBytes: 100 });
  assert.equal(result.fileCount, 16);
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

test('preflight: warnings array is empty on a small, well-under-limits full-mode manifest', () => {
  const files = Array.from({ length: 3 }, (_, i) => upsertFile(`docs/handbook/f${i}.md`));
  const manifest = { mode: 'full', files };
  const result = preflight({ manifest, manifestBytes: 500 });
  assert.deepEqual(result.warnings, []);
});

// --- KNOWN LIMITATION -----------------------------------------------------
//
// TODO(worker5): architecture-spec.md and server-contract-addendum.md both
// describe LIMITS.MAX_FULL_RECONCILIATION_SCOPE (64) as a distinct,
// independently-reachable full-mode check (E_LIMIT_SCOPE), with a warning
// at >48 files (SCOPE_WARN_THRESHOLD = 64 * 0.75). But in src/limits.js the
// `fileCount > LIMITS.MAX_FILES` (16) check runs FIRST and unconditionally
// (lines ~51-63), before the full-mode scope check (lines ~105-118) and the
// warning (lines ~120-125) are ever reached. Since MAX_FILES (16) is smaller
// than MAX_FULL_RECONCILIATION_SCOPE (64) and its warn threshold (48), any
// manifest with fileCount > 16 already throws E_LIMIT_FILES — the
// E_LIMIT_SCOPE branch and the >48-file warning are therefore dead code
// under the CURRENT limit values. This is plausibly intentional
// forward-compatible dead code (the code comments note "support for larger
// corpora arrives in a later server release", i.e. MAX_FILES is expected to
// rise above 64 eventually) rather than a functional bug, but it means
// E_LIMIT_SCOPE and the approaching-cap warning cannot be exercised via
// preflight() today. This test documents CURRENT behavior only (E_LIMIT_FILES
// wins) rather than asserting the spec's described E_LIMIT_SCOPE/warning
// behavior, which is unreachable as shipped. Reported to the coordinator —
// not fixed here (read-only integration).
test('preflight: [KNOWN LIMITATION] full-mode file counts above 64 hit E_LIMIT_FILES, not E_LIMIT_SCOPE, because MAX_FILES (16) is smaller and checked first', () => {
  const files = Array.from({ length: 65 }, (_, i) => upsertFile(`docs/handbook/f${i}.md`));
  const manifest = { mode: 'full', files };
  assert.throws(
    () => preflight({ manifest, manifestBytes: 100 }),
    (err) => {
      assert.ok(err instanceof LimitError);
      assert.equal(err.code, 'E_LIMIT_FILES', 'E_LIMIT_SCOPE is unreachable while MAX_FILES < MAX_FULL_RECONCILIATION_SCOPE');
      return true;
    }
  );
});
