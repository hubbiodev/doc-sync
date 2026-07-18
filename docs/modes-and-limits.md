# Modes and limits

## `full` mode

`full` mode discovers **every currently-present included file** under `path-scope` and sends **all of them as `upsert` entries in a single manifest** — even files whose content hasn't changed (the server short-circuits those cheaply to `unchanged`).

- **Absence is the deletion signal.** The server performs authoritative reconciliation: any in-scope, previously-active source *not* listed in a full-mode manifest is archived. There is no way to omit an unchanged file "to save space" in full mode — omitting it gets it archived.
- **`delete` entries are never valid in full mode.** The manifest builder only emits `upsert` entries when `mode: full`.
- **Full mode refuses chunking.** The entire included corpus must fit in one manifest; there's no multi-request pagination. A corpus of more than 16 files is a hard `E_LIMIT_FILES` error (see [Limits](#limits) below) — narrow `include`/`exclude`/`path-scope`, or switch to `incremental`, until larger-corpus support ships (see below).
- **Empty corpus is an error, not a no-op.** If no file under `path-scope` matches `include`/not-`exclude`, discovery throws `E_EMPTY_CORPUS` — full mode requires at least one included file.

## `incremental` mode

`incremental` mode diffs a base revision against the current head (`git diff --name-status --find-renames -z`) and sends **only the changed entries**.

- **Deletions must be explicit.** A file that's gone from the diff but not listed as `{path, action: "delete"}` is left untouched server-side — omission is not deletion in incremental mode (the opposite of full mode).
- **Renames**: for a git rename (`R` status):
  - **Both old and new paths in scope** (in-scope = within `path-scope` and matching `include`/not-`exclude`): emit a `delete` for the old path **and** an `upsert` for the new path with `renamedFrom` set to the old path.
  - **Rename into scope from outside**: emit a plain `upsert` for the new path with **no** `renamedFrom` — the old path was never tracked, so this is indistinguishable from a fresh add, and sending an out-of-scope `renamedFrom` would be rejected by the server's per-binding authorization (403).
  - **Rename out of scope**: emit only a `delete` for the old path; the new path is not our concern.
  - **Neither side in scope**: nothing is emitted.
  - `renamedFrom` is currently metadata-only on the server (functionally inert) but is still populated per the rules above — future server versions may use it.
  - A git **copy** (`C` status) is treated as a plain `add` of the new path; the source is untouched.
- **Base selection**, in order: the `base-sha` input if set, else the push event's `.before` SHA (from `GITHUB_EVENT_PATH`), else an error.
  - The all-zeros SHA (`0000000000000000000000000000000000000000` — GitHub's sentinel for branch-creation push events) is treated as "no usable base," the same as if `.before` were absent.
  - If no base can be resolved at all, `detectChanges` throws `E_BASE_MISSING`.
  - If a base is supplied but doesn't resolve to a commit in the local checkout (`git rev-parse --verify` fails), it throws `E_BASE_UNRESOLVABLE` — the standard remediation is `fetch-depth: 0` on `actions/checkout` (shallow checkouts commonly hit this), or supplying a valid `base-sha`.
  - **Incremental mode never silently falls back to full mode** on any of these conditions — an unresolvable base is always a hard error, by design, to avoid an unintended full-corpus reconciliation.

## No-change behavior

If incremental discovery yields zero entries (nothing changed, or everything changed was filtered out by scope/include/exclude), the `on-no-change` input decides the outcome:

- `skip` (default): the run succeeds, `result: skipped`, all count outputs are `0`, and **no network call is made** (neither validate nor submit).
- `fail`: the run fails with `E_NO_CHANGE`, exit 1.

This check only applies to `incremental` mode — `full` mode's "no change" case (nothing matched `include`) is the separate `E_EMPTY_CORPUS` error described above, since full mode always requires at least one included file to build a valid manifest.

## Limits

Client-side preflight (`src/limits.js`) mirrors the server-enforced values exactly and rejects an over-limit manifest **before** spending a network round-trip on it:

| Limit | Value | Enforcement |
|---|---|---|
| Max files per manifest | 16 | Hard error `E_LIMIT_FILES` if exceeded. |
| Max file size | 262,144 bytes (256 KiB), `Buffer.byteLength(content, 'utf8')` | Hard error `E_LIMIT_FILE_BYTES` on the first offending file. |
| Max request size | 1,048,576 bytes (1 MiB), `Buffer.byteLength(JSON.stringify(manifest), 'utf8')` | Hard error `E_LIMIT_REQUEST_BYTES`. |
| Max full-mode reconciliation scope | 64 files | Hard error `E_LIMIT_SCOPE` if a **full-mode** manifest's file count exceeds this (independent of, and tighter in intent than, the 16-file manifest cap in the current release — see note below). A full-mode manifest whose file count exceeds 75% of this threshold (48 files) produces a non-fatal warning instead. |

Every limit error is a typed `LimitError` carrying `code`, `limitName`, `measured`, `supported`, and a `remediation` string — safe to log and surface verbatim (see [Troubleshooting](troubleshooting.md#limit-errors)).

> **Note on the 16-file and 64-file limits**: in the current release, the 16-file manifest cap (`E_LIMIT_FILES`) is reached before the 64-file full-mode reconciliation cap ever could be, since every manifest — full or incremental — is capped at 16 files. The 64-file constant exists because the server's full-mode reconciliation engine has its own independent scope cap; the client-side warning threshold is preemptive groundwork for a **planned server-side capability** to support larger corpora (raising the manifest file cap toward, or up to, that reconciliation scope). Support for corpora larger than 16 files requires a coordinated server-side change and is not available today — do not attempt to work around the 16-file limit locally, since a larger manifest will still be rejected or truncated by the deployed server.

### Preflight error format

Every limit error follows the same shape, both as the typed error object and in the redacted message surfaced to the run log:

- **limit** — which rule was violated (`limitName`, e.g. "maximum files per manifest").
- **measured** — the actual value observed (file count, byte count).
- **supported** — the enforced threshold.
- **remediation** — a concrete next step (e.g. "narrow path-scope/include/exclude", "exclude `<path>` or split it into smaller files").

## See also

- [Reference](reference.md) — full input/output/glob details.
- [Validation and submission](validation-and-submission.md) — what happens after preflight passes.
- [Troubleshooting](troubleshooting.md) — the complete error catalogue.
