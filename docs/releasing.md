# Releasing

This is the release checklist, stated as policy. Follow it exactly for every release — the immutability guarantee in [Versioning and compatibility](versioning-and-compatibility.md) depends on it.

## Preconditions

- [ ] All CI checks are green on `main` (the `test` job in `.github/workflows/ci.yml`: `npm ci && npm test`).
- [ ] `package.json`'s `"version"` field matches the version you intend to tag (e.g. `1.0.1` for tag `v1.0.1`) — this is the same value the Action reports as `integration-version` and sends in `User-Agent`, so it must be correct before tagging, not after.
- [ ] `CHANGELOG.md` has an entry for the new version, following [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) style, dated and factual.

## Steps

1. **Fresh, clean checkout** of the exact commit on `main` you intend to release — do not release from a local working copy with uncommitted or stray changes.
2. **Run the full suite** one more time against that checkout (`npm ci && npm test`) as a final confirmation, even if CI already passed on the same commit.
3. **Create an annotated, immutable tag** `vX.Y.Z` at the merged commit:
   ```sh
   git tag -a vX.Y.Z -m "vX.Y.Z"
   ```
4. **Push the immutable tag**:
   ```sh
   git push origin vX.Y.Z
   ```
5. **Move (or create) the floating major tag** `vN` to the same commit — **only after** the immutable tag in step 4 exists and is pushed. For a new major version, this is the first creation of that floating tag; for an existing major, it's a move:
   ```sh
   git tag -fa vN -m "vN"
   ```
6. **Push the floating major tag with `--force`** — force-push is used **only** for the floating major tag, **never** for an immutable `vX.Y.Z` tag:
   ```sh
   git push origin vN --force
   ```
7. **Create the GitHub release** from the immutable `vX.Y.Z` tag (not from the floating major tag), with release notes summarizing the `CHANGELOG.md` entry.

## Verification

- [ ] Both `vX.Y.Z` and `vN` resolve to the **same** commit SHA, and that SHA is the merged commit on `main` you intended to release:
  ```sh
  git rev-parse vX.Y.Z
  git rev-parse vN
  ```
- [ ] The GitHub release page shows the correct tag, commit, and changelog notes.

## Rollback policy

- **Never move or delete an immutable `vX.Y.Z` tag.** Anyone who pinned to it must be able to trust it forever.
- **To back out a bad release**: publish a new patch release (`vX.Y.(Z+1)`) with the fix, and move the floating major tag forward to that new patch — following the steps above.
- **If a floating-major move itself shipped a bad reference** (e.g. `vN` was moved to a commit that turns out to be broken): move `vN` back to the last known-good immutable tag (repeat steps 5–6 targeting that earlier `vX.Y.Z`), and **document the incident in the release notes** of the next release — what was moved, when, and why, so consumers who pulled the bad `vN` in the interim understand what happened.

## Marketplace publication

**Deliberately not performed.** The repository is public, which makes a Marketplace listing possible, but publication is a separate owner-gated decision this checklist does not trigger. Do not publish releases to the Marketplace as part of this process. See [Distribution status](distribution-status.md).

## See also

- [Versioning and compatibility](versioning-and-compatibility.md) — what the immutable/floating tag distinction means for consumers.
- [Development](development.md) — how to get a change ready to release.
- [Distribution status](distribution-status.md) — current private/controlled-validation status.
