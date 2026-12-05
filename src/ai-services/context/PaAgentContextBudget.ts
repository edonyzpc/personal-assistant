export interface PaAgentContextBudgetSnapshot {
    promptChars: number;
    estimatedPromptTokens: number;
    toolObservationChars: number;
    maxPromptChars: number;
    maxObservationChars: number;
    observationUsageRatio: number;
    nearObservationLimit: boolean;
    providerUsage?: PaAgentProviderUsage;
    contextWindowTokens?: number;
    outputReserveTokens?: number;
    maxInputTokens?: number;
    contextWindowSource: "verified_metadata" | "explicit_configuration" | "default" | "unknown";
    outputReserveSource: "verified_metadata" | "explicit_configuration" | "unknown";
    estimateMethod: "cjk_text_and_serialized_schema" | "cjk_text_schema_image_reserve" | "chars_per_four";
    admissionBasis: "estimated_tokens" | "character_fallback";
    configurationOverflow: boolean;
}

export interface PaAgentModelBudgetFacts {
    contextWindowTokens?: number;
    outputReserveTokens?: number;
    contextWindowSource: "verified_metadata" | "explicit_configuration" | "default" | "unknown";
    outputReserveSource: "verified_metadata" | "explicit_configuration" | "unknown";
    /** Only a verified or explicitly configured output limit can be passed to AIUtils. */
    maxTokens?: number;
    /** Reliable provider maximum input for the resolved route and request mode. */
    maxInputTokens?: number;
    /** Automatic window retained when a manual value overrides it. */
    autoContextWindowTokens?: number;
    /** Chat uses a local soft threshold and never turns it into a hard admission error. */
    softTokenBudget?: boolean;
}

export interface PaAgentChatContextWindow {
    routeKey: string;
    contextWindowTokens: number;
    windowSource: "manual" | "verified" | "default";
    autoContextWindowTokens?: number;
    maxInputTokens?: number;
    maxOutputTokens?: number;
}

export interface PaAgentProviderUsage {
    promptTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
}

export interface PaAgentBudgetInput {
    input: string;
    currentProtocol?: string;
    availableSkills: string;
    toolDefinitions: string;
    toolObservations: string;
    actionHistoryChars?: number;
    maxPromptChars?: number;
    maxObservationChars?: number;
    /** Fully rendered request + bound schema estimate + local safety reserve. */
    localEnvelopeChars?: number;
    localEnvelopeEstimatedTokens?: number;
    localEnvelopeEstimateMethod?: "cjk_text_and_serialized_schema" | "cjk_text_schema_image_reserve";
    modelBudgetFacts?: PaAgentModelBudgetFacts;
}

const DEFAULT_MAX_PROMPT_CHARS = 120_000;
const DEFAULT_MAX_OBSERVATION_CHARS = 64_000;
const NEAR_OBSERVATION_LIMIT_RATIO = 0.7;
/** Existing 2,048-character request reserve converted at the ASCII 4:1 fallback ratio. */
const PROTOCOL_SAFETY_TOKENS = 512;

export function resolvePaAgentInputTokenLimit(facts: PaAgentModelBudgetFacts | undefined): number | undefined {
    if (!facts) return undefined;
    if (facts.softTokenBudget === true) {
        const softInputTokens = nonNegativeSafeInteger(facts.maxInputTokens);
        if (softInputTokens !== undefined) return softInputTokens;
        const softWindow = positiveSafeInteger(facts.contextWindowTokens);
        const softReserve = positiveSafeInteger(facts.outputReserveTokens);
        if (softWindow === undefined || softReserve === undefined) return undefined;
        return Math.max(0, softWindow - softReserve - PROTOCOL_SAFETY_TOKENS);
    }
    if (facts.contextWindowSource === "unknown" || facts.contextWindowSource === "default"
        || facts.outputReserveSource === "unknown") return undefined;
    const window = facts.contextWindowTokens;
    const reserve = facts.outputReserveTokens;
    const safeWindow = positiveSafeInteger(window);
    const safeReserve = positiveSafeInteger(reserve);
    if (safeWindow === undefined || safeReserve === undefined) return undefined;
    return Math.max(0, safeWindow - safeReserve - PROTOCOL_SAFETY_TOKENS);
}

export function resolvePaAgentPromptCharCeiling(facts: PaAgentModelBudgetFacts | undefined, fallback: number): number {
    const inputTokens = resolvePaAgentInputTokenLimit(facts);
    return inputTokens === undefined ? fallback : Math.min(Number.MAX_SAFE_INTEGER, inputTokens * 4);
}

export function createPaAgentChatModelBudgetFacts(
    contextWindow: PaAgentChatContextWindow,
    requestFacts: PaAgentModelBudgetFacts = { contextWindowSource: "unknown", outputReserveSource: "unknown" },
): PaAgentModelBudgetFacts {
    const window = positiveSafeInteger(contextWindow.contextWindowTokens);
    if (window === undefined) throw new Error("Chat context window is invalid");
    const explicitOutput = positiveSafeInteger(requestFacts.maxTokens);
    const routeReserve = positiveSafeInteger(requestFacts.outputReserveTokens);
    const routeAutoWindow = positiveSafeInteger(contextWindow.autoContextWindowTokens)
        ?? (contextWindow.windowSource === "verified" ? positiveSafeInteger(contextWindow.contextWindowTokens) : undefined)
        ?? (requestFacts.contextWindowSource === "verified_metadata"
            ? positiveSafeInteger(requestFacts.contextWindowTokens) : undefined);
    const verifiedMaxOutput = positiveSafeInteger(contextWindow.maxOutputTokens);
    const scaledReserve = (reserveTokens: number, baselineWindow: number): number => window >= baselineWindow
        ? reserveTokens
        : Math.ceil(window * reserveTokens / baselineWindow);
    let reserve: number;
    let outputReserveSource: PaAgentModelBudgetFacts["outputReserveSource"];
    if (explicitOutput !== undefined) {
        reserve = explicitOutput;
        outputReserveSource = "explicit_configuration";
    } else if (routeAutoWindow !== undefined && routeReserve !== undefined && routeReserve < routeAutoWindow
        && requestFacts.outputReserveSource === "verified_metadata") {
        reserve = scaledReserve(routeReserve, routeAutoWindow);
        outputReserveSource = "verified_metadata";
    } else if (routeAutoWindow !== undefined && verifiedMaxOutput !== undefined
        && verifiedMaxOutput < routeAutoWindow) {
        reserve = scaledReserve(verifiedMaxOutput, routeAutoWindow);
        outputReserveSource = "verified_metadata";
    } else {
        const proportionalReserve = Math.ceil(window / 10);
        reserve = verifiedMaxOutput === undefined
            ? proportionalReserve
            : Math.min(proportionalReserve, verifiedMaxOutput);
        outputReserveSource = verifiedMaxOutput === undefined ? "unknown" : "verified_metadata";
    }
    const maxInput = nonNegativeSafeInteger(contextWindow.maxInputTokens) ?? Number.POSITIVE_INFINITY;
    const inputCeiling = Math.max(0, Math.min(window - reserve, maxInput) - PROTOCOL_SAFETY_TOKENS);
    return {
        contextWindowTokens: window,
        outputReserveTokens: reserve,
        contextWindowSource: contextWindow.windowSource === "manual"
            ? "explicit_configuration" : contextWindow.windowSource === "verified"
                ? "verified_metadata" : "default",
        outputReserveSource,
        ...(requestFacts.maxTokens !== undefined ? { maxTokens: requestFacts.maxTokens } : {}),
        maxInputTokens: inputCeiling,
        ...(routeAutoWindow !== undefined ? { autoContextWindowTokens: routeAutoWindow } : {}),
        softTokenBudget: true,
    };
}

export class PaAgentContextBudget {
    private providerUsage: PaAgentProviderUsage | undefined;

    snapshot(input: PaAgentBudgetInput): PaAgentContextBudgetSnapshot {
        const promptChars = input.localEnvelopeChars ?? (input.input.length
            + (input.currentProtocol?.length ?? 0)
            + input.availableSkills.length
            + input.toolDefinitions.length
            + input.toolObservations.length);
        const facts = input.modelBudgetFacts;
        const window = facts?.contextWindowTokens;
        const reserve = facts?.outputReserveTokens;
        const maxInputTokens = resolvePaAgentInputTokenLimit(facts);
        const configurationOverflow = facts?.softTokenBudget !== true
            && maxInputTokens !== undefined && maxInputTokens <= 0;
        const tokenEstimateAvailable = input.localEnvelopeEstimatedTokens !== undefined
            && input.localEnvelopeEstimateMethod !== undefined;
        const admissionBasis = maxInputTokens !== undefined && tokenEstimateAvailable
            ? "estimated_tokens" as const : "character_fallback" as const;
        const maxPromptChars = admissionBasis === "estimated_tokens"
            ? resolvePaAgentPromptCharCeiling(facts, DEFAULT_MAX_PROMPT_CHARS)
            : input.maxPromptChars ?? DEFAULT_MAX_PROMPT_CHARS;
        const maxObservationChars = input.maxObservationChars ?? DEFAULT_MAX_OBSERVATION_CHARS;
        const toolObservationChars = input.actionHistoryChars ?? (input.toolObservations === "None" ? 0 : input.toolObservations.length);
        const observationUsageRatio = maxObservationChars > 0
            ? toolObservationChars / maxObservationChars
            : 0;
        return {
            promptChars,
            estimatedPromptTokens: input.localEnvelopeEstimatedTokens ?? estimateTokensFromChars(promptChars),
            toolObservationChars,
            maxPromptChars,
            maxObservationChars,
            observationUsageRatio,
            nearObservationLimit: observationUsageRatio >= NEAR_OBSERVATION_LIMIT_RATIO,
            ...(this.providerUsage ? { providerUsage: { ...this.providerUsage } } : {}),
            ...(Number.isSafeInteger(window) && window! > 0 ? { contextWindowTokens: window } : {}),
            ...(Number.isSafeInteger(reserve) && reserve! > 0 ? { outputReserveTokens: reserve } : {}),
            ...(maxInputTokens !== undefined ? { maxInputTokens } : {}),
            contextWindowSource: facts?.contextWindowSource ?? "unknown",
            outputReserveSource: facts?.outputReserveSource ?? "unknown",
            estimateMethod: input.localEnvelopeEstimateMethod ?? "chars_per_four",
            admissionBasis,
            configurationOverflow,
        };
    }

    recordProviderUsage(usage: PaAgentProviderUsage | undefined): void {
        if (!usage) return;
        this.providerUsage = { ...usage };
    }
}

export function estimateTokensFromChars(chars: number): number {
    return Math.ceil(Math.max(0, chars) / 4);
}

function positiveSafeInteger(value: number | undefined): number | undefined {
    return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function nonNegativeSafeInteger(value: number | undefined): number | undefined {
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}
