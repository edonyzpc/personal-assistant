---
name: sdd-lifecycle
description: Plan, design or deliver substantial PA work within the requested scope. Use when explicitly requested or routed by pa-docs-lifecycle-manager. Reuse current contracts for routine changes.
---

# SDD Lifecycle

## Boundaries

Choose the mode covering the full authorized request. A `review-only`,
`analysis-only`, `read-only`, `no-file-changes`, “只分析” or “不要改文件”
request means **zero writes**.

- `plan-only` defines scope and sequence. Stop before design or code.
- `sdd-only` covers source-grounded design. Stop before runtime edits.
- `implement-approved-spec` covers necessary planning, implementation and
  validation. “Plan and implement” never implies closeout, archive, or commit.
- `full-lifecycle` includes explicitly authorized closeout.

For ambiguous continuation or missing authorization follow the
[docs manager](../pa-docs-lifecycle-manager/SKILL.md#route-intent).
Do not stage, commit, push, tag, publish, or release without explicit authority.
For an authorized local commit use a signed-off Conventional Commit without
a `Co-Authored-By` trailer.

## Plan And Design

Use exactly one authority lane per the [Documentation Workflow](../../../docs/development/documentation-workflow.md#lane).
Read the relevant contract, affected paths and existing Tracker if any. Use the
North Star for product choices. Reuse decisions within scope. Pause only work
depending on an unresolved choice or material deviation.

Ordinary work proceeds from the confirmed outcome and existing constraints.
Use an Active Package for cross-session execution, independent handoff or L3.
Follow the [package rules](../../../docs/development/documentation-workflow.md#3-active-package)
for registration, traceability, WIP and approval. Keep phases in the Tracker
unless they need a separate Plan. Write an SDD for L3 or a design choice that
needs independent explanation. Verify the source facts that matter to it.

For PA Agent/runtime/command work apply the [Command Architecture Contract](../../../docs/architecture/pa-agent-architecture-plan.md#command-architecture-contract)
in the existing task record. Resolve confirmed design blockers or obtain explicit
deferral before implementing the affected work.

## Delivery

Apply the [project delivery rules](../../../AGENTS.md#proportionate-design-and-delivery).
Use the [required checks](../../../AGENTS.md#testing-instructions) for the changed
behavior. Reuse valid evidence and verify uncovered risks. Check ownership and
actual effects before acceptance. Preserve required phase and deployed app/device
evidence. Fixtures cannot establish model behavior or app interaction.

Update the Tracker if present. Stop at the authorized outcome, with evidence
and material gaps. At `Validated` follow [closeout and archive](../pa-docs-lifecycle-manager/SKILL.md#closeout-and-archive).
If a selected archive path exists, fail closed before moving anything.
