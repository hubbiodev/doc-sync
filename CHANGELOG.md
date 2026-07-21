# Changelog

All notable changes to `hubbiodev/doc-sync` are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/).

## 1.0.3 - 2026-07-21

Corrects a 1.0.2 defect that made the largest supported corpus unsendable. No Action interface, manifest schema, route, authentication, or discovery changes.

### Fixed

- **`v1.0.2` rejected valid maximum-size manifests.** `MAX_REQUEST_BYTES` measured the *serialized* manifest but was set to 2,097,152 — the same figure the server applies to *decoded source content*. Because the body also carries paths, hashes, the revision stamp and JSON escaping, a manifest holding exactly the permitted 2 MiB of content serializes to 2,098,636 bytes even when the content is plain ASCII. Preflight therefore threw `E_LIMIT_REQUEST_BYTES` before any network call, for a corpus the server would have accepted.

### Changed

- `LIMITS.MAX_REQUEST_BYTES` is replaced by two constants measuring the two distinct quantities:
  - `MAX_AGGREGATE_CONTENT_BYTES` — 2,097,152 bytes of decoded UTF-8 source content, matching the server's product limit.
  - `MAX_SERIALIZED_REQUEST_BYTES` — 12,648,448 bytes of JSON body, derived as 6x the content budget (worst-case `\u00XX` escaping of C0 control characters) plus a 64 KiB envelope allowance, so every manifest the content limit permits provably fits.
- New hard error `E_LIMIT_AGGREGATE_BYTES` for an over-budget corpus, checked before the transport bound so an author is told which documents to trim rather than a wire size they cannot predict. Previously the Action performed no aggregate-content check at all and left it to the server.
- `E_LIMIT_REQUEST_BYTES` now reports `limitName: 'maximum serialized request size'`. The aggregate bound makes it unreachable for any manifest the Action builds; it is retained as defence in depth because `preflight()` is exported.
- `preflight()` returns an additional `aggregateContentBytes` field.

Consumers pinned to `v1.0.2` remain subject to the defect above and should repin to `v1.0.3`. Prefer the immutable tag over the floating `v1`, so an upgrade is a reviewed change rather than something that arrives on its own.

## 1.0.2 - 2026-07-21

Corpus-limit patch, coordinated with the matching server-side release. No Action interface, manifest schema, route, authentication, or behavior changes.

### Changed

- `LIMITS.MAX_FILES` raised from 16 to 64.
- `LIMITS.MAX_REQUEST_BYTES` raised from 1,048,576 (1 MiB) to 2,097,152 (2 MiB).

`MAX_FILE_BYTES` (256 KiB) and `MAX_FULL_RECONCILIATION_SCOPE` (64) are unchanged — both already matched the new server contract.

Because the manifest cap now equals the full-mode reconciliation scope, `E_LIMIT_SCOPE` remains unreachable through `preflight()` (`E_LIMIT_FILES` is checked first and fires at the same count). The branch is retained so it stays correct if a later release raises the manifest cap above the reconciliation scope. The approaching-cap warning at more than 48 full-mode files is now reachable and does fire.

Inputs, outputs, default validation mode, manifest schema (v1), routes, header names, idempotency semantics, discovery, rename/delete behavior, glob semantics, retry behavior, and token redaction are all unchanged from 1.0.1. This release only widens what a client will accept before contacting the server; a manifest that was valid under 1.0.1 remains valid. Consumers pinned to `v1.0.1` keep the old caps; `v1` now resolves to this release.

## 1.0.1 - 2026-07-18

Node.js 24 runtime patch. No Action interface, manifest, schema, limit, or behavior changes.

### Changed

- Action runtime moved from `node20` to `node24` (`action.yml`: `runs.using: node24`).
- `package.json` `engines.node` raised from `>=20` to `>=24`.
- CI (`.github/workflows/ci.yml`) now installs and tests on Node 24.
- Release-consistency tests added: `action.yml` runtime, package version, `engines.node`, and the CI Node major are asserted to agree.

Inputs, outputs, default validation mode, manifest schema (v1), routes, header names, idempotency semantics, limits, discovery, rename/delete behavior, glob semantics, and token redaction are all unchanged from 1.0.0. Consumers pinned to `v1.0.0` keep the Node 20 runtime; `v1` now resolves to this release.

## 1.0.0 - 2026-07-17

Initial release.

### Added

- JavaScript (Node 20) GitHub Action, `Hubbio Managed Notes Sync`, with zero runtime dependencies.
- **Full-mode discovery**: recursive corpus walk under `path-scope`, filtered by newline-separated `include`/`exclude` globs, with deterministic path ordering. Symlinks are never followed; `.git` directories are skipped.
- **Incremental-mode discovery**: `git diff --name-status --find-renames` based change detection against a base revision (`base-sha` input or the push event's `before` SHA), including add/modify/delete and in-scope/out-of-scope rename handling.
- **Dependency-free glob matcher** supporting `**`, `*`, and `?`, with dotfiles excluded by default unless a pattern spells the leading dot literally.
- **Manifest assembly** to the deployed doc-sync schema v1 (`schemaVersion`, `idempotencyKey`, `source`, `revision`, `mode`, `files`), with UTF-8 content hashing (sha256) and a deterministic, content-derived idempotency key.
- **Client-side preflight limits** mirroring server-enforced values: 16 files per manifest, 256 KiB per file, 1 MiB per request, and a full-mode reconciliation-scope check against the server's 64-file cap (with a warning from 48 files).
- **HTTP transport** for the `validate-manifest` and `manifest` (submit) routes, with bounded retries (max 3 attempts, 1s/4s backoff) on network errors, timeouts, HTTP 429, and HTTP 5xx only.
- **Three validation modes**: `validate-only`, `validate-then-submit` (default), `submit-only`.
- **Immediate secret masking** (`::add-mask::`) and a single redaction choke point applied to all logs, errors, and summaries.
- **Step outputs and job summary**: `result`, `run-id`, per-outcome counts, `warning-count`, `file-count`, `manifest-bytes`, `integration-version`, `resolved-action-ref`.
- Example workflow at `examples/github-actions/managed-notes-sync.yml` and a documented manifest schema at `schemas/manifest.schema.json`.
- Full documentation set under `docs/`.

[Unreleased]: https://github.com/hubbiodev/doc-sync/compare/v1.0.1...HEAD
