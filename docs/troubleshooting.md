# Troubleshooting

## How to read an error

Every error printed by this Action (`::error::...`) is a single-line, redacted, actionable message. Most carry a stable `code` you can match against the tables below. Limit and transport errors additionally name what was measured, what's supported, and a remediation.

## Error catalogue

### Config errors (`src/config.js`)

| Code | Means | Common causes | Fix |
|---|---|---|---|
| `E_INPUT_MISSING` | A required input (`endpoint`, `binding-id`, `token`, `path-scope`) was empty or unset. | Input omitted from the workflow step, or set to an empty string/secret. | Set the input; for `token`, confirm the secret exists and isn't empty. |
| `E_URL_INVALID` | `endpoint` isn't a valid absolute URL, or violates a structural rule. | Relative URL; embedded `user:pass@` credentials; a query string or `#fragment`; `http://` used against a non-localhost host. | Use an absolute `https://` URL with no credentials/query/fragment (localhost/127.0.0.1 may use `http://`). |
| `E_BINDING_ID_INVALID` | `binding-id` isn't exactly 64 lowercase hex characters. | Wrong value pasted; uppercase hex; truncated/extra whitespace. | Copy the binding id exactly as issued. |
| `E_MODE_INVALID` | `mode` isn't `full` or `incremental`. | Typo. | Use `full` or `incremental`. |
| `E_SCOPE_INVALID` | `path-scope` fails structural validation. | Leading `/`; backslashes; NUL/control characters; a `..` segment; effectively empty (`""` or `"/"`). | Use a plain repo-relative directory, e.g. `docs/`. |
| `E_PATTERN_INVALID` | An `include`/`exclude` line contains NUL/control characters (config-level check; see also the glob-level check below). | A pasted pattern with hidden control characters. | Remove the control character from the pattern. |
| `E_TIMEOUT_INVALID` | `timeout-seconds` isn't an integer 1–300. | Non-numeric value; out-of-range value. | Use an integer between 1 and 300. |
| `E_INPUT_INVALID` | `validation-mode`, `base-sha`, or `on-no-change` failed validation. | `validation-mode`/`on-no-change` typo; `base-sha` not 7–64 hex characters. | Use one of the documented enum values; leave `base-sha` empty to use the push event's base. |

### Glob errors (`src/glob.js`)

| Code | Means | Common causes | Fix |
|---|---|---|---|
| `E_PATTERN_INVALID` | A compiled `include`/`exclude` pattern is structurally invalid. | Empty pattern; leading `/`; backslashes; NUL/control characters; a `..` segment. | Fix the offending pattern (named in the error message). |

### Discovery errors (`src/discover.js`)

| Code | Means | Common causes | Fix |
|---|---|---|---|
| `E_SCOPE_NOT_FOUND` | `path-scope` doesn't resolve to a readable directory. | No checkout step ran before the Action; wrong `path-scope`; the directory doesn't exist on this ref. | Add/fix `actions/checkout` before this step; correct `path-scope`. |
| `E_EMPTY_CORPUS` | Full mode found zero files matching `include`/not-`exclude` under `path-scope`. | Overly narrow `include`; overly broad `exclude`; no files actually present. | Check `include`/`exclude`; confirm files exist under `path-scope`; consider `mode: incremental` if that's what you meant. |
| `E_PATH_UNSAFE` | A discovered path violates the server's structural path rule (see [Reference](reference.md#path-safety-rules)). | A filename with characters outside `[A-Za-z0-9._/-]`, over 300 characters, or with a `//`/`..` segment. | Rename or exclude the offending file. |

### Change-detection errors (`src/changes.js`)

| Code | Means | Common causes | Fix |
|---|---|---|---|
| `E_BASE_MISSING` | Incremental mode has no base revision to diff against. | `base-sha` empty **and** no usable push-event `before` (e.g. `workflow_dispatch`, or a branch-creation push where `before` is all-zeros). | Supply `base-sha` explicitly, or run on an event that provides a real `before` (e.g. `push`). |
| `E_BASE_UNRESOLVABLE` | The base commit doesn't exist in the local checkout. | Shallow checkout (default `actions/checkout` depth-1) doesn't include the base commit; wrong `base-sha`. | Use `fetch-depth: 0` on `actions/checkout`; verify `base-sha` is correct. |
| `E_GIT_FAILED` | `git diff` failed, produced unparseable output, or produced an internal inconsistency. | No `headSha`; `git diff` invocation error; malformed `--name-status -z` output; an unrecognized status code; a changed file missing on disk (checkout not at head); duplicate resulting paths (overlapping include/exclude or an unexpected diff shape). | Ensure the checkout is at `GITHUB_SHA` (head) with sufficient history; check for overlapping `include`/`exclude` patterns. |
| `E_PATH_UNSAFE` | A changed/renamed path violates the structural path rule. | Same as the discovery case above. | Rename or exclude the offending file. |

### Manifest errors (`src/manifest.js`)

| Code | Means | Common causes | Fix |
|---|---|---|---|
| `E_MANIFEST_FIELD` | A derived manifest field failed validation before sending. | `source.repo`/`source.ref` empty or too long; `revision.id` not matching the expected SHA pattern; `revision.at` missing a timezone offset (bare local time). | Usually indicates a context-derivation problem (unexpected `GITHUB_REPOSITORY`/`GITHUB_REF`/`GITHUB_SHA`, or `git show --format=%cI` producing an unexpected format) — verify the runner environment is standard. |
| `E_MANIFEST_DUPLICATE_PATH` | The same `path` appears more than once in the assembled `files` array. | Overlapping `include` patterns; an unexpected rename/copy pairing. | Narrow `include`/`exclude` so patterns don't overlap. |

### Limit errors (`src/limits.js`)

| Code | Means | Common causes | Fix |
|---|---|---|---|
| `E_LIMIT_FILES` | More than 64 files in the manifest. | Corpus too large for a single manifest. | Narrow `include`/`exclude`/`path-scope`, or switch to `incremental`. See [Modes and limits](modes-and-limits.md#limits). |
| `E_LIMIT_FILE_BYTES` | A single file's UTF-8 content exceeds 256 KiB. | A large file included. | Exclude it or split it into smaller files. |
| `E_LIMIT_AGGREGATE_BYTES` | The corpus totals more than 2 MiB of source content. | Many files and/or large files combined. | Narrow `include`/`exclude`/`path-scope`. |
| `E_LIMIT_REQUEST_BYTES` | The serialized manifest exceeds 12,648,448 bytes. | Not reachable from a corpus this Action discovers — the aggregate-content bound is stricter. Only a manifest assembled outside the Action can trip it. | Reduce the corpus; check for raw control characters, which expand sixfold under JSON escaping. |
| `E_LIMIT_SCOPE` | A full-mode manifest's file count exceeds the 64-file server-side reconciliation cap. | Full-mode corpus too large (unreachable in the current release: `E_LIMIT_FILES` is checked first and fires at the same count). | Narrow the corpus, or switch to `incremental`. |

### Transport errors (`src/transport.js`)

| Code | HTTP status | Means | Retried? | Fix |
|---|---|---|---|---|
| `E_FORBIDDEN` | 403 (`Forbidden`, or any other non-scope 403 body) | Invalid token, unknown binding, or disabled binding — indistinguishable by design. | No | See [Authentication and security — the uniform 403](authentication-and-security.md#the-uniform-403-by-design). |
| `E_SCOPE_REJECTED` | 403 (`Manifest scope rejected (<reason>)`) | The manifest's repo/ref/path-scope/paths don't match the binding's authorized scope. | No | See [Authentication and security — scope-rejection reasons](authentication-and-security.md#scope-rejection-reasons). |
| `E_MANIFEST_REJECTED` | 400 | The server rejected the manifest body (schema/structural problem, e.g. an unknown key, bad field shape, or duplicate path). | No | Read the surfaced server error text (capped at 300 characters); check recent code/schema changes. |
| `E_ENDPOINT_NOT_FOUND` | 404 | The route wasn't found at the configured `endpoint`. | No | Confirm `endpoint` includes the deployment's base path prefix if one is required, and that `binding-id` is correct. |
| `E_REQUEST_TOO_LARGE` | 413 | The request body was rejected as too large by the server itself (distinct from the client-side preflight, which should normally catch this first). | No | Reduce corpus/file sizes. |
| `E_RATE_LIMITED` | 429 | The server is rate-limiting requests. | Yes | Usually resolves automatically via retry/backoff; if persistent, reduce run frequency. |
| `E_SERVER_ERROR` | 5xx | A server-side error. | Yes | Usually transient; if persistent, note the `requestId` and contact the doc-sync service operator. |
| `E_REQUEST_REJECTED` | Any other non-2xx status not covered above (e.g. 401, 405, 409, 422) | An unclassified rejection. | No | Read the surfaced server error text and `requestId`; this status isn't part of the documented contract, so treat it as unexpected. |
| `E_NETWORK` | — | A network-level failure (DNS, connection refused/reset, TLS, etc.). | Yes | Usually transient; if persistent, check `endpoint` reachability from GitHub-hosted runners. |
| `E_TIMEOUT` | — | The per-attempt timeout (`timeout-seconds`) elapsed before a response. | Yes | Raise `timeout-seconds` if the server is expected to take longer, or check server-side health. |
| `E_RESPONSE_MALFORMED` | 200 | The server returned HTTP 200 with a body that isn't valid JSON. | No | Indicates a server-side issue or a client/server version mismatch; contact the doc-sync service operator. |
| `E_UNEXPECTED` | — | An unclassified exception was caught inside the retry loop (not a typed transport error). | Yes | Rare; if it persists across retries, check `RUNNER_DEBUG=1` logs for more detail. |

All transport errors carry a `requestId` when the server supplied one — include it when reporting an issue to the doc-sync service operator.

### Orchestration errors (`src/main.js`)

| Code | Means | Fix |
|---|---|---|
| `E_NO_CHANGE` | Incremental mode found no relevant changes and `on-no-change: fail` is set. | Set `on-no-change: skip` to treat this as success, or verify the base/head revisions and `path-scope`/`include`/`exclude`. |
| `E_VALIDATION_FAILED` | The server's `validate-manifest` response reported `valid: false`. | See the failing paths/codes in the error message (up to 16). See [HASH_MISMATCH](#hash_mismatch-meaning) below for that specific code. |
| `E_SYNC_FAILED_FILES` | The submit response reported `counts.failed > 0`. | See the failed paths/error text in the error message (up to 16). Outputs were still written — inspect and retry. |

### Uncoded errors

A small number of environment/packaging problems throw plain `Error`s without a `code` property, since they indicate the Action isn't running in a supported environment rather than a user-input mistake:

- `context.js`: `GITHUB_REPOSITORY` or `GITHUB_SHA` unset (the Action isn't running inside a GitHub Actions job), or `git show -s --format=%cI <sha>` failing (usually an insufficient/mismatched checkout).
- `version.js`: the Action's own `package.json` is missing, unreadable, or has an invalid `version` field (indicates a corrupted or incomplete release artifact — see [Versioning and compatibility](versioning-and-compatibility.md)).

## FAQ

**Why did nothing sync?**
Check `result` first. `skipped` means incremental mode found no relevant changes and `on-no-change: skip` (the default) applied — no network call was made. If `result` is `validated` or `submitted` but the counts are all `unchanged`, that's also correct behavior: full mode always re-sends every included file, and the server short-circuits files whose content hasn't changed.

**Why 403?**
See [Authentication and security](authentication-and-security.md#the-uniform-403-by-design) — it's either an auth problem (token/binding-id/disabled binding, indistinguishable by design) or a scope mismatch (`E_SCOPE_REJECTED`, with a specific `reason`). Read the error message: `E_FORBIDDEN` vs. `E_SCOPE_REJECTED` tells you which.

**What does HASH_MISMATCH mean?** {#hash_mismatch-meaning}
It's a per-file `code` in a `validate-manifest` response indicating the `contentHash` you sent doesn't match the server-computed hash of the `content` you sent (i.e. an internal inconsistency in what the client produced, not a comparison against a previous version). This Action hashes file content by reading it as UTF-8 with `readFileSync(path, 'utf8')` and hashing that exact string — no newline normalization (CRLF is not converted to LF, and no trailing-newline normalization occurs). If you see `HASH_MISMATCH` from this Action's own output, it most likely indicates a filesystem encoding issue or a bug; report it with the affected path. If you're comparing against a different producer (e.g. migrating from an inline script), see [Migrating from an inline producer](migrating-from-an-inline-producer.md) for the CRLF/encoding pitfalls to check there.

**Why do I get `E_BASE_UNRESOLVABLE` (shallow checkout)?**
`actions/checkout`'s default `fetch-depth: 1` only fetches the current commit, not history — `incremental` mode's base commit typically isn't present. Set `fetch-depth: 0` (full history) on your checkout step. See [Getting started](getting-started.md#4-checkout-with-enough-history).

**Why do I get 404s — does `endpoint` need an `/api` prefix?**
If your doc-sync deployment is mounted behind a base path (e.g. `/api`), include it in `endpoint` (e.g. `https://doc-sync.example.com/api`) — the Action appends only the `/v1/doc-sync/bindings/{binding-id}/...` route suffix, it does not know about deployment-specific mount prefixes. A 404 typically means the mount prefix is missing (or wrong) in `endpoint`. Ask your Hubbio platform administrator for the exact endpoint value if unsure.

## See also

- [Reference](reference.md) — input/output/glob details.
- [Modes and limits](modes-and-limits.md) — mode semantics and size limits.
- [Authentication and security](authentication-and-security.md) — token model and scope enforcement.
- [Validation and submission](validation-and-submission.md) — retry policy and idempotency.
