import { describe, expect, it, jest } from '@jest/globals';

import {
    PluginAIConfiguration,
    type PluginAIConfigurationDependencies,
} from '../src/ai-services/plugin-configuration';
import { ChatService } from '../src/ai-services/chat-service';
import {
    CHAT_MODEL_CONTEXT_STORAGE_KEY,
    ChatModelContextWindowStore,
    ChatModelMetadataLookup,
    chatEndpointId,
    type ChatModelMetadataTransport,
} from '../src/ai-services/chat-model-context-window';
import type { PluginManagerSettings } from '../src/settings';

function createSettings(): PluginManagerSettings {
    return {
        aiConnections: undefined,
        aiProvider: 'openai',
        baseURL: 'https://api.openai.com/v1',
        chatModelName: 'gpt-4o-mini',
        embeddingModelName: 'text-embedding-3-small',
        statisticsVaultId: 'context-owner',
    } as PluginManagerSettings;
}

function createFixture() {
    const settings = createSettings();
    const secrets = new Map<string, string | null>();
    const storage = new Map<string, unknown>();
    const app = {
        loadLocalStorage: (key: string) => storage.get(key),
        saveLocalStorage: (key: string, value: unknown) => {
            if (value === null) storage.delete(key);
            else storage.set(key, value);
        },
    };
    const fetchMetadata = jest.fn<ChatModelMetadataTransport>();
    const notifyChatContextWindowChanged = jest.fn<
        NonNullable<PluginAIConfigurationDependencies['notifyChatContextWindowChanged']>
    >();
    const saveSettingsData = jest.fn(async (snapshot: PluginManagerSettings) => {
        settings.aiConnections = snapshot.aiConnections;
    });
    const dependencies: PluginAIConfigurationDependencies = {
        getSettings: () => settings,
        isUnloading: () => false,
        getSecretStorage: () => ({
            getSecret: id => secrets.get(id) ?? null,
            setSecret: (id, value) => { secrets.set(id, value); },
            listSecrets: () => [...secrets.keys()],
        }),
        enqueueSettingsWrite: operation => operation(),
        saveSettingsData,
        trackRequiredSettingsTransaction: operation => operation,
        notifySettingsChanged: jest.fn(async () => undefined),
        cancelActivePreparation: jest.fn(),
        translateSetupIssue: issue => issue,
        showTokenMissingNotice: jest.fn(),
        log: jest.fn(),
        getChatContextLocalStorage: () => app,
        requestChatModelMetadata: fetchMetadata,
        notifyChatContextWindowChanged,
    };
    return {
        settings,
        secrets,
        storage,
        app,
        fetchMetadata,
        notifyChatContextWindowChanged,
        saveSettingsData,
        createOwner: () => new PluginAIConfiguration(dependencies),
    };
}

async function settle(): Promise<void> {
    await new Promise(resolve => setImmediate(resolve));
}

function modelResponse(model: string, includeReasoningFields = true): { status: number; json: unknown } {
    return {
        status: 200,
        json: {
            code: null,
            success: true,
            output: {
                page_no: 1,
                page_size: 1,
                total: 1,
                models: [{
                    model,
                    model_info: {
                        context_window: 64_000,
                        max_input_tokens: 60_000,
                        max_output_tokens: 12_000,
                ...(includeReasoningFields ? {
                    reasoning_max_input_tokens: 54_000,
                    reasoning_max_output_tokens: 8_000,
                } : {}),
                    },
                }],
            },
        },
    };
}

describe('B-200 AI connection context windows', () => {
    it('persists a successful exact-model lookup across a reinitialized owner without refetching', async () => {
        const fixture = createFixture();
        const owner = fixture.createOwner();
        let releaseQuery!: () => void;
        let queryCompleted = false;
        const queryGate = new Promise<void>(resolve => { releaseQuery = resolve; });
        fixture.fetchMetadata.mockImplementationOnce(async () => {
            await queryGate;
            queryCompleted = true;
            return modelResponse('uncatalogued-model');
        });

        const saved = await owner.createAIConnection({
            providerId: 'dashscope-cn',
            models: { chat: 'uncatalogued-model' },
        }, 'secret-key', 'default');
        expect(saved.models.chat).toBe('uncatalogued-model');
        expect(fixture.fetchMetadata).toHaveBeenCalledTimes(1);
        expect(queryCompleted).toBe(false);

        const [request] = fixture.fetchMetadata.mock.calls[0];
        expect(request.url.toString()).toBe('https://dashscope.aliyuncs.com/api/v1/models?model=uncatalogued-model&page_no=1&page_size=1');
        expect(request.token).toBe('secret-key');

        releaseQuery();
        await settle();
        await settle();
        const stored = fixture.storage.get(CHAT_MODEL_CONTEXT_STORAGE_KEY) as { records: unknown[] };
        expect(stored.records).toHaveLength(1);
        expect(stored.records[0]).toMatchObject({
            connectionId: saved.id,
            endpointId: chatEndpointId('https://dashscope.aliyuncs.com/compatible-mode/v1'),
            model: 'uncatalogued-model',
            contextWindowTokens: 64_000,
            maxInputTokens: 60_000,
            maxOutputTokens: 12_000,
        });
        expect(fixture.notifyChatContextWindowChanged).toHaveBeenCalledTimes(1);
        expect(fixture.notifyChatContextWindowChanged).toHaveBeenCalledWith({
            routeKey: JSON.stringify(['chat', saved.id,
                chatEndpointId('https://dashscope.aliyuncs.com/compatible-mode/v1'),
                'uncatalogued-model', false]),
        });

        const fetchAfterRestart = jest.fn<ChatModelMetadataTransport>(async () => {
            throw new Error('metadata network disabled');
        });
        fixture.fetchMetadata.mockImplementation(fetchAfterRestart);
        const restarted = fixture.createOwner();
        const resolved = restarted.getAIConnectionChatContextWindow(saved.id, false);
        expect(resolved).toMatchObject({
            contextWindowTokens: 64_000,
            windowSource: 'verified',
            maxInputTokens: 60_000,
            maxOutputTokens: 12_000,
        });
        expect(fetchAfterRestart).not.toHaveBeenCalled();

        const chatService = new ChatService({
            app: { ...fixture.app, vault: {}, fileManager: {} } as ConstructorParameters<typeof ChatService>[0]['app'],
            settings: {
                aiConnections: fixture.settings.aiConnections,
                aiProvider: 'qwen',
                baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
                chatModelName: 'uncatalogued-model',
                embeddingModelName: '',
                policyModelName: 'uncatalogued-model',
                qwenThinkingEnabled: false,
            },
            memorySearch: {},
            getAPIToken: async () => 'unused',
            getAIConnectionChatContextWindow: (id: string, thinking?: boolean) =>
                restarted.getAIConnectionChatContextWindow(id, thinking),
            log: () => undefined,
        } as unknown as ConstructorParameters<typeof ChatService>[0]);
        expect(chatService.getChatContextWindow()).toMatchObject({
            routeKey: JSON.stringify(['chat', saved.id,
                chatEndpointId('https://dashscope.aliyuncs.com/compatible-mode/v1'),
                'uncatalogued-model', false]),
            contextWindowTokens: 64_000,
            windowSource: 'verified',
            maxInputTokens: 60_000,
            maxOutputTokens: 12_000,
        });
        const thinkingRoute = restarted.getAIConnectionChatContextWindow(saved.id, true);
        expect(thinkingRoute).toMatchObject({
            contextWindowTokens: 200_000,
            windowSource: 'default',
        });
        expect(thinkingRoute.routeKey).toContain('true');
    });

    it('rejects a response for another exact model ID without writing metadata', async () => {
        const fixture = createFixture();
        const owner = fixture.createOwner();
        fixture.fetchMetadata.mockImplementationOnce(async () => modelResponse('other-model'));
        await owner.createAIConnection({
            providerId: 'dashscope-cn',
            models: { chat: 'uncatalogued-model' },
        }, 'secret-key', 'default');
        await settle();
        expect(fixture.storage.has(CHAT_MODEL_CONTEXT_STORAGE_KEY)).toBe(false);
        expect(fixture.notifyChatContextWindowChanged).not.toHaveBeenCalled();
    });

    it('merges sparse official fields without erasing an earlier confirmed field', () => {
        const fixture = createFixture();
        const store = new ChatModelContextWindowStore(fixture.app);
        const route = {
            connectionId: 'connection',
            endpoint: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
            model: 'uncatalogued-model',
            thinking: false,
        };
        const source = {
            sourceUrl: 'https://dashscope.aliyuncs.com/api/v1/models?model=uncatalogued-model&page_no=1&page_size=1',
            verifiedAt: '2026-12-05T00:00:00.000Z',
        };

        expect(store.save(route, { maxInputTokens: 60_000, ...source })).toBe(true);
        expect(store.save(route, { contextWindowTokens: 64_000, ...source })).toBe(true);
        expect(store.save(route, { contextWindowTokens: 64_000, ...source })).toBe(false);
        expect(store.get(route)).toMatchObject({
            contextWindowTokens: 64_000,
            maxInputTokens: 60_000,
        });
    });

    it('rejects alternate primary-path envelopes', async () => {
        const fixture = createFixture();
        const owner = fixture.createOwner();
        fixture.fetchMetadata.mockImplementationOnce(async () => ({
            status: 200,
            json: { data: [{ model_id: 'uncatalogued-model', model_info: { context_window: 64_000 } }] },
        }));
        await owner.createAIConnection({
            providerId: 'dashscope-cn',
            models: { chat: 'uncatalogued-model' },
        }, 'secret-key', 'default');
        await settle();
        expect(fixture.storage.has(CHAT_MODEL_CONTEXT_STORAGE_KEY)).toBe(false);
    });

    it('skips lookup for an already-bundled complete official Chat spec', async () => {
        const fixture = createFixture();
        const owner = fixture.createOwner();
        fixture.fetchMetadata.mockImplementation(async () => {
            throw new Error('bundled spec must not require network');
        });
        const saved = await owner.createAIConnection({
            providerId: 'dashscope-cn',
            models: { chat: 'deepseek-v4.1-flash' },
        }, 'secret-key', 'default');
        expect(fixture.fetchMetadata).not.toHaveBeenCalled();
        expect(owner.getAIConnectionChatContextWindow(saved.id, false)).toMatchObject({
            contextWindowTokens: 1_000_000,
            maxInputTokens: 1_000_000,
            maxOutputTokens: 393_216,
            windowSource: 'verified',
        });
    });

    it('uses the mode-specific official fields and leaves unknown fields unset', async () => {
        const fixture = createFixture();
        const store = new ChatModelContextWindowStore(fixture.app);
        const lookup = new ChatModelMetadataLookup({
            store,
            transport: async ({ url }) => modelResponse(
                url.searchParams.get('model') ?? 'uncatalogued-model',
                url.searchParams.get('model') !== 'no-reasoning-model',
            ),
        });
        const baseRoute = {
            connectionId: 'connection',
            endpoint: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
            model: 'uncatalogued-model',
        };

        await expect(lookup.lookup({
            route: { ...baseRoute, thinking: true },
            token: 'secret-key',
            isCurrent: () => true,
        })).resolves.toBe(true);
        expect(store.get({ ...baseRoute, thinking: true })).toMatchObject({
            contextWindowTokens: 64_000,
            maxInputTokens: 54_000,
            maxOutputTokens: 8_000,
        });

        await expect(lookup.lookup({
            route: { ...baseRoute, thinking: false },
            token: 'secret-key',
            isCurrent: () => true,
        })).resolves.toBe(true);
        expect(store.get({ ...baseRoute, thinking: false })).toMatchObject({
            contextWindowTokens: 64_000,
            maxInputTokens: 60_000,
            maxOutputTokens: 12_000,
        });

        await expect(lookup.lookup({
            route: { ...baseRoute, model: 'no-reasoning-model', thinking: true },
            token: 'secret-key',
            isCurrent: () => true,
        })).resolves.toBe(true);
        expect(store.get({ ...baseRoute, model: 'no-reasoning-model', thinking: true })).toMatchObject({
            contextWindowTokens: 64_000,
        });
        expect(store.get({ ...baseRoute, model: 'no-reasoning-model', thinking: true })?.maxInputTokens)
            .toBeUndefined();
        expect(store.get({ ...baseRoute, model: 'no-reasoning-model', thinking: true })?.maxOutputTokens)
            .toBeUndefined();
    });

    it('rejects stale responses and does not persist failed lookups', async () => {
        const fixture = createFixture();
        const owner = fixture.createOwner();
        let releaseOldQuery!: () => void;
        const oldQueryGate = new Promise<void>(resolve => { releaseOldQuery = resolve; });
        fixture.fetchMetadata
            .mockImplementationOnce(async () => {
                await oldQueryGate;
                return modelResponse('old-model');
            })
            .mockImplementationOnce(async () => ({ ...modelResponse('new-model'), status: 401 }));

        const saved = await owner.createAIConnection({
            providerId: 'dashscope-cn',
            models: { chat: 'old-model' },
        }, 'old-key', 'default');
        await owner.updateAIConnection(saved.id, {
            models: { chat: 'new-model' },
        });
        expect(fixture.settings.aiConnections?.connections[0].models.chat).toBe('new-model');

        releaseOldQuery();
        await settle();
        expect(fixture.storage.has(CHAT_MODEL_CONTEXT_STORAGE_KEY)).toBe(false);
        expect(fixture.fetchMetadata).toHaveBeenCalledTimes(2);
        expect(fixture.notifyChatContextWindowChanged).not.toHaveBeenCalled();
    });

    it('discards an in-flight result after credential replacement on the same model route', async () => {
        const fixture = createFixture();
        const owner = fixture.createOwner();
        let finishLookup!: (response: ReturnType<typeof modelResponse>) => void;
        fixture.fetchMetadata.mockImplementationOnce(() => new Promise(resolve => { finishLookup = resolve; }));
        const saved = await owner.createAIConnection({
            providerId: 'dashscope-cn',
            models: { chat: 'uncatalogued-model' },
        }, 'original-key', 'default');
        expect(fixture.fetchMetadata).toHaveBeenCalledTimes(1);

        await owner.updateAIConnection(saved.id, {}, 'replacement-key');
        finishLookup(modelResponse('uncatalogued-model'));
        await settle();

        expect(fixture.storage.has(CHAT_MODEL_CONTEXT_STORAGE_KEY)).toBe(false);
        expect(fixture.notifyChatContextWindowChanged).not.toHaveBeenCalled();
    });

    it('keeps manual overrides in the settings transaction without changing request identity', async () => {
        const fixture = createFixture();
        const owner = fixture.createOwner();
        const saved = await owner.createAIConnection({
            providerId: 'openai',
            models: { chat: 'gateway-model' },
            contextWindow: { operation: 'set', contextWindowTokens: 64_000 },
        }, 'key-a', 'default');
        const revisionBefore = saved.revision;
        const memoryBefore = fixture.settings.aiConnections?.memorySelection;
        const savesBefore = fixture.saveSettingsData.mock.calls.length;

        await owner.updateAIConnection(saved.id, {
            contextWindow: { operation: 'set', contextWindowTokens: 128_000 },
        });
        const connection = fixture.settings.aiConnections?.connections[0];
        expect(connection?.contextWindowOverrides?.chat?.['gateway-model']).toBe(128_000);
        expect(connection?.revision).toBe(revisionBefore);
        expect(fixture.settings.aiConnections?.memorySelection).toEqual(memoryBefore);
        expect(fixture.saveSettingsData).toHaveBeenCalledTimes(savesBefore + 1);

        const failedFixture = createFixture();
        const failedOwner = failedFixture.createOwner();
        const base = await failedOwner.createAIConnection({
            providerId: 'openai',
            models: { chat: 'gateway-model' },
        }, 'key-a', 'default');
        failedFixture.saveSettingsData.mockImplementationOnce(async () => {
            throw new Error('synthetic settings failure');
        });
        await expect(failedOwner.updateAIConnection(base.id, {
            contextWindow: { operation: 'set', contextWindowTokens: 128_000 },
        })).rejects.toThrow('ai_connection:settings_save_failed');
        const unchanged = failedFixture.settings.aiConnections?.connections[0];
        expect(unchanged?.contextWindowOverrides).toBeUndefined();
    });

    it('clears the connection-owned manual map when the saved endpoint changes', async () => {
        const fixture = createFixture();
        const owner = fixture.createOwner();
        const saved = await owner.createAIConnection({
            providerId: 'openai',
            models: { chat: 'gateway-model' },
            contextWindow: { operation: 'set', contextWindowTokens: 64_000 },
        }, 'key-a', 'default');
        const current = fixture.settings.aiConnections!;
        const next = JSON.parse(JSON.stringify(current)) as typeof current;
        next.connections[0]!.endpoints.chat = 'https://gateway.example/v1';

        await (owner as unknown as {
            commitConnections(previous: typeof current, next: typeof current): Promise<void>;
        }).commitConnections(current, next);

        expect(fixture.settings.aiConnections?.connections[0]).toMatchObject({
            endpoints: { chat: 'https://gateway.example/v1' },
            contextWindowOverrides: undefined,
        });
        expect(fixture.settings.aiConnections?.connections[0]?.contextWindowOverrides).toBeUndefined();
        expect(saved.id).toBeTruthy();
    });

    it('invalidates successful local metadata after credential replacement or connection deletion', async () => {
        const fixture = createFixture();
        const owner = fixture.createOwner();
        fixture.fetchMetadata.mockImplementation(async () => modelResponse('uncatalogued-model'));
        const saved = await owner.createAIConnection({
            providerId: 'dashscope-cn',
            models: { chat: 'uncatalogued-model' },
        }, 'key-a', 'default');
        await settle();
        expect(owner.getAIConnectionChatContextWindow(saved.id).contextWindowTokens).toBe(64_000);

        await owner.updateAIConnection(saved.id, {}, 'key-b');
        expect(owner.getAIConnectionChatContextWindow(saved.id).contextWindowTokens).toBe(200_000);

        fixture.fetchMetadata.mockReset();
        fixture.fetchMetadata.mockImplementation(async () => modelResponse('uncatalogued-model'));
        const restoredOwner = fixture.createOwner();
        const restored = await restoredOwner.createAIConnection({
            providerId: 'dashscope-cn',
            models: { chat: 'uncatalogued-model' },
        }, 'key-c', 'default');
        await settle();
        expect(restoredOwner.getAIConnectionChatContextWindow(restored.id).contextWindowTokens).toBe(64_000);
        await restoredOwner.deleteAIConnection(restored.id, { defaultConnectionId: null });
        expect(fixture.storage.has(CHAT_MODEL_CONTEXT_STORAGE_KEY)).toBe(false);
    });
});
