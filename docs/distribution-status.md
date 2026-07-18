# Distribution status

## Current status: private, controlled validation

`hubbiodev/doc-sync` is currently a **private** repository in the `hubbiodev` GitHub organization. It is in a controlled-validation phase: the Action is functional and documented, but distribution is intentionally limited while it's exercised against real bindings.

## Who can consume it today

GitHub Actions permits consuming a **private** Action only:

- from **another repository in the same organization** (`hubbiodev`), subject to that repository's own "Actions access" setting (an organization can restrict which repositories may use its private Actions/workflows, or allow all repositories in the org), or
- from a repository in the **same enterprise**, where an enterprise-level sharing arrangement is configured.

**Cross-organization private consumption is not possible without an enterprise-level arrangement.** A repository outside `hubbiodev` — and outside any enterprise `hubbiodev` participates in — cannot reference `hubbiodev/doc-sync@v1` at all while the repository is private, regardless of any other permission granted. This is a GitHub platform constraint, not a configuration choice made by this project.

If you're outside `hubbiodev` and want to consume this Action, it isn't available to you yet under the current status — see below for what changes that.

## What public release would entail

Making the repository public is a **deliberate, gated decision**, not an automatic outcome of reaching version 1.0.0. The technical preconditions are already met:

- **License**: [MIT](../LICENSE) is already in place.
- **No secrets or private endpoints in the tree**: the repository contains no hardcoded credentials, tokens, internal hostnames, or environment-specific URLs — `endpoint`/`binding-id`/`token` are all consumer-supplied inputs.

What remains before a public release is a **documentation and publication review** — confirming the public-facing docs, examples, and repository metadata are accurate and ready for an external audience — followed by the actual visibility change and (optionally) a GitHub Marketplace listing. Both are explicit actions taken by the repository's owners, not side effects of this documentation set or of any code change.

## See also

- [Versioning and compatibility](versioning-and-compatibility.md) — tagging policy once released.
- [Releasing](releasing.md) — the release checklist (Marketplace publication is explicitly out of scope while the repository is private).
