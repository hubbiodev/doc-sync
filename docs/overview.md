# Overview

## Purpose

`hubbiodev/doc-sync` is a GitHub Action that keeps a Hubbio binding's managed notes synchronized with documentation stored in a repository. It discovers files, builds a schema-versioned manifest, and calls the Hubbio doc-sync API to validate and/or persist that manifest — without requiring a hand-rolled CI script to reimplement discovery, hashing, retries, or the manifest contract itself.

## Audience

- Teams who already have a Hubbio doc-sync binding and want a supported, tested way to sync repository documentation from CI.
- Teams currently running an inline/hand-rolled manifest producer who want to migrate to a maintained Action (see [Migrating from an inline producer](migrating-from-an-inline-producer.md)).
- Engineers evaluating or auditing the Action's behavior before adopting it (see [Reference](reference.md) and [Authentication and security](authentication-and-security.md)).

## How it fits together

```
 consumer repository                      hubbiodev/doc-sync (this Action)                 Hubbio platform
┌─────────────────────┐   checkout   ┌───────────────────────────────────────┐   HTTPS   ┌──────────────────────────┐
│ docs/*.md, etc.      │ ───────────▶│ discover/changes → manifest → preflight│──────────▶│ binding-scoped            │
│ GitHub Actions job   │              │        → validate/submit (transport)  │◀──────────│ validate-manifest /       │
└─────────────────────┘              └───────────────────────────────────────┘   result  │ manifest routes           │
                                                                                            │  → managed notes         │
                                                                                            └──────────────────────────┘
```

A consumer repository runs this Action as a step in a GitHub Actions job (after checking out the repository). The Action reads its own inputs plus GitHub-provided environment (`GITHUB_REPOSITORY`, `GITHUB_REF`, `GITHUB_SHA`, `GITHUB_EVENT_PATH`, `GITHUB_WORKSPACE`) to build a manifest describing the documentation under `path-scope`, then calls binding-addressed routes on the doc-sync API:

- `POST {endpoint}/v1/doc-sync/bindings/{binding-id}/validate-manifest`
- `POST {endpoint}/v1/doc-sync/bindings/{binding-id}/manifest`

The **binding** — configured on the Hubbio platform side, addressed by `binding-id` — is the server's source of truth for which repository, ref, and path-scope are authorized. This Action's inputs describe what the caller *believes* the scope to be; the server independently enforces the real scope and rejects anything outside it (see [Authentication and security](authentication-and-security.md)).

## Architecture sketch (modules)

The Action is a single Node.js entrypoint (`src/main.js`) that orchestrates purpose-built modules:

| Module | Responsibility |
|---|---|
| `config.js` | Parses and validates `INPUT_*` environment variables into a typed config object. |
| `context.js` | Derives GitHub run context (repository, ref, revision, commit timestamp, workspace, push-event base). |
| `glob.js` | Dependency-free glob compiler/matcher for `include`/`exclude` patterns. |
| `discover.js` | Full-mode corpus discovery: walks `path-scope`, applies glob filters, validates path safety. |
| `changes.js` | Incremental-mode change/rename detection via `git diff --name-status`. |
| `manifest.js` | Assembles the schema-v1 manifest and computes the content-derived idempotency key. |
| `limits.js` | Client-side preflight against server-enforced limits (file count, per-file bytes, aggregate source content, serialized request size, full-mode scope). |
| `transport.js` | HTTP client for the validate/submit routes: headers, retries, error classification. |
| `redact.js` | Single choke point for secret registration/scrubbing across logs, errors, and summaries. |
| `outputs.js` | Writes `GITHUB_OUTPUT` and `GITHUB_STEP_SUMMARY`. |
| `version.js` | Resolves the Action's own name/version for the `User-Agent` header and `integration-version` output. |

Control flow: mask token → parse config → derive context → discover (full) or detect changes (incremental) → build manifest → preflight → validate and/or submit → write outputs/summary. See [Reference](reference.md) for the exact sequence and exit behavior, and [Modes and limits](modes-and-limits.md) for full vs. incremental semantics.

## Provider posture

Today, `hubbiodev/doc-sync` ships as a GitHub Action (`action.yml` → `runs: node24`). The repository is organized as a capability-oriented integration point rather than a GitHub-only tool: the manifest schema (`schemas/manifest.schema.json`), the discovery/manifest/transport modules, and the documentation set are provider-agnostic in shape. Additional CI providers, tooling, or schema consumers can be added under this same repository in the future without renaming it or changing the manifest contract producers rely on.
