// Incremental-mode change/rename detection via `git diff --name-status`.
//
// This module never falls back to full mode on its own — any condition it
// cannot resolve deterministically (unresolvable base, malformed diff
// output, a file missing from a supposedly-head checkout, duplicate
// resulting paths) is a hard error the caller must surface.

import { execFileSync } from 'node:child_process';
import { lstatSync } from 'node:fs';
import path from 'node:path';
import { compileGlob, matchAny } from './glob.js';

/** Typed error thrown by detectChanges(). */
export class ChangesError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ChangesError';
    this.code = code;
  }
}

// Server structural path rule (server-contract-addendum.md) — identical to
// the one discover.js enforces on discovered paths.
const STRUCTURAL_PATH_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
const MAX_PATH_LENGTH = 300;

function assertStructurallySafePath(p, label) {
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
    throw new ChangesError(
      'E_PATH_UNSAFE',
      `${label} ${JSON.stringify(p)} violates the server structural path rule: ${violations.join('; ')}.`
    );
  }
}

/**
 * Default `git` invocation factory: runs `git <args>` in `workspace` and
 * returns raw stdout (not trimmed — callers that need `-z` records need the
 * exact bytes). Large diffs are tolerated via a generous maxBuffer.
 * @param {string} workspace
 * @returns {(args: string[]) => string}
 */
export function makeGit(workspace) {
  return (args) => execFileSync('git', args, { cwd: workspace, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
}

/** True if `fullPath` (repo-relative) is inside `scopePrefix` and passes include/exclude. */
function inScopeAndIncluded(fullPath, scopePrefix, includeMatchers, excludeMatchers) {
  if (scopePrefix) {
    if (!fullPath.startsWith(scopePrefix)) return false;
  }
  const rel = scopePrefix ? fullPath.slice(scopePrefix.length) : fullPath;
  if (!rel) return false;
  if (!matchAny(includeMatchers, rel)) return false;
  if (matchAny(excludeMatchers, rel)) return false;
  return true;
}

/**
 * Parse `git diff --name-status --find-renames -z` output into raw status
 * records. NUL-separated: `A`/`M`/`T`/`D` records are `[status, path]`;
 * `R`/`C` records (with a similarity score suffix on the status, e.g.
 * `R100`) are `[status, oldPath, newPath]`.
 * @param {string} raw
 * @returns {Array<{code: string, path?: string, oldPath?: string, newPath?: string}>}
 */
function parseNameStatusZ(raw) {
  const tokens = raw.split('\0');
  if (tokens.length > 0 && tokens[tokens.length - 1] === '') tokens.pop(); // trailing NUL

  const records = [];
  let i = 0;
  while (i < tokens.length) {
    const status = tokens[i++];
    if (status === undefined || status.length === 0) {
      throw new ChangesError('E_GIT_FAILED', 'Malformed `git diff --name-status -z` output: empty status token.');
    }
    const code = status[0];
    if (code === 'R' || code === 'C') {
      const oldPath = tokens[i++];
      const newPath = tokens[i++];
      if (oldPath === undefined || newPath === undefined) {
        throw new ChangesError(
          'E_GIT_FAILED',
          `Malformed \`git diff --name-status -z\` output: rename/copy record "${status}" is missing its old/new path.`
        );
      }
      records.push({ code, oldPath, newPath });
    } else {
      const p = tokens[i++];
      if (p === undefined) {
        throw new ChangesError(
          'E_GIT_FAILED',
          `Malformed \`git diff --name-status -z\` output: status "${status}" is missing its path.`
        );
      }
      records.push({ code, path: p });
    }
  }
  return records;
}

/**
 * @param {{workspace: string, pathScope: string, include: string[], exclude: string[], baseSha: string|null, headSha: string, git: (args: string[]) => string}} args
 * @returns {{entries: Array<{path: string, status: 'added'|'modified'|'deleted'|'renamed', renamedFrom: string|null, absPath: string|null, size: number|null}>, base: string, head: string}}
 */
export function detectChanges({ workspace, pathScope, include, exclude, baseSha, headSha, git }) {
  if (!baseSha) {
    throw new ChangesError(
      'E_BASE_MISSING',
      'No base revision was supplied for incremental mode (rule: detectChanges requires an explicit ' +
        'base-sha; measured: none; remediation: the caller must derive a base from the push event or the ' +
        '"base-sha" input before calling detectChanges — this module never guesses a base).'
    );
  }
  if (!headSha) {
    throw new ChangesError(
      'E_GIT_FAILED',
      'No head revision was supplied for incremental mode (headSha is required to resolve on-disk file state).'
    );
  }

  try {
    git(['rev-parse', '--verify', '--quiet', `${baseSha}^{commit}`]);
  } catch {
    throw new ChangesError(
      'E_BASE_UNRESOLVABLE',
      `base-sha ${JSON.stringify(baseSha)} does not resolve to a commit in this checkout (rule: the base ` +
        'commit must be present in local history; remediation: ensure full history is available ' +
        '(actions/checkout with fetch-depth: 0) or pass a valid "base-sha").'
    );
  }

  let rawDiff;
  try {
    rawDiff = git(['diff', '--name-status', '--find-renames', '-z', baseSha, headSha, '--', pathScope]);
  } catch (err) {
    throw new ChangesError(
      'E_GIT_FAILED',
      `\`git diff\` failed for base ${JSON.stringify(baseSha)} → head ${JSON.stringify(headSha)} under ` +
        `path-scope ${JSON.stringify(pathScope)} (${err.message || err}).`
    );
  }

  const scopePrefix = pathScope && !pathScope.endsWith('/') ? `${pathScope}/` : pathScope || '';
  const includeMatchers = include.map(compileGlob);
  const excludeMatchers = exclude.map(compileGlob);
  const inScope = (p) => inScopeAndIncluded(p, scopePrefix, includeMatchers, excludeMatchers);

  const records = rawDiff.length === 0 ? [] : parseNameStatusZ(rawDiff);

  const entries = [];
  for (const rec of records) {
    const code = rec.code[0];
    if (code === 'A') {
      entries.push({ path: rec.path, status: 'added', renamedFrom: null });
    } else if (code === 'M' || code === 'T') {
      entries.push({ path: rec.path, status: 'modified', renamedFrom: null });
    } else if (code === 'D') {
      entries.push({ path: rec.path, status: 'deleted', renamedFrom: null });
    } else if (code === 'C') {
      // Copy: treated as a plain add of the new path (source is untouched).
      entries.push({ path: rec.newPath, status: 'added', renamedFrom: null });
    } else if (code === 'R') {
      const oldIn = inScope(rec.oldPath);
      const newIn = inScope(rec.newPath);
      if (oldIn && newIn) {
        entries.push({ path: rec.oldPath, status: 'deleted', renamedFrom: null });
        entries.push({ path: rec.newPath, status: 'renamed', renamedFrom: rec.oldPath });
      } else if (!oldIn && newIn) {
        // Rename INTO scope from outside: the old path was never tracked
        // by us, so this is indistinguishable from a fresh add.
        entries.push({ path: rec.newPath, status: 'added', renamedFrom: null });
      } else if (oldIn && !newIn) {
        // Rename OUT of scope: the old path must be archived; the new
        // path is none of our concern.
        entries.push({ path: rec.oldPath, status: 'deleted', renamedFrom: null });
      }
      // else: neither side in scope — nothing to do.
    } else {
      throw new ChangesError(
        'E_GIT_FAILED',
        `Unrecognized \`git diff --name-status\` status code ${JSON.stringify(rec.code)}; expected one of ` +
          'A/M/T/D/R*/C*.'
      );
    }
  }

  // Apply the include/exclude filter to every resulting entry path. `git
  // diff -- pathScope` only filters by directory prefix, not by our glob
  // patterns, so A/M/T/D/C entries still need this pass; rename entries
  // were already scoped above but re-checking here is cheap and defensive.
  const filtered = entries.filter((e) => inScope(e.path));

  const seen = new Set();
  for (const e of filtered) {
    if (seen.has(e.path)) {
      throw new ChangesError(
        'E_GIT_FAILED',
        `Duplicate resulting path ${JSON.stringify(e.path)} after change detection (this would be rejected ` +
          'whole-manifest by the server; likely an overlapping include/exclude pattern or an unexpected ' +
          'diff shape).'
      );
    }
    seen.add(e.path);
  }

  const resolved = filtered.map((e) => {
    assertStructurallySafePath(e.path, 'Changed path');
    if (e.renamedFrom) assertStructurallySafePath(e.renamedFrom, 'renamedFrom path');

    if (e.status === 'deleted') {
      return { ...e, absPath: null, size: null };
    }

    const absPath = path.join(workspace, e.path);
    let st;
    try {
      st = lstatSync(absPath);
    } catch (err) {
      throw new ChangesError(
        'E_GIT_FAILED',
        `Changed file ${JSON.stringify(e.path)} (status "${e.status}") is missing on disk at ` +
          `${JSON.stringify(absPath)} (${err.message || err}); the workspace checkout must be at head ` +
          `(${JSON.stringify(headSha)}) for incremental mode to read file contents.`
      );
    }
    // Symlinks are never followed (matching full-mode discovery): a changed
    // path that is a symlink at head is skipped rather than read through.
    if (st.isSymbolicLink()) return null;
    return { ...e, absPath, size: st.size };
  }).filter(Boolean);

  resolved.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  return { entries: resolved, base: baseSha, head: headSha };
}
