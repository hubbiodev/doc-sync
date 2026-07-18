// Full-mode corpus discovery: recursively walk `workspace/pathScope`,
// collecting regular files that match `include` and not `exclude`.
//
// Symlinks (file or directory) are never followed — `lstat`/`withFileTypes`
// is used throughout so a symlinked file or directory is detected and
// skipped without ever being stat'd through to its target. `.git` directories
// are skipped outright (never part of a documentation corpus and can be
// large/binary).

import { readdirSync, statSync, lstatSync } from 'node:fs';
import path from 'node:path';
import { compileGlob, matchAny } from './glob.js';

/** Typed error thrown by discoverFullCorpus(). */
export class DiscoverError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'DiscoverError';
    this.code = code;
  }
}

// Server structural path rule (server-contract-addendum.md): the same rule
// changes.js validates surviving diff paths against.
const STRUCTURAL_PATH_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
const MAX_PATH_LENGTH = 300;

/**
 * Validate a repo-relative path against the server's structural path rule.
 * Throws DiscoverError E_PATH_UNSAFE naming the exact path and the
 * violated rule.
 * @param {string} p
 */
function assertStructurallySafePath(p) {
  const violations = [];
  if (!STRUCTURAL_PATH_RE.test(p)) {
    violations.push(`must match ${STRUCTURAL_PATH_RE} (alphanumeric-start, then letters/digits/./_/-//)`);
  }
  if (p.length > MAX_PATH_LENGTH) {
    violations.push(`must be at most ${MAX_PATH_LENGTH} characters (measured ${p.length})`);
  }
  if (p.includes('//')) {
    violations.push('must not contain a "//" empty segment');
  }
  if (p.split('/').some((seg) => seg === '..')) {
    violations.push('must not contain a ".." segment');
  }
  if (violations.length > 0) {
    throw new DiscoverError(
      'E_PATH_UNSAFE',
      `Discovered path ${JSON.stringify(p)} violates the server structural path rule: ${violations.join('; ')}.`
    );
  }
}

/** Join a repo-relative scope prefix and a relative-within-scope path. */
function joinRepoRelative(pathScope, rel) {
  if (!pathScope) return rel;
  return pathScope.endsWith('/') ? `${pathScope}${rel}` : `${pathScope}/${rel}`;
}

/**
 * Recursively collect regular files under `dir`, pushing
 * `{relFromScope, absPath, size}` for each. Never follows symlinks; skips
 * `.git` directories.
 * @param {string} dir absolute directory being walked
 * @param {string} relPrefix POSIX path of `dir` relative to the scope root
 * @param {Array<{relFromScope: string, absPath: string, size: number}>} out
 */
function walk(dir, relPrefix, out) {
  let dirents;
  try {
    dirents = readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    throw new DiscoverError(
      'E_SCOPE_NOT_FOUND',
      `Unable to read directory ${JSON.stringify(dir)} while discovering the corpus (${err.message || err}).`
    );
  }

  for (const dirent of dirents) {
    const absChild = path.join(dir, dirent.name);
    const relChild = relPrefix ? `${relPrefix}/${dirent.name}` : dirent.name;

    // Determine symlink-ness without following it, regardless of what the
    // dirent type reports (withFileTypes already reflects lstat, but be
    // explicit for clarity and portability).
    let lst;
    try {
      lst = lstatSync(absChild);
    } catch {
      continue; // vanished between readdir and lstat; nothing to record
    }
    if (lst.isSymbolicLink()) continue; // never follow symlinks (file or dir)

    if (lst.isDirectory()) {
      if (dirent.name === '.git') continue;
      walk(absChild, relChild, out);
      continue;
    }

    if (lst.isFile()) {
      out.push({ relFromScope: relChild, absPath: absChild, size: lst.size });
    }
    // other types (sockets, devices, fifos) are silently ignored
  }
}

/**
 * @param {{workspace: string, pathScope: string, include: string[], exclude: string[]}} args
 * @returns {Array<{path: string, absPath: string, size: number}>} sorted ascending by codepoint on `path`
 */
export function discoverFullCorpus({ workspace, pathScope, include, exclude }) {
  const scopeDir = pathScope ? path.join(workspace, pathScope) : workspace;

  let scopeStat;
  try {
    scopeStat = statSync(scopeDir);
  } catch {
    throw new DiscoverError(
      'E_SCOPE_NOT_FOUND',
      `path-scope directory ${JSON.stringify(scopeDir)} does not exist (rule: path-scope must be a real, ` +
        'checked-out directory; remediation: check the "path-scope" input and that a checkout step ' +
        '(e.g. actions/checkout) ran before this action).'
    );
  }
  if (!scopeStat.isDirectory()) {
    throw new DiscoverError(
      'E_SCOPE_NOT_FOUND',
      `path-scope ${JSON.stringify(scopeDir)} exists but is not a directory (remediation: check the ` +
        '"path-scope" input and that a checkout step ran before this action).'
    );
  }

  const raw = [];
  walk(scopeDir, '', raw);

  const includeMatchers = include.map(compileGlob);
  const excludeMatchers = exclude.map(compileGlob);

  const results = [];
  for (const { relFromScope, absPath, size } of raw) {
    if (!matchAny(includeMatchers, relFromScope)) continue;
    if (matchAny(excludeMatchers, relFromScope)) continue;

    const repoRelativePath = joinRepoRelative(pathScope, relFromScope);
    assertStructurallySafePath(repoRelativePath);
    results.push({ path: repoRelativePath, absPath, size });
  }

  if (results.length === 0) {
    throw new DiscoverError(
      'E_EMPTY_CORPUS',
      `No files matched under path-scope ${JSON.stringify(pathScope)} (rule: full mode requires at least one ` +
        'included file; remediation: check the "include"/"exclude" patterns, confirm files exist under ' +
        'path-scope, or switch "mode" to "incremental" if that is intended).'
    );
  }

  results.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return results;
}
