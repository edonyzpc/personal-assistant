import { describe, expect, it, jest } from "@jest/globals";
import type { AiServiceHost } from "../src/ai-services/AiServiceHost";
import { createSearchVaultSnippetsTool } from "../src/ai-services/chat-tools";
import { createReadNoteTool } from "../src/ai-services/chat-tool-factories";
import type {
    ChatToolContext,
    ChatToolResult,
    ReadNoteOutput,
    VaultSnippetSearchOutput,
} from "../src/ai-services/chat-tool-types";
import type { PaAgentMessage } from "../src/ai-services/chat-types";
import {
    parseVaultObservationEvidence,
    prepareVaultObservationProjection,
    revalidateVaultObservationFromApp,
    type VaultObservationEvidence,
} from "../src/ai-services/vault-observation-evidence";
import { computeContentHash } from "../src/vss-helpers";

jest.mock("obsidian", () => {
    const base = jest.requireActual("../__mocks__/obsidian") as Record<string, unknown>;
    return { ...base };
});

jest.mock("../src/vss-helpers", () => ({
    computeContentHash: jest.fn(async (input: string) => {
        const { createHash } = jest.requireActual("node:crypto") as typeof import("node:crypto");
        return createHash("sha1").update(input, "utf8").digest("hex");
    }),
}));

interface FileFixture {
    path: string;
    name: string;
    basename: string;
    extension: string;
    stat: { ctime?: number; mtime?: number; size: number };
}

function makeFile(path: string, size = 100): FileFixture {
    const name = path.split("/").pop()!;
    return {
        path,
        name,
        basename: name.replace(/\.md$/, ""),
        extension: "md",
        stat: { ctime: 1, mtime: 2, size },
    };
}

function readMessage(result: ChatToolResult<ReadNoteOutput>, id: string): PaAgentMessage {
    expect(result.ok).toBe(true);
    expect(result.content).not.toBeNull();
    return {
        role: "toolResult",
        id,
        toolCallId: `call-${id}`,
        toolName: "read_note",
        isError: false,
        timestamp: 1,
        content: {
            promptText: JSON.stringify({
                tool: "read_note",
                status: "ok",
                input: result.inputSummary,
                observation: result.content,
            }),
            includeInNextPrompt: true,
            metadata: {
                vaultObservationEvidence: result.vaultObservationEvidence,
                vaultObservationContractVersion: 1,
            },
        },
    };
}

function promptStatus(message: PaAgentMessage): string {
    if (message.role !== "toolResult") throw new Error("Expected a tool result message.");
    return (JSON.parse(message.content.promptText) as { status?: string }).status ?? "";
}

function snippetMessage(result: ChatToolResult<VaultSnippetSearchOutput>, id: string): PaAgentMessage {
    expect(result.ok).toBe(true);
    expect(result.content).not.toBeNull();
    return {
        role: "toolResult",
        id,
        toolCallId: `call-${id}`,
        toolName: "search_vault_snippets",
        isError: false,
        timestamp: 1,
        content: {
            promptText: JSON.stringify({
                tool: "search_vault_snippets",
                status: "ok",
                input: result.inputSummary,
                observation: result.content,
            }),
            includeInNextPrompt: true,
            metadata: {
                vaultObservationEvidence: result.vaultObservationEvidence,
                vaultObservationContractVersion: 1,
            },
        },
    };
}

describe("B-209 Pagelet observation batch", () => {
    // B-209/REQ-08: reuse file reads and hashes only inside one stable validation
    // batch; each query, permission, scope, result and epoch is still checked.
    it("reuses one physical read and hash per note inside a stable revalidation batch while rechecking across batches, changes, cancellation and permissions", async () => {
        const file = makeFile("notes/batch.md", 100);
        let content = "---\nstatus: active\n---\nBODY_SENTINEL\nsecond line";
        const bodyText = "BODY_SENTINEL\nsecond line";
        const cachedRead = jest.fn(async () => content);
        const host = {
            app: {
                vault: {
                    getAbstractFileByPath: (path: string) => path === file.path ? file : null,
                    cachedRead,
                },
            },
        } as unknown as AiServiceHost;
        const context: ChatToolContext = {
            host,
            taskSourceReadGuard: {
                isCurrent: () => true,
                isPathAllowed: () => true,
                getNoteSearchScope: () => ({ allowedPaths: [file.path], excludedPaths: [] }),
            },
        };
        const tool = createReadNoteTool();
        // Two different queries on the same note: the whole body and one body line.
        const wholeBody = await tool.execute(tool.validateInput({ path: file.path, part: "body" }), context);
        const oneLine = await tool.execute(
            tool.validateInput({ path: file.path, part: "body", startLine: 4, endLine: 4 }),
            context,
        );
        const wholeBodyEvidence = parseVaultObservationEvidence(wholeBody.vaultObservationEvidence);
        const oneLineEvidence = parseVaultObservationEvidence(oneLine.vaultObservationEvidence);
        if (!wholeBodyEvidence.ok) throw new Error(wholeBodyEvidence.reason);
        if (!oneLineEvidence.ok) throw new Error(oneLineEvidence.reason);
        const wholeBodyRead = wholeBodyEvidence.evidence as Extract<VaultObservationEvidence, { tool: "read_note" }>;
        const oneLineRead = oneLineEvidence.evidence as Extract<VaultObservationEvidence, { tool: "read_note" }>;
        expect(wholeBodyRead.observationId).not.toBe(oneLineRead.observationId);
        expect(wholeBody.content!.text).not.toBe(oneLine.content!.text);
        // Different queries share the same note partition hash, so one batch needs one body hash.
        expect(wholeBodyRead.items[0].contentHash).toBe(oneLineRead.items[0].contentHash);

        const transcript = [readMessage(wholeBody, "read-1"), readMessage(oneLine, "read-2")];
        const hashMock = computeContentHash as jest.MockedFunction<typeof computeContentHash>;
        hashMock.mockClear();
        cachedRead.mockClear();
        const bodyHashCalls = () => hashMock.mock.calls.filter(([input]) => input === bodyText).length;

        const projection = await prepareVaultObservationProjection({
            transcript,
            history: [],
            revalidate: (evidence, options) => revalidateVaultObservationFromApp(host, evidence, options),
            getEpoch: () => "epoch-1",
        });

        // Both queries stay individually checked and valid.
        expect(projection.transcript.map(promptStatus)).toEqual(["ok", "ok"]);
        // One stable batch reads and hashes the shared note body once, not once per query.
        expect(cachedRead).toHaveBeenCalledTimes(1);
        expect(bodyHashCalls()).toBe(1);

        // A new stable batch re-reads; reuse never crosses batch boundaries.
        const readsAfterFirstBatch = cachedRead.mock.calls.length;
        const hashesAfterFirstBatch = bodyHashCalls();
        await projection.binding.prepare();
        expect(cachedRead.mock.calls.length).toBe(readsAfterFirstBatch + 1);
        expect(bodyHashCalls()).toBe(hashesAfterFirstBatch + 1);

        // A source change is re-read and fails the next batch instead of being masked by reuse.
        content = "---\nstatus: active\n---\nCHANGED_BODY\nsecond line";
        const readsBeforeChange = cachedRead.mock.calls.length;
        await expect(projection.binding.prepare()).rejects.toThrow("changed before dispatch");
        expect(cachedRead.mock.calls.length).toBe(readsBeforeChange + 1);

        // Permission is still checked per path inside a reused batch.
        const readsBeforeDenied = cachedRead.mock.calls.length;
        const denied = await prepareVaultObservationProjection({
            transcript,
            history: [],
            revalidate: (evidence, options) => revalidateVaultObservationFromApp(host, evidence, {
                ...options,
                isPathAllowed: () => false,
            }),
            getEpoch: () => "epoch-1",
        });
        expect(denied.transcript.map(promptStatus)).toEqual(["unavailable", "unavailable"]);
        expect(cachedRead.mock.calls.length).toBe(readsBeforeDenied);

        // Cancellation still stops a batch before any physical read.
        const controller = new AbortController();
        controller.abort();
        const readsBeforeAbort = cachedRead.mock.calls.length;
        await expect(prepareVaultObservationProjection({
            transcript,
            history: [],
            revalidate: (evidence, options) => revalidateVaultObservationFromApp(host, evidence, options),
            getEpoch: () => "epoch-1",
            signal: controller.signal,
        })).rejects.toThrow();
        expect(cachedRead.mock.calls.length).toBe(readsBeforeAbort);
    });

    it("re-reads every time a batch is retried after the epoch changes", async () => {
        const file = makeFile("notes/retry.md", 100);
        const content = "---\nstatus: active\n---\nRETRY_BODY\nsecond line";
        const cachedRead = jest.fn(async () => content);
        const host = {
            app: {
                vault: {
                    getAbstractFileByPath: (path: string) => path === file.path ? file : null,
                    cachedRead,
                },
            },
        } as unknown as AiServiceHost;
        const context: ChatToolContext = {
            host,
            taskSourceReadGuard: {
                isCurrent: () => true,
                isPathAllowed: () => true,
                getNoteSearchScope: () => ({ allowedPaths: [file.path], excludedPaths: [] }),
            },
        };
        const tool = createReadNoteTool();
        const result = await tool.execute(
            tool.validateInput({ path: file.path, part: "body", startLine: 4, endLine: 4 }),
            context,
        );
        let epochCalls = 0;
        const getEpoch = () => {
            epochCalls += 1;
            return epochCalls === 1 ? "epoch-1" : "epoch-2";
        };
        cachedRead.mockClear();

        const projection = await prepareVaultObservationProjection({
            transcript: [readMessage(result, "read-retry")],
            history: [],
            revalidate: (evidence, options) => revalidateVaultObservationFromApp(host, evidence, options),
            getEpoch,
        });

        expect(projection.transcript.map(promptStatus)).toEqual(["ok"]);
        // The first group and the epoch-changed retry each read once.
        expect(cachedRead).toHaveBeenCalledTimes(2);
    });

    it("reuses full snippet scan reads and hashes for different queries inside one batch", async () => {
        const contents: Record<string, string> = {
            "notes/one.md": "needle alpha\nother line",
            "notes/two.md": "beta\nother line",
        };
        const files = Object.keys(contents).map(path => ({
            path,
            basename: path.slice(0, -3),
            stat: { mtime: 1, size: Buffer.byteLength(contents[path], "utf8") },
        }));
        const cachedRead = jest.fn(async (file: { path: string }) => contents[file.path] ?? "");
        const host = {
            app: {
                vault: {
                    getMarkdownFiles: () => files,
                    getAbstractFileByPath: (path: string) => files.find(file => file.path === path) ?? null,
                    cachedRead,
                },
                metadataCache: { getFileCache: () => null, resolvedLinks: {}, unresolvedLinks: {} },
            },
        } as unknown as AiServiceHost;
        const tool = createSearchVaultSnippetsTool();
        const first = await tool.execute(tool.validateInput({ query: "needle" }), { host } as never);
        const second = await tool.execute(tool.validateInput({ query: "other" }), { host } as never);
        const hashMock = computeContentHash as jest.MockedFunction<typeof computeContentHash>;
        hashMock.mockClear();
        cachedRead.mockClear();
        const hashesFor = (text: string) => hashMock.mock.calls.filter(([input]) => input === text).length;

        const projection = await prepareVaultObservationProjection({
            transcript: [snippetMessage(first, "snippet-1"), snippetMessage(second, "snippet-2")],
            history: [],
            revalidate: (evidence, options) => revalidateVaultObservationFromApp(host, evidence, options),
            getEpoch: () => "epoch-1",
        });

        expect(projection.transcript.map(promptStatus)).toEqual(["ok", "ok"]);
        // Each note is read and hashed once for the whole batch, not once per query.
        expect(cachedRead).toHaveBeenCalledTimes(2);
        expect(cachedRead.mock.contexts.every(receiver => receiver === host.app.vault)).toBe(true);
        expect(hashesFor(contents["notes/one.md"])).toBe(1);
        expect(hashesFor(contents["notes/two.md"])).toBe(1);
    });
});
