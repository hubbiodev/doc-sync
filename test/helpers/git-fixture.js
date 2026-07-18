// Temp git repo builder for changes.js / main.js tests. Every repo is
// created under a unique os.tmpdir() mkdtemp directory; callers are
// responsible for removing it (fs.rm(..., {recursive: true, force: true}))
// in a t.after()/finally block.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

/**
 * Create a fresh git repo in a unique temp directory with a deterministic
 * local identity (no dependency on global git config).
 * @returns {string} absolute path to the repo root
 */
export function initGitRepo() {
  const dir = mkdtempSync(path.join(tmpdir(), 'doc-sync-git-'));
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'user.email', 'test@example.invalid']);
  git(dir, ['config', 'user.name', 'Test User']);
  git(dir, ['config', 'commit.gpgsign', 'false']);
  return dir;
}

/** Write a file (creating parent directories) relative to a repo root. */
export function writeRepoFile(repoDir, relPath, content) {
  const abs = path.join(repoDir, relPath);
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, content, 'utf8');
  return abs;
}

/** `git add -A && git commit -m message`, returning the new commit SHA. */
export function commitAll(repoDir, message) {
  git(repoDir, ['add', '-A']);
  git(repoDir, ['commit', '-q', '-m', message, '--allow-empty']);
  return git(repoDir, ['rev-parse', 'HEAD']);
}

/** `git mv` a tracked file, for producing clean rename diffs. */
export function renameRepoFile(repoDir, fromRel, toRel) {
  const abs = path.join(repoDir, toRel);
  mkdirSync(path.dirname(abs), { recursive: true });
  git(repoDir, ['mv', fromRel, toRel]);
}

/** Delete a tracked file via `git rm`. */
export function removeRepoFile(repoDir, relPath) {
  git(repoDir, ['rm', '-q', relPath]);
}

/** Return the current HEAD SHA. */
export function headSha(repoDir) {
  return git(repoDir, ['rev-parse', 'HEAD']);
}

/** Expose the raw git() helper for tests that need arbitrary plumbing. */
export function gitRun(repoDir, args) {
  return git(repoDir, args);
}

/** A `{git}` dependency compatible with changes.js's injected git shape. */
export function makeGitDep(repoDir) {
  return (args) => execFileSync('git', args, { cwd: repoDir, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
}
