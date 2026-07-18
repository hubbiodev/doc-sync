# Hubbio Managed Notes Sync (`hubbiodev/doc-sync`)

A GitHub Action that discovers, validates, and submits repository documentation to the Hubbio doc-sync API, keeping a Hubbio binding's managed notes in sync with the files in your repository.

> **Status:** Controlled validation, private repository. See [Distribution status](docs/distribution-status.md) for who can consume this Action today.

## What it does

Each Hubbio doc-sync **binding** ties a repository/ref/path-scope to a set of managed notes and issues the credentials (endpoint, binding id, token) needed to sync against it. This Action:

1. Discovers the documentation corpus in your checked-out repository (full corpus, or an incremental diff against a base revision).
2. Assembles a schema-v1 manifest (file paths, content, content hashes, a content-derived idempotency key).
3. Validates and/or submits that manifest to your binding's doc-sync endpoint.
4. Reports the outcome (created/updated/unchanged/archived/failed counts, run id, warnings) as step outputs and a job summary.

The server — not this Action — is the authority on binding scope: the repo, ref, and path-scope you configure must match what your binding allows, or the request is rejected. See [Overview](docs/overview.md) for how the pieces fit together.

## Key features

- **Two discovery modes** — `full` (complete corpus, server reconciles/archives absences) and `incremental` (explicit adds/modifies/deletes/renames from a git diff). See [Modes and limits](docs/modes-and-limits.md).
- **Three validation modes** — `validate-only`, `validate-then-submit` (default), `submit-only`. See [Validation and submission](docs/validation-and-submission.md).
- **Content-derived idempotency** — safe to retry; identical resubmission replays the recorded result. See [Validation and submission](docs/validation-and-submission.md#idempotency).
- **Immediate token masking** and a single redaction choke point — the token is never logged, output, or echoed in errors. See [Authentication and security](docs/authentication-and-security.md).
- **Dependency-free glob matching**, deterministic ordering, and explicit dotfile handling. See [Reference](docs/reference.md#glob-syntax).
- **Bounded retries** (max 3 attempts, 1s/4s backoff) on network errors, timeouts, 429, and 5xx only. See [Validation and submission](docs/validation-and-submission.md#retry-policy).
- **Zero runtime dependencies** — Node.js built-ins only; nothing to install at run time. See [Development](docs/development.md).

## Prerequisites

- A Hubbio doc-sync **binding**, issued by your Hubbio platform administrator, giving you:
  - an **endpoint** URL (origin plus any deployment base path — do not include the trailing `/v1/doc-sync/...` route),
  - a 64-character lowercase-hex **binding id**,
  - a **binding token**.
- A checkout step (`actions/checkout`) before this Action. Incremental mode diffs against a base revision, so use `fetch-depth: 0` (full history) rather than the default shallow checkout.
- The binding token stored as a repository (or organization) secret, under a name **of your own choosing** — `DOC_SYNC_SECRET` in the example below is just that: an example name, not a requirement.

See [Getting started](docs/getting-started.md) for the full walk-through.

## Quickstart

```yaml
name: Managed documentation sync

on:
  push:
    branches:
      - main
  workflow_dispatch: {}

permissions:
  contents: read

jobs:
  sync:
    runs-on: ubuntu-latest
    steps:
      - name: Checkout
        uses: actions/checkout@v4
        with:
          # Incremental mode diffs against a base revision, so the job needs
          # real history rather than the default shallow (depth-1) checkout.
          fetch-depth: 0

      - name: Sync managed documentation
        id: doc-sync
        uses: hubbiodev/doc-sync@v1
        with:
          endpoint: ${{ vars.HUBBIO_DOC_SYNC_ENDPOINT }}
          binding-id: ${{ vars.HUBBIO_DOC_SYNC_BINDING_ID }}
          token: ${{ secrets.DOC_SYNC_SECRET }}
          mode: full
          path-scope: docs/
          include: |
            **/*.md

      - name: Report sync result
        run: |
          echo "result: ${{ steps.doc-sync.outputs.result }}"
          echo "run-id: ${{ steps.doc-sync.outputs.run-id }}"
          echo "created: ${{ steps.doc-sync.outputs.created }}"
          echo "updated: ${{ steps.doc-sync.outputs.updated }}"
          echo "unchanged: ${{ steps.doc-sync.outputs.unchanged }}"
          echo "archived: ${{ steps.doc-sync.outputs.archived }}"
          echo "failed: ${{ steps.doc-sync.outputs.failed }}"
```

This is the exact contents of [`examples/github-actions/managed-notes-sync.yml`](https://github.com/hubbiodev/doc-sync/blob/main/examples/github-actions/managed-notes-sync.yml) in this repository.

## Inputs

| id | required | default | summary |
|---|---|---|---|
| `endpoint` | yes | — | Base URL of the doc-sync API. |
| `binding-id` | yes | — | 64-char lowercase-hex binding id. |
| `token` | yes | — | Binding-scoped secret; masked immediately. |
| `mode` | no | `full` | `full` \| `incremental`. |
| `path-scope` | yes | — | Repo-relative directory prefix. |
| `include` | no | `**/*.md` | Newline-separated include globs. |
| `exclude` | no | `''` | Newline-separated exclude globs. |
| `validation-mode` | no | `validate-then-submit` | `validate-only` \| `validate-then-submit` \| `submit-only`. |
| `timeout-seconds` | no | `30` | Per-request timeout, 1–300. |
| `base-sha` | no | `''` | Incremental base revision override. |
| `on-no-change` | no | `skip` | `skip` \| `fail` when incremental finds nothing to sync. |

Full semantics, constraints, and defaults: [Reference — Inputs](docs/reference.md#inputs).

## Outputs

| id | summary |
|---|---|
| `result` | `validated` \| `submitted` \| `skipped`. |
| `run-id` | Server-assigned run id, empty when not applicable. |
| `created` / `updated` / `unchanged` / `archived` / `failed` / `drift-repaired` | Per-outcome document counts (string `"0"` when not applicable). |
| `warning-count` | Non-fatal warnings returned by the server. |
| `file-count` | Files included in the generated manifest. |
| `manifest-bytes` | Size in bytes of the generated manifest. |
| `integration-version` | Version of this Action that produced the run. |
| `resolved-action-ref` | The action ref/repository this run resolved to. |

Full semantics: [Reference — Outputs](docs/reference.md#outputs).

## Documentation

- [Overview](docs/overview.md) — purpose, audience, architecture.
- [Getting started](docs/getting-started.md) — credentials, first runs, reading outputs.
- [Reference](docs/reference.md) — inputs, outputs, exit behavior, context derivation, glob syntax, path safety.
- [Modes and limits](docs/modes-and-limits.md) — full vs. incremental semantics, no-change behavior, limits.
- [Authentication and security](docs/authentication-and-security.md) — token model, masking, scope enforcement.
- [Validation and submission](docs/validation-and-submission.md) — validation modes, idempotency, retries.
- [Troubleshooting](docs/troubleshooting.md) — full error catalogue and FAQ.
- [Versioning and compatibility](docs/versioning-and-compatibility.md) — tagging policy, schema compatibility.
- [Distribution status](docs/distribution-status.md) — who can consume this Action today.
- [Migrating from an inline producer](docs/migrating-from-an-inline-producer.md) — moving off a hand-rolled CI script.
- [Development](docs/development.md) — repo layout, tests, coding standards.
- [Releasing](docs/releasing.md) — the release checklist.

## License

[MIT](LICENSE) © Hubbio.
