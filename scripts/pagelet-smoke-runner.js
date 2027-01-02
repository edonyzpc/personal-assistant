/*
 * Pagelet shell smoke runner.
 *
 * Usage:
 *   1. Run `make deploy` from the repo root.
 *   2. Copy this file into the repo-local test vault root:
 *      `cp scripts/pagelet-smoke-runner.js test/pagelet-smoke-runner.js`
 *   3. Open the test vault in Obsidian, open DevTools, then run:
 *      `eval(await app.vault.adapter.read("pagelet-smoke-runner.js"))`
 *
 * This runner intentionally avoids provider calls. It verifies the deployed
 * Pagelet shell, command registrations, the native Detail mount contract, and
 * provider-free Pagelet/Memory runtime contracts.
 */
(async () => {
  const PLUGIN_ID = "personal-assistant";
  const COMMAND_IDS = [
    "pa-pagelet:open-detail",
    "pa-pagelet:discover-connections",
    "pa-pagelet:maintenance-review",
    "pa-pagelet:graph-discovery",
    "pa-pagelet:toggle-proactive-hints",
    "pa-pagelet:move-pet-corner",
    "pa-pagelet:toggle-pet-visibility",
  ];
  const RETIRED_COMMAND_IDS = [
    "pa-pagelet:open-panel",
    "pa-pagelet:open-prepared-review",
    "pa-pagelet:review-current",
    "pa-pagelet:quick-review",
    "pa-pagelet:quiet-recall",
    "pa-pagelet:scope-recap",
    "pa-pagelet:preload-status",
    "pa-pagelet:background-preparation-status",
    "pa-pagelet:clear-scope-recap-cache",
    "pa-pagelet:weekly-review",
    "pa-pagelet:periodic-summary",
  ];

  const startedAt = new Date().toISOString();
  const result = {
    startedAt,
    finishedAt: null,
    checks: [],
    bugs: [],
  };

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const nativeDetailLeaves = () => app.workspace.getLeavesOfType?.("pa-pagelet-detail-view") ?? [];
  const petRoot = () => document.querySelector(".pa-pagelet-pet");
  const activeDetailFor = (file) => {
    const leaf = app.workspace.activeLeaf;
    return leaf?.view?.getViewType?.() === "pa-pagelet-detail-view"
      && leaf.view.getNoteAnchorPath?.() === file.path ? leaf : null;
  };
  const hasVisibleReading = (leaf) => {
    const tab = leaf.view.contentEl?.querySelector(".pa-pagelet-tab--reading");
    const body = tab?.querySelector(".pa-pagelet-reading-main .pa-pagelet-reading-content");
    const content = body ?? tab?.querySelector(".pa-pagelet-reading-empty-actions:not([hidden]) .pa-pagelet-reading-status");
    if (!content?.isConnected || !content.getClientRects().length) return false;
    const text = content.innerText.trim();
    return Boolean(text) && (Boolean(body) || !["Checking available content…", "正在检查已有内容…"].includes(text));
  };

  const record = (name, status, detail = "") => {
    const entry = { name, status, detail };
    result.checks.push(entry);
    if (status === "FAIL") result.bugs.push({ name, detail });
    console.log(`[pagelet-smoke:${status}] ${name}${detail ? ` -- ${detail}` : ""}`);
    return entry;
  };

  const assert = (name, condition, detail = "") => {
    record(name, condition ? "PASS" : "FAIL", detail || (condition ? "" : "assertion failed"));
  };

  const waitFor = async (name, predicate, timeoutMs = 10000, intervalMs = 100) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const value = await predicate();
      if (value) return value;
      await sleep(intervalMs);
    }
    record(name, "FAIL", `timed out after ${timeoutMs}ms`);
    return null;
  };

  const checkDetailCommand = async (file) => {
    const workspace = app.workspace;
    const initial = workspace.activeLeaf;
    const existing = new Set(nativeDetailLeaves());
    const activationCheck = "Open Detail activates the source note's native Detail";
    const readingCheck = "Active Detail shows reading content or an empty state";
    let source;
    let detail;
    try {
      if (initial?.view?.getViewType() !== "markdown" || initial.view.file?.path !== file.path) {
        source = workspace.getLeaf("tab");
        await source.openFile(file, { active: true });
        if (workspace.activeLeaf !== source || source.view.file?.path !== file.path) {
          record(activationCheck, "FAIL", "source note did not become active");
          return;
        }
      }
      await app.commands.executeCommandById(`${PLUGIN_ID}:pa-pagelet:open-detail`);
      detail = await waitFor(activationCheck, () => activeDetailFor(file));
      if (!detail) return;
      record(activationCheck, "PASS", existing.has(detail) ? "reused" : "new");
      const visible = await waitFor(
        readingCheck,
        () => activeDetailFor(file) === detail && hasVisibleReading(detail),
        3000,
      );
      if (visible) record(readingCheck, "PASS");
    } finally {
      const restore = workspace.activeLeaf === detail || workspace.activeLeaf === source;
      if (detail && detail !== initial && !existing.has(detail) && detail.view.getNoteAnchorPath?.() === file.path) detail.detach();
      if (source?.view.file?.path === file.path) source.detach();
      if (restore && initial) workspace.setActiveLeaf(initial, { focus: true });
    }
  };

  const cloneJson = (value) => JSON.parse(JSON.stringify(value));

  const createMemoryCandidateInput = (sourceFile, memoryType, claim) => ({
    type: "memory_candidate",
    title: `Smoke ${memoryType}`,
    claim,
    scope: {
      kind: "current_note",
      paths: [sourceFile.path],
      label: sourceFile.basename || sourceFile.path,
    },
    sourceRefs: [{
      path: sourceFile.path,
      excerptHash: `pagelet-smoke-${Date.now()}`,
      whyShown: ["Pagelet smoke runtime probe"],
      evidenceStrength: "strong",
    }],
    originSurface: "pagelet",
    priority: "normal",
    whyShown: ["Pagelet smoke runtime probe"],
    dataBoundarySnapshotId: `pagelet-smoke-${Date.now()}`,
    admissionReason: "memory_confirmation_required",
    metadata: {
      memoryType,
      sensitivity: "low",
    },
  });

  const runD6MemorySmoke = async (plugin, sourceFile) => {
    if (!plugin || typeof plugin.createReviewQueueItem !== "function") {
      record("D6 Memory runtime probe available", "FAIL", "createReviewQueueItem is not callable");
      return;
    }
    let capability;
    try {
      capability = typeof plugin.getMemoryGovernanceSmokeCapability === "function"
        ? plugin.getMemoryGovernanceSmokeCapability()
        : null;
    } catch (error) {
      record(
        "D6 Memory runtime probe",
        "BLOCKED",
        `Memory governance safety probe failed; protected state was not mutated: ${String(error)}`,
      );
      return;
    }
    const validCapability = capability && typeof capability === "object"
      && capability.schemaVersion === 1
      && (capability.mode === "blocked" || capability.mode === "isolated_legacy_fixture")
      && typeof capability.reason === "string";
    if (!validCapability || capability.mode !== "isolated_legacy_fixture") {
      record(
        "D6 Memory runtime probe",
        "BLOCKED",
        "an explicit isolated legacy fixture capability is required; protected Memory state was not mutated",
      );
      return;
    }
    if (!sourceFile) {
      record("D6 Memory runtime probe has active source note", "FAIL", "missing source file");
      return;
    }

    const original = {
      reviewQueue: cloneJson(plugin.settings.reviewQueue || { enabled: true, items: [] }),
      memoryGovernance: cloneJson(plugin.settings.memoryGovernance || { records: [] }),
      confirmedMemoryCount: plugin.settings.confirmedMemoryCount || 0,
      memoryAutoAcceptPaused: plugin.settings.memoryAutoAcceptPaused === true,
    };
    const eligibleClaim = `Pagelet smoke auto memory ${Date.now()}`;
    const taskClaim = `Pagelet smoke task constraint ${Date.now()}`;

    try {
      plugin.settings.reviewQueue = {
        ...(plugin.settings.reviewQueue || {}),
        enabled: true,
        items: [],
      };
      plugin.settings.memoryGovernance = {
        ...(plugin.settings.memoryGovernance || {}),
        records: [],
      };
      plugin.settings.confirmedMemoryCount = 30;

      const eligible = await plugin.createReviewQueueItem(
        createMemoryCandidateInput(sourceFile, "preference", eligibleClaim),
      );
      const eligibleRecord = plugin.settings.memoryGovernance.records
        .find((record) => record.summary === eligibleClaim);
      assert(
        "D6 Level 2 auto-confirms eligible Memory candidates",
        eligible?.ok === true
          && eligible.value?.status === "applied"
          && eligibleRecord?.confirmationStrength === "auto"
          && plugin.settings.confirmedMemoryCount === 31,
        `result=${JSON.stringify(eligible)}; record=${JSON.stringify(eligibleRecord)}; count=${plugin.settings.confirmedMemoryCount}`,
      );

      const taskConstraint = await plugin.createReviewQueueItem(
        createMemoryCandidateInput(sourceFile, "task_constraint", taskClaim),
      );
      const taskRecord = plugin.settings.memoryGovernance.records
        .find((record) => record.summary === taskClaim);
      assert(
        "D6 Level 2 keeps task constraints manual",
        taskConstraint?.ok === true
          && taskConstraint.value?.status === "suggested"
          && !taskRecord
          && plugin.settings.confirmedMemoryCount === 31,
        `result=${JSON.stringify(taskConstraint)}; taskRecord=${JSON.stringify(taskRecord)}; count=${plugin.settings.confirmedMemoryCount}`,
      );
    } catch (error) {
      record("D6 Memory runtime probe", "FAIL", error?.stack || String(error));
    } finally {
      plugin.settings.reviewQueue = original.reviewQueue;
      plugin.settings.memoryGovernance = original.memoryGovernance;
      plugin.settings.confirmedMemoryCount = original.confirmedMemoryCount;
      plugin.settings.memoryAutoAcceptPaused = original.memoryAutoAcceptPaused;
      try {
        if (typeof plugin.saveSettings === "function") await plugin.saveSettings();
        record("D6 Memory runtime probe restored settings", "PASS");
      } catch (error) {
        record("D6 Memory runtime probe restored settings", "FAIL", error?.stack || String(error));
      }
    }
  };

  try {
    const plugin = app.plugins.plugins[PLUGIN_ID];
    assert("Personal Assistant plugin is loaded", Boolean(plugin));
    assert("Pagelet settings namespace exists", Boolean(plugin?.settings?.pagelet));
    assert("Pagelet is enabled", plugin?.settings?.pagelet?.enabled === true);
    assert("Pagelet background preparation setting is readable",
      typeof plugin?.settings?.pagelet?.backgroundDiscoveryEnabled === "boolean",
      `backgroundDiscoveryEnabled=${plugin?.settings?.pagelet?.backgroundDiscoveryEnabled}`);
    for (const key of ["preloadEnabled", "deepDiscoverEnabled"]) {
      assert(`Retired Pagelet setting absent: ${key}`, !Object.hasOwn(plugin?.settings?.pagelet || {}, key));
    }
    for (const key of ["memoryAutoCheckBeforeChat", "skillContextEnabled", "enabledSkillIds", "operationsAgentEnabled"]) {
      assert(`Retired setting absent: ${key}`, !Object.hasOwn(plugin?.settings || {}, key));
    }

    for (const id of COMMAND_IDS) {
      assert(`Command registered: ${id}`, Boolean(app.commands.commands[`${PLUGIN_ID}:${id}`]));
    }
    for (const id of RETIRED_COMMAND_IDS) {
      assert(`Retired command absent: ${id}`, !app.commands.commands[`${PLUGIN_ID}:${id}`]);
    }

    const activeView = app.workspace?.activeLeaf?.view;
    const sourceFile = (activeView?.getViewType() === "markdown" ? activeView.file : null)
      ?? app.vault.getMarkdownFiles().find((file) => !file.path.startsWith("."));
    assert("Markdown note available for Pagelet shell smoke", Boolean(sourceFile), sourceFile?.path || "");
    if (!sourceFile) return;
    await checkDetailCommand(sourceFile);

    const activeLeafType = app.workspace?.activeLeaf?.view?.getViewType?.() || "unknown";
    const petShouldMount = plugin?.settings?.pagelet?.petVisible === true && activeLeafType === "markdown";
    assert(
      "Pet mount state observed",
      !petShouldMount || Boolean(petRoot()),
      `petVisible=${plugin?.settings?.pagelet?.petVisible}; activeLeafType=${activeLeafType}; petDom=${petRoot() ? 1 : 0}`,
    );

    await runD6MemorySmoke(plugin, sourceFile);
  } catch (error) {
    record("Runner threw", "FAIL", error?.stack || String(error));
  } finally {
    result.finishedAt = new Date().toISOString();
    try {
      await app.vault.adapter.write("pagelet-smoke-runtime-result.json", JSON.stringify(result, null, 2));
    } catch (error) {
      console.warn("[pagelet-smoke] failed to write runtime result", error);
    }
    console.log("[pagelet-smoke:RESULT]", result);
  }
})();
