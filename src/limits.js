// Client-side preflight limits, mirroring the server-enforced values — DO
// NOT change them here alone; raising them only produces a manifest the
// deployed server will reject, and lowering them rejects manifests the
// server would have accepted. Either direction is a coordinated change,
// released together with the matching server version.
//
// CONTENT and TRANSPORT are separate axes measured over different
// quantities, and must never be collapsed into one constant:
//
//   MAX_AGGREGATE_CONTENT_BYTES   decoded UTF-8 source content, summed over
//                                 upsert entries. This is the product limit.
//   MAX_SERIALIZED_REQUEST_BYTES  the JSON body actually put on the wire.
//
// The body is always larger than the content it carries — the envelope adds
// paths, hashes and the revision stamp, and JSON escaping expands quotes,
// backslashes and control characters. A manifest holding exactly
// MAX_AGGREGATE_CONTENT_BYTES of plain ASCII already serializes past that
// figure, so a transport cap set equal to the content cap would reject the
// largest corpus the product explicitly supports.
//
// The transport figure is therefore derived, not guessed: worst-case JSON
// escape expansion (6x, for C0 control characters becoming \u00XX) over the
// whole content budget, plus a 64 KiB envelope allowance. The server's raw
// body cap is set to this same figure, so preflight stays no looser than
// the server on this axis. See docs/modes-and-limits.md.

const JSON_MAX_ESCAPE_EXPANSION = 6;
const ENVELOPE_ALLOWANCE_BYTES = 65536;
const MAX_AGGREGATE_CONTENT_BYTES = 2097152; // 2 MiB

export const LIMITS = {
  MAX_FILES: 64,
  MAX_FILE_BYTES: 262144, // 256 KiB, Buffer.byteLength(content, 'utf8')
  MAX_AGGREGATE_CONTENT_BYTES, // sum of Buffer.byteLength(content, 'utf8')
  MAX_SERIALIZED_REQUEST_BYTES:
    JSON_MAX_ESCAPE_EXPANSION * MAX_AGGREGATE_CONTENT_BYTES + ENVELOPE_ALLOWANCE_BYTES,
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
 * violation found (files count, then per-file bytes, then aggregate
 * content bytes, then serialized request bytes, then full-mode
 * reconciliation scope); returns a warnings array for
 * conditions that are worth surfacing but not fatal.
 *
 * @param {{manifest: object, manifestBytes: number, entries?: unknown[]}} args
 * @returns {{fileCount: number, largestFileBytes: number, aggregateContentBytes: number, manifestBytes: number, warnings: string[]}}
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
  let aggregateContentBytes = 0;
  for (const file of files) {
    if (!file || file.action !== 'upsert' || typeof file.content !== 'string') continue;
    const bytes = Buffer.byteLength(file.content, 'utf8');
    aggregateContentBytes += bytes;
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

  // Content before transport: a corpus that is simply too large should say
  // so in terms of the documents the author controls, not in terms of a wire
  // size they would have to reverse-engineer the escaping rules to predict.
  if (aggregateContentBytes > LIMITS.MAX_AGGREGATE_CONTENT_BYTES) {
    throw new LimitError({
      code: 'E_LIMIT_AGGREGATE_BYTES',
      limitName: 'maximum aggregate source content',
      measured: aggregateContentBytes,
      supported: LIMITS.MAX_AGGREGATE_CONTENT_BYTES,
      remediation:
        'reduce the total size of the included corpus via include/exclude or path-scope',
      message:
        `Manifest exceeds maximum aggregate source content: measured ${aggregateContentBytes} bytes, ` +
        `supported ${LIMITS.MAX_AGGREGATE_CONTENT_BYTES} bytes. ` +
        'reduce the total size of the included corpus via include/exclude or path-scope.',
    });
  }

  const measuredManifestBytes =
    typeof manifestBytes === 'number' ? manifestBytes : Buffer.byteLength(JSON.stringify(manifest), 'utf8');

  // Defence in depth. For any manifest this Action builds, the aggregate
  // check above already guarantees this bound holds: worst-case expansion
  // over the whole content budget plus the largest possible envelope still
  // lands under it. It stays because preflight() is exported and can be
  // handed a manifest assembled elsewhere.
  if (measuredManifestBytes > LIMITS.MAX_SERIALIZED_REQUEST_BYTES) {
    throw new LimitError({
      code: 'E_LIMIT_REQUEST_BYTES',
      limitName: 'maximum serialized request size',
      measured: measuredManifestBytes,
      supported: LIMITS.MAX_SERIALIZED_REQUEST_BYTES,
      remediation:
        'the included content expands heavily under JSON escaping; exclude files containing control characters, or reduce the corpus',
      message:
        `Manifest exceeds maximum serialized request size: measured ${measuredManifestBytes} bytes, ` +
        `supported ${LIMITS.MAX_SERIALIZED_REQUEST_BYTES} bytes. ` +
        'the included content expands heavily under JSON escaping; exclude files containing control characters, or reduce the corpus.',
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

  return { fileCount, largestFileBytes, aggregateContentBytes, manifestBytes: measuredManifestBytes, warnings };
}
