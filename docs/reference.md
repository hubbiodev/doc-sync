# Reference

## Inputs

All inputs are kebab-case, matching `action.yml`.

| id | required | default | constraints | semantics |
|---|---|---|---|---|
| `endpoint` | yes | — | Absolute URL; no embedded credentials, query string, or fragment; `https://` required except `http://` for `localhost`/`127.0.0.1`. Trailing slashes are stripped. | Base URL of the doc-sync API (origin plus optional base path). Do not include the trailing route path. |
| `binding-id` | yes | — | Exactly 64 lowercase hex characters (`^[0-9a-f]{64}$`). | The binding id issued by Hubbio for this repository/path-scope. |
| `token` | yes | — | Non-empty string. No default — never hardcode it. | Binding-scoped secret. Masked (`::add-mask::`) as the very first action of the run, before any other output. |
| `mode` | no | `full` | One of `full`, `incremental`. | Discovery strategy — see [Modes and limits](modes-and-limits.md). |
| `path-scope` | yes | — | Repo-relative; no leading `/`, no `\`, no `..` segments, no control characters; normalized to end with `/`. | Directory prefix that scopes discovery. Must match the server-side binding scope — the server remains authoritative. |
| `include` | no | `**/*.md` | Newline-separated glob patterns, relative to `path-scope`. Blank lines and lines starting with `#` are ignored. Falls back to the default only if the resolved pattern list is empty. | Files to include. |
| `exclude` | no | `''` (none) | Same syntax as `include`. | Files to exclude. |
| `validation-mode` | no | `validate-then-submit` | One of `validate-only`, `validate-then-submit`, `submit-only`. | See [Validation and submission](validation-and-submission.md). |
| `timeout-seconds` | no | `30` | Integer, 1–300 inclusive. | Per-HTTP-request timeout (converted internally to milliseconds). |
| `base-sha` | no | `''` (none) | 7–64 hex characters when set. | Overrides the incremental base revision. Empty defers to the push event's `before` SHA. |
| `on-no-change` | no | `skip` | One of `skip`, `fail`. | Behavior when `incremental` mode finds zero relevant changes. `skip` succeeds with `result: skipped` and makes no network calls; `fail` fails the run. |

Every input validation failure throws a typed `ConfigError` with a stable `code` and a message that names the input, what was measured, and a remediation — see [Troubleshooting](troubleshooting.md#config-errors).

## Outputs

| id | type | semantics |
|---|---|---|
| `result` | string | One of `validated`, `submitted`, `skipped`. |
| `run-id` | string | Server-assigned run id from the submit response. Empty when not applicable (validate-only, skipped). |
| `created` | string (numeric) | Documents created. `"0"` when not applicable. |
| `updated` | string (numeric) | Documents updated. `"0"` when not applicable. |
| `unchanged` | string (numeric) | Documents unchanged. `"0"` when not applicable. |
| `archived` | string (numeric) | Documents archived. `"0"` when not applicable. |
| `failed` | string (numeric) | Documents that failed to sync. `"0"` when not applicable. |
| `drift-repaired` | string (numeric) | Documents repaired for drift. `"0"` when not applicable. |
| `warning-count` | string (numeric) | Sum of per-file warning counts returned by the submit response. |
| `file-count` | string (numeric) | Number of files in the generated manifest. |
| `manifest-bytes` | string (numeric) | Serialized size of the generated manifest, in bytes. |
| `integration-version` | string | This Action's own version (from its `package.json`), the same value carried in the `User-Agent` header. |
| `resolved-action-ref` | string | `${GITHUB_ACTION_REPOSITORY}@${GITHUB_ACTION_REF}` when both are present; whichever is present if only one is; empty when neither is set. |

Outputs are written via the `GITHUB_OUTPUT` heredoc protocol (safe for multi-line values) and mirrored into a `GITHUB_STEP_SUMMARY` block. **Never written to outputs, summaries, or logs:** the token, request/response headers, manifest bodies, file contents, or raw HTTP response bodies.

## Exit behavior

- **Exit 0**: success, including a `skipped` result (no-change with `on-no-change: skip`).
- **Exit 1**: any failure — input validation, discovery, manifest assembly, preflight limits, transport errors, server-side validation rejection, or a submitted run that reported `failed > 0`. The error is printed as a single-line `::error::` message; outputs are still written when the failure happens after manifest submission (see [Validation and submission](validation-and-submission.md#partial-failure)).
- **Exit 78 is never used.** This Action does not use the `neutral`/`78` convention.

Stack traces are never printed unless `RUNNER_DEBUG=1`, and even then they are scrubbed of registered secrets.

## Environment and context derivation

The Action reads these GitHub-provided environment variables (never as configurable inputs):

| Variable | Used for | Failure mode if missing/unusable |
|---|---|---|
| `GITHUB_REPOSITORY` | `source.repo` in the manifest. | Hard error — the Action must run inside a GitHub Actions job. |
| `GITHUB_REF` | `source.ref` (short form — `refs/heads/` and `refs/tags/` prefixes are stripped before sending). | — |
| `GITHUB_SHA` | `revision.id`; also used to look up the commit timestamp via `git show -s --format=%cI <sha>`. | Hard error if unset. Hard error if `git show` fails (usually an insufficient/mismatched checkout). |
| `GITHUB_EVENT_PATH` | Incremental mode's default base: the push event's `.before` field. | Missing file, unparseable JSON, missing field, or the all-zeros sentinel (`0000...0`, used by GitHub for branch-creation events) are all treated as "no usable base" and fall through to `base-sha` / an actionable `E_BASE_MISSING` error — never silently substituted. |
| `GITHUB_SERVER_URL` | Descriptive context only. | — |
| `GITHUB_WORKSPACE` | Root directory for discovery/diffing. Falls back to the process's current working directory if unset. | — |
| `GITHUB_ACTION_REF` / `GITHUB_ACTION_REPOSITORY` | `resolved-action-ref` output. | Empty string when absent. |

Context derivation happens *before* discovery and never substitutes for server-side binding authority — the server independently validates `source.repo`/`source.ref`/`source.pathScope` against the binding.

## Glob syntax

`include`/`exclude` patterns are matched by a dependency-free glob compiler (`src/glob.js`). Supported syntax, and nothing more:

| Token | Meaning |
|---|---|
| `**` | Any number of path segments, including zero. `**/x` matches `x` itself; `a/**/b` matches `a/b`. |
| `*` | Any run of characters within a single path segment — never crosses `/`. |
| `?` | Exactly one character within a single path segment — never crosses `/`. |
| everything else | Matched literally (all regex metacharacters are escaped). |

**Not supported in v1**: brace expansion (`{a,b}`), extglob (`@(...)`, `!(...)`), and character classes (`[abc]`).

**Dot rule**: `*`, `**`, and `?` never match a segment that begins with a literal `.` — dotfiles and dot-directories (`.git`, `.env`, etc.) are excluded from matches unless a pattern spells the leading dot literally (e.g. `.config/*`, `.*`). This mirrors typical shell "dotglob off" behavior and keeps hidden files out of the corpus unless you opt in explicitly.

**Pattern validity**: patterns must be repo-relative (no leading `/`), use forward slashes only (no `\`), contain no NUL/control characters, and contain no `..` traversal segments. A pattern violating any of these throws `E_PATTERN_INVALID` naming the offending pattern.

Patterns are matched against paths **relative to `path-scope`**, not the full repo-relative path.

## Path safety rules

Two layers enforce path safety; both are documented here so behavior is predictable rather than surprising.

**Client-side** (`discover.js`/`changes.js`, before any network call): every discovered or diffed path must satisfy the server's structural path rule:

- Matches `^[A-Za-z0-9][A-Za-z0-9._/-]*$` (must start with an alphanumeric character; thereafter only letters, digits, `.`, `_`, `/`, `-`).
- At most 300 characters.
- No `//` (empty segment).
- No `..` segment.

A violation throws `E_PATH_UNSAFE` naming the exact path and the violated rule. `path-scope` itself is validated separately at config-parse time (`E_SCOPE_INVALID`): no leading `/`, no backslashes, no control characters, no `..` segments.

**Server-side** (per the deployed contract): the same structural rule, strictly enforced, **plus** per-binding authorization — every `path`/`renamedFrom` in a submitted manifest must fall within the binding's configured `pathScope` **and** be present in the binding's allowlist, or the entire request is rejected with `403` (`E_SCOPE_REJECTED`; see [Authentication and security](authentication-and-security.md#scope-rejection-reasons)). Client-side validation catches structural problems early; it does not — and cannot — know the binding's authorization allowlist.

## See also

- [Modes and limits](modes-and-limits.md) — full vs. incremental semantics and size/count limits.
- [Validation and submission](validation-and-submission.md) — the three validation modes, idempotency, retries.
- [Troubleshooting](troubleshooting.md) — the complete error catalogue.
