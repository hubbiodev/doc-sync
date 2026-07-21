// Client-side preflight limits. These are kept no looser than the
// server-enforced values (see server-contract-addendum.md) — DO NOT raise
// them here; raising them only produces a manifest the deployed server will
// still reject or truncate. A future server release may raise these; that is
// a coordinated change, not a local one.
//
// MAX_REQUEST_BYTES bounds the SERIALIZED manifest, while the server bounds
// decoded source content at the same figure and permits a larger raw body on
// top for JSON escaping. Content is a subset of the serialized body, so this
// is strictly the more conservative measure — see docs/modes-and-limits.md
// before reconciling either constant against the other.

export const LIMITS = {
  MAX_FILES: 64,
  MAX_FILE_BYTES: 262144, // 256 KiB, Buffer.byteLength(content, 'utf8')
  MAX_REQUEST_BYTES: 2097152, // 2 MiB, Buffer.byteLength(JSON.stringify(manifest), 'utf8')
  MAX_FULL_RECONCILIATION_SCOPE: 64, // server-side cap on full-mode active-source reconciliation
};

const SCOPE_WARN_THRESHOLD = LIMITS.MAX_FULL_RECONCILIATION_SCOPE * 0.75;

/**
 * Thrown by preflight() when a manifest would violate a server-enforced
 * limit. Every field named here is deliberately safe to log/output:
 * code/limitName/measured/supported are plain identifiers or numbers, and
 * remediation/message never echo file content or secrets.
 */
export class LimitError extends Error {
  /**
   * @param {{code:string, limitName:string, measured:number, supported:number, remediation:string, message:string}} fields
   */
  constructor({ code, limitName, measured, supported, remediation, message }) {
    super(message);
    this.name = 'LimitError';
    this.code = code;
    this.limitName = limitName;
    this.measured = measured;
    this.supported = supported;
    this.remediation = remediation;
  }
}

/**
 * Validate an assembled manifest against the server's hard limits before
 * spending a network round-trip on it. Throws LimitError on the first
 * violation found (files count, then per-file bytes, then request bytes,
 * then full-mode reconciliation scope); returns a warnings array for
 * conditions that are worth surfacing but not fatal.
 *
 * @param {{manifest: object, manifestBytes: number, entries?: unknown[]}} args
 * @returns {{fileCount: number, largestFileBytes: number, manifestBytes: number, warnings: string[]}}
 */
export function preflight({ manifest, manifestBytes, entries }) {
  const files = Array.isArray(manifest && manifest.files) ? manifest.files : [];
  const fileCount = files.length;

  if (fileCount > LIMITS.MAX_FILES) {
    throw new LimitError({
      code: 'E_LIMIT_FILES',
      limitName: 'maximum files per manifest',
      measured: fileCount,
      supported: LIMITS.MAX_FILES,
      remediation:
        'reduce the included corpus via include/exclude or path-scope; support for larger corpora arrives in a later server release',
      message:
        `Exceeded maximum files per manifest: measured ${fileCount}, supported ${LIMITS.MAX_FILES}. ` +
        'reduce the included corpus via include/exclude or path-scope; support for larger corpora arrives in a later server release.',
    });
  }

  let largestFileBytes = 0;
  for (const file of files) {
    if (!file || file.action !== 'upsert' || typeof file.content !== 'string') continue;
    const bytes = Buffer.byteLength(file.content, 'utf8');
    if (bytes > largestFileBytes) largestFileBytes = bytes;
    if (bytes > LIMITS.MAX_FILE_BYTES) {
      throw new LimitError({
        code: 'E_LIMIT_FILE_BYTES',
        limitName: 'maximum file size',
        measured: bytes,
        supported: LIMITS.MAX_FILE_BYTES,
        remediation: `exclude "${file.path}" or split it into smaller files`,
        message:
          `File "${file.path}" exceeds maximum file size: measured ${bytes} bytes, ` +
          `supported ${LIMITS.MAX_FILE_BYTES} bytes. ` +
          `exclude "${file.path}" or split it into smaller files.`,
      });
    }
  }

  const measuredManifestBytes =
    typeof manifestBytes === 'number' ? manifestBytes : Buffer.byteLength(JSON.stringify(manifest), 'utf8');

  if (measuredManifestBytes > LIMITS.MAX_REQUEST_BYTES) {
    throw new LimitError({
      code: 'E_LIMIT_REQUEST_BYTES',
      limitName: 'maximum request size',
      measured: measuredManifestBytes,
      supported: LIMITS.MAX_REQUEST_BYTES,
      remediation: 'reduce the number or size of included files so the serialized manifest fits under the request-size limit',
      message:
        `Manifest exceeds maximum request size: measured ${measuredManifestBytes} bytes, ` +
        `supported ${LIMITS.MAX_REQUEST_BYTES} bytes. ` +
        'reduce the number or size of included files so the serialized manifest fits under the request-size limit.',
    });
  }

  const warnings = [];
  const isFullMode = manifest && manifest.mode === 'full';

  if (isFullMode && fileCount > LIMITS.MAX_FULL_RECONCILIATION_SCOPE) {
    throw new LimitError({
      code: 'E_LIMIT_SCOPE',
      limitName: 'full-mode reconciliation scope',
      measured: fileCount,
      supported: LIMITS.MAX_FULL_RECONCILIATION_SCOPE,
      remediation:
        'narrow path-scope/include/exclude to reduce the full-mode corpus, or switch to incremental mode',
      message:
        `Full-mode corpus exceeds the server-side reconciliation cap: measured ${fileCount} files, ` +
        `supported ${LIMITS.MAX_FULL_RECONCILIATION_SCOPE}. ` +
        'narrow path-scope/include/exclude to reduce the full-mode corpus, or switch to incremental mode.',
    });
  }

  if (isFullMode && fileCount > SCOPE_WARN_THRESHOLD) {
    warnings.push(
      `Full-mode file count (${fileCount}) is approaching the server-side reconciliation cap of ` +
        `${LIMITS.MAX_FULL_RECONCILIATION_SCOPE}; consider narrowing path-scope/include/exclude soon.`
    );
  }

  return { fileCount, largestFileBytes, manifestBytes: measuredManifestBytes, warnings };
}
