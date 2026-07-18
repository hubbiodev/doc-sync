# Getting started

## 1. Obtain binding credentials

Your Hubbio platform administrator issues a **binding** scoped to a specific repository, ref, and path-scope, and gives you three values:

| Value | Shape | Where it goes |
|---|---|---|
| Endpoint | An origin plus any deployment base path, e.g. `https://doc-sync.example.com` or `https://doc-sync.example.com/api`. **Do not** include the trailing `/v1/doc-sync/...` route — the Action appends that. | `endpoint` input |
| Binding id | Exactly 64 lowercase hex characters. | `binding-id` input |
| Binding token | An opaque secret string. | `token` input, from a secret |

The server is authoritative over what repository/ref/path-scope the binding actually allows — see [Authentication and security](authentication-and-security.md). Your `path-scope` input must match what the binding was configured with, or requests are rejected with a scope error.

## 2. Repository variables vs. secrets

- **Repository (or organization) variables** (`vars.*`) are appropriate for `endpoint` and `binding-id` — they're not secret, but keeping them out of the workflow file makes them easy to change per-environment.
- **Repository (or organization) secrets** (`secrets.*`) are required for `token`. Store it under a secret name **of your own choosing** — there is no required or reserved name. The example workflow uses `DOC_SYNC_SECRET` purely as an illustrative name.

```yaml
with:
  endpoint: ${{ vars.HUBBIO_DOC_SYNC_ENDPOINT }}
  binding-id: ${{ vars.HUBBIO_DOC_SYNC_BINDING_ID }}
  token: ${{ secrets.DOC_SYNC_SECRET }}
```

## 3. Grant least-privilege permissions

The Action only needs to read your repository's contents:

```yaml
permissions:
  contents: read
```

See [Authentication and security](authentication-and-security.md#workflow-permissions) for why nothing broader is needed.

## 4. Checkout with enough history

`actions/checkout` defaults to a shallow (depth-1) clone. `full` mode doesn't need history, but `incremental` mode diffs against a base revision and will fail with `E_BASE_UNRESOLVABLE` if that base isn't present locally. Use full history:

```yaml
- uses: actions/checkout@v4
  with:
    fetch-depth: 0
```

## 5. First run: validate-only

Start with `validation-mode: validate-only` so you can confirm discovery and manifest assembly are correct before anything is persisted — no submission call is made:

```yaml
- name: Sync managed documentation (dry run)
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
    validation-mode: validate-only
```

A successful run produces `result: validated` and zero counts (validate-only never submits, so created/updated/etc. reflect the validation response if the server provides them, otherwise `0`).

## 6. Then: validate-then-submit

Once you're confident in the manifest, drop `validation-mode` (its default is `validate-then-submit`) or set it explicitly. The Action validates and then submits the **same** manifest object — there's no risk of a race between the two calls building different content:

```yaml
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
```

## 7. Read the outputs and summary

Every run writes step outputs and a `GITHUB_STEP_SUMMARY` block titled "Hubbio Managed Notes Sync" with the same metrics. To use outputs downstream, give the step an `id` and reference `steps.<id>.outputs.<name>`:

```yaml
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

Full output definitions and semantics are in [Reference — Outputs](reference.md#outputs).

## Next steps

- [Reference](reference.md) for exact input/output semantics, exit behavior, and glob syntax.
- [Modes and limits](modes-and-limits.md) to choose between `full` and `incremental` and understand the corpus/size limits.
- [Validation and submission](validation-and-submission.md) for the three validation modes and idempotency guarantees.
- [Troubleshooting](troubleshooting.md) if a run fails.
