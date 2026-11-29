import type { Vault } from "obsidian";
import { getVaultConfigDirStorageScope } from "../obsidian-paths";
import { getPlatformIDBKeyRange, getPlatformIndexedDB } from "../platform-dom";
import { cloneContextReductionReceipt } from "../pa/contracts/context-trace";
import { parseConversationSourceSelection, parseRunSourceSelection,
    type ChatSourceScope, type ConversationSourceSelection } from "../ai-services/chat-source-scope";
import { cloneChatHostProvenance, type ChatHostProvenance } from "../ai-services/chat-provenance";
import { cloneStoredWritingVersion, cloneWritingVersion, hashWritingText, writingSceneSchema, type WritingVersion } from "./writing-types";
import { cloneGenerationInputSnapshot } from "../ai-services/generation-input-snapshot";
import {
    cloneGeneratedImageVersion, cloneImageGenerationTask,
    type GeneratedImageVersion, type ImageGenerationTask,
} from "./image-generation-types";
import { cloneSaveReceipt, assertSaveReceiptUpdate, type SaveReceipt } from "./save-receipt-types";
import { cloneSourceRecord } from "../ai-services/source-store";
import { cloneRecordedInputLineage } from "../ai-services/input-lineage";
import { clonePageletChatAttachment } from "../ai-services/pagelet-handoff";
import { cloneActionStates, cloneActionStateBinding, boundActionStates,
    type PaAgentActionState, type PaAgentActionStateBinding } from '../ai-services/pa-agent-result-facts';
import {
    assertVaultObservationHistory,
    cloneVaultObservationEvidence,
    parseVaultObservationEvidence,
} from "../ai-services/vault-observation-evidence";
import {
    cloneMemoryManagementEvidence,
    parseMemoryManagementEvidence,
} from "../ai-services/memory-management-evidence";
import { hasForbiddenPersistedTextFields, validateSourceRefPathShape, type PersistedSourceRef } from '../pa/contracts/source-ref';
import { stableHash } from '../pa/helpers';
import { cloneImageAsset, cloneImageRef, cloneImageVariant, cloneMessageImages, imageTurnOwnerId, validateImagePath,
    type ImageAsset, type ImageAssetOwner, type ImageRef, type ImageVariantRecord,
    type MessageImage } from "./image-types";
import type {
    ChatContextUsedItem,
    ChatRuntimeWarning,
    ChatTurnMemoryMetadata,
    SourceRecord,
    TurnEndStatus,
    ChatWritingRecovery,
    ChatMessage,
} from "../ai-services/chat-types";
import { cloneThinkingExecutionSummary, type ThinkingDebugNodeRef, type ThinkingExecutionSummary } from "./execution-summary";
import {
    cloneCanvasArtifacts,
    parseCanvasArtifacts,
    type CanvasArtifactRecord,
    type CanvasArtifactUpdateBinding,
} from "./canvas/types";

export const CHAT_HISTORY_SCHEMA_VERSION = 2;
export const CHAT_HISTORY_IDB_VERSION = 4;
export const MAX_CONVERSATIONS = 50;

const CONVERSATIONS_STORE = "conversations";
const TURNS_STORE = "turns";
const METADATA_STORE = "metadata";
const DEBUG_DELETIONS_STORE = "debugDeletionOutbox";
const ASSETS_STORE = "assets";
const VARIANTS_STORE = "variants";
const WRITING_VERSIONS_STORE = "writingVersions";
const SAVE_RECEIPTS_STORE = "saveReceipts";
const IMAGE_GENERATION_TASKS_STORE = "imageGenerationTasks";
const GENERATED_IMAGE_VERSIONS_STORE = "generatedImageVersions";
const IMAGE_OPERATION_PREFIX = "image-operation:";
const ACTIVE_CONVERSATION_KEY = "active-conversation";
const SCHEMA_VERSION_KEY = "schema-version";
const PLUGIN_STORAGE_SCOPE = "personal-assistant-chat-history-v1";
const TURN_KEY_SEPARATOR = " ";
const TURN_INDEX_PAD_WIDTH = 10;

export interface ConversationImageAnchor { path: string; kind: 'logical_root' | 'existing_note'; }
export function cloneConversationImageAnchor(value: unknown): ConversationImageAnchor {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid conversation image anchor');
    const anchor = value as Record<string, unknown>;
    if ((anchor.kind !== 'logical_root' && anchor.kind !== 'existing_note')
        || Object.keys(anchor).some((key) => key !== 'path' && key !== 'kind')) throw new Error('Invalid conversation image anchor');
    const path = validateImagePath(anchor.path);
    if (anchor.kind === 'logical_root' && path !== 'PA Chat.md') throw new Error('Invalid logical conversation image anchor');
    return { path, kind: anchor.kind };
}

export interface PersistedConversation {
    id: string;
    title: string;
    createdAt: string;
    updatedAt: string;
    turnCount: number;
    preview: string;
    operationsSaveSuggestionState?: "offered" | "accepted" | "declined";
    imageAnchor?: ConversationImageAnchor;
    sourceSelection?: ConversationSourceSelection;
}

export interface PersistedChatMessage {
    pageletAttachment?: ChatMessage["pageletAttachment"];
    actionStates?: PaAgentActionState[];
    actionStateBinding?: PaAgentActionStateBinding;
    role: "user" | "assistant";
    content: string;
    canvasArtifacts?: CanvasArtifactRecord[];
    canvasArtifactsInvalid?: true;
    shareCardEligible?: boolean;
    sourceRecords?: SourceRecord[];
    runtimeWarnings?: ChatRuntimeWarning[];
    turnStatus?: TurnEndStatus;
    images?: MessageImage[];
    hostProvenance?: ChatHostProvenance;
    runSourceSelection?: import('../ai-services/chat-source-scope').RunSourceSelection;
    inputLineage?: import('../ai-services/input-lineage').InputLineage;
    writingVersionId?: string;
    writingAction?: ChatMessage["writingAction"];
    writingRecovery?: ChatWritingRecovery;
    agentExecution?: ChatMessage["agentExecution"];
    sourceDecision?: ChatMessage["sourceDecision"];
}

export interface PersistedTurn {
    conversationId: string;
    turnIndex: number;
    user: PersistedChatMessage;
    assistant: PersistedChatMessage;
    memoryMetadata?: ChatTurnMemoryMetadata;
    vaultObservationEvidence?: ChatTurnMemoryMetadata["vaultObservationEvidence"];
    vaultObservationContractVersion?: 1;
    vaultObservationEvidenceInvalid?: boolean;
    memoryManagementEvidence?: ChatTurnMemoryMetadata["memoryManagementEvidence"];
    memoryManagementContractVersion?: 1;
    memoryManagementEvidenceInvalid?: boolean;
    contextUsed?: ChatContextUsedItem[];
    activityDetails?: string[];
    executionSummary?: ThinkingExecutionSummary;
    providerReasoningObserved?: boolean;
}

export interface ChatHistoryStore {
    listDebugDeletions?(): Promise<ChatDebugDeletion[]>;
    acknowledgeDebugDeletion?(id: string): Promise<void>;
    onDebugDeletion?(listener: ChatDebugDeletionListener): () => void;
    initialize(): Promise<void>;

    listConversations(): Promise<PersistedConversation[]>;
    getConversation(id: string): Promise<PersistedConversation | null>;
    upsertConversation(conversation: PersistedConversation): Promise<void>;
    /** Atomically advances the latest committed choice, independent of turn writes. */
    updateConversationSourceSelection(id: string, scope: ChatSourceScope): Promise<ConversationSourceSelection | null>;
    deleteConversation(id: string): Promise<void>;
    renameConversationImageAnchors(oldPath: string, newPath: string): Promise<void>;

    getTurns(conversationId: string): Promise<PersistedTurn[]>;
    /** Patches an existing turn atomically; does not create a conversation, turn, or action. */
    updateActionStates(binding: PaAgentActionStateBinding,
        transform: (states: PaAgentActionState[]) => PaAgentActionState[], pendingRunId?: string): Promise<PaAgentActionState[] | undefined>;
    /** Patches only Canvas associations on the same original assistant message. */
    updateCanvasArtifacts(binding: CanvasArtifactUpdateBinding,
        transform: (records: CanvasArtifactRecord[]) => CanvasArtifactRecord[]): Promise<CanvasArtifactRecord[] | undefined>;
    appendTurn(turn: PersistedTurn): Promise<void>;
    appendTurnAndUpdateConversation(
        turn: PersistedTurn,
        conversation: PersistedConversation,
    ): Promise<void>;
    /** Revises the original existing turn; missing/replaced records are never recreated. */
    reviseTurn(turn: PersistedTurn, updatedAt: string): Promise<PersistedConversation | null>;
    /** Updates only elapsed time on an existing original turn with a summary. */
    updateExecutionElapsedMs(turn: PersistedTurn, elapsedMs: number): Promise<boolean>;
    /** Projects a Forget cleanup onto current summary references without replacing concurrent turn facts. */
    reviseDebugReferencesForForget?(
        claimId: string | undefined,
        findClearedReferences: (references: readonly ThinkingDebugNodeRef[]) => Promise<ReadonlySet<string>>,
    ): Promise<ChatDebugReferenceRevision>;
    deleteTurn(conversationId: string, turnIndex: number): Promise<void>;
    deleteTurnsForConversation(conversationId: string): Promise<void>;

    pruneOldConversations(maxConversations: number): Promise<string[]>;

    getActiveConversationId(): Promise<string | null>;
    setActiveConversationId(id: string | null): Promise<void>;

    getSchemaVersion(): Promise<number | null>;
    setSchemaVersion(version: number): Promise<void>;

    getImageAsset(id: string): Promise<ImageAsset | null>;
    listImageAssets(): Promise<ImageAsset[]>;
    /** Body-free source evidence for the exact current image; never reads generation prompts. */
    isGeneratedImageAtPath(path: string, byteHash: string): Promise<boolean>;
    /** State/path updates preserve the owners maintained by turn/save transactions. */
    putImageAsset(asset: ImageAsset): Promise<void>;
    updateImageAssetOwner(ref: ImageRef, owner: ImageAssetOwner, add: boolean): Promise<void>;
    getImageVariant(id: string): Promise<ImageVariantRecord | null>;
    listImageVariants(): Promise<ImageVariantRecord[]>;
    putImageVariant(variant: ImageVariantRecord, maxBytes: number, pinnedIds: readonly string[]): Promise<void>;
    clearImageVariants(assetId?: string): Promise<void>;
    getImageSetting<T>(key: string): Promise<T | null>;
    setImageSetting(key: string, value: unknown): Promise<void>;
    getWritingVersion(id: string): Promise<WritingVersion | null>;
    putWritingVersion(version: WritingVersion, assertSourceCurrent?: () => void): Promise<void>;
    listWritingVersions(conversationId: string): Promise<WritingVersion[]>;
    getSaveReceipt(id: string): Promise<SaveReceipt | null>;
    putSaveReceipt(receipt: SaveReceipt): Promise<void>;
    listSaveReceipts(writingVersionId?: string): Promise<SaveReceipt[]>;

    getImageGenerationTask(taskId: string): Promise<ImageGenerationTask | null>;
    getImageGenerationTaskByOperationId(operationId: string): Promise<ImageGenerationTask | null>;
    listImageGenerationTasks(conversationId?: string): Promise<ImageGenerationTask[]>;
    /** Forget private generation metadata for removed chat content; vault originals remain. */
    deleteImageGenerationTasks(conversationId: string, stableMessageId?: string): Promise<void>;
    /** New records reserve operationId; existing records require an exact revision. */
    putImageGenerationTask(task: ImageGenerationTask, expectedRevision?: number): Promise<void>;
    /** Only a successful durable prepared -> submitting claim authorizes a provider POST. */
    claimImageGenerationSubmission(taskId: string, expectedRevision: number, updatedAt: string): Promise<ImageGenerationTask | null>;
    getGeneratedImageVersion(versionId: string): Promise<GeneratedImageVersion | null>;
    listGeneratedImageVersions(taskId: string): Promise<GeneratedImageVersion[]>;
    putGeneratedImageVersion(version: GeneratedImageVersion, assertSourceCurrent?: () => void): Promise<void>;

    dispose(): Promise<void>;
}

/** Content-free intent committed atomically with the source deletion. */
export interface ChatDebugDeletion {
    id: string;
    conversationId: string;
    /** Real runtime IDs only; Chat pending placeholders are never included. */
    runtimeRunIds?: string[];
    /** Debug captures saved by the deleted Chat turns. */
    captureIds?: string[];
    /** Legacy pre-B-168 field, retained for acknowledged old outbox rows. */
    runIds?: string[];
    deletedAt: number;
    deleteConversation: boolean;
}

export interface ChatDebugReferenceRevision {
    references: number;
    removed: number;
}

type ChatDebugDeletionListener = (event: {
    conversationId: string; phase: "start" | "committed" | "failed";
}) => void;

let debugDeletionSequence = 0;
function createDebugDeletion(conversationId: string, turns: readonly PersistedTurn[], deleteConversation: boolean): ChatDebugDeletion {
    const runtimeRunIds = turns.map((turn) => turn.executionSummary?.runtimeRunId).filter((id): id is string => !!id);
    const captureIds = turns.map((turn) => turn.executionSummary?.debug?.captureId)
        .filter((id): id is string => !!id);
    return {
        id: `debug-delete:${Date.now()}:${++debugDeletionSequence}:${Math.random().toString(36).slice(2)}`,
        conversationId,
        ...(runtimeRunIds.length ? { runtimeRunIds: [...new Set(runtimeRunIds)] } : {}),
        ...(captureIds.length ? { captureIds: [...new Set(captureIds)] } : {}),
        deletedAt: Date.now(),
        deleteConversation,
    };
}

function debugReferenceKey(reference: ThinkingDebugNodeRef): string {
    return JSON.stringify([reference.captureId, reference.nodeId]);
}

function turnWithRevisedDebugReferences(
    turn: PersistedTurn,
    clearedReferences: ReadonlySet<string>,
): { turn: PersistedTurn; removed: number } {
    const debug = turn.executionSummary?.debug;
    if (!debug) return { turn, removed: 0 };
    const nodes = debug.nodes.filter(node => !clearedReferences.has(debugReferenceKey(node)));
    const removed = debug.nodes.length - nodes.length;
    if (removed === 0) return { turn, removed };
    return {
        turn: {
            ...turn,
            executionSummary: {
                ...turn.executionSummary!,
                debug: { ...debug, nodes },
            },
        },
        removed,
    };
}

class ChatDebugDeletionNotifications {
    private readonly debugDeletionListeners = new Set<ChatDebugDeletionListener>();

    onDebugDeletion(listener: ChatDebugDeletionListener): () => void {
        this.debugDeletionListeners.add(listener);
        return () => this.debugDeletionListeners.delete(listener);
    }

    protected async observeDeletion(conversationId: string, work: () => Promise<void>): Promise<void> {
        const notify = (phase: "start" | "committed" | "failed") => {
            for (const listener of this.debugDeletionListeners) {
                try { listener({ conversationId, phase }); } catch { /* Debug cannot prevent source deletion. */ }
            }
        };
        notify("start");
        try { await work(); notify("committed"); }
        catch (error) { notify("failed"); throw error; }
    }
}

export function buildTurnRecordKey(conversationId: string, turnIndex: number): string {
    return `${conversationId}${TURN_KEY_SEPARATOR}${padTurnIndex(turnIndex)}`;
}

function padTurnIndex(turnIndex: number): string {
    return Math.max(0, Math.floor(turnIndex)).toString().padStart(TURN_INDEX_PAD_WIDTH, "0");
}

function turnPrefix(conversationId: string): string {
    return `${conversationId}${TURN_KEY_SEPARATOR}`;
}

function turnUpperBound(conversationId: string): string {
    return `${conversationId}${String.fromCharCode(TURN_KEY_SEPARATOR.charCodeAt(0) + 1)}`;
}

export class MemoryChatHistoryStore extends ChatDebugDeletionNotifications implements ChatHistoryStore {
    private readonly debugDeletions = new Map<string, ChatDebugDeletion>();

    async listDebugDeletions(): Promise<ChatDebugDeletion[]> {
        return [...this.debugDeletions.values()].map((entry) => ({ ...entry, runIds: entry.runIds?.slice() }));
    }
    async acknowledgeDebugDeletion(id: string): Promise<void> { this.debugDeletions.delete(id); }
    private readonly conversations = new Map<string, PersistedConversation>();
    private readonly turns = new Map<string, PersistedTurn>();
    private activeConversationId: string | null = null;
    private schemaVersion: number | null = null;
    private readonly assets = new Map<string, ImageAsset>();
    private readonly variants = new Map<string, ImageVariantRecord>();
    private readonly imageSettings = new Map<string, unknown>();
    private readonly writingVersions = new Map<string, WritingVersion>();
    private readonly saveReceipts = new Map<string, SaveReceipt>();
    private readonly imageGenerationTasks = new Map<string, ImageGenerationTask>();
    private readonly imageOperations = new Map<string, string>();
    private readonly generatedImageVersions = new Map<string, GeneratedImageVersion>();
    private readonly prunableWritingVersions = new Set<string>();

    async initialize(): Promise<void> {
        // Memory store is ready immediately.
    }

    async listConversations(): Promise<PersistedConversation[]> {
        return Array.from(this.conversations.values()).map(cloneConversation);
    }

    async getConversation(id: string): Promise<PersistedConversation | null> {
        const value = this.conversations.get(id);
        return value ? cloneConversation(value) : null;
    }

    async upsertConversation(conversation: PersistedConversation): Promise<void> {
        this.conversations.set(conversation.id, preserveConversationAnchor(conversation, this.conversations.get(conversation.id)));
    }

    async updateConversationSourceSelection(id: string, scope: ChatSourceScope): Promise<ConversationSourceSelection | null> {
        const previous = this.conversations.get(id);
        if (!previous) return null;
        const revision = (parseConversationSourceSelection(previous.sourceSelection)?.revision ?? 0) + 1;
        const selection: ConversationSourceSelection = { schemaVersion: 1, scope, revision, basis: 'user' };
        this.conversations.set(id, { ...cloneConversation(previous), sourceSelection: selection });
        return { ...selection };
    }

    async renameConversationImageAnchors(oldPath: string, newPath: string): Promise<void> {
        validateImagePath(oldPath); validateImagePath(newPath);
        for (const [id, conversation] of this.conversations) this.conversations.set(id, renameConversationAnchor(conversation, oldPath, newPath));
    }

    async deleteConversation(id: string): Promise<void> {
        await this.observeDeletion(id, async () => {
            const deletion = createDebugDeletion(id, await this.getTurns(id), true);
            await this.deleteTurnsForConversation(id);
            this.conversations.delete(id);
            if (this.activeConversationId === id) this.activeConversationId = null;
            this.debugDeletions.set(deletion.id, deletion);
        });
    }

    async getTurns(conversationId: string): Promise<PersistedTurn[]> {
        const lower = turnPrefix(conversationId);
        const upper = turnUpperBound(conversationId);
        const matched: PersistedTurn[] = [];
        for (const [key, turn] of this.turns) {
            if (key >= lower && key < upper) {
                matched.push(cloneTurn(turn, true));
            }
        }
        matched.sort((a, b) => a.turnIndex - b.turnIndex);
        return matched;
    }

    async appendTurn(turn: PersistedTurn): Promise<void> {
        this.commitTurn(turn);
    }

    async updateActionStates(binding: PaAgentActionStateBinding,
        transform: (states: PaAgentActionState[]) => PaAgentActionState[], pendingRunId?: string): Promise<PaAgentActionState[] | undefined> {
        const key = buildTurnRecordKey(binding.conversationId, binding.turnIndex);
        const turn = this.turns.get(key);
        if (!turn || (pendingRunId
            ? turn.assistant.agentExecution?.runId !== pendingRunId || turn.assistant.agentExecution.state !== 'running'
            : !sameActionStateBinding(turn.assistant.actionStateBinding, binding))) return undefined;
        const current = boundActionStates(turn.assistant.actionStates, binding, binding.conversationId, binding.turnIndex);
        const states = mergeLatestActionStates(current, transform(cloneActionStates(current)));
        if (!states.every(state => state.origin.runId === binding.runId && state.origin.turnId === binding.turnId)) {
            throw new Error('Action state belongs to a different turn.');
        }
        this.turns.set(key, { ...turn, assistant: { ...turn.assistant, actionStateBinding: { ...binding }, actionStates: states } });
        return cloneActionStates(states);
    }

    async updateCanvasArtifacts(binding: CanvasArtifactUpdateBinding,
        transform: (records: CanvasArtifactRecord[]) => CanvasArtifactRecord[]): Promise<CanvasArtifactRecord[] | undefined> {
        const key = buildTurnRecordKey(binding.conversationId, binding.turnIndex);
        const turn = this.turns.get(key);
        if (!turn || !sameCanvasArtifactMessage(turn, binding)) return undefined;
        const current = confirmedCanvasArtifacts(turn.assistant);
        const records = cloneCanvasArtifacts(transform(cloneCanvasArtifacts(current)));
        const assistant = { ...turn.assistant };
        delete assistant.canvasArtifactsInvalid;
        this.turns.set(key, { ...turn, assistant: { ...assistant, canvasArtifacts: records } });
        return cloneCanvasArtifacts(records);
    }

    private commitTurn(turn: PersistedTurn): void {
        const copy = cloneTurn(turn);
        preserveLatestActionStates(copy, this.turns.get(buildTurnRecordKey(turn.conversationId, turn.turnIndex)));
        preserveLatestCanvasArtifacts(copy, this.turns.get(buildTurnRecordKey(turn.conversationId, turn.turnIndex)));
        assertTurnWritingVersions(copy, (id) => this.writingVersions.get(id));
        const assets = applyTurnAssetOwners([...this.assets.values()], copy);
        for (const asset of assets) this.assets.set(asset.id, asset);
        this.turns.set(buildTurnRecordKey(turn.conversationId, turn.turnIndex), copy);
    }

    async appendTurnAndUpdateConversation(
        turn: PersistedTurn,
        conversation: PersistedConversation,
    ): Promise<void> {
        const copy = preserveConversationAnchor(conversation, this.conversations.get(conversation.id));
        this.commitTurn(turn);
        this.conversations.set(copy.id, copy);
    }

    async reviseTurn(turn: PersistedTurn, updatedAt: string): Promise<PersistedConversation | null> {
        const copy = cloneTurn(turn);
        const conversation = this.conversations.get(copy.conversationId);
        const previous = this.turns.get(buildTurnRecordKey(copy.conversationId, copy.turnIndex));
        if (!conversation || !previous || !sameOriginalTurn(copy, previous)) return null;
        preserveLatestExecutionDetails(copy, previous);
        this.commitTurn(copy);
        const updated = { ...conversation, updatedAt };
        this.conversations.set(updated.id, updated);
        return cloneConversation(updated);
    }

    async updateExecutionElapsedMs(turn: PersistedTurn, elapsedMs: number): Promise<boolean> {
        assertExecutionElapsedMs(elapsedMs);
        const key = buildTurnRecordKey(turn.conversationId, turn.turnIndex);
        const previous = this.turns.get(key);
        if (!previous || !sameOriginalTurn(turn, previous) || !previous.executionSummary) return false;
        this.turns.set(key, { ...previous, executionSummary: { ...previous.executionSummary, elapsedMs } });
        return true;
    }

    async reviseDebugReferencesForForget(
        _claimId: string | undefined,
        findClearedReferences: (references: readonly ThinkingDebugNodeRef[]) => Promise<ReadonlySet<string>>,
    ): Promise<ChatDebugReferenceRevision> {
        const references = [...this.turns.values()]
            .flatMap(turn => turn.executionSummary?.debug?.nodes ?? []);
        const clearedReferences = await findClearedReferences(references);
        let removed = 0;
        for (const [key, current] of Array.from(this.turns.entries())) {
            const revision = turnWithRevisedDebugReferences(current, clearedReferences);
            if (revision.removed === 0) continue;
            this.turns.set(key, revision.turn);
            removed += revision.removed;
        }
        return { references: references.length, removed };
    }

    async deleteTurn(conversationId: string, turnIndex: number): Promise<void> {
        await this.observeDeletion(conversationId, async () => {
            const turn = this.turns.get(buildTurnRecordKey(conversationId, turnIndex));
            const deletion = createDebugDeletion(conversationId, turn ? [turn] : [], false);
            const messageId = turn?.user.hostProvenance?.messageId;
            if (messageId) this.removeImageTasks(conversationId, messageId);
            this.turns.delete(buildTurnRecordKey(conversationId, turnIndex));
            this.releaseTurnOwners(new Set([imageTurnOwnerId(conversationId, turnIndex)]));
            this.pruneWriting(conversationId, turnIndex);
            this.debugDeletions.set(deletion.id, deletion);
        });
    }

    async deleteTurnsForConversation(conversationId: string): Promise<void> {
        await this.observeDeletion(conversationId, async () => {
            const deletion = createDebugDeletion(conversationId, await this.getTurns(conversationId), false);
            this.removeImageTasks(conversationId);
            const lower = turnPrefix(conversationId);
            const upper = turnUpperBound(conversationId);
            const owners = new Set<string>();
            for (const [key, turn] of Array.from(this.turns.entries())) {
                if (key >= lower && key < upper) {
                    owners.add(imageTurnOwnerId(conversationId, turn.turnIndex));
                    this.turns.delete(key);
                }
            }
            this.releaseTurnOwners(owners);
            this.pruneWriting(conversationId);
            this.debugDeletions.set(deletion.id, deletion);
        });
    }

    async pruneOldConversations(maxConversations: number): Promise<string[]> {
        if (this.conversations.size <= maxConversations) return [];
        const sorted = Array.from(this.conversations.values()).sort(
            (a, b) => a.updatedAt.localeCompare(b.updatedAt),
        );
        const removeCount = sorted.length - maxConversations;
        const removed: string[] = [];
        for (let i = 0; i < removeCount; i++) {
            const id = sorted[i].id;
            await this.deleteConversation(id);
            removed.push(id);
        }
        return removed;
    }

    async getActiveConversationId(): Promise<string | null> {
        return this.activeConversationId;
    }

    async setActiveConversationId(id: string | null): Promise<void> {
        this.activeConversationId = id;
    }

    async getSchemaVersion(): Promise<number | null> {
        return this.schemaVersion;
    }

    async setSchemaVersion(version: number): Promise<void> {
        this.schemaVersion = version;
    }

    async getImageAsset(id: string): Promise<ImageAsset | null> {
        const value = this.assets.get(id);
        return value ? cloneImageAsset(value) : null;
    }

    async listImageAssets(): Promise<ImageAsset[]> { return [...this.assets.values()].map(cloneImageAsset); }

    async isGeneratedImageAtPath(path: string, byteHash: string): Promise<boolean> {
        return hasSavedGeneratedImageAtPath(this.assets.values(), this.imageGenerationTasks.values(), path, byteHash);
    }

    async putImageAsset(asset: ImageAsset): Promise<void> {
        const copy = cloneImageAsset(asset);
        assertAssetIdentity(this.assets.get(copy.id), copy);
        copy.owners = this.assets.get(copy.id)?.owners.map((owner) => ({ ...owner })) ?? [];
        this.assets.set(copy.id, copy);
    }

    async updateImageAssetOwner(ref: ImageRef, owner: ImageAssetOwner, add: boolean): Promise<void> {
        const current = requireImageAsset(this.assets.get(ref.assetId), ref);
        this.assets.set(current.id, changeAssetOwner(current, owner, add));
    }

    async getImageVariant(id: string): Promise<ImageVariantRecord | null> {
        const value = this.variants.get(id);
        return value ? cloneImageVariant(value) : null;
    }

    async listImageVariants(): Promise<ImageVariantRecord[]> { return [...this.variants.values()].map(cloneImageVariant); }

    async putImageVariant(variant: ImageVariantRecord, maxBytes: number, pinnedIds: readonly string[]): Promise<void> {
        const copy = cloneImageVariant(variant);
        requireImageAsset(this.assets.get(copy.assetId), { assetId: copy.assetId, contentHash: copy.contentHash });
        const remove = variantEvictions([...this.variants.values()], copy, maxBytes, pinnedIds);
        for (const id of remove) this.variants.delete(id);
        this.variants.set(copy.id, copy);
    }

    async clearImageVariants(assetId?: string): Promise<void> {
        for (const [id, variant] of this.variants) if (!assetId || variant.assetId === assetId) this.variants.delete(id);
    }

    async getImageSetting<T>(key: string): Promise<T | null> {
        const value = this.imageSettings.get(key);
        return value === undefined ? null : JSON.parse(JSON.stringify(value)) as T;
    }
    async setImageSetting(key: string, value: unknown): Promise<void> {
        this.imageSettings.set(key, JSON.parse(JSON.stringify(value)));
    }

    async getWritingVersion(id: string): Promise<WritingVersion | null> {
        const value = this.writingVersions.get(id); return value ? cloneStoredWritingVersion(value) : null;
    }
    async listWritingVersions(conversationId: string): Promise<WritingVersion[]> {
        return [...this.writingVersions.values()].filter((v) => v.conversationId === conversationId).map(cloneStoredWritingVersion);
    }
    async putWritingVersion(version: WritingVersion, assertSourceCurrent?: () => void): Promise<void> {
        const copy = cloneWritingVersion(version);
        if (await hashWritingText(copy.text) !== copy.textHash) throw new Error('Writing text hash mismatch');
        assertWritingVersionUpdate(this.writingVersions.get(copy.id), copy);
        assertWritingParent(copy, copy.parentVersionId ? this.writingVersions.get(copy.parentVersionId) : undefined);
        const changed = addImageOwners([...this.assets.values()], copy.associatedImages.map((i) => i.ref), { kind: 'writing', id: copy.id });
        assertSourceCurrent?.();
        for (const asset of changed) this.assets.set(asset.id, asset);
        this.writingVersions.set(copy.id, copy);
    }
    async getSaveReceipt(id: string): Promise<SaveReceipt | null> {
        const value = this.saveReceipts.get(id); return value ? cloneSaveReceipt(value) : null;
    }
    async listSaveReceipts(writingVersionId?: string): Promise<SaveReceipt[]> {
        return [...this.saveReceipts.values()].filter((r) => !writingVersionId || r.writingVersionId === writingVersionId).map(cloneSaveReceipt);
    }
    async putSaveReceipt(receipt: SaveReceipt): Promise<void> {
        const copy = cloneSaveReceipt(receipt), old = this.saveReceipts.get(copy.id);
        if (old) assertSaveReceiptUpdate(old, copy);
        assertReceiptVersion(copy, this.writingVersions.get(copy.writingVersionId));
        const changed = addImageOwners([...this.assets.values()], copy.attachments.map((a) => a.ref), { kind: 'save', id: copy.id });
        for (const asset of changed) this.assets.set(asset.id, asset);
        this.saveReceipts.set(copy.id, copy);
        if (copy.state === 'completed' && this.prunableWritingVersions.has(copy.writingVersionId)) {
            const version = this.writingVersions.get(copy.writingVersionId)!;
            this.pruneWriting(version.conversationId, version.turnIndex);
        }
    }

    async getImageGenerationTask(taskId: string): Promise<ImageGenerationTask | null> {
        const value = this.imageGenerationTasks.get(taskId);
        return value ? cloneImageGenerationTask(value) : null;
    }
    async getImageGenerationTaskByOperationId(operationId: string): Promise<ImageGenerationTask | null> {
        const taskId = this.imageOperations.get(operationId);
        const task = taskId ? await this.getImageGenerationTask(taskId) : null;
        if (taskId && task?.operationId !== operationId) throw new Error('Image operation binding is inconsistent.');
        return task;
    }
    async listImageGenerationTasks(conversationId?: string): Promise<ImageGenerationTask[]> {
        return [...this.imageGenerationTasks.values()].filter((task) => !conversationId || task.conversationId === conversationId)
            .map(cloneImageGenerationTask);
    }
    async putImageGenerationTask(task: ImageGenerationTask, expectedRevision?: number): Promise<void> {
        const copy = cloneImageGenerationTask(task), previous = this.imageGenerationTasks.get(copy.taskId);
        if (!this.conversations.has(copy.conversationId)) throw new Error('Image generation conversation is unavailable.');
        assertImageGenerationTaskUpdate(previous, copy, expectedRevision);
        const occupied = this.imageOperations.get(copy.operationId);
        if (occupied && occupied !== copy.taskId) throw new Error('Image operation is already registered.');
        if (occupied && !previous) throw new Error('Image operation binding has no task.');
        this.imageGenerationTasks.set(copy.taskId, copy);
        this.imageOperations.set(copy.operationId, copy.taskId);
    }
    async claimImageGenerationSubmission(taskId: string, expectedRevision: number, updatedAt: string): Promise<ImageGenerationTask | null> {
        const previous = this.imageGenerationTasks.get(taskId);
        if (!previous || previous.revision !== expectedRevision || previous.state !== 'prepared') return null;
        const next = cloneImageGenerationTask({ ...previous, revision: previous.revision + 1, state: 'submitting', updatedAt });
        assertImageGenerationTaskUpdate(previous, next, expectedRevision, true);
        this.imageGenerationTasks.set(taskId, next);
        return cloneImageGenerationTask(next);
    }
    async getGeneratedImageVersion(versionId: string): Promise<GeneratedImageVersion | null> {
        const value = this.generatedImageVersions.get(versionId);
        return value ? cloneGeneratedImageVersion(value) : null;
    }
    async listGeneratedImageVersions(taskId: string): Promise<GeneratedImageVersion[]> {
        return [...this.generatedImageVersions.values()].filter((version) => version.taskId === taskId).map(cloneGeneratedImageVersion);
    }
    async putGeneratedImageVersion(version: GeneratedImageVersion, assertSourceCurrent?: () => void): Promise<void> {
        const copy = cloneGeneratedImageVersion(version), previous = this.generatedImageVersions.get(copy.versionId);
        assertGeneratedImageVersion(copy, this.imageGenerationTasks.get(copy.taskId), previous,
            [...this.generatedImageVersions.values()]);
        assertSourceCurrent?.();
        this.generatedImageVersions.set(copy.versionId, copy);
    }

    async deleteImageGenerationTasks(conversationId: string, stableMessageId?: string): Promise<void> {
        this.removeImageTasks(conversationId, stableMessageId);
    }

    private removeImageTasks(conversationId: string, stableMessageId?: string): void {
        for (const [taskId, task] of this.imageGenerationTasks) {
            if (task.conversationId !== conversationId
                || (stableMessageId && task.stableMessageId !== stableMessageId)) continue;
            this.imageGenerationTasks.delete(taskId);
            this.imageOperations.delete(task.operationId);
            for (const [versionId, version] of this.generatedImageVersions) {
                if (version.taskId === taskId) this.generatedImageVersions.delete(versionId);
            }
        }
    }

    private releaseTurnOwners(ids: Set<string>): void {
        for (const [id, asset] of this.assets) {
            this.assets.set(id, { ...asset, owners: asset.owners.filter((owner) => owner.kind !== "turn" || !ids.has(owner.id)) });
        }
    }

    private pruneWriting(conversationId: string, turnIndex?: number): void {
        const recoveryPins = [...this.turns.values()].flatMap((turn) => [turn.user.writingRecovery?.parentVersionId,
            turn.assistant.writingRecovery?.parentVersionId,
            ...(['running', 'interrupted'].includes(turn.assistant.agentExecution?.state ?? '')
                ? [turn.user.writingAction?.parentVersionId] : [])])
            .filter((id): id is string => !!id);
        const plan = writingPrunePlan([...this.writingVersions.values()], [...this.saveReceipts.values()], conversationId, turnIndex,
            recoveryPins, this.prunableWritingVersions);
        for (const id of plan.candidates) this.prunableWritingVersions.add(id);
        for (const id of plan.versions) { this.writingVersions.delete(id); this.prunableWritingVersions.delete(id); }
        for (const id of plan.receipts) this.saveReceipts.delete(id);
        for (const [id, asset] of this.assets) this.assets.set(id, { ...asset, owners: asset.owners.filter((owner) =>
            !(owner.kind === 'writing' && plan.versions.has(owner.id)) && !(owner.kind === 'save' && plan.receipts.has(owner.id))) });
    }

    async dispose(): Promise<void> {
        // Nothing to close.
    }
}

export class IndexedDbChatHistoryStore extends ChatDebugDeletionNotifications implements ChatHistoryStore {
    private db: IDBDatabase | null = null;
    private initializing: Promise<void> | null = null;
    private generation = 0;

    constructor(private readonly dbName: string, private readonly indexedDb: IDBFactory) { super(); }

    async listDebugDeletions(): Promise<ChatDebugDeletion[]> {
        return requestToPromise<ChatDebugDeletion[]>(this.getStore(DEBUG_DELETIONS_STORE, "readonly").getAll());
    }
    async acknowledgeDebugDeletion(id: string): Promise<void> {
        await this.writeTransaction([DEBUG_DELETIONS_STORE], async (tx) => {
            tx.objectStore(DEBUG_DELETIONS_STORE).delete(id);
        });
    }

    async initialize(): Promise<void> {
        if (this.db) return;
        if (!this.initializing) {
            const generation = this.generation;
            this.initializing = this.openDatabase()
                .then((db) => {
                    if (this.generation !== generation) { db.close(); throw new Error("Chat history initialization was cancelled."); }
                    this.db = db;
                })
                .catch((error) => {
                    if (this.generation === generation) this.initializing = null;
                    throw error;
                });
        }
        await this.initializing;
    }

    async listConversations(): Promise<PersistedConversation[]> {
        const store = this.getStore(CONVERSATIONS_STORE, "readonly");
        const records = await requestToPromise<PersistedConversation[]>(store.getAll());
        return records.map(cloneConversation);
    }

    async getConversation(id: string): Promise<PersistedConversation | null> {
        const store = this.getStore(CONVERSATIONS_STORE, "readonly");
        const record = await requestToPromise<PersistedConversation | undefined>(store.get(id));
        return record ? cloneConversation(record) : null;
    }

    async upsertConversation(conversation: PersistedConversation): Promise<void> {
        const copy = cloneConversation(conversation);
        await this.writeTransaction([CONVERSATIONS_STORE], async (tx) => {
            const store = tx.objectStore(CONVERSATIONS_STORE);
            const previous = await requestToPromise<PersistedConversation | undefined>(store.get(copy.id));
            store.put(preserveConversationAnchor(copy, previous));
        });
    }

    async updateConversationSourceSelection(id: string, scope: ChatSourceScope): Promise<ConversationSourceSelection | null> {
        let committed: ConversationSourceSelection | null = null;
        await this.writeTransaction([CONVERSATIONS_STORE], async (tx) => {
            const store = tx.objectStore(CONVERSATIONS_STORE);
            const previous = await requestToPromise<PersistedConversation | undefined>(store.get(id));
            if (!previous) return;
            const revision = (parseConversationSourceSelection(previous.sourceSelection)?.revision ?? 0) + 1;
            const selection: ConversationSourceSelection = { schemaVersion: 1, scope, revision, basis: 'user' };
            store.put({ ...cloneConversation(previous), sourceSelection: selection });
            committed = { ...selection };
        });
        return committed;
    }

    async deleteConversation(id: string): Promise<void> {
        await this.observeDeletion(id, () => this.writeTransaction([DEBUG_DELETIONS_STORE, CONVERSATIONS_STORE, METADATA_STORE, TURNS_STORE, ASSETS_STORE, WRITING_VERSIONS_STORE,
            SAVE_RECEIPTS_STORE, IMAGE_GENERATION_TASKS_STORE, GENERATED_IMAGE_VERSIONS_STORE], async (transaction) => {
            await this.removeImageTasks(transaction, id);
            await this.removeTurns(transaction, id);
            transaction.objectStore(CONVERSATIONS_STORE).delete(id);
            const metadataStore = transaction.objectStore(METADATA_STORE);
            const entry = await requestToPromise<{ key: string; value: string | null } | undefined>(metadataStore.get(ACTIVE_CONVERSATION_KEY));
            if (entry?.value === id) metadataStore.delete(ACTIVE_CONVERSATION_KEY);
            transaction.objectStore(DEBUG_DELETIONS_STORE).put(createDebugDeletion(id, [], true));
        }));
    }

    async renameConversationImageAnchors(oldPath: string, newPath: string): Promise<void> {
        validateImagePath(oldPath); validateImagePath(newPath);
        await this.writeTransaction([CONVERSATIONS_STORE], async (tx) => {
            const store = tx.objectStore(CONVERSATIONS_STORE);
            for (const conversation of await requestToPromise<PersistedConversation[]>(store.getAll())) {
                const next = renameConversationAnchor(conversation, oldPath, newPath);
                if (next.imageAnchor?.path !== conversation.imageAnchor?.path) store.put(next);
            }
        });
    }

    async getTurns(conversationId: string): Promise<PersistedTurn[]> {
        const store = this.getStore(TURNS_STORE, "readonly");
        const range = makeIDBKeyRange().bound(turnPrefix(conversationId), turnUpperBound(conversationId), false, true);
        const records = await requestToPromise<Array<TurnRecord>>(store.getAll(range));
        return records
            .map((record) => cloneTurn(record.turn, true))
            .sort((a, b) => a.turnIndex - b.turnIndex);
    }

    async appendTurn(turn: PersistedTurn): Promise<void> {
        const copy = cloneTurn(turn);
        await this.writeTransaction([TURNS_STORE, ASSETS_STORE, WRITING_VERSIONS_STORE], (transaction) => this.writeTurn(transaction, copy));
    }

    async updateActionStates(binding: PaAgentActionStateBinding,
        transform: (states: PaAgentActionState[]) => PaAgentActionState[], pendingRunId?: string): Promise<PaAgentActionState[] | undefined> {
        let result: PaAgentActionState[] | undefined;
        await this.writeTransaction([TURNS_STORE], async transaction => {
            const store = transaction.objectStore(TURNS_STORE);
            const key = buildTurnRecordKey(binding.conversationId, binding.turnIndex);
            const record = await requestToPromise<TurnRecord | undefined>(store.get(key));
            if (!record || (pendingRunId
                ? record.turn.assistant.agentExecution?.runId !== pendingRunId || record.turn.assistant.agentExecution.state !== 'running'
                : !sameActionStateBinding(record.turn.assistant.actionStateBinding, binding))) return;
            const current = boundActionStates(record.turn.assistant.actionStates, binding, binding.conversationId, binding.turnIndex);
            const states = mergeLatestActionStates(current, transform(cloneActionStates(current)));
            if (!states.every(state => state.origin.runId === binding.runId && state.origin.turnId === binding.turnId)) {
                throw new Error('Action state belongs to a different turn.');
            }
            store.put({ key, turn: { ...record.turn, assistant: { ...record.turn.assistant,
                actionStateBinding: { ...binding }, actionStates: states } } } satisfies TurnRecord);
            result = cloneActionStates(states);
        });
        return result;
    }

    async updateCanvasArtifacts(binding: CanvasArtifactUpdateBinding,
        transform: (records: CanvasArtifactRecord[]) => CanvasArtifactRecord[]): Promise<CanvasArtifactRecord[] | undefined> {
        let result: CanvasArtifactRecord[] | undefined;
        await this.writeTransaction([TURNS_STORE], async transaction => {
            const store = transaction.objectStore(TURNS_STORE);
            const key = buildTurnRecordKey(binding.conversationId, binding.turnIndex);
            const record = await requestToPromise<TurnRecord | undefined>(store.get(key));
            if (!record || !sameCanvasArtifactMessage(record.turn, binding)) return;
            const current = confirmedCanvasArtifacts(record.turn.assistant);
            const records = cloneCanvasArtifacts(transform(cloneCanvasArtifacts(current)));
            const assistant = { ...record.turn.assistant };
            delete assistant.canvasArtifactsInvalid;
            store.put({ key, turn: { ...record.turn,
                assistant: { ...assistant, canvasArtifacts: records } } } satisfies TurnRecord);
            result = cloneCanvasArtifacts(records);
        });
        return result;
    }

    async appendTurnAndUpdateConversation(
        turn: PersistedTurn,
        conversation: PersistedConversation,
    ): Promise<void> {
        const copy = cloneTurn(turn);
        const conversationCopy = cloneConversation(conversation);
        await this.writeTransaction([TURNS_STORE, CONVERSATIONS_STORE, ASSETS_STORE, WRITING_VERSIONS_STORE], async (transaction) => {
            await this.writeTurn(transaction, copy);
            const store = transaction.objectStore(CONVERSATIONS_STORE);
            const previous = await requestToPromise<PersistedConversation | undefined>(store.get(conversationCopy.id));
            store.put(preserveConversationAnchor(conversationCopy, previous));
        });
    }

    async reviseTurn(turn: PersistedTurn, updatedAt: string): Promise<PersistedConversation | null> {
        const copy = cloneTurn(turn);
        let updated: PersistedConversation | null = null;
        await this.writeTransaction([TURNS_STORE, CONVERSATIONS_STORE, ASSETS_STORE, WRITING_VERSIONS_STORE], async transaction => {
            const conversationStore = transaction.objectStore(CONVERSATIONS_STORE);
            const conversation = await requestToPromise<PersistedConversation | undefined>(conversationStore.get(copy.conversationId));
            const previous = await requestToPromise<TurnRecord | undefined>(transaction.objectStore(TURNS_STORE)
                .get(buildTurnRecordKey(copy.conversationId, copy.turnIndex)));
            if (!conversation || !previous || !sameOriginalTurn(copy, previous.turn)) return;
            preserveLatestExecutionDetails(copy, previous.turn);
            await this.writeTurn(transaction, copy);
            updated = { ...conversation, updatedAt };
            conversationStore.put(updated);
        });
        return updated ? cloneConversation(updated) : null;
    }

    async updateExecutionElapsedMs(turn: PersistedTurn, elapsedMs: number): Promise<boolean> {
        assertExecutionElapsedMs(elapsedMs);
        let updated = false;
        await this.writeTransaction([TURNS_STORE], async transaction => {
            const store = transaction.objectStore(TURNS_STORE);
            const key = buildTurnRecordKey(turn.conversationId, turn.turnIndex);
            const previous = await requestToPromise<TurnRecord | undefined>(store.get(key));
            if (!previous || !sameOriginalTurn(turn, previous.turn) || !previous.turn.executionSummary) return;
            store.put({ key, turn: { ...previous.turn,
                executionSummary: { ...previous.turn.executionSummary, elapsedMs } } } satisfies TurnRecord);
            updated = true;
        });
        return updated;
    }

    async reviseDebugReferencesForForget(
        _claimId: string | undefined,
        findClearedReferences: (references: readonly ThinkingDebugNodeRef[]) => Promise<ReadonlySet<string>>,
    ): Promise<ChatDebugReferenceRevision> {
        const currentRecords = await requestToPromise<TurnRecord[]>(
            this.getStore(TURNS_STORE, "readonly").getAll());
        const references = currentRecords
            .map(({ turn }) => turn)
            .flatMap(turn => turn.executionSummary?.debug?.nodes ?? []);
        const clearedReferences = await findClearedReferences(references);
        let removed = 0;
        await this.writeTransaction([TURNS_STORE], async transaction => {
            const store = transaction.objectStore(TURNS_STORE);
            const records = await requestToPromise<TurnRecord[]>(store.getAll());
            for (const record of records) {
                const revision = turnWithRevisedDebugReferences(record.turn, clearedReferences);
                if (revision.removed === 0) continue;
                store.put({ key: record.key, turn: revision.turn } satisfies TurnRecord);
                removed += revision.removed;
            }
        });
        return { references: references.length, removed };
    }

    async deleteTurn(conversationId: string, turnIndex: number): Promise<void> {
        await this.observeDeletion(conversationId, () => this.writeTransaction([DEBUG_DELETIONS_STORE, TURNS_STORE, ASSETS_STORE, WRITING_VERSIONS_STORE, SAVE_RECEIPTS_STORE, METADATA_STORE,
            IMAGE_GENERATION_TASKS_STORE, GENERATED_IMAGE_VERSIONS_STORE], async (transaction) => {
            const key = buildTurnRecordKey(conversationId, turnIndex);
            const record = await requestToPromise<TurnRecord | undefined>(transaction.objectStore(TURNS_STORE).get(key));
            const messageId = record?.turn.user.hostProvenance?.messageId;
            if (messageId) await this.removeImageTasks(transaction, conversationId, messageId);
            await this.removeTurnOwners(transaction, new Set([imageTurnOwnerId(conversationId, turnIndex)]));
            transaction.objectStore(TURNS_STORE).delete(key);
            await this.pruneWriting(transaction, conversationId, turnIndex);
            transaction.objectStore(DEBUG_DELETIONS_STORE).put(createDebugDeletion(conversationId, record ? [record.turn] : [], false));
        }));
    }

    async deleteTurnsForConversation(conversationId: string): Promise<void> {
        await this.observeDeletion(conversationId, () => this.writeTransaction([DEBUG_DELETIONS_STORE, TURNS_STORE, ASSETS_STORE, WRITING_VERSIONS_STORE, SAVE_RECEIPTS_STORE,
            METADATA_STORE, IMAGE_GENERATION_TASKS_STORE, GENERATED_IMAGE_VERSIONS_STORE], async (transaction) => {
            const range = makeIDBKeyRange().bound(turnPrefix(conversationId), turnUpperBound(conversationId), false, true);
            const records = await requestToPromise<TurnRecord[]>(transaction.objectStore(TURNS_STORE).getAll(range));
            await this.removeImageTasks(transaction, conversationId);
            await this.removeTurns(transaction, conversationId);
            transaction.objectStore(DEBUG_DELETIONS_STORE).put(createDebugDeletion(conversationId, records.map(({ turn }) => turn), false));
        }));
    }

    async pruneOldConversations(maxConversations: number): Promise<string[]> {
        const conversations = await this.listConversations();
        if (conversations.length <= maxConversations) return [];
        const sorted = [...conversations].sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
        const toRemove = sorted.slice(0, sorted.length - maxConversations);
        const removed: string[] = [];
        for (const conversation of toRemove) {
            await this.deleteConversation(conversation.id);
            removed.push(conversation.id);
        }
        return removed;
    }

    async getActiveConversationId(): Promise<string | null> {
        const entry = await this.getMetadataEntry<string | null>(ACTIVE_CONVERSATION_KEY);
        return typeof entry === "string" ? entry : null;
    }

    async setActiveConversationId(id: string | null): Promise<void> {
        const transaction = this.getTransaction(METADATA_STORE, "readwrite");
        const store = transaction.objectStore(METADATA_STORE);
        if (id === null) {
            store.delete(ACTIVE_CONVERSATION_KEY);
        } else {
            store.put({ key: ACTIVE_CONVERSATION_KEY, value: id });
        }
        await transactionDone(transaction);
    }

    async getSchemaVersion(): Promise<number | null> {
        const entry = await this.getMetadataEntry<number>(SCHEMA_VERSION_KEY);
        return typeof entry === "number" ? entry : null;
    }

    async setSchemaVersion(version: number): Promise<void> {
        const transaction = this.getTransaction(METADATA_STORE, "readwrite");
        transaction.objectStore(METADATA_STORE).put({ key: SCHEMA_VERSION_KEY, value: version });
        await transactionDone(transaction);
    }

    async getImageAsset(id: string): Promise<ImageAsset | null> {
        const value = await requestToPromise<unknown>(this.getStore(ASSETS_STORE, "readonly").get(id));
        return value === undefined ? null : cloneImageAsset(value);
    }
    async listImageAssets(): Promise<ImageAsset[]> {
        return (await requestToPromise<unknown[]>(this.getStore(ASSETS_STORE, "readonly").getAll())).map(cloneImageAsset);
    }
    async isGeneratedImageAtPath(path: string, byteHash: string): Promise<boolean> {
        const transaction = this.getTransaction([ASSETS_STORE, IMAGE_GENERATION_TASKS_STORE], "readonly");
        const [assets, tasks] = await Promise.all([
            requestToPromise<unknown[]>(transaction.objectStore(ASSETS_STORE).getAll()),
            requestToPromise<unknown[]>(transaction.objectStore(IMAGE_GENERATION_TASKS_STORE).getAll()),
        ]);
        return hasSavedGeneratedImageAtPath(assets, tasks, path, byteHash);
    }
    async putImageAsset(asset: ImageAsset): Promise<void> {
        const copy = cloneImageAsset(asset);
        await this.writeTransaction([ASSETS_STORE], async (transaction) => {
            const store = transaction.objectStore(ASSETS_STORE);
            const old = await requestToPromise<unknown>(store.get(copy.id));
            assertAssetIdentity(old ? cloneImageAsset(old) : undefined, copy);
            copy.owners = old ? cloneImageAsset(old).owners : [];
            store.put(copy);
        });
    }
    async updateImageAssetOwner(ref: ImageRef, owner: ImageAssetOwner, add: boolean): Promise<void> {
        const valid = cloneImageRef(ref);
        await this.writeTransaction([ASSETS_STORE], async (transaction) => {
            const store = transaction.objectStore(ASSETS_STORE);
            const asset = requireImageAsset(await requestToPromise<unknown>(store.get(valid.assetId)), valid);
            store.put(changeAssetOwner(asset, owner, add));
        });
    }
    async getImageVariant(id: string): Promise<ImageVariantRecord | null> {
        const value = await requestToPromise<unknown>(this.getStore(VARIANTS_STORE, "readonly").get(id));
        return value === undefined ? null : cloneImageVariant(value);
    }
    async listImageVariants(): Promise<ImageVariantRecord[]> {
        return (await requestToPromise<unknown[]>(this.getStore(VARIANTS_STORE, "readonly").getAll())).map(cloneImageVariant);
    }
    async putImageVariant(variant: ImageVariantRecord, maxBytes: number, pinnedIds: readonly string[]): Promise<void> {
        const copy = cloneImageVariant(variant);
        await this.writeTransaction([VARIANTS_STORE, ASSETS_STORE], async (transaction) => {
            requireImageAsset(await requestToPromise<unknown>(transaction.objectStore(ASSETS_STORE).get(copy.assetId)),
                { assetId: copy.assetId, contentHash: copy.contentHash });
            const store = transaction.objectStore(VARIANTS_STORE);
            const existing = (await requestToPromise<unknown[]>(store.getAll())).map(cloneImageVariant);
            for (const id of variantEvictions(existing, copy, maxBytes, pinnedIds)) store.delete(id);
            store.put(copy);
        });
    }
    async clearImageVariants(assetId?: string): Promise<void> {
        await this.writeTransaction([VARIANTS_STORE], async (transaction) => {
            const store = transaction.objectStore(VARIANTS_STORE);
            const records = (await requestToPromise<unknown[]>(store.getAll())).map(cloneImageVariant);
            for (const variant of records) if (!assetId || variant.assetId === assetId) store.delete(variant.id);
        });
    }
    async getImageSetting<T>(key: string): Promise<T | null> { return this.getMetadataEntry<T>(`image:${key}`); }
    async setImageSetting(key: string, value: unknown): Promise<void> {
        await this.writeTransaction([METADATA_STORE], async (transaction) => {
            transaction.objectStore(METADATA_STORE).put({ key: `image:${key}`, value });
        });
    }

    async getWritingVersion(id: string): Promise<WritingVersion | null> {
        const value = await requestToPromise<unknown>(this.getStore(WRITING_VERSIONS_STORE, 'readonly').get(id));
        return value === undefined ? null : cloneStoredWritingVersion(value);
    }
    async listWritingVersions(conversationId: string): Promise<WritingVersion[]> {
        return (await requestToPromise<unknown[]>(this.getStore(WRITING_VERSIONS_STORE, 'readonly').getAll()))
            .map(cloneStoredWritingVersion).filter((v) => v.conversationId === conversationId);
    }
    async putWritingVersion(version: WritingVersion, assertSourceCurrent?: () => void): Promise<void> {
        const copy = cloneWritingVersion(version);
        if (await hashWritingText(copy.text) !== copy.textHash) throw new Error('Writing text hash mismatch');
        assertSourceCurrent?.();
        await this.writeTransaction([WRITING_VERSIONS_STORE, ASSETS_STORE], async (tx) => {
            const versions = tx.objectStore(WRITING_VERSIONS_STORE);
            const previous = await requestToPromise<unknown>(versions.get(copy.id));
            assertWritingVersionUpdate(previous ? cloneWritingVersion(previous) : undefined, copy);
            const parent = copy.parentVersionId ? await requestToPromise<unknown>(versions.get(copy.parentVersionId)) : undefined;
            assertWritingParent(copy, parent ? cloneWritingVersion(parent) : undefined);
            await this.addOwners(tx, copy.associatedImages.map((i) => i.ref), { kind: 'writing', id: copy.id });
            // A rejection aborts the same transaction, including image owners.
            assertSourceCurrent?.();
            versions.put(copy);
        });
    }
    async getSaveReceipt(id: string): Promise<SaveReceipt | null> {
        const value = await requestToPromise<unknown>(this.getStore(SAVE_RECEIPTS_STORE, 'readonly').get(id));
        return value === undefined ? null : cloneSaveReceipt(value);
    }
    async listSaveReceipts(writingVersionId?: string): Promise<SaveReceipt[]> {
        return (await requestToPromise<unknown[]>(this.getStore(SAVE_RECEIPTS_STORE, 'readonly').getAll()))
            .map(cloneSaveReceipt).filter((r) => !writingVersionId || r.writingVersionId === writingVersionId);
    }
    async putSaveReceipt(receipt: SaveReceipt): Promise<void> {
        const copy = cloneSaveReceipt(receipt);
        await this.writeTransaction([SAVE_RECEIPTS_STORE, WRITING_VERSIONS_STORE, ASSETS_STORE, METADATA_STORE, TURNS_STORE], async (tx) => {
            const receipts = tx.objectStore(SAVE_RECEIPTS_STORE);
            const previous = await requestToPromise<unknown>(receipts.get(copy.id));
            if (previous) assertSaveReceiptUpdate(cloneSaveReceipt(previous), copy);
            const version = await requestToPromise<unknown>(tx.objectStore(WRITING_VERSIONS_STORE).get(copy.writingVersionId));
            assertReceiptVersion(copy, version ? cloneWritingVersion(version) : undefined);
            await this.addOwners(tx, copy.attachments.map((a) => a.ref), { kind: 'save', id: copy.id });
            receipts.put(copy);
            if (copy.state === 'completed') {
                const marker = await requestToPromise<unknown>(tx.objectStore(METADATA_STORE).get(`writing-prune:${copy.writingVersionId}`));
                if (marker && version) {
                    const writing = cloneWritingVersion(version);
                    await this.pruneWriting(tx, writing.conversationId, writing.turnIndex);
                }
            }
        });
    }

    async getImageGenerationTask(taskId: string): Promise<ImageGenerationTask | null> {
        const value = await requestToPromise<unknown>(this.getStore(IMAGE_GENERATION_TASKS_STORE, 'readonly').get(taskId));
        return value === undefined ? null : cloneImageGenerationTask(value);
    }
    async getImageGenerationTaskByOperationId(operationId: string): Promise<ImageGenerationTask | null> {
        const taskId = await this.getMetadataEntry<string>(`${IMAGE_OPERATION_PREFIX}${operationId}`);
        const task = taskId ? await this.getImageGenerationTask(taskId) : null;
        if (taskId && task?.operationId !== operationId) throw new Error('Image operation binding is inconsistent.');
        return task;
    }
    async listImageGenerationTasks(conversationId?: string): Promise<ImageGenerationTask[]> {
        const tasks: ImageGenerationTask[] = [];
        for (const value of await requestToPromise<unknown[]>(this.getStore(IMAGE_GENERATION_TASKS_STORE, 'readonly').getAll())) {
            try {
                const task = cloneImageGenerationTask(value);
                if (!conversationId || task.conversationId === conversationId) tasks.push(task);
            } catch { /* Keep a damaged record in IDB without blocking other tasks. */ }
        }
        return tasks;
    }
    async putImageGenerationTask(task: ImageGenerationTask, expectedRevision?: number): Promise<void> {
        const copy = cloneImageGenerationTask(task);
        await this.writeTransaction([IMAGE_GENERATION_TASKS_STORE, METADATA_STORE, CONVERSATIONS_STORE], async (tx) => {
            if (!await requestToPromise(tx.objectStore(CONVERSATIONS_STORE).get(copy.conversationId))) {
                throw new Error('Image generation conversation is unavailable.');
            }
            const tasks = tx.objectStore(IMAGE_GENERATION_TASKS_STORE), metadata = tx.objectStore(METADATA_STORE);
            const prior = await requestToPromise<unknown>(tasks.get(copy.taskId));
            const previous = prior === undefined ? undefined : cloneImageGenerationTask(prior);
            assertImageGenerationTaskUpdate(previous, copy, expectedRevision);
            const key = `${IMAGE_OPERATION_PREFIX}${copy.operationId}`;
            const entry = await requestToPromise<{ key: string; value: string } | undefined>(metadata.get(key));
            if (entry && entry.value !== copy.taskId) throw new Error('Image operation is already registered.');
            if (entry && !previous) throw new Error('Image operation binding has no task.');
            if (!entry && !previous) {
                const others = await requestToPromise<unknown[]>(tasks.getAll());
                if (others.some((candidate) => candidate && typeof candidate === 'object'
                    && (candidate as Partial<ImageGenerationTask>).operationId === copy.operationId)) {
                    throw new Error('Image operation is already registered.');
                }
            }
            if (!entry) metadata.put({ key, value: copy.taskId });
            tasks.put(copy);
        });
    }
    async claimImageGenerationSubmission(taskId: string, expectedRevision: number, updatedAt: string): Promise<ImageGenerationTask | null> {
        let claimed: ImageGenerationTask | null = null;
        await this.writeTransaction([IMAGE_GENERATION_TASKS_STORE], async (tx) => {
            const tasks = tx.objectStore(IMAGE_GENERATION_TASKS_STORE);
            const value = await requestToPromise<unknown>(tasks.get(taskId));
            if (value === undefined) return;
            const previous = cloneImageGenerationTask(value);
            if (previous.revision !== expectedRevision || previous.state !== 'prepared') return;
            const next = cloneImageGenerationTask({ ...previous, revision: previous.revision + 1, state: 'submitting', updatedAt });
            assertImageGenerationTaskUpdate(previous, next, expectedRevision, true);
            tasks.put(next);
            claimed = next;
        });
        return claimed;
    }
    async getGeneratedImageVersion(versionId: string): Promise<GeneratedImageVersion | null> {
        const value = await requestToPromise<unknown>(this.getStore(GENERATED_IMAGE_VERSIONS_STORE, 'readonly').get(versionId));
        return value === undefined ? null : cloneGeneratedImageVersion(value);
    }
    async listGeneratedImageVersions(taskId: string): Promise<GeneratedImageVersion[]> {
        const versions: GeneratedImageVersion[] = [];
        for (const value of await requestToPromise<unknown[]>(this.getStore(GENERATED_IMAGE_VERSIONS_STORE, 'readonly').getAll())) {
            try {
                const version = cloneGeneratedImageVersion(value);
                if (version.taskId === taskId) versions.push(version);
            } catch { /* Keep a damaged record in IDB without hiding other versions. */ }
        }
        return versions;
    }
    async putGeneratedImageVersion(version: GeneratedImageVersion, assertSourceCurrent?: () => void): Promise<void> {
        const copy = cloneGeneratedImageVersion(version);
        assertSourceCurrent?.();
        await this.writeTransaction([IMAGE_GENERATION_TASKS_STORE, GENERATED_IMAGE_VERSIONS_STORE], async (tx) => {
            const versions = tx.objectStore(GENERATED_IMAGE_VERSIONS_STORE);
            const taskValue = await requestToPromise<unknown>(tx.objectStore(IMAGE_GENERATION_TASKS_STORE).get(copy.taskId));
            const task = taskValue === undefined ? undefined : cloneImageGenerationTask(taskValue);
            const oldValue = await requestToPromise<unknown>(versions.get(copy.versionId));
            const previous = oldValue === undefined ? undefined : cloneGeneratedImageVersion(oldValue);
            const allVersions: GeneratedImageVersion[] = [];
            for (const value of await requestToPromise<unknown[]>(versions.getAll())) {
                try { allVersions.push(cloneGeneratedImageVersion(value)); }
                catch {
                    const record = value && typeof value === 'object' ? value as Partial<GeneratedImageVersion> : null;
                    if (record?.taskId === copy.taskId && record.outputId === copy.outputId) {
                        throw new Error('Damaged generated image version already owns this output.');
                    }
                }
            }
            assertGeneratedImageVersion(copy, task, previous, allVersions);
            assertSourceCurrent?.();
            versions.put(copy);
        });
    }

    async deleteImageGenerationTasks(conversationId: string, stableMessageId?: string): Promise<void> {
        await this.writeTransaction([IMAGE_GENERATION_TASKS_STORE, GENERATED_IMAGE_VERSIONS_STORE, METADATA_STORE],
            (tx) => this.removeImageTasks(tx, conversationId, stableMessageId));
    }

    private async removeImageTasks(tx: IDBTransaction, conversationId: string, stableMessageId?: string): Promise<void> {
        const tasks = tx.objectStore(IMAGE_GENERATION_TASKS_STORE);
        const values = await requestToPromise<unknown[]>(tasks.getAll());
        const keys = await requestToPromise<IDBValidKey[]>(tasks.getAllKeys());
        const removedIds = new Set<string>();
        for (let index = 0; index < values.length; index++) {
            const value = values[index];
            if (!value || typeof value !== 'object') continue;
            const task = value as Partial<ImageGenerationTask>;
            if (task.conversationId !== conversationId
                || (stableMessageId && task.stableMessageId !== stableMessageId)) continue;
            tasks.delete(keys[index]);
            removedIds.add(String(keys[index]));
        }
        if (!removedIds.size) return;
        const versions = tx.objectStore(GENERATED_IMAGE_VERSIONS_STORE);
        const versionValues = await requestToPromise<unknown[]>(versions.getAll());
        const versionKeys = await requestToPromise<IDBValidKey[]>(versions.getAllKeys());
        versionValues.forEach((value, index) => {
            if (value && typeof value === 'object'
                && removedIds.has((value as Partial<GeneratedImageVersion>).taskId ?? '')) versions.delete(versionKeys[index]);
        });
        const metadata = tx.objectStore(METADATA_STORE);
        const bindings = await requestToPromise<Array<{ key: string; value: unknown }>>(metadata.getAll());
        for (const binding of bindings) {
            if (binding.key.startsWith(IMAGE_OPERATION_PREFIX) && typeof binding.value === 'string'
                && removedIds.has(binding.value)) metadata.delete(binding.key);
        }
    }

    async dispose(): Promise<void> {
        this.generation += 1;
        if (this.db) {
            this.db.close();
            this.db = null;
            this.initializing = null;
        }
        this.initializing = null;
    }

    private async getMetadataEntry<T>(key: string): Promise<T | null> {
        const store = this.getStore(METADATA_STORE, "readonly");
        const entry = await requestToPromise<{ key: string; value: T } | undefined>(store.get(key));
        return entry ? entry.value : null;
    }

    private openDatabase(): Promise<IDBDatabase> {
        return new Promise((resolve, reject) => {
            let abandoned = false;
            const request = this.indexedDb.open(this.dbName, CHAT_HISTORY_IDB_VERSION);
            request.onupgradeneeded = () => {
                if (abandoned) { request.transaction?.abort(); return; }
                const db = request.result;
                if (!db.objectStoreNames.contains(CONVERSATIONS_STORE)) {
                    db.createObjectStore(CONVERSATIONS_STORE, { keyPath: "id" });
                }
                if (!db.objectStoreNames.contains(TURNS_STORE)) {
                    db.createObjectStore(TURNS_STORE, { keyPath: "key" });
                }
                if (!db.objectStoreNames.contains(METADATA_STORE)) {
                    db.createObjectStore(METADATA_STORE, { keyPath: "key" });
                }
                if (!db.objectStoreNames.contains(DEBUG_DELETIONS_STORE)) {
                    db.createObjectStore(DEBUG_DELETIONS_STORE, { keyPath: "id" });
                }
                for (const name of [ASSETS_STORE, VARIANTS_STORE, WRITING_VERSIONS_STORE, SAVE_RECEIPTS_STORE]) {
                    if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: "id" });
                }
                if (!db.objectStoreNames.contains(IMAGE_GENERATION_TASKS_STORE)) {
                    db.createObjectStore(IMAGE_GENERATION_TASKS_STORE, { keyPath: 'taskId' });
                }
                if (!db.objectStoreNames.contains(GENERATED_IMAGE_VERSIONS_STORE)) {
                    db.createObjectStore(GENERATED_IMAGE_VERSIONS_STORE, { keyPath: 'versionId' });
                }
            };
            request.onsuccess = () => {
                const db = request.result;
                if (abandoned) { db.close(); return; }
                db.onversionchange = () => {
                    db.close();
                    if (this.db === db) {
                        this.db = null;
                        this.initializing = null;
                    }
                };
                resolve(db);
            };
            request.onerror = () => { abandoned = true; reject(request.error ?? new Error("Failed to open chat history store.")); };
            request.onblocked = () => {
                abandoned = true;
                reject(new Error("Chat history store upgrade was blocked by another open connection. Reload Obsidian to continue."));
            };
        });
    }

    private async writeTransaction(stores: string[], work: (transaction: IDBTransaction) => Promise<void>): Promise<void> {
        const transaction = this.getTransaction(stores, "readwrite");
        const done = transactionDone(transaction);
        // Install the abort observer before awaiting requests; both the request
        // and transaction may fail, and neither rejection may escape unhandled.
        void done.catch(() => undefined);
        try { await work(transaction); await done; }
        catch (error) {
            try { transaction.abort(); } catch { /* Transaction already completed/aborted. */ }
            await done.catch(() => undefined);
            throw error;
        }
    }
    private async writeTurn(transaction: IDBTransaction, turn: PersistedTurn): Promise<void> {
        const turnStore = transaction.objectStore(TURNS_STORE);
        const prior = await requestToPromise<TurnRecord | undefined>(turnStore.get(buildTurnRecordKey(turn.conversationId, turn.turnIndex)));
        preserveLatestActionStates(turn, prior?.turn);
        preserveLatestCanvasArtifacts(turn, prior?.turn);
        const versions = new Map<string, WritingVersion>();
        for (const message of [turn.user, turn.assistant]) for (const id of [message.writingVersionId,
            message.writingRecovery?.parentVersionId, message.writingAction?.parentVersionId]) if (id) {
            const value = await requestToPromise<unknown>(transaction.objectStore(WRITING_VERSIONS_STORE).get(id));
            if (value) versions.set(id, cloneWritingVersion(value));
        }
        assertTurnWritingVersions(turn, (id) => versions.get(id));
        const store = transaction.objectStore(ASSETS_STORE);
        const assets = (await requestToPromise<unknown[]>(store.getAll())).map(cloneImageAsset);
        for (const asset of applyTurnAssetOwners(assets, turn)) store.put(asset);
        turnStore.put({ key: buildTurnRecordKey(turn.conversationId, turn.turnIndex), turn } satisfies TurnRecord);
    }
    private async addOwners(transaction: IDBTransaction, refs: ImageRef[], owner: ImageAssetOwner): Promise<void> {
        const assets = transaction.objectStore(ASSETS_STORE);
        const values = (await requestToPromise<unknown[]>(assets.getAll())).map(cloneImageAsset);
        for (const asset of addImageOwners(values, refs, owner)) assets.put(asset);
    }
    private async removeTurnOwners(transaction: IDBTransaction, owners: Set<string>): Promise<void> {
        const store = transaction.objectStore(ASSETS_STORE);
        const assets = (await requestToPromise<unknown[]>(store.getAll())).map(cloneImageAsset);
        for (const asset of assets) {
            const retained = asset.owners.filter((owner) => owner.kind !== "turn" || !owners.has(owner.id));
            if (retained.length !== asset.owners.length) store.put({ ...asset, owners: retained });
        }
    }
    private async removeTurns(transaction: IDBTransaction, conversationId: string): Promise<void> {
        const store = transaction.objectStore(TURNS_STORE);
        const range = makeIDBKeyRange().bound(turnPrefix(conversationId), turnUpperBound(conversationId), false, true);
        const turns = await requestToPromise<TurnRecord[]>(store.getAll(range));
        await this.removeTurnOwners(transaction, new Set(turns.map(({ turn }) => imageTurnOwnerId(conversationId, turn.turnIndex))));
        store.delete(range);
        await this.pruneWriting(transaction, conversationId);
    }

    private async pruneWriting(transaction: IDBTransaction, conversationId: string, turnIndex?: number): Promise<void> {
        const versions = transaction.objectStore(WRITING_VERSIONS_STORE), receipts = transaction.objectStore(SAVE_RECEIPTS_STORE);
        const allVersions = (await requestToPromise<unknown[]>(versions.getAll())).map(cloneWritingVersion);
        const allReceipts = (await requestToPromise<unknown[]>(receipts.getAll())).map(cloneSaveReceipt);
        const metadata = transaction.objectStore(METADATA_STORE);
        const metadataRecords = await requestToPromise<Array<{ key: string; value: unknown }>>(metadata.getAll());
        const priorCandidates = new Set(metadataRecords.filter((entry) => typeof entry.key === 'string'
            && entry.key.startsWith('writing-prune:') && entry.value === true).map((entry) => entry.key.slice('writing-prune:'.length)));
        const turns = await requestToPromise<TurnRecord[]>(transaction.objectStore(TURNS_STORE).getAll());
        const recoveryPins = turns.flatMap(({ turn }) => [turn.user.writingRecovery?.parentVersionId,
            turn.assistant.writingRecovery?.parentVersionId,
            ...(['running', 'interrupted'].includes(turn.assistant.agentExecution?.state ?? '')
                ? [turn.user.writingAction?.parentVersionId] : [])])
            .filter((id): id is string => !!id);
        const plan = writingPrunePlan(allVersions, allReceipts, conversationId, turnIndex, recoveryPins, priorCandidates);
        for (const id of plan.candidates) metadata.put({ key: `writing-prune:${id}`, value: true });
        for (const id of plan.versions) { versions.delete(id); metadata.delete(`writing-prune:${id}`); }
        for (const id of plan.receipts) receipts.delete(id);
        if (!plan.versions.size && !plan.receipts.size) return;
        const assets = transaction.objectStore(ASSETS_STORE);
        for (const asset of (await requestToPromise<unknown[]>(assets.getAll())).map(cloneImageAsset)) {
            const owners = asset.owners.filter((owner) => !(owner.kind === 'writing' && plan.versions.has(owner.id))
                && !(owner.kind === 'save' && plan.receipts.has(owner.id)));
            if (owners.length !== asset.owners.length) assets.put({ ...asset, owners });
        }
    }

    private getStore(storeName: string, mode: IDBTransactionMode): IDBObjectStore {
        return this.getTransaction(storeName, mode).objectStore(storeName);
    }

    private getTransaction(storeNames: string | string[], mode: IDBTransactionMode): IDBTransaction {
        if (!this.db) {
            throw new Error("Chat history store is not initialized.");
        }
        return this.db.transaction(storeNames, mode);
    }
}

export class UnavailableChatHistoryStore implements ChatHistoryStore {
    async updateActionStates(_binding: PaAgentActionStateBinding,
        _transform: (states: PaAgentActionState[]) => PaAgentActionState[]): Promise<PaAgentActionState[] | undefined> {
        return undefined;
    }
    async updateCanvasArtifacts(_binding: CanvasArtifactUpdateBinding,
        _transform: (records: CanvasArtifactRecord[]) => CanvasArtifactRecord[]): Promise<CanvasArtifactRecord[] | undefined> {
        throw this.error;
    }
    private readonly error = new Error(
        "Chat history is unavailable because local app storage is not available.",
    );

    async initialize(): Promise<void> {
        throw this.error;
    }

    async listDebugDeletions(): Promise<ChatDebugDeletion[]> { throw this.error; }
    async acknowledgeDebugDeletion(_id: string): Promise<void> { throw this.error; }

    async listConversations(): Promise<PersistedConversation[]> {
        throw this.error;
    }
    async renameConversationImageAnchors(_oldPath: string, _newPath: string): Promise<void> { throw this.error; }

    async getConversation(_id: string): Promise<PersistedConversation | null> {
        throw this.error;
    }

    async upsertConversation(_conversation: PersistedConversation): Promise<void> {
        throw this.error;
    }

    async updateConversationSourceSelection(_id: string, _scope: ChatSourceScope): Promise<ConversationSourceSelection | null> {
        throw this.error;
    }

    async deleteConversation(_id: string): Promise<void> {
        throw this.error;
    }

    async getTurns(_conversationId: string): Promise<PersistedTurn[]> {
        throw this.error;
    }

    async appendTurn(_turn: PersistedTurn): Promise<void> {
        throw this.error;
    }

    async appendTurnAndUpdateConversation(
        _turn: PersistedTurn,
        _conversation: PersistedConversation,
    ): Promise<void> {
        throw this.error;
    }

    async reviseTurn(_turn: PersistedTurn, _updatedAt: string): Promise<PersistedConversation | null> {
        throw this.error;
    }

    async updateExecutionElapsedMs(_turn: PersistedTurn, _elapsedMs: number): Promise<boolean> {
        throw this.error;
    }

    async deleteTurn(_conversationId: string, _turnIndex: number): Promise<void> {
        throw this.error;
    }

    async deleteTurnsForConversation(_conversationId: string): Promise<void> {
        throw this.error;
    }

    async pruneOldConversations(_maxConversations: number): Promise<string[]> {
        throw this.error;
    }

    async getActiveConversationId(): Promise<string | null> {
        throw this.error;
    }

    async setActiveConversationId(_id: string | null): Promise<void> {
        throw this.error;
    }

    async getSchemaVersion(): Promise<number | null> {
        throw this.error;
    }

    async setSchemaVersion(_version: number): Promise<void> {
        throw this.error;
    }

    async getImageAsset(_id: string): Promise<ImageAsset | null> { throw this.error; }
    async listImageAssets(): Promise<ImageAsset[]> { throw this.error; }
    async isGeneratedImageAtPath(_path: string, _byteHash: string): Promise<boolean> { return false; }
    async putImageAsset(_asset: ImageAsset): Promise<void> { throw this.error; }
    async updateImageAssetOwner(_ref: ImageRef, _owner: ImageAssetOwner, _add: boolean): Promise<void> { throw this.error; }
    async getImageVariant(_id: string): Promise<ImageVariantRecord | null> { throw this.error; }
    async listImageVariants(): Promise<ImageVariantRecord[]> { throw this.error; }
    async putImageVariant(_variant: ImageVariantRecord, _maxBytes: number, _pinnedIds: readonly string[]): Promise<void> { throw this.error; }
    async clearImageVariants(_assetId?: string): Promise<void> { throw this.error; }
    async getImageSetting<T>(_key: string): Promise<T | null> { throw this.error; }
    async setImageSetting(_key: string, _value: unknown): Promise<void> { throw this.error; }
    async getWritingVersion(_id: string): Promise<WritingVersion | null> { throw this.error; }
    async listWritingVersions(_conversationId: string): Promise<WritingVersion[]> { throw this.error; }
    async putWritingVersion(_version: WritingVersion): Promise<void> { throw this.error; }
    async getSaveReceipt(_id: string): Promise<SaveReceipt | null> { throw this.error; }
    async listSaveReceipts(_writingVersionId?: string): Promise<SaveReceipt[]> { throw this.error; }
    async putSaveReceipt(_receipt: SaveReceipt): Promise<void> { throw this.error; }
    async getImageGenerationTask(_taskId: string): Promise<ImageGenerationTask | null> { throw this.error; }
    async getImageGenerationTaskByOperationId(_operationId: string): Promise<ImageGenerationTask | null> { throw this.error; }
    async listImageGenerationTasks(_conversationId?: string): Promise<ImageGenerationTask[]> { throw this.error; }
    async deleteImageGenerationTasks(_conversationId: string, _stableMessageId?: string): Promise<void> { throw this.error; }
    async putImageGenerationTask(_task: ImageGenerationTask, _expectedRevision?: number): Promise<void> { throw this.error; }
    async claimImageGenerationSubmission(_taskId: string, _expectedRevision: number, _updatedAt: string): Promise<ImageGenerationTask | null> { throw this.error; }
    async getGeneratedImageVersion(_versionId: string): Promise<GeneratedImageVersion | null> { throw this.error; }
    async listGeneratedImageVersions(_taskId: string): Promise<GeneratedImageVersion[]> { throw this.error; }
    async putGeneratedImageVersion(_version: GeneratedImageVersion, _assertSourceCurrent?: () => void): Promise<void> { throw this.error; }

    async dispose(): Promise<void> {
        // Nothing to close.
    }
}

interface TurnRecord {
    key: string;
    turn: PersistedTurn;
}

const IMAGE_STATE_TRANSITIONS: Record<ImageGenerationTask['state'], readonly ImageGenerationTask['state'][]> = {
    prepared: ['not_submitted', 'stopped'],
    not_submitted: ['prepared', 'stopped'],
    submitting: ['running', 'saving', 'submission_unknown', 'failed', 'stopped'],
    submission_unknown: ['stopped'],
    running: ['saving', 'partial', 'failed', 'stopped', 'expired'],
    saving: ['completed', 'partial', 'failed', 'stopped'],
    partial: ['saving', 'stopped'],
    failed: [],
    stopped: [],
    expired: [],
    completed: [],
};

function assertImageGenerationTaskUpdate(
    previous: ImageGenerationTask | undefined,
    next: ImageGenerationTask,
    expectedRevision: number | undefined,
    submissionClaim = false,
): void {
    if (!previous) {
        if (expectedRevision !== undefined || next.revision !== 0 || next.state !== 'prepared') {
            throw new Error('New image generation tasks must start prepared.');
        }
        return;
    }
    if (expectedRevision !== previous.revision || next.revision !== previous.revision + 1) {
        throw new Error('Image generation task revision changed.');
    }
    if (next.taskId !== previous.taskId || next.operationId !== previous.operationId
        || next.conversationId !== previous.conversationId || next.stableMessageId !== previous.stableMessageId
        || next.createdAt !== previous.createdAt
        || JSON.stringify(next.request) !== JSON.stringify(previous.request)
        || JSON.stringify(next.connection) !== JSON.stringify(previous.connection)) {
        throw new Error('Image generation request identity cannot change.');
    }
    if (Date.parse(next.updatedAt) < Date.parse(previous.updatedAt)
        || (previous.stopIntent && !next.stopIntent)
        || (previous.deliverySuppressed && !next.deliverySuppressed)
        || (previous.inputWhiteBackgroundApproved && !next.inputWhiteBackgroundApproved)
        || (previous.inputWhiteBackgroundApplied && !next.inputWhiteBackgroundApplied)
        || (previous.providerTaskId && next.providerTaskId !== previous.providerTaskId)
        || (previous.providerRequestId && next.providerRequestId !== previous.providerRequestId)) {
        throw new Error('Image generation task cannot move backward.');
    }
    if (next.state === 'submitting' && previous.state !== 'submitting' && !submissionClaim) {
        throw new Error('Image generation submission requires an atomic claim.');
    }
    if (submissionClaim) {
        if (previous.state !== 'prepared' || next.state !== 'submitting') {
            throw new Error('Image generation submission claim requires a prepared task.');
        }
    } else if (next.state !== previous.state && !IMAGE_STATE_TRANSITIONS[previous.state].includes(next.state)) {
        throw new Error('Invalid image generation task transition.');
    }
    for (const output of previous.outputs) {
        const current = next.outputs.find((candidate) => candidate.outputId === output.outputId);
        if (!current || current.providerOrdinal !== output.providerOrdinal
            || (output.expectedContentHash && current.expectedContentHash !== output.expectedContentHash)
            || (output.assetRef && JSON.stringify(current.assetRef) !== JSON.stringify(output.assetRef))) {
            throw new Error('Image generation output identity cannot change.');
        }
        if (current.assetRef && current.expectedContentHash
            && current.assetRef.contentHash !== current.expectedContentHash) {
            throw new Error('Image generation output hash does not match its asset.');
        }
        const saved = output.saveState === 'saved';
        if (saved && current.saveState !== 'saved') throw new Error('Saved image output cannot move backward.');
    }
}

/** Only asset metadata and saved output refs participate; request bodies are deliberately untouched. */
function hasSavedGeneratedImageAtPath(
    assets: Iterable<unknown>, tasks: Iterable<unknown>, path: string, byteHash: string,
): boolean {
    const assetIds = new Set<string>();
    for (const value of assets) {
        try {
            const asset = cloneImageAsset(value);
            if (asset.originalPath === path && asset.originalHash === byteHash) assetIds.add(asset.id);
        } catch { /* Damaged metadata cannot establish an image's source. */ }
    }
    if (!assetIds.size) return false;
    for (const value of tasks) {
        if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
        const task = value as Record<string, unknown>;
        if (task.schemaVersion !== 1 || typeof task.taskId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(task.taskId)
            || !Array.isArray(task.outputs)) continue;
        for (const value of task.outputs) {
            if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
            const output = value as Record<string, unknown>;
            if (output.saveState !== 'saved') continue;
            try {
                const ref = cloneImageRef(output.assetRef);
                if (assetIds.has(ref.assetId) && ref.contentHash === byteHash
                    && (output.expectedContentHash === undefined || output.expectedContentHash === byteHash)) return true;
            } catch { /* Ignore an invalid persisted output without reading its prompt. */ }
        }
    }
    return false;
}

function assertGeneratedImageVersion(
    version: GeneratedImageVersion,
    task: ImageGenerationTask | undefined,
    previous: GeneratedImageVersion | undefined,
    versions: GeneratedImageVersion[],
): void {
    const output = task?.outputs.find((candidate) => candidate.outputId === version.outputId);
    if (!task || !output || output.saveState !== 'saved'
        || JSON.stringify(output.assetRef) !== JSON.stringify(version.assetRef)
        || task.request.model !== version.model || task.request.submittedPrompt !== version.submittedPrompt
        || JSON.stringify(task.request.inputRefs) !== JSON.stringify(version.inputRefs)
        || task.request.parentVersionId !== version.parentVersionId) {
        throw new Error('Generated image version does not match a saved task output.');
    }
    if (previous && JSON.stringify(previous) !== JSON.stringify(version)) {
        throw new Error('Generated image version cannot be replaced.');
    }
    if (versions.some((candidate) => candidate.versionId !== version.versionId
        && candidate.taskId === version.taskId && candidate.outputId === version.outputId)) {
        throw new Error('Generated image output already has a version.');
    }
    if (version.parentVersionId && !versions.some((candidate) => candidate.versionId === version.parentVersionId)) {
        throw new Error('Generated image parent version is missing.');
    }
}

export function createChatHistoryStore(
    vault: Vault,
    vaultId: string,
    pluginId: string,
): ChatHistoryStore {
    const indexedDb = getPlatformIndexedDB();
    if (!indexedDb) {
        return new UnavailableChatHistoryStore();
    }
    return new IndexedDbChatHistoryStore(getChatHistoryDbName(vault, vaultId, pluginId), indexedDb);
}

export function getChatHistoryDbName(vault: Vault, vaultId: string, pluginId: string): string {
    const scopeSource = [
        pluginId || "personal-assistant",
        vaultId || "default-vault",
        getVaultConfigDirStorageScope(vault),
        getVaultLocalPath(vault) ?? "",
    ].join("\n");
    return `${PLUGIN_STORAGE_SCOPE}-${hashScope(scopeSource)}`;
}

function getVaultLocalPath(vault: Vault): string | undefined {
    const adapter = vault.adapter as {
        getBasePath?: () => string;
        getFullPath?: (path: string) => string;
    };
    try {
        if (typeof adapter.getBasePath === "function") {
            return adapter.getBasePath();
        }
        if (typeof adapter.getFullPath === "function") {
            return adapter.getFullPath("");
        }
    } catch {
        return undefined;
    }
    return undefined;
}

function makeIDBKeyRange(): typeof IDBKeyRange {
    const range = getPlatformIDBKeyRange();
    if (!range) {
        throw new Error("IDBKeyRange is not available in this environment.");
    }
    return range;
}

function cloneConversation(conversation: PersistedConversation): PersistedConversation {
    const { sourceSelection, ...fields } = conversation;
    const parsedSelection = parseConversationSourceSelection(sourceSelection);
    return { ...fields,
        ...(conversation.imageAnchor !== undefined ? { imageAnchor: cloneConversationImageAnchor(conversation.imageAnchor) } : {}),
        ...(parsedSelection ? { sourceSelection: parsedSelection } : {}),
    };
}
function preserveConversationAnchor(incoming: PersistedConversation, previous?: PersistedConversation): PersistedConversation {
    const copy = cloneConversation(incoming);
    // Normal metadata/turn writes may carry a UI snapshot from before a rename.
    // Only the explicit rename transaction changes an already chosen anchor.
    if (previous?.imageAnchor !== undefined) copy.imageAnchor = cloneConversationImageAnchor(previous.imageAnchor);
    const latestSelection = parseConversationSourceSelection(previous?.sourceSelection);
    if (latestSelection) copy.sourceSelection = latestSelection;
    return copy;
}
function renameConversationAnchor(conversation: PersistedConversation, oldPath: string, newPath: string): PersistedConversation {
    const copy = cloneConversation(conversation), anchor = copy.imageAnchor;
    if (anchor?.kind === 'existing_note') {
        const path = anchor.path === oldPath ? newPath : anchor.path.startsWith(oldPath + '/') ? newPath + anchor.path.slice(oldPath.length) : anchor.path;
        copy.imageAnchor = cloneConversationImageAnchor({ ...anchor, path });
    }
    return copy;
}

function sameActionStateBinding(value: unknown, expected: PaAgentActionStateBinding): boolean {
    const binding = cloneActionStateBinding(value);
    return !!binding && binding.conversationId === expected.conversationId && binding.turnIndex === expected.turnIndex
        && binding.runId === expected.runId && binding.turnId === expected.turnId;
}

function assertExecutionElapsedMs(elapsedMs: number): void {
    if (!Number.isFinite(elapsedMs) || elapsedMs < 0) throw new Error('Invalid execution elapsed time.');
}

/** Whole-turn revisions must not revive references revoked by their cleanup owner. */
function preserveLatestExecutionDetails(incoming: PersistedTurn, previous: PersistedTurn): void {
    const latest = cloneThinkingExecutionSummary(previous.executionSummary);
    if (!incoming.executionSummary) {
        if (latest) incoming.executionSummary = latest;
        return;
    }
    if (latest?.debug) incoming.executionSummary.debug = latest.debug;
    else delete incoming.executionSummary.debug;
    if (latest?.elapsedMs !== undefined) incoming.executionSummary.elapsedMs = latest.elapsedMs;
    else delete incoming.executionSummary.elapsedMs;
}

function sameOriginalTurn(incoming: PersistedTurn, previous: PersistedTurn): boolean {
    const binding = cloneActionStateBinding(incoming.assistant.actionStateBinding);
    const priorBinding = cloneActionStateBinding(previous.assistant.actionStateBinding);
    if (priorBinding && (!binding || !sameActionStateBinding(priorBinding, binding))) return false;
    const messageId = incoming.user.hostProvenance?.messageId;
    const priorMessageId = previous.user.hostProvenance?.messageId;
    if (messageId || priorMessageId) return messageId === priorMessageId;
    // Legacy turns have no stable request identity. They may revise the same
    // user turn, but cannot replace another request occupying its index.
    return incoming.user.content === previous.user.content;
}

function mergeLatestActionStates(current: readonly PaAgentActionState[], incoming: readonly PaAgentActionState[]): PaAgentActionState[] {
    const parsed = cloneActionStates(incoming);
    if (parsed.length !== incoming.length) throw new Error('Invalid action state update.');
    const key = (state: PaAgentActionState) => JSON.stringify([state.owner, state.operationId, state.origin]);
    const states = new Map(cloneActionStates(current).map(state => [key(state), state]));
    for (const state of parsed) {
        const previous = states.get(key(state));
        if (previous && state.revision < previous.revision) continue;
        if (previous && state.revision === previous.revision && JSON.stringify(previous) !== JSON.stringify(state)) {
            throw new Error('Conflicting action state revision.');
        }
        states.set(key(state), state);
    }
    const merged = cloneActionStates([...states.values()]);
    if (merged.length !== states.size) throw new Error('Action state history exceeds its storage limit.');
    return merged;
}

/** A late placeholder/finalize snapshot cannot replace a newer proven domain update. */
function preserveLatestActionStates(turn: PersistedTurn, previous: PersistedTurn | undefined): void {
    const binding = cloneActionStateBinding(turn.assistant.actionStateBinding);
    if (!binding || !previous || !sameActionStateBinding(previous.assistant.actionStateBinding, binding)) return;
    turn.assistant.actionStates = mergeLatestActionStates(
        boundActionStates(previous.assistant.actionStates, binding, turn.conversationId, turn.turnIndex),
        boundActionStates(turn.assistant.actionStates, binding, turn.conversationId, turn.turnIndex));
}

function sameCanvasArtifactMessage(turn: PersistedTurn, binding: CanvasArtifactUpdateBinding): boolean {
    const messageId = turn.assistant.hostProvenance?.messageId;
    if (messageId !== binding.assistantMessageId) return false;
    if (messageId === undefined && binding.userMessageSourceHash === undefined) return false;
    if (binding.userMessageSourceHash !== undefined
        && stableHash(turn.user.content) !== binding.userMessageSourceHash) return false;
    return stableHash(turn.assistant.content) === binding.messageSourceHash;
}

function confirmedCanvasArtifacts(message: PersistedChatMessage): CanvasArtifactRecord[] {
    const records = parseCanvasArtifacts(message.canvasArtifacts ?? []);
    if (message.canvasArtifactsInvalid === true || !records) {
        throw new Error('Canvas artifact associations are unconfirmed.');
    }
    return records;
}

function preserveLatestCanvasArtifacts(turn: PersistedTurn, previous: PersistedTurn | undefined): void {
    if (!previous || !sameOriginalTurn(turn, previous)) return;
    const messageId = turn.assistant.hostProvenance?.messageId;
    const previousMessageId = previous.assistant.hostProvenance?.messageId;
    if (messageId !== previousMessageId) return;
    if (messageId === undefined && turn.assistant.content !== previous.assistant.content) return;
    const prior = parseCanvasArtifacts(previous.assistant.canvasArtifacts);
    if (previous.assistant.canvasArtifactsInvalid === true
        || (previous.assistant.canvasArtifacts !== undefined && !prior)) {
        turn.assistant.canvasArtifacts = undefined;
        turn.assistant.canvasArtifactsInvalid = true;
        return;
    }
    if (!prior) return;
    // Only the narrow Canvas update owns these facts. A whole-turn snapshot has
    // no ordering evidence, even when it has the same phase or a different path.
    turn.assistant.canvasArtifacts = cloneCanvasArtifacts(prior);
    delete turn.assistant.canvasArtifactsInvalid;
}

function cloneTurn(turn: PersistedTurn, discardInvalidGenerationInput = false): PersistedTurn {
    const assistant = cloneMessage(turn.assistant, discardInvalidGenerationInput);
    if (assistant.actionStates !== undefined) assistant.actionStates = boundActionStates(
        assistant.actionStates, assistant.actionStateBinding, turn.conversationId, turn.turnIndex);
    return {
        conversationId: turn.conversationId,
        turnIndex: turn.turnIndex,
        user: cloneMessage(turn.user, discardInvalidGenerationInput),
        assistant,
        ...(turn.memoryMetadata ? { memoryMetadata: clonePersistedChatTurnMemoryMetadata(turn.memoryMetadata) } : {}),
        ...(turn.vaultObservationContractVersion === 1 ? clonePersistedVaultObservationEvidenceState(turn) : {}),
        ...(turn.memoryManagementContractVersion === 1 ? cloneManagementEvidenceState(turn) : {}),
        ...(turn.contextUsed ? { contextUsed: turn.contextUsed.map(clonePersistedContextUsedItem) } : {}),
        ...(turn.activityDetails ? { activityDetails: [...turn.activityDetails] } : {}),
        ...(turn.executionSummary ? { executionSummary: cloneThinkingExecutionSummary(turn.executionSummary) } : {}),
        ...(turn.providerReasoningObserved !== undefined
            ? { providerReasoningObserved: turn.providerReasoningObserved }
            : {}),
    };
}

function cloneMessage(message: PersistedChatMessage, discardInvalidGenerationInput: boolean): PersistedChatMessage {
    const pageletAttachment = message.role === "user" ? clonePageletChatAttachment(message.pageletAttachment) : undefined;
    return {
        role: message.role,
        content: message.content,
        ...(message.canvasArtifacts !== undefined || message.canvasArtifactsInvalid === true
            ? message.canvasArtifactsInvalid !== true && parseCanvasArtifacts(message.canvasArtifacts)
                ? { canvasArtifacts: cloneCanvasArtifacts(message.canvasArtifacts!) }
                : { canvasArtifactsInvalid: true as const }
            : {}),
        ...(pageletAttachment ? { pageletAttachment } : {}),
        ...(message.actionStates !== undefined ? { actionStates: cloneActionStates(message.actionStates) } : {}),
        ...(cloneActionStateBinding(message.actionStateBinding)
            ? { actionStateBinding: cloneActionStateBinding(message.actionStateBinding) } : {}),
        ...(message.shareCardEligible !== undefined
            ? { shareCardEligible: message.shareCardEligible }
            : {}),
        ...(message.sourceRecords ? { sourceRecords: message.sourceRecords.map(cloneSourceRecord) } : {}),
        ...(message.runtimeWarnings ? { runtimeWarnings: message.runtimeWarnings.map(cloneRuntimeWarning) } : {}),
        ...(message.turnStatus ? { turnStatus: message.turnStatus } : {}),
        ...(message.images !== undefined ? { images: cloneMessageImages(message.images) } : {}),
        ...(message.hostProvenance !== undefined ? { hostProvenance: cloneChatHostProvenance(message.hostProvenance) } : {}),
        ...(parseRunSourceSelection(message.runSourceSelection)
            ? { runSourceSelection: parseRunSourceSelection(message.runSourceSelection) } : {}),
        ...(cloneRecordedInputLineage(message.inputLineage)
            ? { inputLineage: cloneRecordedInputLineage(message.inputLineage) } : {}),
        ...(message.writingVersionId !== undefined ? { writingVersionId: validateWritingVersionId(message.writingVersionId) } : {}),
        ...(message.writingAction !== undefined ? { writingAction: cloneWritingAction(message.writingAction) } : {}),
        ...(message.writingRecovery !== undefined ? { writingRecovery: cloneWritingRecovery(message.writingRecovery, discardInvalidGenerationInput) } : {}),
        ...(message.agentExecution ? { agentExecution: {
            ...message.agentExecution,
            ...(message.agentExecution.operationIds ? { operationIds: [...message.agentExecution.operationIds] } : {}),
        } } : {}),
        ...(message.sourceDecision ? { sourceDecision: cloneSourceDecision(message.sourceDecision) } : {}),
    };
}

export function cloneSourceDecision(decision: NonNullable<ChatMessage['sourceDecision']>): NonNullable<ChatMessage['sourceDecision']> {
    return { source: decision.source, boundary: {
        allowedPaths: decision.boundary.allowedPaths === null ? null : [...decision.boundary.allowedPaths],
        excludedPaths: [...decision.boundary.excludedPaths], webAllowed: decision.boundary.webAllowed,
    }, ...(decision.excludedPath ? { excludedPath: decision.excludedPath } : {}) };
}

function assertAssetIdentity(old: ImageAsset | undefined, next: ImageAsset): void {
    if (old && (old.originalHash !== next.originalHash || (old.source !== next.source && !(old.source === 'imported' && next.source === 'vault_reference'))
        || old.byteLength !== next.byteLength || old.importDirectory !== next.importDirectory || old.anchorKind !== next.anchorKind)) {
        throw new Error("Image asset content identity cannot change.");
    }
}

function validateWritingVersionId(value: unknown): string {
    if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) throw new Error('Invalid writing version identity');
    return value;
}
function cloneWritingAction(value: unknown): NonNullable<ChatMessage['writingAction']> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid writing action');
    const action = value as Record<string, unknown>;
    if (action.kind !== 'writing') throw new Error('Invalid writing action');
    return { kind: 'writing',
        ...(action.parentVersionId !== undefined
            ? { parentVersionId: validateWritingVersionId(action.parentVersionId) } : {}) };
}
function cloneWritingRecovery(value: unknown, discardInvalidGenerationInput: boolean): ChatWritingRecovery {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid writing recovery');
    const recovery = value as Record<string, unknown>;
    if (typeof recovery.rawText !== 'string' || recovery.rawText.length > 1_000_000
        || !['incomplete', 'provider_incomplete', 'invalid_output', 'source_changed'].includes(String(recovery.reason))) throw new Error('Invalid writing recovery');
    let generationInput: ChatWritingRecovery['generationInput'];
    if (recovery.generationInput !== undefined) {
        if (discardInvalidGenerationInput) {
            try { generationInput = cloneGenerationInputSnapshot(recovery.generationInput); }
            catch { /* Keep the recovery draft; its source identity is now unknown. */ }
        } else {
            generationInput = cloneGenerationInputSnapshot(recovery.generationInput);
        }
    }
    return { requestId: validateWritingVersionId(recovery.requestId), rawText: recovery.rawText,
        reason: recovery.reason as ChatWritingRecovery['reason'],
        ...(recovery.scene !== undefined ? { scene: writingSceneSchema.parse(recovery.scene) } : {}),
        ...(recovery.parentVersionId !== undefined ? { parentVersionId: validateWritingVersionId(recovery.parentVersionId) } : {}),
        ...(recovery.backgroundSourceRefs !== undefined ? { backgroundSourceRefs: cloneWritingRecoverySources(recovery.backgroundSourceRefs) } : {}),
        ...(generationInput !== undefined ? { generationInput } : {}),
        ...(recovery.messageId !== undefined ? { messageId: validateWritingVersionId(recovery.messageId) } : {}) };
}
function cloneWritingRecoverySources(value: unknown): PersistedSourceRef[] {
    if (!Array.isArray(value) || value.length > 2048) throw new Error('Invalid writing recovery sources');
    return value.map((source) => {
        if (!validateSourceRefPathShape(source).ok || hasForbiddenPersistedTextFields(source)) throw new Error('Invalid writing recovery source');
        const ref = source as PersistedSourceRef;
        return { path: ref.path,
            ...(ref.heading !== undefined ? { heading: ref.heading } : {}),
            ...(ref.blockId !== undefined ? { blockId: ref.blockId } : {}),
            ...(ref.contentHash !== undefined ? { contentHash: ref.contentHash } : {}),
            ...(ref.sourceId !== undefined ? { sourceId: ref.sourceId } : {}),
            ...(ref.retrievalOutcomeId !== undefined ? { retrievalOutcomeId: ref.retrievalOutcomeId } : {}) };
    });
}
function writingPrunePlan(versions: WritingVersion[], receipts: SaveReceipt[], conversationId: string, turnIndex?: number,
    recoveryPins: string[] = [], priorCandidates = new Set<string>()): { versions: Set<string>; receipts: Set<string>; candidates: Set<string> } {
    const remove = new Set(versions.filter((v) => priorCandidates.has(v.id)
        || (v.conversationId === conversationId && (turnIndex === undefined || v.turnIndex === turnIndex))).map((v) => v.id));
    const candidates = new Set(remove);
    const pinned = new Set([...receipts.filter((r) => r.state !== 'completed').map((r) => r.writingVersionId), ...recoveryPins]);
    const byId = new Map(versions.map((v) => [v.id, v]));
    const retain = (id: string): void => {
        const visited = new Set<string>();
        let version = byId.get(id);
        while (version && !visited.has(version.id)) {
            visited.add(version.id); remove.delete(version.id);
            version = version.parentVersionId ? byId.get(version.parentVersionId) : undefined;
        }
    };
    for (const version of versions) if (!remove.has(version.id) || pinned.has(version.id)) retain(version.id);
    return { versions: remove, candidates, receipts: new Set(receipts.filter((r) => remove.has(r.writingVersionId) && r.state === 'completed').map((r) => r.id)) };
}
function assertWritingVersionUpdate(previous: WritingVersion | undefined, next: WritingVersion): void {
    if (previous && JSON.stringify(previous) !== JSON.stringify(next)) throw new Error('Writing version is immutable');
}
function assertWritingParent(version: WritingVersion, parent: WritingVersion | undefined): void {
    if (version.parentVersionId && (!parent || parent.conversationId !== version.conversationId)) throw new Error('Writing parent unavailable');
}
function assertTurnWritingVersions(turn: PersistedTurn, get: (id: string) => WritingVersion | undefined): void {
    for (const message of [turn.user, turn.assistant]) {
        if (message.writingVersionId) {
            const version = get(message.writingVersionId);
            if (!version || version.conversationId !== turn.conversationId || version.turnIndex !== turn.turnIndex) throw new Error('Writing turn reference mismatch');
        }
        if (message.writingRecovery?.parentVersionId) {
            const parent = get(message.writingRecovery.parentVersionId);
            if (!parent || parent.conversationId !== turn.conversationId) throw new Error('Writing recovery parent mismatch');
        }
        if (message.writingAction?.parentVersionId && ['running', 'interrupted'].includes(turn.assistant.agentExecution?.state ?? '')) {
            const parent = get(message.writingAction.parentVersionId);
            if (!parent || parent.conversationId !== turn.conversationId) throw new Error('Writing action parent mismatch');
        }
    }
}
function assertReceiptVersion(receipt: SaveReceipt, version: WritingVersion | undefined): void {
    if (!version || version.textHash !== receipt.textHash || version.origin !== receipt.origin) throw new Error('Save version unavailable');
    const refs = new Set(version.associatedImages.map((i) => `${i.ref.assetId}:${i.ref.contentHash}`));
    if (receipt.attachments.some((a) => !refs.has(`${a.ref.assetId}:${a.ref.contentHash}`))) throw new Error('Save image is outside writing version');
}
function addImageOwners(assets: ImageAsset[], refs: ImageRef[], owner: ImageAssetOwner): ImageAsset[] {
    const indexed = new Map(assets.map((asset) => [asset.id, asset]));
    for (const ref of refs) requireImageAsset(indexed.get(ref.assetId), ref);
    return [...new Set(refs.map((r) => r.assetId))].map((id) => changeAssetOwner(indexed.get(id)!, owner, true));
}

function requireImageAsset(value: unknown, input: ImageRef): ImageAsset {
    const ref = cloneImageRef(input);
    if (!value) throw new Error("Image original has not been registered.");
    const asset = cloneImageAsset(value);
    if (asset.id !== ref.assetId || asset.originalHash !== ref.contentHash || asset.state === "preserving") {
        throw new Error("Image reference does not match a preserved original.");
    }
    return asset;
}

function changeAssetOwner(asset: ImageAsset, owner: ImageAssetOwner, add: boolean): ImageAsset {
    const owners = asset.owners.filter((entry) => entry.kind !== owner.kind || entry.id !== owner.id);
    if (add) owners.push({ ...owner });
    return cloneImageAsset({ ...asset, owners });
}

function applyTurnAssetOwners(assets: ImageAsset[], turn: PersistedTurn): ImageAsset[] {
    const refs = [...(turn.user.images ?? []), ...(turn.assistant.images ?? [])].map((image) => cloneImageRef(image.ref));
    const owner: ImageAssetOwner = { kind: "turn", id: imageTurnOwnerId(turn.conversationId, turn.turnIndex) };
    const indexed = new Map(assets.map((asset) => [asset.id, asset]));
    for (const ref of refs) requireImageAsset(indexed.get(ref.assetId), ref);
    const selected = new Set(refs.map((ref) => ref.assetId));
    return assets.filter((asset) => selected.has(asset.id) || asset.owners.some((entry) => entry.kind === owner.kind && entry.id === owner.id))
        .map((asset) => changeAssetOwner(asset, owner, selected.has(asset.id)));
}

function variantEvictions(existing: ImageVariantRecord[], incoming: ImageVariantRecord, maxBytes: number, pinnedIds: readonly string[]): string[] {
    if (!Number.isSafeInteger(maxBytes) || maxBytes < incoming.byteLength) throw new Error("Image cache item exceeds its limit.");
    const previous = existing.filter((variant) => variant.id !== incoming.id);
    let size = previous.reduce((total, variant) => total + variant.byteLength, incoming.byteLength);
    const pins = new Set(pinnedIds);
    const remove: string[] = [];
    for (const variant of previous.sort((a, b) => a.lastUsedAt - b.lastUsedAt)) {
        if (size <= maxBytes) break;
        if (!pins.has(variant.id)) { remove.push(variant.id); size -= variant.byteLength; }
    }
    if (size > maxBytes) throw new Error("Image cache is currently in use.");
    return remove;
}

export function clonePersistedChatTurnMemoryMetadata(metadata: ChatTurnMemoryMetadata): ChatTurnMemoryMetadata {
    return {
        hasMemoryContent: metadata.hasMemoryContent,
        allowedMemorySourcePaths: [...metadata.allowedMemorySourcePaths],
        ...(metadata.contextUsed ? { contextUsed: metadata.contextUsed.map(clonePersistedContextUsedItem) } : {}),
        ...(metadata.sourceRecords ? { sourceRecords: metadata.sourceRecords.map(cloneSourceRecord) } : {}),
        ...(parseRunSourceSelection(metadata.runSourceSelection)
            ? { runSourceSelection: parseRunSourceSelection(metadata.runSourceSelection) } : {}),
        ...(cloneRecordedInputLineage(metadata.inputLineage)
            ? { inputLineage: cloneRecordedInputLineage(metadata.inputLineage) } : {}),
        ...(metadata.contextTrace ? { contextTrace: cloneContextTrace(metadata.contextTrace) } : {}),
        ...(metadata.vaultObservationContractVersion === 1 ? clonePersistedVaultObservationEvidenceState(metadata) : {}),
        ...(metadata.memoryManagementContractVersion === 1 ? cloneManagementEvidenceState(metadata) : {}),
    };
}

function cloneManagementEvidenceState(metadata: Pick<
    ChatTurnMemoryMetadata,
    "memoryManagementEvidence" | "memoryManagementContractVersion" | "memoryManagementEvidenceInvalid"
>): Pick<ChatTurnMemoryMetadata, "memoryManagementEvidence" | "memoryManagementContractVersion" | "memoryManagementEvidenceInvalid"> {
    const invalidState = {
        memoryManagementEvidence: [] as ChatTurnMemoryMetadata["memoryManagementEvidence"],
        memoryManagementContractVersion: 1 as const,
        memoryManagementEvidenceInvalid: true,
    };
    if (metadata.memoryManagementEvidenceInvalid === true || !Array.isArray(metadata.memoryManagementEvidence)) {
        return invalidState;
    }
    if (metadata.memoryManagementEvidence.some(value => !parseMemoryManagementEvidence(value).ok)) return invalidState;
    try {
        return {
            memoryManagementEvidence: metadata.memoryManagementEvidence.map(cloneMemoryManagementEvidence),
            memoryManagementContractVersion: 1 as const,
        };
    } catch {
        return invalidState;
    }
}

export function clonePersistedVaultObservationEvidenceState(metadata: Pick<
    ChatTurnMemoryMetadata,
    "vaultObservationEvidence" | "vaultObservationContractVersion" | "vaultObservationEvidenceInvalid"
>): Pick<ChatTurnMemoryMetadata, "vaultObservationEvidence" | "vaultObservationContractVersion" | "vaultObservationEvidenceInvalid"> {
    const invalidState = {
        vaultObservationEvidence: [] as ChatTurnMemoryMetadata["vaultObservationEvidence"],
        vaultObservationContractVersion: 1 as const,
        vaultObservationEvidenceInvalid: true,
    };
    try {
        if (!Array.isArray(metadata.vaultObservationEvidence)) {
            throw new Error("Vault observation evidence array is missing.");
        }
        assertVaultObservationHistory(metadata.vaultObservationEvidence);
        if (metadata.vaultObservationEvidenceInvalid === true) {
            return invalidState;
        }
        if (metadata.vaultObservationEvidence.some(value => !parseVaultObservationEvidence(value).ok)) {
            throw new Error("invalid evidence");
        }
        return {
            vaultObservationEvidence: metadata.vaultObservationEvidence.map(cloneVaultObservationEvidence),
            vaultObservationContractVersion: 1,
        };
    } catch {
        return invalidState;
    }
}

function cloneContextTrace(trace: NonNullable<ChatTurnMemoryMetadata["contextTrace"]>): NonNullable<ChatTurnMemoryMetadata["contextTrace"]> {
    const { reduction: rawReduction, ...rest } = trace;
    const reduction = cloneContextReductionReceipt(rawReduction);
    return {
        ...rest,
        ...(reduction ? { reduction } : {}),
        usedSourceRefs: trace.usedSourceRefs.map((ref) => ({
            ...ref,
            whyShown: ref.whyShown ? [...ref.whyShown] : undefined,
        })),
        skippedSourceRefs: trace.skippedSourceRefs.map((ref) => ({
            ...ref,
            whyShown: ref.whyShown ? [...ref.whyShown] : undefined,
        })),
        usedMemoryRefs: trace.usedMemoryRefs.map((ref) => ({ ...ref })),
        droppedMemoryRefs: trace.droppedMemoryRefs.map((ref) => ({ ...ref })),
    };
}

export function clonePersistedContextUsedItem(item: ChatContextUsedItem): ChatContextUsedItem {
    const copy: ChatContextUsedItem = { ...item };
    if (item.memoryClaimId) {
        delete copy.sources;
    } else if (item.sources) {
        copy.sources = item.sources.map((source) => ({ ...source }));
    }
    return copy;
}

function cloneRuntimeWarning(warning: ChatRuntimeWarning): ChatRuntimeWarning {
    return {
        ...warning,
        metadata: warning.metadata ? { ...warning.metadata } : undefined,
    };
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error ?? new Error("Chat history store request failed."));
    });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
    return new Promise((resolve, reject) => {
        transaction.oncomplete = () => resolve();
        transaction.onerror = () =>
            reject(transaction.error ?? new Error("Chat history store transaction failed."));
        transaction.onabort = () =>
            reject(transaction.error ?? new Error("Chat history store transaction aborted."));
    });
}

function hashScope(value: string): string {
    let hash = 0x811c9dc5;
    for (let i = 0; i < value.length; i++) {
        hash ^= value.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(36);
}
