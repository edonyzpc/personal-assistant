---
name: personal-assistant-review-followup
description: Assess review findings in PA, resolve engineering questions and implement confirmed repairs within the user's authorization.
---

# Personal Assistant Review Follow-up

## Triage

Analysis alone is read-only. Start with the reported path, current contract,
actual diff and available evidence. For a [test audit](../pa-test-audit/SKILL.md)
reuse its candidates, protection decisions and verification scope.

The lead verifies reachability, consequence, violated requirement and existing
protection before applying [severity](../personal-assistant-review/SKILL.md#severity-rules).
A label, vote or cheap fix carries no authority.

- Repair confirmed in-scope defects within existing implementation authority.
  Resolve or explicitly defer confirmed P0/P1/P2 blockers before acceptance.
  Respect the user's selected fix set and prior deferrals.
- Set aside unsupported concerns, preferences and out-of-scope suggestions.
  Do not turn them into work or Backlog by default. If asked to adjudicate
  specific findings, account for each, including rejected ones.
- Apply accepted contracts and prior decisions. Ask only for unresolved
  material tradeoffs or missing authority. Explain the risk, options and
  recommendation. Continue independent authorized work.

## Repair And Verify

Fix the responsible path. Preserve unrelated edits. Check only the affected
behavior and any evidence invalidated by the fix, retaining required gates.
Use [review validation](../personal-assistant-review/SKILL.md#validation) and
the [local gate](../../../AGENTS.md#local-validation-gate). Include `npm run lint`
for plugin command, worker, DOM/CSS or shared runtime changes.

If a probe is disputed, check its assertion against the contract before changing
production code. For app smoke use [test-vault smoke](../obsidian-test-vault-smoke/SKILL.md)
and prefer provider-free evidence where sufficient. Restore temporary patches
in `try/finally` and check fresh `dev:errors`.

Stop when the confirmed scope and gates are satisfied. Reopen only for a new
failure, invalidated evidence or concrete unresolved risk. Report the disposition,
changed behavior, verification and any remaining material gap.
