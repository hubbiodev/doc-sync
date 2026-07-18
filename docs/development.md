# Development

## Repository layout

```
action.yml                                 # Action metadata: inputs, outputs, node20 entrypoint
package.json / package-lock.json           # version source of truth, dev-only dependency, npm test script
src/
  main.js         # entrypoint/orchestrator — masks token, wires the modules below together
  config.js       # input parsing & validation
  context.js      # GitHub Actions run-context derivation
  outputs.js      # GITHUB_OUTPUT + GITHUB_STEP_SUMMARY writer
  redact.js       # credential scrubbing choke-point
  version.js      # integration name/version resolution
  glob.js         # dependency-free glob matcher
  discover.js     # full-mode corpus discovery
  changes.js      # incremental git change/rename detection
  manifest.js     # manifest assembly + idempotency key
  limits.js       # limit constants + preflight
  transport.js    # validate/submit HTTP client, retry, error classification
schemas/manifest.schema.json               # documentation schema of the deployed manifest contract
examples/github-actions/managed-notes-sync.yml   # canonical consumer example
.github/workflows/ci.yml                   # CI: npm ci && npm test on PR + push to main
docs/                                       # this documentation set
README.md / CHANGELOG.md
```

## Zero-runtime-dependency policy

The Action ships with **no runtime dependencies** — every module uses only Node.js built-ins (`node:fs`, `node:path`, `node:crypto`, `node:child_process`, global `fetch`, `AbortController`). This is deliberate:

- Consumers never run `npm install`; everything the Action needs at run time is already in the tagged tree.
- It eliminates an entire class of supply-chain and version-drift risk for something that runs in every consumer's CI.

The **only** dependency in `package.json` is a `devDependency`: `yaml` (used by tests to parse `action.yml` and the example workflow for coherence checks). It is never imported by anything under `src/`.

When adding functionality, prefer a Node built-in or a small amount of hand-written logic over adding a dependency. If a new runtime dependency is genuinely unavoidable, treat it as a significant, deliberate decision — not a routine addition — since it changes the zero-install guarantee every consumer currently relies on.

## Running tests

```sh
npm ci
npm test
```

`npm test` runs `node --test test/*.test.js` (Node's built-in test runner — no external test framework). CI (`.github/workflows/ci.yml`) runs the same two commands on `pull_request` and on `push` to `main`, using `actions/checkout@v4` and `actions/setup-node@v4` pinned to Node 20, in a single job named `test`.

## Module contracts overview

Each `src/*.js` module has a narrow, typed contract (see the JSDoc in each file for exact signatures):

- **`config.js`** — `parseConfig(env) → config object`, throwing `ConfigError` with a stable `.code`.
- **`context.js`** — `deriveContext(env, {git?}) → context object`, describing the current GitHub Actions run.
- **`glob.js`** — `compileGlob(pattern) → matcher fn`, `matchAny(matchers, path) → boolean`.
- **`discover.js`** — `discoverFullCorpus({workspace, pathScope, include, exclude}) → sorted entries[]`, throwing `DiscoverError`.
- **`changes.js`** — `detectChanges({...}) → {entries[], base, head}`, throwing `ChangesError`; `makeGit(workspace)` factory for the git invocation used by both this module and `main.js`.
- **`manifest.js`** — `buildManifest({config, context, entries}) → {manifest, fileCount, manifestBytes, largestFileBytes}`, throwing `ManifestError`; `computeIdempotencyKey(bindingId, manifestWithoutKey)` exported standalone for testing.
- **`limits.js`** — `LIMITS` constants, `preflight({manifest, manifestBytes, entries}) → {fileCount, largestFileBytes, manifestBytes, warnings[]}`, throwing `LimitError`.
- **`transport.js`** — `validateManifest(args)`, `submitManifest(args)`, both `async`, throwing `TransportError`.
- **`redact.js`** — `registerSecret(value)`, `redactSecrets(text, extraSecrets?)`, `safeErrorMessage(err)`.
- **`outputs.js`** — `writeOutputs(env, map)`, `writeSummary(env, lines)`.
- **`version.js`** — `INTEGRATION_NAME` constant, `resolveVersion() → semver string`.

Every module that can fail defines its own typed error class (`ConfigError`, `GlobError`, `DiscoverError`, `ChangesError`, `ManifestError`, `LimitError`, `TransportError`) with a `.code` (and, for `LimitError`/`TransportError`, additional structured fields). This is what lets `redact.js` render safe, structured messages instead of dumping raw exceptions — see [Authentication and security](authentication-and-security.md#masking-and-redaction-guarantees).

## Coding standards

- Follow the existing pattern of small, single-responsibility modules communicating through plain data objects (no shared mutable state, no classes beyond typed errors).
- Every thrown error must have a stable `code` and a message that names the rule violated, what was measured, and a remediation — consistent with the existing catalogue (see [Troubleshooting](troubleshooting.md)).
- Anything that might contain user- or server-controlled text (log lines, error messages, summaries) must pass through `redact.js` before being printed — see `main.js`'s `log()` helper and the top-level `.catch()` for the pattern to follow.
- Keep the module boundaries: `discover.js`/`changes.js` never talk to the network; `transport.js` never reads the filesystem; `manifest.js` never makes HTTP calls. This keeps each module independently testable against a fake filesystem/git/server.
- Preserve the "mask before anything else can print" invariant in `main.js` — the token-masking line must remain the first thing the entrypoint does, before any dynamically-imported module can execute.

## Adding capability without breaking the Action surface

- **New inputs/outputs**: add to `action.yml` with a sensible default so existing workflows keep working unchanged; extend `config.js`/`main.js` accordingly. Avoid changing the meaning of an existing input.
- **New discovery/mode capability**: keep `discover.js`/`changes.js`'s "never silently fall back" principle — an unhandled condition should be a clear, typed error, not a silent behavior change.
- **New provider support** (e.g. a CI system other than GitHub Actions): the repository is intentionally organized so `schemas/`, and the discovery/manifest/transport modules, are not GitHub-Actions-specific in shape — a new provider entrypoint could reuse them without a rename or a breaking change to the manifest contract. See [Overview — Provider posture](overview.md#provider-posture).
- **Manifest schema changes**: these are server-led (see [Versioning and compatibility](versioning-and-compatibility.md#manifest-schema-compatibility)) — do not unilaterally add fields to the manifest object in `manifest.js` without confirming the deployed server accepts them; the server rejects unknown keys with HTTP 400.

## See also

- [Releasing](releasing.md) — how a change here becomes a published version.
- [Reference](reference.md) — the current input/output/behavior contract this surface must not silently break.
