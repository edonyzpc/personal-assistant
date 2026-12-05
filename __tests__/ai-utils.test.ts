import { describe, expect, it, jest } from '@jest/globals';

import {
    AIUtils,
    buildQwenModelKwargs,
    DASHSCOPE_COMPATIBLE_BASE_URLS,
    DASHSCOPE_IMAGE_GENERATION_ENDPOINT,
    DASHSCOPE_IMAGE_SYNTHESIS_URL,
    DASHSCOPE_INTL_IMAGE_GENERATION_ENDPOINT,
    DASHSCOPE_INTL_IMAGE_SYNTHESIS_URL,
    DASHSCOPE_INTL_TASKS_URL,
    DASHSCOPE_NATIVE_TOOL_CALLING_MODELS,
    DASHSCOPE_TASKS_URL,
    DEFAULT_NATIVE_TOOL_CALLING_VALIDATIONS,
    getDashScopeImageGenerationEndpoint,
    getDashScopeImageSynthesisUrl,
    getDashScopeTasksUrl,
    isDashScopeCompatibleBaseURL,
    resolveChatTransport,
    resolvePaAgentModelBudgetFacts,
    supportsDashScopeThinkingControl,
} from '../src/ai-services/ai-utils';
import { PaAgentContextSummarizer } from '../src/ai-services/context/PaAgentContextSummarizer';
import { resolvePaAgentInputTokenLimit } from '../src/ai-services/context/PaAgentContextBudget';
import { createConnectionDefaults } from '../src/ai-services/provider-definitions';
import type { AIConnectionsSettings } from '../src/ai-services/ai-connection-types';
import { PageletStructuredReviewResultSchema } from '../src/pagelet/pa-review-schemas';
import { writeFileSync } from 'node:fs';

jest.mock('obsidian');

function createPlugin(settings: {
    aiProvider?: string;
    chatModelName?: string;
    baseURL?: string;
}) {
    return {
        settings: {
            aiProvider: settings.aiProvider ?? 'qwen',
            chatModelName: settings.chatModelName ?? 'qwen3.6-plus',
            baseURL: settings.baseURL ?? 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        },
    };
}

describe('native tool calling capability', () => {
    it.each([
        { aiProvider: 'openai', chatModelName: 'gpt-4o-mini',
            baseURL: 'https://api.openai.com/v1', endpoint: '/responses' },
        { aiProvider: 'qwen', chatModelName: 'qwen3.6-plus',
            baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1', endpoint: '/chat/completions' },
    ])('preserves Pagelet strict schema and nullable results through SDK $endpoint requests', async settings => {
        const payload = { schema_version: 1, detected_language: 'en', suggestions: [{
            source_id: 'seg-1', kind: 'clarify', rationale: 'Explain the scope to the reader.',
            proposed_action: 'Add a scope sentence after the opening paragraph.', related_notes: null,
        }], overall_remark: null };
        const content = JSON.stringify(payload);
        const originalFetch = globalThis.fetch;
        const offlineFetch = jest.fn<typeof fetch>(async () => new Response(JSON.stringify(
            settings.endpoint === '/responses'
                ? { id: 'resp_pagelet', object: 'response', created_at: 0, status: 'completed',
                    model: settings.chatModelName, error: null, incomplete_details: null,
                    output: [{ id: 'msg_pagelet', type: 'message', status: 'completed', role: 'assistant',
                        content: [{ type: 'output_text', text: content, annotations: [] }] }],
                    usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 }, output_text: content }
                : { id: 'chat_pagelet', object: 'chat.completion', created: 0, model: settings.chatModelName,
                    choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }],
                    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } },
        ), { headers: { 'content-type': 'application/json' } }));
        globalThis.fetch = offlineFetch;
        try {
            const aiUtils = new AIUtils({ settings, getAPIToken: async () => 'offline-token',
                log: () => undefined } as never);
            const model = await aiUtils.createChatModel(0.3, { transport: 'native' });
            const structured = model.withStructuredOutput(PageletStructuredReviewResultSchema,
                { name: 'pagelet_review', method: 'jsonSchema', strict: true });
            expect(await structured.invoke('Review the synthetic paragraph.')).toEqual(payload);
            expect(offlineFetch).toHaveBeenCalledTimes(1);
            expect(String(offlineFetch.mock.calls[0][0])).toBe(settings.baseURL + settings.endpoint);
            const body = JSON.parse(String(offlineFetch.mock.calls[0][1]?.body));
            const format = settings.endpoint === '/responses'
                ? body.text.format : body.response_format.json_schema;
            expect(format).toMatchObject({ name: 'pagelet_review', strict: true });
            const schema = format.schema;
            expect(schema).toMatchObject({ type: 'object', additionalProperties: false,
                required: expect.arrayContaining(['schema_version', 'detected_language', 'suggestions', 'overall_remark']) });
            expect(schema.properties.suggestions).toMatchObject({ type: 'array', maxItems: 8 });
            const suggestion = schema.properties.suggestions.items;
            expect(suggestion).toMatchObject({ type: 'object', additionalProperties: false,
                required: expect.arrayContaining(['source_id', 'kind', 'rationale', 'proposed_action', 'related_notes']) });
            for (const [nullable, type] of [
                [suggestion.properties.related_notes, 'array'], [schema.properties.overall_remark, 'string'],
            ] as const) {
                const alternatives = nullable.anyOf ?? [nullable];
                const types = alternatives.flatMap((entry: { type: string | string[] }) => entry.type);
                expect(types).toEqual(expect.arrayContaining([type, 'null']));
            }
        } finally {
            globalThis.fetch = originalFetch;
        }
    });

    it.each([
        { aiProvider: 'openai', chatModelName: 'gpt-4o-mini',
            baseURL: 'https://api.openai.com/v1', endpoint: '/responses' },
        { aiProvider: 'qwen', chatModelName: 'qwen3.6-plus',
            baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1', endpoint: '/chat/completions' },
    ])('keeps SDK $endpoint error bodies out of console when the host requests SDK debug logging', async settings => {
        const sentinel = 'synthetic-private-provider-error';
        const environment = jest.replaceProperty(process, 'env', { OPENAI_LOG: 'debug' });
        const debug = jest.spyOn(console, 'debug').mockImplementation(() => undefined);
        const info = jest.spyOn(console, 'info').mockImplementation(() => undefined);
        const originalFetch = globalThis.fetch;
        const offlineFetch = jest.fn<typeof fetch>(async () => new Response(sentinel, {
            status: 400, headers: { 'content-type': 'text/plain' },
        }));
        globalThis.fetch = offlineFetch;
        try {
            const aiUtils = new AIUtils({
                settings: { ...settings, debug: false },
                getAPIToken: async () => 'offline-token', log: () => undefined,
            } as never);
            const model = await aiUtils.createChatModel(0.8, { transport: 'native' });
            await expect(model.invoke('synthetic request')).rejects.toThrow(sentinel);
            expect(offlineFetch).toHaveBeenCalledTimes(1);
            expect(String(offlineFetch.mock.calls[0][0])).toBe(settings.baseURL + settings.endpoint);
            expect(JSON.stringify(debug.mock.calls)).not.toContain(sentinel);
        } finally {
            globalThis.fetch = originalFetch;
            info.mockRestore();
            debug.mockRestore();
            environment.restore();
        }
    });

    it('routes exact official gpt-6.1-terra through the Responses adapter and request guard', async () => {
        const originalFetch = globalThis.fetch;
        const offlineFetch = jest.fn<typeof fetch>(async () => new Response(JSON.stringify({
            id: 'resp_ai_utils', object: 'response', created_at: 0, status: 'completed',
            model: 'gpt-6.1-terra', error: null, incomplete_details: null,
            output: [{ id: 'msg_ai_utils', type: 'message', status: 'completed', role: 'assistant',
                content: [{ type: 'output_text', text: 'ok', annotations: [] }] }],
            usage: { prompt_tokens: 1, output_tokens: 1, total_tokens: 2 }, output_text: 'ok',
        }), { headers: { 'content-type': 'application/json' } }));
        globalThis.fetch = offlineFetch;
        try {
            const aiUtils = new AIUtils({
                settings: { aiProvider: 'openai', chatModelName: 'gpt-6.1-terra',
                    embeddingModelName: 'text-embedding-3-small', baseURL: 'https://api.openai.com/v1' },
                getAPIToken: async () => 'offline-token', log: () => undefined,
            } as never);
            const model = await aiUtils.createChatModel(0.8, { transport: 'native', maxTokens: 321 });
            const result = await model.invoke('offline');
            expect(result.text).toBe('ok');
            expect(String(offlineFetch.mock.calls[0][0])).toBe('https://api.openai.com/v1/responses');
            const body = JSON.parse(String(offlineFetch.mock.calls[0][1]?.body)) as Record<string, unknown>;
            expect(body).toMatchObject({ model: 'gpt-6.1-terra', max_output_tokens: 321, store: false });
            expect(body).not.toHaveProperty('temperature');

            const guarded = await aiUtils.createChatModel(0.8, { transport: 'native',
                prepareProviderRequest: () => { throw new Error('source revoked'); } });
            await expect(guarded.invoke('blocked')).rejects.toThrow('source revoked');
        } finally {
            globalThis.fetch = originalFetch;
        }
    });

    it('uses endpoint-owned legacy identity for OpenAI Responses and Custom Completions', async () => {
        const originalFetch = globalThis.fetch;
        const urls: string[] = [];
        globalThis.fetch = jest.fn<typeof fetch>(async (url, _init) => {
            const endpoint = String(url);
            urls.push(endpoint);
            return endpoint.endsWith('/responses')
                ? new Response(JSON.stringify({ id: 'offline', object: 'response', created_at: 0,
                    status: 'completed', model: 'offline', error: null, incomplete_details: null,
                    output: [{ id: 'msg', type: 'message', status: 'completed', role: 'assistant',
                        content: [{ type: 'output_text', text: 'ok', annotations: [] }] }],
                    usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 }, output_text: 'ok' }),
                    { headers: { 'content-type': 'application/json' } })
                : new Response(JSON.stringify({ id: 'offline', object: 'chat.completion', created: 0,
                    model: 'offline', choices: [{ index: 0, finish_reason: 'stop',
                        message: { role: 'assistant', content: 'ok' } }],
                    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }),
                    { headers: { 'content-type': 'application/json' } });
        });
        try {
            const cases = [
                { aiProvider: 'openai', chatModelName: 'gpt-4o-mini',
                    embeddingModelName: 'text-embedding-3-small', baseURL: 'https://api.openai.com/v1' },
                { aiProvider: 'openai', chatModelName: 'gpt-6.1-terra',
                    embeddingModelName: 'text-embedding-3-small', baseURL: 'https://unverified.invalid/v1' },
            ];
            for (const settings of cases) {
                const aiUtils = new AIUtils({ settings,
                    getAPIToken: async () => 'offline-token', log: () => undefined } as never);
                await (await aiUtils.createChatModel(0.8, { transport: 'native' })).invoke('offline');
            }
            expect(urls).toEqual([
                'https://api.openai.com/v1/responses',
                'https://unverified.invalid/v1/chat/completions',
            ]);
        } finally {
            globalThis.fetch = originalFetch;
        }
    });

    it('serializes the documented reserve and summary output cap into actual SDK HTTP bodies', async () => {
        const originalFetch = globalThis.fetch;
        const bodies: Array<Record<string, unknown>> = [];
        globalThis.fetch = jest.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
            const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
            bodies.push(body);
            const usage = { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 };
            if (body.stream) {
                const frame = { id: 'offline', object: 'chat.completion.chunk', created: 0,
                    model: 'deepseek-v4-pro', choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: 'stop' }] };
                return new Response(`data: ${JSON.stringify(frame)}\n\ndata: [DONE]\n\n`,
                    { headers: { 'content-type': 'text/event-stream' } });
            }
            const isSummary = Array.isArray(body.messages) && JSON.stringify(body.messages).includes('sourceMessages');
            const content = isSummary ? JSON.stringify({ goals: [], constraints: [], decisions: [], completed: [],
                open_questions: [], facts: [{ text: 'Tool evidence.', sourceMessages: [1] }] }) : 'ok';
            return new Response(JSON.stringify({ id: 'offline', object: 'chat.completion', created: 0,
                model: 'deepseek-v4-pro', choices: [{ index: 0, message: { role: 'assistant', content },
                    finish_reason: 'stop' }], usage }), { headers: { 'content-type': 'application/json' } });
        }) as typeof fetch;
        try {
            const settings = { aiProvider: 'qwen', chatModelName: 'deepseek-v4-pro',
                baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1' };
            const aiUtils = new AIUtils({ settings, getAPIToken: async () => 'offline-token', log: () => undefined } as never);
            const facts = resolvePaAgentModelBudgetFacts({ provider: settings.aiProvider,
                model: settings.chatModelName, baseURL: settings.baseURL });
            const answer = await aiUtils.createChatModel(0.8, { transport: 'native',
                maxTokens: facts.maxTokens });
            await answer.invoke('offline answer');
            for await (const _chunk of await answer.stream('offline stream')) { /* consume SDK SSE */ }
            const source = { role: 'toolResult' as const, id: 'tool', toolCallId: 'call',
                toolName: 'read_note', timestamp: 0, isError: false,
                content: { promptText: 'Grounded tool evidence. '.repeat(220), includeInNextPrompt: true } };
            const summaryOutputCaps: number[] = [];
            const summary = await new PaAgentContextSummarizer().prepareTool({ source,
                invoke: async (payload, signal) => {
                    summaryOutputCaps.push(payload.maxOutputTokens);
                    const model = await aiUtils.createChatModel(0, { transport: 'native',
                        maxTokens: payload.maxOutputTokens });
                    return model.invoke(payload.messages, { signal });
                } });
            expect(summary).toBeDefined();
            expect(bodies).toHaveLength(2 + summaryOutputCaps.length);
            expect(bodies[0].model).toBe('deepseek-v4-pro');
            expect(bodies[0].stream).toBe(false);
            expect(bodies[1].stream).toBe(true);
            for (const body of bodies.slice(0, 2)) {
                expect(body.max_tokens ?? body.max_completion_tokens).toBe(facts.outputReserveTokens);
            }
            bodies.slice(2).forEach((body, index) => {
                expect(body.max_tokens ?? body.max_completion_tokens).toBe(summaryOutputCaps[index]);
            });
            if (process.env.B149_T11_SUMMARY_BODY_OUTPUT) writeFileSync(process.env.B149_T11_SUMMARY_BODY_OUTPUT,
                JSON.stringify({ facts, summaryOutputCaps, bodies }, null, 2));
        } finally { globalThis.fetch = originalFetch; }
    });
    it('leaves the verified Flash answer request output limit unset in the actual SDK HTTP body', async () => {
        const originalFetch = globalThis.fetch;
        let body: Record<string, unknown> | undefined;
        globalThis.fetch = jest.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
            body = JSON.parse(String(init?.body)) as Record<string, unknown>;
            return new Response(JSON.stringify({ id: 'offline', object: 'chat.completion', created: 0,
                model: 'deepseek-v4.1-flash', choices: [{ index: 0, finish_reason: 'stop',
                    message: { role: 'assistant', content: 'ok' } }],
                usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }),
                { headers: { 'content-type': 'application/json' } });
        }) as typeof fetch;
        try {
            const settings = { aiProvider: 'qwen', chatModelName: 'deepseek-v4.1-flash',
                baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1' };
            const aiUtils = new AIUtils({ settings, getAPIToken: async () => 'offline-token', log: () => undefined } as never);
            const facts = resolvePaAgentModelBudgetFacts({ provider: settings.aiProvider,
                model: settings.chatModelName, baseURL: settings.baseURL });
            const answer = await aiUtils.createChatModel(0.8, { transport: 'native',
                maxTokens: facts.maxTokens });
            await answer.invoke('offline answer');
            expect(body).toMatchObject({ model: 'deepseek-v4.1-flash', stream: false });
            expect(body).not.toHaveProperty('max_tokens');
            expect(body).not.toHaveProperty('max_completion_tokens');
        } finally { globalThis.fetch = originalFetch; }
    });
    it.each([0.8, 0])('rejects an A→B→A model construction before answer/summary dispatch at temperature %s', async temperature => {
        const originalFetch = globalThis.fetch;
        const fetchSpy = jest.fn(async () => { throw new Error('Unexpected physical request'); });
        globalThis.fetch = fetchSpy as typeof fetch;
        const settings = { aiProvider: 'qwen', chatModelName: 'deepseek-v4-pro',
            baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1' };
        const expectedModelIdentity = { provider: settings.aiProvider, model: settings.chatModelName,
            baseURL: settings.baseURL };
        const aiUtils = new AIUtils({ settings, getAPIToken: async () => {
            settings.chatModelName = expectedModelIdentity.model;
            settings.baseURL = expectedModelIdentity.baseURL;
            return 'offline-token';
        }, log: () => undefined } as never);
        try {
            settings.chatModelName = 'smaller-model';
            settings.baseURL = 'https://other-offline.invalid/v1';
            await expect(aiUtils.createChatModel(temperature, { transport: 'native',
                expectedModelIdentity, maxTokens: 393_216 }))
                .rejects.toThrow('PA Agent model configuration changed during this run');
            expect(settings.chatModelName).toBe('smaller-model');
            settings.chatModelName = expectedModelIdentity.model;
            settings.baseURL = expectedModelIdentity.baseURL;
            expect(fetchSpy).not.toHaveBeenCalled();
        } finally { globalThis.fetch = originalFetch; }
    });
    it('trusts only the documented DashScope DeepSeek model windows and output reserves', () => {
        expect(resolvePaAgentModelBudgetFacts({ provider: 'qwen', model: 'deepseek-v4-pro',
            baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1' })).toMatchObject({
            contextWindowTokens: 1_000_000, outputReserveTokens: 393_216, maxTokens: 393_216,
            contextWindowSource: 'verified_metadata', outputReserveSource: 'verified_metadata',
        });
        const flash = resolvePaAgentModelBudgetFacts({ provider: 'qwen', model: 'deepseek-v4.1-flash',
            baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1' });
        expect(flash).toMatchObject({ contextWindowTokens: 1_000_000, outputReserveTokens: 393_216,
            contextWindowSource: 'verified_metadata', outputReserveSource: 'verified_metadata' });
        expect(flash).not.toHaveProperty('maxTokens');
        expect(resolvePaAgentInputTokenLimit(flash)).toBe(606_272);
        expect(resolvePaAgentModelBudgetFacts({ provider: 'qwen', model: 'deepseek-v4-pro',
            baseURL: 'https://third-party.invalid/v1' })).toEqual({
            contextWindowSource: 'unknown', outputReserveSource: 'unknown',
        });
        expect(resolvePaAgentModelBudgetFacts({ provider: 'qwen', model: 'other',
            baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1' }).outputReserveTokens).toBeUndefined();
        expect(resolvePaAgentModelBudgetFacts({ provider: 'qwen', model: 'deepseek-v4-flash',
            baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1' })).toEqual({
            contextWindowSource: 'unknown', outputReserveSource: 'unknown',
        });
        expect(resolvePaAgentModelBudgetFacts({ provider: 'custom', model: 'deepseek-v4.1-flash',
            baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1' })).toEqual({
            contextWindowSource: 'unknown', outputReserveSource: 'unknown',
        });
        expect(resolvePaAgentModelBudgetFacts({ provider: 'qwen', model: 'deepseek-v4.1-flash',
            baseURL: 'https://third-party.invalid/v1' })).toEqual({
            contextWindowSource: 'unknown', outputReserveSource: 'unknown',
        });
    });
    it('resolves Chat context windows from the effective route without credential admission', () => {
        const connection = {
            ...createConnectionDefaults('openai'),
            id: 'work',
            name: 'Work',
            endpoints: { chat: 'https://api.openai.com/v1?apiKey=raw-secret' },
            models: { ...createConnectionDefaults('openai').models, chat: ' private-gateway-model ' },
            secretRef: 'work-key',
            revision: 0,
            contextWindowOverrides: {
                chat: { 'private-gateway-model': 64_000 },
            },
        };
        const settings: AIConnectionsSettings = {
            schemaVersion: 1,
            connections: [connection],
            defaultConnectionId: connection.id,
            bindings: { chat: { mode: 'inherit' }, embedding: { mode: 'inherit' }, image: { mode: 'inherit' } },
            memorySelection: { revision: 'saved', cause: 'configuration-change' },
            migrationVersion: 1,
        };
        const host = {
            settings: {
                aiConnections: settings,
                aiProvider: 'openai',
                baseURL: 'https://api.openai.com/v1?apiKey=raw-secret',
                chatModelName: ' private-gateway-model ',
                embeddingModelName: 'text-embedding-3-small',
            },
            getAPIToken: async () => 'offline-token',
            log: () => undefined,
        };
        const aiUtils = new AIUtils(host);
        const manual = aiUtils.getChatContextWindow(false);
        expect(manual).toMatchObject({
            contextWindowTokens: 64_000,
            windowSource: 'manual',
        });
        expect(manual.routeKey).toContain('"work"');
        expect(manual.routeKey).toContain('"https://api.openai.com/v1"');
        expect(manual.routeKey).toContain('"private-gateway-model"');
        expect(manual.routeKey).toContain('false');
        expect(manual.routeKey).not.toContain('raw-secret');
        expect(manual.autoContextWindowTokens).toBeUndefined();

        const verifiedHost = {
            ...host,
            getAIConnectionChatContextWindow: (id: string, thinking: boolean) => ({
                routeKey: JSON.stringify(['chat', id, 'official', thinking]),
                contextWindowTokens: thinking ? 128_000 : 96_000,
                windowSource: 'verified' as const,
            }),
        };
        const verified = new AIUtils(verifiedHost).getChatContextWindow(true);
        expect(verified).toEqual({
            routeKey: JSON.stringify(['chat', 'work', 'official', true]),
            contextWindowTokens: 128_000,
            windowSource: 'verified',
        });

        settings.bindings.chat = { mode: 'unconfigured' };
        expect(new AIUtils(host).getChatContextWindow()).toMatchObject({
            contextWindowTokens: 200_000,
            windowSource: 'default',
        });
    });
    it('uses the bundled catalog for a known official Chat route', () => {
        const aiUtils = new AIUtils({
            settings: {
                aiProvider: 'qwen',
                baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
                chatModelName: 'deepseek-v4.1-flash',
                embeddingModelName: 'text-embedding-v4',
            },
            getAPIToken: async () => 'offline-token',
            log: () => undefined,
        });
        expect(aiUtils.getChatContextWindow(false)).toMatchObject({
            contextWindowTokens: 1_000_000,
            maxInputTokens: 1_000_000,
            maxOutputTokens: 393_216,
            windowSource: 'verified',
        });
    });
    it('promotes the official DashScope Function Calling models into the default rollout table', () => {
        expect(DASHSCOPE_NATIVE_TOOL_CALLING_MODELS).toEqual([
            'qwen3.6-*',
            'qwen3.5-*',
            'qwen3-*',
            'qwen2.5-*',
            'qwen-max*',
            'qwen-plus*',
            'qwen-flash*',
            'qwen-coder*',
            'qwen-turbo*',
            'deepseek-v4-pro',
            'deepseek-v4-flash',
            'deepseek-v3.2',
            'deepseek-v3.2-exp',
            'deepseek-v3.1',
            'deepseek-r1',
            'deepseek-r1-0528',
            'deepseek-v3',
            'siliconflow/deepseek-v3.2',
            'siliconflow/deepseek-v3.1-terminus',
            'siliconflow/deepseek-r1-0528',
            'siliconflow/deepseek-v3-0324',
            'vanchin/deepseek-v3.2-think',
            'vanchin/deepseek-v3.1-terminus',
            'vanchin/deepseek-r1',
            'vanchin/deepseek-v3',
            'glm-5.1',
            'glm-5',
            'glm-4.7',
            'glm-4.6',
            'glm-4.5',
            'glm-4.5-air',
            'kimi-k2.6',
            'kimi-k2.5',
            'kimi-k2-thinking',
            'moonshot-kimi-k2-instruct',
            'kimi/kimi-k2.6',
            'kimi/kimi-k2.5',
            'minimax-m2.5',
            'minimax-m2.1',
            'minimax/minimax-m2.7',
            'minimax/minimax-m2.5',
            'minimax/minimax-m2.1',
        ]);
        expect(DEFAULT_NATIVE_TOOL_CALLING_VALIDATIONS.filter(entry => entry.provider === 'qwen')).toHaveLength(
            DASHSCOPE_NATIVE_TOOL_CALLING_MODELS.length * DASHSCOPE_COMPATIBLE_BASE_URLS.length,
        );
        expect(DEFAULT_NATIVE_TOOL_CALLING_VALIDATIONS).toEqual(expect.arrayContaining([
            {
                provider: 'qwen',
                model: 'qwen3-*',
                baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
            },
            {
                provider: 'qwen',
                model: 'deepseek-v4-pro',
                baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
            },
            {
                provider: 'qwen',
                model: 'minimax/minimax-m2.7',
                baseURL: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
            },
        ]));
    });

    it('defaults to disabled behind the internal gate', () => {
        const aiUtils = new AIUtils(createPlugin({}) as never);

        expect(aiUtils.getNativeToolCallingCapability()).toEqual({
            supported: false,
            status: 'disabled',
            provider: 'qwen',
            model: 'qwen3.6-plus',
            baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
            reason: 'Native tool calling is disabled by the internal gate.',
        });
    });

    it('supports qwen native tool calling by documented model family when the internal gate is enabled', () => {
        const aiUtils = new AIUtils(createPlugin({}) as never);

        expect(aiUtils.getNativeToolCallingCapability({ internalGate: true })).toEqual({
            supported: true,
            status: 'supported',
            provider: 'qwen',
            model: 'qwen3.6-plus',
            baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
            reason: 'Provider/model/baseURL is validated for native tool calling.',
        });
    });

    it.each([
        'qwen3.6-max',
        'qwen3-max-preview',
        'qwen3-vl-plus',
        'qwen3.5-omni-plus',
        'qwen2.5-72b-instruct',
        'qwen-max-latest',
        'qwen-coder-plus',
        'deepseek-v4-pro',
        'deepseek-v3.2-exp',
        'siliconflow/deepseek-v3.2',
        'vanchin/deepseek-v3.2-think',
        'glm-4.5-air',
        'kimi/kimi-k2.6',
        'minimax/minimax-m2.7',
    ])('supports official DashScope Function Calling model %s', (chatModelName) => {
        const aiUtils = new AIUtils(createPlugin({ chatModelName }) as never);

        expect(aiUtils.getNativeToolCallingCapability({ internalGate: true })).toMatchObject({
            supported: true,
            status: 'supported',
            provider: 'qwen',
            model: chatModelName.toLowerCase(),
            baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
            reason: 'Provider/model/baseURL is validated for native tool calling.',
        });
    });

    it('supports official DashScope Function Calling models on the Singapore endpoint', () => {
        const aiUtils = new AIUtils(createPlugin({
            chatModelName: 'glm-5.1',
            baseURL: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1/',
        }) as never);

        expect(aiUtils.getNativeToolCallingCapability({ internalGate: true })).toMatchObject({
            supported: true,
            status: 'supported',
            provider: 'qwen',
            model: 'glm-5.1',
            baseURL: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
        });
    });

    it.each([
        'qwen-plus-character',
        'qwen-flash-character-2026-02-26',
        'qwen2.5-vl-72b-instruct',
        'qwen2.5-omni-7b',
        'qwen3-rerank',
        'qwen3-tts-instruct-flash',
        'qwen3-asr-flash',
    ])('does not allow unsupported specialized qwen model %s through broad documented families', (chatModelName) => {
        const aiUtils = new AIUtils(createPlugin({ chatModelName }) as never);

        expect(aiUtils.getNativeToolCallingCapability({ internalGate: true })).toMatchObject({
            supported: false,
            status: 'unsupported',
            reason: 'Provider/model/baseURL is not validated for native tool calling.',
        });
    });

    it('treats unknown providers as unsupported when the gate is enabled', () => {
        const aiUtils = new AIUtils(createPlugin({
            aiProvider: 'custom',
            chatModelName: 'custom-model',
            baseURL: 'https://example.invalid/v1/',
        }) as never);

        expect(aiUtils.getNativeToolCallingCapability({ internalGate: true })).toMatchObject({
            supported: false,
            status: 'unsupported',
            provider: 'custom',
            model: 'custom-model',
            baseURL: 'https://example.invalid/v1',
            reason: 'Unknown AI provider; native tool calling defaults to unsupported.',
        });
    });

    it('requires an explicit validated provider/model/baseURL tuple', () => {
        const aiUtils = new AIUtils(createPlugin({
            aiProvider: 'openai',
            chatModelName: 'gpt-test',
            baseURL: 'https://api.openai.com/v1/',
        }) as never);

        expect(aiUtils.getNativeToolCallingCapability({ internalGate: true })).toMatchObject({
            supported: false,
            status: 'unsupported',
            reason: 'Provider/model/baseURL is not validated for native tool calling.',
        });

        expect(aiUtils.getNativeToolCallingCapability({
            internalGate: true,
            validatedModels: [{
                provider: 'openai',
                model: 'gpt-test',
                baseURL: 'https://api.openai.com/v1',
            }],
        })).toMatchObject({
            supported: true,
            status: 'supported',
            provider: 'openai',
            model: 'gpt-test',
            baseURL: 'https://api.openai.com/v1',
            reason: 'Provider/model/baseURL is validated for native tool calling.',
        });
    });

    it('does not treat provider/model validation as a custom baseURL wildcard', () => {
        const aiUtils = new AIUtils(createPlugin({
            aiProvider: 'openai',
            chatModelName: 'gpt-test',
            baseURL: 'https://custom-openai-compatible.example/v1',
        }) as never);

        expect(aiUtils.getNativeToolCallingCapability({
            internalGate: true,
            validatedModels: [{
                provider: 'openai',
                model: 'gpt-test',
                baseURL: 'https://api.openai.com/v1',
            }],
        })).toMatchObject({
            supported: false,
            status: 'unsupported',
            baseURL: 'https://custom-openai-compatible.example/v1',
            reason: 'Provider/model/baseURL is not validated for native tool calling.',
        });
    });
});

describe('cleanMarkdownContent', () => {
    const aiUtils = new AIUtils(createPlugin({}) as never);

    it('preserves fenced code blocks', () => {
        const input = 'before\n```typescript\nconst x = 1;\n```\nafter';
        expect(aiUtils.cleanMarkdownContent(input)).toBe(input);
    });

    it('strips Obsidian comments', () => {
        expect(aiUtils.cleanMarkdownContent('hello %%secret%% world')).toBe('hello  world');
    });

    it('strips file-extension wikilinks', () => {
        expect(aiUtils.cleanMarkdownContent('see [[image.png]] here')).toBe('see  here');
    });

    it('preserves non-file wikilinks', () => {
        expect(aiUtils.cleanMarkdownContent('see [[My Note]] here')).toBe('see [[My Note]] here');
    });

    it('does not let comment regex penetrate code block boundaries', () => {
        const input = 'before\n```python\nresult = x %% 2\n```\nafter';
        expect(aiUtils.cleanMarkdownContent(input)).toBe(input);
    });

    it('strips comment outside code block while preserving %% inside', () => {
        const input = '%%hidden%% text\n```\nx %% y\n```\nmore';
        expect(aiUtils.cleanMarkdownContent(input)).toBe(' text\n```\nx %% y\n```\nmore');
    });
});

describe('Qwen DashScope request options', () => {
    it.each([
        ['obsidian', 'https://api.openai.com/v1', false, 'obsidian', 'obsidian-request-url', 'buffered', 'local-only', 'requested_transport'],
        ['obsidian', 'https://example.invalid/v1', true, 'obsidian', 'obsidian-request-url', 'buffered', 'local-only', 'requested_transport'],
        ['native', 'https://dashscope.aliyuncs.com/compatible-mode/v1', true, 'obsidian', 'obsidian-request-url', 'buffered', 'local-only', 'ios_dashscope_native_body_unreliable'],
        ['native', 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1/', true, 'obsidian', 'obsidian-request-url', 'buffered', 'local-only', 'ios_dashscope_native_body_unreliable'],
        ['native', 'https://dashscope.aliyuncs.com/compatible-mode/v1', false, 'native', 'global-fetch', 'incremental', 'signal-propagating', 'requested_transport'],
        ['native', 'https://api.openai.com/v1', true, 'native', 'global-fetch', 'incremental', 'signal-propagating', 'requested_transport'],
        ['native', 'https://example.invalid/v1', true, 'native', 'global-fetch', 'incremental', 'signal-propagating', 'requested_transport'],
    ] as const)(
        'resolves transport=%s baseURL=%s iOS=%s to %s',
        (requested, baseURL, isIosApp, effective, networkBridge, responseDelivery, cancellationCapability, reason) => {
            expect(resolveChatTransport({ requested, baseURL, isIosApp })).toEqual({
                requested,
                effective,
                networkBridge,
                responseDelivery,
                cancellationCapability,
                reason,
            });
        },
    );

    it('recognizes DashScope OpenAI-compatible base URLs with trailing slashes', () => {
        expect(isDashScopeCompatibleBaseURL('https://dashscope.aliyuncs.com/compatible-mode/v1/')).toBe(true);
        expect(isDashScopeCompatibleBaseURL('https://dashscope-intl.aliyuncs.com/compatible-mode/v1/')).toBe(true);
        expect(isDashScopeCompatibleBaseURL('https://example.invalid/compatible-mode/v1')).toBe(false);
    });

    it('maps DashScope China and International base URLs to matching image endpoints', () => {
        expect(getDashScopeImageSynthesisUrl('https://dashscope.aliyuncs.com/compatible-mode/v1/')).toBe(DASHSCOPE_IMAGE_SYNTHESIS_URL);
        expect(getDashScopeTasksUrl('https://dashscope.aliyuncs.com/compatible-mode/v1/')).toBe(DASHSCOPE_TASKS_URL);
        expect(getDashScopeImageSynthesisUrl('https://dashscope-intl.aliyuncs.com/compatible-mode/v1/')).toBe(DASHSCOPE_INTL_IMAGE_SYNTHESIS_URL);
        expect(getDashScopeTasksUrl('https://dashscope-intl.aliyuncs.com/compatible-mode/v1/')).toBe(DASHSCOPE_INTL_TASKS_URL);
        expect(getDashScopeImageSynthesisUrl('https://example.invalid/v1')).toBeNull();
        expect(getDashScopeTasksUrl('https://example.invalid/v1')).toBeNull();
    });

    it('maps DashScope base URLs to Wan 2.7 image generation endpoints', () => {
        expect(getDashScopeImageGenerationEndpoint('https://dashscope.aliyuncs.com/compatible-mode/v1/')).toBe(
            DASHSCOPE_IMAGE_GENERATION_ENDPOINT,
        );
        expect(getDashScopeImageGenerationEndpoint('HTTPS://DASHSCOPE-INTL.ALIYUNCS.COM/COMPATIBLE-MODE/V1/')).toBe(
            DASHSCOPE_INTL_IMAGE_GENERATION_ENDPOINT,
        );
        expect(getDashScopeImageGenerationEndpoint('https://example.invalid/compatible-mode/v1')).toBeNull();
    });

    it('builds Bailian thinking model kwargs only for DashScope qwen', () => {
        expect(buildQwenModelKwargs('qwen', 'https://dashscope.aliyuncs.com/compatible-mode/v1', {
            enableThinking: true,
        })).toEqual({
            enable_thinking: true,
        });
        expect(buildQwenModelKwargs('dashscope-cn', 'https://dashscope.aliyuncs.com/compatible-mode/v1', {
            enableThinking: false,
        })).toEqual({
            enable_thinking: false,
        });
    });

    it('forwards an explicit Bailian thinking opt-out for DashScope qwen', () => {
        expect(buildQwenModelKwargs('qwen', 'https://dashscope.aliyuncs.com/compatible-mode/v1', {
            enableThinking: false,
        })).toEqual({
            enable_thinking: false,
        });
    });

    it('limits structured-call thinking control to supported DashScope model families', () => {
        expect(supportsDashScopeThinkingControl(
            'qwen',
            'https://dashscope.aliyuncs.com/compatible-mode/v1',
            'deepseek-v4-flash',
        )).toBe(true);
        expect(supportsDashScopeThinkingControl(
            'qwen',
            'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
            'qwen3.6-plus',
        )).toBe(true);
        expect(supportsDashScopeThinkingControl(
            'qwen',
            'https://dashscope.aliyuncs.com/compatible-mode/v1',
            'qwen-plus',
        )).toBe(false);
        expect(supportsDashScopeThinkingControl(
            'qwen',
            'https://dashscope.aliyuncs.com/compatible-mode/v1',
            'qwen3-235b-a22b-thinking-2507',
        )).toBe(false);
        expect(supportsDashScopeThinkingControl(
            'qwen',
            'https://dashscope.aliyuncs.com/compatible-mode/v1',
            'qwen3-235b-a22b-instruct-2507',
        )).toBe(false);
        expect(supportsDashScopeThinkingControl(
            'qwen',
            'https://dashscope.aliyuncs.com/compatible-mode/v1',
            'qwen3.7-max-preview',
        )).toBe(false);
        expect(supportsDashScopeThinkingControl(
            'qwen',
            'https://dashscope.aliyuncs.com/compatible-mode/v1',
            'qwen3.7-max-2026-05-17',
        )).toBe(false);
        expect(supportsDashScopeThinkingControl(
            'openai',
            'https://dashscope.aliyuncs.com/compatible-mode/v1',
            'deepseek-v4-flash',
        )).toBe(false);
    });

    it('does not send Bailian kwargs by default or for non-DashScope providers', () => {
        expect(buildQwenModelKwargs('qwen', 'https://dashscope.aliyuncs.com/compatible-mode/v1')).toBeUndefined();
        expect(buildQwenModelKwargs('openai', 'https://dashscope.aliyuncs.com/compatible-mode/v1', {
            enableThinking: true,
        })).toBeUndefined();
        expect(buildQwenModelKwargs('qwen', 'https://example.invalid/v1', {
            enableThinking: true,
        })).toBeUndefined();
        expect(buildQwenModelKwargs('qwen', 'https://example.invalid/v1', {
            enableThinking: false,
        })).toBeUndefined();
    });
});
