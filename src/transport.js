// HTTP client for the deployed doc-sync validate/submit endpoints.
//
// Contract source: server-contract-addendum.md (deployed Slice C service).
// Notably: computeIdempotencyKey lives in manifest.js, NOT here — this
// module receives an already-finished manifest (idempotencyKey already
// embedded) and never mutates it.
//
// Security: header assembly happens in exactly one place (buildHeaders) and
// that header object is never logged. Response bodies are parsed for safe,
// known fields only (status/error/requestId) — raw bodies are never stored
// on an error or logged. Every outgoing error message is passed through
// redactSecrets() before being attached to a thrown TransportError.

import { redactSecrets } from './redact.js';

const RETRY_DELAYS_MS = [1000, 4000];
const MAX_ATTEMPTS = 1 + RETRY_DELAYS_MS.length; // 3
const MAX_ERROR_STRING_LEN = 300;
const DEFAULT_USER_AGENT = 'hubbiodev/doc-sync';

/**
 * Error thrown for any non-2xx response, malformed response body, network
 * failure, or timeout encountered while talking to the doc-sync API.
 * safeDetail/message are always redacted and never contain raw response
 * bodies, headers, or the token.
 */
export class TransportError extends Error {
  /**
   * @param {{
   *   code: string,
   *   status?: number|null,
   *   category: 'auth'|'validation'|'server'|'network'|'timeout',
   *   requestId?: string|null,
   *   retryable?: boolean,
   *   safeDetail?: string,
   *   message: string,
   * }} fields
   */
  constructor({ code, status = null, category, requestId = null, retryable = false, safeDetail = '', message }) {
    super(redactSecrets(message));
    this.name = 'TransportError';
    this.code = code;
    this.status = status;
    this.category = category;
    this.requestId = requestId;
    this.retryable = retryable;
    this.safeDetail = redactSecrets(safeDetail || '');
  }
}

/**
 * Validate a manifest against a binding without persisting anything.
 * @returns {Promise<{requestId: string|null, bindingId: string, valid: boolean, mode: string|null, fileCount: number, files: Array<{path:string, action:string, ok:boolean, code:string}>}>}
 */
export async function validateManifest(args) {
  const json = await requestWithRetry({ ...args, suffix: 'validate-manifest' });
  return normalizeValidateResponse(json, args.bindingId);
}

/**
 * Submit a manifest for the server to reconcile/persist.
 * @returns {Promise<{requestId: string|null, runId: string, status: string, replayed: boolean, mode: string|null, revision: object|null, counts: {created:number,updated:number,unchanged:number,archived:number,failed:number,driftRepaired:number}, outcomes: unknown[]}>}
 */
export async function submitManifest(args) {
  const json = await requestWithRetry({ ...args, suffix: 'manifest' });
  return normalizeSubmitResponse(json);
}

// ---------------------------------------------------------------------------
// Shared internals
// ---------------------------------------------------------------------------

/**
 * Build the request URL. `endpoint` is assumed already trailing-slash
 * stripped by config.js; this still defensively strips again so transport
 * never depends on caller discipline for correctness.
 */
function buildUrl(endpoint, bindingId, suffix) {
  const base = String(endpoint).replace(/\/+$/, '');
  return `${base}/v1/doc-sync/bindings/${encodeURIComponent(bindingId)}/${suffix}`;
}

/**
 * Single choke point for request headers. The returned object is used to
 * make the fetch call and is never logged or attached to any error.
 */
function buildHeaders(token, integration) {
  const name = integration && integration.name ? integration.name : DEFAULT_USER_AGENT;
  const version = integration && integration.version ? integration.version : '0.0.0';
  return {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'X-Doc-Sync-Token': token,
    'User-Agent': `${name}/${version}`,
  };
}

function defaultSleep(ms) {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    if (typeof t.unref === 'function') t.unref();
  });
}

/**
 * Perform the retry loop shared by validateManifest/submitManifest.
 * Retries ONLY on: network errors, timeouts, HTTP 429, HTTP 5xx — both
 * routes are safe to retry because the idempotency key is content-derived
 * and stable (see manifest.js). Throws the last TransportError once
 * attempts are exhausted or a non-retryable error is hit.
 */
async function requestWithRetry({ endpoint, bindingId, token, manifest, timeoutMs, integration, suffix, fetchImpl, sleepImpl }) {
  const fetchFn = fetchImpl || globalThis.fetch;
  const sleepFn = sleepImpl || defaultSleep;
  const url = buildUrl(endpoint, bindingId, suffix);
  const headers = buildHeaders(token, integration);
  const body = JSON.stringify(manifest);

  let lastError = null;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      return await attemptOnce({ url, headers, body, timeoutMs, fetchFn });
    } catch (err) {
      const transportErr = err instanceof TransportError ? err : wrapUnexpectedError(err);
      lastError = transportErr;

      const attemptsRemain = attempt < MAX_ATTEMPTS;
      if (!transportErr.retryable || !attemptsRemain) {
        if (transportErr.retryable && !attemptsRemain) {
          annotateExhausted(transportErr, attempt);
        }
        throw transportErr;
      }

      await sleepFn(RETRY_DELAYS_MS[attempt - 1]);
    }
  }
  // Unreachable, but keeps control-flow analysis happy.
  throw lastError;
}

function annotateExhausted(err, attempts) {
  const suffix = `(after ${attempts} attempts)`;
  err.safeDetail = err.safeDetail ? `${err.safeDetail} ${suffix}` : suffix;
  err.message = `${err.message} ${suffix}`;
}

function wrapUnexpectedError(err) {
  return new TransportError({
    code: 'E_UNEXPECTED',
    category: 'network',
    retryable: true,
    message: 'Unexpected transport failure while contacting the doc-sync endpoint; will retry with backoff.',
  });
}

/**
 * One HTTP attempt: fetch with a per-attempt timeout, then classify the
 * result into either a parsed success body or a TransportError.
 */
async function attemptOnce({ url, headers, body, timeoutMs, fetchFn }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  if (typeof timer.unref === 'function') timer.unref();

  let res;
  try {
    res = await fetchFn(url, { method: 'POST', headers, body, signal: controller.signal });
  } catch (err) {
    if (err && err.name === 'AbortError') {
      throw new TransportError({
        code: 'E_TIMEOUT',
        category: 'timeout',
        retryable: true,
        message:
          `Request timed out after ${timeoutMs}ms; increase the "timeout-seconds" input if the server is ` +
          'expected to take longer, or check server-side health.',
      });
    }
    throw new TransportError({
      code: 'E_NETWORK',
      category: 'network',
      retryable: true,
      message: `Network error while contacting the doc-sync endpoint: ${capAndRedact(errorReason(err))}; will retry with backoff.`,
    });
  } finally {
    clearTimeout(timer);
  }

  const { json } = await safeParseBody(res);

  if (res.status === 200) {
    if (!json || typeof json !== 'object') {
      throw new TransportError({
        code: 'E_RESPONSE_MALFORMED',
        status: 200,
        category: 'server',
        retryable: false,
        message:
          'Server returned a response that could not be parsed as JSON (HTTP 200); this may indicate a ' +
          'server-side issue or an incompatible client/server version. Contact the doc-sync service operator.',
      });
    }
    return json;
  }

  throw mapHttpError(res.status, json);
}

/**
 * Read the response body as text (guarded) and attempt JSON.parse (guarded).
 * Never throws; never returns the raw text to callers — only the parsed
 * object (or null) is handed back so raw bodies can never leak into logs
 * or errors.
 */
async function safeParseBody(res) {
  let text = '';
  try {
    text = await res.text();
  } catch {
    return { json: null };
  }
  try {
    return { json: JSON.parse(text) };
  } catch {
    return { json: null };
  }
}

function mapHttpError(status, json) {
  const requestId = json && typeof json.requestId === 'string' ? json.requestId : null;
  const rawError = json && typeof json.error === 'string' ? json.error : '';
  const safeError = capAndRedact(rawError);

  if (status === 400) {
    return new TransportError({
      code: 'E_MANIFEST_REJECTED',
      status,
      category: 'validation',
      requestId,
      retryable: false,
      safeDetail: safeError,
      message: `Server rejected the manifest (HTTP 400)${safeError ? `: ${safeError}` : ''}.`,
    });
  }

  if (status === 403) {
    if (rawError === 'Forbidden') {
      return new TransportError({
        code: 'E_FORBIDDEN',
        status,
        category: 'auth',
        requestId,
        retryable: false,
        message:
          'authentication rejected (invalid token, unknown binding, or disabled binding — the server does not ' +
          'distinguish these by design); verify token secret, binding-id, and that the binding is enabled.',
      });
    }
    if (rawError.startsWith('Manifest scope rejected')) {
      return new TransportError({
        code: 'E_SCOPE_REJECTED',
        status,
        category: 'validation',
        requestId,
        retryable: false,
        safeDetail: safeError,
        message: safeError || 'Manifest scope rejected by the server.',
      });
    }
    return new TransportError({
      code: 'E_FORBIDDEN',
      status,
      category: 'auth',
      requestId,
      retryable: false,
      safeDetail: safeError,
      message: `Request forbidden (HTTP 403)${safeError ? `: ${safeError}` : ''}.`,
    });
  }

  if (status === 404) {
    return new TransportError({
      code: 'E_ENDPOINT_NOT_FOUND',
      status,
      category: 'validation',
      requestId,
      retryable: false,
      message:
        "Endpoint not found (HTTP 404); verify endpoint includes the deployment's /api prefix and the binding id is correct.",
    });
  }

  if (status === 413) {
    return new TransportError({
      code: 'E_REQUEST_TOO_LARGE',
      status,
      category: 'validation',
      requestId,
      retryable: false,
      safeDetail: safeError,
      message: `Request body too large (HTTP 413)${safeError ? `: ${safeError}` : ''}; reduce corpus size or file sizes.`,
    });
  }

  if (status === 429) {
    return new TransportError({
      code: 'E_RATE_LIMITED',
      status,
      category: 'server',
      requestId,
      retryable: true,
      safeDetail: safeError,
      message: `Rate limited by the server (HTTP 429)${safeError ? `: ${safeError}` : ''}; will retry with backoff.`,
    });
  }

  if (status >= 500) {
    return new TransportError({
      code: 'E_SERVER_ERROR',
      status,
      category: 'server',
      requestId,
      retryable: true,
      safeDetail: safeError,
      message: `Server error (HTTP ${status})${safeError ? `: ${safeError}` : ''}; will retry with backoff.`,
    });
  }

  return new TransportError({
    code: 'E_REQUEST_REJECTED',
    status,
    category: 'validation',
    requestId,
    retryable: false,
    safeDetail: safeError,
    message: `Request rejected (HTTP ${status})${safeError ? `: ${safeError}` : ''}.`,
  });
}

/** Redact first (so partial-secret truncation can't leak a fragment), then cap length. */
function capAndRedact(str) {
  if (!str) return '';
  const redacted = redactSecrets(str);
  return redacted.length > MAX_ERROR_STRING_LEN ? `${redacted.slice(0, MAX_ERROR_STRING_LEN)}…` : redacted;
}

function errorReason(err) {
  if (!err) return 'unknown error';
  if (typeof err.message === 'string' && err.message) return err.message;
  return String(err);
}

// ---------------------------------------------------------------------------
// Response normalization — tolerate absent optional fields per the deployed
// contract; never trust the server to send every key.
// ---------------------------------------------------------------------------

function normalizeValidateResponse(json, fallbackBindingId) {
  return {
    requestId: typeof json.requestId === 'string' ? json.requestId : null,
    bindingId: typeof json.bindingId === 'string' ? json.bindingId : fallbackBindingId,
    valid: typeof json.valid === 'boolean' ? json.valid : Boolean(json.valid),
    mode: typeof json.mode === 'string' ? json.mode : null,
    fileCount: typeof json.fileCount === 'number' ? json.fileCount : 0,
    files: Array.isArray(json.files) ? json.files.map(normalizeValidateFile) : [],
  };
}

function normalizeValidateFile(f) {
  if (!f || typeof f !== 'object') return { path: '', action: '', ok: false, code: '' };
  return {
    path: typeof f.path === 'string' ? f.path : '',
    action: typeof f.action === 'string' ? f.action : '',
    ok: typeof f.ok === 'boolean' ? f.ok : Boolean(f.ok),
    code: typeof f.code === 'string' ? f.code : '',
  };
}

function normalizeSubmitResponse(json) {
  const counts = (json && typeof json.counts === 'object' && json.counts) || {};
  return {
    requestId: typeof json.requestId === 'string' ? json.requestId : null,
    runId: typeof json.runId === 'string' ? json.runId : '',
    status: typeof json.status === 'string' ? json.status : '',
    replayed: typeof json.replayed === 'boolean' ? json.replayed : Boolean(json.replayed),
    mode: typeof json.mode === 'string' ? json.mode : null,
    revision: (json && typeof json.revision === 'object' && json.revision) || null,
    counts: {
      created: numOr0(counts.created),
      updated: numOr0(counts.updated),
      unchanged: numOr0(counts.unchanged),
      archived: numOr0(counts.archived),
      failed: numOr0(counts.failed),
      driftRepaired: numOr0(counts.driftRepaired),
    },
    outcomes: Array.isArray(json.outcomes) ? json.outcomes : [],
  };
}

function numOr0(v) {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}
