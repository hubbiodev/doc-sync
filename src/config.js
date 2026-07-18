// Input parsing and validation. GitHub Actions exposes inputs as
// INPUT_<NAME> env vars where NAME is the input id uppercased with dashes
// preserved (spaces become underscores) — e.g. input "binding-id" arrives as
// env["INPUT_BINDING-ID"], NOT "INPUT_BINDING_ID".

export class ConfigError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ConfigError';
    this.code = code;
  }
}

const MODES = ['full', 'incremental'];
const VALIDATION_MODES = ['validate-only', 'validate-then-submit', 'submit-only'];
const ON_NO_CHANGE_VALUES = ['skip', 'fail'];
const DEFAULT_INCLUDE = ['**/*.md'];

const CONTROL_CHARS_RE = /[\x00-\x1f]/;

/**
 * @param {NodeJS.ProcessEnv} env
 * @returns {{
 *   endpoint: string, bindingId: string, token: string, mode: 'full'|'incremental',
 *   pathScope: string, include: string[], exclude: string[],
 *   validationMode: 'validate-only'|'validate-then-submit'|'submit-only',
 *   timeoutMs: number, baseSha: string|null, onNoChange: 'skip'|'fail'
 * }}
 */
export function parseConfig(env) {
  const endpoint = validateEndpoint(readInput(env, 'INPUT_ENDPOINT'));
  const bindingId = validateBindingId(readInput(env, 'INPUT_BINDING-ID'));
  const token = validateToken(env['INPUT_TOKEN']);
  const mode = validateMode(readInput(env, 'INPUT_MODE'));
  const pathScope = validatePathScope(readInput(env, 'INPUT_PATH-SCOPE'));
  const include = resolvePatternList(env['INPUT_INCLUDE'], 'include', DEFAULT_INCLUDE);
  const exclude = resolvePatternList(env['INPUT_EXCLUDE'], 'exclude', []);
  const validationMode = validateValidationMode(readInput(env, 'INPUT_VALIDATION-MODE'));
  const timeoutMs = validateTimeoutSeconds(readInput(env, 'INPUT_TIMEOUT-SECONDS'));
  const baseSha = validateBaseSha(readInput(env, 'INPUT_BASE-SHA'));
  const onNoChange = validateOnNoChange(readInput(env, 'INPUT_ON-NO-CHANGE'));

  return {
    endpoint,
    bindingId,
    token,
    mode,
    pathScope,
    include,
    exclude,
    validationMode,
    timeoutMs,
    baseSha,
    onNoChange,
  };
}

function readInput(env, key) {
  const raw = env[key];
  return typeof raw === 'string' ? raw.trim() : '';
}

function validateEndpoint(raw) {
  if (!raw) {
    throw new ConfigError(
      'E_INPUT_MISSING',
      'Input "endpoint" is required but was not provided. Set it to your doc-sync API base URL, ' +
        'e.g. endpoint: "https://doc-sync.example.com".'
    );
  }

  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new ConfigError(
      'E_URL_INVALID',
      `Input "endpoint" is not a valid absolute URL (got ${JSON.stringify(raw)}). ` +
        'Expected an absolute URL like "https://doc-sync.example.com".'
    );
  }

  if (url.username || url.password) {
    throw new ConfigError(
      'E_URL_INVALID',
      'Input "endpoint" must not embed credentials (found a "user:pass@" portion in the URL). ' +
        'Remove the embedded credentials and pass the secret via the "token" input instead.'
    );
  }
  if (url.search) {
    throw new ConfigError(
      'E_URL_INVALID',
      `Input "endpoint" must not include a query string (got ${JSON.stringify(url.search)}). ` +
        'Provide only the origin and an optional base path.'
    );
  }
  if (url.hash) {
    throw new ConfigError(
      'E_URL_INVALID',
      `Input "endpoint" must not include a URL fragment (got ${JSON.stringify(url.hash)}). ` +
        'Provide only the origin and an optional base path.'
    );
  }

  const isLocalHost = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  const isHttps = url.protocol === 'https:';
  const isLocalHttp = isLocalHost && url.protocol === 'http:';
  if (!isHttps && !isLocalHttp) {
    throw new ConfigError(
      'E_URL_INVALID',
      `Input "endpoint" must use https:// (got ${JSON.stringify(url.protocol)}). ` +
        'http:// is only permitted for localhost/127.0.0.1.'
    );
  }

  return url.toString().replace(/\/+$/, '');
}

function validateBindingId(raw) {
  if (!raw) {
    throw new ConfigError(
      'E_INPUT_MISSING',
      'Input "binding-id" is required but was not provided. Set it to the 64-character lowercase-hex ' +
        'binding id issued by Hubbio for this repository.'
    );
  }
  if (!/^[0-9a-f]{64}$/.test(raw)) {
    throw new ConfigError(
      'E_BINDING_ID_INVALID',
      `Input "binding-id" must be exactly 64 lowercase hex characters (got ${raw.length} characters: ` +
        `${JSON.stringify(raw)}). Copy the binding id exactly as issued by Hubbio.`
    );
  }
  return raw;
}

function validateToken(raw) {
  if (typeof raw !== 'string' || raw.length === 0) {
    throw new ConfigError(
      'E_INPUT_MISSING',
      'Input "token" is required but was not provided. Pass it from a repository or organization ' +
        'secret of your choosing, e.g. token: ${{ secrets.YOUR_SECRET_NAME }}.'
    );
  }
  return raw;
}

function validateMode(raw) {
  const value = raw || 'full';
  if (!MODES.includes(value)) {
    throw new ConfigError(
      'E_MODE_INVALID',
      `Input "mode" must be one of ${MODES.join(', ')} (got ${JSON.stringify(value)}).`
    );
  }
  return value;
}

function validatePathScope(raw) {
  if (!raw) {
    throw new ConfigError(
      'E_INPUT_MISSING',
      'Input "path-scope" is required but was not provided. Set it to a repo-relative directory, ' +
        'e.g. path-scope: "docs/".'
    );
  }
  if (raw.startsWith('/')) {
    throw new ConfigError(
      'E_SCOPE_INVALID',
      `Input "path-scope" must be repo-relative and must not start with "/" (got ${JSON.stringify(raw)}). ` +
        'Remove the leading slash.'
    );
  }
  if (CONTROL_CHARS_RE.test(raw)) {
    throw new ConfigError(
      'E_SCOPE_INVALID',
      `Input "path-scope" contains NUL/control characters, which is not allowed (got ${JSON.stringify(raw)}).`
    );
  }
  if (raw.includes('\\')) {
    throw new ConfigError(
      'E_SCOPE_INVALID',
      `Input "path-scope" must use forward slashes, not backslashes (got ${JSON.stringify(raw)}).`
    );
  }
  const segments = raw.split('/').filter((s) => s.length > 0);
  if (segments.some((s) => s === '..')) {
    throw new ConfigError(
      'E_SCOPE_INVALID',
      `Input "path-scope" must not contain ".." path-traversal segments (got ${JSON.stringify(raw)}).`
    );
  }
  if (segments.length === 0) {
    throw new ConfigError(
      'E_SCOPE_INVALID',
      `Input "path-scope" must reference a real repo-relative directory, not "/" or empty ` +
        `(got ${JSON.stringify(raw)}).`
    );
  }
  const normalized = segments.join('/');
  // Same structural rule the server applies to every path: starts alphanumeric,
  // then only [A-Za-z0-9._/-]. Catching it here names the real culprit instead
  // of failing later on every file underneath the scope.
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(normalized)) {
    throw new ConfigError(
      'E_SCOPE_INVALID',
      `Input "path-scope" must start with an alphanumeric character and contain only letters, digits, ` +
        `".", "_", "/", and "-" (got ${JSON.stringify(raw)}). Rename the directory or choose a compliant scope.`
    );
  }
  return normalized + '/';
}

function resolvePatternList(raw, inputName, fallback) {
  const patterns = parsePatternList(typeof raw === 'string' ? raw : '', inputName);
  return patterns.length > 0 ? patterns : fallback;
}

function parsePatternList(raw, inputName) {
  const lines = raw.split('\n');
  const patterns = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    if (CONTROL_CHARS_RE.test(trimmed)) {
      throw new ConfigError(
        'E_PATTERN_INVALID',
        `Input "${inputName}" contains a pattern with NUL/control characters: ${JSON.stringify(trimmed)}.`
      );
    }
    patterns.push(trimmed);
  }
  return patterns;
}

function validateValidationMode(raw) {
  const value = raw || 'validate-then-submit';
  if (!VALIDATION_MODES.includes(value)) {
    throw new ConfigError(
      'E_INPUT_INVALID',
      `Input "validation-mode" must be one of ${VALIDATION_MODES.join(', ')} (got ${JSON.stringify(value)}).`
    );
  }
  return value;
}

function validateTimeoutSeconds(raw) {
  const value = raw || '30';
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 300) {
    throw new ConfigError(
      'E_TIMEOUT_INVALID',
      `Input "timeout-seconds" must be an integer between 1 and 300 (got ${JSON.stringify(value)}).`
    );
  }
  return n * 1000;
}

function validateBaseSha(raw) {
  if (!raw) return null;
  if (!/^[0-9a-fA-F]{7,64}$/.test(raw)) {
    throw new ConfigError(
      'E_INPUT_INVALID',
      `Input "base-sha" must be a 7-64 character hex commit SHA (got ${JSON.stringify(raw)}). ` +
        'Leave it empty to use the push event\'s base revision, or provide a full/short git SHA.'
    );
  }
  return raw;
}

function validateOnNoChange(raw) {
  const value = raw || 'skip';
  if (!ON_NO_CHANGE_VALUES.includes(value)) {
    throw new ConfigError(
      'E_INPUT_INVALID',
      `Input "on-no-change" must be one of ${ON_NO_CHANGE_VALUES.join(', ')} (got ${JSON.stringify(value)}).`
    );
  }
  return value;
}
