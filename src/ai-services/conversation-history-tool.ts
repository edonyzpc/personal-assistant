import { throwIfAborted } from "./chat-utils";
import type { ChatToolContext, ChatToolDefinition, ChatToolResult } from "./chat-tool-types";
import { completeInputLineage, type InputDependency, type InputLineage } from "./input-lineage";

export const CONVERSATION_HISTORY_SEARCH_TOOL_NAME = "search_conversations" as const;

export interface ConversationHistorySearchInput {
    mode?: "topic" | "recent";
    query?: string;
    conversationId?: string;
    since?: string;
    until?: string;
    limit?: number;
    includeNeighbors?: boolean;
}

export interface ConversationHistorySearchMessage {
    messageId: string;
    role: "user" | "assistant" | "unclassified";
    contentHash: string;
    turnIndex: number;
    observedAt: string;
    /** Older turns can be dated only to their conversation's update. */
    dateBasis?: "conversation_update";
    hostKind: string;
    snippet: string;
    relation: "match" | "neighbor";
    /** Compact host-verified source references behind a retained answer. */
    sourceRefs?: string[];
    /** Host-verified original ancestry; host-only, never model-visible. */
    sourceDependencies?: InputDependency[];
}

export interface ConversationHistorySearchMatch {
    conversationId: string;
    title?: string;
    updatedAt: string;
    sourceScope: "notes" | "web" | "combined";
    turnIndex: number;
    message: ConversationHistorySearchMessage;
    neighbors: ConversationHistorySearchMessage[];
}

export interface ConversationHistorySearchOutput {
    kind: "conversation-search";
    mode: "topic" | "recent";
    query?: string;
    matches: ConversationHistorySearchMatch[];
    coverage: { state: "complete" | "partial"; explanation?: string };
}

export type ConversationHistorySearchResult =
    | ConversationHistorySearchOutput
    | { kind: "conversation-search"; available: false; reason: "history_unavailable" | "private_sources_excluded" };

export interface ConversationHistorySearchRequest extends ConversationHistorySearchInput {
    allowsLineage(lineage: InputLineage): Promise<boolean>;
    currentConversationId?: string;
    sourceScope: "notes" | "web" | "combined";
    signal?: AbortSignal;
}

export interface ConversationSourceProof {
    isCurrent(): boolean;
    includes(message: Extract<InputDependency, {kind: "conversation"}>): boolean;
}

export interface ConversationHistorySearchPort {
    search(input: ConversationHistorySearchRequest): Promise<ConversationHistorySearchResult>;
    /** Body-free, run-local proof for retained text, including rehydrated Chat turns. */
    captureSources?(conversationId: string): Promise<ConversationSourceProof | undefined>;
}

const QUERY_MAX_CHARS = 160;
const DEFAULT_LIMIT = 5;
const MAX_LIMIT = 20;

export function createConversationHistorySearchTool(): ChatToolDefinition<
    ConversationHistorySearchInput,
    ConversationHistorySearchResult
> {
    return {
        name: CONVERSATION_HISTORY_SEARCH_TOOL_NAME,
        description: "Search retained same-vault Chat conversations on demand. Results include short snippets, roles, exact message identities, and nearby messages.",
        plannerGuidance: [
            "Use when earlier work can explain a current decision, continuation, or a recurring project observation. You may check a concrete shared project clue without waiting for the user to ask you to remember.",
            "Use a topic, date range or conversation clue to search. Use recent mode when the user only asks to continue.",
            "If matches are ambiguous, inspect the returned neighbors and ask only when the work cannot be uniquely identified.",
            "No result is not permission to infer private history. State what could not be confirmed.",
        ],
        inputSchema: {
            type: "object",
            properties: {
                mode: { type: "string", enum: ["topic", "recent"] },
                query: { type: "string", maxLength: QUERY_MAX_CHARS, description: "Topic or phrase query for topic mode." },
                conversationId: { type: "string", maxLength: 256, description: "Exact conversation ID from a prior result." },
                since: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}(?:T.*)?$" },
                until: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}(?:T.*)?$" },
                limit: { type: "integer", minimum: 1, maximum: MAX_LIMIT },
                includeNeighbors: { type: "boolean" },
            },
            additionalProperties: false,
        },
        permission: "read-only",
        cost: "free",
        outputBudgetChars: 6000,
        requiresConfirmation: false,
        failureBehavior: "recoverable",
        statusMessageText: "Searching Chat history",
        sourceBoundary: "memory",
        statusMessage: input => `Searching Chat history${input.query ? `: ${input.query}` : ""}`,
        validateInput: validateConversationHistorySearchInput,
        execute: async (input, context) => executeConversationHistorySearch(input, context),
    };
}

function validateConversationHistorySearchInput(input: unknown): ConversationHistorySearchInput {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
        throw new Error("search_conversations input must be an object.");
    }
    const record = input as Record<string, unknown>;
    const unknown = Object.keys(record).filter(key => !["mode", "query", "conversationId", "since", "until", "limit", "includeNeighbors"].includes(key));
    if (unknown.length > 0) throw new Error(`search_conversations input has unknown field ${unknown[0]}.`);
    const mode = record.mode ?? (record.query || record.since || record.until || record.conversationId ? "topic" : "recent");
    if (mode !== "topic" && mode !== "recent") throw new Error("search_conversations mode must be topic or recent.");
    if (mode === "topic" && !record.query && !record.conversationId && !record.since && !record.until) {
        throw new Error("search_conversations topic mode requires query.");
    }
    if (record.query !== undefined && (typeof record.query !== "string" || !record.query.trim() || record.query.length > QUERY_MAX_CHARS)) {
        throw new Error("search_conversations query is invalid.");
    }
    if (record.conversationId !== undefined && (typeof record.conversationId !== "string" || !record.conversationId.trim() || record.conversationId.length > 256)) {
        throw new Error("search_conversations conversationId is invalid.");
    }
    for (const field of ["since", "until"] as const) {
        if (record[field] !== undefined && (typeof record[field] !== "string" || !/^\d{4}-\d{2}-\d{2}(?:T.*)?$/.test(record[field]))) {
            throw new Error(`search_conversations ${field} is invalid.`);
        }
    }
    const limit = record.limit === undefined ? DEFAULT_LIMIT : record.limit as number;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
        throw new Error("search_conversations limit is invalid.");
    }
    if (record.includeNeighbors !== undefined && typeof record.includeNeighbors !== "boolean") {
        throw new Error("search_conversations includeNeighbors must be boolean.");
    }
    return {
        mode,
        ...(typeof record.query === "string" && record.query.trim() ? { query: record.query.trim() } : {}),
        ...(typeof record.conversationId === "string" && record.conversationId.trim() ? { conversationId: record.conversationId.trim() } : {}),
        ...(typeof record.since === "string" ? { since: record.since } : {}),
        ...(typeof record.until === "string" ? { until: record.until } : {}),
        limit,
        ...(record.includeNeighbors === undefined ? {} : { includeNeighbors: record.includeNeighbors }),
    };
}

async function executeConversationHistorySearch(
    input: ConversationHistorySearchInput,
    context: ChatToolContext,
): Promise<ChatToolResult<ConversationHistorySearchResult>> {
    throwIfAborted(context.signal);
    const port = context.host.conversationHistory;
    const sourceScope = context.runSourceSelection?.scope ?? "combined";
    if (!port) {
        return unavailable("history_unavailable", input);
    }
    if (sourceScope === "web") {
        return unavailable("private_sources_excluded", input);
    }
    const result = await port.search({
        ...input,
        sourceScope,
        allowsLineage: context.allowsConversationHistoryLineage ?? (async () => false),
        ...(context.memoryActionRequest?.conversationId ? { currentConversationId: context.memoryActionRequest.conversationId } : {}),
        ...(context.signal ? { signal: context.signal } : {}),
    });
    throwIfAborted(context.signal);
    if (isUnavailableConversationSearchResult(result)) {
        return unavailable(result.reason, input);
    }
    const dependencies = conversationDependencies(result.matches);
    return {
        ok: true,
        tool: CONVERSATION_HISTORY_SEARCH_TOOL_NAME,
        inputSummary: input.query ?? input.conversationId ?? input.mode ?? "topic",
        content: projectConversationSearchContent(result),
        sources: [],
        sourceRecords: result.matches.map(match => ({
            kind: "context-used" as const,
            dedupKey: `conversation:${match.conversationId}:${match.message.turnIndex}:${match.message.messageId}`,
            capabilityName: CONVERSATION_HISTORY_SEARCH_TOOL_NAME,
            sourceBoundary: "read-only-tool" as const,
            title: match.title,
            snippet: match.message.snippet,
            citationEligible: false,
            statusOnly: true,
            redacted: true,
            metadata: {
                conversationId: match.conversationId,
                messageId: match.message.messageId,
                role: match.message.role,
                contentHash: match.message.contentHash,
                turnIndex: match.message.turnIndex,
                sourceDependency: true,
            },
        })),
        inputLineage: completeInputLineage(dependencies),
    };
}

function projectConversationSearchContent(result: ConversationHistorySearchOutput): ConversationHistorySearchOutput {
    const projectMessage = (message: ConversationHistorySearchMessage): ConversationHistorySearchMessage => {
        const visible = { ...message };
        delete visible.sourceDependencies;
        return visible;
    };
    return {
        ...result,
        matches: result.matches.map(match => ({
            ...match,
            message: projectMessage(match.message),
            neighbors: match.neighbors.map(projectMessage),
        })),
    };
}

function isUnavailableConversationSearchResult(
    result: ConversationHistorySearchResult,
): result is Extract<ConversationHistorySearchResult, { available: false }> {
    return !("matches" in result);
}

function unavailable(
    reason: "history_unavailable" | "private_sources_excluded",
    input: ConversationHistorySearchInput,
): ChatToolResult<ConversationHistorySearchResult> {
    return {
        ok: true,
        tool: CONVERSATION_HISTORY_SEARCH_TOOL_NAME,
        inputSummary: input.query ?? input.conversationId ?? input.mode ?? "topic",
        content: { kind: "conversation-search", available: false, reason },
        sources: [],
        sourceRecords: [],
    };
}

function conversationDependencies(matches: readonly ConversationHistorySearchMatch[]): InputDependency[] {
    const dependencies = new Map<string, InputDependency>();
    for (const match of matches) {
        for (const message of [match.message, ...match.neighbors]) {
            const dependency: InputDependency = {
                kind: "conversation",
                conversationId: match.conversationId,
                messageId: message.messageId,
                contentHash: message.contentHash,
                role: message.role,
            };
            dependencies.set(JSON.stringify(dependency), dependency);
            for (const source of message.sourceDependencies ?? []) dependencies.set(JSON.stringify(source), source);
        }
    }
    return [...dependencies.values()];
}
