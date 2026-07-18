// Single choke point for secret scrubbing. Every log line, error, output, and
// summary that might carry user-controlled or server-controlled text MUST be
// passed through redactSecrets()/safeErrorMessage() before it is printed.

/** @type {Set<string>} */
const registry = new Set();

/**
 * Register a secret value so future redactSecrets()/safeErrorMessage() calls
 * scrub it. Registering an empty/nullish value is a no-op (never scrub the
 * empty string — that would corrupt all output).
 * @param {string} value
 */
export function registerSecret(value) {
  if (typeof value === 'string' && value.length > 0) {
    registry.add(value);
  }
}

/**
 * Replace every registered secret (and its URL-encoded form) with '***'.
 * Accepts an optional extra list of one-off secrets to scrub in addition to
 * the module registry (used when a value should never be registered
 * globally, e.g. a value scoped to a single call).
 * @param {string} text
 * @param {string[]} [extraSecrets]
 * @returns {string}
 */
export function redactSecrets(text, extraSecrets = []) {
  if (typeof text !== 'string' || text.length === 0) return text;

  const secrets = new Set(registry);
  for (const s of extraSecrets) {
    if (typeof s === 'string' && s.length > 0) secrets.add(s);
  }

  let result = text;
  for (const secret of secrets) {
    result = replaceAll(result, secret, '***');
    const encoded = safeEncode(secret);
    if (encoded && encoded !== secret) {
      result = replaceAll(result, encoded, '***');
    }
  }
  return result;
}

/**
 * Produce a single-line, actionable, scrubbed message from any thrown error.
 * Uses structured fields (code/limit/status/etc.) when present rather than
 * the raw message, since raw messages may embed response bodies or paths
 * with unexpected content. Stack traces are only ever included when
 * RUNNER_DEBUG=1, and even then they are scrubbed.
 * @param {unknown} err
 * @returns {string}
 */
export function safeErrorMessage(err) {
  if (err === null || err === undefined) {
    return redactSecrets('Unknown error (no details available).');
  }

  if (typeof err === 'string') {
    return oneLine(redactSecrets(err));
  }

  if (typeof err !== 'object') {
    return oneLine(redactSecrets(String(err)));
  }

  const parts = [];
  const anyErr = /** @type {Record<string, unknown>} */ (err);

  if (typeof anyErr.code === 'string' && anyErr.code) {
    parts.push(`[${anyErr.code}]`);
  }

  if (typeof anyErr.message === 'string' && anyErr.message) {
    parts.push(anyErr.message);
  } else if (anyErr instanceof Error) {
    parts.push(anyErr.message || String(anyErr));
  }

  if (typeof anyErr.limitName === 'string' && anyErr.limitName) {
    parts.push(`limit=${anyErr.limitName}`);
  }
  if (anyErr.measured !== undefined && anyErr.measured !== null) {
    parts.push(`measured=${anyErr.measured}`);
  }
  if (anyErr.supported !== undefined && anyErr.supported !== null) {
    parts.push(`supported=${anyErr.supported}`);
  }
  if (typeof anyErr.category === 'string' && anyErr.category) {
    parts.push(`category=${anyErr.category}`);
  }
  if (anyErr.status !== undefined && anyErr.status !== null) {
    parts.push(`status=${anyErr.status}`);
  }
  if (typeof anyErr.requestId === 'string' && anyErr.requestId) {
    parts.push(`requestId=${anyErr.requestId}`);
  }
  if (typeof anyErr.remediation === 'string' && anyErr.remediation) {
    parts.push(`remediation: ${anyErr.remediation}`);
  }
  if (typeof anyErr.safeDetail === 'string' && anyErr.safeDetail) {
    parts.push(anyErr.safeDetail);
  }

  if (parts.length === 0) {
    parts.push('Unknown error (no details available).');
  }

  let message = parts.join(' ');

  if (process.env.RUNNER_DEBUG === '1' && anyErr instanceof Error && anyErr.stack) {
    message += `\n${oneLine(anyErr.stack, false)}`;
  }

  return redactSecrets(oneLine(message));
}

function replaceAll(text, search, replacement) {
  if (!search) return text;
  return text.split(search).join(replacement);
}

function safeEncode(value) {
  try {
    return encodeURIComponent(value);
  } catch {
    return null;
  }
}

function oneLine(text, collapse = true) {
  const joined = String(text).replace(/\r?\n/g, ' ');
  return collapse ? joined.replace(/\s+/g, ' ').trim() : joined;
}
