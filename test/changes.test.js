import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, symlinkSync } from 'node:fs';
import {
  initGitRepo,
  writeRepoFile,
  commitAll,
  renameRepoFile,
  removeRepoFile,
  makeGitDep,
} from './helpers/git-fixture.js';
import { detectChanges, ChangesError } from '../src/changes.js';

const SCOPE = 'docs/handbook/';
const INCLUDE = ['**/*.md'];
const EXCLUDE = ['drafts/**'];

/**
 * Build a two-commit fixture exercising add/modify/delete/rename-in-scope/
 * rename-into-scope/rename-out-of-scope/excluded/out-of-scope-filtered all
 * in one diff, per the architecture-spec.md rename semantics.
 */
function buildFixture() {
  const repo = initGitRepo();

  writeRepoFile(repo, 'docs/handbook/existing-modify.md', '# v1\nsome stable content for similarity\n');
  writeRepoFile(repo, 'docs/handbook/existing-delete.md', '# delete me\n');
  writeRepoFile(repo, 'docs/handbook/rename-in-old.md', '# rename in scope\nkeeps its content\n');
  writeRepoFile(repo, 'docs/handbook/rename-out-old.md', '# rename out of scope\nkeeps its content too\n');
  writeRepoFile(repo, 'outside/rename-into-old.md', '# rename into scope\nalso keeps its content\n');
  writeRepoFile(repo, 'outside/existing-outside.md', '# never in scope\n');
  const base = commitAll(repo, 'initial');

  writeRepoFile(repo, 'docs/handbook/new.md', '# brand new\n');
  writeRepoFile(repo, 'docs/handbook/existing-modify.md', '# v2 modified\nsome stable content for similarity\n');
  removeRepoFile(repo, 'docs/handbook/existing-delete.md');
  renameRepoFile(repo, 'docs/handbook/rename-in-old.md', 'docs/handbook/rename-in-new.md');
  renameRepoFile(repo, 'docs/handbook/rename-out-old.md', 'outside/rename-out-new.md');
  renameRepoFile(repo, 'outside/rename-into-old.md', 'docs/handbook/rename-into-new.md');
  writeRepoFile(repo, 'outside/existing-outside.md', '# modified but never in scope\n');
  writeRepoFile(repo, 'docs/handbook/drafts/excluded.md', '# excluded by pattern\n');
  writeRepoFile(repo, 'docs/handbook/data.json', '{"not":"markdown"}');
  const head = commitAll(repo, 'second');

  return { repo, base, head };
}

function withFixture(fn) {
  const { repo, base, head } = buildFixture();
  try {
    fn({ repo, base, head, git: makeGitDep(repo) });
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
}

test('detectChanges: add/modify/delete/rename-in/rename-into/rename-out, excluded+non-matching filtered, sorted', () => {
  withFixture(({ repo, base, head, git }) => {
    const { entries, base: gotBase, head: gotHead } = detectChanges({
      workspace: repo,
      pathScope: SCOPE,
      include: INCLUDE,
      exclude: EXCLUDE,
      baseSha: base,
      headSha: head,
      git,
    });

    assert.equal(gotBase, base);
    assert.equal(gotHead, head);

    const byPath = Object.fromEntries(entries.map((e) => [e.path, e]));

    const expectedPaths = [
      'docs/handbook/existing-delete.md',
      'docs/handbook/existing-modify.md',
      'docs/handbook/new.md',
      'docs/handbook/rename-in-new.md',
      'docs/handbook/rename-in-old.md',
      'docs/handbook/rename-into-new.md',
      'docs/handbook/rename-out-old.md',
    ];
    assert.deepEqual(
      entries.map((e) => e.path),
      expectedPaths,
      'entries must be sorted ascending by path and contain exactly the expected set'
    );

    assert.equal(byPath['docs/handbook/new.md'].status, 'added');
    assert.equal(byPath['docs/handbook/new.md'].renamedFrom, null);

    assert.equal(byPath['docs/handbook/existing-modify.md'].status, 'modified');

    assert.equal(byPath['docs/handbook/existing-delete.md'].status, 'deleted');
    assert.equal(byPath['docs/handbook/existing-delete.md'].absPath, null);
    assert.equal(byPath['docs/handbook/existing-delete.md'].size, null);

    // rename-in-scope: delete-old + renamed-with-renamedFrom.
    assert.equal(byPath['docs/handbook/rename-in-old.md'].status, 'deleted');
    assert.equal(byPath['docs/handbook/rename-in-old.md'].renamedFrom, null);
    assert.equal(byPath['docs/handbook/rename-in-new.md'].status, 'renamed');
    assert.equal(byPath['docs/handbook/rename-in-new.md'].renamedFrom, 'docs/handbook/rename-in-old.md');

    // rename-into-scope: plain added, no renamedFrom (source was never ours).
    assert.equal(byPath['docs/handbook/rename-into-new.md'].status, 'added');
    assert.equal(byPath['docs/handbook/rename-into-new.md'].renamedFrom, null);

    // rename-out-of-scope: delete only (destination is none of our concern).
    assert.equal(byPath['docs/handbook/rename-out-old.md'].status, 'deleted');
    assert.equal(byPath['docs/handbook/rename-out-old.md'].renamedFrom, null);

    // Excluded pattern and non-matching-include additions never appear.
    assert.ok(!('docs/handbook/drafts/excluded.md' in byPath));
    assert.ok(!('docs/handbook/data.json' in byPath));
    // Entirely out-of-scope modification never appears.
    assert.ok(!('outside/existing-outside.md' in byPath));
  });
});

test('detectChanges: no changes in scope -> empty entries array', () => {
  withFixture(({ repo, head, git }) => {
    const { entries } = detectChanges({
      workspace: repo,
      pathScope: SCOPE,
      include: INCLUDE,
      exclude: EXCLUDE,
      baseSha: head,
      headSha: head,
      git,
    });
    assert.deepEqual(entries, []);
  });
});

test('detectChanges: missing base (null) -> E_BASE_MISSING', () => {
  withFixture(({ repo, head, git }) => {
    assert.throws(
      () =>
        detectChanges({
          workspace: repo,
          pathScope: SCOPE,
          include: INCLUDE,
          exclude: EXCLUDE,
          baseSha: null,
          headSha: head,
          git,
        }),
      (err) => {
        assert.ok(err instanceof ChangesError);
        assert.equal(err.code, 'E_BASE_MISSING');
        return true;
      }
    );
  });
});

test('detectChanges: unresolvable base sha -> E_BASE_UNRESOLVABLE', () => {
  withFixture(({ repo, head, git }) => {
    const bogusSha = 'f'.repeat(40);
    assert.throws(
      () =>
        detectChanges({
          workspace: repo,
          pathScope: SCOPE,
          include: INCLUDE,
          exclude: EXCLUDE,
          baseSha: bogusSha,
          headSha: head,
          git,
        }),
      (err) => {
        assert.ok(err instanceof ChangesError);
        assert.equal(err.code, 'E_BASE_UNRESOLVABLE');
        return true;
      }
    );
  });
});

test('detectChanges: a changed path that is a symlink at head is skipped (never followed)', () => {
  const repo = initGitRepo();
  try {
    writeRepoFile(repo, 'docs/handbook/real.md', '# real\n');
    writeRepoFile(repo, 'target.md', '# outside-scope symlink target\n');
    const base = commitAll(repo, 'initial');

    symlinkSync('../../target.md', `${repo}/docs/handbook/linked.md`);
    writeRepoFile(repo, 'docs/handbook/real.md', '# real v2\n');
    const head = commitAll(repo, 'add symlink + modify');

    const { entries } = detectChanges({
      workspace: repo,
      pathScope: SCOPE,
      include: INCLUDE,
      exclude: [],
      baseSha: base,
      headSha: head,
      git: makeGitDep(repo),
    });

    assert.deepEqual(
      entries.map((e) => e.path),
      ['docs/handbook/real.md'],
      'symlinked path must be skipped; only the real modified file remains'
    );
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
