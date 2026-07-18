import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compileGlob, matchAny, GlobError } from '../src/glob.js';

function matches(pattern, relPath) {
  return compileGlob(pattern)(relPath);
}

// --- ** semantics ----------------------------------------------------------

test('glob: "**/x" matches "x" (zero leading segments)', () => {
  assert.equal(matches('**/x', 'x'), true);
});

test('glob: "**/x" matches "a/x" and "a/b/x"', () => {
  assert.equal(matches('**/x', 'a/x'), true);
  assert.equal(matches('**/x', 'a/b/x'), true);
});

test('glob: "a/**/b" matches "a/b" (zero middle segments)', () => {
  assert.equal(matches('a/**/b', 'a/b'), true);
});

test('glob: "a/**/b" matches "a/c/b" and "a/c/d/b"', () => {
  assert.equal(matches('a/**/b', 'a/c/b'), true);
  assert.equal(matches('a/**/b', 'a/c/d/b'), true);
});

test('glob: "a/**" matches "a/b" and "a/b/c"', () => {
  assert.equal(matches('a/**', 'a/b'), true);
  assert.equal(matches('a/**', 'a/b/c'), true);
});

test('glob: bare "**" matches any non-empty relative path', () => {
  assert.equal(matches('**', 'a'), true);
  assert.equal(matches('**', 'a/b/c'), true);
});

test('glob: "**/*.md" matches nested markdown files', () => {
  assert.equal(matches('**/*.md', 'readme.md'), true);
  assert.equal(matches('**/*.md', 'guides/deep/nested.md'), true);
  assert.equal(matches('**/*.md', 'notes.txt'), false);
});

// --- single-segment * and ? -------------------------------------------------

test('glob: "*" matches within a single segment only, never crosses "/"', () => {
  assert.equal(matches('*', 'a'), true);
  assert.equal(matches('*', 'a.md'), true);
  assert.equal(matches('*', 'a/b'), false);
});

test('glob: "*.md" matches only the last segment shape', () => {
  assert.equal(matches('*.md', 'readme.md'), true);
  assert.equal(matches('*.md', 'guides/readme.md'), false);
});

test('glob: "?" matches exactly one character within a segment', () => {
  assert.equal(matches('a?.md', 'a1.md'), true);
  assert.equal(matches('a?.md', 'ab.md'), true);
  assert.equal(matches('a?.md', 'a.md'), false);
  assert.equal(matches('a?.md', 'a12.md'), false);
});

test('glob: "?" never crosses a "/"', () => {
  assert.equal(matches('a?b', 'a/b'), false);
});

// --- dotfile / literal-dot semantics ----------------------------------------

test('glob: "*" does not match a leading-dot segment (dotfiles excluded)', () => {
  assert.equal(matches('*', '.env'), false);
  assert.equal(matches('*.md', '.hidden.md'), false);
});

test('glob: "**" does not descend into or match leading-dot segments', () => {
  assert.equal(matches('**/*.md', '.hidden/notes.md'), false);
  assert.equal(matches('**/*.md', '.env.md'), false);
});

test('glob: a literal leading dot in the pattern matches dotfiles', () => {
  assert.equal(matches('.env', '.env'), true);
  assert.equal(matches('.config/*', '.config/settings.md'), true);
});

// --- literal / escaping -------------------------------------------------------

test('glob: regex metacharacters in a pattern are matched literally', () => {
  assert.equal(matches('a+b.md', 'a+b.md'), true);
  assert.equal(matches('a+b.md', 'aab.md'), false);
  assert.equal(matches('file(1).md', 'file(1).md'), true);
});

// --- matchAny ------------------------------------------------------------------

test('matchAny: true if any matcher matches, false if none do', () => {
  const matchers = ['**/*.md', '**/*.txt'].map(compileGlob);
  assert.equal(matchAny(matchers, 'a/b.md'), true);
  assert.equal(matchAny(matchers, 'a/b.txt'), true);
  assert.equal(matchAny(matchers, 'a/b.json'), false);
});

test('matchAny: false for an empty matcher list', () => {
  assert.equal(matchAny([], 'anything'), false);
});

// --- invalid patterns ----------------------------------------------------------

function expectInvalidPattern(pattern) {
  assert.throws(
    () => compileGlob(pattern),
    (err) => {
      assert.ok(err instanceof GlobError);
      assert.equal(err.code, 'E_PATTERN_INVALID');
      return true;
    }
  );
}

test('glob: empty pattern is invalid', () => {
  expectInvalidPattern('');
});

test('glob: absolute pattern (leading "/") is invalid', () => {
  expectInvalidPattern('/abs/path.md');
});

test('glob: ".." traversal segment is invalid', () => {
  expectInvalidPattern('a/../b.md');
});

test('glob: backslashes are invalid', () => {
  expectInvalidPattern('a\\b.md');
});

test('glob: control characters are invalid', () => {
  expectInvalidPattern('a\x01b.md');
});
