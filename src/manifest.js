// Manifest assembly for the deployed doc-sync schema v1
// (server-contract-addendum.md is authoritative — the manifest carries NO
// integration-metadata field; integration identity is stamped into the
// User-Agent header by transport.js instead, so the `integration` argument
// here is accepted only to satisfy the frozen buildManifest({config,
// context, entries, integration}) call signature and is intentionally
// unused).

import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

/** Typed error thrown by buildManifest() for invalid derived fields. */
export class ManifestError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ManifestError';
    this.code = code;
  }
}

const REVISION_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
const REVISION_AT_OFFSET_RE = /(Z|[+-]\d{2}:\d{2})$/;
const MAX_REPO_LENGTH = 200;
const MAX_REF_LENGTH = 100;

function sha256Hex(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/**
 * Strip a `refs/heads/` or `refs/tags/` prefix from a GitHub ref, leaving
 * anything else (already-short refs, other ref namespaces) untouched.
 * @param {string} ref
 */
function shortRef(ref) {
  if (ref.startsWith('refs/heads/')) return ref.slice('refs/heads/'.length);
  if (ref.startsWith('refs/tags/')) return ref.slice('refs/tags/'.length);
  return ref;
}

/** Strip exactly one trailing "/" from a path-scope, if present. */
function stripTrailingSlash(pathScope) {
  return pathScope.endsWith('/') ? pathScope.slice(0, -1) : pathScope;
}

function assertField(condition, message) {
  if (!condition) {
    throw new ManifestError('E_MANIFEST_FIELD', message);
  }
}

/**
 * Read a file and hash its exact UTF-8 content (no newline normalization).
 * @param {string} filePath
 * @param {string} absPath
 * @param {string|null} renamedFrom
 */
function buildUpsertEntry(filePath, absPath, renamedFrom) {
  const content = readFileSync(absPath, 'utf8');
  const contentHash = sha256Hex(content);
  const entry = { path: filePath, action: 'upsert', contentHash, content };
  if (renamedFrom) entry.renamedFrom = renamedFrom;
  return entry;
}

/**
 * Build the `files` array from discovery/change-detection entries per
 * mode. Full mode: every entry is an upsert (deletes are never sent — the
 * server archives everything absent from a full manifest). Incremental
 * mode: added/modified/renamed become upserts (renamed carries
 * renamedFrom); deleted becomes a bare `{path, action:'delete'}`.
 * @param {'full'|'incremental'} mode
 * @param {Array} entries
 */
function buildFiles(mode, entries) {
  if (mode === 'full') {
    return entries.map((e) => buildUpsertEntry(e.path, e.absPath, null));
  }
  if (mode === 'incremental') {
    return entries.map((e) => {
      if (e.status === 'deleted') {
        return { path: e.path, action: 'delete' };
      }
      const renamedFrom = e.status === 'renamed' ? e.renamedFrom : null;
      return buildUpsertEntry(e.path, e.absPath, renamedFrom);
    });
  }
  throw new ManifestError(
    'E_MANIFEST_FIELD',
    `mode: unsupported value ${JSON.stringify(mode)} (rule: mode must be "full" or "incremental"; ` +
      `measured: ${JSON.stringify(mode)}; supported: full|incremental; remediation: fix config.mode ` +
      'upstream in config.js — this should have been rejected there already).'
  );
}

function assertNoDuplicatePaths(files) {
  const seen = new Set();
  for (const f of files) {
    if (seen.has(f.path)) {
      throw new ManifestError(
        'E_MANIFEST_DUPLICATE_PATH',
        `Duplicate path ${JSON.stringify(f.path)} in manifest files array (rule: every "path" in "files" ` +
          'must be unique — the server rejects the whole manifest with 400 on any duplicate; remediation: ' +
          'check for overlapping include patterns or an unexpected rename/copy pairing).'
      );
    }
    seen.add(f.path);
  }
}

function validateDerivedFields({ repo, ref, revisionId, revisionAt }) {
  assertField(
    typeof repo === 'string' && repo.length >= 1 && repo.length <= MAX_REPO_LENGTH,
    `source.repo: must be 1..${MAX_REPO_LENGTH} characters (rule: server field "source.repo"; measured: ` +
      `${repo ? repo.length : 0} characters, value ${JSON.stringify(repo)}; supported: 1..${MAX_REPO_LENGTH}; ` +
      'remediation: check GITHUB_REPOSITORY / context.repository derivation).'
  );
  assertField(
    typeof ref === 'string' && ref.length >= 1 && ref.length <= MAX_REF_LENGTH,
    `source.ref: must be 1..${MAX_REF_LENGTH} characters (rule: server field "source.ref"; measured: ` +
      `${ref ? ref.length : 0} characters, value ${JSON.stringify(ref)}; supported: 1..${MAX_REF_LENGTH}; ` +
      'remediation: check GITHUB_REF / context.ref derivation, and that it matches the binding\'s stored ref shape).'
  );
  assertField(
    typeof revisionId === 'string' && REVISION_ID_RE.test(revisionId),
    `revision.id: must match ${REVISION_ID_RE} (rule: server field "revision.id"; measured: ` +
      `${JSON.stringify(revisionId)}; remediation: check GITHUB_SHA / context.revision derivation).`
  );
  assertField(
    typeof revisionAt === 'string' && REVISION_AT_OFFSET_RE.test(revisionAt),
    `revision.at: must be an ISO 8601 timestamp WITH a timezone offset (rule: server requires ` +
      'z.iso.datetime({offset:true}); bare local times are rejected; measured: ' +
      `${JSON.stringify(revisionAt)}; remediation: check the "git show -s --format=%cI <sha>" derivation ` +
      'in context.js).'
  );
}

/**
 * Compute the deterministic idempotency key for a manifest.
 * `idempotencyKey = sha256hex(bindingId + '\0' + JSON.stringify(manifestWithoutIdempotencyKey))`.
 * Exported standalone for testing; `buildManifest` calls this with a
 * manifest object that never had an `idempotencyKey` key in the first
 * place (so no delete/placeholder dance is needed to get canonical JSON).
 * @param {string} bindingId
 * @param {object} manifestWithoutKey
 * @returns {string} 64 lowercase hex characters
 */
export function computeIdempotencyKey(bindingId, manifestWithoutKey) {
  const canonical = JSON.stringify(manifestWithoutKey);
  return sha256Hex(`${bindingId}\0${canonical}`);
}

/**
 * @param {{config: object, context: object, entries: Array, integration: {name:string, version:string}}} args
 * @returns {{manifest: object, fileCount: number, manifestBytes: number, largestFileBytes: number}}
 */
export function buildManifest({ config, context, entries }) {
  const repo = context.repository;
  const ref = shortRef(context.ref);
  const revisionId = context.revision;
  const revisionAt = context.revisionTimestamp;
  const pathScope = stripTrailingSlash(config.pathScope);

  validateDerivedFields({ repo, ref, revisionId, revisionAt });

  const files = buildFiles(config.mode, entries);
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  assertNoDuplicatePaths(files);

  // Fixed key order (schemaVersion, idempotencyKey, source, revision, mode,
  // files) is achieved by building `withoutKey` with every OTHER field
  // already in final order, hashing it (idempotencyKey never existed as a
  // key on this object, so JSON.stringify's canonical form already matches
  // "manifest minus idempotencyKey"), then constructing the final object
  // fresh with idempotencyKey inserted at position 2 — this avoids relying
  // on V8 key-reinsertion-after-delete ordering, which is not guaranteed
  // to land back at its original position.
  const withoutKey = {
    schemaVersion: 1,
    source: { adapterId: 'ci-manifest', repo, ref, pathScope },
    revision: { id: revisionId, at: revisionAt },
    mode: config.mode,
    files,
  };

  const idempotencyKey = computeIdempotencyKey(config.bindingId, withoutKey);

  const manifest = {
    schemaVersion: withoutKey.schemaVersion,
    idempotencyKey,
    source: withoutKey.source,
    revision: withoutKey.revision,
    mode: withoutKey.mode,
    files: withoutKey.files,
  };

  const manifestBytes = Buffer.byteLength(JSON.stringify(manifest), 'utf8');
  let largestFileBytes = 0;
  for (const f of files) {
    if (f.action === 'upsert') {
      const bytes = Buffer.byteLength(f.content, 'utf8');
      if (bytes > largestFileBytes) largestFileBytes = bytes;
    }
  }

  return { manifest, fileCount: files.length, manifestBytes, largestFileBytes };
}
