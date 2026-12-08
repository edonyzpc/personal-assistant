import { Platform } from "obsidian";

import {
    isOfficialChatModelCatalogUrl,
    type ChatModelMetadataTransport,
} from "./chat-model-context-window";

type NodeHttpsModule = typeof import("node:https");
type ClientRequest = import("node:http").ClientRequest;
type IncomingMessage = import("node:http").IncomingMessage;

const MAX_METADATA_RESPONSE_BYTES = 262_144;

export interface ChatModelMetadataTransportDependencies {
    fetch?: typeof fetch;
    nodeHttps?: NodeHttpsModule;
}

async function requestWithStandardFetch(
    input: { url: URL; token: string; signal: AbortSignal },
    fetchImpl: typeof fetch,
): Promise<{ status: number; json: unknown }> {
    const response = await fetchImpl(input.url, {
        method: "GET",
        headers: { Authorization: `Bearer ${input.token}` },
        redirect: "error",
        signal: input.signal,
    });
    if (!response.ok || response.redirected) return { status: response.status, json: null };
    return { status: response.status, json: await response.json() };
}

function parseJson(body: Buffer): unknown {
    return JSON.parse(body.toString("utf8")) as unknown;
}

async function requestWithDesktopHttps(
    input: { url: URL; token: string; signal: AbortSignal },
    nodeHttps?: NodeHttpsModule,
): Promise<{ status: number; json: unknown }> {
    // Obsidian's desktop renderer provides CommonJS Node builtins, unlike node: dynamic imports.
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- Selected only after the desktop platform guard.
    const network: NodeHttpsModule = nodeHttps ?? require("node:https") as NodeHttpsModule;

    return await new Promise<{ status: number; json: unknown }>((resolve, reject) => {
        let request: ClientRequest | undefined;
        let response: IncomingMessage | undefined;
        let settled = false;
        let receivedBytes = 0;
        const chunks: Buffer[] = [];

        const finish = (error?: Error, result?: { status: number; json: unknown }) => {
            if (settled) return;
            settled = true;
            input.signal.removeEventListener("abort", onAbort);
            if (error) {
                request?.destroy();
                response?.destroy();
                reject(error);
            } else if (result !== undefined) {
                resolve(result);
            }
        };
        const onAbort = () => finish(new Error("chat_model_metadata:cancelled"));
        const onError = () => finish(new Error("chat_model_metadata:network"));
        const onData = (chunk: Buffer) => {
            receivedBytes += chunk.length;
            if (receivedBytes > MAX_METADATA_RESPONSE_BYTES) {
                finish(new Error("chat_model_metadata:response_too_large"));
                return;
            }
            chunks.push(chunk);
        };
        const onEnd = () => {
            if (!response || !response.complete) {
                onError();
                return;
            }
            try {
                finish(undefined, { status: response.statusCode ?? 0, json: parseJson(Buffer.concat(chunks, receivedBytes)) });
            } catch (error) {
                finish(error instanceof Error ? error : new Error("chat_model_metadata:invalid_response"));
            }
        };
        const onResponse = (incoming: IncomingMessage) => {
            response = incoming;
            const status = incoming.statusCode ?? 0;
            // Node's HTTPS client does not follow redirects. A 3xx response is returned
            // without dispatching the Authorization header to its Location.
            if (status >= 300 && status < 400) {
                finish(undefined, { status, json: null });
                incoming.destroy();
                return;
            }
            incoming.on("data", onData);
            incoming.once("end", onEnd);
            incoming.once("error", onError);
            incoming.once("aborted", onError);
            const length = Number(incoming.headers["content-length"]);
            if (Number.isFinite(length) && length > MAX_METADATA_RESPONSE_BYTES) {
                finish(new Error("chat_model_metadata:response_too_large"));
            }
        };

        input.signal.addEventListener("abort", onAbort, { once: true });
        if (input.signal.aborted) {
            onAbort();
            return;
        }
        try {
            request = network.request(input.url, {
                method: "GET",
                headers: { Authorization: `Bearer ${input.token}` },
                agent: false,
            });
            request.on("error", onError);
            request.once("response", onResponse);
            request.end();
        } catch (error) {
            finish(error instanceof Error ? error : new Error("chat_model_metadata:network"));
        }
    });
}

export function createChatModelMetadataTransport(
    dependencies: ChatModelMetadataTransportDependencies = {},
): ChatModelMetadataTransport {
    const fetchImpl = dependencies.fetch ?? fetch;
    return async input => {
        if (!isOfficialChatModelCatalogUrl(input.url)) {
            throw new Error("chat_model_metadata:url_forbidden");
        }
        if (Platform.isDesktopApp === true && Platform.isMobile !== true) {
            return await requestWithDesktopHttps(input, dependencies.nodeHttps);
        }
        return await requestWithStandardFetch(input, fetchImpl);
    };
}
