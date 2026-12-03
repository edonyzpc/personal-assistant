import type {
    AgentCapability,
    AgentCapabilityContext,
    AgentCapabilityResult,
    AgentCapabilitySourceBoundary,
    AgentCapabilityCost,
    AgentPermissionV1,
    AgentSourceRecordKind,
    PrepareCapabilityArgumentsContext,
    PrepareCapabilityArgumentsResult,
    SourceRecord,
} from "./capability-types";
import type {
    ChatToolContext,
    ChatToolDefinition,
    ChatToolFailureBehavior,
    ChatToolInputSchema,
    ChatToolName,
    ChatToolProviderSchema,
    ChatToolRegistryDefinition,
    ChatToolResult,
    ChatToolSourceBoundary,
} from "./chat-tools";
import {
    assertObsidianOperationsV1AToolPolicy,
    enforceToolOutputBudget,
    sanitizeToolErrorMessage,
    summarizeInvalidToolInput,
} from "./chat-tool-registry";
import { buildPrepareRepairInfo } from "./chat-tool-prepare-helpers";
import { ChatToolFailureError, createToolFailureResult } from "./chat-tool-execution-helpers";
import { createAbortError, isAbortError, throwIfAborted } from "./chat-utils";
import { getErrorType } from "./agent-utils";
import type { ChatAgentSource, ObservedSourceRevision } from "./chat-types";
import { isChatToolFailureReason } from './chat-types';
import { createSourceDedupKey } from "./source-store";
import { cloneInputLineage } from "./input-lineage";
import { parseObservedSourceRevision } from "./generation-input-snapshot";
import { parseMemoryManagementEvidence } from "./memory-management-evidence";
import { parseVaultObservationEvidence, stableJson, type VaultObservationEvidence } from "./vault-observation-evidence";

export interface ChatToolCapabilityAdapterOptions {
    providerId: string;
    origin?: AgentCapability["origin"];
    platform?: AgentCapability["platform"];
    timeoutMs?: number;
    execute: (input: unknown, context: AgentCapabilityContext) => Promise<ChatToolResult<unknown>>;
    /**
     * Pre-validation pipeline (prepareArguments → validateInput → repair-info detection).
     * Bound by `createChatToolCapability` to bridge `ChatToolDefinition` into the capability.
     * If omitted, the capability has no prepareAndValidate (CapabilityRegistry passes raw input through).
     */
    prepareAndValidate?: (raw: unknown, ctx: PrepareCapabilityArgumentsContext) => PrepareCapabilityArgumentsResult;
}

export function createCapabilityFromChatToolDefinition(
    definition: ChatToolRegistryDefinition,
    options: ChatToolCapabilityAdapterOptions,
): AgentCapability {
    return new ChatToolCapability(definition, options);
}

export function chatToolResultToAgentCapabilityResult(
    definition: Pick<ChatToolRegistryDefinition, "name" | "sourceBoundary" | "sdkOnly">,
    providerId: string,
    result: ChatToolResult<unknown>,
): AgentCapabilityResult {
    // Preserve only explicitly host-only dependencies, never arbitrary legacy
    // source metadata that could grant citation or visible-source eligibility.
    const dependencyRecords = (result.sourceRecords ?? []).filter(record =>
        record.metadata?.sourceDependency === true
        && record.statusOnly === true && record.redacted === true
        && record.citationEligible === false && record.sourceBoundary === "read-only-tool"
    ).map(record => ({ ...record, capabilityName: definition.name, providerId }));
    const evidence = result.vaultObservationContractVersion === 1
        ? parseVaultObservationEvidence(result.vaultObservationEvidence)
        : { ok: false as const, reason: "missing evidence" };
    const managementEvidence = result.memoryManagementContractVersion === 1
        ? parseMemoryManagementEvidence(result.memoryManagementEvidence)
        : { ok: false as const, reason: "missing evidence" };
    const visibleRecords = chatSourcesToSourceRecords(
        result.sources,
        definition.name,
        providerId,
        definition.sourceBoundary,
        evidence.ok && evidence.evidence.tool === definition.name ? evidence.evidence : undefined,
    );
    // Preserve only the object identity proved by the original SDK read owner.
    // Citation and visible-source eligibility keep the existing adapter policy.
    if (definition.sdkOnly || definition.name === "list_vault_entries" && providerId === "core-tools") {
        const lineage = cloneInputLineage(result.inputLineage);
        for (const record of visibleRecords) {
            const identities = lineage?.completeness === "complete" ? lineage.dependencies.filter(dependency => dependency.kind === "vault"
                && dependency.path === record.path && dependency.resourceRef) : undefined;
            if (identities?.length !== 1 || identities[0].kind !== "vault") continue;
            const identity = identities[0].resourceRef;
            const owned = result.sourceRecords?.find(source => source.path === record.path && source.resourceRef === identity);
            if (owned && identity) {
                record.resourceRef = identity;
                record.dedupKey = owned.dedupKey;
            }
        }
    }
    if (result.ok && result.vaultObservationContractVersion === 1
        && (!evidence.ok || evidence.evidence.tool !== definition.name)) {
        return {
            status: "unavailable",
            observation: null,
            inputSummary: result.inputSummary,
            sources: [],
            sourceRecords: [],
            error: "Vault observation evidence is missing or invalid.",
            unavailableReason: "Vault observation evidence is missing or invalid.",
            userSafeMessage: "Vault observation evidence is missing or invalid.",
            resultFact: result.resultFact,
            ...(result.executionState ? { executionState: result.executionState } : {}),
            ...(result.recovery ? { recovery: result.recovery } : {}),
        };
    }
    if (result.ok && result.memoryManagementContractVersion === 1
        && (!managementEvidence.ok || managementEvidence.evidence.tool !== definition.name)) {
        return {
            status: "unavailable",
            observation: null,
            inputSummary: result.inputSummary,
            sources: [],
            sourceRecords: [],
            error: "Memory management evidence is missing or invalid.",
            unavailableReason: "Memory management evidence is missing or invalid.",
            userSafeMessage: "Memory management evidence is missing or invalid.",
            resultFact: result.resultFact,
            ...(result.executionState ? { executionState: result.executionState } : {}),
            ...(result.recovery ? { recovery: result.recovery } : {}),
        };
    }
    return {
        status: result.ok ? "ok" : "unavailable",
        observation: result.content,
        inputSummary: result.inputSummary,
        sources: result.sources,
        sourceRecords: [...visibleRecords, ...dependencyRecords],
        resultFact: result.resultFact ?? (result.ok ? undefined
            : { kind: "unavailable", capability: definition.name, reason: "tool_unavailable" }),
        ...(!result.ok && isChatToolFailureReason(result.failureReason) ? { failureReason: result.failureReason } : {}),
        ...(evidence.ok && evidence.evidence.tool === definition.name ? {
            vaultObservationEvidence: evidence.evidence,
            vaultObservationContractVersion: 1 as const,
        } : {}),
        ...(managementEvidence.ok && managementEvidence.evidence.tool === definition.name ? {
            memoryManagementEvidence: managementEvidence.evidence,
            memoryManagementContractVersion: 1 as const,
        } : {}),
        ...(result.error ? {
            error: result.error,
            unavailableReason: result.error,
            userSafeMessage: result.error,
        } : {}),
        ...(result.executionState ? { executionState: result.executionState } : {}),
        ...(result.recovery ? { recovery: result.recovery } : {}),
        ...(result.actionStates ? { actionStates: result.actionStates } : {}),
        ...(result.inputLineage ? { inputLineage: result.inputLineage } : {}),
    };
}

function chatSourcesToSourceRecords(
    sources: readonly ChatAgentSource[],
    capabilityName: string,
    providerId: string,
    sourceBoundary: AgentCapabilitySourceBoundary,
    evidence?: VaultObservationEvidence,
): SourceRecord[] {
    return sources.map((source, index) => {
        const observedRevision = parseObservedSourceRevision(source.observedRevision)
            ?? observationItemRevision(evidence, index, source.path);
        return {
            kind: sourceBoundaryToSourceRecordKind(sourceBoundary),
            dedupKey: createSourceDedupKey(source.path),
            capabilityName,
            providerId,
            sourceBoundary,
            path: source.path,
            chunkIndex: source.chunkIndex,
            score: source.score,
            citationEligible: sourceBoundary === "memory",
            ...(observedRevision ? { observedRevision } : {}),
        };
    });
}

function observationItemRevision(
    evidence: VaultObservationEvidence | undefined,
    index: number,
    path: string,
): ObservedSourceRevision | undefined {
    if (!evidence) return undefined;
    const item = evidence.items[index];
    if (!item || item.path !== path) return undefined;
    if (evidence.tool === "read_note" && item.kind === "read-result") {
        return { state: "identified", basis: "vault_read", digest: { algorithm: "sha1",
            scope: item.part === "body" ? "body_partition" : "properties_partition", value: item.contentHash } };
    }
    if (evidence.tool === "query_notes" && item.kind === "query-match") {
        return { state: "identified", basis: "metadata_snapshot", digest: { algorithm: "sha1",
            scope: "metadata_projection", value: item.metadataDigest } };
    }
    if (evidence.tool === "search_vault_snippets" && item.kind === "snippet-match") {
        return { state: "identified", basis: "vault_read", digest: { algorithm: "sha1",
            scope: "snippet_projection", value: item.outputDigest } };
    }
    if (evidence.tool === "inspect_obsidian_note" && item.kind === "inspect-result") {
        return { state: "identified", basis: item.bodyHash ? "vault_read" : "metadata_snapshot",
            digest: { algorithm: "sha1", scope: item.bodyHash ? "body_partition" : "metadata_projection",
                value: item.bodyHash ?? item.cacheProjectionDigest } };
    }
    return undefined;
}

function sourceBoundaryToSourceRecordKind(
    sourceBoundary: AgentCapabilitySourceBoundary,
): AgentSourceRecordKind {
    if (sourceBoundary === "memory") return "memory-reference";
    if (sourceBoundary === "web") return "web-source";
    if (sourceBoundary === "skill-context") return "skill-guide";
    return "context-used";
}

class ChatToolCapability implements AgentCapability {
    readonly name: ChatToolName;
    readonly description: string;
    readonly inputSchema: ChatToolInputSchema;
    readonly plannerGuidance: string[];
    readonly kind = "tool" as const;
    readonly origin: AgentCapability["origin"];
    readonly providerId: string;
    readonly permission: AgentPermissionV1;
    readonly sourceBoundary: ChatToolSourceBoundary;
    readonly cost: AgentCapabilityCost;
    readonly platform: AgentCapability["platform"];
    readonly outputBudgetChars: number;
    readonly timeoutMs: number;
    readonly requiresConfirmation: boolean;
    readonly failureBehavior: ChatToolFailureBehavior;
    readonly statusMessageText: string;
    readonly sourceRecordKind: AgentSourceRecordKind;
    readonly sdkOnly?: boolean;
    readonly binaryResult?: boolean;
    private readonly definition: ChatToolRegistryDefinition;
    private readonly executeLegacyTool: ChatToolCapabilityAdapterOptions["execute"];
    private readonly prepareAndValidateImpl?: ChatToolCapabilityAdapterOptions["prepareAndValidate"];

    constructor(
        definition: ChatToolRegistryDefinition,
        options: ChatToolCapabilityAdapterOptions,
    ) {
        this.definition = cloneRegistryDefinition(definition);
        this.name = definition.name;
        this.sdkOnly = definition.sdkOnly;
        this.binaryResult = definition.binaryResult;
        this.description = definition.description;
        this.inputSchema = cloneInputSchema(definition.inputSchema);
        this.plannerGuidance = [...definition.plannerGuidance];
        this.origin = options.origin ?? "core";
        this.providerId = options.providerId;
        this.permission = definition.permission;
        this.sourceBoundary = definition.sourceBoundary;
        this.cost = definition.cost;
        this.platform = options.platform ?? "both";
        this.outputBudgetChars = definition.outputBudgetChars;
        this.timeoutMs = options.timeoutMs ?? 1_800_000;
        this.requiresConfirmation = definition.requiresConfirmation;
        this.failureBehavior = definition.failureBehavior;
        this.statusMessageText = definition.statusMessage;
        this.sourceRecordKind = sourceBoundaryToSourceRecordKind(definition.sourceBoundary);
        this.executeLegacyTool = options.execute;
        this.prepareAndValidateImpl = options.prepareAndValidate;
    }

    prepareAndValidate(raw: unknown, ctx: PrepareCapabilityArgumentsContext): PrepareCapabilityArgumentsResult {
        if (!this.prepareAndValidateImpl) return { ok: true, input: raw };
        return this.prepareAndValidateImpl(raw, ctx);
    }

    toProviderSchema(): ChatToolProviderSchema {
        return {
            type: "function",
            function: {
                name: this.name,
                description: this.description,
                parameters: cloneInputSchema(this.inputSchema),
            },
        };
    }

    toRegistryDefinition(): ChatToolRegistryDefinition {
        return cloneRegistryDefinition(this.definition);
    }

    async execute(input: unknown, context: AgentCapabilityContext): Promise<AgentCapabilityResult> {
        const result = await this.executeLegacyTool(input, context);
        return chatToolResultToAgentCapabilityResult(this.definition, this.providerId, result);
    }
}

function cloneRegistryDefinition(definition: ChatToolRegistryDefinition): ChatToolRegistryDefinition {
    return {
        ...definition,
        inputSchema: cloneInputSchema(definition.inputSchema),
        plannerGuidance: [...definition.plannerGuidance],
    };
}

function cloneInputSchema(schema: ChatToolInputSchema): ChatToolInputSchema {
    return {
        ...schema,
        properties: Object.fromEntries(Object.entries(schema.properties).map(([name, property]) => [
            name,
            { ...property, enum: property.enum ? [...property.enum] : undefined },
        ])),
        required: schema.required ? [...schema.required] : undefined,
    };
}

/**
 * Wrap a `ChatToolDefinition` directly into an `AgentCapability` (kind: "tool"),
 * collapsing the legacy `ToolRegistry` + `CoreToolProvider` middle layers (SPEC-A5).
 *
 * Responsibilities (subsumed from chat-tool-registry.ts ToolRegistry):
 * - register-time: assertObsidianOperationsV1AToolPolicy
 * - prepareAndValidate: prepareArguments → validateInput → repair-info detection
 * - execute: emit onToolRunning(statusMessage) → run definition.execute → enforce output budget
 *   → recover from non-abort errors via createToolFailureResult; re-throw AbortError on abort
 */
export function createChatToolCapability<Input, Output>(
    definition: ChatToolDefinition<Input, Output>,
    options: {
        providerId: string;
        origin?: AgentCapability["origin"];
        platform?: AgentCapability["platform"];
        timeoutMs?: number;
    },
): AgentCapability {
    assertObsidianOperationsV1AToolPolicy(definition);
    const sideEffect = definition.permission !== "read-only" && definition.permission !== "network-read";

    const registryDef: ChatToolRegistryDefinition = {
        name: definition.name,
        ...(definition.sdkOnly !== undefined ? { sdkOnly: definition.sdkOnly } : {}),
        ...(definition.binaryResult !== undefined ? { binaryResult: definition.binaryResult } : {}),
        description: definition.description,
        inputSchema: cloneInputSchema(definition.inputSchema),
        plannerGuidance: [...definition.plannerGuidance],
        permission: definition.permission,
        cost: definition.cost,
        outputBudgetChars: definition.outputBudgetChars,
        requiresConfirmation: definition.requiresConfirmation,
        failureBehavior: definition.failureBehavior,
        statusMessage: definition.statusMessageText,
        sourceBoundary: definition.sourceBoundary,
    };

    const capability = createCapabilityFromChatToolDefinition(registryDef, {
        providerId: options.providerId,
        origin: options.origin,
        platform: options.platform,
        timeoutMs: options.timeoutMs,
        prepareAndValidate: (raw, ctx) => {
            try {
                const prepared = definition.prepareArguments
                    ? definition.prepareArguments(raw, ctx)
                    : raw;
                definition.validateInput(prepared);
                const repaired = buildPrepareRepairInfo(raw, prepared);
                return repaired
                    ? { ok: true, input: prepared, repaired }
                    : { ok: true, input: prepared };
            } catch (error) {
                return {
                    ok: false,
                    error: error instanceof Error ? error : new Error(String(error)),
                };
            }
        },
        execute: async (input, context) => {
            throwIfAborted(context.signal);
            // ToolRegistry.execute parity: when invoked directly without going through
            // CapabilityRegistry.prepareAndValidate first, surface validateInput errors
            // as ChatToolResult.error rather than letting bad input crash inside execute.
            // Tests covering rejected paths (e.g. obsidian-operations-tools "rejects malformed
            // note inspection input instead of falling back to the active note") rely on
            // this exact error message.
            let validatedInput: Input;
            try {
                validatedInput = definition.validateInput(input);
            } catch (error) {
                context.host.log("Chat tool input validation failed", {
                    tool: definition.name,
                    errorType: getErrorType(error),
                });
                return {
                    ...createToolFailureResult(
                        definition.name,
                        summarizeInvalidToolInput(input),
                        sanitizeToolErrorMessage(error, "Skipped a read-only tool because its input was invalid."),
                    ),
                    executionState: "not_started",
                    recovery: { code: "input_validation_failed", allowedActions: ["correct_input"] },
                };
            }
            try {
                const message = definition.statusMessage(validatedInput);
                context.onToolRunning?.(definition.name, message);
            } catch {
                // statusMessage callbacks should not throw; ignore defensively.
            }
            const chatContext: ChatToolContext = {
                taskSourceReadGuard: context.taskSourceReadGuard,
                host: context.host,
                signal: context.signal,
                outerToolDeadlineAt: context.outerToolDeadlineAt,
                onBeforeVssSearch: context.onBeforeVssSearch,
                onToolRunning: context.onToolRunning,
                currentMemoryUsage: context.currentMemoryUsage,
                memoryActionRequest: context.memoryActionRequest,
                runSourceSelection: context.runSourceSelection,
                toolCallId: context.toolCallId,
                imageRequestLineage: context.imageRequestLineage,
                childInputLineage: context.childInputLineage,
                allowsConversationHistoryLineage: context.allowsConversationHistoryLineage,
                allowsMemoryQueryDependency: context.allowsMemoryQueryDependency,
                createImageRuntime: context.createImageRuntime,
                executeObsidianRuntime: context.executeObsidianRuntime,
                obsidianSdkHost: context.obsidianSdkHost,
                ghostMetadataDebug: context.ghostMetadataDebug,
            };
            try {
                const result = await definition.execute(validatedInput, chatContext);
                const trustedComposedFact = Boolean(result.actionStates?.length || result.resultFact);
                if (context.signal?.aborted && !trustedComposedFact) throwIfAborted(context.signal);
                const outputIdentity = result.vaultObservationContractVersion === 1
                    ? stableJson(result.content)
                    : undefined;
                const budgeted = enforceToolOutputBudget(registryDef, result);
                if (outputIdentity !== undefined && stableJson(budgeted.content) !== outputIdentity) {
                    throw new Error(`${definition.name} output changed after vault observation evidence was bound.`);
                }
                return budgeted;
            } catch (error) {
                if (isAbortError(error, context.signal)) {
                    throw context.signal?.aborted ? createAbortError() : error;
                }
                context.host.log("Chat tool execution failed", {
                    tool: definition.name,
                    errorType: getErrorType(error),
                });
                return {
                    ...createToolFailureResult(
                        definition.name,
                        "execution failed",
                        sideEffect
                            ? "The operation result is unknown. Verify the existing operation before submitting it again."
                            : "Read-only tool was unavailable.",
                        error instanceof ChatToolFailureError ? error.failureReason : 'adapter_error',
                    ),
                    ...(sideEffect
                        ? {
                            executionState: "acceptance_unknown" as const,
                            recovery: {
                                code: "operation_acceptance_unknown",
                                allowedActions: ["query_operation", "needs_user"],
                            },
                        }
                        : {}),
                };
            }
        },
    });
    if (definition.retrySafety) capability.retrySafety = definition.retrySafety;
    if (definition.canReuseSuccessfulResult !== undefined) {
        capability.canReuseSuccessfulResult = definition.canReuseSuccessfulResult;
    }
    if (definition.supportsPreview !== undefined) capability.supportsPreview = definition.supportsPreview;
    return capability;
}

/**
 * Factory bundle for the 9 core read-only capabilities, formerly produced
 * via `CoreToolProvider`. Direct entry point used by PaAgentRuntime in Phase B,
 * and the canonical replacement after `core-tool-provider.ts` is removed in Phase C.
 *
 * The `factories` argument erases each core factory's concrete Input/Output
 * generics at the bundle boundary. Each wrapped tool still validates raw
 * model input through its own `validateInput` implementation before execution.
 */
type BivariantInputMethod<Return> = {
    bivarianceHack(input: unknown): Return;
}["bivarianceHack"];
type BivariantExecuteMethod = {
    bivarianceHack(input: unknown, context: ChatToolContext): Promise<ChatToolResult<unknown>>;
}["bivarianceHack"];
type AnyChatToolDefinition = Omit<ChatToolDefinition<unknown, unknown>, "statusMessage" | "execute"> & {
    statusMessage: BivariantInputMethod<string>;
    execute: BivariantExecuteMethod;
};

export function createCoreToolCapabilities(
    factories: readonly AnyChatToolDefinition[],
    options: { providerId?: string; origin?: AgentCapability["origin"]; platform?: AgentCapability["platform"] } = {},
): AgentCapability[] {
    const providerId = options.providerId ?? "core-tools";
    return factories.map((definition) => createChatToolCapability(definition, {
        providerId,
        origin: options.origin ?? "core",
        platform: options.platform ?? "both",
    }));
}
