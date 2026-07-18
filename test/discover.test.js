import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { discoverFullCorpus, DiscoverError } from '../src/discover.js';

/**
 * Deterministic 8-markdown-file fixture, plus a non-md file, a dot-directory
 * (excluded by default glob dot-segment semantics), a nested ".git"
 * directory (explicitly skipped by discover.js), and a symlink pointing at
 * a real included file (never followed).
 */
function buildEightFileFixture() {
  const workspace = mkdtempSync(path.join(tmpdir(), 'doc-sync-discover-'));
  const scope = 'docs/handbook';

  const mdFiles = [
    'g.md',
    'a.md',
    'h.md',
    'b.md',
    'sub/c.md',
    'sub/deep/d.md',
    'sub2/e.md',
    'sub2/f.md',
  ];
  for (const rel of mdFiles) {
    const abs = path.join(workspace, scope, rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, `# ${rel}\n`, 'utf8');
  }

  // non-md file: excluded by the default **/*.md include pattern.
  writeFileSync(path.join(workspace, scope, 'notes.txt'), 'not markdown\n', 'utf8');

  // dot-directory: not walked into a match because ** / * never match a
  // leading-dot segment (see glob.js), even though discover.js does not
  // special-case ".hidden" the way it special-cases ".git".
  mkdirSync(path.join(workspace, scope, '.hidden'), { recursive: true });
  writeFileSync(path.join(workspace, scope, '.hidden', 'i.md'), '# hidden\n', 'utf8');

  // nested .git directory: discover.js skips any directory literally named
  // ".git" at any depth.
  mkdirSync(path.join(workspace, scope, '.git'), { recursive: true });
  writeFileSync(path.join(workspace, scope, '.git', 'config'), 'not a real git dir\n', 'utf8');

  // symlink pointing at a real included file: never followed regardless of
  // name/extension.
  symlinkSync(path.join(workspace, scope, 'a.md'), path.join(workspace, scope, 'link.md'));

  return { workspace, scope, mdFiles };
}

function withFixture(fn) {
  const fixture = buildEightFileFixture();
  try {
    fn(fixture);
  } finally {
    rmSync(fixture.workspace, { recursive: true, force: true });
  }
}

test('discoverFullCorpus: default include finds exactly the 8 markdown files, sorted ascending', () => {
  withFixture(({ workspace, scope }) => {
    const results = discoverFullCorpus({
      workspace,
      pathScope: `${scope}/`,
      include: ['**/*.md'],
      exclude: [],
    });
    const paths = results.map((r) => r.path);
    const expected = [
      'docs/handbook/a.md',
      'docs/handbook/b.md',
      'docs/handbook/g.md',
      'docs/handbook/h.md',
      'docs/handbook/sub/c.md',
      'docs/handbook/sub/deep/d.md',
      'docs/handbook/sub2/e.md',
      'docs/handbook/sub2/f.md',
    ];
    assert.deepEqual(paths, expected, 'expected byte-ascending sorted paths');
    // Re-confirm sortedness independently of the expected literal above.
    const sorted = [...paths].sort();
    assert.deepEqual(paths, sorted);
    assert.equal(results.length, 8);
  });
});

test('discoverFullCorpus: symlinks are never followed even when they match include', () => {
  withFixture(({ workspace, scope }) => {
    const results = discoverFullCorpus({
      workspace,
      pathScope: `${scope}/`,
      include: ['**/*'],
      exclude: [],
    });
    const paths = results.map((r) => r.path);
    assert.ok(!paths.includes('docs/handbook/link.md'), 'symlink must be excluded from the corpus');
  });
});

test('discoverFullCorpus: nested .git directories are skipped outright', () => {
  withFixture(({ workspace, scope }) => {
    const results = discoverFullCorpus({
      workspace,
      pathScope: `${scope}/`,
      include: ['**/*'],
      exclude: [],
    });
    const paths = results.map((r) => r.path);
    assert.ok(
      !paths.some((p) => p.includes('/.git/')),
      'no path should come from inside a .git directory'
    );
  });
});

test('discoverFullCorpus: dot-directories are excluded by default glob dot-segment semantics', () => {
  withFixture(({ workspace, scope }) => {
    const results = discoverFullCorpus({
      workspace,
      pathScope: `${scope}/`,
      include: ['**/*.md'],
      exclude: [],
    });
    const paths = results.map((r) => r.path);
    assert.ok(!paths.includes('docs/handbook/.hidden/i.md'));
  });
});

test('discoverFullCorpus: include/exclude narrow the corpus', () => {
  withFixture(({ workspace, scope }) => {
    const results = discoverFullCorpus({
      workspace,
      pathScope: `${scope}/`,
      include: ['sub/**', 'sub2/**'],
      exclude: ['sub2/**'],
    });
    const paths = results.map((r) => r.path);
    assert.deepEqual(paths, ['docs/handbook/sub/c.md', 'docs/handbook/sub/deep/d.md']);
  });
});

test('discoverFullCorpus: broad include still respects non-md files but excludes symlink/.git', () => {
  withFixture(({ workspace, scope }) => {
    const results = discoverFullCorpus({
      workspace,
      pathScope: `${scope}/`,
      include: ['*.txt'],
      exclude: [],
    });
    const paths = results.map((r) => r.path);
    assert.deepEqual(paths, ['docs/handbook/notes.txt']);
  });
});

test('discoverFullCorpus: empty corpus -> E_EMPTY_CORPUS', () => {
  withFixture(({ workspace, scope }) => {
    assert.throws(
      () =>
        discoverFullCorpus({
          workspace,
          pathScope: `${scope}/`,
          include: ['**/*.nonexistent'],
          exclude: [],
        }),
      (err) => {
        assert.ok(err instanceof DiscoverError);
        assert.equal(err.code, 'E_EMPTY_CORPUS');
        return true;
      }
    );
  });
});

test('discoverFullCorpus: missing scope directory -> E_SCOPE_NOT_FOUND', () => {
  withFixture(({ workspace }) => {
    assert.throws(
      () =>
        discoverFullCorpus({
          workspace,
          pathScope: 'does/not/exist/',
          include: ['**/*.md'],
          exclude: [],
        }),
      (err) => {
        assert.ok(err instanceof DiscoverError);
        assert.equal(err.code, 'E_SCOPE_NOT_FOUND');
        return true;
      }
    );
  });
});

test('discoverFullCorpus: unsafe on-disk name -> E_PATH_UNSAFE', () => {
  const workspace = mkdtempSync(path.join(tmpdir(), 'doc-sync-discover-unsafe-'));
  try {
    const scope = 'docs/handbook';
    mkdirSync(path.join(workspace, scope), { recursive: true });
    // A space is not permitted by the server structural path rule
    // (^[A-Za-z0-9][A-Za-z0-9._/-]*$) but is a perfectly normal filename on
    // disk and matches a broad include glob.
    writeFileSync(path.join(workspace, scope, 'bad name.md'), '# bad\n', 'utf8');

    assert.throws(
      () =>
        discoverFullCorpus({
          workspace,
          pathScope: `${scope}/`,
          include: ['**/*'],
          exclude: [],
        }),
      (err) => {
        assert.ok(err instanceof DiscoverError);
        assert.equal(err.code, 'E_PATH_UNSAFE');
        assert.match(err.message, /bad name\.md/);
        return true;
      }
    );
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});
