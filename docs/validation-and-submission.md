# Validation and submission

## The three validation modes

Controlled by the `validation-mode` input:

| Mode | Calls made | When to use |
|---|---|---|
| `validate-then-submit` (default) | `validate-manifest` then `manifest` (submit), same manifest object for both. | The default choice for normal CI runs — catches manifest problems (schema, scope, hash) before they're persisted, and still submits in the same run. |
| `validate-only` | `validate-manifest` only. | Dry runs, e.g. on pull requests, where you want to confirm the manifest would be accepted without persisting anything. |
| `submit-only` | `manifest` (submit) only. | Skip the extra round-trip when you're confident the manifest is well-formed (e.g. after establishing confidence via repeated `validate-then-submit` runs) and want to save one HTTP call per run. |

## Same-manifest guarantee

The manifest is built and preflighted exactly once per run. Both the validate call and the submit call (when both happen) are given the identical manifest object — including the identical `idempotencyKey` — so there's no possibility of validating one version of the corpus and submitting a different one due to a race or a re-read of the filesystem between calls.

## Idempotency

Every manifest carries a deterministic, content-derived `idempotencyKey`:

```
idempotencyKey = sha256hex(bindingId + '\0' + JSON.stringify(manifest-without-idempotencyKey))
```

This yields 64 lowercase hex characters, computed once when the manifest is assembled (`manifest.js`) and reused for every retry attempt of that run.

- **Deterministic**: the same logical manifest (same binding, same files, same content, same revision) always produces the same key.
- **Server-side replay**: the server derives its own `runId` from `sha256(orgId + '\0' + idempotencyKey)`. Re-submitting an identical manifest whose key matches a **completed** run returns the recorded result immediately, with `replayed: true`, and does no reprocessing. An **interrupted** (still-processing) run with the same key re-runs and converges, since the underlying per-file engine is idempotent.
- **Why this matters for you**: submitting the same content twice — whether intentionally (a workflow re-run) or as a retry after a network failure — is safe. It never double-applies changes.

## Retry policy

Both the validate and submit calls share the same retry loop: **maximum 3 attempts total**, with backoff delays of **1000ms then 4000ms** between attempts.

| Retried | Not retried |
|---|---|
| Network errors (connection failures, DNS, etc.) | HTTP 400 — manifest rejected (schema/structural problem) |
| Timeouts (per-attempt, via `AbortController`) | HTTP 403 — forbidden (auth) or scope-rejected |
| HTTP 429 (rate limited) | HTTP 404 — endpoint not found |
| HTTP 5xx (server error) | HTTP 413 — request too large |
| | Any other non-2xx status not listed above |

**Why 4xx (except 429) is never retried**: these are all indications that retrying with the same request would produce the same rejection — a malformed manifest, an authentication problem, a scope violation, or an oversized payload are not transient. Retrying would just waste the timeout budget and delay a clear failure signal. **Why retries are safe for both validate and submit despite this being a write operation**: because the idempotency key is content-derived and stable across attempts, a retried submit either lands the same effect once or replays the already-recorded result — there's no risk of double-processing.

## Response fields surfaced

**Submit** (`POST .../manifest`) success response fields the Action consumes:

- `runId` — surfaced as the `run-id` output.
- `counts` — `{created, updated, unchanged, archived, failed, driftRepaired}`, surfaced as the matching outputs.
- `outcomes` — an array of `{path, action, outcome, driftDetected?, warningCount, error?}`. The Action sums `warningCount` across all outcomes into the `warning-count` output, and — on failure — reports up to the first 16 `failed` outcomes' paths and error text (capped at 300 characters) in the thrown error.
- `replayed` — logged, indicating whether this was a replay of a previously completed run.

**Validate** (`POST .../validate-manifest`) success response fields the Action consumes:

- `valid` — if `false`, the run fails with `E_VALIDATION_FAILED` (see [Troubleshooting](troubleshooting.md#e_validation_failed)).
- `files` — an array of `{path, action, ok, code}`; failing entries (`ok: false`) are reported by path and code (up to 16) in the failure message.

## Partial failure {#partial-failure}

If the run reaches `validate-then-submit`/`submit-only` and the submit response reports `counts.failed > 0`, **outputs are still written** (the run did make progress — some files may have succeeded) before the Action fails with `E_SYNC_FAILED_FILES`, exit 1. This means a downstream step reading `steps.<id>.outputs.*` after a failed run still sees accurate per-outcome counts; only the step itself is marked failed.

## See also

- [Modes and limits](modes-and-limits.md) — what goes into the manifest before it's sent.
- [Authentication and security](authentication-and-security.md) — the uniform 403 and scope-rejection reasons.
- [Troubleshooting](troubleshooting.md) — the complete transport error catalogue.
