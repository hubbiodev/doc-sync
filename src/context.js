import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const ALL_ZEROS_SHA = /^(0{40}|0{64})$/; // SHA-1 and SHA-256 branch-creation sentinels

/**
 * Default git invocation: runs `git <args>` in `cwd` and returns trimmed
 * stdout. Injected as `{git}` so tests can substitute a fake.
 * @param {string[]} args
 * @param {string} cwd
 * @returns {string}
 */
function defaultGit(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

/**
 * Derive the GitHub Actions run context needed to build a manifest. Never
 * substitutes for server-side binding authority — this is descriptive
 * metadata only.
 * @param {NodeJS.ProcessEnv} env
 * @param {{git?: (args: string[], cwd: string) => string}} [deps]
 */
export function deriveContext(env, { git } = {}) {
  const gitFn = git || defaultGit;

  const repository = env.GITHUB_REPOSITORY || '';
  if (!repository) {
    throw new Error(
      'GITHUB_REPOSITORY is not set. This action must run inside a GitHub Actions job ' +
        '(it is normally provided automatically by the runner).'
    );
  }

  const ref = env.GITHUB_REF || '';
  const revision = env.GITHUB_SHA || '';
  if (!revision) {
    throw new Error(
      'GITHUB_SHA is not set. This action must run inside a GitHub Actions job ' +
        '(it is normally provided automatically by the runner).'
    );
  }

  const serverUrl = env.GITHUB_SERVER_URL || '';
  const workspace = env.GITHUB_WORKSPACE || process.cwd();

  let revisionTimestamp;
  try {
    revisionTimestamp = gitFn(['show', '-s', '--format=%cI', revision], workspace);
  } catch (err) {
    throw new Error(
      `Unable to read the commit timestamp for ${revision} via "git show" (${err.message || err}). ` +
        'Ensure the checkout step ran before this action and the revision exists in the local history.'
    );
  }

  const eventBefore = readEventBefore(env);
  const actionRef = env.GITHUB_ACTION_REF || '';
  const actionRepository = env.GITHUB_ACTION_REPOSITORY || '';

  return {
    repository,
    ref,
    revision,
    revisionTimestamp,
    serverUrl,
    workspace,
    eventBefore,
    actionRef,
    actionRepository,
  };
}

/**
 * Read the push event's `.before` SHA from GITHUB_EVENT_PATH, treating a
 * missing file, unparseable JSON, missing field, or the all-zeros sentinel
 * (used by GitHub for branch-creation events) as "no usable base" → null.
 * @param {NodeJS.ProcessEnv} env
 * @returns {string|null}
 */
function readEventBefore(env) {
  const eventPath = env.GITHUB_EVENT_PATH;
  if (!eventPath) return null;

  let raw;
  try {
    raw = readFileSync(eventPath, 'utf8');
  } catch {
    return null;
  }

  let event;
  try {
    event = JSON.parse(raw);
  } catch {
    return null;
  }

  const before = event && typeof event.before === 'string' ? event.before : null;
  if (!before || ALL_ZEROS_SHA.test(before)) return null;
  return before;
}
