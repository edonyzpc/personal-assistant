import { createCoreToolCapabilities } from "../../ai-services/capability-adapter";
import { CapabilityRegistry } from "../../ai-services/capability-registry";
import type { AgentCapability } from "../../ai-services/capability-types";
import {
    createListRecentNotesTool,
    createReadNoteOutlineTool,
    createSearchMemoryTool,
    createSearchVaultMetadataTool,
    createSearchVaultSnippetsTool,
} from "../../ai-services/chat-tools";
import {
    createQueryNotesTool,
    VAULT_SNIPPET_RESULT_GUIDANCE,
} from "../../ai-services/chat-tool-factories";
import { BUILTIN_WEB_SEARCH_TOOL_NAME } from "../../ai-services/builtin-web-search-provider";
import {
    createPaAgentCapabilityToolExecutor,
    MemoryEvidenceRegistry,
} from "../../ai-services/pa-agent-host-tools";
import {
    PaAgentLoop,
    type PaAgentToolExecutor,
} from "../../ai-services/pa-agent-loop";
import { createAgentControlSnapshot } from "../../ai-services/pa-agent-control-policy";
import { PolicyEngine } from "../../ai-services/policy-engine";
import type { RetrievalDiagnosticEventInput } from "../../ai-services/retrieval-diagnostics";
import { createProviderRequestScope } from "../../ai-services/obsidian-fetch";
import {
    prepareVaultObservationProjection,
    type VaultObservationPhysicalBinding,
} from "../../ai-services/vault-observation-evidence";
import { resolveB125RetrievalOptimizationFlags } from "../../retrieval-optimization-platform-policy";
import type { AgentEvent, PaAgentMessage, SourceRecord } from "../../ai-services/chat-types";
import { cloneSourceRecord } from "../../ai-services/source-store";
import { completeInputLineage, sourceRecordsInputLineage, unionInputLineages, unknownInputLineage } from "../../ai-services/input-lineage";
import { clonePageletInputEvidence, type PageletInputEvidence } from "../../ai-services/pagelet-handoff";
import { parseVaultObservationEvidence, stableJson } from "../../ai-services/vault-observation-evidence";
import { isSafeSourceFreeToolObservation } from "../../ai-services/pa-agent-runtime";
import { captureRunNotesObservationLineage } from "../../ai-services/task-source-run";
import {
    capturePageletSourceSnapshot,
    hashPageletContent,
    sameSourceSnapshot,
    sourceSnapshotIdentity,
} from "./anchor-snapshot";
import {
    createAnchorBoundCurrentNoteTool,
    createAnchorBoundInspectNoteTool,
    createAnchorBoundReadNoteTool,
} from "./anchor-note-tool";
import { PageletLeadDrivenPolicy } from "./lead-driven-policy";
import { PageletDiscoveryTimingTracker } from "./pagelet-discovery-timing";
import {
    classifyPageletInsightSourceSupport,
    evaluatePageletAgentQuality,
    hasPageletContentEvidenceTool,
    pageletObservationBodyEvidencePaths,
    resolvePageletInsightSourcePaths,
    type PageletInsightSourceSupportFailure,
} from "./pagelet-agent-quality-gate";
import {
    PAGELET_STAGE_INSIGHT_TOOL_NAME,
    PageletRecoveryCoordinator,
} from "./pagelet-recovery-coordinator";
import {
    PAGELET_DEEP_DISCOVER_MAX_OBSERVATION_CHARS,
    PAGELET_DEEP_DISCOVER_MAX_TOOL_CALLS,
    PAGELET_DEEP_DISCOVER_MAX_TURNS,
    PAGELET_DEEP_DISCOVER_MAX_WALL_CLOCK_MS,
    isPageletNoInsightTerminal,
    type PageletAgentRunMetrics,
    type PageletAgentQualityGateResult,
    type PageletAgentInsightDraft,
    type PageletAgentQualityRejectReason,
    type PageletAgentRecoveryDiagnostics,
    type PageletAgentRunProgress,
    type PageletAgentRunResult,
    type PageletAgentRuntimeCompletion,
    type PageletAgentRuntime,
    type PageletAgentRuntimeDependencies,
    type PageletAgentRuntimeRunRequest,
    type PageletAgentSourceMaterial,
    type PageletAgentSourceSnapshot,
    type PageletAgentToolProvenance,
    type PageletAgentWebObservation,
    type PageletDiscoveryValidationPhase,
    type StagePageletInsightInput,
} from "./types";

export const PAGELET_AGENT_READ_ONLY_TOOL_ALLOWLIST: ReadonlySet<string> = new Set([
    "search_memory",
    "get_current_note_context",
    "search_vault_snippets",
    "inspect_obsidian_note",
    "read_note",
    "query_notes",
    "search_vault_metadata",
    "list_recent_notes",
    "read_note_outline",
    PAGELET_STAGE_INSIGHT_TOOL_NAME,
    BUILTIN_WEB_SEARCH_TOOL_NAME,
]);

const PAGELET_DEEP_DISCOVER_FINALIZATION_RESERVE_MS = 30_000;

const PAGELET_VAULT_EVIDENCE_TOOL_NAMES = new Set([
    "search_memory",
    "get_current_note_context",
    "search_vault_snippets",
    "inspect_obsidian_note",
    "read_note",
    "query_notes",
    "read_note_outline",
    "search_vault_metadata",
    "list_recent_notes",
]);

export function createPageletAgentRuntime(
    dependencies: PageletAgentRuntimeDependencies,
): PageletAgentRuntime {
    let latestTiming: PageletDiscoveryTimingTracker | undefined;
    const deliveries = new Map<string, PageletRunDeliveryState>();
    return {
        run: async (request) => {
            let timing: PageletDiscoveryTimingTracker | undefined;
            let runId: string | undefined;
            try {
                return await runPageletAgent(dependencies, request, (created, createdRunId, delivery) => {
                    timing = created;
                    latestTiming = created;
                    runId = createdRunId;
                    deliveries.set(createdRunId, delivery);
                });
            } finally {
                // The runtime, not agent_end, owns the seal: setup may fail before
                // the loop, and final delivery work outlives the loop's agent_end.
                timing?.finish();
                if (runId !== undefined) deliveries.delete(runId);
            }
        },
        getLastDiscoveryTiming: (runId) => (
            runId !== undefined && latestTiming?.getRunId() !== runId
                ? undefined
                : latestTiming?.snapshot()
        ),
        markDiscoveryDeliveryAccepted: (runId, insightCount) => {
            const accepted = latestTiming?.markAcceptedDelivery(runId, insightCount) ?? false;
            const delivery = deliveries.get(runId);
            if (delivery && insightCount > 0) delivery.accepted = true;
            return accepted;
        },
    };
}

interface PageletRunDeliveryState {
    accepted: boolean;
}

/**
 * Project real loop events into content-free product progress. Tool names,
 * arguments and observations stay out; only a coarse stage and the count of
 * successful tool executions cross this boundary.
 */
export function createPageletRunProgressReporter(
    onProgress?: (progress: PageletAgentRunProgress) => void,
): (event: AgentEvent) => void {
    let completedSteps = 0;
    return (event) => {
        if (!onProgress) return;
        const emit = (stage: PageletAgentRunProgress["stage"]): void => {
            try {
                onProgress({ stage, completedSteps });
            } catch {
                // Progress is a read-only observer and must not affect discovery.
            }
        };
        if (event.type === "tool_execution_start") {
            emit(PAGELET_VAULT_EVIDENCE_TOOL_NAMES.has(event.toolName) ? "reading-notes" : "organizing");
            return;
        }
        if (event.type === "tool_execution_end") {
            if (event.outcome === "success" || event.outcome === "reused_result") {
                completedSteps += 1;
            }
            emit("organizing");
            return;
        }
        if (event.type === "turn_start" || event.type === "turn_end") {
            emit("organizing");
        }
    };
}

function bindVaultObservationProjection(
    transcript: readonly PaAgentMessage[],
    dependencies: PageletAgentRuntimeDependencies,
    projectionDiagnostic: { changed: boolean },
    timing?: PageletDiscoveryTimingTracker,
): VaultObservationPhysicalBinding {
    // Native compaction may add metadata in a different object-key order. Keep
    // the synchronous bind-time snapshot, but compare it order-independently.
    const fixedTranscriptJson = stableJson(transcript);
    let current: VaultObservationPhysicalBinding | undefined;
    return {
        prepare: async signal => {
            projectionDiagnostic.changed = false;
            const projection = await measurePageletValidationPhase(timing, "bindingProjection", () => (
                preparePageletVaultProjection(transcript, dependencies, signal ?? undefined, timing, {
                    assertFixedTranscript: projected => {
                        if (stableJson(projected) !== fixedTranscriptJson) {
                            projectionDiagnostic.changed = true;
                            throw new Error("Pagelet vault observation projection changed before dispatch");
                        }
                    },
                })
            ));
            // The projection's own revalidation is this physical request's fresh
            // check and already verified the retained results, fixed transcript and
            // epoch. A second `binding.prepare()` would only repeat the same reads.
            projection.binding.assertCurrent();
            current = projection.binding;
        },
        assertCurrent() {
            if (!current) throw new Error("Pagelet vault observation projection is not bound");
            current.assertCurrent();
        },
    };
}

function preparePageletVaultProjection(
    transcript: readonly PaAgentMessage[],
    dependencies: PageletAgentRuntimeDependencies,
    signal?: AbortSignal,
    timing?: PageletDiscoveryTimingTracker,
    projection: { assertFixedTranscript?: (transcript: readonly PaAgentMessage[]) => void } = {},
) {
    return prepareVaultObservationProjection({
        transcript,
        history: [],
        assertFixedTranscript: projection.assertFixedTranscript,
        revalidate: (evidence, options) => {
            timing?.noteObservationRevalidation();
            const revalidate = dependencies.host.revalidateVaultObservation?.bind(dependencies.host);
            if (!revalidate) throw new Error("Vault observation revalidation is unavailable.");
            return revalidate(evidence, {
                ...options,
                isPathAllowed: options?.isPathAllowed ?? dependencies.isPathAllowed,
            });
        },
        getEpoch: dependencies.host.getMemoryEvidenceEpoch?.bind(dependencies.host),
        isPathAllowed: dependencies.isPathAllowed,
        signal,
    });
}

async function measurePageletValidationPhase<T>(
    timing: PageletDiscoveryTimingTracker | undefined,
    phase: PageletDiscoveryValidationPhase,
    operation: () => Promise<T>,
): Promise<T> {
    return timing ? timing.measureValidationPhase(phase, operation) : operation();
}

function recordPromptBodyEvidence(
    transcript: readonly PaAgentMessage[],
    promptSourceTools: Map<string, Set<string>>,
): void {
    promptSourceTools.clear();
    for (const message of transcript) {
        if (
            message.role !== "toolResult"
            || message.isError
            || !message.content.includeInNextPrompt
            || !message.content.promptText
        ) continue;
        const paths = pageletObservationBodyEvidencePaths(
            message.toolName,
            message.content.promptText,
            message.content.sourceRecords ?? [],
        );
        for (const path of paths) addSourceTool(promptSourceTools, path, message.toolName);
    }
}

function capturePageletInputEvidence(
    previous: PageletInputEvidence,
    transcript: readonly PaAgentMessage[],
    snapshots: ReadonlyMap<string, PageletAgentSourceSnapshot>,
    runId: string,
    sourceEpoch: string | undefined,
): PageletInputEvidence {
    const records = new Map(previous.sourceRecords.map(record => [JSON.stringify(record), record]));
    const observations = new Map(previous.vaultObservations.map(observation => [observation.observationId, observation]));
    const sources = new Map(previous.sourceSnapshots.map(source => [source.path, source]));
    const lineages = [previous.lineage];
    for (const message of transcript) {
        if (message.role !== "toolResult" || message.isError || !message.content.includeInNextPrompt
            || !message.content.promptText || message.toolName === PAGELET_STAGE_INSIGHT_TOOL_NAME) continue;
        const actualRecords = (message.content.sourceRecords ?? []).filter(record => record.metadata?.sourceDependency === true
            || !record.redacted && !record.statusOnly);
        for (const record of actualRecords) {
            records.set(JSON.stringify(record), record);
            if (record.path) {
                const snapshot = snapshots.get(record.path);
                if (snapshot) sources.set(snapshot.path, snapshot);
            }
        }
        if (actualRecords.length) lineages.push(sourceRecordsInputLineage(actualRecords));
        const contract = message.content.metadata?.vaultObservationContractVersion === 1;
        if (contract) {
            const parsed = parseVaultObservationEvidence(message.content.metadata?.vaultObservationEvidence);
            if (!parsed.ok) { lineages.push(unknownInputLineage()); continue; }
            observations.set(parsed.evidence.observationId, parsed.evidence);
            if (!actualRecords.length && "aggregate" in parsed.evidence) {
                lineages.push(sourceEpoch ? completeInputLineage([{ kind: "run-notes-observation",
                    runId, owner: "vault", sourceEpoch, observationId: parsed.evidence.observationId }]) : unknownInputLineage());
            }
        } else if (!actualRecords.length && message.toolName !== "search_memory") {
            // A successful unsourced payload cannot become complete ancestry
            // merely because the final Markdown omits its path or URL.
            lineages.push(isSafeSourceFreeToolObservation(message)
                ? message.inputLineage ?? unknownInputLineage() : unknownInputLineage());
        }
    }
    return clonePageletInputEvidence({ lineage: unionInputLineages(...lineages),
        sourceRecords: [...records.values()], sourceSnapshots: [...sources.values()],
        vaultObservations: [...observations.values()] });
}

function memorySourcePathsFromObservation(promptText: string): string[] {
    try {
        const envelope = JSON.parse(promptText) as {
            status?: unknown;
            observation?: { sources?: ReadonlyArray<{ path?: unknown }> };
        };
        if (envelope.status !== "ok" || !Array.isArray(envelope.observation?.sources)) return [];
        return envelope.observation.sources
            .map(source => source.path)
            .filter((path): path is string => typeof path === "string" && path.length > 0);
    } catch {
        return [];
    }
}

async function runPageletAgent(
    dependencies: PageletAgentRuntimeDependencies,
    request: PageletAgentRuntimeRunRequest,
    onRunCreated?: (
        timing: PageletDiscoveryTimingTracker,
        runId: string,
        delivery: PageletRunDeliveryState,
    ) => void,
): Promise<PageletAgentRunResult> {
    const now = dependencies.now ?? Date.now;
    const startedAt = now();
    const runId = request.runId ?? dependencies.createRunId?.() ?? createRunId();
    const timing = new PageletDiscoveryTimingTracker({
        runId,
        now,
        allowedToolNames: PAGELET_AGENT_READ_ONLY_TOOL_ALLOWLIST,
        stageToolName: PAGELET_STAGE_INSIGHT_TOOL_NAME,
        responseDelivery: dependencies.providerResponseDelivery ?? "incremental",
    });
    const delivery: PageletRunDeliveryState = { accepted: false };
    onRunCreated?.(timing, runId, delivery);
    const providerRequestScope = createProviderRequestScope();
    const memoryPreparationOwnerSignal = request.signal;
    const recoveryEnabled = isPageletRetrievalFlagEnabled(dependencies, "relaxedRecovery");
    const unboundRetrievalRecorder = dependencies.host.createRetrievalDiagnosticRecorder
        ? dependencies.host.createRetrievalDiagnosticRecorder("pagelet")
        : dependencies.host.recordRetrievalDiagnostic
            ? (event: RetrievalDiagnosticEventInput) => (
                dependencies.host.recordRetrievalDiagnostic!("pagelet", event)
            )
            : undefined;
    const retrievalRecorder = unboundRetrievalRecorder
        ? (event: RetrievalDiagnosticEventInput) => unboundRetrievalRecorder({
            ...event,
            runId,
            ...(event.phase === "finalization_reserve"
                ? {
                    metrics: {
                        ...event.metrics,
                        configuredReserveMs: PAGELET_DEEP_DISCOVER_FINALIZATION_RESERVE_MS,
                    },
                }
                : {}),
        })
        : undefined;
    let finalizationOutcome: "completed" | "aborted" | "deadline" | "failed" = "failed";
    let finalizationBoundaryEntered = false;
    let finalizationBoundaryTerminal = false;
    let finalLoopStatus: string | undefined;
    const retrievalPolicyEpoch = getPageletRetrievalPolicyEpoch(dependencies);
    const sourceSnapshots = new Map<string, PageletAgentSourceSnapshot>();
    const sourceMaterials = new Map<string, PageletAgentSourceMaterial>();
    const sourceTools = new Map<string, Set<string>>();
    const promptSourceTools = new Map<string, Set<string>>();
    const stagedSourceTools = new Map<string, Set<string>>();
    const toolProvenance: PageletAgentToolProvenance[] = [];
    const webObservations: PageletAgentWebObservation[] = [];
    const progress = createPageletRunProgressReporter(request.onProgress);
    let modelTurns = 0;
    let toolCalls = 0;
    const vaultObservationProjectionDiagnostic = { changed: false };
    let inputEvidence = clonePageletInputEvidence({
        lineage: completeInputLineage([{ kind: "vault", path: request.anchor.path, via: "pagelet" }]),
        sourceRecords: [], sourceSnapshots: [sourceSnapshotIdentity(request.anchor)], vaultObservations: [],
    });
    const recovery = new PageletRecoveryCoordinator({
        enabled: recoveryEnabled,
        anchorPath: request.anchor.path,
        policyEpoch: retrievalPolicyEpoch,
        isEnabled: () => isPageletRetrievalFlagEnabled(dependencies, "relaxedRecovery"),
        getPolicyEpoch: () => getPageletRetrievalPolicyEpoch(dependencies),
        ...(dependencies.host.onSettingsChanged
            ? {
                onPolicyChanged: (listener: () => void | Promise<void>) => (
                    dependencies.host.onSettingsChanged!(listener)
                ),
            }
            : {}),
        startedAt,
        runEpoch: runId,
        maxWallClockMs: PAGELET_DEEP_DISCOVER_MAX_WALL_CLOCK_MS,
        finalizationReserveMs: PAGELET_DEEP_DISCOVER_FINALIZATION_RESERVE_MS,
        recordDiagnostic: retrievalRecorder,
        now,
        executeStandard: (input, context, control) => dependencies.executeMemorySearch(
            input,
            context,
            { ...control, providerRequestScope, memoryPreparationOwnerSignal },
        ),
        executeRelaxed: dependencies.executeRelaxedMemorySearch
            ? (seed, context, goal, control) => dependencies.executeRelaxedMemorySearch!(
                seed,
                context,
                goal,
                { ...control, providerRequestScope, memoryPreparationOwnerSignal },
            )
            : undefined,
        revalidate: dependencies.revalidateMemorySearch,
        beginStageValidation: request.beginStageValidation,
        prevalidateStaged: (input) => prevalidateStagedPageletInsightBinding({
            dependencies,
            request,
            input,
            sourceSnapshots,
            sourceTools: promptSourceTools,
        }),
        validateStaged: async (input, signal, _control) => {
            const authoringEvidence = clonePageletInputEvidence(inputEvidence);
            const validation = await validateStagedPageletInsight({
                dependencies,
                request,
                input,
                sourceSnapshots,
                sourceTools: promptSourceTools,
                toolProvenance,
                signal,
            });
            if (validation.accepted && !signal.aborted) {
                for (const path of validation.verifiedSourceIds ?? []) {
                    for (const tool of promptSourceTools.get(path) ?? []) addSourceTool(stagedSourceTools, path, tool);
                }
            }
            if (!validation.accepted) return validation;
            const observations = webObservations.slice();
            return {
                ...validation,
                inputEvidence: authoringEvidence,
                onStaged: (draft: PageletAgentInsightDraft, toolSignal?: AbortSignal) => request.onStage?.({
                    ...draft,
                    toolSignal,
                    quality: validation.quality,
                    webObservations: observations,
                    metrics: { modelTurns, toolCalls, wallTimeMs: Math.max(0, now() - startedAt) },
                }),
            };
        },
    });
    const registry = createPageletRegistry(dependencies, request, recovery);
    const allowedToolNames = availableAllowedToolNames(registry);
    const schemaResult = registry.exportProviderSchemasSafe({ allowedToolNames });
    if (!schemaResult.ok) {
        throw new Error("Pagelet read-only tool schema export failed.");
    }
    const leadDrivenPolicy = new PageletLeadDrivenPolicy({
        validateTerminalSourceSupport: (body) => validateTerminalSourceSupport({
            body,
            request,
            sourceSnapshots,
            sourceMaterials,
            sourceTools: promptSourceTools,
        }),
    });
    const model = dependencies.createModel({
        registry,
        allowedToolNames,
        schemas: schemaResult.schemas,
        toolDefinitions: registry.listDefinitions({ allowedToolNames }),
        anchor: request.anchor,
        triggerReason: request.triggerReason,
        signal: request.signal,
        providerRequestScope,
        bindVaultObservationProjection: transcript => bindVaultObservationProjection(
            transcript,
            dependencies,
            vaultObservationProjectionDiagnostic,
            timing,
        ),
        recordPromptProjection: (transcript) => {
            recordPromptBodyEvidence(transcript, promptSourceTools);
            inputEvidence = capturePageletInputEvidence(inputEvidence, transcript, sourceSnapshots,
                runId, dependencies.host.getMemoryEvidenceEpoch?.());
        },
    });

    const memoryEvidenceRegistry = new MemoryEvidenceRegistry(async (result, signal) => {
        if (!dependencies.revalidateMemorySearch) {
            throw new Error("Pagelet Memory evidence revalidation is unavailable.");
        }
        return dependencies.revalidateMemorySearch(result, signal);
    });
    const baseExecutor = createPaAgentCapabilityToolExecutor({
        registry,
        host: dependencies.host,
        allowedToolNames,
        memoryEvidenceRegistry,
        providerRequestScope,
    });
    const toolExecutor = createProvenanceCapturingExecutor({
        baseExecutor,
        recovery,
        bindMemoryEpisodes: recoveryEnabled,
        dependencies,
        request,
        sourceSnapshots,
        sourceMaterials,
        sourceTools,
        toolProvenance,
        webObservations,
        runId,
    });
    const loop = new PaAgentLoop({
        runId,
        userInput: buildPageletUserInput(request),
        model,
        prepareModelInput: async (input) => {
            const failClosedOnAbort = () => memoryEvidenceRegistry.failClosed();
            input.signal?.addEventListener("abort", failClosedOnAbort, { once: true });
            if (input.signal?.aborted) failClosedOnAbort();
            try {
                const memoryCurrent = await memoryEvidenceRegistry.prepareTranscript(
                    input.transcript,
                    input.signal,
                );
                const vaultProjection = await measurePageletValidationPhase(timing, "promptProjection", () => (
                    preparePageletVaultProjection(memoryCurrent, dependencies, input.signal, timing)
                ));
                const runtimeInstruction = delivery.accepted
                    ? `${input.runtimeInstruction ?? ""} A finding was already accepted this run.`.trim()
                    : input.runtimeInstruction;
                return {
                    ...input,
                    transcript: vaultProjection.transcript,
                    ...(runtimeInstruction !== undefined ? { runtimeInstruction } : {}),
                };
            } finally {
                input.signal?.removeEventListener("abort", failClosedOnAbort);
            }
        },
        toolExecutor,
        hostPolicy: leadDrivenPolicy,
        onEvent: (event) => {
            if (event.type === "turn_start") modelTurns += 1;
            if (event.type === "tool_execution_start") toolCalls += 1;
            timing.onEvent(event);
            progress(event);
        },
        signal: request.signal,
        now,
        maxTurns: PAGELET_DEEP_DISCOVER_MAX_TURNS,
        maxToolCalls: PAGELET_DEEP_DISCOVER_MAX_TOOL_CALLS,
        maxWallClockMs: PAGELET_DEEP_DISCOVER_MAX_WALL_CLOCK_MS,
        finalizationReserveMs: PAGELET_DEEP_DISCOVER_FINALIZATION_RESERVE_MS,
        providerResponseDelivery: dependencies.providerResponseDelivery,
        ...(retrievalRecorder
            ? {
                onFinalizationReserve: (event: {
                    stage: "entered" | "completed" | "aborted" | "failed" | "exhausted" | "overrun";
                    remainingMs: number;
                }) => {
                    if (event.stage === "entered") finalizationBoundaryEntered = true;
                    else finalizationBoundaryTerminal = true;
                    retrievalRecorder({
                        phase: "finalization_reserve",
                        outcome: event.stage === "entered"
                            ? "started"
                            : event.stage === "exhausted" || event.stage === "overrun" ? "deadline" : event.stage,
                        reason: event.stage === "overrun"
                            ? "reserve_overrun"
                            : event.stage === "exhausted"
                                ? "reserve_exhausted"
                            : event.stage === "aborted"
                                ? "reserve_aborted"
                                : event.stage === "failed" ? "reserve_failed" : undefined,
                        metrics: {
                            remainingMs: event.remainingMs,
                            configuredReserveMs: PAGELET_DEEP_DISCOVER_FINALIZATION_RESERVE_MS,
                        },
                    });
                },
            }
            : {}),
        maxObservationChars: PAGELET_DEEP_DISCOVER_MAX_OBSERVATION_CHARS,
        toolExecutionMode: "hybrid",
        initialRuntimeInstruction: buildInitialRuntimeInstruction(request),
        initialControlSnapshot: createAgentControlSnapshot({
            exposureMode: "source-scoped",
            sourceScope: "notes",
            allowedToolNames,
        }),
        ...(dependencies.turnLeaseProvider
            ? { turnLeaseProvider: dependencies.turnLeaseProvider }
            : {}),
    });
    try {
        const loopResult = await loop.run();
        let memoryDeliveryGated = false;
        if (!request.signal?.aborted) {
            try {
                loopResult.transcript = await memoryEvidenceRegistry.prepareTranscript(
                    loopResult.transcript,
                    request.signal,
                );
                memoryDeliveryGated = true;
            } catch {
                loopResult.status = request.signal?.aborted ? "aborted" : "error";
                loopResult.endPayload = {
                    ...loopResult.endPayload,
                    reason: "pagelet_evidence_revalidation_failed",
                };
            }
        }
        reconcilePageletMemoryEvidence(
            loopResult.transcript,
            toolProvenance,
            sourceSnapshots,
            sourceTools,
            memoryDeliveryGated,
        );
        const aborted = loopResult.status === "aborted" || request.signal?.aborted === true;
        if (aborted) {
            leadDrivenPolicy.discardPendingOutput();
            recovery.discardOutput();
        }
        const terminalResolution = aborted || loopResult.status !== "completed"
            ? { finalText: "", protocolFailure: null }
            : leadDrivenPolicy.resolveRunTerminal();
        loopResult.committedFinalText = terminalResolution.finalText;
        if (terminalResolution.protocolFailure) {
            loopResult.status = loopResult.status === "aborted" || loopResult.status === "error"
                ? loopResult.status
                : "incomplete";
            loopResult.endPayload = createPageletProtocolFailureEndPayload(
                loopResult.endPayload,
                terminalResolution.protocolFailure,
            );
        }
        const finalText = terminalResolution.finalText;
        finalizationOutcome = terminalResolution.protocolFailure
            ? "failed"
            : loopResult.status === "aborted"
            ? "aborted"
            : now() >= startedAt + PAGELET_DEEP_DISCOVER_MAX_WALL_CLOCK_MS
                ? "deadline"
                : loopResult.status === "error" ? "failed" : "completed";
        const recoverySnapshot = recovery.snapshot(finalText);
        const metrics = summarizeMetrics(loopResult, Math.max(0, now() - startedAt));
        const resultSourceTools = new Map([...promptSourceTools.entries()].map(([path, tools]) => [
            path,
            new Set(tools) as ReadonlySet<string>,
        ]));
        // Completed staged text keeps the evidence that actually reached its
        // authoring turn, even if a later prompt compacts that observation.
        for (const draft of recoverySnapshot.drafts) {
            if (draft.origin !== "staged") continue;
            for (const path of draft.declaredSourceIds) {
                const merged = new Set(resultSourceTools.get(path) ?? []);
                for (const tool of stagedSourceTools.get(path) ?? []) merged.add(tool);
                resultSourceTools.set(path, merged);
            }
        }
        for (const [path, tools] of sourceTools) {
            if (!tools.has("search_memory")) continue;
            const merged = new Set(resultSourceTools.get(path) ?? []);
            merged.add("search_memory");
            resultSourceTools.set(path, merged);
        }
        const insightDrafts = recoverySnapshot.drafts.map(draft => draft.origin === "terminal"
            ? { ...draft, inputEvidence: clonePageletInputEvidence(inputEvidence) } : draft);
        const runtimeCompletion = summarizeRuntimeCompletion({
            loopResult,
            finalText,
            insightDraftCount: insightDrafts.length,
            sourcePaths: [...sourceSnapshots.keys()],
            anchorPath: request.anchor.path,
            emptyFinalAnswerRetryCount: leadDrivenPolicy.getEmptyFinalAnswerRetryCount(),
            recoveryDiagnostics: recoverySnapshot.diagnostics,
            vaultObservationProjectionChanged: vaultObservationProjectionDiagnostic.changed,
        });

        finalLoopStatus = loopResult.status;
        return {
            loopResult,
            finalText,
            anchor: request.anchor,
            sourceSnapshots: [...sourceSnapshots.values()].sort(compareSources),
            sourceTools: resultSourceTools,
            toolProvenance,
            webObservations: dedupeWebObservations(webObservations),
            metrics,
            runtimeCompletion,
            insightDrafts,
            recovery: recoverySnapshot.diagnostics,
        };
    } finally {
        timing.finish(finalLoopStatus);
        try {
            const hardAt = startedAt + PAGELET_DEEP_DISCOVER_MAX_WALL_CLOCK_MS;
            const observedFinalizationOutcome = request.signal?.aborted
                ? "aborted"
                : now() >= hardAt ? "deadline" : finalizationOutcome;
            if (!finalizationBoundaryTerminal) {
                retrievalRecorder?.({
                    phase: "finalization_reserve",
                    outcome: finalizationBoundaryEntered ? observedFinalizationOutcome : "skipped",
                    reason: !finalizationBoundaryEntered
                        ? "reserve_not_entered"
                        : observedFinalizationOutcome === "deadline"
                            ? "hard_deadline"
                            : observedFinalizationOutcome === "aborted"
                                ? "reserve_aborted"
                                : observedFinalizationOutcome === "failed" ? "reserve_failed" : undefined,
                    metrics: {
                        remainingMs: Math.max(0, hardAt - now()),
                        configuredReserveMs: PAGELET_DEEP_DISCOVER_FINALIZATION_RESERVE_MS,
                    },
                });
            }
        } catch {
            // Diagnostics are observational only.
        }
        memoryEvidenceRegistry.clear();
        recovery.clear();
    }
}

function validateTerminalSourceSupport(options: {
    body: string;
    request: PageletAgentRuntimeRunRequest;
    sourceSnapshots: ReadonlyMap<string, PageletAgentSourceSnapshot>;
    sourceMaterials: ReadonlyMap<string, PageletAgentSourceMaterial>;
    sourceTools: ReadonlyMap<string, ReadonlySet<string>>;
}): PageletInsightSourceSupportFailure | "ungrounded-path" | "missing-anchor" | null {
    if (!hasPageletContentEvidenceTool(options.sourceTools, options.request.anchor.path)) {
        return "missing-content-tool";
    }
    const resolved = resolvePageletInsightSourcePaths(
        options.body,
        [...options.sourceSnapshots.keys()],
    );
    if (resolved.hasUngroundedPath) return "ungrounded-path";
    const citedPaths = new Set(resolved.paths);
    if (
        !citedPaths.has(options.request.anchor.path)
    ) return "missing-anchor";
    return classifyPageletInsightSourceSupport({
        body: options.body,
        anchorPath: options.request.anchor.path,
        citedPaths,
        successfulSources: options.sourceSnapshots,
        sourceMaterials: options.sourceMaterials,
        sourceTools: options.sourceTools,
    });
}

function prevalidateStagedPageletInsightBinding(options: {
    dependencies: PageletAgentRuntimeDependencies;
    request: PageletAgentRuntimeRunRequest;
    input: StagePageletInsightInput;
    sourceSnapshots: ReadonlyMap<string, PageletAgentSourceSnapshot>;
    sourceTools: ReadonlyMap<string, ReadonlySet<string>>;
}): void {
    const resolved = resolvePageletInsightSourcePaths(
        options.input.insightMarkdown,
        [...options.sourceSnapshots.keys()],
    );
    const declared = new Set(options.input.sourceIds);
    if (
        resolved.hasUngroundedPath
        || !declared.has(options.request.anchor.path)
        || resolved.paths.length !== declared.size
        || resolved.paths.some((path) => !declared.has(path))
        || [...declared].some((path) => !isAllowed(options.dependencies.isPathAllowed, path))
    ) {
        throw new Error(
            "sourceIds must exactly equal the allowed successful paths cited by insightMarkdown, including the frozen anchor.",
        );
    }

}

async function validateStagedPageletInsight(options: {
    dependencies: PageletAgentRuntimeDependencies;
    request: PageletAgentRuntimeRunRequest;
    input: StagePageletInsightInput;
    sourceSnapshots: Map<string, PageletAgentSourceSnapshot>;
    sourceTools: Map<string, Set<string>>;
    toolProvenance: PageletAgentToolProvenance[];
    signal?: AbortSignal;
}): Promise<{
    accepted: false;
    rejection: "first";
    subreason?: PageletAgentQualityRejectReason | "aborted";
} | {
    accepted: true;
    verifiedSourceIds: readonly string[];
    quality: Extract<PageletAgentQualityGateResult, { accepted: true }>;
}> {
    if (options.signal?.aborted) {
        return { accepted: false, rejection: "first", subreason: "aborted" };
    }
    const declared = new Set(options.input.sourceIds);
    if (
        !declared.has(options.request.anchor.path)
        || [...declared].some((path) => !isAllowed(options.dependencies.isPathAllowed, path))
    ) return {
        accepted: false,
        rejection: "first",
        subreason: "insufficient-vault-sources",
    };

    const resolved = resolvePageletInsightSourcePaths(
        options.input.insightMarkdown,
        [...options.sourceSnapshots.keys()],
    );
    if (resolved.hasUngroundedPath) {
        return { accepted: false, rejection: "first", subreason: "ungrounded-path" };
    }
    const stagedSourceSnapshots: PageletAgentSourceSnapshot[] = [];
    const sourceMaterials = new Map<string, PageletAgentSourceMaterial>();
    for (const path of resolved.paths) {
        const snapshot = options.sourceSnapshots.get(path);
        if (!snapshot) {
            return { accepted: false, rejection: "first", subreason: "stale-source" };
        }
        stagedSourceSnapshots.push(snapshot);
        if (options.signal?.aborted) {
            return { accepted: false, rejection: "first", subreason: "aborted" };
        }
        if (snapshot.path === options.request.anchor.path) {
            sourceMaterials.set(snapshot.path, { ...options.request.anchor });
            continue;
        }
        const material = await options.dependencies.captureSourceMaterial(
            snapshot.path,
            options.signal,
        );
        if (!material || !sameSourceSnapshot(snapshot, material)) {
            return { accepted: false, rejection: "first", subreason: "stale-source" };
        }
        sourceMaterials.set(snapshot.path, material);
    }

    const quality = await evaluatePageletAgentQuality({
        run: {
            finalText: options.input.insightMarkdown,
            anchor: options.request.anchor,
            sourceSnapshots: stagedSourceSnapshots,
            sourceTools: options.sourceTools,
            toolProvenance: options.toolProvenance,
        },
        body: options.input.insightMarkdown,
        sourceMaterials,
        readCurrentSourceSnapshot: async (path, signal) => {
            const material = await options.dependencies.captureSourceMaterial(path, signal);
            return material ? sourceSnapshotIdentity(material) : null;
        },
        isPathAllowed: options.dependencies.isPathAllowed,
        signal: options.signal,
    });
    if (!quality.accepted) {
        return {
            accepted: false,
            rejection: "first",
            subreason: quality.reason,
        };
    }
    const verified = quality.sources.map((source) => source.path);
    if (
        verified.length !== declared.size
        || verified.some((path) => !declared.has(path))
    ) return {
        accepted: false,
        rejection: "first",
        subreason: "insufficient-vault-sources",
    };
    return {
        accepted: true,
        verifiedSourceIds: verified,
        quality,
    };
}

function reconcilePageletMemoryEvidence(
    transcript: readonly PaAgentMessage[],
    toolProvenance: PageletAgentToolProvenance[],
    sourceSnapshots: Map<string, PageletAgentSourceSnapshot>,
    sourceTools: Map<string, Set<string>>,
    deliveryGated: boolean,
): void {
    const memoryMessages = deliveryGated
        ? transcript.filter((message): message is Extract<PaAgentMessage, { role: "toolResult" }> => (
            message.role === "toolResult" && message.toolName === "search_memory"
        ))
        : [];
    const finalMemoryPaths = new Set(memoryMessages.flatMap((message) => (
        message.content.sourceRecords ?? []
    ).flatMap((record) => record.path ? [record.path] : [])));
    let memoryIndex = 0;
    for (const provenance of toolProvenance) {
        if (provenance.toolName !== "search_memory") continue;
        const message = memoryMessages[memoryIndex++];
        if (!message) {
            provenance.sourceRecords = [];
            provenance.promptText = "Memory evidence is currently unavailable.";
            provenance.isError = true;
            continue;
        }
        provenance.sourceRecords = cloneSourceRecords(message.content.sourceRecords ?? []);
        provenance.promptText = message.content.promptText;
        provenance.isError = message.isError;
    }
    for (const [path, tools] of sourceTools) {
        if (tools.has("search_memory") && !finalMemoryPaths.has(path)) {
            tools.delete("search_memory");
        }
        if (tools.size === 0) {
            sourceTools.delete(path);
            sourceSnapshots.delete(path);
        }
    }
}

function createPageletRegistry(
    dependencies: PageletAgentRuntimeDependencies,
    request: PageletAgentRuntimeRunRequest,
    recovery: PageletRecoveryCoordinator,
): CapabilityRegistry {
    const registry = new CapabilityRegistry({
        policyEngine: new PolicyEngine({
            platform: dependencies.runtimePlatform ?? "desktop",
            runKind: "review",
            allowWrite: false,
        }),
    });
    const pathFilter = { isPathAllowed: dependencies.isPathAllowed };
    registry.registerMany(createCoreToolCapabilities([
        createSearchMemoryTool((input, context) => recovery.executeMemorySearch(
            input,
            context,
        )),
        createAnchorBoundCurrentNoteTool(request.anchor),
        createSearchVaultMetadataTool(pathFilter),
        createListRecentNotesTool(pathFilter),
        createReadNoteOutlineTool(pathFilter),
        createQueryNotesTool(pathFilter),
        createAnchorBoundInspectNoteTool(request.anchor, dependencies.isPathAllowed),
        createAnchorBoundReadNoteTool(request.anchor, dependencies.isPathAllowed),
        { ...createSearchVaultSnippetsTool(pathFilter), plannerGuidance: [VAULT_SNIPPET_RESULT_GUIDANCE] },
    ], { providerId: "pagelet-deep-discover-core" }));
    registry.register(recovery.getStageCapability());

    for (const capability of dependencies.webCapabilities ?? []) {
        if (isAllowedWebCapability(capability)) {
            registry.register(capability);
        }
    }
    return registry;
}

function createProvenanceCapturingExecutor(options: {
    baseExecutor: PaAgentToolExecutor;
    recovery: PageletRecoveryCoordinator;
    bindMemoryEpisodes: boolean;
    dependencies: PageletAgentRuntimeDependencies;
    request: PageletAgentRuntimeRunRequest;
    sourceSnapshots: Map<string, PageletAgentSourceSnapshot>;
    sourceMaterials: Map<string, PageletAgentSourceMaterial>;
    sourceTools: Map<string, Set<string>>;
    toolProvenance: PageletAgentToolProvenance[];
    webObservations: PageletAgentWebObservation[];
    runId: string;
}): PaAgentToolExecutor {
    return {
        getCanonicalToolCallKey: (toolCall, context) => (
            options.baseExecutor.getCanonicalToolCallKey?.(toolCall, context)
        ),
        getExecutionMode: (toolName) => options.bindMemoryEpisodes && toolName === "search_memory"
            ? "sequential"
            : options.baseExecutor.getExecutionMode?.(toolName),
        execute: async (input) => {
            const sourceEpoch = input.toolCall.name === "search_vault_metadata"
                ? options.dependencies.host.getMemoryEvidenceEpoch?.() : undefined;
            const executeBase = () => options.baseExecutor.execute(input);
            const result = options.bindMemoryEpisodes && input.toolCall.name === "search_memory"
                ? await options.recovery.withMemorySearchToolCall(input.toolCall.id, executeBase)
                : await executeBase();
            if (input.toolCall.name === "search_vault_metadata" && isSafeSourceFreeToolObservation({
                role: "toolResult", id: input.toolCall.id, toolCallId: input.toolCall.id,
                toolName: input.toolCall.name, timestamp: 0, isError: result.outcome !== "success",
                content: { promptText: result.promptText, includeInNextPrompt: result.includeInNextPrompt ?? true,
                    sourceRecords: result.sourceRecords, resultFact: result.resultFact, metadata: result.metadata },
            })) result.inputLineage = captureRunNotesObservationLineage({ runId: options.runId, owner: "vault",
                sourceEpoch, currentSourceEpoch: options.dependencies.host.getMemoryEvidenceEpoch?.() });
            const sourceRecords = cloneSourceRecords(result.sourceRecords ?? []);
            if (input.toolCall.name === "search_memory") {
                for (const path of memorySourcePathsFromObservation(result.promptText)) {
                    if (!sourceRecords.some(record => record.path === path)) {
                        sourceRecords.push({
                            kind: "memory-reference",
                            dedupKey: path,
                            sourceBoundary: "memory",
                            path,
                            citationEligible: true,
                        });
                    }
                }
            }
            const visibleSourceRecords = sourceRecords.filter(record => (
                record.path
                && !record.redacted
                && !record.statusOnly
                && (record.kind === "context-used"
                    || record.kind === "memory-reference")
            ));
            const bodyEvidencePaths = result.outcome === "success"
                ? pageletObservationBodyEvidencePaths(input.toolCall.name, result.promptText, visibleSourceRecords)
                : [];
            if (result.outcome !== "success") {
                options.toolProvenance.push({
                    toolName: input.toolCall.name,
                    sourceRecords,
                    isError: true,
                    promptText: result.promptText,
                    bodyEvidencePaths,
                });
                return result;
            }

            if (input.toolCall.name === BUILTIN_WEB_SEARCH_TOOL_NAME) {
                const observationHash = await hashPageletContent(result.promptText);
                for (const record of sourceRecords) {
                    if (record.url) {
                        options.webObservations.push({ url: record.url, observationHash });
                    }
                }
            }

            if (
                PAGELET_VAULT_EVIDENCE_TOOL_NAMES.has(input.toolCall.name)
                && input.toolCall.name !== "query_notes"
            ) {
                const capturedSources = await Promise.all(visibleSourceRecords.map(async (record) => {
                    const path = record.path;
                    if (!path) return { ok: true as const };
                    if (!isAllowed(options.dependencies.isPathAllowed, path)) {
                        return { ok: false as const };
                    }
                    if (
                        (
                            input.toolCall.name === "get_current_note_context"
                            || input.toolCall.name === "inspect_obsidian_note"
                            || input.toolCall.name === "read_note"
                        )
                        && path === options.request.anchor.path
                    ) {
                        return {
                            ok: true as const,
                            path,
                            snapshot: sourceSnapshotIdentity(options.request.anchor),
                            material: { ...options.request.anchor },
                        };
                    }
                    if (path !== options.request.anchor.path) {
                        let material;
                        try {
                            material = await options.dependencies.captureSourceMaterial(
                                path,
                                input.signal,
                            );
                        } catch (error) {
                            if (input.signal.aborted) throw error;
                            return { ok: false as const };
                        }
                        if (
                            !material
                            || material.path !== path
                            || !isAllowed(options.dependencies.isPathAllowed, material.path)
                        ) {
                            return { ok: false as const };
                        }
                        return {
                            ok: true as const,
                            path: material.path,
                            snapshot: sourceSnapshotIdentity(material),
                            material,
                        };
                    }
                    const snapshot = await capturePageletSourceSnapshot({
                        host: options.dependencies.host,
                        path,
                        isPathAllowed: options.dependencies.isPathAllowed,
                        signal: input.signal,
                    });
                    if (
                        snapshot
                        && path === options.request.anchor.path
                        && !sameSourceSnapshot(snapshot, sourceSnapshotIdentity(options.request.anchor))
                    ) {
                        return { ok: false as const };
                    }
                    return snapshot
                        ? {
                            ok: true as const,
                            path: snapshot.path,
                            snapshot: path === options.request.anchor.path
                                ? sourceSnapshotIdentity(options.request.anchor)
                                : snapshot,
                            material: path === options.request.anchor.path
                                ? { ...options.request.anchor }
                                : undefined,
                        }
                        : { ok: false as const };
                }));
                if (capturedSources.some((captured) => !captured.ok)) {
                    const discardedResult = {
                        outcome: "recoverable_error" as const,
                        promptText: "Tool observation was discarded because a vault source changed or left the permitted scope.",
                        previewText: "Discarded a stale read-only observation.",
                        sourceRecords: [],
                        contextUsed: [],
                        metadata: {
                            outcome: "recoverable_error",
                            reason: "source_snapshot_unavailable",
                            tool: input.toolCall.name,
                        },
                    };
                options.toolProvenance.push({
                    toolName: input.toolCall.name,
                    sourceRecords: [],
                    isError: true,
                    promptText: discardedResult.promptText,
                    bodyEvidencePaths: [],
                });
                    return discardedResult;
                }
                for (const captured of capturedSources) {
                    if (!captured.snapshot || !captured.path) continue;
                    const existing = options.sourceSnapshots.get(captured.path);
                    if (existing && !sameSourceSnapshot(existing, captured.snapshot)) {
                        const discardedResult = {
                            outcome: "recoverable_error" as const,
                            promptText: "Tool observation was discarded because a vault source changed during the run.",
                            previewText: "Discarded a stale read-only observation.",
                            sourceRecords: [],
                            contextUsed: [],
                            metadata: {
                                outcome: "recoverable_error",
                                reason: "source_snapshot_changed",
                                tool: input.toolCall.name,
                            },
                        };
                        options.toolProvenance.push({
                            toolName: input.toolCall.name,
                            sourceRecords: [],
                            isError: true,
                            promptText: discardedResult.promptText,
                            bodyEvidencePaths: [],
                        });
                        return discardedResult;
                    }
                    options.sourceSnapshots.set(captured.path, captured.snapshot);
                    if (captured.material) {
                        options.sourceMaterials.set(captured.path, captured.material);
                    }
                    addSourceTool(options.sourceTools, captured.path, input.toolCall.name);
                }
            }
            options.toolProvenance.push({
                toolName: input.toolCall.name,
                sourceRecords: visibleSourceRecords,
                isError: false,
                promptText: result.promptText,
                bodyEvidencePaths,
            });
            return result;
        },
    };
}

function availableAllowedToolNames(registry: CapabilityRegistry): ReadonlySet<string> {
    return new Set(
        [...PAGELET_AGENT_READ_ONLY_TOOL_ALLOWLIST]
            .filter((toolName) => registry.has(toolName)),
    );
}

function isAllowedWebCapability(capability: AgentCapability): boolean {
    return capability.name === BUILTIN_WEB_SEARCH_TOOL_NAME
        && capability.kind === "tool"
        && (capability.permission === "network-read" || capability.permission === "read-only")
        && capability.requiresConfirmation === false
        && capability.failureBehavior === "recoverable";
}

function buildPageletUserInput(request: PageletAgentRuntimeRunRequest): string {
    return [
        `Discover useful context, connections, questions or improvements for the frozen vault anchor "${request.anchor.path}".`,
        "Return complete natural Markdown with exact supporting vault paths as inline-code citations, or exactly NO_INSIGHT when there is nothing new to add.",
    ].join("\n");
}

function buildInitialRuntimeInstruction(request: PageletAgentRuntimeRunRequest): string {
    return [
        `The immutable anchor is ${request.anchor.path}.`,
        "Each verified independent finding is delivered immediately while you continue exploring.",
    ].join(" ");
}

function summarizeMetrics(
    loopResult: PageletAgentRunResult["loopResult"],
    wallTimeMs: number,
): PageletAgentRunMetrics {
    const tokenUsage = {
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
    };
    let sawUsage = false;
    for (const turn of loopResult.turns) {
        for (const metric of turn.metrics) {
            const usage = asRecord(metric.usage);
            if (metric.type !== "provider_usage" || !usage) continue;
            const input = firstFinite(usage, ["inputTokens", "input_tokens", "promptTokens", "prompt_tokens"]);
            const output = firstFinite(usage, ["outputTokens", "output_tokens", "completionTokens", "completion_tokens"]);
            const total = firstFinite(usage, ["totalTokens", "total_tokens"]);
            if (input !== undefined) tokenUsage.inputTokens += input;
            if (output !== undefined) tokenUsage.outputTokens += output;
            if (total !== undefined) tokenUsage.totalTokens += total;
            sawUsage = sawUsage || input !== undefined || output !== undefined || total !== undefined;
        }
    }
    return {
        modelTurns: loopResult.turns.length,
        toolCalls: loopResult.turns.reduce((sum, turn) => sum + turn.timing.toolCallCount, 0),
        wallTimeMs,
        ...(sawUsage ? { tokenUsage } : {}),
    };
}

function summarizeRuntimeCompletion(options: {
    loopResult: PageletAgentRunResult["loopResult"];
    finalText: string;
    insightDraftCount: number;
    sourcePaths: readonly string[];
    anchorPath: string;
    emptyFinalAnswerRetryCount: 0 | 1;
    recoveryDiagnostics: PageletAgentRecoveryDiagnostics;
    vaultObservationProjectionChanged: boolean;
}): PageletAgentRuntimeCompletion {
    const lastTurn = options.loopResult.turns.at(-1);
    const diagnosticTypes = new Set<string>();
    for (const turn of options.loopResult.turns) {
        for (const diagnostic of turn.diagnostics) {
            const type = safeRuntimeCode(diagnostic.type);
            if (type) diagnosticTypes.add(type);
        }
    }
    const endDiagnostics = options.loopResult.endPayload?.diagnostics;
    if (Array.isArray(endDiagnostics)) {
        for (const diagnostic of endDiagnostics) {
            if (!diagnostic || typeof diagnostic !== "object") continue;
            const type = safeRuntimeCode((diagnostic as Record<string, unknown>).type);
            if (type) diagnosticTypes.add(type);
        }
    }
    if (options.recoveryDiagnostics.stageValidationSubreason) {
        diagnosticTypes.add(
            `pagelet_stage_validation_${options.recoveryDiagnostics.stageValidationSubreason.replace(/-/gu, "_")}`,
        );
    }
    if (options.vaultObservationProjectionChanged) {
        diagnosticTypes.add("pagelet_vault_observation_projection_changed");
    }
    const finalText = options.finalText.trim();
    const finalTextState = finalText.length === 0
        ? "empty" as const
        : isPageletNoInsightTerminal(finalText)
        ? "no-insight" as const
        : "candidate" as const;
    const citationCoverage = summarizeTerminalCitationCoverage(
        finalText,
        options.sourcePaths,
        options.anchorPath,
    );
    return Object.freeze({
        loopStatus: options.loopResult.status,
        endReason: safeRuntimeCode(options.loopResult.endPayload?.reason),
        diagnosticTypes: Object.freeze([...diagnosticTypes].sort(compareCodePoint)),
        lastTurnStatus: lastTurn?.status ?? null,
        providerStopReason: safeRuntimeCode(
            lastTurn?.assistantMessage.role === "assistant"
                ? lastTurn.assistantMessage.stopReason
                : undefined,
        ),
        finalTextState,
        citationCoverage,
        turnCount: options.loopResult.turns.length,
        toolCallCount: options.loopResult.turns.reduce(
            (sum, turn) => sum + turn.timing.toolCallCount,
            0,
        ),
        insightDraftCount: options.insightDraftCount,
        emptyFinalAnswerRetryCount: options.emptyFinalAnswerRetryCount,
    });
}

function summarizeTerminalCitationCoverage(
    finalText: string,
    sourcePaths: readonly string[],
    anchorPath: string,
): PageletAgentRuntimeCompletion["citationCoverage"] {
    if (!finalText || isPageletNoInsightTerminal(finalText)) return "not-applicable";
    const resolved = resolvePageletInsightSourcePaths(finalText, sourcePaths);
    if (resolved.hasUngroundedPath) return "ungrounded";
    if (!resolved.paths.includes(anchorPath)) return "missing-anchor";
    return "complete";
}

function safeRuntimeCode(value: unknown): string | null {
    return typeof value === "string" && /^[a-z0-9_-]{1,96}$/u.test(value)
        ? value
        : null;
}

function compareCodePoint(left: string, right: string): number {
    return left < right ? -1 : left > right ? 1 : 0;
}

function createPageletProtocolFailureEndPayload(
    current: Record<string, unknown> | undefined,
    failure:
        | "terminal-evidence"
        | "terminal-source-support"
        | "citation",
): Record<string, unknown> {
    const definitions = {
        "terminal-evidence": {
            reason: "pagelet_terminal_evidence_protocol_exhausted",
            diagnosticType: "pagelet_terminal_evidence_protocol_incomplete",
            message: "The terminal text did not establish its required content evidence.",
        },
        "terminal-source-support": {
            reason: "pagelet_terminal_source_support_exhausted",
            diagnosticType: "pagelet_terminal_source_support_incomplete",
            message: "The terminal finding did not bind every cited source to concrete source text.",
        },
        citation: {
            reason: "pagelet_citation_protocol_exhausted",
            diagnosticType: "pagelet_citation_protocol_incomplete",
            message: "The terminal finding did not cite the complete grounded source set.",
        },
    } as const;
    const definition = definitions[failure];
    const existingTypedFailureReasons = new Set<string>([
        "pagelet_terminal_evidence_protocol_exhausted",
        "pagelet_terminal_source_support_exhausted",
        "pagelet_citation_protocol_exhausted",
        "pagelet_empty_finalization_exhausted",
    ]);
    if (
        typeof current?.reason === "string"
        && existingTypedFailureReasons.has(current.reason)
    ) {
        return current;
    }
    const diagnostics = Array.isArray(current?.diagnostics)
        ? [...current.diagnostics]
        : [];
    if (!diagnostics.some((diagnostic) => (
        diagnostic
        && typeof diagnostic === "object"
        && (diagnostic as Record<string, unknown>).type
            === definition.diagnosticType
    ))) {
        diagnostics.push({
            type: definition.diagnosticType,
            message: definition.message,
        });
    }
    return {
        ...current,
        reason: definition.reason,
        diagnostics,
    };
}

function addSourceTool(map: Map<string, Set<string>>, path: string, toolName: string): void {
    const tools = map.get(path) ?? new Set<string>();
    tools.add(toolName);
    map.set(path, tools);
}

function cloneSourceRecords(records: readonly SourceRecord[]): SourceRecord[] {
    return records.map(cloneSourceRecord);
}

function dedupeWebObservations(
    observations: readonly PageletAgentWebObservation[],
): PageletAgentWebObservation[] {
    const seen = new Set<string>();
    return observations.filter((observation) => {
        const key = `${observation.url}\u0000${observation.observationHash}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

function isAllowed(predicate: (path: string) => boolean, path: string): boolean {
    try {
        return predicate(path) === true;
    } catch {
        return false;
    }
}

function compareSources(left: PageletAgentSourceSnapshot, right: PageletAgentSourceSnapshot): number {
    return left.path < right.path ? -1 : left.path > right.path ? 1 : 0;
}

function isPageletRetrievalFlagEnabled(
    dependencies: PageletAgentRuntimeDependencies,
    flag: "strictReranker" | "graphPpr" | "relaxedRecovery",
): boolean {
    return resolveB125RetrievalOptimizationFlags(
        dependencies.host.getRetrievalOptimizationFlags?.()
        ?? dependencies.host.settings.retrievalOptimizationFlags,
    )[flag];
}

function getPageletRetrievalPolicyEpoch(
    dependencies: PageletAgentRuntimeDependencies,
): string {
    const liveEpoch = dependencies.host.getRetrievalOptimizationEpoch?.();
    if (liveEpoch) return liveEpoch;
    const flags = resolveB125RetrievalOptimizationFlags(
        dependencies.host.getRetrievalOptimizationFlags?.()
        ?? dependencies.host.settings.retrievalOptimizationFlags,
    );
    return [
        "legacy-retrieval-flags",
        flags?.lexicalProfile === true ? "1" : "0",
        flags?.strictReranker === true ? "1" : "0",
        flags?.graphPpr === true ? "1" : "0",
        flags?.relaxedRecovery === true ? "1" : "0",
    ].join(":");
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
    return value && typeof value === "object" ? value as Record<string, unknown> : undefined;
}

function firstFinite(record: Record<string, unknown>, keys: readonly string[]): number | undefined {
    for (const key of keys) {
        const value = record[key];
        if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value;
    }
    return undefined;
}

function createRunId(): string {
    return `pagelet_deep_discover_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}
