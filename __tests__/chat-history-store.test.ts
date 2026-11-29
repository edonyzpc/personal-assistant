import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import type { Vault } from "obsidian";
import type { ImageAsset } from "../src/chat/image-types";
import { hashWritingText, type WritingVersion } from "../src/chat/writing-types";
import type { SaveReceipt } from "../src/chat/save-receipt-types";
import { WritingVersionService } from "../src/chat/writing-versions";
import { decodeNativeWritingOutput } from "../src/ai-services/writing-output";
import type { GenerationInputSnapshotV1, GenerationInputSnapshotV2 } from "../src/ai-services/generation-input-snapshot";
import writingProtocolTrace from "./fixtures/b135-writing-protocol-trace.json";
jest.mock('../src/platform-dom', () => ({ ...jest.requireActual('../src/platform-dom'), getPlatformCrypto: () => jest.requireActual('node:crypto').webcrypto }));
import { createContextPagerStateFromChatContextUsed } from "../src/pa/context-pager";
import { ChatHistoryManager } from '../src/chat/chat-history-manager';
import { completeInputLineage } from '../src/ai-services/input-lineage';
import type { PageletChatAttachment } from '../src/ai-services/pagelet-handoff';
import { refreshWritingSaveStates, type PaAgentActionState } from '../src/ai-services/pa-agent-result-facts';
import { stableHash } from '../src/pa/helpers';
import type { CanvasArtifactRecord } from '../src/chat/canvas/types';

const generationInput = (): GenerationInputSnapshotV1 => ({
    schemaVersion: 1, inputPurpose: 'writing', task: { state: 'none', sources: [] },
    personal: { state: 'none' }, insights: { state: 'none' }, style: { state: 'none' }, images: [],
    parent: { state: 'none' }, pagelet: { state: 'none' },
});

class FakeIDBKeyRange {
    constructor(
        public readonly lower: unknown,
        public readonly upper: unknown,
        public readonly lowerOpen: boolean,
        public readonly upperOpen: boolean,
    ) {}

    static bound(lower: unknown, upper: unknown, lowerOpen = false, upperOpen = false): FakeIDBKeyRange {
        return new FakeIDBKeyRange(lower, upper, lowerOpen, upperOpen);
    }

    static only(value: unknown): FakeIDBKeyRange {
        return new FakeIDBKeyRange(value, value, false, false);
    }

    static lowerBound(value: unknown, open = false): FakeIDBKeyRange {
        return new FakeIDBKeyRange(value, undefined, open, false);
    }

    static upperBound(value: unknown, open = false): FakeIDBKeyRange {
        return new FakeIDBKeyRange(undefined, value, false, open);
    }
}

const originalIDBKeyRange = (globalThis as { IDBKeyRange?: unknown }).IDBKeyRange;

beforeAll(() => {
    if (typeof (globalThis as { IDBKeyRange?: unknown }).IDBKeyRange === "undefined") {
        Object.defineProperty(globalThis, "IDBKeyRange", {
            configurable: true,
            value: FakeIDBKeyRange,
        });
    }
});

afterAll(() => {
    if (originalIDBKeyRange === undefined) {
        Reflect.deleteProperty(globalThis, "IDBKeyRange");
    } else {
        Object.defineProperty(globalThis, "IDBKeyRange", {
            configurable: true,
            value: originalIDBKeyRange,
        });
    }
});
import {
    CHAT_HISTORY_IDB_VERSION,
    CHAT_HISTORY_SCHEMA_VERSION,
    IndexedDbChatHistoryStore,
    MemoryChatHistoryStore,
    UnavailableChatHistoryStore,
    buildTurnRecordKey,
    createChatHistoryStore,
    getChatHistoryDbName,
    type PersistedConversation,
    type PersistedTurn,
} from "../src/chat/chat-history-store";

describe("B-145 Chat deletion outbox", () => {
    it("commits the stable run identity with the deleted turn, and retains intent until acknowledged", async () => {
        const factory = new FakeIndexedDbFactory();
        const store = new IndexedDbChatHistoryStore("debug-outbox", factory as unknown as IDBFactory);
        await store.initialize();
        await store.appendTurn(makeTurn({ assistant: {
            role: "assistant", content: "private result",
            agentExecution: { runId: "run-original", state: "completed" },
        }, executionSummary: {
            version: 1,
            runtimeRunId: "run-original",
            elapsedMs: 1250,
            steps: [{ key: "step-1", order: 0, kind: "tool", status: "succeeded",
                runId: "run-original", turnId: "turn-1", toolCallId: "call-1",
                toolName: "read_note", outcome: "success" }],
            debug: { captureId: "capture-original", nodes: [{ captureId: "capture-original",
                nodeId: "turn-1:tool:call-1", turnId: "turn-1", toolCallId: "call-1", kind: "tool" }] },
        } }));
        const phases: string[] = [];
        const detach = store.onDebugDeletion((event) => phases.push(event.phase));
        await store.deleteTurn("conv-1", 0);
        const [intent] = await store.listDebugDeletions();
        expect(intent).toMatchObject({
            conversationId: "conv-1",
            runtimeRunIds: ["run-original"],
            captureIds: ["capture-original"],
            deleteConversation: false,
        });
        expect(JSON.stringify(intent)).not.toContain("private result");
        expect(phases).toEqual(["start", "committed"]);
        expect(factory.db.transactionCalls.some((stores) => stores.includes("turns") && stores.includes("debugDeletionOutbox"))).toBe(true);
        await store.appendTurn(makeTurn({ assistant: { role: "assistant", content: "new result",
            agentExecution: { runId: "run-new", state: "completed" } } }));
        expect((await store.listDebugDeletions())[0].runtimeRunIds).toEqual(["run-original"]);
        await store.acknowledgeDebugDeletion(intent.id);
        expect(await store.listDebugDeletions()).toEqual([]);
        detach();
    });

    it("does not present a Chat pending placeholder as a real Debug run identity", async () => {
        const factory = new FakeIndexedDbFactory();
        const store = new IndexedDbChatHistoryStore("debug-outbox-placeholder", factory as unknown as IDBFactory);
        await store.initialize();
        await store.appendTurn(makeTurn({ assistant: {
            role: "assistant", content: "ordinary result",
            agentExecution: { runId: "chat-pending-placeholder", state: "completed" },
        } }));

        await store.deleteTurn("conv-1", 0);
        const [intent] = await store.listDebugDeletions();

        expect(intent?.runtimeRunIds).toBeUndefined();
    });
});

function makeConversation(overrides: Partial<PersistedConversation> = {}): PersistedConversation {
    return {
        id: "conv-1",
        title: "First chat",
        createdAt: "2026-05-29T10:00:00.000Z",
        updatedAt: "2026-05-29T10:00:00.000Z",
        turnCount: 0,
        preview: "Hello",
        ...overrides,
    };
}

function makeTurn(overrides: Partial<PersistedTurn> = {}): PersistedTurn {
    return {
        conversationId: "conv-1",
        turnIndex: 0,
        user: { role: "user", content: "Hello" },
        assistant: { role: "assistant", content: "Hi there" },
        ...overrides,
    };
}

function createVault(basePath: string, configDir = ".obsidian"): Vault {
    return {
        configDir,
        adapter: { getBasePath: () => basePath },
    } as unknown as Vault;
}

describe("MemoryChatHistoryStore", () => {
    it('retains an accepted Pagelet with its owning turn across IndexedDB reopen and deletion', async () => {
        const factory = new FakeIndexedDbFactory();
        const store = new IndexedDbChatHistoryStore('pagelet-history', factory as unknown as IDBFactory);
        await store.initialize();
        const lineage = completeInputLineage([{ kind: 'vault', path: 'anchor.md', via: 'pagelet' }]);
        const anchor = { path: 'anchor.md', mtime: 1, size: 10, contentHash: 'anchor-hash' };
        const attachment: PageletChatAttachment = {
            schemaVersion: 1, conversationId: 'conv-1', userMessageId: 'pagelet-user', originRunId: 'pagelet-run',
            inputLineage: lineage,
            handoff: { version: 1, id: 'pagelet-1', body: 'First point.\n\nThe second point survives reopening.',
                bodyHash: 'a'.repeat(64), anchor, sources: [], sourceRefs: [], webUrls: [], whyNow: [],
                preparedAt: 1, pipelineVersion: 'v1', triggerReason: 'explicit',
                inputEvidence: { lineage, sourceRecords: [], sourceSnapshots: [anchor], vaultObservations: [] } },
        };
        const manager = new ChatHistoryManager({ store });
        const turn = manager.serializeTurn({ kind: 'history',
            user: { role: 'user', content: 'Discuss this.', pageletAttachment: attachment,
                hostProvenance: { version: 1, kind: 'ordinary_user_statement', messageId: attachment.userMessageId } },
            assistant: { role: 'assistant', content: 'Only the first point was discussed.',
                canonicalTurn: { schemaVersion: 1, runId: attachment.originRunId, turnId: 'pagelet-turn',
                    status: 'completed', messages: [] } },
        }, 'conv-1', 0);
        await store.appendTurn(turn);
        await store.appendTurn(makeTurn({ turnIndex: 1, user: { role: 'user', content: 'Legacy chat.' } }));
        await store.appendTurn(makeTurn({ turnIndex: 2,
            user: { role: 'user', content: 'Keep this message.', pageletAttachment: { schemaVersion: 99 } as unknown as PageletChatAttachment } }));
        await store.dispose();
        const reopened = new IndexedDbChatHistoryStore('pagelet-history', factory as unknown as IDBFactory);
        await reopened.initialize();
        try {
            const turns = await reopened.getTurns('conv-1');
            const restored = new ChatHistoryManager({ store: reopened }).deserializeTurn(turns[0]);
            expect(restored.userMessage.pageletAttachment).toEqual(attachment);
            expect(restored.userMessage.pageletAttachment).not.toBe(attachment);
            expect(restored.assistantMessage.actionStateBinding?.runId).toBe(attachment.originRunId);
            expect(turns[1].user.pageletAttachment).toBeUndefined();
            expect(turns[2].user).toMatchObject({ content: 'Keep this message.' });
            expect(turns[2].user.pageletAttachment).toBeUndefined();
            await reopened.deleteTurn('conv-1', 0);
            expect((await reopened.getTurns('conv-1')).every(value => !value.user.pageletAttachment)).toBe(true);
        } finally { await reopened.dispose(); }
    });

    it("whitelists and independently clones reduction receipts at storage boundaries", async () => {
        const store = new MemoryChatHistoryStore();
        await store.initialize();
        const trace = createContextPagerStateFromChatContextUsed("receipt", []).persistedTrace;
        trace.reduction = {
            historyCompressed: true,
            toolContextReduced: false,
            budgetLimited: false,
            text: "private source content",
        } as NonNullable<typeof trace.reduction>;
        await store.appendTurn(makeTurn({
            memoryMetadata: { hasMemoryContent: false, allowedMemorySourcePaths: [], contextTrace: trace },
        }));
        trace.reduction.historyCompressed = false;
        const saved = (await store.getTurns("conv-1"))[0];
        expect(saved.memoryMetadata?.contextTrace?.reduction).toEqual({
            historyCompressed: true, toolContextReduced: false, budgetLimited: false,
        });
        expect(JSON.stringify(saved)).not.toContain("private source content");
        saved.memoryMetadata!.contextTrace!.reduction!.budgetLimited = true;
        expect((await store.getTurns("conv-1"))[0].memoryMetadata?.contextTrace?.reduction?.budgetLimited).toBe(false);
    });

    it("supports conversation CRUD and active-conversation tracking", async () => {
        const store = new MemoryChatHistoryStore();
        await store.initialize();

        const a = makeConversation({ id: "a", updatedAt: "2026-05-29T10:00:00.000Z" });
        const b = makeConversation({ id: "b", updatedAt: "2026-05-29T11:00:00.000Z", title: "Second" });
        await store.upsertConversation(a);
        await store.upsertConversation(b);
        await expect(store.listConversations()).resolves.toHaveLength(2);

        await expect(store.getConversation("a")).resolves.toMatchObject({ id: "a", title: "First chat" });
        await store.upsertConversation({ ...a, title: "Renamed" });
        await expect(store.getConversation("a")).resolves.toMatchObject({ title: "Renamed" });

        await store.setActiveConversationId("a");
        await expect(store.getActiveConversationId()).resolves.toBe("a");
        await store.deleteConversation("a");
        await expect(store.getConversation("a")).resolves.toBeNull();
        await expect(store.getActiveConversationId()).resolves.toBeNull();
    });

    it("preserves turn order and supports per-turn deletion", async () => {
        const store = new MemoryChatHistoryStore();
        await store.initialize();
        await store.upsertConversation(makeConversation({ id: "conv" }));

        for (const turnIndex of [2, 0, 1]) {
            await store.appendTurn(makeTurn({ conversationId: "conv", turnIndex, user: { role: "user", content: `q${turnIndex}` } }));
        }
        const turns = await store.getTurns("conv");
        expect(turns.map((t) => t.turnIndex)).toEqual([0, 1, 2]);

        await store.deleteTurn("conv", 1);
        const afterDelete = await store.getTurns("conv");
        expect(afterDelete.map((t) => t.turnIndex)).toEqual([0, 2]);
    });

    it("prunes oldest conversations by updatedAt", async () => {
        const store = new MemoryChatHistoryStore();
        await store.initialize();
        for (let i = 0; i < 5; i++) {
            const id = `c-${i}`;
            await store.upsertConversation(makeConversation({
                id,
                updatedAt: `2026-05-29T${String(10 + i).padStart(2, "0")}:00:00.000Z`,
            }));
            await store.appendTurn(makeTurn({ conversationId: id, turnIndex: 0 }));
        }
        const removed = await store.pruneOldConversations(3);
        expect(removed.sort()).toEqual(["c-0", "c-1"]);
        const remaining = await store.listConversations();
        expect(remaining.map((c) => c.id).sort()).toEqual(["c-2", "c-3", "c-4"]);
        for (const removedId of removed) {
            await expect(store.getTurns(removedId)).resolves.toHaveLength(0);
        }
    });

    it("cascade deletes turns when deleteTurnsForConversation is called", async () => {
        const store = new MemoryChatHistoryStore();
        await store.initialize();
        await store.upsertConversation(makeConversation({ id: "a" }));
        await store.upsertConversation(makeConversation({ id: "b" }));
        await store.appendTurn(makeTurn({ conversationId: "a", turnIndex: 0 }));
        await store.appendTurn(makeTurn({ conversationId: "a", turnIndex: 1 }));
        await store.appendTurn(makeTurn({ conversationId: "b", turnIndex: 0 }));

        await store.deleteTurnsForConversation("a");
        await expect(store.getTurns("a")).resolves.toHaveLength(0);
        await expect(store.getTurns("b")).resolves.toHaveLength(1);
    });

    it("persists the schema version independently of records", async () => {
        const store = new MemoryChatHistoryStore();
        await expect(store.getSchemaVersion()).resolves.toBeNull();
        await store.setSchemaVersion(CHAT_HISTORY_SCHEMA_VERSION);
        await expect(store.getSchemaVersion()).resolves.toBe(CHAT_HISTORY_SCHEMA_VERSION);
    });

    it("returns deep copies so mutating the caller's object does not affect the store", async () => {
        const store = new MemoryChatHistoryStore();
        const conversation = makeConversation();
        await store.upsertConversation(conversation);
        conversation.title = "Mutated";
        const stored = await store.getConversation(conversation.id);
        expect(stored?.title).toBe("First chat");
    });

    it("redacts governed Context Used source paths on write and legacy readback", async () => {
        const store = new MemoryChatHistoryStore();
        const governedContext = {
            category: "memory" as const,
            label: "Saved understanding",
            memoryClaimId: "claim-exact",
            sources: [{ path: "private/governed-source.md" }],
            statusOnly: true,
        };
        await store.appendTurn(makeTurn({
            contextUsed: [governedContext],
            memoryMetadata: {
                hasMemoryContent: true,
                allowedMemorySourcePaths: [],
                contextUsed: [governedContext],
            },
        }));

        const [stored] = await store.getTurns("conv-1");
        expect(stored.contextUsed?.[0]?.sources).toBeUndefined();
        expect(stored.memoryMetadata?.contextUsed?.[0]?.sources).toBeUndefined();
        expect(JSON.stringify(stored)).not.toContain("private/governed-source.md");
    });
});

describe("UnavailableChatHistoryStore", () => {
    it("rejects every read/write with a stable error", async () => {
        const store = new UnavailableChatHistoryStore();
        await expect(store.initialize()).rejects.toThrow("local app storage is not available");
        await expect(store.listConversations()).rejects.toThrow("local app storage is not available");
        await expect(store.appendTurn(makeTurn())).rejects.toThrow();
        await expect(store.updateCanvasArtifacts({ conversationId: 'conv-1', turnIndex: 0,
            messageSourceHash: stableHash('answer') }, () => [])).rejects.toThrow('local app storage is not available');
        await expect(store.getSchemaVersion()).rejects.toThrow();
        await expect(store.dispose()).resolves.toBeUndefined();
    });
});

describe("buildTurnRecordKey", () => {
    it("zero-pads turnIndex so lexicographic order matches numeric order", () => {
        expect(buildTurnRecordKey("conv", 0)).toBe("conv 0000000000");
        expect(buildTurnRecordKey("conv", 9)).toBe("conv 0000000009");
        expect(buildTurnRecordKey("conv", 10)).toBe("conv 0000000010");
        const ordered = [12, 1, 100, 0]
            .map((n) => buildTurnRecordKey("conv", n))
            .sort();
        expect(ordered).toEqual([
            "conv 0000000000",
            "conv 0000000001",
            "conv 0000000012",
            "conv 0000000100",
        ]);
    });
});

describe("getChatHistoryDbName", () => {
    it("scopes the IndexedDB name by plugin id, vault id, config dir, and base path", () => {
        const base = getChatHistoryDbName(createVault("/vaults/work"), "vault-id", "personal-assistant");
        expect(base).toBe("personal-assistant-chat-history-v1-j3req1");
        expect(getChatHistoryDbName(createVault("/vaults/work"), "other-vault", "personal-assistant")).not.toBe(base);
        expect(getChatHistoryDbName(createVault("/vaults/work", ".config"), "vault-id", "personal-assistant")).not.toBe(base);
        expect(getChatHistoryDbName(createVault("/vaults/other"), "vault-id", "personal-assistant")).not.toBe(base);
        expect(getChatHistoryDbName(createVault("/vaults/work"), "vault-id", "other-plugin")).not.toBe(base);
    });

    it("preserves trim-only configDir semantics for existing IndexedDB scopes", () => {
        const normalized = getChatHistoryDbName(createVault("/vaults/work", ".obsidian"), "vault-id", "personal-assistant");

        expect(getChatHistoryDbName(createVault("/vaults/work", " .obsidian "), "vault-id", "personal-assistant")).toBe(normalized);
        expect(getChatHistoryDbName(createVault("/vaults/work", ".obsidian/"), "vault-id", "personal-assistant")).not.toBe(normalized);
        expect(getChatHistoryDbName(createVault("/vaults/work", ".\\.obsidian"), "vault-id", "personal-assistant")).not.toBe(normalized);
    });
});

describe("createChatHistoryStore", () => {
    it("returns UnavailableChatHistoryStore when indexedDB is missing", async () => {
        const originalIndexedDb = (globalThis as { indexedDB?: IDBFactory }).indexedDB;
        Object.defineProperty(globalThis, "indexedDB", {
            configurable: true,
            value: undefined,
        });
        try {
            const store = createChatHistoryStore(createVault("/vaults/work"), "vault-id", "personal-assistant");
            await expect(store.initialize()).rejects.toThrow("local app storage is not available");
        } finally {
            Object.defineProperty(globalThis, "indexedDB", {
                configurable: true,
                value: originalIndexedDb,
            });
        }
    });
});

describe('B157 atomic historical state updates', () => {
    it.each(['memory', 'indexeddb'] as const)('preserves the created-note substep of a partial Writing save across %s reopen', async backend => {
        const factory = new FakeIndexedDbFactory();
        const store = backend === 'memory' ? new MemoryChatHistoryStore()
            : new IndexedDbChatHistoryStore('b157-writing-substep', factory as unknown as IDBFactory);
        await store.initialize();
        const ready: PaAgentActionState = { schemaVersion: 1, owner: 'writing', operationId: 'writing-version', phase: 'ready', revision: 0,
            origin: { runId: 'run-1', turnId: 'turn-1', assistantId: 'writing-result', resultId: 'writing-result' },
            receipt: { kind: 'writing-version', versionId: 'writing-version' },
            inputLineage: completeInputLineage([{ kind: 'user-text', messageId: 'user-1' }]) };
        const partial = refreshWritingSaveStates(ready, [{ id: 'writing-save', operationId: 'writing-save',
            writingVersionId: ready.operationId, textHash: 'a'.repeat(64), targetNotePath: 'HOST_ONLY_PRIVATE_TARGET.md',
            origin: 'ai_generated', createdAt: 1, attachments: [], initialNoteHash: 'b'.repeat(64),
            noteContentHash: 'b'.repeat(64), noteState: 'created', state: 'partial' }])!;
        const manager = new ChatHistoryManager({ store });
        await store.appendTurn(manager.serializeTurn({ kind: 'history',
            user: { role: 'user', content: 'Write the synthetic Ginkgo paragraph.' },
            assistant: { role: 'assistant', content: 'The writing is ready for saving.', actionStates: [partial],
                canonicalTurn: { schemaVersion: 1, runId: 'run-1', turnId: 'turn-1', messages: [], actionStates: [partial] } },
        }, 'writing-conversation', 0));
        const reopened = backend === 'memory' ? store
            : new IndexedDbChatHistoryStore('b157-writing-substep', factory as unknown as IDBFactory);
        if (reopened !== store) { await store.dispose(); await reopened.initialize(); }
        try {
            const stored = (await reopened.getTurns('writing-conversation'))[0];
            expect(stored.assistant.actionStates).toEqual([partial]);
            expect(partial).toMatchObject({ phase: 'partial', revision: 1,
                receipt: { kind: 'writing-saves', saves: [{ saveId: 'writing-save', state: 'partial', noteState: 'created' }] } });
            expect(JSON.stringify(stored)).not.toContain('HOST_ONLY_PRIVATE_TARGET');
            expect(new ChatHistoryManager({ store: reopened }).deserializeTurn(stored).assistantMessage.actionStates).toEqual([partial]);
        } finally { await reopened.dispose(); }
    });
    it.each(['memory', 'indexeddb'] as const)('revises only the original existing turn, preserving current conversation metadata in %s', async backend => {
        const factory = new FakeIndexedDbFactory();
        const store = backend === 'memory' ? new MemoryChatHistoryStore()
            : new IndexedDbChatHistoryStore('b157-existing-revision', factory as unknown as IDBFactory);
        await store.initialize();
        const original = makeTurn({ assistant: { role: 'assistant', content: 'Original.', actionStateBinding: {
            conversationId: 'conv-1', turnIndex: 0, runId: 'original-run', turnId: 'original-turn',
        } } });
        const updated = { ...original, assistant: { ...original.assistant, content: 'Updated.' } };
        try {
            await store.upsertConversation(makeConversation({ turnCount: 4, title: 'Current title' }));
            await store.appendTurn(original);
            expect(await store.reviseTurn(updated, '2026-10-02T10:00:00.000Z'))
                .toMatchObject({ turnCount: 4, title: 'Current title', updatedAt: '2026-10-02T10:00:00.000Z' });
            expect((await store.getTurns('conv-1'))[0].assistant.content).toBe('Updated.');
            expect(await store.updateExecutionElapsedMs(updated, 1000)).toBe(false);
            expect((await store.getTurns('conv-1'))[0].executionSummary).toBeUndefined();
            if (backend === 'indexeddb') expect(factory.db.transactionCalls.some(stores =>
                stores.includes('turns') && stores.includes('conversations') && stores.includes('writingVersions'))).toBe(true);
            await store.deleteTurn('conv-1', 0);
            expect(await store.reviseTurn(updated, '2026-10-02T11:00:00.000Z')).toBeNull();
            expect(await store.updateExecutionElapsedMs(updated, 1000)).toBe(false);
            expect(await store.getTurns('conv-1')).toEqual([]);
            const replacement = { ...original, assistant: { ...original.assistant, content: 'Replacement.',
                actionStateBinding: { ...original.assistant.actionStateBinding!, runId: 'replacement-run' } } };
            await store.appendTurn(replacement);
            expect(await store.reviseTurn(updated, '2026-10-02T11:00:00.000Z')).toBeNull();
            expect(await store.updateExecutionElapsedMs(updated, 1000)).toBe(false);
            expect((await store.getTurns('conv-1'))[0].assistant.content).toBe('Replacement.');
            await store.deleteConversation('conv-1');
            expect(await store.reviseTurn(replacement, '2026-10-02T12:00:00.000Z')).toBeNull();
            expect(await store.getConversation('conv-1')).toBeNull();
        } finally { await store.dispose(); }
    });
    it.each(['memory', 'indexeddb'] as const)('does not recreate a turn deleted while a revision awaits its storage boundary in %s', async backend => {
        const store = backend === 'memory' ? new MemoryChatHistoryStore()
            : new IndexedDbChatHistoryStore('b157-delayed-revision', new FakeIndexedDbFactory() as unknown as IDBFactory);
        await store.initialize();
        const manager = new ChatHistoryManager({ store });
        await manager.initialize();
        const conversation = await manager.startConversation('Original request', undefined, 'conv-1');
        const entry = { kind: 'history' as const, user: { role: 'user' as const, content: 'Original request' },
            assistant: { role: 'assistant' as const, content: 'Original response' } };
        await manager.recordTurn({ conversationId: conversation.id, turnIndex: 0, entry, userPrompt: entry.user.content, conversation });
        const originalRevise = store.reviseTurn.bind(store);
        let release!: () => void;
        let reached!: () => void;
        const boundary = new Promise<void>(resolve => { reached = resolve; });
        const gate = new Promise<void>(resolve => { release = resolve; });
        store.reviseTurn = async (...args) => { reached(); await gate; return originalRevise(...args); };
        try {
            const revision = manager.reviseTurn({ conversationId: conversation.id, turnIndex: 0, entry,
                userPrompt: entry.user.content, conversation });
            await boundary;
            await manager.deleteTurn(conversation.id, 0);
            release();
            expect(await revision).toBeNull();
            expect(await store.getTurns(conversation.id)).toEqual([]);
        } finally { release(); await store.dispose(); }
    });
    it.each(['memory', 'indexeddb'] as const)('binds actions only to their existing running request in %s', async backend => {
        const store = backend === 'memory' ? new MemoryChatHistoryStore()
            : new IndexedDbChatHistoryStore('running-action-binding', new FakeIndexedDbFactory() as unknown as IDBFactory);
        await store.initialize();
        const binding = { conversationId: 'conv-1', turnIndex: 0, runId: 'runtime-run', turnId: 'runtime-turn' };
        const state: PaAgentActionState = { schemaVersion: 1, owner: 'operations', operationId: 'intent',
            phase: 'pending', revision: 0, origin: { runId: binding.runId, turnId: binding.turnId,
                assistantId: 'assistant', callId: 'call', resultId: 'result' },
            inputLineage: completeInputLineage([{ kind: 'user-text', messageId: 'original-user' }]),
            receipt: { kind: 'operations-staged', intentId: 'intent' } };
        const turn = makeTurn({ assistant: { role: 'assistant', content: '', shareCardEligible: false,
            agentExecution: { runId: 'original-user', state: 'running' } } });
        try {
            await store.appendTurn(turn);
            expect(await store.updateActionStates(binding, () => [state], 'another-user')).toBeUndefined();
            expect(await store.updateActionStates(binding, () => [state])).toBeUndefined();
            expect(await store.updateActionStates(binding, () => [state], 'original-user')).toEqual([state]);
            expect((await store.getTurns('conv-1'))[0]).toEqual({ ...turn, assistant: { ...turn.assistant,
                actionStateBinding: binding, actionStates: [state] } });
            await store.appendTurn({ ...turn, assistant: { ...turn.assistant,
                content: 'Final answer', agentExecution: { runId: 'original-user', state: 'completed' } } });
            expect(await store.updateActionStates(binding, () => [state], 'original-user')).toBeUndefined();
            expect((await store.getTurns('conv-1'))[0].assistant.content).toBe('Final answer');
            await store.deleteTurn('conv-1', 0);
            expect(await store.updateActionStates(binding, () => [state], 'original-user')).toBeUndefined();
            expect(await store.getTurns('conv-1')).toEqual([]);
        } finally { await store.dispose(); }
    });
    it.each(['memory', 'indexeddb'] as const)('preserves latest state against stale finalize and refuses missing/cross-turn updates in %s', async backend => {
        const store = backend === 'memory' ? new MemoryChatHistoryStore()
            : new IndexedDbChatHistoryStore('b157-atomic', new FakeIndexedDbFactory() as unknown as IDBFactory);
        await store.initialize();
        const binding = { conversationId: 'b157-conversation', turnIndex: 0, runId: 'run-1', turnId: 'turn-1' };
        const accepted: PaAgentActionState = { schemaVersion: 1, owner: 'image', operationId: 'task-1', phase: 'accepted', revision: 0,
            origin: { runId: 'run-1', turnId: 'turn-1', assistantId: 'assistant-1', callId: 'call-1', resultId: 'result-1' },
            receipt: { kind: 'image-accepted', taskId: 'task-1' },
            inputLineage: completeInputLineage([{ kind: 'user-text', messageId: 'user-1' }]) };
        const ready: PaAgentActionState = { ...accepted, phase: 'completed', revision: 2,
            receipt: { kind: 'image-task', taskId: 'task-1', taskRevision: 3, state: 'completed' } };
        const turn = makeTurn({ conversationId: binding.conversationId, turnIndex: binding.turnIndex,
            assistant: { role: 'assistant', content: 'Accepted.', actionStateBinding: binding, actionStates: [accepted] },
            executionSummary: { version: 1, elapsedMs: 1000, steps: [],
                debug: { captureId: 'capture-action', nodes: [{ captureId: 'capture-action',
                    nodeId: 'node-action', kind: 'reasoning' }] } } });
        try {
            await store.upsertConversation(makeConversation({ id: binding.conversationId }));
            await store.appendTurn(turn);
            await expect(store.updateActionStates(binding, () => [ready])).resolves.toEqual([ready]);
            await store.appendTurn(turn);
            await store.appendTurn({ ...turn, assistant: { ...turn.assistant, actionStates: [] } });
            expect((await store.getTurns(binding.conversationId))[0].assistant.actionStates).toEqual([ready]);
            await store.reviseDebugReferencesForForget('claim-forgotten', async () => new Set([
                JSON.stringify(['capture-action', 'node-action']),
            ]));
            expect(await store.updateExecutionElapsedMs(turn, 2000)).toBe(true);
            const staleRevision = { ...turn, assistant: { ...turn.assistant, content: 'Updated writing body.' } };
            expect(await store.reviseTurn(staleRevision, '2026-10-02T12:00:00.000Z')).not.toBeNull();
            expect((await store.getTurns(binding.conversationId))[0]).toMatchObject({
                assistant: { content: 'Updated writing body.', actionStates: [ready] },
                executionSummary: { elapsedMs: 2000, debug: { captureId: 'capture-action', nodes: [] } },
            });
            expect(await store.updateExecutionElapsedMs(turn, 3000)).toBe(true);
            expect((await store.getTurns(binding.conversationId))[0]).toMatchObject({
                assistant: { content: 'Updated writing body.', actionStates: [ready] },
                executionSummary: { elapsedMs: 3000, debug: { captureId: 'capture-action', nodes: [] } },
            });
            await expect(store.updateActionStates(binding, () => [accepted])).resolves.toEqual([ready]);
            await expect(store.updateActionStates({ ...binding, runId: 'other-run' }, () => [ready])).resolves.toBeUndefined();
            await expect(store.updateActionStates(binding, () => [{ ...ready, origin: { ...ready.origin, turnId: 'other-turn' } }]))
                .rejects.toThrow('different turn');
            await expect(store.updateActionStates(binding, states => {
                states[0].operationId = 'uncommitted';
                throw new Error('State write failed');
            })).rejects.toThrow('State write failed');
            expect((await store.getTurns(binding.conversationId))[0].assistant.actionStates).toEqual([ready]);
            await store.deleteTurn(binding.conversationId, binding.turnIndex);
            await expect(store.updateActionStates(binding, () => [ready])).resolves.toBeUndefined();
            expect(await store.getTurns(binding.conversationId)).toEqual([]);
        } finally { await store.dispose(); }
    });
});

describe('B-184 Canvas artifact history updates', () => {
    const artifact = (): CanvasArtifactRecord => ({
        version: 1, id: 'canvas-1',
        block: { language: 'canvas', startLine: 0, sourceHash: stableHash('{"nodes":[]}'), occurrence: 0 },
        save: { operationId: 'save-1', phase: 'saved', path: 'A/graph.canvas', sourceHash: stableHash('{"nodes":[]}') },
    });

    it.each(['memory', 'indexeddb'] as const)('keeps Canvas save facts through old snapshots and validates the original message in %s', async backend => {
        const factory = new FakeIndexedDbFactory();
        const store = backend === 'memory' ? new MemoryChatHistoryStore()
            : new IndexedDbChatHistoryStore('b184-canvas-history', factory as unknown as IDBFactory);
        await store.initialize();
        const content = 'Canvas answer';
        const binding = {
            conversationId: 'conv-1',
            turnIndex: 0,
            assistantMessageId: 'assistant-1',
            messageSourceHash: stableHash(content),
        };
        const original = makeTurn({
            assistant: {
                role: 'assistant',
                content,
                hostProvenance: { version: 1, messageId: 'assistant-1', kind: 'ai_draft' },
                actionStateBinding: { conversationId: 'conv-1', turnIndex: 0, runId: 'run-1', turnId: 'turn-1' },
                actionStates: [{ schemaVersion: 1, owner: 'image', operationId: 'op-1', phase: 'accepted', revision: 0,
                    origin: { runId: 'run-1', turnId: 'turn-1', assistantId: 'assistant-1', callId: 'call-1', resultId: 'result-1' },
                    receipt: { kind: 'image-accepted', taskId: 'op-1' },
                    inputLineage: completeInputLineage([{ kind: 'user-text', messageId: 'user-1' }]) }],
            },
        });
        const pending = {
            version: 1 as const,
            id: 'canvas-1',
            block: { language: 'canvas', startLine: 0, sourceHash: stableHash('{"nodes":[]}'), occurrence: 0 },
            save: { operationId: 'canvas-save-1', phase: 'pending' as const, path: 'A/canvas.canvas',
                sourceHash: stableHash('{"nodes":[]}') },
        };
        try {
            await store.upsertConversation(makeConversation({ id: 'conv-1' }));
            await store.appendTurn(original);
            await expect(store.updateCanvasArtifacts(binding, () => [pending])).resolves.toEqual([pending]);

            await store.appendTurn(original);
            await store.reviseTurn({ ...original, assistant: { ...original.assistant, content: 'Late Canvas revision' } },
                '2026-10-22T10:00:00.000Z');
            const stored = (await store.getTurns('conv-1'))[0];
            expect(stored.assistant.canvasArtifacts).toEqual([pending]);
            expect(stored.assistant.actionStates).toEqual(original.assistant.actionStates);

            await expect(store.updateCanvasArtifacts({ ...binding, messageSourceHash: stableHash('wrong') },
                () => [pending])).resolves.toBeUndefined();
            await expect(store.updateCanvasArtifacts({ ...binding, assistantMessageId: 'other',
                messageSourceHash: stableHash(stored.assistant.content) },
                () => [pending])).resolves.toBeUndefined();
            await expect(store.updateCanvasArtifacts({ ...binding, assistantMessageId: undefined,
                messageSourceHash: stableHash(stored.assistant.content) },
                () => [pending])).resolves.toBeUndefined();
            expect((await store.getTurns('conv-1'))[0].assistant.canvasArtifacts).toEqual([pending]);

            const reader = backend === 'indexeddb'
                ? new IndexedDbChatHistoryStore('b184-canvas-history', factory as unknown as IDBFactory) : store;
            if (reader !== store) await reader.initialize();
            try {
                const manager = new ChatHistoryManager({ store: reader });
                const reopened = (await reader.getTurns('conv-1'))[0];
                const hydrated = manager.deserializeTurn(reopened);
                expect(hydrated.assistantMessage.canvasArtifacts).toEqual([pending]);
                hydrated.assistantMessage.canvasArtifacts![0].id = 'mutated';
                expect((await reader.getTurns('conv-1'))[0].assistant.canvasArtifacts).toEqual([pending]);
            } finally { if (reader !== store) await reader.dispose(); }

            await store.deleteTurn('conv-1', 0);
            await expect(store.updateCanvasArtifacts(binding, () => [pending])).resolves.toBeUndefined();
        } finally {
            await store.dispose();
        }
    });

    it.each(['memory', 'indexeddb'] as const)('preserves narrow Canvas updates against same-phase stale snapshots in %s', async backend => {
        const store = backend === 'memory' ? new MemoryChatHistoryStore()
            : new IndexedDbChatHistoryStore('b184-canvas-stale', new FakeIndexedDbFactory() as unknown as IDBFactory);
        await store.initialize();
        const oldRecord = artifact();
        const old = makeTurn({ assistant: { role: 'assistant', content: 'Graph',
            hostProvenance: { version: 1, messageId: 'assistant-1', kind: 'ai_draft' }, canvasArtifacts: [oldRecord] },
            executionSummary: { version: 1, elapsedMs: 10, steps: [] } });
        const binding = { conversationId: old.conversationId, turnIndex: old.turnIndex,
            assistantMessageId: 'assistant-1', messageSourceHash: stableHash(old.assistant.content) };
        const renamed: CanvasArtifactRecord = { ...oldRecord, save: { ...oldRecord.save!, path: 'B/graph.canvas' } };
        try {
            await store.upsertConversation(makeConversation());
            await store.appendTurn(old);
            const source = { kind: 'memory-reference' as const, dedupKey: 'memory:notes/a.md', path: 'notes/a.md', citationEligible: true };
            await store.appendTurn({ ...old, assistant: { ...old.assistant, sourceRecords: [source] } });
            await store.updateExecutionElapsedMs(old, 20);
            const beforePatch = (await store.getTurns(old.conversationId))[0];
            expect(beforePatch).toMatchObject({ assistant: { sourceRecords: [source] }, executionSummary: { elapsedMs: 20 } });
            await store.updateCanvasArtifacts(binding, () => [renamed]);
            expect((await store.getTurns(old.conversationId))[0]).toEqual({ ...beforePatch,
                assistant: { ...beforePatch.assistant, canvasArtifacts: [renamed] } });
            await store.updateExecutionElapsedMs(old, 30);
            expect((await store.getTurns(old.conversationId))[0]).toMatchObject({
                assistant: { canvasArtifacts: [renamed], sourceRecords: [source] }, executionSummary: { elapsedMs: 30 },
            });
            await expect(store.updateCanvasArtifacts(binding, current => {
                current[0].save!.path = 'uncommitted.canvas';
                throw new Error('Canvas update failed');
            })).rejects.toThrow('Canvas update failed');
            expect((await store.getTurns(old.conversationId))[0].assistant.canvasArtifacts).toEqual([renamed]);
            await store.appendTurn({ ...beforePatch, assistant: { ...beforePatch.assistant, canvasArtifacts: [oldRecord] } });
            expect((await store.getTurns(old.conversationId))[0].assistant.canvasArtifacts).toEqual([renamed]);
            await store.reviseTurn(old, '2026-10-22T10:00:00.000Z');
            expect((await store.getTurns(old.conversationId))[0].assistant.canvasArtifacts).toEqual([renamed]);
            // A later save attempt has the same phase as its old snapshot too.
            const pending = { ...renamed, save: { ...renamed.save!, phase: 'pending' as const, operationId: 'save-2' } };
            await store.updateCanvasArtifacts(binding, () => [pending]);
            await store.appendTurn(old);
            expect((await store.getTurns(old.conversationId))[0].assistant.canvasArtifacts).toEqual([pending]);
        } finally { await store.dispose(); }
    });

    it.each(['memory', 'indexeddb'] as const)('does not inherit Canvas state across assistant replacement in %s', async backend => {
        const store = backend === 'memory' ? new MemoryChatHistoryStore()
            : new IndexedDbChatHistoryStore('b184-canvas-replacement', new FakeIndexedDbFactory() as unknown as IDBFactory);
        await store.initialize();
        const original = makeTurn({ assistant: { role: 'assistant', content: 'Same answer',
            hostProvenance: { version: 1, messageId: 'assistant-1', kind: 'ai_draft' }, canvasArtifacts: [artifact()] } });
        try {
            for (const replacementId of ['assistant-2', undefined]) {
                await store.appendTurn(original);
                const replacement = makeTurn({ assistant: { role: 'assistant', content: original.assistant.content,
                    ...(replacementId ? { hostProvenance: { version: 1 as const, messageId: replacementId, kind: 'ai_draft' as const } } : {}) } });
                await store.appendTurn(replacement);
                expect((await store.getTurns('conv-1'))[0].assistant.canvasArtifacts).toBeUndefined();
                await expect(store.updateCanvasArtifacts({ conversationId: 'conv-1', turnIndex: 0,
                    assistantMessageId: 'assistant-1', messageSourceHash: stableHash(original.assistant.content) },
                () => [artifact()])).resolves.toBeUndefined();
            }
            await store.appendTurn({ ...original, assistant: { ...original.assistant,
                canvasArtifacts: undefined, canvasArtifactsInvalid: true } });
            await store.appendTurn(makeTurn({ assistant: { role: 'assistant', content: 'Same answer',
                hostProvenance: { version: 1, messageId: 'assistant-2', kind: 'ai_draft' } } }));
            expect((await store.getTurns('conv-1'))[0].assistant.canvasArtifactsInvalid).toBeUndefined();
            // Legacy messages inherit only within the same original request and body.
            const legacy = makeTurn({ assistant: { role: 'assistant', content: 'Legacy answer', canvasArtifacts: [artifact()] } });
            await store.appendTurn(legacy);
            await store.appendTurn(makeTurn({ assistant: { role: 'assistant', content: 'Legacy answer' } }));
            expect((await store.getTurns('conv-1'))[0].assistant.canvasArtifacts).toEqual([artifact()]);
            await store.appendTurn(makeTurn({ user: { role: 'user', content: 'Different request' },
                assistant: { role: 'assistant', content: 'Legacy answer' } }));
            expect((await store.getTurns('conv-1'))[0].assistant.canvasArtifacts).toBeUndefined();
            await expect(store.updateCanvasArtifacts({ conversationId: 'conv-1', turnIndex: 0,
                messageSourceHash: stableHash('Legacy answer'), userMessageSourceHash: stableHash(legacy.user.content) },
            () => [artifact()])).resolves.toBeUndefined();
            await expect(store.updateCanvasArtifacts({ conversationId: 'conv-1', turnIndex: 0,
                messageSourceHash: stableHash('Legacy answer') }, () => [artifact()])).resolves.toBeUndefined();
        } finally { await store.dispose(); }
    });

    it.each(['memory', 'indexeddb'] as const)('keeps malformed Canvas associations unconfirmed without losing readable history in %s', async backend => {
        const factory = new FakeIndexedDbFactory();
        const store = backend === 'memory' ? new MemoryChatHistoryStore()
            : new IndexedDbChatHistoryStore('b184-canvas-damaged', factory as unknown as IDBFactory);
        await store.initialize();
        const valid = artifact();
        const malformed: unknown[] = [
            [{ ...valid, version: 2 }],
            [valid, { ...valid, block: { ...valid.block, startLine: 5, occurrence: 1 } }],
            [valid, { ...valid, id: 'canvas-2' }],
            [valid, { ...valid, id: 'canvas-2', block: { ...valid.block, startLine: 5 } }],
            [{ ...valid, save: { ...valid.save!, sourceHash: stableHash('different') } }],
            [{ ...valid, owner: { runtime: true } }],
        ];
        try {
            for (let turnIndex = 0; turnIndex < malformed.length; turnIndex += 1) {
                const turn = makeTurn({ turnIndex, assistant: { role: 'assistant', content: `Readable ${turnIndex}`,
                    canvasArtifacts: malformed[turnIndex] as CanvasArtifactRecord[] } });
                await store.appendTurn(turn);
            }
            const reader = backend === 'indexeddb'
                ? new IndexedDbChatHistoryStore('b184-canvas-damaged', factory as unknown as IDBFactory) : store;
            if (reader !== store) await reader.initialize();
            try {
                const manager = new ChatHistoryManager({ store: reader });
                const restored = await reader.getTurns('conv-1');
                expect(restored).toHaveLength(malformed.length);
                for (const turn of restored) {
                    expect(turn.assistant).toMatchObject({ content: `Readable ${turn.turnIndex}`, canvasArtifactsInvalid: true });
                    expect(turn.assistant.canvasArtifacts).toBeUndefined();
                    expect(manager.deserializeTurn(turn).assistantMessage.canvasArtifactsInvalid).toBe(true);
                    await expect(reader.updateCanvasArtifacts({ conversationId: 'conv-1', turnIndex: turn.turnIndex,
                        messageSourceHash: stableHash(turn.assistant.content), userMessageSourceHash: stableHash(turn.user.content) },
                    () => [valid])).rejects.toThrow('unconfirmed');
                    await reader.appendTurn(makeTurn({ turnIndex: turn.turnIndex,
                        assistant: { role: 'assistant', content: turn.assistant.content, canvasArtifacts: [valid] } }));
                    expect((await reader.getTurns('conv-1'))[turn.turnIndex].assistant.canvasArtifactsInvalid).toBe(true);
                }
            } finally { if (reader !== store) await reader.dispose(); }
        } finally { await store.dispose(); }
    });
});

describe("IndexedDbChatHistoryStore", () => {
    it('B157 reloads bound finite status with a new store and manager over the same database', async () => {
        const factory = new FakeIndexedDbFactory();
        const first = new IndexedDbChatHistoryStore('b157-history', factory as unknown as IDBFactory);
        await first.initialize();
        const persisted = makeTurn({ conversationId: 'b157-conversation', assistant: {
            role: 'assistant', content: 'Accepted.', actionStateBinding: {
                conversationId: 'b157-conversation', turnIndex: 0, runId: 'run-1', turnId: 'turn-1',
            }, actionStates: [{ schemaVersion: 1, owner: 'image', operationId: 'task-1', phase: 'accepted', revision: 0,
                origin: { runId: 'run-1', turnId: 'turn-1', assistantId: 'assistant-1', callId: 'call-1', resultId: 'result-1' },
                receipt: { kind: 'image-accepted', taskId: 'task-1' },
                inputLineage: completeInputLineage([{ kind: 'user-text', messageId: 'user-1' }]) }],
        } });
        await first.appendTurn(persisted);
        await first.dispose();
        const reopened = new IndexedDbChatHistoryStore('b157-history', factory as unknown as IDBFactory);
        await reopened.initialize();
        try {
            const turns = await reopened.getTurns('b157-conversation');
            const hydrated = new ChatHistoryManager({ store: reopened }).deserializeTurn(turns[0]);
            expect(hydrated.assistantMessage.actionStates).toEqual(persisted.assistant.actionStates);
            expect(hydrated.assistantMessage.canonicalTurn?.messages).toEqual([]);
            hydrated.assistantMessage.actionStates![0].origin.callId = 'mutated';
            expect((await reopened.getTurns('b157-conversation'))[0].assistant.actionStates![0].origin.callId).toBe('call-1');
        } finally { await reopened.dispose(); }
    });
    it("persists conversation, turn, and metadata records across reads", async () => {
        const factory = new FakeIndexedDbFactory();
        const store = new IndexedDbChatHistoryStore("chat-history-test", factory as unknown as IDBFactory);
        await store.initialize();
        expect(factory.openCalls).toBe(1);
        // Existing history/media stores plus the atomic Debug deletion outbox.
        expect(factory.db.createObjectStoreCalls).toBe(10);

        await store.upsertConversation(makeConversation({ id: "c1", title: "Topic A" }));
        await store.upsertConversation(makeConversation({ id: "c2", title: "Topic B", updatedAt: "2026-05-29T11:00:00.000Z" }));
        await expect(store.listConversations()).resolves.toHaveLength(2);

        await store.appendTurn(makeTurn({ conversationId: "c1", turnIndex: 0 }));
        await store.appendTurn(makeTurn({ conversationId: "c1", turnIndex: 1, user: { role: "user", content: "Q2" } }));
        await store.appendTurn(makeTurn({ conversationId: "c2", turnIndex: 0 }));
        const c1Turns = await store.getTurns("c1");
        expect(c1Turns.map((t) => t.turnIndex)).toEqual([0, 1]);
        await expect(store.getTurns("c2")).resolves.toHaveLength(1);

        await store.deleteTurn("c1", 0);
        await expect(store.getTurns("c1")).resolves.toHaveLength(1);

        await store.setActiveConversationId("c2");
        await expect(store.getActiveConversationId()).resolves.toBe("c2");
        await store.setActiveConversationId(null);
        await expect(store.getActiveConversationId()).resolves.toBeNull();

        await store.setSchemaVersion(CHAT_HISTORY_SCHEMA_VERSION);
        await expect(store.getSchemaVersion()).resolves.toBe(CHAT_HISTORY_SCHEMA_VERSION);

        await store.deleteConversation("c1");
        await expect(store.getConversation("c1")).resolves.toBeNull();
    });

    it("clears the active conversation pointer if it matches the conversation being deleted", async () => {
        const factory = new FakeIndexedDbFactory();
        const store = new IndexedDbChatHistoryStore("chat-history-test", factory as unknown as IDBFactory);
        await store.initialize();
        await store.upsertConversation(makeConversation({ id: "c1" }));
        await store.setActiveConversationId("c1");
        await store.deleteConversation("c1");
        await expect(store.getActiveConversationId()).resolves.toBeNull();
    });

    it("uses the documented IDB physical version when opening", async () => {
        const factory = new FakeIndexedDbFactory();
        const store = new IndexedDbChatHistoryStore("chat-history-test", factory as unknown as IDBFactory);
        await store.initialize();
        expect(factory.lastVersion).toBe(CHAT_HISTORY_IDB_VERSION);
    });

    it("appendTurnAndUpdateConversation writes both records inside a single multi-store transaction", async () => {
        const factory = new FakeIndexedDbFactory();
        const store = new IndexedDbChatHistoryStore("chat-history-test", factory as unknown as IDBFactory);
        await store.initialize();
        await store.upsertConversation(makeConversation({ id: "c1", turnCount: 0 }));
        const callsBefore = factory.db.transactionCalls.length;
        await store.appendTurnAndUpdateConversation(
            makeTurn({ conversationId: "c1", turnIndex: 0 }),
            makeConversation({ id: "c1", turnCount: 1, updatedAt: "2026-05-29T12:00:00.000Z" }),
        );
        const newCalls = factory.db.transactionCalls.slice(callsBefore);
        // Exactly one transaction was opened, and it spans both stores.
        expect(newCalls).toHaveLength(1);
        expect(new Set(newCalls[0])).toEqual(new Set(["turns", "conversations", "assets", "writingVersions"]));
        // Both records reflect the atomic write.
        await expect(store.getTurns("c1")).resolves.toHaveLength(1);
        const updated = await store.getConversation("c1");
        expect(updated?.turnCount).toBe(1);
        expect(updated?.updatedAt).toBe("2026-05-29T12:00:00.000Z");
    });
});

type FakeIndexedDbOptions = {
    hasStores?: boolean;
};

class FakeIndexedDbFactory {
    readonly db: FakeIdbDatabase;
    openCalls = 0;
    lastVersion = 0;

    constructor(private readonly options: FakeIndexedDbOptions = {}) {
        this.db = new FakeIdbDatabase(options);
    }

    open(_name: string, version?: number): IDBOpenDBRequest {
        this.openCalls += 1;
        this.lastVersion = version ?? 0;
        const request = new FakeRequest(this.db) as unknown as IDBOpenDBRequest;
        queueMicrotask(() => {
            request.onupgradeneeded?.({} as IDBVersionChangeEvent);
            request.onsuccess?.({} as Event);
        });
        return request;
    }
}

class FakeIdbDatabase {
    readonly stores = new Map<string, Map<string, unknown>>();
    readonly storeNames = new Set<string>();
    onversionchange: ((this: IDBDatabase, ev: IDBVersionChangeEvent) => unknown) | null = null;
    createObjectStoreCalls = 0;
    closeCalls = 0;
    readonly transactionCalls: string[][] = [];

    constructor(private readonly options: FakeIndexedDbOptions) {
        if (options.hasStores) {
            this.storeNames.add("conversations");
            this.storeNames.add("turns");
            this.storeNames.add("metadata");
        }
    }

    readonly objectStoreNames = {
        contains: (name: string) => this.storeNames.has(name),
    };

    createObjectStore(name: string): IDBObjectStore {
        this.createObjectStoreCalls += 1;
        this.storeNames.add(name);
        return new FakeObjectStore(this.getStore(name), null) as unknown as IDBObjectStore;
    }

    transaction(storeNames: string | string[], _mode: IDBTransactionMode): IDBTransaction {
        const allowed = Array.isArray(storeNames) ? storeNames : [storeNames];
        this.transactionCalls.push([...allowed]);
        return new FakeTransaction(this, allowed) as unknown as IDBTransaction;
    }

    getStore(name: string): Map<string, unknown> {
        let store = this.stores.get(name);
        if (!store) {
            store = new Map<string, unknown>();
            this.stores.set(name, store);
        }
        return store;
    }

    close(): void {
        this.closeCalls += 1;
    }
}

class FakeTransaction {
    oncomplete: ((this: IDBTransaction, ev: Event) => unknown) | null = null;
    onerror: ((this: IDBTransaction, ev: Event) => unknown) | null = null;
    onabort: ((this: IDBTransaction, ev: Event) => unknown) | null = null;
    error: DOMException | null = null;
    private completed = false;
    private pendingOperations = 0;
    private readonly snapshots = new Map<string, Map<string, unknown>>();

    constructor(private readonly db: FakeIdbDatabase, private readonly allowedStoreNames: string[]) {
        for (const name of allowedStoreNames) this.snapshots.set(name, new Map([...db.getStore(name)].map(([key, value]) => [key, cloneValue(value)])));
        // Browser transactions stay active through the request task's promise
        // reactions; a microtask-only fake commits before async abort handlers.
        setImmediate(() => this.maybeComplete());
    }

    abort(): void {
        if (this.completed) throw new Error('Transaction already complete');
        this.completed = true;
        for (const [name, snapshot] of this.snapshots) {
            const store = this.db.getStore(name); store.clear();
            for (const [key, value] of snapshot) store.set(key, cloneValue(value));
        }
        this.onabort?.call(this as unknown as IDBTransaction, {} as Event);
    }

    objectStore(name: string): IDBObjectStore {
        if (!this.allowedStoreNames.includes(name)) {
            throw new Error(`Store ${name} is outside transaction scope ${this.allowedStoreNames.join(",")}.`);
        }
        return new FakeObjectStore(this.db.getStore(name), this) as unknown as IDBObjectStore;
    }

    beginOperation(): void {
        this.pendingOperations += 1;
    }

    endOperation(): void {
        this.pendingOperations = Math.max(0, this.pendingOperations - 1);
        if (this.pendingOperations === 0) {
            setImmediate(() => this.maybeComplete());
        }
    }

    private maybeComplete(): void {
        if (this.completed) return;
        if (this.pendingOperations > 0) return;
        this.completed = true;
        this.oncomplete?.call(this as unknown as IDBTransaction, {} as Event);
    }
}

class FakeObjectStore {
    constructor(
        private readonly records: Map<string, unknown>,
        private readonly transaction: FakeTransaction | null,
    ) {}

    private trackOperation<T>(value: T): IDBRequest<T> {
        this.transaction?.beginOperation();
        const request = new FakeRequest(value) as unknown as IDBRequest<T>;
        queueMicrotask(() => {
            request.onsuccess?.({} as Event);
            this.transaction?.endOperation();
        });
        return request;
    }

    get(key: IDBValidKey): IDBRequest<unknown | undefined> {
        const record = this.records.get(String(key));
        return this.trackOperation<unknown>(record ? cloneValue(record) : undefined);
    }

    getAll(range?: IDBKeyRange): IDBRequest<unknown[]> {
        const results: unknown[] = [];
        for (const [key, value] of this.records) {
            if (!range || keyInRange(range, key)) {
                results.push(cloneValue(value));
            }
        }
        return this.trackOperation(results);
    }

    getAllKeys(range?: IDBKeyRange): IDBRequest<IDBValidKey[]> {
        return this.trackOperation<IDBValidKey[]>([...this.records.keys()]
            .filter((key) => !range || keyInRange(range, key)));
    }

    put(record: { key?: string; id?: string }): IDBRequest<IDBValidKey> {
        const key = (record.key ?? record.id) as string | undefined;
        if (!key) throw new Error("Missing fake IndexedDB key.");
        this.records.set(key, cloneValue(record));
        return this.trackOperation<IDBValidKey>(key);
    }

    delete(target: IDBValidKey | IDBKeyRange): IDBRequest<undefined> {
        if (target && typeof target === "object" && "lower" in target) {
            const range = target as IDBKeyRange;
            for (const key of Array.from(this.records.keys())) {
                if (keyInRange(range, key)) {
                    this.records.delete(key);
                }
            }
        } else {
            this.records.delete(String(target));
        }
        return this.trackOperation(undefined);
    }
}

function keyInRange(range: IDBKeyRange, key: string): boolean {
    const lower = range.lower as string | undefined;
    const upper = range.upper as string | undefined;
    if (lower !== undefined) {
        if (range.lowerOpen ? key <= lower : key < lower) return false;
    }
    if (upper !== undefined) {
        if (range.upperOpen ? key >= upper : key > upper) return false;
    }
    return true;
}

class FakeRequest<T> {
    onsuccess: ((this: IDBRequest<T>, ev: Event) => unknown) | null = null;
    onerror: ((this: IDBRequest<T>, ev: Event) => unknown) | null = null;
    onblocked: ((this: IDBOpenDBRequest, ev: Event) => unknown) | null = null;
    onupgradeneeded: ((this: IDBOpenDBRequest, ev: IDBVersionChangeEvent) => unknown) | null = null;
    error: DOMException | null = null;

    constructor(public result: T) {}
}

function cloneValue<T>(value: T): T {
    return JSON.parse(JSON.stringify(value)) as T;
}

describe.each(['memory', 'indexeddb'] as const)('multimodal turn transaction (%s)', (backend) => {
    const asset = (): ImageAsset => ({ id: 'image_one', source: 'vault_reference', originalPath: 'photos/a.jpg',
        originalHash: 'a'.repeat(64), byteLength: 3, detectedMime: 'image/jpeg', acquisition: 'original_file',
        state: 'available', anchorPath: 'PA Chat.md', anchorKind: 'logical_root', createdAt: 1, owners: [] });
    const open = async () => {
        const store = backend === 'memory' ? new MemoryChatHistoryStore()
            : new IndexedDbChatHistoryStore('images', new FakeIndexedDbFactory() as unknown as IDBFactory);
        await store.initialize(); return store;
    };
    it('rejects source revocation during the store hash without persisting a version or image owner', async () => {
        const store = await open();
        await store.putImageAsset(asset());
        const originalPut = store.putWritingVersion.bind(store);
        let current = true;
        jest.spyOn(store, 'putWritingVersion').mockImplementation((version: WritingVersion, assertSourceCurrent?: () => void) => {
            const pending = originalPut(version, assertSourceCurrent);
            // Real store execution is now suspended on its asynchronous hash.
            current = false;
            return pending;
        });
        const service = new WritingVersionService(store);
        try {
            await expect(service.create({ requestId: 'revoked', messageId: 'message', conversationId: 'conv-1',
                turnIndex: 0, text: 'Source-backed body', images: [{ ref: { assetId: 'image_one', contentHash: 'a'.repeat(64) }, ordinal: 1, label: 'photo' }],
            }, () => current)).rejects.toThrow('Writing conversation changed');
            expect(await store.listWritingVersions('conv-1')).toEqual([]);
            expect((await store.getImageAsset('image_one'))?.owners).toEqual([]);
        } finally { await service.dispose(); await store.dispose(); }
    });
    it('preserves a committed write when the source is revoked before its promise returns', async () => {
        const store = await open();
        const originalPut = store.putWritingVersion.bind(store);
        let current = true;
        jest.spyOn(store, 'putWritingVersion').mockImplementation(async (version: WritingVersion, assertSourceCurrent?: () => void) => {
            await originalPut(version, assertSourceCurrent);
            current = false;
        });
        const service = new WritingVersionService(store);
        try {
            const version = await service.create({ requestId: 'committed', messageId: 'message', conversationId: 'conv-1',
                turnIndex: 0, text: 'Committed body', images: [],
            }, () => current);
            expect(await store.getWritingVersion(version.id)).toEqual(version);
        } finally { await service.dispose(); await store.dispose(); }
    });
    it('drains a source-valid write already inside the store when the version service is disposed', async () => {
        const store = await open();
        const originalPut = store.putWritingVersion.bind(store);
        const service = new WritingVersionService(store);
        let closing: Promise<void> | undefined;
        jest.spyOn(store, 'putWritingVersion').mockImplementation((version: WritingVersion, assertSourceCurrent?: () => void) => {
            const pending = originalPut(version, assertSourceCurrent);
            closing = service.dispose();
            return pending;
        });
        try {
            const version = await service.create({ requestId: 'draining', messageId: 'message', conversationId: 'conv-1',
                turnIndex: 0, text: 'Valid admitted body', images: [],
            });
            await closing;
            expect(await store.getWritingVersion(version.id)).toEqual(version);
        } finally { await service.dispose(); await store.dispose(); }
    });
    if (backend === 'indexeddb') it('aborts ownership changes when a source is revoked inside the writing transaction', async () => {
        const store = await open();
        await store.putImageAsset(asset());
        let current = true;
        const originalPut = FakeObjectStore.prototype.put;
        const mutation = jest.spyOn(FakeObjectStore.prototype, 'put').mockImplementation(function (this: FakeObjectStore, record) {
            const request = originalPut.call(this, record);
            if (record.id === 'image_one' && (record as ImageAsset).owners.some(owner => owner.kind === 'writing')) current = false;
            return request;
        });
        const service = new WritingVersionService(store);
        try {
            await expect(service.create({ requestId: 'transaction', messageId: 'message', conversationId: 'conv-1',
                turnIndex: 0, text: 'Source-backed body', images: [{ ref: { assetId: 'image_one', contentHash: 'a'.repeat(64) }, ordinal: 1, label: 'photo' }],
            }, () => current)).rejects.toThrow('Writing conversation changed');
            expect(current).toBe(false);
            expect(await store.listWritingVersions('conv-1')).toEqual([]);
            expect((await store.getImageAsset('image_one'))?.owners).toEqual([]);
        } finally { mutation.mockRestore(); await service.dispose(); await store.dispose(); }
    });
    it('reads native output through existing version/history readers alongside old recovery records', async () => {
        const factory = new FakeIndexedDbFactory() as unknown as IDBFactory;
        const store = backend === 'memory' ? new MemoryChatHistoryStore() : new IndexedDbChatHistoryStore('native-reader', factory);
        await store.initialize();
        await store.putImageAsset(asset());
        await store.upsertConversation(makeConversation());
        const trace = writingProtocolTrace.results.find((result) => result.mode === 'native')!;
        const decoded = decodeNativeWritingOutput(trace.rawArguments, 'b135-probe', 20_000)!;
        expect(decoded.body).toBe(trace.expected);
        const versions = new WritingVersionService(store);
        const images = [{ ref: { assetId: 'image_one', contentHash: 'a'.repeat(64) }, ordinal: 1, label: 'photo' }];
        const version = await versions.create({ requestId: 'native-request', messageId: 'native-message',
            conversationId: 'conv-1', turnIndex: 0, text: decoded.body, explanation: decoded.explanation,
            images, styleRevisionIds: ['authorized-style'], backgroundSourceRefs: [{ path: 'notes/context.md' }],
            generationInput: generationInput(),
        });
        const displayed = `前置说明\n\n${decoded.body}`;
        await store.appendTurn(makeTurn({ assistant: { role: 'assistant', content: displayed, writingVersionId: version.id } }));
        const oldRecovery = { requestId: 'old-request', rawText: '{"kind":"pa.writing",', reason: 'incomplete' as const };
        await store.appendTurn(makeTurn({ turnIndex: 1, assistant: { role: 'assistant', content: '旧恢复内容', writingRecovery: oldRecovery } }));
        versions.dispose();
        const reader = backend === 'indexeddb' ? new IndexedDbChatHistoryStore('native-reader', factory) : store;
        await reader.initialize();
        const reopened = new WritingVersionService(reader);
        expect(await reopened.get(version.id)).toEqual(version);
        expect((await reopened.list('conv-1'))[0]).toMatchObject({ text: trace.expected, associatedImages: images,
            styleRevisionIds: ['authorized-style'], backgroundSourceRefs: [{ path: 'notes/context.md' }],
            generationInput: generationInput(),
        });
        expect((await reader.getTurns('conv-1')).map((turn) => turn.assistant)).toEqual([
            expect.objectContaining({ content: displayed, writingVersionId: version.id }),
            expect.objectContaining({ content: '旧恢复内容', writingRecovery: oldRecovery }),
        ]);
        reopened.dispose();
    });
    it('reads v2 observed Writing recovery without losing revision or unknown lineage', async () => {
        const factory = new FakeIndexedDbFactory() as unknown as IDBFactory;
        const store = backend === 'memory' ? new MemoryChatHistoryStore()
            : new IndexedDbChatHistoryStore('observed-recovery', factory);
        await store.initialize();
        const receipt: GenerationInputSnapshotV2 = { ...generationInput(), schemaVersion: 2,
            task: { state: 'identified', sources: [{ purpose: 'task_material', kind: 'context-used',
                boundary: 'read-only-tool', dedupKey: 'source:a', path: 'notes/a.md',
                revision: { state: 'identified', basis: 'vault_read',
                    digest: { algorithm: 'sha1', scope: 'whole_file', value: 'a'.repeat(40) } } }] },
            lineage: { state: 'unknown' } };
        await store.appendTurn(makeTurn({ assistant: { role: 'assistant', content: 'Recovered draft',
            writingRecovery: { requestId: 'v2-recovery', rawText: 'Recovered draft',
                reason: 'incomplete', generationInput: receipt } } }));
        const reader = backend === 'indexeddb' ? new IndexedDbChatHistoryStore('observed-recovery', factory) : store;
        await reader.initialize();
        const restored = (await reader.getTurns('conv-1'))[0].assistant.writingRecovery?.generationInput;
        expect(restored).toEqual(receipt);
        if (restored?.schemaVersion === 2 && restored.task.sources[0].revision.state === 'identified') {
            restored.task.sources[0].revision.digest.value = 'b'.repeat(40);
        }
        expect((await reader.getTurns('conv-1'))[0].assistant.writingRecovery?.generationInput).toEqual(receipt);
    });

    it('keeps damaged stored user ancestry explicitly unknown on memory and IndexedDB reads', async () => {
        const factory = new FakeIndexedDbFactory();
        const store = backend === 'memory' ? new MemoryChatHistoryStore()
            : new IndexedDbChatHistoryStore('damaged-user-ancestry', factory as unknown as IDBFactory);
        await store.initialize();
        await store.appendTurn(makeTurn({ user: { role: 'user', content: 'Readable user text',
            hostProvenance: { version: 1, messageId: 'user-old', kind: 'ordinary_user_statement' },
            inputLineage: { schemaVersion: 1, completeness: 'complete',
                dependencies: [{ kind: 'user-text', messageId: 'user-old' }] } } }));
        const key = buildTurnRecordKey('conv-1', 0);
        const persisted = backend === 'memory'
            ? (store as unknown as { turns: Map<string, PersistedTurn> }).turns.get(key)!
            : (factory.db.getStore('turns').get(key) as { turn: PersistedTurn }).turn;
        persisted.user.inputLineage = { schemaVersion: 1, completeness: 'complete',
            dependencies: [{ kind: 'vault', path: 'notes/a.md', via: 'invalid' }] } as never;
        const reader = backend === 'indexeddb'
            ? new IndexedDbChatHistoryStore('damaged-user-ancestry', factory as unknown as IDBFactory) : store;
        await reader.initialize();
        const restored = (await reader.getTurns('conv-1'))[0].user;
        expect(restored.content).toBe('Readable user text');
        expect(restored.inputLineage).toEqual({ schemaVersion: 1, completeness: 'unknown', dependencies: [] });
    });

    it('keeps conversation text and recovery draft when a stored v2 source identity is damaged', async () => {
        const factory = new FakeIndexedDbFactory();
        const store = backend === 'memory' ? new MemoryChatHistoryStore()
            : new IndexedDbChatHistoryStore('damaged-recovery', factory as unknown as IDBFactory);
        await store.initialize();
        const receipt: GenerationInputSnapshotV2 = { ...generationInput(), schemaVersion: 2,
            task: { state: 'identified', sources: [{ purpose: 'task_material', kind: 'context-used',
                boundary: 'read-only-tool', dedupKey: 'source:a', path: 'notes/a.md',
                revision: { state: 'identified', basis: 'vault_read',
                    digest: { algorithm: 'sha1', scope: 'whole_file', value: 'a'.repeat(40) } } }] },
            lineage: { state: 'unknown' } };
        const recovery = { requestId: 'damaged-recovery', rawText: 'Raw unfinished draft',
            reason: 'incomplete' as const, generationInput: receipt };
        await store.appendTurn(makeTurn({ assistant: { role: 'assistant', content: 'Readable answer', writingRecovery: recovery } }));
        await store.appendTurn(makeTurn({ turnIndex: 1, assistant: { role: 'assistant', content: 'Later answer' } }));
        const damaged = { ...receipt, task: { state: 'identified', sources: [{ ...receipt.task.sources[0], path: undefined }] } };
        await expect(store.appendTurn(makeTurn({ turnIndex: 2, assistant: { role: 'assistant', content: 'Rejected write',
            writingRecovery: { ...recovery, generationInput: damaged as never } } }))).rejects.toThrow();
        const key = buildTurnRecordKey('conv-1', 0);
        const persisted = backend === 'memory'
            ? (store as unknown as { turns: Map<string, PersistedTurn> }).turns.get(key)!
            : (factory.db.getStore('turns').get(key) as { turn: PersistedTurn }).turn;
        persisted.assistant.writingRecovery!.generationInput = damaged as never;
        const reader = backend === 'indexeddb' ? new IndexedDbChatHistoryStore('damaged-recovery', factory as unknown as IDBFactory) : store;
        await reader.initialize();
        const restored = await reader.getTurns('conv-1');
        expect(restored.map((turn) => turn.assistant.content)).toEqual(['Readable answer', 'Later answer']);
        expect(restored[0].assistant.writingRecovery).toMatchObject({ requestId: 'damaged-recovery', rawText: 'Raw unfinished draft' });
        expect(restored[0].assistant.writingRecovery?.generationInput).toBeUndefined();
    });

    it('keeps Writing version text when a stored v2 source identity is damaged', async () => {
        const factory = new FakeIndexedDbFactory();
        const store = backend === 'memory' ? new MemoryChatHistoryStore()
            : new IndexedDbChatHistoryStore('damaged-version', factory as unknown as IDBFactory);
        await store.initialize();
        const receipt: GenerationInputSnapshotV2 = { ...generationInput(), schemaVersion: 2,
            task: { state: 'identified', sources: [{ purpose: 'task_material', kind: 'context-used',
                boundary: 'read-only-tool', dedupKey: 'source:a', path: 'notes/a.md',
                revision: { state: 'identified', basis: 'vault_read',
                    digest: { algorithm: 'sha1', scope: 'whole_file', value: 'a'.repeat(40) } } }] },
            lineage: { state: 'unknown' } };
        const writer = new WritingVersionService(store);
        const version = await writer.create({ requestId: 'damaged-version', messageId: 'damaged-version',
            conversationId: 'conv-1', turnIndex: 0, text: 'Preserved Writing text', images: [], generationInput: receipt });
        const damaged = { ...receipt, task: { state: 'identified', sources: [{ ...receipt.task.sources[0], path: undefined }] } };
        await expect(store.putWritingVersion({ ...version, generationInput: damaged as never })).rejects.toThrow();
        const persisted = backend === 'memory'
            ? (store as unknown as { writingVersions: Map<string, WritingVersion> }).writingVersions.get(version.id)!
            : factory.db.getStore('writingVersions').get(version.id) as WritingVersion;
        persisted.generationInput = damaged as never;
        const reader = backend === 'indexeddb' ? new IndexedDbChatHistoryStore('damaged-version', factory as unknown as IDBFactory) : store;
        await reader.initialize();
        const reopened = new WritingVersionService(reader);
        expect(await reopened.get(version.id)).toMatchObject({ text: 'Preserved Writing text', textHash: version.textHash });
        expect((await reopened.get(version.id))?.generationInput).toBeUndefined();
        expect((await reopened.list('conv-1'))[0].generationInput).toBeUndefined();
        await writer.dispose(); await reopened.dispose();
    });

    it('preserves normalized recovery scenes across reload without sharing mutable objects', async () => {
        const factory = new FakeIndexedDbFactory() as unknown as IDBFactory;
        const store = backend === 'memory' ? new MemoryChatHistoryStore() : new IndexedDbChatHistoryStore('recovery-scene', factory);
        await store.initialize();
        const scene = { writingTask: ' caption ', purpose: ' share ', audience: ' friends ', domain: ' travel ' };
        const normalized = { writingTask: 'caption', purpose: 'share', audience: 'friends', domain: 'travel' };
        const receipt = generationInput();
        const recovery = { requestId: 'recovery-scene', rawText: 'Partial work', reason: 'incomplete' as const,
            scene, generationInput: receipt };
        await store.appendTurn(makeTurn({ assistant: { role: 'assistant', content: 'Partial work', writingRecovery: recovery } }));
        scene.audience = 'mutated input';
        const first = (await store.getTurns('conv-1'))[0].assistant.writingRecovery!;
        expect(first.scene).toEqual(normalized);
        expect(first.generationInput).toEqual(generationInput());
        first.scene!.purpose = 'mutated reader';
        first.generationInput!.task.state = 'unknown';
        const reader = backend === 'indexeddb' ? new IndexedDbChatHistoryStore('recovery-scene', factory) : store;
        await reader.initialize();
        expect((await reader.getTurns('conv-1'))[0].assistant.writingRecovery).toMatchObject({
            scene: normalized, generationInput: generationInput(),
        });
        for (const invalid of [null, {}, { ...normalized, audience: '' }, { ...normalized, domain: 'x'.repeat(65) },
            { ...normalized, hostAuthority: true }]) {
            await expect(reader.appendTurn(makeTurn({ turnIndex: 1, assistant: { role: 'assistant', content: 'invalid',
                writingRecovery: { ...recovery, scene: invalid as never } } }))).rejects.toThrow();
        }
        expect(await reader.getTurns('conv-1')).toHaveLength(1);
    });
    it('keeps a newer source selection when an older turn snapshot commits later', async () => {
        const store = await open();
        const old = Object.assign(makeConversation(), { sourceSelection: {
            schemaVersion: 1, scope: 'notes', revision: 1, basis: 'user',
        } });
        const current = Object.assign(makeConversation(), { sourceSelection: {
            schemaVersion: 1, scope: 'web', revision: 2, basis: 'user',
        } });
        await store.upsertConversation(current as never);
        await store.appendTurnAndUpdateConversation(makeTurn(), { ...old, turnCount: 1 } as never);
        const saved = await store.getConversation('conv-1');
        expect(saved).toMatchObject({ turnCount: 1, sourceSelection: current.sourceSelection });
        (saved as unknown as { sourceSelection: { scope: string } }).sourceSelection.scope = 'combined';
        expect(await store.getConversation('conv-1')).toMatchObject({ sourceSelection: current.sourceSelection });
    });
    it('advances source revisions in the store and prevents ordinary upserts from restoring an older choice', async () => {
        const store = await open();
        const original = makeConversation();
        await store.upsertConversation(original);
        expect(await store.updateConversationSourceSelection('missing', 'web')).toBeNull();
        expect(await store.updateConversationSourceSelection('conv-1', 'web')).toEqual({
            schemaVersion: 1, scope: 'web', revision: 1, basis: 'user',
        });
        expect(await store.updateConversationSourceSelection('conv-1', 'combined')).toEqual({
            schemaVersion: 1, scope: 'combined', revision: 2, basis: 'user',
        });
        await store.upsertConversation(original);
        expect(await store.getConversation('conv-1')).toMatchObject({ sourceSelection: {
            schemaVersion: 1, scope: 'combined', revision: 2, basis: 'user',
        } });
    });
    it('keeps legacy history readable when the stored source selection is damaged', async () => {
        const factory = new FakeIndexedDbFactory();
        const store = backend === 'memory' ? new MemoryChatHistoryStore()
            : new IndexedDbChatHistoryStore('damaged-source-selection', factory as unknown as IDBFactory);
        await store.initialize();
        await store.upsertConversation(makeConversation());
        const damaged = {
            schemaVersion: 99, scope: 'combined', revision: -1, basis: 'user',
        };
        const record = backend === 'memory'
            ? (store as unknown as { conversations: Map<string, PersistedConversation> }).conversations.get('conv-1')!
            : factory.db.getStore('conversations').get('conv-1') as PersistedConversation;
        record.sourceSelection = damaged as never;
        await store.appendTurn(makeTurn());
        expect(await store.getConversation('conv-1')).not.toHaveProperty('sourceSelection');
        expect((await store.getTurns('conv-1'))[0].assistant.content).toBe('Hi there');
    });
    it('retains a fixed conversation anchor before any image and does not let a stale turn snapshot undo a folder rename', async () => {
        const store = await open(), original = makeConversation({ imageAnchor: { kind: 'existing_note', path: 'notes/source.md' } });
        await store.upsertConversation(original);
        await store.renameConversationImageAnchors('notes', 'moved');
        await store.appendTurnAndUpdateConversation(makeTurn(), { ...original, turnCount: 1 });
        const latest = await store.getConversation('conv-1');
        expect(latest).toMatchObject({ turnCount: 1, imageAnchor: { kind: 'existing_note', path: 'moved/source.md' } });
        latest!.imageAnchor!.path = 'mutation.md';
        expect((await store.getConversation('conv-1'))?.imageAnchor?.path).toBe('moved/source.md');
        await expect(store.upsertConversation(makeConversation({ id: 'bad', imageAnchor: { kind: 'logical_root', path: 'notes/missing.md' } }))).rejects.toThrow('logical');
    });
    it('rejects an unresolved image without changing conversation or existing turn owners', async () => {
        const store = await open();
        await store.putImageAsset(asset());
        await store.upsertConversation(makeConversation());
        const image = { ref: { assetId: 'image_one', contentHash: 'a'.repeat(64) }, ordinal: 1, label: 'one' };
        const turn = makeTurn({ user: { role: 'user', content: 'look', images: [image] } });
        await store.appendTurnAndUpdateConversation(turn, makeConversation({ turnCount: 1 }));
        await expect(store.appendTurnAndUpdateConversation({ ...turn, user: { ...turn.user, images: [
            { ...image, ref: { assetId: 'unregistered', contentHash: 'b'.repeat(64) } },
        ] } }, makeConversation({ turnCount: 2 }))).rejects.toThrow('registered');
        expect((await store.getConversation('conv-1'))?.turnCount).toBe(1);
        expect((await store.getTurns('conv-1'))[0].user.images).toEqual([image]);
        expect((await store.getImageAsset('image_one'))?.owners).toHaveLength(1);
        await store.updateImageAssetOwner(image.ref, { kind: 'save', id: 'save-1' }, true);
        await store.deleteConversation('conv-1');
        expect((await store.getImageAsset('image_one'))?.owners).toEqual([{ kind: 'save', id: 'save-1' }]);
        expect((await store.getImageAsset('image_one'))?.state).toBe('available');
    });
    it('rejects corrupt provenance/image metadata and forbids changing registered content identity', async () => {
        const store = await open();
        await store.putImageAsset(asset());
        await expect(store.putImageAsset({ ...asset(), originalHash: 'b'.repeat(64) })).rejects.toThrow('identity');
        const malformed = makeTurn({ user: { role: 'user', content: 'must not become ordinary input', hostProvenance: {
            version: 1, messageId: 'm', kind: 'forged',
        } as never } });
        await expect(store.appendTurn(malformed)).rejects.toThrow();
        await expect(store.appendTurn(makeTurn({ user: { role: 'user', content: 'x', images: [{}] as never } }))).rejects.toThrow();
        expect(await store.getTurns('conv-1')).toEqual([]);
    });
    it('keeps legacy integer fields readable in stored Writing versions and save receipts', async () => {
        const store = await open();
        const legacyInteger = Number.MAX_SAFE_INTEGER + 1;
        await store.putImageAsset(asset());
        const text = 'Preserved legacy text';
        const version: WritingVersion = { id: 'legacy-writing', requestId: 'legacy-request', messageId: 'legacy-message',
            text, textHash: await hashWritingText(text), explanation: '', origin: 'ai_generated', conversationId: 'conv-1',
            turnIndex: legacyInteger, createdAt: 1,
            associatedImages: [{ ref: { assetId: 'image_one', contentHash: 'a'.repeat(64) }, ordinal: 1, label: 'photo' }],
            backgroundSourceRefs: [], styleRevisionIds: [] };
        const receipt: SaveReceipt = { id: 'legacy-save', operationId: 'legacy-save', writingVersionId: version.id,
            textHash: version.textHash, targetNotePath: 'saved.md', origin: version.origin, createdAt: legacyInteger,
            initialNoteHash: 'b'.repeat(64), noteContentHash: 'c'.repeat(64), noteState: 'pending', state: 'prepared',
            attachments: [{ ref: version.associatedImages[0].ref, sourcePath: 'photo.png', sourceName: 'photo.png',
                attachmentKind: 'original', mime: 'image/png', filename: 'photo.png', outputHash: 'a'.repeat(64),
                exportPolicy: 'original', byteLength: legacyInteger, state: 'planned' }] };
        await store.putWritingVersion(JSON.parse(JSON.stringify(version)));
        await store.putSaveReceipt(JSON.parse(JSON.stringify(receipt)));
        expect(await store.getWritingVersion(version.id)).toEqual(version);
        expect(await store.listWritingVersions('conv-1')).toEqual([version]);
        expect(await store.getSaveReceipt(receipt.id)).toEqual(receipt);
        expect(await store.listSaveReceipts(version.id)).toEqual([receipt]);
    });

    it('requires immutable writing identity in the same conversation and preserves a validated recovery envelope', async () => {
        const store = await open();
        await store.putImageAsset(asset());
        const text = 'selected text';
        const version: WritingVersion = { id: 'writing_1', requestId: 'request_1', messageId: 'message_1',
            text, textHash: await hashWritingText(text), explanation: '', origin: 'ai_generated', conversationId: 'conv-1',
            turnIndex: 0, createdAt: 1, associatedImages: [{ ref: { assetId: 'image_one', contentHash: 'a'.repeat(64) }, ordinal: 1, label: 'photo' }],
            backgroundSourceRefs: [], styleRevisionIds: [] };
        await store.putWritingVersion(version);
        await expect(store.putWritingVersion({ ...version, text: 'changed', textHash: await hashWritingText('changed') })).rejects.toThrow('immutable');
        await expect(store.appendTurn(makeTurn({ conversationId: 'other', assistant: { role: 'assistant', content: text, writingVersionId: version.id } }))).rejects.toThrow('reference');
        const recovery = { requestId: 'request_2', rawText: '<incomplete>', reason: 'incomplete' as const,
            parentVersionId: 'writing_1', backgroundSourceRefs: [{ path: 'notes/background.md', contentHash: 'b'.repeat(64) }] };
        await store.appendTurn(makeTurn({ assistant: { role: 'assistant', content: text, writingVersionId: version.id, writingRecovery: recovery } }));
        expect((await store.getTurns('conv-1'))[0].assistant).toMatchObject({ writingVersionId: version.id, writingRecovery: recovery });
        await expect(store.appendTurn(makeTurn({ assistant: { role: 'assistant', content: '', writingRecovery: { ...recovery, reason: 'forged' as never } } }))).rejects.toThrow('recovery');
        await expect(store.appendTurn(makeTurn({ assistant: { role: 'assistant', content: '', writingRecovery: {
            ...recovery, backgroundSourceRefs: [{ path: '../outside.md' }],
        } } }))).rejects.toThrow('recovery source');
        await store.appendTurn(makeTurn({ turnIndex: 1, assistant: { role: 'assistant', content: 'recoverable', writingRecovery: recovery } }));
        await store.deleteTurn('conv-1', 0);
        expect(await store.getWritingVersion(version.id)).not.toBeNull();
        await store.deleteTurn('conv-1', 1);
        expect(await store.getWritingVersion(version.id)).toBeNull();
        await store.deleteConversation('conv-1');
        expect(await store.getWritingVersion(version.id)).toBeNull();
        expect((await store.getImageAsset('image_one'))?.owners).toEqual([]);
    });
});

it('adds current stores without removing v1 text history or metadata', async () => {
    const factory = new FakeIndexedDbFactory({ hasStores: true });
    factory.db.getStore('turns').set(buildTurnRecordKey('conv-1', 0), { key: buildTurnRecordKey('conv-1', 0), turn: makeTurn() });
    factory.db.getStore('metadata').set('schema-version', { key: 'schema-version', value: 1 });
    const store = new IndexedDbChatHistoryStore('existing', factory as unknown as IDBFactory);
    await store.initialize();
    expect(factory.db.createObjectStoreCalls).toBe(7);
    expect((await store.getTurns('conv-1'))[0]).toEqual(makeTurn());
    expect(await store.getSchemaVersion()).toBe(1);
});

it('rolls back asset owner registration when the turn write fails inside the shared IDB transaction', async () => {
    const factory = new FakeIndexedDbFactory(), store = new IndexedDbChatHistoryStore('atomic', factory as unknown as IDBFactory);
    await store.initialize();
    await store.putImageAsset({ id: 'asset', originalHash: 'a'.repeat(64), source: 'vault_reference', originalPath: 'a.jpg',
        byteLength: 1, detectedMime: 'image/jpeg', acquisition: 'original_file', state: 'available', anchorPath: 'PA Chat.md', anchorKind: 'logical_root', createdAt: 1, owners: [] });
    const records = factory.db.getStore('turns'), set = records.set.bind(records);
    jest.spyOn(records, 'set').mockImplementationOnce(() => { throw new Error('disk write failure'); }).mockImplementation(set);
    await expect(store.appendTurnAndUpdateConversation(makeTurn({ user: { role: 'user', content: 'image', images: [
        { ref: { assetId: 'asset', contentHash: 'a'.repeat(64) }, ordinal: 1, label: 'image' },
    ] } }), makeConversation({ turnCount: 1 }))).rejects.toThrow('disk write failure');
    expect((await store.getImageAsset('asset'))?.owners).toEqual([]);
    expect(await store.getTurns('conv-1')).toEqual([]);
    expect(await store.getConversation('conv-1')).toBeNull();
});
