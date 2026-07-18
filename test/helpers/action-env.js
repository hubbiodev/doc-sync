// Shared env-fixture helpers for config.test.js / main.test.js. Generic
// (non-Hubbio) fixture values only.

/** A syntactically valid 64-char lowercase-hex binding id, not a real id. */
export const VALID_BINDING_ID = '85e454ce1183656f73c14ddec982feed20d540f13bbcabb03e474a11beaf344c';

/**
 * Build a complete, valid INPUT_* env map that parseConfig() accepts as-is.
 * Individual tests override/delete keys to exercise validation branches.
 * @param {object} [overrides]
 */
export function baseConfigEnv(overrides = {}) {
  return {
    INPUT_ENDPOINT: 'https://doc-sync.example.com',
    'INPUT_BINDING-ID': VALID_BINDING_ID,
    INPUT_TOKEN: 'fixture-token-value',
    INPUT_MODE: 'full',
    'INPUT_PATH-SCOPE': 'docs/handbook/',
    INPUT_INCLUDE: '',
    INPUT_EXCLUDE: '',
    'INPUT_VALIDATION-MODE': 'validate-then-submit',
    'INPUT_TIMEOUT-SECONDS': '30',
    'INPUT_BASE-SHA': '',
    'INPUT_ON-NO-CHANGE': 'skip',
    ...overrides,
  };
}
