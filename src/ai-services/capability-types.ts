import type { AiServiceHost } from "./AiServiceHost";
import { isChatToolFailureReason } from './chat-types';
import type {
    ChatToolUnavailableReason,
    SourceRecord,
    SourceRecordBoundary,
    SourceRecordKind,
} from "./chat-types";
import type {
    ChatToolCost,
    ChatToolFailureBehavior,
    ChatToolInputSchema,
    ChatToolName,
    ChatToolPermission,
    ChatToolProviderSchema,
    ChatToolRegistryDefinition,
    ChatToolResult,
    ChatToolSourceBoundary,
} from "./chat-tools";
import type { ChatAgentSource } from "./chat-types";
import type { ProviderRequestScope } from "./obsidian-fetch";
import type { VaultObservationEvidence } from "./vault-observation-evidence";
import type { MemoryManagementEvidence } from "./memory-management-evidence";
import type { MemoryManagementCurrentUsageInput } from "./memory-management-types";

// "tool" is the only active kind today.
// "context" reserved (0 use) / "action" guarded by policy-engine until action mode lands.
// See ./policy-engine.ts:35 and project memory `project_action_mode_roadmap`.
export type AgentCapabilityKind = "tool" | "context" | "action";
export type AgentCapabilityOrigin = "core" | "builtin-mcp" | "skill";
export type AgentPermissionV1 = ChatToolPermission | "network-read";
/**
 * Future permission tiers (reserved for Write Action Framework v1+; chat runtime rejects all of these).
 * - "write": generic placeholder kept for backwards compatibility; new code SHOULD use a specific tier below.
 * - "local-filesystem-write": Write Action Framework v1 vault-content writes (e.g., Pagelet review notes).
 * - "local-script" / "shell" / "stdio-mcp": Operations Agent mode (v2+).
 */
export type AgentPermissionFuture =
    | "write"
    | "local-filesystem-write"
    | "local-script"
    | "shell"
    | "stdio-mcp";
export type AgentPermission = AgentPermissionV1 | AgentPermissionFuture;
export type AgentCapabilityCost = ChatToolCost | "network-calls";
export type AgentPlatformSupport = "desktop" | "mobile" | "both";
export type AgentRuntimePlatform = "desktop" | "mobile";
export type AgentSourceRecordKind = SourceRecordKind;
export type AgentCapabilityTier = "free" | "paid";
/**
 * Temporary entitlement source for the paid-capability architecture. Until a
 * real license provider is wired in, all paid capabilities should be available
 * so the refactor does not change existing product behavior.
 */
export const MOCK_LICENSE_TIER: AgentCapabilityTier = "paid";

export function normalizeAgentCapabilityTier(
    value: unknown,
    fallback: AgentCapabilityTier = MOCK_LICENSE_TIER,
): AgentCapabilityTier {
    return value === "free" || value === "paid" ? value : fallback;
}
/**
 * Per-capability tool execution mode (pi hybrid dispatch).
 * - "parallel" (default): read-only/idempotent tools may run concurrently in a tool batch.
 * - "sequential": tool must run serially with previous tools in the batch (e.g., write tools, tools that mutate shared state).
 * If *any* tool in a batch declares "sequential", or if AgentLoopConfig opts the whole loop into sequential mode,
 * the entire batch runs serially. Otherwise the batch runs in parallel with preserved toolCall order in toolResults.
 */
export type AgentCapabilityExecutionMode = "sequential" | "parallel";

export interface AgentNetworkPolicy {
    transport: "streamable-http";
    allowedEndpoints: string[];
    authKeyId: string;
    redactHeaders: string[];
    redactQueryParams: string[];
    maxResponseBytes: number;
    maxCallsPerTurn: number;
    maxCallsPerMinute?: number;
}

export type { SourceRecord };

export type AgentCapabilitySourceBoundary =
    | ChatToolSourceBoundary
    | Extract<SourceRecordBoundary, "vault" | "web" | "skill-context">;

export interface AgentCapabilityContext {
    taskSourceReadGuard?: import('./task-source-read-guard').TaskSourceReadGuard;
    host: AiServiceHost;
    turnId?: string;
    signal?: AbortSignal;
    /** Host-only absolute boundary registered by the outer Tool dispatcher. */
    outerToolDeadlineAt?: number;
    /** Shared by every Provider request in one logical Agent run. */
    providerRequestScope?: ProviderRequestScope;
    platform?: AgentRuntimePlatform;
    onBeforeVssSearch?: () => void;
    onToolRunning?: (tool: string, message: string) => void;
    currentMemoryUsage?: () => MemoryManagementCurrentUsageInput | undefined;
    memoryActionRequest?: import("./memory-action-types").MemoryActionHostBinding;
    runSourceSelection?: import("./chat-source-scope").RunSourceSelection;
    toolCallId?: string;
    imageRequestLineage?: import("./input-lineage").InputLineage;
    /** Host-prepared lineage for a dynamically admitted child call. */
    childInputLineage?: import("./input-lineage").InputLineage;
    allowsConversationHistoryLineage?: (lineage: import("./input-lineage").InputLineage) => Promise<boolean>;
    allowsMemoryQueryDependency?: import("./memory-management-types").MemoryQueryDependencyAdmission;
    createImageRuntime?: import("./chat-tool-types").CreateImageHostRuntime;
    executeObsidianRuntime?: import("./independent-computation/obsidian-code-capability").ExecuteObsidianCodeRuntime;
    obsidianSdkHost?: import("./independent-computation/obsidian-resource-sdk").ObsidianSdkHost;
    ghostMetadataDebug?: import("./ghost-metadata").GhostMetadataDebugScope;
}

export interface AgentCapabilityResult {
    status: "ok" | "unavailable" | "failed";
    observation: unknown;
    sourceRecords: SourceRecord[];
    resultFact?: import("./pa-agent-result-facts").PaAgentResultFact;
    /** Host-built trusted child action facts for a composed execution. */
    actionStates?: import("./pa-agent-result-facts").PaAgentActionState[];
    /** Host-owned union of actual child source dependencies. */
    inputLineage?: import("./input-lineage").InputLineage;
    inputSummary: string;
    sources: ChatAgentSource[];
    vaultObservationEvidence?: VaultObservationEvidence;
    vaultObservationContractVersion?: 1;
    memoryManagementEvidence?: MemoryManagementEvidence;
    memoryManagementContractVersion?: 1;
    error?: string;
    failureReason?: import('./chat-types').ChatToolFailureReason;
    truncated?: boolean;
    omittedCount?: number;
    unavailableReason?: string;
    userSafeMessage?: string;
    executionState?: import("./pa-agent-types").PaAgentToolExecutionFacts["executionState"];
    recovery?: import("./pa-agent-types").PaAgentToolExecutionFacts["recovery"];
}

export interface PrepareCapabilityArgumentsContext {
    userInput: string;
}

/**
 * Phase 4 preflight metadata: when prepareArguments mutates the raw input,
 * `repaired` carries audit info so toolResult.metadata can record the change.
 * Detection is automatic via deepEqualJson (CapabilityRegistry.prepareAndValidate
 * compares prepared !== raw).
 */
export interface PrepareCapabilityArgumentsRepair {
    /** Comma-joined top-level keys of the raw input (e.g., "q,limit") for Phase B alias-usage analytics. */
    originalKeys: string;
    /** Length-bounded JSON.stringify of raw input for audit replay. */
    originalInputSummary: string;
    /** Short human-readable reason; Phase A path B uses a generic "alias mapping or normalization applied". */
    reason: string;
}

export type PrepareCapabilityArgumentsResult =
    | { ok: true; input: unknown; repaired?: PrepareCapabilityArgumentsRepair }
    | { ok: false; error: Error };

export interface AgentCapability {
    name: ChatToolName;
    /** Bound to the guest SDK through this registry, excluded from model/tools export. */
    sdkOnly?: boolean;
    /** The declared SDK byte result receives the guest byte codec. */
    binaryResult?: boolean;
    description: string;
    inputSchema: ChatToolInputSchema;
    plannerGuidance: string[];
    kind: AgentCapabilityKind;
    origin: AgentCapabilityOrigin;
    providerId: string;
    permission: AgentPermission;
    sourceBoundary: AgentCapabilitySourceBoundary;
    cost: AgentCapabilityCost;
    /**
     * Product tier gate. Omitted means "free" for backward compatibility.
     */
    tier?: AgentCapabilityTier;
    platform: AgentPlatformSupport;
    outputBudgetChars: number;
    timeoutMs: number;
    requiresConfirmation: boolean;
    failureBehavior: ChatToolFailureBehavior;
    statusMessageText: string;
    sourceRecordKind: AgentSourceRecordKind;
    networkPolicy?: AgentNetworkPolicy;
    /**
     * Per-tool dispatch hint for the buffered tool-call executor.
     * Omitted ⇒ treated as "parallel" (pi default for read-only/idempotent tools).
     * Set to "sequential" for tools that mutate shared state or must serialize within a batch.
     */
    executionMode?: AgentCapabilityExecutionMode;
    /** Explicit retry safety takes precedence over permission-derived defaults. */
    retrySafety?: "read_only" | "side_effect";
    /** Explicit false prevents successful-result reuse even for a read-only facade. */
    canReuseSuccessfulResult?: boolean;
    /** Whether preview mode is implemented by the same domain owner. */
    supportsPreview?: boolean;
    toProviderSchema(): ChatToolProviderSchema;
    toRegistryDefinition(): ChatToolRegistryDefinition;
    /**
     * Pre-validation pipeline (pi-style). Runs the optional per-tool prepareArguments
     * hook (alias mapping) then validateInput. Failure → caller converts to schema_invalid
     * outcome BEFORE execute, bypassing ChatToolResult's recoverable_error flattening.
     * Capabilities without per-tool validation (e.g., context capabilities) may omit this.
     */
    prepareAndValidate?(raw: unknown, ctx: PrepareCapabilityArgumentsContext): PrepareCapabilityArgumentsResult;
    execute(input: unknown, context: AgentCapabilityContext): Promise<AgentCapabilityResult>;
}

export type CapabilityProviderKind = "tool-provider" | "context-provider";

export interface ProviderLoadContext {
    turnId: string;
    platform: AgentRuntimePlatform;
    settings: Record<string, unknown>;
    signal?: AbortSignal;
}

export interface ProviderLoadResult {
    status: "available" | "unavailable";
    capabilities: AgentCapability[];
    unavailableReason?: string;
    diagnostics?: Record<string, unknown>;
}

export interface CapabilityProvider {
    id: string;
    displayName: string;
    required: boolean;
    kind: CapabilityProviderKind;
    platform: AgentPlatformSupport;
    load(context: ProviderLoadContext): Promise<ProviderLoadResult>;
    execute?(name: string, input: unknown, context: AgentCapabilityContext): Promise<AgentCapabilityResult>;
}

export interface CapabilityDiagnostic {
    type: "duplicate" | "policy";
    capabilityName: string;
    providerId: string;
    reason: string;
}

export function agentResultToChatToolResult(
    capabilityName: string,
    result: AgentCapabilityResult,
): ChatToolResult<unknown> {
    const unavailableReason = asChatToolUnavailableReason(result.unavailableReason);
    return {
        ok: result.status === "ok",
        tool: capabilityName,
        inputSummary: result.inputSummary,
        content: result.status === "ok" ? result.observation : null,
        sources: result.sources,
        sourceRecords: result.sourceRecords,
        resultFact: result.resultFact ?? (result.status === "unavailable"
            ? { kind: "unavailable", capability: capabilityName, reason: "capability_unavailable" }
            : undefined),
        vaultObservationEvidence: result.vaultObservationEvidence,
        vaultObservationContractVersion: result.vaultObservationContractVersion,
        memoryManagementEvidence: result.memoryManagementEvidence,
        memoryManagementContractVersion: result.memoryManagementContractVersion,
        ...(result.userSafeMessage ?? result.error ? { error: result.userSafeMessage ?? result.error } : {}),
        ...(isChatToolFailureReason(result.failureReason) ? { failureReason: result.failureReason } : {}),
        ...(unavailableReason ? { unavailableReason } : {}),
        ...(result.executionState ? { executionState: result.executionState } : {}),
        ...(result.recovery ? { recovery: result.recovery } : {}),
        ...(result.actionStates ? { actionStates: result.actionStates } : {}),
        ...(result.inputLineage ? { inputLineage: result.inputLineage } : {}),
    };
}

function asChatToolUnavailableReason(
    value: string | undefined,
): ChatToolUnavailableReason | undefined {
    switch (value) {
        case "pagelet_stage_control_unavailable":
        case "pagelet_stage_validation_deadline":
        case "pagelet_stage_first_rejected":
        case "pagelet_stage_lead_rejected":
            return value;
        default:
            return undefined;
    }
}
