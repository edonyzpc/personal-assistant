---
name: obsidian-test-vault-smoke
description: Validate Personal Assistant runtime and UI changes in the repo-local Obsidian test vault. Use for app smoke, desktop interaction, and general mobile validation with Obsidian CLI mobile simulator. Real-device iPhone validation uses obsidian-ios-real-device-smoke only for an explicit user request or a verified iOS-specific capability.
---

# Obsidian Test Vault Smoke

## Core Rules

- Do not claim Obsidian validation without deploying the current build to `test/` and observing the affected behavior in the running app.
- UI/UX PASS requires visible-window interaction. CLI, DOM and screenshots provide supporting evidence.
- Use `obsidian vault=test <command>` for every Obsidian CLI call. `vault=test` must precede the command.
- Choose the lightest tier that covers the changed surface.
- Follow the mobile environment rule in `AGENTS.md` before choosing a smoke
  skill. Use this skill for general mobile validation with CLI mobile simulator;
  a tool failure does not create a real-device requirement.

## Scope Freeze And Evidence Reuse

Fix the observable target before deployment. For screenshot-led UI work, clarify
direction, order, spacing, viewport and interaction where relevant. Ask only
about an unresolved product choice. A geometry change alone needs no unrelated
gestures, orientations, provider calls or cross-surface flows.

Reuse deployment and observed behavior while the relevant assets, loaded build,
vault state and acceptance conditions remain verified. Repeat only the affected
checks for changed or unknown inputs. Stop once the target is covered.

## Validation Gate

Choose deployment once under [Local Deployment](../../../AGENTS.md#local-deployment).
Use `make deploy-current` after the required checks and production build.
Use `make deploy` when full local validation is required and outstanding.
Smoke tiers specify app evidence. UI changes and app smoke alone do not
require full Jest. Judge final acceptance by the whole change.

## Smoke Tiers

| Tier | Use when | Required checks |
| --- | --- | --- |
| `quick` | No runtime or user path changed | Applicable local checks only |
| `app-runtime` | Runtime, commands, packaging, view mounting, Memory readiness | Observe affected behavior in the loaded plugin, run relevant CLI/DOM probes and capture fresh console/errors |
| `full-ui` | Visible UI, CSS/layout/copy, Pagelet workflow, settings, keyboard/focus, mobile emulation | `app-runtime` plus real Obsidian interaction, screenshots, UX notes, and provider/write-path checks when applicable |
| `release-gate` | Release, broad refactor, shared infrastructure | Broad runtime matrix, required UI surfaces and release evidence reconciliation |

## Workflow

1. Inspect the diff and affected surfaces. Choose the tier and reuse valid evidence.
2. For app work, read [CLI runtime smoke](references/cli-runtime.md#setup-and-targeting).
   Add [UI/UX interaction smoke](references/ui-ux-smoke.md) or [Pagelet smoke](references/pagelet-smoke.md)
   for those surfaces. Record the initial CLI debug and mobile-emulation states
   and restoration commands before changing modes or reloading.
3. If deployment is needed, follow [Validation Gate](#validation-gate). After
   copying, verify the vault, reload and check the plugin.

```bash
obsidian vault=test vault info=path
obsidian vault=test plugin:reload id=personal-assistant
obsidian vault=test plugin id=personal-assistant
```

4. For visible changes, perform the cheapest visual target check immediately
   after reload. Stop on a direction, order, clipping, or viewport mismatch
   before deeper interactions.
5. Record concrete `PASS`, `FAIL`, `BLOCKED` or `SKIP` outcomes. An unavailable
   app or device remains unverified. Use the [Pagelet checklist](../../../docs/development/validation/pagelet-smoke-checklist.md)
   for historical fixtures and context only.
6. Restore initial debug/mobile states on success, failure or interruption.
   Restore mobile first if it triggers a reload, then restore and verify debug.
   Report unknown initial states or failed restoration without claiming cleanup PASS.

## Safety Boundaries

- Limit provider-backed checks to repo-local test-vault fixtures unless the user approves broader data. Report provider/model, note paths, and prompts sent.
- If a provider, browser, CLI, or GUI tool blocks the action, do not bypass the block; report `BLOCKED` and residual risk.
- Stop before deleting or rewriting test-vault data that may be user-authored.
- Stop before publishing, pushing, creating releases, or mutating non-test external systems unless the user authorized that action.
- Keep hosted Obsidian Community scans distinct from the local source scan. A hosted scan submits a ref to an external service and is never an automatic part of this skill.
- During `release-gate`, invoke `obsidian-community-check` only when the user explicitly requested the hosted scan or the active `stable-release` workflow explicitly authorized it. Otherwise report it as not run.

## Output

Summarize the change, target, tier, observed outcomes and remaining risk.
Identify reused evidence and explain failures, blockers or skips. Include
the evidence relevant to the run, linking existing records where available.

- For app checks, identify the vault, Obsidian version, deployment and reload
  result, note/view/command and supporting artifacts.
- For UI checks, describe the visible path, interaction, outcome and severity
  of any UX issues. Link screenshots when captured.
- Report provider use and hosted scans as required above. For debug or mobile
  mode changes, include the initial states and verified restoration results.

## Related Skills

- Use `personal-assistant-review` for code-level review.
- Use `obsidian-ios-real-device-smoke` after local app smoke for real-device iOS validation.
- Use `obsidian-community-check` only for an authorized hosted community scan.
