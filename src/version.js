import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const INTEGRATION_NAME = 'hubbiodev/doc-sync';

const SEMVER_RE = /^\d+\.\d+\.\d+$/;

/**
 * Resolve the action's own version from the package.json shipped alongside
 * it in the tagged tree (src/../package.json), not from any consumer's
 * package.json.
 * @returns {string} strict x.y.z semver string
 */
export function resolveVersion() {
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  const packageJsonPath = path.join(moduleDir, '..', 'package.json');

  let raw;
  try {
    raw = readFileSync(packageJsonPath, 'utf8');
  } catch (err) {
    throw new Error(
      `Unable to resolve integration version: could not read ${packageJsonPath} ` +
        `(${err.code || err.message}). Ensure the action's package.json is present in the tagged release tree.`
    );
  }

  let pkg;
  try {
    pkg = JSON.parse(raw);
  } catch {
    throw new Error(
      `Unable to resolve integration version: ${packageJsonPath} is not valid JSON. ` +
        'Ensure package.json was not corrupted in the release artifact.'
    );
  }

  const version = pkg && pkg.version;
  if (typeof version !== 'string' || !SEMVER_RE.test(version)) {
    throw new Error(
      `Unable to resolve integration version: package.json "version" field is ` +
        `${JSON.stringify(version)}, expected a strict semver string like "1.0.0". ` +
        'Fix the "version" field in package.json.'
    );
  }

  return version;
}
