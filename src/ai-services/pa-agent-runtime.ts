
import type {
    AIUtils,
    NativeToolCallingValidation,
    QwenRequestOptions,
} from "./ai-utils";
import { resolvePaAgentModelBudgetFacts } from "./ai-utils";
import { PaAgentRunUsageLedger, type PaAgentUsageLedgerSnapshot } from './agent-usage-ledger';
import type { AiServiceHost, RetrievalOptimizationFlags } from "./AiServiceHost";
import type { MemoryMode } from "../memory-manager";
import { createAgentDebugLog, createAgentDebugPhaseInstanceId, createAgentEventDebugObserver, describeAgentError, traceAgentPhase } from './pa-agent-debug';
import type { AgentDebugCallScope, AgentDebugRunRecorder } from './agent-debug-port';
import { agentDebugError, agentDebugNow, createAgentDebugCall, observeAgentDebugCall,
    observeAgentDebugLifecycle, observeAgentDebugPhase, observeAgentDebugResponse, observeAgentDebugToolResult,
    beginAgentDebugResponsePhase, finishAgentDebugResponsePhase } from './agent-debug-observation';
import { getProviderAdmissionError, ProviderInputReprepareRequiredError } from './provider-admission-error';
import { allowsProviderInvokeFallback } from './provider-retry-policy';
import { resolveB125RetrievalOptimizationFlags } from "../retrieval-optimization-platform-policy";
import { clonePageletChatAttachment, createPageletChatHandoffContext, pageletChatHandoffSourceLifetimeIsCurrent, type PageletChatHandoffContext } from "./pagelet-handoff";
import { createPageletHistoryTool, READ_PAGELET_ATTACHMENT } from './pagelet-history-tool';
import { capturePageletSourceSnapshot, hashPageletContent } from "../pagelet/agent/anchor-snapshot";
import { validatePageletInputEvidence } from "../pagelet/agent/pagelet-agent-quality-gate";
import { stableHash } from "../pa/helpers";
import { MemorySearchTool } from "./memory-search-tool";
import { TaskSourceRun, historyInputLineage } from "./task-source-run";
import { isExplicitToolResultReuse } from "./observation-material-facts";
import { hasGhostPreparationRecoveryActions, isGhostOperationFacts, isGhostPreparationMessage,
    isGhostPreparationResult } from "./ghost-tool-receipt";
import { ImagePreacceptError } from '../chat/image-generation-types';
import { parseRunSourceSelection } from './chat-source-scope';
import { cloneInputLineage, completeInputLineage, sourceRecordsInputLineage,
    toGenerationInputLineage, unionInputLineages, unknownInputLineage,
    resolveWritingVersionInputLineage, writingVersionInputLineage,
    type InputLineage, type InputDependency } from './input-lineage';
import { WritingContextRun, writingContextObservation, type WritingContextRunHost } from "./writing-context-run";
import { createWritingContextCapability, GET_WRITING_CONTEXT } from "./writing-context-tool";
import { createWritingHistoryTool, type WritingHistoryHost, type WritingHistoryAdmission } from './writing-history-tool';
import { createImageStatusTool, isImageStatusObservation, type ImageStatusHost } from './image-status-tool';
import {
    createOperationsStatusTool,
    isOperationsStatusObservation,
    type OperationsStatusHost,
} from './operations-status-tool';
import { createTaskSourceConstrainedExecutor } from "./task-source-executor";
import { ChatMemoryRecoveryCoordinator } from "./retrieval-recovery-coordinator";
import type { RetrievalDiagnosticEventInput } from "./retrieval-diagnostics";
import {
    createPaAgentAnswerStreamPrompt,
    buildPaAgentFinalMessagesAsync,
    createOperationsPromptGuidance,
    formatCanonicalHostContext,
    formatSkillCatalog,
    formatToolObservations,
    formatToolObservationsAsync,
    measurePaAgentRequestEnvelopeAsync,
    estimatePaAgentTextTokensAsync,
    type PaAgentRequestEnvelopeEstimate,
} from "./pa-agent-prompts";
import { stringifyContextAsync } from './context/PaAgentContextSerialization';
import { projectPaAgentToolStatus, type PaAgentActionGroup } from "./pa-agent-action-history";
import { cloneActionStateBinding, cloneActionStates, collectPaAgentActionOwnerFacts, isSafeImageAcceptedObservation,
    isSafeImageFailureObservation, isSafeOperationsStagedObservation, selectPaAgentActionStateExplanationRules,
    collectActionStates, isSafeOperationsResultObservation, readOperationsResultObservation, isOperationsPreviewObservation,
    projectActionStates } from './pa-agent-result-facts';
import { cloneChatHostProvenance } from './chat-provenance';
import { historySummaryContentSteps, protectedHistorySourceIndexesSteps, type ColdWritingVersion } from './context/PaAgentHistoryContextPlan';
import { ChatOpenAI } from "@langchain/openai";
import {
    type ChatToolProviderSchema,
    createCurrentNoteContextTool,
    createInspectObsidianNoteTool,
    createListRecentNotesTool,
    createListVaultTagsTool,
    createReadCanvasSummaryTool,
    createReadNoteTool,
    createReadNoteOutlineTool,
    createSearchMemoryTool,
    createSearchVaultMetadataTool,
    createSearchVaultSnippetsTool,
    createQueryNotesTool,
    createCreateImageTool,
    createPrepareGhostPostTool,
    type CreateImageHostBinding,
    type GhostHostBinding,
    type ChatToolRegistryDefinition,
} from "./chat-tools";
import {
    AgentEventEmitter,
    TurnExecutionDeadline,
} from "./agent-runtime-primitives";
import { canReuseReadNoteSummary, PaAgentContextSummarizer,
    type PaAgentSummaryInvoke } from "./context/PaAgentContextSummarizer";
import {
    createPaAgentChatModelBudgetFacts,
    resolvePaAgentInputTokenLimit,
    resolvePaAgentPromptCharCeiling,
    type PaAgentChatContextWindow,
    type PaAgentModelBudgetFacts,
} from "./context/PaAgentContextBudget";
import { prepareContextSteps } from "./cooperative-task";
import { getPaAgentToolSummaryCandidates } from './context/PaAgentContextCompactor';
import { isCurrentHistorySummary, projectPaAgentSummaryActionStates,
    projectPaAgentRetainedActionFactsSteps, matchesPaAgentHistorySummaryPayloadSteps,
    type PaAgentContextSummaries, type PaAgentSummaryBindingSource, type PaAgentToolSummarySource } from "./context/PaAgentContextSummaryTypes";
import { chatHistoryImageMetadata } from "./chat-image-identity";
import { readChatHistoryTurnMetadata } from "./pa-agent-history";
import { cloneMessageImages, type MessageImage } from "../chat/image-types";
import {
    cloneGenerationInputBackgroundSources,
    cloneGenerationInputSnapshot,
    type GenerationInputBackgroundSources,
    type GenerationInputPageletSource,
    type GenerationInputSnapshot,
} from "./generation-input-snapshot";
import { CanonicalToLegacyEventAdapter } from "./pa-agent-stream-bridge";
import { readProviderCompletion, writingOutputInstruction, nativeWritingOutputInstruction, nativeWritingPreparationInstruction, nativeWritingOutputSchema, cloneChatWritingRequest, selectedWritingContext, isValidWritingContextHandle } from "./writing-output";
import { assertProviderCompletion, ProviderCompletionError, readProviderRefusal } from "./provider-result";
import { normalizeProviderToolCalls, type NormalizedProviderToolCall } from "./provider-tool-call-normalization";
import { REPORT_TASK_INCOMPLETE, taskIncompleteOutputSchema } from './pa-agent-task-outcome';
import { NativeWritingCallCollector } from "./native-writing-call";
import { ChatImageRequestScope, createResolveChatImagesTool, RESOLVE_CHAT_IMAGES } from "./image-request";
import { ChatImageRequestError, createChatImageProviderFailedError,
    isStructuredImageUnsupportedError, type ChatImageCapability } from "./image-capability";
import { formatInjectedContext, MEMORY_CONTEXT_MAX_CHARS } from "./context/PaAgentContextProjector";
import { WRITING_STYLE_MAX_CONTEXT_CHARS } from "../pa/writing-style";
import { BUNDLED_SKILL_RESOURCES } from "./bundled-skills";
import { CapabilityRegistry } from "./capability-registry";
import { createCoreToolCapabilities, createChatToolCapability } from "./capability-adapter";
import {
    createPaAgentCommandCapabilityScope,
    formatPaAgentCommandInvocationGuidance,
    paAgentCreateImageCommandDefinition,
    type PaAgentCommandCapabilityScope,
    type PaAgentCommandInvocation,
} from "./pa-agent-command";
import {
    agentResultToChatToolResult,
    type AgentCapability,
    type AgentCapabilityContext,
    type AgentRuntimePlatform,
    type CapabilityProvider,
} from "./capability-types";
import {
    PolicyEngine,
    type CapabilityPolicyDecision,
    type PolicyEngineOptions,
} from "./policy-engine";
import { createAbortError, isAbortError, throwIfAborted } from "./chat-utils";
import { clearPlatformTimeout, setPlatformTimeout, type PlatformTimeoutHandle } from '../platform-dom';
import {
    createProviderRequestScope,
} from "./obsidian-fetch";
import { errorMessage, escapeTaggedBoundary } from "./agent-utils";
import { LOAD_SKILL_TOOL_NAME, SkillContextProvider } from "./skill-context-provider";
import {
    createLoadToolsCapability,
    formatPaAgentToolDisclosureDirectory,
    isClosedLoadToolsResult,
    isClosedLoadToolsObservationText,
    isRejectedLoadToolsResult,
    PA_AGENT_LOAD_TOOLS_TOOL_NAME,
    projectLoadToolsExecutionResult,
    projectLoadToolsProviderTranscript,
    projectPaAgentToolDisclosure,
    type PaAgentToolDisclosureProjection,
} from "./pa-agent-tool-disclosure";
import { OperationsToolProvider } from "./operations/operations-tool-provider";
import {
    createOperationsStagingToolExecutor,
    type OperationsIntentExecutor,
    type OperationsIntentStager,
} from "./operations/operations-tool-executor";
import {
    CORE_WRITE_TOOL_NAMES,
    EXECUTE_OPERATIONS_TOOL_NAME,
} from "./operations/types";
import {
    PREPARING_MEMORY_RETRIEVAL_GUIDANCE,
    UNAVAILABLE_MEMORY_RETRIEVAL_GUIDANCE,
    chatToolResultToPaAgentToolExecutionResult,
    createPaAgentCapabilityToolExecutor,
    isAllowedHostToolCall,
    MemoryEvidenceRegistry,
} from "./pa-agent-host-tools";
import { createMemoryManagementTools } from "./memory-management-tools";
import { createConversationHistorySearchTool } from "./conversation-history-tool";
import { createAgentInsightTool } from "./agent-insight-tool";
import { createInsightReadTools } from "./insight-read-tools";
import { createInsightActionTool } from "./insight-action-tool";
import { createMemoryActionTool } from "./memory-action-tools";
import { parseMemoryManagementEvidence } from "./memory-management-evidence";
import { createExecuteCodeTool, EXECUTE_CODE_TIMEOUT_MS, EXECUTE_CODE_TOOL_NAME } from "./independent-computation/capability";
import {
    createExecuteObsidianCodeTool,
    EXECUTE_OBSIDIAN_CODE_TIMEOUT_MS,
    EXECUTE_OBSIDIAN_CODE_TOOL_NAME,
} from "./independent-computation/obsidian-code-capability";
import {
    createExecuteObsidianCodeRuntime,
    getSharedHostCallScheduler,
} from "./independent-computation/obsidian-code-runtime";
import {
    resolveObsidianResource,
    getReadSnapshot,
    resolveWorkspaceSnapshot,
    nativeOpenObsidianResource,
} from "./independent-computation/obsidian-resource-sdk";
import { createObsidianSdkReadCapabilities, createObsidianSdkStatusCapability,
    attachObsidianSdkGuidance } from "./independent-computation/obsidian-sdk-tool-definitions";
import { TaskSourceResourceIdentities } from "./task-source-resource-identities";
import {
    ConsoleDebugObserver,
    createActionExecutor,
    createSelfWriteRegistry,
    NOOP_DEBUG_OBSERVER,
    type ActionExecutor,
    type DebugObserver,
    type FsProbe,
    type PreviewRenderer,
    type SelfWriteRegistry,
    type WriteActionCapability,
} from "./write-action-framework";
import { createPaAgentHostPolicy } from './pa-agent-host-policy';
import { isLiveHostBatchPreflightRejection } from './pa-agent-preflight-facts';
import {
    PaAgentLoop,
    isProviderContextOverflow,
    type PaAgentLoopResult,
    type PaAgentModel,
    type PaAgentModelInput,
    type PaAgentModelStreamChunk,
    type PaAgentTurnLeaseProvider,
    type PaAgentToolExecutor,
} from "./pa-agent-loop";
import {
    PaAgentContextManager,
    PaAgentContextOverflowError,
    type PaAgentContextProjection,
    type PaAgentInjectedContext,
    type PaAgentProviderUsage,
} from "./context";
import type { BaseMessage } from "@langchain/core/messages";
import {
    createInitialAgentControlSnapshot,
    toolConstraintsFromAgentControlSnapshot,
} from "./pa-agent-control-policy";
import type {
    AgentEvent,
    LegacyAgentEvent,
    ChatAgentStatus,
    ChatMessage,
    PaAgentMessage,
} from "./chat-types";
import { isChatToolFailureReason } from './chat-types';

export type {
    AgentEvent,
    LegacyAgentEvent,
    ChatAgentIntent,
    ChatAgentSource,
    ChatAgentStatus,
    ChatContextItem,
    ChatContextUsedItem,
    ChatMessage,
    ChatPlannerAction,
    MemorySearchDocument,
    MemorySearchResult,
    SourceRecord,
} from "./chat-types";

export interface PaAgentRunOptions {
    prompt: string;
    /** Exact user-authored text before Chat appends capability instructions. */
    userText?: string;
    /** Host-provided actual lineage for an app-prefilled or explicitly sourced first request. */
    inputLineage?: import('./input-lineage').InputLineage;
    /** Chat-only Host snapshot; omission preserves standalone caller behavior. */
    runSourceSelection?: import('./chat-source-scope').RunSourceSelection;
    chatHistory?: ChatMessage[];
    images?: import("../chat/image-types").MessageImage[];
    imageAssetService?: import("../chat/image-assets").ImageAssetService;
    writingRequest?: import("./chat-types").ChatWritingRequest;
    writingContext?: import("./chat-types").ChatWritingContext;
    writingMaterialContext?: import("./chat-types").ChatWritingMaterialContext;
    /** Host-authorized candidates and semantic style reader; consumed only by the native candidate. */
    writingContextHost?: Omit<WritingContextRunHost, "runId" | "verifyImages">;
    writingHistoryHost?: Omit<WritingHistoryHost, 'admitVersion' | 'onObservation'> & { isSourceCurrent?: () => boolean };
    imageStatus?: ImageStatusHost & { conversationId: string };
    operationsStatus?: OperationsStatusHost & { conversationId: string };
    /** Host-owned model/conversation epoch; checked at physical dispatch. */
    isCurrent?: () => boolean;
    /** Existing or reserved Chat conversation identity; never fabricated for standalone runs. */
    conversationId?: string;
    /** Host-bound command identity; capability declarations alone grant no authority. */
    commandInvocation?: PaAgentCommandInvocation;
    /** Explicit app-owned command template; kept out of the raw user input channel. */
    commandGuidance?: string;
    /** Stable host-only identity and durable dispatch port for one user image request. */
    createImage?: CreateImageHostBinding;
    /** One explicit Chat publishing request; never inferred from skill content. */
    ghostPublishing?: GhostHostBinding;
    imageCapability?: { get: () => ChatImageCapability; onSuccess: () => void; onError: (error: unknown) => void };
    memoryMode: MemoryMode;
    /** Visible Pagelet evidence. It is context-only and never grants tool authority. */
    pageletHandoff?: PageletChatHandoffContext;
    signal?: AbortSignal;
    /** Operation admission for each provider/tool turn; never held across host recovery or user waiting. */
    turnLeaseProvider?: PaAgentTurnLeaseProvider;
    onStatus?: (status: ChatAgentStatus) => void;
}

export interface PaAgentContextUsageRoute {
    provider: string;
    model: string;
    baseURL: string;
}

export interface PaAgentContextUsageWindow {
    contextWindowTokens: number;
    windowSource: PaAgentChatContextWindow["windowSource"];
}

export type PaAgentContextUsageEvent =
    | {
        type: "request_start";
        conversationId?: string;
        runId: string;
        turnId: string;
        messageId?: string;
        attemptId: string;
        routeKey: string;
        route: PaAgentContextUsageRoute;
        contextWindow: PaAgentContextUsageWindow;
        estimatedPromptTokens: number;
        estimateMethod: string;
    }
    | {
        type: "request_success";
        conversationId?: string;
        runId: string;
        turnId: string;
        messageId?: string;
        attemptId: string;
        routeKey: string;
        route: PaAgentContextUsageRoute;
        contextWindow: PaAgentContextUsageWindow;
        inputTokens: number;
        measured: boolean;
    }
    | {
        type: "request_end";
        conversationId?: string;
        runId: string;
        turnId: string;
        messageId?: string;
        attemptId: string;
        routeKey: string;
        route: PaAgentContextUsageRoute;
        contextWindow: PaAgentContextUsageWindow;
        status: "failed" | "cancelled";
    };

export interface PaAgentStreamOptions extends PaAgentRunOptions {
    /** In-memory owner bindings, never persisted or supplied by a model. */
    coldWritingVersions?: ReadonlyMap<string, ColdWritingVersion>;
    protectedWritingVersionIds?: ReadonlySet<string>;
    /** Run-local request to compact after the provider rejected its context window. */
    recoveryRequested?: boolean;
    recoveryMaxPromptChars?: number;
    /** Explicit Chat ownership; standalone/background runs never inherit a global observer. */
    debugRecorder?: AgentDebugRunRecorder;
    /** Content-free, run-local accounting report for evaluation and diagnostics. */
    onUsageAccounting?: (snapshot: PaAgentUsageLedgerSnapshot) => void;
    /** Main-answer request usage for the ordinary Chat surface; auxiliary calls never report here. */
    onContextUsage?: (event: PaAgentContextUsageEvent) => void;
    /** Debug correlation with the service's pre-runtime lease wait. Never enters model input. */
    debugRequestId?: string;
    /** Host-only writing output selection. Production Chat enables native after B-135 validation. */
    writingOutputProtocol?: "native";
    /** Internal projection value, resolved from the run receipt rather than model input. */
    writingContextHandle?: string;
    /** Internal per-turn budget override. Never increases the normal history allowance. */
    historyBudgetChars?: number;
    qwenRequestOptions?: QwenRequestOptions;
    onLifecycleEvent?: (event: AgentEvent) => void;
    onCommittedFinalText?: (snapshot: string) => void;
    onEvent?: (event: LegacyAgentEvent) => void;
}

export interface PaAgentRuntimeOptions {
    /** Conversation-owned derived cache. A standalone runtime owns its own instance. */
    contextSummarizer?: PaAgentContextSummarizer;
    nativeToolPlanningInternalGate?: boolean;
    nativeToolCallingValidatedModels?: readonly NativeToolCallingValidation[];
    maxModelTurns?: number;
    maxWallClockMs?: number;
    finalizationReserveMs?: number;
    providerResponseDelivery?: 'incremental' | 'buffered';
    answerStreamMaxToolCalls?: number;
    answerStreamMaxObservationChars?: number;
    runtimePlatform?: AgentRuntimePlatform;
    additionalCapabilityProviders?: readonly CapabilityProvider[];
    skillContextProvider?: SkillContextProvider | null;
    /** Per-view Operations controller. Its presence enables staging, never direct writes. */
    operationsIntentController?: OperationsIntentStager;
    /** ChatService-owned execution wrapper; model arguments cannot supply this port. */
    operationsIntentExecutor?: OperationsIntentExecutor;
    /** Plugin-owned provider shared across surface-scoped Operations sessions. */
    operationsToolProvider?: OperationsToolProvider;
    /**
     * Write Action Framework v1 PolicyEngine parameters (SDD §4 + §5.1).
     *
     * Omit (chat runtime default) → PolicyEngine stays in strict chat mode
     * (kind="action" rejected; fixed domain tools retain narrow host ports).
     *
     * Provide `runKind: "review"` + `allowWrite: true` + an
     * `allowedActionPermissions` allowlist (e.g., `["local-filesystem-write"]`)
     * to unlock WriteActionCapability registration — used by Pagelet's
     * PaReviewRuntime caller.
     */
    policyOptions?: Pick<PolicyEngineOptions, "licenseTier" | "runKind" | "allowWrite" | "allowedActionPermissions">;
    /**
     * Write Action Framework v1 runtime wiring (SDD §5.2 + §5.3).
     *
     * Omit → the framework is inert; `kind="action"` tool calls fall through
     * to {@link CapabilityRegistry.execute} which will reject them per
     * PolicyEngine (default-deny). Chat runtime callers should NOT set this.
     *
     * Provide a {@link PreviewRenderer} to enable the 4-gate orchestrator:
     * toolExecutor dispatches `kind="action"` capabilities through
     * {@link ActionExecutor} (target-confinement → preview-confirmation →
     * stale-reread → executeWrite). `fsProbe` enables Gate 1 collision/folder
     * checks and Gate 3 snapshot drift detection; omit on platforms where the
     * vault adapter is unreachable. `debugObserver` defaults to
     * {@link ConsoleDebugObserver} when `plugin.settings.debug` is true,
     * otherwise {@link NOOP_DEBUG_OBSERVER}.
     */
    writeAction?: {
        previewRenderer: PreviewRenderer;
        fsProbe?: FsProbe;
        debugObserver?: DebugObserver;
    };
}

interface PaAgentStartupTiming {
    phase: string;
    elapsedMs: number;
    metadata?: Record<string, unknown>;
}

const MAX_TURN_WALL_CLOCK_MS = Number.POSITIVE_INFINITY;
const DEFAULT_FINALIZATION_RESERVE_MS = 15_000;
const MAX_CHAT_HISTORY_CHARS = 60_000;
const MAX_PA_AGENT_PROMPT_CHARS = 120_000;
const BASE_VAULT_READ_TOOL_NAMES = [
    "search_vault_metadata",
    "list_recent_notes",
    "read_note_outline",
    "inspect_obsidian_note",
    "read_canvas_summary",
    "search_vault_snippets",
    "list_vault_tags",
] as const;
// Keep this security admission explicit; adding a read tool to exposure alone
// must not make its errors source-free observations.
const SOURCE_FREE_VAULT_FAILURE_LABELS: ReadonlyMap<string, string> = new Map([
    ["search_vault_metadata", "Vault metadata unavailable"],
    ["search_vault_snippets", "Note snippets unavailable"],
    ["query_notes", "Read-only tool unavailable"],
    ["list_vault_tags", "Vault tags unavailable"],
    ["list_recent_notes", "Recent notes unavailable"],
    ["read_note", "Read-only tool unavailable"],
    ["read_note_outline", "Note outline unavailable"],
    ["inspect_obsidian_note", "Note structure unavailable"],
    ["read_canvas_summary", "Canvas structure unavailable"],
]);
const APPROVED_FIRST_TURN_READ_TOOL_NAMES = [
    "search_memory",
    "search_conversations",
    "manage_agent_insight",
    "get_memory_status",
    "query_memories",
    "get_memory_usage",
    "get_vault_insights",
    "query_saved_insights",
    "get_current_note_context",
    "query_notes",
    "read_note",
    ...BASE_VAULT_READ_TOOL_NAMES,
    "webSearch",
] as const;
const NOTE_SOURCE_TOOL_NAMES = [
    'search_memory', 'get_memory_status', 'query_memories', 'get_memory_usage',
    'search_conversations', 'manage_memory', 'manage_agent_insight', 'get_vault_insights', 'query_saved_insights', 'manage_saved_insight',
    'get_current_note_context', 'query_notes', 'read_note', ...BASE_VAULT_READ_TOOL_NAMES,
] as const;

class OperationsTurnPolicyEngine extends PolicyEngine {
    private actionsAllowedForTurn = false;

    constructor(options: PolicyEngineOptions, private readonly isEnabled: () => boolean) {
        super(options);
    }

    private allowsAction(capability: AgentCapability): boolean {
        return this.actionsAllowedForTurn && this.isEnabled()
            && (CORE_WRITE_TOOL_NAMES as readonly string[])
                .concat(EXECUTE_OPERATIONS_TOOL_NAME)
                .some((name) => name === capability.name);
    }

    setActionsAllowedForTurn(allowed: boolean): void {
        this.actionsAllowedForTurn = allowed;
    }

    override canExport(capability: AgentCapability): CapabilityPolicyDecision {
        if (capability.kind === "action" && !this.allowsAction(capability)) {
            return { allowed: false, reason: "Operations core actions require an available host and staging controller" };
        }
        return super.canExport(capability);
    }

    override canExecute(capability: AgentCapability): CapabilityPolicyDecision {
        if (capability.kind === "action" && !this.allowsAction(capability)) {
            return { allowed: false, reason: "Operations core actions require an available host and staging controller" };
        }
        return super.canExecute(capability);
    }
}

function resolveChatOperationsPolicyOptions(
    options: PaAgentRuntimeOptions,
): { eligible: boolean; policyOptions?: PolicyEngineOptions } {
    const policyOptions = options.policyOptions;
    const runKind = policyOptions?.runKind;
    const allowedActionPermissions = policyOptions?.allowedActionPermissions;
        const eligible = Boolean(options.operationsIntentController && options.operationsIntentExecutor)
        && (runKind === undefined || runKind === "chat-with-actions")
        && policyOptions?.allowWrite !== false
        && (
            allowedActionPermissions === undefined
            || allowedActionPermissions.includes("local-filesystem-write")
        );
    if (!eligible) return { eligible: false, ...(policyOptions ? { policyOptions } : {}) };
    return {
        eligible: true,
        policyOptions: {
            ...policyOptions,
            runKind: "chat-with-actions",
            allowWrite: policyOptions?.allowWrite ?? true,
            allowedActionPermissions: allowedActionPermissions ?? ["local-filesystem-write"],
        },
    };
}
export const canFallbackToNonStreaming = (
    error: unknown,
    receivedAnyVisibleOutput: boolean,
    signal?: AbortSignal,
    canReprepareInput = false,
): boolean => {
    if (receivedAnyVisibleOutput) return false;
    const admission = getProviderAdmissionError(error);
    // A stale serialized projection is a local boundary fact; fresh Host input may
    // still make invoke safe even when the transport wrapper looks nonretryable.
    if (admission) {
        return canReprepareInput && admission instanceof ProviderInputReprepareRequiredError;
    }
    return allowsProviderInvokeFallback(error)
        && !(error instanceof PaAgentContextOverflowError)
        && !isProviderContextOverflow(error)
        && !(error instanceof ChatImageRequestError)
        && !isStructuredImageUnsupportedError(error)
        && !(error instanceof ProviderCompletionError)
        && !isAbortError(error, signal);
};

export interface NativeToolCallCandidate {
    id?: string;
    name: string;
    input: unknown;
    index?: number;
}

export type NativeToolCallParseResult =
    | { ok: true; calls: NativeToolCallCandidate[] }
    | { ok: false; calls: []; reason: string };

interface NativeToolBindableModel {
    bindTools(tools: unknown[]): NativeToolRunnable;
}

interface NativeToolRunnable {
    invoke(input: unknown, options?: { signal?: AbortSignal }): Promise<unknown>;
}

type MaybePromise<T> = T | PromiseLike<T>;

interface NativeToolStreamingRunnable {
    stream(input: unknown, options?: { signal?: AbortSignal }): MaybePromise<AsyncIterable<unknown>>;
}

interface NativeToolStreamingAndInvocableRunnable extends NativeToolStreamingRunnable {
    invoke(input: unknown, options?: { signal?: AbortSignal }): Promise<unknown>;
}

export type StreamWithInvokeFallbackReason = "stream_setup_failed" | "stream_iteration_failed";

export function parseNativeToolCallsFromModelResponse(response: unknown): NativeToolCallParseResult {
    const value = asRecord(response);
    if (!value) {
        return { ok: true, calls: [] };
    }

    const directCalls = parseNativeToolCallArray(value.tool_calls, "tool_calls");
    if (!directCalls.ok || directCalls.calls.length > 0) {
        return directCalls;
    }

    const additionalKwargs = asRecord(value.additional_kwargs);
    const openaiCalls = parseNativeToolCallArray(additionalKwargs?.tool_calls, "additional_kwargs.tool_calls");
    if (!openaiCalls.ok || openaiCalls.calls.length > 0) {
        return openaiCalls;
    }

    return parseNativeToolCallChunks(value.tool_call_chunks);
}

function parseNativeToolCallArray(value: unknown, source: string): NativeToolCallParseResult {
    if (!Array.isArray(value)) {
        return { ok: true, calls: [] };
    }

    const calls: NativeToolCallCandidate[] = [];
    for (const entry of value) {
        const record = asRecord(entry);
        const functionRecord = asRecord(record?.function);
        const name = readNativeToolCallName(record, functionRecord);
        if (!name) {
            return {
                ok: false,
                calls: [],
                reason: `${source} contained a tool call without a function name.`,
            };
        }

        const input = parseNativeToolCallInput(
            record?.args ?? record?.arguments ?? functionRecord?.arguments,
            source,
        );
        if (!input.ok) {
            return input;
        }

        calls.push({
            id: typeof record?.id === "string" && record.id.trim() ? record.id.trim() : undefined,
            name,
            input: input.value,
            index: typeof record?.index === "number" ? record.index : undefined,
        });
    }

    return { ok: true, calls };
}

function parseNativeToolCallChunks(value: unknown): NativeToolCallParseResult {
    if (!Array.isArray(value)) {
        return { ok: true, calls: [] };
    }

    const groups = new Map<string, {
        id?: string;
        name?: string;
        index?: number;
        argsParts: string[];
        objectInput?: unknown;
    }>();
    let lastKey: string | undefined;
    value.forEach((entry, order) => {
        const record = asRecord(entry);
        const id = typeof record?.id === "string" && record.id.trim() ? record.id.trim() : undefined;
        const index = typeof record?.index === "number" ? record.index : undefined;
        const functionRecord = asRecord(record?.function);
        const name = readNativeToolCallName(record, functionRecord);
        const rawArgs = record?.args ?? record?.arguments ?? functionRecord?.arguments;
        const key = id
            ?? (index === undefined
                ? (!name && lastKey && typeof rawArgs === "string" ? lastKey : `order:${order}`)
                : `index:${index}`);
        const group = groups.get(key) ?? {
            id,
            index,
            argsParts: [],
        };
        if (name) {
            group.name = name;
        }
        if (typeof rawArgs === "string") {
            group.argsParts.push(rawArgs);
        } else if (rawArgs !== undefined && rawArgs !== null && rawArgs !== "") {
            group.objectInput = rawArgs;
        }
        groups.set(key, group);
        lastKey = key;
    });

    const calls: NativeToolCallCandidate[] = [];
    for (const group of groups.values()) {
        if (!group.name) {
            return {
                ok: false,
                calls: [],
                reason: "tool_call_chunks contained a tool call without a function name.",
            };
        }
        const input = parseNativeToolCallInput(
            group.objectInput ?? group.argsParts.join(""),
            "tool_call_chunks",
        );
        if (!input.ok) {
            return input;
        }

        calls.push({
            id: group.id,
            name: group.name,
            input: input.value,
            index: group.index,
        });
    }

    calls.sort((a, b) => (a.index ?? Number.MAX_SAFE_INTEGER) - (b.index ?? Number.MAX_SAFE_INTEGER));
    return { ok: true, calls };
}

function readNativeToolCallName(
    record: Record<string, unknown> | undefined,
    functionRecord: Record<string, unknown> | undefined,
): string {
    const directName = typeof record?.name === "string" ? record.name.trim() : "";
    if (directName) return directName;
    return typeof functionRecord?.name === "string" ? functionRecord.name.trim() : "";
}

function parseNativeToolCallInput(
    value: unknown,
    source: string,
): { ok: true; value: unknown } | { ok: false; calls: []; reason: string } {
    if (value === undefined || value === null || value === "") {
        return { ok: true, value: {} };
    }

    if (typeof value === "string") {
        try {
            const parsed = JSON.parse(value) as unknown;
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
                return { ok: true, value: parsed };
            }
        } catch {
            // Fall through to the bounded fallback reason below.
        }
        return {
            ok: false,
            calls: [],
            reason: `${source} contained incomplete or invalid JSON arguments.`,
        };
    }

    if (value && typeof value === "object" && !Array.isArray(value)) {
        return { ok: true, value };
    }

    return {
        ok: false,
        calls: [],
        reason: `${source} contained non-object tool arguments.`,
    };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
    return value && typeof value === "object" && !Array.isArray(value)
        ? value as Record<string, unknown>
        : undefined;
}

const GHOST_STATUS_MESSAGES = {
    prepared: "A draft or restoration preview is prepared. Check its publishing card and preview; publication has not been confirmed.",
    needs_attention_owned: "Preparation needs attention. Check its publishing card before continuing; publication has not been confirmed.",
    needs_attention_unowned: "Preparation needs attention. Follow verified Host attention facts before continuing; publication has not been confirmed.",
    outcome_unknown: "The preparation result needs verification in its publishing card. Do not repeat the request or claim it is published.",
} as const;
const GHOST_ADMISSION_RECOVERY = {
    ghost_request_required: { message: "The structured Ghost target is missing, invalid, or ambiguous. Correct the target from the user's request; no preparation was started.", actions: ["correct_input"] },
    ghost_target_missing: { message: "The structured Ghost target is missing, invalid, or ambiguous. Correct the target from the user's request; no preparation was started.", actions: ["correct_input"] },
    ghost_target_ambiguous: { message: "The structured Ghost target is missing, invalid, or ambiguous. Correct the target from the user's request; no preparation was started.", actions: ["correct_input"] },
    ghost_source_unavailable: { message: "The Ghost source is unavailable or not authorized for this request. Ask the user; do not select another target to bypass admission.", actions: ["needs_user"] },
    ghost_request_stale: { message: "The Ghost request or its source guard is no longer current. Start from the current user request; no preparation was started.", actions: ["none"] },
    ghost_source_guard_missing: { message: "The Ghost request or its source guard is no longer current. Start from the current user request; no preparation was started.", actions: ["none"] },
} as const;
const GHOST_UNKNOWN_RECOVERY = {
    ghost_preparation_outcome_unknown: { message: "The preparation result is unknown. Preserve the Ghost operation identity; this receipt allows a sequential retry by the same authorized request. Do not claim publication.", actions: ["retry", "needs_user"] },
} as const;

/** B153 publishes only a closed Host status, never article content or remote addresses. */
function isSafeGhostPublishingStatusObservation(
    message: Extract<PaAgentMessage, { role: "toolResult" }>,
    envelope: Record<string, unknown>,
): boolean {
    if (message.toolName !== "prepare_ghost_post"
        || envelope.input !== "prepare" && envelope.input !== "restore") return false;
    const fact = message.content.resultFact;
    const metadata = message.content.metadata;
    const contextRecord = asRecord(message.content.contextUsed?.[0]);
    if (message.content.sourceRecords?.length || message.content.contextUsed?.length !== 1
        || metadata?.tool !== message.toolName || metadata.inputSummary !== envelope.input
        || metadata.sourceRecordCount !== 0) return false;

    if (message.isError) {
        const error = envelope.error;
        const execution = asRecord(envelope.execution);
        const executionState = execution?.executionState;
        const executionRecovery = asRecord(execution?.recovery);
        const recovery = asRecord(metadata?.recovery);
        const recoveryCode = typeof recovery?.code === "string" ? recovery.code : undefined;
        const expectedAdmission = recoveryCode !== undefined
            ? GHOST_ADMISSION_RECOVERY[recoveryCode as keyof typeof GHOST_ADMISSION_RECOVERY]
            : undefined;
        const expectedUnknown = recoveryCode !== undefined
            ? GHOST_UNKNOWN_RECOVERY[recoveryCode as keyof typeof GHOST_UNKNOWN_RECOVERY]
            : undefined;
        const expected = expectedAdmission ?? expectedUnknown;
        const allowedActions = Array.isArray(recovery?.allowedActions) ? recovery.allowedActions : undefined;
        return metadata.outcome === "recoverable_error" && metadata.ok === false
            && envelope.status === "unavailable" && expected !== undefined
            && error === expected.message
            && metadata.executionState === (expectedAdmission ? "not_started" : "acceptance_unknown")
            && JSON.stringify(allowedActions) === JSON.stringify(expected.actions)
            && executionState === metadata.executionState
            && executionRecovery?.code === recoveryCode
            && JSON.stringify(executionRecovery?.allowedActions) === JSON.stringify(allowedActions)
            && metadata.unavailableReason === undefined
            && message.content.previewText === error
            && hasOnlyKeys(envelope, ["tool", "status", "input", "error", "execution"])
            && hasOnlyKeys(execution, ["executionState", "recovery"])
            && hasOnlyKeys(contextRecord, ["category", "label", "detail", "citationEligible", "statusOnly"])
            && contextRecord?.category === "tool-unavailable"
            && contextRecord.label === "Read-only tool unavailable"
            && contextRecord.detail === error
            && contextRecord.citationEligible === false && contextRecord.statusOnly === true;
    }

    const observation = asRecord(envelope.observation);
    const execution = asRecord(envelope.execution);
    const executionState = execution?.executionState;
    const executionRecovery = asRecord(execution?.recovery);
    if (metadata.outcome !== "success" || metadata.ok !== true || envelope.status !== "ok"
        || !hasOnlyKeys(envelope, execution ? ["tool", "status", "input", "observation", "execution"]
            : ["tool", "status", "input", "observation"])
        || message.content.previewText !== message.content.promptText) return false;
    const operationId = observation?.operationId;
    const validOperationId = typeof operationId === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(operationId);
    if (!observation) return false;
    const metadataRecovery = asRecord(metadata.recovery);
    const actualExecutionState = executionState ?? metadata.executionState;
    const isCurrentReceipt = isGhostPreparationMessage(observation.status, actualExecutionState, observation.message, observation.failureReason, observation.facts);
    if (observation.failureReason !== undefined && !isCurrentReceipt) return false;
    const expectedExecutionState = isCurrentReceipt ? actualExecutionState
        : observation.status === "prepared" ? "succeeded" : "acceptance_unknown";
    if (executionState !== undefined && executionState !== expectedExecutionState) return false;
    if (execution) {
        if (!hasOnlyKeys(execution, executionRecovery ? ["executionState", "recovery"] : ["executionState"])
            || executionState !== metadata.executionState) return false;
        if (observation.status === "prepared" ? executionRecovery !== undefined
            : executionRecovery?.code !== metadataRecovery?.code
                || JSON.stringify(executionRecovery?.allowedActions)
                    !== JSON.stringify(metadataRecovery?.allowedActions)) return false;
    } else if (observation.status !== "prepared"
        || metadata.executionState !== expectedExecutionState) return false;
    if (isCurrentReceipt && observation.status !== "prepared"
        && (executionRecovery?.code !== (observation.status === "outcome_unknown"
            ? "ghost_preparation_outcome_unknown" : "ghost_attention_required")
            || !hasGhostPreparationRecoveryActions(observation.status, actualExecutionState,
                observation.failureReason, observation.facts, executionRecovery?.allowedActions))) return false;
    if (!observation || !hasOnlyKeys(observation, ["status", "operationId", "message", "failureReason", "facts"])
        || observation.facts !== undefined && !isGhostOperationFacts(observation.facts)
        || !isCurrentReceipt && observation.message !== (observation.status === "prepared" ? GHOST_STATUS_MESSAGES.prepared
            : observation.status === "outcome_unknown" ? GHOST_STATUS_MESSAGES.outcome_unknown
                : observation.status === "needs_attention"
                    ? validOperationId ? GHOST_STATUS_MESSAGES.needs_attention_owned
                        : operationId === undefined ? GHOST_STATUS_MESSAGES.needs_attention_unowned : undefined
                    : undefined)) return false;
    if (!hasOnlyKeys(contextRecord, ["category", "label", "detail", "sources", "citationEligible"])
        || contextRecord?.category !== "read-only-tool" || contextRecord.label !== "Read-only tool"
        || contextRecord.detail !== "prepare_ghost_post output" || !emptyArray(contextRecord.sources)
        || contextRecord.citationEligible !== false) return false;
    if (observation.status === "prepared") {
        return validOperationId && fact?.kind === "approval_pending" && fact.intentId === operationId;
    }
    if (observation.status === "needs_attention") {
        if (isCurrentReceipt && actualExecutionState === "succeeded") {
            return validOperationId && fact?.kind === "approval_pending" && fact.intentId === operationId;
        }
        if (fact?.kind === "unknown") {
            return !isCurrentReceipt && validOperationId && fact.operationId === operationId;
        }
        // Older source-free observations remain readable; only the typed owned
        // operation above can establish an action state for later Host updates.
        return (operationId === undefined || validOperationId)
            && fact?.kind === "unavailable" && fact.capability === message.toolName
            && fact.reason === "ghost_attention_required";
    }
    return observation.status === "outcome_unknown" && validOperationId
        && fact?.kind === "unknown" && fact.operationId === operationId;
}

function hasMatchingFailureReason(envelope: Record<string, unknown>, metadata?: Record<string, unknown>): boolean {
    if (envelope.failureReason === undefined && metadata?.failureReason === undefined) return true;
    return isChatToolFailureReason(envelope.failureReason) && envelope.failureReason === metadata?.failureReason;
}

/** Empty searches and standard read-only failures have no path receipts.
 * Admit only owner-classified observations with closed, source-free provider text. */
function isSafeExecuteCodeObservation(
    message: Extract<PaAgentMessage, { role: "toolResult" }>,
    envelope: Record<string, unknown>,
): boolean {
    if (message.content.sourceRecords?.length || message.content.contextUsed?.length !== 1) return false;
    if (typeof envelope.input !== "string" || !/^code:\d+ chars$/.test(envelope.input)) return false;
    const contextUsed = asRecord(message.content.contextUsed?.[0]);
    if (message.isError) {
        const fact = message.content.resultFact;
        const metadata = message.content.metadata;
        return metadata?.outcome === "recoverable_error"
            && metadata.ok === false
            && metadata.tool === EXECUTE_CODE_TOOL_NAME
            && metadata.inputSummary === envelope.input
            && metadata.sourceRecordCount === 0
            && metadata.contextUsedCount === 1
            && metadata.executionState === "failed"
            && (metadata.failureReason === "timeout" || metadata.failureReason === "adapter_error")
            && metadata.failureReason === envelope.failureReason
            && fact?.kind === "unavailable"
            && fact.capability === EXECUTE_CODE_TOOL_NAME
            && fact.reason === "tool_unavailable"
            && envelope.status === "unavailable"
            && typeof envelope.error === "string"
            && envelope.error.length > 0
            && contextUsed?.category === "tool-unavailable"
            && contextUsed.label === "Read-only tool unavailable"
            && contextUsed.detail === envelope.error
            && contextUsed.citationEligible === false
            && contextUsed.statusOnly === true
            && emptyArray(contextUsed.sources)
            && hasOnlyKeys(envelope, ["tool", "status", "input", "error", "failureReason"]);
    }

    const observation = asRecord(envelope.observation);
    if (message.content.metadata?.outcome !== "success"
        || message.content.metadata.ok !== true
        || message.content.metadata.tool !== EXECUTE_CODE_TOOL_NAME
        || message.content.metadata.inputSummary !== envelope.input
        || message.content.metadata.sourceRecordCount !== 0
        || message.content.metadata.contextUsedCount !== 1
        || envelope.status !== "ok"
        || !hasOnlyKeys(envelope, ["tool", "status", "input", "observation"])
        || !observation
        || !hasOnlyKeys(observation, ["value", "output", "calls", "storeWrites"])
        || !emptyArray(observation.calls)
        || contextUsed?.category !== "read-only-tool"
        || contextUsed.label !== "Read-only tool"
        || contextUsed.detail !== "execute_code output"
        || contextUsed.citationEligible !== false
        || !emptyArray(contextUsed.sources)) return false;
    const outputs = observation.output;
    if (!Array.isArray(outputs)) return false;
    return outputs.every(item => {
        const text = asRecord(item);
        return text !== undefined
            && hasOnlyKeys(text, ["type", "text", "console"])
            && text.type === "text"
            && typeof text.text === "string"
            && (text.console === undefined || text.console === true);
    });
}

export function isSafeSourceFreeToolObservation(
    message: Extract<PaAgentMessage, { role: "toolResult" }>,
): boolean {
    if (message.toolName === 'create_image') return isSafeImageAcceptedObservation(message) || isSafeImageFailureObservation(message);
    if (isSafeOperationsStagedObservation(message)) return true;
    if (message.content.sourceRecords?.length || !message.content.includeInNextPrompt) return false;
    let envelope: Record<string, unknown> | undefined;
    try { envelope = asRecord(JSON.parse(message.content.promptText)); } catch { return false; }
    if (!envelope || envelope.tool !== message.toolName || typeof envelope.input !== "string") return false;
    if (message.toolName === "prepare_ghost_post") return isSafeGhostPublishingStatusObservation(message, envelope);
    if (message.toolName === EXECUTE_CODE_TOOL_NAME) return isSafeExecuteCodeObservation(message, envelope);

    const fact = message.content.resultFact;
    const expectedVaultFailureLabel = SOURCE_FREE_VAULT_FAILURE_LABELS.get(message.toolName);
    if (expectedVaultFailureLabel && message.isError
        && message.content.metadata?.outcome === "recoverable_error") {
        const contextUsed = message.content.contextUsed;
        const statusContext = asRecord(contextUsed?.[0]);
        return fact?.kind === "unavailable" && fact.capability === message.toolName
            && fact.reason === "tool_unavailable"
            && contextUsed?.length === 1
            && hasOnlyKeys(statusContext, ["category", "label", "detail", "citationEligible", "statusOnly"])
            && statusContext?.category === "tool-unavailable"
            && statusContext.label === expectedVaultFailureLabel
            && statusContext.detail === "Read-only tool was unavailable."
            && statusContext.citationEligible === false && statusContext.statusOnly === true
            && message.content.previewText === "Read-only tool was unavailable."
            && message.content.metadata.tool === message.toolName
            && message.content.metadata.inputSummary === "execution failed"
            && message.content.metadata.ok === false
            && message.content.metadata.sourceRecordCount === 0
            && message.content.metadata.contextUsedCount === 1
            && (message.content.metadata.unavailableReason === undefined
                || message.content.metadata.unavailableReason === "Read-only tool was unavailable.")
            && message.content.metadata.vaultObservationEvidence === undefined
            && message.content.metadata.vaultObservationContractVersion === undefined
            && hasOnlyKeys(envelope, ["tool", "status", "input", "error", "failureReason"])
            && hasMatchingFailureReason(envelope, message.content.metadata)
            && envelope.status === "unavailable" && envelope.input === "execution failed"
            && envelope.error === "Read-only tool was unavailable.";
    }

    if (message.toolName === "search_memory" && message.isError
        && message.content.metadata?.outcome === "recoverable_error") {
        return hasOnlyKeys(envelope, ["tool", "status", "input", "error", "failureReason"])
            && hasMatchingFailureReason(envelope, message.content.metadata)
            && envelope.status === "unavailable" && envelope.input === "execution failed"
            && envelope.error === "Read-only tool was unavailable.";
    }

    if (message.toolName === "search_memory" && !message.isError
        && message.content.metadata?.outcome === "success"
        && fact?.kind === "unavailable" && fact.capability === "search_memory"
        && fact.reason === "memory_evidence_unavailable" && envelope.status === "ok"
        && hasOnlyKeys(envelope, ["tool", "status", "input", "observation"])) {
        const observation = asRecord(envelope.observation);
        return hasOnlyKeys(observation, ["query", "documents", "sources", "hasAnswerableContent",
            "memoryEvidenceState", "rerankVerdict", "retrievalGuidance"])
            && observation?.query === envelope.input && emptyArray(observation.documents)
            && emptyArray(observation.sources) && observation.hasAnswerableContent === false
            && observation.memoryEvidenceState === "unavailable"
            && (observation.rerankVerdict === "relevant" || observation.rerankVerdict === "none_relevant")
            && (observation.retrievalGuidance === undefined
                || observation.retrievalGuidance === "Memory evidence is currently unavailable; do not infer note content."
                || observation.retrievalGuidance === UNAVAILABLE_MEMORY_RETRIEVAL_GUIDANCE
                || observation.retrievalGuidance === PREPARING_MEMORY_RETRIEVAL_GUIDANCE);
    }
    const reusedWithLineage = isExplicitToolResultReuse(message) && message.inputLineage?.completeness === "complete";
    if (message.isError || (message.content.metadata?.outcome !== "success" && !reusedWithLineage)
        || fact?.kind !== "no_match" || envelope.status !== "ok"
        || !hasOnlyKeys(envelope, ["tool", "status", "input", "observation"])) return false;
    const observation = asRecord(envelope.observation);
    if (!observation) return false;

    if (message.toolName === "search_vault_metadata" && fact.search === "metadata") {
        const legacyFormat = Object.keys(observation).length === 2
            && hasOnlyKeys(observation, ["query", "matches"]);
        const completeFormat = Object.keys(observation).length === 5
            && hasOnlyKeys(observation,
                ["query", "matches", "matchCount", "matchCountKind", "coverage"]);
        const coverage = asRecord(observation.coverage);
        return (legacyFormat || completeFormat)
            && typeof observation.query === "string" && emptyArray(observation.matches)
            && (!completeFormat
                || observation.matchCount === 0 && observation.matchCountKind === "exact"
                    && coverage?.state === "complete"
                    && hasOnlyKeys(coverage, ["state", "scannedPermittedNotes", "evaluatedCandidates"])
                    && isCount(coverage.scannedPermittedNotes)
                    && isCount(coverage.evaluatedCandidates));
    }
    if (message.toolName === "query_notes" && fact.search === "metadata"
        && message.content.metadata?.vaultObservationContractVersion === 1) {
        const coverage = asRecord(observation.coverage);
        return hasOnlyKeys(observation, ["query", "matches", "matchCount", "matchCountKind", "sort", "coverage"])
            && isSafeQueryNotesQuery(observation.query) && isSafeQueryNotesSort(observation.sort)
            && emptyArray(observation.matches) && observation.matchCount === 0
            && observation.matchCountKind === "exact" && coverage?.state === "complete"
            && hasOnlyKeys(coverage, ["state", "scannedPermittedNotes", "evaluatedCandidates",
                "candidateCapExceeded", "projectionBudgetExceeded", "cacheUnknown"])
            && isCount(coverage.scannedPermittedNotes) && isCount(coverage.evaluatedCandidates)
            && coverage.candidateCapExceeded === undefined
            && coverage.projectionBudgetExceeded === undefined && coverage.cacheUnknown === undefined;
    }
    if (message.toolName === "search_vault_snippets" && fact.search === "snippet"
        && message.content.metadata?.vaultObservationContractVersion === 1) {
        const coverage = asRecord(observation.coverage);
        const page = asRecord(observation.page);
        const quoteCoverage = asRecord(observation.quoteCoverage);
        const legacyPageFormat = Object.prototype.hasOwnProperty.call(observation, "page");
        return hasOnlyKeys(observation, ["kind", "query", "scope", "part", "caseSensitive",
            "mode", "matches", "matchCount", "matchCountKind", "quoteCount", "quoteCoverage",
            "page", "coverage", "scannedFiles", "scannedBytes", "consideredFiles",
            "skippedFiles", "truncated", "omittedCount"])
            && observation.kind === "vault-snippets" && typeof observation.query === "string"
            && (observation.scope === undefined || typeof observation.scope === "string")
            && (observation.part === "body" || observation.part === "properties"
                || observation.part === "all")
            && typeof observation.caseSensitive === "boolean"
            && (observation.mode === undefined
                ? observation.quoteCount === undefined && observation.quoteCoverage === undefined
                : observation.mode === "quotes"
                    && observation.quoteCount === 0
                    && quoteCoverage !== undefined
                    && hasOnlyKeys(quoteCoverage, ["state", "returnedNotes", "quotedNotes"])
                    && quoteCoverage.state === "complete"
                    && quoteCoverage.returnedNotes === 0 && quoteCoverage.quotedNotes === 0)
            && emptyArray(observation.matches) && observation.matchCount === 0
            && observation.matchCountKind === "exact" && coverage?.state === "complete"
            && hasOnlyKeys(coverage, ["state", "scannedPermittedNotes", "evaluatedCandidates",
                "readNotes", "readBytes", "evaluatedBytes", "skippedFiles",
                "candidateCapExceeded", "fileCapExceeded", "byteCapExceeded", "unknownFileSize"])
            && ["scannedPermittedNotes", "evaluatedCandidates", "readNotes", "readBytes",
                "evaluatedBytes"].every(key => isCount(coverage[key]))
            && ["skippedFiles", "candidateCapExceeded", "fileCapExceeded", "byteCapExceeded",
                "unknownFileSize"].every(key => coverage[key] === undefined)
            && (!legacyPageFormat
                || page !== undefined && hasOnlyKeys(page, ["startIndex", "returnedCount", "requestedLimit", "hasMore",
                    "outputBudgetExceeded"])
                    && page.startIndex === 0 && page.returnedCount === 0
                    && isCount(page.requestedLimit) && page.requestedLimit > 0
                    && page.hasMore === false && page.outputBudgetExceeded === undefined)
            && ["scannedFiles", "scannedBytes", "consideredFiles", "skippedFiles",
                "omittedCount"].every(key => observation[key] === undefined || isCount(observation[key]))
            && observation.skippedFiles === undefined && observation.truncated === undefined;
    }
    if (message.toolName === "search_memory" && fact.search === "memory") {
        return hasOnlyKeys(observation, ["query", "documents", "sources", "hasAnswerableContent",
            "memoryEvidenceState", "rerankVerdict", "retrievalGuidance"])
            && typeof observation.query === "string" && emptyArray(observation.documents)
            && emptyArray(observation.sources) && observation.hasAnswerableContent === false
            && observation.memoryEvidenceState === "none"
            && observation.rerankVerdict === "none_relevant"
            && (observation.retrievalGuidance === undefined
                || observation.retrievalGuidance === "No relevant Memory evidence was selected.");
    }
    return false;
}

function hasOnlyKeys(value: Record<string, unknown> | undefined, allowed: readonly string[]): boolean {
    return Boolean(value && Object.keys(value).every(key => allowed.includes(key)));
}

function emptyArray(value: unknown): boolean {
    return Array.isArray(value) && value.length === 0;
}

function isCount(value: unknown): value is number {
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isSafeQueryNotesSort(value: unknown): boolean {
    const sort = asRecord(value);
    return Boolean(sort && hasOnlyKeys(sort, ["field", "direction"])
        && (sort.field === "path" || sort.field === "ctime" || sort.field === "mtime")
        && (sort.direction === "asc" || sort.direction === "desc"));
}

function isSafeQueryNotesQuery(value: unknown): boolean {
    const query = asRecord(value);
    if (!query || !hasOnlyKeys(query, ["path", "folder", "tags", "properties", "date", "sort"])
        || !isSafeQueryNotesSort(query.sort)) return false;
    if (query.path !== undefined && typeof query.path !== "string") return false;
    if (query.folder !== undefined && typeof query.folder !== "string") return false;
    if (query.tags !== undefined && (!Array.isArray(query.tags)
        || !query.tags.every(tag => typeof tag === "string"))) return false;
    if (query.properties !== undefined && (!Array.isArray(query.properties)
        || !query.properties.every(property => {
            const condition = asRecord(property);
            return condition && hasOnlyKeys(condition, ["key", "operator", "value"])
                && typeof condition.key === "string"
                && (condition.operator === "exists" || condition.operator === "equals"
                    || condition.operator === "contains")
                && (condition.value === undefined || condition.value === null
                    || ["string", "number", "boolean"].includes(typeof condition.value));
        }))) return false;
    if (query.date !== undefined) {
        const date = asRecord(query.date);
        if (!date || !hasOnlyKeys(date, ["field", "property", "kind", "from", "to"])
            || (date.field !== "ctime" && date.field !== "mtime" && date.field !== "property")
            || (date.property !== undefined && typeof date.property !== "string")
            || (date.kind !== "timestamp" && date.kind !== "calendar-date")
            || typeof date.from !== "string" || typeof date.to !== "string") return false;
    }
    return true;
}

function safeStringifyEndPayload(payload: Record<string, unknown>): string {
    try {
        return JSON.stringify(payload);
    } catch {
        return `[unserializable endPayload keys=${Object.keys(payload).join(",")}]`;
    }
}

/**
 * Options for the Write Action Framework aware tool executor (SDD §5.2).
 */
export interface WriteActionAwareToolExecutorOptions {
    /** Base executor used for `kind="tool"` capabilities (chat-runtime path). */
    baseExecutor: PaAgentToolExecutor;
    /** 4-gate orchestrator used for `kind="action"` capabilities. */
    actionExecutor: ActionExecutor;
    /** Registry source for capability lookup + prepareAndValidate. */
    registry: CapabilityRegistry;
    host: AiServiceHost;
    platform?: AgentRuntimePlatform;
    onToolRunning?: (tool: string, message: string) => void;
    /**
     * Required-capability allowlist passed through from the runtime so the
     * action route honors the same scope as the chat-runtime executor (Fix #6).
     */
    allowedToolNames?: ReadonlySet<string>;
    /**
     * Required-capability blocklist passed through from the runtime so the
     * action route honors the same scope as the chat-runtime executor (Fix #6).
     */
    blockedToolNames?: ReadonlySet<string>;
}

/**
 * Wrap the standard chat-runtime tool executor so {@link WriteActionCapability}
 * calls are routed through the framework's 4-gate {@link ActionExecutor}
 * instead of {@link CapabilityRegistry.execute}.
 *
 * Why a wrapping executor (vs mutating capability.execute as the SDD §5.2
 * pseudocode suggests): the chat-runtime path in
 * `createPaAgentCapabilityToolExecutor` already owns input gating
 * (allowed/blocked names), `prepareAndValidate`, host-tool preflight, and
 * result conversion. Wrapping at this seam keeps all that logic in one place
 * and avoids cross-cutting side effects on registered capabilities.
 *
 * Routing flow (per tool call):
 *   1. Tool not in registry, or `kind !== "action"` → delegate to baseExecutor
 *      verbatim (chat tools, builtin web search, skill context, …).
 *   2. `kind === "action"`:
 *      a. Run {@link CapabilityRegistry.prepareAndValidate} to honor
 *         schema_invalid outcome ordering (matches chat-runtime semantics).
 *      b. Call `ActionExecutor.execute(capability, input, ctx)` — the
 *         framework drives the 4 gates + execute + (optional) rollback and
 *         returns an {@link AgentCapabilityResult}.
 *      c. Convert through `agentResultToChatToolResult` →
 *         {@link chatToolResultToPaAgentToolExecutionResult} so the loop sees
 *         the same `PaAgentToolExecutionResult` shape as a tool call.
 *
 * Implements `getExecutionMode` by forwarding to the base executor, which in
 * turn reads the registry. WriteActionCapability declares
 * `executionMode: "sequential"` per framework type contract, so the loop's
 * hybrid dispatch correctly serializes the batch.
 */
export function createWriteActionAwareToolExecutor(
    options: WriteActionAwareToolExecutorOptions,
): PaAgentToolExecutor {
    return {
        preflightBatch: options.baseExecutor.preflightBatch?.bind(options.baseExecutor),
        getAttemptObservation: options.baseExecutor.getAttemptObservation?.bind(options.baseExecutor),
        getCanonicalToolCallKey: (toolCall, context) => (
            options.baseExecutor.getCanonicalToolCallKey?.(toolCall, context)
        ),
        getExecutionMode: (toolName: string) => {
            return options.baseExecutor.getExecutionMode?.(toolName);
        },
        getTimeoutMs: options.baseExecutor.getTimeoutMs?.bind(options.baseExecutor),
        getRetrySafety: (toolName: string) => {
            const capability = options.registry.get(toolName);
            return capability?.kind === "action"
                ? "side_effect"
                : options.baseExecutor.getRetrySafety?.(toolName);
        },
        canReuseSuccessfulResult: options.baseExecutor.canReuseSuccessfulResult?.bind(options.baseExecutor),
        execute: async (input) => {
            const toolCall = input.toolCall;
            const capability = options.registry.get(toolCall.name);
            if (!capability || capability.kind !== "action") {
                // Non-action tool → standard chat-runtime path.
                return options.baseExecutor.execute(input);
            }
            // Cast is safe here: scope/policy checks below only use toolCall.name,
            // not capability-specific fields. executeWrite is validated after them.
            const writeCapability = capability as WriteActionCapability;
            // Fix #6: honor allowedToolNames/blockedToolNames before any
            // action-specific work so out-of-scope writes never reach the
            // framework (matches `createPaAgentCapabilityToolExecutor` semantics).
            if (!isAllowedHostToolCall(toolCall.name, options.allowedToolNames, options.blockedToolNames)) {
                return {
                    outcome: "policy_rejected",
                    promptText: `Tool ${toolCall.name} was skipped because the user limited this request to different available context.`,
                    previewText: `Skipped ${toolCall.name}; outside the user-requested context scope.`,
                    metadata: {
                        outcome: "policy_rejected",
                        reason: "tool_outside_user_requested_scope",
                    },
                };
            }
            // Action routes retain the same policy admission as ordinary tools.
            const policyDecision = options.registry.canExecute(toolCall.name);
            if (!policyDecision.allowed) {
                return {
                    outcome: "policy_rejected",
                    promptText: `Tool ${toolCall.name} was skipped by policy: ${policyDecision.reason ?? "policy rejected"}.`,
                    previewText: `Skipped ${toolCall.name}; policy rejected.`,
                    metadata: {
                        outcome: "policy_rejected",
                        reason: "policy_denied_capability",
                        tool: toolCall.name,
                        policyReason: policyDecision.reason ?? "policy rejected",
                    },
                };
            }
            if (typeof writeCapability.executeWrite !== "function") {
                return {
                    outcome: "policy_rejected",
                    promptText: `Tool ${toolCall.name} was not executed because its write action implementation is incomplete.`,
                    previewText: `Skipped ${toolCall.name}; missing executeWrite.`,
                    metadata: {
                        outcome: "policy_rejected",
                        reason: "missing_execute_write",
                        toolName: toolCall.name,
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
                    promptText: `Tool ${toolCall.name} input invalid: ${message}. Retry with the correct schema.`,
                    previewText: `Schema validation failed for ${toolCall.name}.`,
                    metadata: {
                        outcome: "schema_invalid",
                        reason: "input_validation_failed",
                        tool: toolCall.name,
                    },
                };
            }
            options.onToolRunning?.(toolCall.name, `Running ${toolCall.name}`);
            const ctx: AgentCapabilityContext = {
                host: options.host,
                turnId: input.turnId,
                signal: input.signal,
                platform: options.platform ?? "desktop",
            };
            const agentResult = await options.actionExecutor.execute(
                writeCapability,
                preparedResult.input,
                ctx,
            );
            const chatToolResult = agentResultToChatToolResult(writeCapability.name, agentResult);
            const canonicalResult = chatToolResultToPaAgentToolExecutionResult(toolCall, chatToolResult);
            const augmentedMetadata = preparedResult.repaired
                ? {
                    ...(canonicalResult.metadata ?? {}),
                    inputRepaired: true,
                    repairReason: preparedResult.repaired.reason,
                    originalInputSummary: preparedResult.repaired.originalInputSummary,
                    originalInputKeys: preparedResult.repaired.originalKeys,
                }
                : canonicalResult.metadata;
            return {
                ...canonicalResult,
                metadata: augmentedMetadata,
                sourceRecords: canonicalResult.sourceRecords?.map((record) => ({
                    ...record,
                    turnId: record.turnId ?? input.turnId,
                })),
            };
        },
    };
}

export class PaAgentRuntime {
    private readonly host: AiServiceHost;
    private readonly planner: ChatPlanner;
    private readonly memoryTool: MemorySearchTool;
    private readonly aiUtils: AIUtils;
    private readonly contextManager: PaAgentContextManager;
    private readonly contextSummarizer: PaAgentContextSummarizer;
    private readonly toolRegistry: CapabilityRegistry;
    private readonly operationsPolicyEngine: OperationsTurnPolicyEngine | null;
    private readonly operationsActionsPolicyEligible: boolean;
    private readonly operationsToolProvider: OperationsToolProvider | null;
    private readonly skillContextProvider: SkillContextProvider | null;
    private readonly executeCodeCapability: AgentCapability;
    private readonly executeObsidianCodeCapability: AgentCapability;
    private readonly resourceIdentities: TaskSourceResourceIdentities;
    private skillContextProviderRegistered = false;
    private readonly options: PaAgentRuntimeOptions;
    /**
     * Write Action Framework v1 per-runtime singletons (SDD §5.2 + §5.3).
     * Null when {@link PaAgentRuntimeOptions.writeAction} is omitted (chat
     * runtime default — framework inert). Owned by the runtime so the TTL
     * timers in {@link SelfWriteRegistry} share the runtime's lifecycle;
     * {@link PaAgentRuntime.dispose} clears them on plugin unload.
     */
    private readonly selfWriteRegistry: SelfWriteRegistry | null;
    private readonly actionExecutor: ActionExecutor | null;
    private readonly activeMemoryRecoveryCoordinators = new Set<ChatMemoryRecoveryCoordinator>();

    constructor(host: AiServiceHost, aiUtils: AIUtils, options: PaAgentRuntimeOptions = {}) {
        this.host = host;
        this.aiUtils = aiUtils;
        this.resourceIdentities = new TaskSourceResourceIdentities({
            runId: "runtime",
            getAbstractFileByPath: path => host.app.vault.getAbstractFileByPath(path) ?? null,
        });
        this.options = options;
        this.planner = new ChatPlanner(aiUtils);
        this.memoryTool = new MemorySearchTool(host, aiUtils);
        this.contextManager = new PaAgentContextManager();
        this.contextSummarizer = options.contextSummarizer ?? new PaAgentContextSummarizer();
        const runtimePlatform = this.options.runtimePlatform ?? "desktop";
        const operationsPolicy = resolveChatOperationsPolicyOptions(options);
        this.operationsActionsPolicyEligible = operationsPolicy.eligible;
        const operationsRuntimeAvailable = this.areOperationsActionsAvailable();
        const effectivePolicyOptions = operationsPolicy.eligible
            ? operationsPolicy.policyOptions
            : options.policyOptions;
        this.operationsPolicyEngine = operationsRuntimeAvailable
            ? new OperationsTurnPolicyEngine({
                platform: runtimePlatform,
                ...effectivePolicyOptions,
            }, () => this.areOperationsActionsAvailable())
            : null;
        this.toolRegistry = new CapabilityRegistry({
            policyEngine: this.operationsPolicyEngine ?? new PolicyEngine({
                platform: runtimePlatform,
                ...effectivePolicyOptions,
            }),
        });
        // Per-runtime Write Action Framework wiring (SDD §5.2 + §5.3). Build
        // selfWriteRegistry + actionExecutor exactly once when writeAction is
        // provided so the TTL timers + debug observer share the runtime's
        // lifetime; chat runtime callers leave both null.
        if (options.writeAction) {
            const selfWriteRegistry = createSelfWriteRegistry();
            this.selfWriteRegistry = selfWriteRegistry;
            this.actionExecutor = createActionExecutor({
                previewRenderer: options.writeAction.previewRenderer,
                ...(options.writeAction.fsProbe ? { fsProbe: options.writeAction.fsProbe } : {}),
                selfWrite: selfWriteRegistry,
                debugObserver:
                    options.writeAction.debugObserver
                    ?? (host.settings.debug ? new ConsoleDebugObserver() : NOOP_DEBUG_OBSERVER),
            });
        } else {
            this.selfWriteRegistry = null;
            this.actionExecutor = null;
        }
        const memoryTool = this.memoryTool;
        this.executeCodeCapability = createChatToolCapability(createExecuteCodeTool(), {
            providerId: "core-tools",
            timeoutMs: EXECUTE_CODE_TIMEOUT_MS,
        });
        this.executeObsidianCodeCapability = createChatToolCapability(createExecuteObsidianCodeTool(), {
            providerId: "core-tools",
            timeoutMs: EXECUTE_OBSIDIAN_CODE_TIMEOUT_MS,
        });
        attachObsidianSdkGuidance(this.executeObsidianCodeCapability, this.toolRegistry);
        const coreCapabilities = createCoreToolCapabilities([
            createSearchMemoryTool((input, context) => {
                return memoryTool.search(
                    input.query,
                    context.signal,
                    context.onBeforeVssSearch,
                    context.taskSourceReadGuard,
                );
            }),
            createCurrentNoteContextTool(),
            createQueryNotesTool(),
            createReadNoteTool(),
            createSearchVaultMetadataTool(),
            createListRecentNotesTool(),
            createReadNoteOutlineTool(),
            createInspectObsidianNoteTool(),
            createReadCanvasSummaryTool(),
            createSearchVaultSnippetsTool(),
            createListVaultTagsTool(),
            ...(this.host.conversationHistory ? [createConversationHistorySearchTool()] : []),
            ...(this.host.agentInsightActions ? [createAgentInsightTool()] : []),
            ...createMemoryManagementTools(),
            ...(this.host.insightRead ? createInsightReadTools() : []),
            ...(this.host.insightActions ? [createInsightActionTool()] : []),
            ...(this.host.memoryActions ? [createMemoryActionTool()] : []),
        ]);
        this.toolRegistry.registerMany([...coreCapabilities, ...createObsidianSdkReadCapabilities(),
            this.executeCodeCapability, this.executeObsidianCodeCapability]);
        this.skillContextProvider = options.skillContextProvider === null
            ? null
            : options.skillContextProvider ?? new SkillContextProvider(BUNDLED_SKILL_RESOURCES);
        // Register the four bounded Operations actions only when a real staging
        // controller and the current caller policy admit Chat actions.
        this.operationsToolProvider = operationsRuntimeAvailable
            ? options.operationsToolProvider ?? new OperationsToolProvider() : null;
        if (this.operationsToolProvider) {
            const existingProviders = this.options.additionalCapabilityProviders ?? [];
            this.options = {
                ...this.options,
                additionalCapabilityProviders: [...existingProviders, this.operationsToolProvider],
            };
        }
    }

    /**
     * Release per-runtime resources. MUST be called by the owner (e.g., on
     * plugin unload) to cancel any pending self-write TTL timers held by the
     * Write Action Framework. Safe to invoke multiple times.
     */
    dispose(): void {
        if (!this.options.contextSummarizer) this.contextSummarizer.dispose();
        for (const coordinator of this.activeMemoryRecoveryCoordinators) coordinator.close();
        this.activeMemoryRecoveryCoordinators.clear();
        this.memoryTool.dispose();
        this.selfWriteRegistry?.dispose();
    }

    async streamTurn(options: PaAgentStreamOptions): Promise<void> {
        return this.streamPaAgentCanonicalTurn(options);
    }

    private async streamPaAgentCanonicalTurn(options: PaAgentStreamOptions): Promise<void> {
        if (options.writingRequest) options = { ...options, writingRequest: cloneChatWritingRequest(options.writingRequest) };
        const runSourceSelection = parseRunSourceSelection(options.runSourceSelection);
        if (options.runSourceSelection !== undefined && !runSourceSelection) {
            throw new Error('Invalid Chat run source selection');
        }
        if (options.commandInvocation && runSourceSelection
            && runSourceSelection.userMessageId !== options.commandInvocation.stableMessageId) {
            throw new Error('PA Agent command invocation is not bound to this Chat source selection.');
        }
        if (options.commandInvocation && (!options.conversationId
            || options.commandInvocation.conversationId !== options.conversationId)) {
            throw new Error('PA Agent command invocation is not bound to this conversation.');
        }
        if (options.createImage && options.commandInvocation
            && options.createImage.stableMessageId !== options.commandInvocation.stableMessageId) {
            throw new Error('PA Agent command invocation is not bound to this image request.');
        }
        if (options.ghostPublishing && options.commandInvocation
            && options.ghostPublishing.stableMessageId !== options.commandInvocation.stableMessageId) {
            throw new Error('PA Agent command invocation is not bound to this publishing request.');
        }
        const nativeWritingRequest = options.writingOutputProtocol === "native" ? options.writingRequest : undefined;
        const effectiveChatSettings = this.aiUtils.getEffectiveAISettings('chat');
        const budgetModelIdentity = {
            provider: effectiveChatSettings.aiProvider,
            model: effectiveChatSettings.chatModelName,
            baseURL: effectiveChatSettings.baseURL,
        };
        const budgetConnectionIdentity = this.aiUtils.getConnectionRequestIdentity('chat');
        interface MainAnswerBudgetSnapshot {
            readonly chatContextWindow: PaAgentChatContextWindow;
            readonly modelBudgetFacts: PaAgentModelBudgetFacts;
            readonly maxPromptChars: number;
            readonly maxInputTokens: number | undefined;
        }
        const createMainAnswerBudgetSnapshot = (): MainAnswerBudgetSnapshot => {
            const chatContextWindow = this.aiUtils.getChatContextWindow(
                options.qwenRequestOptions?.enableThinking === true,
            );
            const requestModelBudgetFacts = resolvePaAgentModelBudgetFacts(budgetModelIdentity);
            const modelBudgetFacts = createPaAgentChatModelBudgetFacts(
                chatContextWindow,
                requestModelBudgetFacts,
            );
            return {
                chatContextWindow,
                modelBudgetFacts,
                maxPromptChars: resolvePaAgentPromptCharCeiling(modelBudgetFacts, MAX_PA_AGENT_PROMPT_CHARS),
                maxInputTokens: resolvePaAgentInputTokenLimit(modelBudgetFacts),
            };
        };
        const writingContextHost = nativeWritingRequest ? options.writingContextHost : undefined;
        let allowLegacyWritingContext = !runSourceSelection;
        let legacyWritingContextIdentity: string | undefined;
        let writingContextRun: WritingContextRun | undefined;
        let writingContextAdmitted = true;
        const writingContextObservationHandles = new Map<string, string>();
        let writingContextCapability: AgentCapability | undefined;
        let writingHistoryCapability: AgentCapability | undefined;
        let pageletHistoryCapability: AgentCapability | undefined;
        let imageStatusCapability: AgentCapability | undefined;
        let operationsStatusCapability: AgentCapability | undefined;
        let ghostPublishingCapability: AgentCapability | undefined;
        let commandCapabilities: PaAgentCommandCapabilityScope | undefined;
        let writingContextBudget = { remainingTextChars: 0, remainingMemoryChars: 0 };
        const currentWritingContext = () => {
            try { return writingContextAdmitted ? writingContextRun?.currentSnapshot() : undefined; } catch { return undefined; }
        };
        const currentWritingHandle = () => writingContextHost ? currentWritingContext()?.handle : nativeWritingRequest?.requestId;
        let contextRecoveryRequested = false;
        let recoveryMaxPromptChars: number | undefined;
        let lastAnswerPromptChars: number | undefined;
        const projectionOptions = () => ({ ...options,
            recoveryRequested: contextRecoveryRequested,
            recoveryMaxPromptChars,
            protectedWritingVersionIds: new Set([
                writingContextHost?.selectedParentVersionId, currentWritingContext()?.parent?.id,
                allowLegacyWritingContext ? options.writingContext?.parentVersionId : undefined,
            ].filter((id): id is string => Boolean(id))),
            coldWritingVersions: new Map([...coldWritingVersions].filter(([id]) => id !== writingContextHost?.selectedParentVersionId
                    && id !== currentWritingContext()?.parent?.id
                    && writingHistoryAdmissions.get(id)?.isSourceCurrent())),
            ...(!allowLegacyWritingContext || writingContextHost
                ? { writingContext: undefined, writingContextHandle: currentWritingHandle() } : {}),
        });
        let writingStyle: import("./chat-types").ChatWritingStyleResult | undefined;
        type WritingGenerationSnapshot = {
            assertCurrent: () => void;
            isSourceCurrent: () => boolean;
            associatedImages: MessageImage[];
            styleRevisionIds: string[];
            context?: import('./chat-types').ChatWritingContextMetadata;
            generationInput: GenerationInputSnapshot;
        };
        let preparedWritingGeneration: WritingGenerationSnapshot | undefined;
        let writingGeneration: WritingGenerationSnapshot | undefined;
        let answerSourceValidity: (() => boolean) | undefined;
        const assertModelConfigurationCurrent = (): void => {
            if (this.aiUtils.getConnectionRequestIdentity('chat') !== budgetConnectionIdentity) {
                throw new Error('PA Agent model configuration changed during this run');
            }
            if (options.isCurrent?.() === false) throw createAbortError();
        };
        const assertRequestSourcesCurrent = (signal?: AbortSignal): void => {
            assertModelConfigurationCurrent();
            if (runSourceSelection && allowLegacyWritingContext && options.writingContext
                && JSON.stringify(options.writingContext) !== legacyWritingContextIdentity) {
                throw new ChatImageRequestError('request_changed');
            }
            imageScope?.assertReady(signal);
            if (imageScope?.hasSelectedImages && options.imageCapability?.get() === "unsupported") throw new ChatImageRequestError("unsupported_model");
        };
        const assertRequestCurrent = (signal?: AbortSignal): void => {
            throwIfAborted(signal ?? options.signal);
            assertRequestSourcesCurrent(signal);
        };
        // Local estimates guide compaction; only an impossible explicit model
        // configuration fails. Each main-answer call owns one immutable snapshot;
        // auxiliary work and an in-flight provider stream never re-read it.
        const readMainAnswerBudgetSnapshot = (signal?: AbortSignal): MainAnswerBudgetSnapshot => {
            const snapshot = createMainAnswerBudgetSnapshot();
            throwIfAborted(signal ?? options.signal);
            assertModelConfigurationCurrent();
            return snapshot;
        };
        const runtimeStartedAt = Date.now();
        const startupTimings: PaAgentStartupTiming[] = [];
        const operationsActionsEligible = this.areOperationsActionsAvailable();
        this.operationsPolicyEngine?.setActionsAllowedForTurn(operationsActionsEligible);
        const recordStartupTiming = <T>(
            phase: string,
            startedAt: number,
            value: T,
            metadata?: Record<string, unknown>,
        ): T => {
            startupTimings.push({
                phase,
                elapsedMs: Math.max(0, Date.now() - startedAt),
                ...(metadata ? { metadata } : {}),
            });
            return value;
        };
        const recordStartupTimingAsync = async <T>(
            phase: string,
            task: () => Promise<T>,
            metadata?: Record<string, unknown>,
        ): Promise<T> => {
            const startedAt = Date.now();
            const value = await task();
            return recordStartupTiming(phase, startedAt, value, metadata);
        };

        const runId = createAgentRunId();
        const debugRecorder = options.debugRecorder;
        const usageLedger = new PaAgentRunUsageLedger();
        const auxiliarySummaryBudget = createPaAgentAuxiliarySummaryBudget(() => usageLedger.snapshot().attempts);
        try { debugRecorder?.bindRun(runId); } catch { /* Debug cannot affect runtime admission. */ }
        const debugEnabled = () => this.host.settings.debug === true;
        const debug = createAgentDebugLog(debugEnabled,
            (message, fields) => {
                observeAgentDebugPhase(debugRecorder, String(fields.phase), fields);
                this.host.log(message, fields);
            },
            { runId, chatRequestId: options.debugRequestId, turnId: null });
        const debugLifecycle = createAgentEventDebugObserver(debug);
        debug('runtime_start', { model: this.host.settings.chatModelName, provider: this.host.settings.aiProvider,
            historyCount: options.chatHistory?.length ?? 0, promptChars: options.prompt.length });
        const userMessageId = runSourceSelection?.userMessageId
            ?? options.commandInvocation?.stableMessageId ?? `${runId}:source-user`;
        const explicitAttachmentKeys = new Set([
            ...(options.images ?? []),
            ...(options.chatHistory ?? []).flatMap(message => message.role === 'user'
                && (message.hostProvenance?.messageId || message.runSourceSelection?.userMessageId)
                ? message.images ?? [] : []),
        ].map(image => `${image.ref.assetId}:${image.ref.contentHash}`));
        const admittedParentLineages = new Map<string, InputLineage>();
        const admittedParentSourceValidity = new Map<string, { textHash: string; isCurrent: () => boolean }>();
        const coldWritingVersions = new Map<string, ColdWritingVersion>();
        const writingHistoryAdmissions = new Map<string, WritingHistoryAdmission>();
        const writingHistoryObservations = new Map<string, readonly WritingHistoryAdmission[]>();
        const styleGuards = new Map<string, () => boolean>();
        const styleKey = (ids: readonly string[]) => JSON.stringify([...new Set(ids)].sort());
        const captureStyles = async (lineage: InputLineage | undefined): Promise<void> => {
            if (!runSourceSelection || runSourceSelection.scope === 'web' || lineage?.completeness !== 'complete') return;
            for (const dependency of lineage.dependencies) {
                if (dependency.kind !== 'writing-style') continue;
                const key = styleKey(dependency.revisionIds);
                if (styleGuards.has(key)) continue;
                try {
                    const receipt = await this.host.captureWritingStyleSourceValidity?.(dependency.revisionIds);
                    styleGuards.set(key, receipt?.isCurrent() ? receipt.isCurrent : () => false);
                } catch { styleGuards.set(key, () => false); }
            }
        };
        let checkingParentLineage: InputLineage | undefined;
        const hasVerifiedVersion = (versionId: string, textHash: string): boolean => {
            const matches = (lineage: InputLineage | undefined) => lineage?.completeness === 'complete'
                && lineage.dependencies.some(dependency => dependency.kind === 'writing-version'
                    && dependency.versionId === versionId && dependency.textHash === textHash);
            return matches(checkingParentLineage)
                || matches(options.writingContext?.inputLineage)
                || [...admittedParentLineages.values()].some(matches);
        };
        let sourceRunActive = true;
        const rawRequestText = options.userText ?? options.prompt;
        const sourceRun = new TaskSourceRun({
            ...(options.conversationId ? { conversationId: options.conversationId } : {}),
            runId, userMessageId, userText: rawRequestText,
            runSourceSelection,
            requestText: rawRequestText,
            workspace: this.host.app.workspace,
            getFileByPath: path => this.host.isDataBoundaryAllowedPath?.(path) === false
                ? undefined : this.host.app.vault.getAbstractFileByPath(path),
            getCurrentNoteLinks: path => {
                try {
                    const cache = this.host.app.metadataCache?.getCache(path);
                    return (cache?.links ?? []).flatMap(link => {
                        const file = this.host.app.metadataCache.getFirstLinkpathDest(link.link, path);
                        // Link display text belongs to the source note body. Only
                        // the target file identity may outlive that note's access.
                        return file ? [{ path: file.path }] : [];
                    });
                } catch { return []; }
            },
            isCurrent: () => sourceRunActive && !options.signal?.aborted && options.isCurrent?.() !== false,
            areSourcesCurrent: () => options.isCurrent?.() !== false,
            isMemoryAllowed: () => this.host.settings.memoryEnabled !== false,
            isWebAllowed: () => this.host.settings.webSearchEnabled === true,
            isAttachmentAllowed: ref => Boolean(options.imageAssetService)
                && explicitAttachmentKeys.has(`${ref.assetId}:${ref.contentHash}`),
            isWritingVersionAllowed: hasVerifiedVersion,
            isWritingStyleAllowed: ids => styleGuards.get(styleKey(ids))?.() === true,
            isPersonalAllowed: source => this.host.isPersonalSourceCurrent?.(source) === true,
            captureConversationSources: this.host.conversationHistory?.captureSources?.bind(this.host.conversationHistory),
            revalidateVaultObservation: this.host.revalidateVaultObservation?.bind(this.host),
            isPathAllowed: path => this.host.isDataBoundaryAllowedPath?.(path) !== false,
            getMemoryEvidenceEpoch: this.host.getMemoryEvidenceEpoch?.bind(this.host),
            getPageletHistorySourcePolicyPaths: this.host.getPageletHistorySourcePolicyPaths?.bind(this.host),
            isPageletSourcePathAllowed: this.host.isPageletSourcePathAllowed?.bind(this.host),
            getTaskSourceAuthorityEpoch: this.host.getTaskSourceAuthorityEpoch?.bind(this.host),
            getTaskSourceConfigurationEpoch: this.host.getTaskSourceConfigurationEpoch?.bind(this.host),
            captureTaskSourceConfiguration: this.host.captureTaskSourceConfiguration?.bind(this.host),
            resourceIdentities: this.resourceIdentities,
        });
        const admitHistoryVersion = async (version: import('../chat/writing-types').WritingVersion,
            signal?: AbortSignal): Promise<WritingHistoryAdmission | undefined> => {
            const binding = options.writingHistoryHost;
            if (!binding || binding.conversationId !== options.conversationId
                || version.conversationId !== binding.conversationId || !binding.isCurrent()) return undefined;
            throwIfAborted(signal);
            const lineage = await resolveWritingVersionInputLineage(version, id => binding.versions.get(id));
            await captureStyles(lineage);
            checkingParentLineage = lineage;
            const admitted = sourceRun.admitsLineage(lineage, true);
            checkingParentLineage = undefined;
            if (!admitted || !binding.isCurrent() || binding.isSourceCurrent?.() === false) return undefined;
            admittedParentLineages.set(version.id, lineage);
            const sourceCurrent = sourceRun.captureLineageSourceValidity(lineage);
            const guard = {
                isCurrent: () => binding.isCurrent() && sourceRun.isCurrent() && sourceCurrent(),
                isSourceCurrent: () => binding.isSourceCurrent?.() !== false && sourceCurrent(),
            };
            admittedParentSourceValidity.set(version.id, { textHash: version.textHash, isCurrent: guard.isSourceCurrent });
            const parentHandle = writingContextRun?.registerCandidate(version, guard);
            const receipt: WritingHistoryAdmission = { lineage, ...guard, ...(parentHandle ? { parentHandle } : {}) };
            writingHistoryAdmissions.set(version.id, receipt);
            return receipt;
        };
        if (options.writingHistoryHost) {
            const versionIds = new Set((options.chatHistory ?? []).flatMap(message => [
                ...(message.writingVersionId ? [message.writingVersionId] : []),
                ...(message.actionStates ?? message.canonicalTurn?.actionStates ?? []).flatMap(state =>
                    state.owner === 'writing' && 'versionId' in state.receipt ? [state.receipt.versionId] : []),
            ]));
            for (const id of versionIds) {
                const version = await options.writingHistoryHost.versions.get(id);
                if (version && await admitHistoryVersion(version, options.signal)) {
                    coldWritingVersions.set(id, { textHash: version.textHash, text: version.text });
                }
            }
        }
        if (runSourceSelection && options.writingContext) {
            const parentLineage = cloneInputLineage(options.writingContext.inputLineage);
            await captureStyles(parentLineage);
            allowLegacyWritingContext = Boolean(parentLineage?.dependencies.some(dependency =>
                dependency.kind === 'writing-version'
                && dependency.versionId === options.writingContext!.parentVersionId
                && dependency.textHash === options.writingContext!.textHash))
                && sourceRun.admitsLineage(parentLineage);
            if (allowLegacyWritingContext) legacyWritingContextIdentity = JSON.stringify(options.writingContext);
        }
        if (runSourceSelection) {
            for (const message of options.chatHistory ?? []) {
                await captureStyles(cloneInputLineage(message.inputLineage
                    ?? readChatHistoryTurnMetadata(message)?.inputLineage));
            }
        }
        const admittedImageHistory = options.chatHistory?.some(message => message.images?.length)
            ? await sourceRun.projectHistoryAsync(options.chatHistory, options.signal) : [];
        const admittedImageKeys = new Set([...(options.images ?? []),
            ...admittedImageHistory.flatMap(message => message.images ?? [])]
            .map(image => `${image.ref.assetId}:${image.ref.contentHash}`));
        const admittedWritingMaterials = runSourceSelection && options.writingMaterialContext
            ? { ...options.writingMaterialContext,
                associatedImages: options.writingMaterialContext.associatedImages.filter(image =>
                    admittedImageKeys.has(`${image.ref.assetId}:${image.ref.contentHash}`)) }
            : options.writingMaterialContext;
        const imageScope: ChatImageRequestScope | undefined = options.images?.length || admittedImageHistory.some(message => message.images?.length)
            || (allowLegacyWritingContext && options.writingContext) || admittedWritingMaterials?.associatedImages.length
            ? new ChatImageRequestScope({ images: options.images, history: admittedImageHistory,
                ...(allowLegacyWritingContext ? { writingContext: options.writingContext } : {}),
                writingMaterialContext: admittedWritingMaterials,
                prompt: options.prompt, service: options.imageAssetService, isCurrent: options.isCurrent }) : undefined;
        const memoryActionRequest = {
            runId,
            userMessageId,
            userPrompt: options.prompt,
            userPromptHash: stableHash(options.prompt),
            ...(options.conversationId ? { conversationId: options.conversationId } : {}),
            isCurrent: sourceRun.isCurrent,
        };
        const providerRequestScope = createProviderRequestScope();
        const explicitUserLineage = cloneInputLineage(options.inputLineage);
        if (explicitUserLineage && !sourceRun.admitsLineage(explicitUserLineage)) {
            throw new Error('Image request source scope rejected before provider dispatch.');
        }
        const currentUserLineage = explicitUserLineage ?? completeInputLineage([
            { kind: 'user-text', messageId: userMessageId },
            ...(options.images ?? []).map(image => ({ kind: 'attachment' as const,
                ownerMessageId: userMessageId, ref: { ...image.ref } })),
        ]);
        const answerLineageByTurn = new Map<string, InputLineage>();
        const answerAttachmentValidityByTurn = new Map<string, () => boolean>();
        const callLineageById = new Map<string, InputLineage>();
        const assistantIdByToolCallId = new Map<string, string>();
        const callNotesObservationStateById = new Map<string, {
            sourceEpoch?: string; memoryEnabled?: boolean;
        }>();
        const callAttachmentValidityById = new Map<string, () => boolean>();
        const captureAttachmentSourceValidity = async (lineage: InputLineage, signal?: AbortSignal): Promise<() => boolean> => {
            const refs = [...new Map(lineage.dependencies.flatMap(dependency => dependency.kind === 'attachment'
                ? [[`${dependency.ref.assetId}:${dependency.ref.contentHash}`, dependency.ref] as const] : [])).values()];
            if (!refs.length) return () => true;
            if (!options.imageAssetService) throw new ChatImageRequestError('source_unavailable');
            const receipts = await Promise.all(refs.map(ref => options.imageAssetService!.verify(ref, 'provider', {
                signal, isCurrent: () => sourceRun.isCurrent(),
            })));
            const isCurrent = () => {
                try { return receipts.every(receipt => receipt.isCurrent()); }
                catch { return false; }
            };
            if (!isCurrent()) throw new ChatImageRequestError('request_changed');
            return isCurrent;
        };
        let physicalRequestSequence = 0;
        const requestDiagnostic = (stage: "answer" | "context_summary" | "query_rewrite" | "rerank", turnId: string) =>
            (evidence: import("./obsidian-fetch").ProviderRequestDiagnostic) => {
                const attempt = ++physicalRequestSequence;
                if (this.host.settings.debug) this.host.log("PA Agent physical request", {
                    runId, turnId, stage, attemptId: `${runId}:http:${attempt}`, timestamp: Date.now(),
                    ...evidence,
                });
            };
        const memoryPreparationOwnerSignal = options.signal;
        const maxWallClockMs = this.options.maxWallClockMs ?? MAX_TURN_WALL_CLOCK_MS;
        const configuredReserveMs = this.options.finalizationReserveMs
            ?? Math.min(DEFAULT_FINALIZATION_RESERVE_MS, Math.max(1, Math.floor(maxWallClockMs / 10)));
        const finalizationReserveMs = maxWallClockMs > 0
            ? Math.min(Math.max(1, configuredReserveMs), maxWallClockMs)
            : 0;
        const hardAt = runtimeStartedAt + maxWallClockMs;
        const softAt = hardAt - finalizationReserveMs;
        const relaxedRecoveryEnabled = isHostRetrievalFlagEnabled(this.host, "relaxedRecovery");
        const retrievalPolicyEpoch = getHostRetrievalPolicyEpoch(this.host);
        const unboundRetrievalRecorder = this.host.createRetrievalDiagnosticRecorder
            ? this.host.createRetrievalDiagnosticRecorder("chat")
            : this.host.recordRetrievalDiagnostic
                ? (event: RetrievalDiagnosticEventInput) => (
                    this.host.recordRetrievalDiagnostic!("chat", event)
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
                            configuredReserveMs: finalizationReserveMs,
                        },
                    }
                    : {}),
            })
            : undefined;
        let finalizationOutcome: "completed" | "aborted" | "deadline" | "failed" = "failed";
        let finalizationBoundaryEntered = false;
        let finalizationBoundaryTerminal = false;
        const memoryRecoveryCoordinator = new ChatMemoryRecoveryCoordinator({
            runId,
            runEpoch: runId,
            hardAt,
            softAt,
            toolAt: softAt,
            signal: options.signal,
            enabled: relaxedRecoveryEnabled,
            policyEpoch: retrievalPolicyEpoch,
            isEnabled: () => isHostRetrievalFlagEnabled(this.host, "relaxedRecovery"),
            getPolicyEpoch: () => getHostRetrievalPolicyEpoch(this.host),
            ...(this.host.onSettingsChanged
                ? { onPolicyChanged: (listener: () => void | Promise<void>) => this.host.onSettingsChanged!(listener) }
                : {}),
            recordDiagnostic: retrievalRecorder,
        });
        this.activeMemoryRecoveryCoordinators.add(memoryRecoveryCoordinator);
        const memoryEvidenceRegistry = new MemoryEvidenceRegistry((result, signal, temporalFilter, guard) => (
            this.memoryTool.revalidateForProvider(result, signal, temporalFilter, undefined, guard)
        ), {
            mode: "read_snapshot",
            isMemoryAllowed: () => this.host.settings.memoryEnabled !== false,
        });
        try {
        commandCapabilities = createPaAgentCommandCapabilityScope(this.toolRegistry);
        const legacyEvents = new AgentEventEmitter(options.onEvent);
        let admittedPagelet: PageletChatHandoffContext | undefined;
        let admittedPageletLineage: InputLineage | undefined;
        let pageletSourcePolicyPaths: readonly string[] | undefined;
        if (options.pageletHandoff) {
            const requested = createPageletChatHandoffContext(options.pageletHandoff);
            if (!pageletChatHandoffSourceLifetimeIsCurrent(requested)
                || !requested.bodyHash || await hashPageletContent(requested.body) !== requested.bodyHash
                || !await validatePageletInputEvidence(requested.inputEvidence, {
                    anchor: requested.anchor,
                    isAuthoringPathAllowed: this.host.isPageletSourcePathAllowed?.bind(this.host),
                    isPathAllowed: path => this.host.isDataBoundaryAllowedPath?.(path) !== false,
                    readCurrentSourceSnapshot: (path, signal) => capturePageletSourceSnapshot({
                        host: this.host, path, signal,
                        isPathAllowed: path => this.host.isDataBoundaryAllowedPath?.(path) !== false,
                    }),
                    revalidateVaultObservation: this.host.revalidateVaultObservation?.bind(this.host),
                    getEvidenceEpoch: this.host.getMemoryEvidenceEpoch?.bind(this.host),
                    getAuthoringEvidenceEpoch: this.host.getPageletEvidenceEpoch?.bind(this.host),
                    signal: options.signal,
                })) throw new Error("Pagelet attachment sources are incomplete or no longer available. Remove the attachment or discover again.");
            if (requested.inputEvidence?.lineage.dependencies.some(dependency => dependency.kind === 'run-notes-observation')) {
                const paths = this.host.getPageletHistorySourcePolicyPaths?.();
                pageletSourcePolicyPaths = paths ? [...paths] : undefined;
            }
            admittedPageletLineage = await sourceRun.admitPageletInputLineage(requested.inputEvidence?.lineage, options.signal);
            if (!admittedPageletLineage) throw new Error("Pagelet attachment is not allowed by the selected sources. Keep the attachment and change the source selection, or remove it.");
            admittedPagelet = requested;
        }
        const pageletHistory = options.chatHistory ?? [];
        const pageletMessages = pageletHistory.filter(message => message.role === 'user' && message.pageletAttachment);
        const pageletById = new Map(pageletMessages.flatMap(message => {
            const id = message.hostProvenance?.messageId;
            return id && pageletMessages.filter(candidate => candidate.hostProvenance?.messageId === id).length === 1
                ? [[id, message] as const] : [];
        }));
        for (const message of pageletById.values()) {
            await sourceRun.admitHistoricalPageletAttachment(message, pageletHistory, options.signal);
        }
        if (options.conversationId && pageletById.size) {
            pageletHistoryCapability = createChatToolCapability(createPageletHistoryTool({
                attachmentIds: [...pageletById.keys()],
                admit: async (id, signal) => {
                    const message = pageletById.get(id);
                    return message ? sourceRun.admitHistoricalPageletAttachment(message, pageletHistory, signal) : undefined;
                },
                isCurrent: sourceRun.isCurrent,
            }), { providerId: 'chat-pagelet-history' });
            pageletHistoryCapability.canReuseSuccessfulResult = false;
            if (!commandCapabilities.register(pageletHistoryCapability)) throw new Error('Pagelet history capability unavailable');
        }
        const readAdmittedInjectedContext = (): PaAgentInjectedContext | undefined => {
            // A web run must not even prepare automatic private background.
            if (runSourceSelection?.scope === 'web') return undefined;
            const context = this.host.getMemoryExtractionPromptContext() as PaAgentInjectedContext | undefined;
            const agentInsight = this.host.getAgentInsightPromptContext?.(rawRequestText,
                dependency => sourceRun.admitsLineage(completeInputLineage([dependency])));
            const withInsight = agentInsight?.context
                ? this.attachAgentInsightContext(context ?? {}, agentInsight.context,
                    agentInsight.selections, agentInsight.dependencies)
                : context;
            const background = withInsight?.isSourceCurrent?.() === false ? undefined : !runSourceSelection || !withInsight
                ? withInsight : sourceRun.admitsLineage(backgroundInputLineage(withInsight, generationInputBackgroundSources(withInsight)))
                    ? withInsight : undefined;
            return this.attachPageletHandoff(background, admittedPagelet);
        };
        let injectedContext = readAdmittedInjectedContext();
        const governedMemoryTrace = injectedContext?.governedMemoryTrace ?? [];
        if (governedMemoryTrace.length > 0) {
            legacyEvents.turnMetadata({
                hasMemoryContent: true,
                allowedMemorySourcePaths: [],
                contextUsed: governedMemoryTrace.map((trace) => ({
                    category: "memory",
                    label: "Saved understanding",
                    statusOnly: true,
                    memoryClaimId: trace.claimId,
                    memoryEffect: trace.effect,
                    ...(trace.source ? { memorySource: trace.source } : {}),
                    ...(trace.scope ? { memoryScope: trace.scope } : {}),
                })),
            });
        }
        // Use the same receipt for canonical completion and visible delivery.
        // Cancellation alone does not revoke a received partial answer.
        const isPreviewCurrent = (): boolean => {
            assertRequestSourcesCurrent();
            return answerSourceValidity?.() !== false && writingGeneration?.isSourceCurrent() !== false;
        };
        const eventAdapter = new CanonicalToLegacyEventAdapter(legacyEvents, options.onLifecycleEvent, options.writingRequest ? {
            request: options.writingRequest, maxTextChars: Number.MAX_SAFE_INTEGER,
            ...(nativeWritingRequest ? { nativeContextHandle: nativeWritingRequest.requestId,
                ...(writingContextHost ? { getContextHandle: currentWritingHandle } : {}) } : {}),
            isCurrent: () => {
                assertRequestCurrent();
                if (!writingGeneration) return false;
                writingGeneration.assertCurrent();
                return writingGeneration.isSourceCurrent();
            },
            // Explicit session deletion still invalidates delivery; already read
            // sources and their later edits do not revoke this generation.
            isPreviewCurrent,
            getStyleRevisionIds: () => writingGeneration?.styleRevisionIds ?? [],
            getAssociatedImages: () => writingGeneration?.associatedImages ?? imageScope?.writingMaterials ?? [],
            getWritingContext: () => writingGeneration?.context,
            getSourceValidity: () => writingGeneration?.isSourceCurrent,
            getGenerationInputSnapshot: () => writingGeneration
                ? cloneGenerationInputSnapshot(writingGeneration.generationInput) : undefined,
            onDiagnostic: (diagnostic) => {
                if (this.host.settings.debug) this.host.log("PA Agent writing delivery", diagnostic);
            },
        } : undefined);
        let imageCapability: AgentCapability | undefined;
        let imageGenerationCapability: AgentCapability | undefined;
        if (imageScope?.hasImages) {
            const capability = createChatToolCapability(createResolveChatImagesTool(imageScope), { providerId: "chat-images" });
            capability.executionMode = "sequential";
            if (!commandCapabilities.register(capability)) throw new Error("Chat image capability unavailable.");
            imageCapability = capability;
        }
        if (options.createImage) {
            if (!options.conversationId || options.createImage.conversationId !== options.conversationId
                || !options.createImage.stableMessageId || !options.createImage.operationId) {
                throw new Error("Image generation host identity is unavailable.");
            }
            const hostImageBinding = options.createImage;
            const scopedImageBinding: typeof hostImageBinding = {
                ...hostImageBinding,
                submit: async (input, isSourceCurrent, requestLineage, _imageSourceCurrent, runtime, source) => {
                    let textSource: import('../chat/composer-draft').ComposerImageTextSource | undefined;
                    try {
                        throwIfAborted(source?.signal);
                        if (input.sourceNotePath && !hostImageBinding.resolveImageNoteSource) {
                            throw new ImagePreacceptError('source_unavailable');
                        }
                        textSource = await hostImageBinding.resolveImageNoteSource?.(input, source?.guard, source?.signal);
                        throwIfAborted(source?.signal);
                    } catch (error) {
                        if (error instanceof ImagePreacceptError) throw error;
                        throw new ImagePreacceptError(isAbortError(error, source?.signal) ? 'cancelled' : 'source_unavailable',
                            isAbortError(error, source?.signal) ? 'needs_user' : 'correct_input', { cause: error });
                    }
                    const selectedLineage = requestLineage ?? hostImageBinding.resolveRequestLineage?.(input, undefined);
                    const lineage = textSource ? unionInputLineages(selectedLineage, textSource.inputLineage) : selectedLineage;
                    if (!lineage || !sourceRun.admitsLineage(lineage)) {
                        throw new ImagePreacceptError('source_changed', 'stale');
                    }
                    let imageSourceCurrent: () => boolean;
                    try {
                        const attachmentValidity = await captureAttachmentSourceValidity(lineage);
                        const sourceLineageCurrent = sourceRun.captureImageTaskSourceValidity(lineage);
                        imageSourceCurrent = () => sourceLineageCurrent()
                            && (!attachmentValidity || attachmentValidity());
                        throwIfAborted(source?.signal);
                        if (!imageSourceCurrent() || source?.guard?.isCurrent() === false) {
                            throw new ImagePreacceptError('source_changed', 'stale');
                        }
                    } catch (error) {
                        if (error instanceof ImagePreacceptError) throw error;
                        throw new ImagePreacceptError(isAbortError(error, source?.signal) ? 'cancelled' : 'source_changed',
                            isAbortError(error, source?.signal) ? 'needs_user' : 'stale', { cause: error });
                    }
                    return await hostImageBinding.submit(input, isSourceCurrent, lineage, imageSourceCurrent, runtime,
                        { ...source, ...(textSource ? { textSource } : {}) });
                },
            };
            imageGenerationCapability = createChatToolCapability(createCreateImageTool(scopedImageBinding), { providerId: "chat-image-generation" });
            imageGenerationCapability.executionMode = "sequential";
            if (!commandCapabilities.register(imageGenerationCapability)) throw new Error("Image generation capability unavailable");
        }
        if (options.ghostPublishing && (this.options.runtimePlatform ?? "desktop") === "desktop") {
            const binding = options.ghostPublishing;
            if (!options.conversationId || binding.conversationId !== options.conversationId || !binding.stableMessageId) {
                throw new Error("Ghost publishing host identity is unavailable.");
            }
            const ghostTool = createPrepareGhostPostTool(binding);
            ghostPublishingCapability = createChatToolCapability(ghostTool, {
                providerId: "chat-ghost-publishing", platform: "desktop",
            });
            ghostPublishingCapability.executionMode = "sequential";
            if (!commandCapabilities.register(ghostPublishingCapability)) throw new Error("Ghost publishing capability unavailable.");
        }
        if (options.imageStatus) {
            if (!options.conversationId || options.imageStatus.conversationId !== options.conversationId) {
                throw new Error('Image status is not bound to this conversation');
            }
            imageStatusCapability = createChatToolCapability(createImageStatusTool(options.imageStatus), { providerId: 'chat-image-status' });
            if (!commandCapabilities.register(imageStatusCapability)) throw new Error('Image status capability unavailable');
        }
        if (options.operationsStatus) {
            if (!options.conversationId || options.operationsStatus.conversationId !== options.conversationId) {
                throw new Error('Operations status is not bound to this conversation');
            }
            operationsStatusCapability = createChatToolCapability(
                createOperationsStatusTool(options.operationsStatus),
                { providerId: 'operations-status' },
            );
            if (!commandCapabilities.register(operationsStatusCapability)) throw new Error('Operations status capability unavailable');
            if (!commandCapabilities.register(createObsidianSdkStatusCapability(options.operationsStatus))) {
                throw new Error('Obsidian SDK Operations status capability unavailable');
            }
        }
        if (writingContextHost) {
            const candidates = runSourceSelection ? (await Promise.all(writingContextHost.candidates.map(async candidate => {
                const lineage = await resolveWritingVersionInputLineage(candidate,
                    id => writingContextHost.versions.get(id));
                await captureStyles(lineage);
                checkingParentLineage = lineage;
                const admitted = sourceRun.admitsLineage(lineage);
                checkingParentLineage = undefined;
                if (!admitted) return undefined;
                admittedParentLineages.set(candidate.id, lineage);
                admittedParentSourceValidity.set(candidate.id, { textHash: candidate.textHash,
                    isCurrent: sourceRun.captureLineageSourceValidity(lineage) });
                return candidate;
            }))).filter((candidate): candidate is NonNullable<typeof candidate> => Boolean(candidate))
                : writingContextHost.candidates;
            writingContextRun = new WritingContextRun({
                ...writingContextHost, runId,
                candidates,
                ...(runSourceSelection?.scope === 'web' ? { styles: { prepare: async () => ({
                    context: '', revisionIds: [], isCurrent: () => true,
                }) } } : runSourceSelection ? { styles: { prepare: async (...args: Parameters<typeof writingContextHost.styles.prepare>) => {
                    const prepared = await writingContextHost.styles.prepare(...args);
                    if (prepared.context || prepared.revisionIds.length) {
                        styleGuards.set(styleKey(prepared.revisionIds),
                            prepared.isSourceCurrent?.bind(prepared) ?? (() => false));
                    }
                    return prepared;
                } } } : {}),
                isCurrent: () => sourceRunActive && options.isCurrent?.() !== false && writingContextHost.isCurrent(),
                isParentCurrent: parent => writingContextHost.isParentCurrent(parent)
                    && (!runSourceSelection || sourceRun.admitsLineage(admittedParentLineages.get(parent.id))),
                isParentSourceCurrent: parent => (writingContextHost.isParentSourceCurrent?.(parent)
                    ?? writingContextHost.isParentCurrent(parent))
                    && (!runSourceSelection || (admittedParentSourceValidity.get(parent.id)?.textHash === parent.textHash
                        && admittedParentSourceValidity.get(parent.id)?.isCurrent() === true)),
                verifyImages: async (refs, signal) => {
                    throwIfAborted(signal);
                    if (imageScope) return imageScope.verifyWritingMaterials(refs, signal);
                    if (refs.length) throw new ChatImageRequestError("source_unavailable");
                    return { images: [], isCurrent: () => sourceRunActive && options.isCurrent?.() !== false && writingContextHost.isCurrent() };
                },
            });
            writingContextCapability = createWritingContextCapability(writingContextRun, {
                outputBudgetChars: Number.MAX_SAFE_INTEGER,
                getBudget: () => ({ ...writingContextBudget,
                    remainingMemoryChars: Math.max(0, Math.min(writingContextBudget.remainingMemoryChars,
                        MEMORY_CONTEXT_MAX_CHARS - formatBackground(injectedContext).length - 2)) }),
                onPrepared: context => imageScope?.selectWritingMaterials(context.images.map(image => image.ref)),
            });
            if (!commandCapabilities.register(writingContextCapability)) throw new Error("Writing context capability unavailable");
        }
        if (options.writingHistoryHost) {
            if (!options.conversationId || options.writingHistoryHost.conversationId !== options.conversationId) {
                throw new Error('Writing history is not bound to this conversation');
            }
            writingHistoryCapability = createChatToolCapability(createWritingHistoryTool({
                ...options.writingHistoryHost, admitVersion: admitHistoryVersion,
                onObservation: (observation, admissions) => writingHistoryObservations.set(JSON.stringify(observation), admissions),
            }), { providerId: 'chat-writing-history' });
            writingHistoryCapability.executionMode = 'sequential';
            if (!commandCapabilities.register(writingHistoryCapability)) throw new Error('Writing history capability unavailable');
        }
        await recordStartupTimingAsync(
            "capability_preload",
            () => traceAgentPhase(debug, 'capability_preload', () => this.loadAdditionalCapabilityProviders(`${runId}:capability-preload`, options.signal)),
        );
        const hostContext = await recordStartupTimingAsync(
            "host_context",
            () => traceAgentPhase(debug, 'host_context', () => this.loadCanonicalHostContextForRun(options, runId, options.signal)),
        );
        startupTimings.push({
            phase: "runtime_startup_total",
            elapsedMs: Math.max(0, Date.now() - runtimeStartedAt),
            metadata: {
                promptLength: options.prompt.length,
                memoryMode: options.memoryMode,
            },
        });
        const exportableToolNames = new Set(
            this.toolRegistry.listDefinitions().map((definition) => definition.name),
        );
        const availableSemanticToolNames = new Set<string>(
            APPROVED_FIRST_TURN_READ_TOOL_NAMES
                .filter((toolName) => exportableToolNames.has(toolName))
                .filter((toolName) => options.memoryMode !== "skip-memory" || toolName !== "search_memory"),
        );
        if (this.host.memoryActions && exportableToolNames.has("manage_memory")) {
            availableSemanticToolNames.add("manage_memory");
        }
        if (this.host.insightActions && exportableToolNames.has("manage_saved_insight")) {
            availableSemanticToolNames.add("manage_saved_insight");
        }
        if (exportableToolNames.has(EXECUTE_CODE_TOOL_NAME)) {
            availableSemanticToolNames.add(EXECUTE_CODE_TOOL_NAME);
        }
        if (exportableToolNames.has(EXECUTE_OBSIDIAN_CODE_TOOL_NAME)) {
            availableSemanticToolNames.add(EXECUTE_OBSIDIAN_CODE_TOOL_NAME);
        }
        if (operationsActionsEligible) {
            for (const toolName of CORE_WRITE_TOOL_NAMES.filter((toolName) => this.toolRegistry.getDefinition(toolName))) {
                availableSemanticToolNames.add(toolName);
            }
            if (this.toolRegistry.getDefinition(EXECUTE_OPERATIONS_TOOL_NAME)) {
                availableSemanticToolNames.add(EXECUTE_OPERATIONS_TOOL_NAME);
            }
        }
        const loadedToolNames = new Set<string>();
        const emptyToolDisclosure = projectPaAgentToolDisclosure({
            schemas: [],
            definitions: [],
            predisclosedToolNames: [],
            loadedToolNames,
        });
        let activeToolDisclosure: PaAgentToolDisclosureProjection = emptyToolDisclosure;
        const loaderCapability = createLoadToolsCapability({
            loadedToolNames,
            getDisclosure: () => activeToolDisclosure,
            assertCurrent: assertRequestCurrent,
        });
        if (!commandCapabilities.register(loaderCapability)) {
            throw new Error("PA Agent tool disclosure capability unavailable");
        }
        const availableMetaToolNames = new Set<string>();
        availableMetaToolNames.add(PA_AGENT_LOAD_TOOLS_TOOL_NAME);
        if (writingContextCapability) availableMetaToolNames.add(GET_WRITING_CONTEXT);
        if (imageScope?.hasImages) availableMetaToolNames.add(RESOLVE_CHAT_IMAGES);
        if (options.createImage && exportableToolNames.has("create_image")) availableSemanticToolNames.add("create_image");
        if (ghostPublishingCapability && exportableToolNames.has("prepare_ghost_post")) availableSemanticToolNames.add("prepare_ghost_post");
        if (this.toolRegistry.getDefinition(LOAD_SKILL_TOOL_NAME)) {
            availableMetaToolNames.add(LOAD_SKILL_TOOL_NAME);
        }
        if (writingHistoryCapability) availableMetaToolNames.add('read_writing_history');
        if (pageletHistoryCapability) availableMetaToolNames.add(READ_PAGELET_ATTACHMENT);
        if (imageStatusCapability) availableMetaToolNames.add('get_image_status');
        if (operationsStatusCapability) availableMetaToolNames.add('get_operations_status');
        const hostPolicy = createPaAgentHostPolicy();
        // Structured host controls apply before dispatch. Natural-language task
        // boundaries are interpreted by the same main Agent and admitted below.
        const fixedBlockedToolNames = new Set<string>([
            ...(options.memoryMode === "skip-memory" ? ["search_memory"] : []),
            ...(runSourceSelection?.scope === 'web' ? NOTE_SOURCE_TOOL_NAMES : []),
            ...(runSourceSelection?.scope === 'notes' ? ['webSearch'] : []),
        ]);
        const toolUseConstraints: PaAgentToolUseConstraints = {
            blockedToolNames: fixedBlockedToolNames,
        };
        const initialControlSnapshot = createInitialAgentControlSnapshot({
            ...(toolUseConstraints ? { constraints: toolUseConstraints } : {}),
            availableSemanticToolNames,
            availableMetaToolNames,
        });

        const toolRegistry = this.toolRegistry;
        const planner = this.planner;
        const contextManager = this.contextManager;
        const contextSummarizer = this.contextSummarizer;
        let runSummaries: PaAgentContextSummaries = {};
        let acceptedHistory: ChatMessage[] = [];
        let acceptedHistorySource: readonly ChatMessage[] | undefined;
        const toolSummaryAttempts = new Map<string, PaAgentToolSummarySource>();
        const readNoteSummaryMemo = new Map<string, string>();
        let actionProjectionMode: "native" | "compat" = "compat";
        const captureHistory = (history: ChatMessage[]): ChatMessage[] => history.map(message => {
            // Keep the run-owned finite fragment's source proof through the
            // budget/summary snapshot; it contains no historical prose or tools.
            if (sourceRun.isOwnedHistoricalActionFragment(message)) return message;
            const metadata = readChatHistoryTurnMetadata(message);
            const inputLineage = historyInputLineage(message);
            const actionStateBinding = cloneActionStateBinding(message.actionStateBinding);
            const sourceSelection = parseRunSourceSelection(message.runSourceSelection);
            return { role: message.role, content: message.content, ...chatHistoryImageMetadata(message),
                ...(message.pageletAttachment ? { pageletAttachment: message.pageletAttachment } : {}),
                ...(message.writingVersionId ? { writingVersionId: message.writingVersionId } : {}),
                ...(message.actionStates ? { actionStates: message.actionStates } : {}),
                ...(actionStateBinding ? { actionStateBinding } : {}),
                ...(message.hostProvenance !== undefined ? { hostProvenance: cloneChatHostProvenance(message.hostProvenance) } : {}),
                ...(sourceSelection ? { runSourceSelection: sourceSelection } : {}),
                ...(inputLineage ? { inputLineage } : {}),
                ...(metadata ? { memoryMetadata: metadata } : {}),
                ...(message.canonicalTurn ? { canonicalTurn: { ...message.canonicalTurn,
                    messages: message.canonicalTurn.messages.map(part => part.role === 'toolResult'
                        && part.toolName === READ_PAGELET_ATTACHMENT ? { ...part, content: { ...part.content,
                            // This is historical tool output. The same material remains
                            // available on demand; the live turn still receives its read in full.
                            promptText: 'The Pagelet material read in this historical call is available through read_pagelet_attachment. Use the attachmentId and offset from the call to read the original text again.',
                        } } : part),
                } } : {}) };
        });
        const currentMemoryUsage = () => {
            const context = injectedContext;
            return {
                ...(context?.governedMemoryTrace ? {
                    governedMemoryTrace: context.governedMemoryTrace.map(trace => ({ ...trace })),
                } : {}),
                ...(context?.generationInputSources ? {
                    generationInputSources: cloneGenerationInputBackgroundSources(context.generationInputSources),
                } : {}),
                ...(context?.agentInsightSelections ? {
                    agentInsightSelections: context.agentInsightSelections.map(selection => ({ ...selection })),
                } : {}),
                ...(writingGeneration ? {
                    writingGenerationInput: cloneGenerationInputSnapshot(writingGeneration.generationInput),
                } : {}),
            };
        };
        const writingPreparationInstruction = (toolMode: PaAgentModelInput['toolMode']): string | undefined => {
            if (!writingContextRun || toolMode === 'final_answer_only') return undefined;
            const prepared = currentWritingContext();
            if (prepared) {
                return `Rewording the same scene is not a reason to prepare again. Reprepare only for a user correction, new evidence that changes the selected parent, scene, conflicts or materials, or a host-reported invalid context. Necessary source work remains subject to the current permissions. Authorized parent handles (JSON data): ${JSON.stringify(writingContextRun.candidateDirectory())}`;
            }
            return `Select the parent and scene from the conversation semantically; use parentHandle=null for a new topic and omit scene when unknown. Authorized parent handles (JSON data): ${JSON.stringify(writingContextRun.candidateDirectory())}`;
        };
        type ContextInstructionReceipt = ReturnType<TaskSourceRun['captureContextInstruction']>;
        interface CanonicalProjectionResult {
            projection: PaAgentContextProjection;
            operationsGuidance: string;
            messages: BaseMessage[];
        }
        interface ReusableCanonicalProjection extends CanonicalProjectionResult {
            directory: ContextInstructionReceipt;
        }
        interface CanonicalProjectionCache {
            entry?: ReusableCanonicalProjection;
        }
        const canonicalProjectionReuseIsSafe = () => !imageScope?.hasImages
            && !options.writingRequest
            && !options.writingContextHost
            && !options.writingContext
            && !writingContextRun
            && !writingStyle
            && coldWritingVersions.size === 0
            && !injectedContext?.pageletHandoff
            && !contextRecoveryRequested
            && !options.recoveryRequested;
        const sameContextDirectory = (a: ContextInstructionReceipt, b: ContextInstructionReceipt) =>
            a.instruction === b.instruction
            && a.paths.length === b.paths.length
            && a.paths.every((path, index) => path === b.paths[index]);
        const commandDeclarationGuidance = (
            boundSchemas: ChatToolProviderSchema[] = [],
            toolDisclosure?: PaAgentToolDisclosureProjection,
        ) => options.commandInvocation
            ? formatPaAgentCommandInvocationGuidance(
                options.commandInvocation,
                toolDisclosure?.finalAnswerOnly
                    ? new Set<string>()
                    : new Set(toolDisclosure?.availableNames
                        ?? boundSchemas.map(schema => schema.function.name)
                            .filter(name => name !== REPORT_TASK_INCOMPLETE)),
                toolDisclosure?.finalAnswerOnly ? new Set<string>() : toolDisclosure?.deferredNames,
            )
            : undefined;
        const withImageContext = (input: PaAgentModelInput,
            directory?: ContextInstructionReceipt,
            boundSchemas?: ChatToolProviderSchema[],
            toolDisclosure?: PaAgentToolDisclosureProjection): PaAgentModelInput => {
            return {
                ...input,
                currentProtocol: input.currentProtocol,
                runtimeInstruction: combineRuntimeInstructions([
                    input.runtimeInstruction,
                    commandDeclarationGuidance(boundSchemas, toolDisclosure),
                    !toolDisclosure?.finalAnswerOnly && toolDisclosure?.availableNames.has("manage_agent_insight")
                        ? "When a question is confined to one named note and its text fully answers it, answer directly from the note. When earlier discussion can supply important missing context, such as the reason for a prior decision or where shared work left off, use search_conversations. Once the available evidence supports a reusable, scoped observation, you may propose it with manage_agent_insight while handling the task, even without a request to remember. Chat evidence can suffice on its own. Consult other sources when the task calls for them. Assess the sensitivity of keeping and reusing the observation. For a correction, use the insight actually mentioned in the relevant prior reply or the one the user identifies. A one-time choice never creates a standing default."
                        : undefined,
                    options.commandGuidance,
                    directory?.instruction ?? sourceRun.contextInstruction(),
                    imageScope?.hasImages ? imageScope.contextText() : undefined,
                    writingPreparationInstruction(input.toolMode),
                ]),
            };
        };
        const projectProviderModelInput = (
            input: PaAgentModelInput,
            toolDisclosure?: PaAgentToolDisclosureProjection,
        ): PaAgentModelInput => toolDisclosure
            ? {
                ...input,
                transcript: projectLoadToolsProviderTranscript(input.transcript,
                    message => this.toolRegistry.get(PA_AGENT_LOAD_TOOLS_TOOL_NAME) === loaderCapability
                        && message.toolName === PA_AGENT_LOAD_TOOLS_TOOL_NAME),
            }
            : input;
        const buildCanonicalModelInput = async (
            input: PaAgentModelInput,
            toolDefinitions: ChatToolRegistryDefinition[],
            boundSchemas: ChatToolProviderSchema[],
            budgetSnapshot: MainAnswerBudgetSnapshot,
            toolDisclosure?: PaAgentToolDisclosureProjection,
            history?: ChatMessage[],
            directory?: ContextInstructionReceipt,
            reusableProjection?: ReusableCanonicalProjection,
        ) =>
            this.buildPaAgentCanonicalModelInput(
                { ...projectionOptions(), chatHistory: history ?? acceptedHistory },
                withImageContext(projectProviderModelInput(input, toolDisclosure), directory, boundSchemas, toolDisclosure),
                toolConstraintsFromAgentControlSnapshot(input.controlSnapshot) ?? toolUseConstraints,
                toolDefinitions,
                toolDisclosure,
                injectedContext,
                boundSchemas,
                runSummaries,
                actionProjectionMode,
                budgetSnapshot.modelBudgetFacts,
                reusableProjection,
            );
        const previewCanonicalModelInput = async (
            input: PaAgentModelInput,
            toolDefinitions: ChatToolRegistryDefinition[],
            boundSchemas: ChatToolProviderSchema[],
            budgetSnapshot: MainAnswerBudgetSnapshot,
            toolDisclosure?: PaAgentToolDisclosureProjection,
            cache?: CanonicalProjectionCache,
        ) => {
            const directory = sourceRun.captureContextInstruction();
            const reusable = cache?.entry;
            if (canonicalProjectionReuseIsSafe() && reusable
                && sameContextDirectory(reusable.directory, directory)) {
                return reusable.projection;
            }
            if (cache) cache.entry = undefined;
            const providerInput = projectProviderModelInput(input, toolDisclosure);
            const projected = await this.projectPaAgentCanonicalModelInput(
                { ...projectionOptions(), chatHistory: acceptedHistory },
                withImageContext(providerInput, directory, boundSchemas, toolDisclosure),
                toolConstraintsFromAgentControlSnapshot(input.controlSnapshot) ?? toolUseConstraints,
                toolDefinitions, toolDisclosure, injectedContext, boundSchemas,
                runSummaries, actionProjectionMode, budgetSnapshot.modelBudgetFacts,
            );
            if (cache && canonicalProjectionReuseIsSafe()) {
                cache.entry = {
                    ...projected,
                    directory,
                };
            }
            return projected.projection;
        };
        const readInjectedContext = readAdmittedInjectedContext;
        const formatBackground = (context: PaAgentInjectedContext | undefined) => formatInjectedContext({
            ...context, pageletHandoff: undefined, writingStyleContext: undefined,
        });
        const assertProviderInputCurrent = (signal?: AbortSignal): void => {
            assertRequestCurrent(signal);
        };
        const availableStyleBudget = () => {
            return {
                // The selected parent is required material. Context pressure
                // is handled on the complete request, not by refusing its read.
                remainingTextChars: Number.MAX_SAFE_INTEGER,
                remainingMemoryChars: Math.max(0, MEMORY_CONTEXT_MAX_CHARS - formatBackground(injectedContext).length - 2),
            };
        };
        interface AnswerVaultBinding {
            providerInput: Record<string, unknown>;
            promptEstimate?: PaAgentRequestEnvelopeEstimate;
            isSourceCurrent: () => boolean;
        }
        const stableProviderJson = (value: unknown): string => {
            try { return JSON.stringify(value) ?? "undefined"; } catch { return "[unserializable]"; }
        };
        const stableProviderJsonAsync = async (value: unknown, signal?: AbortSignal): Promise<string> => {
            try { return await stringifyContextAsync(value, signal) ?? 'undefined'; }
            catch (error) { if (isAbortError(error)) throw error; return '[unserializable]'; }
        };
        const buildProviderInput = async (
            input: PaAgentModelInput,
            definitions: ChatToolRegistryDefinition[],
            schemas: ChatToolProviderSchema[],
            budgetSnapshot: MainAnswerBudgetSnapshot,
            toolDisclosure?: PaAgentToolDisclosureProjection,
            projectionCache?: CanonicalProjectionCache,
        ): Promise<{ providerInput: Record<string, unknown>; vaultBinding: AnswerVaultBinding }> => {
            assertRequestCurrent(input.signal);
            // All asynchronous preparation has finished. Even an absent result
            // replaces the previous background; it must never revive old Memory.
            const backgroundGenerationSources = generationInputBackgroundSources(injectedContext);
            if (writingStyle) {
                const budget = availableStyleBudget();
                if (writingStyle.context.length <= Math.min(WRITING_STYLE_MAX_CONTEXT_CHARS, budget.remainingTextChars, budget.remainingMemoryChars)) {
                    injectedContext = { ...injectedContext, writingStyleContext: writingStyle.context };
                } else {
                    writingStyle = undefined;
                }
            }
            const directoryReceipt = sourceRun.captureContextInstruction();
            const reusableEntry = projectionCache?.entry;
            const reusableProjection = canonicalProjectionReuseIsSafe() && reusableEntry
                && sameContextDirectory(reusableEntry.directory, directoryReceipt)
                ? reusableEntry : undefined;
            if (projectionCache) {
                if (!reusableProjection) projectionCache.entry = undefined;
            }
            const { providerInput: result, projection } = await buildCanonicalModelInput(
                input,
                definitions,
                schemas,
                budgetSnapshot,
                toolDisclosure,
                acceptedHistory,
                directoryReceipt,
                reusableProjection,
            );
            const actualToolSources = projection.sourceToolMessages;
            const actualHistorySources = projection.history.sourceMessages;
            const projectedPagelet = injectedContext?.pageletHandoff
                && projection.currentContext.includes(formatInjectedContext({ pageletHandoff: injectedContext.pageletHandoff }))
                ? injectedContext.pageletHandoff : undefined;
            if (admittedPagelet && !projectedPagelet) throw new Error("Pagelet attachment was not retained in the request projection.");
            const writingContextAtRequest = currentWritingContext();
            const selectedImageDependencies: InputDependency[] = [];
            let selectedImageLineageUnknown = false;
            for (const image of imageScope?.selectedImages ?? []) {
                const historyOwner = admittedImageHistory.find(message => message.role === 'user'
                    && message.images?.some(candidate => candidate.ref.assetId === image.ref.assetId
                        && candidate.ref.contentHash === image.ref.contentHash));
                const owner = (options.images ?? []).some(current =>
                    current.ref.assetId === image.ref.assetId && current.ref.contentHash === image.ref.contentHash)
                    ? userMessageId : historyOwner?.hostProvenance?.messageId
                        ?? historyOwner?.runSourceSelection?.userMessageId;
                if (owner) selectedImageDependencies.push({ kind: 'attachment', ownerMessageId: owner, ref: { ...image.ref } });
                else selectedImageLineageUnknown = true;
            }
            const requestLineage = unionInputLineages(
                currentUserLineage,
                completeInputLineage(directoryReceipt.paths.map(path => ({ kind: 'vault', path, via: 'note' }))),
                ...actualHistorySources.map(historyInputLineage),
                ...actualToolSources.map(message => cloneInputLineage(message.inputLineage)),
                backgroundInputLineage(injectedContext, backgroundGenerationSources),
                selectedImageLineageUnknown ? unknownInputLineage(selectedImageDependencies)
                    : completeInputLineage(selectedImageDependencies),
                ...(writingContextAtRequest?.parent
                    ? [admittedParentLineages.get(writingContextAtRequest.parent.id)
                        ?? writingVersionInputLineage(writingContextAtRequest.parent)]
                    : allowLegacyWritingContext && options.writingContext
                        ? [cloneInputLineage(options.writingContext.inputLineage) ?? unknownInputLineage()] : []),
                ...(writingContextAtRequest?.styleContext ? [writingContextAtRequest.styleRevisionIds.length
                    ? completeInputLineage([{ kind: 'writing-style',
                        revisionIds: [...writingContextAtRequest.styleRevisionIds] }])
                    : unknownInputLineage()] : []),
                ...(writingStyle?.context ? [writingStyle.revisionIds.length
                    ? completeInputLineage([{ kind: 'writing-style', revisionIds: [...writingStyle.revisionIds] }])
                    : unknownInputLineage()] : []),
                ...(projectedPagelet && admittedPageletLineage
                    ? [admittedPageletLineage] : []),
            );
            answerLineageByTurn.set(input.turnId, requestLineage);
            if (this.host.getAgentInsightPromptContext) {
                const selections = injectedContext?.agentInsightContext
                    && projection.currentContext.includes(injectedContext.agentInsightContext)
                    ? injectedContext.agentInsightSelections ?? [] : [];
                legacyEvents.turnMetadata({ hasMemoryContent: selections.length > 0,
                    allowedMemorySourcePaths: [], availableInsightMentions: selections.map(item => ({ ...item })) });
            }
            sourceRun.acceptGenerationLineage(requestLineage);
            if (projectedPagelet) legacyEvents.turnMetadata({ hasMemoryContent: false,
                allowedMemorySourcePaths: [], acceptedPageletHandoffId: projectedPagelet.id,
                ...(options.conversationId && admittedPageletLineage ? { acceptedPageletAttachment: clonePageletChatAttachment({
                    schemaVersion: 1, conversationId: options.conversationId, userMessageId, originRunId: runId,
                    handoff: projectedPagelet, inputLineage: admittedPageletLineage,
                    ...(pageletSourcePolicyPaths ? { sourcePolicyPaths: pageletSourcePolicyPaths } : {}),
                }) } : {}) });
            const assertAttachmentSourcesCurrent = imageScope?.hasSelectedImages
                ? imageScope.captureSourceValidity() : undefined;
            answerAttachmentValidityByTurn.set(input.turnId, () => {
                if (options.isCurrent?.() === false) return false;
                try { assertAttachmentSourcesCurrent?.(); return true; }
                catch { return false; }
            });
            const admittedPaths = projection.sourceToolMessages.flatMap(message =>
                (message.content.sourceRecords ?? []).flatMap(record =>
                    record.path && !record.redacted && !record.statusOnly
                        && (record.kind === "context-used"
                            || (record.kind === "memory-reference" && record.citationEligible !== false))
                        ? [record.path] : []));
            const publishableAdmittedPaths = admittedPaths.filter(path => sourceRun.resolveNoteId(path) !== undefined);
            const admittedConstraint = sourceRun.state.snapshot();
            if (admittedConstraint && !sourceRun.publishAdmittedNotePaths(publishableAdmittedPaths, admittedConstraint)) {
                throw new Error("Admitted task sources changed before provider dispatch");
            }
            const isDeliveredSourceCurrent = () => options.isCurrent?.() !== false;
            const answerVaultBinding: AnswerVaultBinding = {
                providerInput: result,
                isSourceCurrent: isDeliveredSourceCurrent,
            };
            if (writingContextRun) writingContextBudget = availableStyleBudget();
            if (options.writingRequest) {
                const context = currentWritingContext();
                const styleRetained = writingContextRun?.captureGenerationRetention()
                    ?? (() => writingStyle?.isGenerationRetained?.() !== false);
                const generationRetained = () => isDeliveredSourceCurrent() && styleRetained();
                const taskSources = sourceRun.captureGenerationInputTaskSources(actualToolSources, actualHistorySources);
                const selectedImages = cloneMessageImages(context?.images ?? imageScope?.writingMaterials ?? []);
                const styleRevisionIds = [...(context?.styleRevisionIds ?? writingStyle?.revisionIds ?? [])];
                const usesStyle = Boolean(context?.styleContext || writingStyle?.context || styleRevisionIds.length);
                const parent = context?.parent
                    ? { versionId: context.parent.id, textHash: context.parent.textHash }
                    : !writingContextHost && allowLegacyWritingContext && options.writingContext
                        ? { versionId: options.writingContext.parentVersionId, textHash: options.writingContext.textHash }
                        : undefined;
                preparedWritingGeneration = {
                    isSourceCurrent: generationRetained,
                    associatedImages: selectedImages,
                    styleRevisionIds,
                    generationInput: {
                        schemaVersion: 2,
                        inputPurpose: 'writing',
                        task: taskSources,
                        lineage: toGenerationInputLineage(requestLineage, taskSources.sources),
                        ...cloneGenerationInputBackgroundSources(backgroundGenerationSources),
                        style: !usesStyle ? { state: 'none' }
                            : styleRevisionIds.length > 0
                                ? { state: 'identified', revisionIds: [...styleRevisionIds] }
                                : { state: 'unknown' },
                        images: selectedImages.map(image => ({
                            ref: { ...image.ref }, hashAlgorithm: 'sha256',
                        })),
                        parent: parent
                            ? { state: 'identified', versionId: parent.versionId,
                                textHash: { algorithm: 'sha256', value: parent.textHash } }
                            : { state: 'none' },
                        pagelet: generationInputPageletSource(projectedPagelet),
                    },
                    ...(context ? { context: { ...(context.parent ? { parentVersionId: context.parent.id } : {}),
                        ...(context.scene ? { scene: { ...context.scene } } : {}) } } : {}),
                    assertCurrent: () => {
                        assertRequestSourcesCurrent();
                        if (context && currentWritingHandle() !== context.handle) throw new Error('Writing context changed');
                    },
                };
            }
            if (imageScope?.hasImages) {
                result.messages = await buildPaAgentFinalMessagesAsync(projection.input, projection.actionHistory,
                    actionProjectionMode, imageScope.message(projection.input, input.signal),
                    projection.history, projection.currentInput, input.signal, projection);
            }
            const actualEnvelope = await measurePaAgentRequestEnvelopeAsync(result as Record<string, string>, schemas,
                result.messages as import("@langchain/core/messages").BaseMessage[], input.signal);
            const actualMaxChars = budgetSnapshot.maxPromptChars;
            if (actualEnvelope.promptChars > actualMaxChars
                || (budgetSnapshot.maxInputTokens !== undefined
                    && actualEnvelope.estimatedPromptTokens > budgetSnapshot.maxInputTokens)) {
                debug('context_capacity_pressure', { promptChars: actualEnvelope.promptChars,
                    estimatedPromptTokens: actualEnvelope.estimatedPromptTokens,
                    maxInputTokens: budgetSnapshot.maxInputTokens,
                    basis: budgetSnapshot.modelBudgetFacts.contextWindowSource });
            }
            assertProviderInputCurrent(input.signal);
            answerVaultBinding.promptEstimate = actualEnvelope;
            lastAnswerPromptChars = actualEnvelope.promptChars;
            answerVaultBinding.providerInput = result;
            answerSourceValidity = answerVaultBinding.isSourceCurrent;
            return { providerInput: result, vaultBinding: answerVaultBinding };
        };
        const prepareCanonicalProviderInput = async (
            input: PaAgentModelInput, definitions: ChatToolRegistryDefinition[], schemas: ChatToolProviderSchema[],
            budgetSnapshot: MainAnswerBudgetSnapshot,
            toolDisclosure?: PaAgentToolDisclosureProjection,
            projectionCache?: CanonicalProjectionCache,
        ): Promise<{ providerInput: Record<string, unknown>; vaultBinding: AnswerVaultBinding }> => {
            if (imageScope?.hasSelectedImages && options.imageCapability?.get() === "unsupported") throw new ChatImageRequestError("unsupported_model");
            if (imageScope?.hasSelectedImages) await imageScope.prepare(input.signal);
            return await buildProviderInput(input, definitions, schemas, budgetSnapshot, toolDisclosure, projectionCache);
        };
        const debugModelIdentity = () => ({ provider: budgetModelIdentity.provider, model: budgetModelIdentity.model });
        const model: PaAgentModel = {
            reportsProviderRequestStart: true,
            stream: (input: PaAgentModelInput): AsyncGenerator<PaAgentModelStreamChunk, void, unknown> => {
                const stream: AsyncGenerator<PaAgentModelStreamChunk, void, unknown> = (async function* (input: PaAgentModelInput) {
                const budgetSnapshot = readMainAnswerBudgetSnapshot(input.signal);
                const debugCall = createAgentDebugCall(debugRecorder, {
                    parentId: input.turnId, turnId: input.turnId, messageId: input.messageId,
                    purpose: "answer",
                    ...debugModelIdentity(),
                    lineage: { unknown: true },
                    getAttachments: imageScope ? () => imageScope.debugAttachments() : undefined,
                }, usageLedger);
                let debugConsumerEnded = false;
                let debugProviderCompletion: string | undefined;
                let debugStreamPhaseId: string | undefined;
                let answerUsageAttemptSerial = 0;
                interface AnswerUsageAttempt {
                    attemptId: string;
                    estimatedPromptTokens: number;
                    estimateMethod: string;
                    measuredPromptTokens?: number;
                    terminal: boolean;
                }
                let activeAnswerUsageAttempt: AnswerUsageAttempt | undefined;
                let lastAnswerUsageSuccess: AnswerUsageAttempt | undefined;
                const answerUsageStatus = (): "failed" | "cancelled" =>
                    input.signal?.aborted === true ? "cancelled" : "failed";
                const answerUsageEventFields = (attempt: AnswerUsageAttempt) => ({
                    ...(options.conversationId !== undefined ? { conversationId: options.conversationId } : {}),
                    runId,
                    turnId: input.turnId,
                    ...(input.messageId !== undefined ? { messageId: input.messageId } : {}),
                    attemptId: attempt.attemptId,
                    routeKey: budgetSnapshot.chatContextWindow.routeKey,
                    route: { ...budgetModelIdentity },
                    contextWindow: {
                        contextWindowTokens: budgetSnapshot.chatContextWindow.contextWindowTokens,
                        windowSource: budgetSnapshot.chatContextWindow.windowSource,
                    },
                });
                const startAnswerUsageAttempt = (
                    estimatedPromptTokens: number,
                    estimateMethod: string,
                ): void => {
                    finishAnswerUsageAttempt(answerUsageStatus());
                    answerUsageAttemptSerial += 1;
                    const attempt = {
                        attemptId: `${runId}:${input.turnId}:${input.messageId ?? 'answer'}:${answerUsageAttemptSerial}`,
                        estimatedPromptTokens,
                        estimateMethod,
                        terminal: false,
                    };
                    activeAnswerUsageAttempt = attempt;
                    options.onContextUsage?.({
                        type: "request_start",
                        ...answerUsageEventFields(attempt),
                        estimatedPromptTokens,
                        estimateMethod,
                    });
                };
                const finishAnswerUsageAttempt = (status: "failed" | "cancelled"): void => {
                    const attempt = activeAnswerUsageAttempt;
                    if (!attempt || attempt.terminal) return;
                    attempt.terminal = true;
                    activeAnswerUsageAttempt = undefined;
                    options.onContextUsage?.({
                        type: "request_end",
                        ...answerUsageEventFields(attempt),
                        status,
                    });
                };
                const recordAnswerUsageDiagnostic = (measuredPromptTokens: number): void => {
                    if (!Number.isSafeInteger(measuredPromptTokens) || measuredPromptTokens < 0) return;
                    const attempt = activeAnswerUsageAttempt;
                    if (attempt && !attempt.terminal) {
                        attempt.measuredPromptTokens = measuredPromptTokens;
                        return;
                    }
                    // A usage frame can follow provider completion. Correct only
                    // that committed success; a newer active attempt owns the frame.
                    if (lastAnswerUsageSuccess && (!attempt || attempt === lastAnswerUsageSuccess)) {
                        lastAnswerUsageSuccess.measuredPromptTokens = measuredPromptTokens;
                        options.onContextUsage?.({
                            type: "request_success",
                            ...answerUsageEventFields(lastAnswerUsageSuccess),
                            inputTokens: measuredPromptTokens,
                            measured: true,
                        });
                    }
                };
                const finishAnswerUsageSuccess = (): void => {
                    const attempt = activeAnswerUsageAttempt;
                    if (!attempt || attempt.terminal) return;
                    attempt.terminal = true;
                    activeAnswerUsageAttempt = undefined;
                    lastAnswerUsageSuccess = attempt;
                    options.onContextUsage?.({
                        type: "request_success",
                        ...answerUsageEventFields(attempt),
                        inputTokens: attempt.measuredPromptTokens ?? attempt.estimatedPromptTokens,
                        measured: attempt.measuredPromptTokens !== undefined,
                    });
                };
                const notifyAnswerProviderRequestFailed = (): void => {
                    finishAnswerUsageAttempt(input.signal?.aborted === true ? "cancelled" : "failed");
                    input.notifyProviderRequestFailed?.();
                };
                try {
                const activeToolUseConstraints = toolConstraintsFromAgentControlSnapshot(input.controlSnapshot)
                    ?? toolUseConstraints;
                const exportFilter = {
                    ...activeToolUseConstraints,
                    blockedToolNames: new Set([
                        ...(activeToolUseConstraints.blockedToolNames ?? []), ...fixedBlockedToolNames,
                    ]),
                    includeActions: operationsActionsEligible,
                };
                const schemaResult = toolRegistry.exportProviderSchemasSafe(exportFilter);
                if (!schemaResult.ok) {
                    legacyEvents.activity("fallback-tool-disabled", "Native tool schema export failed", {
                        legacyStatus: { type: "fallback", reason: "Native tool schema export failed." } satisfies ChatAgentStatus,
                    });
                }
                const exportedSchemas = schemaResult.ok ? schemaResult.schemas : [];
                const exportedDefinitions = schemaResult.ok ? toolRegistry.listDefinitions(exportFilter) : [];
                const actualCapabilityIsExportable = (name: string, capability: AgentCapability | undefined) => {
                    const available = exportedSchemas.some(schema => schema.function.name === name);
                    return available && toolRegistry.get(name) === capability;
                };
                const predisclosedToolNames = [
                    ...(imageCapability && actualCapabilityIsExportable(RESOLVE_CHAT_IMAGES, imageCapability)
                        ? [RESOLVE_CHAT_IMAGES] : []),
                    ...(writingContextCapability && actualCapabilityIsExportable(GET_WRITING_CONTEXT, writingContextCapability)
                        ? [GET_WRITING_CONTEXT] : []),
                    ...(ghostPublishingCapability && actualCapabilityIsExportable("prepare_ghost_post", ghostPublishingCapability)
                        ? ["prepare_ghost_post"] : []),
                    ...(options.commandInvocation?.definition === paAgentCreateImageCommandDefinition
                        && imageGenerationCapability
                        && actualCapabilityIsExportable("create_image", imageGenerationCapability)
                        ? ["create_image"] : []),
                    ...(runSourceSelection?.scope === "web" && exportedSchemas.some(schema => schema.function.name === "webSearch")
                        ? ["webSearch"] : []),
                ];
                const toolDisclosure = projectPaAgentToolDisclosure({
                    schemas: exportedSchemas,
                    definitions: exportedDefinitions,
                    predisclosedToolNames,
                    loadedToolNames,
                    loaderToolName: PA_AGENT_LOAD_TOOLS_TOOL_NAME,
                    finalAnswerOnly: input.toolMode === "final_answer_only",
                });
                activeToolDisclosure = toolDisclosure;
                const schemas = [...toolDisclosure.schemas];
                schemas.push(taskIncompleteOutputSchema());
                const nativeContextHandle = currentWritingHandle();
                if (nativeWritingRequest && nativeContextHandle && input.controlSnapshot?.writingOutput === "present_writing") {
                    schemas.push(nativeWritingOutputSchema(nativeWritingRequest, nativeContextHandle));
                }
                const toolDefinitions = [...toolDisclosure.definitions];
                const projectionCache: CanonicalProjectionCache = {};
                const streamAttempt: { binding?: AnswerVaultBinding } = {};
                const invokeAttempt: { binding?: AnswerVaultBinding } = {};
                const createAnswerModel = async (attempt: { binding?: AnswerVaultBinding }) =>
                    await planner.createFinalAnswerModel(0.8, {
                        transport: "native",
                        expectedModelIdentity: budgetModelIdentity,
                        ...(budgetSnapshot.modelBudgetFacts.maxTokens
                            ? { maxTokens: budgetSnapshot.modelBudgetFacts.maxTokens } : {}),
                        qwenRequestOptions: options.qwenRequestOptions,
                        providerRequestScope,
                        agentDebugCall: debugCall,
                        prepareProviderRequest: async signal => {
                            await traceAgentPhase(debug, 'provider_source_prepare', async () => {
                                if (!attempt.binding) throw new Error("Answer vault observation projection is not bound");
                                assertProviderInputCurrent(signal ?? undefined);
                            }, { turnId: input.turnId, stage: 'answer' });
                        },
                        onProviderRequestStart: () => {
                            const phaseInstanceId = createAgentDebugPhaseInstanceId();
                            debug('provider_admission:start', { turnId: input.turnId, stage: 'answer', phaseInstanceId });
                            try {
                                const binding = attempt.binding;
                                if (!binding) throw new Error("Answer vault observation projection is not bound");
                                const estimatedPromptTokens = binding.promptEstimate?.estimatedPromptTokens;
                                if (typeof estimatedPromptTokens !== "number"
                                    || !Number.isSafeInteger(estimatedPromptTokens) || estimatedPromptTokens < 0) {
                                    throw new Error("Answer prompt estimate is unavailable");
                                }
                                if (binding.promptEstimate && debugCall) debugCall.promptEstimate = {
                                    tokens: binding.promptEstimate.estimatedPromptTokens,
                                    method: binding.promptEstimate.estimateMethod,
                                };
                                assertProviderInputCurrent(input.signal);
                                startAnswerUsageAttempt(
                                    estimatedPromptTokens,
                                    binding.promptEstimate?.estimateMethod ?? "unknown",
                                );
                                answerSourceValidity = binding.isSourceCurrent;
                                writingGeneration = preparedWritingGeneration;
                                input.notifyProviderRequestStarted?.();
                                debug('provider_admission:end', { turnId: input.turnId, stage: 'answer', phaseInstanceId });
                            } catch (error) {
                                debug('provider_admission:error', { turnId: input.turnId, stage: 'answer', phaseInstanceId, ...describeAgentError(error) });
                                throw error;
                            }
                        },
                        onProviderRequestFailed: notifyAnswerProviderRequestFailed,
                        onProviderRequestDiagnostic: requestDiagnostic("answer", input.turnId),
                        isProviderRequestTraceEnabled: debugEnabled,
                        onProviderRequestTrace: (event: import('./obsidian-fetch').ProviderRequestTrace) =>
                            debug(event.phase, { ...event, stage: 'answer', turnId: input.turnId, observationSource: 'transport' }),
                    });
                const llm = await traceAgentPhase(debug, 'model_create', () => createAnswerModel(streamAttempt), { turnId: input.turnId });
                actionProjectionMode = llm instanceof ChatOpenAI ? "native" : "compat";
                if (nativeWritingRequest && !asNativeToolBindableModel(llm)) {
                    throw new Error("Native writing requires model tool binding.");
                }
                const streamedToolNames = new Map<string, string>();
                const prompt = createPaAgentAnswerStreamPrompt();
                const streamRunnable = bindStreamingToolsIfAvailable(llm, schemas);
                const streamChain = prompt.pipe(streamRunnable) as unknown as NativeToolStreamingAndInvocableRunnable;
                let invokeChain: NativeToolStreamingAndInvocableRunnable | undefined;
                const chain: NativeToolStreamingAndInvocableRunnable = {
                    stream: (request, config) => {
                        assertProviderInputCurrent(input.signal);
                        if (!streamAttempt.binding) throw new Error("Answer vault observation projection is not bound");
                        return streamChain.stream(request, config);
                    },
                    invoke: async (request, config) => {
                        assertProviderInputCurrent(input.signal);
                        if (!invokeAttempt.binding) throw new Error("Answer vault observation projection is not bound");
                        if (!invokeChain) {
                            const invokeLlm = await traceAgentPhase(debug, 'model_create', () => createAnswerModel(invokeAttempt), { turnId: input.turnId });
                            if (actionProjectionMode === "native" && !(invokeLlm instanceof ChatOpenAI)) {
                                throw new Error("Invoke adapter cannot represent the native action history");
                            }
                            if (nativeWritingRequest && !asNativeToolBindableModel(invokeLlm)) {
                                throw new Error("Native writing requires model tool binding.");
                            }
                            invokeChain = prompt.pipe(
                                bindStreamingToolsIfAvailable(invokeLlm, schemas),
                            );
                        }
                        return invokeChain.invoke(request, config);
                    },
                };
                // The loop already accepted the materials. Model creation and
                // physical requests consume that snapshot without preparing it again.
                const providerInput = input;
                // Finalization cannot run optional summaries, so a full preview
                // here would only duplicate the projection used by final assembly.
                const preview = input.toolMode === "final_answer_only"
                    ? undefined
                    : await previewCanonicalModelInput(
                        providerInput, toolDefinitions, schemas, budgetSnapshot, toolDisclosure, projectionCache);
                const needsHistorySummary = preview?.history.historyBudgetLimited === true;
                if (input.toolMode !== "final_answer_only" && preview?.outcome.needsCompaction) {
                    // Prepare the selected image inputs before optional compaction.
                    if (imageScope?.hasSelectedImages) {
                        if (options.imageCapability?.get() === "unsupported") throw new ChatImageRequestError("unsupported_model");
                        await imageScope.prepare(providerInput.signal);
                    }
                    const startedAt = Date.now();
                    let modelCalls = 0;
                    // Each physical summary request owns its 30-minute attempt
                    // budget. The orchestration block itself must not impose an
                    // older short aggregate deadline across multiple requests.
                    const preparation = new TurnExecutionDeadline(
                        input.signal,
                        Number.POSITIVE_INFINITY,
                        "context_summary_timeout",
                    );
                    const tools = new Map(runSummaries.tools);
                    // Summary models are tool-free and share the run's provider request scope.
                    // Each summary consumes the accepted source snapshot and owns its attempt budget.
                    const invokeForSource = (source?: PaAgentToolSummarySource): PaAgentSummaryInvoke => async (payload, signal) => {
                        const summaryCall = createAgentDebugCall(debugRecorder, {
                            parentId: input.turnId, turnId: input.turnId, purpose: "context_summary",
                            ...debugModelIdentity(),
                            lineage: { unknown: true },
                        }, usageLedger);
                        if (!summaryCall) throw new Error('Summary usage accounting is unavailable');
                        let estimatedPromptTokens: number | undefined;
                        const budgetActivity = auxiliarySummaryBudget.begin(summaryCall.callId, payload.maxOutputTokens);
                        const summaryAttemptClock = createPaAgentSummaryAttemptClock(signal);
                        try {
                        const summarySource = source;
                        const summaryModel = await planner.createFinalAnswerModel(0, {
                            transport: "native", maxTokens: payload.maxOutputTokens,
                            expectedModelIdentity: budgetModelIdentity,
                            qwenRequestOptions: { enableThinking: false }, providerRequestScope,
                            agentDebugCall: summaryCall,
                            prepareProviderRequest: async prepareSignal => {
                                assertRequestCurrent(prepareSignal ?? undefined);
                            },
                            onProviderRequestStart: () => {
                                assertRequestCurrent(signal);
                                if (estimatedPromptTokens === undefined) throw new Error('Context summary budget is not prepared');
                                summaryCall.promptEstimate = { tokens: estimatedPromptTokens, method: 'cjk_json_messages' };
                                budgetActivity.admit(estimatedPromptTokens);
                                summaryAttemptClock.start();
                            },
                            onProviderRequestFailed: summaryAttemptClock.failed,
                            onProviderRequestDiagnostic: requestDiagnostic("context_summary", input.turnId),
                            onProviderRequestTrace: (event: import('./obsidian-fetch').ProviderRequestTrace) =>
                                debug(event.phase, { ...event, stage: 'context_summary', turnId: input.turnId, observationSource: 'transport' }),
                            isProviderRequestTraceEnabled: debugEnabled,
                        });
                        assertRequestCurrent(signal);
                        const bindingHistorySources = payload.bindingSourceMessages
                            ? [...payload.bindingSourceMessages] : [];
                        let expectedSources: readonly PaAgentSummaryBindingSource[];
                        const suppliedSources = payload.bindingSources ?? [];
                        if (summarySource) {
                            expectedSources = [{ index: 1, role: "tool", content: summarySource.content.promptText,
                                actionResult: projectPaAgentToolStatus(summarySource) }];
                        } else {
                            if (
                                bindingHistorySources.length !== suppliedSources.length
                            ) {
                                throw new Error("Context summary source changed before dispatch");
                            }
                            let sourceMatchesProjection = true;
                            for (const [index, item] of suppliedSources.entries()) {
                                const message = bindingHistorySources[index];
                                const content = message ? await prepareContextSteps(historySummaryContentSteps(message), signal) : undefined;
                                const actionStates = message ? projectPaAgentSummaryActionStates(message) : undefined;
                                if (!message || message.role !== item.role || content !== item.content
                                    || stableProviderJson(item.actionStates) !== stableProviderJson(actionStates)) {
                                    sourceMatchesProjection = false;
                                    break;
                                }
                            }
                            if (!sourceMatchesProjection) {
                                throw new Error("Context summary source changed before dispatch");
                            }
                            expectedSources = suppliedSources;
                        }
                        if (stableProviderJson(payload.bindingSources ?? []) !== stableProviderJson(expectedSources)) {
                            throw new Error("Context summary source changed before dispatch");
                        }
                        if (!summarySource) {
                            const currentHistory = acceptedHistory;
                            for (const [offset, source] of suppliedSources.entries()) {
                                const current = currentHistory[source.index - 1];
                                if (!current || !isCurrentHistorySummary({ text: '', sourceMessages: [bindingHistorySources[offset]] }, [current])) {
                                    throw new Error('Context summary source changed before invoke');
                                }
                            }
                            const coveredCount = payload.bindingCoveredMessageCount;
                            if (!Number.isInteger(coveredCount) || coveredCount! <= 0 || coveredCount! > currentHistory.length) {
                                throw new Error('Context summary covered source domain is unavailable');
                            }
                            const coveredHistory = currentHistory.slice(0, coveredCount);
                            const protectedIndexes = await prepareContextSteps(protectedHistorySourceIndexesSteps(coveredHistory), signal);
                            if (stableProviderJson([...protectedIndexes]) !== stableProviderJson(payload.bindingProtectedSourceIndexes)
                                || [...protectedIndexes].some(index => !suppliedSources.some(source => source.index === index))) {
                                throw new Error('Context summary protected source domain changed');
                            }
                            const retainedFacts = await prepareContextSteps(projectPaAgentRetainedActionFactsSteps(coveredHistory), signal);
                            if (!await prepareContextSteps(matchesPaAgentHistorySummaryPayloadSteps(payload.messages,
                                expectedSources, protectedIndexes, retainedFacts, payload.bindingPreviousSummary), signal)) {
                                throw new Error('Context summary action anchors or free sources changed');
                            }
                        }
                        estimatedPromptTokens = await estimatePaAgentTextTokensAsync(
                            await stableProviderJsonAsync(payload.messages, signal), signal);
                        modelCalls++;
                        const response = await summaryModel.invoke(payload.messages, { signal: summaryAttemptClock.signal });
                        // The provider has already returned this usage. Record it even if
                        // the source changed while the request was in flight.
                        observeAgentDebugResponse(summaryCall, response, "replace", "provider-usage", "usage_only");
                        const cancelledBeforeDelivery = summaryAttemptClock.signal.aborted
                            || signal.aborted || input.signal?.aborted === true;
                        if (cancelledBeforeDelivery || !sourceRun.isCurrent()) {
                            observeAgentDebugCall(summaryCall, { phase: 'consumer_end', status: 'cancelled',
                                missingReason: 'cancelled_before_delivery' });
                            return undefined;
                        }
                        assertProviderCompletion(response);
                        observeAgentDebugResponse(summaryCall, response, "replace", "provider-usage", "content_only");
                        observeAgentDebugCall(summaryCall, { phase: "consumer_end", status: "completed",
                            timing: { event: "consumer_end", at: agentDebugNow() } });
                        return stringifyChunkContent(response);
                        } catch (error) {
                            observeAgentDebugCall(summaryCall, { phase: "error", status: signal?.aborted ? "cancelled" : "failed", error: agentDebugError(error) });
                            throw error;
                        } finally {
                            summaryAttemptClock.dispose();
                            budgetActivity.finish();
                        }
                    };
                    const phaseInstanceId = createAgentDebugPhaseInstanceId();
                    const summaryPhaseStartedAt = agentDebugNow();
                    let summaryPhaseFailed = false;
                    debug('context_summary:start', { turnId: input.turnId, phaseInstanceId });
                    try {
                        const historySources = acceptedHistory;
                        const previousHistorySummary = runSummaries.history;
                        const history = needsHistorySummary ? await contextSummarizer.prepareHistory({
                            history: historySources ?? [],
                            historyBudgetChars: preview.historyBudgetChars,
                            coldWritingVersions: projectionOptions().coldWritingVersions,
                            protectedWritingVersionIds: projectionOptions().protectedWritingVersionIds,
                            invoke: invokeForSource(), signal: preparation.signal,
                            deadlineManagedByInvoke: true,
                        }) : runSummaries.history;
                        runSummaries = { history, tools };
                        if (history !== previousHistorySummary) {
                            projectionCache.entry = undefined;
                        }
                        let remaining = await previewCanonicalModelInput(
                            providerInput, toolDefinitions, schemas, budgetSnapshot, toolDisclosure, projectionCache);
                        for (const source of getPaAgentToolSummaryCandidates(providerInput.transcript)) {
                            if (!remaining.outcome.needsCompaction) break;
                            if (toolSummaryAttempts.get(source.id) === source) continue;
                            // A failed or non-reducing optional summary must not
                            // repeat on every turn while its exact source is unchanged.
                            toolSummaryAttempts.set(source.id, source);
                            const summary = await contextSummarizer.prepareTool({ source,
                                ...(canReuseReadNoteSummary(source) ? { readNoteSummaryMemo } : {}),
                                invoke: invokeForSource(source), signal: preparation.signal,
                                deadlineManagedByInvoke: true });
                            if (summary) {
                                tools.set(source.id, summary);
                                projectionCache.entry = undefined;
                                remaining = await previewCanonicalModelInput(
                                    providerInput, toolDefinitions, schemas, budgetSnapshot, toolDisclosure, projectionCache);
                            }
                        }
                    } catch (error) {
                        summaryPhaseFailed = true;
                        // Optional compaction failure keeps complete original context;
                        // user cancellation still ends the run.
                        if (input.signal?.aborted) throw error;
                    } finally {
                        preparation.dispose();
                        debug(summaryPhaseFailed ? 'context_summary:error' : 'context_summary:end', {
                            turnId: input.turnId, phaseInstanceId, modelCalls, durationMs: agentDebugNow() - summaryPhaseStartedAt,
                            status: input.signal?.aborted ? 'cancelled' : summaryPhaseFailed ? 'failed' : 'completed' });
                    }
                    yield { type: "diagnostic", diagnostic: {
                        type: "context_summary_preparation", modelCalls,
                        elapsedMs: Math.max(0, Date.now() - startedAt),
                        auxiliaryBudget: auxiliarySummaryBudget.snapshot(),
                        historyReady: Boolean(runSummaries.history), toolSummaries: tools.size,
                    } };
                }
                const canonicalAnswer = await traceAgentPhase(debug, 'canonical_projection',
                    () => prepareCanonicalProviderInput(
                        providerInput, toolDefinitions, schemas, budgetSnapshot, toolDisclosure, projectionCache),
                    { turnId: input.turnId, toolMode: input.toolMode ?? 'normal', toolCount: schemas.length });
                streamAttempt.binding = canonicalAnswer.vaultBinding;
                debugStreamPhaseId = createAgentDebugPhaseInstanceId();
                debug('llm_stream:start', { turnId: input.turnId, phaseInstanceId: debugStreamPhaseId, toolCount: schemas.length });
                // P0-D: if streaming fails before any visible output (e.g., provider rejected stream
                // outright or dropped the connection pre-flight), retry via chain.invoke() so the user
                // still gets the answer instead of a hard runtime error.
                const modelChunks = streamWithInvokeFallback({
                    chain,
                    debugCall,
                    input: canonicalAnswer.providerInput,
                    // The loop-owned signal links user cancellation with the
                    // current soft/hard deadline. The outer request signal
                    // alone would let a timed-out stream/invoke keep running.
                    signal: providerInput.signal,
                    streamedToolNames,
                    captureToolIdentity: Boolean(nativeWritingRequest),
                    requestDiagnostics: (requestInput) => {
                        const canonicalInput = requestInput as Record<string, string>;
                        const projection = parseOptionalDiagnostic(canonicalInput.__context_projection_diagnostic);
                        return [
                            ...(projection && typeof projection === "object"
                                ? [projection as Record<string, unknown>] : []),
                            createPaAgentModelInputMetricsDiagnostic({
                                canonicalInput,
                                providerSchemaExportOk: schemaResult.ok,
                                exportedProviderSchemaCount: schemaResult.ok ? schemaResult.schemas.length : 0,
                                boundProviderSchemas: schemas,
                                plannerToolDefinitions: toolDefinitions,
                                toolDisclosure,
                            }),
                            ...(imageScope?.hasImages ? [imageScope.diagnostics()] : []),
                        ];
                    },
                    prepareInvokeInput: async () => {
                        invokeAttempt.binding = canonicalAnswer.vaultBinding;
                        return canonicalAnswer.providerInput;
                    },
                    onFallback: (reason, error) => {
                        finishAnswerUsageAttempt(answerUsageStatus());
                        debug('llm_invoke_fallback', { turnId: input.turnId, reason, ...describeAgentError(error) });
                        legacyEvents.activity(
                            "fallback-stream-invoke",
                            imageScope?.hasImages
                                ? `Native streaming failed (${reason}); retrying the same image request via invoke().`
                                : `Native streaming failed (${reason}); retrying via invoke(): ${errorMessage(error)}`,
                            {
                                legacyStatus: {
                                    type: "fallback",
                                    reason: "Streaming unavailable; falling back to invoke().",
                                } satisfies ChatAgentStatus,
                            },
                        );
                    },
                });
                // The ModelChunkConsumer may be between reads when the run is
                // aborted. In that state it can report abort without resuming this
                // generator, so cancellation must request transport closure and
                // retire the pending read from the abort notification itself.
                let modelChunksClosed = false;
                const closeModelChunks = (): void => {
                    if (modelChunksClosed) return;
                    modelChunksClosed = true;
                    void Promise.resolve(modelChunks.return()).catch(() => undefined);
                };
                const onModelChunksAborted = (): void => {
                    closeModelChunks();
                    // A completed answer is already committed; cancellation may
                    // only stop its optional usage/EOF tail.
                    if (debugProviderCompletion === undefined && activeAnswerUsageAttempt !== undefined) {
                        notifyAnswerProviderRequestFailed();
                    }
                    requestOwnReturn?.();
                };
                input.signal?.addEventListener("abort", onModelChunksAborted, { once: true });
                try {
                    for await (const chunk of modelChunks) {
                        if (chunk.type === "provider_completion") {
                            debugProviderCompletion = chunk.completion;
                            finishAnswerUsageSuccess();
                        }
                        const providerUsage = readProviderUsageDiagnostic(chunk);
                        if (providerUsage) {
                            contextManager.recordProviderUsage(providerUsage);
                            if (typeof providerUsage.promptTokens === "number") {
                                recordAnswerUsageDiagnostic(providerUsage.promptTokens);
                            }
                        }
                        yield chunk;
                    }
                } finally {
                    input.signal?.removeEventListener("abort", onModelChunksAborted);
                }
                if (debugProviderCompletion !== undefined) finishAnswerUsageSuccess();
                else finishAnswerUsageAttempt(answerUsageStatus());
                if (imageScope?.hasSelectedImages) options.imageCapability?.onSuccess();
                debug('llm_stream:end', { turnId: input.turnId, phaseInstanceId: debugStreamPhaseId });
                observeAgentDebugCall(debugCall, { phase: "consumer_end", status: "completed",
                    timing: { event: "consumer_end", at: agentDebugNow() } });
                debugConsumerEnded = true;
                } catch (error) {
                    finishAnswerUsageAttempt(input.signal?.aborted === true ? "cancelled" : "failed");
                    const debugErrorStatus = debugProviderCompletion === "stop" ? "completed" : input.signal?.aborted ? "cancelled" : "failed";
                    observeAgentDebugCall(debugCall, { phase: "error", status: debugErrorStatus, error: agentDebugError(error),
                        ...(debugProviderCompletion ? { missingReason: "transport_ended_after_completion" } : {}),
                        timing: { event: "consumer_end", at: agentDebugNow() } });
                    debugConsumerEnded = true;
                    if (debugStreamPhaseId) debug('llm_stream:error', { turnId: input.turnId, phaseInstanceId: debugStreamPhaseId,
                        status: debugErrorStatus, ...describeAgentError(error) });
                    if (!imageScope?.hasImages || isAbortError(error, input.signal) || error instanceof PaAgentContextOverflowError) throw error;
                    // Preserve the recoverable category without exposing SDK errors
                    // that may contain the private image request body.
                    if (isProviderContextOverflow(error)) throw Object.assign(
                        new Error('Provider context window exceeded'), { code: 'context_length_exceeded' });
                    options.imageCapability?.onError(error);
                    throw error instanceof ChatImageRequestError ? error
                        : isStructuredImageUnsupportedError(error)
                            ? new ChatImageRequestError("unsupported_model")
                            : createChatImageProviderFailedError(error);
                } finally {
                    if (!debugConsumerEnded && debugStreamPhaseId) debug('llm_stream:end', { turnId: input.turnId,
                        phaseInstanceId: debugStreamPhaseId, status: debugProviderCompletion ? 'completed' : input.signal?.aborted ? 'cancelled' : 'partial' });
                    if (!debugConsumerEnded) observeAgentDebugCall(debugCall, {
                        phase: "consumer_end", status: debugProviderCompletion ? "completed" : input.signal?.aborted ? "cancelled" : "partial",
                        missingReason: "consumer_closed_before_eof", timing: { event: "consumer_end", at: agentDebugNow() },
                    });
                }
                })(input);
                const requestOwnReturn = () => {
                    void Promise.resolve(stream.return()).catch(() => undefined);
                };
                return stream;
            },
        };
        const operationsSession = this.options.operationsIntentController;
        const obsidianSdkHost = { host: this.host, sourceRun,
            ...(operationsSession?.getUndoTargetPaths ? { operationsSession: {
                getUndoTargetPaths: operationsSession.getUndoTargetPaths.bind(operationsSession),
            } } : {}),
        };
        const getExecuteObsidianRuntime = (
            turnId: string | undefined,
            parentToolCallId: string,
            turnIndex: number,
        ) => turnId === undefined
            ? undefined
            : createExecuteObsidianCodeRuntime({
                runId,
                turnId,
                turnIndex,
                userInput: options.userText ?? options.prompt,
                parentToolCallId,
                parentAssistantId: assistantIdByToolCallId.get(parentToolCallId) ?? parentToolCallId,
                parentInputLineage: callLineageById.get(parentToolCallId),
                registry: this.toolRegistry,
                scheduler: getSharedHostCallScheduler(this.host),
                beginInputLineageObservation: toolName => {
                    const sourceEpoch = sourceRun.currentNotesObservationEpoch();
                    const memoryEnabled = sourceRun.currentMemoryAvailability();
                    return result => {
                        const content = {
                            promptText: result.promptText,
                            includeInNextPrompt: result.includeInNextPrompt ?? true,
                            sourceRecords: result.sourceRecords ?? [],
                            ...(result.resultFact ? { resultFact: result.resultFact } : {}),
                            metadata: result.metadata,
                        };
                        const message: PaAgentMessage = {
                            role: "toolResult",
                            id: `${parentToolCallId}:sdk:projection`,
                            toolCallId: parentToolCallId,
                            toolName,
                            content,
                            isError: result.outcome !== "success" && result.outcome !== "reused_result",
                            timestamp: 0,
                        };
                        if (result.inputLineage?.completeness === "complete") return result.inputLineage;
                        if (!isSafeSourceFreeToolObservation(message)) return undefined;
                        if (toolName === EXECUTE_CODE_TOOL_NAME || toolName === "prepare_ghost_post"
                            || toolName === "create_image" || isSafeOperationsStagedObservation(message)
                            || isSafeOperationsResultObservation(message)) return completeInputLineage();
                        const owner = toolName === "search_memory" ? "memory" as const : "vault" as const;
                        return sourceRun.captureRunNotesObservationLineage(
                            owner,
                            sourceEpoch,
                            toolName === "search_memory" ? memoryEnabled : undefined,
                        );
                    };
                },
                acceptInputLineage: lineage => sourceRun.acceptExecutionLineage(lineage),
                getExecutor: () => toolExecutor,
            });
        const ownerResultObservations = new Map<string, {
            capability: AgentCapability;
            result: ReturnType<typeof chatToolResultToPaAgentToolExecutionResult>;
        }>();
        const ownerAttemptKey = (turnId: string, callId: string) => JSON.stringify([runId, turnId, callId]);
        const baseToolExecutor = createPaAgentCapabilityToolExecutor({
            registry: this.toolRegistry,
            ...(writingContextRun ? { isWritingSelectionCurrent: writingContextRun.matchesCurrentSelection.bind(writingContextRun) } : {}),
            host: this.host,
            obsidianSdkHost,
            platform: this.options.runtimePlatform ?? "desktop",
            memoryEvidenceRegistry,
            memoryRecoveryCoordinator,
            backgroundMemoryPreparation: true,
            memorySearchTool: this.memoryTool,
            onToolResult: observation => {
                if (observation.toolName === 'prepare_ghost_post' && ghostPublishingCapability
                    && this.toolRegistry.get(observation.toolName) === ghostPublishingCapability
                    && isGhostPreparationResult(observation.result)) {
                    ownerResultObservations.set(ownerAttemptKey(observation.turnId, observation.toolCallId), {
                        capability: ghostPublishingCapability,
                        result: chatToolResultToPaAgentToolExecutionResult({ type: 'toolCall', id: observation.toolCallId,
                            index: 0, name: observation.toolName, input: observation.toolInput }, observation.result),
                    });
                } else if (observation.toolName === EXECUTE_OBSIDIAN_CODE_TOOL_NAME
                    && this.toolRegistry.get(observation.toolName) === this.executeObsidianCodeCapability) {
                    const states = cloneActionStates(observation.result.actionStates);
                    if (states.length && states.every(state => state.origin.runId === runId
                        && state.origin.turnId === observation.turnId)) {
                        ownerResultObservations.set(ownerAttemptKey(observation.turnId, observation.toolCallId), {
                            capability: this.executeObsidianCodeCapability,
                            result: {
                                outcome: 'recoverable_error',
                                promptText: 'The composed program source was withdrawn. Only the recorded child effect facts are retained; do not repeat completed or unknown effects.',
                                includeInNextPrompt: true,
                                executionState: observation.result.executionState,
                                recovery: observation.result.recovery,
                                actionStates: states,
                                inputLineage: cloneInputLineage(observation.result.inputLineage),
                                metadata: { outcome: 'recoverable_error', reason: 'task_source_changed_after_execution' },
                            },
                        });
                    }
                }
                observeAgentDebugToolResult(debugRecorder, observation);
            },
            projectExecutionResult: (toolCall, result) => toolCall.name === PA_AGENT_LOAD_TOOLS_TOOL_NAME
                && this.toolRegistry.get(PA_AGENT_LOAD_TOOLS_TOOL_NAME) === loaderCapability
                ? projectLoadToolsExecutionResult(result, candidate => candidate.outcome === "success"
                    && !candidate.sourceRecords?.length
                    && isClosedLoadToolsObservationText(candidate.promptText))
                : result,
            providerRequestScope,
            memoryPreparationOwnerSignal,
            getMemoryRequestDiagnostic: (turnId) => (stage) => requestDiagnostic(stage, turnId),
            getMemoryDebugScope: (turnId, toolCallId) => ({
                recorder: debugRecorder, usageLedger,
                parentId: `${turnId}:tool:${toolCallId}`, turnId,
            }),
            getImageRequestLineage: turnId => cloneInputLineage(answerLineageByTurn.get(turnId ?? '')),
            admitsHistoryLineage: (lineage, signal) => sourceRun.admitsLineageAsync(lineage, signal, true),
            allowsMemoryQueryDependency: dependency => sourceRun.admitsLineage(completeInputLineage([dependency]), true),
            getChildInputLineage: (_turnId, toolCallId) => toolCallId
                ? cloneInputLineage(callLineageById.get(toolCallId))
                : undefined,
            getExecuteObsidianRuntime,
            getGhostMetadataDebugScope: (turnId, toolCallId) => ({
                recorder: debugRecorder, usageLedger,
                parentId: `${turnId}:tool:${toolCallId}`, turnId,
            }),
            getCreateImageRuntime: turnId => ({
                recorder: debugRecorder, usageLedger,
                parentId: turnId ?? `${runId}:image-preparation`,
                turnId,
            }),
            currentMemoryUsage,
            memoryActionRequest,
            runSourceSelection,
            revalidateMemorySearch: (result, signal, temporalFilter, temporalAudit, guard) => (
                this.memoryTool.revalidateForProvider(
                    result,
                    signal,
                    temporalFilter,
                    temporalAudit,
                    guard,
                )
            ),
            onBeforeVssSearch: () => {
                options.onStatus?.({ type: "retrieving", query: "memory" });
            },
            onToolRunning: (tool, message) => {
                if (tool === "search_memory") return;
                options.onStatus?.({ type: "tool-running", tool, message });
            },
            ...(toolUseConstraints?.allowedToolNames
                ? { allowedToolNames: toolUseConstraints.allowedToolNames }
                : {}),
            ...(toolUseConstraints?.blockedToolNames
                ? { blockedToolNames: toolUseConstraints.blockedToolNames }
                : {}),
        });
        const materialToolExecutor = operationsActionsEligible && this.options.operationsIntentController
            ? createOperationsStagingToolExecutor({
                baseExecutor: baseToolExecutor,
                registry: this.toolRegistry,
                controller: this.options.operationsIntentController,
                intentExecutor: this.options.operationsIntentExecutor,
                resourceContext: {
                    registerCreatedResource: sourceRun.registerCreatedResource,
                    resolveTarget: (target, guard, signal) => resolveObsidianResource({ ...obsidianSdkHost, guard, signal }, target),
                    getReadSnapshot: (version, target, guard, signal) => getReadSnapshot({ ...obsidianSdkHost, guard, signal }, version, target),
                    resolveWorkspaceSnapshot: (id, guard, signal) => resolveWorkspaceSnapshot({ ...obsidianSdkHost, guard, signal }, id),
                    openResource: (target, position, guard, signal) => nativeOpenObsidianResource({ ...obsidianSdkHost, guard, signal }, target, position),
                },
                onToolRunning: (tool, message) => {
                    options.onStatus?.({ type: "tool-running", tool, message });
                },
                ...(toolUseConstraints?.allowedToolNames
                    ? { allowedToolNames: toolUseConstraints.allowedToolNames }
                    : {}),
                ...(toolUseConstraints?.blockedToolNames
                    ? { blockedToolNames: toolUseConstraints.blockedToolNames }
                    : {}),
            })
            : this.actionExecutor
            ? createWriteActionAwareToolExecutor({
                baseExecutor: baseToolExecutor,
                actionExecutor: this.actionExecutor,
                registry: this.toolRegistry,
                host: this.host,
                platform: this.options.runtimePlatform ?? "desktop",
                onToolRunning: (tool, message) => {
                    options.onStatus?.({ type: "tool-running", tool, message });
                },
                ...(toolUseConstraints?.allowedToolNames
                    ? { allowedToolNames: toolUseConstraints.allowedToolNames }
                    : {}),
                ...(toolUseConstraints?.blockedToolNames
                    ? { blockedToolNames: toolUseConstraints.blockedToolNames }
                    : {}),
            })
            : baseToolExecutor;
        const batchSourceInputs = new WeakMap<object, InputLineage>();
        const sourceConstrainedToolExecutor = createTaskSourceConstrainedExecutor({
            baseExecutor: materialToolExecutor, state: sourceRun.state,
            resolveHostNoteId: sourceRun.resolveNoteId,
            isHostCurrent: sourceRun.isCurrent,
            isWebAllowed: sourceRun.isWebReadAllowed,
            isMemoryAllowed: sourceRun.isMemoryReadAllowed,
            isCreatedResourcePathAllowed: sourceRun.isCreatedResourcePathAllowed,
            prepareInputSourceAdmission: async (calls, signal, inputLineage) => {
                const attachmentsCurrent = () => calls.every(call =>
                    !callLineageById.get(call.id)?.dependencies.some(dependency => dependency.kind === 'attachment')
                    || callAttachmentValidityById.get(call.id)?.() === true);
                if (calls.every(call => {
                    const capability = this.toolRegistry.get(call.name);
                    return capability?.retrySafety !== 'side_effect'
                        && ['read-only', 'network-read'].includes(capability?.permission ?? '');
                })) {
                    throwIfAborted(signal);
                    const current = () => sourceRun.isCurrent() && attachmentsCurrent();
                    return { isCurrent: current,
                        sourceValidity: () => options.isCurrent?.() !== false && attachmentsCurrent(),
                        authorityValidity: () => options.isCurrent?.() !== false && attachmentsCurrent() };
                }
                let input = batchSourceInputs.get(calls);
                if (!input) {
                    const lineages = inputLineage
                        ? [inputLineage]
                        : calls.map(call => callLineageById.get(call.id));
                    input = unionInputLineages(...lineages);
                    batchSourceInputs.set(calls, input);
                }
                const admission = await sourceRun.prepareLineageAdmission(input, signal);
                return {
                    isCurrent: () => admission.isCurrent() && attachmentsCurrent(),
                    sourceValidity: () => admission.sourceValidity() && attachmentsCurrent(),
                    authorityValidity: () => admission.authorityValidity() && attachmentsCurrent(),
                };
            },
            resolveNoteSearchScope: sourceRun.resolveNoteSearchScope,
            resolveReadPlans: calls => {
                // These fixed capabilities use their own admission ports.
                // create_image binds any named note through its runtime-owned
                // source guard before lineage capture; image refs/cost remain
                // with the image domain. It grants no generic vault read.
                const independent = calls.filter(call => {
                    const capability = this.toolRegistry.get(call.name);
                    const memoryManagement = (this.host.memoryManagement !== undefined
                        || this.host.agentInsightActions !== undefined)
                        && (call.name === "get_memory_status"
                            || call.name === "query_memories"
                            || call.name === "get_memory_usage"
                            || call.name === "manage_memory"
                            || call.name === "manage_agent_insight");
                    const conversationHistory = this.host.conversationHistory !== undefined
                        && call.name === "search_conversations";
                    const insightRead = this.host.insightRead !== undefined
                        && (call.name === "get_vault_insights" || call.name === "query_saved_insights");
                    const insightAction = this.host.insightActions !== undefined
                        && call.name === "manage_saved_insight";
                    return capability !== undefined && (capability === imageCapability
                        || capability === imageGenerationCapability
                        || capability === loaderCapability
                        || capability === ghostPublishingCapability
                        || capability === imageStatusCapability
                        || capability === operationsStatusCapability
                        || capability === writingHistoryCapability
                        || capability === pageletHistoryCapability
                        || capability === this.executeCodeCapability
                        || capability === this.executeObsidianCodeCapability
                        || insightRead
                        || insightAction
                        || capability === writingContextCapability
                        || memoryManagement
                        || conversationHistory
                        || (call.name === LOAD_SKILL_TOOL_NAME && this.skillContextProvider?.ownsCapability(capability)));
                });
                const independentIds = new Set(independent.map(call => call.id));
                const readPlans = sourceRun.resolveReadPlansWithReason(
                    calls.filter(call => !independentIds.has(call.id)), obsidianSdkHost,
                );
                if (!readPlans.ok) {
                    if (readPlans.reason === 'invalid_call' && readPlans.message) {
                        return { rejectionReason: 'schema_invalid' as const, message: readPlans.message };
                    }
                    return { rejectionReason: readPlans.reason === 'source_excluded'
                        ? 'source_excluded' as const : 'source_read_plan_unavailable' as const };
                }
                const complete = new Map(readPlans.plans);
                for (const call of independent) {
                    const reads = [
                        'get_memory_status', 'query_memories', 'get_memory_usage', 'manage_memory',
                        'get_vault_insights', 'query_saved_insights', 'manage_saved_insight',
                        'search_conversations',
                    ].includes(call.name) ? [{ kind: 'scoped_vault_search' as const }] : [];
                    complete.set(call.id, { reads });
                }
                return complete;
            },
        });
        const toolExecutor: PaAgentToolExecutor = {
            ...sourceConstrainedToolExecutor,
            getAttemptObservation: context => {
                const observation = context.runId === runId
                    ? ownerResultObservations.get(ownerAttemptKey(context.turnId, context.toolCallId)) : undefined;
                return observation && this.toolRegistry.get(context.toolName) === observation.capability
                    ? observation.result : sourceConstrainedToolExecutor.getAttemptObservation?.(context);
            },
            execute: async input => {
                try {
                    return await sourceConstrainedToolExecutor.execute(input);
                } catch (error) {
                    const observation = ownerResultObservations.get(ownerAttemptKey(input.turnId, input.toolCall.id));
                    if (observation && error instanceof Error && error.message === 'Task source scope is no longer current.'
                        && !input.signal.aborted && this.toolRegistry.get(input.toolCall.name) === observation.capability
                        && input.taskSourceReadGuard?.isCurrent() === false) return observation.result;
                    throw error;
                }
            },
            preflightBatch: input => {
                const isCurrentLoaderParseError = (call: typeof input.toolCalls[number]) =>
                    call.parseError !== undefined
                    && call.name === PA_AGENT_LOAD_TOOLS_TOOL_NAME
                    && this.toolRegistry.get(PA_AGENT_LOAD_TOOLS_TOOL_NAME) === loaderCapability;
                if (!input.toolCalls.some(isCurrentLoaderParseError)) {
                    return sourceConstrainedToolExecutor.preflightBatch?.(input);
                }
                // The loader's fixed reads[] plan needs no arguments. Project only
                // this parse-error field for source preflight; dispatch, raw input,
                // duplicate IDs, read plans, guards, checkpoints and Debug remain original.
                const toolCalls = input.toolCalls.map(call => isCurrentLoaderParseError(call)
                    ? { ...call, parseError: undefined }
                    : call);
                return sourceConstrainedToolExecutor.preflightBatch?.({ ...input, toolCalls });
            },
        };
        const loop = new PaAgentLoop({
            runId,
            userMessageId,
            userInput: options.userText ?? options.prompt,
            ...(options.userText !== undefined ? { userMessageContent: options.userText } : {}),
            userImages: options.images,
            writingRequest: options.writingRequest,
            isFinalTextCurrent: () => answerSourceValidity !== undefined && isPreviewCurrent(),
            allowTaskIncompleteReport: () => true,
            ...(nativeWritingRequest ? { nativeWriting: {
                contextHandle: nativeWritingRequest.requestId,
                ...(writingContextHost ? { getContextHandle: currentWritingHandle } : {}),
                maxTextChars: Number.MAX_SAFE_INTEGER,
                isCurrent: () => { assertRequestCurrent(); return (!writingContextRun || !!currentWritingContext()) && (imageScope?.isUsable() ?? true); },
                isValidContextHandle: isValidWritingContextHandle,
                createCollector: (contextHandle, maxTextChars) => new NativeWritingCallCollector(contextHandle, maxTextChars),
                outputName: "present_writing",
                finalizationInstruction: [
                    "The ordinary turn deadline has been reached.",
                    "This is the single reserved finalization turn. Reply with ordinary text or one present_writing output; no source, context or action calls are allowed.",
                    "Use only existing observations and available context to answer.",
                    "If evidence is unavailable or insufficient, say so directly without inferring it.",
                ].join(" "),
                correctionInstruction: "The writing candidate was not accepted. Correct the native present_writing arguments using the current writing context, then submit one complete candidate. A validation failure is not task completion and does not mean the work was saved.",
                strategyChangeInstruction: "The writing candidate has failed validation three times without progress. Change strategy: rebuild one complete present_writing candidate from the current writing context and required schema. Do not emit partial arguments, multiple candidates, or ordinary text pretending the work was saved.",
            } } : {}),
            model,
            providerModelIdentity: debugModelIdentity,
            prepareModelInput: async (input) => {
                    const snapshot = await traceAgentPhase(debug, 'material_snapshot_prepare', () =>
                        sourceRun.prepareGenerationSnapshot(input.transcript, options.chatHistory ?? [], async messages => {
                            const admitted = messages.flatMap(message => {
                                if (message.role !== 'toolResult' || message.toolName !== 'prepare_ghost_post') return [message];
                                if (message.isError && message.content.metadata?.outcome === 'schema_invalid'
                                    && message.content.metadata.executionState === 'not_started'
                                    && message.content.metadata.tool === message.toolName
                                    && message.content.metadata.reason === 'input_validation_failed'
                                    && !message.content.resultFact) {
                                    // The Host rejected this call before execution. Preserve
                                    // only that finite fact, without failed parameters or prose.
                                    return [{ ...message, inputLineage: completeInputLineage(),
                                        content: { promptText: JSON.stringify(projectPaAgentToolStatus(message)),
                                            includeInNextPrompt: true, metadata: { outcome: 'schema_invalid',
                                                executionState: 'not_started', statusOnly: true } } }];
                                }
                                try {
                                    const envelope = asRecord(JSON.parse(message.content.promptText));
                                    if (!envelope || !isSafeGhostPublishingStatusObservation(message, envelope)) return [];
                                    // This closed owner receipt records an effect, not the
                                    // materials or arguments that led to the request.
                                    return [{ ...message, inputLineage: completeInputLineage(
                                        message.inputLineage?.dependencies.filter(dependency => dependency.kind === 'user-text') ?? []),
                                    }];
                                } catch { return []; }
                            });
                            const memories = admitted.filter(message => message.role === 'toolResult' && message.toolName === 'search_memory');
                            if (!memories.length) return admitted;
                            const prepared = await memoryEvidenceRegistry.prepareTranscript(memories, input.signal);
                            const byId = new Map(prepared.map(message => [message.id, message]));
                            return admitted.map(message => byId.get(message.id) ?? message);
                        }, input.signal), { turnId: input.turnId });
                    const currentContextHandle = writingContextRun?.currentSnapshot()?.handle;
                    const transcript = snapshot.transcript.map(message => message.role === 'toolResult'
                        && message.toolName === GET_WRITING_CONTEXT && !message.isError
                        && writingContextObservationHandles.get(message.id) !== currentContextHandle ? {
                            ...message, inputLineage: completeInputLineage(),
                            content: { promptText: 'This writing preparation was replaced by a later selection. Use the current prepared context.',
                                includeInNextPrompt: true, metadata: { outcome: 'source_unavailable', statusOnly: true } },
                        } : message);
                    if (acceptedHistorySource !== snapshot.history) {
                        acceptedHistorySource = snapshot.history;
                        acceptedHistory = captureHistory(snapshot.history);
                    }
                    if (transcript.some(message => message.role === 'toolResult'
                        && message.toolName === GET_WRITING_CONTEXT && !message.isError
                        && message.content.metadata?.statusOnly !== true)) writingContextAdmitted = true;
                    if (snapshot.configurationChanged) {
                        runSummaries = {};
                        toolSummaryAttempts.clear();
                        readNoteSummaryMemo.clear();
                        if (writingContextRun?.currentSnapshot()) {
                            writingContextAdmitted = transcript.some(message => message.role === 'toolResult'
                                && message.toolName === GET_WRITING_CONTEXT && !message.isError
                                && message.content.metadata?.statusOnly !== true);
                        }
                        if (allowLegacyWritingContext && options.writingContext
                            && !await snapshot.allowsLineage(options.writingContext.inputLineage)) {
                            allowLegacyWritingContext = false;
                        }
                        if (writingStyle?.revisionIds.length && !await snapshot.allowsLineage(completeInputLineage([
                            { kind: 'writing-style', revisionIds: [...writingStyle.revisionIds] },
                        ]))) writingStyle = undefined;
                        if (admittedPagelet && !await snapshot.allowsLineage(admittedPageletLineage)) {
                            admittedPagelet = undefined;
                            admittedPageletLineage = undefined;
                        }
                        injectedContext = readInjectedContext();
                        debug('source_configuration_applied', { turnId: input.turnId });
                    } else if (injectedContext?.agentInsightContext && (injectedContext.isSourceCurrent?.() === false
                        || !sourceRun.admitsLineage(backgroundInputLineage(injectedContext,
                            generationInputBackgroundSources(injectedContext)), true))) {
                        // A governed revision can be paused, corrected or forgotten between model calls.
                        injectedContext = readInjectedContext();
                    }
                    const constraint = sourceRun.state.snapshot();
                    if (constraint) {
                        const paths = transcript.flatMap(message => {
                            if (message.role !== "toolResult" || message.isError || !message.content.includeInNextPrompt) return [];
                            return (message.content.sourceRecords ?? []).flatMap(record =>
                                record.path && !record.redacted && !record.statusOnly
                                && (record.kind === "context-used"
                                    || (record.kind === "memory-reference" && record.citationEligible !== false))
                                    ? [record.path] : []);
                        });
                        // Publish the complete projected transcript once. A later
                        // result must not erase an earlier still-valid source.
                        sourceRun.publishAdmittedNotePaths(paths, constraint);
                    }
                    const retainedEffectIdentities = new Set(transcript.flatMap(message => message.role === 'toolResult'
                        ? cloneActionStates(message.actionStates).map(state => JSON.stringify([state.owner, state.operationId, state.origin])) : []));
                    const excludedEffectStates = collectActionStates({ runId, turnId: input.turnId,
                        messages: input.transcript }).filter(state => !retainedEffectIdentities.has(JSON.stringify([state.owner, state.operationId, state.origin]))
                            && !transcript.some(message => message.role === 'assistant'
                                && message.id === state.origin.assistantId && message.content.some(part =>
                                    part.type === 'toolCall' && part.id === state.origin.callId)));
                    const finiteEffectsContext = excludedEffectStates.length ? [
                        ...selectPaAgentActionStateExplanationRules(excludedEffectStates.map(state => state.owner)),
                        `<domain_state scope="current_run" context_only="true">${escapeTaggedBoundary(
                            JSON.stringify(projectActionStates(excludedEffectStates, { sourceExcluded: true })), 'domain_state')}</domain_state>`,
                    ].join('\n') : undefined;
                    return {
                        ...input,
                        transcript,
                        ...(snapshot.configurationChanged || finiteEffectsContext ? { runtimeInstruction: combineRuntimeInstructions([
                            input.runtimeInstruction,
                            finiteEffectsContext,
                            ...(snapshot.configurationChanged ? [
                                'The source configuration changed since the previous model turn. Earlier excluded materials and affected derived context have been removed from this input. Use only the retained context and obtain newly allowed evidence if the task requires it.',
                            ] : []),
                        ]) } : {}),
                    };
            },
            toolExecutor,
            hostPolicy: {
                ...hostPolicy,
                afterTurn: async (summary) => {
                    const assistant = summary.assistantMessage;
                    if ((summary.status === 'completed' || summary.status === 'tool_results_ready')
                        && assistant.role === 'assistant'
                        && (assistant.providerCompletion === 'stop' || assistant.providerCompletion === 'tool_calls')) {
                        // The provider accepted this context. Future turns return to
                        // model-window pressure instead of inheriting a stale retry target.
                        contextRecoveryRequested = false;
                        recoveryMaxPromptChars = undefined;
                    }
                    return await hostPolicy.afterTurn(summary);
                },
            },
            onEvent: (event) => {
                if (event.type === 'message_end') {
                    const message = event.message;
                    if (message.role === 'user') message.inputLineage = cloneInputLineage(currentUserLineage);
                    else if (message.role === 'assistant') {
                        message.inputLineage = cloneInputLineage(answerLineageByTurn.get(event.turnId))
                            ?? unknownInputLineage();
                        for (const part of message.content) if (part.type === 'toolCall' && part.id) {
                            callLineageById.set(part.id, message.inputLineage);
                            assistantIdByToolCallId.set(part.id, message.id);
                            callNotesObservationStateById.set(part.id, {
                                sourceEpoch: sourceRun.currentNotesObservationEpoch(),
                                ...(part.name === 'search_memory' || part.name === 'manage_memory'
                                    ? { memoryEnabled: sourceRun.currentMemoryAvailability() } : {}),
                            });
                            const attachmentValidity = answerAttachmentValidityByTurn.get(event.turnId);
                            if (attachmentValidity) callAttachmentValidityById.set(part.id, attachmentValidity);
                        }
                    } else {
                        const attemptKey = ownerAttemptKey(event.turnId, message.toolCallId);
                        const ownerObservation = ownerResultObservations.get(attemptKey);
                        ownerResultObservations.delete(attemptKey);
                        if (ownerObservation && this.toolRegistry.get(message.toolName) === ownerObservation.capability
                            && message.content.metadata?.reason === 'task_source_changed_after_execution'
                            && !options.signal?.aborted) {
                            // The strict source guard rejected delivery after this owner
                            // saved the effect. Restore only its already validated finite
                            // receipt; the next generation removes withdrawn ancestry.
                            message.content = { ...ownerObservation.result, includeInNextPrompt: true };
                            if (ownerObservation.result.actionStates) message.actionStates = cloneActionStates(ownerObservation.result.actionStates);
                            if (ownerObservation.result.inputLineage) message.inputLineage = cloneInputLineage(ownerObservation.result.inputLineage);
                            message.isError = ownerObservation.result.outcome !== 'success';
                        }
                        const operationsCapability = this.toolRegistry.get(message.toolName);
                        const currentOperationsOwner = operationsCapability !== undefined
                            && this.operationsToolProvider?.ownsCapability(operationsCapability) === true;
                        if (!currentOperationsOwner && message.content.metadata) delete message.content.metadata.operationsOwnerResult;
                        if (message.content.resultFact?.kind === 'operations_result') {
                            if (currentOperationsOwner && readOperationsResultObservation(message)) {
                                message.content.metadata = { ...message.content.metadata, operationsOwnerResult: true };
                            } else {
                                // Homonymous providers and arbitrary JSON cannot claim
                                // the registered domain owner's receipt privilege.
                                delete message.content.resultFact;
                                if (message.content.metadata) delete message.content.metadata.operationsOwnerResult;
                            }
                        }
                        const records = message.content.sourceRecords ?? [];
                        const isCurrentLoaderToolResult = message.toolName === PA_AGENT_LOAD_TOOLS_TOOL_NAME
                            && this.toolRegistry.get(PA_AGENT_LOAD_TOOLS_TOOL_NAME) === loaderCapability;
                        const closedLoaderResult = isCurrentLoaderToolResult
                            && isClosedLoadToolsResult(message, () => true);
                        const rejectedLoaderResult = isCurrentLoaderToolResult
                            && isRejectedLoadToolsResult(message, () => true);
                        if (message.toolName === GET_WRITING_CONTEXT && !message.isError) {
                            const handle = writingContextRun?.currentSnapshot()?.handle;
                            if (handle) writingContextObservationHandles.set(message.id, handle);
                        }
                        let writingContextLineage: InputLineage | undefined;
                        if (!message.isError && message.content.includeInNextPrompt) {
                            try {
                                const payload = JSON.parse(message.content.promptText) as { observation?: unknown };
                                if (message.toolName === 'read_writing_history'
                                    && this.toolRegistry.get(message.toolName) === writingHistoryCapability) {
                                    const receipts = writingHistoryObservations.get(JSON.stringify(payload.observation));
                                    if (receipts?.every(receipt => receipt.isCurrent() && receipt.isSourceCurrent())) {
                                        writingContextLineage = unionInputLineages(...receipts.map(receipt => receipt.lineage));
                                    }
                                } else if (message.toolName === 'get_image_status'
                                    && this.toolRegistry.get(message.toolName) === imageStatusCapability
                                    && isImageStatusObservation(payload.observation)) writingContextLineage = completeInputLineage();
                                else if (message.toolName === 'get_operations_status'
                                    && this.toolRegistry.get(message.toolName) === operationsStatusCapability
                                    && isOperationsStatusObservation(payload.observation)) writingContextLineage = completeInputLineage();
                            } catch { /* Unmatched observations remain unknown. */ }
                        }
                        if (runSourceSelection && message.toolName === GET_WRITING_CONTEXT
                            && !message.isError && message.content.includeInNextPrompt) {
                            try {
                                const prepared = writingContextRun?.current();
                                const payload = JSON.parse(message.content.promptText) as {
                                    observation?: { contextHandle?: unknown };
                                };
                                if (prepared && payload.observation?.contextHandle === prepared.handle
                                    && JSON.stringify(payload.observation) === JSON.stringify(writingContextObservation(prepared))) {
                                    const parentLineage = prepared.parent
                                        ? admittedParentLineages.get(prepared.parent.id) : completeInputLineage();
                                    const styleLineage = prepared.styleContext || prepared.styleRevisionIds.length
                                        ? prepared.styleRevisionIds.length
                                            ? completeInputLineage([{ kind: 'writing-style',
                                                revisionIds: [...prepared.styleRevisionIds] }])
                                            : unknownInputLineage()
                                        : completeInputLineage();
                                    const imageDependencies: InputDependency[] = [];
                                    let imagesIdentified = true;
                                    for (const image of prepared.images) {
                                        const current = (options.images ?? []).some(candidate =>
                                            candidate.ref.assetId === image.ref.assetId
                                            && candidate.ref.contentHash === image.ref.contentHash);
                                        const historyOwner = (options.chatHistory ?? []).find(candidate => candidate.role === 'user'
                                                && candidate.images?.some(attached => attached.ref.assetId === image.ref.assetId
                                                    && attached.ref.contentHash === image.ref.contentHash));
                                        const owner = current ? userMessageId
                                            : historyOwner?.hostProvenance?.messageId
                                                ?? historyOwner?.runSourceSelection?.userMessageId;
                                        if (!owner) { imagesIdentified = false; continue; }
                                        imageDependencies.push({ kind: 'attachment', ownerMessageId: owner,
                                            ref: { ...image.ref } });
                                    }
                                    writingContextLineage = unionInputLineages(parentLineage, styleLineage,
                                        imagesIdentified ? completeInputLineage(imageDependencies)
                                            : unknownInputLineage(imageDependencies));
                                }
                            } catch { /* An unmatched or invalid tool observation remains unknown. */ }
                        }
                        const sourceFreeNotesObservation = records.length === 0
                            && isSafeSourceFreeToolObservation(message);
                        const receipt = message.toolName === 'manage_memory' && !message.isError
                            ? parseMemoryManagementEvidence(message.content.metadata?.memoryManagementEvidence) : undefined;
                        const remembered = receipt?.ok && receipt.evidence.tool === 'manage_memory'
                            && receipt.evidence.operation === 'action' && receipt.evidence.request.action === 'remember'
                            && (receipt.evidence.request.queueItemId || receipt.evidence.request.claimId);
                        const memoryAtCall = callNotesObservationStateById.get(message.toolCallId);
                        const resultLineage = isSafeOperationsResultObservation(message)
                            || currentOperationsOwner && isOperationsPreviewObservation(message) ? completeInputLineage() : writingContextLineage
                            ?? (closedLoaderResult || rejectedLoaderResult ? completeInputLineage()
                                : undefined)
                            ?? (remembered ? sourceRun.captureRunNotesObservationLineage('memory',
                                memoryAtCall?.sourceEpoch, memoryAtCall?.memoryEnabled) : undefined)
                            ?? (message.inputLineage?.completeness === 'complete' ? message.inputLineage : undefined)
                            ?? (records.length ? sourceRecordsInputLineage(records)
                                : isLiveHostBatchPreflightRejection(message) || message.content.metadata?.statusOnly === true
                                    ? completeInputLineage()
                                        : sourceFreeNotesObservation
                                        ? message.toolName === EXECUTE_CODE_TOOL_NAME
                                            || message.toolName === 'prepare_ghost_post' || message.toolName === 'create_image'
                                            || isSafeOperationsStagedObservation(message)
                                            ? completeInputLineage()
                                            : sourceRun.captureRunNotesObservationLineage(
                                                message.toolName === 'search_memory' ? 'memory' : 'vault',
                                                callNotesObservationStateById.get(message.toolCallId)?.sourceEpoch,
                                                callNotesObservationStateById.get(message.toolCallId)?.memoryEnabled)
                                        : unknownInputLineage());
                        const hostResultLineage = message.toolName === EXECUTE_OBSIDIAN_CODE_TOOL_NAME
                            || message.inputLineage?.completeness === 'complete'
                            ? message.inputLineage
                            : undefined;
                        message.inputLineage = hostResultLineage
                            ? unionInputLineages(callLineageById.get(message.toolCallId), hostResultLineage, resultLineage)
                            : unionInputLineages(callLineageById.get(message.toolCallId), resultLineage);

                    }
                }
                observeAgentDebugLifecycle(debugRecorder, event);
                if (this.host.settings.debug) {
                    try { debugLifecycle(event); } catch { /* Keep diagnostic failures outside lifecycle delivery. */ }
                }
                eventAdapter.handle(event);
            },
            onCommittedFinalText: snapshot => {
                eventAdapter.syncCommittedAnswer(snapshot);
                options.onCommittedFinalText?.(snapshot);
            },
            onDebug: debug,
            ...(hostContext ? { hostContext } : {}),
            initialControlSnapshot,
            signal: options.signal,
            ...(options.turnLeaseProvider ? { turnLeaseProvider: options.turnLeaseProvider } : {}),
            maxTurns: this.options.maxModelTurns ?? Number.POSITIVE_INFINITY,
            recoverContextOverflow: () => {
                if (options.signal?.aborted || options.isCurrent?.() === false) return false;
                contextRecoveryRequested = true;
                // Reduce relative to the rejected request, including any summary
                // it already used. This is a compression goal, never admission.
                recoveryMaxPromptChars = lastAnswerPromptChars === undefined ? undefined
                    : Math.max(1, Math.floor(lastAnswerPromptChars * 0.7));
                toolSummaryAttempts.clear();
                debug('context_overflow_recovery', { recovery: 'compact_and_retry', recoveryMaxPromptChars });
                return true;
            },
            maxWallClockMs,
            runStartedAt: runtimeStartedAt,
            finalizationReserveMs,
            providerResponseDelivery: this.options.providerResponseDelivery,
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
                                configuredReserveMs: finalizationReserveMs,
                            },
                        });
                    },
                }
                : {}),
            maxToolCalls: this.options.answerStreamMaxToolCalls ?? Number.POSITIVE_INFINITY,
            remoteAttemptTimeoutMs: 1_800_000,
            toolTimeoutMs: 1_800_000,
            maxObservationChars: this.options.answerStreamMaxObservationChars ?? 64_000,
            startupTimings,
            // pi hybrid dispatch (P0-A): read-only/idempotent v2.0.0 tools run concurrently when the model
            // requests multiple in one batch. Any future tool that declares executionMode === "sequential"
            // (e.g., write tools) forces the whole batch serial via PaAgentToolExecutor.getExecutionMode.
            toolExecutionMode: "hybrid",
        });

        const result = await loop.run();
        finalizationOutcome = result.status === "aborted"
            ? "aborted"
            : Date.now() >= hardAt
                ? "deadline"
                : result.status === "error" ? "failed" : "completed";
        this.logPaAgentTiming(runId, startupTimings, result);
        if (result.status === "aborted") {
            throw createAbortError();
        }
        if (result.status === "error") {
            // P0-C: preserve loop diagnostics (provider error, host_policy_error, schema failures…) so
            // upstream logs aren't left with a generic "canonical runtime failed" with no context. The
            // payload mirrors the final agent_end event details; safe to JSON.stringify because
            // PaAgentLoop only stores plain-object diagnostics in endPayload.
            const detail = result.endPayload ? `: ${safeStringifyEndPayload(result.endPayload)}` : "";
            throw new Error(`PA Agent canonical runtime failed${detail}`);
        }
        } finally {
            try { options.onUsageAccounting?.(usageLedger.snapshot()); }
            catch { /* Accounting observers cannot change the Agent outcome. */ }
            sourceRunActive = false;
            writingContextRun?.dispose();
            commandCapabilities?.dispose();
            imageScope?.dispose();
            try {
                const observedFinalizationOutcome = options.signal?.aborted
                    ? "aborted"
                    : Date.now() >= hardAt ? "deadline" : finalizationOutcome;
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
                            remainingMs: Math.max(0, hardAt - Date.now()),
                            configuredReserveMs: finalizationReserveMs,
                        },
                    });
                }
            } catch {
                // Diagnostics are observational only.
            }
            memoryRecoveryCoordinator.close();
            memoryEvidenceRegistry.clear();
            this.activeMemoryRecoveryCoordinators.delete(memoryRecoveryCoordinator);
        }
    }

    private logPaAgentTiming(
        runId: string,
        startupTimings: readonly PaAgentStartupTiming[],
        result: PaAgentLoopResult,
    ): void {
        if (!this.host.settings.debug) return;
        const payload = result.endPayload ?? {};
        this.host.log("PA Agent timing", {
            runId,
            startupTimings,
            loopElapsedMs: payload.loopElapsedMs,
            status: result.status,
            turnCount: result.turns.length,
            turnTimings: payload.turnTimings ?? result.turns.map((turn) => turn.timing),
            endTiming: payload.endTiming,
            ...(payload.reason ? { reason: payload.reason } : {}),
            ...(payload.warnings ? { warnings: payload.warnings } : {}),
            ...(payload.diagnostics ? { diagnostics: payload.diagnostics } : {}),
        });
    }

    private areOperationsActionsAvailable(): boolean {
        return this.operationsActionsPolicyEligible
            && this.host.isOperationsAgentEnabled
            && Boolean(this.options.operationsIntentController && this.options.operationsIntentExecutor);
    }

    private async loadCanonicalHostContextForRun(
        options: PaAgentStreamOptions,
        runId: string,
        signal?: AbortSignal,
    ): Promise<Record<string, unknown> | undefined> {
        if (!this.skillContextProvider) return undefined;

        if (!this.skillContextProviderRegistered) {
            const loadResult = await this.toolRegistry.registerProvider(this.skillContextProvider, {
                turnId: `${runId}:host-context`,
                platform: this.options.runtimePlatform ?? "desktop",
                settings: this.host.settings,
                signal,
            });
            if (loadResult.status !== "available") {
                this.host.log("Skill context provider unavailable", {
                    reason: loadResult.unavailableReason,
                });
                return undefined;
            }
            this.skillContextProviderRegistered = true;
        }

        const catalog = this.skillContextProvider.getCatalog();
        if (catalog.entries.length === 0) return undefined;

        return {
            catalog,
        };
    }

    private async loadAdditionalCapabilityProviders(turnId: string, signal?: AbortSignal): Promise<void> {
        for (const provider of this.options.additionalCapabilityProviders ?? []) {
            const result = await this.toolRegistry.registerProvider(provider, {
                turnId,
                platform: this.options.runtimePlatform ?? "desktop",
                settings: this.host.settings,
                signal,
            });
            if (result.status === "unavailable") {
                this.host.log("Optional capability provider unavailable", {
                    providerId: provider.id,
                    reason: result.unavailableReason,
                });
            }
        }
    }

    private async buildPaAgentCanonicalModelInput(
        options: PaAgentStreamOptions,
        input: PaAgentModelInput,
        toolUseConstraints?: PaAgentToolUseConstraints,
        toolDefinitions?: ChatToolRegistryDefinition[],
        toolDisclosure?: PaAgentToolDisclosureProjection,
        injectedContext?: PaAgentInjectedContext,
        boundSchemas: ChatToolProviderSchema[] = [],
        summaries?: PaAgentContextSummaries,
        actionMode: "native" | "compat" = "compat",
        modelBudgetFacts?: PaAgentModelBudgetFacts,
        reusableProjection?: {
            projection: PaAgentContextProjection;
            operationsGuidance: string;
            messages: BaseMessage[];
        },
    ) {
        const projected = reusableProjection ?? await this.projectPaAgentCanonicalModelInput(
            options, input, toolUseConstraints, toolDefinitions, toolDisclosure, injectedContext, boundSchemas, summaries, actionMode,
            modelBudgetFacts,
        );
        const { projection, operationsGuidance, messages } = projected;
        if (options.writingContextHost && options.writingContextHandle) {
            assertCompleteWritingContextProjection(input.transcript, projection.actionHistory,
                options.writingContextHandle);
        }
        if (projection.outcome.admission === "local_overflow") {
            if (options.writingContextHost && options.writingContextHandle) {
                throw new Error("Complete writing context does not fit in the provider input");
            }
            throw new PaAgentContextOverflowError(projection.budget.promptChars, projection.budget.maxPromptChars);
        }
        return {
            providerInput: {
                input: projection.input,
                available_skills: projection.availableSkills,
                tool_definitions: projection.toolDefinitions,
                tool_observations: projection.toolObservations,
                operations_guidance: operationsGuidance,
                messages,
                __context_projection_diagnostic: JSON.stringify(projection.diagnostics),
            } as Record<string, unknown>,
            projection,
        };
    }

    private async projectPaAgentCanonicalModelInput(
        options: PaAgentStreamOptions,
        input: PaAgentModelInput,
        toolUseConstraints?: PaAgentToolUseConstraints,
        toolDefinitions?: ChatToolRegistryDefinition[],
        toolDisclosure?: PaAgentToolDisclosureProjection,
        injectedContext?: PaAgentInjectedContext,
        boundSchemas: ChatToolProviderSchema[] = [],
        summaries?: PaAgentContextSummaries,
        actionMode: "native" | "compat" = "compat",
        modelBudgetFacts?: PaAgentModelBudgetFacts,
    ): Promise<{ projection: PaAgentContextProjection; operationsGuidance: string; messages: BaseMessage[] }> {
        const availableSkills = formatSkillCatalog(input.hostContext);
        const hostContext = formatCanonicalHostContext(input.hostContext);
        const nativeWritingRequest = options.writingOutputProtocol === "native" ? options.writingRequest : undefined;
        const nativeContextHandle = nativeWritingRequest
            ? (options.writingContextHost ? options.writingContextHandle : nativeWritingRequest.requestId) : undefined;
        const mayReportIncomplete = true;
        const currentInput = options.userText ?? options.prompt;
        const boundSchemaNames = new Set(boundSchemas.map(schema => schema.function.name));
        let toolDefinitionsText = input.toolMode === "final_answer_only"
            ? (nativeContextHandle ? "Only present_writing or report_task_incomplete (pure outputs) are available. No source, context or action tools are available in this finalization turn."
                : mayReportIncomplete ? "No source, context or action tools are available in this finalization turn."
                    : "No tools are available in this finalization turn.")
            : formatPlannerToolDefinitions(toolDefinitions ?? filterToolDefinitionsByToolUseConstraints(
                this.toolRegistry.listDefinitions(),
                toolUseConstraints,
            ));
        if (input.toolMode !== "final_answer_only") {
            const directoryText = formatPaAgentToolDisclosureDirectory(toolDisclosure?.directory ?? []);
            if (directoryText) toolDefinitionsText += `\n${directoryText}`;
        }
        if (mayReportIncomplete) {
            toolDefinitionsText += `\nIf you cannot complete the user task, call ${REPORT_TASK_INCOMPLETE} as one native function/tool call with the explanation in answer. Do not print <${REPORT_TASK_INCOMPLETE}>, JSON, or any marker in ordinary text: that text will be shown literally and will not mark the task incomplete.${
                boundSchemaNames.has(REPORT_TASK_INCOMPLETE) ? "" : ` Optional pure output schema: ${JSON.stringify(taskIncompleteOutputSchema().function)}`}`;
        }
        if (nativeWritingRequest && nativeContextHandle && mayReportIncomplete && input.toolMode !== "final_answer_only") {
            toolDefinitionsText += boundSchemaNames.has("present_writing")
                ? "\npresent_writing is bound as the native pure-output declaration for this writing request; it is not a source or action tool."
                : `\nPure output declaration (not a source or action): ${JSON.stringify(nativeWritingOutputSchema(nativeWritingRequest, nativeContextHandle).function)}`;
        }
        const operationsGuidance = createOperationsPromptGuidance(
            toolDefinitions ?? [],
            toolDisclosure?.finalAnswerOnly ? new Set<string>() : toolDisclosure?.availableNames,
            toolDisclosure?.finalAnswerOnly ? new Set<string>() : toolDisclosure?.deferredNames,
        );
        // Conditional explanations ride currentProtocol so the same canonical text is
        // consumed by the real messages and both estimate paths (D-02). Owner facts come
        // only from structured Host state; history prose never selects a rule.
        const ownerFacts = collectPaAgentActionOwnerFacts({
            transcript: input.transcript,
            chatHistory: options.chatHistory,
        });
        if (options.writingRequest) ownerFacts.add("writing");
        const ownerExplanationRules = selectPaAgentActionStateExplanationRules(ownerFacts);
        let measuredMessages: BaseMessage[] = [];
        const projection = await this.contextManager.forPromptAsync({
            coldWritingVersions: options.coldWritingVersions,
            protectedWritingVersionIds: options.protectedWritingVersionIds,
            recoveryRequested: options.recoveryRequested,
            recoveryMaxPromptChars: options.recoveryMaxPromptChars,
            prompt: currentInput,
            chatHistory: options.chatHistory,
            transcript: input.transcript,
            turnIndex: input.turnIndex,
            hostContext,
            runtimeInstruction: combineRuntimeInstructions([input.runtimeInstruction,
                selectedWritingContext(options.writingContext)]),
            currentProtocol: combineRuntimeInstructions([
                input.currentProtocol,
                ...ownerExplanationRules,
                options.writingRequest && mayReportIncomplete ? (nativeWritingRequest ? (nativeContextHandle ? nativeWritingOutputInstruction(options.writingRequest, nativeContextHandle)
                    : nativeWritingPreparationInstruction(options.writingRequest,
                        boundSchemas.some(schema => schema.function.name === 'get_writing_context')))
                    : writingOutputInstruction(options.writingRequest)) : "",
            ]),
            injectedContext,
            summaries,
            availableSkills,
            toolDefinitions: toolDefinitionsText,
            maxHistoryChars: typeof options.historyBudgetChars === "number" && Number.isFinite(options.historyBudgetChars)
                ? Math.max(0, Math.floor(options.historyBudgetChars))
                : MAX_CHAT_HISTORY_CHARS,
            maxPromptChars: MAX_PA_AGENT_PROMPT_CHARS,
            modelBudgetFacts,
            maxObservationChars: this.options.answerStreamMaxObservationChars ?? 64_000,
            formatToolObservations,
            formatToolObservationsAsync: (transcript, turnIndex) => formatToolObservationsAsync(transcript, turnIndex, input.signal),
            measurePromptEnvelopeAsync: async (parts) => {
                const messages = await buildPaAgentFinalMessagesAsync(parts.input, parts.actionHistory,
                    actionMode, undefined, parts.history, parts.currentInput, input.signal, parts);
                measuredMessages = messages;
                return await measurePaAgentRequestEnvelopeAsync({
                    input: parts.input,
                    available_skills: parts.availableSkills,
                    tool_definitions: parts.toolDefinitions,
                    tool_observations: parts.toolObservations,
                    operations_guidance: operationsGuidance,
                }, boundSchemas, messages, input.signal);
            },
        }, input.signal);
        return { projection, operationsGuidance, messages: measuredMessages };
    }

    private attachPageletHandoff(
        memoryContext: PaAgentInjectedContext | undefined,
        pageletHandoff?: PageletChatHandoffContext,
    ): PaAgentInjectedContext | undefined {
        if (!pageletHandoff) return memoryContext;
        const result: PaAgentInjectedContext = {
            ...(memoryContext ?? {}),
            pageletHandoff,
        };
        if (memoryContext?.isSourceCurrent) Object.defineProperty(result, 'isSourceCurrent', { value: memoryContext.isSourceCurrent });
        if (memoryContext?.generationInputSources) {
            Object.defineProperty(result, 'generationInputSources', {
                value: cloneGenerationInputBackgroundSources(memoryContext.generationInputSources),
            });
        }
        return result;
    }

    private attachAgentInsightContext(
        context: PaAgentInjectedContext,
        agentInsightContext: string,
        selections: NonNullable<PaAgentInjectedContext["agentInsightSelections"]>,
        dependencies: NonNullable<PaAgentInjectedContext["agentInsightDependencies"]>,
    ): PaAgentInjectedContext {
        const sources = cloneGenerationInputBackgroundSources(context.generationInputSources
            ?? generationInputBackgroundSources(context));
        if (sources.personal.state === 'none' && selections.length > 0) {
            sources.personal = {
                state: 'identified',
                mode: 'governed',
                revisions: selections.map(selection => ({
                    claimId: selection.claimId,
                    revisionId: selection.revisionId,
                })),
            };
        } else if (sources.personal.state === 'identified' && selections.length > 0) {
            const revisions = new Map(sources.personal.revisions.map(revision => [
                `${revision.claimId}:${revision.revisionId}`, revision,
            ]));
            for (const selection of selections) {
                revisions.set(`${selection.claimId}:${selection.revisionId}`, {
                    claimId: selection.claimId,
                    revisionId: selection.revisionId,
                });
            }
            sources.personal = {
                state: 'identified',
                mode: 'governed',
                revisions: [...revisions.values()],
            };
        }
        return {
            ...context,
            ...(context.isSourceCurrent ? { isSourceCurrent: context.isSourceCurrent } : {}),
            agentInsightContext,
            agentInsightSelections: selections.map(selection => ({ ...selection })),
            agentInsightDependencies: dependencies.map(dependency => ({ ...dependency })),
            generationInputSources: sources,
        };
    }


}

function generationInputBackgroundSources(
    context: PaAgentInjectedContext | undefined,
): GenerationInputBackgroundSources {
    if (context?.generationInputSources) {
        return cloneGenerationInputBackgroundSources(context.generationInputSources);
    }
    if (context?.memoryContextMode === 'governed' || context?.governedMemoryContext) {
        if (!context.governedMemoryContext?.trim()) {
            return { personal: { state: 'none' }, insights: { state: 'none' } };
        }
        // Older/custom hosts expose one opaque governed block. Its Personal and
        // Insights portions cannot be separated without host-owned identities.
        return {
            personal: { state: 'unknown', mode: 'governed' },
            insights: { state: 'unknown', mode: 'governed' },
        };
    }
    return {
        personal: context?.userProfile
            ? { state: 'unknown', mode: 'legacy' }
            : { state: 'none' },
        insights: context?.vaultInsights
            ? { state: 'unknown', mode: 'legacy' }
            : { state: 'none' },
    };
}

function backgroundInputLineage(
    context: PaAgentInjectedContext | undefined,
    sources: GenerationInputBackgroundSources,
): InputLineage {
    const rendered = formatInjectedContext({ ...context,
        pageletHandoff: undefined, writingStyleContext: undefined });
    if (!rendered) return completeInputLineage();
    const dependencies: InputDependency[] = [];
    if (sources.personal.state === 'identified') {
        dependencies.push({ kind: 'personal', source: sources.personal });
    }
    if (sources.insights.state === 'unknown') dependencies.push({ kind: 'insight', source: sources.insights });
    for (const dependency of context?.agentInsightDependencies ?? []) {
        const key = JSON.stringify(dependency);
        if (!dependencies.some(candidate => JSON.stringify(candidate) === key)) {
            dependencies.push({ ...dependency });
        }
    }
    // The current run can use a live guarded opaque projection, but cannot
    // claim a complete persistable ancestry for it or a legacy profile.
    return sources.personal.state === 'unknown' || sources.insights.state === 'unknown'
        || dependencies.length === 0 ? unknownInputLineage(dependencies)
        : completeInputLineage(dependencies);
}

function generationInputPageletSource(
    pagelet: PageletChatHandoffContext | undefined,
): GenerationInputPageletSource {
    if (!pagelet) return { state: 'none' };
    if (pagelet.bodyHash && pagelet.inputEvidence?.lineage.completeness === 'complete') return {
        state: 'identified', id: pagelet.id, pipelineVersion: pagelet.pipelineVersion,
        bodyHash: { algorithm: 'sha256', value: pagelet.bodyHash },
        anchor: { ...pagelet.anchor, contentHash: { algorithm: 'sha256', value: pagelet.anchor.contentHash } },
        sources: pagelet.inputEvidence.sourceSnapshots.map(source => ({ ...source,
            contentHash: { algorithm: 'sha256', value: source.contentHash } })),
    };
    // The handoff lacks a hash for its rendered body. Preserve its exact backing
    // revisions while marking reload verification unknown instead of inferring it.
    return {
        state: 'unknown',
        id: pagelet.id,
        pipelineVersion: pagelet.pipelineVersion,
        anchor: {
            path: pagelet.anchor.path, mtime: pagelet.anchor.mtime, size: pagelet.anchor.size,
            contentHash: { algorithm: 'unspecified', value: pagelet.anchor.contentHash },
        },
        sources: pagelet.sources.map(source => ({
            path: source.path, mtime: source.mtime, size: source.size,
            contentHash: { algorithm: 'unspecified', value: source.contentHash },
        })),
    };
}

/** A valid receipt cannot authorize output if prompt compaction removed any of its actual context. */
function assertCompleteWritingContextProjection(
    transcript: readonly PaAgentMessage[], actionHistory: readonly PaAgentActionGroup[], handle: string,
): void {
    const source = transcript.find((message): message is Extract<PaAgentMessage, { role: "toolResult" }> => {
        if (message.role !== "toolResult" || message.toolName !== GET_WRITING_CONTEXT
            || message.isError || !message.content.includeInNextPrompt) return false;
        try {
            const payload = JSON.parse(message.content.promptText) as { observation?: { contextHandle?: unknown } };
            return payload?.observation?.contextHandle === handle;
        } catch { return false; }
    });
    if (!source) throw new Error("Complete writing context is missing from the provider input");
    if (actionHistory.some(group => group.calls.some(call => call.name === GET_WRITING_CONTEXT
        && call.id === source.toolCallId && call.results.some(result => result.id === source.id
            && result.text === source.content.promptText)))) return;
    throw new Error("Complete writing context does not fit in the provider input");
}

class ChatPlanner {
    private readonly aiUtils: AIUtils;

    constructor(aiUtils: AIUtils) {
        this.aiUtils = aiUtils;
    }

    createFinalAnswerModel(
        temperature: number,
        options: Parameters<AIUtils["createChatModel"]>[1],
    ) {
        return this.aiUtils.createChatModel(temperature, options);
    }

}

// Exported so __tests__/pa-agent-runtime-tool-definitions.test.ts can assert that the
// trimmed payload still surfaces planner_guidance (the only project-specific field that
// `bindTools(schemas)` does NOT pass through to the model) without spinning up the full
// runtime. See SDD §3.3 / item 2.1 for the token-saving rationale.
export function formatPlannerToolDefinitions(definitions: ChatToolRegistryDefinition[]): string {
    if (definitions.length === 0) return "None";

    const guidanceTools = new Map<string, Set<string>>();
    for (const definition of definitions) {
        for (const guidance of definition.plannerGuidance) {
            const tools = guidanceTools.get(guidance) ?? new Set<string>();
            tools.add(definition.name);
            guidanceTools.set(guidance, tools);
        }
    }

    // Share only exact text with the same bound-tool scope. A source tool's
    // instructions must not become global rules for unrelated capabilities.
    const sharedGroups = new Map<string, { tools: string[]; planner_guidance: string[] }>();
    for (const [guidance, tools] of guidanceTools) {
        if (tools.size < 2) continue;
        const names = [...tools];
        const key = JSON.stringify(names);
        const group = sharedGroups.get(key) ?? { tools: names, planner_guidance: [] };
        group.planner_guidance.push(guidance);
        sharedGroups.set(key, group);
    }

    const sharedRows = [...sharedGroups.values()].map((group) => JSON.stringify({
        shared_planner_guidance: group,
    }));
    const toolRows = definitions.map((definition) => JSON.stringify({
        name: definition.name,
        planner_guidance: definition.plannerGuidance.filter((guidance) =>
            guidanceTools.get(guidance)!.size < 2),
    }, null, 0));
    return [...sharedRows, ...toolRows].join("\n");
}

export interface PaAgentModelInputMetricsDiagnosticOptions {
    canonicalInput: Record<string, string>;
    providerSchemaExportOk: boolean;
    exportedProviderSchemaCount: number;
    boundProviderSchemas: ChatToolProviderSchema[];
    plannerToolDefinitions: ChatToolRegistryDefinition[];
    toolDisclosure?: PaAgentToolDisclosureProjection;
}

export function createPaAgentModelInputMetricsDiagnostic(
    options: PaAgentModelInputMetricsDiagnosticOptions,
): Record<string, unknown> {
    const base = {
        type: "model_input_metrics",
        inputChars: options.canonicalInput.input.length,
        availableSkillsChars: options.canonicalInput.available_skills.length,
        toolDefinitionsChars: options.canonicalInput.tool_definitions.length,
        toolObservationsChars: options.canonicalInput.tool_observations.length,
        providerSchemaExportOk: options.providerSchemaExportOk,
        exportedProviderSchemaCount: options.exportedProviderSchemaCount,
        boundProviderSchemaCount: options.boundProviderSchemas.length,
        boundProviderSchemaChars: estimateSerializedChars(options.boundProviderSchemas),
        boundProviderToolNames: options.boundProviderSchemas
            .map((schema) => schema.function.name)
            .sort(),
        plannerToolDefinitionCount: options.plannerToolDefinitions.length,
        plannerToolDefinitionNames: options.plannerToolDefinitions
            .map((definition) => definition.name)
            .sort(),
        deferredToolCount: options.toolDisclosure?.directory.length ?? 0,
        deferredToolDirectoryChars: options.toolDisclosure
            ? formatPaAgentToolDisclosureDirectory(options.toolDisclosure.directory).length
            : 0,
        loadedToolCount: options.toolDisclosure?.loadedNames.size ?? 0,
    };
    const contextProjection = parseOptionalDiagnostic(options.canonicalInput.__context_projection_diagnostic);
    return {
        ...base,
        ...(contextProjection ? { contextProjection } : {}),
    };
}

function estimateSerializedChars(value: unknown): number {
    try {
        return JSON.stringify(value)?.length ?? 0;
    } catch {
        return 0;
    }
}

function parseOptionalDiagnostic(value: unknown): unknown {
    if (typeof value !== "string" || !value.trim()) return undefined;
    try {
        return JSON.parse(value);
    } catch {
        return undefined;
    }
}


// A3 progressive disclosure: ContextUsed is derived from tool execution results
// (chat-view.ts builds them from canonical toolResult metadata), not from host
// pre-context. The catalog (L1) is metadata only. The A1 helpers
// `buildContextUsedItems` / `contextItemToContextUsedItem` /
// `readToolContextAvailability` / `getToolContextUsedInfo` were removed.

function asNativeToolBindableModel(value: unknown): NativeToolBindableModel | undefined {
    if (!value || typeof value !== "object") {
        return undefined;
    }
    const bindTools = (value as { bindTools?: unknown }).bindTools;
    return typeof bindTools === "function" ? value as NativeToolBindableModel : undefined;
}

function bindStreamingToolsIfAvailable(llm: unknown, schemas: ChatToolProviderSchema[]): NativeToolStreamingRunnable {
    const bindable = schemas.length > 0 ? asNativeToolBindableModel(llm) : undefined;
    const runnable = bindable ? bindable.bindTools(schemas) : llm;
    if (!runnable || typeof runnable !== "object" || typeof (runnable as { stream?: unknown }).stream !== "function") {
        throw new Error("PA Agent answer-stream model does not expose stream().");
    }
    return runnable as NativeToolStreamingRunnable;
}

interface PaAgentToolUseConstraints {
    allowedToolNames?: ReadonlySet<string>;
    blockedToolNames?: ReadonlySet<string>;
}

function combineRuntimeInstructions(instructions: Array<string | undefined>): string | undefined {
    const parts = instructions
        .map((instruction) => instruction?.trim())
        .filter((instruction): instruction is string => !!instruction);
    return parts.length > 0 ? parts.join(" ") : undefined;
}

function filterToolDefinitionsByToolUseConstraints(
    definitions: ChatToolRegistryDefinition[],
    constraints?: PaAgentToolUseConstraints,
): ChatToolRegistryDefinition[] {
    if (!constraints) return definitions;
    return definitions.filter((definition) => isToolAllowedByToolUseConstraints(definition.name, constraints));
}

function isToolAllowedByToolUseConstraints(
    toolName: string,
    constraints: PaAgentToolUseConstraints,
): boolean {
    if (constraints.allowedToolNames && !constraints.allowedToolNames.has(toolName)) return false;
    if (constraints.blockedToolNames?.has(toolName)) return false;
    return true;
}

function getCanonicalToolCallDeltas(
    chunk: unknown,
    streamedToolNames: Map<string, string>,
    captureToolIdentity = false,
    source: 'stream' | 'invoke',
): PaAgentModelStreamChunk[] {
    const selected = normalizeProviderToolCalls(chunk, source);
    if (!selected) return [];
    return selected.calls.flatMap((call): PaAgentModelStreamChunk[] => {
        const key = getOrCreateStreamingToolCallKey(
            call,
            selected.kind === "fragments",
            streamedToolNames,
        );
        if (call.name && key) streamedToolNames.set(key, call.name);
        if (call.name && call.id && call.index !== undefined) {
            streamedToolNames.set(`index:${call.index}`, call.name);
        }
        const name = call.name ?? (key ? streamedToolNames.get(key) : undefined);
        const localOrder = key?.startsWith("order:")
            ? Number(key.slice(6))
            : undefined;
        const delta: Extract<PaAgentModelStreamChunk, { type: "toolcall_delta" }> = {
            type: "toolcall_delta",
            name: name ?? "",
            ...(call.id ? { id: call.id } : {}),
            ...(call.index !== undefined ? { index: call.index } : {}),
            ...(call.id === undefined && call.index === undefined && Number.isFinite(localOrder)
                ? { order: localOrder } : {}),
            ...(captureToolIdentity ? { providerIdentity: call.providerIdentity } : {}),
            ...(call.invalidInput ? { invalidInput: true } : {}),
        };
        if (typeof call.args === "string") delta.argsText = call.args;
        else if (call.args !== undefined && call.args !== null) delta.input = call.args;
        return [delta];
    });
}

const STREAMING_TOOL_CALL_LAST_KEY = "__pa_last_tool_call_key__";

function getOrCreateStreamingToolCallKey(
    call: NormalizedProviderToolCall,
    isStreamFragment: boolean,
    streamedToolNames: Map<string, string>,
): string | undefined {
    if (call.id) {
        const key = `id:${call.id}`;
        streamedToolNames.set(STREAMING_TOOL_CALL_LAST_KEY, key);
        return key;
    }
    if (call.index !== undefined) {
        const key = `index:${call.index}`;
        streamedToolNames.set(STREAMING_TOOL_CALL_LAST_KEY, key);
        return key;
    }
    if (isStreamFragment && !call.name) {
        return streamedToolNames.get(STREAMING_TOOL_CALL_LAST_KEY);
    }
    if (call.order === undefined) return undefined;
    const key = `order:${call.order}`;
    if (isStreamFragment) streamedToolNames.set(STREAMING_TOOL_CALL_LAST_KEY, key);
    return key;
}

function getReasoningContent(chunk: unknown): string {
    const additionalKwargs = chunk && typeof chunk === "object"
        ? (chunk as { additional_kwargs?: Record<string, unknown> }).additional_kwargs
        : undefined;
    const reasoning = additionalKwargs?.reasoning_content;
    return typeof reasoning === "string" ? reasoning : "";
}

function stringifyChunkContent(chunk: unknown): string {
    const content = chunk && typeof chunk === "object"
        ? (chunk as { content?: unknown }).content
        : undefined;
    return stringifyModelContent(content);
}

function createAgentRunId(): string {
    return `run_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function isHostRetrievalFlagEnabled(
    host: AiServiceHost,
    flag: keyof RetrievalOptimizationFlags,
): boolean {
    return resolveB125RetrievalOptimizationFlags(
        host.getRetrievalOptimizationFlags?.()
        ?? host.settings.retrievalOptimizationFlags,
    )[flag];
}

function getHostRetrievalPolicyEpoch(host: AiServiceHost): string {
    const liveEpoch = host.getRetrievalOptimizationEpoch?.();
    if (liveEpoch) return liveEpoch;
    const flags = resolveB125RetrievalOptimizationFlags(
        host.getRetrievalOptimizationFlags?.()
        ?? host.settings.retrievalOptimizationFlags,
    );
    return [
        "legacy-retrieval-flags",
        flags?.lexicalProfile === true ? "1" : "0",
        flags?.strictReranker === true ? "1" : "0",
        flags?.graphPpr === true ? "1" : "0",
        flags?.relaxedRecovery === true ? "1" : "0",
    ].join(":");
}

/**
 * P0-D: Drives `chain.stream()` and transparently falls back to `chain.invoke()` when streaming
 * fails before any visible chunk has been emitted. Fallback only fires when
 * {@link canFallbackToNonStreaming} says it's safe — abort errors and post-output failures rethrow.
 *
 * Exported for testing; the production caller is the PA Agent canonical model in
 * `streamCanonicalPaAgentRun`. The helper deliberately holds no closure over runtime state so
 * unit tests can drive it with a stub chain.
 */
export async function* streamWithInvokeFallback(args: {
    chain: NativeToolStreamingAndInvocableRunnable;
    input: unknown;
    signal?: AbortSignal;
    streamedToolNames?: Map<string, string>;
    /** Preserve original identity for the opt-in native output admission path. */
    captureToolIdentity?: boolean;
    onFallback?: (reason: StreamWithInvokeFallbackReason, error: unknown) => void;
    prepareInvokeInput?: () => unknown;
    /** Emitted for each attempted request, never for preliminary projections. */
    requestDiagnostics?: (input: unknown) => Array<Record<string, unknown>>;
    debugCall?: AgentDebugCallScope;
}): AsyncGenerator<PaAgentModelStreamChunk, void, unknown> {
    const { chain, input, signal, onFallback } = args;
    const streamedToolNames = args.streamedToolNames ?? new Map<string, string>();
    let receivedAnyVisibleOutput = false;
    let providerCompletion: import("./chat-types").ProviderCompletion | undefined;

    let stream: AsyncIterable<unknown>;
    beginAgentDebugResponsePhase(args.debugCall);
    try {
        stream = await chain.stream(input, { signal });
    } catch (error) {
        finishAgentDebugResponsePhase(args.debugCall, signal?.aborted ? 'cancelled' : 'failed');
        yield* requestDiagnosticChunks(args.requestDiagnostics, input);
        if (canFallbackToNonStreaming(error, receivedAnyVisibleOutput, signal, Boolean(args.prepareInvokeInput))) {
            onFallback?.("stream_setup_failed", error);
            const invokeInput = args.prepareInvokeInput
                ? await args.prepareInvokeInput()
                : input;
            throwIfAborted(signal);
            yield* invokeAsModelChunks(chain, invokeInput, signal, streamedToolNames, args.requestDiagnostics,
                args.captureToolIdentity, args.debugCall);
            return;
        }
        throw error;
    }

    yield* requestDiagnosticChunks(args.requestDiagnostics, input);

    try {
        let firstContent = true;
        let firstText = true;
        for await (const chunk of stream) {
            observeAgentDebugResponse(args.debugCall, chunk, "delta", "stream", "usage_only");
            throwIfAborted(signal);
            observeAgentDebugResponse(args.debugCall, chunk, "delta", "stream", "content_only");
            const chunkCompletion = readProviderCompletion(chunk);
            const providerUsage = extractProviderUsage(chunk);
            if (providerUsage) {
                yield { type: "diagnostic", diagnostic: { type: "provider_usage", usage: providerUsage } };
            }
            const reasoning = getReasoningContent(chunk);
            const content = stringifyChunkContent(chunk);
            if (firstContent && (reasoning || content)) {
                firstContent = false;
                observeAgentDebugCall(args.debugCall, { phase: "first_model_content",
                    timing: { event: "first_model_content", at: agentDebugNow() } });
            }
            if (firstText && content) {
                firstText = false;
                observeAgentDebugCall(args.debugCall, { phase: "first_provider_text",
                    timing: { event: "first_provider_text", at: agentDebugNow() } });
            }
            if (reasoning) {
                receivedAnyVisibleOutput = true;
                yield { type: "thinking_delta", text: reasoning };
            }
            const refusal = readProviderRefusal(chunk);
            if (refusal !== undefined) {
                receivedAnyVisibleOutput = true;
                yield { type: "refusal_delta", text: refusal };
            }
            if (content) {
                receivedAnyVisibleOutput = true;
                yield { type: "text_delta", text: content };
            }
            for (const toolDelta of getCanonicalToolCallDeltas(
                chunk, streamedToolNames, args.captureToolIdentity, 'stream',
            )) {
                receivedAnyVisibleOutput = true;
                yield toolDelta;
            }
            // Finish belongs to this content chunk, not to the optional usage/EOF tail.
            // Publish it after the chunk's content so downstream retains both facts
            // even if advancing the transport subsequently fails.
            if (chunkCompletion && chunkCompletion !== providerCompletion) {
                providerCompletion = chunkCompletion;
                observeAgentDebugCall(args.debugCall, { phase: "provider_completion", outcome: providerCompletion,
                    timing: { event: "provider_completion", at: agentDebugNow() } });
                yield { type: "provider_completion", completion: providerCompletion };
            }
        }
    } catch (error) {
        finishAgentDebugResponsePhase(args.debugCall, signal?.aborted ? 'cancelled' : 'failed');
        if (providerCompletion === undefined && canFallbackToNonStreaming(error, receivedAnyVisibleOutput, signal, Boolean(args.prepareInvokeInput))) {
            onFallback?.("stream_iteration_failed", error);
            const invokeInput = args.prepareInvokeInput
                ? await args.prepareInvokeInput()
                : input;
            throwIfAborted(signal);
            yield* invokeAsModelChunks(chain, invokeInput, signal, streamedToolNames, args.requestDiagnostics,
                args.captureToolIdentity, args.debugCall);
            return;
        }
        throw error;
    }
}

async function* invokeAsModelChunks(
    chain: NativeToolStreamingAndInvocableRunnable,
    input: unknown,
    signal: AbortSignal | undefined,
    streamedToolNames: Map<string, string>,
    requestDiagnostics?: (input: unknown) => Array<Record<string, unknown>>,
    captureToolIdentity = false,
    debugCall?: AgentDebugCallScope,
): AsyncGenerator<PaAgentModelStreamChunk, void, unknown> {
    let response: unknown;
    beginAgentDebugResponsePhase(debugCall);
    try {
        response = await chain.invoke(input, signal ? { signal } : undefined);
    } catch (error) {
        finishAgentDebugResponsePhase(debugCall, signal?.aborted ? 'cancelled' : 'failed');
        yield* requestDiagnosticChunks(requestDiagnostics, input);
        throw error;
    }
    observeAgentDebugResponse(debugCall, response, "replace", "invoke", "usage_only");
    yield* requestDiagnosticChunks(requestDiagnostics, input);
    if (signal?.aborted) finishAgentDebugResponsePhase(debugCall, 'cancelled');
    throwIfAborted(signal);
    observeAgentDebugResponse(debugCall, response, "replace", "invoke", "content_only");
    const providerUsage = extractProviderUsage(response);
    if (providerUsage) {
        yield { type: "diagnostic", diagnostic: { type: "provider_usage", usage: providerUsage } };
    }
    const reasoning = getReasoningContent(response);
    if (reasoning) {
        yield { type: "thinking_delta", text: reasoning };
    }
    const content = stringifyChunkContent(response);
    if (reasoning || content) observeAgentDebugCall(debugCall, { phase: "first_model_content",
        timing: { event: "first_model_content", at: agentDebugNow() } });
    if (content) observeAgentDebugCall(debugCall, { phase: "first_provider_text",
        timing: { event: "first_provider_text", at: agentDebugNow() } });
    if (content) {
        yield { type: "text_delta", text: content };
    }
    const refusal = readProviderRefusal(response);
    if (refusal !== undefined) {
        yield { type: "refusal_delta", text: refusal };
    }
    for (const toolDelta of getCanonicalToolCallDeltas(
        response, streamedToolNames, captureToolIdentity, 'invoke',
    )) {
        yield toolDelta;
    }
    const completion = readProviderCompletion(response);
    if (completion) {
        observeAgentDebugCall(debugCall, { phase: "provider_completion", outcome: completion,
            timing: { event: "provider_completion", at: agentDebugNow() } });
        yield { type: "provider_completion", completion };
    }
}

function* requestDiagnosticChunks(
    read: ((input: unknown) => Array<Record<string, unknown>>) | undefined,
    input: unknown,
): Generator<PaAgentModelStreamChunk> {
    for (const diagnostic of read?.(input) ?? []) yield { type: "diagnostic", diagnostic };
}

function extractProviderUsage(value: unknown): PaAgentProviderUsage | undefined {
    const record = asRecord(value);
    if (!record) return undefined;
    const responseMetadata = asRecord(record.response_metadata);
    const additionalKwargs = asRecord(record.additional_kwargs);
    const usageCandidates = [
        record.usage_metadata,
        record.usage,
        additionalKwargs?.usage,
        responseMetadata?.usage,
        responseMetadata?.tokenUsage,
        responseMetadata?.token_usage,
        asRecord(record.llm_output)?.tokenUsage,
    ];

    for (const candidate of usageCandidates) {
        const usage = normalizeProviderUsage(candidate);
        if (usage) return usage;
    }
    return undefined;
}

function readProviderUsageDiagnostic(chunk: PaAgentModelStreamChunk): PaAgentProviderUsage | undefined {
    if (chunk.type !== "diagnostic") return undefined;
    const diagnostic = asRecord(chunk.diagnostic);
    if (diagnostic?.type !== "provider_usage") return undefined;
    return normalizeProviderUsage(diagnostic.usage);
}

function normalizeProviderUsage(value: unknown): PaAgentProviderUsage | undefined {
    const record = asRecord(value);
    if (!record) return undefined;
    const usage: PaAgentProviderUsage = {};
    const promptTokens = firstFiniteNumber(record, ["promptTokens", "prompt_tokens", "inputTokens", "input_tokens"]);
    const completionTokens = firstFiniteNumber(record, [
        "completionTokens",
        "completion_tokens",
        "outputTokens",
        "output_tokens",
    ]);
    const totalTokens = firstFiniteNumber(record, ["totalTokens", "total_tokens"]);
    if (promptTokens !== undefined) usage.promptTokens = promptTokens;
    if (completionTokens !== undefined) usage.completionTokens = completionTokens;
    if (totalTokens !== undefined) {
        usage.totalTokens = totalTokens;
    } else if (promptTokens !== undefined && completionTokens !== undefined) {
        usage.totalTokens = promptTokens + completionTokens;
    }
    return Object.keys(usage).length > 0 ? usage : undefined;
}

/** Starts at the transport's physical admission hook, not during source preparation. */
export function createPaAgentSummaryAttemptClock(ownerSignal: AbortSignal,
    timeoutMs = 1_800_000): {
        signal: AbortSignal; start: () => void; failed: () => void; dispose: () => void;
    } {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    ownerSignal.addEventListener('abort', cancel, { once: true });
    if (ownerSignal.aborted) controller.abort();
    let timer: PlatformTimeoutHandle | undefined;
    const clear = () => {
        if (timer !== undefined) clearPlatformTimeout(timer);
        timer = undefined;
    };
    return { signal: controller.signal,
        start: () => { clear(); if (!controller.signal.aborted) {
            timer = setPlatformTimeout(cancel, timeoutMs);
        } },
        failed: clear,
        dispose: () => { clear(); ownerSignal.removeEventListener('abort', cancel); },
    };
}

const SUMMARY_REQUEST_WARNING = 30;
const SUMMARY_ACTIVE_TIME_WARNING_MS = 60 * 60_000;
const SUMMARY_TOKEN_WARNING = 90_000;
type AuxiliaryBudgetReason = 'physical_requests' | 'active_elapsed'
    | 'estimated_or_known_tokens' | 'estimate_unknown';

/** Run-local summary accounting. Soft pressure is diagnostic, never a task stop. */
export function createPaAgentAuxiliarySummaryBudget(
    attempts: () => PaAgentUsageLedgerSnapshot['attempts'],
    now: () => number = agentDebugNow,
): {
    begin: (callId: string, maxOutputTokens: number) => { admit: (estimatedPromptTokens: number) => void; finish: () => void };
    snapshot: () => { physicalRequests: number; activeElapsedMs: number;
        estimatedReservedTokens: number | null; admissionTokens: number | null;
        pressureReason?: AuxiliaryBudgetReason };
} {
    const outputReserveByCall = new Map<string, number>();
    const active = new Map<symbol, number>();
    let completedElapsedMs = 0;
    let pressureReason: AuxiliaryBudgetReason | undefined;
    const elapsedMs = () => completedElapsedMs + [...active.values()]
        .reduce((total, startedAt) => total + Math.max(0, now() - startedAt), 0);
    const usage = () => {
        const physical = attempts().filter(attempt => attempt.purpose === 'context_summary');
        let estimatedReservedTokens = 0;
        let admissionTokens = 0;
        let estimateKnown = true;
        let admissionKnown = true;
        for (const attempt of physical) {
            const outputReserve = outputReserveByCall.get(attempt.callId);
            if (outputReserve === undefined) {
                estimateKnown = false;
                admissionKnown = false;
                continue;
            }
            if (attempt.estimatedPromptTokens === undefined) estimateKnown = false;
            else estimatedReservedTokens += attempt.estimatedPromptTokens + outputReserve;
            const promptFloor = Math.max(attempt.estimatedPromptTokens ?? -1,
                attempt.measuredPromptTokens ?? -1);
            // A partial/cancelled response is not a complete bill, but any
            // provider total already attributed to this attempt is a cost floor.
            const knownTotal = attempt.totalTokens;
            if (promptFloor < 0 && knownTotal === undefined) admissionKnown = false;
            else admissionTokens += Math.max(promptFloor < 0 ? 0 : promptFloor + outputReserve,
                knownTotal ?? 0);
        }
        return { physicalRequests: physical.length,
            estimatedReservedTokens: estimateKnown ? estimatedReservedTokens : null,
            admissionTokens: admissionKnown ? admissionTokens : null };
    };
    return {
        begin: (callId, maxOutputTokens) => {
            if (!Number.isSafeInteger(maxOutputTokens) || maxOutputTokens <= 0) pressureReason = 'estimate_unknown';
            outputReserveByCall.set(callId, maxOutputTokens);
            const identity = Symbol(callId);
            active.set(identity, now());
            return {
                admit: estimatedPromptTokens => {
                    const current = usage();
                    const spent = current.admissionTokens;
                    if (!Number.isSafeInteger(estimatedPromptTokens) || estimatedPromptTokens < 0 || spent === null) {
                        pressureReason = 'estimate_unknown';
                    } else if (current.physicalRequests >= SUMMARY_REQUEST_WARNING) {
                        pressureReason = 'physical_requests';
                    } else if (elapsedMs() >= SUMMARY_ACTIVE_TIME_WARNING_MS) {
                        pressureReason = 'active_elapsed';
                    } else if (spent + estimatedPromptTokens + maxOutputTokens > SUMMARY_TOKEN_WARNING) {
                        pressureReason = 'estimated_or_known_tokens';
                    }
                },
                finish: () => {
                    const startedAt = active.get(identity);
                    if (startedAt === undefined) return;
                    completedElapsedMs += Math.max(0, now() - startedAt);
                    active.delete(identity);
                    if (!attempts().some(attempt => attempt.purpose === 'context_summary' && attempt.callId === callId)) {
                        outputReserveByCall.delete(callId);
                    }
                },
            };
        },
        snapshot: () => ({ ...usage(), activeElapsedMs: elapsedMs(),
            ...(pressureReason ? { pressureReason } : {}) }),
    };
}

function firstFiniteNumber(record: Record<string, unknown>, keys: readonly string[]): number | undefined {
    for (const key of keys) {
        const value = record[key];
        if (typeof value === "number" && Number.isFinite(value)) return value;
    }
    return undefined;
}

function stringifyModelContent(content: unknown): string {
    if (typeof content === "string") {
        return content;
    }
    if (Array.isArray(content)) {
        return content.map(stringifyModelContentPart).join("");
    }
    return "";
}

function stringifyModelContentPart(part: unknown): string {
    if (typeof part === "string") {
        return part;
    }
    const record = asRecord(part);
    if (!record || (record.type !== undefined && record.type !== "text" && record.type !== "output_text")) {
        return "";
    }
    if (typeof record.text === "string") {
        return record.text;
    }
    return typeof record.content === "string" ? record.content : "";
}

export {
    MemorySearchTool,
    parseRerankResponse,
    normalizeSearchCandidates,
    type RawSearchResult,
} from "./memory-search-tool";
export { CanonicalToLegacyEventAdapter } from "./pa-agent-stream-bridge";
export {
    PA_AGENT_ANSWER_STREAM_SYSTEM_PROMPT_LINES,
    createOperationsPromptGuidance,
    formatCanonicalChatHistory,
    formatToolObservations,
    formatSkillCatalog,
} from "./pa-agent-prompts";
