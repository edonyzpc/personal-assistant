/**
 * Type definitions, type guards, and v1A tool-name policy constants for chat tools.
 *
 * Moved here from the original chat-tools.ts monolith as part of Phase 3.1
 * (docs/archive/sdd-chat-tools-split.md). Leaf module — depends only on `./chat-types`
 * and the AI services host interface.
 *
 * NOTE: `*Like` (EditorLike/VaultFileLike/MarkdownFileLike/MarkdownViewLike/
 * VaultLike/MetadataCacheLike/FileCacheLike) intentionally live in
 * `./chat-tool-execution-helpers` (Module E) — not here — to avoid promoting
 * vault-adapter shapes to the public type surface.
 */

import type { AiServiceHost } from "./AiServiceHost";
import type { InputLineage } from "./input-lineage";
import type { AgentDebugRunRecorder } from "./agent-debug-port";
import type { PaAgentRunUsageLedger } from "./agent-usage-ledger";
import type {
    ChatToolName,
    ChatToolResult,
} from "./chat-types";

export type { ChatToolName, ChatToolResult, MemorySearchResult } from "./chat-types";

export interface ChatToolContext {
    host: AiServiceHost;
    taskSourceReadGuard?: import('./task-source-read-guard').TaskSourceReadGuard;
    signal?: AbortSignal;
    /** Host-only absolute boundary registered by the outer Tool dispatcher. */
    outerToolDeadlineAt?: number;
    onBeforeVssSearch?: () => void;
    onToolRunning?: (tool: string, message: string) => void;
    currentMemoryUsage?: () => import("./memory-management-types").MemoryManagementCurrentUsageInput | undefined;
    /** Host-only authority for the one live PA Agent request issuing a Memory action. */
    memoryActionRequest?: import("./memory-action-types").MemoryActionHostBinding;
    /** Actual physical Chat projection lineage for the executing answer turn. */
    imageRequestLineage?: InputLineage;
    /** Host-prepared lineage for a dynamically admitted child call. */
    childInputLineage?: InputLineage;
    allowsConversationHistoryLineage?: (lineage: InputLineage) => Promise<boolean>;
    allowsMemoryQueryDependency?: import("./memory-management-types").MemoryQueryDependencyAdmission;
    /** Existing Debug/usage ownership for a host-side image preparation model call. */
    createImageRuntime?: CreateImageHostRuntime;
    /** Per-call Host binding for composed QuickJS execution. */
    executeObsidianRuntime?: import("./independent-computation/obsidian-code-capability").ExecuteObsidianCodeRuntime;
    /** Host-owned source scope selected for the current Chat request. */
    runSourceSelection?: import("./chat-source-scope").RunSourceSelection;
    /** Exact provider tool-call identity for Host-side staging. */
    toolCallId?: string;
    obsidianSdkHost?: import("./independent-computation/obsidian-resource-sdk").ObsidianSdkHost;
    /** Current tool's observation ownership for automatic Ghost metadata generation. */
    ghostMetadataDebug?: import("./ghost-metadata").GhostMetadataDebugScope;
}

export type ChatToolPermission = "read-only" | "network-read" | "local-filesystem-write" | "memory-management" | "insight-management" | "image-generation" | "ghost-publishing";
export type ChatToolCost = "free" | "ai-calls" | "network-calls";
export type ChatToolFailureBehavior = "recoverable";
export type ChatToolSourceBoundary = "memory" | "current-note" | "read-only-tool" | "vault" | "web" | "skill-context";

export const OBSIDIAN_OPERATIONS_V1A_MAX_OUTPUT_BUDGET_CHARS = 6000;
/** Complete note-list tools do not apply a tool-local result cap; the model
 * context admission layer owns the later physical prompt boundary. */
export const COMPLETE_NOTE_LIST_TOOL_OUTPUT_BUDGET_CHARS = Number.MAX_SAFE_INTEGER;

export const COMPLETE_NOTE_LIST_TOOL_NAMES = [
    "query_notes",
    "search_vault_metadata",
    "search_vault_snippets",
] as const satisfies readonly ChatToolName[];

export type CompleteNoteListToolName = typeof COMPLETE_NOTE_LIST_TOOL_NAMES[number];

export function isCompleteNoteListToolName(name: string): name is CompleteNoteListToolName {
    return (COMPLETE_NOTE_LIST_TOOL_NAMES as readonly string[]).includes(name);
}

export const OBSIDIAN_OPERATIONS_V1A_TOOL_NAMES = [
    "inspect_obsidian_note",
    "read_canvas_summary",
    "search_vault_snippets",
    "list_vault_tags",
] as const satisfies readonly ChatToolName[];

export type ObsidianOperationsV1AToolName = typeof OBSIDIAN_OPERATIONS_V1A_TOOL_NAMES[number];

export function isObsidianOperationsV1AToolName(name: string): name is ObsidianOperationsV1AToolName {
    return (OBSIDIAN_OPERATIONS_V1A_TOOL_NAMES as readonly string[]).includes(name);
}

export interface ChatToolInputSchemaProperty {
    type?: "string" | "number" | "integer" | "boolean" | "object" | "array" | "null";
    description?: string;
    enum?: string[];
    pattern?: string;
    minimum?: number;
    maximum?: number;
    minLength?: number;
    maxLength?: number;
    properties?: Record<string, ChatToolInputSchemaProperty>;
    required?: string[];
    additionalProperties?: boolean | ChatToolInputSchemaProperty;
    items?: ChatToolInputSchemaProperty;
    anyOf?: ChatToolInputSchemaProperty[];
    oneOf?: ChatToolInputSchemaProperty[];
}

export interface ChatToolInputSchema {
    type: "object";
    properties: Record<string, ChatToolInputSchemaProperty>;
    required?: string[];
    additionalProperties: boolean;
}

export interface ChatToolRegistryDefinition {
    name: ChatToolName;
    sdkOnly?: boolean;
    binaryResult?: boolean;
    description: string;
    inputSchema: ChatToolInputSchema;
    plannerGuidance: string[];
    permission: ChatToolPermission;
    cost: ChatToolCost;
    outputBudgetChars: number;
    requiresConfirmation: boolean;
    failureBehavior: ChatToolFailureBehavior;
    statusMessage: string;
    sourceBoundary: ChatToolSourceBoundary;
}

export interface ChatToolProviderSchema {
    type: "function";
    function: {
        name: string;
        description: string;
        parameters: ChatToolInputSchema;
    };
}

export type ChatToolProviderSchemaExportResult =
    | { ok: true; schemas: ChatToolProviderSchema[] }
    | { ok: false; schemas: []; error: string };

export interface PrepareToolArgumentsContext {
    userInput: string;
}

export interface ChatToolDefinition<Input, Output> {
    name: ChatToolName;
    sdkOnly?: boolean;
    binaryResult?: boolean;
    description: string;
    inputSchema: ChatToolInputSchema;
    plannerGuidance: string[];
    permission: ChatToolPermission;
    cost: ChatToolCost;
    outputBudgetChars: number;
    requiresConfirmation: boolean;
    failureBehavior: ChatToolFailureBehavior;
    retrySafety?: "read_only" | "side_effect";
    canReuseSuccessfulResult?: boolean;
    supportsPreview?: boolean;
    statusMessageText: string;
    sourceBoundary: ChatToolSourceBoundary;
    statusMessage(input: Input): string;
    /**
     * Optional pre-validation transform for raw tool-call arguments from the model.
     * - Maps known aliases to canonical schema keys (e.g., `q` → `query`).
     * - MUST NOT throw on unrepairable input; return raw so validateInput throws with a model-actionable error.
     * - May read ctx.userInput when a tool has a documented host-context shim.
     */
    prepareArguments?: (raw: unknown, ctx: PrepareToolArgumentsContext) => unknown;
    validateInput(input: unknown): Input;
    execute(this: void, input: Input, context: ChatToolContext): Promise<ChatToolResult<Output>>;
}

/** Only semantic choices are model-visible. Identity and source/cost admission belong to the host. */
export interface CreateImageToolInput {
    prompt: string;
    operation: "generate" | "reference" | "edit";
    count: number;
    /** Agent semantic plan total; Host freezes it and enforces actual configured limits. */
    totalCount?: number;
    /** One-based selector only for clearly separate image requests in the same user message. */
    subrequestIndex?: number;
    /** Stable opaque refs from this request's authorized images or conversation versions. */
    referenceImageRefs: string[];
    parentVersionId?: string;
    /** Agent-located note; the host reads and binds its actual content. */
    sourceNotePath?: string;
}

export interface GhostPostToolInput {
    intent: "prepare";
    /** Omit both locators to use the note captured by the Chat host at submission. */
    path?: string;
    name?: string;
}

export interface GhostPostToolReceipt {
    status: "prepared" | "needs_attention" | "outcome_unknown";
    operationId?: string;
    executionState: "not_started" | "succeeded" | "failed" | "acceptance_unknown";
    failureReason?: import("./ghost-tool-receipt").GhostMetadataFailureReason;
    facts?: import("../ghost-publishing/state-schema").GhostOperationFacts;
}

/** Granted only by the Chat host for one explicit publishing request. */
export interface GhostHostBinding {
    conversationId: string;
    stableMessageId: string;
    /** The domain adapter rechecks these boundaries at each physical read/upload/write. */
    submit(input: GhostPostToolInput, guard: import("./task-source-read-guard").TaskSourceReadGuard,
        sourceValidity: () => boolean, signal?: AbortSignal,
        debug?: import("./ghost-metadata").GhostMetadataDebugScope): Promise<GhostPostToolReceipt>;
}

export interface CreateImageHostRuntime {
    recorder?: AgentDebugRunRecorder;
    usageLedger?: PaAgentRunUsageLedger;
    parentId: string;
    turnId?: string;
}

export interface CreateImageHostBinding {
    conversationId: string;
    stableMessageId: string;
    operationId: string;
    resolveImageNoteSource?(input: CreateImageToolInput,
        guard: import('./task-source-read-guard').TaskSourceReadGuard | undefined,
        signal?: AbortSignal): Promise<import('../chat/composer-draft').ComposerImageTextSource | undefined>;
    /** Revalidates refs, user cost budget and the durable operation before paid dispatch. */
    submit(input: CreateImageToolInput, isSourceCurrent?: () => boolean,
        requestLineage?: InputLineage, imageSourceCurrent?: () => boolean,
        runtime?: CreateImageHostRuntime, source?: {
            guard?: import('./task-source-read-guard').TaskSourceReadGuard;
            signal?: AbortSignal;
            textSource?: import('../chat/composer-draft').ComposerImageTextSource;
        }): Promise<{ taskId: string }>;
    /** Host-selected actual lineage for this image request; never model-writable. */
    resolveRequestLineage?(input: CreateImageToolInput, agentRequestLineage: InputLineage | undefined): InputLineage | undefined;
}

export type { PrepareCapabilityArgumentsRepair as PrepareAndValidateRepair, PrepareCapabilityArgumentsResult as PrepareAndValidateResult } from './capability-types';

export interface SearchMemoryInput {
    query: string;
    /** Omitted lets the auxiliary rewriter decide; `none` is an explicit main-Agent choice. */
    temporal?: import("./query-rewriter").QueryTemporalIntent;
}

export type CurrentNoteContextMode = "selection-or-nearby" | "outline" | "metadata" | "full";

export interface CurrentNoteContextInput {
    mode: CurrentNoteContextMode;
}

export interface CurrentNoteContextOutput {
    path: string;
    title: string;
    mode: CurrentNoteContextMode;
    selection?: string;
    nearbyText?: string;
    fullText?: string;
    fullTextTruncated?: boolean;
    headings?: string[];
    outlineTruncated?: boolean;
    scannedLineLimit?: number;
    totalLines?: number;
    maxHeadings?: number;
}

export interface SearchVaultMetadataInput {
    query: string;
    limit?: number;
}

export interface VaultMetadataMatch {
    path: string;
    title: string;
    mtime?: number;
    ctime?: number;
}

export interface SearchVaultMetadataCoverage {
    state: "complete" | "partial";
    scannedPermittedNotes: number;
    evaluatedCandidates: number;
}

export interface SearchVaultMetadataOutput {
    query: string;
    matches: VaultMetadataMatch[];
    matchCount: number;
    matchCountKind: "exact" | "lower-bound";
    coverage: SearchVaultMetadataCoverage;
}

export interface ListRecentNotesInput {
    limit: number;
    order: "modified" | "created";
}

export interface RecentNoteItem {
    path: string;
    title: string;
    mtime?: number;
    ctime?: number;
    size?: number;
}

export interface ListRecentNotesOutput {
    order: "modified" | "created";
    notes: RecentNoteItem[];
}

export interface ReadNoteOutlineInput {
    path: string;
    maxHeadings: number;
}

export type ReadNotePart = "body" | "properties";

export interface ReadNoteInput {
    path: string;
    part?: ReadNotePart;
    startLine?: number;
    endLine?: number;
    maxChars: number;
    cursor?: string;
}

export interface InspectObsidianNoteInput {
    path?: string;
}

export interface ReadCanvasSummaryInput {
    path: string;
}

export interface SearchVaultSnippetsInput {
    query: string;
    limit?: number;
    scope?: string;
    part?: SearchVaultSnippetPart;
    caseSensitive?: boolean;
    mode?: SearchVaultSnippetsMode;
}

/**
 * Opt-in quotation mode. Absence keeps the legacy lightweight first-match
 * locations; "quotes" additionally attaches full original raw sentences.
 */
export type SearchVaultSnippetsMode = "quotes";

export interface ListVaultTagsInput {
    limit: number;
}

export interface NoteOutlineHeading {
    level: number;
    text: string;
}

export interface ReadNoteOutlineOutput {
    path: string;
    title: string;
    headings: NoteOutlineHeading[];
    outlineTruncated: boolean;
    totalHeadings: number;
    maxHeadings: number;
}

export interface ReadNoteRange {
    startLine: number;
    endLine: number;
    /** Code-unit offsets within the selected body or raw-properties part. */
    startOffset: number;
    endOffset: number;
    partialLine: boolean;
}

export interface ReadNoteOutput {
    path: string;
    part: ReadNotePart;
    contentKind: "markdown-body" | "raw-frontmatter";
    text: string;
    sourceVersion: string;
    range: ReadNoteRange;
    truncated: boolean;
    complete: boolean;
    endOfPart: boolean;
    nextCursor?: string;
}

export type QueryNotesSortField = "path" | "ctime" | "mtime";
export type QueryNotesSortDirection = "asc" | "desc";

export interface QueryNotesSort {
    field: QueryNotesSortField;
    direction: QueryNotesSortDirection;
}

export type QueryNotesPropertyOperator = "exists" | "equals" | "contains";
export type QueryNotesPropertyValue = string | number | boolean | null;

export interface QueryNotesPropertyCondition {
    key: string;
    operator: QueryNotesPropertyOperator;
    value?: QueryNotesPropertyValue;
}

export interface QueryNotesDateFilter {
    field: "ctime" | "mtime" | "property";
    property?: string;
    kind: "timestamp" | "calendar-date";
    from: string;
    to: string;
}

export interface QueryNotesInput {
    path?: string;
    folder?: string;
    tags?: string[];
    properties?: QueryNotesPropertyCondition[];
    date?: QueryNotesDateFilter;
    sort: QueryNotesSort;
    limit?: number;
}

export interface QueryNotesMatch {
    path: string;
    title: string;
    ctime?: number;
    mtime?: number;
}

export interface QueryNotesCoverage {
    state: "complete" | "partial";
    scannedPermittedNotes: number;
    evaluatedCandidates: number;
    candidateCapExceeded?: boolean;
    projectionBudgetExceeded?: boolean;
    cacheUnknown?: boolean;
}

export interface QueryNotesOutput {
    query: Omit<QueryNotesInput, "limit" | "cursor">;
    matches: QueryNotesMatch[];
    matchCount: number;
    matchCountKind: "exact" | "lower-bound";
    sort: QueryNotesSort;
    coverage: QueryNotesCoverage;
    partialResultGuidance?: string;
}

export interface InspectObsidianNoteOutput {
    kind: "note-structure";
    path: string;
    title?: string;
    properties?: Record<string, unknown>;
    tags?: string[];
    headings?: unknown[];
    tasks?: unknown[];
    callouts?: unknown[];
    wikilinks?: string[];
    embeds?: string[];
    wikilinkTargets?: ObsidianLinkTarget[];
    embedTargets?: ObsidianLinkTarget[];
    outgoingLinks?: string[];
    backlinks?: string[];
    unresolvedLinks?: string[];
    links?: Record<string, unknown>;
    coverage?: InspectNoteCoverage;
    unavailableSources?: string[];
    skippedSources?: string[];
    truncated?: boolean;
    omittedCount?: number;
}

export interface InspectNoteCoverage {
    state: "complete" | "partial";
    cacheState: "known" | "unknown";
    bodyRead: boolean;
    bodyRequired: boolean;
    evaluatedBacklinkSources: number;
    cacheCoverage?: "existing-items-only";
    backlinkScanCapExceeded?: boolean;
    outputTruncated?: boolean;
}

export interface ObsidianLinkTarget {
    raw: string;
    path?: string;
    subpath?: string;
    alias?: string;
    embedded?: boolean;
}

export interface CanvasDanglingEdge {
    id?: string;
    fromNode?: string;
    toNode?: string;
}

export interface CanvasGroupSummary {
    id: string;
    label?: string;
    color?: string;
}

export interface CanvasTextSnippet {
    id: string;
    type: string;
    text: string;
}

export interface ReadCanvasSummaryOutput {
    kind: "canvas-structure";
    path: string;
    nodeCount: number;
    edgeCount: number;
    duplicateIds?: string[];
    danglingEdges?: CanvasDanglingEdge[];
    isolatedNodes?: string[];
    groups?: CanvasGroupSummary[];
    snippets?: CanvasTextSnippet[];
    unavailableSources?: string[];
    skippedSources?: string[];
    truncated?: boolean;
    omittedCount?: number;
}

export interface VaultSnippetMatch {
    path: string;
    title: string;
    line: number;
    part: SearchVaultSnippetPart;
    sourceVersion: string;
    range: VaultSnippetRange;
    /** Present only in explicit quote mode. */
    quotes?: VaultSnippetQuote[];
}

/** One verbatim original sentence (or merged sentence span) containing a literal match. */
export interface VaultSnippetQuote {
    text: string;
    part: Exclude<SearchVaultSnippetPart, "all">;
    range: VaultSnippetRange;
}

export interface VaultSnippetSearchOutput {
    kind: "vault-snippets";
    query: string;
    scope?: string;
    part: SearchVaultSnippetPart;
    caseSensitive: boolean;
    /** Echoed only when the explicit quote mode was requested. */
    mode?: SearchVaultSnippetsMode;
    matches: VaultSnippetMatch[];
    matchCount: number;
    matchCountKind: "exact" | "lower-bound";
    /** Number of quoted passages attached across the returned notes; quote mode only. */
    quoteCount?: number;
    /** Quote materialization coverage among the returned notes; quote mode only. */
    quoteCoverage?: VaultSnippetQuoteCoverage;
    coverage: VaultSnippetCoverage;
    partialResultGuidance?: string;
    scannedFiles?: number;
    scannedBytes?: number;
    consideredFiles?: number;
    skippedFiles?: number;
    missingScope?: boolean;
    unsupportedScope?: boolean;
    unavailableSources?: string[];
    skippedSources?: string[];
    truncated?: boolean;
    omittedCount?: number;
}

export type SearchVaultSnippetPart = "body" | "properties" | "all";

export interface VaultSnippetQuoteCoverage {
    state: "complete" | "partial";
    returnedNotes: number;
    quotedNotes: number;
}

export interface VaultSnippetRange {
    startOffset: number;
    endOffset: number;
    startLine: number;
    endLine: number;
    startColumn: number;
    endColumn: number;
}

export interface VaultSnippetCoverage {
    state: "complete" | "partial";
    scannedPermittedNotes: number;
    evaluatedCandidates: number;
    readNotes: number;
    readBytes: number;
    evaluatedBytes: number;
    skippedFiles?: number;
    candidateCapExceeded?: boolean;
    fileCapExceeded?: boolean;
    byteCapExceeded?: boolean;
    unknownFileSize?: boolean;
}

export interface VaultTagsOutput {
    kind: "vault-tags";
    tags: Array<{
        tag: string;
        count: number;
        representativePaths?: string[];
    }>;
    unavailableSources?: string[];
    scannedFiles?: number;
    skippedFiles?: number;
    truncated?: boolean;
    omittedCount?: number;
}
