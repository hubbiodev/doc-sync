import { appendFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';

/**
 * Append `name=value` pairs to the GITHUB_OUTPUT file using the
 * `name<<DELIMITER` heredoc protocol so values may safely contain newlines.
 * The delimiter is randomized per-write and rejected/regenerated if it would
 * collide with the value's own content, so no escaping is required.
 * No-ops (with a stderr warning) when GITHUB_OUTPUT is unset — this happens
 * in local/dev invocations, not in a real Actions runner.
 * @param {NodeJS.ProcessEnv} env
 * @param {Record<string, string | number>} map
 */
export function writeOutputs(env, map) {
  const file = env.GITHUB_OUTPUT;
  if (!file) {
    process.stderr.write('[doc-sync] warning: GITHUB_OUTPUT is not set; skipping output write.\n');
    return;
  }

  let block = '';
  for (const [name, rawValue] of Object.entries(map)) {
    const value = String(rawValue);
    const delimiter = pickDelimiter(value);
    block += `${name}<<${delimiter}\n${value}\n${delimiter}\n`;
  }

  appendFileSync(file, block, 'utf8');
}

/**
 * Append markdown lines to GITHUB_STEP_SUMMARY. No-ops silently when unset
 * (step summaries are optional/best-effort). Callers are responsible for
 * only passing safe, already-redacted metrics — this function does not
 * scrub content itself.
 * @param {NodeJS.ProcessEnv} env
 * @param {string[]} lines
 */
export function writeSummary(env, lines) {
  const file = env.GITHUB_STEP_SUMMARY;
  if (!file) return;
  const content = lines.join('\n') + '\n';
  appendFileSync(file, content, 'utf8');
}

function pickDelimiter(value) {
  let delimiter = `ghadelimiter_${randomBytes(16).toString('hex')}`;
  while (value.includes(delimiter)) {
    delimiter = `ghadelimiter_${randomBytes(16).toString('hex')}`;
  }
  return delimiter;
}
