import type { AiServiceHost } from "./AiServiceHost";
import { isChatToolFailureReason } from './chat-types';
import { BUILTIN_WEB_SEARCH_TOOL_NAME } from "./builtin-web-search-provider";
import type { CapabilityRegistry } from "./capability-registry";
import type {
    AgentCapability,
    AgentCapabilityExecutionMode,
    AgentRuntimePlatform,
} from "./capability-types";
import {
    isCurrentNoteContextResult,
    isSearchMemoryResult,
} from "./chat-tools";
import type {
    ChatAgentSource,
    ChatContextUsedItem,
    ChatToolResult,
    MemorySearchDocument,
    MemorySearchObservation,
    MemorySearchResult,
    MemoryTemporalFilter,
    MemoryTemporalProjectionAudit,
    PaAgentMessage,
    PaToolResultContent,
    SourceRecord,
} from "./chat-types";
import type {
    PaAgentToolCall,
    PaAgentToolExecutionInput,
    PaAgentToolExecutionResult,
    PaAgentToolExecutor,
} from "./pa-agent-loop";
import {
    PA_AGENT_PRE_EMIT_TOOL_RESULTS,
    type PaAgentPreEmitToolResultsFinalizer,
} from "./pa-agent-tool-dispatcher";
import { truncate } from "./chat-tool-execution-helpers";
import { dedupeSources } from "./pa-agent-history";
import { cloneSourceRecord, createSourceDedupKey } from "./source-store";
import { cloneTranscript } from "./context/clone-utils";
import { createAbortError } from "./chat-utils";
import {
    createRelaxedMemorySearchInvocation,
    createStandardMemorySearchInvocation,
    runWithMemorySearchInvocation,
    type MemorySearchTemporalFilterCapture,
} from "./memory-search-tool";
import type { ChatMemoryRecoveryCoordinator } from "./retrieval-recovery-coordinator";
import type { ProviderRequestScope } from "./obsidian-fetch";
import { stableStringify } from "./agent-utils";
import {
    assertTaskSourceReadCurrent,
    checkpointTaskSourceRead,
    isTaskSourcePathAllowed,
    type TaskSourceReadGuard,
} from "./task-source-read-guard";
import {
    parseMemoryManagementEvidence,
} from "./memory-management-evidence";
import type { MemoryManagementCurrentUsageInput } from "./memory-management-types";
import type { MemoryActionHostBinding } from "./memory-action-types";
import { parseVaultObservationEvidence } from "./vault-observation-evidence";
import { cloneResultFact, memoryResultFact, projectPaAgentRecoveryControl } from "./pa-agent-result-facts";
import { isQueryTemporalIntent } from "./query-rewriter";
import { isGhostPreparationResult } from "./ghost-tool-receipt";
import { EXECUTE_OBSIDIAN_CODE_TOOL_NAME } from "./independent-computation/obsidian-code-capability";

const MAX_PREVIEW_CHARS = 1200;
const MAX_EXECUTION_RECOVERY_PARTS = 8;
const MAX_EXECUTION_RECOVERY_PART_CHARS = 48;
export const UNAVAILABLE_MEMORY_RETRIEVAL_GUIDANCE =
    "Memory retrieval is currently unavailable; empty results do not establish that no matching notes exist. Do not infer note content.";
export const PREPARING_MEMORY_RETRIEVAL_GUIDANCE =
    "Memory is being prepared in the background. Memory retrieval is currently unavailable; empty results do not establish that no matching notes exist. Do not infer note content.";

export interface PaAgentCapabilityToolExecutorOptions {
    /** Actual execution result, before prompt/context projection. */
    onToolResult?: (input: { turnId: string; toolCallId: string; toolName: string; result: ChatToolResult<unknown>; toolInput?: unknown }) => void;
    /** Narrow run-owned execution-result projection; it cannot change admission or execution. */
    projectExecutionResult?: (
        toolCall: PaAgentToolCall,
        result: PaAgentToolExecutionResult,
    ) => PaAgentToolExecutionResult;
    registry: CapabilityRegistry;
    host: AiServiceHost;
    obsidianSdkHost?: import("./independent-computation/obsidian-resource-sdk").ObsidianSdkHost;
    isWritingSelectionCurrent?: (input: unknown) => boolean;
    platform?: AgentRuntimePlatform;
    onBeforeVssSearch?: () => void;
    onToolRunning?: (tool: string, message: string) => void;
    allowedToolNames?: ReadonlySet<string>;
    blockedToolNames?: ReadonlySet<string>;
    memoryEvidenceRegistry?: MemoryEvidenceRegistry;
    memoryRecoveryCoordinator?: ChatMemoryRecoveryCoordinator;
    /** Shared by every Provider request in one logical Agent run. */
    providerRequestScope?: ProviderRequestScope;
    getMemoryRequestDiagnostic?: (turnId: string) => import("./memory-search-tool").MemorySearchRequestDiagnostic;
    getMemoryDebugScope?: (turnId: string, toolCallId: string) => import("./memory-search-tool").MemorySearchDebugScope | undefined;
    /** Run-owned lifetime for detached DEC-028 Memory preparation. */
    memoryPreparationOwnerSignal?: AbortSignal;
    /** Chat-only preflight/background mode; never exposed in model tool schemas. */
    backgroundMemoryPreparation?: boolean;
    memorySearchTool?: Pick<import("./memory-search-tool").MemorySearchTool, "prepareForChat">;
    currentMemoryUsage?: () => MemoryManagementCurrentUsageInput | undefined;
    memoryActionRequest?: MemoryActionHostBinding;
    runSourceSelection?: import("./chat-source-scope").RunSourceSelection;
    getImageRequestLineage?: (turnId?: string) => import("./input-lineage").InputLineage | undefined;
    admitsHistoryLineage?: (lineage: import("./input-lineage").InputLineage, signal?: AbortSignal) => Promise<boolean>;
    allowsMemoryQueryDependency?: import("./memory-management-types").MemoryQueryDependencyAdmission;
    /** Exact ancestry of the model call that produced a tool call, by call id. */
    getChildInputLineage?: (
        turnId: string | undefined,
        toolCallId: string,
    ) => import("./input-lineage").InputLineage | undefined;
    getCreateImageRuntime?: (turnId?: string) => import("./chat-tool-types").CreateImageHostRuntime | undefined;
    getExecuteObsidianRuntime?: (
        turnId: string | undefined,
        toolCallId: string,
        turnIndex: number,
    ) => import("./independent-computation/obsidian-code-capability").ExecuteObsidianCodeRuntime | undefined;
    getGhostMetadataDebugScope?: (turnId: string, toolCallId: string) => import("./ghost-metadata").GhostMetadataDebugScope | undefined;
    revalidateMemorySearch?: (
        result: MemorySearchResult,
        signal?: AbortSignal,
        temporalFilter?: MemoryTemporalFilter | null,
        temporalAudit?: MemoryTemporalProjectionAudit,
        taskSourceReadGuard?: TaskSourceReadGuard,
    ) => Promise<MemorySearchResult>;
}

interface RegisteredMemoryEvidence {
    toolCall: PaAgentToolCall;
    turnId: string;
    result: Omit<ChatToolResult<MemorySearchResult>, "content"> & { content: MemorySearchResult };
    temporalFilter: MemoryTemporalFilter | null;
    taskSourceReadGuard?: TaskSourceReadGuard;
}

interface MemoryEvidenceCollision {
    query: string;
}

type MemoryEvidenceCaptureOutcome =
    | { status: "captured" | "ignored" }
    | { status: "collision"; query: string };

export class MemoryEvidenceRegistry {
    private readonly entries = new Map<string, RegisteredMemoryEvidence>();
    private readonly seenToolCallIds = new Set<string>();
    private readonly collisions = new Map<string, MemoryEvidenceCollision>();
    private readonly liveMessages = new Map<string, Set<Extract<PaAgentMessage, { role: "toolResult" }>>>();
    private failClosedForRun = false;
    private projectionGeneration = 0;

    constructor(
        private readonly revalidate: (
            result: MemorySearchResult,
            signal?: AbortSignal,
            temporalFilter?: MemoryTemporalFilter | null,
            taskSourceReadGuard?: TaskSourceReadGuard,
        ) => Promise<MemorySearchResult>,
        private readonly options: {
            mode?: "current" | "read_snapshot";
            isMemoryAllowed?: () => boolean;
        } = {},
    ) { }

    capture(
        toolCall: PaAgentToolCall,
        result: ChatToolResult<unknown>,
        turnId: string,
        temporalFilter: MemoryTemporalFilter | null = null,
        taskSourceReadGuard?: TaskSourceReadGuard,
    ): MemoryEvidenceCaptureOutcome {
        if (toolCall.name !== "search_memory") return { status: "ignored" };
        if (this.seenToolCallIds.has(toolCall.id)) {
            const query = this.collisions.get(toolCall.id)?.query
                ?? this.entries.get(toolCall.id)?.result.content.query
                ?? (isSearchMemoryResult(result.content) ? result.content.query : result.inputSummary);
            this.tombstoneCollision(toolCall.id, query);
            return { status: "collision", query };
        }
        this.seenToolCallIds.add(toolCall.id);
        if (
            result.tool !== "search_memory"
            || !result.ok
            || !isSearchMemoryResult(result.content)
        ) return { status: "ignored" };
        this.entries.set(toolCall.id, {
            toolCall: { ...toolCall },
            turnId,
            result: result as Omit<ChatToolResult<MemorySearchResult>, "content"> & { content: MemorySearchResult },
            temporalFilter: cloneMemoryTemporalFilter(temporalFilter),
            ...(taskSourceReadGuard ? { taskSourceReadGuard } : {}),
        });
        return { status: "captured" };
    }

    async prepareTranscript(
        transcript: readonly PaAgentMessage[],
        signal?: AbortSignal,
    ): Promise<PaAgentMessage[]> {
        this.detectTranscriptCollisions(transcript);
        const generation = this.advanceProjectionGeneration();
        const projected = cloneTranscript(transcript);
        let superseded = false;
        for (let index = 0; index < projected.length; index++) {
            const message = projected[index];
            if (message.role !== "toolResult" || message.toolName !== "search_memory") continue;
            this.trackLiveMessage(message, transcript[index]);
            const collision = this.collisions.get(message.toolCallId);
            if (collision) {
                this.projectCollidedMemoryMessage(message, collision.query);
                this.syncLiveMessages(message.toolCallId, message);
                continue;
            }
            const registered = this.entries.get(message.toolCallId);
            if (!registered) continue;
            if (signal?.aborted) throw createAbortError();

            let current: MemorySearchResult;
            if (this.failClosedForRun) {
                current = createUnavailableMemoryObservationResult(registered.result.content.query);
            } else if (this.options.mode === "read_snapshot") {
                current = this.isSnapshotAuthorized(registered)
                    ? registered.result.content
                    : createUnavailableMemoryObservationResult(registered.result.content.query);
            } else {
                try {
                    assertTaskSourceReadCurrent(registered.taskSourceReadGuard);
                    current = await this.revalidate(
                        registered.result.content,
                        signal,
                        cloneMemoryTemporalFilter(registered.temporalFilter),
                        ...(registered.taskSourceReadGuard ? [registered.taskSourceReadGuard] : []),
                    );
                    assertTaskSourceReadCurrent(registered.taskSourceReadGuard);
                } catch {
                    if (signal?.aborted) throw createAbortError();
                    current = createUnavailableMemoryObservationResult(registered.result.content.query);
                }
            }
            // A non-cooperative revalidator may resolve after its request was
            // aborted, fail-closed, or superseded by a newer provider request.
            // Never let that late success restore captured evidence.
            if (signal?.aborted) throw createAbortError();
            const isCurrentGeneration = generation === this.projectionGeneration;
            if (this.failClosedForRun || !isCurrentGeneration) {
                current = createUnavailableMemoryObservationResult(registered.result.content.query);
                superseded ||= !isCurrentGeneration;
            }
            this.projectMemoryMessage(message, registered, current, isCurrentGeneration);
        }
        if (superseded) {
            for (const message of projected) {
                if (message.role !== "toolResult" || message.toolName !== "search_memory") continue;
                const collision = this.collisions.get(message.toolCallId);
                if (collision) {
                    this.projectCollidedMemoryMessage(message, collision.query);
                    this.syncLiveMessages(message.toolCallId, message);
                    continue;
                }
                const registered = this.entries.get(message.toolCallId);
                if (!registered) continue;
                this.projectMemoryMessage(
                    message,
                    registered,
                    createUnavailableMemoryObservationResult(registered.result.content.query),
                    false,
                );
            }
        }
        return projected;
    }

    private isSnapshotAuthorized(registered: RegisteredMemoryEvidence): boolean {
        try {
            if (this.options.isMemoryAllowed?.() === false) return false;
            assertTaskSourceReadCurrent(registered.taskSourceReadGuard);
            const result = registered.result.content;
            const paths = new Set<string>();
            for (const document of result.documents) paths.add(document.source.path);
            for (const source of result.sources) paths.add(source.path);
            for (const candidate of result.candidates ?? []) paths.add(candidate.path);
            return paths.size === 0 || [...paths].every((path) => (
                isTaskSourcePathAllowed(registered.taskSourceReadGuard, path)
            ));
        } catch {
            return false;
        }
    }

    /** Permanently revokes captured evidence for the rest of this Agent run. */
    failClosed(): void {
        this.failClosedForRun = true;
        this.advanceProjectionGeneration();
    }

    clear(): void {
        this.advanceProjectionGeneration();
        this.entries.clear();
        this.seenToolCallIds.clear();
        this.collisions.clear();
        this.liveMessages.clear();
        this.failClosedForRun = false;
    }

    finalizePendingRawIdCollision(
        toolCallId: string,
        query: string,
        pendingResults: readonly PaAgentToolExecutionResult[],
    ): void {
        const collisionQuery = this.collisions.get(toolCallId)?.query
            ?? this.entries.get(toolCallId)?.result.content.query
            ?? query;
        if (!this.collisions.has(toolCallId)) {
            this.tombstoneCollision(toolCallId, collisionQuery);
        }
        const unavailable = chatToolResultToPaAgentToolExecutionResult(
            {
                type: "toolCall",
                id: toolCallId,
                index: 0,
                name: "search_memory",
                input: { query: collisionQuery },
            },
            createUnavailableMemoryToolResult(collisionQuery),
        );
        for (const pending of pendingResults) {
            overwritePendingMemoryExecution(pending, unavailable);
        }
    }

    private advanceProjectionGeneration(): number {
        this.projectionGeneration = this.projectionGeneration >= Number.MAX_SAFE_INTEGER
            ? 1
            : this.projectionGeneration + 1;
        return this.projectionGeneration;
    }

    private projectMemoryMessage(
        message: Extract<PaAgentMessage, { role: "toolResult" }>,
        registered: RegisteredMemoryEvidence,
        current: MemorySearchResult,
        commit: boolean,
    ): void {
        const rebuiltSourceRecords = rebuildRevalidatedMemorySourceRecords(registered, current);
        const safeCurrent = rebuiltSourceRecords === null
            ? createUnavailableMemoryObservationResult(registered.result.content.query)
            : current;
        const currentResult: Omit<ChatToolResult<MemorySearchResult>, "content"> & { content: MemorySearchResult } = {
            ...registered.result,
            content: safeCurrent,
            sources: safeCurrent.sources,
            sourceRecords: rebuiltSourceRecords ?? [],
        };
        if (commit) registered.result = currentResult;
        const execution = chatToolResultToPaAgentToolExecutionResult(
            registered.toolCall,
            currentResult,
        );
        this.applyMemoryExecution(message, execution, registered.turnId);
        if (commit) this.syncLiveMessages(message.toolCallId, message);
    }

    private projectCollidedMemoryMessage(
        message: Extract<PaAgentMessage, { role: "toolResult" }>,
        query: string,
    ): void {
        const execution = chatToolResultToPaAgentToolExecutionResult(
            {
                type: "toolCall",
                id: message.toolCallId,
                index: 0,
                name: "search_memory",
                input: { query },
            },
            createUnavailableMemoryToolResult(query),
        );
        this.applyMemoryExecution(message, execution);
    }

    private applyMemoryExecution(
        message: Extract<PaAgentMessage, { role: "toolResult" }>,
        execution: PaAgentToolExecutionResult,
        turnId?: string,
    ): void {
        const sourceRecords = (execution.sourceRecords ?? []).map((record) => ({
            ...record,
            ...(record.turnId === undefined && turnId !== undefined ? { turnId } : {}),
        }));
        const nextContent: PaToolResultContent = {
            ...message.content,
            promptText: execution.promptText,
            resultFact: execution.resultFact,
            ...(execution.previewText !== undefined ? { previewText: execution.previewText } : {}),
            sourceRecords,
            contextUsed: execution.contextUsed ?? [],
            metadata: {
                ...(message.content.metadata ?? {}),
                ...(execution.metadata ?? {}),
            },
        };
        message.content = nextContent;
    }

    private trackLiveMessage(
        projected: Extract<PaAgentMessage, { role: "toolResult" }>,
        live: PaAgentMessage | undefined,
    ): void {
        if (live?.role !== "toolResult" || live.toolCallId !== projected.toolCallId) return;
        const refs = this.liveMessages.get(projected.toolCallId) ?? new Set();
        refs.add(live);
        this.liveMessages.set(projected.toolCallId, refs);
    }

    private syncLiveMessages(
        toolCallId: string,
        message: Extract<PaAgentMessage, { role: "toolResult" }>,
    ): void {
        for (const live of this.liveMessages.get(toolCallId) ?? []) {
            const cloned = cloneTranscript([message])[0];
            if (cloned?.role === "toolResult") live.content = cloned.content;
        }
    }

    private revokeCollidedLiveMessages(toolCallId: string, query: string): void {
        for (const live of this.liveMessages.get(toolCallId) ?? []) {
            this.projectCollidedMemoryMessage(live, query);
        }
    }

    private detectTranscriptCollisions(transcript: readonly PaAgentMessage[]): void {
        const counts = new Map<string, number>();
        for (const message of transcript) {
            if (message.role !== "toolResult" || message.toolName !== "search_memory") continue;
            counts.set(message.toolCallId, (counts.get(message.toolCallId) ?? 0) + 1);
        }
        for (const [toolCallId, count] of counts) {
            if (count < 2 || this.collisions.has(toolCallId)) continue;
            this.tombstoneCollision(
                toolCallId,
                this.entries.get(toolCallId)?.result.content.query ?? "",
            );
        }
    }

    private tombstoneCollision(toolCallId: string, query: string): void {
        this.seenToolCallIds.add(toolCallId);
        this.entries.delete(toolCallId);
        this.collisions.set(toolCallId, { query });
        this.advanceProjectionGeneration();
        this.revokeCollidedLiveMessages(toolCallId, query);
    }
}

function cloneMemoryTemporalFilter(
    temporalFilter: MemoryTemporalFilter | null | undefined,
): MemoryTemporalFilter | null {
    return temporalFilter ? { ...temporalFilter } : null;
}

function rebuildRevalidatedMemorySourceRecords(
    registered: RegisteredMemoryEvidence,
    current: MemorySearchResult,
): SourceRecord[] | null {
    const projectedDocuments = projectMemoryDocuments(current.documents);
    if (projectedDocuments.length !== current.documents.length) return null;

    const projectedSources: ChatAgentSource[] = [];
    for (const source of current.sources) {
        const projected = projectMemorySource(source, Number.NaN);
        if (!projected) return null;
        projectedSources.push(projected);
    }
    const documentSources = sourcesFromProjectedDocuments(projectedDocuments);
    if (
        projectedSources.length !== documentSources.length
        || projectedSources.some((source, index) => !sameMemorySource(source, documentSources[index]))
    ) return null;

    const inherited = readSafeMemorySourceMetadata(registered.result.sourceRecords ?? []);
    return projectedSources.map((source) => ({
        kind: "memory-reference",
        dedupKey: createSourceDedupKey(source.path),
        turnId: registered.turnId,
        ...(inherited.providerId ? { providerId: inherited.providerId } : {}),
        ...(inherited.capabilityName ? { capabilityName: inherited.capabilityName } : {}),
        sourceBoundary: "memory",
        path: source.path,
        ...(source.score !== undefined ? { score: source.score } : {}),
        ...(source.chunkIndex !== undefined ? { chunkIndex: source.chunkIndex } : {}),
        citationEligible: true,
    }));
}

function sameMemorySource(left: ChatAgentSource, right: ChatAgentSource | undefined): boolean {
    return right !== undefined
        && memorySourceKey(left) === memorySourceKey(right)
        && left.score === right.score;
}

function readSafeMemorySourceMetadata(
    records: readonly SourceRecord[],
): Partial<Pick<SourceRecord, "providerId" | "capabilityName">> {
    const memoryRecords = records.filter((record) => record.kind === "memory-reference");
    return {
        ...readUniformStringField(memoryRecords, "providerId"),
        ...readUniformStringField(memoryRecords, "capabilityName"),
    };
}

function readUniformStringField<K extends "providerId" | "capabilityName">(
    records: readonly SourceRecord[],
    field: K,
): Partial<Pick<SourceRecord, K>> {
    const values = new Set(records.flatMap((record) => {
        const value = record[field];
        return typeof value === "string" && value.length > 0 ? [value] : [];
    }));
    if (values.size !== 1) return {};
    return { [field]: [...values][0] } as Partial<Pick<SourceRecord, K>>;
}

function createUnavailableMemoryObservationResult(query: string): MemorySearchResult {
    return {
        usedMemory: false,
        query,
        documents: [],
        sources: [],
        candidates: [],
        skipReason: "Memory evidence is currently unavailable.",
        hasAnswerableContent: false,
        needsSnippetFollowup: false,
        memoryEvidenceState: "unavailable",
        rerankVerdict: "relevant",
        needsMoreEvidence: false,
        retrievalGuidance: UNAVAILABLE_MEMORY_RETRIEVAL_GUIDANCE,
        operationalReason: "final_source_changed",
    };
}

function createUnavailableMemoryToolResult(
    query: string,
): Omit<ChatToolResult<MemorySearchResult>, "content"> & { content: MemorySearchResult } {
    const content = createUnavailableMemoryObservationResult(query);
    return {
        ok: true,
        tool: "search_memory",
        inputSummary: query,
        content,
        sources: [],
        sourceRecords: [],
    };
}

export function createPaAgentCapabilityToolExecutor(
    options: PaAgentCapabilityToolExecutorOptions,
): PaAgentToolExecutor {
    return {
        getCanonicalToolCallKey: (toolCall, context) => {
            const prepared = options.registry.prepareAndValidate(
                toolCall.name,
                toolCall.input,
                { userInput: context.userInput },
            );
            return prepared.ok
                ? `${toolCall.name}:${stableStringify(prepared.input)}`
                : undefined;
        },
        getExecutionMode: (toolName: string): AgentCapabilityExecutionMode | undefined => {
            // pi hybrid dispatch hook: look up the capability's declared executionMode (defaults to undefined
            // ⇒ treated as "parallel" by the loop). Returning "sequential" for any tool forces the whole
            // batch serial. v2.0.0 capabilities are all read-only and omit executionMode; this hook is wired
            // for future write/mutate tools.
            return options.registry.get(toolName)?.executionMode;
        },
        getTimeoutMs: (toolName: string): number | undefined => options.registry.get(toolName)?.timeoutMs,
        getRetrySafety: (toolName: string): "read_only" | "side_effect" | undefined => {
            const capability = options.registry.get(toolName);
            if (!capability) return undefined;
            if (capability.retrySafety) return capability.retrySafety;
            return capability.kind === "action"
                || !["read-only", "network-read"].includes(capability.permission)
                ? "side_effect"
                : "read_only";
        },
        canReuseSuccessfulResult: (toolCall, context): boolean => {
            if (toolCall.name === 'get_image_status' || toolCall.name === 'get_operations_status'
                || toolCall.name === 'read_writing_history') return false;
            if (toolCall.name === "get_writing_context") {
                const prepared = options.registry.prepareAndValidate(toolCall.name, toolCall.input, context);
                return prepared.ok && options.isWritingSelectionCurrent?.(prepared.input) === true;
            }
            const capability = options.registry.get(toolCall.name);
            if (capability?.canReuseSuccessfulResult === false) return false;
            // Wrappers may delegate synthetic/test or independently-owned
            // capabilities through this executor. Absence from this registry
            // must preserve the dispatcher's normal successful reuse policy.
            if (!capability) return true;
            const isRead = capability.permission === "read-only" || capability.permission === "network-read";
            // An explicit repeated ordinary read is a real domain request. The
            // Agent may still answer from earlier context without calling; the
            // Host only must not swallow a call it explicitly dispatched.
            return !isRead;
        },
        execute: async (input: PaAgentToolExecutionInput): Promise<PaAgentToolExecutionResult> => {
            assertTaskSourceReadCurrent(input.taskSourceReadGuard);
            // SPEC-TCR-04: removed cross-cutting normalizeHostToolCallInput dispatch.
            // Per-tool prepareArguments hooks in chat-tools.ts now handle alias mapping;
            // CapabilityRegistry.prepareAndValidate runs prepareArguments + validateInput.
            // Failure → schema_invalid outcome → HostPolicy corrective turn + answer-completion failed-only path.
            const toolCall = input.toolCall;
            if (!isAllowedHostToolCall(toolCall.name, options.allowedToolNames, options.blockedToolNames)) {
                return {
                    outcome: "policy_rejected",
                    executionState: "not_started",
                    recovery: { code: "tool_scope_rejected", allowedActions: ["correct_input"] },
                    promptText: `Tool ${toolCall.name} was skipped because the user limited this request to different available context.`,
                    previewText: `Skipped ${toolCall.name}; outside the user-requested context scope.`,
                    metadata: {
                        outcome: "policy_rejected",
                        reason: "tool_outside_user_requested_scope",
                    },
                };
            }
            const preparedResult = options.registry.prepareAndValidate(
                toolCall.name,
                toolCall.input,
                { userInput: input.userInput },
            );
            if (!preparedResult.ok) {
                const message = preparedResult.error.message;
                return {
                    outcome: "schema_invalid",
                    executionState: "not_started",
                    recovery: { code: "input_validation_failed", allowedActions: ["correct_input"] },
                    promptText: `Tool ${toolCall.name} input invalid: ${message}. Retry with the correct schema.`,
                    previewText: `Schema validation failed for ${toolCall.name}.`,
                    metadata: {
                        outcome: "schema_invalid",
                        reason: "input_validation_failed",
                        tool: toolCall.name,
                    },
                };
            }
            const policyDecision = options.registry.canExecute(toolCall.name);
            if (!policyDecision.allowed) {
                return {
                    outcome: "recoverable_error",
                    executionState: "not_started",
                    recovery: { code: "capability_admission_rejected", allowedActions: ["correct_input", "needs_user"] },
                    promptText: "Skipped a capability that is unavailable in this mode.",
                    previewText: "Capability admission rejected before execution.",
                    metadata: {
                        outcome: "recoverable_error",
                        reason: "capability_policy_rejected",
                        tool: toolCall.name,
                    },
                };
            }
            const isGhostPreparation = toolCall.name === "prepare_ghost_post"
                && options.registry.get(toolCall.name)?.permission === "ghost-publishing";
            let postExecutionGuard = input.taskSourceReadGuard;
            const executeCapability = async (signal: AbortSignal, hidden = false) => {
                assertTaskSourceReadCurrent(input.taskSourceReadGuard);
                const executeObsidianRuntime = options.getExecuteObsidianRuntime?.(
                    input.turnId,
                    toolCall.id,
                    input.turnIndex,
                );
                const ghostAuthorityGuard = isGhostPreparation
                    ? input.taskSourceReadGuard?.captureAuthorityGuard?.() ?? input.taskSourceReadGuard
                    : undefined;
                const result = await options.registry.execute(
                    toolCall.name,
                    preparedResult.input,
                    {
                        taskSourceReadGuard: input.taskSourceReadGuard,
                        host: options.host,
                        obsidianSdkHost: options.obsidianSdkHost,
                        turnId: input.turnId,
                        signal,
                        outerToolDeadlineAt: input.outerToolDeadlineAt,
                        providerRequestScope: options.providerRequestScope,
                        platform: options.platform ?? "desktop",
                        currentMemoryUsage: options.currentMemoryUsage,
                        memoryActionRequest: options.memoryActionRequest,
                        runSourceSelection: options.runSourceSelection,
                        toolCallId: toolCall.id,
                        allowsConversationHistoryLineage: options.admitsHistoryLineage
                            ? lineage => options.admitsHistoryLineage!(lineage, signal)
                            : undefined,
                        allowsMemoryQueryDependency: options.allowsMemoryQueryDependency,
                        imageRequestLineage: input.inputLineage ?? options.getImageRequestLineage?.(input.turnId),
                        childInputLineage: input.inputLineage ?? (toolCall.name === "manage_agent_insight"
                            ? options.getChildInputLineage?.(input.turnId, toolCall.id) : undefined),
                        createImageRuntime: options.getCreateImageRuntime?.(input.turnId),
                        executeObsidianRuntime,
                        ghostMetadataDebug: toolCall.name === "prepare_ghost_post"
                            ? options.getGhostMetadataDebugScope?.(input.turnId, toolCall.id) : undefined,
                        ...(!hidden && options.onBeforeVssSearch
                            ? { onBeforeVssSearch: options.onBeforeVssSearch }
                            : {}),
                        ...(!hidden && options.onToolRunning
                            ? { onToolRunning: options.onToolRunning }
                            : {}),
                    },
                );
                options.onToolResult?.({ turnId: input.turnId, toolCallId: toolCall.id, toolName: toolCall.name,
                    result, toolInput: preparedResult.input });
                if (toolCall.name === EXECUTE_OBSIDIAN_CODE_TOOL_NAME && executeObsidianRuntime
                    && options.obsidianSdkHost) {
                    if (signal.aborted) throw createAbortError();
                    const checkpointParent = async () => {
                        try {
                            await checkpointTaskSourceRead(input.taskSourceReadGuard, signal);
                        } catch (error) {
                            // Preserve the original finite-owner recovery path if
                            // reproof discovers a genuinely withdrawn parent.
                            if (!signal.aborted) assertTaskSourceReadCurrent(input.taskSourceReadGuard);
                            throw error;
                        }
                    };
                    // Native child effects may advance the graph epoch. Reprove
                    // the original parent, then independently admit every source
                    // the Host actually collected from its dynamic children.
                    await checkpointParent();
                    const sourceRun = options.obsidianSdkHost.sourceRun;
                    const resultAdmitted = await sourceRun.admitsLineageAsync(result.inputLineage, signal, true);
                    await checkpointParent();
                    if (signal.aborted) throw createAbortError();
                    if (!resultAdmitted || !sourceRun.captureLineageSourceValidity(result.inputLineage)()) {
                        return {
                            ok: false,
                            tool: result.tool,
                            inputSummary: result.inputSummary,
                            content: null,
                            sources: [],
                            sourceRecords: [],
                            actionStates: result.actionStates,
                            inputLineage: result.inputLineage,
                            executionState: result.executionState,
                            recovery: result.recovery,
                            failureReason: "source_changed" as const,
                            error: "The composed program source was withdrawn. Only its recorded child effect facts are retained; do not repeat completed or unknown effects.",
                        };
                    }
                }
                if (isGhostPreparation && isGhostPreparationResult(result)) {
                    if (signal.aborted) throw createAbortError();
                    // Ghost freezes and validates its own note dependencies. This
                    // closed status reports the saved operation, not note material.
                    postExecutionGuard = ghostAuthorityGuard;
                }
                assertTaskSourceReadCurrent(postExecutionGuard);
                return result;
            };
            const memoryQuery = toolCall.name === "search_memory"
                && preparedResult.input
                && typeof preparedResult.input === "object"
                && typeof (preparedResult.input as Record<string, unknown>).query === "string"
                ? ((preparedResult.input as Record<string, unknown>).query as string)
                : undefined;
            const memoryTemporal = toolCall.name === "search_memory"
                && isQueryTemporalIntent((preparedResult.input as { temporal?: unknown }).temporal)
                ? (preparedResult.input as { temporal: import("./query-rewriter").QueryTemporalIntent }).temporal
                : undefined;
            const temporalFilterCapture: MemorySearchTemporalFilterCapture = {};
            let preflightedMemoryReadiness = false;
            let preflightDecision: import("../memory-manager").MemoryDecisionResult | undefined;
            if (memoryQuery
                && options.backgroundMemoryPreparation
                && input.taskSourceReadGuard
                && options.memorySearchTool
                && options.memoryPreparationOwnerSignal) {
                const decision = await options.memorySearchTool.prepareForChat(
                    memoryQuery,
                    input.signal,
                    options.memoryPreparationOwnerSignal,
                    input.taskSourceReadGuard,
                );
                preflightedMemoryReadiness = true;
                if (decision.decision === "cancel") throw createAbortError();
                if (decision.decision === "answer-now") preflightDecision = decision;
            }
            const result = preflightDecision
                ? await runWithMemorySearchInvocation(
                    createStandardMemorySearchInvocation({
                        temporalIntent: memoryTemporal,
                        captureRecoverySeed: false,
                        providerRequestScope: options.providerRequestScope,
                        providerRequestDiagnostic: options.getMemoryRequestDiagnostic?.(input.turnId),
                        debugScope: options.getMemoryDebugScope?.(input.turnId, toolCall.id),
                        memoryPreparationOwnerSignal: options.memoryPreparationOwnerSignal,
                        memoryReadinessPreflighted: true,
                        memoryReadinessDecision: preflightDecision,
                    }),
                    input.signal,
                    () => executeCapability(input.signal),
                )
                : memoryQuery
                && options.memoryRecoveryCoordinator
                && options.revalidateMemorySearch
                ? await options.memoryRecoveryCoordinator.execute({
                    query: memoryQuery,
                    temporal: memoryTemporal,
                    signal: input.signal,
                    ...(input.outerToolDeadlineAt === undefined
                        ? {}
                        : { outerToolDeadlineAt: input.outerToolDeadlineAt }),
                    executeAttempt: async (attempt, signal) => {
                        const invocation = attempt.mode === "standard"
                            ? createStandardMemorySearchInvocation({
                                temporalIntent: attempt.temporalIntent,
                                captureRecoverySeed: attempt.captureRecoverySeed,
                                invocationOrdinal: attempt.invocationOrdinal,
                                temporalFilterCapture,
                                runEpoch: attempt.runEpoch,
                                absoluteDeadlineMs: attempt.absoluteDeadlineMs,
                                providerRequestScope: options.providerRequestScope,
                                providerRequestDiagnostic: options.getMemoryRequestDiagnostic?.(input.turnId),
                                debugScope: options.getMemoryDebugScope?.(input.turnId, toolCall.id),
                                memoryPreparationOwnerSignal: options.memoryPreparationOwnerSignal,
                                ...(preflightedMemoryReadiness
                                    ? { memoryReadinessPreflighted: true }
                                    : {}),
                            })
                            : createRelaxedMemorySearchInvocation(attempt.seed, {
                                invocationOrdinal: attempt.invocationOrdinal,
                                runEpoch: attempt.runEpoch,
                                absoluteDeadlineMs: attempt.absoluteDeadlineMs,
                                providerRequestScope: options.providerRequestScope,
                                providerRequestDiagnostic: options.getMemoryRequestDiagnostic?.(input.turnId),
                                debugScope: options.getMemoryDebugScope?.(input.turnId, toolCall.id),
                                memoryPreparationOwnerSignal: options.memoryPreparationOwnerSignal,
                                ...(preflightedMemoryReadiness
                                    ? { memoryReadinessPreflighted: true }
                                    : {}),
                            });
                        return runWithMemorySearchInvocation(
                            invocation,
                            signal,
                            () => executeCapability(signal, attempt.mode === "relaxed"),
                        );
                    },
                    revalidate: (memory, signal, temporalFilter, temporalAudit) => (
                        options.revalidateMemorySearch!(
                            memory,
                            signal,
                            temporalFilter,
                            temporalAudit,
                            ...(input.taskSourceReadGuard ? [input.taskSourceReadGuard] : []),
                        )
                    ),
                })
                : await executeCapability(input.signal);
            if (isGhostPreparation && input.signal.aborted) throw createAbortError();
            assertTaskSourceReadCurrent(postExecutionGuard);
            const normalizedResult = normalizeChatToolExecutionFacts(
                result,
                options.registry.get(toolCall.name),
            );
            const memoryCapture = options.memoryEvidenceRegistry?.capture(
                toolCall,
                normalizedResult,
                input.turnId,
                temporalFilterCapture.temporalFilter ?? null,
                ...(input.taskSourceReadGuard ? [input.taskSourceReadGuard] : []),
            );
            const canonicalResult = chatToolResultToPaAgentToolExecutionResult(
                toolCall,
                memoryCapture?.status === "collision"
                    ? createUnavailableMemoryToolResult(memoryCapture.query)
                    : normalizedResult,
            );
            // Phase 4 preflight metadata: when prepareArguments mutated raw input,
            // record audit fields on toolResult.metadata for Phase B alias-usage analytics
            // and Ops Agent write-tool audit ("model intent vs actual execution" comparison).
            const augmentedMetadata = preparedResult.repaired
                ? {
                    ...(canonicalResult.metadata ?? {}),
                    inputRepaired: true,
                    repairReason: preparedResult.repaired.reason,
                    originalInputSummary: preparedResult.repaired.originalInputSummary,
                    originalInputKeys: preparedResult.repaired.originalKeys,
                }
                : canonicalResult.metadata;
            const executionResult: PaAgentToolExecutionResult = {
                ...canonicalResult,
                metadata: augmentedMetadata,
                sourceRecords: canonicalResult.sourceRecords?.map((record) => ({
                    ...record,
                    turnId: record.turnId ?? input.turnId,
                })),
            };
            if (toolCall.name === "search_memory" && options.memoryEvidenceRegistry) {
                const collisionQuery = memoryCapture?.status === "collision"
                    ? memoryCapture.query
                    : isSearchMemoryResult(normalizedResult.content)
                        ? normalizedResult.content.query
                        : normalizedResult.inputSummary;
                const finalizer: PaAgentPreEmitToolResultsFinalizer = (pendingResults) => {
                    options.memoryEvidenceRegistry!.finalizePendingRawIdCollision(
                        toolCall.id,
                        collisionQuery,
                        pendingResults,
                    );
                };
                Object.defineProperty(executionResult, PA_AGENT_PRE_EMIT_TOOL_RESULTS, {
                    value: finalizer,
                    enumerable: true,
                    configurable: false,
                    writable: false,
                });
            }
            return options.projectExecutionResult?.(toolCall, executionResult) ?? executionResult;
        },
    };
}

function normalizeChatToolExecutionFacts(
    result: ChatToolResult<unknown>,
    capability: AgentCapability | undefined,
): ChatToolResult<unknown> {
    if (result.executionState !== undefined) return result;
    const sideEffect = capability !== undefined
        && (capability.kind === "action"
            || !["read-only", "network-read"].includes(capability.permission));
    const ownerRecovery = result.recovery ? { recovery: result.recovery } : {};
    if (sideEffect && result.resultFact?.kind === "unknown") {
        return {
            ...result,
            executionState: "acceptance_unknown",
            ...ownerRecovery,
            ...(result.recovery ? {} : {
                recovery: {
                    code: "operation_acceptance_unknown",
                    allowedActions: ["query_operation", "needs_user"],
                },
            }),
        };
    }
    if (sideEffect && result.resultFact?.kind === "partial") {
        return {
            ...result,
            executionState: "partially_succeeded",
            ...ownerRecovery,
            ...(result.recovery ? {} : {
                recovery: {
                    code: "partial_operation",
                    allowedActions: ["choose_alternative", "needs_user"],
                },
            }),
        };
    }
    if (!sideEffect) {
        return result;
    }
    return {
        ...result,
        executionState: result.ok ? "succeeded" : "acceptance_unknown",
        ...ownerRecovery,
        ...(result.ok || result.recovery ? {} : {
            recovery: {
                code: "operation_acceptance_unknown",
                allowedActions: ["query_operation", "needs_user"],
            },
        }),
    };
}

function overwritePendingMemoryExecution(
    pending: PaAgentToolExecutionResult,
    unavailable: PaAgentToolExecutionResult,
): void {
    const executionElapsedMs = pending.metadata?.executionElapsedMs;
    pending.outcome = unavailable.outcome;
    pending.promptText = unavailable.promptText;
    if (unavailable.previewText === undefined) delete pending.previewText;
    else pending.previewText = unavailable.previewText;
    if (unavailable.includeInNextPrompt === undefined) delete pending.includeInNextPrompt;
    else pending.includeInNextPrompt = unavailable.includeInNextPrompt;
    pending.sourceRecords = unavailable.sourceRecords?.map((record) => ({ ...record })) ?? [];
    if (unavailable.resultFact) pending.resultFact = cloneResultFact(unavailable.resultFact);
    else delete pending.resultFact;
    pending.contextUsed = unavailable.contextUsed?.map((item) => ({
        ...item,
        ...(item.sources ? { sources: item.sources.map((source) => ({ ...source })) } : {}),
    })) ?? [];
    pending.metadata = {
        ...(unavailable.metadata ?? {}),
        ...(typeof executionElapsedMs === "number" && Number.isFinite(executionElapsedMs)
            ? { executionElapsedMs }
            : {}),
    };
    if (unavailable.executionState) pending.executionState = unavailable.executionState;
    else delete pending.executionState;
    if (unavailable.recovery) pending.recovery = unavailable.recovery;
    else delete pending.recovery;
}

/**
 * Tool-name allow/block list gate shared by the chat-runtime executor (this
 * file) and the action-aware wrapper in `pa-agent-runtime.ts`. Returns `true`
 * when the call is permitted; `false` triggers a `policy_rejected` outcome
 * upstream. Both sets are optional — omitting both behaves as "always allow".
 */
export function isAllowedHostToolCall(
    toolName: string,
    allowedToolNames?: ReadonlySet<string>,
    blockedToolNames?: ReadonlySet<string>,
): boolean {
    if (allowedToolNames && !allowedToolNames.has(toolName)) return false;
    if (blockedToolNames?.has(toolName)) return false;
    return true;
}

export function chatToolResultToPaAgentToolExecutionResult(
    toolCall: PaAgentToolCall,
    result: ChatToolResult<unknown>,
): PaAgentToolExecutionResult {
    const providerResult = projectToolResultForProvider(result);
    const outcome = result.ok ? "success" : "recoverable_error";
    const promptText = serializeToolObservation(providerResult);
    const sourceRecords = cloneSourceRecords(providerResult.sourceRecords ?? []);
    const contextUsed = buildContextUsed(providerResult, sourceRecords);
    const resultFact = result.tool === "search_memory" && result.ok
        ? isProjectedMemoryObservation(providerResult.content)
            ? memoryResultFact(providerResult.content)
            : { kind: "unavailable" as const, capability: "search_memory", reason: "invalid_memory_projection" }
        : providerResult.resultFact;
    return {
        outcome,
        promptText,
        previewText: truncate(result.error ?? promptText, Math.max(0, MAX_PREVIEW_CHARS - 3)),
        sourceRecords,
        contextUsed,
        ...(resultFact ? { resultFact } : {}),
        ...(result.actionStates ? { actionStates: result.actionStates } : {}),
        ...(result.inputLineage ? { inputLineage: result.inputLineage } : {}),
        metadata: {
            outcome,
            tool: result.tool,
            toolCallId: toolCall.id,
            inputSummary: result.inputSummary,
            ...(!result.ok && isChatToolFailureReason(result.failureReason) ? { failureReason: result.failureReason } : {}),
            ok: result.ok,
            sourceRecordCount: sourceRecords.length,
            contextUsedCount: contextUsed.length,
            ...(result.actionStates?.length ? {
                composedChildEffects: result.actionStates.map(state => ({
                    owner: state.owner,
                    operationId: state.operationId,
                    phase: state.phase,
                })),
            } : {}),
            ...(result.unavailableReason
                ? { unavailableReason: result.unavailableReason }
                : {}),
            ...(result.executionState ? { executionState: result.executionState } : {}),
            ...(result.recovery ? { recovery: result.recovery } : {}),
            // Trust-sensitive evidence metadata comes from the same fail-closed
            // projection serialized for the Provider. The helper may retain
            // only safe raw candidate aggregates for valid same-source follow-up.
            ...getToolResultControlMetadata(providerResult, result),
            ...(result.vaultObservationContractVersion === 1 ? (() => {
                const parsed = parseVaultObservationEvidence(result.vaultObservationEvidence);
                return parsed.ok && parsed.evidence.tool === result.tool
                    ? {
                        vaultObservationEvidence: parsed.evidence,
                        vaultObservationContractVersion: 1 as const,
                    }
                    : {
                        vaultObservationEvidenceInvalid: true,
                        vaultObservationContractVersion: 1 as const,
                    };
            })() : {}),
            ...(result.memoryManagementContractVersion === 1 ? (() => {
                const parsed = parseMemoryManagementEvidence(result.memoryManagementEvidence);
                return parsed.ok && parsed.evidence.tool === result.tool
                    ? {
                        memoryManagementEvidence: parsed.evidence,
                        memoryManagementContractVersion: 1 as const,
                    }
                    : {
                        memoryManagementEvidenceInvalid: true,
                        memoryManagementContractVersion: 1 as const,
                    };
            })() : {}),
        },
        ...(result.executionState ? { executionState: result.executionState } : {}),
        ...(result.recovery ? { recovery: result.recovery } : {}),
    };
}

function isProjectedMemoryObservation(value: unknown): value is MemorySearchObservation {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const observation = value as Partial<MemorySearchObservation>;
    return (observation.memoryEvidenceState === "evidence"
        || observation.memoryEvidenceState === "partial"
        || observation.memoryEvidenceState === "none"
        || observation.memoryEvidenceState === "unavailable")
        && Array.isArray(observation.sources);
}

function projectToolResultForProvider(result: ChatToolResult<unknown>): ChatToolResult<unknown> {
    if (result.tool !== "search_memory" || !result.ok) {
        return result;
    }
    if (
        !isSearchMemoryResult(result.content)
        || result.content.query.trim() !== result.inputSummary.trim()
    ) {
        return {
            ...result,
            content: createUnavailableMemoryObservation(result.inputSummary),
            sources: [],
            sourceRecords: [],
        };
    }
    const observation = projectMemorySearchObservation(result.content);
    return {
        ...result,
        content: observation,
        sources: observation.sources,
        sourceRecords: projectMemorySourceRecords(result.sourceRecords ?? [], observation.sources),
    };
}

export function projectMemorySearchObservation(result: MemorySearchResult): MemorySearchObservation {
    const projection = projectMemoryDocumentsWithIntegrity(result.documents);
    const memoryEvidenceState = projection.lostEvidence
        ? null
        : deriveCoherentMemoryEvidenceState(result, projection.documents.length > 0);
    if (!memoryEvidenceState || memoryEvidenceState === "unavailable") {
        return createUnavailableMemoryObservationFromResult(result);
    }
    const documents = projection.documents;
    const sources = sourcesFromProjectedDocuments(documents);
    const hasAnswerableContent = documents.length > 0;
    const rerankVerdict = result.rerankVerdict
        ?? defaultRerankVerdict(memoryEvidenceState);
    const retrievalGuidance = typeof result.retrievalGuidance === "string"
        ? truncate(result.retrievalGuidance.trim(), 500)
        : "";
    return {
        query: result.query,
        documents,
        sources,
        hasAnswerableContent,
        memoryEvidenceState,
        rerankVerdict,
        ...(retrievalGuidance ? { retrievalGuidance } : {}),
    };
}

function deriveCoherentMemoryEvidenceState(
    result: MemorySearchResult,
    hasProjectedDocuments: boolean,
): MemorySearchObservation["memoryEvidenceState"] | null {
    if (
        !result.query.trim()
        || typeof result.usedMemory !== "boolean"
        || (
            result.hasAnswerableContent !== undefined
            && typeof result.hasAnswerableContent !== "boolean"
        )
    ) return null;

    if (hasProjectedDocuments) {
        if (
            !result.usedMemory
            || result.hasAnswerableContent === false
            || result.memoryEvidenceState === "none"
            || result.memoryEvidenceState === "unavailable"
        ) return null;
        const evidenceState = result.memoryEvidenceState
            ?? (result.rerankVerdict === "partially_relevant" ? "partial" : "evidence");
        return result.rerankVerdict !== undefined
            && result.rerankVerdict !== defaultRerankVerdict(evidenceState)
            ? null
            : evidenceState;
    }
    if (
        result.usedMemory
        || result.hasAnswerableContent === true
        || result.memoryEvidenceState === "evidence"
        || result.memoryEvidenceState === "partial"
    ) return null;
    if (result.memoryEvidenceState === "unavailable") {
        return result.rerankVerdict === "partially_relevant" ? null : "unavailable";
    }
    return result.rerankVerdict !== undefined && result.rerankVerdict !== "none_relevant"
        ? null
        : "none";
}

function defaultRerankVerdict(
    state: MemorySearchObservation["memoryEvidenceState"],
): MemorySearchObservation["rerankVerdict"] {
    if (state === "partial") return "partially_relevant";
    if (state === "none") return "none_relevant";
    return "relevant";
}

function createUnavailableMemoryObservationFromResult(result: MemorySearchResult): MemorySearchObservation {
    return {
        query: result.query,
        documents: [],
        sources: [],
        hasAnswerableContent: false,
        memoryEvidenceState: "unavailable",
        rerankVerdict: "relevant",
        retrievalGuidance: result.preparationState === "running"
            ? PREPARING_MEMORY_RETRIEVAL_GUIDANCE
            : UNAVAILABLE_MEMORY_RETRIEVAL_GUIDANCE,
    };
}

function createUnavailableMemoryObservation(query: string): MemorySearchObservation {
    return createUnavailableMemoryObservationFromResult(
        createUnavailableMemoryObservationResult(query),
    );
}

function projectMemoryDocuments(documents: readonly MemorySearchDocument[]): MemorySearchDocument[] {
    return projectMemoryDocumentsWithIntegrity(documents).documents;
}

function projectMemoryDocumentsWithIntegrity(
    documents: readonly MemorySearchDocument[],
): { documents: MemorySearchDocument[]; lostEvidence: boolean } {
    const projected: MemorySearchDocument[] = [];
    const seen = new Set<string>();
    let lostEvidence = false;
    for (const document of documents) {
        if (
            typeof document?.content !== "string"
            || !document.content.trim()
            || !Number.isFinite(document.score)
        ) {
            lostEvidence = true;
            continue;
        }
        const source = projectMemorySource(document.source, document.score);
        if (!source) {
            lostEvidence = true;
            continue;
        }
        const key = memorySourceKey(source);
        if (seen.has(key)) {
            lostEvidence = true;
            continue;
        }
        seen.add(key);
        if (projected.length >= 8) continue;
        projected.push({
            content: document.content,
            score: document.score,
            source,
        });
    }
    return { documents: projected, lostEvidence };
}

function projectMemorySource(source: ChatAgentSource, fallbackScore: number): ChatAgentSource | null {
    const path = normalizeMemoryObservationPath(source?.path);
    if (!path) return null;
    const chunkIndex = source.chunkIndex;
    if (chunkIndex !== undefined && (!Number.isInteger(chunkIndex) || chunkIndex < 0)) return null;
    const score = Number.isFinite(source.score)
        ? source.score
        : Number.isFinite(fallbackScore) ? fallbackScore : undefined;
    return {
        path,
        ...(chunkIndex !== undefined ? { chunkIndex } : {}),
        ...(score !== undefined ? { score } : {}),
    };
}

function sourcesFromProjectedDocuments(documents: readonly MemorySearchDocument[]): ChatAgentSource[] {
    return documents.map((document) => ({ ...document.source }));
}

function projectMemorySourceRecords(
    records: readonly SourceRecord[],
    sources: readonly ChatAgentSource[],
): SourceRecord[] {
    const sourceByKey = new Map(sources.map((source) => [memorySourceKey(source), source]));
    const sourceByPath = new Map(sources.map((source) => [source.path, source]));
    const projected: SourceRecord[] = [];
    const seen = new Set<string>();
    for (const record of records) {
        const path = normalizeMemoryObservationPath(record.path);
        if (!path) continue;
        const source = record.chunkIndex === undefined
            ? sourceByPath.get(path)
            : sourceByKey.get(memorySourceKey({ path, chunkIndex: record.chunkIndex }));
        if (!source) continue;
        const key = memorySourceKey(source);
        if (seen.has(key)) continue;
        seen.add(key);
        projected.push({
            kind: "memory-reference",
            dedupKey: createSourceDedupKey(source.path),
            ...(typeof record.turnId === "string" ? { turnId: record.turnId } : {}),
            ...(typeof record.providerId === "string" ? { providerId: record.providerId } : {}),
            ...(typeof record.capabilityName === "string" ? { capabilityName: record.capabilityName } : {}),
            sourceBoundary: "memory",
            path: source.path,
            ...(source.score !== undefined ? { score: source.score } : {}),
            ...(source.chunkIndex !== undefined ? { chunkIndex: source.chunkIndex } : {}),
            citationEligible: true,
        });
    }
    return projected;
}

function memorySourceKey(source: ChatAgentSource): string {
    return `${source.path}#${source.chunkIndex ?? ""}`;
}

function normalizeMemoryObservationPath(path: unknown): string | null {
    if (typeof path !== "string") return null;
    const normalized = path.trim().replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+/g, "/");
    if (
        !normalized
        || !normalized.toLowerCase().endsWith(".md")
        || normalized.startsWith("/")
        || /^[A-Za-z]:\//.test(normalized)
        || normalized.split("/").some((segment) => !segment || segment === "..")
    ) return null;
    return normalized;
}

function getToolResultControlMetadata(
    result: ChatToolResult<unknown>,
    rawResult: ChatToolResult<unknown>,
): Record<string, unknown> {
    if (result.tool !== "search_memory" || !isSearchMemoryResult(result.content)) return {};
    const memory = result.content;
    const rawMemory = rawResult.tool === "search_memory" && isSearchMemoryResult(rawResult.content)
        ? rawResult.content
        : undefined;
    const documentCount = memory.documents.length;
    // Candidate excerpts are intentionally absent from the Provider projection.
    // Retain only their safe aggregate for the Host's same-source follow-up
    // policy, and never let raw control hints override an unavailable projection.
    const rawCandidateCount = Array.isArray(rawMemory?.candidates)
        ? rawMemory.candidates.length
        : 0;
    const candidateCount = memory.memoryEvidenceState === "unavailable"
        ? 0
        : rawCandidateCount;
    const hasAnswerableContent = memory.hasAnswerableContent ?? (memory.usedMemory && documentCount > 0);
    const rawNeedsSnippetFollowup = typeof rawMemory?.needsSnippetFollowup === "boolean"
        ? rawMemory.needsSnippetFollowup
        : undefined;
    const needsSnippetFollowup = memory.memoryEvidenceState !== "unavailable"
        && rawNeedsSnippetFollowup !== false
        && !hasAnswerableContent
        && candidateCount > 0;
    return {
        hitCount: documentCount,
        candidateCount,
        hasAnswerableContent,
        needsSnippetFollowup,
        memoryEvidenceState: memory.memoryEvidenceState
            ?? (hasAnswerableContent ? "evidence" : "none"),
        rerankVerdict: memory.rerankVerdict
            ?? (hasAnswerableContent ? "relevant" : "none_relevant"),
        needsMoreEvidence: memory.memoryEvidenceState === "unavailable"
            ? false
            : rawMemory?.needsMoreEvidence === true,
    };
}

function serializeToolObservation(result: ChatToolResult<unknown>): string {
    const closedActionEnvelope = result.ok && result.tool === "create_image"
        && result.resultFact?.kind === "accepted";
    const ghostObservation = result.tool === "prepare_ghost_post" && typeof result.content === "object" && result.content !== null
        ? (result.content as { status?: unknown }).status : undefined;
    const includeExecution = Boolean(result.recovery || (!result.ok && result.executionState)
        || (result.tool === "prepare_ghost_post" && result.executionState
            && (!result.ok || ghostObservation === "needs_attention" || ghostObservation === "outcome_unknown")));
    return safeStringify({
        tool: result.tool,
        status: result.ok ? "ok" : "unavailable",
        input: result.inputSummary,
        ...(result.ok ? { observation: result.content } : { error: result.error ?? "Tool unavailable.",
            ...(isChatToolFailureReason(result.failureReason) ? { failureReason: result.failureReason } : {}) }),
        ...(includeExecution && !closedActionEnvelope
            ? { execution: safeExecutionObservation(result) }
            : {}),
    });
}

function safeExecutionObservation(result: ChatToolResult<unknown>): {
    executionState?: NonNullable<ChatToolResult<unknown>["executionState"]>;
    recovery?: {
        code: string;
        allowedActions: NonNullable<ChatToolResult<unknown>["recovery"]>["allowedActions"];
        retryAfterMs?: number;
        codeTruncated?: true;
        completedParts?: string[];
        completedPartsOmitted?: number;
        remainingParts?: string[];
        remainingPartsOmitted?: number;
        partsTruncated?: true;
    };
} {
    const recovery = result.recovery;
    const control = projectPaAgentRecoveryControl(recovery);
    const completed = boundRecoveryParts(recovery?.completedParts);
    const remaining = boundRecoveryParts(recovery?.remainingParts);
    return {
        ...(result.executionState ? { executionState: result.executionState } : {}),
        ...(recovery && control ? {
            recovery: {
                ...control,
                ...(recovery.retryAfterMs !== undefined ? { retryAfterMs: recovery.retryAfterMs } : {}),
                ...(completed.parts !== undefined ? { completedParts: completed.parts } : {}),
                ...(completed.omitted ? { completedPartsOmitted: completed.omitted } : {}),
                ...(remaining.parts !== undefined ? { remainingParts: remaining.parts } : {}),
                ...(remaining.omitted ? { remainingPartsOmitted: remaining.omitted } : {}),
                ...(completed.truncated || remaining.truncated
                    ? { partsTruncated: true as const }
                    : {}),
            },
        } : {}),
    };
}

function boundRecoveryParts(parts: readonly string[] | undefined): {
    parts?: string[];
    omitted: number;
    truncated: boolean;
} {
    if (parts === undefined) return { omitted: 0, truncated: false };
    const bounded = parts.slice(0, MAX_EXECUTION_RECOVERY_PARTS).map(part =>
        part.slice(0, MAX_EXECUTION_RECOVERY_PART_CHARS));
    return {
        parts: bounded,
        omitted: Math.max(0, parts.length - bounded.length),
        truncated: parts.some(part => part.length > MAX_EXECUTION_RECOVERY_PART_CHARS),
    };
}

function buildContextUsed(
    result: ChatToolResult<unknown>,
    sourceRecords: SourceRecord[],
): ChatContextUsedItem[] {
    if (!result.ok) {
        return [createUnavailableContextUsed(result)];
    }
    if (result.tool === "search_memory") {
        return [createMemoryContextUsed(result)];
    }
    if (result.tool === "get_current_note_context") {
        return [createCurrentNoteContextUsed(result)];
    }
    if (result.tool === BUILTIN_WEB_SEARCH_TOOL_NAME) {
        return [createWebSearchContextUsed(result, sourceRecords)];
    }
    return [createReadOnlyToolContextUsed(result)];
}

function createMemoryContextUsed(result: ChatToolResult<unknown>): ChatContextUsedItem {
    const memory = isSearchMemoryResult(result.content) ? result.content : undefined;
    const sources = dedupeSources(result.sources);
    const sourceCount = sources.length;
    const citationEligible = sourceCount > 0
        && (memory?.memoryEvidenceState === "evidence" || memory?.memoryEvidenceState === "partial");
    return {
        category: "memory",
        label: "Selected Memory",
        detail: memory?.skipReason
            ?? (sourceCount === 1 ? "1 selected note" : `${sourceCount} selected notes`),
        sources,
        citationEligible,
        ...(citationEligible ? {} : { statusOnly: true }),
    };
}

function createCurrentNoteContextUsed(result: ChatToolResult<unknown>): ChatContextUsedItem {
    const currentNote = isCurrentNoteContextResult(result.content) ? result.content : undefined;
    return {
        category: "current-note",
        label: "Current note",
        detail: currentNote?.mode
            ? `Read-only current note context (${currentNote.mode})`
            : "Read-only current note context",
        sources: dedupeSources(result.sources),
        citationEligible: false,
    };
}

function createWebSearchContextUsed(
    result: ChatToolResult<unknown>,
    sourceRecords: SourceRecord[],
): ChatContextUsedItem {
    const webSourceCount = sourceRecords.filter((record) => record.kind === "web-source").length;
    return {
        category: "read-only-tool",
        label: "WebSearch",
        detail: webSourceCount === 1 ? "1 normalized web source" : `${webSourceCount} normalized web sources`,
        citationEligible: false,
        ...(webSourceCount === 0 ? { statusOnly: true } : {}),
    };
}

function createReadOnlyToolContextUsed(result: ChatToolResult<unknown>): ChatContextUsedItem {
    const info = getReadOnlyToolContextInfo(result.tool);
    return {
        ...info,
        sources: dedupeSources(result.sources),
        citationEligible: false,
        ...(isMemoryManagementToolName(result.tool) ? { statusOnly: true } : {}),
    };
}

function createUnavailableContextUsed(result: ChatToolResult<unknown>): ChatContextUsedItem {
    const info = getReadOnlyToolContextInfo(result.tool);
    return {
        category: "tool-unavailable",
        label: `${info.label} unavailable`,
        detail: result.error ?? "Tool was unavailable for this turn.",
        citationEligible: false,
        statusOnly: true,
    };
}

function isMemoryManagementToolName(tool: string): boolean {
    return tool === "get_memory_status" || tool === "query_memories" || tool === "get_memory_usage";
}

const READ_ONLY_TOOL_CONTEXT_INFO: Record<string, Pick<ChatContextUsedItem, "category" | "label" | "detail">> = {
    search_memory: {
        category: "memory",
        label: "Selected Memory",
        detail: "Memory search",
    },
    get_current_note_context: {
        category: "current-note",
        label: "Current note",
        detail: "Read-only current note context",
    },
    [BUILTIN_WEB_SEARCH_TOOL_NAME]: {
        category: "read-only-tool",
        label: "WebSearch",
        detail: "External web search",
    },
    search_vault_metadata: {
        category: "vault-metadata",
        label: "Vault metadata",
        detail: "Read-only metadata search results",
    },
    list_recent_notes: {
        category: "recent-notes",
        label: "Recent notes",
        detail: "Read-only recent note list",
    },
    read_note_outline: {
        category: "note-outline",
        label: "Note outline",
        detail: "Read-only note outline",
    },
    inspect_obsidian_note: {
        category: "read-only-tool",
        label: "Note structure",
        detail: "Read-only note structure, links/backlinks, tasks, and properties",
    },
    read_canvas_summary: {
        category: "read-only-tool",
        label: "Canvas structure",
        detail: "Read-only canvas structure",
    },
    search_vault_snippets: {
        category: "read-only-tool",
        label: "Note snippets",
        detail: "Bounded note snippet search results",
    },
    list_vault_tags: {
        category: "read-only-tool",
        label: "Vault tags",
        detail: "Read-only vault tag counts",
    },
    get_memory_status: {
        category: "memory",
        label: "Memory status",
        detail: "Read-only Memory status",
    },
    query_memories: {
        category: "memory",
        label: "Long-term Memory records",
        detail: "Read-only permitted Memory management records",
    },
    get_memory_usage: {
        category: "memory",
        label: "Memory usage evidence",
        detail: "Read-only Memory selection or dispatch evidence",
    },
    get_vault_insights: {
        category: "read-only-tool",
        label: "Existing vault observations",
        detail: "Saved aggregate observations with generation time and coverage",
    },
    query_saved_insights: {
        category: "read-only-tool",
        label: "Saved Insights",
        detail: "Read-only Saved Insight records and source references",
    },
    manage_saved_insight: {
        category: "read-only-tool",
        label: "Saved Insight action",
        detail: "Explicit save, Later, archive, or restore result",
    },
};

function getReadOnlyToolContextInfo(
    tool: string,
): Pick<ChatContextUsedItem, "category" | "label" | "detail"> {
    return READ_ONLY_TOOL_CONTEXT_INFO[tool] ?? {
        category: "read-only-tool",
        label: "Read-only tool",
        detail: `${tool} output`,
    };
}

function cloneSourceRecords(records: readonly SourceRecord[]): SourceRecord[] {
    return records.map(cloneSourceRecord);
}

function safeStringify(value: unknown): string {
    try {
        return JSON.stringify(value, null, 2);
    } catch {
        return String(value);
    }
}
