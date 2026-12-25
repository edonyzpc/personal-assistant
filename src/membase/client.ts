import { requestUrl, type RequestUrlParam, type RequestUrlResponse } from "obsidian";

export interface MembaseMemory {
    name: string;
    kind: "text";
}

export interface MembaseCapabilities {
    memory: MembaseMemory | null;
    actions: string[];
}

export type MembaseLearningStatus = "succeeded" | "pending" | "processing" | "failed";

export interface MembaseLearningScope {
    memoryName: string;
    status: MembaseLearningStatus;
}

export interface MembaseDocument {
    id: string;
    kind: "file" | "note";
    customId: string | null;
    learning?: MembaseLearningScope[];
}

export interface MembaseDocumentIdentity {
    customId: string;
    memoryName: string | null;
}

export interface MembaseAddDocumentInput {
    title: string;
    content: string;
    customId: string;
}

export interface MembaseAddReceipt {
    id: string | null;
    learning?: MembaseLearningScope[];
}

/** Called before every physical request and before committing awaited local state. */
export interface MembaseRequestGate {
    beforeRequest(): Promise<void>;
}

export type MembaseRequestOutcome = "not-sent" | "failed" | "unknown";

export type MembaseClientErrorCode =
    | "invalid-input" | "gate-rejected" | "network" | "unauthorized" | "rate-limited"
    | "invalid-capabilities" | "incomplete-response" | "invalid-response"
    | "document-mismatch" | "confirmation-required" | "not-found" | "write-target-required"
    | "http";

export class MembaseClientError extends Error {
    constructor(
        readonly code: MembaseClientErrorCode,
        readonly outcome: MembaseRequestOutcome,
        readonly status?: number,
        readonly retryAfterMs?: number,
    ) {
        super(`Membase request: ${code}${status === undefined ? "" : ` (HTTP ${status})`}`);
        this.name = "MembaseClientError";
    }

    /** Set only by document-detail GET so a 404 can be scoped to that one document. */
    sourceDetail?: boolean;
}

type MembaseTransportResponse = Pick<RequestUrlResponse, "status" | "json"> & {
    headers?: Record<string, string>;
};

export type MembaseRequest = (request: RequestUrlParam) => Promise<MembaseTransportResponse>;

export interface MembaseClientInput {
    apiKey: string;
    request?: MembaseRequest;
}

interface MembaseDispatchInput {
    path: string;
    method: "GET" | "POST";
    body?: string;
    gate: MembaseRequestGate;
}

const API_ORIGIN = "https://api.app.membase.com";
export const MEMBASE_REQUIRED_DOCUMENT_ACTIONS = [
    "documents.list", "documents.get", "documents.add", "documents.delete",
] as const;
const CUSTOM_ID_PATTERN = /^pa-[a-f0-9]{64}-[a-f0-9]{64}-[a-f0-9]{64}$/;
const MAX_TITLE_CHARACTERS = 200;
const MAX_CONTENT_BYTES = 32 * 1024 * 1024;
const textEncoder = new TextEncoder();

function object(value: unknown): Record<string, unknown> | null {
    return value !== null && typeof value === "object" && !Array.isArray(value)
        ? value as Record<string, unknown> : null;
}

function invalidInput(): never {
    throw new MembaseClientError("invalid-input", "not-sent");
}

function responseError(
    code: MembaseClientErrorCode,
    outcome: MembaseRequestOutcome,
    status?: number,
    retryAfterMs?: number,
): never {
    throw new MembaseClientError(code, outcome, status, retryAfterMs);
}

function retryAfterMs(headers: Record<string, string> | undefined): number | undefined {
    const raw = headers?.["retry-after"] ?? headers?.["Retry-After"];
    if (raw === undefined) return undefined;
    const seconds = Number(raw);
    if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
    const retryAt = Date.parse(raw);
    return Number.isFinite(retryAt) ? Math.max(0, retryAt - Date.now()) : undefined;
}

function httpError(response: MembaseTransportResponse, write: boolean): never {
    const { status } = response;
    if (status === 428) responseError("confirmation-required", "failed", status);
    if (status === 401 || status === 403) responseError("unauthorized", "failed", status);
    if (status === 429) responseError("rate-limited", "failed", status, retryAfterMs(response.headers));
    if (status === 404) responseError("not-found", "failed", status);
    if (status >= 400 && status < 500) responseError("http", "failed", status);
    responseError("http", write ? "unknown" : "failed", status);
}

function responseJson(response: MembaseTransportResponse, outcome: MembaseRequestOutcome): unknown {
    try {
        return response.json;
    } catch {
        responseError("invalid-response", outcome, response.status);
    }
}

export function validateMembaseUpload(input: MembaseAddDocumentInput): void {
    if (typeof input.title !== "string" || input.title.trim().length === 0
        || Array.from(input.title).length > MAX_TITLE_CHARACTERS
        || typeof input.content !== "string" || input.content.trim().length === 0
        || textEncoder.encode(input.content).byteLength > MAX_CONTENT_BYTES
        || typeof input.customId !== "string" || !CUSTOM_ID_PATTERN.test(input.customId)) {
        invalidInput();
    }
}

function parseLearning(
    raw: unknown,
    outcome: MembaseRequestOutcome = "failed",
    status?: number,
): MembaseLearningScope[] {
    if (!Array.isArray(raw)) responseError("invalid-response", outcome, status);
    return raw.map(item => {
        const learning = object(item);
        if (!learning || typeof learning.memory_name !== "string" || !learning.memory_name
            || !isLearningStatus(learning.status)) {
            responseError("invalid-response", outcome, status);
        }
        return { memoryName: learning.memory_name, status: learning.status };
    });
}

function isLearningStatus(value: unknown): value is MembaseLearningStatus {
    return value === "succeeded" || value === "pending"
        || value === "processing" || value === "failed";
}

function parseDocument(raw: unknown): MembaseDocument {
    const value = object(raw);
    const kind = value?.kind;
    const customId = value?.custom_id;
    if (!value || typeof value.id !== "string" || !value.id
        || (kind !== "file" && kind !== "note")
        || !(customId === undefined || customId === null || typeof customId === "string")) {
        responseError("invalid-response", "failed");
    }
    const learning = value.learning;
    return {
        id: value.id,
        kind,
        customId: customId ?? null,
        ...(learning === undefined || learning === null ? {} : { learning: parseLearning(learning) }),
    };
}

function isWriteTargetRequired(response: MembaseTransportResponse): boolean {
    try {
        const error = object(response.json)?.error;
        return object(error)?.code === "write_target_required";
    } catch {
        return false;
    }
}

function sameDocument(left: MembaseDocument, right: MembaseDocument): boolean {
    return left.kind === right.kind
        && left.customId === right.customId
        && (left.learning?.length ?? 0) === (right.learning?.length ?? 0)
        && (left.learning ?? []).every((scope, index) => (
            scope.memoryName === right.learning?.[index].memoryName
            && scope.status === right.learning?.[index].status
        ));
}

function parseNextCursor(value: Record<string, unknown>, status: number): string | null {
    const nextCursor = value.next_cursor;
    if (value.has_more) {
        if (typeof nextCursor !== "string" || !nextCursor) {
            responseError("invalid-response", "failed", status);
        }
        return nextCursor;
    }
    if (nextCursor !== undefined && nextCursor !== null && nextCursor !== "") {
        responseError("invalid-response", "failed", status);
    }
    return null;
}

/** Fixed REST client. It makes no authorization decision and never retries a request. */
export class MembaseClient {
    private readonly apiKey: string;
    private readonly request: MembaseRequest;

    constructor(input: MembaseClientInput) {
        this.apiKey = input.apiKey;
        this.request = input.request ?? requestUrl;
    }

    async capabilities(gate: MembaseRequestGate): Promise<MembaseCapabilities> {
        const response = await this.dispatch({ path: "/v1/capabilities", method: "GET", gate });
        if (response.status !== 200) httpError(response, false);

        const value = object(responseJson(response, "failed"));
        if (!value || !Array.isArray(value.memories) || value.memories.length === 0
            || !Array.isArray(value.actions) || !value.actions.every(action => typeof action === "string")) {
            responseError("invalid-capabilities", "failed", response.status);
        }

        const memories: MembaseMemory[] = [];
        for (const raw of value.memories) {
            const memory = object(raw);
            if (!memory || typeof memory.name !== "string" || !memory.name
                || typeof memory.kind !== "string" || !memory.kind) {
                responseError("invalid-capabilities", "failed", response.status);
            }
            if (memory.kind === "text") memories.push({ name: memory.name, kind: "text" });
        }
        const actions = value.actions as string[];
        if (memories.length === 0) responseError("invalid-capabilities", "failed", response.status);
        if (!MEMBASE_REQUIRED_DOCUMENT_ACTIONS.every(action => actions.includes(action))) {
            responseError("invalid-capabilities", "failed", response.status);
        }
        return {
            memory: memories.length === 1 ? memories[0] : null,
            actions: [...actions],
        };
    }

    async listDocuments(gate: MembaseRequestGate): Promise<MembaseDocument[]> {
        const documents: MembaseDocument[] = [];
        const documentsById = new Map<string, MembaseDocument>();
        const seenCursors = new Set<string>();
        let cursor: string | null = null;

        for (;;) {
            const path = cursor === null ? "/v1/documents"
                : `/v1/documents?cursor=${encodeURIComponent(cursor)}`;
            const response = await this.dispatch({ path, method: "GET", gate });
            if (response.status !== 200) httpError(response, false);

            const value = object(responseJson(response, "failed"));
            if (!value || !Array.isArray(value.items) || !Array.isArray(value.partial)
                || typeof value.has_more !== "boolean") {
                responseError("invalid-response", "failed", response.status);
            }
            if (value.partial.length > 0) responseError("incomplete-response", "failed", response.status);
            const nextPageCursor = parseNextCursor(value, response.status);

            for (const raw of value.items) {
                const document = parseDocument(raw);
                const previous = documentsById.get(document.id);
                if (previous) {
                    if (!sameDocument(previous, document)) responseError("invalid-response", "failed", response.status);
                    continue;
                }
                documentsById.set(document.id, document);
                documents.push(document);
            }

            if (nextPageCursor === null) return documents;
            if (seenCursors.has(nextPageCursor)) responseError("invalid-response", "failed", response.status);
            seenCursors.add(nextPageCursor);
            cursor = nextPageCursor;
        }
    }

    async getDocument(
        id: string,
        expected: MembaseDocumentIdentity,
        gate: MembaseRequestGate,
    ): Promise<MembaseDocument> {
        if (typeof id !== "string" || !id || typeof expected.customId !== "string"
            || !CUSTOM_ID_PATTERN.test(expected.customId)
            || (expected.memoryName !== null
                && (typeof expected.memoryName !== "string" || !expected.memoryName))) invalidInput();

        const response = await this.dispatch({
            path: `/v1/documents/${encodeURIComponent(id)}`,
            method: "GET",
            gate,
        });
        if (response.status === 404) {
            const error = new MembaseClientError("not-found", "failed", response.status);
            error.sourceDetail = true;
            throw error;
        }
        if (response.status !== 200) httpError(response, false);

        const raw = responseJson(response, "failed");
        const document = parseDocument(raw);
        const memoryName = object(raw)?.memory_name;
        const learning = document.learning ?? [];
        if (document.id !== id || document.kind !== "file" || document.customId !== expected.customId
            || learning.length !== 1
            || (expected.memoryName !== null
                && learning[0].memoryName !== expected.memoryName)
            || (memoryName !== undefined && memoryName !== learning[0].memoryName)) {
            responseError("document-mismatch", "failed", response.status);
        }
        return document;
    }

    async addDocument(
        input: MembaseAddDocumentInput,
        gate: MembaseRequestGate,
    ): Promise<MembaseAddReceipt> {
        validateMembaseUpload(input);

        const response = await this.dispatch({
            path: "/v1/documents/add",
            method: "POST",
            body: JSON.stringify({
                title: input.title,
                content: input.content,
                custom_id: input.customId,
            }),
            gate,
        });
        if (response.status === 422 && isWriteTargetRequired(response)) {
            responseError("write-target-required", "failed", response.status);
        }
        if (response.status !== 202) httpError(response, true);

        const value = object(responseJson(response, "unknown"));
        if (!value || !(value.id === null || typeof value.id === "string" && value.id)) {
            responseError("invalid-response", "unknown", response.status);
        }
        const learning = value.learning;
        return {
            id: value.id,
            ...(learning === undefined || learning === null
                ? {}
                : { learning: parseLearning(learning, "unknown", response.status) }),
        };
    }

    async deleteDocument(id: string, gate: MembaseRequestGate): Promise<void> {
        if (typeof id !== "string" || !id) invalidInput();

        const response = await this.dispatch({
            path: `/v1/documents/${encodeURIComponent(id)}/delete?confirm=true`,
            method: "POST",
            gate,
        });
        if (response.status !== 200) httpError(response, true);

        const value = object(responseJson(response, "unknown"));
        if (!value || value.id !== id || value.status !== "deleted") {
            responseError("invalid-response", "unknown", response.status);
        }
    }

    private async dispatch(input: MembaseDispatchInput): Promise<MembaseTransportResponse> {
        if (!this.apiKey) invalidInput();
        try {
            await input.gate.beforeRequest();
        } catch {
            responseError("gate-rejected", "not-sent");
        }

        const headers: Record<string, string> = { Authorization: `Bearer ${this.apiKey}` };
        if (input.body !== undefined) headers["Content-Type"] = "application/json";
        try {
            return await this.request({
                url: `${API_ORIGIN}${input.path}`,
                method: input.method,
                headers,
                ...(input.body === undefined ? {} : { body: input.body }),
                throw: false,
            });
        } catch {
            responseError("network", "unknown");
        }
    }
}
