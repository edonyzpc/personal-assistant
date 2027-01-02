import { describe, expect, it, jest } from "@jest/globals";
import { RunnableLambda } from "@langchain/core/runnables";
import { TFile } from "obsidian";

import type { AiServiceHost } from "../src/ai-services/AiServiceHost";
import type { ProviderRequestOptions } from "../src/ai-services/ai-utils";
import type { PaAgentMessage } from "../src/ai-services/chat-types";
import {
    revalidateVaultObservationFromApp,
    type VaultObservationEvidence,
    type VaultObservationRevalidation,
    type VaultObservationRevalidationOptions,
} from "../src/ai-services/vault-observation-evidence";
import { createPageletAgentRuntime } from "../src/pagelet/agent/pagelet-agent-runtime";
import {
    createDefaultPageletPrompt,
    createPageletNativeModel,
} from "../src/pagelet/agent/pagelet-native-model";
import type { PageletAnchorSnapshot } from "../src/pagelet/agent/types";

jest.mock("obsidian");

jest.mock("../src/vss-helpers", () => ({
    computeContentHash: jest.fn(async (input: string) => {
        const { createHash } = jest.requireActual("node:crypto") as typeof import("node:crypto");
        return createHash("sha1").update(input, "utf8").digest("hex");
    }),
}));

const NOTE_PATH = "notes/discovery-revalidation.md";
const NOTE_BODY = [
    "# Discovery revalidation",
    "STABLE_PHYSICAL_EVIDENCE",
    "stable synthetic observation ".repeat(80),
].join("\n");

interface RevalidationRecord {
    evidence: VaultObservationEvidence;
    options: VaultObservationRevalidationOptions | undefined;
    result: VaultObservationRevalidation;
}

interface DiscoveryMutables {
    host: AiServiceHost;
    file: TFile;
    files: TFile[];
    contents: Record<string, string>;
    pathAllowed: boolean;
}

interface DiscoveryScenario {
    tool?: "read_note" | "query_notes";
    /** Runs at the start of the second physical dispatch, before its preparation. */
    beforeSecondDispatch?: (context: DiscoveryMutables) => void;
    /** Runs inside asynchronous model construction, before the runnable exists. */
    onModelConstruction?: (context: DiscoveryMutables & { attempt: number }) => Promise<void>;
    /** Makes the turn-1 stream attempt fail before dispatch so invoke fallback runs. */
    failTurn1StreamAttempt?: boolean;
    /** Runs at the start of the invoke fallback, before its physical preparation. */
    beforeInvokeAttempt?: (context: DiscoveryMutables) => void;
}

interface DiscoveryRun extends DiscoveryMutables {
    result: Awaited<ReturnType<ReturnType<typeof createPageletAgentRuntime>["run"]>>;
    revalidations: RevalidationRecord[];
    promptTranscripts: PaAgentMessage[][];
    /** Revalidation count observed immediately before each physical preparation. */
    beforePhysical: number[];
    /** Revalidations added by each physical preparation. */
    physicalDeltas: number[];
    dispatchCount: number;
    constructionCount: number;
}

function makeAnchor(content: string): PageletAnchorSnapshot {
    return {
        path: NOTE_PATH,
        content,
        mtime: 700,
        size: content.length,
        contentHash: "d".repeat(64),
        capturedAt: 700,
    };
}

function makeHost(contents: Record<string, string>): {
    host: AiServiceHost;
    file: TFile;
    files: TFile[];
} {
    const files = Object.entries(contents).map(([path, content]) => (
        Reflect.construct(TFile, [path, {
            ctime: 700,
            mtime: 700,
            size: content.length,
        }]) as TFile
    ));
    const file = files.find(candidate => candidate.path === NOTE_PATH);
    if (!file) throw new Error("Discovery fixture is missing its note.");
    const cachedRead = jest.fn(async (readFile: { path: string }) => contents[readFile.path] ?? "");
    const host = {
        app: {
            vault: {
                getMarkdownFiles: () => files,
                getAbstractFileByPath: (path: string) => files.find(candidate => candidate.path === path) ?? null,
                getFileByPath: (path: string) => files.find(candidate => candidate.path === path) ?? null,
                cachedRead,
            },
            metadataCache: {
                getFileCache: () => null,
                resolvedLinks: {},
                unresolvedLinks: {},
            },
            workspace: { getActiveViewOfType: () => null },
        },
        settings: {
            debug: false,
            aiProvider: "test",
            baseURL: "",
            chatModelName: "test-model",
            policyModelName: "test-policy",
            embeddingModelName: "test-embedding",
            skillContextEnabled: false,
            enabledSkillIds: [],
            qwenThinkingEnabled: false,
            webSearchEnabled: false,
            licenseTier: "paid",
            memoryEnabled: false,
            statisticsVaultId: "vault",
        },
        log: jest.fn(),
        getAPIToken: async () => "",
        getMemoryEvidenceEpoch: () => "discovery-revalidation-epoch",
        isOperationsAgentEnabled: false,
        getMemoryExtractionPromptContext: () => undefined,
        memorySearch: {} as AiServiceHost["memorySearch"],
    } as unknown as AiServiceHost;
    return { host, file, files };
}

function makeToolCall(tool: "read_note" | "query_notes") {
    if (tool === "query_notes") {
        return {
            id: "discovery-query-1",
            name: "query_notes",
            args: {
                properties: [{ key: "status", operator: "equals", value: "active" }],
                sort: { field: "path", direction: "asc" },
                limit: 20,
            },
            index: 0,
        };
    }
    return {
        id: "discovery-read-1",
        name: "read_note",
        args: { path: NOTE_PATH, maxChars: 600 },
        index: 0,
    };
}

async function runDiscovery(scenario: DiscoveryScenario = {}): Promise<DiscoveryRun> {
    const tool = scenario.tool ?? "read_note";
    const contents: Record<string, string> = { [NOTE_PATH]: NOTE_BODY };
    const anchor = makeAnchor(contents[NOTE_PATH] ?? NOTE_BODY);
    const { host, file, files } = makeHost(contents);
    const revalidations: RevalidationRecord[] = [];
    const promptTranscripts: PaAgentMessage[][] = [];
    const beforePhysical: number[] = [];
    const physicalDeltas: number[] = [];
    const mutables: DiscoveryMutables = {
        host,
        file,
        files,
        contents,
        pathAllowed: true,
    };
    let dispatchCount = 0;
    let constructionCount = 0;
    host.revalidateVaultObservation = async (evidence, revalidationOptions) => {
        const result = await revalidateVaultObservationFromApp(host, evidence, revalidationOptions);
        revalidations.push({ evidence, options: revalidationOptions, result });
        return result;
    };
    const runtime = createPageletAgentRuntime({
        host,
        isPathAllowed: path => path.startsWith("notes/") && mutables.pathAllowed,
        executeMemorySearch: async input => ({
            usedMemory: false,
            query: input.query,
            documents: [],
            sources: [],
        }),
        captureSourceMaterial: async path => path === anchor.path ? { ...anchor } : null,
        createModel: context => createPageletNativeModel({
            registry: context.registry,
            allowedToolNames: context.allowedToolNames,
            schemas: context.schemas,
            toolDefinitions: context.toolDefinitions,
            providerRequestScope: context.providerRequestScope,
            bindVaultObservationProjection: context.bindVaultObservationProjection,
            recordPromptProjection: (transcript, turnIndex) => {
                promptTranscripts.push([...transcript]);
                context.recordPromptProjection(transcript, turnIndex);
            },
            createPrompt: createDefaultPageletPrompt,
            maxObservationChars: 2_600,
            createChatModel: async (_temperature, modelOptions) => {
                const { onProviderRequestStart, prepareProviderRequest } = modelOptions as ProviderRequestOptions;
                const constructionIndex = constructionCount++;
                await scenario.onModelConstruction?.({ ...mutables, attempt: constructionIndex });
                const runnable = new RunnableLambda({
                    func: async (_input: unknown, config?: { signal?: AbortSignal }) => {
                        if (scenario.failTurn1StreamAttempt && constructionIndex === 1) {
                            throw new Error("controlled stream transport failure");
                        }
                        if (constructionIndex === 2) scenario.beforeInvokeAttempt?.(mutables);
                        if (dispatchCount === 1) scenario.beforeSecondDispatch?.(mutables);
                        return context.providerRequestScope.startRequest(
                            async () => {
                                dispatchCount += 1;
                                if (dispatchCount === 1) {
                                    return {
                                        content: "",
                                        response_metadata: { finish_reason: "tool_calls" },
                                        tool_calls: [makeToolCall(tool)],
                                    };
                                }
                                return {
                                    content: "NO_INSIGHT",
                                    response_metadata: { finish_reason: "stop" },
                                };
                            },
                            config?.signal,
                            onProviderRequestStart,
                            async (signal?: AbortSignal | null) => {
                                beforePhysical.push(revalidations.length);
                                try {
                                    await prepareProviderRequest?.(signal);
                                } finally {
                                    physicalDeltas.push(revalidations.length - beforePhysical.at(-1)!);
                                }
                            },
                        );
                    },
                });
                return Object.assign(runnable, { bindTools: () => runnable });
            },
        }),
    });
    const result = await runtime.run({
        anchor,
        triggerReason: "explicit",
        runId: "discovery-revalidation",
    });
    return {
        ...mutables,
        result,
        revalidations,
        promptTranscripts,
        beforePhysical,
        physicalDeltas,
        dispatchCount,
        constructionCount,
    };
}

describe("B-209 Pagelet discovery physical revalidation", () => {
    it("revalidates the same retained read observation once in physical preparation, not twice", async () => {
        const run = await runDiscovery();
        const readRevalidations = run.revalidations.filter(record => record.evidence.tool === "read_note");
        expect(run.result.loopResult.status).toBe("completed");
        expect(run.dispatchCount).toBe(2);
        // The Loop's initial projection owns the first batch.
        expect(run.beforePhysical).toEqual([0, 1]);
        const observationIds = new Set(readRevalidations.map(record => record.evidence.observationId));
        expect(observationIds.size).toBe(1);
        expect(readRevalidations.every(record => record.result.aggregateCurrent)).toBe(true);
        const retained = (run.promptTranscripts.at(-1) ?? []).find((message): message is Extract<PaAgentMessage, { role: "toolResult" }> => (
            message.role === "toolResult"
            && message.toolName === "read_note"
            && message.content.includeInNextPrompt
        ));
        expect(retained?.content.metadata?.vaultObservationContractVersion).toBe(1);
        expect(JSON.parse(retained?.content.promptText ?? "{}")).toMatchObject({ status: "ok" });
        expect({
            physicalDeltas: run.physicalDeltas,
            readRevalidations: readRevalidations.length,
        }).toEqual({
            physicalDeltas: [0, 1],
            readRevalidations: 2,
        });
    });

    it("keeps checking a changed body even when the file stat is unchanged", async () => {
        const statBefore = { ctime: 700, mtime: 700, size: NOTE_BODY.length };
        const run = await runDiscovery({
            beforeSecondDispatch: ({ contents }) => {
                contents[NOTE_PATH] = NOTE_BODY.replace(
                    "STABLE_PHYSICAL_EVIDENCE",
                    "CHANGED_WITHOUT_STAT_CHANGE",
                );
            },
        });
        expect(run.file.stat).toEqual(statBefore);
        expect(run.dispatchCount).toBe(1);
        expect(run.result.loopResult.status).toBe("error");
        expect(run.physicalDeltas.at(-1)).toBeGreaterThanOrEqual(1);
        expect(run.revalidations.some(record => (
            record.evidence.tool === "read_note" && !record.result.aggregateCurrent
        ))).toBe(true);
    });

    it("keeps checking path permission in the pre-send batch", async () => {
        const run = await runDiscovery({
            beforeSecondDispatch: mutables => {
                mutables.pathAllowed = false;
            },
        });
        expect(run.dispatchCount).toBe(1);
        expect(run.result.loopResult.status).toBe("error");
        expect(run.physicalDeltas.at(-1)).toBeGreaterThanOrEqual(1);
        const readRecords = run.revalidations.filter(record => record.evidence.tool === "read_note");
        expect(readRecords[0]?.result.aggregateCurrent).toBe(true);
        expect(readRecords.some(record => !record.result.aggregateCurrent)).toBe(true);
    });

    it("keeps checking a zero-match query aggregate in the pre-send batch", async () => {
        const run = await runDiscovery({
            tool: "query_notes",
            beforeSecondDispatch: ({ contents, files }) => {
                const addedPath = "notes/added-after-query.md";
                contents[addedPath] = "# Added after the zero-match query\n";
                files.push(Reflect.construct(TFile, [addedPath, {
                    ctime: 701,
                    mtime: 701,
                    size: contents[addedPath].length,
                }]) as TFile);
            },
        });
        const queryRecords = run.revalidations.filter(record => record.evidence.tool === "query_notes");
        expect(queryRecords[0]?.evidence.items).toHaveLength(0);
        expect(run.dispatchCount).toBe(1);
        expect(run.result.loopResult.status).toBe("error");
        expect(run.physicalDeltas.at(-1)).toBeGreaterThanOrEqual(1);
        expect(queryRecords.some(record => !record.result.aggregateCurrent)).toBe(true);
    });

    it("revalidates again for a new physical attempt instead of reusing the first batch", async () => {
        const run = await runDiscovery({
            failTurn1StreamAttempt: true,
            beforeInvokeAttempt: ({ contents }) => {
                contents[NOTE_PATH] = NOTE_BODY.replace(
                    "STABLE_PHYSICAL_EVIDENCE",
                    "CHANGED_BEFORE_RETRY",
                );
            },
        });
        expect(run.constructionCount).toBeGreaterThanOrEqual(3);
        expect(run.result.loopResult.status).toBe("error");
        expect(run.physicalDeltas).toHaveLength(2);
        expect(run.physicalDeltas.at(-1)).toBeGreaterThanOrEqual(1);
        expect(run.revalidations.some(record => (
            record.evidence.tool === "read_note" && !record.result.aggregateCurrent
        ))).toBe(true);
    });

    it("revalidates after asynchronous model construction", async () => {
        const run = await runDiscovery({
            onModelConstruction: async ({ contents, attempt }) => {
                if (attempt !== 1) return;
                await Promise.resolve();
                contents[NOTE_PATH] = NOTE_BODY.replace(
                    "STABLE_PHYSICAL_EVIDENCE",
                    "CHANGED_DURING_SDK_ASYNC",
                );
            },
        });
        expect(run.result.loopResult.status).toBe("error");
        expect(run.physicalDeltas.at(-1)).toBeGreaterThanOrEqual(1);
        expect(run.revalidations.some(record => (
            record.evidence.tool === "read_note" && !record.result.aggregateCurrent
        ))).toBe(true);
    });
});
