# Distribution status

## Current status: public

`hubbiodev/doc-sync` is a **public** repository in the `hubbiodev` GitHub organization. The repository owners made it public (a deliberate, gated decision taken after the 1.0.0 controlled-validation phase) so that consumers in any organization can reference the Action directly.

## Who can consume it today

Any GitHub repository, in any organization, can reference the Action:

```yaml
uses: hubbiodev/doc-sync@v1.0.1   # immutable pin (recommended for production)
uses: hubbiodev/doc-sync@v1       # floating major (tracks the latest 1.x release)
```

No organization membership, enterprise sharing arrangement, or Actions-access configuration is required — public Actions are universally resolvable. Action metadata (`action.yml`) and tagged trees are retrievable without authentication.

Consumption still requires consumer-supplied configuration: an `endpoint`, a `binding-id`, and a `token` issued by the doc-sync API operator. The public repository contains no credentials, private hostnames, or environment-specific values.

## History

Until 2026-07-18 the repository was **private, in controlled validation**: distribution was intentionally limited while the Action was exercised against real bindings. During that phase, cross-organization consumption was impossible (GitHub permits private-Action sharing only within the same organization or enterprise). The visibility change removed that constraint; no enterprise or cross-organization private-sharing dependency remains.

## Marketplace

The Action is **not published to the GitHub Marketplace**. A Marketplace listing is a separate, optional, owner-gated step — being public is a prerequisite for it, not a trigger. The Action is fully consumable without a listing.

## See also

- [Versioning and compatibility](versioning-and-compatibility.md) — tagging policy and the immutable/floating tag distinction.
- [Releasing](releasing.md) — the release checklist (Marketplace publication remains explicitly out of scope).
