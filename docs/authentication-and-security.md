# Authentication and security

## Token model

Every request carries the `token` input as the `X-Doc-Sync-Token` HTTP header. The token is **issued per binding** — it authenticates against exactly one binding id, and the server is the sole authority on what that binding is permitted to touch.

**Server authority, not client authority**: the binding — configured on the Hubbio platform side — defines the authorized repository, ref, and path-scope (including an explicit allowlist of paths). The `path-scope`, `include`, and `exclude` inputs you configure in your workflow describe what *you intend* to sync; they never widen what the server will actually accept. A manifest containing paths outside the binding's configured scope is rejected outright (see [Scope-rejection reasons](#scope-rejection-reasons)), regardless of what this Action's inputs say.

## Masking and redaction guarantees

- **Immediate masking**: the raw token is registered with the GitHub Actions log masker (`::add-mask::<token>`) as the very first action the entrypoint takes at runtime — before config parsing, before any dynamic module import, before any other line of output. This is a JavaScript action (not composite), specifically so masking can happen in-process before any other code has a chance to print.
- **Single redaction choke point**: all logs, thrown errors, and summaries pass through one scrubbing function before being written. Every registered secret (and its URL-encoded form) is replaced with `***`.
- **Never logged or output, under any condition**: the token itself, request/response headers (built and used in one place, never logged), manifest bodies, file contents, or raw HTTP response bodies. Only parsed, known-safe response fields (status, error string, `requestId`, counts) are ever attached to an error or printed.
- **Error messages are structured, not raw**: thrown errors are rendered from typed fields (`code`, `limitName`, `measured`, `supported`, `category`, `status`, `requestId`, `remediation`, `safeDetail`) rather than dumping the raw exception — this avoids accidentally propagating response-body content that hasn't been vetted as safe.
- **Stack traces** are suppressed by default and only included when `RUNNER_DEBUG=1` — and even then, they're passed through the same redaction step.

## The uniform 403 (by design)

A `403` response with body `{"error":"Forbidden", ...}` means one of three things, and the server deliberately does not tell you which:

- an invalid/incorrect token,
- an unknown binding id, or
- a disabled binding.

This is intentional — distinguishing these cases in the response would let an attacker enumerate valid binding ids or probe token validity. When you hit this error, check all three:

1. The `token` secret is correct and hasn't been rotated/revoked.
2. The `binding-id` input is exactly the 64-hex-character id you were issued (no truncation, no extra whitespace).
3. The binding hasn't been disabled on the Hubbio platform side — ask your platform administrator.

This is a non-retryable, terminal error for the run (`E_FORBIDDEN`).

## Scope-rejection reasons

A separate `403` shape, `{"error":"Manifest scope rejected (<reason>)", ...}`, means the token and binding were valid, but the manifest's `source`/`files` content didn't match what the binding authorizes. The `reason` is one of:

| Reason | Meaning |
|---|---|
| `repo-mismatch` | `source.repo` doesn't equal the binding's configured repository. |
| `ref-mismatch` | `source.ref` doesn't equal the binding's configured ref. |
| `path-scope-mismatch` | `source.pathScope` doesn't match the binding's configured scope. |
| `path-outside-scope` | A file `path`/`renamedFrom` falls outside the binding's `pathScope`. |
| `path-not-allowlisted` | A file `path`/`renamedFrom` is within scope but not on the binding's explicit path allowlist. |

This reason string is safe to surface verbatim (it contains no secrets) and is passed straight through as `E_SCOPE_REJECTED`. It's non-retryable — fix the mismatch (usually `path-scope`, `include`/`exclude`, or the binding's own configuration) and re-run.

## Secret storage guidance

- Store the token as a **GitHub Actions secret** (repository or organization level).
- The secret's **name is entirely your choice** — nothing in this Action requires or reserves a specific name. `secrets.DOC_SYNC_SECRET` in the example workflow is illustrative only.
- Never embed the token in the `endpoint` URL (embedded credentials in `endpoint` are explicitly rejected at config-parse time with `E_URL_INVALID`) — pass it only through the `token` input.

## Least-privilege workflow permissions

The Action only reads repository content to discover files and compute diffs/hashes; it never writes to the repository, opens PRs, or touches other GitHub resources. Grant only:

```yaml
permissions:
  contents: read
```

No broader `permissions` block is required for this Action to function.

## See also

- [Reference — Path safety rules](reference.md#path-safety-rules) — the structural rules enforced on both client and server.
- [Troubleshooting](troubleshooting.md) — the full transport error catalogue, including `E_FORBIDDEN` and `E_SCOPE_REJECTED`.
