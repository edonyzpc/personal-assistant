import catalogJson from "./chat-model-catalog.json";

export type ChatModelCatalogEndpointId =
    | "dashscope-cn"
    | "dashscope-intl"
    | "openai";

export type ChatModelCapacityFieldName =
    | "contextWindowTokens"
    | "maxInputTokens"
    | "maxOutputTokens";

export interface ChatModelCapacitySpec {
    contextWindowTokens?: number;
    maxInputTokens?: number;
    maxOutputTokens?: number;
}

export interface ChatModelCatalogSource {
    kind: "official";
    name: string;
    url: string;
    retrievedAt?: string;
    reviewedAt?: string;
    inputSha256?: string;
    sourceSha256?: string;
    endpoints?: ChatModelCatalogEndpointId[];
}

export interface ChatModelCatalogEntry extends ChatModelCapacitySpec {
    endpointId: ChatModelCatalogEndpointId;
    modelId: string;
    thinking: boolean;
    provenance: Partial<Record<ChatModelCapacityFieldName, string>>;
}

export interface ChatModelCatalogSnapshot {
    schemaVersion: number;
    catalogVersion: string;
    reviewedAt: string;
    input: {
        id: string;
        sha256: string;
        version: number;
        recordCount: number;
        omittedCandidateCount?: number;
    };
    endpoints: Record<ChatModelCatalogEndpointId, { baseUrl: string }>;
    normalization: {
        modelIds: string;
        aliases: string;
        canonicalModelIds: string;
        baseUrls: string;
    };
    mergePolicy: string[];
    sources: Record<string, ChatModelCatalogSource>;
    entries: ChatModelCatalogEntry[];
}

export const CHAT_MODEL_CATALOG_SNAPSHOT =
    catalogJson as ChatModelCatalogSnapshot;

const entriesByKey = new Map<string, ChatModelCatalogEntry>();

const MODEL_WIDE_THINKING_WINDOW_ROUTES = new Set([
    "dashscope-cn\u0000deepseek-v4-pro",
    "dashscope-intl\u0000deepseek-v4-pro",
]);

function registerEntry(entry: ChatModelCatalogEntry): void {
    const mode = entry.thinking ? "thinking" : "default";
    entriesByKey.set(`${entry.endpointId}\u0000${entry.modelId}\u0000${mode}`, entry);
}

for (const entry of CHAT_MODEL_CATALOG_SNAPSHOT.entries) {
    registerEntry(entry);
}

function normalizeStockBaseURL(baseURL: string): ChatModelCatalogEndpointId | undefined {
    let url: URL;
    try {
        url = new URL(baseURL);
    } catch {
        return undefined;
    }

    if (url.protocol !== "https:"
        || url.username !== ""
        || url.password !== ""
        || url.port !== ""
        || url.search !== ""
        || url.hash !== "") {
        return undefined;
    }

    const normalizedPath = url.pathname.replace(/\/+$/, "");
    for (const [endpointId, endpoint] of Object.entries(CHAT_MODEL_CATALOG_SNAPSHOT.endpoints)) {
        const stockURL = new URL(endpoint.baseUrl);
        if (url.hostname === stockURL.hostname && normalizedPath === stockURL.pathname) {
            return endpointId as ChatModelCatalogEndpointId;
        }
    }
    return undefined;
}

export function getCatalogChatSpec(
    baseURL: string,
    model: string,
    thinking: boolean,
): ChatModelCapacitySpec | undefined {
    const endpointId = normalizeStockBaseURL(baseURL);
    if (endpointId === undefined) return undefined;

    const mode = thinking ? "thinking" : "default";
    const entryKey = `${endpointId}\u0000${model}\u0000${mode}`;
    const entry = entriesByKey.get(entryKey);

    if (entry === undefined && thinking) {
        // The official Pro page has one model-wide table and no thinking-specific
        // rows. Reuse only that verified window; leave mode-specific limits absent.
        if (!MODEL_WIDE_THINKING_WINDOW_ROUTES.has(`${endpointId}\u0000${model}`)) {
            return undefined;
        }
        const modelWideEntry = entriesByKey.get(`${endpointId}\u0000${model}\u0000default`);
        return modelWideEntry?.contextWindowTokens === undefined
            ? undefined
            : { contextWindowTokens: modelWideEntry.contextWindowTokens };
    }

    if (entry === undefined) return undefined;

    return {
        ...(entry.contextWindowTokens !== undefined
            ? { contextWindowTokens: entry.contextWindowTokens }
            : {}),
        ...(entry.maxInputTokens !== undefined
            ? { maxInputTokens: entry.maxInputTokens }
            : {}),
        ...(entry.maxOutputTokens !== undefined
            ? { maxOutputTokens: entry.maxOutputTokens }
            : {}),
    };
}
