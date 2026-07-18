# Migrating from an inline producer

If your team currently has a hand-rolled CI script that builds a doc-sync manifest and `POST`s it directly (an "inline producer"), this guide maps that script's concerns onto this Action's inputs/behavior and lays out a safe cutover sequence.

## Mapping table

| Inline script concern | This Action's equivalent |
|---|---|
| Reading `GITHUB_REPOSITORY`/ref/SHA to fill `source`/`revision` | Handled automatically by `context.js` — no input needed. Ref is normalized to its short form (`refs/heads/` / `refs/tags/` stripped) before being sent, same as most hand-rolled scripts already do. |
| Choosing which files to send | `path-scope` (directory prefix) plus `include`/`exclude` glob inputs — see [Reference — Glob syntax](reference.md#glob-syntax). |
| Hashing file content | Built in: `sha256(content, 'utf8')`, hashed over the exact string read via `readFileSync(path, 'utf8')` — no newline normalization. If your script normalizes line endings or hashes bytes differently, see [Differences to expect](#differences-to-expect) below. |
| Full vs. incremental sync logic | `mode: full` or `mode: incremental` inputs — see [Modes and limits](modes-and-limits.md). |
| Computing a diff / rename detection | `mode: incremental` uses `git diff --name-status --find-renames -z` against a base revision — same underlying git mechanism most inline scripts use, with the same rename semantics (delete old + upsert new with `renamedFrom` when both sides are in scope). |
| Idempotency / duplicate-submission protection | Built in: a content-derived `idempotencyKey` computed automatically — see [Validation and submission — Idempotency](validation-and-submission.md#idempotency). If your script generates its own key (e.g. a random UUID or a timestamp), that's a behavioral difference — see below. |
| Retry-on-failure logic | Built in: max 3 attempts, 1s/4s backoff, retrying only network errors/timeouts/429/5xx — see [Validation and submission — Retry policy](validation-and-submission.md#retry-policy). |
| Auth header | `X-Doc-Sync-Token`, built from the `token` input, masked immediately — see [Authentication and security](authentication-and-security.md). |
| POST endpoint construction | `{endpoint}/v1/doc-sync/bindings/{binding-id}/manifest` (and `/validate-manifest`) — built automatically from `endpoint` and `binding-id`. |

## Safe migration sequence

1. **Run `validate-only` alongside the legacy producer**, without disabling the legacy script yet:
   ```yaml
   - name: Sync managed documentation (Action, dry run)
     uses: hubbiodev/doc-sync@v1
     with:
       endpoint: ${{ vars.HUBBIO_DOC_SYNC_ENDPOINT }}
       binding-id: ${{ vars.HUBBIO_DOC_SYNC_BINDING_ID }}
       token: ${{ secrets.DOC_SYNC_SECRET }}
       mode: full          # match whatever mode your legacy script uses
       path-scope: docs/   # match your legacy script's scope
       validation-mode: validate-only
   ```
2. **Compare preflight metrics** between the two: file count, largest file size, and manifest byte size (this Action logs these; compare against equivalent numbers your legacy script logs or that you can derive manually). Confirm the same set of files is being discovered.
3. **Switch submission to the Action** once you're confident the corpora match, using `validation-mode: validate-then-submit` (the default) with the **same `mode`** (full/incremental) your legacy script used, to preserve parity in how deletions/archival are signaled.
4. **Expect a zero-churn first run**: because content hashing is identical (`sha256` over UTF-8 content) and the server short-circuits unchanged files, if the legacy producer's last submission matches the current repository state exactly, the Action's first submission should report `unchanged` for every file and `created`/`updated`/`archived` at `0`. If you instead see unexpected `updated`/`created`/`archived` counts, see [Differences to expect](#differences-to-expect) below before assuming something is broken.
5. **Remove the legacy step** once the Action has run cleanly for a period you're comfortable with.

## Differences to expect {#differences-to-expect}

- **Content-derived idempotency key**: this Action's `idempotencyKey` is deterministic from content, not a random or timestamp-based value. This only affects replay behavior on retries — it doesn't change what gets persisted.
- **Sorted `files` array**: files are always emitted in ascending codepoint order by `path`. If your legacy script emitted files in a different order (e.g. filesystem traversal order), this is a manifest-shape difference only — it doesn't affect server-side outcomes, since `path` uniquely identifies each entry.
- **`User-Agent` header**: requests now carry `hubbiodev/doc-sync/<version>` instead of your legacy script's identifier. If the server or any request logging you rely on filters/labels by `User-Agent`, update those filters.
- **Explicit ref derivation**: the Action strips `refs/heads/`/`refs/tags/` prefixes from `GITHUB_REF` before sending `source.ref`. If your legacy script sent the full ref (`refs/heads/main`) rather than the short form (`main`), and your binding's configured `ref` is the short form, switching producers will *fix* a previously-silent `ref-mismatch` risk rather than introduce one — but verify your binding's configured ref shape either way.
- **Hashing/newline behavior**: if your legacy script normalized line endings (e.g. converting CRLF to LF) or read files as binary/latin1 rather than UTF-8 before hashing, expect a one-time wave of `updated` outcomes on cutover as hashes reconcile to this Action's exact-UTF-8-content hashing. See [Troubleshooting — HASH_MISMATCH](troubleshooting.md#hash_mismatch-meaning).

## Rollback

If you need to revert, switch the workflow step back to the legacy producer — **no server-side change is needed**. The binding, its scope, and its stored notes are unaffected by which producer submits to it; the server only cares that submitted manifests conform to the schema and the binding's authorized scope, not which tool produced them.

## See also

- [Getting started](getting-started.md) — first-run walkthrough for the Action itself.
- [Modes and limits](modes-and-limits.md) — full vs. incremental semantics in detail.
- [Reference](reference.md) — exact input/output/glob semantics.
