/* Copyright 2023 edonyzpc */
import { Notice, Platform, getFrontMatterInfo, type FrontMatterInfo } from 'obsidian'
import { ChatOpenAI, type ChatOpenAICallOptions, type ClientOptions } from '@langchain/openai';
import { OpenAIEmbeddings } from '@langchain/openai';

import { computeContentHash } from '../vss-helpers';
import {
    createScopedObsidianFetch,
    traceProviderDispatch,
    type ProviderRequestTrace,
    type ProviderRequestDiagnostic,
    type ProviderRequestCancellationCapability,
    type ProviderRequestScope,
} from './obsidian-fetch';
import { getPluginUiLanguage, pluginT } from '../locales/plugin';
import { getPlatformDocument } from '../platform-dom';
import { throwIfAborted } from './chat-utils';
import { prepareProviderAdmission, runProviderAdmission } from './provider-admission-error';
import { onProviderFailedAttempt } from './provider-retry-policy';
import type { AgentDebugCallScope } from './agent-debug-port';
import type { PaAgentModelBudgetFacts } from './context/PaAgentContextBudget';
import { resolveAIConnection, resolveLegacyAIProviderId } from './ai-connection-resolver';
import type { AIPurpose, AIConnectionsSettings, AIConnectionResolution } from './ai-connection-types';
import {
    FALLBACK_CHAT_CONTEXT_WINDOW_TOKENS,
    manualChatContextWindowTokens,
    resolveChatContextWindow,
    type ResolvedChatContextWindow,
} from './chat-model-context-window';
import { OPENAI_TERRA_MODEL, PaChatOpenAI } from './openai-responses-adapter';

export type ChatTransport = 'obsidian' | 'native';

export type ChatTransportResolutionReason =
    | 'requested_transport'
    | 'ios_dashscope_native_body_unreliable';

export interface ChatTransportResolution {
    requested: ChatTransport;
    effective: ChatTransport;
    networkBridge: 'global-fetch' | 'obsidian-request-url';
    responseDelivery: 'incremental' | 'buffered';
    cancellationCapability: ProviderRequestCancellationCapability;
    reason: ChatTransportResolutionReason;
}

export type APITokenCacheState = "unknown" | "present" | "missing";
export type AIReadinessScope = "chat" | "memory";
export type AIReadinessIssue =
    | "provider_missing"
    | "provider_unsupported"
    | "base_url_missing"
    | "chat_model_missing"
    | "embedding_model_missing"
    | "token_unknown"
    | "token_missing";

export interface AIReadinessSettings {
    aiProvider: string;
    baseURL: string;
    chatModelName: string;
    embeddingModelName: string;
}

export interface AIReadinessSnapshot extends AIReadinessSettings {
    scope: AIReadinessScope;
    ready: boolean;
    issue: AIReadinessIssue | null;
    tokenState: APITokenCacheState;
    hasToken: boolean;
}

const SUPPORTED_AI_PROVIDERS = new Set(["qwen", "openai"]);

function normalizeRequiredValue(value: unknown): string {
    return typeof value === "string" ? value.trim() : "";
}

export function assessAIReadiness(
    settings: AIReadinessSettings,
    tokenState: APITokenCacheState,
    scope: AIReadinessScope = "chat",
): AIReadinessSnapshot {
    const aiProvider = normalizeRequiredValue(settings.aiProvider).toLowerCase();
    const baseURL = normalizeRequiredValue(settings.baseURL);
    const chatModelName = normalizeRequiredValue(settings.chatModelName);
    const embeddingModelName = normalizeRequiredValue(settings.embeddingModelName);
    let issue: AIReadinessIssue | null = null;

    if (!aiProvider) issue = "provider_missing";
    else if (!SUPPORTED_AI_PROVIDERS.has(aiProvider)) issue = "provider_unsupported";
    else if (!baseURL) issue = "base_url_missing";
    else if (!chatModelName) issue = "chat_model_missing";
    else if (scope === "memory" && !embeddingModelName) issue = "embedding_model_missing";
    else if (tokenState === "unknown") issue = "token_unknown";
    else if (tokenState === "missing") issue = "token_missing";

    return {
        scope,
        ready: issue === null,
        issue,
        tokenState,
        hasToken: tokenState === "present",
        aiProvider,
        baseURL,
        chatModelName,
        embeddingModelName,
    };
}

function throwForReadiness(readiness: AIReadinessSnapshot): never {
    switch (readiness.issue) {
        case "provider_missing":
            throw new Error("AI provider not configured. Complete setup in Settings.");
        case "provider_unsupported":
            throw new Error(`Unsupported AI provider: ${readiness.aiProvider}`);
        case "embedding_model_missing":
            throw new Error("AI provider configuration incomplete. Check base URL and embedding model in Settings.");
        case "base_url_missing":
        case "chat_model_missing":
            throw new Error("AI provider configuration incomplete. Check base URL and model in Settings.");
        case "token_unknown":
        case "token_missing":
            throw new Error("AI API token not configured. Add a valid token in Settings.");
        default:
            throw new Error("AI provider configuration is not ready.");
    }
}

export type NativeToolCallingCapabilityStatus = "disabled" | "unsupported" | "supported";

export interface NativeToolCallingCapability {
    supported: boolean;
    status: NativeToolCallingCapabilityStatus;
    provider: string;
    model: string;
    baseURL: string;
    reason: string;
}

export interface NativeToolCallingValidation {
    provider: string;
    model: string;
    baseURL: string;
}

export interface NativeToolCallingCapabilityOptions {
    internalGate?: boolean;
    validatedModels?: readonly NativeToolCallingValidation[];
}

// Tool-calling protocol matrix (canonical PA streaming support, v2.0.0):
//   provider=openai  → transport=openai-compatible-stream, streamingToolCalls=true, preservesToolCallId=true,
//                      earliest observable shape = AIMessageChunk.tool_call_chunks or additional_kwargs.tool_calls.
//   provider=qwen    → transport=openai-compatible-stream, streamingToolCalls=true. On iOS, DashScope uses
//                      Obsidian's buffered response bridge because WKWebView global fetch can receive the response
//                      while leaving both SSE and JSON body consumption unresolved.
//                      Provider tool-call ids may be empty; PA reassembles by index/order and generates local ids.
//                      Pagelet now checks the configured model through its real tool-bearing
//                      provider request; the static model list below is historical validation
//                      metadata and must not gate Pagelet discovery.
//   Unsupported providers (e.g. Ollama) must error out rather than fall back — the legacy json-planning-loop /
//   non-streaming-transport paths were removed with v2.0.0 (see PaAgentRuntime path; no rollback flag remains).
//   Historical record: this matrix used to live in `src/ai-services/tool-calling-protocol.ts` (deleted v2.0.0
//   cleanup) and is preserved here for grep-ability and architecture-plan §38-48 cross-reference.

export const DASHSCOPE_COMPATIBLE_BASE_URL = "https://dashscope.aliyuncs.com/compatible-mode/v1";
export const DASHSCOPE_INTL_COMPATIBLE_BASE_URL = "https://dashscope-intl.aliyuncs.com/compatible-mode/v1";
export const DASHSCOPE_IMAGE_SYNTHESIS_URL = "https://dashscope.aliyuncs.com/api/v1/services/aigc/text2image/image-synthesis";
export const DASHSCOPE_INTL_IMAGE_SYNTHESIS_URL = "https://dashscope-intl.aliyuncs.com/api/v1/services/aigc/text2image/image-synthesis";
export const DASHSCOPE_TASKS_URL = "https://dashscope.aliyuncs.com/api/v1/tasks";
export const DASHSCOPE_INTL_TASKS_URL = "https://dashscope-intl.aliyuncs.com/api/v1/tasks";
export const DASHSCOPE_IMAGE_GENERATION_ENDPOINT =
    "https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation";
export const DASHSCOPE_INTL_IMAGE_GENERATION_ENDPOINT =
    "https://dashscope-intl.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation";
export const DASHSCOPE_COMPATIBLE_BASE_URLS: readonly string[] = [
    DASHSCOPE_COMPATIBLE_BASE_URL,
    DASHSCOPE_INTL_COMPATIBLE_BASE_URL,
];

export const DASHSCOPE_NATIVE_TOOL_CALLING_MODELS: readonly string[] = [
    "qwen3.6-*",
    "qwen3.5-*",
    "qwen3-*",
    "qwen2.5-*",
    "qwen-max*",
    "qwen-plus*",
    "qwen-flash*",
    "qwen-coder*",
    "qwen-turbo*",
    "deepseek-v4-pro",
    "deepseek-v4-flash",
    "deepseek-v3.2",
    "deepseek-v3.2-exp",
    "deepseek-v3.1",
    "deepseek-r1",
    "deepseek-r1-0528",
    "deepseek-v3",
    "siliconflow/deepseek-v3.2",
    "siliconflow/deepseek-v3.1-terminus",
    "siliconflow/deepseek-r1-0528",
    "siliconflow/deepseek-v3-0324",
    "vanchin/deepseek-v3.2-think",
    "vanchin/deepseek-v3.1-terminus",
    "vanchin/deepseek-r1",
    "vanchin/deepseek-v3",
    "glm-5.1",
    "glm-5",
    "glm-4.7",
    "glm-4.6",
    "glm-4.5",
    "glm-4.5-air",
    "kimi-k2.6",
    "kimi-k2.5",
    "kimi-k2-thinking",
    "moonshot-kimi-k2-instruct",
    "kimi/kimi-k2.6",
    "kimi/kimi-k2.5",
    "minimax-m2.5",
    "minimax-m2.1",
    "minimax/minimax-m2.7",
    "minimax/minimax-m2.5",
    "minimax/minimax-m2.1",
];

const DASH_SCOPE_NATIVE_TOOL_CALLING_UNSUPPORTED_MODEL_SIGNALS = [
    "character",
    "embedding",
    "qwen-long",
    "qwen-mt",
    "qwen-omni-turbo",
    "qwen2.5-omni",
    "qwen2.5-vl",
    "rerank",
    "asr",
    "ocr",
    "tts",
];

export const DEFAULT_NATIVE_TOOL_CALLING_VALIDATIONS: readonly NativeToolCallingValidation[] =
    [...buildDashScopeNativeToolCallingValidations(DASHSCOPE_NATIVE_TOOL_CALLING_MODELS),
        { provider: 'openai', model: OPENAI_TERRA_MODEL, baseURL: 'https://api.openai.com/v1' }];
export interface ProviderRequestOptions {
    agentDebugCall?: AgentDebugCallScope;
    providerRequestScope?: ProviderRequestScope;
    /** Runs synchronously immediately before each physical HTTP dispatch, including SDK retries. */
    onProviderRequestStart?: () => void;
    /** Runs when a physical HTTP attempt fails or returns a retryable HTTP status. */
    onProviderRequestFailed?: () => void;
    /** Validate already-serialized input before each physical HTTP dispatch, including SDK retries. */
    prepareProviderRequest?: (signal?: AbortSignal | null) => void | Promise<void>;
    onProviderRequestDiagnostic?: (evidence: ProviderRequestDiagnostic) => void;
    onProviderRequestTrace?: (event: ProviderRequestTrace) => void;
    isProviderRequestTraceEnabled?: () => boolean;
}

export interface CreateChatModelOptions extends ProviderRequestOptions {
    transport?: ChatTransport;
    qwenRequestOptions?: QwenRequestOptions;
    modelName?: string;
    maxTokens?: number;
    /** A run budget may be used only by the exact provider, model and endpoint constructed here. */
    expectedModelIdentity?: { provider: string; model: string; baseURL: string };
}

export interface CreateEmbeddingsOptions extends ProviderRequestOptions {
    batchSize?: number;
    maxConcurrency?: number;
    maxRetries?: number;
}

export interface QwenRequestOptions {
    enableThinking?: boolean;
}

export interface QwenModelKwargs {
    enable_thinking?: boolean;
}

export interface AIUtilsHost {
    readonly settings: {
        aiProvider: string;
        chatModelName: string;
        embeddingModelName: string;
        baseURL: string;
        debug?: boolean;
        qwenThinkingEnabled?: boolean;
        webSearchEnabled?: boolean;
        aiConnections?: AIConnectionsSettings;
    };
    getAPIToken(): Promise<string>;
    getAIConnectionToken?(connectionId: string): Promise<string>;
    getAIConnectionCredentialRevision?(connectionId: string): number;
    getAIConnectionChatContextWindow?(
        connectionId: string,
        thinking?: boolean,
    ): ResolvedChatContextWindow;
    log(message: string, ...args: unknown[]): void;
}

async function withAbortSignal<T>(
    promise: Promise<T>,
    signal?: AbortSignal | null,
): Promise<T> {
    if (!signal) return await promise;
    if (signal.aborted) {
        void promise.catch(() => undefined);
        throwIfAborted(signal);
    }
    type AbortSignalOutcome<TValue> =
        | { kind: "origin"; value: TValue }
        | { kind: "origin-rejection"; error: unknown }
        | { kind: "abort"; reason: unknown };
    let cleanup = (): void => undefined;
    const outcome = new Promise<AbortSignalOutcome<T>>(resolve => {
        const onAbort = () => resolve({ kind: 'abort', reason: signal.reason ?? new Error('The operation was aborted.') });
        cleanup = () => signal.removeEventListener('abort', onAbort);
        signal.addEventListener('abort', onAbort, { once: true });
        // The origin reactions remain queued, so a synchronous abort after this
        // call still settles the shared discriminator first.
        promise.then(
            value => resolve({ kind: 'origin', value }),
            error => resolve({ kind: 'origin-rejection', error }),
        );
    });
    const selected = await outcome;
    try {
        if (selected.kind === 'abort') throw selected.reason;
        if (selected.kind === 'origin-rejection') throw selected.error;
        return selected.value;
    } finally {
        cleanup();
    }
}

/**
 * AI工具类，提供通用的AI功能
 */
export class AIUtils {
    private host: AIUtilsHost;

    constructor(host: AIUtilsHost) {
        this.host = host;
    }

    getConnectionConfiguration(purpose: AIPurpose): AIConnectionResolution | undefined {
        if (this.host.settings.aiConnections === undefined) return undefined;
        return resolveAIConnection(this.host.settings.aiConnections, purpose);
    }

    /** Non-secret request identity; display names never invalidate a model or Memory data. */
    getConnectionRequestIdentity(purpose: AIPurpose): string {
        const resolution = this.getConnectionConfiguration(purpose);
        if (!resolution) return JSON.stringify([purpose, this.host.settings.aiProvider,
            this.host.settings.baseURL, purpose === 'embedding'
                ? this.host.settings.embeddingModelName : this.host.settings.chatModelName]);
        if (!resolution.ok) return JSON.stringify([purpose, resolution.issue, resolution.connectionId]);
        const connection = resolution.connection;
        const requestOptions = purpose === 'chat' ? connection.options.chat
            : purpose === 'embedding' ? connection.options.embeddingDimensions : undefined;
        return JSON.stringify([purpose, connection.connectionId, connection.providerId, connection.endpoint,
            connection.model, connection.policyModel, requestOptions, connection.secretRef,
            this.host.getAIConnectionCredentialRevision?.(connection.connectionId) ?? 0]);
    }

    /** Compatibility projection for existing consumers; never written to legacy settings. */
    getEffectiveAISettings(purpose: AIPurpose = 'chat') {
        const resolution = this.getConnectionConfiguration(purpose);
        if (!resolution) return this.host.settings;
        if (!resolution.ok) return { ...this.host.settings, aiProvider: '', baseURL: '',
            chatModelName: '', embeddingModelName: '' };
        const connection = resolution.connection;
        return { ...this.host.settings,
            aiProvider: connection.providerId.startsWith('dashscope-') ? 'qwen' : 'openai',
            baseURL: connection.endpoint,
            chatModelName: purpose === 'chat' ? connection.model : this.host.settings.chatModelName,
            embeddingModelName: purpose === 'embedding' ? connection.model : this.host.settings.embeddingModelName,
            ...(purpose === 'chat' ? { policyModelName: connection.policyModel ?? '',
                qwenThinkingEnabled: connection.options.chat?.enableThinking === true,
                webSearchEnabled: connection.options.chat?.webSearchEnabled === true } : {}),
        };
    }

    /**
     * Resolve the effective Chat capacity route without reading credentials. Invalid
     * connections still receive the local fallback, but provider auth/admission checks
     * continue to own whether a request can actually be sent.
     */
    getChatContextWindow(thinking?: boolean): ResolvedChatContextWindow {
        const resolution = this.getConnectionConfiguration('chat');
        if (resolution === undefined) {
            const route = {
                endpoint: this.host.settings.baseURL,
                model: this.host.settings.chatModelName,
                thinking: thinking ?? this.host.settings.qwenThinkingEnabled === true,
            };
            return {
                ...resolveChatContextWindow({ route: { ...route, connectionId: 'legacy' } }),
                routeKey: JSON.stringify(['chat', 'legacy', this.host.settings.aiProvider,
                    this.host.settings.baseURL, this.host.settings.chatModelName, route.thinking]),
            };
        }
        if (!resolution.ok) {
            return {
                routeKey: JSON.stringify(['chat', 'invalid', resolution.issue, resolution.connectionId ?? null]),
                contextWindowTokens: FALLBACK_CHAT_CONTEXT_WINDOW_TOKENS,
                windowSource: 'default',
            };
        }
        const connection = resolution.connection;
        const mode = thinking ?? connection.options.chat?.enableThinking === true;
        return this.host.getAIConnectionChatContextWindow?.(connection.connectionId, mode)
            ?? resolveChatContextWindow({
                route: {
                    connectionId: connection.connectionId,
                    endpoint: connection.endpoint,
                    model: connection.model,
                    thinking: mode,
                },
                manualTokens: manualChatContextWindowTokens(
                    this.host.settings.aiConnections?.connections.find(item => item.id === connection.connectionId)
                        ?.contextWindowOverrides,
                    {
                        connectionId: connection.connectionId,
                        endpoint: connection.endpoint,
                        model: connection.model,
                        thinking: mode,
                    },
                ),
            });
    }

    private async getPurposeToken(purpose: AIPurpose, identity: string): Promise<string> {
        const resolution = this.getConnectionConfiguration(purpose);
        if (!resolution) return this.getAPIToken();
        if (!resolution.ok) throw new Error(`AI connection unavailable: ${resolution.issue}`);
        if (!this.host.getAIConnectionToken) throw new Error('AI connection credentials are unavailable');
        const token = await this.host.getAIConnectionToken(resolution.connection.connectionId);
        if (identity !== this.getConnectionRequestIdentity(purpose)) {
            throw new Error('AI connection changed before the request was prepared');
        }
        return token;
    }

    private bindConnectionRequest(purpose: AIPurpose, identity: string,
        options: ProviderRequestOptions): ProviderRequestOptions {
        return { ...options, onProviderRequestStart: () => {
            if (identity !== this.getConnectionRequestIdentity(purpose)) {
                throw new Error('AI connection changed before provider dispatch');
            }
            options.onProviderRequestStart?.();
        } };
    }

    private t(key: string): string {
        return pluginT(key, getPluginUiLanguage());
    }

    /**
     * 获取API token
     */
    async getAPIToken(): Promise<string> {
        return await this.host.getAPIToken();
    }

    private buildNoticeContent(title: string) {
        const fragment = getPlatformDocument().win.createFragment();
        const wrapper = fragment.createDiv({ attr: { class: "pa-notice" } });
        const header = wrapper.createDiv({ cls: "pa-notice__header" });
        const spinner = header.createDiv({ cls: "pa-notice__spinner" });
        spinner.createSpan({ text: "" });
        header.createSpan({ text: title, attr: { class: "pa-notice__text" } });
        wrapper.createDiv({ cls: "pa-notice__body" });
        return fragment;
    }

    /**
     * 创建AI思考中的通知
     */
    createAIThinkingNotice(): { notice: Notice } {
        const noticeEl = this.buildNoticeContent(this.t("plugin.ai.notice.thinking"));
        const notice = new Notice(noticeEl, 0);
        this.tuneNoticeShell(notice);
        return { notice };
    }

    /**
     * 创建AI生成图片的通知
     */
    createAIFeaturedImageNotice(): { notice: Notice } {
        const noticeEl = this.buildNoticeContent(this.t("plugin.ai.notice.generatingFeaturedImages"));
        const notice = new Notice(noticeEl, 0);
        this.tuneNoticeShell(notice);
        notice.messageEl.createEl("hr", {
            cls: "pa-ai-featured-image-progress-rule",
            attr: { id: "ai-featured-image-progress-hr" },
        });
        return { notice };
    }

    private tuneNoticeShell(notice: Notice) {
        notice.messageEl.addClass("pa-notice-shell");
        notice.messageEl.parentElement?.addClass("pa-notice-shell");
        notice.messageEl.setCssStyles({
            background: "transparent",
            boxShadow: "none",
            border: "none",
            padding: "0",
        });
    }

    private createOpenAIClientOptions(
        baseURL: string,
        transport: ChatTransport = 'obsidian',
        providerRequestOptions: ProviderRequestOptions = {},
    ): ClientOptions {
        const options: ClientOptions = {
            baseURL: baseURL,
            dangerouslyAllowBrowser: true,
            // PA owns diagnostic consent and filtering; OPENAI_LOG must not bypass them.
            logLevel: 'off',
        };

        const resolution = this.resolveChatTransport(transport, baseURL);
        const onProviderRequestTrace = providerRequestOptions.onProviderRequestTrace
            ?? ((event: ProviderRequestTrace) => {
                if (this.host.settings.debug) this.host.log('PA Agent trace', {
                    runId: null, turnId: null, stage: 'unscoped', ...event,
                });
            });
        const isProviderRequestTraceEnabled = providerRequestOptions.isProviderRequestTraceEnabled
            ?? (providerRequestOptions.onProviderRequestTrace ? undefined : () => this.host.settings.debug === true);
        if (resolution.effective === 'obsidian') {
            options.fetch = createScopedObsidianFetch({ ...providerRequestOptions, onProviderRequestTrace, isProviderRequestTraceEnabled });
        } else {
            // Keep native fetch and its propagating AbortSignal. The SDK may
            // await serialization/retry backoff after prompt preparation.
            options.fetch = (input, init) => {
                const signal = init?.signal === undefined
                    ? (typeof Request !== 'undefined' && input instanceof Request ? input.signal : undefined)
                    : init.signal;
                throwIfAborted(signal ?? undefined);
                if (providerRequestOptions.prepareProviderRequest) {
                    return (async () => {
                        await withAbortSignal(
                            prepareProviderAdmission(() => providerRequestOptions.prepareProviderRequest!(signal)),
                            signal,
                        );
                        throwIfAborted(signal ?? undefined);
                        runProviderAdmission(providerRequestOptions.onProviderRequestStart);
                        throwIfAborted(signal ?? undefined);
                        // Request objects / non-string bodies stay unknown; do not read
                        // or consume their streams just to obtain optional diagnostics.
                        try {
                            const response = await traceProviderDispatch(() => self.fetch(input, init), 'native', onProviderRequestTrace, init?.body, isProviderRequestTraceEnabled,
                                { call: providerRequestOptions.agentDebugCall, diagnostic: providerRequestOptions.onProviderRequestDiagnostic, signal });
                            if (!response.ok) providerRequestOptions.onProviderRequestFailed?.();
                            return response;
                        } catch (error) {
                            providerRequestOptions.onProviderRequestFailed?.();
                            throw error;
                        }
                    })();
                }
                runProviderAdmission(providerRequestOptions.onProviderRequestStart);
                throwIfAborted(signal ?? undefined);
                // Request objects / non-string bodies stay unknown; do not read
                // or consume their streams just to obtain optional diagnostics.
                try {
                    const request = traceProviderDispatch(() => self.fetch(input, init), 'native', onProviderRequestTrace, init?.body, isProviderRequestTraceEnabled,
                        { call: providerRequestOptions.agentDebugCall, diagnostic: providerRequestOptions.onProviderRequestDiagnostic, signal });
                    void request.then(
                        response => { if (!response.ok) providerRequestOptions.onProviderRequestFailed?.(); },
                        () => providerRequestOptions.onProviderRequestFailed?.(),
                    );
                    return request;
                } catch (error) {
                    providerRequestOptions.onProviderRequestFailed?.();
                    throw error;
                }
            };
        }

        return options;
    }

    resolveChatTransport(
        requested: ChatTransport,
        baseURL: unknown = this.host.settings.baseURL,
    ): ChatTransportResolution {
        return resolveChatTransport({
            requested,
            baseURL,
            isIosApp: Platform.isIosApp === true,
        });
    }

    /**
     * 创建聊天模型实例
     */
    async createChatModel(
        temperature: number = 0.8,
        options: CreateChatModelOptions = {},
    ): Promise<ChatOpenAI<ChatOpenAICallOptions>> {
        const settings = this.getEffectiveAISettings('chat');
        const identity = this.getConnectionRequestIdentity('chat');
        const readiness = assessAIReadiness({
            ...settings,
            chatModelName: options.modelName === undefined
                ? settings.chatModelName
                : options.modelName,
        }, "present", "chat");
        if (!readiness.ready) throwForReadiness(readiness);

        const provider = readiness.aiProvider;
        const modelName = readiness.chatModelName;
        const baseURL = readiness.baseURL;
        if (options.expectedModelIdentity && (
            provider !== options.expectedModelIdentity.provider
            || modelName !== options.expectedModelIdentity.model
            || baseURL !== options.expectedModelIdentity.baseURL
        )) throw new Error('PA Agent model configuration changed during this run');
        const transport = options.transport ?? 'obsidian';
        const token = (await this.getPurposeToken('chat', identity)).trim();
        if (!token) {
            throwForReadiness(assessAIReadiness(settings, "missing", "chat"));
        }
        const requestOptions = this.bindConnectionRequest('chat', identity, options);
        const connection = this.getConnectionConfiguration('chat');
        const providerId = connection?.ok
            ? connection.connection.providerId
            : resolveLegacyAIProviderId(baseURL);
        const protocolPolicy = providerId === 'openai'
            ? 'responses'
            : providerId === 'custom' ? 'chat-completions' : 'sdk';
        const qwenModelKwargs = providerId.startsWith('dashscope-')
            ? buildQwenModelKwargs(providerId, baseURL, options.qwenRequestOptions)
            : undefined;
        const modelFields = {
            onFailedAttempt: onProviderFailedAttempt,
            model: modelName,
            apiKey: token,
            configuration: this.createOpenAIClientOptions(baseURL, transport, requestOptions),
            ...(providerId === 'openai' ? {} : { temperature }),
            ...(typeof options.maxTokens === "number" ? { maxTokens: options.maxTokens } : {}),
            ...(qwenModelKwargs ? { modelKwargs: qwenModelKwargs } : {}),
        };

        return new PaChatOpenAI(modelFields, protocolPolicy);
    }

    getNativeToolCallingCapability(
        options: NativeToolCallingCapabilityOptions = {},
    ): NativeToolCallingCapability {
        const settings = this.getEffectiveAISettings('chat');
        const provider = normalizeCapabilityValue(settings.aiProvider);
        const model = normalizeCapabilityValue(settings.chatModelName);
        const baseURL = normalizeBaseURL(settings.baseURL);

        if (!options.internalGate) {
            return {
                supported: false,
                status: "disabled",
                provider,
                model,
                baseURL,
                reason: "Native tool calling is disabled by the internal gate.",
            };
        }

        if (!isKnownNativeToolProvider(provider)) {
            return {
                supported: false,
                status: "unsupported",
                provider,
                model,
                baseURL,
                reason: "Unknown AI provider; native tool calling defaults to unsupported.",
            };
        }

        if (!model) {
            return {
                supported: false,
                status: "unsupported",
                provider,
                model,
                baseURL,
                reason: "Chat model is not configured for native tool calling validation.",
            };
        }

        const validatedModels = options.validatedModels ?? DEFAULT_NATIVE_TOOL_CALLING_VALIDATIONS;
        const validated = !hasUnsupportedNativeToolModelSignal(model) && validatedModels.some((entry) => {
            return normalizeCapabilityValue(entry.provider) === provider
                && matchesNativeToolValidationModel(entry.model, model)
                && normalizeBaseURL(entry.baseURL) === baseURL;
        });

        if (!validated) {
            return {
                supported: false,
                status: "unsupported",
                provider,
                model,
                baseURL,
                reason: "Provider/model/baseURL is not validated for native tool calling.",
            };
        }

        return {
            supported: true,
            status: "supported",
            provider,
            model,
            baseURL,
            reason: "Provider/model/baseURL is validated for native tool calling.",
        };
    }

    /**
     * 创建嵌入模型实例
     */
    async createEmbeddings(dimensions?: number, options: CreateEmbeddingsOptions = {}): Promise<OpenAIEmbeddings> {
        const settings = this.getEffectiveAISettings('embedding');
        const identity = this.getConnectionRequestIdentity('embedding');
        // Independent retrieval requires its own model, not a chat model on that connection.
        const readiness = assessAIReadiness({ ...settings,
            chatModelName: this.host.settings.aiConnections ? settings.embeddingModelName : settings.chatModelName,
        }, "present", "memory");
        if (!readiness.ready) throwForReadiness(readiness);

        const provider = readiness.aiProvider;
        const modelName = readiness.embeddingModelName;
        const baseURL = readiness.baseURL;
        const token = (await this.getPurposeToken('embedding', identity)).trim();
        if (!token) {
            throwForReadiness(assessAIReadiness(settings, "missing", "memory"));
        }
        const requestOptions = this.bindConnectionRequest('embedding', identity, options);
        const resolved = this.getConnectionConfiguration('embedding');
        const selectedDimensions = dimensions ?? (resolved?.ok
            ? resolved.connection.options.embeddingDimensions : undefined);

        switch (provider) {
            case 'qwen':
            case 'openai': {
                return new OpenAIEmbeddings({
                    onFailedAttempt: onProviderFailedAttempt,
                    model: modelName,
                    dimensions: selectedDimensions,
                    apiKey: token,
                    configuration: this.createOpenAIClientOptions(baseURL, 'obsidian', requestOptions),
                    batchSize: options.batchSize,
                    maxConcurrency: options.maxConcurrency,
                    maxRetries: options.maxRetries,
                });
            }

            default:
                throw new Error(`Unsupported AI provider: ${provider}`);
        }
    }

    /**
     * 清理markdown内容
     */
    cleanMarkdownContent(markdown: string): string {
        // 保护代码块区域，避免注释正则穿透 ``` 边界
        const codeBlockPlaceholders: string[] = [];
        let cleaned = markdown.replace(/^```.*?$(?:\n.*?)*^```$/gm, (match) => {
            codeBlockPlaceholders.push(match);
            return `\x00CB${codeBlockPlaceholders.length - 1}\x00`;
        });
        cleaned = cleaned.replace(/%%[\s\S]*?%%/g, '');
        cleaned = cleaned.replace(/\[\[[\w-]+\.[a-z]{1,}\]\]/g, '');
        // 恢复代码块 — \x00 用作私有占位符分隔符，不会与用户文档内容冲突
        // eslint-disable-next-line no-control-regex -- The private NUL-delimited token restores only placeholders created above.
        cleaned = cleaned.replace(/\x00CB(\d+)\x00/g, (_, i) => codeBlockPlaceholders[Number(i)]);
        return cleaned;
    }

    async hashContent(content: string): Promise<string> {
        return await computeContentHash(content);
    }

    /**
     * 获取文档内容（去除frontmatter）
     */
    getDocumentContent(markdown: string): { content: string; frontmatterInfo: FrontMatterInfo } {
        const frontmatterInfo = getFrontMatterInfo(markdown);
        const content = markdown.slice(frontmatterInfo.contentStart);
        return { content, frontmatterInfo };
    }
}

function normalizeCapabilityValue(value: unknown): string {
    return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function normalizeBaseURL(value: unknown): string {
    const normalized = normalizeCapabilityValue(value);
    return normalized.replace(/\/+$/, "");
}

export function isDashScopeCompatibleBaseURL(value: unknown): boolean {
    const normalized = normalizeBaseURL(value);
    return DASHSCOPE_COMPATIBLE_BASE_URLS.some((baseURL) => normalizeBaseURL(baseURL) === normalized);
}

/** Exact provider/model/endpoint metadata only; other OpenAI-compatible endpoints stay unknown. */
export function resolvePaAgentModelBudgetFacts(input: {
    provider: unknown;
    model: unknown;
    baseURL: unknown;
}): PaAgentModelBudgetFacts {
    if (normalizeCapabilityValue(input.provider) === 'qwen'
        && normalizeCapabilityValue(input.model) === 'deepseek-v4-pro'
        && isDashScopeCompatibleBaseURL(input.baseURL)) {
        // Verified 2026-09-25 for this exact DashScope model/endpoint only:
        // https://help.aliyun.com/zh/model-studio/deepseek-v4-pro
        // https://help.aliyun.com/en/model-studio/qwen-api-via-dashscope
        // The latter documents max_tokens' default at the model output limit.
        return { contextWindowTokens: 1_000_000, outputReserveTokens: 393_216,
            maxTokens: 393_216, contextWindowSource: 'verified_metadata',
            outputReserveSource: 'verified_metadata' };
    }
    if (normalizeCapabilityValue(input.provider) === 'qwen'
        && normalizeCapabilityValue(input.model) === 'deepseek-v4.1-flash'
        && isDashScopeCompatibleBaseURL(input.baseURL)) {
        // Verified 2026-12-02 for this exact DashScope model/endpoint only:
        // https://help.aliyun.com/zh/model-studio/deepseek-v4-1-flash
        // The reserve is the documented output ceiling, not a provider-default
        // claim; local budgeting also subtracts the existing 512-token margin.
        // Leave maxTokens unset on the answer request.
        return { contextWindowTokens: 1_000_000, outputReserveTokens: 393_216,
            contextWindowSource: 'verified_metadata', outputReserveSource: 'verified_metadata' };
    }
    return { contextWindowSource: 'unknown', outputReserveSource: 'unknown' };
}

export function resolveChatTransport(input: {
    requested: ChatTransport;
    baseURL: unknown;
    isIosApp: boolean;
}): ChatTransportResolution {
    if (
        input.requested === 'native'
        && input.isIosApp
        && isDashScopeCompatibleBaseURL(input.baseURL)
    ) {
        return {
            requested: input.requested,
            effective: 'obsidian',
            networkBridge: 'obsidian-request-url',
            responseDelivery: 'buffered',
            cancellationCapability: 'local-only',
            reason: 'ios_dashscope_native_body_unreliable',
        };
    }

    return {
        requested: input.requested,
        effective: input.requested,
        networkBridge: input.requested === 'obsidian'
            ? 'obsidian-request-url'
            : 'global-fetch',
        responseDelivery: input.requested === 'obsidian'
            ? 'buffered'
            : 'incremental',
        cancellationCapability: input.requested === 'obsidian'
            ? 'local-only'
            : 'signal-propagating',
        reason: 'requested_transport',
    };
}

export function getDashScopeImageSynthesisUrl(value: unknown): string | null {
    const normalized = normalizeBaseURL(value);
    if (normalized === normalizeBaseURL(DASHSCOPE_COMPATIBLE_BASE_URL)) return DASHSCOPE_IMAGE_SYNTHESIS_URL;
    if (normalized === normalizeBaseURL(DASHSCOPE_INTL_COMPATIBLE_BASE_URL)) return DASHSCOPE_INTL_IMAGE_SYNTHESIS_URL;
    return null;
}

export function getDashScopeTasksUrl(value: unknown): string | null {
    const normalized = normalizeBaseURL(value);
    if (normalized === normalizeBaseURL(DASHSCOPE_COMPATIBLE_BASE_URL)) return DASHSCOPE_TASKS_URL;
    if (normalized === normalizeBaseURL(DASHSCOPE_INTL_COMPATIBLE_BASE_URL)) return DASHSCOPE_INTL_TASKS_URL;
    return null;
}

export function getDashScopeImageGenerationEndpoint(value: unknown): string | null {
    const normalized = normalizeBaseURL(value);
    if (normalized === normalizeBaseURL(DASHSCOPE_COMPATIBLE_BASE_URL)) return DASHSCOPE_IMAGE_GENERATION_ENDPOINT;
    if (normalized === normalizeBaseURL(DASHSCOPE_INTL_COMPATIBLE_BASE_URL)) return DASHSCOPE_INTL_IMAGE_GENERATION_ENDPOINT;
    return null;
}

function buildDashScopeNativeToolCallingValidations(
    models: readonly string[],
): NativeToolCallingValidation[] {
    return DASHSCOPE_COMPATIBLE_BASE_URLS.flatMap((baseURL) => models.map((model) => ({
        provider: "qwen",
        model,
        baseURL,
    })));
}

function matchesNativeToolValidationModel(validationModel: string, model: string): boolean {
    const normalizedValidationModel = normalizeCapabilityValue(validationModel);
    if (!normalizedValidationModel.endsWith("*")) {
        return normalizedValidationModel === model;
    }
    const prefix = normalizedValidationModel.slice(0, -1);
    return Boolean(prefix) && model.startsWith(prefix);
}

function hasUnsupportedNativeToolModelSignal(model: string): boolean {
    return DASH_SCOPE_NATIVE_TOOL_CALLING_UNSUPPORTED_MODEL_SIGNALS.some((signal) => model.includes(signal));
}

export function buildQwenModelKwargs(
    provider: unknown,
    baseURL: unknown,
    options?: QwenRequestOptions,
): QwenModelKwargs | undefined {
    const normalizedProvider = normalizeCapabilityValue(provider);
    if (normalizedProvider !== "qwen" && !normalizedProvider.startsWith("dashscope-")) return undefined;
    if (!isDashScopeCompatibleBaseURL(baseURL)) return undefined;
    if (options?.enableThinking === undefined) return undefined;

    return { enable_thinking: options.enableThinking };
}

export function supportsDashScopeThinkingControl(
    provider: unknown,
    baseURL: unknown,
    modelName: unknown,
): boolean {
    if (normalizeCapabilityValue(provider) !== "qwen") return false;
    if (!isDashScopeCompatibleBaseURL(baseURL)) return false;
    const model = normalizeCapabilityValue(modelName).split("/").at(-1) ?? "";
    // Fixed-mode Qwen variants reject per-request thinking toggles. Most make
    // that explicit in the model id; Qwen 3.7 also shipped two thinking-only
    // Max ids without the suffix.
    if (/(?:^|[-.])(?:thinking|instruct)(?:[-.]|$)/.test(model)) return false;
    if (model === "qwen3.7-max-preview" || /^qwen3\.7-max-2026-05-17(?:-|$)/.test(model)) {
        return false;
    }
    return [
        /^qwen3(?:[.-]|$)/,
        /^deepseek-v4-(?:pro|flash)(?:-|$)/,
        /^deepseek-v3\.(?:1|2)(?:-|$)/,
        /^kimi-k2\.(?:5|6)(?:-|$)/,
        /^glm-/,
    ].some((pattern) => pattern.test(model));
}

function isKnownNativeToolProvider(provider: string): boolean {
    return provider === "openai" || provider === "qwen";
}
