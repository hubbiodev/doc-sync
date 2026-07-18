import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateManifest, submitManifest, TransportError } from '../src/transport.js';
import { registerSecret } from '../src/redact.js';
import { createFakeServer, scripted } from './helpers/fake-server.js';

const BINDING_ID = '85e454ce1183656f73c14ddec982feed20d540f13bbcabb03e474a11beaf344c';
const INTEGRATION = { name: 'hubbiodev/doc-sync', version: '1.0.0' };

function fixtureManifest(overrides = {}) {
  return {
    schemaVersion: 1,
    idempotencyKey: 'deadbeef'.repeat(8),
    source: { adapterId: 'ci-manifest', repo: 'acme/widgets', ref: 'main', pathScope: 'docs/handbook' },
    revision: { id: '0123456789abcdef0123456789abcdef01234567', at: '2024-01-01T00:00:00Z' },
    mode: 'full',
    files: [{ path: 'docs/handbook/a.md', action: 'upsert', contentHash: 'a'.repeat(64), content: '# a' }],
    ...overrides,
  };
}

function recordingSleep() {
  const calls = [];
  const sleepImpl = (ms) => {
    calls.push(ms);
    return Promise.resolve();
  };
  sleepImpl.calls = calls;
  return sleepImpl;
}

// --- validate success --------------------------------------------------------

test('validateManifest: success — URL, headers, body, response normalization', async () => {
  const server = await createFakeServer(({ requestNumber }) => ({
    status: 200,
    body: {
      requestId: 'req-1',
      bindingId: BINDING_ID,
      valid: true,
      mode: 'full',
      fileCount: 1,
      files: [{ path: 'docs/handbook/a.md', action: 'upsert', ok: true, code: 'OK' }],
    },
  }));
  try {
    const manifest = fixtureManifest();
    const result = await validateManifest({
      endpoint: `${server.url}/api`,
      bindingId: BINDING_ID,
      token: 'fixture-token',
      manifest,
      timeoutMs: 2000,
      integration: INTEGRATION,
    });

    assert.equal(server.requests.length, 1);
    const req = server.requests[0];
    assert.equal(req.method, 'POST');
    assert.equal(req.url, `/api/v1/doc-sync/bindings/${BINDING_ID}/validate-manifest`);
    assert.equal(req.headers['x-doc-sync-token'], 'fixture-token');
    assert.equal(req.headers['user-agent'], 'hubbiodev/doc-sync/1.0.0');
    assert.match(req.headers['content-type'], /application\/json/);
    assert.deepEqual(req.body, manifest);

    assert.equal(result.valid, true);
    assert.equal(result.requestId, 'req-1');
    assert.equal(result.fileCount, 1);
    assert.equal(result.files[0].code, 'OK');
  } finally {
    await server.close();
  }
});

test('buildHeaders: falls back to a default User-Agent when integration is omitted', async () => {
  const server = await createFakeServer(() => ({ status: 200, body: { valid: true } }));
  try {
    await validateManifest({
      endpoint: server.url,
      bindingId: BINDING_ID,
      token: 't',
      manifest: fixtureManifest(),
      timeoutMs: 2000,
    });
    assert.equal(server.requests[0].headers['user-agent'], 'hubbiodev/doc-sync/0.0.0');
  } finally {
    await server.close();
  }
});

// --- submit success ------------------------------------------------------------

test('submitManifest: success — counts normalized, runId, replayed passthrough', async () => {
  const server = await createFakeServer(() => ({
    status: 200,
    body: {
      requestId: 'req-2',
      runId: 'run-1',
      status: 'completed',
      replayed: true,
      mode: 'full',
      revision: { id: '0123456789abcdef0123456789abcdef01234567', at: '2024-01-01T00:00:00Z' },
      counts: { created: 2, updated: 1 },
      outcomes: [],
    },
  }));
  try {
    const result = await submitManifest({
      endpoint: server.url,
      bindingId: BINDING_ID,
      token: 't',
      manifest: fixtureManifest(),
      timeoutMs: 2000,
      integration: INTEGRATION,
    });
    assert.equal(server.requests[0].url, `/v1/doc-sync/bindings/${BINDING_ID}/manifest`);
    assert.equal(result.runId, 'run-1');
    assert.equal(result.replayed, true);
    assert.deepEqual(result.counts, { created: 2, updated: 1, unchanged: 0, archived: 0, failed: 0, driftRepaired: 0 });
  } finally {
    await server.close();
  }
});

test('validate-then-submit: reuses the identical manifest body, including idempotencyKey', async () => {
  const server = await createFakeServer(({ requestNumber }) =>
    requestNumber === 1
      ? { status: 200, body: { valid: true } }
      : { status: 200, body: { runId: 'run-1', status: 'completed', counts: {} } }
  );
  try {
    const manifest = fixtureManifest();
    const args = { endpoint: server.url, bindingId: BINDING_ID, token: 't', manifest, timeoutMs: 2000, integration: INTEGRATION };
    await validateManifest(args);
    await submitManifest(args);

    assert.equal(server.requests.length, 2);
    assert.deepEqual(server.requests[0].body, server.requests[1].body);
    assert.equal(server.requests[0].body.idempotencyKey, manifest.idempotencyKey);
    assert.equal(server.requests[1].body.idempotencyKey, manifest.idempotencyKey);
  } finally {
    await server.close();
  }
});

// --- non-retryable errors -------------------------------------------------------

test('validateManifest: bad token -> uniform 403 Forbidden -> E_FORBIDDEN, category auth, not retried', async () => {
  const server = await createFakeServer(() => ({ status: 403, body: { error: 'Forbidden', requestId: 'req-3' } }));
  try {
    await assert.rejects(
      () =>
        validateManifest({
          endpoint: server.url,
          bindingId: BINDING_ID,
          token: 'wrong-token',
          manifest: fixtureManifest(),
          timeoutMs: 2000,
        }),
      (err) => {
        assert.ok(err instanceof TransportError);
        assert.equal(err.code, 'E_FORBIDDEN');
        assert.equal(err.category, 'auth');
        assert.equal(err.status, 403);
        assert.match(err.message, /token/i);
        assert.match(err.message, /binding/i);
        assert.match(err.message, /disabled/i);
        return true;
      }
    );
    assert.equal(server.requests.length, 1, 'auth failures must not be retried');
  } finally {
    await server.close();
  }
});

test('validateManifest: disabled binding produces the SAME uniform 403 Forbidden as a bad token (server does not distinguish by design)', async () => {
  // The deployed server intentionally returns the identical {error:'Forbidden'}
  // body for invalid-token, unknown-binding, and disabled-binding — this test
  // documents that the client surfaces the same E_FORBIDDEN code/category for
  // that same body regardless of which underlying cause produced it.
  const server = await createFakeServer(() => ({ status: 403, body: { error: 'Forbidden', requestId: 'req-4' } }));
  try {
    await assert.rejects(
      () =>
        validateManifest({
          endpoint: server.url,
          bindingId: BINDING_ID,
          token: 'a-valid-looking-token',
          manifest: fixtureManifest(),
          timeoutMs: 2000,
        }),
      (err) => {
        assert.equal(err.code, 'E_FORBIDDEN');
        assert.equal(err.category, 'auth');
        return true;
      }
    );
  } finally {
    await server.close();
  }
});

test('submitManifest: scope-rejected 403 -> E_SCOPE_REJECTED, reason surfaced', async () => {
  const server = await createFakeServer(() => ({
    status: 403,
    body: { error: 'Manifest scope rejected (path-outside-scope)', requestId: 'req-5' },
  }));
  try {
    await assert.rejects(
      () =>
        submitManifest({
          endpoint: server.url,
          bindingId: BINDING_ID,
          token: 't',
          manifest: fixtureManifest(),
          timeoutMs: 2000,
        }),
      (err) => {
        assert.equal(err.code, 'E_SCOPE_REJECTED');
        assert.equal(err.category, 'validation');
        assert.equal(err.requestId, 'req-5');
        assert.match(err.message, /path-outside-scope/);
        assert.match(err.safeDetail, /path-outside-scope/);
        return true;
      }
    );
    assert.equal(server.requests.length, 1);
  } finally {
    await server.close();
  }
});

test('submitManifest: 400 -> E_MANIFEST_REJECTED, not retried', async () => {
  const server = await createFakeServer(() => ({
    status: 400,
    body: { error: 'Invalid manifest — bad field', requestId: 'req-6' },
  }));
  try {
    await assert.rejects(
      () => submitManifest({ endpoint: server.url, bindingId: BINDING_ID, token: 't', manifest: fixtureManifest(), timeoutMs: 2000 }),
      (err) => {
        assert.equal(err.code, 'E_MANIFEST_REJECTED');
        assert.equal(err.category, 'validation');
        return true;
      }
    );
    assert.equal(server.requests.length, 1);
  } finally {
    await server.close();
  }
});

test('validateManifest: 404 -> E_ENDPOINT_NOT_FOUND with /api remediation', async () => {
  const server = await createFakeServer(() => ({ status: 404, body: {} }));
  try {
    await assert.rejects(
      () => validateManifest({ endpoint: server.url, bindingId: BINDING_ID, token: 't', manifest: fixtureManifest(), timeoutMs: 2000 }),
      (err) => {
        assert.equal(err.code, 'E_ENDPOINT_NOT_FOUND');
        assert.match(err.message, /\/api/);
        return true;
      }
    );
  } finally {
    await server.close();
  }
});

test('submitManifest: 413 -> E_REQUEST_TOO_LARGE', async () => {
  const server = await createFakeServer(() => ({ status: 413, body: { error: 'Payload too large', requestId: 'req-7' } }));
  try {
    await assert.rejects(
      () => submitManifest({ endpoint: server.url, bindingId: BINDING_ID, token: 't', manifest: fixtureManifest(), timeoutMs: 2000 }),
      (err) => {
        assert.equal(err.code, 'E_REQUEST_TOO_LARGE');
        return true;
      }
    );
  } finally {
    await server.close();
  }
});

test('validateManifest: malformed 200 JSON -> E_RESPONSE_MALFORMED', async () => {
  const server = await createFakeServer(() => ({ status: 200, raw: true, body: 'not json {{{' }));
  try {
    await assert.rejects(
      () => validateManifest({ endpoint: server.url, bindingId: BINDING_ID, token: 't', manifest: fixtureManifest(), timeoutMs: 2000 }),
      (err) => {
        assert.equal(err.code, 'E_RESPONSE_MALFORMED');
        assert.equal(err.category, 'server');
        return true;
      }
    );
  } finally {
    await server.close();
  }
});

// --- retryable errors -----------------------------------------------------------

test('validateManifest: timeout retries then throws E_TIMEOUT after exhausting attempts', async () => {
  const server = await createFakeServer(() => ({ status: 200, body: { valid: true }, delayMs: 250 }));
  try {
    const sleepImpl = recordingSleep();
    await assert.rejects(
      () =>
        validateManifest({
          endpoint: server.url,
          bindingId: BINDING_ID,
          token: 't',
          manifest: fixtureManifest(),
          timeoutMs: 40,
          sleepImpl,
        }),
      (err) => {
        assert.equal(err.code, 'E_TIMEOUT');
        assert.equal(err.category, 'timeout');
        assert.match(err.message, /after 3 attempts/);
        return true;
      }
    );
    assert.equal(server.requests.length, 3);
    assert.deepEqual(sleepImpl.calls, [1000, 4000]);
  } finally {
    await server.close();
  }
});

test('submitManifest: 503 then 200 succeeds after one retry (2 requests, backoff [1000])', async () => {
  const server = await createFakeServer(
    scripted([
      { status: 503, body: { error: 'Service unavailable', requestId: 'req-8' } },
      { status: 200, body: { runId: 'run-2', status: 'completed', counts: { created: 1 } } },
    ])
  );
  try {
    const sleepImpl = recordingSleep();
    const result = await submitManifest({
      endpoint: server.url,
      bindingId: BINDING_ID,
      token: 't',
      manifest: fixtureManifest(),
      timeoutMs: 2000,
      sleepImpl,
    });
    assert.equal(result.runId, 'run-2');
    assert.equal(server.requests.length, 2);
    assert.deepEqual(sleepImpl.calls, [1000]);
  } finally {
    await server.close();
  }
});

test('submitManifest: 429 is retried', async () => {
  const server = await createFakeServer(
    scripted([
      { status: 429, body: { error: 'Too many requests', requestId: 'req-9' } },
      { status: 200, body: { runId: 'run-3', status: 'completed', counts: {} } },
    ])
  );
  try {
    const sleepImpl = recordingSleep();
    const result = await submitManifest({
      endpoint: server.url,
      bindingId: BINDING_ID,
      token: 't',
      manifest: fixtureManifest(),
      timeoutMs: 2000,
      sleepImpl,
    });
    assert.equal(result.runId, 'run-3');
    assert.equal(server.requests.length, 2);
  } finally {
    await server.close();
  }
});

test('submitManifest: 500 retried 3 times total then throws E_SERVER_ERROR with attempt count', async () => {
  const server = await createFakeServer(() => ({ status: 500, body: { error: 'Doc sync run failed', requestId: 'req-10' } }));
  try {
    const sleepImpl = recordingSleep();
    await assert.rejects(
      () =>
        submitManifest({
          endpoint: server.url,
          bindingId: BINDING_ID,
          token: 't',
          manifest: fixtureManifest(),
          timeoutMs: 2000,
          sleepImpl,
        }),
      (err) => {
        assert.equal(err.code, 'E_SERVER_ERROR');
        assert.equal(err.category, 'server');
        assert.match(err.message, /after 3 attempts/);
        return true;
      }
    );
    assert.equal(server.requests.length, 3);
    assert.deepEqual(sleepImpl.calls, [1000, 4000]);
  } finally {
    await server.close();
  }
});

// --- redaction --------------------------------------------------------------------

test('redaction: a token echoed back in a server error body never appears in the thrown message/safeDetail', async () => {
  const secretToken = 'super-secret-token-value-12345';
  registerSecret(secretToken);

  const server = await createFakeServer(() => ({
    status: 400,
    body: { error: `Invalid manifest — token ${secretToken} was present in an unexpected field`, requestId: 'req-11' },
  }));
  try {
    await assert.rejects(
      () =>
        submitManifest({
          endpoint: server.url,
          bindingId: BINDING_ID,
          token: secretToken,
          manifest: fixtureManifest(),
          timeoutMs: 2000,
        }),
      (err) => {
        assert.ok(!err.message.includes(secretToken), 'message must not contain the raw token');
        assert.ok(!err.safeDetail.includes(secretToken), 'safeDetail must not contain the raw token');
        assert.match(err.message, /\*\*\*/);
        return true;
      }
    );
  } finally {
    await server.close();
  }
});
