# Modes and limits

## `full` mode

`full` mode discovers **every currently-present included file** under `path-scope` and sends **all of them as `upsert` entries in a single manifest** — even files whose content hasn't changed (the server short-circuits those cheaply to `unchanged`).

- **Absence is the deletion signal.** The server performs authoritative reconciliation: any in-scope, previously-active source *not* listed in a full-mode manifest is archived. There is no way to omit an unchanged file "to save space" in full mode — omitting it gets it archived.
- **`delete` entries are never valid in full mode.** The manifest builder only emits `upsert` entries when `mode: full`.
- **Full mode refuses chunking.** The entire included corpus must fit in one manifest; there's no multi-request pagination. A corpus of more than 64 files is a hard `E_LIMIT_FILES` error (see [Limits](#limits) below) — narrow `include`/`exclude`/`path-scope`, or switch to `incremental`, until larger-corpus support ships (see below).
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

Client-side preflight (`src/limits.js`) rejects an over-limit manifest **before** spending a network round-trip on it, using the same figures the server enforces.

**Content and transport are separate axes.** `MAX_AGGREGATE_CONTENT_BYTES` bounds decoded UTF-8 source content — the product limit, and the one an author can reason about. `MAX_SERIALIZED_REQUEST_BYTES` bounds the JSON body actually sent. The body is always larger than the content it carries: the envelope adds paths, hashes and the revision stamp, and JSON escaping expands quotes, backslashes and control characters. A manifest holding exactly 2 MiB of plain ASCII already serializes to 2,098,636 bytes, so **a transport cap set equal to the content cap would reject the largest corpus the product supports** — which is exactly what v1.0.2 did. Do not collapse the two constants back into one.

| Limit | Value | Enforcement |
|---|---|---|
| Max files per manifest | 64 | Hard error `E_LIMIT_FILES` if exceeded. |
| Max file size | 262,144 bytes (256 KiB), `Buffer.byteLength(content, 'utf8')` | Hard error `E_LIMIT_FILE_BYTES` on the first offending file. |
| Max aggregate source content | 2,097,152 bytes (2 MiB), summed `Buffer.byteLength(content, 'utf8')` over upsert entries | Hard error `E_LIMIT_AGGREGATE_BYTES`. |
| Max serialized request size | 12,648,448 bytes, `Buffer.byteLength(JSON.stringify(manifest), 'utf8')` | Hard error `E_LIMIT_REQUEST_BYTES`. Derived as 6x the content budget (worst-case `\u00XX` escaping of C0 control characters) plus a 64 KiB envelope allowance, so every manifest the content limit permits fits. The aggregate bound above already guarantees this one holds for any manifest the Action builds, so it is defence in depth for manifests assembled elsewhere rather than a limit an author can hit. |
| Max full-mode reconciliation scope | 64 files | Hard error `E_LIMIT_SCOPE` if a **full-mode** manifest's file count exceeds this. A full-mode manifest whose file count exceeds 75% of this threshold (48 files) produces a non-fatal warning instead — see note below. |

Every limit error is a typed `LimitError` carrying `code`, `limitName`, `measured`, `supported`, and a `remediation` string — safe to log and surface verbatim (see [Troubleshooting](troubleshooting.md#limit-errors)).

> **Note on the manifest cap and the reconciliation scope**: both are 64, and the manifest cap is checked first, so `E_LIMIT_SCOPE` cannot currently be reached through `preflight()` — a manifest large enough to trip it has already tripped `E_LIMIT_FILES`. The branch is retained deliberately so it stays correct if a later release raises the manifest cap above the reconciliation scope. The approaching-cap **warning** at more than 48 full-mode files is reachable and does fire: a full-mode corpus in the 49–64 range still succeeds, but warns that it is close to the server's reconciliation ceiling. Support for corpora larger than 64 files requires a coordinated server-side change — do not raise these constants locally, since a larger manifest will still be rejected by the deployed server.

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
