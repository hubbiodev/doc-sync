# Changelog

All notable changes to `hubbiodev/doc-sync` are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/).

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

[Unreleased]: https://github.com/hubbiodev/doc-sync/compare/v1.0.0...HEAD
