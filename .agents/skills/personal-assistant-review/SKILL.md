---
name: personal-assistant-review
description: Review PA diffs, PRs and release readiness for concrete regressions and contract violations. Also use for explicitly requested multi-angle reviews, compatibility checks or maintenance audits.
---

# Personal Assistant Review

## Scope

Review is read-only, including caches, fixtures and generated output. Validation
and fixes need their own authority. For a local diff check
`git --no-optional-locks status --short --branch`, staged and unstaged changes,
deletions and relevant untracked files. For a named PR or audit use its actual scope.

Default to gate review of the changed behavior and directly affected consumers. Compare the
current requirements, diff, callers and assertions independently, then reconcile
the writer's explanation and evidence. Follow a dependency further only to resolve
a concrete risk. A wide diff alone does not call for an exploratory pass.

When requested or useful, split distinct risk questions among read-only reviewers.
The lead consolidates duplicates, checks disputed claims and owns the verdict.
For an explicit broader audit, cover the requested perspectives even on a clean
tree. Keep optional suggestions separate. No role has a finding quota.

## Assess Findings

Trace a reachable trigger to a consequence and the requirement or invariant
it violates. Check whether it matters to this delivery and what already covers it.
Drop unsupported claims, preferences and already covered cases. A new mechanism,
fallback or test can itself be unnecessary. Point to the guarantee it duplicates
and any concrete harm. No hypothetical next feature is required.

Use the relevant [project rules](../../../AGENTS.md#architecture-rules). For PA
Agent/runtime/command changes check the [Command Architecture Contract](../../../docs/architecture/pa-agent-architecture-plan.md#command-architecture-contract)
against actual ownership, admission, state transitions and effects before accepting
green tests. For a requested simplification or test audit use the
[simplification reference](references/code-simplification.md) or
[PA test audit](../pa-test-audit/SKILL.md) within its assigned scope.

For a changed probe, verify that its relevant assertion accepts the valid case
and rejects the claimed failure. Use existing evidence where sufficient. Classify
a faulty checker separately from a product bug. Missing proof is a validation gap.

## Severity Rules

Assign severity after confirming the defect and impact.

- **P0** covers data loss, note corruption, security/privacy breaches or an
  unusable common path.
- **P1** covers release-blocking correctness or product-contract violations,
  broken write guards and Obsidian Community `Error` findings.
- **P2** must be fixed before merge/release for likely user-visible failures,
  state races, wrong-file actions, broken release links or serious access issues.
- **P3** is optional polish or maintenance advice for requested exploration.

## Validation

For review alone inspect existing evidence. For authorized validation follow
[AGENTS.md](../../../AGENTS.md#testing-instructions), including `npm run lint`
for broad Pagelet or shared-runtime changes. Reuse valid checks. App claims
require deployment and observed interaction. Distinguish fixture, model and
app evidence.

## Output

Report confirmed findings by severity with file/line, trigger, impact and a
focused fix. Surface material gaps and unresolved product decisions. If nothing
is actionable, say so and stop. Honor explicit requests for a full inventory.
Use [review follow-up](../personal-assistant-review-followup/SKILL.md) for
triage or authorized repairs.
