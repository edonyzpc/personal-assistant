import { describe, expect, it, jest } from "@jest/globals";
import { AIMessageChunk } from "@langchain/core/messages";
import { RunnableLambda } from "@langchain/core/runnables";
import { TFile } from 'obsidian';
import { ChatPluginIntegration, type ChatPluginIntegrationDependencies } from '../src/chat/plugin-integration';
import type { AiServiceHost } from "../src/ai-services/AiServiceHost";
import { AIUtils } from "../src/ai-services/ai-utils";
import { PaAgentRuntime } from "../src/ai-services/pa-agent-runtime";
import { paAgentCreateImageCommandDefinition } from "../src/ai-services/pa-agent-command";
import { createChatToolCapability } from "../src/ai-services/capability-adapter";
import { CapabilityRegistry } from "../src/ai-services/capability-registry";
import { createCreateImageTool, type ChatToolContext, type CreateImageToolInput } from "../src/ai-services/chat-tools";
import { completeInputLineage } from "../src/ai-services/input-lineage";
import { PolicyEngine } from "../src/ai-services/policy-engine";
import { ImagePreacceptError, IMAGE_ACCEPTANCE_UNKNOWN_MESSAGE } from "../src/chat/image-generation-types";

jest.mock("obsidian");

const request: CreateImageToolInput = {
    prompt: "A warm watercolor bookstore",
    operation: "generate",
    count: 1,
    referenceImageRefs: [],
};

function createNaturalImageSourceHost(file: { path: string }, reads: Array<{ path: string }>): AiServiceHost {
    return {
        settings: {
            debug: false, aiProvider: "qwen", baseURL: "https://example.test/v1",
            chatModelName: "qwen-test", policyModelName: "", embeddingModelName: "embedding-test",
            qwenThinkingEnabled: false, webSearchEnabled: false,
            memoryEnabled: false, licenseTier: "paid",
            operationsProactiveSaveSuggestionsEnabled: false, operationsAuditIncludeContent: false,
            operationsAuditRetentionDays: 30, statisticsVaultId: "b161-t04-synthetic", retrievalOptimizationFlags: {},
        },
        app: {
            workspace: { getActiveViewOfType: () => null, getMostRecentLeaf: () => null, getLeavesOfType: () => [] },
            vault: {
                getMarkdownFiles: () => [file],
                getAbstractFileByPath: (path: string) => path === file.path ? file : null,
                cachedRead: async (readFile: { path: string }) => {
                    reads.push(readFile);
                    return "NATURAL_IMAGE_SOURCE_SENTINEL";
                },
            },
            metadataCache: { getFileCache: () => null, getCache: () => null },
        },
        memorySearch: { ensureReadyForChat: async () => ({ decision: "answer-now" }), searchHybrid: async () => [] },
        getMemoryEvidenceEpoch: () => "b161-t04-source-epoch",
        getAPIToken: async () => "b161-synthetic-token", log: () => undefined,
        isOperationsAgentEnabled: false, getMemoryExtractionPromptContext: () => undefined,
    } as unknown as AiServiceHost;
}

function runtimeAiUtils(host: AiServiceHost, model: unknown): AIUtils {
    const aiUtils = new AIUtils(host);
    Object.assign(aiUtils, { createChatModel: async () => model });
    return aiUtils;
}

describe("B-133 create_image host binding", () => {
    it("exposes only semantic arguments under a fixed image permission", () => {
        const tool = createCreateImageTool({
            conversationId: "conversation-1",
            stableMessageId: "message-1",
            operationId: "operation-1",
            submit: async () => ({ taskId: "task-1" }),
        });
        const registry = new CapabilityRegistry();
        const capability = createChatToolCapability(tool, { providerId: "chat-image-generation" });
        expect(registry.register(capability)).toBe(true);
        expect(registry.listDefinitions().map(definition => definition.name)).toContain("create_image");
        expect(registry.exportProviderSchemas()[0].function.parameters.properties).toEqual(tool.inputSchema.properties);
        expect(tool.inputSchema.required).toEqual(["prompt", "operation"]);
        expect(tool.inputSchema.properties.count).toMatchObject({ minimum: 1, maximum: 10 });
        expect(tool.inputSchema.properties.totalCount).toMatchObject({ type: "integer", minimum: 1, maximum: 10 });
        for (const secretOrHostKey of ["conversationId", "stableMessageId", "operationId", "endpoint", "credential", "path", "body", "lineage", "permission", "runId", "sourceText", "confirmed", "countExplicitlyAuthorized"]) {
            expect(tool.inputSchema.properties).not.toHaveProperty(secretOrHostKey);
        }
        expect(new PolicyEngine().canExport({ ...capability, name: "query_notes" })).toMatchObject({ allowed: false });
    });

    it.each(['notes', 'combined', 'web'] as const)("binds a natural-language note only within the %s source scope", async scope => {
        const file = Object.assign(new TFile(), { path: "notes/travel-essay.md", name: "travel-essay.md", basename: "travel-essay",
            extension: "md", stat: { mtime: 1, ctime: 1, size: 29 } });
        const reads: Array<{ path: string }> = [];
        const host = createNaturalImageSourceHost(file, reads);
        const sourceOwner = new ChatPluginIntegration({
            app: host.app,
            source: { isDataBoundaryAllowedFile: () => true },
            isChatRuntimeCurrent: () => true,
        } as unknown as ChatPluginIntegrationDependencies);
        const submit = jest.fn(async (
            _input: unknown, _isSourceCurrent?: () => boolean, requestLineage?: { dependencies: unknown[] },
            imageSourceCurrent?: () => boolean,
        ) => {
            expect(requestLineage?.dependencies).toEqual(expect.arrayContaining([
                expect.objectContaining({ kind: "user-text", messageId: "b161-t04-user" }),
                expect.objectContaining({ kind: "vault", path: file.path, via: "note" }),
            ]));
            expect(imageSourceCurrent?.()).toBe(true);
            return { taskId: "task-natural-note-source" };
        });
        const providerInputs: string[] = [];
        let providerTurn = 0;
        const boundModel = RunnableLambda.from(async function* (input: unknown) {
            providerInputs.push(String(input));
            const call = providerTurn++ === 0;
            if (call) {
                yield new AIMessageChunk({ content: "", tool_call_chunks: [{
                    id: "create-image-from-located-note", index: 0, name: "create_image",
                    args: JSON.stringify({
                        prompt: "A warm cover for the travel essay", operation: "generate",
                        sourceNotePath: file.path,
                    }),
                }] });
            } else {
                yield new AIMessageChunk({ content: "The image request was accepted." });
            }
            yield new AIMessageChunk({ content: "", response_metadata: { finish_reason: call ? "tool_calls" : "stop" } });
        });
        const model = { bindTools: jest.fn(() => boundModel) };
        const aiUtils = runtimeAiUtils(host, model);
        const runtime = new PaAgentRuntime(
            host,
            aiUtils,
            { skillContextProvider: null },
        );
        const rawUserText = "@CreateImage 根据我刚才提到的旅行笔记生成一张封面";
        try {
            await runtime.streamTurn({
                prompt: rawUserText,
                userText: rawUserText,
                memoryMode: "skip-memory",
                conversationId: "b161-t04-conversation",
                commandInvocation: {
                    definition: paAgentCreateImageCommandDefinition,
                    conversationId: "b161-t04-conversation",
                    stableMessageId: "b161-t04-user",
                    activation: { kind: "typed-token", token: "@CreateImage" },
                },
                inputLineage: completeInputLineage([{ kind: "user-text", messageId: "b161-t04-user" }]),
                runSourceSelection: { schemaVersion: 1, scope, selectionId: "b161-t04-notes",
                    userMessageId: "b161-t04-user" },
                createImage: { conversationId: "b161-t04-conversation", stableMessageId: "b161-t04-user",
                    operationId: "b161-t04-operation", submit,
                    resolveImageNoteSource: (input, guard, signal) => sourceOwner.resolveImageNoteSource(input.sourceNotePath!, guard, signal) },
                onLifecycleEvent: () => undefined,
            });
        } finally {
            runtime.dispose();
        }

        expect(rawUserText).not.toContain(file.path);
        expect(providerInputs).toHaveLength(2);
        expect(submit).toHaveBeenCalledTimes(scope === 'web' ? 0 : 1);
        expect(reads).toEqual(scope === 'web' ? [] : [file]);
        if (scope !== 'web') {
            expect(submit.mock.calls[0][0]).toMatchObject({ sourceNotePath: file.path });
            expect(submit.mock.calls[0][0]).not.toHaveProperty("sourceText");
        }
        expect(providerInputs[0]).toContain("sourceNotePath");
    });

    it("submits once for repeated model calls with the same host request identity", async () => {
        const submit = jest.fn(async (_input: CreateImageToolInput) => ({ taskId: "task-1" }));
        const tool = createCreateImageTool({
            conversationId: "conversation-1",
            stableMessageId: "message-1",
            operationId: "operation-1",
            submit,
        });
        expect(submit).not.toHaveBeenCalled();
        const first = await tool.execute(tool.validateInput(request), {} as ChatToolContext);
        const second = await tool.execute(tool.validateInput({ ...request, prompt: "Try a different scene",
            sourceNotePath: 'notes/a-different-source.md' }), {} as ChatToolContext);
        expect(submit).toHaveBeenCalledTimes(1);
        expect((submit.mock.calls[0] as unknown[])[0]).toEqual(request);
        expect(first.content).toEqual({ status: "accepted", taskId: "task-1" });
        expect(second.content).toEqual({
            status: "already_accepted", taskId: "task-1",
            message: "This user request already has an image task. Changes require a new user request.",
        });
        expect(second.inputSummary).toBe("generate; count:1");
        expect(JSON.stringify(first)).not.toContain(request.prompt);
    });

    it("passes a source-only receipt to queued image submission", async () => {
        let sourceCurrent = true;
        let receipt: (() => boolean) | undefined;
        const submit = jest.fn(async (_input: CreateImageToolInput, isSourceCurrent?: () => boolean) => {
            receipt = isSourceCurrent;
            return { taskId: "task-scoped" };
        });
        const tool = createCreateImageTool({ conversationId: "conversation-1", stableMessageId: "message-1",
            operationId: "operation-1", submit });
        const context = { host: {} as ChatToolContext['host'], taskSourceReadGuard: {
            isCurrent: () => true,
            isPathAllowed: () => true,
            captureSourceValidity: () => () => sourceCurrent,
        } } as ChatToolContext;

        const result = await tool.execute(tool.validateInput(request), context);
        expect(result.ok).toBe(true);
        expect((submit.mock.calls[0] as unknown[])[0]).toEqual(request);
        expect((submit.mock.calls[0] as unknown[])[1]).toEqual(expect.any(Function));
        expect(receipt?.()).toBe(true);
        sourceCurrent = false;
        expect(receipt?.()).toBe(false);
    });

    it("keeps separate explicit subrequests distinct while deduplicating each slot", async () => {
        const submit = jest.fn(async (input: CreateImageToolInput) => ({ taskId: `task-${input.subrequestIndex ?? 1}` }));
        const tool = createCreateImageTool({ conversationId: "conversation-1", stableMessageId: "message-1",
            operationId: "operation-1", submit });
        const first = await tool.execute(tool.validateInput({ ...request, subrequestIndex: 1 }), {} as ChatToolContext);
        const second = await tool.execute(tool.validateInput({ ...request, prompt: "A blue bird", subrequestIndex: 2 }), {} as ChatToolContext);
        const repeated = await tool.execute(tool.validateInput({ ...request, prompt: "Changed", subrequestIndex: 2 }), {} as ChatToolContext);
        expect(first.content).toMatchObject({ status: "accepted", taskId: "task-1" });
        expect(second.content).toMatchObject({ status: "accepted", taskId: "task-2" });
        expect(repeated.content).toMatchObject({ status: "already_accepted", taskId: "task-2" });
        expect(submit).toHaveBeenCalledTimes(2);
    });

    it("rejects model-supplied authority and malformed refs before dispatch", () => {
        const submit = jest.fn(async () => ({ taskId: "task-1" }));
        const tool = createCreateImageTool({
            conversationId: "conversation-1", stableMessageId: "message-1", operationId: "operation-1", submit,
        });
        expect(() => tool.validateInput({ ...request, operationId: "second-paid-request" })).toThrow();
        expect(() => tool.validateInput({ ...request, referenceImageRefs: ["https://example.com/private.png"] })).toThrow();
        expect(() => tool.validateInput({ ...request, count: 0 })).toThrow();
        expect(() => tool.validateInput({ ...request, count: 11 })).toThrow();
        expect(() => tool.validateInput({ ...request, operation: undefined })).toThrow();
        expect(() => tool.validateInput({ ...request, confirmed: true })).toThrow();
        expect(() => tool.validateInput({ ...request, totalCount: 0 })).toThrow();
        expect(() => tool.validateInput({ ...request, totalCount: 11 })).toThrow();
        expect(() => tool.validateInput({ ...request, totalCount: 1.5 })).toThrow();
        expect(tool.validateInput({ ...request, totalCount: 2 })).toEqual({ ...request, totalCount: 2 });
        expect(tool.validateInput({ ...request, count: 10, totalCount: 10 })).toMatchObject({ count: 10, totalCount: 10 });
        expect(() => tool.validateInput({ ...request, prompt: " " })).toThrow();
        expect(submit).not.toHaveBeenCalled();
    });

    it("retains the actual second slot identity when unknown submission is replayed with changed text", async () => {
        const context = { host: {} as ChatToolContext['host'] };
        const submit = jest.fn(async () => { throw new Error('acknowledgement lost'); });
        const tool = createCreateImageTool({ conversationId: 'conversation-1', stableMessageId: 'message-1',
            operationId: 'host-plan', submit });
        const input = { ...request, subrequestIndex: 2, totalCount: 2 };
        const first = await tool.execute(input, context);
        const replay = await tool.execute({ ...input, prompt: 'Changed description' }, context);
        expect(first.resultFact).toEqual({ kind: 'unknown', operationId: 'host-plan-sub2' });
        expect(replay.resultFact).toEqual(first.resultFact);
        expect(submit).toHaveBeenCalledTimes(1);
    });

    it("does not retry a submission whose acceptance is uncertain", async () => {
        const submit = jest.fn(async (_input: CreateImageToolInput): Promise<{ taskId: string }> => {
            throw new Error("provider response lost after POST");
        });
        const tool = createCreateImageTool({
            conversationId: "conversation-1", stableMessageId: "message-1", operationId: "operation-1", submit,
        });
        const first = await tool.execute(tool.validateInput(request), {} as ChatToolContext);
        const second = await tool.execute(tool.validateInput({ ...request, prompt: "A changed description",
            sourceNotePath: 'notes/a-different-source.md' }), {} as ChatToolContext);
        expect(submit).toHaveBeenCalledTimes(1);
        expect(first.ok).toBe(false);
        expect(second.ok).toBe(false);
        for (const result of [first, second]) {
            expect(result).toMatchObject({ error: IMAGE_ACCEPTANCE_UNKNOWN_MESSAGE,
                executionState: "acceptance_unknown",
                recovery: { code: "image_acceptance_unknown", allowedActions: ["query_operation", "needs_user"] } });
            expect(result.error).not.toMatch(/card|no image task was accepted/i);
        }
    });

    it("explains an unavailable image connection without implying an uncertain paid submission", async () => {
        const tool = createCreateImageTool({ conversationId: "conversation-1", stableMessageId: "message-1",
            operationId: "operation-1", submit: async () => { throw new ImagePreacceptError("connection_unavailable", "needs_user"); } });
        const result = await tool.execute(tool.validateInput(request), {} as ChatToolContext);
        expect(result.error).toMatch(/available image service/);
        expect(result.error).not.toMatch(/Check its card/);
        expect(result).toMatchObject({ executionState: "not_started",
            recovery: { code: "image_connection_unavailable", allowedActions: ["needs_user"] } });
    });

    it("explains unusable description preparation without implying Wan acceptance", async () => {
        const tool = createCreateImageTool({ conversationId: "conversation-1", stableMessageId: "message-1",
            operationId: "operation-1", submit: async () => {
                throw new ImagePreacceptError("preparation_failed", "needs_user");
            } });
        const result = await tool.execute(tool.validateInput(request), {} as ChatToolContext);
        expect(result.error).toMatch(/No image task was accepted/);
        expect(result.error).toMatch(/Description model costs may already have been used/);
        expect(result.error).not.toMatch(/Check its card|unknown/i);
        expect(result).toMatchObject({ executionState: "not_started",
            recovery: { code: "image_preparation_failed", allowedActions: ["needs_user"] } });
    });

    it("asks the user to choose a supported count instead of silently making fewer images", async () => {
        const tool = createCreateImageTool({ conversationId: "conversation-1", stableMessageId: "message-1",
            operationId: "operation-1", submit: async () => { throw new ImagePreacceptError("count_exceeds_provider_limit"); } });
        const result = await tool.execute(tool.validateInput(request), {} as ChatToolContext);
        expect(result.error).toMatch(/selected image service limit/);
        expect(result.error).toMatch(/do not split/);
        expect(result.executionState).toBe("not_started");
    });

    it("releases only the correctable slot and preserves an already accepted sibling", async () => {
        let rejectedFirstSlot = false;
        const submit = jest.fn(async (value: CreateImageToolInput) => {
            const index = value.subrequestIndex ?? 1;
            if (index === 1 && !rejectedFirstSlot) {
                rejectedFirstSlot = true;
                throw new ImagePreacceptError("invalid_inputs");
            }
            return { taskId: `task-${index}` };
        });
        const tool = createCreateImageTool({ conversationId: "conversation-1", stableMessageId: "message-1",
            operationId: "operation-1", submit });
        const first = await tool.execute(tool.validateInput({ ...request, totalCount: 2, subrequestIndex: 1 }), {} as ChatToolContext);
        const sibling = await tool.execute(tool.validateInput({ ...request, totalCount: 2, subrequestIndex: 2 }), {} as ChatToolContext);
        const corrected = await tool.execute(tool.validateInput({ ...request, prompt: "Corrected image", totalCount: 2,
            subrequestIndex: 1 }), {} as ChatToolContext);
        const repeatedSibling = await tool.execute(tool.validateInput({ ...request, prompt: "Do not replay this image",
            totalCount: 2, subrequestIndex: 2 }), {} as ChatToolContext);
        expect(first).toMatchObject({ ok: false, executionState: "not_started",
            recovery: { code: "image_invalid_inputs", allowedActions: ["correct_input"] } });
        expect(sibling.content).toMatchObject({ status: "accepted", taskId: "task-2" });
        expect(corrected.content).toMatchObject({ status: "accepted", taskId: "task-1" });
        expect(repeatedSibling.content).toMatchObject({ status: "already_accepted", taskId: "task-2" });
        expect(submit).toHaveBeenCalledTimes(3);
        expect(submit.mock.calls[2][0]).toMatchObject({ prompt: "Corrected image", subrequestIndex: 1 });
    });

    it.each(["needs_user", "stale"] as const)("retains a typed %s refusal after changed arguments", async action => {
        const submit = jest.fn(async () => { throw new ImagePreacceptError("source_changed", action); });
        const tool = createCreateImageTool({ conversationId: "conversation-1", stableMessageId: "message-1",
            operationId: "operation-1", submit });
        const first = await tool.execute(tool.validateInput(request), {} as ChatToolContext);
        const changed = await tool.execute(tool.validateInput({ ...request, prompt: "A replacement image" }), {} as ChatToolContext);
        expect(submit).toHaveBeenCalledTimes(1);
        for (const result of [first, changed]) {
            expect(result).toMatchObject({ ok: false, executionState: "not_started",
                recovery: { code: "image_source_changed", allowedActions: action === "stale" ? ["none"] : ["needs_user"] } });
        }
    });
});
