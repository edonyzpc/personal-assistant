# Release Process

This project keeps release preparation inside the repository so a release can be repeated without relying on external notes or local agent skills.

## Commands

For release preparation, replace `<next-version>` with a semantic version
greater than the current `package.json` version. After preparation, use that
same version as `<prepared-version>` when publishing: it must now equal
`package.json` and the local tag at `HEAD`. Both are placeholders, not valid
release targets. These checks are implemented in [release.mjs](../../scripts/release.mjs)
and [publish-release.mjs](../../scripts/publish-release.mjs).

Preview a release without changing files:

```bash
make release-dry-run VERSION="<next-version>"
```

Create the local release commit and annotated tag:

```bash
make release VERSION="<next-version>"
```

Push the current branch and tag, then watch the GitHub Actions release workflow:

```bash
make publish VERSION="<prepared-version>"
```

For stable releases, continue with [official release recognition](#stable-release-official-recognition)
after verifying the published GitHub Release. `make publish` watches GitHub
Actions; it does not trigger or verify Obsidian's hosted release check.

## What `make release` Does

`make release VERSION=x.y.z` runs `scripts/release.mjs`:

1. Verifies the working tree is clean.
2. Verifies the target version is valid, greater than `package.json`, and not already tagged. For prereleases, it also requires the matching `beta/<VERSION>` branch with pre-release `HEAD` exactly equal to local `master`.
3. Verifies the current `package.json` version already has a local release tag, so the new changelog starts from the previous release instead of duplicating older entries.
4. Generates the `CHANGELOG.md` section from the latest semantic tag through `HEAD`.
5. For beta and stable preparation, first tries to reuse successful full CI for the exact synchronized master commit, as described below. Reuse still runs `git diff --check`, `npm run check:third-party-notices` and `npm run docs:check:release` locally. Without eligible evidence, also runs `npm run lint`, `npm run build`, `npm run test:all -- --runInBand --coverage`, and `npm run audit:bundle`. The production build precedes Jest because receipt suites bind the current `dist/main.js` and its production provenance.
6. Updates `package.json`, `package-lock.json`, `manifest.json`, `manifest-beta.json`, `versions.json`, `CHANGELOG.md`, and release-tag references in `NOTICE`.
7. Creates `[release] vx.y.z, check the CHANGELOG.md for details`.
8. Creates annotated tag `x.y.z`.

Set `SKIP_CHECKS=1` or pass `--skip-checks` only when checks have already been run in the same workspace and no files changed afterward.

### Release Preparation: Reuse Exact Master CI

Before creating the beta branch, refresh master and require
`git rev-list --left-right --count master...origin/master` to report two zero
counts, as in the [beta preparation flow](./brat-beta-testing.md#create-a-brat-beta-release).
This is the one synchronization check preparation must retain: `make release`
only enforces the local source identity and falls back to local checks for a
live master mismatch; `make publish` rejects that mismatch later. Stop before
branch creation if master is not synchronized; pushing master needs authority.

Ordinary `make release VERSION=x.y.z` and `make release VERSION=x.y.z-beta.N` check the GitHub
repository identified by `origin` (github.com SSH or HTTPS URLs). Reuse requires:

- Clean `master` for stable, or a matching beta branch at local master, with live `origin/master` at
  that exact SHA. Source, tests, fixtures, configuration and lockfile therefore
  match the tested commit; a nearby commit or PR merge SHA is insufficient.
- The latest run for that SHA from `.github/workflows/ci.yml`, triggered by a
  push to master in the same repository, completed successfully. A newer failed
  or running attempt cannot be replaced with an older green result.
- That run's current attempt has a successful `validate` job with successful
  Install dependencies, Lint, Build, Test and Audit bundle steps. A docs-only
  or packaging-only green run or skipped/missing Test does not qualify. Keep those step names tied
  to their full gate commands when changing CI.

The command prints the reused run URL and SHA. API failure, unsupported origin,
missing `gh`, timeout or incomplete evidence prints a reason and falls back to
the existing full local gate. Queries are bounded; no receipt or cross-commit
cache is created. Dirty or changed source is rejected before packaging.

Force the full local gate without a CI lookup when diagnosing a local issue:

```bash
RELEASE_LOCAL_CHECKS=1 make release VERSION=x.y.z-beta.N
# Equivalent direct invocation:
node scripts/release.mjs --local-checks x.y.z-beta.N
```

Do not combine this with `SKIP_CHECKS` / `--skip-checks`. The manual skip option
is not the CI reuse mechanism. Dry-run performs neither network lookup nor
validation. The same source evidence rules apply to stable preparation.

Reused CI proves source validation on the CI runner; it does not validate this
machine's installed dependencies or old `dist/`. Do not run another full gate
before or after `make release` without changed inputs or a concrete failure.
Normal beta packaging does not require a local deployment or repeated app smoke.

### Release Tag: Reuse The Accepted Source

Beta and stable publication start after functionality has been accepted on master. The
tag workflow verifies that the release commit contains only the generated
packaging changes, then looks for successful full master push CI for its exact
parent SHA in the same repository. A release-shaped subject or file list alone
does not qualify: committed JSON must change only the generated version fields
and `versions.json` entry, including both root package-lock versions. Dependency,
configuration, plugin identity or platform changes take the full path.
The current run/attempt and required full
validation steps must qualify as above; docs-only, skipped, failed, incomplete
or stale evidence does not qualify. A normal master advance is allowed while
the source parent remains in master history.

With valid evidence, the beta or stable tag installs dependencies, builds the versioned
assets, runs `npm run test:artifacts -- --runInBand`, and retains notice,
release-doc, metadata, bundle audit and asset checks. It reuses source lint and
full Jest/coverage instead of repeating them. Missing or invalid evidence,
unavailable API data or unequal source inputs takes the full lint/build/Jest
coverage path. Invalid source or packaging identity rejects the release.
These rules replace the earlier default of complete tests on every stable tag
and extend the beta reuse policy; coverage thresholds remain unchanged.

The final tag always builds its own assets. A pre-version-bump local build is
not release evidence. BRAT/app/device checks are triggered by installation or
asset layout, plugin ID or platform changes, a concrete download/load/upgrade
failure, or an explicit request. New runtime fixes return to master acceptance
before packaging; ordinary beta publication does not repeat that acceptance.

## Release Gate Levels

Routine open-source client releases should stay lightweight. Every release
keeps source validation evidence plus automated package/license, notice,
release-critical documentation, versioned build and bundle checks green.
Normal beta/stable tags reuse accepted source lint/full-test evidence and run artifact
checks; fallback paths run full tests. Dependency changes also
require regenerating third-party notices with `npm run generate:third-party-notices`.

`npm run docs:check:release` verifies only public/release-critical documents and
their direct local links. It does not inspect Backlog, Discovery, Active Package,
Tracker, Decision/Spec/Governance status, `1 Now + 1 Next`, Archive reachability,
or cross-tag documentation continuity. The full `npm run docs:check` remains the
documentation-maintenance and regular-CI gate; its lifecycle findings are
reported and repaired independently, but they do not decide whether a beta or
stable version is publishable.

The 2.8.0 AGPL migration has extra one-time checks for prospective licensing,
historical tag non-relicensing, contributor/template provenance, and the
explicit no-paid-behavior boundary. Those checks are migration-specific and are
not expected to repeat in full for every later open-source client release.

Future paid hosted services or commercial backends need their own service
launch gate for Terms, Privacy, billing, support/warranty, security, data
retention, entitlement systems, and commercial license terms. Do not mix that
future service gate into ordinary plugin release preparation.

## Local Validation And CI Scope

| Purpose | Command | Build required |
| --- | --- | --- |
| Source behavior, including tests under `src/` | `npm test -- --runInBand` | No |
| Scripts, offline fixture and documentation contracts | `npm run test:tooling -- --runInBand` | No |
| Current-bundle receipt and runtime probe contracts | `npm run test:artifacts -- --runInBand` | Yes |
| Complete regular CI coverage | `npm run test:all -- --maxWorkers=2 --coverage` | Yes |
| Accepted-source beta/stable tag artifacts | `npm run test:artifacts -- --runInBand` | Yes |
| Beta/stable tag fallback coverage | `npm run test:all -- --maxWorkers=2 --coverage` | Yes |
| Local release-preparation fallback coverage | `npm run test:all -- --runInBand --coverage` | Yes |
| Documentation checker and skill contracts | `npm run test:docs -- --runInBand` | No |

Use `--runTestsByPath <suite>` with the matching group for focused checks.
Bare `npx jest` still uses the complete configuration; use `npm test` for the
default source group.
The complete gate includes every group in one run and preserves the existing
coverage thresholds. Adding a test does not require registration in the default
source group; tooling names follow `*-script.test.ts` or the explicit list in
`scripts/lib/jest-test-groups.cjs`. Add a newly build-dependent suite to the
artifact list and keep it out of default source tests.

Regular CI keeps the same `validate` job. Changes entirely within ordinary
Markdown under `docs/development/`, `docs/product/`, `docs/architecture/`,
`docs/archive/`, or the exact `docs/backlog.md`, `docs/index.md`, and
`docs/development-roadmap.md` paths run dependency installation, advisory
`docs:check`, and documentation contract tests. Unknown or mixed paths,
missing/invalid Git baselines, and classifier errors take the complete path.
Public/legal/release docs, bundled `skills/**`, `.agents/**`, build configuration,
scripts, and workflows take the complete path.

A master push consisting of one generated stable packaging commit has a separate
`packaging` path. Its event base must be the exact direct parent of `HEAD`, and
the same committed metadata proof used by tag CI must succeed. The exact parent
must have successful full master CI; PRs, multiple commits, non-version JSON
changes, missing evidence or classifier failure take the complete path.
The packaging path installs dependencies and checks whitespace, notices and
release docs, retaining advisory `docs:check`. Lint, Build, Test and Audit bundle
are explicitly skipped so its green result cannot be reused as full source CI.
The final tag builds and validates the versioned assets. No recursive evidence
chain or search for an older green ancestor is used.

`make deploy` and `make deploy-icloud` still run full validation. When the
required validation has already passed for the current changes, reuse the current
production build with `make deploy-current` or `make deploy-icloud-current`.
Both verify build provenance plus styles/manifest contents before touching the
target. They prove artifact identity, not passed tests; test/config changes still
require the corresponding checks. Plugin settings are preserved, and obsolete
external worker/WASM assets are removed after a successful copy. When both
deployments are authorized together, `make deploy deploy-icloud` shares one
full validation run.

The tag release workflow always rebuilds the final versioned assets. Accepted
source beta/stable tags use artifact checks; fallback tags run full
coverage with two Jest workers. This does not authorize publishing or weaken
the source, packaging or coverage requirements.

## Changelog

The changelog generator is `scripts/changelog.mjs`. It excludes previous `[release] ...` commits and groups Conventional Commit subjects into:

- Features
- Fix
- Removed (Breaking)
- Improvements
- Docs
- Tests

To regenerate only the changelog section:

```bash
make changelog VERSION="<next-version>"
```

## Publishing

`make publish VERSION=x.y.z` pushes both the current branch and the local release tag to `origin`, then uses `gh run watch --exit-status` to wait for `.github/workflows/release.yml`.

Use the release/publish scripts' successful checks and command receipts. Do not
manually repeat each Git/ref/version check they already perform. Reuse a normal
successful push receipt; inspect remote refs again only for an ambiguous result,
concurrent change, or a next action that needs current remote state. The scripts'
own live preflight and the workflow's source checks still run.

Before pushing, `scripts/publish-release.mjs` verifies:

- The working tree is clean.
- `VERSION` is a bare semantic version without a leading `v`.
- `package.json` version equals `VERSION`.
- Stable releases run from `master`.
- Prerelease versions run from the matching `beta/<VERSION>` branch.
- The local `VERSION` tag exists and points to `HEAD`.
- A prerelease `HEAD` is the only single-parent release commit above local
  `master`; additional or divergent beta commits are rejected.
- Prerelease package/manifest versions, generated release subject and exact
  packaging-file set match the tag; live `origin/master` matches local master.
- The prerelease beta branch and tag are pushed atomically after the live
  master preflight; normal later master advances remain valid only while the
  release parent is still in `origin/master` history.

For prereleases, the GitHub workflow independently refreshes `origin/master`,
requires the tagged release commit's parent to remain its ancestor and the
matching beta branch to agree, then repeats metadata-version plus exact
packaging-file checks before building the GitHub Release with these assets:

- `main.js`
- `manifest.json`
- `styles.css`
- `LICENSE`
- `NOTICE`
- `THIRD_PARTY_NOTICES.md`

The release workflow installs the Node version declared in `package.json`, checks runtime dependency and bundled resource notices, builds and audits the bundle before staging those six files in `release-assets/`, generates GitHub artifact attestations for the same staged files, then uploads that exact asset set. `manifest-beta.json` may still be copied by local or beta deployment flows, but it is not a supported asset in the formal GitHub Release.

`THIRD_PARTY_NOTICES.md` covers npm runtime dependencies and every bundled resource inlined into `main.js`, including `skills/**` Markdown and binary font assets. When runtime dependencies or bundled resources change, run `npm run generate:third-party-notices` and then `npm run check:third-party-notices`; font changes must also keep the exact source, coverage, output hash/size, pinned generator versions, Reserved Font Name, parsed WOFF2 family/PostScript names, embedding/subsetting flags, manifest glyph coverage, exact bundle inclusion, and complete OFL text gates green. Reproducible regeneration uses `npm run font:build-share-card -- --input <official-SourceHanSerifSC-Regular.otf> --check`; release gates validate the committed WOFF2 without requiring the upstream OTF in the checkout.

Obsidian's community plugin installer and updater install only the standard runtime files: `main.js`, `manifest.json`, and `styles.css`. Legal documents are therefore distributed as GitHub Release assets and exact-tag source files, and the plugin Settings Legal section links to the exact release tag for source, license, and notices. The bundled Share Card font is the narrow exception: its complete OFL text is also embedded in `main.js`, exposed through an offline Settings Legal modal, and verified by the bundle audit so every installed font copy carries an easily viewable license. `TRADEMARKS.md` is available through the exact release tag and is linked from `NOTICE`, but it is not part of the formal release asset set.

Starting with version `2.8.0`, release notes for license and compliance releases must state that the client source is `AGPL-3.0-only` starting with that version, that historical releases are not relicensed retroactively, and that the release does not introduce an account system, license key, checkout flow, feature lock, hosted commercial service, or paid entitlement check unless a future release explicitly says otherwise. `scripts/release.mjs` includes this statement in the generated `2.8.0` changelog section and annotated tag body, and the GitHub workflow publishes the tag body through `--notes-from-tag`.

When runtime dependencies or embedded resources change, check uncompressed
`main.js` bytes in `npm run audit:bundle`. Obsidian Sync Standard cannot sync
files over 5 MB. The local audit budget uses gzip size.

### Stable Release: Official Recognition

Stable releases do not run a hosted source `Preview`, either as a mandatory
gate or an optional diagnostic step. Release automation retains its local source
validation, eligible exact-master CI reuse, final tag build and artifact checks.
The Community review occurs after GitHub publication. This saves the duplicate
source scan but means hosted-only defects may require a subsequent patch release.

Complete a stable publication in this order:

1. From verified, synchronized `master`, run the dry run and create the local
   release through [stable-release](../../.agents/skills/stable-release/SKILL.md)
   and `make release VERSION=<target-version>` within authorized scope. Let the
   automation own validation and eligible evidence reuse.
2. Publish the bare version tag, wait for the release workflow to succeed, and
   verify the non-draft, non-prerelease GitHub Release, the six canonical assets
   above, and the downloaded `manifest.json` version.
3. Use [obsidian-community-check](../../.agents/skills/obsidian-community-check/SKILL.md)
   in `release` mode to inspect the authenticated
   [Personal Assistant account page](https://community.obsidian.md/account/plugins/personal-assistant).
   If the target release is not already recognized or pending, click
   `Check for new releases` after the GitHub Release is available. An authorized
   stable publication includes this follow-up; no second release authorization
   is needed for the same version.
4. Inspect the release review identified by `Version: <target-version>` and
   the published tag's commit. This is a release row, not a `Preview` row for
   `master`, a source SHA, or even the same version tag. Wait for `Completed`,
   review all findings, and require no `Error`. Also require `Current release`
   to show the target version and the `No release matches your manifest version`
   banner to be absent.

A matching `Failed` review or any `Error` requires diagnosis; do not repeatedly
submit the same release to bypass the result.

Clicking the button or seeing `Pending` proves only submission,
not completion. Report GitHub publication and official recognition separately;
claim the stable release flow complete only after both are verified. Official
recognition does not itself prove installation or update delivery to a user's
Obsidian client. BRAT prereleases do not use this official stable-release step.

Use the existing authenticated browser and visible page controls. There is no
repo-supported API or CLI for this step; do not add cookies, session files or
credentials to CI. If login, browser access or the hosted check is unavailable,
report `GitHub published; official recognition pending/BLOCKED`, retain the
account-page handoff and resume this step later. Do not recreate the release,
push again or move the tag to resolve a discovery delay. If `master` now names
a different manifest version, report the mismatch rather than checking or
claiming recognition for another release.

## BRAT Beta Testing

Use [BRAT beta testing](./brat-beta-testing.md) for prerelease builds intended
for Obsidian BRAT testers.

Key constraints:

- Cut BRAT beta releases from the matching branch name, for example
  `beta/2.9.0-beta.1` for version `2.9.0-beta.1`; do not commit a beta
  `manifest.json` version to `master`. The release and publish scripts enforce
  the matching beta branch for prerelease builds.
- Treat `master` as the sole integration and release-source branch. All accepted
  code, tests, research/docs and governance/tooling changes must enter and be
  verified on `master` through PR merge or authorized direct commit first.
- Treat `beta/<version>` as a temporary packaging branch cut from the exact
  verified `master` HEAD. It may contain only the generated prerelease release
  commit/tag. Do not merge beta release commits back to `master`; beta feedback
  fixes land on `master` before a new beta branch/version is created.
- Before prerelease publish, local `master` must equal `origin/master`; the
  publish script verifies this live. The tag workflow allows normal later master
  advances while the verified release parent remains in remote master history.
- Use prerelease tags such as `2.9.0-beta.1`. The tag, GitHub Release title,
  and released `manifest.json` version must match.
- The release workflow marks tags containing `-` as GitHub prereleases.
- Current BRAT installs use GitHub Release assets, not `manifest-beta.json`.
  Keep `manifest-beta.json` only for local deploy and older-tool
  compatibility.
- Stable changelog generation ignores prerelease tags by default, so `2.9.0`
  can still use the previous stable tag as its changelog baseline after
  `2.9.0-beta.N` testing.

## Recovery

- If `make release` fails before the release commit, inspect `git status --short`, fix the issue, and rerun the command.
- If the release commit exists but the tag was not pushed, rerun `make publish VERSION=x.y.z`.
- If GitHub publication succeeded but official stable recognition is missing,
  resume [official release recognition](#stable-release-official-recognition)
  for the existing release; do not rerun release preparation.
- If the post-publication Community review reports a confirmed code defect,
  repair and validate it on `master`, then run the stable flow for a new higher
  patch version within authorized scope. The earlier GitHub Release is already
  public: preserve its assets and tag, and report official recognition as blocked.
  Do not overwrite assets, reuse the version or delete/move its tag. A new version
  or publication outside the user's authorized scope needs explicit approval.
- For a suspected false positive or scanner/environment failure, diagnose before
  changing code or resubmitting. Retry only with new evidence or changed inputs.
  `Pending`, discovery delays and login/network failures resume the existing
  release review; they do not require a new release or a source `Preview`.
- If a tag was created incorrectly, do not delete or retag without an explicit maintainer decision.
