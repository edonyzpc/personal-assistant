import { getCatalogChatSpec, type ChatModelCapacitySpec } from './chat-model-catalog';
import { getPlatformRuntimeTimerScope } from '../platform-dom';

export type ChatContextWindowSource = 'manual' | 'verified' | 'default';

export interface ChatContextWindowRoute {
    connectionId: string;
    endpoint: string;
    model: string;
    thinking: boolean;
}

export interface PersistedChatContextWindowSpec {
    connectionId: string;
    endpointId: string;
    model: string;
    thinking: boolean;
    contextWindowTokens?: number;
    maxInputTokens?: number;
    maxOutputTokens?: number;
    sourceUrl: string;
    verifiedAt: string;
}

export interface ChatModelMetadataTransportResponse {
    status: number;
    json: unknown;
}

export type ChatModelMetadataTransport = (input: {
    url: URL;
    token: string;
    signal: AbortSignal;
}) => Promise<ChatModelMetadataTransportResponse>;

export interface ResolvedChatContextWindow {
    routeKey: string;
    contextWindowTokens: number;
    windowSource: ChatContextWindowSource;
    autoContextWindowTokens?: number;
    maxInputTokens?: number;
    maxOutputTokens?: number;
}

export interface ChatContextWindowChange {
    routeKey: string;
}

export const CHAT_MODEL_CONTEXT_STORAGE_KEY = 'personal-assistant:chat-model-context:v1';
export const FALLBACK_CHAT_CONTEXT_WINDOW_TOKENS = 200_000;

type StoredContextRoute = Omit<ChatContextWindowRoute, 'endpoint'> & { endpointId: string };
export type ChatContextLocalStorage = {
    loadLocalStorage(key: string): unknown;
    saveLocalStorage(key: string, value: unknown): void;
};

interface ContextDatabase {
    schemaVersion: 1;
    records: PersistedChatContextWindowSpec[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function positiveSafeInteger(value: unknown): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function isSafeSourceUrl(value: string): boolean {
    try {
        const url = new URL(value);
        return url.protocol === 'https:' && url.username === '' && url.password === ''
            && ![...url.searchParams.keys()].some(name => SENSITIVE_QUERY_KEYS.has(name.toLowerCase()));
    } catch {
        return false;
    }
}

function normalizeText(value: unknown): string {
    return typeof value === 'string' ? value.trim() : '';
}

function normalizedChatContextRoute(route: ChatContextWindowRoute): ChatContextWindowRoute {
    return {
        connectionId: normalizeText(route.connectionId),
        endpoint: normalizeText(route.endpoint),
        model: normalizeText(route.model),
        thinking: route.thinking === true,
    };
}

const SENSITIVE_QUERY_KEYS = new Set([
    'authorization', 'api_key', 'api-key', 'apikey', 'key', 'token', 'access_token', 'access-token',
]);

/**
 * Route identity includes the deployment path and non-secret routing parameters. URL
 * credentials and Key-bearing query parameters are deliberately not copied into persisted keys.
 */
export function chatEndpointId(endpoint: string): string {
    const value = normalizeText(endpoint);
    try {
        const url = new URL(value);
        url.username = '';
        url.password = '';
        for (const [name] of [...url.searchParams]) {
            if (SENSITIVE_QUERY_KEYS.has(name.toLowerCase())) url.searchParams.delete(name);
        }
        return url.toString().replace(/\/$/, '');
    } catch {
        return value.replace(/[?#].*$/, '');
    }
}

export function chatContextRouteKey(route: Omit<ChatContextWindowRoute, 'endpoint'> & { endpointId: string }): string {
    return JSON.stringify(['chat', route.connectionId, route.endpointId, route.model, route.thinking]);
}

function persistedRouteKey(route: StoredContextRoute): string {
    return chatContextRouteKey(route);
}

function validSpec(spec: PersistedChatContextWindowSpec | undefined): spec is PersistedChatContextWindowSpec {
    return Boolean(spec && (
        positiveSafeInteger(spec.contextWindowTokens)
        || positiveSafeInteger(spec.maxInputTokens)
        || positiveSafeInteger(spec.maxOutputTokens)
    ));
}

function decodeDatabase(value: unknown): ContextDatabase {
    if (!isRecord(value) || value.schemaVersion !== 1 || !Array.isArray(value.records)) {
        return { schemaVersion: 1, records: [] };
    }
    const records = value.records.filter((item): item is PersistedChatContextWindowSpec => {
        if (!isRecord(item)) return false;
        return typeof item.connectionId === 'string' && item.connectionId.trim().length > 0
            && typeof item.endpointId === 'string' && item.endpointId.trim().length > 0
            && typeof item.model === 'string' && item.model.trim().length > 0
            && typeof item.thinking === 'boolean'
            && typeof item.sourceUrl === 'string' && isSafeSourceUrl(item.sourceUrl)
            && typeof item.verifiedAt === 'string'
            && item.verifiedAt.trim().length > 0
            && (item.contextWindowTokens === undefined || positiveSafeInteger(item.contextWindowTokens))
            && (item.maxInputTokens === undefined || positiveSafeInteger(item.maxInputTokens))
            && (item.maxOutputTokens === undefined || positiveSafeInteger(item.maxOutputTokens));
    });
    return { schemaVersion: 1, records };
}

/** Device/vault-local successful metadata. It never becomes user AI settings. */
export class ChatModelContextWindowStore {
    private database: ContextDatabase;

    constructor(private readonly storage: ChatContextLocalStorage) {
        this.database = decodeDatabase(this.readStorage());
    }

    get(route: ChatContextWindowRoute): PersistedChatContextWindowSpec | undefined {
        const key = persistedRouteKey({ ...normalizedChatContextRoute(route),
            endpointId: chatEndpointId(route.endpoint) });
        const spec = this.database.records.find(item => persistedRouteKey(item) === key);
        return validSpec(spec) ? { ...spec } : undefined;
    }

    hasCompleteWindow(route: ChatContextWindowRoute): boolean {
        return positiveSafeInteger(this.get(route)?.contextWindowTokens);
    }

    save(route: ChatContextWindowRoute, spec: Omit<PersistedChatContextWindowSpec,
        'connectionId' | 'endpointId' | 'model' | 'thinking'>): boolean {
        if (!positiveSafeInteger(spec.contextWindowTokens)
            && !positiveSafeInteger(spec.maxInputTokens)
            && !positiveSafeInteger(spec.maxOutputTokens)) return false;
        const normalizedRoute = normalizedChatContextRoute(route);
        const key = persistedRouteKey({
            ...normalizedRoute,
            endpointId: chatEndpointId(normalizedRoute.endpoint),
        });
        const previous = this.database.records.find(item => persistedRouteKey(item) === key);
        const merge = (next?: number, old?: number): number | undefined => (
            positiveSafeInteger(next) ? next : positiveSafeInteger(old) ? old : undefined
        );
        const record: PersistedChatContextWindowSpec = {
            connectionId: normalizedRoute.connectionId,
            endpointId: chatEndpointId(normalizedRoute.endpoint),
            model: normalizedRoute.model,
            thinking: normalizedRoute.thinking,
            contextWindowTokens: merge(spec.contextWindowTokens, previous?.contextWindowTokens),
            maxInputTokens: merge(spec.maxInputTokens, previous?.maxInputTokens),
            maxOutputTokens: merge(spec.maxOutputTokens, previous?.maxOutputTokens),
            sourceUrl: spec.sourceUrl,
            verifiedAt: spec.verifiedAt,
        };
        const specChanged = previous === undefined
            || previous.contextWindowTokens !== record.contextWindowTokens
            || previous.maxInputTokens !== record.maxInputTokens
            || previous.maxOutputTokens !== record.maxOutputTokens;
        if (!specChanged) return false;
        const records = this.database.records.filter(item => persistedRouteKey(item) !== key);
        records.push(record);
        records.sort((a, b) => persistedRouteKey(a).localeCompare(persistedRouteKey(b)));
        this.database = { schemaVersion: 1, records };
        this.storage.saveLocalStorage(CHAT_MODEL_CONTEXT_STORAGE_KEY, this.database);
        return true;
    }

    invalidateConnection(connectionId: string): void {
        const records = this.database.records.filter(item => item.connectionId !== connectionId);
        if (records.length === this.database.records.length) return;
        this.database = { schemaVersion: 1, records };
        this.storage.saveLocalStorage(CHAT_MODEL_CONTEXT_STORAGE_KEY,
            records.length ? this.database : null);
    }

    private readStorage(): unknown {
        try {
            return this.storage.loadLocalStorage(CHAT_MODEL_CONTEXT_STORAGE_KEY);
        } catch {
            return null;
        }
    }
}

export function manualChatContextWindowTokens(
    overrides: { chat?: Record<string, number> } | undefined,
    route: ChatContextWindowRoute,
): number | undefined {
    const value = overrides?.chat?.[normalizeText(route.model)];
    return positiveSafeInteger(value) ? value : undefined;
}

export function resolveChatContextWindow(input: {
    route: ChatContextWindowRoute;
    manualTokens?: number;
    persistedSpec?: PersistedChatContextWindowSpec;
    catalogSpec?: ChatModelCapacitySpec;
}): ResolvedChatContextWindow {
    const route = normalizedChatContextRoute(input.route);
    const routeKey = chatContextRouteKey({
        ...route,
        endpointId: chatEndpointId(route.endpoint),
    });
    const catalog = input.catalogSpec ?? getCatalogChatSpec(route.endpoint, route.model, route.thinking);
    const persisted = input.persistedSpec;
    const verifiedTokens = persisted?.contextWindowTokens ?? catalog?.contextWindowTokens;
    const maxInputTokens = persisted?.maxInputTokens ?? catalog?.maxInputTokens;
    const maxOutputTokens = persisted?.maxOutputTokens ?? catalog?.maxOutputTokens;
    const autoContextWindowTokens = positiveSafeInteger(verifiedTokens) ? verifiedTokens : undefined;
    const manualTokens = positiveSafeInteger(input.manualTokens) ? input.manualTokens : undefined;

    return {
        routeKey,
        contextWindowTokens: manualTokens ?? autoContextWindowTokens ?? FALLBACK_CHAT_CONTEXT_WINDOW_TOKENS,
        windowSource: manualTokens !== undefined ? 'manual' : positiveSafeInteger(verifiedTokens) ? 'verified' : 'default',
        ...(manualTokens !== undefined ? { autoContextWindowTokens } : {}),
        ...(positiveSafeInteger(maxInputTokens) ? { maxInputTokens } : {}),
        ...(positiveSafeInteger(maxOutputTokens) ? { maxOutputTokens } : {}),
    };
}

function officialDashScopeChatBaseURL(endpoint: string): URL | undefined {
    try {
        const url = new URL(normalizeText(endpoint));
        if (url.protocol === 'https:'
            && url.username === '' && url.password === '' && url.port === ''
            && url.search === '' && url.hash === ''
            && (url.hostname === 'dashscope.aliyuncs.com' || url.hostname === 'dashscope-intl.aliyuncs.com')
            && (url.pathname === '/compatible-mode/v1' || url.pathname === '/compatible-mode/v1/')) {
            return url;
        }
        return undefined;
    } catch {
        return undefined;
    }
}

export function isDashScopeOfficialRoute(endpoint: string): boolean {
    return officialDashScopeChatBaseURL(endpoint) !== undefined;
}

export function isOfficialChatModelCatalogUrl(url: URL): boolean {
    return url.protocol === 'https:' && url.username === '' && url.password === '' && url.port === ''
        && (url.hostname === 'dashscope.aliyuncs.com' || url.hostname === 'dashscope-intl.aliyuncs.com')
        && url.pathname === '/api/v1/models'
        && url.hash === ''
        && url.searchParams.getAll('model').length === 1
        && normalizeText(url.searchParams.get('model')) !== ''
        && url.searchParams.getAll('page_no').length === 1
        && url.searchParams.get('page_no') === '1'
        && url.searchParams.getAll('page_size').length === 1
        && url.searchParams.get('page_size') === '1'
        && [...url.searchParams.keys()].every(name => name === 'model' || name === 'page_no' || name === 'page_size');
}

export function officialChatModelCatalogUrl(endpoint: string, model: string): URL | undefined {
    const modelId = normalizeText(model);
    if (!modelId || !isDashScopeOfficialRoute(endpoint)) return undefined;
    const url = new URL('/api/v1/models', normalizeText(endpoint));
    url.searchParams.set('model', modelId);
    url.searchParams.set('page_no', '1');
    url.searchParams.set('page_size', '1');
    return url;
}


function officialModelList(payload: unknown): unknown[] {
    if (!isRecord(payload)
        || payload.code !== null
        || payload.success !== true
        || !isRecord(payload.output)
        || payload.output.page_no !== 1
        || payload.output.page_size !== 1
        || payload.output.total !== 1
        || !Array.isArray(payload.output.models)) {
        return [];
    }
    return payload.output.models;
}

function exactModelRecord(payload: unknown, model: string): Record<string, unknown> | undefined {
    const matches = officialModelList(payload)
        .filter(item => isRecord(item) && normalizeText(item.model) === model);
    return matches.length === 1 ? matches[0] as Record<string, unknown> : undefined;
}

function readModelInfoFields(item: Record<string, unknown>, thinking: boolean): ChatModelCapacitySpec {
    if (!isRecord(item.model_info)) return {};
    const info = item.model_info;
    return {
        ...(positiveSafeInteger(info.context_window) ? { contextWindowTokens: info.context_window } : {}),
        ...(thinking
            ? (positiveSafeInteger(info.reasoning_max_input_tokens)
                ? { maxInputTokens: info.reasoning_max_input_tokens }
                : {})
            : (positiveSafeInteger(info.max_input_tokens) ? { maxInputTokens: info.max_input_tokens } : {})),
        ...(thinking
            ? (positiveSafeInteger(info.reasoning_max_output_tokens)
                ? { maxOutputTokens: info.reasoning_max_output_tokens }
                : {})
            : (positiveSafeInteger(info.max_output_tokens) ? { maxOutputTokens: info.max_output_tokens } : {})),
    };
}

export class ChatModelMetadataLookup {
    constructor(private readonly options: {
        store: ChatModelContextWindowStore;
        transport?: ChatModelMetadataTransport;
        timeoutMs?: number;
    }) {}

    async lookup(input: {
        route: ChatContextWindowRoute;
        token: string;
        isCurrent(): boolean;
    }): Promise<boolean> {
        const route = normalizedChatContextRoute(input.route);
        const url = officialChatModelCatalogUrl(route.endpoint, route.model);
        if (!url || !input.token) return false;
        if (this.options.transport === undefined) return false;
        const controller = new AbortController();
        const timerScope = getPlatformRuntimeTimerScope();
        const timeout = timerScope.setTimeout(() => controller.abort(), this.options.timeoutMs ?? 10_000);
        try {
            const response = await this.options.transport({ url, token: input.token, signal: controller.signal });
            if (response.status !== 200) return false;
            const payload: unknown = response.json;
            const item = exactModelRecord(payload, route.model);
            if (!item) return false;
            const spec = readModelInfoFields(item, route.thinking);
            if (!spec.contextWindowTokens && !spec.maxInputTokens && !spec.maxOutputTokens) return false;
            if (!input.isCurrent()) {
                return false;
            }
            return this.options.store.save(route, {
                ...spec,
                sourceUrl: url.toString(),
                verifiedAt: new Date().toISOString(),
            });
        } catch {
            return false;
        } finally {
            timerScope.clearTimeout(timeout);
        }
    }
}
