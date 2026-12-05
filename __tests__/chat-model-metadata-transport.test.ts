import { describe, expect, it, jest } from '@jest/globals';
import { EventEmitter } from 'node:events';
import { Platform } from 'obsidian';

import { createChatModelMetadataTransport } from '../src/ai-services/chat-model-metadata-transport';
import { officialChatModelCatalogUrl } from '../src/ai-services/chat-model-context-window';

jest.mock('obsidian');

type NodeHttpsModule = typeof import('node:https');

function setPlatform(isDesktop: boolean, isMobile: boolean): void {
    (Platform as { isDesktop: boolean; isMobile: boolean }).isDesktop = isDesktop;
    (Platform as { isDesktop: boolean; isMobile: boolean }).isMobile = isMobile;
    (Platform as { isDesktopApp: boolean }).isDesktopApp = isDesktop;
}

function fakeHttps(status: number, body: string, headers: Record<string, string> = {}) {
    const calls: Array<{ url: URL; options: { method?: string; headers?: Record<string, string> } }> = [];
    const module = {
        request: (url: URL, options: { method?: string; headers?: Record<string, string> }) => {
            calls.push({ url, options });
            const response = new EventEmitter() as EventEmitter & {
                statusCode: number;
                headers: Record<string, string>;
                complete: boolean;
                destroy: () => void;
            };
            response.statusCode = status;
            response.headers = headers;
            response.complete = true;
            response.destroy = () => undefined;
            const request = new EventEmitter() as EventEmitter & {
                end: () => void;
                destroy: () => void;
            };
            request.end = () => {
                setImmediate(() => {
                    request.emit('response', response);
                    response.emit('data', Buffer.from(body));
                    response.emit('end');
                });
            };
            request.destroy = () => undefined;
            return request;
        },
    } as unknown as NodeHttpsModule;
    return { module, calls };
}

describe('Chat model metadata transport', () => {
    it('accepts only the exact official catalog routes', () => {
        expect(officialChatModelCatalogUrl(
            'https://dashscope.aliyuncs.com/compatible-mode/v1',
            ' uncatalogued-model ',
        )?.toString()).toBe('https://dashscope.aliyuncs.com/api/v1/models?model=uncatalogued-model&page_no=1&page_size=1');
        expect(officialChatModelCatalogUrl(
            'https://dashscope-intl.aliyuncs.com/compatible-mode/v1/',
            'uncatalogued-model',
        )?.toString()).toBe('https://dashscope-intl.aliyuncs.com/api/v1/models?model=uncatalogued-model&page_no=1&page_size=1');
        expect(officialChatModelCatalogUrl(
            'https://dashscope.aliyuncs.com/compatible-mode/v1?apiKey=secret',
            'uncatalogued-model',
        )).toBeUndefined();
        expect(officialChatModelCatalogUrl(
            'https://dashscope.aliyuncs.com:8443/compatible-mode/v1',
            'uncatalogued-model',
        )).toBeUndefined();
        expect(officialChatModelCatalogUrl(
            'https://dashscope.aliyuncs.com/compatible-mode/v2',
            'uncatalogued-model',
        )).toBeUndefined();
        expect(officialChatModelCatalogUrl(
            'http://dashscope.aliyuncs.com/compatible-mode/v1',
            'uncatalogued-model',
        )).toBeUndefined();
    });

    it('uses a desktop HTTPS GET without following redirects', async () => {
        setPlatform(true, false);
        const https = fakeHttps(401, '{"code":null}');
        const transport = createChatModelMetadataTransport({ nodeHttps: https.module });
        const url = officialChatModelCatalogUrl(
            'https://dashscope.aliyuncs.com/compatible-mode/v1',
            'uncatalogued-model',
        )!;

        await expect(transport({ url, token: 'secret-key', signal: new AbortController().signal }))
            .resolves.toEqual({ status: 401, json: { code: null } });
        expect(https.calls).toHaveLength(1);
        expect(https.calls[0]!.url).toBe(url);
        expect(https.calls[0]!.options.method).toBe('GET');
        expect(https.calls[0]!.options.headers).toEqual({ Authorization: 'Bearer secret-key' });
    });

    it('returns a 3xx response without dispatching a second request', async () => {
        setPlatform(true, false);
        const https = fakeHttps(302, '', { location: 'https://attacker.invalid/model' });
        const transport = createChatModelMetadataTransport({ nodeHttps: https.module });
        const url = officialChatModelCatalogUrl(
            'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
            'uncatalogued-model',
        )!;

        await expect(transport({ url, token: 'secret-key', signal: new AbortController().signal }))
            .resolves.toEqual({ status: 302, json: null });
        expect(https.calls).toHaveLength(1);
    });

    it.each([
        ['unexpected query parameter', 'https://dashscope.aliyuncs.com/api/v1/models?model=x&page_no=1&page_size=1&apiKey=fixture'],
        ['missing pagination', 'https://dashscope.aliyuncs.com/api/v1/models?model=x&page_size=1'],
        ['foreign host', 'https://catalog.invalid/api/v1/models?model=x&page_no=1&page_size=1'],
    ])('rejects a catalog URL with %s before dispatch', async (_reason, address) => {
        setPlatform(true, false);
        const https = fakeHttps(200, '{}');
        const transport = createChatModelMetadataTransport({ nodeHttps: https.module });
        await expect(transport({
            url: new URL(address),
            token: 'secret-key',
            signal: new AbortController().signal,
        })).rejects.toThrow('chat_model_metadata:url_forbidden');
        expect(https.calls).toHaveLength(0);
    });

    it('uses redirect:error on mobile standards fetch', async () => {
        setPlatform(false, true);
        const fetchMetadata = jest.fn<typeof fetch>(async () => new Response('{}'));
        const transport = createChatModelMetadataTransport({ fetch: fetchMetadata });
        const url = officialChatModelCatalogUrl(
            'https://dashscope.aliyuncs.com/compatible-mode/v1',
            'uncatalogued-model',
        )!;

        await expect(transport({ url, token: 'secret-key', signal: new AbortController().signal }))
            .resolves.toEqual({ status: 200, json: {} });
        const [requestUrl, init] = fetchMetadata.mock.calls[0]!;
        expect(requestUrl).toBe(url);
        expect(init?.redirect).toBe('error');
        expect(init?.headers).toMatchObject({ Authorization: 'Bearer secret-key' });
    });
});
