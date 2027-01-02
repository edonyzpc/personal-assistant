import { describe, expect, it, jest } from "@jest/globals";
import type { AiServiceHost } from "../src/ai-services/AiServiceHost";
import { createSearchVaultSnippetsTool } from "../src/ai-services/chat-tools";
import type {
    ChatToolContext,
    ChatToolResult,
    VaultSnippetSearchOutput,
} from "../src/ai-services/chat-tool-types";
import type { PaAgentMessage } from "../src/ai-services/chat-types";
import {
    prepareVaultObservationProjection,
    revalidateVaultObservationFromApp,
    stableJson,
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

function promptStatus(message: PaAgentMessage): string {
    if (message.role !== "toolResult") throw new Error("Expected a tool result message.");
    return (JSON.parse(message.content.promptText) as { status?: string }).status ?? "";
}

function promptObservation(message: PaAgentMessage): Record<string, unknown> {
    if (message.role !== "toolResult") throw new Error("Expected a tool result message.");
    const observation = (JSON.parse(message.content.promptText) as { observation?: Record<string, unknown> }).observation;
    if (!observation) throw new Error("Expected a tool result observation.");
    return observation;
}

describe("B-209 P1 snippet scope reuse", () => {
    it("collects one shared candidate snapshot per stable batch while checking each query separately", async () => {
        const contents: Record<string, string> = {
            "notes/one.md": "needle alpha\nother line",
            "notes/two.md": "beta\nother line",
        };
        const files = Object.keys(contents).map(path => ({
            path,
            basename: path.slice(0, -3),
            stat: { mtime: 1, size: Buffer.byteLength(contents[path], "utf8") },
        }));
        const getMarkdownFiles = jest.fn(() => files);
        const cachedRead = jest.fn(async (file: { path: string }) => contents[file.path] ?? "");
        const host = {
            app: {
                vault: {
                    getMarkdownFiles,
                    getAbstractFileByPath: (path: string) => files.find(file => file.path === path) ?? null,
                    cachedRead,
                },
                metadataCache: { getFileCache: () => null, resolvedLinks: {}, unresolvedLinks: {} },
            },
        } as unknown as AiServiceHost;
        const tool = createSearchVaultSnippetsTool();
        const first = await tool.execute(tool.validateInput({ query: "needle", scope: "notes" }), { host } as never);
        const second = await tool.execute(tool.validateInput({ query: "other", scope: "notes" }), { host } as never);
        const transcript = [snippetMessage(first, "snippet-needle"), snippetMessage(second, "snippet-other")];
        const hashMock = computeContentHash as jest.MockedFunction<typeof computeContentHash>;
        const expectedCandidatePaths = ["notes/one.md", "notes/two.md"];
        const expectedScannedVersions = await Promise.all(expectedCandidatePaths.map(async path => ({
            path,
            state: "read",
            contentHash: await computeContentHash(contents[path]),
        })));
        const candidateDigestInput = stableJson(expectedCandidatePaths);
        const scannedDigestInput = stableJson(expectedScannedVersions);
        hashMock.mockClear();
        cachedRead.mockClear();
        getMarkdownFiles.mockClear();
        const digestCalls = (input: string) => hashMock.mock.calls.filter(([value]) => value === input).length;

        const projection = await prepareVaultObservationProjection({
            transcript,
            history: [],
            revalidate: (evidence, options) => revalidateVaultObservationFromApp(host, evidence, options),
            getEpoch: () => "epoch-1",
        });

        // Each query keeps its own snippet items and aggregate promise.
        expect(projection.transcript.map(promptStatus)).toEqual(["ok", "ok"]);
        const [needleObservation, otherObservation] = projection.transcript.map(promptObservation);
        expect(needleObservation.query).toBe("needle");
        expect(otherObservation.query).toBe("other");
        expect(needleObservation.matches).toHaveLength(1);
        expect(otherObservation.matches).toHaveLength(2);
        // Note reads and content hashes are already batched.
        expect(cachedRead).toHaveBeenCalledTimes(2);
        // One stable batch shares one scope snapshot: enumerate once, digest the
        // candidate paths and scanned versions once, not once per query.
        expect({
            enumerations: getMarkdownFiles.mock.calls.length,
            candidateSetDigests: digestCalls(candidateDigestInput),
            scannedVersionDigests: digestCalls(scannedDigestInput),
        }).toEqual({
            enumerations: 1,
            candidateSetDigests: 1,
            scannedVersionDigests: 1,
        });
    });

    it("checks each observation's own scope when queries share one aggregate scope", async () => {
        const contents: Record<string, string> = {
            "notes/one.md": "needle alpha\nother line",
            "notes/two.md": "beta\nother line",
        };
        const files = Object.keys(contents).map(path => ({
            path,
            basename: path.slice(0, -3),
            stat: { mtime: 1, size: Buffer.byteLength(contents[path], "utf8") },
        }));
        const getMarkdownFiles = jest.fn(() => files);
        const cachedRead = jest.fn(async (file: { path: string }) => contents[file.path] ?? "");
        const host = {
            app: {
                vault: {
                    getMarkdownFiles,
                    getAbstractFileByPath: (path: string) => files.find(file => file.path === path) ?? null,
                    cachedRead,
                },
                metadataCache: { getFileCache: () => null, resolvedLinks: {}, unresolvedLinks: {} },
            },
        } as unknown as AiServiceHost;
        const narrowTool = createSearchVaultSnippetsTool({ isPathAllowed: path => path === "notes/one.md" });
        const narrowContext: ChatToolContext = {
            host,
            taskSourceReadGuard: {
                isCurrent: () => true,
                isPathAllowed: () => true,
                getNoteSearchScope: () => ({ allowedPaths: ["notes/one.md"], excludedPaths: [] }),
            },
        };
        const narrow = await narrowTool.execute(
            narrowTool.validateInput({ query: "needle", scope: "notes" }),
            narrowContext,
        );
        const broadTool = createSearchVaultSnippetsTool();
        const broad = await broadTool.execute(
            broadTool.validateInput({ query: "other", scope: "notes" }),
            { host } as never,
        );
        const transcript = [snippetMessage(narrow, "snippet-narrow"), snippetMessage(broad, "snippet-broad")];

        const projection = await prepareVaultObservationProjection({
            transcript,
            history: [],
            revalidate: (evidence, options) => revalidateVaultObservationFromApp(host, evidence, options),
            getEpoch: () => "epoch-1",
        });

        // Same aggregate scope string, different observation scopes: each
        // observation must keep its own candidate set.
        expect(projection.transcript.map(promptStatus)).toEqual(["ok", "ok"]);
        const [narrowObservation, broadObservation] = projection.transcript.map(promptObservation);
        expect(narrowObservation.matches).toHaveLength(1);
        expect(broadObservation.matches).toHaveLength(2);
    });

    it("re-reads the shared scope in a new batch and rejects a same-stat content change", async () => {
        const contents: Record<string, string> = {
            "notes/one.md": "needle alpha\nother line",
            "notes/two.md": "beta\nother line",
        };
        const files = Object.keys(contents).map(path => ({
            path,
            basename: path.slice(0, -3),
            stat: { mtime: 1, size: Buffer.byteLength(contents[path], "utf8") },
        }));
        const getMarkdownFiles = jest.fn(() => files);
        const cachedRead = jest.fn(async (file: { path: string }) => contents[file.path] ?? "");
        const host = {
            app: {
                vault: {
                    getMarkdownFiles,
                    getAbstractFileByPath: (path: string) => files.find(file => file.path === path) ?? null,
                    cachedRead,
                },
                metadataCache: { getFileCache: () => null, resolvedLinks: {}, unresolvedLinks: {} },
            },
        } as unknown as AiServiceHost;
        const tool = createSearchVaultSnippetsTool();
        const first = await tool.execute(tool.validateInput({ query: "needle", scope: "notes" }), { host } as never);
        const second = await tool.execute(tool.validateInput({ query: "other", scope: "notes" }), { host } as never);
        const transcript = [snippetMessage(first, "snippet-1"), snippetMessage(second, "snippet-2")];
        const projection = await prepareVaultObservationProjection({
            transcript,
            history: [],
            revalidate: (evidence, options) => revalidateVaultObservationFromApp(host, evidence, options),
            getEpoch: () => "epoch-1",
        });
        expect(projection.transcript.map(promptStatus)).toEqual(["ok", "ok"]);

        getMarkdownFiles.mockClear();
        cachedRead.mockClear();
        await projection.binding.prepare();
        // A new batch never reuses the previous snapshot: it enumerates again
        // and re-reads every candidate once.
        expect(getMarkdownFiles.mock.calls.length).toBeGreaterThan(0);
        expect(cachedRead).toHaveBeenCalledTimes(2);

        // Same stat, different bytes: the fresh batch must not reuse the old hash.
        contents["notes/one.md"] = "needle alpha\nother line\nchanged";
        getMarkdownFiles.mockClear();
        cachedRead.mockClear();
        await expect(projection.binding.prepare()).rejects.toThrow("changed before dispatch");
        expect(getMarkdownFiles.mock.calls.length).toBeGreaterThan(0);
        expect(cachedRead).toHaveBeenCalledTimes(2);
    });

    it("keeps zero-match, added-path and revoked-permission checks separate across batches", async () => {
        const contents: Record<string, string> = {
            "notes/one.md": "needle alpha\nother line",
            "notes/two.md": "beta\nother line",
        };
        const files = Object.keys(contents).map(path => ({
            path,
            basename: path.slice(0, -3),
            stat: { mtime: 1, size: Buffer.byteLength(contents[path], "utf8") },
        }));
        const getMarkdownFiles = jest.fn(() => files);
        const cachedRead = jest.fn(async (file: { path: string }) => contents[file.path] ?? "");
        const host = {
            app: {
                vault: {
                    getMarkdownFiles,
                    getAbstractFileByPath: (path: string) => files.find(file => file.path === path) ?? null,
                    cachedRead,
                },
                metadataCache: { getFileCache: () => null, resolvedLinks: {}, unresolvedLinks: {} },
            },
        } as unknown as AiServiceHost;
        const tool = createSearchVaultSnippetsTool();
        const needle = await tool.execute(tool.validateInput({ query: "needle", scope: "notes" }), { host } as never);
        const staleAbsent = await tool.execute(tool.validateInput({ query: "absent", scope: "notes" }), { host } as never);
        const firstBatch = await prepareVaultObservationProjection({
            transcript: [
                snippetMessage(needle, "snippet-needle"),
                snippetMessage(staleAbsent, "snippet-absent-stale"),
            ],
            history: [],
            revalidate: (evidence, options) => revalidateVaultObservationFromApp(host, evidence, options),
            getEpoch: () => "epoch-1",
        });
        expect(firstBatch.transcript.map(promptStatus)).toEqual(["ok", "ok"]);

        // A path added after the first capture invalidates only the earlier
        // aggregate promises. A fresh zero-match observation stays current.
        contents["notes/three.md"] = "gamma line";
        files.push({
            path: "notes/three.md",
            basename: "notes/three",
            stat: { mtime: 1, size: Buffer.byteLength(contents["notes/three.md"], "utf8") },
        });
        const freshAbsent = await tool.execute(tool.validateInput({ query: "absent", scope: "notes" }), { host } as never);
        const addedPathBatch = await prepareVaultObservationProjection({
            transcript: [
                snippetMessage(needle, "snippet-needle-stale"),
                snippetMessage(staleAbsent, "snippet-absent-stale"),
                snippetMessage(freshAbsent, "snippet-absent-fresh"),
            ],
            history: [],
            revalidate: (evidence, options) => revalidateVaultObservationFromApp(host, evidence, options),
            getEpoch: () => "epoch-1",
        });
        expect(addedPathBatch.transcript.map(promptStatus)).toEqual(["ok", "unavailable", "ok"]);
        const [staleNeedleMessage, , freshAbsentMessage] = addedPathBatch.transcript;
        const staleNeedleObservation = promptObservation(staleNeedleMessage);
        const freshAbsentObservation = promptObservation(freshAbsentMessage);
        expect(staleNeedleObservation.coverage).toEqual({ state: "partial" });
        expect(freshAbsentObservation.matchCount).toBe(0);

        // Revoked permission must not reuse any earlier candidate list.
        const readsBeforeDenied = cachedRead.mock.calls.length;
        const denied = await prepareVaultObservationProjection({
            transcript: [
                snippetMessage(needle, "snippet-needle-denied"),
                snippetMessage(staleAbsent, "snippet-absent-denied"),
                snippetMessage(freshAbsent, "snippet-absent-fresh-denied"),
            ],
            history: [],
            revalidate: (evidence, options) => revalidateVaultObservationFromApp(host, evidence, options),
            getEpoch: () => "epoch-1",
            isPathAllowed: () => false,
        });
        expect(denied.transcript.map(promptStatus)).toEqual(["unavailable", "unavailable", "unavailable"]);
        expect(cachedRead.mock.calls.length).toBe(readsBeforeDenied);
    });
});
