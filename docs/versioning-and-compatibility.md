# Versioning and compatibility

## Semantic versioning

`hubbiodev/doc-sync` follows [Semantic Versioning](https://semver.org/). The version of record is the `version` field in this repository's `package.json`; the Action reads it at runtime (`src/version.js`) to populate the `integration-version` output and the `User-Agent` request header — never from a consumer's own `package.json`.

## Tags: immutable vs. floating

Two kinds of git tags are published, per [Releasing](releasing.md):

- **Immutable point-release tags** (`vX.Y.Z`, e.g. `v1.0.0`) — created once, at a specific merged commit, and **never moved**. If you pin to `v1.0.0`, you get exactly that commit forever.
- **A floating major tag** (`v1`) — moves forward to point at the latest compatible release commit within that major version, as new `vX.Y.Z` tags are published under the release procedure. This is the tag used in this repository's own examples (`uses: hubbiodev/doc-sync@v1`) and is the recommended default: you get non-breaking improvements and fixes automatically, without re-pinning your workflow on every release.

## Pinning options

| Reference | Behavior | When to use |
|---|---|---|
| `hubbiodev/doc-sync@v1` | Tracks the latest `1.x.y` release. | Default recommendation — most consumers. |
| `hubbiodev/doc-sync@v1.0.0` | Pinned to exactly that release, forever. | When you want full control over when you adopt a new version. |
| `hubbiodev/doc-sync@<commit-sha>` | Pinned to an exact commit. | High-assurance consumers who want to pin by content hash rather than trust a mutable-in-principle (though policy-immutable) tag reference — the strongest supply-chain guarantee GitHub Actions references support. |

## Manifest schema compatibility

- This Action generates manifests against the deployed doc-sync **schema v1** (`"schemaVersion": 1`, a JSON number). The full schema is documented at [`schemas/manifest.schema.json`](../schemas/manifest.schema.json).
- **Schema evolution is server-led.** The manifest schema is a contract owned by the doc-sync API; this Action's manifest-building logic (`src/manifest.js`) tracks whatever schema version is currently deployed and documented in the server contract. A schema version bump is a coordinated change reflected in a new Action release, not something a consumer can opt into independently.
- **There is no integration-metadata field in schema v1, by design.** Integration identity (`hubbiodev/doc-sync/<version>`) travels exclusively in the `User-Agent` request header on every validate/submit call — never inside the manifest body itself. This keeps the manifest schema focused purely on the documentation content and its provenance (`source`, `revision`, `mode`, `files`).

## Node runtime

The Action runs on `node24` (`action.yml`: `runs.using: node24`) as of `v1.0.1`. It ships zero runtime dependencies — no `npm install` step is needed or possible for consumers; everything required is present in the tagged tree.

| Action version | GitHub Actions runtime |
|---|---|
| `v1.0.0` | `node20` |
| `v1.0.1` and later `1.x` | `node24` |

`v1.0.0` remains available and immutable but is not the recommended version; `v1` resolves to the current Node 24 release.

## Compatibility matrix

| Action version | Manifest `schemaVersion` | Server routes |
|---|---|---|
| `1.x.y` | `1` | `POST {endpoint}/v1/doc-sync/bindings/{binding-id}/validate-manifest`, `POST {endpoint}/v1/doc-sync/bindings/{binding-id}/manifest` |

This table grows a row whenever a schema or route change ships; consult the [Changelog](../CHANGELOG.md) for the release that introduced any given row.

## See also

- [Releasing](releasing.md) — exactly how tags are created and moved.
- [Distribution status](distribution-status.md) — who can currently consume this Action.
- [Development](development.md) — repository layout and contribution standards.
