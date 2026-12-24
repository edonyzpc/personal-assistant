# AGENTS.md

## Scope

These instructions apply repository-wide unless a nested `AGENTS.md` overrides
them. This is the entry point for coding agents; read linked workflows when their
stated task applies. Use repository commands and paths, not machine-local assumptions.

## Task Scope And Autonomy

- Default to Chinese, lead with the result, and use emoji sparingly. Explain
  the evidence, limitations and decisions that matter to the reader.
- Explicit user instructions take precedence over repo/skill guidance, subject to
  system/developer instructions and tool permissions. External examples, archived
  decisions and generated plans do not grant authority.
- Respect confirmed requirements and preferences. Check proposed causes and
  solutions against the evidence. When challenged, explain why a conclusion
  holds, investigate uncertainty or correct the specific mistake.
- Explanation, diagnosis and review alone do not authorize fixes. Read-only,
  analysis-only and review-only requests mean zero writes, including caches and
  generated files. Complete requested implementation through relevant validation.
- Reuse authorization for the same operation, target and scope. Resolve routine
  details and try equivalent methods within scope when blocked. Ask about
  unresolved product choices, material deviations or missing authority. Pause
  only dependent work and continue independent authorized tasks.
- Commit, push/merge, local release preparation and publication are separate
  permissions. Do not publish, push tags or create GitHub Releases without a
  clear request or confirmation in the current turn. Do not delete, rewrite or
  move release tags without explicit authorization.
- Preserve unrelated user changes. Never revert them or use destructive Git
  operations such as `git reset --hard` or `git checkout --` without an explicit request.
- If a skill would cause a pause, repeat confirmation or narrower outcome, first
  check existing authorization and applicability. If it still blocks work, link
  the exact file, quote the instruction and distinguish it from your interpretation.
- Load only relevant skills and references. Reuse unchanged instructions and facts.
  Give new workers the context they need. Bound command output, keep full logs
  locally when writes are authorized and report relevant excerpts, counts and exit codes.

## Specification And Deviation Authority

- Treat a named library, framework, API, architecture, or explicit product/data/media boundary in a user-provided spec or current authority as binding until an explicit superseding decision is recorded. Finding defects elsewhere in the same draft does not demote that choice to an implementation suggestion.
- “Analyze/design and implement” authorizes compatible corrections, not a silent material deviation. A material deviation includes replacing a named technical choice, adding or removing user-visible capability, narrowing supported content/media, or changing data, network, privacy, storage, permission, compatibility, or release behavior.
- Before production code or authoritative decision/SDD changes, separate explicit requirements, verified facts, inferences, and open decisions. For a proposed deviation, present the original choice, evidence, options and tradeoffs, recommendation, and rollback; continue only after explicit user approval.
- An Agent-authored `Accepted`/`Approved` status, Decision, Product Spec, SDD, test, or implementation cannot itself prove user approval or supersede a known source constraint. If an unapproved deviation is discovered after implementation, label it honestly and ask whether to restore the original constraint or accept a new dated decision; never backdate approval. Retain the source until the resolved outcome is absorbed under the documentation lifecycle.

## Proportionate Design And Delivery

- Start with the requested outcome, current contract and existing capabilities.
  Choose the simplest complete change with clear responsibilities. Keep source
  readable even when the report is brief.
- Add an abstraction, state, guard or test only for a current requirement or
  reachable failure that existing guarantees or evidence do not cover.
  No need to document routine omissions.
- The lead resolves engineering tradeoffs, checks reviewer claims and owns the
  stopping decision. Once the agreed behavior and applicable gates are covered
  and confirmed blockers fixed or explicitly deferred, deliver. Reopen only the
  part affected by a new requirement, concrete risk, failure or invalidated proof.

## GPT-6 And GLM Delivery

- GPT-6 owns product discussion, design, authority docs, dispatch,
  Tracker and independent acceptance. GLM handles bounded investigation, code,
  tests, self-review and assigned validation through the configured Codex CLI.
  Never describe another model as GLM.
- Follow the applicable [delivery workflow](docs/development/workflows/gpt6-glm-delivery-workflow.md)
  for preflight, routing, takeover, review and cleanup. Give GLM the task and
  necessary contracts. Inspect the diff and original evidence once. Delegate
  distinct work where useful, without splitting a small single-path change.
- Existing `pa-glm` / ZAI authorization covers necessary PA source, tests,
  contracts and redacted results for the same scope. Exclude secrets, private
  vaults, sensitive raw logs and other projects. Ask before expanding the
  provider, endpoint or data scope.

## Product North Star

> 随手记下，需要时自然浮现。 — Capture lightly. Let the right notes return when they matter.

Design philosophy: **安静且可信**. Read the relevant
[Product North Star](docs/product/pa-product-north-star.md) guidance when a task
involves product behavior, user experience or product tradeoffs. Pure engineering
planning, documentation maintenance and local fixes without such decisions use
these root rules and the affected contracts. The North Star remains the product
standard unless the user explicitly chooses another direction.

## Dev Environment Tips

- Obsidian plugin in TypeScript; Node 22 LTS and npm 10.x or 11.x.
- Entry: `src/main.ts` → `src/plugin.ts`; Chat: `src/chat/chat-view.ts`.
- Memory: `src/memory-manager.ts`; VSS facade: `src/vss.ts`; index backends: `src/vss/`.
- AI/Agent: `src/ai-services/`; context: `src/ai-services/context/`;
  memory extraction: `src/ai-services/memory-extraction/`.
- UI: `src/components/`, `src/preview.ts`, `src/stats-view.ts`.
- Tests: `__tests__/`; docs: `docs/`; local Obsidian test vault: `test/`.
- Automated task skills: `.agents/skills/`; scenario playbooks: `.agents/playbooks/`.
- Prefer `rg` / `rg --files`, use `apply_patch` for manual edits, and resolve paths
  from the repo root.

### Context Limit Constants

Read current limits in `src/ai-services/pa-agent-runtime.ts` and
`src/ai-services/memory-search-tool.ts`; do not mirror numeric values here.

## Build And Local Run Commands

- Install dependencies: `npm install`.
- Dev bundle: `npm run dev`.
- Tailwind watch: `npm run dev:tailwind`.
- Tailwind build: `npm run tailwind:build`.
- Full build: `npm run build`.
- Lint: `npm run lint`.
- Source tests (no `dist/` prerequisite): `npm test`.
- Focused source test: `npm test -- --runInBand <suite>`.
- Tooling/fixture contracts: `npm run test:tooling -- --runInBand`.
- Build-bound receipt/probe tests: `npm run test:artifacts -- --runInBand` (build first).
- Complete test/coverage gate: `npm run test:all -- --runInBand --coverage` (build first).
- Documentation contracts: `npm run test:docs -- --runInBand`.
- Type-check: `npx tsc -noEmit -skipLibCheck` or `npm run build`.
- There is no `npm run tsc` script.
- Whitespace check: `git diff --check`.

## Testing Instructions

- Docs/skills-only: `npm run docs:check`, `git diff --check` and affected existing
  contract suites. No plugin build, TypeScript or app/device smoke unless
  executable/runtime assets change.
- Test the current change during iteration. At acceptance assess the whole task,
  including shared callers. Select tests by behavior and call paths, including
  Memory/VSS/chat. For clearly bounded low-risk changes (styles, copy, UI, local
  logic or small features), applicable local checks and required app evidence
  suffice for delivery and authorized Git actions without local full Jest.
- Run lint, production build, `npm run test:all -- --runInBand` and diff check for
  broad behavior, shared runtime or infrastructure, migrations, critical data
  writes, security, permission or concurrency changes, packaging and releases.
  Preserve explicit and phase gates. Follow [Release Instructions](#release-instructions)
  for CI reuse and coverage.
- Dependency/lockfile changes: also run `npm ci --dry-run` when practical.
- Preserve useful coverage when updating tests. Add tests only for meaningful
  behavior or regressions existing evidence misses. Zero new tests is valid.
  Use only the [authoring questions](.agents/skills/pa-test-audit/SKILL.md#4-新增变更测试准入)
  for routine changes. Reserve full audits for requested audit work.
- App claims require deployment and observation of the affected interaction.
  General mobile validation uses Obsidian CLI mobile simulator; iPhone hardware
  requires an explicit request or verified iOS-specific capability. An Agent's
  plan or simulator/tool failure does not create a real-device gate.
- Report unavailable commands and residual evidence gaps. Local checks, app/device
  evidence, CI and release conclusions remain distinct.

### Agent Behavior Acceptance

- Judge behavior against explicit user requirements, confirmed product contracts
  and observable correctness, not an evaluator's preferred answer or tool path.
  Allow reasonable clarification; a final-format requirement does not prohibit
  gathering needed information, and no deliverable in one turn is not itself failure.
- Length, optional questions, tool counts and additional advice do not alone
  establish a defect. Separate observed behavior from its assessment: a suggestion
  is not an executed effect, and absent effect tools do not prove write protection.
  Do not infer general success rates or attribute a combined change to one mechanism
  from isolated model samples.
- If the acceptance criterion is wrong, correct it with the requirement or user
  decision as the basis; retain the raw evidence and reason for the revised verdict.
  Do not change correct behavior or repeat model sampling to satisfy a faulty rubric.

### Validation Planning And Reuse

Use [GOV-001](docs/development/governance/gov-001-agent-managed-project-lifecycle.md#validation-planning-and-reuse)
to reuse valid checks. Cover required outcomes and gates. An agent's plan cannot
create new gates. Add optional checks only when the result could change a decision.

### Test Failure Diagnosis

[Diagnose the actual failure](docs/development/governance/gov-001-agent-managed-project-lifecycle.md#test-failure-diagnosis)
before retrying. Keep correct assertions intact.

### Multi-Agent Validation Coordination

[Coordinate validation](docs/development/governance/gov-001-agent-managed-project-lifecycle.md#multi-agent-validation-coordination)
with disjoint writers and one executor per expensive gate on frozen inputs.

### Local Validation Gate

For TS/TSX changes, run `npm run lint:directives -- <paths...>` at the first
local check, before copying a risky change. Pass literal paths to the task's
existing files, including new and staged files. Recheck only changed inputs
and reuse equivalent full lint results.

Run applicable code/DOM checks once for current inputs. If no suite applies,
omit the focused test command. A production build covers TypeScript and
Tailwind. Build first for generated CSS tests, artifact tests and full Jest.

```bash
npm test -- --runInBand <focused suites>
npx tsc -noEmit -skipLibCheck
git diff --check
rg -n "createElement\([\"']style[\"']\)|\.innerHTML\s*=|\.outerHTML\s*=" src
```

For this `rg`, exit 1 with no output is PASS. Inspect matches. Use the matching
source/tooling/artifact group. Docs-only follows Testing Instructions above.

## Local Deployment

- For scoped app validation, run or reuse `bash scripts/check-platform-guards.sh`,
  `npm run lint`, `npm run build` and the applicable [local checks](#local-validation-gate).
  Then use `make deploy-current`. Include the Community scan and inspect generated
  CSS for DOM/style changes. App smoke alone does not require full Jest.
- When full validation is required, `make deploy` runs platform guards, lint,
  production build and full Jest before copying. If those checks already passed
  on current inputs, reuse `make deploy-current`. Both verify the built assets
  before copying to `test/.obsidian/plugins/personal-assistant/`. Asset identity
  alone cannot establish test results or which build the app has loaded.
- `make deploy-icloud-current` reuses the build for an authorized iCloud test vault.
  When both targets are authorized and need full validation, `make deploy deploy-icloud`
  shares one full gate.
- For app smoke, use [obsidian-test-vault-smoke](.agents/skills/obsidian-test-vault-smoke/SKILL.md).
  Deploy, reload/re-enable the plugin, use `command -v obsidian` and CLI/deep links
  to prepare the exact test-vault target, then observe/exercise affected actions.
  Use [iPhone smoke](.agents/skills/obsidian-ios-real-device-smoke/SKILL.md) only
  under the real-device condition in Testing Instructions.
- Packaging must work with `main.js`, `manifest.json` and `styles.css`. New
  worker/WASM assets require coordinated build/deploy/release/install/docs handling.

## Architecture Rules

- Check that an example's assumptions still hold. Verify one risky change before
  copying it. For recurring mistakes, correct the example, shared entry point or
  type first, then choose a check that catches the actual failure. Omit narration
  and work logs. Keep necessary directives, contracts and non-obvious reasons.
  Obsidian Community rules take priority over simplification.
- For cross-module work, use the [module ownership map](docs/architecture/module-ownership.md)
  to find the state owner, existing interface and callers. To inspect current
  source imports, run `npm run --silent check:architecture -- --json`.
- Apply the [Command Architecture Contract](docs/architecture/pa-agent-architecture-plan.md#command-architecture-contract)
  throughout PA Agent/runtime/command design, dispatch, implementation and review.
  Map decisions, admission, state transitions and effects to their owner and
  factual basis in the existing task or SDD. Verify ownership before acceptance.
- Check real risks at their owning boundary (user/provider input, stored or
  synced state, files, network, external processes, deployment, concurrency
  or cross-tree handoff). Trust internal types and framework guarantees while valid.
  After an async gap recheck only facts that could have changed. Preserve real
  failure, cancellation, revocation and race handling. Surface broken invariants.
- Reuse module boundaries, platform APIs and project helpers. Explain why a new
  dependency or shared abstraction is needed now.
- Keep naming, control flow, state ownership, side effects, error recovery, and
  lifecycle understandable without the implementation conversation. Use clear
  intermediate steps and local helpers when they make changes easier to follow;
  comments should explain non-obvious constraints and choices.
- Memory behavior belongs in `MemoryManager`; vector/index operations stay behind
  `VSS` and `VectorIndex`. Markdown is source truth; OPFS is device-local cache.
  All index mutations use the VSS queue/exclusive lock. Fallback automatic
  maintenance stays read-only.
- For Memory/VSS implementation or review, read the relevant
  [architecture](docs/architecture/vss-sqlite-wasm-architecture.md#authority-and-product-boundary)
  and [refresh/maintenance](docs/architecture/vss-embedding-refresh.md#当前关键机制)
  sections. They own readiness, policy/lifecycle admission, recovery and scheduling.
  Apply [DEC-028](docs/product/decisions/dec-028-silent-memory-auto-prepare.md) for
  first-use/rebuild changes: its exception permits one silent first-use eligible-vault
  rebuild; other recovery/manual/costly rebuild paths retain confirmation. Unknown
  marker truth does not authorize destructive reset or provider work.

## Memory/VSS Product Rules

- Normal users should see product language such as `Memory`, `Memory from your notes`, `Prepare memory`, and `Update memory`.
- Internal terms such as VSS, RAG, embedding, SQLite, OPFS, chunks, backend, stale, fallback, and vector are acceptable in code, logs, diagnostics, and docs, but should not appear in ordinary chat or settings copy.
- Confirmation prompts must explain:
  - Data: notes are not modified or deleted.
  - AI provider: note text may be sent to the configured AI provider when preparing Memory.
  - Cost: AI credits/API calls may be used; unchanged notes are skipped when possible.
- Chat stays responsive during permitted background updates; do not claim
  maintenance is running when the backend cannot perform it. Manual update retains
  progress/error feedback. Background failures retain dirty state and retry with
  backoff without repeated intrusive notices.

## UI And React Rules

- For React-based `ItemView` or command UI, mount with `createRoot(container).render(...)`
  and unmount that root in `onClose`, teardown, or toggle paths.
- Preserve the existing rendering approach in other interfaces unless the task
  requires changing it.
- Pass `app` and `plugin` through props or context; avoid new globals.
- Keep CSS scoped and avoid leaking styles into Obsidian core UI.
- Prefer existing `pa-` classes and local style conventions.
- Build Tailwind before packaging.
- Lazy-load heavy UI libraries such as Chart.js.
- Clear observers, timers, listeners, and debouncers on unmount/unload.
- Preserve user settings such as `statisticsType`, `previewLimits`, and `targetPath` when re-rendering views.

## Obsidian Community Review Rules

- Treat Obsidian community review `Error` findings as release blockers. Fix them before publishing or preparing a publish-ready release.
- Limit ESLint suppressions to the relevant rule and smallest scope. Put the
  specific reason after `--` on the directive line. Reuse precise local lint
  rules for recurring hosted findings they can reproduce.
- Do not create, update, or attach runtime `<style>` elements. Put plugin CSS in the Tailwind source `src/custom.pcss`, run `npm run tailwind:build` or `npm run build`, and let Obsidian load the generated `styles.css`.
- Do not assign to `innerHTML` or `outerHTML` in plugin code. Build DOM with `createElement`, `createElementNS`, `textContent`, attributes, `appendChild`, and explicit child-clearing helpers instead.
- When rendering SVG, prefer DOM construction with `document.createElementNS` and node replacement over parsing SVG markup through `innerHTML` or `<template>`.
- It is acceptable to keep CSS custom properties that contain SVG strings for Obsidian callout icons in `styles.css` or `src/custom.pcss`; the community source-code blocker is runtime DOM HTML/style injection.
- For Pagelet or other UI changes that touch DOM/CSS, run the `rg` community-scan command from the **Local Validation Gate** above and manually inspect any matches.
- Fix Warning and Other findings in changed code when an equivalent fix exists.
  Note the contract or disclosure behind retained findings in the task or review.
- Prefer explicit classes or documented host markers and CSS variables or host
  styling helpers for dynamic values. Avoid broad `:has()`, redundant prefixes
  and unnecessary `!important`. Check generated CSS and affected UI states when
  changing the cascade. Preserve the [share card freeze](docs/architecture/share-card-architecture.md#paper-palette-and-frozen-provenance).
- Prefer public Obsidian APIs and existing [platform helpers](src/platform-dom.ts).
  Check host API and CSS changes against the minimum version in `manifest.json`
  and the affected platform. Bind view work to its owning window or document.
  Clear timers in their creation scope. When changing ownership for timers that
  survive view moves, verify that they still work after the original window closes.
- Prefer type inference. Use `import("node:...").Type` for Node types and
  keep runtime Node loads behind desktop guards. Preserve storage scope, keys,
  formats and defaults, network and deletion semantics, cancellation reasons,
  and forwarded error identity. Use `Error` for plugin-created failures.
- [Reuse validation evidence](docs/development/governance/gov-001-agent-managed-project-lifecycle.md#validation-planning-and-reuse)
  and keep one-off comparisons temporary. Report local hits separately from
  hosted totals and use the [completed release review](docs/operations/release-process.md#stable-release-official-recognition)
  to confirm the public rating.

## Documentation Instructions

- Use [Documentation Workflow](docs/development/documentation-workflow.md#lane)
  for authority and artifacts. Use [pa-docs-lifecycle-manager](.agents/skills/pa-docs-lifecycle-manager/SKILL.md)
  for durable intake, records, authority changes or closeout. Casual ideas stay
  in chat. Discussion, status lookups and local fixes need only applicable contracts.
- Update the owning contract when behavior, architecture, commands, packaging
  or release practice changes. Keep proposals and history distinct from current
  authority. Tracker alone owns delivery status when a package exists.
- Prefer `docs/` for requested durable plans and architecture, Mermaid for diagrams
  unless image assets are requested.

## SDD-Driven Development

Confirm product scope before runtime work. Make low-risk reversible changes
within existing commitments directly. Reuse current records for ordinary
features. Multiple files alone do not require a Plan, SDD or Active Package.
Use Governance for repo-only work and [sdd-lifecycle](.agents/skills/sdd-lifecycle/SKILL.md)
for substantial delivery.

Use [Pagelet SDD guide](docs/development/workflows/pagelet-sdd-guide.md) for Pagelet
delivery and [write/action design](docs/architecture/write-action-framework-sdd.md)
plus the current Command Architecture Contract for action boundaries.

## Refactor Workflow

For repo-scale refactors, use [Refactor Workflow](docs/development/workflows/refactor-workflow.md).
Create a separate Plan only when its content cannot fit clearly in the Tracker.
Review concrete risks, resolve/defer confirmed blockers and reuse valid evidence;
affected runtime/UI phase exits require deployed test-vault interaction. This
does not require repeating every step after each edit.

## Release Instructions

- For beta work use [pa-brat-beta-release](.agents/skills/pa-brat-beta-release/SKILL.md);
  for stable releases use [stable-release](.agents/skills/stable-release/SKILL.md).
  [Release Process](docs/operations/release-process.md) owns commands, source/CI
  eligibility, assets and post-publish verification. Read it for release tasks.
- `master` is the sole integration/release source, including accepted docs/governance.
  Work branches are optional isolation; beta branches contain only generated
  packaging above verified master. Never merge/rebase beta packaging back to master.
- Preserve separate Git/release authority from Task Scope. Lifecycle docs findings
  remain visible but do not block otherwise eligible releases; release-critical
  docs use `docs:check:release`.
- Let release automation own its gates and valid CI reuse; do not prepend another
  full gate. Beta/stable preparation and tags reuse eligible full master CI;
  pure generated stable packaging pushes use the guarded lightweight path.
  Normal beta packaging reuses feature acceptance; installation smoke
  is triggered by changed runtime asset layout, packaging/install behavior,
  plugin identity/platform, a concrete failure or an explicit request.
- `make changelog` writes files; use `node scripts/changelog.mjs --target-version x.y.z`
  for read-only preview. Release preparation, dry-run and publication are distinct.

## PR And Commit Instructions

- Keep commits small, cohesive, and module-scoped.
- Use Conventional Commits.
- Before committing, inspect:
  - `git status --short`
  - `git diff --stat`
  - targeted `git diff -- <path>`
- Stage only intended files. Do not include unrelated user edits.
- A successful push receipt for the explicit destination proves that push was
  accepted. Query remote refs again only for an ambiguous result, a concurrent
  change/rewrite, or when the next operation needs current remote state. Verify
  required signatures once per immutable commit/tag and reuse the result.
  Release scripts own their source/ref/version/asset checks; do not repeat
  those checks manually after successful automation without a concrete risk.
- If `.git/index.lock` or other git writes are blocked by the environment, request approval for the git operation instead of working around it.

## Review Instructions

- Review the change and affected consumers. Before grading, reporting or assigning
  a fix, confirm the trigger, impact, violated contract or invariant and relevance
  to this delivery. A reproducible edge case alone does not establish a blocker.
- Start with the reported path or exact error. Lead with actionable findings by
  severity and file/line. State material gaps and when no findings remain.
  Explore optional improvements only when requested, separately from blockers.
  Recheck repairs at the affected boundary without restarting the whole review.
