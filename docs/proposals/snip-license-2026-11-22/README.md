# Draft Snip licensing proposal: not effective

**REVIEW ONLY. This directory does not grant, revoke, or change any rights to
Snip. The repository's current root LICENSE remains authoritative, including on
this review branch. The proposed text exists only inside an unapplied patch.
Do not merge this as an effective licensing change, publish a release, or treat
this proposal as adopted. Max Chen must review and personally apply/publish any
final license.**

Base: `52b4d5a750a71ee0526cf4d1bb3e2da308eb2cc7` on `main`.

## Proposal

Replace the standard Commons Clause overlay with a clearly named **Snip
Source-Available License Condition v1.0**, retaining the Apache 2.0 body.
The exact proposed core language is:

> You may use, modify, and self-host Snip, including for internal business use and paid client work. You may not sell, license for a fee, bundle into a paid product, or offer paid hosted access to Snip unless your version adds substantial new functionality that materially changes what users can do. Rebranding, visual changes, repackaging, or hosting alone do not qualify. This restriction does not apply to charging for work you create using Snip.

The proposed clarification leaves ordinary paid setup/support of a free,
self-hosted copy allowed, but does not permit disguising paid access or paid
repackaging as a setup/support fee. It is included in both proposed LICENSE and
README text. This is a custom source-available condition, not the standard
Commons Clause and not an unmodified Apache-2.0 license.

Proposed rationale:

> We want professional design tools to be accessible to everyone, including people who earn a living with them. If you charge for a product built on Snip, add meaningful new capabilities rather than reselling the same tool.

## Scope of the unapplied patch

- `LICENSE`: overlay only; Apache body and copyright retained.
- `NOTICE`: consistent first-party license name; third-party exclusion retained.
- `README.md`: accurate summary, setup/support clarification and rationale.
- `CONTRIBUTING.md`: consistent label; existing CLA obligations unchanged.
- `web/src/components/landing-page.tsx`: license footer label only, no UI behavior changes.
- `THIRD_PARTY_NOTICES.md`: first-party introduction refers to LICENSE instead of
  naming the old overlay. Every third-party entry, attribution, and license stays
  byte-identical.

A tracked-file search found these Commons Clause references. Package manifests
already use `SEE LICENSE IN LICENSE` and need no change. `CLA.md`, third-party
source headers, font license text, dependency licenses, historical releases and
published sites are not changed. Any eventual adoption should review publication
and packaging separately. The phrase “substantial new functionality” remains a
judgment standard, not an automated compliance test; review that boundary and
contributor authority before adoption.

## Verify without adopting

From the repository root:

```sh
python3 docs/proposals/snip-license-2026-11-22/verify_proposal.py
```

The standard-library-only checker first verifies that operative files still
match the base. It copies only the six target files into a temporary directory,
dry-runs/applies the patch there, checks protected content, confirms repeated
application fails, reverses the patch, and confirms exact restoration. It never
changes this checkout's operative files or contacts a service.

Verified locally on 2026-11-22:
- Patch dry-run and application pass against the stated base.
- Apache body and all third-party entries are byte-identical.
- Proposed first-party labels and support wording are consistent.
- A second application is rejected; reverse application restores all six files.
- Operative checkout files remain unchanged.

Full application tests/build were not run because this branch changes only
proposal artifacts, not the app or its operative licensing files.

## Owner-only adoption, after review

These are manual instructions for Max, **not an instruction for automation to
adopt the proposal**. Do not force a patch onto changed files or overwrite someone
else's working tree. In a separate clean checkout at the reviewed base (or after
reviewing a refreshed patch), inspect the complete patch and first run:

```sh
git apply --check docs/proposals/snip-license-2026-11-22/proposed-license.patch
```

Only if you personally decide to adopt the final terms:

```sh
git apply docs/proposals/snip-license-2026-11-22/proposed-license.patch
git diff --check
git diff -- LICENSE NOTICE README.md CONTRIBUTING.md THIRD_PARTY_NOTICES.md web/src/components/landing-page.tsx
```

Review the actual resulting terms and the unchanged third-party content, run the
repository's normal checks, then personally handle any commit, merge, or
publication that makes the licensing change effective. No auto-apply workflow,
merge automation, version bump, release, or deployment is included here.
