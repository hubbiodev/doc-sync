import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseConfig, ConfigError } from '../src/config.js';
import { baseConfigEnv, VALID_BINDING_ID } from './helpers/action-env.js';

function expectConfigError(env, code, messageIncludes) {
  assert.throws(
    () => parseConfig(env),
    (err) => {
      assert.ok(err instanceof ConfigError, `expected ConfigError, got ${err}`);
      assert.equal(err.code, code);
      if (messageIncludes) assert.match(err.message, messageIncludes);
      return true;
    }
  );
}

test('parseConfig: accepts a fully valid env unchanged', () => {
  const config = parseConfig(baseConfigEnv());
  assert.equal(config.endpoint, 'https://doc-sync.example.com');
  assert.equal(config.bindingId, VALID_BINDING_ID);
  assert.equal(config.token, 'fixture-token-value');
  assert.equal(config.mode, 'full');
  assert.equal(config.pathScope, 'docs/handbook/');
  assert.deepEqual(config.include, ['**/*.md']);
  assert.deepEqual(config.exclude, []);
  assert.equal(config.validationMode, 'validate-then-submit');
  assert.equal(config.timeoutMs, 30000);
  assert.equal(config.baseSha, null);
  assert.equal(config.onNoChange, 'skip');
});

// --- required inputs missing ---------------------------------------------

test('parseConfig: missing endpoint -> E_INPUT_MISSING naming "endpoint"', () => {
  expectConfigError(baseConfigEnv({ INPUT_ENDPOINT: '' }), 'E_INPUT_MISSING', /"endpoint"/);
});

test('parseConfig: missing binding-id -> E_INPUT_MISSING naming "binding-id"', () => {
  expectConfigError(baseConfigEnv({ 'INPUT_BINDING-ID': '' }), 'E_INPUT_MISSING', /"binding-id"/);
});

test('parseConfig: missing token -> E_INPUT_MISSING naming "token"', () => {
  expectConfigError(baseConfigEnv({ INPUT_TOKEN: '' }), 'E_INPUT_MISSING', /"token"/);
});

test('parseConfig: missing path-scope -> E_INPUT_MISSING naming "path-scope"', () => {
  expectConfigError(baseConfigEnv({ 'INPUT_PATH-SCOPE': '' }), 'E_INPUT_MISSING', /"path-scope"/);
});

// --- endpoint URL validation ----------------------------------------------

test('parseConfig: endpoint requires https', () => {
  expectConfigError(baseConfigEnv({ INPUT_ENDPOINT: 'http://doc-sync.example.com' }), 'E_URL_INVALID', /https/);
});

test('parseConfig: endpoint allows http for localhost', () => {
  const config = parseConfig(baseConfigEnv({ INPUT_ENDPOINT: 'http://localhost:4000' }));
  assert.equal(config.endpoint, 'http://localhost:4000');
});

test('parseConfig: endpoint allows http for 127.0.0.1', () => {
  const config = parseConfig(baseConfigEnv({ INPUT_ENDPOINT: 'http://127.0.0.1:4000' }));
  assert.equal(config.endpoint, 'http://127.0.0.1:4000');
});

test('parseConfig: endpoint rejects embedded credentials', () => {
  expectConfigError(
    baseConfigEnv({ INPUT_ENDPOINT: 'https://user:pass@doc-sync.example.com' }),
    'E_URL_INVALID',
    /credentials/
  );
});

test('parseConfig: endpoint rejects a query string', () => {
  expectConfigError(baseConfigEnv({ INPUT_ENDPOINT: 'https://doc-sync.example.com?x=1' }), 'E_URL_INVALID', /query/);
});

test('parseConfig: endpoint rejects a fragment', () => {
  expectConfigError(baseConfigEnv({ INPUT_ENDPOINT: 'https://doc-sync.example.com#frag' }), 'E_URL_INVALID', /fragment/);
});

test('parseConfig: endpoint rejects a malformed URL', () => {
  expectConfigError(baseConfigEnv({ INPUT_ENDPOINT: 'not a url' }), 'E_URL_INVALID');
});

test('parseConfig: endpoint strips trailing slashes', () => {
  const config = parseConfig(baseConfigEnv({ INPUT_ENDPOINT: 'https://doc-sync.example.com/api///' }));
  assert.equal(config.endpoint, 'https://doc-sync.example.com/api');
});

// --- binding-id format -----------------------------------------------------

test('parseConfig: binding-id rejects wrong length', () => {
  expectConfigError(baseConfigEnv({ 'INPUT_BINDING-ID': 'abc123' }), 'E_BINDING_ID_INVALID', /64/);
});

test('parseConfig: binding-id rejects uppercase hex', () => {
  const upper = VALID_BINDING_ID.toUpperCase();
  expectConfigError(baseConfigEnv({ 'INPUT_BINDING-ID': upper }), 'E_BINDING_ID_INVALID');
});

test('parseConfig: binding-id rejects non-hex characters', () => {
  const bad = `z${VALID_BINDING_ID.slice(1)}`;
  expectConfigError(baseConfigEnv({ 'INPUT_BINDING-ID': bad }), 'E_BINDING_ID_INVALID');
});

// --- mode enum ---------------------------------------------------------------

test('parseConfig: mode defaults to full when unset', () => {
  const config = parseConfig(baseConfigEnv({ INPUT_MODE: '' }));
  assert.equal(config.mode, 'full');
});

test('parseConfig: mode accepts incremental', () => {
  const config = parseConfig(baseConfigEnv({ INPUT_MODE: 'incremental' }));
  assert.equal(config.mode, 'incremental');
});

test('parseConfig: mode rejects unknown values -> E_MODE_INVALID', () => {
  expectConfigError(baseConfigEnv({ INPUT_MODE: 'bogus' }), 'E_MODE_INVALID');
});

// --- path-scope safety -------------------------------------------------------

test('parseConfig: path-scope rejects a leading slash', () => {
  expectConfigError(baseConfigEnv({ 'INPUT_PATH-SCOPE': '/docs' }), 'E_SCOPE_INVALID', /leading slash/);
});

test('parseConfig: path-scope rejects ".." traversal', () => {
  expectConfigError(baseConfigEnv({ 'INPUT_PATH-SCOPE': 'docs/../secret' }), 'E_SCOPE_INVALID', /\.\./);
});

test('parseConfig: path-scope rejects backslashes', () => {
  expectConfigError(baseConfigEnv({ 'INPUT_PATH-SCOPE': 'docs\\handbook' }), 'E_SCOPE_INVALID', /backslash/);
});

test('parseConfig: path-scope rejects control characters', () => {
  expectConfigError(baseConfigEnv({ 'INPUT_PATH-SCOPE': 'docs/\x07handbook' }), 'E_SCOPE_INVALID', /control/);
});

test('parseConfig: path-scope normalizes to a single trailing slash (no input slash)', () => {
  const config = parseConfig(baseConfigEnv({ 'INPUT_PATH-SCOPE': 'docs/handbook' }));
  assert.equal(config.pathScope, 'docs/handbook/');
});

test('parseConfig: path-scope normalizes to a single trailing slash (input already has one)', () => {
  const config = parseConfig(baseConfigEnv({ 'INPUT_PATH-SCOPE': 'docs/handbook/' }));
  assert.equal(config.pathScope, 'docs/handbook/');
});

test('parseConfig: path-scope collapses internal empty segments', () => {
  const config = parseConfig(baseConfigEnv({ 'INPUT_PATH-SCOPE': 'docs//handbook//' }));
  assert.equal(config.pathScope, 'docs/handbook/');
});

// --- include/exclude parsing --------------------------------------------------

test('parseConfig: include default is **/*.md when unset', () => {
  const config = parseConfig(baseConfigEnv({ INPUT_INCLUDE: '' }));
  assert.deepEqual(config.include, ['**/*.md']);
});

test('parseConfig: exclude default is empty array when unset', () => {
  const config = parseConfig(baseConfigEnv({ INPUT_EXCLUDE: '' }));
  assert.deepEqual(config.exclude, []);
});

test('parseConfig: include/exclude split on newlines, skip blanks and # comments', () => {
  const config = parseConfig(
    baseConfigEnv({
      INPUT_INCLUDE: '**/*.md\n\n# a comment\n  guides/**  \n',
      INPUT_EXCLUDE: '# nothing excluded yet\n\ndrafts/**\n',
    })
  );
  assert.deepEqual(config.include, ['**/*.md', 'guides/**']);
  assert.deepEqual(config.exclude, ['drafts/**']);
});

test('parseConfig: include/exclude pattern with control characters -> E_PATTERN_INVALID', () => {
  expectConfigError(baseConfigEnv({ INPUT_INCLUDE: '**/*.md\nbad\x01pattern' }), 'E_PATTERN_INVALID', /"include"/);
});

test('parseConfig: exclude pattern with control characters names "exclude"', () => {
  expectConfigError(baseConfigEnv({ INPUT_EXCLUDE: 'bad\x01pattern' }), 'E_PATTERN_INVALID', /"exclude"/);
});

// --- validation-mode enum -----------------------------------------------------

test('parseConfig: validation-mode defaults to validate-then-submit', () => {
  const config = parseConfig(baseConfigEnv({ 'INPUT_VALIDATION-MODE': '' }));
  assert.equal(config.validationMode, 'validate-then-submit');
});

for (const mode of ['validate-only', 'validate-then-submit', 'submit-only']) {
  test(`parseConfig: validation-mode accepts "${mode}"`, () => {
    const config = parseConfig(baseConfigEnv({ 'INPUT_VALIDATION-MODE': mode }));
    assert.equal(config.validationMode, mode);
  });
}

test('parseConfig: validation-mode rejects unknown values -> E_INPUT_INVALID', () => {
  expectConfigError(baseConfigEnv({ 'INPUT_VALIDATION-MODE': 'bogus' }), 'E_INPUT_INVALID');
});

// --- timeout bounds ------------------------------------------------------------

test('parseConfig: timeout-seconds defaults to 30s (30000ms)', () => {
  const config = parseConfig(baseConfigEnv({ 'INPUT_TIMEOUT-SECONDS': '' }));
  assert.equal(config.timeoutMs, 30000);
});

test('parseConfig: timeout-seconds of 0 is invalid', () => {
  expectConfigError(baseConfigEnv({ 'INPUT_TIMEOUT-SECONDS': '0' }), 'E_TIMEOUT_INVALID');
});

test('parseConfig: timeout-seconds of 301 is invalid', () => {
  expectConfigError(baseConfigEnv({ 'INPUT_TIMEOUT-SECONDS': '301' }), 'E_TIMEOUT_INVALID');
});

test('parseConfig: timeout-seconds of 300 is valid (upper bound)', () => {
  const config = parseConfig(baseConfigEnv({ 'INPUT_TIMEOUT-SECONDS': '300' }));
  assert.equal(config.timeoutMs, 300000);
});

test('parseConfig: timeout-seconds of 1 is valid (lower bound)', () => {
  const config = parseConfig(baseConfigEnv({ 'INPUT_TIMEOUT-SECONDS': '1' }));
  assert.equal(config.timeoutMs, 1000);
});

test('parseConfig: timeout-seconds non-numeric is invalid', () => {
  expectConfigError(baseConfigEnv({ 'INPUT_TIMEOUT-SECONDS': 'soon' }), 'E_TIMEOUT_INVALID');
});

test('parseConfig: timeout-seconds rejects a non-integer', () => {
  expectConfigError(baseConfigEnv({ 'INPUT_TIMEOUT-SECONDS': '30.5' }), 'E_TIMEOUT_INVALID');
});

// --- base-sha format -------------------------------------------------------------

test('parseConfig: base-sha empty resolves to null', () => {
  const config = parseConfig(baseConfigEnv({ 'INPUT_BASE-SHA': '' }));
  assert.equal(config.baseSha, null);
});

test('parseConfig: base-sha accepts a short 7-char hex sha', () => {
  const config = parseConfig(baseConfigEnv({ 'INPUT_BASE-SHA': 'abc1234' }));
  assert.equal(config.baseSha, 'abc1234');
});

test('parseConfig: base-sha accepts a full 40-char hex sha', () => {
  const sha = 'a'.repeat(40);
  const config = parseConfig(baseConfigEnv({ 'INPUT_BASE-SHA': sha }));
  assert.equal(config.baseSha, sha);
});

test('parseConfig: base-sha rejects fewer than 7 characters', () => {
  expectConfigError(baseConfigEnv({ 'INPUT_BASE-SHA': 'abc12' }), 'E_INPUT_INVALID');
});

test('parseConfig: base-sha rejects non-hex characters', () => {
  expectConfigError(baseConfigEnv({ 'INPUT_BASE-SHA': 'zzzzzzz' }), 'E_INPUT_INVALID');
});

test('parseConfig: base-sha rejects more than 64 characters', () => {
  expectConfigError(baseConfigEnv({ 'INPUT_BASE-SHA': 'a'.repeat(65) }), 'E_INPUT_INVALID');
});

// --- on-no-change enum -------------------------------------------------------------

test('parseConfig: on-no-change defaults to skip', () => {
  const config = parseConfig(baseConfigEnv({ 'INPUT_ON-NO-CHANGE': '' }));
  assert.equal(config.onNoChange, 'skip');
});

test('parseConfig: on-no-change accepts fail', () => {
  const config = parseConfig(baseConfigEnv({ 'INPUT_ON-NO-CHANGE': 'fail' }));
  assert.equal(config.onNoChange, 'fail');
});

test('parseConfig: on-no-change rejects unknown values -> E_INPUT_INVALID', () => {
  expectConfigError(baseConfigEnv({ 'INPUT_ON-NO-CHANGE': 'bogus' }), 'E_INPUT_INVALID');
});
