// End-to-end child-process runs of `node src/main.js` against a fake
// doc-sync server and a real temp git workspace, mirroring how the action
// actually runs inside a GitHub Actions job.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, closeSync, openSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initGitRepo, writeRepoFile, commitAll } from './helpers/git-fixture.js';
import { createFakeServer } from './helpers/fake-server.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.join(here, '..');
const mainJsPath = path.join(repoRoot, 'src', 'main.js');
const pkg = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));

const VALID_BINDING_ID = '85e454ce1183656f73c14ddec982feed20d540f13bbcabb03e474a11beaf344c';

function parseGithubOutput(content) {
  const result = {};
  const lines = content.split('\n');
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const idx = line.indexOf('<<');
    if (idx === -1) {
      i++;
      continue;
    }
    const name = line.slice(0, idx);
    const delimiter = line.slice(idx + 2);
    i++;
    const valueLines = [];
    while (i < lines.length && lines[i] !== delimiter) {
      valueLines.push(lines[i]);
      i++;
    }
    result[name] = valueLines.join('\n');
    i++; // skip the closing delimiter line
  }
  return result;
}

function readOutputs(outputFile) {
  let content = '';
  try {
    content = readFileSync(outputFile, 'utf8');
  } catch {
    return {};
  }
  return parseGithubOutput(content);
}

/** Build a one-commit git repo with a single markdown file under docs/handbook/. */
function buildWorkspace() {
  const repo = initGitRepo();
  writeRepoFile(repo, 'docs/handbook/a.md', '# a\n');
  const sha = commitAll(repo, 'initial');
  return { repo, sha };
}

function runMain({ repo, env: envOverrides }) {
  const runDir = mkdtempSync(path.join(tmpdir(), 'doc-sync-main-run-'));
  const outputFile = path.join(runDir, 'github-output.txt');
  const summaryFile = path.join(runDir, 'github-summary.md');
  // GITHUB_OUTPUT/GITHUB_STEP_SUMMARY are append-target files; the action
  // uses appendFileSync, which requires the file to already exist on some
  // platforms — create them empty up front.
  closeSync(openSync(outputFile, 'a'));
  closeSync(openSync(summaryFile, 'a'));

  const env = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    GITHUB_REPOSITORY: 'acme/widgets',
    GITHUB_REF: 'refs/heads/main',
    GITHUB_SERVER_URL: 'https://github.example.test',
    GITHUB_WORKSPACE: repo,
    GITHUB_OUTPUT: outputFile,
    GITHUB_STEP_SUMMARY: summaryFile,
    ...envOverrides,
  };

  // Async spawn, not spawnSync: the fake doc-sync server lives in THIS test
  // process, so the parent's event loop must stay free to answer the child's
  // HTTP requests. A synchronous spawn would deadlock (child waits on the
  // server; server waits on the blocked parent) until timeouts fire.
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [mainJsPath], { cwd: repo, env });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    const killer = setTimeout(() => child.kill('SIGKILL'), 15000);
    child.on('error', (err) => {
      clearTimeout(killer);
      rmSync(runDir, { recursive: true, force: true });
      reject(err);
    });
    child.on('close', (status) => {
      clearTimeout(killer);
      const outputs = readOutputs(outputFile);
      rmSync(runDir, { recursive: true, force: true });
      resolve({ status, stdout, stderr, outputs });
    });
  });
}

function baseInputEnv({ endpoint, sha, overrides = {} }) {
  return {
    GITHUB_SHA: sha,
    INPUT_ENDPOINT: endpoint,
    'INPUT_BINDING-ID': VALID_BINDING_ID,
    INPUT_TOKEN: 'fixture-token-value',
    INPUT_MODE: 'full',
    'INPUT_PATH-SCOPE': 'docs/handbook/',
    INPUT_INCLUDE: '',
    INPUT_EXCLUDE: '',
    'INPUT_VALIDATION-MODE': 'validate-then-submit',
    'INPUT_TIMEOUT-SECONDS': '10',
    'INPUT_BASE-SHA': '',
    'INPUT_ON-NO-CHANGE': 'skip',
    ...overrides,
  };
}

test('main.js: full validate-then-submit happy path', async () => {
  const { repo, sha } = buildWorkspace();
  const server = await createFakeServer(({ url }) => {
    if (url.endsWith('/validate-manifest')) return { status: 200, body: { valid: true, fileCount: 1 } };
    return {
      status: 200,
      body: {
        runId: 'run-happy',
        status: 'completed',
        replayed: false,
        counts: { created: 1, updated: 0, unchanged: 0, archived: 0, failed: 0, driftRepaired: 0 },
        outcomes: [],
      },
    };
  });
  try {
    const { status, stdout, stderr, outputs } = await runMain({
      repo,
      env: baseInputEnv({ endpoint: server.url, sha }),
    });

    assert.equal(status, 0, `expected exit 0, stderr: ${stderr}`);
    const firstLine = stdout.split('\n')[0];
    assert.match(firstLine, /^::add-mask::fixture-token-value$/);

    assert.equal(outputs.result, 'submitted');
    assert.equal(outputs.created, '1');
    assert.equal(outputs['run-id'], 'run-happy');
    assert.equal(outputs['integration-version'], pkg.version);
    assert.equal(server.requests.length, 2);
  } finally {
    await server.close();
    rmSync(repo, { recursive: true, force: true });
  }
});

test('main.js: incremental no-change -> result=skipped, exit 0, zero network calls', async () => {
  const { repo, sha } = buildWorkspace();
  const server = await createFakeServer(() => ({ status: 500, body: { error: 'should never be called' } }));
  try {
    const { status, outputs } = await runMain({
      repo,
      env: baseInputEnv({
        endpoint: server.url,
        sha,
        overrides: { INPUT_MODE: 'incremental', 'INPUT_BASE-SHA': sha }, // base === head -> empty diff
      }),
    });

    assert.equal(status, 0);
    assert.equal(outputs.result, 'skipped');
    assert.equal(server.requests.length, 0, 'no-change must make zero network calls');
  } finally {
    await server.close();
    rmSync(repo, { recursive: true, force: true });
  }
});

test('main.js: on-no-change=fail -> exit 1', async () => {
  const { repo, sha } = buildWorkspace();
  const server = await createFakeServer(() => ({ status: 500, body: { error: 'should never be called' } }));
  try {
    const { status } = await runMain({
      repo,
      env: baseInputEnv({
        endpoint: server.url,
        sha,
        overrides: { INPUT_MODE: 'incremental', 'INPUT_BASE-SHA': sha, 'INPUT_ON-NO-CHANGE': 'fail' },
      }),
    });
    assert.equal(status, 1);
    assert.equal(server.requests.length, 0);
  } finally {
    await server.close();
    rmSync(repo, { recursive: true, force: true });
  }
});

test('main.js: bad token -> exit 1, raw token never appears outside the mask line', async () => {
  const { repo, sha } = buildWorkspace();
  const server = await createFakeServer(() => ({ status: 403, body: { error: 'Forbidden', requestId: 'req-x' } }));
  try {
    const { status, stdout, stderr } = await runMain({
      repo,
      env: baseInputEnv({ endpoint: server.url, sha }),
    });

    assert.equal(status, 1);

    const stdoutLines = stdout.split('\n');
    const maskLine = stdoutLines[0];
    assert.match(maskLine, /^::add-mask::fixture-token-value$/);
    const stdoutRest = stdoutLines.slice(1).join('\n');
    assert.ok(!stdoutRest.includes('fixture-token-value'), 'token leaked into stdout beyond the mask line');
    assert.ok(!stderr.includes('fixture-token-value'), 'token leaked into stderr');
  } finally {
    await server.close();
    rmSync(repo, { recursive: true, force: true });
  }
});

test('main.js: server-side validation valid=false -> exit 1 mentioning the per-file code', async () => {
  const { repo, sha } = buildWorkspace();
  const server = await createFakeServer(() => ({
    status: 200,
    body: {
      valid: false,
      fileCount: 1,
      files: [{ path: 'docs/handbook/a.md', action: 'upsert', ok: false, code: 'HASH_MISMATCH' }],
    },
  }));
  try {
    // main.js writes its ::error:: annotation to stdout (never stderr) — see
    // the `process.stdout.write('::error::...')` catch handler at the
    // bottom of src/main.js.
    const { status, stdout } = await runMain({
      repo,
      env: baseInputEnv({ endpoint: server.url, sha }),
    });
    assert.equal(status, 1);
    assert.match(stdout, /HASH_MISMATCH/);
  } finally {
    await server.close();
    rmSync(repo, { recursive: true, force: true });
  }
});

test('main.js: submit counts.failed > 0 -> exit 1, but outputs are still written', async () => {
  const { repo, sha } = buildWorkspace();
  const server = await createFakeServer(({ url }) => {
    if (url.endsWith('/validate-manifest')) return { status: 200, body: { valid: true } };
    return {
      status: 200,
      body: {
        runId: 'run-failed',
        status: 'completed',
        counts: { created: 0, updated: 0, unchanged: 0, archived: 0, failed: 1, driftRepaired: 0 },
        outcomes: [{ path: 'docs/handbook/a.md', action: 'upsert', outcome: 'failed', error: 'boom' }],
      },
    };
  });
  try {
    const { status, outputs } = await runMain({
      repo,
      env: baseInputEnv({ endpoint: server.url, sha }),
    });
    assert.equal(status, 1);
    assert.equal(outputs.result, 'submitted');
    assert.equal(outputs.failed, '1');
    assert.equal(outputs['run-id'], 'run-failed');
  } finally {
    await server.close();
    rmSync(repo, { recursive: true, force: true });
  }
});
