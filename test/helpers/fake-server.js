// Minimal scripted HTTP fake for exercising transport.js / main.js against a
// real 127.0.0.1 server with no external network access. Each request is
// handled by calling `handler(ctx)` where `ctx` describes the parsed
// request; the handler returns `{status, body}` (body is JSON-serialized
// automatically unless `raw: true` is set, in which case `body` is written
// verbatim as text/plain — used for malformed-JSON tests).
//
// All requests are recorded (method, url, headers, parsed body, raw text) so
// tests can assert on request counts/shapes/idempotency-key reuse.

import http from 'node:http';

/**
 * @param {(ctx: {method: string, url: string, headers: object, body: any, rawBody: string, requestNumber: number}) => {status: number, body?: any, raw?: boolean, delayMs?: number}} handler
 * @returns {Promise<{url: string, requests: Array<object>, close: () => Promise<void>}>}
 */
export function createFakeServer(handler) {
  const requests = [];
  let requestNumber = 0;

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', async () => {
      requestNumber += 1;
      const rawBody = Buffer.concat(chunks).toString('utf8');
      let body = null;
      try {
        body = rawBody ? JSON.parse(rawBody) : null;
      } catch {
        body = null;
      }

      const ctx = {
        method: req.method,
        url: req.url,
        headers: req.headers,
        body,
        rawBody,
        requestNumber,
      };
      requests.push(ctx);

      let result;
      try {
        result = await handler(ctx);
      } catch (err) {
        result = { status: 500, body: { error: `handler threw: ${err && err.message}` } };
      }

      const finish = () => {
        res.statusCode = result.status;
        if (result.raw) {
          res.setHeader('Content-Type', 'text/plain');
          res.end(String(result.body ?? ''));
        } else {
          res.setHeader('Content-Type', 'application/json');
          res.end(result.body === undefined ? '' : JSON.stringify(result.body));
        }
      };

      if (result.delayMs) {
        setTimeout(finish, result.delayMs);
      } else {
        finish();
      }
    });
  });

  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        url: `http://127.0.0.1:${port}`,
        requests,
        close: () => new Promise((res) => server.close(() => res())),
      });
    });
  });
}

/**
 * Build a handler that returns scripted responses in sequence (one per
 * call), repeating the final entry if more requests arrive than scripted
 * responses.
 * @param {Array<{status: number, body?: any, raw?: boolean, delayMs?: number}>} responses
 */
export function scripted(responses) {
  return ({ requestNumber }) => {
    const idx = Math.min(requestNumber - 1, responses.length - 1);
    return responses[idx];
  };
}
