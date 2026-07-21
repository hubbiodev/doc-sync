// Entrypoint / orchestrator for the Hubbio Managed Notes Sync action.
//
// Step 1 below (mask + register the token) MUST be the very first thing
// this module does at runtime, before any other code can print. Static ESM
// imports execute top-level module code before this file's own body runs,
// so the discovery/manifest/transport modules (owned by other workstreams)
// are imported dynamically *after* masking, guaranteeing no import-time
// side effect from those modules can ever precede the mask line. Worker 2's
// own modules (config/context/redact/version/outputs) are statically
// imported below since they are known to be side-effect-free at import time.

import { parseConfig } from './config.js';
import { deriveContext } from './context.js';
import { registerSecret, redactSecrets, safeErrorMessage } from './redact.js';
import { INTEGRATION_NAME, resolveVersion } from './version.js';
import { writeOutputs, writeSummary } from './outputs.js';

const LOG_PREFIX = '[doc-sync]';

async function run(env) {
  // --- Step 1: mask the token before anything else can print. ---
  const rawToken = env.INPUT_TOKEN || '';
  if (rawToken) {
    process.stdout.write(`::add-mask::${rawToken}\n`);
    registerSecret(rawToken);
  }

  const [{ discoverFullCorpus }, { detectChanges, makeGit }, { buildManifest }, { preflight, LIMITS }, transport] =
    await Promise.all([
      import('./discover.js'),
      import('./changes.js'),
      import('./manifest.js'),
      import('./limits.js'),
      import('./transport.js'),
    ]);
  const { validateManifest, submitManifest } = transport;

  // --- Step 2: parse inputs and derive GitHub context. ---
  const config = parseConfig(env);
  const context = deriveContext(env, {});
  const integrationVersion = resolveVersion();
  const integration = { name: INTEGRATION_NAME, version: integrationVersion };

  log(`starting mode=${config.mode} validation-mode=${config.validationMode} repository=${context.repository} revision=${context.revision}`);
  log(
    `limits: max-files=${LIMITS.MAX_FILES} max-file-bytes=${LIMITS.MAX_FILE_BYTES} ` +
      `max-aggregate-content-bytes=${LIMITS.MAX_AGGREGATE_CONTENT_BYTES} ` +
      `max-serialized-request-bytes=${LIMITS.MAX_SERIALIZED_REQUEST_BYTES} ` +
      `max-full-reconciliation-scope=${LIMITS.MAX_FULL_RECONCILIATION_SCOPE}`
  );

  // --- Step 3: discover the corpus (full) or the changeset (incremental). ---
  let entries;
  if (config.mode === 'full') {
    const corpus = discoverFullCorpus({
      workspace: context.workspace,
      pathScope: config.pathScope,
      include: config.include,
      exclude: config.exclude,
    });
    entries = corpus;
  } else {
    const baseSha = config.baseSha || context.eventBefore || null;
    const changes = detectChanges({
      workspace: context.workspace,
      pathScope: config.pathScope,
      include: config.include,
      exclude: config.exclude,
      baseSha,
      headSha: context.revision,
      git: makeGit(context.workspace),
    });
    entries = changes.entries;
  }

  if (config.mode === 'incremental' && entries.length === 0) {
    if (config.onNoChange === 'fail') {
      throw Object.assign(
        new Error(
          'Incremental sync found no changes under the configured path-scope, and "on-no-change" is set to ' +
            '"fail". Set on-no-change: skip to treat this as success, or verify the base/head revisions.'
        ),
        { code: 'E_NO_CHANGE' }
      );
    }
    log('no changes detected; skipping (no network calls made)');
    finish(env, {
      result: 'skipped',
      runId: '',
      counts: emptyCounts(),
      warningCount: 0,
      fileCount: 0,
      manifestBytes: 0,
      integrationVersion,
      context,
    });
    return;
  }

  // --- Step 4: build the manifest and preflight it against server limits. ---
  const { manifest, fileCount, manifestBytes } = buildManifest({
    config,
    context,
    entries,
    integration,
  });

  const preflightResult = preflight({ manifest, manifestBytes, entries });

  log(
    `preflight ok: files=${preflightResult.fileCount} largest-file-bytes=${preflightResult.largestFileBytes} ` +
      `aggregate-content-bytes=${preflightResult.aggregateContentBytes} ` +
      `manifest-bytes=${preflightResult.manifestBytes} mode=${config.mode} revision=${context.revision} ` +
      `integration-version=${integrationVersion}`
  );
  for (const warning of preflightResult.warnings || []) {
    log(`warning: ${warning}`);
  }

  // --- Step 5: validate/submit per validation-mode. The idempotency key is embedded in the
  // manifest by buildManifest and is content-derived, so every attempt/retry reuses it. ---
  const transportArgs = {
    endpoint: config.endpoint,
    bindingId: config.bindingId,
    token: config.token,
    manifest,
    timeoutMs: config.timeoutMs,
    integration,
  };

  let result;
  let runId = '';
  let counts = emptyCounts();
  let warningCount = 0;
  let submission = null;

  if (config.validationMode !== 'submit-only') {
    const validation = await validateManifest({ ...transportArgs, fetchImpl: fetch });
    log(`validation complete: valid=${validation.valid} files=${validation.fileCount ?? fileCount}`);
    if (validation.valid === false) {
      throw invalidManifestError(validation);
    }
    result = 'validated';
  }
  if (config.validationMode !== 'validate-only') {
    submission = await submitManifest({ ...transportArgs, fetchImpl: fetch });
    log(`submission complete: run-id=${submission.runId || ''} replayed=${submission.replayed === true}`);
    result = 'submitted';
    runId = submission.runId || '';
    counts = submission.counts || emptyCounts();
    warningCount = (submission.outcomes || []).reduce((sum, o) => sum + (o.warningCount || 0), 0);
  }

  finish(env, {
    result,
    runId,
    counts,
    warningCount,
    fileCount,
    manifestBytes,
    integrationVersion,
    context,
  });

  if (submission && (counts.failed ?? 0) > 0) {
    throw failedOutcomesError(submission);
  }
}

function emptyCounts() {
  return { created: 0, updated: 0, unchanged: 0, archived: 0, failed: 0, driftRepaired: 0 };
}

function invalidManifestError(validation) {
  const failing = (validation.files || [])
    .filter((f) => f && f.ok === false)
    .slice(0, 16)
    .map((f) => `${f.path} (${f.code || 'INVALID'})`);
  return Object.assign(
    new Error(
      `Server-side validation rejected the manifest (valid=false)${failing.length ? `: ${failing.join(', ')}` : ''}. ` +
        'HASH_MISMATCH means the submitted contentHash does not match the server-computed hash of content — ' +
        'ensure files are read and hashed as UTF-8 without newline conversion, then retry.'
    ),
    { code: 'E_VALIDATION_FAILED' }
  );
}

function failedOutcomesError(submission) {
  const failed = (submission.outcomes || [])
    .filter((o) => o && o.outcome === 'failed')
    .slice(0, 16)
    .map((o) => `${o.path}${o.error ? `: ${String(o.error).slice(0, 300)}` : ''}`);
  return Object.assign(
    new Error(
      `Sync run ${submission.runId || ''} completed with ${submission.counts?.failed ?? 'some'} failed file(s)` +
        `${failed.length ? ` — ${failed.join('; ')}` : ''}. Outputs were still written; inspect the failed paths and retry.`
    ),
    { code: 'E_SYNC_FAILED_FILES' }
  );
}

function resolvedActionRef(context) {
  if (context.actionRepository && context.actionRef) {
    return `${context.actionRepository}@${context.actionRef}`;
  }
  return context.actionRepository || context.actionRef || '';
}

function finish(env, { result, runId, counts, warningCount, fileCount, manifestBytes, integrationVersion, context }) {
  const outputs = {
    result,
    'run-id': runId,
    created: counts.created ?? 0,
    updated: counts.updated ?? 0,
    unchanged: counts.unchanged ?? 0,
    archived: counts.archived ?? 0,
    failed: counts.failed ?? 0,
    'drift-repaired': counts.driftRepaired ?? 0,
    'warning-count': warningCount,
    'file-count': fileCount,
    'manifest-bytes': manifestBytes,
    'integration-version': integrationVersion,
    'resolved-action-ref': resolvedActionRef(context),
  };

  writeOutputs(env, outputs);
  writeSummary(env, [
    '### Hubbio Managed Notes Sync',
    '',
    `- result: \`${result}\``,
    `- run-id: \`${runId || '(none)'}\``,
    `- files: ${fileCount}`,
    `- manifest bytes: ${manifestBytes}`,
    `- created/updated/unchanged/archived/failed/drift-repaired: ` +
      `${outputs.created}/${outputs.updated}/${outputs.unchanged}/${outputs.archived}/${outputs.failed}/${outputs['drift-repaired']}`,
    `- warnings: ${warningCount}`,
    `- integration: \`${INTEGRATION_NAME}@${integrationVersion}\``,
  ]);

  log(`done: result=${result} run-id=${runId || '(none)'}`);
}

function log(message) {
  process.stdout.write(`${LOG_PREFIX} ${redactSecrets(String(message))}\n`);
}

run(process.env)
  .then(() => {
    process.exit(0);
  })
  .catch((err) => {
    process.stdout.write(`::error::${redactSecrets(safeErrorMessage(err))}\n`);
    process.exit(1);
  });
