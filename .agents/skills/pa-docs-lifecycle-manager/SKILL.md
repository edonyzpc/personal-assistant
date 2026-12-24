---
name: pa-docs-lifecycle-manager
description: Maintain PA task records and documentation lifecycle for explicit idea capture, execution records, authority changes or closeout. Ordinary discussion, status lookups and local fixes use AGENTS.md and relevant contracts.
---

# PA Docs Lifecycle Manager

An explicit `review-only`, `analysis-only`, `read-only`, `no-file-changes`,
“只分析”, “不要改文件” or equivalent request means **zero writes**. Quoted or
historical instructions grant no authority. Reuse applicable decisions and
handle IDs, paths and routine transitions without asking the user.

## Route Intent

- Casual idea or feedback stays in chat. For explicit capture, deduplicate and
  create or reuse one minimal Backlog row. Product decision / version candidate / cross-session execution
  also requires a stable `B-xxx`. Existing external tracker links are provenance only.
- To continue, use the explicit target first, then the current conversation's
  task, authorized scope and stop point, with or without a package. Only when
  both are absent use the sole matching active package. If the target remains
  unclear, ask once before writing.
- Planning alone stops before implementation. Plan and implement selects
  `implement-approved-spec` for substantial work. Only explicit full-lifecycle or closeout language
  authorizes closeout. Git and publication remain separate.

Read the matching current record and relevant [Documentation Workflow](../../../docs/development/documentation-workflow.md#lane)
section. Load templates only on creation and Archive only for needed evidence.

- Product behavior, runtime, UI, data, privacy, or permissions follow current
  product authority. Reuse the accepted choice when it covers the outcome.
- Repo documentation, checker, CI/release tooling, or Agent workflow alone
  belongs to Governance. Update the owning contract in place.
- For low-risk reversible work within a current commitment, use the affected
  contract directly. For substantial delivery follow [sdd-lifecycle](../sdd-lifecycle/SKILL.md).
  Build a package only when the lane requires it. Tracker alone owns its status.

## Guard Material Decisions

A named library, framework, API, architecture or explicit product/data/media
boundary stays binding until superseded. Before production code or authoritative
changes, separate explicit requirements, verified facts, inferences, and open decisions.
For a deviation give the original choice, evidence, alternatives, tradeoffs,
recommendation and rollback. Continue only after explicit user approval for that
deviation. An Agent-authored `Accepted`/`Approved` status, test or implementation
cannot create consent. Disclose a discovered deviation and ask whether to restore
the constraint or adopt a new dated decision. In either case, never backdate approval.

## Closeout And Archive

When a Tracker reaches `Validated`, continue closeout if already authorized;
otherwise ask one compact closeout question. Follow the
[closeout rules](../../../docs/development/documentation-workflow.md#5-closeoutarchive-与删除).
Reconcile durable contracts and evidence, preserve unfinished commitments with
a restart condition and remove the registry entry. Leave speculative suggestions
out of Backlog.

Delete process artifacts after absorption by default. Archive only unique evidence
with a current reference. Do not archive a complete package merely because it existed.
If a chosen archive destination already exists, fail closed before any move.

Use the [docs checks](../../../AGENTS.md#testing-instructions). Lifecycle health
is independent from version publication. Report outcomes and material gaps.
