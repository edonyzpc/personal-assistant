import type { PersistedContextTrace } from "../pa/contracts";
import type { MessageImage } from "../chat/image-types";
import type { ChatHostProvenance } from "./chat-provenance";
import type { PersistedSourceRef } from "../pa/contracts/source-ref";
import type { GenerationInputSnapshot } from "./generation-input-snapshot";
import type { VaultObservationEvidence } from "./vault-observation-evidence";
import type { TaskSourcePendingDecision } from './task-source-history';
import type { RunSourceSelection } from './chat-source-scope';
import type { InputLineage } from './input-lineage';
import type { CanvasArtifactRecord } from '../chat/canvas/types';

export interface ChatMessage {
    role: 'user' | 'assistant';
    content: string;
    images?: MessageImage[];
    /** Host-accepted Pagelet material owned by this user turn; never plain user text. */
    pageletAttachment?: import('./pagelet-handoff').PageletChatAttachment;
    hostProvenance?: ChatHostProvenance;
    /** Captured by Chat before asynchronous preparation; never inferred from model text. */
    runSourceSelection?: RunSourceSelection;
    /** Host ancestry of this exact body; absent or invalid means unknown. */
    inputLineage?: InputLineage;
    /** Immutable host version reference; never accepted from a model response. */
    writingVersionId?: string;
    /** This turn's user-selected Writing action, never inferred from prior messages. */
    writingAction?: { kind: 'writing'; parentVersionId?: string };
    writingRecovery?: ChatWritingRecovery;
    /** Explicit false when a persisted assistant output did not complete safely. */
    shareCardEligible?: boolean;
    memoryMetadata?: ChatTurnMemoryMetadata;
    canonicalTurn?: PaAgentPersistedTurn;
    /** Host-proven finite domain state; independently admitted from this message's prose. */
    actionStates?: import('./pa-agent-result-facts').PaAgentActionState[];
    /** Host-owned Canvas preview/save associations; the raw body remains in content. */
    canvasArtifacts?: CanvasArtifactRecord[];
    canvasArtifactsInvalid?: true;
    actionStateBinding?: import('./pa-agent-result-facts').PaAgentActionStateBinding;
    /** Host-admitted source choice retained when canonical tool messages are compacted from history. */
    sourceDecision?: TaskSourcePendingDecision;
    runtimeWarnings?: ChatRuntimeWarning[];
    agentExecution?: {
        runId: string;
        state: "running" | "interrupted" | "awaiting_user" | "completed" | "partial" | "failed" | "cancelled";
        operationIds?: string[];
    };
}

export interface ChatRuntimeWarning {
    type: string;
    message?: string;
    detail?: string;
    capability?: string;
    metadata?: Record<string, unknown>;
}

export interface ChatAgentSource {
    path: string;
    chunkIndex?: number;
    score?: number;
    observedRevision?: ObservedSourceRevision;
}

export type ChatAgentStatus =
    | { type: "thinking" }
    | { type: "memory-prefetching"; query: string }
    | { type: "memory-prefetched"; query: string; sources: ChatAgentSource[] }
    | { type: "memory-reranking"; candidateCount: number }
    | { type: "memory-selected"; sources: ChatAgentSource[]; needsNativeTools?: boolean }
    | { type: "memory-expanded"; sources: ChatAgentSource[]; anchoredCount: number; indexedFallbackCount: number }
    | { type: "retrieving"; query: string }
    | { type: "retrieved"; query: string; sources: ChatAgentSource[] }
    | { type: "memory-skipped"; reason: string }
    | { type: "tool-running"; tool: string; message: string }
    | { type: "tool-done"; tool: string; message: string; sources?: ChatAgentSource[]; availability?: "available" | "partial" | "unavailable" }
    | { type: "tool-skipped"; tool: string; reason: string }
    | { type: "answering" }
    | { type: "fallback"; reason: string };

export type ChatPlannerAction =
    | { action: "answer"; reason: string; useMemory?: boolean }
    | { action: "retrieve"; query: string; reason: string }
    | { action: "tool"; tool: string; input: unknown; reason: string };

export interface MemorySearchDocument {
    content: string;
    score: number;
    source: ChatAgentSource;
    anchorMetadata?: {
        contentHash?: string;
        startLine?: number;
        endLine?: number;
        headingPath?: string[];
        indexVersion?: string;
    };
}

export type RerankVerdict =
    | "relevant"
    | "partially_relevant"
    | "none_relevant";

export type RerankFailOpenReason =
    | "model_unavailable"
    | "policy_disabled"
    | "timeout"
    | "provider_error"
    | "malformed"
    | "invalid_index"
    | "contradictory";

export type RerankOutcome =
    | {
        kind: "valid";
        verdict: RerankVerdict;
        needsMoreEvidence: boolean;
        candidates: MemoryCandidate[];
        origin: "deterministic_empty" | "model";
        modelCalled: boolean;
    }
    | {
        kind: "fail_open";
        verdict: "relevant";
        needsMoreEvidence: false;
        reason: RerankFailOpenReason;
        candidates: MemoryCandidate[];
        origin: "fail_open";
        modelCalled: boolean;
    };

export type MemoryEvidenceState = "evidence" | "partial" | "none" | "unavailable";

/** Host-only current-source identity. The observation projector must omit it. */
export interface MemorySourceSnapshotHandle {
    epoch: string;
    bodyHash: string;
}

export interface MemoryCandidateAnchor {
    candidateId: string;
    path: string;
    chunkIndex?: number;
    score: number;
    indexedSnippet: string;
    indexedContentHash?: string;
    startLine?: number;
    endLine?: number;
    headingPath?: string[];
    indexVersion?: string;
}

export interface MemoryCandidate {
    candidateId: string;
    path: string;
    score: number;
    documents: MemorySearchDocument[];
    excerpt: string;
    anchor?: MemoryCandidateAnchor;
    origin?: "direct" | "graph";
    /** Host-only complete indexed-path generation; never projected to a provider. */
    pathEvidenceGeneration?: string;
    sourceSnapshot?: MemorySourceSnapshotHandle;
}

export interface MemoryTemporalFilter {
    since?: number;
    until?: number;
}

/** Host-only audit populated by the projection that actually enforces the frozen range. */
export interface MemoryTemporalProjectionAudit {
    temporalFilterApplied: 0 | 1;
    temporalViolationCount: number;
}

/** Host-only frozen inputs reused by one same-query retrieval recovery episode. */
export interface MemoryFrozenLexicalPlan {
    ftsQueryOverride: string | null;
    temporalIntent: import("./query-rewriter").QueryTemporalIntent;
    temporalFilter: MemoryTemporalFilter | null;
}

/** Host-only stable identity for evidence admitted to the first reranker. */
export interface MemoryRejectedEvidence {
    path: string;
    pathEvidenceGeneration: string;
    evidenceFingerprints: string[];
    /** Needed only to choose zero-fresh relaxed topology roots. */
    origin?: "direct" | "graph";
}

/**
 * Host-only recovery state. It is never projected into the model observation,
 * persisted Chat history, source records, logs, or telemetry.
 */
export interface MemorySearchRecoverySeed {
    query: string;
    lexicalPlan: MemoryFrozenLexicalPlan;
    rejectedEvidence: MemoryRejectedEvidence[];
    queryEmbedding?: {
        value: number[];
        profileSignature: string;
        sourceEpoch?: string;
    };
}

export interface MemorySearchResult {
    usedMemory: boolean;
    query: string;
    documents: MemorySearchDocument[];
    sources: ChatAgentSource[];
    candidates?: MemoryCandidate[];
    skipReason?: string;
    hasAnswerableContent?: boolean;
    needsSnippetFollowup?: boolean;
    /** Strict Host control state. Older persisted/test fixtures may omit it. */
    memoryEvidenceState?: MemoryEvidenceState;
    rerankVerdict?: RerankVerdict;
    needsMoreEvidence?: boolean;
    retrievalGuidance?: string;
    /** Host-only reranker outcome; never spread into a model observation. */
    rerankOutcome?: RerankOutcome;
    /** Host-only, run-scoped seed for one same-query relaxed recovery attempt. */
    recoverySeed?: MemorySearchRecoverySeed;
    /** Content-free Host diagnostic; never spread into a model observation. */
    recoveryReason?: "recovery_skipped_deadline" | "recovery_disabled";
    /** Content-free Host diagnostic; never spread into a model observation. */
    operationalReason?: "memory_not_used" | "current_source_unavailable" | "final_source_changed";
    /** Host-only literal distinguishing an actual background preparation from generic unavailability. */
    preparationState?: "running";
}

/** Explicit provider-visible allowlist for search_memory observations. */
export interface MemorySearchObservation {
    query: string;
    documents: MemorySearchDocument[];
    sources: ChatAgentSource[];
    hasAnswerableContent: boolean;
    memoryEvidenceState: MemoryEvidenceState;
    rerankVerdict: RerankVerdict;
    retrievalGuidance?: string;
}

export interface AgentPromptPlan {
    hasMemoryContent: boolean;
    allowedMemorySourcePaths: string[];
    contextUsed: ChatContextUsedItem[];
    chainInput: Record<string, string>;
    usedMemory: boolean;
}

export interface ChatTurnMemoryMetadata {
    hasMemoryContent: boolean;
    allowedMemorySourcePaths: string[];
    contextUsed?: ChatContextUsedItem[];
    sourceRecords?: SourceRecord[];
    runSourceSelection?: RunSourceSelection;
    inputLineage?: InputLineage;
    /** This visible attachment was admitted and represented by the actual request projection. */
    acceptedPageletHandoffId?: string;
    acceptedPageletAttachment?: import('./pagelet-handoff').PageletChatAttachment;
    contextTrace?: PersistedContextTrace;
    /** Trusted host observation envelopes retained for later revalidation. */
    vaultObservationEvidence?: VaultObservationEvidence[];
    vaultObservationContractVersion?: 1;
    /** Fail-closed marker for a persisted new-contract envelope that could not be parsed. */
    vaultObservationEvidenceInvalid?: boolean;
    /** Trusted host observation envelopes for read-only Memory management. */
    memoryManagementEvidence?: import("./memory-management-evidence").MemoryManagementEvidence[];
    memoryManagementContractVersion?: 1;
    /** Fail-closed marker for persisted management evidence that could not be parsed. */
    memoryManagementEvidenceInvalid?: boolean;
    /** Host-selected insight identities available in this request; never model authority. */
    availableInsightMentions?: Array<{ claimId: string; revisionId: string; mentionId: string }>;
    /** Exact insight revisions actually mentioned by the delivered assistant message. */
    insightMentions?: Array<{ claimId: string; revisionId: string }>;
}

export type ChatContextUsedCategory =
    | "memory"
    | "current-note"
    | "vault-metadata"
    | "recent-notes"
    | "note-outline"
    | "read-only-tool"
    | "skill-guide"
    | "fallback"
    | "tool-unavailable"
    | "loop-cap";

export interface ChatContextUsedItem {
    category: ChatContextUsedCategory;
    label: string;
    detail?: string;
    sources?: ChatAgentSource[];
    citationEligible?: boolean;
    statusOnly?: boolean;
    /** Exact governed Memory target for Settings navigation; never model authority. */
    memoryClaimId?: string;
    /** Content-free governed effect retained safely in Chat history. */
    memoryEffect?: "future_answers" | "collaboration_default";
    /** User-facing provenance class; contains no claim content. */
    memorySource?: "notes" | "interactions" | "settings" | "mixed";
    /** User-facing applicability boundary; never grants cross-vault authority. */
    memoryScope?: "current_vault" | "same_device";
}

export type SourceRecordKind =
    | "memory-reference"
    | "context-used"
    | "web-source"
    | "skill-guide";

export type SourceRecordBoundary =
    | "memory"
    | "current-note"
    | "read-only-tool"
    | "vault"
    | "web"
    | "skill-context";

/** Identity of material at observation time, never inferred from a later file stat. */
export type ObservedSourceRevision =
    | { state: "identified"; basis: "vault_read" | "editor_snapshot" | "metadata_snapshot";
        digest: { algorithm: "sha1"; scope: "whole_file" | "editor_projection"
            | "metadata_projection" | "body_partition" | "properties_partition"
            | "snippet_projection"; value: string };
        stat?: { mtime: number; size: number } }
    | { state: "unknown"; reason: "not_captured" | "legacy" | "unstable_read" };

export interface SourceRecord {
    kind: SourceRecordKind;
    dedupKey: string;
    turnId?: string;
    providerId?: string;
    capabilityName?: string;
    sourceBoundary?: SourceRecordBoundary;
    title?: string;
    path?: string;
    /** Host-owned SDK object identity; path remains the original observation path. */
    resourceRef?: string;
    url?: string;
    snippet?: string;
    score?: number;
    chunkIndex?: number;
    truncated?: boolean;
    redacted?: boolean;
    citationEligible?: boolean;
    statusOnly?: boolean;
    metadata?: Record<string, unknown>;
    observedRevision?: ObservedSourceRevision;
}

export interface SourceDisplayChip {
    dedupKey: string;
    label: string;
    kinds: SourceRecordKind[];
    citationEligible: boolean;
    records: SourceRecord[];
}

export const RUN_SCOPE_TURN_ID = "__run__";

export type AgentEventScope = "run" | "turn";
export type AgentLifecycleEventType =
    | "agent_start"
    | "turn_start"
    | "message_start"
    | "message_update"
    | "message_end"
    | "tool_execution_start"
    | "tool_execution_update"
    | "tool_execution_end"
    | "turn_end"
    | "agent_end";

export type AgentEndStatus =
    | "completed"
    | "completed_with_warning"
    | "needs_user"
    | "incomplete"
    | "aborted"
    | "error";

export type TurnEndStatus =
    | "completed"
    | "tool_results_ready"
    | "needs_user"
    | "completed_with_warning"
    | "incomplete"
    | "aborted"
    | "error";

export type UserMessageContent =
    | string
    | Array<{ type: string; text?: string; metadata?: Record<string, unknown> }>;

export type AssistantMessagePart =
    | { type: "thinking"; text: string }
    | { type: "text"; text: string }
    | { type: "toolCall"; id?: string; name: string; input: unknown; index?: number };

/** Provider evidence, independent of the loop's local EOF/cancellation state. */
export type ProviderCompletion = "stop" | "tool_calls" | "length" | "content_filter" | "unknown";

export interface ChatWritingRequest { requestId: string; }
/** Host receipt metadata; absent means the legacy path, an empty object means a new work with unknown scene. */
export interface ChatWritingContextMetadata { parentVersionId?: string; scene?: import('../chat/writing-types').WritingScene; }
export interface ChatWritingContext { parentVersionId: string; text: string; textHash: string;
    associatedImages: MessageImage[];
    /** Host-verified parent ancestry; absence remains unknown for scoped Chat. */
    inputLineage?: InputLineage;
}
/** A failed writing task has material lineage without a validated parent body/version. Host-only. */
export interface ChatWritingMaterialContext { requestId: string; associatedImages: MessageImage[]; }
export interface ChatWritingStyleResult {
    context: string; revisionIds: string[]; isCurrent: () => boolean;
    /** Source validity independent of cancellation of the preparing model turn. */
    isSourceCurrent?: () => boolean;
    /** Explicit Forget/deletion only; ordinary source or configuration changes retain generation. */
    isGenerationRetained?: () => boolean;
    skipped?: Array<{ revisionId: string; reason: "ineligible" | "budget" | "invalid_budget" }>;
}
export type ChatWritingStylePreparation = (input: { remainingTextChars: number; remainingMemoryChars: number; signal?: AbortSignal }) => Promise<ChatWritingStyleResult>;
export type WritingRecoveryReason = "incomplete" | "provider_incomplete" | "invalid_output" | "source_changed";
export interface ChatWritingRecovery {
    requestId: string; messageId?: string; rawText: string; reason: WritingRecoveryReason;
    /** Optional lineage populated by the host, never from the model envelope. */
    parentVersionId?: string;
    scene?: import('../chat/writing-types').WritingScene;
    backgroundSourceRefs?: PersistedSourceRef[];
    /** Host-recorded physical generation inputs; absent on legacy recoveries. */
    generationInput?: GenerationInputSnapshot;
}

export interface PaToolResultContent {
    promptText: string;
    previewText?: string;
    includeInNextPrompt: boolean;
    sourceRecords?: SourceRecord[];
    contextUsed?: ChatContextUsedItem[];
    metadata?: Record<string, unknown>;
    /** Host-only domain result; never serialized into the provider observation. */
    resultFact?: import("./pa-agent-result-facts").PaAgentResultFact;
}

export const PA_AGENT_CANONICAL_TURN_SCHEMA_VERSION = 1;

export type PaAgentMessage =
    | {
        role: "user";
        id: string;
        content: UserMessageContent;
        images?: MessageImage[];
        inputLineage?: InputLineage;
        timestamp: number;
    }
    | {
        role: "assistant";
        id: string;
        content: AssistantMessagePart[];
        stopReason?: "stop" | "tool_calls" | "error" | "aborted" | "idle_timeout" | "wall_clock_exceeded";
        providerCompletion?: ProviderCompletion;
        /** Provider refusal prose, retained separately from ordinary answer text delivery. */
        providerRefusal?: string;
        /** Host-only request marker, used to keep raw envelopes out of ordinary history. */
        writingRequestId?: string;
        /** Trusted host evidence used only by provider projection; never model input. */
        inputLineage?: InputLineage;
        memoryManagementEvidence?: import("./memory-management-evidence").MemoryManagementEvidence[];
        memoryManagementContractVersion?: 1;
        memoryManagementEvidenceInvalid?: boolean;
        timestamp: number;
    }
    | {
        role: "toolResult";
        id: string;
        toolCallId: string;
        toolName: string;
        content: PaToolResultContent;
        /** Host-built trusted child facts; not provider input and never guest-writable. */
        actionStates?: import('./pa-agent-result-facts').PaAgentActionState[];
        inputLineage?: InputLineage;
        isError: boolean;
        timestamp: number;
    };

export interface PaAgentPersistedTurn {
    schemaVersion: typeof PA_AGENT_CANONICAL_TURN_SCHEMA_VERSION;
    runId: string;
    turnId: string;
    status?: TurnEndStatus;
    committedFinalText?: string;
    sourceRecords?: SourceRecord[];
    contextUsed?: ChatContextUsedItem[];
    inputLineage?: InputLineage;
    vaultObservationEvidence?: VaultObservationEvidence[];
    vaultObservationContractVersion?: 1;
    vaultObservationEvidenceInvalid?: boolean;
    memoryManagementEvidence?: import("./memory-management-evidence").MemoryManagementEvidence[];
    memoryManagementContractVersion?: 1;
    memoryManagementEvidenceInvalid?: boolean;
    messages: PaAgentMessage[];
    actionStates?: import('./pa-agent-result-facts').PaAgentActionState[];
}

export type AgentMessageUpdate =
    | { kind: "thinking_start"; partIndex?: number }
    | { kind: "thinking_delta"; text: string; partIndex?: number }
    | { kind: "thinking_end"; partIndex?: number }
    | { kind: "text_start"; partIndex?: number }
    | { kind: "text_delta"; text: string; partIndex?: number }
    | { kind: "text_end"; partIndex?: number }
    | { kind: "toolcall_start"; toolCallId?: string; name?: string; index?: number }
    | { kind: "toolcall_delta"; text: string; toolCallId?: string; index?: number }
    | { kind: "toolcall_end"; toolCallId?: string; index?: number };

export type ToolExecutionOutcome =
    | "success"
    | "reused_result"
    | "recoverable_error"
    | "schema_invalid"
    | "policy_rejected"
    | "budget_exceeded"
    | "duplicate_skipped"
    | "control_applied"
    | "aborted"
    | "abort_timeout";

export interface AgentEventBase {
    version: 2;
    runId: string;
    turnId: string;
    scope: AgentEventScope;
    seq: number;
    timestamp: number;
    type: AgentLifecycleEventType;
}

export interface AgentStartEvent extends AgentEventBase {
    type: "agent_start";
    scope: "run";
    turnId: typeof RUN_SCOPE_TURN_ID;
    metadata?: Record<string, unknown>;
}

export interface TurnStartEvent extends AgentEventBase {
    type: "turn_start";
    scope: "turn";
    metadata?: Record<string, unknown>;
}

export interface MessageStartEvent extends AgentEventBase {
    type: "message_start";
    scope: "turn";
    message: PaAgentMessage;
    metadata?: Record<string, unknown>;
}

export interface MessageUpdateEvent extends AgentEventBase {
    type: "message_update";
    scope: "turn";
    messageId: string;
    update: AgentMessageUpdate;
    metadata?: Record<string, unknown>;
}

export interface MessageEndEvent extends AgentEventBase {
    type: "message_end";
    scope: "turn";
    message: PaAgentMessage;
    metadata?: Record<string, unknown>;
}

export interface ToolExecutionStartEvent extends AgentEventBase {
    type: "tool_execution_start";
    scope: "turn";
    toolCallId: string;
    toolName: string;
    input?: unknown;
    metadata?: Record<string, unknown>;
}

export interface ToolExecutionUpdateEvent extends AgentEventBase {
    type: "tool_execution_update";
    scope: "turn";
    toolCallId: string;
    toolName: string;
    metadata?: Record<string, unknown>;
}

export interface ToolExecutionEndEvent extends AgentEventBase {
    type: "tool_execution_end";
    scope: "turn";
    toolCallId: string;
    toolName: string;
    outcome: ToolExecutionOutcome;
    metadata?: Record<string, unknown>;
}

export interface TurnEndEvent extends AgentEventBase {
    type: "turn_end";
    scope: "turn";
    status: TurnEndStatus;
    toolResults?: Array<Extract<PaAgentMessage, { role: "toolResult" }>>;
    metadata?: Record<string, unknown>;
}

export interface AgentEndEvent extends AgentEventBase {
    type: "agent_end";
    scope: "run";
    turnId: typeof RUN_SCOPE_TURN_ID;
    status: AgentEndStatus;
    metadata?: { finalTurnId?: string } & Record<string, unknown>;
}

export type AgentEvent =
    | AgentStartEvent
    | TurnStartEvent
    | MessageStartEvent
    | MessageUpdateEvent
    | MessageEndEvent
    | ToolExecutionStartEvent
    | ToolExecutionUpdateEvent
    | ToolExecutionEndEvent
    | TurnEndEvent
    | AgentEndEvent;

export type AgentActivityType =
    | "loop-start"
    | "memory-prefetching"
    | "memory-prefetched"
    | "memory-reranking"
    | "memory-selected"
    | "memory-expanded"
    | "tool-running"
    | "tool-done"
    | "tool-skipped"
    | "context-used"
    | "answering"
    | "fallback-tool-disabled"
    | "fallback-stream-invoke"
    | "partial-output-error"
    | "guardrail-stopped";

export interface LegacyAgentEventBase {
    version: 1;
    turnId: string;
    seq: number;
    timestamp: number;
}

export interface LegacyAgentActivityEvent extends LegacyAgentEventBase {
    kind: "activity";
    type: AgentActivityType;
    summary: string;
    detail?: Record<string, unknown>;
}

export interface LegacyAgentAnswerStartedEvent extends LegacyAgentEventBase {
    kind: "answer-started";
}

export interface LegacyAgentAnswerSnapshotEvent extends LegacyAgentEventBase {
    kind: "answer-snapshot";
    snapshot: string;
}

export interface LegacyAgentReasoningChunkEvent extends LegacyAgentEventBase {
    kind: "reasoning-chunk";
    chunk: string;
}

export interface LegacyAgentTurnMetadataEvent extends LegacyAgentEventBase {
    kind: "turn-metadata";
    metadata: ChatTurnMemoryMetadata;
}

export type LegacyAgentTerminalEvent =
    | (LegacyAgentEventBase & { kind: "answer-complete" })
    | (LegacyAgentEventBase & { kind: "partial-output-error"; category: string })
    | (LegacyAgentEventBase & { kind: "aborted" });

export type LegacyAgentEvent =
    | LegacyAgentActivityEvent
    | LegacyAgentAnswerStartedEvent
    | LegacyAgentAnswerSnapshotEvent
    | LegacyAgentReasoningChunkEvent
    | LegacyAgentTurnMetadataEvent
    | (LegacyAgentEventBase & { kind: "writing-artifact"; runId: string; requestId: string; messageId: string; body: string; explanation: string; resultFact?: import("./pa-agent-result-facts").PaAgentResultFact; preamble?: string; styleRevisionIds?: string[]; associatedImages?: MessageImage[]; writingContext?: ChatWritingContextMetadata; generationInput?: GenerationInputSnapshot;
        /** Ephemeral host receipt from the generating request; never a persisted/model field. */
        isSourceCurrent?: () => boolean })
    | (LegacyAgentEventBase & { kind: "writing-preview"; runId: string; requestId: string; messageId: string; text: string })
    | (LegacyAgentEventBase & { kind: "writing-recovery"; runId: string; requestId: string; messageId?: string; rawText: string; reason: WritingRecoveryReason; previewText?: string; associatedImages?: MessageImage[]; writingContext?: ChatWritingContextMetadata; generationInput?: GenerationInputSnapshot; isSourceCurrent?: () => boolean })
    | LegacyAgentTerminalEvent;

export type VaultAdviceEvidenceKind =
    | "explicit_rule"
    | "template_or_workflow"
    | "fact_context"
    | "insufficient_evidence";

export interface VaultAdviceEvidence {
    kind: VaultAdviceEvidenceKind;
    tool: string;
    path?: string;
    reason: string;
    excerpt?: string;
}

export interface VaultAdviceContext {
    applies: boolean;
    evidence: VaultAdviceEvidence[];
}

export interface AgentTurnPlan {
    finalAnswer: AgentPromptPlan;
    vaultAdviceContext?: VaultAdviceContext;
}

export type ChatAgentIntent = "content-seeking" | "agent-control";

export type ChatToolName =
    | "read_pagelet_attachment"
    | "read_writing_history"
    | "get_image_status"
    | "get_writing_context"
    | "resolve_chat_images"
    | "create_image"
    | "prepare_ghost_post"
    | "search_memory"
    | "search_conversations"
    | "get_memory_status"
    | "query_memories"
    | "get_memory_usage"
    | "get_vault_insights"
    | "query_saved_insights"
    | "manage_saved_insight"
    | "manage_memory"
    | "manage_agent_insight"
    | "get_current_note_context"
    | "search_vault_metadata"
    | "list_recent_notes"
    | "read_note_outline"
    | "read_note"
    | "query_notes"
    | "inspect_obsidian_note"
    | "read_canvas_summary"
    | "search_vault_snippets"
    | "list_vault_tags"
    | "vault_create"
    | "vault_append"
    | "vault_process"
    | "frontmatter_update"
    | "vault_move"
    | "remove_note_image"
    | "execute_code"
    | "execute_obsidian_code"
    | import("./independent-computation/obsidian-resource-sdk").ObsidianSdkMethodName
    | "list_vault_entries"
    | "vault_create_folder"
    | "vault_trash"
    | "execute_operations"
    | "get_operations_status"
    | "replace_selection"
    | "webSearch"
    | "load_skill"
    | "load_tools";

export type ChatToolUnavailableReason =
    | "pagelet_stage_control_unavailable"
    | "pagelet_stage_validation_deadline"
    | "pagelet_stage_first_rejected"
    | "pagelet_stage_lead_rejected";

/** Closed diagnostic categories; never execution authority or proof of an effect. */
export type ChatToolFailureReason = 'not_found' | 'source_changed' | 'timeout' | 'adapter_error';
export function isChatToolFailureReason(value: unknown): value is ChatToolFailureReason {
    return value === 'not_found' || value === 'source_changed' || value === 'timeout' || value === 'adapter_error';
}

export interface ChatToolResult<Output> {
    ok: boolean;
    tool: string;
    inputSummary: string;
    content: Output | null;
    sources: ChatAgentSource[];
    sourceRecords?: SourceRecord[];
    resultFact?: import("./pa-agent-result-facts").PaAgentResultFact;
    vaultObservationEvidence?: VaultObservationEvidence;
    vaultObservationContractVersion?: 1;
    memoryManagementEvidence?: import("./memory-management-evidence").MemoryManagementEvidence;
    memoryManagementContractVersion?: 1;
    error?: string;
    failureReason?: ChatToolFailureReason;
    unavailableReason?: ChatToolUnavailableReason;
    executionState?: import("./pa-agent-types").PaAgentToolExecutionFacts["executionState"];
    recovery?: import("./pa-agent-types").PaAgentToolExecutionFacts["recovery"];
    /** Host-built trusted child facts; never populated from a guest JSON value. */
    actionStates?: import("./pa-agent-result-facts").PaAgentActionState[];
    /** Host-owned union of actual child source dependencies. */
    inputLineage?: InputLineage;
}

export type ChatContextKind = "memory" | "current-note" | "tool-note" | "skill-guide";

export interface ChatContextItem {
    kind: ChatContextKind;
    tool: string;
    content: string;
    sources: ChatAgentSource[];
    score?: number;
    metadata?: Record<string, unknown>;
}
