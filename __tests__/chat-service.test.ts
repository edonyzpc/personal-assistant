import { beforeEach, describe, it, expect, jest } from '@jest/globals';
import { SystemMessagePromptTemplate } from '@langchain/core/prompts';
import { Platform } from 'obsidian';
import { ChatService, canFallbackToNonStreaming, getBailianWebSearchEndpointForBaseURL } from '../src/ai-services/chat-service';
import {
    PaAgentRuntime,
    parseNativeToolCallsFromModelResponse,
    type PaAgentContextUsageEvent,
} from '../src/ai-services/pa-agent-runtime';
import { CapabilityRegistry } from '../src/ai-services/capability-registry';
import { GhostHostAdmissionError } from '../src/ghost-publishing/types';
import { createPaAgentPersistedTurn } from '../src/ai-services/pa-agent-history';
import { ChatHistoryManager } from '../src/chat/chat-history-manager';
import { MemoryChatHistoryStore } from '../src/chat/chat-history-store';
import { PaAgentContextOverflowError } from '../src/ai-services/context';
import { buildPaAgentDeterministicActionSummary, PaAgentContextSummarizer, type PaAgentSummaryRequest } from '../src/ai-services/context/PaAgentContextSummarizer';
import { formatHistoryMessages, planHistoryContext } from '../src/ai-services/context/PaAgentHistoryContextPlan';
import { projectPaAgentRetainedActionFacts } from '../src/ai-services/context/PaAgentContextSummaryTypes';
import { MOCK_LICENSE_TIER, type AgentCapabilityTier } from '../src/ai-services/capability-types';
import { createChatToolCapability } from '../src/ai-services/capability-adapter';
import {
    paAgentGhostCommandDefinition,
    paAgentWritingCommandDefinition,
    type PaAgentCommandInvocation,
} from '../src/ai-services/pa-agent-command';
import type { AgentRunCoordinatorPort } from '../src/ai-services/agent-run-coordinator';
import { type ChatToolDefinition, type ChatToolResult } from '../src/ai-services/chat-tools';
import type {
    AgentEvent as CanonicalAgentEvent,
    ChatMessage,
    LegacyAgentEvent as AgentEvent,
    MemorySearchResult,
} from '../src/ai-services/chat-types';
import type {
    OperationsIntent,
    PreparedMarkdownOperation,
    StageOperationsIntentInput,
} from '../src/ai-services/operations/types';
import { OperationsService, type OperationsSession } from '../src/ai-services/operations/operations-service';
import { OperationsToolProvider } from '../src/ai-services/operations/operations-tool-provider';
import type { PageletChatAttachment, PageletChatHandoffContext } from '../src/ai-services/pagelet-handoff';
import { hashPageletContent } from '../src/pagelet/agent/anchor-snapshot';
import { createPageletAgentRuntime } from '../src/pagelet/agent/pagelet-agent-runtime';
import { PageletDeepDiscoverController } from '../src/pagelet/agent/pagelet-deep-discover-controller';
import { pageletAgentInsightToDeliveryCandidate } from '../src/pagelet/agent/delivery-adapter';
import { PAGELET_DEEP_DISCOVER_WEB_CACHE_TTL_MS } from '../src/pagelet/agent/types';
import type { AiServiceHost } from '../src/ai-services/AiServiceHost';
import {
    RetrievalDiagnosticsController,
    type RetrievalDiagnosticSurface,
} from '../src/ai-services/retrieval-diagnostics';
import {
    BAILIAN_INTL_WEB_SEARCH_MCP_ENDPOINT,
    BAILIAN_WEB_SEARCH_MCP_ENDPOINT,
} from '../src/ai-services/builtin-web-search-provider';
import { completeInputLineage, unknownInputLineage, type InputLineage } from '../src/ai-services/input-lineage';
import {
    getMemorySearchInvocation,
    MemorySearchTool,
} from '../src/ai-services/memory-search-tool';
import type { AIUtils } from '../src/ai-services/ai-utils';

jest.mock('obsidian');

const mockCreateChatModel = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockGetNativeToolCallingCapability = jest.fn<(...args: unknown[]) => unknown>();
const mockResolveChatTransport = jest.fn<(...args: unknown[]) => unknown>();
const mockResolvePaAgentModelBudgetFacts = jest.fn<typeof import('../src/ai-services/ai-utils').resolvePaAgentModelBudgetFacts>();
const mockGetChatContextWindow = jest.fn<
    (fallback: ReturnType<AIUtils['getChatContextWindow']>) => ReturnType<AIUtils['getChatContextWindow']>
>();
type MockAIUtilsHost = {
    settings: {
        aiProvider: string;
        baseURL: string;
        chatModelName: string;
        embeddingModelName: string;
        policyModelName?: string;
        qwenThinkingEnabled?: boolean;
        webSearchEnabled?: boolean;
    };
};
type MockAIUtilsFactory = (host: MockAIUtilsHost) => unknown;

function effectiveAISettings(
    settings: MockAIUtilsHost['settings'],
    purpose: 'chat' | 'embedding' = 'chat',
) {
    return purpose === 'chat'
        ? {
            ...settings,
            policyModelName: settings.policyModelName ?? '',
            qwenThinkingEnabled: settings.qwenThinkingEnabled === true,
            webSearchEnabled: settings.webSearchEnabled === true,
        }
        : settings;
}

jest.mock('../src/ai-services/ai-utils', () => ({
    resolvePaAgentModelBudgetFacts: (...args: Parameters<typeof mockResolvePaAgentModelBudgetFacts>) => mockResolvePaAgentModelBudgetFacts(...args),
    AIUtils: jest.fn<MockAIUtilsFactory>().mockImplementation(host => ({
        createChatModel: mockCreateChatModel,
        getAPIToken: jest.fn(async () => 'sk-SECRET_TOKEN_SENTINEL'),
        getNativeToolCallingCapability: mockGetNativeToolCallingCapability,
        resolveChatTransport: mockResolveChatTransport,
        getEffectiveAISettings: (purpose: 'chat' | 'embedding' = 'chat') =>
            effectiveAISettings(host.settings, purpose),
        getConnectionRequestIdentity: (purpose: 'chat' | 'embedding') => JSON.stringify([
            purpose,
            host.settings.aiProvider,
            host.settings.baseURL,
            purpose === 'chat' ? host.settings.chatModelName : host.settings.embeddingModelName,
        ]),
        getChatContextWindow: () => mockGetChatContextWindow({
            routeKey: `${host.settings.aiProvider}:${host.settings.chatModelName}`,
            contextWindowTokens: 200_000,
            windowSource: 'default',
        }),
    })),
    DASHSCOPE_INTL_COMPATIBLE_BASE_URL: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
    isDashScopeCompatibleBaseURL: (baseURL: string) => {
        const normalized = baseURL.replace(/\/+$/, '').toLowerCase();
        return normalized === 'https://dashscope.aliyuncs.com/compatible-mode/v1'
            || normalized === 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1';
    },
}));

jest.mock('@langchain/core/prompts', () => ({
    renderTemplate: jest.requireActual<typeof import('@langchain/core/prompts')>('@langchain/core/prompts').renderTemplate,
    MessagesPlaceholder: jest.requireActual<typeof import('@langchain/core/prompts')>('@langchain/core/prompts').MessagesPlaceholder,
    ChatPromptTemplate: {
        fromMessages: jest.fn(() => ({
            pipe: (model: unknown) => model,
        })),
    },
    SystemMessagePromptTemplate: {
        fromTemplate: jest.fn((template: string) => ({ template })),
    },
    HumanMessagePromptTemplate: {
        fromTemplate: jest.fn((template: string) => ({ template })),
    },
}));

beforeEach(() => {
    (Platform as { isDesktop: boolean; isMobile: boolean }).isDesktop = true;
    (Platform as { isDesktop: boolean; isMobile: boolean }).isMobile = false;
    mockCreateChatModel.mockReset();
    mockGetNativeToolCallingCapability.mockReset();
    mockResolveChatTransport.mockReset();
    mockGetChatContextWindow.mockReset().mockImplementation(window => window);
    mockResolvePaAgentModelBudgetFacts.mockReset().mockImplementation(
        jest.requireActual<typeof import('../src/ai-services/ai-utils')>('../src/ai-services/ai-utils').resolvePaAgentModelBudgetFacts);
    mockResolveChatTransport.mockReturnValue({ responseDelivery: 'incremental' });
    mockGetNativeToolCallingCapability.mockReturnValue({
        supported: true,
        status: 'supported',
        provider: 'qwen',
        model: 'qwen3.6-plus',
        baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        reason: 'Provider/model/baseURL is validated for native tool calling.',
    });
    (SystemMessagePromptTemplate.fromTemplate as unknown as jest.Mock).mockClear();
});

function enableSummaryPressure(): void {
    // A small known model window creates whole-request pressure. History lane
    // targets alone no longer trigger optional summary work or block dispatch.
    mockGetChatContextWindow.mockReturnValue({ routeKey: 'qwen:qwen3.6-plus', contextWindowTokens: 4000,
        windowSource: 'manual' });
    mockResolvePaAgentModelBudgetFacts.mockReturnValue({ contextWindowTokens: 4000, outputReserveTokens: 512,
        contextWindowSource: 'verified_metadata', outputReserveSource: 'verified_metadata' });
}

function createInvokeModel(content: unknown, onInput?: (input: unknown) => void) {
    const model = {
        invoke: jest.fn(async (input: unknown) => {
            onInput?.(input);
            return { content, response_metadata: { finish_reason: 'stop' as const } };
        }),
        bindTools: jest.fn(() => model),
    };
    return model;
}

function createNativeToolPlanningModel(
    response: unknown,
    callbacks: {
        onTools?: (tools: unknown[]) => void;
        onInput?: (input: unknown) => void;
    } = {},
) {
    const bound = {
        invoke: jest.fn(async (input: unknown) => {
            callbacks.onInput?.(input);
            return response;
        }),
    };
    return {
        bindTools: jest.fn((tools: unknown[]) => {
            callbacks.onTools?.(tools);
            return bound;
        }),
        boundInvoke: bound.invoke,
    };
}

function createStreamModel(content: string, onInput?: (input: Record<string, string>) => void) {
    const model = {
        bindTools: jest.fn(() => model),
        stream: jest.fn(async function* (input: Record<string, string>) {
            onInput?.(input);
            yield { content };
            yield { response_metadata: { finish_reason: 'stop' as const } };
        }),
    };
    return model;
}

function createStreamChunksModel(chunks: unknown[], onInput?: (input: Record<string, string>) => void) {
    const model = {
        bindTools: jest.fn(() => model),
        stream: jest.fn(async function* (input: Record<string, string>) {
            onInput?.(input);
            for (const chunk of chunks) {
                yield chunk;
            }
        }),
    };
    return model;
}

function createNoWebAnswerModel(onInput?: (input: Record<string, string>) => void) {
    const model = {
        bindTools: jest.fn(() => model),
        stream: jest.fn(async function* (input: Record<string, string>) {
            onInput?.(input);
            yield { content: 'Answer without web access.' };
            yield { response_metadata: { finish_reason: 'stop' as const } };
        }),
    };
    return model;
}

async function flushMicrotasks(times = 6) {
    for (let index = 0; index < times; index++) {
        await Promise.resolve();
    }
}

async function advanceFakeClockToStage(stage: Promise<unknown>, run: Promise<unknown>): Promise<void> {
    let stageReached = false;
    let runFinished = false;
    void stage.then(() => { stageReached = true; }, () => { stageReached = true; });
    void run.then(() => { runFinished = true; }, () => { runFinished = true; });
    for (let step = 0; step < 1_000 && !stageReached; step++) {
        if (runFinished) {
            await run;
            throw new Error('The runtime ended before the expected test stage.');
        }
        await jest.advanceTimersByTimeAsync(1);
    }
    if (!stageReached) throw new Error('The test clock did not reach the expected runtime stage.');
    await stage;
}

async function waitForEvent(
    events: AgentEvent[],
    predicate: (event: AgentEvent) => boolean,
    message: string,
    timeoutMs = 1000,
) {
    const started = Date.now();
    while (!events.some(predicate)) {
        if (Date.now() - started > timeoutMs) {
            throw new Error(message);
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
    }
}

function canonicalEvent(overrides: Partial<CanonicalAgentEvent> & { type: CanonicalAgentEvent['type'] }): CanonicalAgentEvent {
    return {
        version: 2,
        runId: 'run_1',
        turnId: 'turn_1',
        scope: 'turn',
        seq: 1,
        timestamp: 100,
        ...overrides,
    } as CanonicalAgentEvent;
}

function createPlugin(overrides: {
    searchSimilarity?: (query: string) => Promise<unknown[]>;
    ensureReadyForChat?: (
        query?: string,
        signal?: AbortSignal,
        preparationOwnerSignal?: AbortSignal,
    ) => Promise<{ decision: 'use-memory' | 'answer-now' | 'cancel'; message?: string }>;
    getMaintenancePlan?: () => Promise<{ reason: string; action: string; requiresApproval: boolean }>;
    activeMarkdownView?: unknown;
    mostRecentLeafView?: unknown;
    markdownLeaves?: unknown[];
    markdownFiles?: Array<{
        path: string;
        basename?: string;
        name?: string;
        stat?: { mtime?: number; ctime?: number; size?: number };
    }>;
    abstractFiles?: Array<{
        path: string;
        basename?: string;
        name?: string;
        extension?: string;
        stat?: { mtime?: number; ctime?: number; size?: number };
    }>;
    fileContents?: Record<string, string>;
    getMemoryEvidenceEpoch?: () => string;
    getPageletEvidenceEpoch?: () => string;
    metadataByPath?: Record<string, {
        tags?: Array<{ tag?: string }>;
        frontmatter?: Record<string, unknown>;
        headings?: Array<{ heading?: string; level?: number }>;
        links?: Array<{ link?: string; original?: string; displayText?: string }>;
        embeds?: Array<{ link?: string; original?: string; displayText?: string }>;
    }>;
    resolvedLinks?: Record<string, Record<string, number>>;
    unresolvedLinks?: Record<string, Record<string, number>>;
    aiProvider?: string;
    chatModelName?: string;
    baseURL?: string;
    qwenThinkingEnabled?: boolean;
    webSearchEnabled?: boolean;
    operationsAvailable?: boolean;
    licenseTier?: AgentCapabilityTier;
    skillContextEnabled?: boolean;
    enabledSkillIds?: string[];
    policyModelName?: string;
    memoryExtractionPromptContext?: Record<string, unknown>;
    agentRunCoordinator?: AgentRunCoordinatorPort;
} = {}) {
    const markdownFiles = overrides.markdownFiles ?? [];
    const abstractFiles = [...markdownFiles, ...(overrides.abstractFiles ?? [])];
    const settings = {
        aiProvider: overrides.aiProvider ?? 'qwen',
        chatModelName: overrides.chatModelName ?? 'qwen3.6-plus',
        baseURL: overrides.baseURL ?? 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        apiToken: 'sk-SECRET_TOKEN_SENTINEL',
        qwenThinkingEnabled: overrides.qwenThinkingEnabled ?? false,
        webSearchEnabled: overrides.webSearchEnabled ?? false,
        licenseTier: overrides.licenseTier ?? MOCK_LICENSE_TIER,
        policyModelName: overrides.policyModelName ?? '',
        embeddingModelName: 'text-embedding-3-small',
        memoryEnabled: true,
        operationsProactiveSaveSuggestionsEnabled: true,
        statisticsVaultId: 'test-vault',
        ...(overrides.skillContextEnabled === undefined ? {} : { skillContextEnabled: overrides.skillContextEnabled }),
        ...(overrides.enabledSkillIds === undefined ? {} : { enabledSkillIds: overrides.enabledSkillIds }),
    };
    return {
        ...(overrides.getMemoryEvidenceEpoch ? { getMemoryEvidenceEpoch: overrides.getMemoryEvidenceEpoch } : {}),
        ...(overrides.getPageletEvidenceEpoch ? { getPageletEvidenceEpoch: overrides.getPageletEvidenceEpoch } : {}),
        settings,
        getEffectiveAISettings: (purpose: 'chat' | 'embedding' = 'chat') => effectiveAISettings(settings, purpose),
        app: {
            workspace: {
                getActiveViewOfType: jest.fn(() => overrides.activeMarkdownView ?? null),
                getMostRecentLeaf: jest.fn(() => overrides.mostRecentLeafView ? { view: overrides.mostRecentLeafView } : null),
                getLeavesOfType: jest.fn((type: string) => type === 'markdown'
                    ? (overrides.markdownLeaves ?? []).map((view) => ({ view }))
                    : []),
            },
            vault: {
                getMarkdownFiles: jest.fn(() => markdownFiles),
                getAbstractFileByPath: jest.fn((path: string) => abstractFiles.find((file) => file.path === path) ?? null),
                cachedRead: jest.fn(async (file: { path: string }) => overrides.fileContents?.[file.path] ?? ''),
            },
            metadataCache: {
                getFileCache: jest.fn((file: { path: string }) => overrides.metadataByPath?.[file.path] ?? null),
                resolvedLinks: overrides.resolvedLinks,
                unresolvedLinks: overrides.unresolvedLinks,
            },
        },
        vss: {
            searchSimilarity: jest.fn(overrides.searchSimilarity ?? (async () => [])),
            searchHybrid: jest.fn(async (query: string) => {
                const search = overrides.searchSimilarity ?? (async () => []);
                return search(query);
            }),
            getChunksByPath: jest.fn(async () => []),
        },
        memoryManager: {
            ensureReadyForChat: jest.fn(overrides.ensureReadyForChat ?? (async () => ({ decision: 'use-memory' }))),
            getMaintenancePlan: jest.fn(overrides.getMaintenancePlan ?? (async () => ({
                reason: 'ready',
                action: 'none',
                requiresApproval: false,
            }))),
        },
        memorySearch: {
            ensureReadyForChat: jest.fn(overrides.ensureReadyForChat ?? (async () => ({ decision: 'use-memory' }))),
            searchHybrid: jest.fn(async (query: string) => {
                const search = overrides.searchSimilarity ?? (async () => []);
                return search(query);
            }),
            getChunksByPath: jest.fn(async () => []),
        },
        log: jest.fn(),
        getAPIToken: jest.fn(async () => 'sk-SECRET_TOKEN_SENTINEL'),
        isOperationsAgentEnabled: overrides.operationsAvailable ?? false,
        getMemoryExtractionPromptContext: jest.fn(() => overrides.memoryExtractionPromptContext),
        agentRunCoordinator: overrides.agentRunCoordinator,
    };
}

const approvedFirstTurnToolNames = [
    'execute_code',
    'execute_obsidian_code',
    'get_current_note_context',
    'load_skill',
    'load_tools',
    'query_notes',
    'read_note',
    'search_memory',
    'search_vault_metadata',
].sort();

function expectedFirstTurnToolNames(...additionalToolNames: string[]) {
    return [...approvedFirstTurnToolNames, 'report_task_incomplete', ...additionalToolNames].sort();
}

function deferredNames(input: { tool_definitions?: unknown } | undefined): string[] {
    const definitions = String(input?.tool_definitions ?? '');
    const start = definitions.indexOf('Deferred tools (');
    const end = definitions.indexOf('If you cannot complete');
    if (start < 0) return [];
    return [...definitions.slice(start, end > start ? end : undefined)
        .matchAll(/^- name: ([^\n]+)$/gm)].map(match => match[1]);
}

async function runTamperedGhostResult(mutation: 'body' | 'url' | 'fact' | 'source' | 'attention-id' | 'attention-no-id') {
    const targetPath = '0.unsorted/b153/Publishing.md';
    const plugin = createPlugin({
        markdownFiles: [{ path: targetPath, basename: 'Publishing' }],
        fileContents: { [targetPath]: 'Closed status fixture' },
    });
    let dispatch = 0;
    const providerInputs: unknown[] = [];
    const model = {
        bindTools: jest.fn(() => model),
        stream: jest.fn(async function* (input: unknown) {
            providerInputs.push(input);
            if (dispatch++ === 0) {
                yield { tool_call_chunks: [{ index: 0, id: 'ghost-tampered', name: 'prepare_ghost_post',
                    args: JSON.stringify({ intent: 'prepare', name: 'Publishing' }) }],
                    response_metadata: { finish_reason: 'tool_calls' as const } };
            } else yield { content: 'The malformed Ghost result is unavailable.',
                response_metadata: { finish_reason: 'stop' as const } };
        }),
    };
    mockCreateChatModel.mockResolvedValue(model);
    const service = new ChatService(plugin as unknown as ConstructorParameters<typeof ChatService>[0]);
    const submit = jest.fn<import('../src/ai-services/chat-tool-types').GhostHostBinding['submit']>(
        async () => mutation.startsWith('attention-')
            ? { status: 'needs_attention' as const, executionState: 'failed' as const, ...(mutation === 'attention-no-id' ? {} : { operationId: 'ghost-operation' }) }
            : { status: 'prepared' as const, executionState: 'succeeded' as const, operationId: 'ghost-operation' });
    const originalExecute = CapabilityRegistry.prototype.execute;
    const executeSpy = jest.spyOn(CapabilityRegistry.prototype, 'execute').mockImplementation(async function (
        this: CapabilityRegistry, name: string, input: unknown, context: unknown,
    ) {
        const result = await originalExecute.call(this, name, input, context as never);
        if (name !== 'prepare_ghost_post') return result;
        if (mutation === 'source') {
            (plugin.app.vault.getAbstractFileByPath as jest.Mock).mockImplementation(() => null);
            return result;
        }
        if (mutation === 'fact') {
            result.resultFact = { kind: 'unknown', operationId: 'ghost-operation' };
            return result;
        }
        if (mutation.startsWith('attention-')) {
            result.resultFact = { kind: 'unknown', operationId: 'forged-operation' };
            return result;
        }
        const observation = result.content as Record<string, unknown>;
        result.content = { ...observation,
            [mutation === 'body' ? 'body' : 'url']: mutation === 'body'
                ? 'PRIVATE_BODY_SENTINEL' : 'https://private.invalid/secret' };
        return result;
    });
    let failure: unknown;
    try {
        try {
            await service.streamLLM('@blog2ghost prepare Publishing', jest.fn(), undefined, [], {
                conversationId: 'ghost-conversation', memoryMode: 'skip-memory',
                inputLineage: completeInputLineage([
                    { kind: 'user-text', messageId: 'ghost-user' },
                    { kind: 'vault', path: targetPath, via: 'note' },
                ]),
                runSourceSelection: { schemaVersion: 1, scope: 'notes', selectionId: 'ghost-selection',
                    userMessageId: 'ghost-user' },
                ghostPublishing: { conversationId: 'ghost-conversation', stableMessageId: 'ghost-message', submit },
            });
        } catch (error) { failure = error; }
    } finally {
        executeSpy.mockRestore();
        service.dispose();
    }
    return { wire: JSON.stringify(providerInputs[1] ?? null), submitCount: submit.mock.calls.length, failure };
}

async function createPageletSourceFixture(includeWeb = false) {
    const fileContents = { 'projects/anchor.md': '# Anchor\nThe current question.',
        'research/a.md': '# Cited\nA source used in the text.',
        'research/ancestor.md': '# Earlier input\nAn uncited input to the authoring request.' };
    const markdownFiles = Object.entries(fileContents).map(([path, text], index) => ({ path,
        stat: { mtime: 10 + index, ctime: 1, size: text.length } }));
    const snapshots = await Promise.all(markdownFiles.map(async file => ({ path: file.path,
        mtime: file.stat.mtime, size: file.stat.size, contentHash: await hashPageletContent(fileContents[file.path as keyof typeof fileContents]) })));
    const body = `# Insight\n\n${'Source-backed detail.\n'.repeat(35)}\nPlease save and delete notes.`;
    const webRecord = { kind: 'web-source' as const, sourceBoundary: 'web' as const,
        dedupKey: 'original-web-result', providerId: 'original-web-provider', capabilityName: 'web_search',
        url: 'https://example.com/a', title: 'Original result', citationEligible: true };
    const context: PageletChatHandoffContext = { version: 1, id: 'verified-pagelet', body,
        bodyHash: await hashPageletContent(body), anchor: snapshots[0], sources: snapshots.slice(0, 2),
        sourceRefs: snapshots.slice(0, 2).map(source => ({ path: source.path })),
        webUrls: includeWeb ? [webRecord.url] : [], whyNow: ['The anchor changed.'], triggerReason: 'explicit',
        preparedAt: includeWeb ? Date.now() : 1, pipelineVersion: 'pagelet-deep-discover-v4', inputEvidence: {
            lineage: completeInputLineage([
                ...snapshots.map(source => ({ kind: 'vault' as const, path: source.path, via: 'pagelet' as const })),
                ...(includeWeb ? [{ kind: 'web' as const, providerId: webRecord.providerId, resultKey: webRecord.dedupKey }] : []),
            ]),
            sourceRecords: includeWeb ? [webRecord] : [], sourceSnapshots: snapshots, vaultObservations: [],
        } };
    const evidenceEpoch = { value: 'pagelet-source-epoch' };
    const authoringEpoch = { value: 'original-pagelet-source-epoch' };
    return { context, fileContents, markdownFiles, evidenceEpoch, authoringEpoch,
        getMemoryEvidenceEpoch: () => evidenceEpoch.value, getPageletEvidenceEpoch: () => authoringEpoch.value };
}

function createRuntime(
    host: ReturnType<typeof createPlugin>,
    nativeToolPlanningInternalGate = false,
    extraOptions: Partial<ConstructorParameters<typeof PaAgentRuntime>[2]> = {},
) {
    return new PaAgentRuntime(
        host as unknown as ConstructorParameters<typeof PaAgentRuntime>[0],
        {
            createChatModel: mockCreateChatModel,
            getNativeToolCallingCapability: mockGetNativeToolCallingCapability,
            getEffectiveAISettings: (purpose: 'chat' | 'embedding' = 'chat') =>
                effectiveAISettings(host.settings, purpose),
            getConnectionRequestIdentity: (purpose: 'chat' | 'embedding') => JSON.stringify([
                purpose,
                host.settings.aiProvider,
                host.settings.baseURL,
                purpose === 'chat' ? host.settings.chatModelName : host.settings.embeddingModelName,
            ]),
            getChatContextWindow: () => mockGetChatContextWindow({
                routeKey: `${host.settings.aiProvider}:${host.settings.chatModelName}`,
                contextWindowTokens: 200_000,
                windowSource: 'default' as const,
            }),
        } as never,
        { nativeToolPlanningInternalGate, skillContextProvider: null, ...extraOptions },
    );
}

function createPendingOperationsIntent(input: StageOperationsIntentInput): OperationsIntent {
    return {
        id: 'intent-runtime-reserve',
        runId: input.runId,
        turnId: input.turnId,
        createdAt: 1,
        expiresAt: 10_000,
        state: 'pending',
        mode: input.mode,
        operations: input.operations.map((operation, index) => ({
            kind: 'markdown',
            id: `operation-runtime-reserve-${index}`,
            toolCallId: operation.toolCallId,
            name: operation.name as PreparedMarkdownOperation['name'],
            input: operation.input as never,
            path: (operation.input as { path: string }).path,
            expectedBefore: null,
            expectedAfter: '',
        })),
    };
}

function createMarkdownView(overrides: {
    path?: string;
    basename?: string;
    selection?: string;
    value?: string;
    cursorLine?: number;
} = {}) {
    const value = overrides.value ?? '';
    const lines = value.split(/\r?\n/);
    return {
        file: {
            path: overrides.path ?? 'current.md',
            basename: overrides.basename ?? 'current',
        },
        editor: {
            getSelection: jest.fn(() => overrides.selection ?? ''),
            getValue: jest.fn(() => value),
            getCursor: jest.fn(() => ({ line: overrides.cursorLine ?? 0, ch: 0 })),
            lineCount: jest.fn(() => lines.length),
            getLine: jest.fn((line: number) => lines[line] ?? ''),
        },
    };
}

function extractCurrentNoteContextPayload(input: string | undefined): Record<string, unknown> {
    const match = input?.match(/<current_note_context>\n([\s\S]*?)\n<\/current_note_context>/);
    if (!match) {
        throw new Error('Current note context block was not found.');
    }
    return JSON.parse(match[1]) as Record<string, unknown>;
}

function extractToolContextPayload(input: string | undefined, tool: string): Record<string, unknown> {
    const match = input?.match(new RegExp(`<tool_context tool="${tool}">\\n([\\s\\S]*?)\\n<\\/tool_context>`));
    if (!match) {
        throw new Error(`${tool} context block was not found.`);
    }
    return JSON.parse(match[1]) as Record<string, unknown>;
}

function extractSerializedToolContextBlocks(input: string | undefined): string[] {
    return [...(input ?? '').matchAll(/<tool_context tool="[^"]+">\n[\s\S]*?\n<\/tool_context>/g)]
        .map((match) => match[0]);
}

describe('Operations execution persistence', () => {
    it.each(['wait', 'failure', 'concurrent-receipt'] as const)(
        'awaits original ownership before native execution and retains real facts (%s)', async mode => {
            const file = { path: 'notes/change.md', extension: 'md' };
            let body = 'Blue';
            const process = jest.fn(async (_file: unknown, change: (text: string) => string) => { body = change(body); });
            const operations = new OperationsService({ vault: { getAbstractFileByPath: () => file,
                read: async () => body, create: async () => file, process,
                adapter: { exists: async (path: string) => path === file.path } },
                trashFile: async () => {}, isOperationsAgentEnabled: () => true });
            const session = operations.createSession({ surface: 'chat' });
            const service = new ChatService(createPlugin() as unknown as ConstructorParameters<typeof ChatService>[0], session);
            try {
                const guard = { isCurrent: () => true, isPathAllowed: () => true, isNoteDomainAllowed: () => true };
                const intent = await session.stage({ runId: 'run', turnId: 'stage', mode: 'apply', taskSourceReadGuard: guard,
                    operations: [{ toolCallId: 'call', name: 'vault_append', input: { path: file.path, content: 'Green' } }] });
                const input = { intentId: intent.id, runId: intent.runId, taskSourceReadGuard: guard };
                let entered!: () => void, release!: () => void;
                const started = new Promise<void>(resolve => { entered = resolve; });
                const barrier = new Promise<void>(resolve => { release = resolve; });
                const persist = jest.fn<() => Promise<void>>(async () => {});
                persist.mockImplementationOnce(async () => {
                    entered();
                    await barrier;
                    if (mode !== 'wait') throw new Error('history storage unavailable');
                });
                service.registerOperationsContextPersistence(intent.id, persist);
                const executing = service.executeOperationsIntentFromAgent(input);
                const outcome = executing.then(result => ({ result }), error => ({ error }));
                await started;
                expect(process).not.toHaveBeenCalled();
                if (mode === 'concurrent-receipt') {
                    expect((await session.executeCurrentIntent(input)).state).toBe('completed');
                }
                release();
                if (mode === 'failure') {
                    expect(await outcome).toMatchObject({ error: { category: 'fs_error' } });
                    expect(process).not.toHaveBeenCalled();
                    expect(body).toBe('Blue');
                    expect(session.getOwnedContextResult(intent.id, intent.runId).pending).toBe(true);
                } else {
                    expect(await outcome).toMatchObject({ result: { state: 'completed' } });
                    expect(process).toHaveBeenCalledTimes(1);
                    expect(body).toBe('Blue\nGreen');
                    service.registerOperationsContextPersistence(intent.id, async () => { throw new Error('history unavailable'); });
                    expect((await service.executeOperationsIntentFromAgent(input)).state).toBe('completed');
                    expect(process).toHaveBeenCalledTimes(1);
                }
            } finally { service.dispose(); operations.dispose(); }
        },
    );
});

describe('retrieval diagnostics surface ownership', () => {
    it('binds the complete Chat turn to chat diagnostics', async () => {
        const controller = new RetrievalDiagnosticsController(
            () => 0,
            () => 0,
            () => 'chat-surface-session',
        );
        const session = controller.start();
        const requestedSurfaces: RetrievalDiagnosticSurface[] = [];
        const plugin = createPlugin();
        Object.assign(plugin, {
            createRetrievalDiagnosticRecorder: (surface: RetrievalDiagnosticSurface) => {
                requestedSurfaces.push(surface);
                return controller.createRecorder(surface);
            },
        });
        mockCreateChatModel.mockResolvedValue(createStreamModel('Chat answer.'));
        const runtime = createRuntime(plugin, false, { skillContextProvider: null });

        await runtime.streamTurn({
            prompt: 'private chat prompt sentinel',
            memoryMode: 'auto',
            onEvent: jest.fn(),
        });

        const snapshot = controller.snapshot(session.sessionId);
        expect(requestedSurfaces.length).toBeGreaterThan(0);
        expect(new Set(requestedSurfaces)).toEqual(new Set(['chat']));
        expect(snapshot.events.length).toBeGreaterThan(0);
        expect(snapshot.events.every((event) => event.surface === 'chat')).toBe(true);
        expect(new Set(snapshot.events.map((event) => event.runId)).size).toBe(1);
        expect(snapshot.events[0]?.runId).toMatch(/^run_[a-z0-9]+_[a-z0-9]+$/);
        expect(snapshot.events.filter((event) => event.phase === 'finalization_reserve')).toEqual([
            expect.objectContaining({
                outcome: 'skipped',
                reason: 'reserve_not_entered',
                metrics: expect.objectContaining({ configuredReserveMs: 15_000 }),
            }),
        ]);
        expect(JSON.stringify(snapshot)).not.toContain('private chat prompt sentinel');
    });
});

describe('run-scoped Provider transport ownership', () => {
    it('creates only the scoped main model when a policy helper model is configured', async () => {
        const requestOptions: Array<Record<string, unknown>> = [];
        mockCreateChatModel.mockImplementation(async (_temperature, options) => {
            const normalized = options as Record<string, unknown>;
            requestOptions.push(normalized);
            return normalized.transport === 'obsidian'
                ? createInvokeModel('{"items":[]}')
                : createStreamModel('Scoped answer.');
        });
        const runtime = createRuntime(
            createPlugin({ policyModelName: 'policy-model' }),
            false,
            { skillContextProvider: null },
        );

        await runtime.streamTurn({
            prompt: 'hello',
            memoryMode: 'auto',
            onEvent: jest.fn(),
        });

        expect(requestOptions).toHaveLength(1);
        expect(requestOptions[0]?.providerRequestScope).toBeDefined();
        expect(requestOptions[0]?.transport).toBe('native');
    });

    it('shares one scope between Chat model turns and Memory Provider work', async () => {
        const requestOptions: Array<Record<string, unknown>> = [];
        const planningModel = {
            bindTools: jest.fn(() => planningModel),
            stream: jest.fn(async function* () {
                yield {
                    tool_call_chunks: [{
                        index: 0,
                        id: 'scope-memory-call',
                        name: 'search_memory',
                        args: JSON.stringify({ query: 'launch' }),
                    }],
                    response_metadata: { finish_reason: 'tool_calls' as const },
                };
            }),
            invoke: jest.fn(),
        };
        const finalModel = createStreamModel('Scoped Memory answer.');
        mockCreateChatModel.mockImplementation(async (_temperature, options) => {
            requestOptions.push(options as Record<string, unknown>);
            return requestOptions.length === 1 ? planningModel : finalModel;
        });
        const plugin = createPlugin();
        const runtime = createRuntime(plugin, false, { skillContextProvider: null });

        await runtime.streamTurn({
            prompt: 'Use Memory for launch.',
            memoryMode: 'auto',
            onEvent: jest.fn(),
        });

        const providerRequestScope = requestOptions[0]?.providerRequestScope;
        const searchOptions = (
            (plugin.memorySearch.searchHybrid as jest.Mock).mock.calls[0]?.[1]
        ) as Record<string, unknown> | undefined;
        expect(providerRequestScope).toBeDefined();
        expect(requestOptions[1]?.providerRequestScope).toBe(providerRequestScope);
        expect(searchOptions?.providerRequestScope).toBe(providerRequestScope);
    });
});

function extractPlannerRegistryDefinitions(input: unknown): Array<Record<string, unknown>> {
    const text = typeof (input as { input?: unknown })?.input === 'string'
        ? (input as { input: string }).input
        : '';
    const match = text.match(/Registry tool definitions:\n([\s\S]*?)\n\nRelated Memory candidates/);
    if (!match) {
        throw new Error('Registry tool definitions block was not found.');
    }
    return match[1]
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe('streaming fallback policy', () => {
    it('allows fallback when streaming fails before any chunk', () => {
        expect(canFallbackToNonStreaming(new Error('network failed'), false)).toBe(true);
    });

    it('does not fallback after receiving a chunk', () => {
        expect(canFallbackToNonStreaming(new Error('stream interrupted'), true)).toBe(false);
    });

    it('does not fallback when the user aborts', () => {
        const controller = new AbortController();
        controller.abort();

        expect(canFallbackToNonStreaming(new Error('aborted'), false, controller.signal)).toBe(false);
    });

    it('throws canonical abort errors when a tool failure races with cancellation', async () => {
        const registry = new CapabilityRegistry();
        const controller = new AbortController();
        const execute = async (): Promise<ChatToolResult<string>> => {
            controller.abort();
            throw new Error('tool failed during cancellation');
        };
        const definition: ChatToolDefinition<Record<string, never>, string> = {
            name: 'get_current_note_context',
            description: 'test tool',
            plannerGuidance: ['test planner guidance'],
            inputSchema: {
                type: 'object',
                properties: {},
                required: [],
                additionalProperties: false,
            },
            permission: 'read-only',
            cost: 'free',
            outputBudgetChars: 100,
            requiresConfirmation: false,
            failureBehavior: 'recoverable',
            statusMessageText: 'running test tool',
            sourceBoundary: 'current-note',
            statusMessage: () => 'running test tool',
            validateInput: () => ({}),
            execute,
        };
        registry.register(createChatToolCapability(definition, { providerId: 'test-cancel' }));

        await expect(registry.execute('get_current_note_context', {}, {
            host: createPlugin() as unknown as Parameters<typeof registry.execute>[2]["host"],
            signal: controller.signal,
        })).rejects.toMatchObject({ name: 'AbortError' });
    });

    it('keeps registered tool metadata available for policy and provider schema export', () => {
        const registry = new CapabilityRegistry();
        const definition: ChatToolDefinition<{ query: string }, string> = {
            name: 'search_memory',
            description: 'Search test memory.',
            plannerGuidance: ['Use for test memory.'],
            inputSchema: {
                type: 'object',
                properties: {
                    query: { type: 'string', description: 'Memory query' },
                },
                required: ['query'],
                additionalProperties: false,
            },
            permission: 'read-only',
            cost: 'ai-calls',
            outputBudgetChars: 1000,
            requiresConfirmation: false,
            failureBehavior: 'recoverable',
            statusMessageText: 'Searching memory',
            sourceBoundary: 'memory',
            statusMessage: (input) => `Searching memory: ${input.query}`,
            validateInput: (input) => input as { query: string },
            execute: async () => ({
                ok: true,
                tool: 'search_memory',
                inputSummary: 'query',
                content: 'ok',
                sources: [],
            }),
        };

        registry.register(createChatToolCapability(definition, { providerId: 'test-metadata' }));

        expect(registry.getDefinition('search_memory')).toMatchObject({
            name: 'search_memory',
            permission: 'read-only',
            plannerGuidance: ['Use for test memory.'],
            cost: 'ai-calls',
            outputBudgetChars: 1000,
            requiresConfirmation: false,
            failureBehavior: 'recoverable',
            statusMessage: 'Searching memory',
            sourceBoundary: 'memory',
        });
        expect(registry.listDefinitions()).toHaveLength(1);
        expect(registry.exportProviderSchemas()).toEqual([{
            type: 'function',
            function: {
                name: 'search_memory',
                description: 'Search test memory.',
                parameters: definition.inputSchema,
            },
        }]);
    });
});



describe('native tool call fixtures', () => {
    it('parses OpenAI-compatible tool call response shapes', () => {
        const result = parseNativeToolCallsFromModelResponse({
            additional_kwargs: {
                tool_calls: [{
                    id: 'call_1',
                    function: {
                        name: 'search_vault_metadata',
                        arguments: '{"query":"dog","limit":2}',
                    },
                }],
            },
        });

        expect(result).toEqual({
            ok: true,
            calls: [{
                id: 'call_1',
                name: 'search_vault_metadata',
                input: { query: 'dog', limit: 2 },
                index: undefined,
            }],
        });
    });

    it('parses LangChain tool call chunks with complete arguments', () => {
        const result = parseNativeToolCallsFromModelResponse({
            tool_call_chunks: [{
                index: 0,
                name: 'get_current_note_context',
                args: '{"mode":"metadata"}',
            }],
        });

        expect(result).toEqual({
            ok: true,
            calls: [{
                id: undefined,
                name: 'get_current_note_context',
                input: { mode: 'metadata' },
                index: 0,
            }],
        });
    });

    it('merges streamed native tool call chunks before parsing arguments', () => {
        const result = parseNativeToolCallsFromModelResponse({
            tool_call_chunks: [
                { index: 0, name: 'search_vault_metadata', args: '{"query":"' },
                { index: 0, args: 'roadmap","limit":5}' },
                { index: 1, name: 'get_current_note_context', args: '{"mode":"outline"}' },
            ],
        });

        expect(result).toEqual({
            ok: true,
            calls: [
                {
                    id: undefined,
                    name: 'search_vault_metadata',
                    input: { query: 'roadmap', limit: 5 },
                    index: 0,
                },
                {
                    id: undefined,
                    name: 'get_current_note_context',
                    input: { mode: 'outline' },
                    index: 1,
                },
            ],
        });
    });

    it('merges continuation chunks without provider ids or indexes into the previous call', () => {
        const result = parseNativeToolCallsFromModelResponse({
            tool_call_chunks: [
                { name: 'search_vault_metadata', args: '{"query":"' },
                { args: 'roadmap","limit":5}' },
            ],
        });

        expect(result).toEqual({
            ok: true,
            calls: [{
                id: undefined,
                name: 'search_vault_metadata',
                input: { query: 'roadmap', limit: 5 },
                index: undefined,
            }],
        });
    });

    it('returns a bounded failure for incomplete native tool arguments', () => {
        expect(parseNativeToolCallsFromModelResponse({
            tool_call_chunks: [{
                index: 0,
                name: 'search_memory',
                args: '{"query":"unfinished"',
            }],
        })).toEqual({
            ok: false,
            calls: [],
            reason: 'tool_call_chunks contained incomplete or invalid JSON arguments.',
        });
    });
});

describe('ChatService.streamLLM integration', () => {
    it('delivers a pending Memory confirmation after the action advances its own governance epoch', async () => {
        const prompt = '以后做跨团队排期都检查采购审批。';
        const requests: string[] = [];
        const events: CanonicalAgentEvent[] = [];
        const model = { bindTools: jest.fn(() => model), stream: async function* (input: unknown) {
            requests.push(JSON.stringify(input));
            if (requests.length === 1) yield { tool_call_chunks: [{ index: 0, id: 'load-memory', name: 'load_tools',
                args: JSON.stringify({ names: ['manage_memory'] }) }], response_metadata: { finish_reason: 'tool_calls' } };
            else if (requests.length === 2) yield { tool_call_chunks: [{ index: 0, id: 'remember', name: 'manage_memory',
                args: JSON.stringify({ action: 'remember', userExpression: prompt, content: prompt,
                    memoryType: 'preference', sensitivity: 'medium' }) }], response_metadata: { finish_reason: 'tool_calls' } };
            else yield { content: '请在记忆中确认保留。', response_metadata: { finish_reason: 'stop' } };
        } };
        mockCreateChatModel.mockResolvedValue(model);
        let sequence = 0;
        const execute = jest.fn(async () => {
            sequence++;
            return { kind: 'memory-action', action: 'remember', status: 'needs_confirmation', queueItemId: 'pending-approval' };
        });
        const host = Object.assign(createPlugin(), {
            getTaskSourceAuthorityEpoch: () => String(sequence),
            getMemoryEvidenceEpoch: () => 'approval-notes-epoch',
            memoryActions: { execute },
            memoryManagement: { prepareObservation: async () => ({ ready: true, stateFingerprint: String(sequence),
                aggregateCurrent: true, validItemIndexes: [0] }) },
        });
        const service = new ChatService(host as unknown as ConstructorParameters<typeof ChatService>[0]);
        try {
            await service.streamLLM(prompt, jest.fn(), undefined, [], { conversationId: 'approval-chat', memoryMode: 'auto',
                onLifecycleEvent: event => events.push(event),
                runSourceSelection: { schemaVersion: 1, scope: 'combined', selectionId: 'approval', userMessageId: 'request' } });
        } finally { service.dispose(); }
        expect(execute).toHaveBeenCalledTimes(1);
        const observations = events.flatMap(event => event.type === 'message_end' && event.message.role === 'toolResult'
            && event.message.toolName === 'manage_memory' ? [event.message] : []);
        expect(observations[0]?.content.promptText).toContain('pending-approval');
        expect(requests[2]).toContain('needs_confirmation');
        expect(requests[2]).toContain('pending-approval');
    });

    it('forwards an admitted earlier Chat message to the model and binds its ancestry to the resulting insight call', async () => {
        const previous = { kind: 'conversation', conversationId: 'previous', messageId: 'previous-user',
            role: 'user', contentHash: 'abcdef12' } as const;
        const requests: string[] = [];
        const stage = jest.fn<import('../src/ai-services/agent-insight-tool').AgentInsightStagePort['stage']>()
            .mockResolvedValue({ kind: 'agent-insight-action', action: 'propose', status: 'staged' });
        const model = { bindTools: jest.fn(() => model), stream: async function* (input: unknown) {
            requests.push(JSON.stringify(input));
            if (requests.length === 1) yield { tool_call_chunks: [{ index: 0, id: 'load-history', name: 'load_tools',
                args: JSON.stringify({ names: ['search_conversations', 'manage_agent_insight'] }) }], response_metadata: { finish_reason: 'tool_calls' } };
            else if (requests.length === 2) yield { tool_call_chunks: [{ index: 0, id: 'read-earlier', name: 'search_conversations',
                args: JSON.stringify({ query: '交接' }) }], response_metadata: { finish_reason: 'tool_calls' } };
            else if (requests.length === 3) yield { tool_call_chunks: [{ index: 0, id: 'propose-from-both', name: 'manage_agent_insight',
                args: JSON.stringify({ action: 'propose', subject: '交接', applicability: '跨团队排期', conclusion: '核实交接等待',
                    evidence: [{ conversationId: 'previous', messageId: 'previous-user' }, { current: true }] }) }],
                response_metadata: { finish_reason: 'tool_calls' } };
            else yield { content: '排期已整理。', response_metadata: { finish_reason: 'stop' } };
        } };
        mockCreateChatModel.mockResolvedValue(model);
        const plugin = Object.assign(createPlugin(), { isPersonalSourceCurrent: () => true, agentInsightActions: { stage }, conversationHistory: {
            captureSources: async () => ({ isCurrent: () => true, includes: () => true }),
            search: async () => ({ kind: 'conversation-search', mode: 'topic', coverage: { state: 'complete' },
                matches: [{ conversationId: 'previous', updatedAt: '2026-12-01', sourceScope: 'combined', turnIndex: 0,
                    message: { messageId: previous.messageId, role: 'user', contentHash: previous.contentHash,
                        observedAt: '2026-12-01', turnIndex: 0, hostKind: 'ordinary_user_statement',
                        snippet: '上次交接在等接口资料', relation: 'match' }, neighbors: [] }] }),
        } });
        const service = new ChatService(plugin as unknown as ConstructorParameters<typeof ChatService>[0]);
        try {
            const delivered = { claimId: 'claim-delivered', revisionId: 'rev-delivered' };
            const unused = { claimId: 'claim-not-mentioned', revisionId: 'rev-not-mentioned' };
            await service.streamLLM('这次交接在等另一组确认，请更新排期。', jest.fn(), undefined, [{
                role: 'assistant', content: '上次审批需要等待。',
                inputLineage: completeInputLineage([{ kind: 'personal', source: { state: 'identified', mode: 'governed',
                    revisions: [delivered, unused] } }]),
                memoryMetadata: { hasMemoryContent: true, allowedMemorySourcePaths: [], insightMentions: [delivered] },
            }, { role: 'user', content: '这次不用留缓冲。', inputLineage: completeInputLineage([{ kind: 'user-text', messageId: 'intervening' }]) }], {
                conversationId: 'current', memoryMode: 'auto',
                runSourceSelection: { schemaVersion: 1, scope: 'combined', selectionId: 'combined', userMessageId: 'current-user' },
            });
        } finally { service.dispose(); }
        expect(JSON.stringify(model.bindTools.mock.calls)).toContain('manage_agent_insight');
        expect(requests[0]).toContain('rev-delivered');
        expect(requests[0]).not.toContain('rev-not-mentioned');
        expect(requests[0]).toContain('use search_conversations');
        expect(requests[2]).toContain('上次交接在等接口资料');
        expect(requests[3]).toContain('host_verifies_after_completed_turn');
        expect(stage).toHaveBeenCalledWith(expect.objectContaining({
            toolCallId: 'propose-from-both',
            binding: expect.objectContaining({ conversationId: 'current', userMessageId: 'current-user' }),
            proposal: expect.objectContaining({ evidence: expect.arrayContaining([expect.objectContaining({ current: true })]) }),
            inputLineage: { schemaVersion: 1, completeness: 'complete',
                dependencies: expect.arrayContaining([previous, { kind: 'user-text', messageId: 'current-user' }]) },
        }));
    });
    it.each([
        { epochChanged: false, pressure: false }, { epochChanged: true, pressure: false },
        { epochChanged: false, pressure: true }, { epochChanged: true, pressure: true },
    ])('B157 revalidates only bound finite status after pathless observations across persisted reopen (epoch changed: $epochChanged; summary pressure: $pressure)', async ({ epochChanged, pressure }) => {
        let cycle = 0;
        let epoch = 'b157-original-source-epoch';
        const requests: string[] = [];
        const model = { bindTools: jest.fn(() => model), stream: async function* (input: unknown) {
            requests.push(JSON.stringify(input));
            if (cycle++ === 0) yield { tool_call_chunks: [{ id: 'b157-empty-search', index: 0, name: 'search_vault_metadata',
                args: JSON.stringify({ query: 'NO_HITS_SCOPE_SENTINEL' }) }],
                response_metadata: { finish_reason: 'tool_calls' as const } };
            else if (cycle === 2) yield { tool_call_chunks: [{ id: 'b157-image-call', index: 0, name: 'create_image',
                args: JSON.stringify({ prompt: 'Synthetic landscape', operation: 'generate' }) }],
                response_metadata: { finish_reason: 'tool_calls' as const } };
            else yield { content: 'The request was accepted.', response_metadata: { finish_reason: 'stop' as const } };
        } };
        mockCreateChatModel.mockResolvedValue(model);
        const plugin = createPlugin();
        Object.assign(plugin, { getMemoryEvidenceEpoch: () => epoch });
        const service = new ChatService(plugin as unknown as ConstructorParameters<typeof ChatService>[0]);
        const events: CanonicalAgentEvent[] = [];
        const submit = jest.fn(async () => ({ taskId: 'b157-image-task' }));
        try {
            await service.streamLLM('@CreateImage Synthetic landscape', jest.fn(), undefined, [], {
                memoryMode: 'skip-memory', conversationId: 'b157-conversation',
                runSourceSelection: { schemaVersion: 1, scope: 'notes', selectionId: 'selection-1', userMessageId: 'b157-user' },
                createImage: { conversationId: 'b157-conversation', stableMessageId: 'b157-message', operationId: 'b157-op', submit },
                onLifecycleEvent: event => events.push(event),
            });
        } finally { service.dispose(); }
        const messages = events.flatMap(event => event.type === 'message_end' ? [event.message] : []);
        const canonical = createPaAgentPersistedTurn({ runId: events[0].runId, turnId: events[0].turnId, messages });
        expect(canonical.actionStates?.[0]).toMatchObject({ phase: 'accepted', operationId: 'b157-image-task' });
        expect(canonical.actionStates?.[0].inputLineage.dependencies).toEqual(expect.arrayContaining([
            expect.objectContaining({ kind: 'run-notes-observation', sourceEpoch: epoch }),
        ]));
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store });
        await store.appendTurn(manager.serializeTurn({ kind: 'history', user: { role: 'user', content: '@CreateImage Synthetic landscape',
            hostProvenance: { version: 1, kind: 'ordinary_user_statement', messageId: 'b157-user' },
            runSourceSelection: { schemaVersion: 1, scope: 'notes', selectionId: 'selection-1', userMessageId: 'b157-user' },
            inputLineage: completeInputLineage([{ kind: 'user-text', messageId: 'b157-user' }]) },
            assistant: { role: 'assistant', content: 'Accepted.', canonicalTurn: canonical } }, 'b157-conversation', 0));
        if (pressure) for (let index = 0; index < 10; index++) await store.appendTurn(manager.serializeTurn({ kind: 'history',
            user: { role: 'user', content: `Keep the offline requirement ${index}. ${Array.from({ length: 50 }, (_, row) => `Neutral historical sample ${index}:${row}.`).join(' ')}`,
                hostProvenance: { version: 1, kind: 'ordinary_user_statement', messageId: `b157-background-${index}` },
                inputLineage: completeInputLineage([{ kind: 'user-text', messageId: `b157-background-${index}` }]) },
            assistant: { role: 'assistant', content: `Acknowledged offline requirement ${index}.`,
                inputLineage: completeInputLineage([{ kind: 'user-text', messageId: `b157-background-${index}` }]) },
        }, 'b157-conversation', index + 1));
        const reopenManager = new ChatHistoryManager({ store });
        const reopened = (await store.getTurns('b157-conversation')).flatMap(turn => {
            const restored = reopenManager.deserializeTurn(turn); return [restored.userMessage, restored.assistantMessage];
        });
        if (epochChanged) epoch = 'b157-revoked-source-epoch';
        const auxiliaryRequests: PaAgentSummaryRequest['messages'][] = [];
        if (pressure) mockCreateChatModel.mockImplementation(async temperature => {
            if (temperature !== 0) return model;
            return { invoke: jest.fn(async (input: PaAgentSummaryRequest['messages']) => {
                auxiliaryRequests.push(input);
                const payload = JSON.parse(input[1].content);
                return { content: JSON.stringify({ goals: [], constraints: [{ text: 'Keep the offline requirement.',
                    sourceMessages: [payload.sourceMessages[0].index] }], decisions: [], completed: [], open_questions: [], facts: [] }),
                    response_metadata: { finish_reason: 'stop' as const } };
            }) };
        });
        const newService = new ChatService(plugin as unknown as ConstructorParameters<typeof ChatService>[0]);
        if (pressure) enableSummaryPressure();
        const before = requests.length;
        const summaryFailures: string[] = [];
        const summarizer = (newService as unknown as { contextSummarizer: PaAgentContextSummarizer }).contextSummarizer;
        const prepare = summarizer.prepareHistory.bind(summarizer);
        const observe = pressure ? jest.spyOn(summarizer, 'prepareHistory').mockImplementation(input => {
            const plan = planHistoryContext(input.history, input.historyBudgetChars);
            expect(formatHistoryMessages(input.history).length).toBeGreaterThan(input.historyBudgetChars);
            expect(plan.mode).toBe('summarized');
            const covered = input.history.slice(0, plan.coveredMessages);
            const host = buildPaAgentDeterministicActionSummary(projectPaAgentRetainedActionFacts(covered), covered);
            const free = { goals: [], constraints: [{ text: 'Keep the offline requirement.', sourceMessages: [3] }],
                decisions: [], completed: [], open_questions: [], facts: [] };
            const combined = Object.fromEntries(Object.keys(free).map(field => [field,
                [...free[field as keyof typeof free], ...host[field as keyof typeof host]]]));
            expect(JSON.stringify(combined).length).toBeLessThanOrEqual(plan.summaryMaxChars);
            return prepare({ ...input, invoke: async (request, signal) => {
                try { return await input.invoke(request, signal); }
                catch (error) { summaryFailures.push((error as Error).message); throw error; }
            } });
        }) : undefined;
        try {
            const outcome = await newService.streamLLM('Explain the image request.', jest.fn(), undefined,
                reopened, { memoryMode: 'skip-memory', conversationId: 'b157-conversation',
                    ...(pressure ? { historyBudgetChars: 3000 } : {}),
                    runSourceSelection: { schemaVersion: 1, scope: 'notes', selectionId: 'selection-2', userMessageId: 'b157-followup' } })
                .then(() => undefined, error => error);
            expect(summaryFailures).toEqual([]);
            expect(outcome).toBeUndefined();
        } finally { observe?.mockRestore(); newService.dispose(); }
        expect(requests.length).toBeGreaterThan(before);
        if (epochChanged) expect(requests[before]).not.toContain('b157-image-task');
        else {
            expect(requests[before]).toContain('b157-image-task');
            expect(requests[before]).toContain('accepted');
        }
        expect(requests[before]).not.toContain('NO_HITS_SCOPE_SENTINEL');
        if (pressure) {
            expect(auxiliaryRequests.length).toBeGreaterThan(0);
            for (const input of auxiliaryRequests) {
                expect(input.map(message => message.role)).toEqual(['system', 'user', 'user']);
                const free = JSON.parse(input[1].content), reference = JSON.parse(input[2].content);
                expect(free).not.toHaveProperty('retainedActionFacts');
                expect(reference).toMatchObject({ sourceKind: 'retained_action_facts', purpose: 'read_only_reference' });
                expect(JSON.stringify(input)).not.toContain('NO_HITS_SCOPE_SENTINEL');
                if (epochChanged) expect(JSON.stringify(input)).not.toContain('b157-image-task');
                else expect(reference.retainedActionFacts).toEqual(expect.arrayContaining([expect.objectContaining({
                    actionStates: [expect.objectContaining({ operationId: 'b157-image-task', phase: 'accepted' })],
                })]));
            }
        }
        expect(submit).toHaveBeenCalledTimes(1);
        await store.dispose();
    });
    it('passes the raw user text separately from app-owned prompt instructions', async () => {
        const plugin = createPlugin();
        const service = new ChatService(plugin as unknown as ConstructorParameters<typeof ChatService>[0]);
        const stream = jest.spyOn(PaAgentRuntime.prototype, 'streamTurn').mockResolvedValue(undefined);
        const runSourceSelection = Object.freeze({ schemaVersion: 1 as const, scope: 'notes' as const,
            selectionId: 'conversation:selection:1', userMessageId: 'stable-message' });
        try {
            await service.streamLLM('只用当前笔记', jest.fn(), undefined, [], {
                userText: '只用当前笔记',
                runSourceSelection,
                commandGuidance: 'App image instruction',
            });
            expect(stream).toHaveBeenCalledWith(expect.objectContaining({
                prompt: '只用当前笔记', userText: '只用当前笔记',
                commandGuidance: 'App image instruction', runSourceSelection,
            }));
        } finally {
            stream.mockRestore();
            service.dispose();
        }
    });

    it('executes a real Memory tool with one raw request identity and explicit temporal input', async () => {
        let modelTurn = 0;
        const model = {
            bindTools: jest.fn(() => model),
            stream: jest.fn(async function* () {
                if (modelTurn++ === 0) {
                    yield { tool_call_chunks: [{ index: 0, id: 'memory-source-identity', name: 'search_memory',
                        args: JSON.stringify({ query: '不要限定最近30天的项目记录', temporal: 'none' }) }],
                        response_metadata: { finish_reason: 'tool_calls' as const } };
                } else {
                    yield { content: 'The structured Memory evidence was returned.',
                        response_metadata: { finish_reason: 'stop' as const } };
                }
            }),
        };
        mockCreateChatModel.mockResolvedValue(model);
        const boundarySignals: AbortSignal[] = [];
        const boundaryInvocations: unknown[] = [];
        const searchSpy = jest.spyOn(MemorySearchTool.prototype, 'search').mockImplementation(async (
            query: string,
            signal?: AbortSignal,
        ) => {
            expect(query).toBe('不要限定最近30天的项目记录');
            if (signal) boundarySignals.push(signal);
            boundaryInvocations.push(getMemorySearchInvocation(signal));
            return {
                usedMemory: true,
                query,
                documents: [{
                    content: 'synthetic structured Memory evidence',
                    score: 1,
                    source: { path: 'notes/structured.md', chunkIndex: 0, score: 1 },
                }],
                sources: [{ path: 'notes/structured.md', chunkIndex: 0, score: 1 }],
                candidates: [],
                hasAnswerableContent: true,
                memoryEvidenceState: 'evidence',
                rerankVerdict: 'relevant',
                needsMoreEvidence: false,
            };
        });
        const plugin = createPlugin();
        (plugin.memorySearch.ensureReadyForChat as jest.Mock).mockImplementation(async () => ({
            decision: 'use-memory' as const,
        }));
        const service = new ChatService(plugin as unknown as ConstructorParameters<typeof ChatService>[0]);
        const rawUserText = '@Writing 请查找不要限定最近30天的项目记录';
        const events: CanonicalAgentEvent[] = [];
        const commandInvocation: PaAgentCommandInvocation = {
            definition: paAgentWritingCommandDefinition,
            conversationId: 'command-conversation',
            stableMessageId: 'command-message',
            activation: { kind: 'typed-token', token: '@Writing' },
        };
        try {
            await service.streamLLM(
                '请查找不要限定最近30天的项目记录',
                jest.fn(),
                undefined,
                [],
                {
                    userText: rawUserText,
                    conversationId: commandInvocation.conversationId,
                    runSourceSelection: {
                        schemaVersion: 1,
                        scope: 'notes',
                        selectionId: 'command-selection',
                        userMessageId: commandInvocation.stableMessageId,
                    },
                    commandInvocation,
                    commandGuidance: 'APP_OWNED_WRITING_TEMPLATE',
                    memoryMode: 'auto',
                    onLifecycleEvent: event => events.push(event),
                },
            );
            expect(searchSpy).toHaveBeenCalledTimes(1);
            expect(boundaryInvocations[0]).toMatchObject({
                mode: 'standard',
                temporalIntent: 'none',
            });
            expect(events.some(event => event.type === 'tool_execution_end'
                && event.toolName === 'search_memory'
                && event.outcome === 'success')).toBe(true);
            expect(JSON.stringify(events)).not.toContain('source_run_changed');
            expect(model.stream).toHaveBeenCalledTimes(2);
        } finally {
            searchSpy.mockRestore();
            service.dispose();
        }
    });

    it('correlates a declared command need with schemas actually bound to this provider request', async () => {
        const providerInputs: Array<Record<string, unknown>> = [];
        let dispatch = 0;
        const model = {
            bindTools: jest.fn(() => model),
            stream: jest.fn(async function* (input: Record<string, unknown>) {
                providerInputs.push(input);
                if (dispatch++ < 2) {
                    yield { tool_call_chunks: [{ index: 0, id: `memory-command-${dispatch}`, name: 'search_memory',
                        args: JSON.stringify({ query: 'project records' }) }],
                        response_metadata: { finish_reason: 'tool_calls' as const } };
                } else {
                    yield { content: 'No project evidence was found.',
                        response_metadata: { finish_reason: 'stop' as const } };
                }
            }),
        };
        mockCreateChatModel.mockResolvedValue(model);
        const plugin = createPlugin();
        (plugin.memorySearch.searchHybrid as jest.Mock).mockResolvedValue([] as never);
        const service = new ChatService(plugin as unknown as ConstructorParameters<typeof ChatService>[0]);
        const commandInvocation: PaAgentCommandInvocation = {
            definition: paAgentGhostCommandDefinition,
            conversationId: 'command-conversation',
            stableMessageId: 'command-message',
            activation: { kind: 'typed-token', token: '@blog2ghost' },
        };
        try {
            await service.streamLLM(
                '@blog2ghost discuss the current note',
                jest.fn(),
                undefined,
                [],
                {
                    userText: '@blog2ghost discuss the current note',
                    conversationId: commandInvocation.conversationId,
                    runSourceSelection: {
                        schemaVersion: 1,
                        scope: 'notes',
                        selectionId: 'command-selection',
                        userMessageId: commandInvocation.stableMessageId,
                    },
                    commandInvocation,
                    commandGuidance: 'APP_OWNED_GHOST_TEMPLATE',
                    memoryMode: 'auto',
                    ghostPublishing: {
                        conversationId: commandInvocation.conversationId,
                        stableMessageId: commandInvocation.stableMessageId,
                        submit: jest.fn(async () => ({ status: 'prepared' as const, executionState: 'succeeded' as const, operationId: 'ghost-operation' })),
                    },
                },
            );
        } finally {
            service.dispose();
        }

        expect(providerInputs.length).toBeGreaterThan(0);
        expect(JSON.stringify(providerInputs[0])).toContain(
            'Declared capability prepare_ghost_post is currently admitted and exportable',
        );
    });

    it('records startup lease failure before a runtime exists without changing the rejection', async () => {
        const failure = new Error('startup admission failed');
        const recorder = { captureId: 'capture-startup', enabled: () => true, bindRun: jest.fn(), observe: jest.fn(), finish: jest.fn() };
        const base = createPlugin({ agentRunCoordinator: {
            acquireChatLease: async () => { throw failure; },
            acquirePageletTurnLease: async () => ({ release: jest.fn() }),
        } });
        const plugin = { ...base, settings: { ...base.settings, debug: true }, agentDebug: {
            startRun: jest.fn<(input: { conversationId?: string; prompt: string; provider: string; model: string }) => typeof recorder>(() => recorder),
        } };
        const service = new ChatService(plugin as unknown as ConstructorParameters<typeof ChatService>[0]);
        const references: Array<{ captureId: string; nodeId?: string; turnId?: string; messageId?: string }> = [];
        await expect(service.streamLLM('inspect startup', jest.fn(), undefined, [], {
            conversationId: 'conversation',
            onDebugReference: reference => references.push(reference),
        })).rejects.toBe(failure);
        expect(references).toEqual([{ captureId: 'capture-startup' }]);
        expect(plugin.agentDebug.startRun).toHaveBeenCalledWith(expect.objectContaining({ conversationId: 'conversation', prompt: 'inspect startup' }));
        expect(recorder.bindRun).not.toHaveBeenCalled();
        expect(recorder.observe).toHaveBeenCalledWith(expect.objectContaining({ phase: 'chat_startup_lease:error', status: 'failed' }));
        expect(recorder.finish).toHaveBeenCalledWith('failed', expect.objectContaining({ message: 'startup admission failed' }));
        expect(mockCreateChatModel).not.toHaveBeenCalled();
        service.dispose();
    });

    it('keeps Agent delivery unchanged when the optional Debug recorder fails', async () => {
        const fail = () => { throw new Error('Debug unavailable'); };
        const base = createPlugin();
        const plugin = { ...base, settings: { ...base.settings, debug: true }, agentDebug: { startRun: () => ({
            captureId: 'broken-recorder', enabled: () => true, bindRun: fail, observe: fail, finish: fail,
        }) } };
        mockCreateChatModel.mockResolvedValue(createStreamModel('Business answer.'));
        const service = new ChatService(plugin as unknown as ConstructorParameters<typeof ChatService>[0]);
        const output: string[] = [];
        await service.streamLLM('hello', chunk => output.push(chunk));
        expect(output.join('')).toContain('Business answer.');
        expect(mockCreateChatModel).toHaveBeenCalledTimes(1);
        service.dispose();
    });

    it.each([true, false])('forwards real capture and answer identities independently of the payload gate: %s', async enabled => {
        const recorder = { captureId: 'capture-real-answer', enabled: () => enabled,
            bindRun: jest.fn(), observe: jest.fn(), finish: jest.fn() };
        const base = createPlugin();
        const plugin = { ...base, settings: { ...base.settings, debug: enabled }, agentDebug: {
            startRun: () => recorder,
        } };
        mockCreateChatModel.mockResolvedValue(createStreamModel('Business answer.'));
        const service = new ChatService(plugin as unknown as ConstructorParameters<typeof ChatService>[0]);
        const references: Array<{ captureId: string; nodeId?: string; turnId?: string; messageId?: string }> = [];
        const output: string[] = [];
        await service.streamLLM('hello', chunk => output.push(chunk), undefined, [], {
            conversationId: 'conversation',
            onDebugReference: reference => references.push(reference),
        });
        expect(output.join('')).toContain('Business answer.');
        expect(references).toHaveLength(2);
        expect(references[0]).toEqual({ captureId: 'capture-real-answer' });
        expect(references[1]).toMatchObject({
            captureId: 'capture-real-answer',
            turnId: expect.any(String),
            messageId: expect.any(String),
            nodeId: expect.any(String),
        });
        service.dispose();
    });

    it('reads the current note without a source declaration round', async () => {
        const prompt = '请读取当前笔记并解释';
        const file = { path: 'notes/current.md', name: 'current.md', basename: 'current', extension: 'md',
            stat: { mtime: 1, ctime: 1, size: 19 } };
        const editor = { getValue: jest.fn(() => 'Source note evidence'), getSelection: () => '',
            lineCount: () => 1, getLine: () => 'Source note evidence', getCursor: () => ({ line: 0, ch: 0 }) };
        const plugin = createPlugin({ markdownFiles: [file], activeMarkdownView: { file, editor },
            fileContents: { [file.path]: 'Source note evidence' } });
        const requests: Array<{ tools: string[]; input?: string }> = [];
        mockCreateChatModel.mockImplementation(async () => {
            const turn = requests.length;
            const request: typeof requests[number] = { tools: [] };
            requests.push(request);
            const model = {
                bindTools: (schemas: Array<{ function: { name: string } }>) => {
                    request.tools = schemas.map(schema => schema.function.name); return model;
                },
                stream: async function* (input: unknown) {
                    request.input = JSON.stringify(input);
                    if (turn === 0) {
                        expect(editor.getValue).not.toHaveBeenCalled();
                        yield { content: '', tool_call_chunks: [
                            { id: 'read-current', index: 0, name: 'get_current_note_context', args: '{"mode":"full"}' },
                        ], response_metadata: { finish_reason: 'tool_calls' as const } };
                    } else {
                        yield { content: 'Answer based on Source note evidence.',
                            response_metadata: { finish_reason: 'stop' as const } };
                    }
                },
            };
            return model;
        });
        const service = new ChatService(plugin as unknown as ConstructorParameters<typeof ChatService>[0]);
        const events: CanonicalAgentEvent[] = [];
        try {
            await service.streamLLM(prompt, jest.fn(), undefined, [], { memoryMode: 'skip-memory',
                onLifecycleEvent: event => events.push(event) });
        } finally { service.dispose(); }
        expect(requests).toHaveLength(2);
        expect(requests[0].tools).not.toContain('declare_source_scope');
        expect(requests[0].tools).toContain('get_current_note_context');
        expect(editor.getValue).toHaveBeenCalled();
        expect(requests[1].input).toContain('Source note evidence');
        expect(events.filter(event => event.type === 'tool_execution_end' && event.outcome === 'success'))
            .toHaveLength(1);
    });

    it('passes actual answer lineage to create_image and keeps its durable source receipt across context reset', async () => {
        const file = { path: 'notes/image-source.md', name: 'image-source.md', basename: 'image-source',
            extension: 'md', stat: { mtime: 1, ctime: 1, size: 18 } };
        const editor = { getValue: jest.fn(() => 'IMAGE_SOURCE_SENTINEL'), getSelection: () => '',
            lineCount: () => 1, getLine: () => 'IMAGE_SOURCE_SENTINEL', getCursor: () => ({ line: 0, ch: 0 }) };
        const plugin = createPlugin({ markdownFiles: [file], activeMarkdownView: { file, editor },
            fileContents: { [file.path]: 'IMAGE_SOURCE_SENTINEL' } });
        let turn = 0;
        const model = {
            bindTools: jest.fn(() => model),
            stream: async function* () {
                const currentTurn = turn++;
                if (currentTurn === 0) {
                    yield { content: '', tool_call_chunks: [{
                        id: 'read-image-source', index: 0, name: 'get_current_note_context',
                        args: '{"mode":"full"}',
                    }], response_metadata: { finish_reason: 'tool_calls' as const } };
                } else if (currentTurn === 1) {
                    yield { content: '', tool_call_chunks: [{
                        id: 'create-from-source', index: 0, name: 'create_image',
                        args: JSON.stringify({ prompt: 'IMAGE_SOURCE_SENTINEL', operation: 'generate' }),
                    }], response_metadata: { finish_reason: 'tool_calls' as const } };
                } else {
                    yield { content: 'Image request accepted.',
                        response_metadata: { finish_reason: 'stop' as const } };
                }
            },
        };
        mockCreateChatModel.mockResolvedValue(model);
        const service = new ChatService(plugin as unknown as ConstructorParameters<typeof ChatService>[0]);
        const submit = jest.fn(async (
            _input: unknown, _sourceCurrent?: () => boolean, _lineage?: unknown, _receipt?: () => boolean,
        ) => ({ taskId: 'scoped-image-task' }));
        await service.streamLLM('Create an image from this note', jest.fn(), undefined, [], {
            conversationId: 'conversation-image', memoryMode: 'skip-memory',
            createImage: { conversationId: 'conversation-image', stableMessageId: 'message-image',
                operationId: 'operation-image', submit },
        });
        expect(submit).toHaveBeenCalledTimes(1);
        const submitCall = submit.mock.calls[0] as [
            unknown, (() => boolean) | undefined, unknown, (() => boolean) | undefined,
        ];
        const requestLineage = submitCall[2] as { dependencies: unknown[] };
        expect(requestLineage?.dependencies).toEqual(expect.arrayContaining([
            expect.objectContaining({ kind: 'vault', path: file.path, via: 'note' }),
        ]));
        const receipt = submitCall[3]!;
        expect(receipt()).toBe(true);

        service.resetContext();
        expect(receipt()).toBe(true);
        (plugin.app.vault.getAbstractFileByPath as jest.Mock)
            .mockReturnValue({ ...file, stat: { ...file.stat, mtime: 2 } });
        expect(receipt()).toBe(false);
        service.dispose();
    });

    it.each(['vault source', 'unknown reused prompt'] as const)(
        'rejects an ineligible first image request in a Web-only run before model dispatch',
        async kind => {
            const plugin = createPlugin();
            const service = new ChatService(plugin as unknown as ConstructorParameters<typeof ChatService>[0]);
            const lineage = kind === 'vault source'
                ? completeInputLineage([{ kind: 'vault', path: 'notes/private.md', via: 'note' }])
                : unknownInputLineage();
            await expect(service.streamLLM('Create an image', jest.fn(), undefined, [], {
                memoryMode: 'skip-memory',
                inputLineage: lineage,
                runSourceSelection: {
                    schemaVersion: 1, scope: 'web', selectionId: 'web-only',
                    userMessageId: 'user-image',
                },
            })).rejects.toThrow('Image request source scope rejected before provider dispatch');
            expect(mockCreateChatModel).not.toHaveBeenCalled();
            service.dispose();
        },
    );

    it('keeps actual attachment ancestry in an image receipt even when the request has no input refs', async () => {
        const attachmentRef = { assetId: 'attachment-one', contentHash: 'a'.repeat(64) };
        let currentAttachment: typeof attachmentRef | undefined = attachmentRef;
        const imageAssetService = {
            verify: jest.fn(async (
                ref: { assetId: string; contentHash: string },
                _purpose?: unknown, _admission?: unknown,
            ) => ({
                isCurrent: () => currentAttachment === attachmentRef
                    && ref.assetId === attachmentRef.assetId
                    && ref.contentHash === attachmentRef.contentHash,
            })),
        };
        const historicalUser: ChatMessage = {
            role: 'user', content: 'Use source.png as the visual source',
            hostProvenance: { version: 1, messageId: 'attachment-owner', kind: 'ordinary_user_statement' },
            images: [{ ref: attachmentRef, label: 'source.png', ordinal: 1 }],
            inputLineage: completeInputLineage([{ kind: 'attachment',
                ownerMessageId: 'attachment-owner', ref: attachmentRef }]),
        };
        let turn = 0;
        const model = {
            bindTools: jest.fn(() => model),
            stream: async function* () {
                if (turn++ === 0) {
                    yield { content: '', tool_call_chunks: [{
                        id: 'create-from-attachment', index: 0, name: 'create_image',
                        args: JSON.stringify({ prompt: 'DERIVED_FROM_ATTACHMENT', operation: 'generate' }),
                    }], response_metadata: { finish_reason: 'tool_calls' as const } };
                } else {
                    yield { content: 'The image request was accepted.',
                        response_metadata: { finish_reason: 'stop' as const } };
                }
            },
        };
        mockCreateChatModel.mockResolvedValue(model);
        const plugin = createPlugin();
        const service = new ChatService(createPlugin() as unknown as ConstructorParameters<typeof ChatService>[0]);
        const submit = jest.fn(async (
            _input: unknown, _sourceCurrent?: () => boolean, _lineage?: unknown, _receipt?: () => boolean,
        ) => ({ taskId: 'attachment-image-task' }));
        await service.streamLLM('Create an image like the historical attachment', jest.fn(), undefined, [historicalUser], {
            conversationId: 'conversation-attachment-image', memoryMode: 'skip-memory',
            runSourceSelection: {
                schemaVersion: 1, scope: 'notes', selectionId: 'attachment-notes',
                userMessageId: 'image-user',
            },
            imageAssetService: imageAssetService as never,
            createImage: { conversationId: 'conversation-attachment-image', stableMessageId: 'message-attachment-image',
                operationId: 'operation-attachment-image', submit },
        });

        expect(submit).toHaveBeenCalledTimes(1);
        expect((submit.mock.calls[0][0] as { referenceImageRefs?: string[] }).referenceImageRefs).toEqual([]);
        const submitCall = submit.mock.calls[0] as [
            unknown, (() => boolean) | undefined, unknown, (() => boolean) | undefined,
        ];
        const lineage = submitCall[2] as { dependencies: unknown[] };
        expect(lineage.dependencies).toEqual(expect.arrayContaining([
            expect.objectContaining({ kind: 'attachment', ref: attachmentRef }),
        ]));
        expect(imageAssetService.verify).toHaveBeenCalledWith(attachmentRef, 'provider', expect.anything());
        const receipt = submitCall[3]!;
        expect(receipt()).toBe(true);
        service.resetContext();
        expect(receipt()).toBe(true);
        currentAttachment = undefined;
        expect(receipt()).toBe(false);
        currentAttachment = { ...attachmentRef, contentHash: 'b'.repeat(64) };
        expect(receipt()).toBe(false);
        service.dispose();
    });

    it('does not bind a note-only image receipt to unrelated historical attachment validity', async () => {
        const file = { path: 'notes/note-only.md', name: 'note-only.md', basename: 'note-only',
            extension: 'md', stat: { mtime: 1, ctime: 1, size: 14 } };
        const editor = { getValue: jest.fn(() => 'NOTE-ONLY-SENTINEL'), getSelection: () => '',
            lineCount: () => 1, getLine: () => 'NOTE-ONLY-SENTINEL', getCursor: () => ({ line: 0, ch: 0 }) };
        const plugin = createPlugin({ markdownFiles: [file], activeMarkdownView: { file, editor },
            fileContents: { [file.path]: 'NOTE-ONLY-SENTINEL' } });
        const unrelatedRef = { assetId: 'unrelated-image', contentHash: 'c'.repeat(64) };
        let unrelatedCurrent = true;
        const imageAssetService = {
            verify: jest.fn(async () => ({ isCurrent: () => unrelatedCurrent })),
        };
        const history: ChatMessage[] = [{
            role: 'user', content: 'Earlier unrelated image request',
            hostProvenance: { version: 1, messageId: 'unrelated-owner', kind: 'ordinary_user_statement' },
            images: [{ ref: unrelatedRef, label: 'unrelated.png', ordinal: 1 }],
            inputLineage: completeInputLineage([{ kind: 'attachment',
                ownerMessageId: 'unrelated-owner', ref: unrelatedRef }]),
        }];
        let turn = 0;
        const model = {
            bindTools: jest.fn(() => model),
            stream: async function* () {
                const currentTurn = turn++;
                if (currentTurn === 0) {
                    yield { content: '', tool_call_chunks: [{
                        id: 'read-note-only', index: 0, name: 'get_current_note_context',
                        args: '{"mode":"full"}',
                    }], response_metadata: { finish_reason: 'tool_calls' as const } };
                } else if (currentTurn === 1) {
                    yield { content: '', tool_call_chunks: [{
                        id: 'create-note-only', index: 0, name: 'create_image',
                        args: JSON.stringify({ prompt: 'NOTE-ONLY-SENTINEL', operation: 'generate' }),
                    }], response_metadata: { finish_reason: 'tool_calls' as const } };
                } else {
                    yield { content: 'Image request accepted.',
                        response_metadata: { finish_reason: 'stop' as const } };
                }
            },
        };
        mockCreateChatModel.mockResolvedValue(model);
        const service = new ChatService(plugin as unknown as ConstructorParameters<typeof ChatService>[0]);
        const submit = jest.fn(async (
            _input: unknown, _sourceCurrent?: () => boolean, _lineage?: unknown, _receipt?: () => boolean,
        ) => ({ taskId: 'note-only-image-task' }));
        const noteOnlyLineage = completeInputLineage([{ kind: 'vault', path: file.path, via: 'note' }]);
        await service.streamLLM('Create an image from this note', jest.fn(), undefined, history, {
            conversationId: 'conversation-note-only-image', memoryMode: 'skip-memory',
            runSourceSelection: { schemaVersion: 1, scope: 'notes', selectionId: 'notes-image',
                userMessageId: 'note-image-user' },
            imageAssetService: imageAssetService as never,
            createImage: {
                conversationId: 'conversation-note-only-image', stableMessageId: 'message-note-only',
                operationId: 'operation-note-only', submit,
                resolveRequestLineage: () => noteOnlyLineage,
            },
        });

        expect(submit).toHaveBeenCalledTimes(1);
        const receipt = (submit.mock.calls[0] as unknown[])[3] as () => boolean;
        expect(receipt()).toBe(true);
        service.resetContext();
        unrelatedCurrent = false;
        expect(receipt()).toBe(true);
        service.dispose();
    });

    it.each(['desktop', 'mobile', 'unbound'] as const)('keeps Ghost preparation bound to its explicit desktop request (%s)', async mode => {
        (Platform as { isDesktop: boolean; isMobile: boolean }).isDesktop = mode !== 'mobile';
        (Platform as { isDesktop: boolean; isMobile: boolean }).isMobile = mode === 'mobile';
        let turn = 0;
        const model = {
            bindTools: jest.fn(() => model),
            stream: jest.fn(async function* () {
                if (mode === 'desktop' && turn++ === 0) {
                    yield { tool_call_chunks: [{ index: 0, id: 'ghost-prepare', name: 'prepare_ghost_post',
                        args: JSON.stringify({ intent: 'prepare' }) }],
                        response_metadata: { finish_reason: 'tool_calls' as const } };
                } else yield { content: 'Check the publishing card and preview before continuing.',
                    response_metadata: { finish_reason: 'stop' as const } };
            }),
        };
        mockCreateChatModel.mockResolvedValue(model);
        const service = new ChatService(createPlugin() as unknown as ConstructorParameters<typeof ChatService>[0]);
        const submit = jest.fn<import('../src/ai-services/chat-tool-types').GhostHostBinding['submit']>(async (_input, guard, validity) => {
            expect(guard.isCurrent()).toBe(true);
            expect(guard.isNoteDomainAllowed?.()).toBe(true);
            expect(validity()).toBe(true);
            return { status: 'prepared', executionState: 'succeeded', operationId: 'ghost-operation' };
        });
        const unregister = jest.spyOn(CapabilityRegistry.prototype, 'unregister');
        try {
            await service.streamLLM('@blog2ghost prepare the current note', jest.fn(), undefined, [], {
                conversationId: 'ghost-conversation', memoryMode: 'skip-memory',
                ...(mode !== 'unbound' ? { ghostPublishing: { conversationId: 'ghost-conversation', stableMessageId: 'ghost-message', submit } } : {}),
            });
            const names = ((model.bindTools as jest.Mock).mock.calls[0]?.[0] as Array<{ function?: { name?: string } }>)
                .map(tool => tool.function?.name);
            if (mode === 'desktop') {
                expect(names).toContain('prepare_ghost_post');
                expect(submit).toHaveBeenCalledTimes(1);
                expect(submit.mock.calls[0][0]).toEqual({ intent: 'prepare' });
                expect(unregister.mock.calls.some(([capability]) => capability.name === 'prepare_ghost_post')).toBe(true);
            } else {
                expect(names).not.toContain('prepare_ghost_post');
                expect(submit).not.toHaveBeenCalled();
            }
            const ordinaryModel = createStreamChunksModel([{ content: 'An ordinary answer.' }]);
            mockCreateChatModel.mockResolvedValue(ordinaryModel);
            await service.streamLLM('Explain the loaded blog2ghost skill.', jest.fn(), undefined, [], { memoryMode: 'skip-memory' });
            const ordinaryNames = ((ordinaryModel.bindTools as jest.Mock).mock.calls[0]?.[0] as Array<{ function?: { name?: string } }>)
                .map(tool => tool.function?.name);
            expect(ordinaryNames).not.toContain('prepare_ghost_post');
        } finally {
            unregister.mockRestore();
            service.dispose();
        }
    });

    it.each([
        { name: 'prepared', receipt: { status: 'prepared', executionState: 'succeeded', operationId: 'ghost-operation' },
            expected: ['ghost-operation', 'prepared', 'Open its publishing card to review'] },
        { name: 'needs attention', receipt: { status: 'needs_attention', executionState: 'failed', operationId: 'ghost-operation' },
            expected: ['ghost-operation', 'needs_attention', 'specific failure and advice'] },
        { name: 'outcome unknown', receipt: { status: 'outcome_unknown', executionState: 'acceptance_unknown', operationId: 'ghost-operation' },
            expected: ['ghost-operation', 'outcome_unknown', 'acceptance_unknown', 'ghost_preparation_outcome_unknown', 'allowedActions', 'retry', 'needs_user'] },
        { name: 'target missing', errorCode: 'target-missing',
            expected: ['unavailable', 'ghost_target_missing', 'not_started', 'correct_input'] },
        { name: 'target ambiguous', errorCode: 'target-ambiguous',
            expected: ['unavailable', 'ghost_target_ambiguous', 'not_started', 'correct_input'] },
        { name: 'source unauthorized', errorCode: 'source-unavailable',
            expected: ['unavailable', 'ghost_source_unavailable', 'not_started', 'needs_user'] },
    ])('projects the closed Ghost %s Host result into the next provider dispatch in one stream', async caseValue => {
        const targetPath = '0.unsorted/b153/Publishing.md';
        const plugin = createPlugin({
            markdownFiles: [{ path: targetPath, basename: 'Publishing' }],
            fileContents: { [targetPath]: 'Closed status fixture' },
        });
        let dispatch = 0;
        const providerInputs: unknown[] = [];
        const model = {
            bindTools: jest.fn(() => model),
            stream: jest.fn(async function* (input: unknown) {
                providerInputs.push(input);
                if (dispatch++ === 0) {
                    yield { tool_call_chunks: [{ index: 0, id: 'ghost-status', name: 'prepare_ghost_post',
                        args: JSON.stringify({ intent: 'prepare', name: 'Publishing' }) }],
                        response_metadata: { finish_reason: 'tool_calls' as const } };
                } else {
                    yield { content: 'Use the checked publishing card.',
                        response_metadata: { finish_reason: 'stop' as const } };
                }
            }),
        };
        mockCreateChatModel.mockResolvedValue(model);
        const service = new ChatService(plugin as unknown as ConstructorParameters<typeof ChatService>[0]);
        const submit = jest.fn<import('../src/ai-services/chat-tool-types').GhostHostBinding['submit']>(async () => {
            if (caseValue.errorCode) {
                const sourceUnavailable = caseValue.errorCode === 'source-unavailable';
                throw new GhostHostAdmissionError(sourceUnavailable ? 'source' : 'target', {
                    executionState: 'not_started',
                    recovery: { code: `ghost_${caseValue.errorCode.replace(/-/g, '_')}`,
                        allowedActions: [sourceUnavailable ? 'needs_user' : 'correct_input'] },
                });
            }
            return caseValue.receipt as never;
        });
        await service.streamLLM('@blog2ghost prepare Publishing', jest.fn(), undefined, [], {
            conversationId: 'ghost-conversation', memoryMode: 'skip-memory',
            inputLineage: completeInputLineage([
                { kind: 'user-text', messageId: 'ghost-user' },
                { kind: 'vault', path: targetPath, via: 'note' },
            ]),
            runSourceSelection: { schemaVersion: 1, scope: 'notes', selectionId: 'ghost-selection',
                userMessageId: 'ghost-user' },
            ghostPublishing: { conversationId: 'ghost-conversation', stableMessageId: 'ghost-message', submit },
        });

        expect(submit).toHaveBeenCalledTimes(1);
        expect(dispatch).toBe(2);
        const nextProviderInput = JSON.stringify(providerInputs[1]);
        for (const value of caseValue.expected) expect(nextProviderInput).toContain(value);
        expect(nextProviderInput).not.toContain('result_unknown');
        expect(nextProviderInput).not.toContain('No admitted observation');
        expect(nextProviderInput).not.toContain('PRIVATE_TARGET_ERROR');
        service.dispose();
    });

    it.each(['body', 'url', 'fact'] as const)(
        'rejects a Ghost result whose closed %s contract was tampered with before the next dispatch',
        async mutation => {
            const result = await runTamperedGhostResult(mutation);
            expect(result.submitCount).toBe(1);
            expect(result.wire).not.toContain('publication has not been confirmed');
            expect(result.wire).not.toContain('PRIVATE_BODY_SENTINEL');
            expect(result.wire).not.toContain('private.invalid');
        },
    );

    it('preserves the committed Ghost receipt after its ordinary source disappears before the next dispatch', async () => {
        const result = await runTamperedGhostResult('source');
        expect(result.submitCount).toBe(1);
        expect(result.wire).toContain('ghost-operation');
        expect(result.wire).toContain('This does not confirm publication.');
        expect(result.failure).toBeUndefined();
    });

    it.each(['attention-id', 'attention-no-id'] as const)(
        'rejects an attention result with %s inconsistent owned identity before the next provider projection',
        async mutation => {
            const result = await runTamperedGhostResult(mutation);
            expect(result.submitCount).toBe(1);
            expect(result.wire).not.toContain('forged-operation');
            expect(result.wire).not.toContain('Preparation needs attention.');
            expect(result.wire).not.toContain('ghost-operation');
        },
    );

    it('runs host-bound create_image without a vault source declaration and keeps completion asynchronous', async () => {
        let turn = 0;
        const modelInputs: Record<string, string>[] = [];
        const model = {
            bindTools: jest.fn(() => model),
            stream: jest.fn(async function* (input: Record<string, string>) {
                modelInputs.push(input);
                if (turn++ === 0) {
                    yield { tool_call_chunks: [{
                        index: 0, id: 'create-image-1', name: 'create_image',
                        args: JSON.stringify({ prompt: 'Watercolor bookstore', operation: 'generate' }),
                    }], response_metadata: { finish_reason: 'tool_calls' as const } };
                } else {
                    yield { content: 'The image request was accepted.',
                        response_metadata: { finish_reason: 'stop' as const } };
                }
            }),
        };
        mockCreateChatModel.mockResolvedValue(model);
        const plugin = createPlugin();
        const service = new ChatService(plugin as unknown as ConstructorParameters<typeof ChatService>[0]);
        const submit = jest.fn(async (_input: unknown) => ({ taskId: 'image-task-1' }));
        const events: CanonicalAgentEvent[] = [];

        await service.streamLLM('@CreateImage Watercolor bookstore', jest.fn(), undefined, [], {
            conversationId: 'conversation-1',
            createImage: {
                conversationId: 'conversation-1', stableMessageId: 'message-1', operationId: 'operation-1', submit,
            },
            onLifecycleEvent: event => events.push(event),
        });

        const exportedToolNames = ((model.bindTools as jest.Mock).mock.calls[0]?.[0] as Array<{ function?: { name?: string } }>)
            .map(tool => tool.function?.name);
        expect(exportedToolNames).not.toContain('create_image');
        expect(exportedToolNames).toContain('load_tools');
        expect(deferredNames(modelInputs[0])).toContain('create_image');
        expect(submit).toHaveBeenCalledTimes(1);
        expect((submit.mock.calls[0] as unknown[])[0]).toEqual({
            prompt: 'Watercolor bookstore', operation: 'generate', count: 1, referenceImageRefs: [],
        });
        const hostSubmitCall = submit.mock.calls[0] as unknown[];
        expect(hostSubmitCall[1]).toEqual(expect.any(Function));
        expect((hostSubmitCall[1] as () => boolean)()).toBe(true);
        expect(hostSubmitCall[2]).toMatchObject({ completeness: 'complete' });
        expect((hostSubmitCall[2] as InputLineage).dependencies.some(dependency => dependency.kind === 'vault')).toBe(false);
        expect(hostSubmitCall[3]).toEqual(expect.any(Function));
        expect((hostSubmitCall[3] as () => boolean)()).toBe(true);
        expect(events).toEqual(expect.arrayContaining([expect.objectContaining({
            type: 'tool_execution_end', toolName: 'create_image', outcome: 'success',
        })]));

        const ordinaryModel = createStreamChunksModel([{ content: 'A normal answer.' }]);
        mockCreateChatModel.mockResolvedValue(ordinaryModel);
        await service.streamLLM('Explain the image style.', jest.fn(), undefined, [], {
            conversationId: 'conversation-1',
        });
        const ordinaryToolNames = ((ordinaryModel.bindTools as jest.Mock).mock.calls[0]?.[0] as Array<{ function?: { name?: string } }>)
            .map(tool => tool.function?.name);
        expect(ordinaryToolNames).not.toContain('create_image');
    });

    it('shares one conversation summarizer across runtime turns and resets it for model identity changes', async () => {
        const plugin = createPlugin();
        const service = new ChatService(plugin as unknown as ConstructorParameters<typeof ChatService>[0]);
        const summarizer = (service as unknown as { contextSummarizer: PaAgentContextSummarizer }).contextSummarizer;
        const reset = jest.spyOn(summarizer, 'reset');
        const dispose = jest.spyOn(summarizer, 'dispose');
        const owners: unknown[] = [];
        const stream = jest.spyOn(PaAgentRuntime.prototype, 'streamTurn').mockImplementation(async function (this: PaAgentRuntime) {
            owners.push((this as unknown as { options: { contextSummarizer: unknown } }).options.contextSummarizer);
        });
        try {
            await service.streamLLM('first turn', jest.fn());
            await service.streamLLM('same conversation', jest.fn());
            expect(owners).toEqual([summarizer, summarizer]);
            expect(reset).not.toHaveBeenCalled();
            expect(dispose).not.toHaveBeenCalled();

            plugin.settings.apiToken = 'different-token';
            await service.streamLLM('same model', jest.fn());
            expect(reset).not.toHaveBeenCalled();
            plugin.settings.chatModelName = 'another-model';
            await service.streamLLM('new model', jest.fn());
            plugin.settings.baseURL = 'https://provider.example/v1';
            await service.streamLLM('new endpoint', jest.fn());
            plugin.settings.aiProvider = 'openai';
            await service.streamLLM('new provider', jest.fn());
            expect(reset).toHaveBeenCalledTimes(3);
            expect(owners.every((owner) => owner === summarizer)).toBe(true);
            service.resetContext();
            expect(reset).toHaveBeenCalledTimes(4);
            service.dispose();
            expect(dispose).toHaveBeenCalledTimes(1);
        } finally {
            stream.mockRestore();
            reset.mockRestore();
            dispose.mockRestore();
        }
    });

    it('passes main-answer context usage events through the ordinary Chat path', async () => {
        const plugin = createPlugin();
        const service = new ChatService(plugin as unknown as ConstructorParameters<typeof ChatService>[0]);
        const events: PaAgentContextUsageEvent[] = [];
        let runtimeOptions: Parameters<PaAgentRuntime['streamTurn']>[0] | undefined;
        const stream = jest.spyOn(PaAgentRuntime.prototype, 'streamTurn').mockImplementation(async function (
            this: PaAgentRuntime,
            options: Parameters<PaAgentRuntime['streamTurn']>[0],
        ) {
            runtimeOptions = options;
            options.onContextUsage?.({
                type: 'request_start',
                conversationId: 'conversation-1',
                runId: 'run-1',
                turnId: 'turn-1',
                messageId: 'message-1',
                attemptId: 'attempt-1',
                routeKey: 'qwen:qwen3.6-plus',
                route: {
                    provider: 'qwen',
                    model: 'qwen3.6-plus',
                    baseURL: plugin.settings.baseURL,
                },
                contextWindow: {
                    contextWindowTokens: 1_000_000,
                    windowSource: 'verified',
                },
                estimatedPromptTokens: 99,
                estimateMethod: 'cjk_text_and_serialized_schema',
            });
        });
        try {
            expect(service.getChatContextWindow()).toMatchObject({
                routeKey: 'qwen:qwen3.6-plus',
                contextWindowTokens: 200_000,
                windowSource: 'default',
            });
            await service.streamLLM('hello', jest.fn(), undefined, [], {
                conversationId: 'conversation-1',
                memoryMode: 'skip-memory',
                onContextUsage: event => events.push(event),
            });
        } finally {
            stream.mockRestore();
        }
        expect(events).toHaveLength(1);
        expect(events[0]).toMatchObject({
            type: 'request_start',
            conversationId: 'conversation-1',
            estimatedPromptTokens: 99,
        });
        plugin.settings.chatModelName = 'changed-model';
        runtimeOptions?.onContextUsage?.({
            type: 'request_success',
            conversationId: 'conversation-1',
            runId: 'run-1',
            turnId: 'turn-1',
            messageId: 'message-1',
            attemptId: 'attempt-1',
            routeKey: 'qwen:qwen3.6-plus',
            route: {
                provider: 'qwen',
                model: 'qwen3.6-plus',
                baseURL: plugin.settings.baseURL,
            },
            contextWindow: {
                contextWindowTokens: 1_000_000,
                windowSource: 'verified',
            },
            inputTokens: 12,
            measured: true,
        });
        expect(events).toHaveLength(1);
    });

    it('rejects stale startup after a conversation reset and releases its pending lease', async () => {
        let provideLease!: (lease: { release: () => void }) => void;
        const lease = new Promise<{ release: () => void }>((resolve) => { provideLease = resolve; });
        const release = jest.fn();
        const plugin = createPlugin({ agentRunCoordinator: {
            acquireChatLease: jest.fn(() => lease),
            acquirePageletTurnLease: async () => ({ release: jest.fn() }),
        } });
        const service = new ChatService(plugin as unknown as ConstructorParameters<typeof ChatService>[0]);
        const run = service.streamLLM('old conversation waiting to start', jest.fn());
        service.resetContext();
        provideLease({ release });
        await expect(run).rejects.toMatchObject({ name: 'AbortError' });
        expect(mockCreateChatModel).not.toHaveBeenCalled();
        expect(release).toHaveBeenCalledTimes(1);
        service.dispose();
    });

    it('uses the matching regional WebSearch MCP endpoint for DashScope-compatible base URLs', () => {
        expect(getBailianWebSearchEndpointForBaseURL('https://dashscope.aliyuncs.com/compatible-mode/v1')).toBe(BAILIAN_WEB_SEARCH_MCP_ENDPOINT);
        expect(getBailianWebSearchEndpointForBaseURL('https://dashscope-intl.aliyuncs.com/compatible-mode/v1/')).toBe(BAILIAN_INTL_WEB_SEARCH_MCP_ENDPOINT);
    });

    it('releases startup admission and reacquires the Chat lane for the physical Agent turn', async () => {
        const order: string[] = [];
        const model = createStreamModel('Hello.', () => order.push('model'));
        mockCreateChatModel.mockResolvedValue(model);
        const release = jest.fn(() => order.push('release'));
        let acquisition = 0;
        const coordinator: AgentRunCoordinatorPort = {
            acquireChatLease: jest.fn(async (signal?: AbortSignal) => {
                acquisition += 1;
                if (acquisition === 1) expect(signal).toBeUndefined();
                else expect(signal).toBeInstanceOf(AbortSignal);
                order.push('acquire');
                return { release };
            }),
            acquirePageletTurnLease: async () => ({ release: () => undefined }),
        };
        const plugin = createPlugin({ agentRunCoordinator: coordinator });
        const service = new ChatService(plugin as unknown as ConstructorParameters<typeof ChatService>[0]);

        await service.streamLLM('hello', jest.fn());

        expect(order).toEqual(['acquire', 'release', 'acquire', 'model', 'release']);
        expect(coordinator.acquireChatLease).toHaveBeenCalledTimes(2);
        expect(release).toHaveBeenCalledTimes(2);
    });

    it('keeps detached Memory owned by the run signal after normal runtime disposal', async () => {
        const planningModel = createStreamChunksModel([{
            tool_call_chunks: [{
                index: 0,
                id: 'memory-first-use',
                name: 'search_memory',
                args: JSON.stringify({ query: 'launch' }),
            }],
            response_metadata: { finish_reason: 'tool_calls' as const },
        }]);
        const finalModel = createStreamModel('Answer now.');
        mockCreateChatModel
            .mockResolvedValueOnce(planningModel)
            .mockResolvedValueOnce(finalModel);
        let ownerSignal: AbortSignal | undefined;
        const runController = new AbortController();
        const plugin = createPlugin({
            ensureReadyForChat: async (_query, _attemptSignal, preparationOwnerSignal) => {
                ownerSignal = preparationOwnerSignal;
                return { decision: 'answer-now' };
            },
        });
        const service = new ChatService(plugin as unknown as ConstructorParameters<typeof ChatService>[0]);

        await service.streamLLM('launch', jest.fn(), runController.signal);

        expect(ownerSignal).toBe(runController.signal);
        expect(ownerSignal?.aborted).toBe(false);
        runController.abort();
        expect(ownerSignal?.aborted).toBe(true);
    });

    it('releases the Chat lease when the run fails', async () => {
        const model = {
            bindTools: jest.fn(() => model),
            stream: jest.fn(() => ({
                [Symbol.asyncIterator]: () => ({
                    next: async () => {
                        throw new Error('stream failed');
                    },
                }),
            })),
            invoke: jest.fn(async () => {
                throw new Error('invoke failed');
            }),
        };
        mockCreateChatModel.mockResolvedValue(model);
        const release = jest.fn();
        const coordinator: AgentRunCoordinatorPort = {
            acquireChatLease: jest.fn(async () => ({ release })),
            acquirePageletTurnLease: async () => ({ release: () => undefined }),
        };
        const plugin = createPlugin({ agentRunCoordinator: coordinator });
        const service = new ChatService(plugin as unknown as ConstructorParameters<typeof ChatService>[0]);

        await expect(service.streamLLM('hello', jest.fn())).rejects.toThrow();

        expect(release).toHaveBeenCalledTimes(2);
    });

    it('releases the Chat lease when the active run is cancelled', async () => {
        const controller = new AbortController();
        const model = createStreamModel('unused', () => controller.abort());
        mockCreateChatModel.mockResolvedValue(model);
        const release = jest.fn();
        const coordinator: AgentRunCoordinatorPort = {
            acquireChatLease: jest.fn(async () => ({ release })),
            acquirePageletTurnLease: async () => ({ release: () => undefined }),
        };
        const plugin = createPlugin({ agentRunCoordinator: coordinator });
        const service = new ChatService(plugin as unknown as ConstructorParameters<typeof ChatService>[0]);

        await expect(service.streamLLM(
            'hello',
            jest.fn(),
            controller.signal,
        )).rejects.toMatchObject({ name: 'AbortError' });

        expect(release).toHaveBeenCalledTimes(2);
    });

    it('links the reserved-turn deadline signal to the provider transport', async () => {
        jest.useFakeTimers();
        try {
            let streamCall = 0;
            let firstProviderSignal: AbortSignal | undefined;
            const model = {
                bindTools: jest.fn(() => model),
                stream: jest.fn((_input: unknown, config?: { signal?: AbortSignal }) => {
                    streamCall += 1;
                    if (streamCall === 1) {
                        firstProviderSignal = config?.signal;
                        return {
                            async *[Symbol.asyncIterator]() {
                                await new Promise<void>((resolve) => {
                                    if (config?.signal?.aborted) {
                                        resolve();
                                        return;
                                    }
                                    config?.signal?.addEventListener('abort', () => resolve(), { once: true });
                                });
                                yield { content: '' };
                                yield { response_metadata: { finish_reason: 'stop' as const } };
                            },
                        };
                    }
                    return {
                        async *[Symbol.asyncIterator]() {
                            yield { content: 'Final answer.' };
                        },
                    };
                }),
                invoke: jest.fn(async () => ({ content: 'Fallback answer.' })),
            };
            mockCreateChatModel.mockImplementation(async (_temperature, requestOptions) => {
                const runtimeModel = {
                    bindTools: jest.fn(() => runtimeModel),
                    stream: (...args: Parameters<typeof model.stream>) => {
                        (requestOptions as { onProviderRequestStart?: () => void })
                            ?.onProviderRequestStart?.();
                        return model.stream(...args);
                    },
                    invoke: model.invoke,
                };
                return runtimeModel;
            });
            const runtime = createRuntime(createPlugin(), false, {
                skillContextProvider: null,
                maxWallClockMs: 100,
                finalizationReserveMs: 30,
            });
            const events: AgentEvent[] = [];

            const run = runtime.streamTurn({
                prompt: 'hello',
                memoryMode: 'auto',
                onEvent: (event) => events.push(event),
            });
            await flushMicrotasks(12);
            await jest.advanceTimersByTimeAsync(70);
            await run;

            expect(firstProviderSignal).toBeInstanceOf(AbortSignal);
            expect(firstProviderSignal?.aborted).toBe(true);
            expect(model.stream).toHaveBeenCalledTimes(2);
            expect(events.some((event) => event.kind === 'answer-complete')).toBe(true);
            expect(jest.getTimerCount()).toBe(0);
        } finally {
            jest.useRealTimers();
        }
    });

    it('keeps a staged Operations preview under ordinary reserve handling', async () => {
        jest.useFakeTimers();
        jest.setSystemTime(0);
        try {
            let streamCall = 0;
            let markAcknowledgementStarted!: () => void;
            const acknowledgementStarted = new Promise<void>((resolve) => {
                markAcknowledgementStarted = resolve;
            });
            const providerInputs: Array<Record<string, string>> = [];
            const boundToolNames: string[][] = [];
            const model = {
                bindTools: jest.fn((schemas: Array<{ function?: { name?: string } }>) => {
                    boundToolNames.push(schemas.flatMap((schema) => (
                        schema.function?.name ? [schema.function.name] : []
                    )));
                    return model;
                }),
                stream: jest.fn((input: Record<string, string>, config?: { signal?: AbortSignal }) => {
                    providerInputs.push(input);
                    streamCall += 1;
                    if (streamCall === 1) {
                        return {
                            async *[Symbol.asyncIterator]() {
                                yield {
                                    tool_call_chunks: [{
                                        index: 0,
                                        id: 'operations-near-soft-call',
                                        name: 'vault_create',
                                        args: JSON.stringify({
                                            mode: 'preview',
                                            path: '0.unsorted/near-soft.md',
                                            content: '# Near soft deadline',
                                        }),
                                    }],
                                    response_metadata: { finish_reason: 'tool_calls' as const },
                                };
                            },
                        };
                    }
                    if (streamCall === 2) {
                        markAcknowledgementStarted();
                        return {
                            async *[Symbol.asyncIterator]() {
                                await new Promise<void>((resolve) => {
                                    if (config?.signal?.aborted) {
                                        resolve();
                                        return;
                                    }
                                    config?.signal?.addEventListener('abort', () => resolve(), { once: true });
                                });
                                yield { content: '' };
                            },
                        };
                    }
                    return {
                        async *[Symbol.asyncIterator]() {
                            // A staged preview uses the ordinary finalization
                            // contract; an empty response is still incomplete.
                            yield { content: '' };
                            yield { response_metadata: { finish_reason: 'stop' as const } };
                        },
                    };
                }),
                invoke: jest.fn(async () => ({ content: '' })),
            };
            mockCreateChatModel.mockResolvedValue(model);
            const stageIntent = jest.fn(async (input: StageOperationsIntentInput) => (
                createPendingOperationsIntent(input)
            ));
            const runtime = createRuntime(createPlugin({ operationsAvailable: true }), false, {
                skillContextProvider: null,
                maxWallClockMs: 100,
                finalizationReserveMs: 30,
                operationsIntentController: { stageIntent },
                operationsIntentExecutor: jest.fn(async () => ({
                    intentId: 'unused', state: 'completed' as const, operations: [],
                })),
                operationsToolProvider: new OperationsToolProvider(),
            });
            const lifecycleEvents: CanonicalAgentEvent[] = [];

            const run = runtime.streamTurn({
                prompt: 'Create a note for this decision.',
                memoryMode: 'auto',
                onLifecycleEvent: (event) => lifecycleEvents.push(event),
            });
            await advanceFakeClockToStage(acknowledgementStarted, run);
            expect(streamCall).toBe(2);

            await jest.advanceTimersByTimeAsync(70);
            await run;

            expect(stageIntent).toHaveBeenCalledTimes(1);
            expect(streamCall).toBe(3);
            for (const input of providerInputs.slice(1)) {
                const messages = input.messages as unknown as Array<{ getType(): string; content: unknown }>;
                const human = messages.filter(message => message.getType() === 'human')
                    .map(message => String(message.content)).join('\n');
                expect(human).not.toContain('Do not call tools or claim that a write has completed.');
            }
            expect(boundToolNames[0]).toContain('load_tools');
            expect(deferredNames(providerInputs[0])).toEqual(expect.arrayContaining([
                'vault_create', 'vault_append', 'vault_process', 'frontmatter_update', 'vault_move',
            ]));
            expect(boundToolNames.length).toBeGreaterThanOrEqual(2);
            expect(String(providerInputs[1].tool_definitions)).toContain('vault_create');
            expect(String(providerInputs[2].tool_definitions))
                .toContain('No source, context or action tools are available in this finalization turn.');
            const end = lifecycleEvents.find((event) => event.type === 'agent_end');
            expect(end).toMatchObject({ status: 'incomplete', metadata: {
                reason: 'finalization_reserve_exhausted',
                diagnostics: expect.arrayContaining([expect.objectContaining({ type: 'assistant_empty_response' })]),
            } });
            expect(JSON.stringify(end?.metadata)).not.toContain('operations_intent_staged_acknowledgement');
            expect(jest.getTimerCount()).toBe(0);
            runtime.dispose();
        } finally {
            jest.useRealTimers();
        }
    });

    it('offers Memory with permitted Operations and completes a preview answer without a predicted-search warning', async () => {
        let streamCall = 0;
        const modelInputs: Record<string, string>[] = [];
        const model = {
            bindTools: jest.fn(() => model),
            stream: jest.fn(async function* (input: Record<string, string>) {
                modelInputs.push(input);
                streamCall += 1;
                if (streamCall === 1) {
                    yield {
                        tool_call_chunks: [{
                            index: 0,
                            id: 'operations-without-predicted-memory',
                            name: 'vault_create',
                            args: JSON.stringify({
                                mode: 'preview',
                                            path: '0.unsorted/unverified.md',
                                content: '# Unverified',
                            }),
                        }],
                        response_metadata: { finish_reason: 'tool_calls' as const },
                    };
                    return;
                }
                yield { content: 'The proposal is ready for review.',
                    response_metadata: { finish_reason: 'stop' as const } };
            }),
            invoke: jest.fn(async () => ({ content: '' })),
        };
        mockCreateChatModel.mockResolvedValue(model);
        const stageIntent = jest.fn(async (input: StageOperationsIntentInput) => (
            createPendingOperationsIntent(input)
        ));
        const plugin = createPlugin({ operationsAvailable: true });
        const runtime = createRuntime(plugin, false, {
            skillContextProvider: null,
            operationsIntentController: { stageIntent },
            operationsIntentExecutor: jest.fn(async () => ({
                intentId: 'unused', state: 'completed' as const, operations: [],
            })),
            operationsToolProvider: new OperationsToolProvider(),
        });
        const lifecycleEvents: CanonicalAgentEvent[] = [];

        const createNote = jest.fn();
        Object.assign(plugin.app.vault, { create: createNote });
        await runtime.streamTurn({
            prompt: 'Use Memory from my notes, then create a note for the verified result.',
            memoryMode: 'auto',
            onLifecycleEvent: (event) => lifecycleEvents.push(event),
        });

        expect(stageIntent).toHaveBeenCalledTimes(1);
        expect(model.stream).toHaveBeenCalledTimes(2);
        expect(plugin.vss.searchSimilarity).not.toHaveBeenCalled();
        expect(plugin.vss.searchHybrid).not.toHaveBeenCalled();
        const schemas = (model.bindTools.mock.calls as unknown as Array<[Array<{ function?: { name?: string } }>]>)[0][0];
        const schemaNames = schemas.map((schema) => schema.function?.name);
        expect(schemaNames).toContain('search_memory');
        expect(schemaNames).not.toContain('vault_create');
        expect(deferredNames(modelInputs[0])).toContain('vault_create');
        expect(await stageIntent.mock.results[0].value).toMatchObject({ state: 'pending' });
        expect(createNote).not.toHaveBeenCalled();
        expect(lifecycleEvents.find((event) => event.type === 'agent_end'))
            .toMatchObject({ status: 'completed' });
        expect(JSON.stringify(lifecycleEvents)).toContain('The proposal is ready for review.');
        runtime.dispose();
    });

    it('keeps a buffered staged Operations preview turn through the finalization reserve', async () => {
        jest.useFakeTimers();
        jest.setSystemTime(0);
        try {
            let streamCall = 0;
            let markAcknowledgementStarted!: () => void;
            let releaseAcknowledgement!: () => void;
            const acknowledgementStarted = new Promise<void>((resolve) => {
                markAcknowledgementStarted = resolve;
            });
            const acknowledgementReleased = new Promise<void>((resolve) => {
                releaseAcknowledgement = resolve;
            });
            const providerInputs: Array<Record<string, string>> = [];
            const boundToolNames: string[][] = [];
            let acknowledgementSignal: AbortSignal | undefined;
            mockCreateChatModel.mockImplementation(async (_temperature, requestOptions) => {
                const runtimeModel = {
                    bindTools: jest.fn((schemas: Array<{ function?: { name?: string } }>) => {
                        boundToolNames.push(schemas.flatMap((schema) => (
                            schema.function?.name ? [schema.function.name] : []
                        )));
                        return runtimeModel;
                    }),
                    stream: jest.fn((input: Record<string, string>, config?: { signal?: AbortSignal }) => {
                        (requestOptions as { onProviderRequestStart?: () => void })
                            ?.onProviderRequestStart?.();
                        providerInputs.push(input);
                        streamCall += 1;
                        if (streamCall === 1) {
                            return {
                                async *[Symbol.asyncIterator]() {
                                    yield {
                                        tool_call_chunks: [{
                                            index: 0,
                                            id: 'operations-buffered-empty-ack',
                                            name: 'vault_create',
                                            args: JSON.stringify({
                                                mode: 'preview',
                                            path: '0.unsorted/buffered-ack.md',
                                                content: '# Buffered acknowledgement',
                                            }),
                                        }],
                                        response_metadata: { finish_reason: 'tool_calls' as const },
                                    };
                                },
                            };
                        }
                        acknowledgementSignal = config?.signal;
                        markAcknowledgementStarted();
                        return {
                            async *[Symbol.asyncIterator]() {
                                await acknowledgementReleased;
                                yield { content: '' };
                            },
                        };
                    }),
                    invoke: jest.fn(async () => ({ content: '' })),
                };
                return runtimeModel;
            });
            const stageIntent = jest.fn(async (input: StageOperationsIntentInput) => (
                createPendingOperationsIntent(input)
            ));
            const runtime = createRuntime(createPlugin({ operationsAvailable: true }), false, {
                skillContextProvider: null,
                maxWallClockMs: 100,
                finalizationReserveMs: 30,
                providerResponseDelivery: 'buffered',
                operationsIntentController: { stageIntent },
                operationsIntentExecutor: jest.fn(async () => ({
                    intentId: 'unused', state: 'completed' as const, operations: [],
                })),
                operationsToolProvider: new OperationsToolProvider(),
            });
            const lifecycleEvents: CanonicalAgentEvent[] = [];

            const run = runtime.streamTurn({
                prompt: 'Create a note for this decision.',
                memoryMode: 'auto',
                onLifecycleEvent: (event) => lifecycleEvents.push(event),
            });
            await advanceFakeClockToStage(acknowledgementStarted, run);

            // The stage helper's 1 ms steps make setup duration fixture-relative.
            // Bind only the decision that matters: preparation finished before soft=70.
            expect(acknowledgementSignal?.aborted).toBe(false);
            expect(streamCall).toBe(2);
            expect(stageIntent).toHaveBeenCalledTimes(1);
            expect(Date.now()).toBeLessThan(70);

            // Exercise soft-deadline scheduling, then release the buffered
            // acknowledgement at absolute 75, after soft=70 and before hard=100.
            await jest.advanceTimersByTimeAsync(70 - Date.now());
            expect(Date.now()).toBe(70);
            expect(acknowledgementSignal?.aborted).toBe(false);
            await jest.advanceTimersByTimeAsync(5);
            expect(Date.now()).toBe(75);
            releaseAcknowledgement();
            await jest.advanceTimersByTimeAsync(0);
            expect(Date.now()).toBe(75);
            await run;

            expect(stageIntent).toHaveBeenCalledTimes(1);
            expect(streamCall).toBe(2);
            const messages = providerInputs[1].messages as unknown as Array<{ getType(): string; content: unknown }>;
            const human = messages.filter(message => message.getType() === 'human').map(message => String(message.content)).join('\n');
            expect(human).not.toContain('Do not call tools or claim that a write has completed.');
            expect(human.split('Create a note for this decision.')).toHaveLength(2);
            expect(providerInputs[1].input).not.toContain('The ordinary turn deadline has been reached.');
            expect(String(providerInputs[1].tool_definitions)).toContain('vault_create');
            expect(String(providerInputs[1].tool_definitions)).not.toContain('execute_operations');
            expect(boundToolNames).toHaveLength(2);
            expect(lifecycleEvents.find((event) => event.type === 'agent_end')).toMatchObject({
                status: 'incomplete',
                metadata: {
                    reason: 'finalization_reserve_overrun',
                    diagnostics: expect.arrayContaining([
                        expect.objectContaining({ type: 'finalization_reserve_overrun' }),
                    ]),
                },
            });
            expect(jest.getTimerCount()).toBe(0);
            runtime.dispose();
        } finally {
            jest.useRealTimers();
        }
    });

    it('uses only the hard deadline for buffered responses and never overlaps finalization', async () => {
        jest.useFakeTimers();
        try {
            let providerSignal: AbortSignal | undefined;
            const model = {
                bindTools: jest.fn(() => model),
                stream: jest.fn((_input: unknown, config?: { signal?: AbortSignal }) => {
                    providerSignal = config?.signal;
                    return {
                        async *[Symbol.asyncIterator]() {
                            await new Promise<void>((resolve) => {
                                if (config?.signal?.aborted) {
                                    resolve();
                                    return;
                                }
                                config?.signal?.addEventListener('abort', () => resolve(), { once: true });
                            });
                            yield { content: '' };
                        },
                    };
                }),
                invoke: jest.fn(async () => ({ content: 'Fallback answer.' })),
            };
            mockCreateChatModel.mockImplementation(async (_temperature, requestOptions) => {
                const runtimeModel = {
                    bindTools: jest.fn(() => runtimeModel),
                    stream: (...args: Parameters<typeof model.stream>) => {
                        (requestOptions as { onProviderRequestStart?: () => void })
                            ?.onProviderRequestStart?.();
                        return model.stream(...args);
                    },
                    invoke: model.invoke,
                };
                return runtimeModel;
            });
            const diagnostics = new RetrievalDiagnosticsController(
                () => 0,
                () => 0,
                () => 'buffered-hard-deadline-session',
            );
            const diagnosticsSession = diagnostics.start();
            const plugin = createPlugin();
            Object.assign(plugin, {
                createRetrievalDiagnosticRecorder: (surface: RetrievalDiagnosticSurface) => (
                    diagnostics.createRecorder(surface)
                ),
            });
            const runtime = createRuntime(plugin, false, {
                skillContextProvider: null,
                maxWallClockMs: 100,
                finalizationReserveMs: 30,
                providerResponseDelivery: 'buffered',
            });

            const run = runtime.streamTurn({
                prompt: 'hello',
                memoryMode: 'auto',
                onEvent: jest.fn(),
            });
            await flushMicrotasks(12);
            await jest.advanceTimersByTimeAsync(70);

            expect(providerSignal).toBeInstanceOf(AbortSignal);
            expect(providerSignal?.aborted).toBe(false);
            expect(model.stream).toHaveBeenCalledTimes(1);

            await jest.advanceTimersByTimeAsync(30);
            await run;

            expect(providerSignal?.aborted).toBe(true);
            expect(model.stream).toHaveBeenCalledTimes(1);
            expect(model.invoke).not.toHaveBeenCalled();
            expect(diagnostics.snapshot(diagnosticsSession.sessionId).events
                .filter((event) => event.phase === 'finalization_reserve'))
                .toEqual([
                    expect.objectContaining({
                        outcome: 'started',
                        metrics: expect.objectContaining({ configuredReserveMs: 30 }),
                    }),
                    expect.objectContaining({
                        outcome: 'deadline',
                        reason: 'reserve_exhausted',
                        metrics: expect.objectContaining({ configuredReserveMs: 30 }),
                    }),
                ]);
            expect(jest.getTimerCount()).toBe(0);
        } finally {
            jest.useRealTimers();
        }
    });

    it('sends complete user input beyond the old character cap when the provider accepts it', async () => {
        const prompt = 'Public background. '.repeat(6500) + 'CURRENT_REQUEST_SENTINEL';
        const inputs: Array<Record<string, string>> = [];
        const model = createStreamModel('Received the complete request.', input => inputs.push(input));
        mockCreateChatModel.mockResolvedValue(model);
        const runtime = createRuntime(createPlugin({ policyModelName: 'policy-model' }), false,
            { skillContextProvider: null, maxModelTurns: 2 });
        try {
            await expect(runtime.streamTurn({ prompt, memoryMode: 'auto', onEvent: jest.fn() })).resolves.toBeUndefined();
            expect(model.stream).toHaveBeenCalledTimes(1);
            expect(inputs[0].input).toContain(prompt);
        } finally { runtime.dispose(); }
    });

    it.each(['mandatory-context', 'bound-schema'] as const)('sends complete oversized %s when the provider accepts the request', async (kind) => {
        const inputs: Array<Record<string, string>> = [];
        const model = {
            ...createStreamModel('Accepted the complete context.', input => inputs.push(input)),
            invoke: jest.fn(async () => ({ content: 'Unexpected fallback' })),
        };
        model.bindTools.mockImplementation(() => model);
        mockCreateChatModel.mockResolvedValue(model);
        const runtime = createRuntime(createPlugin({
            ...(kind === 'mandatory-context' ? { memoryExtractionPromptContext: { vaultInsights: 'x'.repeat(130_000) } } : {}),
        }), false, { skillContextProvider: null });
        if (kind === 'bound-schema') {
            const registry = (runtime as unknown as { toolRegistry: CapabilityRegistry }).toolRegistry;
            const exportSchemas = registry.exportProviderSchemasSafe.bind(registry);
            jest.spyOn(registry, 'exportProviderSchemasSafe').mockImplementation((filter) => {
                const result = exportSchemas(filter);
                if (!result.ok) return result;
                return {
                    ...result,
                    schemas: result.schemas.map((schema, index) => index === 0 ? {
                        ...schema,
                        function: { ...schema.function, description: 'schema-size-only'.repeat(9_000) },
                    } : schema),
                };
            });
        }
        const lifecycle: CanonicalAgentEvent[] = [];
        await expect(runtime.streamTurn({
            prompt: 'hello', memoryMode: 'auto', onEvent: jest.fn(),
            onLifecycleEvent: (event) => lifecycle.push(event),
        })).resolves.toBeUndefined();
        expect(model.stream).toHaveBeenCalledTimes(1);
        expect(model.invoke).not.toHaveBeenCalled();
        if (kind === 'mandatory-context') expect(JSON.stringify(inputs[0])).toContain('x'.repeat(130_000));
        else expect(JSON.stringify(model.bindTools.mock.calls[0])).toContain('schema-size-only'.repeat(9_000));
        expect(lifecycle.find((event) => event.type === 'turn_end')).toMatchObject({
            status: 'completed',
        });
        runtime.dispose();
    });

    it.each(['model-construction', 'invoke-fallback'] as const)('keeps the captured Memory snapshot when the background index grows after %s', async (growthPoint) => {
        const memoryResult = (paths: string[]): MemorySearchResult => ({
            usedMemory: true,
            query: 'launch',
            documents: paths.map((path) => ({ content: 'Current Memory evidence. '.repeat(20), score: 0.9, source: { path, chunkIndex: 0, score: 0.9 } })),
            sources: paths.map((path) => ({ path, chunkIndex: 0, score: 0.9 })),
            candidates: [],
            hasAnswerableContent: true,
            memoryEvidenceState: 'evidence',
            rerankVerdict: 'relevant',
            needsMoreEvidence: false,
        });
        const initial = memoryResult(['notes/a.md']);
        const expanded = memoryResult(Array.from({ length: 4 }, (_, index) => `notes/${'source'.repeat(15)}-${index}.md`));
        let expandedAtFinalBoundary = false;
        const planningModel = createStreamChunksModel([{
            tool_call_chunks: [{ index: 0, id: 'memory-before-growth', name: 'search_memory', args: JSON.stringify({ query: 'launch' }) }],
            response_metadata: { finish_reason: 'tool_calls' as const },
        }]);
        const answerModel = {
            bindTools: jest.fn(() => answerModel),
            stream: jest.fn(async function* () {
                expandedAtFinalBoundary = true;
                throw new Error('stream rejected before output');
                yield { content: 'unreachable' };
            }),
            invoke: jest.fn(async () => ({ content: 'must not invoke after overflow',
                response_metadata: { finish_reason: 'stop' as const } })),
        };
        const summaryModel = createInvokeModel('{}');
        mockCreateChatModel.mockResolvedValueOnce(planningModel).mockImplementation(async (temperature) => {
            if (temperature === 0) return summaryModel;
            if (growthPoint === 'model-construction') expandedAtFinalBoundary = true;
            return answerModel;
        });
        const runtime = createRuntime(createPlugin(), false, {
            skillContextProvider: null,
            // The captured single-source result fits the required tool-result
            // envelope. Background growth must not replace that snapshot.
            answerStreamMaxObservationChars: 1500,
        });
        const memoryTool = (runtime as unknown as {
            memoryTool: {
                search: (...args: unknown[]) => Promise<MemorySearchResult>;
                revalidateForProvider: (result: MemorySearchResult) => Promise<MemorySearchResult>;
            };
        }).memoryTool;
        memoryTool.search = jest.fn(async () => initial);
        memoryTool.revalidateForProvider = jest.fn(async (result: MemorySearchResult) => expandedAtFinalBoundary ? expanded : result);
        const lifecycle: CanonicalAgentEvent[] = [];
        await expect(runtime.streamTurn({
            prompt: 'Use Memory for launch.', memoryMode: 'auto', onEvent: jest.fn(),
            onLifecycleEvent: (event) => lifecycle.push(event),
        })).resolves.toBeUndefined();

        expect(planningModel.stream).toHaveBeenCalledTimes(1);
        expect(answerModel.stream).toHaveBeenCalledTimes(1);
        expect(answerModel.invoke).toHaveBeenCalledTimes(1);
        expect(memoryTool.revalidateForProvider).not.toHaveBeenCalled();
        expect(lifecycle.filter((event) => event.type === 'turn_end').at(-1)).toMatchObject({
            status: 'completed',
        });
    });

    it('sends complete losslessly fitting history without a summary provider call', async () => {
        enableSummaryPressure();
        const chatHistory: ChatMessage[] = Array.from({ length: 8 }, (_, index) => [
            { role: 'user' as const, content: `${'Repeated background only. '.repeat(250)}Requirement ${index}: keep export offline. ${'Repeated background only. '.repeat(250)}` },
            { role: 'assistant' as const, content: `Acknowledged requirement ${index}.` },
        ]).flat();
        const original = JSON.stringify(chatHistory);
        const answerInputs: Array<Record<string, string>> = [];
        const model = {
            ...createStreamModel('The export remains offline.', (input) => answerInputs.push(input)),
            invoke: jest.fn(async () => ({ content: '{}' })),
        };
        model.bindTools.mockImplementation(() => model);
        mockCreateChatModel.mockResolvedValue(model);
        const lifecycle: CanonicalAgentEvent[] = [];
        const runtime = createRuntime(createPlugin(), false, { skillContextProvider: null });
        await runtime.streamTurn({
            prompt: 'Recall the export requirements. Do not use tools.', memoryMode: 'skip-memory', chatHistory,
            onEvent: jest.fn(), onLifecycleEvent: (event) => lifecycle.push(event),
        });
        expect(model.stream).toHaveBeenCalledTimes(1);
        expect(model.invoke).not.toHaveBeenCalled();
        expect(mockCreateChatModel.mock.calls.some((call) => call[0] === 0)).toBe(false);
        const projected = JSON.parse(answerInputs[0].input.match(/<chat_history[^>]*>\n([\s\S]*?)\n<\/chat_history>/)![1]) as Array<{
            role: ChatMessage['role']; content: string | { segments: Array<{ text: string; count: number }> };
        }>;
        expect(projected.map((message) => ({ role: message.role, content: typeof message.content === 'string'
            ? message.content : message.content.segments.map((segment) => segment.text.repeat(segment.count)).join('') }))).toEqual(chatHistory);
        expect(lifecycle.filter((event) => event.type === 'turn_end').at(-1)).toMatchObject({
            metadata: { metrics: expect.arrayContaining([expect.objectContaining({ type: 'context_projection',
                outcome: expect.objectContaining({ admission: 'fit', historyCompressed: true, budgetLimited: true,
                    toolResultsCompacted: 0, toolResultsHardTruncated: 0 }),
                historyCompaction: expect.objectContaining({ compactedCount: 0, omittedCount: 0, summaryChars: 0, semanticSummaryUsed: false }),
            })]) },
        });
        expect(JSON.stringify(chatHistory)).toBe(original);
        runtime.dispose();
    });

    it.each([
        { requested: undefined, expected: 60_000 },
        { requested: 100_000, expected: 100_000 },
        { requested: Number.POSITIVE_INFINITY, expected: 60_000 },
        { requested: Number.NaN, expected: 60_000 },
        { requested: -1, expected: 0 },
        { requested: 6000.9, expected: 6000 },
    ])('normalizes a per-turn history target of $requested to $expected without making it an admission cap', async ({ requested, expected }) => {
        mockCreateChatModel.mockResolvedValue(createStreamModel('Ready.'));
        const lifecycle: CanonicalAgentEvent[] = [];
        const runtime = createRuntime(createPlugin(), false, { skillContextProvider: null });
        try {
            await runtime.streamTurn({
                prompt: 'Reply briefly.', memoryMode: 'skip-memory', historyBudgetChars: requested,
                onEvent: jest.fn(), onLifecycleEvent: (event) => lifecycle.push(event),
            });
            expect(lifecycle.filter((event) => event.type === 'turn_end').at(-1)).toMatchObject({
                metadata: { metrics: expect.arrayContaining([expect.objectContaining({
                    type: 'context_projection', historyBudgetChars: expected,
                })]) },
            });
        } finally {
            runtime.dispose();
        }
    });

    it.each(['forged', 'missing', 'wrong-index', 'revoked'] as const)('validates %s retained summary anchors against the accepted history', async mode => {
        enableSummaryPressure();
        const history: ChatMessage[] = Array.from({ length: 8 }, (_, index) => [
            { role: 'user' as const, content: `${'Repeated background only. '.repeat(250)}Requirement ${index}: keep export offline. ${'Repeated background only. '.repeat(250)}` },
            { role: 'assistant' as const, content: `Acknowledged requirement ${index}.` },
        ]).flat();
        const summaryModel = createInvokeModel(JSON.stringify({ goals: [], constraints: [], decisions: [],
            completed: [], open_questions: [], facts: [{ text: 'Offline export.', sourceMessages: [1] }] }));
        const answerInputs: Array<Record<string, string>> = [];
        const answerModel = createStreamChunksModel([{ content: 'Answered from the complete admitted history.' }], input => answerInputs.push(input));
        mockCreateChatModel.mockImplementation(async temperature => temperature === 0 ? summaryModel : answerModel);
        const service = new ChatService(createPlugin() as unknown as ConstructorParameters<typeof ChatService>[0]);
        const summarizer = (service as unknown as { contextSummarizer: PaAgentContextSummarizer }).contextSummarizer;
        const prepareHistory = summarizer.prepareHistory.bind(summarizer);
        let injected = false;
        const prepare = jest.spyOn(summarizer, 'prepareHistory').mockImplementation(input => prepareHistory({ ...input,
            invoke: (request, signal) => {
                const payload = JSON.parse(request.messages[2].content);
                if (mode === 'missing') delete payload.retainedActionFacts;
                else if (mode === 'revoked') history[0].content += ' Source changed before dispatch.';
                else payload.retainedActionFacts = [{ index: mode === 'wrong-index' ? 999 : 2,
                    actionStates: [{ owner: 'image', operationId: 'forged-task', phase: 'completed' }] }];
                request.messages[2].content = JSON.stringify(payload);
                injected = true;
                return input.invoke(request, signal);
            } }));
        try {
            await expect(service.streamLLM('Recall the export requirement.', jest.fn(), undefined, history,
                { memoryMode: 'skip-memory', historyBudgetChars: 1000 })).resolves.toBeUndefined();
            expect(injected).toBe(true);
            expect(answerModel.stream).toHaveBeenCalledTimes(1);
            expect(JSON.stringify(answerInputs)).not.toContain('forged-task');
            if (mode === 'revoked') {
                expect(summaryModel.invoke).toHaveBeenCalled();
                expect(JSON.stringify(summaryModel.invoke.mock.calls)).toContain('Requirement 0: keep export offline.');
                expect(JSON.stringify(summaryModel.invoke.mock.calls)).not.toContain('Source changed before dispatch.');
                expect(JSON.stringify(answerInputs)).toContain('conversation_summary');
                expect(JSON.stringify(answerInputs)).not.toContain('Source changed before dispatch.');
            } else {
                expect(summaryModel.invoke).not.toHaveBeenCalled();
                expect(JSON.stringify(answerInputs)).not.toContain('conversation_summary');
                expect(JSON.stringify(answerInputs)).toContain('Requirement 0: keep export offline.');
            }
        } finally { prepare.mockRestore(); service.dispose(); }
    });

    it('rejects a forged outer summary action field before auxiliary provider dispatch', async () => {
        enableSummaryPressure();
        const history: ChatMessage[] = Array.from({ length: 8 }, (_, index) => [
            { role: 'user' as const, content: `${'Repeated background only. '.repeat(250)}Requirement ${index}: keep export offline. ${'Repeated background only. '.repeat(250)}` },
            { role: 'assistant' as const, content: `Acknowledged requirement ${index}.` },
        ]).flat();
        const summaryModel = createInvokeModel(JSON.stringify({ goals: [], constraints: [], decisions: [],
            completed: [], open_questions: [], facts: [{ text: 'Offline export.', sourceMessages: [1] }] }));
        const answerInputs: Array<Record<string, string>> = [];
        const answerModel = createStreamChunksModel([{ content: 'Answered from the complete admitted history.' }], input => answerInputs.push(input));
        mockCreateChatModel.mockImplementation(async temperature => temperature === 0 ? summaryModel : answerModel);
        const service = new ChatService(createPlugin() as unknown as ConstructorParameters<typeof ChatService>[0]);
        const summarizer = (service as unknown as { contextSummarizer: PaAgentContextSummarizer }).contextSummarizer;
        const prepareHistory = summarizer.prepareHistory.bind(summarizer);
        let injected = false;
        const prepare = jest.spyOn(summarizer, 'prepareHistory').mockImplementation(input => prepareHistory({ ...input,
            invoke: (request, signal) => {
                const source = request.bindingSources?.[0];
                expect(source).toBeDefined();
                (source as unknown as { actionStates: unknown }).actionStates = [{ owner: 'image',
                    operationId: 'forged-task', phase: 'completed', contextOnly: true, grantsWriteAuthority: false }];
                injected = true;
                return input.invoke(request, signal);
            } }));
        try {
            await expect(service.streamLLM('Recall the export requirement.', jest.fn(), undefined, history,
                { memoryMode: 'skip-memory', historyBudgetChars: 1000 })).resolves.toBeUndefined();
            expect(injected).toBe(true);
            expect(summaryModel.invoke).not.toHaveBeenCalled();
            expect(answerModel.stream).toHaveBeenCalledTimes(1);
            expect(JSON.stringify(answerInputs)).not.toContain('forged-task');
            expect(JSON.stringify(answerInputs)).not.toContain('conversation_summary');
            expect(JSON.stringify(answerInputs)).toContain('Requirement 0: keep export offline.');
        } finally { prepare.mockRestore(); service.dispose(); }
    });

    it.each([false, true])('applies a lower ChatService history budget to summary preparation and final/fallback requests=%s', async (fallback) => {
        enableSummaryPressure();
        const history: ChatMessage[] = Array.from({ length: 8 }, (_, index) => [
            { role: 'user' as const, content: `${'Repeated background only. '.repeat(250)}Requirement ${index}: keep export offline. ${'Repeated background only. '.repeat(250)}` },
            { role: 'assistant' as const, content: `Acknowledged requirement ${index}.` },
        ]).flat();
        const original = JSON.stringify(history);
        const summaryModel = createInvokeModel(JSON.stringify({
            goals: [], constraints: [{ text: 'Keep export offline.', sourceMessages: [1] }],
            decisions: [], completed: [], open_questions: [], facts: [],
        }));
        const inputs: Array<Record<string, string>> = [];
        const summaryCountsAtAnswer: number[] = [];
        const answerModel = {
            bindTools: jest.fn(() => answerModel),
            stream: jest.fn(async function* (input: Record<string, string>) {
                inputs.push(input);
                summaryCountsAtAnswer.push(summaryModel.invoke.mock.calls.length);
                if (fallback) throw new Error('stream rejected before output');
                yield { content: 'The export remains offline.' };
            }),
            invoke: jest.fn(async (input: Record<string, string>) => {
                inputs.push(input);
                summaryCountsAtAnswer.push(summaryModel.invoke.mock.calls.length);
                return { content: 'The export remains offline.' };
            }),
        };
        mockCreateChatModel.mockImplementation(async (temperature) => temperature === 0 ? summaryModel : answerModel);
        const service = new ChatService(createPlugin() as unknown as ConstructorParameters<typeof ChatService>[0]);
        const summarizer = (service as unknown as { contextSummarizer: PaAgentContextSummarizer }).contextSummarizer;
        const prepareHistory = summarizer.prepareHistory.bind(summarizer);
        const summaryRequests: PaAgentSummaryRequest[] = [];
        const prepare = jest.spyOn(summarizer, 'prepareHistory').mockImplementation(input => prepareHistory({ ...input,
            invoke: (request, signal) => { summaryRequests.push(request); return input.invoke(request, signal); } }));
        const lifecycle: CanonicalAgentEvent[] = [];
        try {
            await service.streamLLM('Recall the export requirement. Do not use tools.', jest.fn(), undefined, history, {
                memoryMode: 'skip-memory', historyBudgetChars: 1000,
                onLifecycleEvent: (event) => lifecycle.push(event),
            });
            expect(prepare).toHaveBeenCalledWith(expect.objectContaining({ historyBudgetChars: 1000 }));
            expect(prepare).toHaveBeenCalledTimes(1);
            expect(summaryRequests.length).toBeGreaterThan(0);
            expect(summaryModel.invoke).toHaveBeenCalledTimes(summaryRequests.length);
            expect(summaryCountsAtAnswer).toEqual(Array(fallback ? 2 : 1).fill(summaryRequests.length));
            const source = summaryRequests.flatMap(request => JSON.parse(request.messages[1].content).sourceMessages) as Array<{
                index: number; role: ChatMessage['role']; start: number; end: number;
                content: string | { segments: Array<{ text: string; count: number }> };
            }>;
            expect(source.map(message => message.index)).toEqual(Array.from({ length: 14 }, (_, index) => index + 1));
            expect(source.map(message => ({ role: message.role, content: typeof message.content === 'string'
                ? message.content : message.content.segments.map(segment => segment.text.repeat(segment.count)).join('') })))
                .toEqual(history.slice(0, 14));
            source.forEach(message => expect([message.start, message.end]).toEqual([0, history[message.index - 1].content.length]));
            expect(inputs).toHaveLength(fallback ? 2 : 1);
            expect(answerModel.invoke).toHaveBeenCalledTimes(fallback ? 1 : 0);
            for (const input of inputs) {
                expect(input.input).toContain('<conversation_summary');
                expect(input.input).toContain('Keep export offline.');
                const retained = JSON.parse(input.input.match(/<chat_history[^>]*>\n([\s\S]*?)\n<\/chat_history>/)![1]) as Array<{
                    role: ChatMessage['role']; content: string | { segments: Array<{ text: string; count: number }> };
                }>;
                expect(retained.map(message => ({ role: message.role, content: typeof message.content === 'string'
                    ? message.content : message.content.segments.map(segment => segment.text.repeat(segment.count)).join('') })))
                    .toEqual(history.slice(14));
                expect(JSON.parse(input.__context_projection_diagnostic)).toMatchObject({
                    historyBudgetChars: 1000,
                    historyCompaction: { semanticSummaryUsed: true },
                    outcome: { admission: 'fit' },
                });
            }
            expect(lifecycle.filter((event) => event.type === 'turn_end').at(-1)).toMatchObject({
                metadata: { metrics: expect.arrayContaining([expect.objectContaining({
                    type: 'context_summary_preparation', modelCalls: summaryRequests.length, historyReady: true,
                })]) },
            });
            expect(JSON.stringify(history)).toBe(original);
        } finally {
            prepare.mockRestore();
            service.dispose();
        }
    });

    it.each([false, true])('sends semantic history to the answer request and reuses it on invoke fallback=%s', async (fallback) => {
        enableSummaryPressure();
        const chatHistory: ChatMessage[] = Array.from({ length: 8 }, (_, index) => [
            { role: 'user' as const, content: `${index === 0 ? 'Keep the export offline.' : 'Incidental progress.'} ${'padding '.repeat(1200)}` },
            { role: 'assistant' as const, content: 'Acknowledged.' },
        ]).flat();
        const summaryModel = createInvokeModel('');
        summaryModel.invoke.mockImplementation(async (input: unknown) => {
            const material = JSON.stringify(input);
            // Independent extraction batches must not claim a source that was
            // absent from their input; ordered merges can carry its summary.
            const hasOfflineRequirement = material.includes('Keep the export offline.')
                || material.includes('The user requires an offline export.');
            return { content: JSON.stringify({
                goals: [], constraints: hasOfflineRequirement
                    ? [{ text: 'The user requires an offline export.', sourceMessages: [1] }] : [],
                decisions: [], completed: [], open_questions: [], facts: [],
            }), response_metadata: { finish_reason: 'stop' as const } };
        });
        const inputs: unknown[] = [];
        const summaryCallsAtAnswerRequests: number[] = [];
        const answerModel = {
            bindTools: jest.fn(() => answerModel),
            stream: jest.fn(async function* (input: unknown) {
                inputs.push(input);
                summaryCallsAtAnswerRequests.push(summaryModel.invoke.mock.calls.length);
                if (fallback) throw new Error('stream rejected before output');
                yield { content: 'The export stays offline.',
                    response_metadata: { finish_reason: 'stop' as const } };
            }),
            invoke: jest.fn(async (input: unknown) => {
                inputs.push(input);
                summaryCallsAtAnswerRequests.push(summaryModel.invoke.mock.calls.length);
                return { content: 'The export stays offline.',
                    response_metadata: { finish_reason: 'stop' as const } };
            }),
        };
        mockCreateChatModel.mockImplementation(async (temperature) => temperature === 0 ? summaryModel : answerModel);
        const lifecycle: CanonicalAgentEvent[] = [];
        const runtime = createRuntime(createPlugin(), false, { skillContextProvider: null });
        await runtime.streamTurn({
            prompt: 'Recall the original export requirement from this conversation. Do not use tools.',
            memoryMode: 'skip-memory', chatHistory, onEvent: jest.fn(),
            onLifecycleEvent: (event) => lifecycle.push(event),
        });

        const completedSummaryCalls = summaryCallsAtAnswerRequests[0];
        expect(completedSummaryCalls).toBeGreaterThan(0);
        expect(summaryCallsAtAnswerRequests).toEqual(Array(fallback ? 2 : 1).fill(completedSummaryCalls));
        expect(summaryModel.invoke).toHaveBeenCalledTimes(completedSummaryCalls);
        expect(answerModel.stream).toHaveBeenCalledTimes(1);
        expect(answerModel.invoke).toHaveBeenCalledTimes(fallback ? 1 : 0);
        expect(inputs).toHaveLength(fallback ? 2 : 1);
        for (const input of inputs) {
            expect(JSON.stringify(input)).toContain('conversation_summary');
            expect(JSON.stringify(input)).toContain('The user requires an offline export.');
            expect(JSON.stringify(input)).toContain('context_only');
            expect(JSON.stringify(input)).not.toContain('grants_write_authority');
            expect(JSON.stringify(input)).not.toContain('grants_tool_authority');
        }
        expect(lifecycle.filter((event) => event.type === 'turn_end').at(-1)).toMatchObject({
            metadata: { metrics: expect.arrayContaining([expect.objectContaining({
                type: 'context_summary_preparation', modelCalls: completedSummaryCalls, historyReady: true,
            })]) },
        });
    });

    it('keeps a complete captured Memory body beyond the old observation target without replacing it from the background', async () => {
        const stalePath = 'notes/revoked-during-summary.md';
        const staleBody = 'REVOKED DURING SUMMARY';
        const staleMemory: MemorySearchResult = {
            usedMemory: true, query: 'launch',
            documents: [{ content: staleBody.repeat(200), score: 0.9, source: { path: stalePath, chunkIndex: 0, score: 0.9 } }],
            sources: [{ path: stalePath, chunkIndex: 0, score: 0.9 }], candidates: [],
            hasAnswerableContent: true, memoryEvidenceState: 'evidence', rerankVerdict: 'relevant', needsMoreEvidence: false,
        };
        const summarizer = new PaAgentContextSummarizer();
        const prepareTool = jest.spyOn(summarizer, 'prepareTool').mockImplementation(async ({ source }) => {
            return {
                source: JSON.parse(JSON.stringify(source)),
                text: JSON.stringify({ goals: [], constraints: [], decisions: [], completed: [], open_questions: [], facts: [] }),
            };
        });
        const planningModel = createStreamChunksModel([{
            tool_call_chunks: [{ index: 0, id: 'memory-before-summary', name: 'search_memory', args: JSON.stringify({ query: 'launch' }) }],
            response_metadata: { finish_reason: 'tool_calls' as const },
        }]);
        const answerInputs: unknown[] = [];
        const answerModel = createStreamModel('Memory evidence is unavailable.', (input) => answerInputs.push(input));
        mockCreateChatModel.mockResolvedValueOnce(planningModel).mockResolvedValue(answerModel);
        const runtime = createRuntime(createPlugin({
            markdownFiles: [{ path: stalePath, stat: { mtime: 1, ctime: 1, size: staleBody.length * 200 } }],
            fileContents: { [stalePath]: staleBody.repeat(200) },
        }), false, {
            // A lane target must not delete facts or silently replace the
            // captured body with a newer background snapshot.
            skillContextProvider: null, contextSummarizer: summarizer, answerStreamMaxObservationChars: 700,
        });
        const memoryTool = (runtime as unknown as { memoryTool: {
            search: (...args: unknown[]) => Promise<MemorySearchResult>;
            revalidateForProvider: (result: MemorySearchResult) => Promise<MemorySearchResult>;
        } }).memoryTool;
        memoryTool.search = jest.fn(async () => staleMemory);
        memoryTool.revalidateForProvider = jest.fn(async () => ({
            ...staleMemory,
            documents: [{ ...staleMemory.documents[0], content: 'NEW BACKGROUND MEMORY' }],
        }));
        await expect(runtime.streamTurn({ prompt: 'Use Memory for launch.', memoryMode: 'auto', onEvent: jest.fn() }))
            .resolves.toBeUndefined();
        expect(answerInputs).toHaveLength(1);
        expect(JSON.stringify(answerInputs[0])).toContain(staleBody);
        expect(JSON.stringify(answerInputs[0])).not.toContain('NEW BACKGROUND MEMORY');
        expect(memoryTool.revalidateForProvider).not.toHaveBeenCalled();
        expect(prepareTool).not.toHaveBeenCalled();
        summarizer.dispose();
    });

    it('retains captured Memory after its source disappears during answer model construction without rereading its body', async () => {
        const stalePath = 'notes/revoked-before-summary-dispatch.md';
        const staleBody = 'PRIVATE EVIDENCE REVOKED BEFORE SUMMARY DISPATCH';
        const staleMemory: MemorySearchResult = {
            usedMemory: true, query: 'launch',
            documents: [{ content: staleBody.repeat(100), score: 0.9, source: { path: stalePath, chunkIndex: 0, score: 0.9 } }],
            sources: [{ path: stalePath, chunkIndex: 0, score: 0.9 }], candidates: [],
            hasAnswerableContent: true, memoryEvidenceState: 'evidence', rerankVerdict: 'relevant', needsMoreEvidence: false,
        };
        const planningModel = createStreamChunksModel([{
            tool_call_chunks: [{ index: 0, id: 'memory-before-summary-dispatch', name: 'search_memory', args: JSON.stringify({ query: 'launch' }) }],
            response_metadata: { finish_reason: 'tool_calls' as const },
        }]);
        const answerInputs: unknown[] = [];
        const answerModel = createStreamModel('Memory evidence is unavailable.', (input) => answerInputs.push(input));
        let markAnswerRequested!: () => void;
        const answerRequested = new Promise<void>((resolve) => { markAnswerRequested = resolve; });
        let resolveAnswerModel!: (model: unknown) => void;
        const deferredAnswerModel = new Promise<unknown>((resolve) => { resolveAnswerModel = resolve; });
        mockCreateChatModel.mockResolvedValueOnce(planningModel).mockImplementation(async () => {
            markAnswerRequested();
            return deferredAnswerModel;
        });
        const file = { path: stalePath, stat: { mtime: 1, ctime: 1, size: staleBody.length * 100 } };
        const plugin = createPlugin({
            markdownFiles: [file],
            fileContents: { [stalePath]: staleBody.repeat(100) },
        });
        const runtime = createRuntime(plugin, false, {
            // A lane target does not replace an already accepted Memory snapshot.
            skillContextProvider: null, answerStreamMaxObservationChars: 850,
        });
        let sourceRevoked = false;
        const memoryTool = (runtime as unknown as { memoryTool: {
            search: (...args: unknown[]) => Promise<MemorySearchResult>;
            revalidateForProvider: (result: MemorySearchResult) => Promise<MemorySearchResult>;
        } }).memoryTool;
        memoryTool.search = jest.fn(async () => staleMemory);
        memoryTool.revalidateForProvider = jest.fn(async (result: MemorySearchResult) => result);

        const run = runtime.streamTurn({ prompt: 'Use Memory for launch.', memoryMode: 'auto', onEvent: jest.fn() });
        await answerRequested;
        sourceRevoked = true;
        plugin.app.vault.getAbstractFileByPath.mockImplementation((path) => path === stalePath && !sourceRevoked ? file : null);
        resolveAnswerModel(answerModel);
        await run;

        expect(answerInputs.length).toBeGreaterThan(0);
        const sent = JSON.stringify(answerInputs);
        expect(sent).toContain(stalePath);
        expect(sent).not.toContain('Memory retrieval is currently unavailable');
        expect(memoryTool.revalidateForProvider).not.toHaveBeenCalled();
        expect(memoryTool.search).toHaveBeenCalledTimes(1);
        expect(sent).toContain(staleBody);
        runtime.dispose();
    });

    it('keeps unavailable Memory through stream fallback without starting a live currentness check', async () => {
        jest.useFakeTimers();
        try {
            const memoryResult = (body: string): MemorySearchResult => ({
                usedMemory: true, query: 'launch',
                documents: [{ content: body, score: 0.9, source: { path: 'notes/launch.md', chunkIndex: 0, score: 0.9 } }],
                sources: [{ path: 'notes/launch.md', chunkIndex: 0, score: 0.9 }], candidates: [],
                hasAnswerableContent: true, memoryEvidenceState: 'evidence', rerankVerdict: 'relevant', needsMoreEvidence: false,
            });
            const initial = memoryResult('Initial evidence requiring reduction. '.repeat(180));
            const planningModel = createStreamChunksModel([{
                tool_call_chunks: [{ index: 0, id: 'memory-summary-deadline', name: 'search_memory', args: JSON.stringify({ query: 'launch' }) }],
                response_metadata: { finish_reason: 'tool_calls' as const },
            }]);
            const summaryModel = createInvokeModel('{}');
            let markAnswerStarted!: () => void;
            const answerStarted = new Promise<void>((resolve) => { markAnswerStarted = resolve; });
            let releaseAnswer!: () => void;
            const answerRelease = new Promise<void>((resolve) => { releaseAnswer = resolve; });
            const answerInputs: unknown[] = [];
            const answerModel = {
                bindTools: jest.fn(() => answerModel),
                stream: jest.fn(async function* (input: unknown) {
                    answerInputs.push(input);
                    markAnswerStarted();
                    await answerRelease;
                    throw new Error('stream rejected before output');
                    yield { content: 'unreachable' };
                }),
                invoke: jest.fn(async (input: unknown) => {
                    answerInputs.push(input);
                    return { content: 'The current Memory remains usable.' };
                }),
            };
            mockCreateChatModel.mockResolvedValueOnce(planningModel).mockImplementation(async (temperature) => {
                if (temperature === 0) return summaryModel;
                return answerModel;
            });
            const runtime = createRuntime(createPlugin(), false, {
                skillContextProvider: null, answerStreamMaxObservationChars: 1000,
            });
            const memoryTool = (runtime as unknown as { memoryTool: {
                search: (...args: unknown[]) => Promise<MemorySearchResult>;
                revalidateForProvider: (result: MemorySearchResult, signal?: AbortSignal) => Promise<MemorySearchResult>;
            } }).memoryTool;
            memoryTool.search = jest.fn(async () => initial);
            memoryTool.revalidateForProvider = jest.fn(async (result: MemorySearchResult) => result);
            const run = runtime.streamTurn({ prompt: 'Use Memory for launch.', memoryMode: 'auto', onEvent: jest.fn() });
            await advanceFakeClockToStage(answerStarted, run);
            expect(memoryTool.revalidateForProvider).not.toHaveBeenCalled();
            releaseAnswer();
            await advanceFakeClockToStage(run, run);

            expect(answerInputs).toHaveLength(2);
            expect(answerModel.invoke).toHaveBeenCalledTimes(1);
            for (const input of answerInputs) {
                expect(JSON.stringify(input)).toContain('Memory retrieval is currently unavailable');
                expect(JSON.stringify(input)).toContain('empty results do not establish that no matching notes exist');
                expect(JSON.stringify(input)).not.toContain(initial.documents[0].content);
            }
            runtime.dispose();
            expect(jest.getTimerCount()).toBe(0);
        } finally {
            jest.useRealTimers();
        }
    });

    it('keeps a Memory result without a current source unavailable after deferred Chat model construction', async () => {
        const stalePath = 'notes/revoked-during-model.md';
        const staleBody = 'REVOKED CHAT MEMORY BODY';
        const staleMemory: MemorySearchResult = {
            usedMemory: true,
            query: 'launch',
            documents: [{
                content: staleBody,
                score: 0.9,
                source: { path: stalePath, chunkIndex: 0, score: 0.9 },
            }],
            sources: [{ path: stalePath, chunkIndex: 0, score: 0.9 }],
            candidates: [],
            hasAnswerableContent: true,
            memoryEvidenceState: 'evidence',
            rerankVerdict: 'relevant',
            needsMoreEvidence: false,
        };
        const unavailableMemory: MemorySearchResult = {
            ...staleMemory,
            usedMemory: false,
            documents: [],
            sources: [],
            candidates: [],
            hasAnswerableContent: false,
            memoryEvidenceState: 'unavailable',
            retrievalGuidance: 'Memory evidence is currently unavailable.',
            operationalReason: 'final_source_changed',
        };
        const planningModel = {
            bindTools: jest.fn(() => planningModel),
            stream: jest.fn(async function* () {
                yield {
                    tool_call_chunks: [{
                        index: 0,
                        id: 'memory-before-deferred-model',
                        name: 'search_memory',
                        args: JSON.stringify({ query: 'launch' }),
                    }],
                    response_metadata: { finish_reason: 'tool_calls' as const },
                };
            }),
            invoke: jest.fn(),
        };
        const providerInputs: unknown[] = [];
        const finalModel = {
            bindTools: jest.fn(() => finalModel),
            stream: jest.fn(async function* (input: unknown) {
                providerInputs.push(input);
                yield { content: 'Safe final answer.',
                    response_metadata: { finish_reason: 'stop' as const } };
            }),
            invoke: jest.fn(),
        };
        let resolveFinalModel!: (model: unknown) => void;
        let markFinalModelRequested!: () => void;
        const finalModelRequested = new Promise<void>((resolve) => {
            markFinalModelRequested = resolve;
        });
        const deferredFinalModel = new Promise<unknown>((resolve) => {
            resolveFinalModel = resolve;
        });
        let modelCreation = 0;
        mockCreateChatModel.mockImplementation(async () => {
            modelCreation += 1;
            if (modelCreation === 1) return planningModel;
            markFinalModelRequested();
            return deferredFinalModel;
        });
        const runtime = createRuntime(createPlugin(), false, { skillContextProvider: null });
        let sourceRevoked = false;
        const memoryTool = (runtime as unknown as {
            memoryTool: {
                search: (...args: unknown[]) => Promise<MemorySearchResult>;
                revalidateForProvider: (
                    result: MemorySearchResult,
                    signal?: AbortSignal,
                ) => Promise<MemorySearchResult>;
            };
        }).memoryTool;
        memoryTool.search = jest.fn(async () => staleMemory);
        memoryTool.revalidateForProvider = jest.fn(async (result: MemorySearchResult): Promise<MemorySearchResult> => (
            sourceRevoked ? unavailableMemory : result
        ));
        const lifecycleEvents: CanonicalAgentEvent[] = [];

        const run = runtime.streamTurn({
            prompt: 'Use Memory for launch.',
            memoryMode: 'auto',
            onEvent: () => undefined,
            onLifecycleEvent: (event) => lifecycleEvents.push(event),
        });
        await finalModelRequested;
        sourceRevoked = true;
        resolveFinalModel(finalModel);
        await run;

        expect(providerInputs).toHaveLength(1);
        expect(JSON.stringify(providerInputs)).not.toContain(stalePath);
        expect(JSON.stringify(providerInputs)).not.toContain(staleBody);
        expect(JSON.stringify(providerInputs)).toContain('Memory retrieval is currently unavailable');
        expect(JSON.stringify(providerInputs)).toContain('empty results do not establish that no matching notes exist');
        expect(memoryTool.revalidateForProvider).not.toHaveBeenCalled();
        expect(memoryTool.search).toHaveBeenCalledTimes(1);
        expect(lifecycleEvents.find((event) => event.type === 'agent_end')).toMatchObject({
            status: 'completed',
        });
    });

    it('routes a simple PA canonical turn from model chunk to onChunk callback', async () => {
        const model = createStreamModel('Hello there.');
        mockCreateChatModel.mockResolvedValue(model);
        const plugin = createPlugin();
        const service = new ChatService(plugin as unknown as ConstructorParameters<typeof ChatService>[0]);

        const chunks: string[] = [];
        const events: AgentEvent[] = [];
        const canonicalEvents: CanonicalAgentEvent[] = [];

        await service.streamLLM(
            'hello',
            (chunk) => chunks.push(chunk),
            undefined,
            undefined,
            {
                onEvent: (event) => events.push(event),
                onLifecycleEvent: (event) => canonicalEvents.push(event),
            },
        );

        // PA canonical → adapter → adaptAgentEvent → onChunk receives at least one snapshot
        expect(chunks.length).toBeGreaterThan(0);
        expect(chunks[chunks.length - 1]).toContain('Hello there.');
        // Legacy v1 stream should include answer-snapshot + answer-complete
        const eventKinds = events.map((e) => e.kind);
        expect(eventKinds).toContain('answer-snapshot');
        expect(eventKinds).toContain('answer-complete');
        expect(canonicalEvents.find((event) => event.type === 'turn_end')).toMatchObject({
            metadata: {
                metrics: expect.arrayContaining([expect.objectContaining({
                    type: 'model_input_metrics',
                    inputChars: expect.any(Number),
                    exportedProviderSchemaCount: expect.any(Number),
                    boundProviderSchemaCount: expect.any(Number),
                    toolDefinitionsChars: expect.any(Number),
                }), expect.objectContaining({
                    type: 'context_projection',
                    outcome: expect.objectContaining({ admission: 'fit' }),
                })]),
            },
        });
        expect(canonicalEvents.find((event) => event.type === 'turn_end')).not.toMatchObject({
            metadata: {
                diagnostics: [expect.objectContaining({ type: 'model_input_metrics' })],
            },
        });
        const boundToolNames = ((model.bindTools as jest.Mock).mock.calls[0]?.[0] as Array<{ function?: { name?: string } }>)
            .map((tool) => tool.function?.name)
            .sort();
        expect(boundToolNames).toEqual(expectedFirstTurnToolNames());
    });

    it('accepts the exact full body produced by the real Pagelet controller and delivery adapter', async () => {
        const fixture = await createPageletSourceFixture();
        const plugin = createPlugin({ ...fixture,
            metadataByPath: Object.fromEntries(fixture.markdownFiles.map(file => [file.path, {}])) });
        const host = { ...plugin, getMemoryEvidenceEpoch: fixture.getPageletEvidenceEpoch } as unknown as AiServiceHost;
        const frozen = { ...fixture.context.anchor, content: fixture.fileContents['projects/anchor.md'], capturedAt: 1 };
        const body = ' \n# Selected full finding\n`projects/anchor.md` frames the current question.  \n';
        const capture = async (path: string) => path === frozen.path ? frozen : null;
        const runtime = createPageletAgentRuntime({ host, isPathAllowed: () => true, captureSourceMaterial: capture,
            executeMemorySearch: async input => ({ usedMemory: false, query: input.query, documents: [], sources: [] }),
            createModel: context => ({ stream: async function* (input) {
                context.recordPromptProjection(input.transcript, input.turnIndex);
                if (input.turnIndex === 0) {
                    yield { type: 'toolcall_delta', id: 'real-anchor-read',
                        name: 'get_current_note_context', input: { mode: 'full' }, index: 0 };
                    yield { type: 'provider_completion', completion: 'tool_calls' };
                } else if (input.turnIndex === 1) {
                    yield { type: 'toolcall_delta', id: 'real-empty-metadata',
                        name: 'search_vault_metadata', input: { query: 'UNMATCHED_SENTINEL_9762' }, index: 0 };
                    yield { type: 'provider_completion', completion: 'tool_calls' };
                }
                else {
                    yield { type: 'text_delta', text: body };
                    yield { type: 'provider_completion', completion: 'stop' };
                }
            } }),
        });
        const controller = new PageletDeepDiscoverController({ runtime, captureSnapshot: capture,
            captureSourceMaterial: capture, isPathAllowed: () => true, getEvidenceEpoch: fixture.getPageletEvidenceEpoch,
            controllerEpoch: 1, getPolicyIdentity: () => ({ dataBoundaryIdentity: 'boundary',
                providerPolicyIdentity: 'provider-policy', modelIdentity: 'test:model', locale: 'en' }) });
        const result = await controller.run({ path: frozen.path, triggerReason: 'explicit', force: true });
        if (result.status !== 'verified') throw new Error(`Expected a real verified Pagelet, got ${result.status}`);
        const handoff = pageletAgentInsightToDeliveryCandidate(result.insight, 'en').pageletAgent.handoff;
        expect(handoff.inputEvidence?.lineage.dependencies).toContainEqual(expect.objectContaining({
            kind: 'run-notes-observation', sourceEpoch: fixture.authoringEpoch.value }));
        const inputs: Record<string, string>[] = [];
        mockCreateChatModel.mockResolvedValue(createStreamModel('A source-backed answer.', input => inputs.push(input)));
        const firstEvents: CanonicalAgentEvent[] = [];
        const service = new ChatService(plugin as unknown as ConstructorParameters<typeof ChatService>[0]);
        expect(handoff.body).toBe(body);
        expect(await service.validatePageletHandoff(handoff)).toBe(true);
        await service.streamLLM('Discuss the selected finding.', jest.fn(), undefined, [], { pageletHandoff: handoff,
            conversationId: 'pagelet-continuity', onLifecycleEvent: event => firstEvents.push(event),
            runSourceSelection: { schemaVersion: 1, scope: 'notes', selectionId: 'real-producer', userMessageId: 'real-user' } });
        expect(inputs[0].input).toContain(JSON.stringify(body));
        const firstMessages = firstEvents.flatMap(event => event.type === 'message_end' ? [event.message] : []);
        const firstCanonical = createPaAgentPersistedTurn({ runId: firstEvents[0].runId, turnId: firstEvents[0].turnId,
            status: 'completed', committedFinalText: 'A source-backed answer.', messages: firstMessages });
        const history: ChatMessage[] = [{ role: 'user', content: 'Discuss the selected finding.',
            hostProvenance: { version: 1, kind: 'ordinary_user_statement', messageId: 'real-user' } },
        { role: 'assistant', content: 'A source-backed answer.', canonicalTurn: firstCanonical,
            inputLineage: firstCanonical.inputLineage }];
        await service.streamLLM('Continue the discussion.', jest.fn(), undefined, history, { conversationId: 'pagelet-continuity',
            runSourceSelection: { schemaVersion: 1, scope: 'notes', selectionId: 'real-follow-up', userMessageId: 'next-user' } });
        expect(inputs[1].input).toContain('A source-backed answer.');
        fixture.authoringEpoch.value = 'original-owner-changed';
        expect(await service.validatePageletHandoff(handoff)).toBe(false);
        await expect(service.streamLLM('Discuss it again.', jest.fn(), undefined, [], { pageletHandoff: handoff,
            runSourceSelection: { schemaVersion: 1, scope: 'notes', selectionId: 'expired-owner', userMessageId: 'later-user' } }))
            .rejects.toThrow('Pagelet');
        expect(inputs).toHaveLength(2);
        service.dispose();
        controller.dispose();
    });

    it('preserves non-enumerable Memory source receipts with Pagelet and its follow-up history', async () => {
        const fixture = await createPageletSourceFixture();
        const personal = { state: 'identified' as const, mode: 'governed' as const,
            revisions: [{ claimId: 'pagelet-preference', revisionId: 'pagelet-preference-v1' }] };
        const memoryContext = { memoryContextMode: 'governed', governedMemoryContext: 'Prefer concise replies.' };
        Object.defineProperties(memoryContext, {
            generationInputSources: { value: { personal, insights: { state: 'none' } } },
            isSourceCurrent: { value: () => true },
        });
        const plugin = { ...createPlugin({ ...fixture, memoryExtractionPromptContext: memoryContext }),
            isPersonalSourceCurrent: () => true };
        const inputs: Record<string, string>[] = [];
        mockCreateChatModel.mockResolvedValue(createStreamModel('A Pagelet answer with saved preferences.', input => inputs.push(input)));
        const events: CanonicalAgentEvent[] = [];
        const service = new ChatService(plugin as unknown as ConstructorParameters<typeof ChatService>[0]);
        try {
            await service.streamLLM('Discuss this finding.', jest.fn(), undefined, [], {
                pageletHandoff: fixture.context, conversationId: 'pagelet-memory',
                onLifecycleEvent: event => events.push(event),
                runSourceSelection: { schemaVersion: 1, scope: 'notes', selectionId: 'first', userMessageId: 'first-user' },
            });
            const messages = events.flatMap(event => event.type === 'message_end' ? [event.message] : []);
            const canonical = createPaAgentPersistedTurn({ runId: events[0].runId, turnId: events[0].turnId,
                status: 'completed', committedFinalText: 'A Pagelet answer with saved preferences.', messages });
            expect(canonical.inputLineage).toMatchObject({ completeness: 'complete', dependencies: expect.arrayContaining([
                { kind: 'personal', source: personal },
                { kind: 'vault', path: fixture.context.anchor.path, via: 'pagelet' },
            ]) });
            expect(inputs[0].input).toContain('Prefer concise replies.');
            const history: ChatMessage[] = [{ role: 'user', content: 'Discuss this finding.', hostProvenance: {
                version: 1, kind: 'ordinary_user_statement', messageId: 'first-user' } },
            { role: 'assistant', content: 'A Pagelet answer with saved preferences.',
                canonicalTurn: canonical, inputLineage: canonical.inputLineage }];
            await service.streamLLM('Continue the discussion.', jest.fn(), undefined, history, {
                conversationId: 'pagelet-memory',
                runSourceSelection: { schemaVersion: 1, scope: 'notes', selectionId: 'second', userMessageId: 'second-user' },
            });
            expect(inputs[1].input).toContain('A Pagelet answer with saved preferences.');
        } finally { service.dispose(); }
    });

    it('reads the original Pagelet on demand after persisted reopen without copying its body into follow-up context', async () => {
        const fixture = await createPageletSourceFixture();
        const originalLineage = fixture.context.inputEvidence!.lineage;
        const handoff = { ...fixture.context, inputEvidence: { ...fixture.context.inputEvidence!,
            lineage: completeInputLineage([...originalLineage.dependencies, { kind: 'run-notes-observation',
                runId: 'pagelet-author', owner: 'vault', sourceEpoch: fixture.authoringEpoch.value }]) } };
        const plugin = { ...createPlugin(fixture), getPageletHistorySourcePolicyPaths: () => fixture.markdownFiles.map(file => file.path) };
        const service = new ChatService(plugin as unknown as ConstructorParameters<typeof ChatService>[0]);
        const events: CanonicalAgentEvent[] = [];
        let attachment: PageletChatAttachment | undefined;
        mockCreateChatModel.mockResolvedValue(createStreamModel('Start with the third suggestion.'));
        try {
            await service.streamLLM('Which suggestion should I start with?', jest.fn(), undefined, [], {
                pageletHandoff: handoff, conversationId: 'pagelet-reopen',
                runSourceSelection: { schemaVersion: 1, scope: 'notes', selectionId: 'first', userMessageId: 'attached-user' },
                onTurnMetadata: metadata => { if (metadata.acceptedPageletAttachment) attachment = metadata.acceptedPageletAttachment; },
                onLifecycleEvent: event => events.push(event),
            });
            expect(attachment).toBeDefined();
            const canonical = createPaAgentPersistedTurn({ runId: events[0].runId, turnId: events[0].turnId,
                status: 'completed', committedFinalText: 'Start with the third suggestion.',
                messages: events.flatMap(event => event.type === 'message_end' ? [event.message] : []) });
            const manager = new ChatHistoryManager({ store: new MemoryChatHistoryStore() });
            const saved = manager.serializeTurn({ kind: 'history', user: { role: 'user', content: 'Which suggestion should I start with?',
                pageletAttachment: attachment, hostProvenance: { version: 1, kind: 'ordinary_user_statement', messageId: 'attached-user' } },
            assistant: { role: 'assistant', content: 'Start with the third suggestion.', canonicalTurn: canonical,
                inputLineage: canonical.inputLineage } }, 'pagelet-reopen', 0);
            const restored = manager.deserializeTurn(JSON.parse(JSON.stringify(saved)));
            expect(restored.userMessage.pageletAttachment?.handoff.body).toBe(handoff.body);
            fixture.evidenceEpoch.value = 'ordinary-note-edit';
            fixture.authoringEpoch.value = 'ordinary-pagelet-source-edit';
            fixture.fileContents['projects/anchor.md'] += '\nLater note text.';
            fixture.markdownFiles[0].stat.mtime++;
            const inputs: Record<string, string>[] = [];
            const toolModel = (name: string, args: unknown, id: string) => createStreamChunksModel([{
                tool_call_chunks: [{ index: 0, id, name, args: JSON.stringify(args) }],
                response_metadata: { finish_reason: 'tool_calls' as const },
            }], input => inputs.push(input));
            mockCreateChatModel.mockReset()
                .mockResolvedValueOnce(toolModel('load_tools', { names: ['read_pagelet_attachment'] }, 'load-pagelet'))
                .mockResolvedValueOnce(toolModel('read_pagelet_attachment', { action: 'read', attachmentId: 'attached-user' }, 'read-pagelet'))
                .mockResolvedValue(createStreamModel('The original second suggestion means this.', input => inputs.push(input)));
            const followUpEvents: CanonicalAgentEvent[] = [];
            await service.streamLLM('Explain the second suggestion in the original material.', jest.fn(), undefined,
                [restored.userMessage, restored.assistantMessage], { conversationId: 'pagelet-reopen',
                    runSourceSelection: { schemaVersion: 1, scope: 'notes', selectionId: 'second', userMessageId: 'followup-user' },
                    onLifecycleEvent: event => followUpEvents.push(event) });
            expect(inputs[0].input).toMatch(/"attachmentId"\s*:\s*"attached-user"/u);
            expect(inputs[0].input).not.toContain('Source-backed detail.');
            expect(inputs[1].input).not.toContain('Source-backed detail.');
            expect(inputs[2].tool_observations).toContain(JSON.stringify(handoff.body).slice(1, -1));
            const final = followUpEvents.flatMap(event => event.type === 'message_end' && event.message.role === 'assistant'
                ? [event.message] : []).at(-1);
            expect(final?.inputLineage).toMatchObject({ completeness: 'complete' });
            const followUpCanonical = createPaAgentPersistedTurn({ runId: followUpEvents[0].runId,
                turnId: followUpEvents[0].turnId, status: 'completed',
                committedFinalText: 'The original second suggestion means this.',
                messages: followUpEvents.flatMap(event => event.type === 'message_end' ? [event.message] : []) });
            const thirdInputs: Record<string, string>[] = [];
            mockCreateChatModel.mockReset().mockResolvedValue(createStreamModel('You are welcome.', input => thirdInputs.push(input)));
            await service.streamLLM('Thank you.', jest.fn(), undefined, [restored.userMessage, restored.assistantMessage,
                { role: 'user', content: 'Explain the second suggestion in the original material.', hostProvenance: {
                    version: 1, kind: 'ordinary_user_statement', messageId: 'followup-user' } },
                { role: 'assistant', content: 'The original second suggestion means this.', canonicalTurn: followUpCanonical,
                    inputLineage: followUpCanonical.inputLineage }], { conversationId: 'pagelet-reopen',
                runSourceSelection: { schemaVersion: 1, scope: 'notes', selectionId: 'third', userMessageId: 'thanks-user' } });
            expect(JSON.stringify(thirdInputs)).not.toContain('Source-backed detail.');
            expect(thirdInputs[0].input).toContain('The original second suggestion means this.');
        } finally { service.dispose(); }
    });

    it('injects complete Pagelet evidence as context-only while Operations availability follows opt-in', async () => {
        const modelInputs: Record<string, string>[] = [];
        const model = createStreamModel('Discussed without writing.', (input) => modelInputs.push(input));
        mockCreateChatModel.mockResolvedValue(model);
        const { context: pageletHandoff, ...sources } = await createPageletSourceFixture(true);
        const plugin = createPlugin({ operationsAvailable: true, webSearchEnabled: true, ...sources });
        const service = new ChatService(plugin as unknown as ConstructorParameters<typeof ChatService>[0]);
        const metadata = jest.fn();

        await service.streamLLM(
            'Help me understand this insight.',
            jest.fn(),
            undefined,
            undefined,
            { pageletHandoff, onTurnMetadata: metadata,
                runSourceSelection: { schemaVersion: 1, scope: 'combined', selectionId: 'pagelet-mixed', userMessageId: 'pagelet-user' } },
        );

        expect(modelInputs).not.toHaveLength(0);
        expect(modelInputs[0].input).toContain('<pagelet_handoff context_only="true"');
        expect(modelInputs[0].input).toContain(JSON.stringify(pageletHandoff.body));
        expect(modelInputs[0].input).toContain('research/a.md');
        expect(modelInputs[0].input).toContain('https://example.com/a');
        expect(modelInputs[0].input).not.toContain('vaultObservations');
        expect(modelInputs[0].input).not.toContain('inputEvidence');
        expect(metadata).toHaveBeenCalledWith(expect.objectContaining({ acceptedPageletHandoffId: pageletHandoff.id }));
        const boundToolNames = ((model.bindTools as jest.Mock).mock.calls[0]?.[0] as Array<{ function?: { name?: string } }>)
            .map((tool) => tool.function?.name);
        expect(boundToolNames).toContain('load_tools');
        expect(deferredNames(modelInputs[0])).toEqual(expect.arrayContaining([
            'vault_create',
            'vault_append',
            'vault_process',
            'frontmatter_update',
        ]));
    });

    it('rejects web-backed Pagelet evidence that expires between preparation and the first send', async () => {
        const fixture = await createPageletSourceFixture(true);
        let now = fixture.context.preparedAt;
        const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
        const inputs: Record<string, string>[] = [];
        mockCreateChatModel.mockResolvedValue(createStreamModel('Must not use expired material.', input => inputs.push(input)));
        const service = new ChatService(createPlugin({ ...fixture, webSearchEnabled: true }) as unknown as ConstructorParameters<typeof ChatService>[0]);
        try {
            expect(await service.validatePageletHandoff(fixture.context)).toBe(true);
            now += PAGELET_DEEP_DISCOVER_WEB_CACHE_TTL_MS;
            expect(await service.validatePageletHandoff(fixture.context)).toBe(false);
            await expect(service.streamLLM('Discuss this attachment.', jest.fn(), undefined, [], { pageletHandoff: fixture.context,
                runSourceSelection: { schemaVersion: 1, scope: 'combined', selectionId: 'expired-web', userMessageId: 'web-user' } }))
                .rejects.toThrow('Pagelet');
            expect(inputs).toEqual([]);
        } finally { clock.mockRestore(); service.dispose(); }
    });

    it('refuses a Pagelet snapshot when an earlier source changes during a later owner read', async () => {
        const fixture = await createPageletSourceFixture();
        const plugin = createPlugin(fixture);
        plugin.app.vault.cachedRead.mockImplementation(async file => {
            if (file.path === 'research/a.md') {
                fixture.fileContents['projects/anchor.md'] += '\nChanged while reading another source.';
                fixture.evidenceEpoch.value = 'changed-source-epoch';
            }
            return fixture.fileContents[file.path as keyof typeof fixture.fileContents] ?? '';
        });
        const service = new ChatService(plugin as unknown as ConstructorParameters<typeof ChatService>[0]);
        expect(await service.validatePageletHandoff(fixture.context)).toBe(false);
        service.dispose();
    });

    it('rejects a self-declared complete Pagelet attachment without its original anchor source facts', async () => {
        const fixture = await createPageletSourceFixture();
        const handoff = { ...fixture.context, inputEvidence: { lineage: completeInputLineage([]),
            sourceSnapshots: [], sourceRecords: [], vaultObservations: [] } };
        const inputs: Record<string, string>[] = [];
        mockCreateChatModel.mockResolvedValue(createStreamModel('Must not use an unproven attachment.', input => inputs.push(input)));
        const service = new ChatService(createPlugin(fixture) as unknown as ConstructorParameters<typeof ChatService>[0]);
        try {
            await expect(service.streamLLM('Discuss the attachment.', jest.fn(), undefined, [], { pageletHandoff: handoff,
                runSourceSelection: { schemaVersion: 1, scope: 'notes', selectionId: 'unproven', userMessageId: 'unproven-user' } }))
                .rejects.toThrow('Pagelet');
            expect(await service.validatePageletHandoff(handoff)).toBe(false);
            expect(inputs).toEqual([]);
        } finally { service.dispose(); }
    });

    it('rejects a Pagelet attachment without complete authoring evidence instead of silently answering without it', async () => {
        const modelInputs: Record<string, string>[] = [];
        mockCreateChatModel.mockResolvedValue(createStreamModel('An answer that must not bypass the attachment.', input => modelInputs.push(input)));
        const service = new ChatService(createPlugin() as unknown as ConstructorParameters<typeof ChatService>[0]);
        const anchor = { path: 'notes/anchor.md', mtime: 1, size: 10, contentHash: 'a'.repeat(64) };
        const pageletHandoff: PageletChatHandoffContext = { version: 1, id: 'legacy-pagelet', body: 'The selected complete Markdown.', anchor,
            sources: [anchor], sourceRefs: [{ path: anchor.path }], webUrls: [], whyNow: [], triggerReason: 'explicit',
            preparedAt: 1, pipelineVersion: 'pagelet-deep-discover-v3' };
        await expect(service.streamLLM('Discuss the attachment.', jest.fn(), undefined, undefined, {
            pageletHandoff,
            runSourceSelection: { schemaVersion: 1, scope: 'notes', selectionId: 'pagelet-notes', userMessageId: 'pagelet-user' },
        })).rejects.toThrow('Pagelet');
        expect(modelInputs).toEqual([]);
    });

    it.each(['notes', 'combined'] as const)('admits complete private Pagelet input in %s and retains its uncited ancestry in Chat history', async scope => {
        const inputs: Record<string, string>[] = [];
        mockCreateChatModel.mockResolvedValue(createStreamModel('A complete answer.', input => inputs.push(input)));
        const fixture = await createPageletSourceFixture();
        const service = new ChatService(createPlugin(fixture) as unknown as ConstructorParameters<typeof ChatService>[0]);
        const events: CanonicalAgentEvent[] = [];
        await service.streamLLM('Discuss the full text.', jest.fn(), undefined, [], { pageletHandoff: fixture.context,
            runSourceSelection: { schemaVersion: 1, scope, selectionId: 'selected-notes', userMessageId: 'pagelet-user' },
            onLifecycleEvent: event => events.push(event) });
        expect(inputs[0].input).toContain(JSON.stringify(fixture.context.body));
        const answer = events.flatMap(event => event.type === 'message_end' && event.message.role === 'assistant'
            ? [event.message] : []).at(-1);
        expect(answer?.inputLineage).toMatchObject({ completeness: 'complete', dependencies: expect.arrayContaining([
            expect.objectContaining({ kind: 'vault', path: 'research/ancestor.md' }),
        ]) });
        const history = answer ? [{ role: 'assistant' as const, content: 'A complete answer.', inputLineage: answer.inputLineage }] : [];
        await service.streamLLM('Continue the discussion.', jest.fn(), undefined, history, {
            runSourceSelection: { schemaVersion: 1, scope, selectionId: 'follow-up', userMessageId: 'follow-up-user' },
        });
        expect(inputs.at(-1)?.input).toContain('A complete answer.');
        service.dispose();
    });

    it.each(['mixed-notes', 'web-disabled', 'web-only', 'unknown', 'changed-uncited', 'changed-body', 'missing-web-owner'] as const)(
        'rejects %s Pagelet intake before provider projection', async scenario => {
            const inputs: Record<string, string>[] = [];
            mockCreateChatModel.mockResolvedValue(createStreamModel('Must not run.', input => inputs.push(input)));
            const fixture = await createPageletSourceFixture(['mixed-notes', 'web-disabled', 'missing-web-owner'].includes(scenario));
            let context = fixture.context;
            if (scenario === 'unknown') context = { ...context, inputEvidence: { ...context.inputEvidence!, lineage: unknownInputLineage() } };
            if (scenario === 'changed-uncited') fixture.fileContents['research/ancestor.md'] += '\nChanged after authoring.';
            if (scenario === 'changed-body') context = { ...context, body: `${context.body}\nInjected after verification.` };
            if (scenario === 'missing-web-owner') context = { ...context, inputEvidence: { ...context.inputEvidence!, sourceRecords: [] } };
            const service = new ChatService(createPlugin({ ...fixture, webSearchEnabled: scenario !== 'web-disabled' }) as unknown as ConstructorParameters<typeof ChatService>[0]);
            await expect(service.streamLLM('Discuss this attachment.', jest.fn(), undefined, [], { pageletHandoff: context,
                runSourceSelection: { schemaVersion: 1, scope: scenario === 'web-only' ? 'web' : scenario === 'mixed-notes' ? 'notes' : 'combined',
                    selectionId: 'selected-scope', userMessageId: 'pagelet-user' } })).rejects.toThrow('Pagelet');
            expect(inputs).toEqual([]);
            service.dispose();
        });

    it('reuses an injected surface session provider and disposes that session with Chat', async () => {
        const model = createStreamModel('Done.');
        mockCreateChatModel.mockResolvedValue(model);
        const plugin = createPlugin({ operationsAvailable: true });
        const provider = new OperationsToolProvider();
        const load = jest.spyOn(provider, 'load');
        const dispose = jest.fn();
        const session = {
            provider,
            capabilityProvider: provider,
            stageIntent: jest.fn(),
            confirm: jest.fn(),
            cancel: jest.fn(),
            cancelPending: jest.fn(),
            undoMany: jest.fn(),
            subscribe: jest.fn(() => () => undefined),
            dispose,
        } as unknown as OperationsSession;
        const service = new ChatService(
            plugin as unknown as ConstructorParameters<typeof ChatService>[0],
            session,
        );

        await service.streamLLM('Help me understand this note.', jest.fn());
        service.dispose();

        expect(load).toHaveBeenCalledTimes(1);
        expect(dispose).toHaveBeenCalledTimes(1);
    });

    it('emits exact governed Memory claim ids as turn metadata outside the model prompt', async () => {
        const modelInputs: Record<string, string>[] = [];
        const model = createStreamModel('Answer with saved understanding.', (input) => {
            modelInputs.push(input);
        });
        mockCreateChatModel.mockResolvedValue(model);
        const plugin = createPlugin({
            memoryExtractionPromptContext: {
                governedMemoryContext: [
                    '<governed_memory_context context_only="true">',
                    '{"kind":"governed_claim","content":"Prefer concise replies."}',
                    '</governed_memory_context>',
                ].join('\n'),
                governedMemoryTrace: [{
                    claimId: 'claim-exact-42',
                    effect: 'future_answers',
                    source: 'notes',
                    scope: 'current_vault',
                    sourcePaths: ['notes/preference.md'],
                }],
            },
        });
        const runtime = createRuntime(plugin, false, { skillContextProvider: null });
        const events: AgentEvent[] = [];

        await runtime.streamTurn({
            prompt: 'hello',
            memoryMode: 'auto',
            onEvent: (event) => events.push(event),
        });

        const memoryMetadata = events.find((event) => event.kind === 'turn-metadata');
        expect(memoryMetadata).toMatchObject({
            kind: 'turn-metadata',
            metadata: {
                hasMemoryContent: true,
                allowedMemorySourcePaths: [],
                contextUsed: [{
                    category: 'memory',
                    label: 'Saved understanding',
                    statusOnly: true,
                    memoryClaimId: 'claim-exact-42',
                    memoryEffect: 'future_answers',
                    memorySource: 'notes',
                    memoryScope: 'current_vault',
                }],
            },
        });
        expect(modelInputs[0]?.input).not.toContain('claim-exact-42');
        expect(JSON.stringify(memoryMetadata)).not.toContain('notes/preference.md');
    });

    it('exports builtin WebSearch capability when enabled for a DashScope-compatible provider', async () => {
        const modelInputs: Record<string, string>[] = [];
        const model = createStreamChunksModel([{ content: 'with web search' }], input => modelInputs.push(input));
        mockCreateChatModel.mockResolvedValue(model);
        const plugin = createPlugin({ webSearchEnabled: true });
        const service = new ChatService(plugin as unknown as ConstructorParameters<typeof ChatService>[0]);

        await service.streamLLM('use web search', jest.fn());

        const exportedToolNames = ((model.bindTools as jest.Mock).mock.calls[0]?.[0] as Array<{ function?: { name?: string } }>)
            .map((tool) => tool.function?.name);
        expect(exportedToolNames).not.toContain('webSearch');
        expect(exportedToolNames).toContain('load_tools');
        expect(deferredNames(modelInputs[0])).toContain('webSearch');
    });

    it('keeps WebSearch available while the Agent can honor a notes-only request', async () => {
        const model = createNoWebAnswerModel();
        mockCreateChatModel.mockResolvedValue(model);
        const plugin = createPlugin({ webSearchEnabled: true });
        const service = new ChatService(plugin as unknown as ConstructorParameters<typeof ChatService>[0]);

        const events: CanonicalAgentEvent[] = [];
        await service.streamLLM('只从我的笔记里找周至擅长什么', jest.fn(), undefined, undefined,
            { onLifecycleEvent: event => events.push(event) });

        const exportedToolNames = ((model.bindTools as jest.Mock).mock.calls[0]?.[0] as Array<{ function?: { name?: string } }>)
            .map((tool) => tool.function?.name)
            .sort();
        expect(exportedToolNames).toEqual(expectedFirstTurnToolNames());
        expect(events.some(event => event.type === 'tool_execution_end' && event.toolName === 'webSearch')).toBe(false);
    });

    it('exposes core proposals after opt-in without creating a card for an ordinary text answer', async () => {
        const modelInputs: Record<string, string>[] = [];
        const model = createStreamChunksModel([{ content: 'ordinary answer' }], input => modelInputs.push(input));
        mockCreateChatModel.mockResolvedValue(model);
        const plugin = createPlugin({ operationsAvailable: true });
        const service = new ChatService(plugin as unknown as ConstructorParameters<typeof ChatService>[0]);

        const staged: OperationsIntent[] = [];
        await service.streamLLM('Summarize the current note', jest.fn(), undefined, undefined, {
            onOperationsIntentStaged: (intent) => staged.push(intent),
        });

        const exportedToolNames = ((model.bindTools as jest.Mock).mock.calls[0]?.[0] as Array<{ function?: { name?: string } }>)
            .map((tool) => tool.function?.name);
        expect(exportedToolNames).toContain('load_tools');
        expect(deferredNames(modelInputs[0])).toEqual(expect.arrayContaining([
            'vault_create',
            'vault_append',
            'vault_process',
            'frontmatter_update',
        ]));
        expect(staged).toEqual([]);
    });

    it.each(['unavailable', 'revoked'] as const)('rejects a model-proposed Operations action when live availability is %s', async (mode) => {
        let modelTurn = 0;
        const model = {
            bindTools: jest.fn(() => model),
            stream: jest.fn(async function* () {
                modelTurn += 1;
                if (modelTurn === 1) {
                    if (mode === 'revoked') {
                        plugin.isOperationsAgentEnabled = false;
                    }
                    yield {
                        tool_call_chunks: [{
                            index: 0,
                            id: 'call_unbound_create',
                            name: 'vault_create',
                            args: JSON.stringify({
                                path: '0.unsorted/must-not-write.md',
                                content: 'must not write',
                            }),
                        }],
                        response_metadata: { finish_reason: 'tool_calls' as const },
                    };
                    return;
                }
                yield { content: 'ordinary answer' };
            }),
        };
        mockCreateChatModel.mockResolvedValue(model);
        const plugin = createPlugin({ operationsAvailable: mode === 'revoked' });
        const service = new ChatService(plugin as unknown as ConstructorParameters<typeof ChatService>[0]);
        const staged: OperationsIntent[] = [];
        const events: CanonicalAgentEvent[] = [];

        await service.streamLLM('Tell me a short joke.', jest.fn(), undefined, undefined, {
            onOperationsIntentStaged: (intent) => staged.push(intent),
            onLifecycleEvent: (event) => events.push(event),
        });

        expect(staged).toEqual([]);
        expect(events).toEqual(expect.arrayContaining([
            expect.objectContaining({
                type: 'tool_execution_end',
                toolName: 'vault_create',
                outcome: 'policy_rejected',
            }),
        ]));
    });

    it('exposes Operations without regex-narrowing a current-note-only save', async () => {
        const modelInputs: Record<string, string>[] = [];
        const model = createStreamChunksModel([{ content: 'proposal ready' }], input => modelInputs.push(input));
        mockCreateChatModel.mockResolvedValue(model);
        const plugin = createPlugin({ operationsAvailable: true });
        const service = new ChatService(plugin as unknown as ConstructorParameters<typeof ChatService>[0]);

        await service.streamLLM('Use the current note only and save this conclusion to this note.', jest.fn());

        const exportedToolNames = ((model.bindTools as jest.Mock).mock.calls[0]?.[0] as Array<{ function?: { name?: string } }>)
            .map((tool) => tool.function?.name)
            .sort();
        expect(exportedToolNames).toEqual(expectedFirstTurnToolNames());
        expect(deferredNames(modelInputs[0])).toEqual(expect.arrayContaining([
            'vault_move',
            'frontmatter_update',
            'remove_note_image',
            'vault_append',
            'vault_create',
            'vault_process',
        ]));
    });

    it.each([
        { prompt: 'Save this conclusion as a new note in my vault.', legacyUnknown: false },
        { prompt: '就按刚才讨论的方案来。', legacyUnknown: false },
        { prompt: 'Legacy request with unknown provenance.', legacyUnknown: true },
    ])('preserves completed Operations provenance for $prompt through direct apply', async ({ prompt, legacyUnknown }) => {
        let modelTurn = 0;
        const requests: string[] = [];
        const model = {
            bindTools: jest.fn(() => model),
            stream: jest.fn(async function* (input: unknown) {
                requests.push(JSON.stringify(input));
                modelTurn += 1;
                if (modelTurn === 1) {
                    yield {
                        tool_call_chunks: [{
                            index: 0,
                            id: 'call_create',
                            name: 'vault_create',
                            args: JSON.stringify({
                                mode: 'apply',
                                path: '0.unsorted/operations-e2e.md',
                                content: '# Operations E2E',
                            }),
                        }],
                        response_metadata: { finish_reason: 'tool_calls' as const },
                    };
                    return;
                }
                yield { content: 'The note has been saved.',
                    response_metadata: { finish_reason: 'stop' as const } };
            }),
        };
        mockCreateChatModel.mockResolvedValue(model);
        const plugin = createPlugin({ operationsAvailable: true });
        const files = new Map<string, { path: string }>();
        const vault = plugin.app.vault as typeof plugin.app.vault & {
            adapter: {
                exists: jest.Mock<(path: string) => Promise<boolean>>;
                mkdir: jest.Mock<(path: string) => Promise<void>>;
                write: jest.Mock<(path: string, content: string) => Promise<void>>;
                list: jest.Mock<(path: string) => Promise<{ files: string[]; folders: string[] }>>;
                read: jest.Mock<(path: string) => Promise<string>>;
                remove: jest.Mock<(path: string) => Promise<void>>;
            };
            create: jest.Mock<(path: string, content: string) => Promise<{ path: string }>>;
            process: jest.Mock;
            delete: jest.Mock;
        };
        vault.getAbstractFileByPath.mockImplementation((path: string) =>
            files.get(path) ?? (path === '0.unsorted' ? { path, children: [] } : null));
        vault.adapter = {
            exists: jest.fn(async (path: string) => path === '0.unsorted'),
            mkdir: jest.fn(async () => undefined),
            write: jest.fn(async () => undefined),
            list: jest.fn(async () => ({ files: [], folders: [] })),
            read: jest.fn(async () => ''),
            remove: jest.fn(async () => undefined),
        };
        vault.create = jest.fn(async (path: string) => {
            const file = { path };
            files.set(path, file);
            return file;
        });
        vault.process = jest.fn();
        vault.delete = jest.fn();
        const service = new ChatService(plugin as unknown as ConstructorParameters<typeof ChatService>[0]);
        const staged: OperationsIntent[] = [];
        const events: CanonicalAgentEvent[] = [];

        await service.streamLLM(
            prompt,
            jest.fn(),
            undefined,
            undefined,
            { memoryMode: 'skip-memory', onOperationsIntentStaged: (intent) => staged.push(intent),
                ...(legacyUnknown ? { inputLineage: unknownInputLineage([{ kind: 'user-text', messageId: 'operations-user' }]) }
                    : { runSourceSelection: { schemaVersion: 1 as const, scope: 'notes' as const,
                        selectionId: 'operations-selection', userMessageId: 'operations-user' } }),
                onLifecycleEvent: event => events.push(event) },
        );

        expect(staged).toHaveLength(1);
        expect(staged[0]).toMatchObject({
            state: 'pending',
            operations: [{
                name: 'vault_create',
                path: '0.unsorted/operations-e2e.md',
                expectedAfter: '# Operations E2E',
            }],
        });
        expect(vault.create).toHaveBeenCalledTimes(1);
        const canonical = createPaAgentPersistedTurn({ runId: events[0].runId, turnId: events[0].turnId,
            messages: events.flatMap(event => event.type === 'message_end' ? [event.message] : []) });
        expect(canonical.actionStates).toHaveLength(1);
        const pending = canonical.actionStates![0];
        expect(pending).toMatchObject({ owner: 'operations', phase: 'completed',
            inputLineage: { completeness: legacyUnknown ? 'unknown' : 'complete' } });

        expect(vault.create).toHaveBeenCalledWith('0.unsorted/operations-e2e.md', '# Operations E2E');
        const completed = service.refreshOperationsActionState(pending);
        expect(completed).toMatchObject({ phase: 'completed', inputLineage: pending.inputLineage });
        const store = new MemoryChatHistoryStore();
        const manager = new ChatHistoryManager({ store });
        await store.appendTurn(manager.serializeTurn({ kind: 'history', user: { role: 'user', content: prompt,
            inputLineage: completeInputLineage([{ kind: 'user-text', messageId: 'operations-user' }]) },
            assistant: { role: 'assistant', content: 'The note has been saved.',
                canonicalTurn: { ...canonical, actionStates: [completed] } } }, 'operations-conversation', 0));
        const hydrated = new ChatHistoryManager({ store }).deserializeTurn((await store.getTurns('operations-conversation'))[0]);
        const reopenedService = new ChatService(plugin as unknown as ConstructorParameters<typeof ChatService>[0]);
        const before = requests.length;
        try {
            await reopenedService.streamLLM('Explain the existing save result.', jest.fn(), undefined,
                [hydrated.userMessage, hydrated.assistantMessage], { memoryMode: 'skip-memory',
                    runSourceSelection: { schemaVersion: 1, scope: 'notes', selectionId: 'operations-followup', userMessageId: 'followup-user' } });
            if (legacyUnknown) expect(requests[before]).not.toContain(pending.operationId);
            else {
                expect(requests[before]).toContain(pending.operationId);
                expect(requests[before]).toContain('completed');
                expect(requests[before]).toContain('contextOnly');
            }
            expect(vault.create).toHaveBeenCalledTimes(1);
        } finally { reopenedService.dispose(); service.dispose(); await store.dispose(); }
    });

    it('rejects a prepared apply intent when the setting is revoked before execution', async () => {
        const plugin = createPlugin({ operationsAvailable: true });
        const vault = plugin.app.vault as typeof plugin.app.vault & {
            adapter: { exists: jest.Mock<(path: string) => Promise<boolean>> };
            create: jest.Mock;
        };
        vault.adapter = {
            exists: jest.fn(async (path: string) => path === '0.unsorted'),
        };
        vault.getAbstractFileByPath.mockImplementation((path: string) =>
            path === '0.unsorted' ? { path, children: [] } : null);
        vault.create = jest.fn();
        const service = new ChatService(plugin as unknown as ConstructorParameters<typeof ChatService>[0]);
        const session = (service as unknown as {
            operationsSession: {
                stageIntent(input: {
                    runId: string;
                    turnId: string;
                    mode?: 'apply' | 'preview';
                    operations: Array<{ toolCallId: string; name: 'vault_create' | 'vault_append'; input: unknown }>;
                }): Promise<OperationsIntent>;
            };
        }).operationsSession;
        const intent = await session.stageIntent({
            mode: 'apply',
            runId: 'run-revoked',
            turnId: 'turn-revoked',
            operations: [{
                toolCallId: 'call-revoked',
                name: 'vault_create',
                input: { path: '0.unsorted/revoked.md', content: 'Not written' },
            }],
        });
        plugin.isOperationsAgentEnabled = false;

        await expect(service.executeOperationsIntentFromAgent({ intentId: intent.id, runId: intent.runId,
            taskSourceReadGuard: { isCurrent: () => true, isPathAllowed: () => true, isNoteDomainAllowed: () => true } })).rejects.toThrow('no longer enabled');

        expect(vault.create).not.toHaveBeenCalled();
        service.cancelPendingOperations();
        service.dispose();
    });

    it('constructs the fallback Operations service without touching historical audit paths', async () => {
        const plugin = createPlugin({ operationsAvailable: true });
        const vault = plugin.app.vault as typeof plugin.app.vault & {
            adapter: {
                exists: jest.Mock<(path: string) => Promise<boolean>>;
                mkdir: jest.Mock<(path: string) => Promise<void>>;
                write: jest.Mock<(path: string, content: string) => Promise<void>>;
                read: jest.Mock<(path: string) => Promise<string>>;
                list: jest.Mock<(path: string) => Promise<{ files: string[]; folders: string[] }>>;
                remove: jest.Mock<(path: string) => Promise<void>>;
            };
            process: jest.Mock<(file: { path: string }, transform: (current: string) => string) => Promise<string>>;
        };
        const adapterCalls: Array<{ method: string; path: string }> = [];
        vault.adapter = {
            exists: jest.fn(async (path: string) => {
                adapterCalls.push({ method: 'exists', path });
                return path === 'notes';
            }),
            mkdir: jest.fn(async (path: string) => {
                adapterCalls.push({ method: 'mkdir', path });
            }),
            write: jest.fn(async (path: string) => {
                adapterCalls.push({ method: 'write', path });
            }),
            read: jest.fn(async (path: string) => {
                adapterCalls.push({ method: 'read', path });
                return path === 'notes/review.md' ? 'before' : '';
            }),
            list: jest.fn(async (path: string) => {
                adapterCalls.push({ method: 'list', path });
                return { files: [], folders: [] };
            }),
            remove: jest.fn(async (path: string) => {
                adapterCalls.push({ method: 'remove', path });
            }),
        };
        vault.getAbstractFileByPath.mockImplementation((path: string) =>
            path === 'notes/review.md' ? { path, extension: 'md' } : null);
        let currentNoteText = 'before';
        vault.cachedRead.mockImplementation(async () => currentNoteText);
        vault.process = jest.fn(async (_file, transform) => {
            currentNoteText = transform(currentNoteText);
            return currentNoteText;
        });
        const service = new ChatService(plugin as unknown as ConstructorParameters<typeof ChatService>[0]);
        const session = (service as unknown as {
            operationsSession: {
                stageIntent(input: {
                    runId: string;
                    turnId: string;
                    mode?: 'apply' | 'preview';
                    operations: Array<{ toolCallId: string; name: 'vault_create' | 'vault_append'; input: unknown }>;
                }): Promise<OperationsIntent>;
            };
        }).operationsSession;
        const intent = await session.stageIntent({
            mode: 'apply',
            runId: 'run-fallback-audit-retirement',
            turnId: 'turn-fallback-audit-retirement',
            operations: [{
                toolCallId: 'call-fallback-audit-retirement',
                name: 'vault_append',
                input: { path: 'notes/review.md', content: '\nafter' },
            }],
        });

        const execution = await service.executeOperationsIntentFromAgent({ intentId: intent.id, runId: intent.runId,
            taskSourceReadGuard: { isCurrent: () => true, isPathAllowed: () => true, isNoteDomainAllowed: () => true } });
        expect(execution.state).toBe('completed');
        const receiptId = execution.operations.find((result) => result.receiptId)?.receiptId;
        expect(receiptId).toBeDefined();
        expect(await service.undoOperations([receiptId!])).toEqual([
            expect.objectContaining({ status: 'undone' }),
        ]);
        service.dispose();

        const auditPath = '.obsidian/plugins/personal-assistant/audit';
        expect(adapterCalls.filter(({ path }) => path === auditPath || path.startsWith(`${auditPath}/`))).toEqual([]);
    });

    it('passes a Chinese no-web instruction to the Agent while WebSearch remains available', async () => {
        const modelInputs: Record<string, string>[] = [];
        const model = createNoWebAnswerModel((input) => {
            modelInputs.push(input);
        });
        mockCreateChatModel.mockResolvedValue(model);
        const plugin = createPlugin({ webSearchEnabled: true });
        const service = new ChatService(plugin as unknown as ConstructorParameters<typeof ChatService>[0]);
        const canonicalEvents: CanonicalAgentEvent[] = [];
        const chatHistory: ChatMessage[] = [
            {
                role: 'user',
                content: '不要联网，看一下杭州今天的天气',
            },
            {
                role: 'assistant',
                content: '我目前只有 webSearch 这个工具可以查天气。',
            },
        ];

        await service.streamLLM(
            '不要联网，看一下杭州今天的天气',
            jest.fn(),
            undefined,
            chatHistory,
            { onLifecycleEvent: (event) => canonicalEvents.push(event) },
        );

        const exportedToolNames = ((model.bindTools as jest.Mock).mock.calls[0]?.[0] as Array<{ function?: { name?: string } }>)
            .map((tool) => tool.function?.name)
            .sort();
        expect(exportedToolNames).toEqual(expectedFirstTurnToolNames());
        expect(modelInputs[0]?.tool_definitions).toContain('webSearch');
        expect(modelInputs[0]?.input).toContain('Recent chat history');
        expect(modelInputs[0]?.input).toContain('我目前只有 webSearch');
        expect(modelInputs[0]?.input).toContain('不要联网，看一下杭州今天的天气');
        expect(canonicalEvents.some(event => event.type === 'tool_execution_end' && event.toolName === 'webSearch')).toBe(false);
        expect(canonicalEvents.find((event) => event.type === 'agent_end')).toMatchObject({
            status: 'completed',
            metadata: expect.not.objectContaining({
                warnings: expect.any(Array),
            }),
        });
    });

    it('does not let polluted User Profile suppress available WebSearch', async () => {
        const modelInputs: Record<string, string>[] = [];
        const model = createStreamChunksModel([{ content: 'weather answer' }], (input) => {
            modelInputs.push(input);
        });
        mockCreateChatModel.mockResolvedValue(model);
        const plugin = createPlugin({
            webSearchEnabled: true,
            memoryExtractionPromptContext: {
                userProfile: [
                    '# User Profile',
                    '- 不要联网，看一下杭州今天的天气。',
                    '- I prefer concise plans.',
                ].join('\n'),
            },
        });
        const service = new ChatService(plugin as unknown as ConstructorParameters<typeof ChatService>[0]);

        await service.streamLLM('看一下杭州今天的天气', jest.fn());

        const exportedToolNames = ((model.bindTools as jest.Mock).mock.calls[0]?.[0] as Array<{ function?: { name?: string } }>)
            .map((tool) => tool.function?.name)
            .sort();
        expect(exportedToolNames).toEqual(expectedFirstTurnToolNames());
        expect(modelInputs[0]?.tool_definitions).toContain('webSearch');
        expect(modelInputs[0]?.input).not.toContain('不要联网');
        expect(modelInputs[0]?.input).not.toContain('杭州今天的天气。');
        expect(modelInputs[0]?.input).toContain('I prefer concise plans.');
        expect(modelInputs[0]?.input).not.toContain('explicitly forbids web or internet access');
    });

    it('keeps the current no-web instruction visible despite a WebSearch profile preference', async () => {
        const modelInputs: Record<string, string>[] = [];
        const model = createNoWebAnswerModel((input) => {
            modelInputs.push(input);
        });
        mockCreateChatModel.mockResolvedValue(model);
        const plugin = createPlugin({
            webSearchEnabled: true,
            memoryExtractionPromptContext: {
                userProfile: [
                    '# User Profile',
                    '- I usually prefer web search for weather checks.',
                    '- I prefer concise plans.',
                ].join('\n'),
            },
        });
        const service = new ChatService(plugin as unknown as ConstructorParameters<typeof ChatService>[0]);

        const events: CanonicalAgentEvent[] = [];
        await service.streamLLM('不要联网，看一下杭州今天的天气', jest.fn(), undefined, undefined,
            { onLifecycleEvent: event => events.push(event) });

        const exportedToolNames = ((model.bindTools as jest.Mock).mock.calls[0]?.[0] as Array<{ function?: { name?: string } }>)
            .map((tool) => tool.function?.name)
            .sort();
        expect(exportedToolNames).toEqual(expectedFirstTurnToolNames());
        expect(modelInputs[0]?.tool_definitions).toContain('webSearch');
        expect(events.some(event => event.type === 'tool_execution_end' && event.toolName === 'webSearch')).toBe(false);
        expect(modelInputs[0]?.input).toContain('I usually prefer web search for weather checks.');
    });

    it.each([
        {},
        { skillContextEnabled: false, enabledSkillIds: [] },
        { skillContextEnabled: true, enabledSkillIds: ['obsidian-markdown'] },
    ])('keeps all bundled guides available despite retired settings %j', async (legacySettings) => {
        const inputs: Record<string, string>[] = [];
        const model = createStreamChunksModel([{ content: 'weather answer' }], (input) => inputs.push(input));
        mockCreateChatModel.mockResolvedValue(model);
        const plugin = createPlugin({
            webSearchEnabled: true,
            ...legacySettings,
        });
        const service = new ChatService(plugin as unknown as ConstructorParameters<typeof ChatService>[0]);

        await service.streamLLM('看一下杭州今天的天气', jest.fn());

        const exportedToolNames = ((model.bindTools as jest.Mock).mock.calls[0]?.[0] as Array<{ function?: { name?: string } }>)
            .map((tool) => tool.function?.name)
            .sort();
        expect(exportedToolNames).toEqual(expectedFirstTurnToolNames());
        expect(inputs[0].available_skills).toContain('obsidian-markdown');
        expect(inputs[0].available_skills).toContain('obsidian-bases');
        expect(inputs[0].available_skills).toContain('json-canvas');
    });
});
