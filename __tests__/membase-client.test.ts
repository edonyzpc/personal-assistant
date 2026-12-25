import type { RequestUrlParam } from "obsidian";
import { describe, expect, it } from "@jest/globals";
import {
    MembaseClient,
    MembaseClientError,
    validateMembaseUpload,
    type MembaseCapabilities,
    type MembaseRequest,
    type MembaseRequestGate,
} from "../src/membase/client";

const API_KEY = "test-full-developer-key";
const PRIVATE_ERROR = "provider private payload";
const MEMORY_NAME = "Personal";
const ACTIONS = ["documents.list", "documents.get", "documents.add", "documents.delete"];
const PATH_HASH = "a".repeat(64);
const VAULT_HASH = "b".repeat(64);
const CONTENT_HASH = "c".repeat(64);
const CUSTOM_ID = `pa-${PATH_HASH}-${VAULT_HASH}-${CONTENT_HASH}`;
const OTHER_CONTENT_HASH = "d".repeat(64);
const OTHER_CUSTOM_ID = `pa-${PATH_HASH}-${VAULT_HASH}-${OTHER_CONTENT_HASH}`;

type RecordedRequest = RequestUrlParam;
type MockResponse = { status: number; json: unknown; headers?: Record<string, string> };

function gate(overrides: Partial<MembaseRequestGate> = {}): MembaseRequestGate {
    return { beforeRequest: jest.fn(async () => {}), ...overrides };
}

function client(request: MembaseRequest, apiKey = API_KEY): MembaseClient {
    return new MembaseClient({ apiKey, request });
}

function capabilities(overrides: Partial<MembaseCapabilities> = {}): MembaseCapabilities {
    return { memory: { name: MEMORY_NAME, kind: "text" }, actions: [...ACTIONS], ...overrides };
}

function documentRaw(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        id: "doc-1",
        kind: "file",
        custom_id: CUSTOM_ID,
        learning: [{ memory_name: MEMORY_NAME, status: "succeeded" }],
        ...overrides,
    };
}

function page(input: {
    items?: unknown[];
    partial?: unknown[];
    has_more?: boolean;
    next_cursor?: string | null;
}): Record<string, unknown> {
    return {
        items: input.items ?? [],
        partial: input.partial ?? [],
        has_more: input.has_more ?? false,
        next_cursor: input.next_cursor ?? null,
    };
}

async function failure(promise: Promise<unknown>): Promise<MembaseClientError> {
    try {
        await promise;
        throw new Error("Expected a Membase client failure");
    } catch (error) {
        expect(error).toBeInstanceOf(MembaseClientError);
        return error as MembaseClientError;
    }
}

describe("Membase REST client", () => {
    it("validates a single text memory and required document actions before use", async () => {
        const request = jest.fn(async (_input: RecordedRequest) => ({
            status: 200,
            json: {
                memories: [{ name: MEMORY_NAME, kind: "text" }],
                actions: [...ACTIONS],
            },
        }));
        const admission = gate();

        const result = await client(request).capabilities(admission);

        expect(result).toEqual(capabilities());
        expect(request).toHaveBeenCalledWith({
            url: "https://api.app.membase.com/v1/capabilities",
            method: "GET",
            headers: { Authorization: `Bearer ${API_KEY}` },
            throw: false,
        });
        expect(admission.beforeRequest).toHaveBeenCalledTimes(1);
    });

    it.each([
        ["no text memory", { memories: [], actions: [...ACTIONS], private: PRIVATE_ERROR }],
        [
            "a non-text memory",
            {
                memories: [{ name: MEMORY_NAME, kind: "other" }],
                actions: [...ACTIONS],
                private: PRIVATE_ERROR,
            },
        ],
        [
            "missing document permission",
            {
                memories: [{ name: MEMORY_NAME, kind: "text" }],
                actions: ACTIONS.slice(1),
                private: PRIVATE_ERROR,
            },
        ],
    ])("rejects capabilities with %s without exposing provider data", async (_name, invalid) => {
        const request = jest.fn(async (_input: RecordedRequest) => ({
            status: 200, json: invalid,
        }));

        const error = await failure(client(request).capabilities(gate()));

        expect(error).toMatchObject({ code: "invalid-capabilities", outcome: "failed" });
        expect(error.message).not.toContain(API_KEY);
        expect(error.message).not.toContain(PRIVATE_ERROR);
        expect(request).toHaveBeenCalledTimes(1);
    });

    it("accepts multiple text memories without selecting a write target", async () => {
        const request = jest.fn(async (_input: RecordedRequest) => ({
            status: 200,
            json: {
                memories: [{ name: MEMORY_NAME, kind: "text" }, { name: "Other", kind: "text" }],
                actions: [...ACTIONS],
            },
        }));
        const admission = gate();

        const result = await client(request).capabilities(admission);

        expect(result).toEqual({ memory: null, actions: [...ACTIONS] });
        expect(request).toHaveBeenCalledTimes(1);
        expect(admission.beforeRequest).toHaveBeenCalledTimes(1);
    });

    it("keeps a lone text memory fixed when capabilities include media", async () => {
        const request = jest.fn(async (_input: RecordedRequest) => ({
            status: 200,
            json: {
                memories: [
                    { name: MEMORY_NAME, kind: "text" },
                    { name: "Attachment", kind: "media" },
                ],
                actions: [...ACTIONS],
            },
        }));

        const result = await client(request).capabilities(gate());

        expect(result).toEqual(capabilities());
    });

    it("reports a provider Retry-After hint without retrying a 429 response", async () => {
        const request = jest.fn(async (_input: RecordedRequest) => ({
            status: 429,
            headers: { "Retry-After": "12" },
            json: { detail: PRIVATE_ERROR },
        }));

        const error = await failure(client(request).capabilities(gate()));

        expect(error).toMatchObject({
            code: "rate-limited",
            outcome: "failed",
            status: 429,
            retryAfterMs: 12_000,
        });
        expect(error.message).not.toContain(PRIVATE_ERROR);
        expect(request).toHaveBeenCalledTimes(1);
    });

    it("sanitizes a response whose JSON getter throws provider data", async () => {
        const request = jest.fn(async (_input: RecordedRequest) => ({
            status: 200,
            get json(): unknown {
                throw new Error(PRIVATE_ERROR);
            },
        }));

        const error = await failure(client(request).capabilities(gate()));

        expect(error).toMatchObject({ code: "invalid-response", outcome: "failed", status: 200 });
        expect(error.message).not.toContain(PRIVATE_ERROR);
        expect(request).toHaveBeenCalledTimes(1);
    });

    it("follows encoded cursors, checks admission per page, and keeps same-custom-id documents", async () => {
        const firstCursor = "cursor/1&next";
        const request = jest.fn(async (input: RecordedRequest) => ({
            status: 200,
            json: input.url.endsWith(encodeURIComponent(firstCursor))
                ? page({
                    items: [documentRaw(), documentRaw({ id: "doc-3", custom_id: OTHER_CUSTOM_ID })],
                    has_more: false,
                })
                : page({
                    items: [documentRaw({ id: "doc-1" }), documentRaw({ id: "doc-2", custom_id: CUSTOM_ID })],
                    has_more: true,
                    next_cursor: firstCursor,
                }),
        }));
        const admission = gate();

        const documents = await client(request).listDocuments(admission);

        expect(documents).toHaveLength(3);
        expect(documents.map(document => document.id)).toEqual(["doc-1", "doc-2", "doc-3"]);
        expect(request).toHaveBeenNthCalledWith(1, expect.objectContaining({
            url: "https://api.app.membase.com/v1/documents",
        }));
        expect(request).toHaveBeenNthCalledWith(2, expect.objectContaining({
            url: `https://api.app.membase.com/v1/documents?cursor=${encodeURIComponent(firstCursor)}`,
        }));
        expect(admission.beforeRequest).toHaveBeenCalledTimes(2);
    });

    it("accepts mixed official documents and an empty tail page without next_cursor", async () => {
        const request = jest.fn(async (input: RecordedRequest) => ({
            status: 200,
            json: input.url.endsWith("cursor")
                ? { items: [], has_more: false, partial: [] }
                : {
                    items: [
                        documentRaw(),
                        documentRaw({ id: "doc-note", kind: "note", custom_id: undefined, learning: undefined }),
                        documentRaw({ id: "doc-external", custom_id: undefined, learning: undefined }),
                    ],
                    partial: [],
                    has_more: true,
                    next_cursor: "cursor",
                },
        }));

        const documents = await client(request).listDocuments(gate());

        expect(documents).toEqual([
            {
                id: "doc-1",
                kind: "file",
                customId: CUSTOM_ID,
                learning: [{ memoryName: MEMORY_NAME, status: "succeeded" }],
            },
            { id: "doc-note", kind: "note", customId: null },
            { id: "doc-external", kind: "file", customId: null },
        ]);
        expect(request).toHaveBeenCalledTimes(2);
    });

    it.each([
        {
            name: "partial items",
            first: page({ items: [documentRaw()], partial: ["doc-2"], has_more: false }),
            requests: 1,
            code: "incomplete-response",
        },
        {
            name: "cursor cycle",
            first: page({ items: [documentRaw()], has_more: true, next_cursor: "same" }),
            requests: 2,
            code: "invalid-response",
        },
    ])("does not use an incomplete list after $name", async ({ first, requests, code }) => {
        const request = jest.fn(async (_input: RecordedRequest) => ({
            status: 200,
            json: requests === 1 ? first : page({ items: [documentRaw({ id: "doc-2" })], has_more: true, next_cursor: "same" }),
        }));

        const error = await failure(client(request).listDocuments(gate()));

        expect(error).toMatchObject({ code, outcome: "failed" });
        expect(request).toHaveBeenCalledTimes(requests);
    });

    it("stops pagination before the next physical request when admission is withdrawn", async () => {
        const request = jest.fn(async (_input: RecordedRequest) => ({
            status: 200,
            json: page({ items: [documentRaw()], has_more: true, next_cursor: "next" }),
        }));
        const beforeRequest = jest.fn(async () => {
            if (beforeRequest.mock.calls.length === 2) throw new Error("operation withdrawn");
        });
        const admission: MembaseRequestGate = { beforeRequest };

        const error = await failure(client(request).listDocuments(admission));

        expect(error).toMatchObject({ code: "gate-rejected", outcome: "not-sent" });
        expect(request).toHaveBeenCalledTimes(1);
        expect(admission.beforeRequest).toHaveBeenCalledTimes(2);
    });

    it("accepts a 202 receipt with a null document id and sends only the three add fields", async () => {
        const request = jest.fn(async (input: RecordedRequest) => ({
            status: 202, json: { id: null },
        }));
        const admission = gate();
        const title = "😀".repeat(200);

        const receipt = await client(request).addDocument({ title, content: "# 完整原文", customId: CUSTOM_ID }, admission);

        expect(receipt).toEqual({ id: null });
        expect(request).toHaveBeenCalledWith({
            url: "https://api.app.membase.com/v1/documents/add",
            method: "POST",
            headers: { Authorization: `Bearer ${API_KEY}`, "Content-Type": "application/json" },
            body: JSON.stringify({ title, content: "# 完整原文", custom_id: CUSTOM_ID }),
            throw: false,
        });
        expect(admission.beforeRequest).toHaveBeenCalledTimes(1);
    });

    it.each([
        { name: "title over 200 Unicode characters", input: { title: "😀".repeat(201), content: "text", customId: CUSTOM_ID } },
        { name: "invalid custom id", input: { title: "title", content: "text", customId: `pa-${PATH_HASH}` } },
        { name: "content over 32 MiB", input: { title: "title", content: "x".repeat(32 * 1024 * 1024 + 1), customId: CUSTOM_ID } },
    ])("rejects $name before admission or dispatch", async ({ input }) => {
        const request = jest.fn(async (_input: RecordedRequest) => ({ status: 202, json: {} }));
        const admission = gate();

        const error = await failure(client(request).addDocument(input, admission));

        expect(error).toMatchObject({ code: "invalid-input", outcome: "not-sent" });
        expect(admission.beforeRequest).not.toHaveBeenCalled();
        expect(request).not.toHaveBeenCalled();
    });

    it.each([
        { name: "blank title", input: { title: " \t", content: "text", customId: CUSTOM_ID } },
        { name: "blank content", input: { title: "title", content: " \t", customId: CUSTOM_ID } },
    ])("rejects unsendable upload input for $name", ({ input }) => {
        expect(() => validateMembaseUpload(input)).toThrow(MembaseClientError);
    });

    it("marks a physically sent add as unknown on transport loss without retrying", async () => {
        const request = jest.fn(async (_input: RecordedRequest) => {
            throw new Error(PRIVATE_ERROR);
        });

        const error = await failure(client(request).addDocument(
            { title: "title", content: "text", customId: CUSTOM_ID }, gate(),
        ));

        expect(error).toMatchObject({ code: "network", outcome: "unknown" });
        expect(error.message).not.toContain(PRIVATE_ERROR);
        expect(error.message).not.toContain(API_KEY);
        expect(request).toHaveBeenCalledTimes(1);
    });

    it.each([
        { name: "two learning scopes", learning: [{ memory_name: MEMORY_NAME, status: "succeeded" }, { memory_name: "Other", status: "succeeded" }] },
        { name: "another memory name", learning: [{ memory_name: "Other", status: "succeeded" }] },
        { name: "a conflicting explicit memory name", memoryName: "Other" },
    ])("rejects delete preflight details with $name", async ({ learning, memoryName }) => {
        const request = jest.fn(async (_input: RecordedRequest) => ({
            status: 200, json: documentRaw({
                ...(learning === undefined ? {} : { learning }),
                ...(memoryName === undefined ? {} : { memory_name: memoryName }),
            }),
        }));

        const error = await failure(client(request).getDocument(
            "doc-1", { customId: CUSTOM_ID, memoryName: MEMORY_NAME }, gate(),
        ));

        expect(error).toMatchObject({ code: "document-mismatch", outcome: "failed" });
        expect(request).toHaveBeenCalledTimes(1);
    });

    it("checks full custom id and learning scope in document details", async () => {
        const request = jest.fn(async (_input: RecordedRequest) => ({
            status: 200, json: documentRaw(),
        }));

        const document = await client(request).getDocument(
            "doc-1", { customId: CUSTOM_ID, memoryName: MEMORY_NAME }, gate(),
        );

        expect(document).toEqual({
            id: "doc-1",
            kind: "file",
            customId: CUSTOM_ID,
            learning: [{ memoryName: MEMORY_NAME, status: "succeeded" }],
        });
        expect(request).toHaveBeenCalledWith(expect.objectContaining({
            url: "https://api.app.membase.com/v1/documents/doc-1",
        }));
    });

    it("deletes only after the documented confirm receipt and does not replay a 428", async () => {
        const request = jest.fn(async (input: RecordedRequest) => {
            if (input.url.endsWith("confirm=true")) {
                return { status: 200, json: { id: "doc-1", status: "deleted" } };
            }
            return { status: 428, json: { detail: PRIVATE_ERROR } };
        });

        await client(request).deleteDocument("doc-1", gate());
        expect(request).toHaveBeenCalledWith({
            url: "https://api.app.membase.com/v1/documents/doc-1/delete?confirm=true",
            method: "POST",
            headers: { Authorization: `Bearer ${API_KEY}` },
            throw: false,
        });

        request.mockImplementationOnce(async () => ({ status: 428, json: { detail: PRIVATE_ERROR } }));
        const error = await failure(client(request).deleteDocument("doc-1", gate()));
        expect(error).toMatchObject({ code: "confirmation-required", outcome: "failed" });
        expect(error.message).not.toContain(PRIVATE_ERROR);
        expect(error.message).not.toContain(API_KEY);
        expect(request).toHaveBeenCalledTimes(2);
    });
});
