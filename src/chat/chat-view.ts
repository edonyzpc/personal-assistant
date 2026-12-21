import { WorkspaceLeaf, MarkdownView, ItemView, Modal, Platform, setIcon, Component, TFile, type EventRef, type ViewStateResult } from 'obsidian';
import type { AIPurpose } from '../ai-services/ai-connection-types';
import { ChatService, type AgentEvent, type ChatAgentStatus, type ChatContextUsedItem, type ChatMessage, type ChatTurnMemoryMetadata } from '../ai-services/chat-service';
import { FALLBACK_CHAT_CONTEXT_WINDOW_TOKENS } from '../ai-services/chat-model-context-window';
import type { PaAgentContextUsageEvent } from '../ai-services/pa-agent-runtime';
import type { PaAgentChatContextWindow } from '../ai-services/context/PaAgentContextBudget';
import { BUNDLED_SKILL_CATALOG } from '../ai-services/bundled-skill-catalog';
import { parseGhostCommand } from '../ghost-publishing/entry';
import { renderGhostPublishingCard } from '../ghost-publishing/card';
import type { ChatSourceScope } from '../ai-services/chat-source-scope';
import { createPaAgentPersistedTurn, readChatHistoryTurnMetadata } from '../ai-services/pa-agent-history';
import { applyOperationsExecutionResult, applyOperationsUndoResult, cloneActionStates, markGhostStatusUnavailable, refreshGhostActionState, refreshImageActionState, refreshWritingSaveStates, type PaAgentActionState } from '../ai-services/pa-agent-result-facts';
import { cloneInputLineage, completeInputLineage, generationInputSnapshotInputLineage, resolveWritingVersionInputLineage,
    unionInputLineages, unknownInputLineage, type InputLineage } from '../ai-services/input-lineage';
import { PaAgentContextOverflowError } from '../ai-services/context';
import {
    paAgentCreateImageCommandDefinition,
    paAgentGhostCommandDefinition,
    paAgentWritingCommandDefinition,
    type PaAgentCommandInvocation,
} from '../ai-services/pa-agent-command';
import { isTaskSourceDecisionBoundary, type TaskSourceDecisionKind } from '../ai-services/task-source-history';
import type {
    ChatRuntimeWarning,
    ChatWritingMaterialContext,
    PaAgentMessage,
    PaAgentPersistedTurn,
    SourceRecord,
    TurnEndStatus,
} from '../ai-services/chat-types';
import type { MemoryMaintenancePlan, MemoryStatusSnapshot } from '../memory-manager';
import {
    createPageletChatHandoffContext,
    clonePageletChatAttachment,
    type PageletChatAttachment,
    type PageletChatHandoffContext,
    type PageletChatHandoffPreparationResult,
} from '../ai-services/pagelet-handoff';
import type { ThinkingActivityRecord, ThinkingStatusView, RenderedMessage, RuntimeWarningViewItem, CanonicalLifecycleUiState, UiTurn, TerminalTurnEntry, TimelineEntry, HistoryTurnEntry } from './types';
import {
    createThinkingExecutionSummary,
    type ThinkingDebugNodeRef,
    type ThinkingExecutionStep,
    type ThinkingExecutionSummary,
} from './execution-summary';
import { confirmChatAction, pickChatConversation } from './modals';
import type { ChatHost } from './ChatHost';
import { ChatNotifications } from './chat-notifications';
import { extractPageletInsightTitle } from '../pagelet/agent/delivery-adapter';
import { matchCanvasCodeElements, parseCanvasBlocks } from './canvas/canvas-blocks';
import { mountCanvasPreview } from './canvas/mountCanvasPreview';
import type { ChatHistoryManager } from './chat-history-manager';
import type { PersistedConversation, PersistedTurn } from './chat-history-store';
import { ConversationPersistence } from './ConversationPersistence';
import { prepareChatMarkdownForDisplay } from './markdown-table-compat';
import { renderMarkdownWithOwner, containsMermaidFence, deferMermaidFences, getMermaidFenceSources, scheduleMermaidEnhancement, renderMermaidSourceWarning } from './mermaid';
import { CHAT_MENU_IDLE_CLOSE_MS, createChatMenuItem, createChatChoiceMenuItem, createChatMenuDivider, createChatMenuLabel, updateChatMenuAvailableWidth } from './menu-helpers';
import { stableHash } from '../pa/helpers';
import { registerMessageLongPress } from './message-long-press';
import {
    formatAgentStatus,
    formatCanonicalTerminalSummary,
    formatCanonicalToolCompletedStatus,
    formatCanonicalToolStatus,
    formatRuntimeWarningDetail,
    formatRuntimeWarningLabel,
    formatSourceSummary,
    formatThinkingDuration,
    formatThinkingResultFact,
    getChatThinkingProcessLocale,
    getContextUsedItemsFromStatus,
    getToolContextUsedInfo,
    mergeContextUsedItems,
    mergeSourceRecords,
    normalizeContextUsedItems,
    normalizeSourceRecords,
    runtimeWarningKey,
} from './formatters';
import {
    createChatRoleIdenticonSessionSeed,
    getChatRoleIdenticonModel,
    type ChatRoleIdenticon,
    type ChatRoleIdenticonModel,
} from './role-identicons';
import { MobileInputAdapter } from './MobileInputAdapter';
import { createQuantumLoader } from '../ui/loaders';
import { NativeMarkdownBridge, type NativeMarkdownInput, type NativeMarkdownPrepared, type NativeMarkdownRenderPhase } from '../ui/native-markdown-bridge';
import { ViewDisplayLifecycle } from '../ui/view-display-lifecycle';
import { LocalRecovery, deleteConversationRecovery, type RecoveryRoute } from '../ui/local-recovery';
import { ReadingPositionController, type ReadingSnapshot } from '../ui/reading-position';
import { decodeComposerRecovery, isEmptyComposerRecovery, projectComposerRecovery, recoverComposerReferences,
    type ComposerRecoveryDraft } from './composer-recovery';
import { getPluginUiLanguage, makePluginTranslator, pluginT } from '../locales/plugin';
import { createContextPagerStateFromChatContextUsed, mergeContextReductionFromMetrics } from '../pa/context-pager';
import type { ContextReductionReceipt } from '../pa/contracts/context-trace';
import {
    cancelPlatformAnimationFrame,
    clearPlatformTimeout,
    getOptionalPlatformDocument,
    getOptionalPlatformWindow,
    getPlatformDocument,
    requestPlatformAnimationFrame,
    setPlatformTimeout,
    setPlatformInterval,
    clearPlatformInterval,
    type PlatformAnimationFrameHandle,
    type PlatformTimeoutHandle,
} from '../platform-dom';
import { VIEW_TYPE_LLM } from './view-type';
import {
    shouldOfferOperationsSaveSuggestion,
    type OperationsSaveSuggestionState,
} from '../ai-services/operations/save-suggestion-policy';
import type {
    OperationsIntent,
} from '../ai-services/operations/types';
import { OperationsReviewSession } from '../ai-services/operations/operations-review-session';
import type { OperationsStatusObservation } from '../ai-services/operations-status-tool';
import { formatOperationsPreview } from '../ai-services/operations/operations-presentation';
import { mountOperationsDiff, type OperationsDiffMountHandle } from './operations-review/mount';
import { projectOperationsReviewResultRows } from './operations-review/OperationsReviewPanel';
import { createChatUiStore, type ChatUiStore } from './ui/chat-ui-store';
import { mountImageTaskCard, type ImageTaskCardMountHandle } from './ui/image-task-mount';
import type { ImageTaskCardActions, ImageTaskMessageAction } from './ui/ImageTaskCard';
import { ShareCardModal } from '../share-card/share-card-modal';
import {
    captureComposerImageTextSource,
    ComposerDraft,
    type ComposerImageIntent,
    type ComposerImageGenerationOptions,
    type ComposerImageTextSource,
    type SentComposerDraft,
    type ComposerSnapshot,
} from './composer-draft';
import { cloneImageRef, cloneMessageImages, type ImageRef, type MessageImage } from './image-types';
import { ImagePreacceptError, imageSubrequestOperationId, type ImageGenerationTask, type ImageGenerationOutput } from './image-generation-types';
import type { CreateImageHostBinding, CreateImageHostRuntime, CreateImageToolInput } from '../ai-services/chat-tool-types';
import { ImageAttachmentDetailModal, renderComposerImageAttachments, renderImageAttachments } from './image-attachment-view';
import { ImageSourcePickerModal, VaultImagePickerModal } from './image-management-modal';
import { GeneratedImageNotePickerModal, saveGeneratedImageToNote } from './image-save-to-note';
import { classifyChatUserProvenanceKind } from '../pa/chat-memory-admission';
import { bindAgentInsightMentions } from '../pa/agent-insight-memory';
import { mergeChatImageMaterials } from '../ai-services/chat-image-identity';
import { WritingRecoveryModal, WritingVersionModal, WritingSaveRecoveryListModal, newWritingActionId, type WritingModalHost } from './writing-modal';
import { mergeWritingImages, type WritingVersion } from './writing-types';
import { ChatImageRequestError } from '../ai-services/image-capability';
import { imageGenerationConnectionIdentity } from '../ai-services/image-generation-connection';
import { imageCountLimit, imageModelChoices, isImageModelSupported } from '../ai-services/featured-image-options';
import {
    cloneGenerationInputSnapshot,
    generationInputNeedsRecoveryConfirmation,
    generationInputRequiresConfirmationDespiteLiveReceipt,
    type GenerationInputSnapshot,
} from '../ai-services/generation-input-snapshot';
import { positionTypeaheadNearCaret } from './typeahead-position';

export { VIEW_TYPE_LLM };
export { formatOperationsPreview };
export const PA_CHAT_SUBAGENT_ICON = "PA_CHAT_SUBAGENT";
export type { ChatMessage };
let sourceScopeMenuSequence = 0;

const LIVE_MARKDOWN_RENDER_COOLDOWN_MS = 32;
const CHAT_DRAWER_HOST_CLASS = 'pa-chat-drawer-host';
const ROLE_IDENTICON_FILL_CLASSES: Record<string, string> = {
    'var(--pa-chat-role-identicon-yellow)': 'pa-chat-role-identicon-fill-yellow',
    'var(--pa-chat-role-identicon-orange)': 'pa-chat-role-identicon-fill-orange',
    'var(--pa-chat-role-identicon-red)': 'pa-chat-role-identicon-fill-red',
    'var(--pa-chat-role-identicon-purple)': 'pa-chat-role-identicon-fill-purple',
    'var(--pa-chat-role-identicon-blue)': 'pa-chat-role-identicon-fill-blue',
};

const PARTIAL_SHARE_CARD_WARNING_TYPES = new Set([
    'assistant_idle_timeout',
    'provider_error',
    'wall_clock_exceeded',
]);

function writingBackgroundSourceRefs(
    records: readonly SourceRecord[],
    generationInput?: GenerationInputSnapshot,
) {
    const actualSources = generationInput?.task.sources;
    const refs = records.filter((record) => record.path && record.citationEligible !== false && !record.redacted
        && (!actualSources || actualSources.some(source => source.dedupKey === record.dedupKey
            && source.boundary === (record.sourceBoundary ?? (record.kind === 'memory-reference' ? 'memory' : 'unknown'))
            && ('path' in source.revision ? source.revision.path : 'path' in source ? source.path : undefined)
                === record.path)));
    return [...new Map(refs.map(record => [record.path!, { path: record.path! }])).values()];
}

function hasPartialShareCardWarning(warnings: readonly ChatRuntimeWarning[] = []): boolean {
    return warnings.some((warning) => PARTIAL_SHARE_CARD_WARNING_TYPES.has(warning.type));
}

function parseCreateImageCommand(value: string): string | null {
    const match = /^\s*@CreateImage(?:\s+([\s\S]*))?\s*$/i.exec(value);
    return match ? (match[1] ?? '').trim() : null;
}

function parseWritingCommand(value: string): string | null {
    const match = /^\s*@Writing(?:\s+([\s\S]*))?\s*$/i.exec(value);
    return match ? (match[1] ?? '').trim() : null;
}

function imageRefToken(ref: ImageRef): string {
    return `${ref.assetId}:${ref.contentHash}`;
}

class GeneratedImagePreviewModal extends Modal {
    private objectUrl?: string;

    constructor(app: ChatHost['app'], private readonly bytes: ArrayBuffer, private readonly mime: string) {
        super(app);
    }

    onOpen(): void {
        this.contentEl.addClass('pa-chat-image-task-preview');
        const urlApi = URL;
        this.objectUrl = urlApi.createObjectURL(new Blob([this.bytes], { type: this.mime }));
        this.contentEl.createEl('img', { attr: { src: this.objectUrl,
            alt: pluginT('plugin.chat.createImage.title', getPluginUiLanguage()) } });
    }

    onClose(): void {
        if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
        this.objectUrl = undefined;
        this.contentEl.empty();
    }
}

async function copyGeneratedImage(ownerDocument: Document, bytes: ArrayBuffer, mime: string,
    assertSourceCurrent?: () => void): Promise<void> {
    const ownerWindow = ownerDocument.defaultView as (Window & { ClipboardItem?: typeof ClipboardItem }) | null;
    const Item = ownerWindow?.ClipboardItem;
    if (!Item || !ownerWindow?.navigator.clipboard?.write) throw new Error('image clipboard unavailable');
    let png = new Blob([bytes], { type: mime });
    if (mime !== 'image/png') {
        const urlApi = URL;
        const url = urlApi.createObjectURL(png);
        const image = ownerDocument.win.createEl('img');
        try {
            await new Promise<void>((resolve, reject) => {
                image.onload = () => resolve();
                image.onerror = () => reject(new Error('image decode failed'));
                image.src = url;
            });
            const canvas = ownerDocument.win.createEl('canvas');
            canvas.width = image.naturalWidth;
            canvas.height = image.naturalHeight;
            const context = canvas.getContext('2d');
            if (!context) throw new Error('image conversion unavailable');
            context.drawImage(image, 0, 0);
            png = await new Promise<Blob>((resolve, reject) => canvas.toBlob(
                blob => blob ? resolve(blob) : reject(new Error('image conversion failed')), 'image/png'));
            canvas.width = 0;
            canvas.height = 0;
        } finally {
            image.onload = null;
            image.onerror = null;
            image.src = '';
            urlApi.revokeObjectURL(url);
        }
    }
    assertSourceCurrent?.();
    await ownerWindow.navigator.clipboard.write([new Item({ 'image/png': png })]);
}

async function downloadGeneratedImage(ownerDocument: Document, bytes: ArrayBuffer, mime: string, filename: string): Promise<void> {
    const ownerWindow = ownerDocument.defaultView;
    if (!ownerWindow) throw new Error('device export unavailable');
    const blob = new Blob([bytes], { type: mime });
    if (Platform.isMobile) {
        const file = new File([blob], filename, { type: mime });
        const navigatorWithShare = ownerWindow.navigator as Navigator & {
            canShare?: (data: ShareData) => boolean;
            share?: (data: ShareData) => Promise<void>;
        };
        const shareData = { files: [file], title: filename };
        if (!navigatorWithShare.canShare?.(shareData) || !navigatorWithShare.share) {
            throw new Error('device export unavailable');
        }
        await navigatorWithShare.share(shareData);
        return;
    }
    const url = URL.createObjectURL(blob);
    try {
        const link = ownerDocument.win.createEl('a');
        link.href = url;
        link.download = filename;
        ownerDocument.body.appendChild(link);
        link.click();
        link.remove();
    } finally {
        setPlatformTimeout(() => URL.revokeObjectURL(url), 60_000);
    }
}

function isExplicitCompletedShareCardStatus(
    status: string | undefined,
    warnings: readonly ChatRuntimeWarning[] = [],
): boolean {
    return status === 'completed'
        || (status === 'completed_with_warning' && !hasPartialShareCardWarning(warnings));
}

function isCompletedShareCardStatus(
    status: string | undefined,
    warnings: readonly ChatRuntimeWarning[] = [],
): boolean {
    return status === undefined || isExplicitCompletedShareCardStatus(status, warnings);
}

function isShareCardEligibleAssistant(message: ChatMessage): boolean {
    return message.role === 'assistant'
        && message.content.trim().length > 0
        && message.shareCardEligible !== false
        && isCompletedShareCardStatus(message.canonicalTurn?.status, message.runtimeWarnings);
}

function isInterruptedAssistant(message: ChatMessage): boolean {
    return message.agentExecution?.state === 'interrupted'
        || (message.runtimeWarnings?.some((warning) => warning.type === 'partial_output_error'
            || warning.type === 'user_abort' || warning.type === 'agent_interrupted') ?? false);
}

type PageletNoteSource = { path: string; title: string };
type PageletAttachmentSources = {
    anchor: PageletNoteSource;
    notes: PageletNoteSource[];
    webUrls: string[];
};

function pageletSourceTitle(path: string, title: string | undefined): string {
    return title && title !== path ? title : path.split('/').pop() ?? path;
}

function pageletAttachmentSources(context: PageletChatHandoffContext): PageletAttachmentSources {
    const titleByPath = new Map<string, string | undefined>();
    for (const source of context.sourceRefs) {
        if (!titleByPath.has(source.path)) titleByPath.set(source.path, source.title);
    }
    const anchorPath = context.anchor.path;
    const anchor: PageletNoteSource = {
        path: anchorPath,
        title: pageletSourceTitle(anchorPath, titleByPath.get(anchorPath)),
    };
    const notes: PageletNoteSource[] = [];
    const seenNotes = new Set<string>();
    for (const path of [...context.sources.map(source => source.path),
        ...context.sourceRefs.map(source => source.path)]) {
        if (path === anchorPath || seenNotes.has(path)) continue;
        seenNotes.add(path);
        notes.push({ path, title: pageletSourceTitle(path, titleByPath.get(path)) });
    }

    const webUrls: string[] = [];
    const seenWebUrls = new Set<string>();
    for (const url of context.webUrls) {
        if (!url || seenWebUrls.has(url)) continue;
        seenWebUrls.add(url);
        webUrls.push(url);
    }
    return { anchor, notes, webUrls };
}

type MarkdownRenderOptions = {
    forceScroll?: boolean;
    observeMermaidLayout?: boolean;
    deferMermaid?: boolean;
    onScrollSettled?: () => void;
};

type MemoryChipState = {
    label: string;
    visualState: "ready" | "preparing" | "needs-update" | "needs-setup" | "unavailable";
    actionLabel?: string;
    actionKind?: "prepare" | "update" | "status";
};

type ContextUsageReading = {
    attemptId: string;
    tokens: number;
    estimated: boolean;
};

type ContextUsageState = {
    owner: string;
    routeKey: string;
    current?: ContextUsageReading;
    last?: ContextUsageReading;
};

const CONTEXT_USAGE_RING_RADIUS = 7;
const CONTEXT_USAGE_RING_CIRCUMFERENCE = 2 * Math.PI * CONTEXT_USAGE_RING_RADIUS;
const CONTEXT_USAGE_SVG_NAMESPACE = 'http://www.w3.org/2000/svg';

function formatContextUsageTokenValue(tokens: number): string {
    if (tokens < 10_000) return tokens.toLocaleString(getPluginUiLanguage() === 'zh' ? 'zh-CN' : 'en-US');
    return new Intl.NumberFormat(getPluginUiLanguage() === 'zh' ? 'zh-CN' : 'en-US', {
        notation: 'compact',
        maximumFractionDigits: 1,
    }).format(tokens);
}

function formatContextUsagePercent(tokens: number, windowTokens: number): string {
    return String(Math.max(0, Math.round(tokens / windowTokens * 100)));
}

function createMessageActionButton(
    parent: HTMLElement,
    { cls, icon, label }: { cls: string; icon: string; label: string },
): HTMLButtonElement {
    const button = parent.createEl('button', {
        cls: `message-action-button ${cls}`,
        attr: {
            type: 'button',
            'aria-label': label,
            title: label,
        },
    });
    setIcon(button, icon);
    return button;
}

const MEMORY_CHIP_STATE_CLASSES = [
    "personal-assistant-ai-statusbar-ready",
    "personal-assistant-ai-statusbar-needs-update",
    "personal-assistant-ai-statusbar-needs-setup",
    "personal-assistant-ai-statusbar-unavailable",
];
export { CHAT_MENU_IDLE_CLOSE_MS } from './menu-helpers';




export class LLMView extends ItemView {
    private recoveryRoute: Partial<RecoveryRoute> | undefined;
    private localRecovery: LocalRecovery<ComposerRecoveryDraft> | null = null;
    private readingPosition: ReadingPositionController | null = null;
    private flushRecovery: (() => void) | null = null;
    private restoreRecoveryRoute: (() => Promise<void>) | null = null;
    private readonly host: ChatHost;
    private readonly notifications: ChatNotifications;
    result: string = '';
    responseDiv!: HTMLDivElement;
    abortController: AbortController | null = null;
    chatHistory: ChatMessage[] = [];
    private chatService!: ChatService;
    private chatServiceInitialized = false;
    private viewSessionId = 0;
    private activeTurnId = 0;
    private activeTurnCancelled = false;
    private activeThinkingTimerReleaser: (() => void) | null = null;
    private scheduledScrollFrame: PlatformAnimationFrameHandle | null = null;
    private panelResizeObserver: ResizeObserver | null = null;
    private statusBarResizeObserver: ResizeObserver | null = null;
    private statusBarMutationObserver: MutationObserver | null = null;
    private statusBarClearanceFrame: PlatformAnimationFrameHandle | null = null;
    private statusBarResizeHandler: (() => void) | null = null;
    private statusBarResizeWindow: Window | null = null;
    private readonly mobileInputAdapter: MobileInputAdapter;
    private readonly conversationPersistence: ConversationPersistence;
    private memoryStatusUnsubscribe: (() => void) | null = null;
    private settingsChangeUnsubscribe: (() => void) | null = null;
    private chatContextWindowUnsubscribe: (() => void) | null = null;
    private markdownRenderOwners = new Set<Component>();
    private readonly markdownBridges = new Set<NativeMarkdownBridge>();
    private chatUiStore: ChatUiStore | null = null;
    private viewDisplayLifecycle: ViewDisplayLifecycle | null = null;
    private readonly knownChatRenderBuffers = new WeakSet<HTMLElement>();
    private chatDrawerHost: HTMLElement | null = null;
    private composerTextArea: HTMLTextAreaElement | null = null;
    private composerDraft: ComposerDraft<MessageImage> | null = null;
    private readonly messageElementCleanups = new Map<HTMLElement, () => void>();
    private syncComposerControlsForExternalPrefill: (() => void) | null = null;
    private pendingPageletHandoff: PageletChatHandoffContext | null = null;
    private renderPageletHandoffForOpenView: (() => void) | null = null;
    private preparePageletHandoffForOpenView: ((
        context: PageletChatHandoffContext,
        signal?: AbortSignal,
    ) => Promise<PageletChatHandoffPreparationResult>) | null = null;
    private pageletHandoffPreparationChain: Promise<void> = Promise.resolve();
    private viewTeardownCallbacks = new Set<() => void>();
    private roleIdenticonSessionSeed = createChatRoleIdenticonSessionSeed();
    private readonly operationsSuggestionStateByConversation = new Map<string, OperationsSaveSuggestionState>();
    private readonly operationsReviewSessions = new Map<string, OperationsReviewSession>();

    get isStreaming(): boolean {
        return this.abortController !== null;
    }

    prefillComposer(prompt: string): boolean {
        if (!this.composerTextArea || !this.syncComposerControlsForExternalPrefill) return false;
        if (this.composerDraft?.hasDraft('')) return false;
        if (this.composerTextArea.value.trim().length > 0 && this.composerTextArea.value !== prompt) {
            this.composerTextArea.focus();
            return false;
        }
        this.composerTextArea.value = prompt;
        this.composerDraft?.touchText();
        this.syncComposerControlsForExternalPrefill();
        this.composerTextArea.focus();
        return true;
    }

    prefillImageDraft(text: string, source?: ComposerImageTextSource): boolean {
        if (this.isStreaming || !this.composerTextArea || !this.composerDraft
            || !this.syncComposerControlsForExternalPrefill) return false;
        if (this.composerDraft.hasDraft('')) return false;
        if (this.composerTextArea.value.trim().length > 0) return false;
        this.composerTextArea.value = text;
        this.composerDraft.touchText();
        this.composerDraft.setImageIntent({
            referenceImageRefs: [],
            ...(source ? { textSource: source } : {}),
            ...(this.host.getImageGenerationOptions ? { generationOptions: source
                ? this.sourceImageGenerationOptions()! : this.host.getImageGenerationOptions() } : {}),
        });
        this.syncComposerControlsForExternalPrefill();
        this.composerTextArea.focus();
        return true;
    }

    private sourceImageGenerationOptions(): ComposerImageGenerationOptions | undefined {
        const options = this.host.getImageGenerationOptions?.();
        if (!options) return undefined;
        const connection = this.host.captureImageGenerationConnection?.();
        return { ...options, model: connection?.sourceImageModel ?? options.model };
    }

    async preparePageletHandoff(
        context: PageletChatHandoffContext,
        signal?: AbortSignal,
    ): Promise<PageletChatHandoffPreparationResult> {
        let normalized: PageletChatHandoffContext;
        try {
            normalized = createPageletChatHandoffContext(context);
        } catch (error) {
            this.host.log("Could not prepare Pagelet Chat context", error);
            return { status: "invalid" };
        }

        const execute = async (): Promise<PageletChatHandoffPreparationResult> => {
            if (signal?.aborted) return { status: "unavailable" };
            const prepare = this.preparePageletHandoffForOpenView;
            if (!prepare) return { status: "unavailable" };
            try {
                return await prepare(normalized, signal);
            } catch (error) {
                this.host.log("Could not prepare Pagelet Chat context", error);
                return { status: "invalid" };
            }
        };
        const request = this.pageletHandoffPreparationChain.then(execute, execute);
        this.pageletHandoffPreparationChain = request.then(
            () => undefined,
            () => undefined,
        );
        return await request;
    }

    constructor(leaf: WorkspaceLeaf, host: ChatHost) {
        super(leaf);
        this.host = host;
        this.notifications = new ChatNotifications({
            close: () => pluginT('plugin.chat.action.close', getPluginUiLanguage()),
            cancel: () => pluginT('plugin.chat.action.cancel', getPluginUiLanguage()),
            noticeTitle: () => pluginT('plugin.chat.notification.title', getPluginUiLanguage()),
        });
        this.chatService = host.createChatService(this.notifications.target);
        this.chatServiceInitialized = true;
        this.mobileInputAdapter = new MobileInputAdapter(this.containerEl, (message, ...args) => {
            this.host.log(message, ...args);
        });
        this.conversationPersistence = new ConversationPersistence({
            getManager: () => host.chatHistoryManager,
            log: (message, error) => host.log(message, error),
            onConversationBound: conversationId => {
                this.localRecovery?.bindConversation(conversationId);
                if (this.localRecovery) this.app.workspace.requestSaveLayout?.();
            },
            scheduleMemoryExtractionAfterChatTurn: (conversationId, turnCount) => {
                host.scheduleMemoryExtractionAfterChatTurn(conversationId, turnCount);
            },
        });
    }

    private getChatHistoryManager(): ChatHistoryManager | undefined {
        return this.host.chatHistoryManager;
    }

    private createMarkdownRenderOwner(): Component {
        const owner = new Component();
        owner.load();
        this.markdownRenderOwners.add(owner);
        return owner;
    }

    private unloadMarkdownRenderOwner(owner?: Component | null) {
        if (!owner || !this.markdownRenderOwners.delete(owner)) return;
        owner.unload();
    }

    private unloadAllMarkdownRenderOwners() {
        for (const bridge of [...this.markdownBridges]) bridge.dispose(true);
        this.markdownBridges.clear();
        for (const cleanup of this.messageElementCleanups.values()) cleanup();
        this.messageElementCleanups.clear();
        for (const owner of this.markdownRenderOwners) {
            owner.unload();
        }
        this.markdownRenderOwners.clear();
    }

    private registerViewTeardown(callback: () => void): () => void {
        this.viewTeardownCallbacks.add(callback);
        return () => {
            this.viewTeardownCallbacks.delete(callback);
        };
    }

    private runViewTeardownCallbacks(): void {
        const callbacks = Array.from(this.viewTeardownCallbacks);
        this.viewTeardownCallbacks.clear();
        for (const callback of callbacks) {
            try {
                callback();
            } catch (error) {
                this.host.log?.("Could not tear down chat view resource", error);
            }
        }
    }

    getViewType(): string {
        return VIEW_TYPE_LLM;
    }

    getDisplayText(): string {
        return pluginT("plugin.chat.displayText", getPluginUiLanguage());
    }

    getIcon(): string {
        return PA_CHAT_SUBAGENT_ICON;
    }

    getState(): Record<string, unknown> {
        const route = this.localRecovery ? this.localRecovery.workspaceRoute : this.recoveryRoute;
        return route?.slotId ? { slotId: route.slotId, conversationId: route.conversationId ?? null } : {};
    }

    async setState(state: unknown, _result?: ViewStateResult): Promise<void> {
        const route = state && typeof state === 'object' ? state as Partial<RecoveryRoute> : {};
        if (typeof route.slotId !== 'string' || !route.slotId
            || (route.conversationId !== null && typeof route.conversationId !== 'string')) return;
        if (this.localRecovery?.route.slotId === route.slotId
            && this.localRecovery.route.conversationId === route.conversationId) return;
        this.flushRecovery?.();
        this.recoveryRoute = { slotId: route.slotId, conversationId: route.conversationId };
        await this.restoreRecoveryRoute?.();
    }

    async onOpen() {
        const sessionId = this.startViewSession();
        const composerDraft = new ComposerDraft<MessageImage>();
        this.composerDraft = composerDraft;
        this.registerViewTeardown(() => composerDraft.dispose());
        this.resetRoleIdenticonSessionSeed();
        const t = makePluginTranslator(getPluginUiLanguage());
        const notify = (message: string, duration?: number): boolean =>
            this.notifications.target.notify(message, duration);
        const chatUiStore = createChatUiStore();
        this.chatUiStore = chatUiStore;
        const transientMenuClosers = new Set<() => void>();
        const closeTransientMenus = () => {
            chatUiStore.getState().closeTaskMenus();
            for (const close of transientMenuClosers) close();
        };
        this.registerViewTeardown(() => transientMenuClosers.clear());
        const thinkingLocale = getChatThinkingProcessLocale();
        const thinkingT = (key: string, params?: Readonly<Record<string, string | number>>) =>
            pluginT(key, thinkingLocale, params);
        const { containerEl } = this;
        containerEl.empty();
        containerEl.classList.add('llm-view');
        containerEl.classList.add('pa-chat-view');
        this.markChatDrawerHost(containerEl);
        this.observePanelDensity(containerEl);
        this.observeStatusBarClearance(containerEl);
        this.viewDisplayLifecycle?.dispose();
        let chatViewVisible = true;
        const viewDisplayLifecycle = new ViewDisplayLifecycle(
            containerEl,
            this.app.workspace as unknown as ConstructorParameters<typeof ViewDisplayLifecycle>[1],
            {
                onVisibilityChange: visible => {
                    chatViewVisible = visible;
                    this.notifications.setVisible(visible);
                    chatUiStore.getState().setViewVisible(visible);
                    if (!visible) closeTransientMenus();
                    if (!visible && this.scheduledScrollFrame !== null) {
                        cancelPlatformAnimationFrame(this.scheduledScrollFrame);
                        this.scheduledScrollFrame = null;
                    }
                    for (const bridge of this.markdownBridges) bridge.setDisplayPaused('view', !visible);
                    if (!visible) this.flushRecovery?.();
                    else this.readingPosition?.notifyLayout();
                },
                onDocumentChange: document => {
                    this.notifications.rebind(document);
                    closeTransientMenus();
                    for (const bridge of this.markdownBridges) bridge.rebindDocument(document);
                    this.readingPosition?.rebindDocument();
                },
            },
        );
        this.viewDisplayLifecycle = viewDisplayLifecycle;
        this.registerViewTeardown(() => {
            viewDisplayLifecycle.dispose();
            if (this.viewDisplayLifecycle === viewDisplayLifecycle) this.viewDisplayLifecycle = null;
        });

        const chatContainer = containerEl.createDiv({ cls: 'llm-chat-container pa-chat-container' });

        const inputDiv = containerEl.createDiv({ cls: 'llm-input pa-chat-input' });
        this.mobileInputAdapter.setupMobileTabBarAutoHide(containerEl);
        containerEl.createDiv({
            cls: 'pa-chat-keyboard-spacer',
            attr: { 'aria-hidden': 'true' },
        });
        this.notifications.attach(containerEl, { messageArea: chatContainer, input: inputDiv });
        this.notifications.setVisible(chatViewVisible);
        viewDisplayLifecycle.start();
        this.registerViewTeardown(() => this.notifications.dispose());
        const pageletAttachment = inputDiv.createDiv({
            cls: 'pa-chat-pagelet-attachment',
            attr: {
                role: 'group',
                'aria-label': t("plugin.chat.pageletAttachment.title"),
            },
        });
        pageletAttachment.hidden = true;
        let renderEmptyStateForPagelet: (() => void) | null = null;
        this.registerViewTeardown(() => { renderEmptyStateForPagelet = null; });
        const renderPageletReadingDetails = (parent: HTMLElement, context: PageletChatHandoffContext) => {
            const sources = pageletAttachmentSources(context);
            const sourceStatus = parent.createDiv({
                cls: 'pa-chat-pagelet-attachment__source-status',
                attr: { role: 'status' },
            });
            sourceStatus.hidden = true;
            const openNoteSource = async (source: PageletNoteSource) => {
                const opened = await this.openPageletAttachmentNote(source.path);
                if (!this.containerEl.isConnected || !this.containerEl.contains(sourceStatus)) return;
                sourceStatus.hidden = opened;
                sourceStatus.textContent = opened
                    ? ''
                    : t('plugin.chat.pageletAttachment.noteUnavailable');
            };

            const anchorButton = parent.createEl('button', {
                cls: 'pa-chat-pagelet-attachment__anchor-note',
                text: t('plugin.chat.pageletAttachment.originalNote', { note: sources.anchor.title }),
                attr: { type: 'button' },
            });
            anchorButton.onclick = () => { void openNoteSource(sources.anchor); };

            const sourceCount = sources.notes.length + sources.webUrls.length;
            if (sourceCount > 0) {
                const sourceDetails = parent.createEl('details', {
                    cls: 'pa-chat-pagelet-attachment__sources',
                });
                sourceDetails.createEl('summary', {
                    text: t('plugin.chat.pageletAttachment.sourceCount', { count: sourceCount }),
                });
                const sourceBody = sourceDetails.createDiv({
                    cls: 'pa-chat-pagelet-attachment__disclosure-body',
                });
                const noteList = sourceBody.createEl('ul');
                for (const source of sources.notes) {
                    const item = noteList.createEl('li');
                    const sourceButton = item.createEl('button', {
                        cls: 'pa-chat-pagelet-attachment__source-note',
                        text: source.title === source.path ? source.path : `${source.title} — ${source.path}`,
                        attr: { type: 'button' },
                    });
                    sourceButton.onclick = () => { void openNoteSource(source); };
                }
                if (sources.webUrls.length > 0) {
                    const webList = sourceBody.createEl('ul');
                    for (const url of sources.webUrls) {
                        webList.createEl('li').createEl('a', {
                            cls: 'pa-chat-pagelet-attachment__source-web',
                            text: url,
                            attr: {
                                href: url,
                                target: '_blank',
                                rel: 'noopener noreferrer',
                            },
                        });
                    }
                }
                sourceBody.createDiv({
                    cls: 'pa-chat-pagelet-attachment__source-hint',
                    text: t('plugin.chat.pageletAttachment.sourceHint'),
                });
            }

            const fullDetails = parent.createEl('details', {
                cls: 'pa-chat-pagelet-attachment__full',
            });
            fullDetails.createEl('summary', {
                text: t('plugin.chat.pageletAttachment.fullDiscovery'),
            });
            const fullBody = fullDetails.createDiv({
                cls: 'pa-chat-pagelet-attachment__disclosure-body',
            });
            fullBody.createDiv({
                cls: 'pa-chat-pagelet-attachment__body',
                text: context.body,
            });
            if (context.whyNow.length > 0) {
                const whyNow = fullBody.createDiv({ cls: 'pa-chat-pagelet-attachment__section' });
                whyNow.createDiv({
                    cls: 'pa-chat-pagelet-attachment__label',
                    text: t('plugin.chat.pageletAttachment.whyNow'),
                });
                const list = whyNow.createEl('ul');
                for (const reason of context.whyNow) list.createEl('li', { text: reason });
            }

            if (context.bodyHash && this.host.hasLivePageletReading?.({
                anchorPath: context.anchor.path,
                candidateId: context.id,
                bodyHash: context.bodyHash,
            }) === true) {
                const revealStatus = fullBody.createDiv({
                    cls: 'pa-chat-pagelet-attachment__reveal-status',
                    attr: { role: 'status' },
                });
                revealStatus.hidden = true;
                const revealButton = fullBody.createEl('button', {
                    cls: 'pa-chat-pagelet-attachment__reveal',
                    text: t('plugin.chat.pageletAttachment.viewInPagelet'),
                    attr: { type: 'button' },
                });
                const target = {
                    anchorPath: context.anchor.path,
                    candidateId: context.id,
                    bodyHash: context.bodyHash,
                };
                revealButton.onclick = () => {
                    void Promise.resolve(this.host.revealPageletReading?.(target) ?? Promise.resolve(false))
                        .catch(() => false)
                        .then(revealed => {
                            if (!this.containerEl.isConnected || !this.containerEl.contains(fullDetails) || revealed) return;
                            fullDetails.open = true;
                            revealStatus.hidden = false;
                            revealStatus.textContent = t('plugin.chat.pageletAttachment.revealUnavailable');
                        });
                };
            }
        };

        const renderPageletHandoff = () => {
            pageletAttachment.empty();
            const context = this.pendingPageletHandoff;
            const needsReselection = composerDraft.snapshot('').pageletReselectionRequired === true;
            pageletAttachment.hidden = context === null && !needsReselection;
            renderEmptyStateForPagelet?.();
            if (!context && !needsReselection) return;

            const header = pageletAttachment.createDiv({ cls: 'pa-chat-pagelet-attachment__header' });
            header.createDiv({
                cls: 'pa-chat-pagelet-attachment__title',
                text: t("plugin.chat.pageletAttachment.title"),
            });
            const removeButton = header.createEl('button', {
                cls: 'pa-chat-pagelet-attachment__remove',
                attr: {
                    type: 'button',
                    'aria-label': t("plugin.chat.pageletAttachment.remove"),
                    title: t("plugin.chat.pageletAttachment.remove"),
                },
            });
            removeButton.disabled = this.isStreaming;
            setIcon(removeButton, 'x');
            removeButton.createSpan({
                cls: 'pa-sr-only',
                text: t("plugin.chat.pageletAttachment.remove"),
            });
            removeButton.onclick = () => {
                if (this.isStreaming) return;
                this.clearPendingPageletHandoff();
                syncComposerControls();
                textArea.focus();
            };

            if (!context) {
                pageletAttachment.createDiv({ cls: 'pa-chat-pagelet-attachment__body',
                    text: t('plugin.chat.recovery.reselectPagelet') });
                return;
            }

            pageletAttachment.createDiv({
                cls: 'pa-chat-pagelet-attachment__content-clue',
                text: extractPageletInsightTitle(context.body),
            });
            pageletAttachment.createDiv({
                cls: 'pa-chat-pagelet-attachment__verified-at',
                text: t("plugin.chat.pageletAttachment.preparedAt", {
                    time: new Date(context.preparedAt).toLocaleString(
                        getPluginUiLanguage() === 'zh' ? 'zh-CN' : 'en-US',
                    ),
                }),
            });
            renderPageletReadingDetails(pageletAttachment, context);
        };
        this.renderPageletHandoffForOpenView = renderPageletHandoff;
        renderPageletHandoff();
        const composerRow = inputDiv.createDiv({ cls: 'pa-chat-composer-row' });
        const imageDraftEl = composerRow.createDiv({ cls: 'pa-chat-image-draft' });
        imageDraftEl.hidden = true;
        const imageIntentEl = composerRow.createDiv({ cls: 'pa-chat-create-image-intent' });
        imageIntentEl.hidden = true;
        const imageIntentTitle = imageIntentEl.createSpan({ cls: 'pa-chat-create-image-title' });
        const imageSourceControl = imageIntentEl.createSpan({ cls: 'pa-chat-popover-control' });
        const imageSourceButton = imageSourceControl.createEl('button', {
            cls: 'pa-chat-icon-button pa-chat-create-image-source-button',
            attr: {
                type: 'button',
                'aria-haspopup': 'dialog',
                'aria-expanded': 'false',
                'aria-label': t('plugin.chat.createImage.source.control'),
                title: t('plugin.chat.createImage.source.control'),
            },
        });
        const imageSourceMenu = imageSourceControl.createDiv({
            cls: 'pa-chat-menu pa-chat-create-image-source-menu',
            attr: {
                role: 'dialog',
                'aria-modal': 'false',
                'aria-label': t('plugin.chat.createImage.source.control'),
                tabindex: '-1',
            },
        });
        imageSourceMenu.hidden = true;
        imageSourceButton.setAttribute('aria-controls', `pa-chat-create-image-source-menu-${sessionId}`);
        imageSourceMenu.id = `pa-chat-create-image-source-menu-${sessionId}`;
        const imageCloseButton = imageIntentEl.createEl('button', {
            cls: 'pa-chat-icon-button pa-chat-create-image-close',
            attr: {
                type: 'button',
                title: t('plugin.chat.createImage.removeAction'),
                'aria-label': t('plugin.chat.createImage.removeAction'),
            },
        });
        setIcon(imageCloseButton, 'x');
        const writingIntentEl = composerRow.createDiv({ cls: 'pa-chat-writing-intent' });
        writingIntentEl.hidden = true;
        const ghostIntentEl = composerRow.createDiv({ cls: 'pa-chat-ghost-intent' });
        ghostIntentEl.hidden = true;
        const textArea = composerRow.createEl('textarea', {
            attr: { rows: '3', placeholder: t("plugin.chat.placeholder.askAboutNotes") }
        });
        const skillTypeahead = inputDiv.createDiv({
            cls: 'pa-chat-skill-typeahead',
            attr: {
                role: 'listbox',
                'aria-label': t("plugin.chat.skillGuides"),
            },
        });
        skillTypeahead.hidden = true;
        const actionTypeahead = inputDiv.createDiv({
            cls: 'pa-chat-skill-typeahead pa-chat-action-typeahead',
            attr: { role: 'listbox', 'aria-label': t('plugin.chat.action.choose') },
        });
        actionTypeahead.hidden = true;
        let chooseActionTypeahead: (() => void) | undefined;
        let composing = false;
        textArea.addEventListener('compositionstart', () => { composing = true; hideActionTypeahead(); });
        textArea.addEventListener('compositionend', () => {
            composing = false;
            composerDraft.touchText();
            syncComposerControls();
            renderSkillTypeahead();
        });

        textArea.addEventListener('keydown', (e: KeyboardEvent) => {
            // IME confirmation can arrive after compositionend with keyCode 229.
            if (e.isComposing || e.keyCode === 229) return;
            if (e.key === 'Escape' && (!skillTypeahead.hidden || !actionTypeahead.hidden)) {
                e.preventDefault();
                hideSkillTypeahead();
                hideActionTypeahead();
                return;
            }
            if (e.key !== 'Enter' || e.shiftKey) return;
            if (!actionTypeahead.hidden && chooseActionTypeahead) {
                e.preventDefault();
                chooseActionTypeahead();
                return;
            }
            if (isGenerating()) {
                e.preventDefault();
                showComposerHint(t("plugin.chat.hint.waitForAnswer"));
                return;
            }
            if (composerDraft.canSend(textArea.value)) {
                e.preventDefault();
                sendButton.click();
            }
        });
        textArea.addEventListener('input', () => {
            composerDraft.touchText();
            hideComposerHint();
            renderSkillTypeahead();
            syncComposerControls();
        });
        const primeComposerTextAreaFocus = (event: Event) => {
            if (event.defaultPrevented) return;
            if (!this.shouldFocusComposerTextArea(event.target, composerRow, textArea)) return;
            this.focusComposerTextArea(textArea);
        };
        composerRow.addEventListener('pointerdown', primeComposerTextAreaFocus, { passive: true });
        composerRow.addEventListener('touchstart', primeComposerTextAreaFocus, { passive: true });
        composerRow.addEventListener('click', (event) => {
            if (event.defaultPrevented) return;
            if (!this.shouldFocusComposerTextArea(event.target, composerRow, textArea)) return;
            this.focusComposerTextArea(textArea);
        });

        const buttonDiv = composerRow.createDiv({ cls: 'llm-buttons pa-chat-buttons pa-chat-composer-actions' });
        const leftActionsControl = buttonDiv.createSpan({
            cls: 'pa-chat-composer-action-group pa-chat-composer-left-actions',
        });
        const imageActionsControl = leftActionsControl.createSpan({
            cls: 'pa-chat-composer-action-group pa-chat-image-actions',
        });
        const addImageButton = imageActionsControl.createEl('button', {
            cls: 'pa-chat-icon-button pa-chat-add-images',
            attr: { type: 'button', title: t('plugin.chat.images.add'), 'aria-label': t('plugin.chat.images.add') },
        });
        setIcon(addImageButton, 'image-plus');
        const imageOptionsControl = imageActionsControl.createSpan({ cls: 'pa-chat-popover-control' });
        imageOptionsControl.hidden = true;
        const imageOptionsButton = imageOptionsControl.createEl('button', {
            cls: 'pa-chat-icon-button pa-chat-image-options-button',
            attr: {
                type: 'button',
                title: t('plugin.chat.createImage.optionsControl'),
                'aria-label': t('plugin.chat.createImage.optionsControl'),
                'aria-haspopup': 'dialog',
                'aria-expanded': 'false',
            },
        });
        setIcon(imageOptionsButton, 'sliders-horizontal');
        const imageOptionsMenu = imageOptionsControl.createDiv({
            cls: 'pa-chat-menu pa-chat-create-image-options-menu',
            attr: {
                role: 'dialog',
                'aria-modal': 'false',
                'aria-label': t('plugin.chat.createImage.optionsControl'),
                tabindex: '-1',
            },
        });
        imageOptionsMenu.hidden = true;
        imageOptionsButton.setAttribute('aria-controls', `pa-chat-create-image-options-menu-${sessionId}`);
        imageOptionsMenu.id = `pa-chat-create-image-options-menu-${sessionId}`;
        const imagePicker = buttonDiv.createEl('input', { attr: { type: 'file', accept: 'image/*,.heic,.heif,.svg', multiple: '' } });
        imagePicker.hidden = true;
        const originalPicker = buttonDiv.createEl('input', { attr: { type: 'file', multiple: '' } });
        originalPicker.hidden = true;
        const rightActionsControl = buttonDiv.createSpan({
            cls: 'pa-chat-composer-action-group pa-chat-composer-right-actions',
        });
        createChatMenuLabel(imageOptionsMenu, t('plugin.chat.createImage.options'), 'sliders-horizontal');
        const imageOptionsRow = imageOptionsMenu.createDiv({ cls: 'pa-chat-create-image-option-row' });
        const imageModelLabel = imageOptionsRow.createEl('label', {
            cls: 'pa-chat-create-image-model-label',
            text: t('plugin.chat.createImage.model'),
        });
        const imageModelSelect = imageModelLabel.createEl('select', {
            cls: 'pa-chat-create-image-model-select',
        });
        const imageCountLabel = imageOptionsRow.createEl('label', {
            cls: 'pa-chat-create-image-count-label',
            text: t('plugin.chat.createImage.count'),
        });
        const imageCountSelect = imageCountLabel.createEl('select', {
            cls: 'pa-chat-create-image-count-select',
        });
        const imagePlainOptionsNote = imageOptionsMenu.createDiv({
            cls: 'pa-chat-create-image-plain-options',
        });
        const sourceScopeControl = rightActionsControl.createSpan({ cls: 'pa-chat-source-scope-control' });
        const sourceScopeButton = sourceScopeControl.createEl('button', {
            cls: 'pa-chat-icon-button pa-chat-source-scope-button',
            attr: { type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false' },
        });
        const sourceScopeMenu = sourceScopeControl.createDiv({
            cls: 'pa-chat-menu pa-chat-source-scope-menu',
            attr: { role: 'menu' },
        });
        sourceScopeMenu.id = `pa-chat-source-scope-menu-${++sourceScopeMenuSequence}`;
        sourceScopeMenu.hidden = true;
        sourceScopeButton.setAttribute('aria-controls', sourceScopeMenu.id);
        const scopeChoices: Array<{ scope: ChatSourceScope; icon: string; name: string; description: string;
            button: HTMLButtonElement }> = [];
        for (const [scope, icon, nameKey, descriptionKey] of [
            ['notes', 'book-open', 'notes', 'notesDescription'],
            ['web', 'globe', 'web', 'webDescription'],
            ['combined', 'layers', 'combined', 'combinedDescription'],
        ] as const) {
            const name = t(`plugin.chat.sourceScope.${nameKey}`);
            const description = t(`plugin.chat.sourceScope.${descriptionKey}`);
            const button = createChatChoiceMenuItem(sourceScopeMenu, {
                text: name, description, icon, cls: 'pa-chat-source-scope-option',
            });
            button.setAttribute('role', 'menuitemradio');
            button.setAttribute('data-source-scope', scope);
            scopeChoices.push({ scope, icon, name, description, button });
        }
        const retrySourceScopeButton = createChatMenuItem(sourceScopeMenu, {
            text: t('plugin.chat.sourceScope.retry'), icon: 'refresh-cw',
            cls: 'pa-chat-source-scope-retry',
        });
        retrySourceScopeButton.hidden = true;
        retrySourceScopeButton.setAttribute('role', 'menuitem');
        const pendingImageSelections = new Map<HTMLInputElement, number>();
        const openImageFilePicker = (picker: HTMLInputElement) => {
            pendingImageSelections.set(picker, composerDraft.snapshot('').draftId);
            picker.click();
        };
        const cancelImageSelection = (event: Event) => { pendingImageSelections.delete(event.currentTarget as HTMLInputElement); };
        for (const picker of [imagePicker, originalPicker]) picker.addEventListener('cancel', cancelImageSelection);
        this.registerViewTeardown(() => {
            pendingImageSelections.clear();
            for (const picker of [imagePicker, originalPicker]) picker.removeEventListener('cancel', cancelImageSelection);
        });
        addImageButton.onclick = () => {
            if (this.chatService.getImageCapability?.() === 'unsupported' && !imageGeneration) { notify(t('plugin.chat.writing.unsupportedImages')); return; }
            const selectedDraftId = composerDraft.snapshot('').draftId;
            new ImageSourcePickerModal(this.app, (source) => {
                if (!isCurrentSession() || composerDraft.snapshot('').draftId !== selectedDraftId) return;
                if (source === 'photos') openImageFilePicker(imagePicker);
                else if (source === 'files') openImageFilePicker(originalPicker);
                else openVaultImagePicker();
            }).open();
        };
        const transportControl = rightActionsControl.createSpan({
            cls: 'pa-chat-composer-action-group pa-chat-transport-actions',
        });
        const contextUsageRingControl = transportControl.createSpan({ cls: 'pa-chat-context-usage-ring-control' });
        const contextUsageRing = contextUsageRingControl.createEl('button', {
            cls: 'pa-chat-icon-button pa-chat-context-usage-ring',
            attr: {
                type: 'button',
                'aria-haspopup': 'dialog',
                'aria-expanded': 'false',
                'aria-label': t('plugin.chat.contextUsage.controlEmpty'),
            },
        });
        const contextUsageRingSvg = contextUsageRing.ownerDocument.createElementNS(
            CONTEXT_USAGE_SVG_NAMESPACE,
            'svg',
        );
        contextUsageRingSvg.classList.add('pa-chat-context-usage-ring-svg');
        contextUsageRing.appendChild(contextUsageRingSvg);
        contextUsageRingSvg.setAttribute('viewBox', '0 0 20 20');
        contextUsageRingSvg.setAttribute('aria-hidden', 'true');
        const contextUsageRingTrack = contextUsageRingSvg.ownerDocument.createElementNS(
            CONTEXT_USAGE_SVG_NAMESPACE,
            'circle',
        );
        contextUsageRingTrack.classList.add('pa-chat-context-usage-ring-track');
        contextUsageRingSvg.appendChild(contextUsageRingTrack);
        contextUsageRingTrack.setAttribute('cx', '10');
        contextUsageRingTrack.setAttribute('cy', '10');
        contextUsageRingTrack.setAttribute('r', String(CONTEXT_USAGE_RING_RADIUS));
        const contextUsageRingProgress = contextUsageRingSvg.ownerDocument.createElementNS(
            CONTEXT_USAGE_SVG_NAMESPACE,
            'circle',
        );
        contextUsageRingProgress.classList.add('pa-chat-context-usage-ring-progress');
        contextUsageRingSvg.appendChild(contextUsageRingProgress);
        contextUsageRingProgress.setAttribute('cx', '10');
        contextUsageRingProgress.setAttribute('cy', '10');
        contextUsageRingProgress.setAttribute('r', String(CONTEXT_USAGE_RING_RADIUS));
        contextUsageRingProgress.setAttribute('stroke-dasharray', String(CONTEXT_USAGE_RING_CIRCUMFERENCE));
        contextUsageRingProgress.setAttribute(
            'stroke-dashoffset',
            String(CONTEXT_USAGE_RING_CIRCUMFERENCE),
        );
        const sendButton = transportControl.createEl('button', {
            text: t("plugin.chat.action.ask"),
            cls: 'pa-chat-icon-button send-button-visible',
            attr: {
                type: 'button',
                'aria-label': t("plugin.chat.action.ask"),
                title: t("plugin.chat.action.ask"),
            },
        });
        setIcon(sendButton, 'send');
        sendButton.createSpan({ cls: 'pa-sr-only', text: t("plugin.chat.action.ask") });
        const debugButton = rightActionsControl.createEl('button', {
            cls: 'pa-chat-icon-button pa-chat-debug-button',
            attr: { type: 'button', title: t('plugin.agentDebug.open'), 'aria-label': t('plugin.agentDebug.open') },
        });
        setIcon(debugButton, 'bug');
        debugButton.onclick = () => {
            if (!this.host.settings.debug) return;
            // The host opens another leaf; opening diagnostics must not close Chat or send its draft.
            void this.host.openAgentDebug?.(this.conversationPersistence.activeConversationId ?? undefined);
        };
        const memoryControl = rightActionsControl.createSpan({ cls: 'pa-chat-memory-control' });
        const memoryChip = memoryControl.createEl('button', {
            cls: 'pa-chat-icon-button pa-chat-memory-chip personal-assistant-ai-statusbar',
            attr: {
                type: 'button',
                'aria-label': t("plugin.chat.memory.showStatus"),
                title: t("plugin.chat.memory.showStatus"),
            },
        });
        setIcon(memoryChip, 'brain');
        const memoryChipLabel = memoryChip.createSpan({ cls: 'pa-sr-only', text: t("plugin.chat.memory") });
        const memoryMenu = memoryControl.createDiv({ cls: 'pa-chat-menu pa-chat-memory-menu' });
        const memoryMenuId = `pa-chat-memory-menu-${sessionId}`;
        memoryMenu.id = memoryMenuId;
        memoryMenu.hidden = true;
        memoryChip.setAttribute('aria-controls', memoryMenuId);
        memoryChip.setAttribute('aria-expanded', 'false');
        const cancelButton = transportControl.createEl('button', {
            cls: 'pa-chat-icon-button cancel-button',
            attr: {
                type: 'button',
                'aria-label': t("plugin.chat.action.stopGeneration"),
                title: t("plugin.chat.action.stopGeneration"),
            },
        });
        setIcon(cancelButton, 'square');
        cancelButton.createSpan({ cls: 'pa-sr-only', text: t("plugin.chat.action.stopGeneration") });
        cancelButton.classList.add('cancel-button-hidden');
        const moreControl = leftActionsControl.createSpan({ cls: 'pa-chat-more-control' });
        const moreButton = moreControl.createEl('button', {
            cls: 'pa-chat-icon-button pa-chat-more-button',
            attr: {
                type: 'button',
                'aria-label': t("plugin.chat.action.moreChatActions"),
                title: t("plugin.chat.action.moreChatActions"),
                'aria-expanded': 'false',
            },
        });
        setIcon(moreButton, 'ellipsis');
        moreButton.createSpan({ cls: 'pa-sr-only', text: t("plugin.chat.action.moreChatActions") });
        const composerMenu = moreControl.createDiv({ cls: 'pa-chat-menu pa-chat-composer-menu' });
        composerMenu.hidden = true;
        const composerMenuContent = composerMenu.createDiv({ cls: 'pa-chat-composer-menu-content' });
        const contextUsageMenuId = `pa-chat-context-usage-menu-${sessionId}`;
        const contextUsageMenu = contextUsageRingControl.createDiv({
            cls: 'pa-chat-menu pa-chat-context-usage-menu',
            attr: {
                role: 'dialog',
                'aria-modal': 'false',
                'aria-label': t('plugin.chat.action.contextUsage'),
                tabindex: '-1',
            },
        });
        contextUsageMenu.id = contextUsageMenuId;
        contextUsageMenu.hidden = true;
        contextUsageRing.setAttribute('aria-controls', contextUsageMenuId);
        createChatMenuLabel(contextUsageMenu, t('plugin.chat.action.contextUsage'), 'gauge');
        const contextUsageMenuValue = contextUsageMenu.createDiv({
            cls: 'pa-chat-context-usage-value',
            attr: { role: 'status' },
        });
        // Establish the visible and keyboard order after all controls exist;
        // creation order above follows the declaration dependencies.
        leftActionsControl.appendChild(imageOptionsControl);
        for (const control of [
            contextUsageRingControl,
            memoryControl,
            sourceScopeControl,
            debugButton,
            transportControl,
        ] as const) {
            rightActionsControl.appendChild(control);
        }
        buttonDiv.appendChild(leftActionsControl);
        buttonDiv.appendChild(rightActionsControl);
        let closeComposerMenuForContextUsage: () => void = () => undefined;
        // eslint-disable-next-line prefer-const -- Assigned only after the shared idle-menu helper is declared later in this render pass.
        let contextUsageMenuAutoClose: {
            clear: () => void;
            close: () => void;
            schedule: () => void;
        } | undefined;
        let contextUsageState: ContextUsageState | undefined;
        let contextWindow: PaAgentChatContextWindow | undefined;
        let contextUsageRouteChangePending = false;
        const readChatContextWindow = (): PaAgentChatContextWindow | undefined =>
            this.chatService.getChatContextWindow?.();
        const clearContextUsage = (): void => {
            contextUsageState = undefined;
            renderContextUsage();
        };
        const eventContextWindow = (event: PaAgentContextUsageEvent): PaAgentChatContextWindow => ({
            routeKey: event.routeKey,
            contextWindowTokens: event.contextWindow.contextWindowTokens,
            windowSource: event.contextWindow.windowSource,
        });
        const pruneContextUsageForWindow = (windowTokens: number | undefined): void => {
            if (windowTokens === undefined || !contextUsageState?.last || contextUsageState.last.tokens <= windowTokens) return;
            contextUsageState.last = undefined;
        };
        const refreshContextUsageWindow = (): void => {
            const previousWindow = contextWindow;
            contextWindow = readChatContextWindow();
            if (!contextWindow || (contextUsageState && contextUsageState.routeKey !== contextWindow.routeKey)) {
                contextUsageState = undefined;
                contextUsageRouteChangePending = true;
            } else if (previousWindow?.routeKey === contextWindow.routeKey
                && previousWindow.contextWindowTokens !== contextWindow.contextWindowTokens) {
                // Only a real same-route window change makes an old successful
                // reading incomparable. A fresh over-window reading stays input-only.
                pruneContextUsageForWindow(contextWindow.contextWindowTokens);
            }
            renderContextUsage();
        };
        const closeContextUsageMenu = (restoreFocus = false): void => {
            contextUsageMenuAutoClose?.clear();
            contextUsageMenu.hidden = true;
            contextUsageRing.setAttribute('aria-expanded', 'false');
            if (restoreFocus) contextUsageRing.focus();
        };
        const openContextUsageMenu = (): void => {
            closeComposerMenuForContextUsage();
            contextUsageMenu.hidden = false;
            contextUsageRing.setAttribute('aria-expanded', 'true');
            updateChatMenuAvailableWidth(contextUsageMenu);
            contextUsageMenuAutoClose?.schedule();
        };
        const renderContextUsage = (): void => {
            const reading = contextUsageState?.current ?? contextUsageState?.last;
            const comparableWindow = contextWindow
                && (contextWindow.windowSource === 'manual' || contextWindow.windowSource === 'verified')
                && (!contextUsageState || contextUsageState.routeKey === contextWindow.routeKey)
                ? contextWindow.contextWindowTokens : undefined;
            const hasProgress = Boolean(reading && comparableWindow !== undefined && reading.tokens <= comparableWindow);
            const ratio = hasProgress && reading && comparableWindow
                ? Math.min(1, reading.tokens / comparableWindow) : 0;
            contextUsageRingProgress.setAttribute(
                'stroke-dashoffset',
                String(CONTEXT_USAGE_RING_CIRCUMFERENCE * (1 - ratio)),
            );
            if (reading) {
                const tokens = formatContextUsageTokenValue(reading.tokens);
                const exact = !reading.estimated && reading.tokens < 10_000;
                const isCurrent = contextUsageState?.current === reading;
                const useTokenHeadline = reading.tokens < 10_000;
                const headline = useTokenHeadline
                    ? t(isCurrent
                        ? 'plugin.chat.contextUsage.current'
                        : exact ? 'plugin.chat.contextUsage.lastExact' : 'plugin.chat.contextUsage.last', { tokens })
                    : comparableWindow !== undefined && reading.tokens <= comparableWindow
                    ? t(isCurrent
                        ? 'plugin.chat.contextUsage.currentRatio'
                        : 'plugin.chat.contextUsage.lastRatio', {
                        percent: formatContextUsagePercent(reading.tokens, comparableWindow),
                    })
                    : t(isCurrent
                        ? exact ? 'plugin.chat.contextUsage.currentExact' : 'plugin.chat.contextUsage.current'
                        : exact ? 'plugin.chat.contextUsage.lastExact' : 'plugin.chat.contextUsage.last', { tokens });
                const detail = comparableWindow !== undefined && reading.tokens <= comparableWindow
                    ? t('plugin.chat.contextUsage.detail', {
                        input: tokens,
                        window: formatContextUsageTokenValue(comparableWindow),
                    })
                    : t(exact
                        ? 'plugin.chat.contextUsage.tokensExact'
                        : 'plugin.chat.contextUsage.tokens', { tokens });
                contextUsageMenuValue.empty();
                contextUsageMenuValue.createDiv({ cls: 'pa-chat-context-usage-headline', text: headline });
                contextUsageMenuValue.createDiv({ cls: 'pa-chat-context-usage-detail', text: detail });
                if (contextWindow?.windowSource === 'default'
                    && (!contextUsageState || contextUsageState.routeKey === contextWindow.routeKey)) {
                    contextUsageMenuValue.createDiv({
                        cls: 'pa-chat-context-usage-default-window',
                        text: t('plugin.chat.contextUsage.defaultWindow', {
                            window: formatContextUsageTokenValue(contextWindow.contextWindowTokens),
                        }),
                    });
                }
                contextUsageMenuValue.dataset.state = isCurrent ? 'current' : 'last';
                contextUsageRing.setAttribute(
                    'aria-label',
                    t('plugin.chat.contextUsage.controlWithReading', { reading: headline }),
                );
            } else {
                contextUsageMenuValue.empty();
                contextUsageMenuValue.createDiv({
                    cls: 'pa-chat-context-usage-empty',
                    text: t('plugin.chat.contextUsage.empty'),
                });
                const knownWindow = contextWindow
                    && (contextWindow.windowSource === 'manual' || contextWindow.windowSource === 'verified')
                    ? contextWindow.contextWindowTokens : undefined;
                const windowTokens = knownWindow ?? FALLBACK_CHAT_CONTEXT_WINDOW_TOKENS;
                contextUsageMenuValue.createDiv({
                    cls: 'pa-chat-context-usage-detail',
                    text: t(knownWindow === undefined
                        ? 'plugin.chat.contextUsage.emptyDefaultWindow'
                        : 'plugin.chat.contextUsage.emptyWindow', {
                        window: formatContextUsageTokenValue(windowTokens),
                    }),
                });
                contextUsageMenuValue.dataset.state = 'empty';
                contextUsageRing.setAttribute('aria-label', t('plugin.chat.contextUsage.controlEmpty'));
            }
        };
        const handleContextUsageEvent = (event: PaAgentContextUsageEvent): void => {
            if (!isCurrentSession()) return;
            const owner = event.conversationId ?? `view:${this.viewSessionId}`;
            const currentWindow = readChatContextWindow();
            if (contextUsageRouteChangePending && event.type !== 'request_start') return;
            if (currentWindow && currentWindow.routeKey !== event.routeKey
                && (contextUsageRouteChangePending || contextUsageState)) return;
            if (event.type === 'request_start'
                && (!currentWindow || currentWindow.routeKey === event.routeKey)) {
                contextUsageRouteChangePending = false;
            }
            // A request carries the immutable route/window snapshot used by
            // its budget projection. The host may already have a newer result
            // while asynchronous preparation is still completing.
            contextWindow = event.type === 'request_start'
                ? eventContextWindow(event)
                : currentWindow?.routeKey === event.routeKey
                    ? currentWindow
                    : eventContextWindow(event);
            if (contextUsageState && contextUsageState.owner !== owner) contextUsageState = undefined;
            if (contextUsageState && contextUsageState.routeKey !== event.routeKey) contextUsageState = undefined;
            if (event.type === 'request_start') {
                contextUsageState = {
                    owner,
                    routeKey: event.routeKey,
                    current: {
                        attemptId: event.attemptId,
                        tokens: event.estimatedPromptTokens,
                        estimated: true,
                    },
                    ...(contextUsageState?.routeKey === event.routeKey ? { last: contextUsageState.last } : {}),
                };
            } else if (event.type === 'request_success') {
                if (contextUsageState?.current?.attemptId !== event.attemptId
                    && contextUsageState?.last?.attemptId !== event.attemptId) {
                    renderContextUsage();
                    return;
                }
                if (contextUsageState.current?.attemptId === event.attemptId) contextUsageState.current = undefined;
                contextUsageState.last = {
                    attemptId: event.attemptId,
                    tokens: event.inputTokens,
                    estimated: !event.measured,
                };
            } else if (contextUsageState?.current?.attemptId === event.attemptId) {
                contextUsageState.current = undefined;
            }
            renderContextUsage();
        };
        contextUsageRing.onclick = () => {
            if (contextUsageMenu.hidden) {
                openContextUsageMenu();
            } else {
                closeContextUsageMenu(true);
            }
        };
        refreshContextUsageWindow();
        const contextUsageDocument = containerEl.ownerDocument ?? getOptionalPlatformDocument();
        const onContextUsageOutsidePointer = (event: Event): void => {
            if (contextUsageMenu.hidden) return;
            const target = event.target as Node | null;
            if (contextUsageRingControl.contains(target)) return;
            closeContextUsageMenu(false);
        };
        const isComposerMenuEscape = (event: KeyboardEvent, anchor: Node): boolean =>
            event.key === 'Escape' && !event.isComposing && event.keyCode !== 229 && !composing
            && (event.target === textArea || anchor.contains(event.target as Node | null))
            && (event.target !== textArea || (skillTypeahead.hidden && actionTypeahead.hidden));
        const onContextUsageEscape = (event: Event): void => {
            if (contextUsageMenu.hidden || !isComposerMenuEscape(event as KeyboardEvent, contextUsageRingControl)) return;
            event.preventDefault();
            closeContextUsageMenu(true);
        };
        for (const event of ['pointerdown', 'click'] as const) {
            contextUsageDocument?.addEventListener?.(event, onContextUsageOutsidePointer, true);
        }
        contextUsageDocument?.addEventListener?.('keydown', onContextUsageEscape, true);
        this.registerViewTeardown(() => {
            for (const event of ['pointerdown', 'click'] as const) {
                contextUsageDocument?.removeEventListener?.(event, onContextUsageOutsidePointer, true);
            }
            contextUsageDocument?.removeEventListener?.('keydown', onContextUsageEscape, true);
            contextUsageMenuAutoClose?.close();
        });
        const newChatButton = createChatMenuItem(composerMenuContent, {
            text: t("plugin.chat.action.newChat"),
            icon: 'plus-square',
        });
        const historyButton = createChatMenuItem(composerMenuContent, {
            text: t("plugin.chat.action.history"),
            icon: 'history',
        });
        const copyConversationButton = createChatMenuItem(composerMenuContent, {
            text: t("plugin.chat.action.copyConversation"),
            icon: 'copy',
        });
        const pendingSavesButton = createChatMenuItem(composerMenuContent, { text: t('plugin.chat.writing.pendingSaves'), icon: 'file-clock' });
        pendingSavesButton.hidden = true;
        let pendingSavesRequestId = 0;
        pendingSavesButton.onclick = () => {
            composerMenuAutoClose.close();
            if (this.host.writingSave && this.host.writingVersions) new WritingSaveRecoveryListModal(this.app, this.host.writingSave, this.host.writingVersions).open();
            else notify(t('plugin.chat.writing.unavailable'));
        };
        createChatMenuDivider(composerMenuContent);
        const compactMemoryButton = createChatMenuItem(composerMenuContent, {
            text: t("plugin.chat.memory"),
            icon: 'brain',
            cls: 'pa-chat-compact-memory-action',
        });
        const compactMemoryLabel = Array.from(compactMemoryButton.children).find(
            (child) => child.classList.contains('pa-chat-menu-item-text'),
        ) as HTMLElement | undefined;
        compactMemoryButton.setAttribute('aria-controls', memoryMenuId);
        compactMemoryButton.setAttribute('aria-expanded', 'false');
        const technicalMemoryButton = createChatMenuItem(composerMenuContent, {
            text: t("plugin.chat.action.showMemoryStatus"),
            icon: 'activity',
        });
        const settingsButton = createChatMenuItem(composerMenuContent, {
            text: t("plugin.chat.action.openSettings"),
            icon: 'settings',
        });
        const openPluginSettings = () => {
            const appWithSettings = this.app as typeof this.app & {
                setting?: {
                    open: () => void;
                    openTabById: (id: string) => void;
                };
            };
            appWithSettings.setting?.open();
            appWithSettings.setting?.openTabById('personal-assistant');
        };
        const openAIConfigurationSettings = (target: AIPurpose = 'chat') => {
            if (this.host.openAISettings) {
                this.host.openAISettings(target);
                return;
            }
            openPluginSettings();
        };
        createChatMenuDivider(composerMenuContent);
        const clearButton = createChatMenuItem(composerMenuContent, {
            text: t("plugin.chat.action.clearChat"),
            icon: 'trash-2',
            cls: 'pa-chat-menu-item-danger',
        });

        const composerHint = inputDiv.createDiv({ cls: 'pa-chat-composer-hint' });
        composerHint.hidden = true;
        composerHint.setAttribute('aria-live', 'polite');
        const selectionHint = inputDiv.createDiv({
            cls: 'pa-chat-selection-hint',
            text: t("plugin.chat.hint.selectedText"),
        });
        selectionHint.hidden = true;
        selectionHint.setAttribute('aria-live', 'polite');

        sendButton.disabled = true;

        this.responseDiv = chatContainer;

        const AUTO_SCROLL_THRESHOLD_PX = 80;
        const USER_SCROLL_INTENT_WINDOW_MS = 500;
        const MERMAID_LAYOUT_STABILIZE_FRAME_COUNT = 90;
        const MERMAID_LAYOUT_STABILIZE_TIMEOUT_MS = 4000;
        const USER_SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ', 'Spacebar']);
        let shouldAutoScroll = true;
        let recoveredReadingActive = false;
        let explicitAutoScrollPause = false;
        let userScrollIntent = false;
        let userScrollIntentTimer: PlatformTimeoutHandle | null = null;

        const getScrollBottom = () => Math.max(
            0,
            this.responseDiv.scrollHeight - this.responseDiv.clientHeight,
        );

        const isNearBottom = () => {
            const distanceFromBottom = getScrollBottom() - this.responseDiv.scrollTop;
            return distanceFromBottom <= AUTO_SCROLL_THRESHOLD_PX;
        };

        const scrollToBottom = (
            { force = false, behavior = 'smooth', onSettled, canScroll }: {
                force?: boolean;
                behavior?: ScrollBehavior;
                onSettled?: () => void;
                canScroll?: () => boolean;
            } = {}
        ) => {
            if (recoveredReadingActive || !chatUiStore.getState().viewVisible || canScroll?.() === false) return;
            if (force) {
                shouldAutoScroll = true;
                explicitAutoScrollPause = false;
            } else if (!shouldAutoScroll) {
                return;
            }

            if (this.scheduledScrollFrame !== null) {
                cancelPlatformAnimationFrame(this.scheduledScrollFrame);
            }

            let frameId: PlatformAnimationFrameHandle | null = null;
            frameId = requestPlatformAnimationFrame(() => {
                if (frameId === null) return;
                if (this.scheduledScrollFrame !== frameId) return;
                this.scheduledScrollFrame = null;
                if (!shouldAutoScroll || explicitAutoScrollPause
                    || !chatUiStore.getState().viewVisible || canScroll?.() === false) return;
                this.responseDiv.scrollLeft = 0;
                this.responseDiv.scrollTo({
                    top: getScrollBottom(),
                    behavior,
                });
                onSettled?.();
            });
            this.scheduledScrollFrame = frameId;
        };
        const stabilizeChatViewport = (
            { force = false, behavior = 'auto' }: { force?: boolean; behavior?: ScrollBehavior } = {},
        ) => {
            if (!chatUiStore.getState().viewVisible) return;
            this.responseDiv.scrollLeft = 0;
            scrollToBottom({ force, behavior });
        };
        const clearUserScrollIntent = () => {
            userScrollIntent = false;
            if (userScrollIntentTimer !== null) {
                clearPlatformTimeout(userScrollIntentTimer);
                userScrollIntentTimer = null;
            }
        };
        const markUserScrollIntent = () => {
            userScrollIntent = true;
            if (userScrollIntentTimer !== null) {
                clearPlatformTimeout(userScrollIntentTimer);
            }
            userScrollIntentTimer = setPlatformTimeout(() => {
                userScrollIntent = false;
                userScrollIntentTimer = null;
            }, USER_SCROLL_INTENT_WINDOW_MS);
            (userScrollIntentTimer as unknown as { unref?: () => void }).unref?.();
        };
        const markKeyboardScrollIntent = (event: KeyboardEvent) => {
            if (USER_SCROLL_KEYS.has(event.key)) {
                markUserScrollIntent();
            }
        };
        this.responseDiv.addEventListener('wheel', markUserScrollIntent, { passive: true });
        this.responseDiv.addEventListener('touchstart', markUserScrollIntent, { passive: true });
        this.responseDiv.addEventListener('pointerdown', markUserScrollIntent, { passive: true });
        this.responseDiv.addEventListener('keydown', markKeyboardScrollIntent);
        this.registerViewTeardown(() => {
            this.responseDiv.removeEventListener('wheel', markUserScrollIntent);
            this.responseDiv.removeEventListener('touchstart', markUserScrollIntent);
            this.responseDiv.removeEventListener('pointerdown', markUserScrollIntent);
            this.responseDiv.removeEventListener('keydown', markKeyboardScrollIntent);
            clearUserScrollIntent();
            explicitAutoScrollPause = false;
        });
        this.mobileInputAdapter.observeKeyboardClearance(containerEl, inputDiv, () => {
            stabilizeChatViewport({ behavior: 'auto' });
            updateChatMenuAvailableWidth(composerMenu);
        });

        const pauseAutoScroll = () => {
            explicitAutoScrollPause = true;
            shouldAutoScroll = false;
            clearUserScrollIntent();
            this.cancelScheduledScroll();
        };

        this.responseDiv.addEventListener('scroll', () => {
            if (isNearBottom()) {
                if (!explicitAutoScrollPause || userScrollIntent) {
                    explicitAutoScrollPause = false;
                    shouldAutoScroll = true;
                }
                return;
            }
            if (userScrollIntent || explicitAutoScrollPause) {
                shouldAutoScroll = false;
                if (userScrollIntent) explicitAutoScrollPause = true;
                this.cancelScheduledScroll();
            }
            if (userScrollIntent) {
                markUserScrollIntent();
            }
        });


        let uiTurnId = 0;
        let selectedWritingVersion: WritingVersion | undefined;
        // Host callbacks live only in this view; history contains data alone.
        const writingRecoverySources = new WeakMap<ChatMessage, () => boolean>();
        let selectedWritingParentExplicit = false;
        let unresolvedWritingParentId: string | undefined;
        const clearSelectedWritingParent = () => {
            selectedWritingVersion = undefined;
            selectedWritingParentExplicit = false;
            unresolvedWritingParentId = undefined;
        };
        let restoredTerminalDraft: { turnId: number; snapshot: ComposerSnapshot<MessageImage> } | undefined;
        let thinkingStatusId = 0;
        let historyDeleteButtons: HTMLButtonElement[] = [];
        const mobileActionProxies = new WeakMap<HTMLButtonElement, HTMLButtonElement>();
        let timelineEntries: TimelineEntry[] = [];
        type HistoryTurnView = {
            userRendered?: RenderedMessage;
            assistantRendered?: RenderedMessage;
            statusView?: ThinkingStatusView;
        };
        let historyViews = new WeakMap<HistoryTurnEntry, HistoryTurnView>();
        type HistoryRenderTask = {
            entry: HistoryTurnEntry;
            run: () => unknown;
        };
        type HistoryRenderEpoch = {
            conversationId: string | null;
            sourcePath: string;
            boundary: HTMLElement;
            tasks: HistoryRenderTask[];
            inFlight: Map<Promise<unknown>, HistoryTurnEntry>;
            frame: PlatformAnimationFrameHandle | null;
            pendingImageMessageIds: Set<string>;
            removedImageMessageIds: Set<string>;
            imageLoadScheduled: boolean;
        };
        let historyRenderEpoch: HistoryRenderEpoch | null = null;
        let emptyStateEl: HTMLElement | null = null;
        let isStopping = false;
        let isFinalizing = false;
        let conversationAnchorFile: TFile | undefined;
        const readConversationImageAnchor = () => {
            const anchor = this.conversationPersistence.imageAnchor ?? (this.pendingPageletHandoff
                ? { path: this.pendingPageletHandoff.anchor.path, kind: 'existing_note' as const }
                : { path: 'PA Chat.md', kind: 'logical_root' as const });
            if (anchor.kind === 'existing_note') {
                if (!conversationAnchorFile) {
                    const file = this.app.vault.getAbstractFileByPath?.(anchor.path);
                    if (file instanceof TFile) conversationAnchorFile = file;
                }
                if (conversationAnchorFile) anchor.path = conversationAnchorFile.path;
            }
            this.conversationPersistence.setImageAnchor(anchor);
            return anchor;
        };

        const isGenerating = () => this.abortController !== null;
        const createCanonicalLifecycleState = (): CanonicalLifecycleUiState => ({
            active: false,
            messages: [],
            messagesById: new Map(),
            thinkingActivities: new Map(),
            thinkingActivityOrder: [],
            pendingReasoningParts: new Map(),
            turnStatuses: new Map(),
            hostContextUsedItems: [],
            hostSourceRecords: [],
            sawToolCallInAssistantMessage: false,
            pendingAnswerReclassified: false,
            warnings: [],
        });
        const hideComposerHint = () => {
            composerHint.empty();
            composerHint.hidden = true;
        };
        const showComposerHint = (message: string) => {
            composerHint.setText(message);
            composerHint.hidden = false;
        };
        const getActiveMarkdownEditorView = () => {
            const workspace = this.app.workspace as {
                getActiveViewOfType?: <T>(type: new (...args: never[]) => T) => T | null;
                getMostRecentLeaf?: () => WorkspaceLeaf | null;
            };
            const activeView = workspace.getActiveViewOfType?.(MarkdownView);
            const leafView = workspace.getMostRecentLeaf?.()?.view as (MarkdownView & {
                editor?: { getSelection?: () => string };
                getViewType?: () => string;
            }) | null | undefined;
            const view = activeView ?? (leafView?.getViewType?.() === 'markdown' ? leafView : null);
            return view?.editor ? { editor: view.editor, view } : null;
        };
        const hasActiveMarkdownSelection = () => {
            const selection = getActiveMarkdownEditorView()?.editor.getSelection?.();
            return typeof selection === 'string' && selection.trim().length > 0;
        };
        const syncSelectionHint = () => {
            selectionHint.hidden = !hasActiveMarkdownSelection();
        };
        const findBoundImageSourceEditor = (source: ComposerImageTextSource) => {
            if (source.file === undefined) return null;
            const workspace = this.app.workspace as unknown as {
                getLeavesOfType?: (type: string) => Array<{ view: unknown }>;
            };
            const leaves = workspace.getLeavesOfType?.('markdown') ?? [];
            for (const leaf of leaves) {
                const view = leaf.view as MarkdownView | null;
                if (view?.editor && view.file === source.file) return { editor: view.editor, view };
            }
            return null;
        };
        const captureImageTextSource = (
            kind: 'note' | 'selection', boundSource?: ComposerImageTextSource,
        ): ComposerImageTextSource | null => {
            const target = boundSource ? findBoundImageSourceEditor(boundSource) : getActiveMarkdownEditorView();
            return target ? captureComposerImageTextSource(target.editor, target.view, kind) : null;
        };
        const imageSourceSummary = imageSourceMenu.createDiv({
            cls: 'pa-chat-create-image-source-summary',
        });
        const imageSourcePreview = imageSourceMenu.createEl('details', {
            cls: 'pa-chat-create-image-source-preview',
        });
        imageSourcePreview.createEl('summary', { text: t('plugin.chat.createImage.source.preview') });
        const imageSourcePreviewText = imageSourcePreview.createDiv({
            cls: 'pa-chat-create-image-source-text',
        });
        createChatMenuDivider(imageSourceMenu);
        const imageUseNoteButton = createChatMenuItem(imageSourceMenu, {
            text: t('plugin.chat.createImage.source.useNote'),
            icon: 'file-text',
            cls: 'pa-chat-create-image-use-note',
        });
        const imageUseSelectionButton = createChatMenuItem(imageSourceMenu, {
            text: t('plugin.chat.createImage.source.useSelection'),
            icon: 'text-cursor-input',
            cls: 'pa-chat-create-image-use-selection',
        });
        const imageRemoveSourceButton = createChatMenuItem(imageSourceMenu, {
            text: t('plugin.chat.createImage.source.remove'),
            icon: 'trash-2',
            cls: 'pa-chat-menu-item-danger pa-chat-create-image-remove-source',
        });
        const selectionHintDocument = getOptionalPlatformDocument();
        const selectionHintEvents = ['selectionchange', 'keyup', 'pointerup', 'focusin'];
        if (
            selectionHintDocument
            && typeof selectionHintDocument.addEventListener === 'function'
            && typeof selectionHintDocument.removeEventListener === 'function'
        ) {
            for (const eventName of selectionHintEvents) {
                selectionHintDocument.addEventListener(eventName, syncSelectionHint);
            }
            this.registerViewTeardown(() => {
                for (const eventName of selectionHintEvents) {
                    selectionHintDocument.removeEventListener(eventName, syncSelectionHint);
                }
            });
        }
        setPlatformTimeout(syncSelectionHint, 0);
        const hideSkillTypeahead = () => {
            skillTypeahead.empty();
            skillTypeahead.hidden = true;
        };
        const hideActionTypeahead = () => {
            actionTypeahead.empty();
            actionTypeahead.hidden = true;
            chooseActionTypeahead = undefined;
        };
        transientMenuClosers.add(hideSkillTypeahead);
        transientMenuClosers.add(hideActionTypeahead);
        const getActionTriggerMatch = () => {
            if (composing || textArea.selectionStart !== textArea.selectionEnd) return null;
            const prefix = textArea.value.slice(0, textArea.selectionStart);
            const match = /(?:^|\s)@([a-z0-9]*)$/i.exec(prefix);
            if (!match) return null;
            const query = match[1].toLowerCase();
            const actions = [
                ...(this.host.imageGenerationService && 'createimage'.startsWith(query) ? ['CreateImage' as const] : []),
                ...(this.host.writingVersions && 'writing'.startsWith(query) ? ['Writing' as const] : []),
                ...(Platform.isDesktop && !Platform.isMobile && this.host.createGhostPublishingBinding
                    && prefix.slice(0, prefix.length - match[1].length - 1).trim() === ''
                    && 'blog2ghost'.startsWith(query) ? ['blog2ghost' as const] : []),
            ];
            return actions.length ? { start: prefix.length - match[1].length - 1, end: prefix.length, actions } : null;
        };
        const renderActionTypeahead = () => {
            const match = getActionTriggerMatch();
            actionTypeahead.empty();
            actionTypeahead.hidden = !match;
            chooseActionTypeahead = undefined;
            if (!match) return false;
            for (const action of match.actions) {
                const choose = () => {
                    const current = getActionTriggerMatch();
                    if (!current?.actions.includes(action)) return;
                    textArea.setRangeText('', current.start, current.end, 'end');
                    composerDraft.touchText();
                    if (action === 'CreateImage') {
                        const selectedSource = captureImageTextSource('selection');
                        composerDraft.setImageIntent({
                            referenceImageRefs: [],
                            ...(selectedSource ? { textSource: selectedSource } : {}),
                            ...(this.host.getImageGenerationOptions ? {
                                generationOptions: selectedSource
                                    ? this.sourceImageGenerationOptions()! : this.host.getImageGenerationOptions(),
                            } : {}),
                        });
                        clearSelectedWritingParent();
                    } else if (action === 'blog2ghost') {
                        textArea.setRangeText('@blog2ghost ', textArea.selectionStart, textArea.selectionEnd, 'end');
                        composerDraft.touchText();
                    } else composerDraft.setWritingIntent();
                    hideActionTypeahead();
                    hideSkillTypeahead();
                    renderImageDraft();
                    syncComposerControls();
                    textArea.focus();
                };
                chooseActionTypeahead ??= choose;
                const button = actionTypeahead.createEl('button', {
                    cls: 'pa-chat-skill-typeahead-item pa-chat-action-typeahead-item',
                    attr: { type: 'button', role: 'option', title: t(action === 'CreateImage'
                        ? 'plugin.chat.createImage.title' : action === 'blog2ghost'
                            ? 'plugin.ghost.card.title' : 'plugin.chat.writing.action') },
                });
                button.createSpan({ cls: 'pa-chat-skill-typeahead-name', text: action });
                button.onclick = choose;
            }
            actionTypeahead.hidden = false;
            const placement = positionTypeaheadNearCaret(textArea, actionTypeahead, containerEl);
            if (placement === 'hidden') hideActionTypeahead();
            return true;
        };
        const syncVisibleActionTypeahead = () => {
            if (actionTypeahead.hidden) return;
            renderActionTypeahead();
        };
        const actionTypeaheadEvents = ['scroll', 'select', 'keyup'] as const;
        for (const eventName of actionTypeaheadEvents) {
            textArea.addEventListener(eventName, syncVisibleActionTypeahead);
        }
        const actionTypeaheadDocument = getOptionalPlatformDocument();
        if (
            actionTypeaheadDocument
            && typeof actionTypeaheadDocument.addEventListener === 'function'
            && typeof actionTypeaheadDocument.removeEventListener === 'function'
        ) {
            actionTypeaheadDocument.addEventListener('selectionchange', syncVisibleActionTypeahead);
        }
        const actionTypeaheadWindow: (Window & {
            ResizeObserver?: new (callback: ResizeObserverCallback) => ResizeObserver;
        }) | undefined = getOptionalPlatformWindow();
        if (
            actionTypeaheadWindow
            && typeof actionTypeaheadWindow.addEventListener === 'function'
            && typeof actionTypeaheadWindow.removeEventListener === 'function'
        ) {
            for (const eventName of ['resize', 'orientationchange'] as const) {
                actionTypeaheadWindow.addEventListener(eventName, syncVisibleActionTypeahead);
            }
        }
        const actionTypeaheadResizeObserverConstructor = actionTypeaheadWindow?.ResizeObserver;
        const actionTypeaheadResizeObserver = typeof actionTypeaheadResizeObserverConstructor === 'function'
            ? new actionTypeaheadResizeObserverConstructor(syncVisibleActionTypeahead)
            : undefined;
        actionTypeaheadResizeObserver?.observe(containerEl);
        let actionTypeaheadBlurTimer: PlatformTimeoutHandle | null = null;
        const hideActionTypeaheadAfterBlur = (event: FocusEvent) => {
            if (event.relatedTarget && actionTypeahead.contains(event.relatedTarget as Node)) return;
            if (actionTypeaheadBlurTimer !== null) clearPlatformTimeout(actionTypeaheadBlurTimer);
            actionTypeaheadBlurTimer = setPlatformTimeout(() => {
                actionTypeaheadBlurTimer = null;
                const activeDocument = actionTypeahead.ownerDocument ?? actionTypeaheadDocument;
                const activeElement = activeDocument?.activeElement;
                if (activeElement === textArea) return;
                if (activeElement && actionTypeahead.contains(activeElement)) return;
                hideActionTypeahead();
            }, 0);
            (actionTypeaheadBlurTimer as unknown as { unref?: () => void }).unref?.();
        };
        inputDiv.addEventListener('focusout', hideActionTypeaheadAfterBlur);
        this.registerViewTeardown(() => {
            for (const eventName of actionTypeaheadEvents) {
                textArea.removeEventListener(eventName, syncVisibleActionTypeahead);
            }
            if (
                actionTypeaheadDocument
                && typeof actionTypeaheadDocument.removeEventListener === 'function'
            ) {
                actionTypeaheadDocument.removeEventListener('selectionchange', syncVisibleActionTypeahead);
            }
            if (
                actionTypeaheadWindow
                && typeof actionTypeaheadWindow.removeEventListener === 'function'
            ) {
                for (const eventName of ['resize', 'orientationchange'] as const) {
                    actionTypeaheadWindow.removeEventListener(eventName, syncVisibleActionTypeahead);
                }
            }
            inputDiv.removeEventListener('focusout', hideActionTypeaheadAfterBlur);
            actionTypeaheadResizeObserver?.disconnect();
            if (actionTypeaheadBlurTimer !== null) {
                clearPlatformTimeout(actionTypeaheadBlurTimer);
                actionTypeaheadBlurTimer = null;
            }
            hideActionTypeahead();
        });
        const getSkillTriggerMatch = () => {
            const value = textArea.value;
            return /(?:^|\s)#([a-z0-9-]*)$/i.exec(value);
        };
        const renderSkillTypeahead = () => {
            if (renderActionTypeahead()) { hideSkillTypeahead(); return; }
            const match = getSkillTriggerMatch();
            if (!match) {
                hideSkillTypeahead();
                return;
            }
            const query = match[1].toLowerCase();
            const entries = BUNDLED_SKILL_CATALOG
                .filter((skill) =>
                    skill.id.includes(query)
                    || skill.label.toLowerCase().includes(query)
                    || skill.description.toLowerCase().includes(query))
                .slice(0, 7);
            skillTypeahead.empty();
            if (entries.length === 0) {
                skillTypeahead.hidden = true;
                return;
            }
            for (const skill of entries) {
                const button = skillTypeahead.createEl('button', {
                    cls: 'pa-chat-skill-typeahead-item',
                    attr: {
                        type: 'button',
                        role: 'option',
                        'data-skill-id': skill.id,
                        title: skill.description,
                    },
                });
                button.createSpan({ cls: 'pa-chat-skill-typeahead-name', text: skill.label });
                button.createSpan({ cls: 'pa-chat-skill-typeahead-id', text: `#${skill.id}` });
                button.onclick = () => {
                    const currentValue = textArea.value;
                    const currentMatch = getSkillTriggerMatch();
                    if (!currentMatch || typeof currentMatch.index !== 'number') return;
                    const triggerStart = currentValue.lastIndexOf('#');
                    composerDraft.touchText();
                    textArea.value = `${currentValue.slice(0, triggerStart)}#${skill.id} `;
                    hideSkillTypeahead();
                    syncComposerControls();
                    textArea.focus();
                };
            }
            skillTypeahead.hidden = false;
        };
        const createIdleMenuAutoClose = (
            menu: HTMLElement,
            toggleButton: HTMLElement,
            closeMenu: () => void,
        ) => {
            let idleTimer: PlatformTimeoutHandle | null = null;
            let disposed = false;
            const clear = () => {
                if (idleTimer === null) return;
                clearPlatformTimeout(idleTimer);
                idleTimer = null;
            };
            const schedule = () => {
                clear();
                if (menu.hidden) return;
                idleTimer = setPlatformTimeout(() => {
                    idleTimer = null;
                    if (!isCurrentSession()) return;
                    closeMenu();
                }, CHAT_MENU_IDLE_CLOSE_MS);
                (idleTimer as unknown as { unref?: () => void }).unref?.();
            };
            const close = () => {
                clear();
                closeMenu();
            };
            transientMenuClosers.add(close);
            const refresh = () => {
                if (!menu.hidden) schedule();
            };
            const idleEvents = ['mousemove', 'focusin', 'keydown', 'click'];
            const removeIdleListeners = () => {
                for (const element of [menu, toggleButton]) {
                    for (const eventName of idleEvents) {
                        element.removeEventListener(eventName, refresh);
                    }
                }
            };
            for (const element of [menu, toggleButton]) {
                for (const eventName of idleEvents) {
                    element.addEventListener(eventName, refresh);
                }
            }
            const unregisterTeardown = this.registerViewTeardown(() => {
                clear();
                removeIdleListeners();
                transientMenuClosers.delete(close);
            });
            const dispose = () => {
                if (disposed) return;
                disposed = true;
                clear();
                removeIdleListeners();
                transientMenuClosers.delete(close);
                unregisterTeardown();
            };
            return {
                clear,
                close,
                schedule,
                dispose,
            };
        };
        const getBlockingAISetupIssue = () => {
            const readiness = this.host.getAIReadiness?.("chat");
            if (readiness?.issue === "token_unknown") return null;
            return this.host.getAISetupIssue?.() ?? null;
        };
        let closeImageComposerMenus: () => void = () => undefined;
        const syncComposerControls = () => {
            debugButton.hidden = !this.host.settings.debug || !this.host.openAgentDebug;
            const generating = isGenerating();
            const commandPrompt = parseCreateImageCommand(textArea.value);
            const writingCommandPrompt = parseWritingCommand(textArea.value);
            const ghostCommandAvailable = Platform.isDesktop && !Platform.isMobile
                && !!this.host.createGhostPublishingBinding;
            if (!composing && ghostCommandAvailable && parseGhostCommand(textArea.value) !== null) {
                const trigger = /^\s*@blog2ghost(?:\s+|$)/i.exec(textArea.value)!;
                const selectionStart = textArea.selectionStart;
                const selectionEnd = textArea.selectionEnd;
                composerDraft.setGhostIntent();
                textArea.value = textArea.value.slice(trigger[0].length);
                textArea.selectionStart = Math.max(0, selectionStart - trigger[0].length);
                textArea.selectionEnd = Math.max(0, selectionEnd - trigger[0].length);
                hideActionTypeahead();
            }
            const currentDraft = composerDraft.snapshot(textArea.value);
            const hasGhostCommand = ghostCommandAvailable && currentDraft.ghostIntent === true;
            ghostIntentEl.empty();
            ghostIntentEl.hidden = !hasGhostCommand;
            if (hasGhostCommand) {
                ghostIntentEl.createSpan({ text: t('plugin.ghost.card.title') });
                const removeIntent = ghostIntentEl.createEl('button', {
                    cls: 'pa-chat-icon-button',
                    attr: { type: 'button', title: t('plugin.chat.action.close'),
                        'aria-label': `${t('plugin.chat.action.close')} ${t('plugin.ghost.card.title')}` },
                });
                setIcon(removeIntent, 'x');
                removeIntent.onclick = () => {
                    composerDraft.clearGhostIntent();
                    syncComposerControls();
                    textArea.focus();
                };
            }
            const commandHasImageSource = currentDraft.imageIntent?.textSource !== undefined;
            const imageOptionsActive = currentDraft.imageIntent !== undefined || commandPrompt !== null;
            imageOptionsControl.hidden = !imageOptionsActive;
            if (!imageOptionsActive) closeImageComposerMenus();
            const hasDraft = composerDraft.canSend(textArea.value)
                && (commandPrompt === null || commandPrompt.length > 0 || commandHasImageSource)
                && (writingCommandPrompt === null || writingCommandPrompt.length > 0);
            const setupIssue = getBlockingAISetupIssue();
            const imagesUnsupported = currentDraft.images.length > 0
                && this.chatService.getImageCapability?.() === 'unsupported'
                && (!this.host.imageGenerationService || !textArea.value.trim());
            const activeControl = buttonDiv.ownerDocument?.activeElement;
            const transportWasHidden = transportControl.hidden;
            sendButton.disabled = generating || !hasDraft || setupIssue !== null || imagesUnsupported || Boolean(unresolvedWritingParentId);
            const interruptible = generating && !isStopping && !isFinalizing;
            // A blank idle draft has no transport control. Stop keeps the same
            // right-edge anchor while the turn is interruptible; stopping and
            // finalizing retain the existing send-state boundary.
            const showSend = !interruptible && (generating || composerDraft.hasDraft(textArea.value));
            sendButton.hidden = !showSend;
            cancelButton.hidden = !interruptible;
            transportControl.hidden = !showSend && !interruptible;
            if (interruptible) {
                textArea.setAttribute('placeholder', t("plugin.chat.placeholder.draftNextMessage"));
                sendButton.classList.replace('send-button-visible', 'send-button-hidden');
                cancelButton.classList.replace('cancel-button-hidden', 'cancel-button-visible');
            } else {
                textArea.setAttribute(
                    'placeholder',
                    generating
                        ? t("plugin.chat.placeholder.draftNextMessage")
                        : setupIssue
                            ? t("plugin.chat.placeholder.setupProviderFirst")
                            : t("plugin.chat.placeholder.askAboutNotes"),
                );
                sendButton.classList.replace('send-button-hidden', 'send-button-visible');
                cancelButton.classList.replace('cancel-button-visible', 'cancel-button-hidden');
            }
            if ((activeControl === sendButton && !showSend) || (activeControl === cancelButton && !interruptible)) {
                if (interruptible) cancelButton.focus();
                else if (showSend && !sendButton.disabled) sendButton.focus();
                else if (Platform.isMobile) sourceScopeButton.focus();
                else textArea.focus();
            }
            if (transportWasHidden !== transportControl.hidden) {
                updateChatMenuAvailableWidth(contextUsageMenu);
                updateChatMenuAvailableWidth(memoryMenu);
                updateChatMenuAvailableWidth(sourceScopeMenu);
            }
        };
        let draftPreviewCleanup: (() => void) | undefined;
        let imageDetail: { entryId: number; modal: ImageAttachmentDetailModal } | undefined;
        const revealImageDraftEntry = (entryId: number) => {
            const entries = composerDraft.snapshot('').images;
            const revealIndex = entries.findIndex((entry) => entry.id === entryId);
            const revealItem = imageDraftEl.children[revealIndex] as HTMLElement | undefined;
            if (!revealItem) return;
            const visible = imageDraftEl.getBoundingClientRect();
            const item = revealItem.getBoundingClientRect();
            // Only move the image strip; page position and text focus belong to the user.
            if (item.left < visible.left || item.width > visible.width) {
                imageDraftEl.scrollLeft += item.left - visible.left;
            } else if (item.right > visible.right) {
                imageDraftEl.scrollLeft += item.right - visible.right;
            }
        };
        const changeImageTextSource = (kind: 'note' | 'selection') => {
            const source = composerDraft.snapshot(textArea.value).imageIntent?.textSource;
            const next = captureImageTextSource(kind, source);
            if (source && next?.path !== source.path) {
                showComposerHint(t('plugin.chat.createImage.source.boundNoteUnavailable'));
                return false;
            }
            if (!next) {
                showComposerHint(t(kind === 'selection'
                    ? 'plugin.chat.createImage.source.selectionUnavailable' : 'plugin.chat.createImage.source.noteUnavailable'));
                return false;
            }
            composerDraft.setImageTextSource(next);
            renderImageDraft();
            syncComposerControls();
            return true;
        };
        const canEditImageGenerationOptions = () => {
            const intent = composerDraft.snapshot(textArea.value).imageIntent;
            return Boolean(intent?.textSource || intent?.promptOrigin || intent?.reusePreparedPrompt);
        };
        const syncImageOptionsMenu = () => {
            const intent = composerDraft.snapshot(textArea.value).imageIntent;
            const editableOptions = canEditImageGenerationOptions();
            const connection = this.host.captureImageGenerationConnection?.() ?? null;
            const currentOptions = editableOptions
                ? intent?.generationOptions ?? this.sourceImageGenerationOptions()
                : { model: connection?.model ?? this.host.getImageGenerationOptions?.().model ?? 'wan2.7-image', count: 1 };
            const model = currentOptions?.model ?? '';
            const count = currentOptions?.count ?? 1;
            imageModelSelect.empty();
            for (const value of new Set([...imageModelChoices(connection), model])) {
                imageModelSelect.createEl('option', { text: value, attr: { value } });
            }
            imageCountSelect.empty();
            for (const value of new Set([...Array.from({ length: imageCountLimit(connection) }, (_, index) => index + 1), count])) {
                imageCountSelect.createEl('option', { text: String(value), attr: { value: String(value) } });
            }
            imageModelSelect.value = model;
            imageCountSelect.value = String(count);
            imageModelSelect.disabled = !editableOptions;
            imageCountSelect.disabled = !editableOptions;
            imagePlainOptionsNote.hidden = editableOptions;
            imagePlainOptionsNote.setText(t('plugin.chat.createImage.plainDefaults', { model, count: 1 }));
            imageOptionsMenu.setAttribute('data-editable', String(editableOptions));
        };
        const changeImageGenerationOptions = (
            update: (base: ComposerImageGenerationOptions) => ComposerImageGenerationOptions,
        ): boolean => {
            const intent = composerDraft.snapshot(textArea.value).imageIntent;
            if (!intent || !canEditImageGenerationOptions()) return false;
            const base = intent.generationOptions ?? this.sourceImageGenerationOptions();
            if (!base) return false;
            composerDraft.setImageGenerationOptions(update(base));
            renderImageDraft();
            syncComposerControls();
            return true;
        };
        const renderImageDraft = (revealEntryId?: number) => {
            const draft = composerDraft.snapshot(textArea.value);
            const imageIntent = draft.imageIntent;
            const imageCommandPrompt = parseCreateImageCommand(textArea.value);
            closeImageComposerMenus();
            imageOptionsControl.hidden = !(imageIntent !== undefined || imageCommandPrompt !== null);
            imageIntentEl.hidden = !imageIntent;
            if (!imageIntent && imageCommandPrompt !== null) {
                imageIntentEl.hidden = false;
                imageIntentTitle.setText(t('plugin.chat.createImage.title'));
            }
            if (imageIntent) {
                const title = t(imageIntent.operation === 'edit'
                    ? 'plugin.chat.createImage.edit' : 'plugin.chat.createImage.title');
                imageIntentTitle.setText(imageIntent.recoveryReferencesMissing
                    ? `${title} · ${t('plugin.chat.recovery.attachmentUnavailable')}` : title);
                const source = imageIntent.textSource;
                const sourceLabel = source
                    ? t(source.kind === 'selection'
                        ? 'plugin.chat.createImage.source.selection' : 'plugin.chat.createImage.source.note',
                        { source: source.displayName })
                    : imageIntent.recoverySourceLabel
                        ? t('plugin.chat.recovery.reselectSource', { source: imageIntent.recoverySourceLabel })
                        : t('plugin.chat.createImage.source.none');
                imageSourceButton.setAttribute('aria-label', `${t('plugin.chat.createImage.source.control')} — ${sourceLabel}`);
                imageSourceButton.setAttribute('title', `${t('plugin.chat.createImage.source.control')} — ${sourceLabel}`);
                setIcon(imageSourceButton, source ? 'file-text' : 'file-plus');
                imageSourceSummary.setText(sourceLabel);
                imageSourcePreview.hidden = !source;
                if (source) {
                    imageSourcePreviewText.setText(source.text.length > 1200
                        ? `${source.text.slice(0, 1200)}…` : source.text);
                }
                imageRemoveSourceButton.hidden = !source && !imageIntent.recoverySourceLabel;
                imageSourceControl.hidden = false;
                imageCloseButton.hidden = false;
            }
            if (!imageIntent) {
                imageSourceControl.hidden = true;
                imageCloseButton.hidden = true;
            }
            syncImageOptionsMenu();
            writingIntentEl.empty();
            writingIntentEl.hidden = !draft.writingIntent;
            if (draft.writingIntent) {
                writingIntentEl.createSpan({ text: t('plugin.chat.writing.action') });
                if (unresolvedWritingParentId) writingIntentEl.createSpan({ text: t('plugin.chat.recovery.reselectParent') });
                const removeIntent = writingIntentEl.createEl('button', {
                    attr: { type: 'button', title: t('plugin.chat.writing.removeAction'),
                        'aria-label': t('plugin.chat.writing.removeAction') },
                });
                setIcon(removeIntent, 'x');
                removeIntent.onclick = () => {
                    composerDraft.clearWritingIntent();
                    clearSelectedWritingParent();
                    renderImageDraft();
                    syncComposerControls();
                    textArea.focus();
                };
            }
            const scrollLeft = imageDraftEl.scrollLeft;
            draftPreviewCleanup?.();
            imageDraftEl.empty();
            const entries = composerDraft.snapshot(textArea.value).images;
            imageDraftEl.hidden = entries.length === 0;
            if (imageDetail && !entries.some((entry) => entry.id === imageDetail?.entryId)) {
                imageDetail.modal.close();
                imageDetail = undefined;
            }
            draftPreviewCleanup = renderComposerImageAttachments(imageDraftEl, entries, this.host.imageAssetService, {
                onPreview: (entry) => {
                    if (!entry.value || !this.host.imageAssetService) return;
                    imageDetail?.modal.close();
                    const modal = new ImageAttachmentDetailModal(this.app, entry.value, this.host.imageAssetService);
                    imageDetail = { entryId: entry.id, modal };
                    modal.open();
                },
                onRemove: (id) => {
                    composerDraft.removeImage(id);
                    renderImageDraft();
                    this.focusComposerTextArea(textArea);
                },
            });
            imageDraftEl.scrollLeft = scrollLeft;
            if (revealEntryId !== undefined) revealImageDraftEntry(revealEntryId);
            syncComposerControls();
        };
        this.registerViewTeardown(() => { draftPreviewCleanup?.(); imageDetail?.modal.close(); });
        const showImageProviderNotice = (isCurrent: () => boolean) =>
            this.chatService.getImageCapability?.() === 'unsupported' ? Promise.resolve() :
            this.host.imageAssetService?.showProviderNoticeIfNeeded(() => {
                if (!isCurrent()) return false;
                return notify(`${t('plugin.chat.images.providerNotice')}\n\n${t('plugin.chat.images.metadataNotice')}\n\n${t('plugin.chat.images.providerHelpLocation')}`, 18000);
            });
        const imageImportError = (error: unknown) => t(/heic[-_]unsupported/.test(String(error))
            ? 'plugin.chat.images.heicUnsupported' : 'plugin.chat.images.failed');
        const addImageFiles = async (files: readonly File[]) => {
            if (this.chatService.getImageCapability?.() === 'unsupported' && !imageGeneration) { notify(t('plugin.chat.writing.unsupportedImages')); return; }
            const service = this.host.imageAssetService;
            if (!service) { notify(t('plugin.chat.images.unavailable')); return; }
            const importDraftId = composerDraft.snapshot('').draftId;
            const failedEntryIds = new Set<number>();
            for (const file of files) {
                if (!isCurrentSession() || composerDraft.snapshot('').draftId !== importDraftId) return;
                let handle;
                try { handle = composerDraft.beginImport(file.name); }
                catch { notify(t('plugin.chat.images.limit')); break; }
                renderImageDraft(handle.entryId);
                let messageImage: MessageImage | undefined;
                let failedEntryId: number | undefined;
                try {
                    const isCurrentImport = () => isCurrentSession() && !handle.signal.aborted
                        && composerDraft.snapshot('').draftId === importDraftId;
                    await showImageProviderNotice(isCurrentImport);
                    if (!isCurrentImport()) return;
                    const anchor = readConversationImageAnchor();
                    const imported = await service.importFile(file, {
                        anchorPath: anchor.path, anchorKind: anchor.kind, acquisition: 'original_file', signal: handle.signal,
                        onSyncNotice: (receipt) => {
                            if (isCurrentSession() && !handle.signal.aborted) {
                                return notify(t('plugin.chat.images.sync', { directory: receipt.directory }), 12000);
                            }
                            return false;
                        },
                    });
                    messageImage = { ref: imported.ref, ordinal: handle.entryId, label: file.name.slice(0, 240) };
                    if (handle.signal.aborted) continue;
                    const preview = await service.resolveVariant(imported.ref, 'preview', { signal: handle.signal });
                    preview.release();
                    composerDraft.completeImport(handle, messageImage);
                } catch (error) {
                    if (composerDraft.failImport(handle, imageImportError(error), messageImage)) {
                        failedEntryId = handle.entryId;
                        failedEntryIds.add(handle.entryId);
                    }
                } finally {
                    if (isCurrentSession()) renderImageDraft(failedEntryId);
                }
            }
            const currentDraft = composerDraft.snapshot('');
            if (isCurrentSession() && currentDraft.draftId === importDraftId) {
                const remainingFailure = currentDraft.images.find((entry) => entry.status === 'error' && failedEntryIds.has(entry.id));
                if (remainingFailure) revealImageDraftEntry(remainingFailure.id);
            }
        };
        const openVaultImagePicker = () => {
            if (this.chatService.getImageCapability?.() === 'unsupported' && !imageGeneration) { notify(t('plugin.chat.writing.unsupportedImages')); return; }
            const service = this.host.imageAssetService;
            if (!service) { notify(t('plugin.chat.images.unavailable')); return; }
            const selectedDraftId = composerDraft.snapshot('').draftId;
            new VaultImagePickerModal(this.app, (file) => {
                if (!isCurrentSession() || composerDraft.snapshot('').draftId !== selectedDraftId) return;
                let handle;
                try { handle = composerDraft.beginImport(file.name); }
                catch { notify(t('plugin.chat.images.limit')); return; }
                renderImageDraft(handle.entryId);
                void (async () => {
                    let selectedImage: MessageImage | undefined;
                    let failedEntryId: number | undefined;
                    try {
                        const isCurrentImport = () => isCurrentSession() && !handle.signal.aborted
                            && composerDraft.snapshot('').draftId === selectedDraftId;
                        await showImageProviderNotice(isCurrentImport);
                        if (!isCurrentImport()) return;
                        const anchor = readConversationImageAnchor();
                        const selected = await service.addVaultReference(file.path, { signal: handle.signal,
                            anchorPath: anchor.path, anchorKind: anchor.kind });
                        selectedImage = { ref: selected.ref, ordinal: handle.entryId, label: file.name.slice(0, 240) };
                        const preview = await service.resolveVariant(selected.ref, 'preview', { signal: handle.signal });
                        preview.release();
                        composerDraft.completeImport(handle, selectedImage);
                    } catch (error) {
                        if (composerDraft.failImport(handle, imageImportError(error), selectedImage)) failedEntryId = handle.entryId;
                    }
                    if (isCurrentSession()) renderImageDraft(failedEntryId);
                })();
            }).open();
        };
        const consumeImageSelection = (picker: HTMLInputElement) => {
            const draftId = pendingImageSelections.get(picker);
            pendingImageSelections.delete(picker);
            const files = Array.from(picker.files ?? []);
            picker.value = '';
            if (!isCurrentSession() || draftId !== composerDraft.snapshot('').draftId) return;
            void addImageFiles(files);
        };
        imagePicker.onchange = () => consumeImageSelection(imagePicker);
        originalPicker.onchange = () => consumeImageSelection(originalPicker);
        const onImagePaste = (event: ClipboardEvent) => {
            const files = Array.from(event.clipboardData?.files ?? []).filter((file) =>
                file.type.startsWith('image/') || /\.(?:heic|heif|png|jpe?g|gif|webp|svg)$/i.test(file.name));
            if (!files.length) return;
            event.preventDefault();
            void addImageFiles(files);
        };
        const onImageDrop = (event: DragEvent) => {
            const files = Array.from(event.dataTransfer?.files ?? []).filter((file) =>
                file.type.startsWith('image/') || /\.(?:heic|heif|png|jpe?g|gif|webp|svg)$/i.test(file.name));
            if (!files.length) return;
            event.preventDefault();
            void addImageFiles(files);
        };
        const onImageDragOver = (event: DragEvent) => {
            if (event.dataTransfer?.types.includes('Files')) event.preventDefault();
        };
        textArea.addEventListener('paste', onImagePaste);
        composerRow.addEventListener('drop', onImageDrop);
        composerRow.addEventListener('dragover', onImageDragOver);
        this.registerViewTeardown(() => {
            textArea.removeEventListener('paste', onImagePaste);
            composerRow.removeEventListener('drop', onImageDrop);
            composerRow.removeEventListener('dragover', onImageDragOver);
        });
        const setHistoryDeleteButtonsDisabled = (disabled: boolean) => {
            historyDeleteButtons.forEach((button) => {
                button.disabled = disabled;
                const proxy = mobileActionProxies.get(button);
                if (proxy) proxy.disabled = disabled;
            });
        };
        const removeElement = (element?: HTMLElement | null) => {
            if (element) { this.messageElementCleanups.get(element)?.(); this.messageElementCleanups.delete(element); }
            if (element?.parentElement) {
                element.parentElement.removeChild(element);
            }
        };
        const createRoleLoader = (
            parent: HTMLElement,
            kind: 'thinking',
        ): HTMLElement => {
            const wrapper = parent.createSpan({
                cls: `pa-chat-role-loader pa-chat-role-loader-${kind}`,
                attr: { 'aria-hidden': 'true' },
            });
            createQuantumLoader(wrapper, {
                size: 16,
                speed: 1.75,
                color: 'currentColor',
            });
            return wrapper;
        };
        const createSvgChild = (tagName: 'svg' | 'rect'): SVGElement =>
            getPlatformDocument().win.createSvg(tagName);
        const createRoleIdenticon = (
            parent: HTMLElement,
            role: ChatRoleIdenticon,
            model: ChatRoleIdenticonModel,
            active: boolean,
        ) => {
            const identiconEl = parent.createSpan({
                cls: [
                    'pa-chat-role-identicon',
                    `pa-chat-role-identicon-${role}`,
                    ROLE_IDENTICON_FILL_CLASSES[model.fill] ?? 'pa-chat-role-identicon-fill-blue',
                    active ? 'pa-chat-role-identicon-active' : '',
                ].filter(Boolean).join(' '),
                attr: { 'aria-hidden': 'true' },
            });
            identiconEl.setCssProps({ '--pa-chat-role-identicon-fill': model.fill });

            const svgEl = createSvgChild('svg');
            svgEl.classList.add('pa-chat-role-identicon-svg');
            svgEl.setAttribute('class', 'pa-chat-role-identicon-svg');
            svgEl.setAttribute('viewBox', model.viewBox);
            svgEl.setAttribute('fill', 'none');
            svgEl.setAttribute('focusable', 'false');
            svgEl.setAttribute('shape-rendering', 'crispEdges');
            identiconEl.appendChild(svgEl);

            for (const cell of model.cells) {
                const rectEl = createSvgChild('rect');
                const className = active
                    ? `pa-chat-role-identicon-cell pa-chat-role-identicon-filled-cell pa-chat-role-identicon-filled-scan pa-chat-role-identicon-scan-row-${cell.row}`
                    : 'pa-chat-role-identicon-cell pa-chat-role-identicon-filled-cell';
                rectEl.classList.add(...className.split(' '));
                rectEl.setAttribute('class', className);
                rectEl.setAttribute('x', String(cell.col * model.cellSize));
                rectEl.setAttribute('y', String(cell.row * model.cellSize));
                rectEl.setAttribute('width', String(model.cellSize));
                rectEl.setAttribute('height', String(model.cellSize));
                rectEl.setAttribute('fill', 'var(--pa-chat-role-identicon-fill)');
                svgEl.appendChild(rectEl);
            }

            if (!active) return;

            for (const cell of model.emptyCells) {
                const rectEl = createSvgChild('rect');
                const className = `pa-chat-role-identicon-cell pa-chat-role-identicon-empty-scan pa-chat-role-identicon-scan-row-${cell.row}`;
                rectEl.classList.add(...className.split(' '));
                rectEl.setAttribute('class', className);
                rectEl.setAttribute('x', String(cell.col * model.cellSize));
                rectEl.setAttribute('y', String(cell.row * model.cellSize));
                rectEl.setAttribute('width', String(model.cellSize));
                rectEl.setAttribute('height', String(model.cellSize));
                rectEl.setAttribute('fill', 'var(--pa-chat-role-identicon-fill)');
                svgEl.appendChild(rectEl);
            }
        };
        const stopRoleIdenticonScan = (roleEl?: HTMLElement | null) => {
            const identiconEl = roleEl?.querySelector('.pa-chat-role-identicon-active');
            if (!identiconEl) return;

            identiconEl.classList.remove('pa-chat-role-identicon-active');
            identiconEl
                .querySelectorAll('.pa-chat-role-identicon-empty-scan')
                .forEach((cell) => cell.parentElement?.removeChild(cell));
            identiconEl
                .querySelectorAll('.pa-chat-role-identicon-filled-scan')
                .forEach((cell) => {
                    cell.classList.remove('pa-chat-role-identicon-filled-scan');
                    cell.setAttribute('class', 'pa-chat-role-identicon-cell pa-chat-role-identicon-filled-cell');
                });
        };
        const createRoleLabel = (
            parent: HTMLElement,
            text: string,
            options: {
                extraClass?: string;
                identicon?: ChatRoleIdenticon;
                loader?: 'thinking';
                activeIdenticon?: boolean;
            } = {},
        ): { roleEl: HTMLElement; loaderEl?: HTMLElement } => {
            const roleEl = parent.createDiv({
                cls: ['message-role', options.extraClass ?? ''].filter(Boolean).join(' '),
            });
            if (options.identicon) {
                createRoleIdenticon(
                    roleEl,
                    options.identicon,
                    getChatRoleIdenticonModel(options.identicon, this.roleIdenticonSessionSeed),
                    Boolean(options.activeIdenticon && options.identicon === 'assistant'),
                );
            }
            const loaderEl = options.loader ? createRoleLoader(roleEl, options.loader) : undefined;
            roleEl.createSpan({ cls: 'pa-chat-role-text', text });
            return {
                roleEl,
                loaderEl,
            };
        };
        const stopThinkingLoader = (statusView?: ThinkingStatusView) => {
            removeElement(statusView?.loaderEl);
            statusView?.messageDiv.removeAttribute?.('aria-busy');
            if (statusView) {
                statusView.loaderEl = undefined;
            }
        };
        const isCurrentSession = () => this.viewSessionId === sessionId;
        const imageGeneration = this.host.imageGenerationService;
        const canDeliverImageTask = (task: ImageGenerationTask): boolean =>
            !task.deliverySuppressed && task.recoveryReason !== 'source_changed'
                && (imageGeneration?.canDeliverTask?.(task) ?? !task.requiresSourceReceipt);
        type ImageTaskCardTarget = {
            parent: HTMLElement;
            before?: HTMLElement;
            rendered?: RenderedMessage;
        };
        type ImageTaskCardEntry = {
            container: HTMLElement;
            handle: ImageTaskCardMountHandle;
        };
        const imageTaskCards = new Map<string, ImageTaskCardEntry>();
        let imageHistoryLoading = 0;
        const pendingImageNoteSaves = new Set<string>();
        const imageTaskMessageTargets = new Map<string, ImageTaskCardTarget>();
        const imageTaskCardTargets = new Map<string, ImageTaskCardTarget>();
        const pendingReadingDisclosures = new Set<string>();
        const restoreImageResponseDisclosure = (rendered: RenderedMessage | undefined) => {
            const details = rendered?.imageResponseDetails;
            const id = details?.getAttribute('data-pa-reading-disclosure');
            if (!details || !id || !pendingReadingDisclosures.delete(id)) return;
            details.open = true;
            rendered?.imageResponseDisclosureToggle?.();
        };
        const imageTaskFallbackTarget: ImageTaskCardTarget = { parent: this.responseDiv };
        type ImagePlan = { total: number; frozen: boolean };
        type ImageOperationRecord = {
            stableMessageId: string;
            operationId: string;
            intent?: ComposerImageIntent;
            taskIds?: string[];
            plan?: ImagePlan;
            reservations?: Map<string, number>;
            preparations?: Map<string, Promise<string>>;
            submissionReceipts?: Map<string, {
                promise: Promise<{ taskId: string }>;
                count: number;
                state: 'pending' | 'accepted' | 'unknown';
            }>;
        };
        const imageOperationByTurn = new Map<number, ImageOperationRecord>();
        const ghostTargetsByTurn = new Map<number, string>();
        const ghostCardCleanups = new Set<() => void>();
        const ghostSessions = new Map<string, import('../ghost-publishing/controller').GhostPublishingSession>();
        const clearGhostCards = () => {
            for (const dispose of ghostCardCleanups) dispose();
            ghostCardCleanups.clear();
            ghostTargetsByTurn.clear();
            ghostSessions.clear();
        };
        this.registerViewTeardown(clearGhostCards);
        let imageTasksConversationId: string | null = null;
        const clearImageTaskCards = () => {
            for (const entry of imageTaskCards.values()) entry.handle.unmount();
            imageTaskCards.clear();
            imageTaskMessageTargets.clear();
            imageTaskCardTargets.clear();
        };
        const activateImageFirstMessage = (target: ImageTaskCardTarget) => {
            const rendered = target.rendered;
            if (!rendered || !rendered.contentDiv.isConnected) return;
            let details = rendered.imageResponseDetails;
            if (
                !details
                || details.parentElement !== rendered.messageDiv
                || rendered.contentDiv.parentElement !== details
            ) {
                details?.remove();
                details = rendered.messageDiv.createEl('details', {
                    cls: 'pa-chat-image-response-details',
                });
                details.createEl('summary', { text: t('plugin.chat.createImage.responseText') });
                rendered.messageDiv.insertBefore(details, rendered.contentDiv);
                // Keep the Markdown owner, render token, live-render state, and
                // observers bound to this same content element while moving only
                // its parent in the assistant message.
                details.appendChild(rendered.contentDiv);
                const readingId = rendered.contentDiv.getAttribute('data-pa-reading-id');
                if (readingId) details.setAttribute('data-pa-reading-disclosure', readingId);
                rendered.imageResponseDetails = details;
                details.open = false;
                rendered.markdownBridge?.setDisplayPaused('disclosure', true);
                const responseDetails = details;
                rendered.imageResponseDisclosureToggle = () => {
                    rendered.markdownBridge?.setDisplayPaused('disclosure', !responseDetails.open);
                    this.readingPosition?.notifyLayout();
                };
                details.addEventListener('toggle', rendered.imageResponseDisclosureToggle);
            }
            restoreImageResponseDisclosure(rendered);
            target.before = details;
            rendered.actionDiv.classList.add('pa-chat-image-response-actions');
            rendered.actionDiv.hidden = true;
            rendered.messageDiv.classList.remove('pa-chat-message-actions-reserved');
        };
        const deactivateImageFirstMessage = (rendered?: RenderedMessage) => {
            if (!rendered) return;
            const details = rendered.imageResponseDetails;
            if (!details) return;
            if (rendered.contentDiv.parentElement === details) {
                rendered.messageDiv.insertBefore(rendered.contentDiv, details);
            }
            if (rendered.imageResponseDisclosureToggle) {
                details.removeEventListener('toggle', rendered.imageResponseDisclosureToggle);
                rendered.imageResponseDisclosureToggle = undefined;
            }
            rendered.markdownBridge?.setDisplayPaused('disclosure', false);
            details.remove();
            rendered.imageResponseDetails = undefined;
            rendered.actionDiv.classList.remove('pa-chat-image-response-actions');
            rendered.actionDiv.hidden = false;
            rendered.messageDiv.classList.add('pa-chat-message-actions-reserved');
        };
        const dropImageTaskCard = (taskId: string) => {
            const entry = imageTaskCards.get(taskId);
            entry?.handle.unmount();
            entry?.container.remove();
            imageTaskCards.delete(taskId);
            imageTaskCardTargets.delete(taskId);
        };
        const deactivateImageFirstMessageWithoutTasks = (rendered?: RenderedMessage) => {
            if (!rendered) return;
            const hasTask = [...imageTaskCards.values()]
                .some(entry => entry.container.parentElement === rendered.messageDiv);
            if (!hasTask) deactivateImageFirstMessage(rendered);
        };
        this.registerViewTeardown(clearImageTaskCards);
        const renderImageTaskCard = (task: ImageGenerationTask) => {
            if (!imageGeneration || !isCurrentSession() || task.conversationId !== imageTasksConversationId) return;
            if (historyRenderEpoch?.pendingImageMessageIds.has(task.stableMessageId)
                || historyRenderEpoch?.removedImageMessageIds.has(task.stableMessageId)) return;
            if (task.deliverySuppressed) {
                const suppressedTarget = imageTaskMessageTargets.get(task.stableMessageId);
                dropImageTaskCard(task.taskId);
                deactivateImageFirstMessageWithoutTasks(suppressedTarget?.rendered);
                return;
            }
            const target = imageTaskMessageTargets.get(task.stableMessageId) ?? imageTaskFallbackTarget;
            activateImageFirstMessage(target);
            const canDeliverOutputs = canDeliverImageTask(task);
            const regenerateImageTask = () => {
                if (composerDraft.hasDraft(textArea.value) || isGenerating()) {
                    showComposerHint(t('plugin.chat.createImage.finishDraft')); return;
                }
                composerDraft.setImageIntent({ operation: task.request.operation,
                    referenceImageRefs: task.request.inputRefs.map(cloneImageRef),
                    ...(task.request.parentVersionId ? { parentVersionId: task.request.parentVersionId } : {}),
                    ...(task.request.promptOrigin ? { promptOrigin: task.request.promptOrigin } : {}),
                    promptLineage: imageGeneration.getSourceReceipt?.(task.taskId)
                        ? cloneInputLineage(task.request.inputLineage
                            ?? task.request.promptOrigin?.inputLineage)
                            ?? unknownInputLineage()
                        : unknownInputLineage(),
                    preparedPrompt: task.request.submittedPrompt,
                    reusePreparedPrompt: true,
                    ...(imageGeneration.getSourceReceipt?.(task.taskId) ? {
                        sourceReceipt: imageGeneration.getSourceReceipt(task.taskId)!,
                    } : {}),
                    generationOptions: {
                        model: task.request.model,
                        count: task.request.count,
                        attachmentPathHint: task.request.attachmentPathHint ?? '',
                    },
                });
                clearSelectedWritingParent();
                textArea.value = task.request.submittedPrompt;
                composerDraft.touchText();
                renderImageDraft();
                syncComposerControls();
                textArea.focus();
            };
            const readOutput = async (output: ImageGenerationOutput) => {
                if (!canDeliverImageTask(task)) throw new Error('image_generation:source_changed');
                const file = await imageGeneration.readOutput(task.taskId, output.outputId);
                if (!canDeliverImageTask(task)) throw new Error('image_generation:source_changed');
                return file;
            };
            const isTaskConversationCurrent = () => isCurrentSession()
                && task.conversationId === imageTasksConversationId;
            const canNotifyImageActionFailure = () => isTaskConversationCurrent()
                && imageTaskCards.get(task.taskId)?.container.isConnected === true;
            const actions: ImageTaskCardActions = {
                regenerate: regenerateImageTask,
                openSettings: () => openAIConfigurationSettings('image'),
                stop: () => {
                    void imageGeneration.stop(task.taskId).catch(error => {
                        this.host.log('Could not stop image task', error);
                        if (isTaskConversationCurrent()) notify(t('plugin.chat.createImage.stopFailed'));
                    });
                },
                approveWhiteBackground: () => {
                    void imageGeneration.approveWhiteBackground(task.taskId).catch(error => {
                        this.host.log('Could not approve white-backed image input', error);
                        if (isTaskConversationCurrent()) notify(t('plugin.chat.createImage.recoverFailed'));
                    });
                },
                resume: () => {
                    void imageGeneration.resume(task.taskId).catch(error => {
                        this.host.log('Could not resume image task', error);
                        if (isTaskConversationCurrent()) notify(t('plugin.chat.createImage.recoverFailed'));
                    });
                },
                preview: output => {
                    void readOutput(output).then(file => {
                        if (isTaskConversationCurrent() && canDeliverImageTask(task)) {
                            new GeneratedImagePreviewModal(this.app, file.bytes, file.mime).open();
                        }
                    }).catch(error => {
                        this.host.log('Could not open generated image', error);
                        if (canNotifyImageActionFailure()) notify(t('plugin.chat.createImage.imageUnavailable'));
                    });
                },
                edit: output => {
                    void imageGeneration.getVersionForOutput(task.taskId, output.outputId).then(version => {
                        if (!isTaskConversationCurrent()) return;
                        if (!version || !canDeliverImageTask(task)) {
                            notify(t('plugin.chat.createImage.versionUnavailable'));
                            return;
                        }
                        if (composerDraft.hasDraft(textArea.value) || isGenerating()) {
                            showComposerHint(t('plugin.chat.createImage.finishDraftEdit')); return;
                        }
                        composerDraft.setImageIntent({ operation: 'edit', parentVersionId: version.versionId,
                            referenceImageRefs: [cloneImageRef(version.assetRef)] });
                        clearSelectedWritingParent();
                        renderImageDraft(); syncComposerControls(); textArea.focus();
                    }).catch(error => {
                        this.host.log('Could not prepare image edit', error);
                        if (isTaskConversationCurrent() && canDeliverImageTask(task)) {
                            notify(t('plugin.chat.createImage.versionUnavailable'));
                        }
                    });
                },
                download: (output, ownerDocument) => {
                    if (!ownerDocument) return;
                    void readOutput(output).then(file => {
                        if (!canDeliverImageTask(task)) throw new Error('image_generation:source_changed');
                        return downloadGeneratedImage(ownerDocument, file.bytes, file.mime, file.filename);
                    }).catch(error => {
                        if ((error as { name?: string })?.name === 'AbortError') return;
                        this.host.log('Could not export generated image', error);
                        if (canNotifyImageActionFailure()) notify(t('plugin.chat.createImage.downloadFailed'));
                    });
                },
                copy: (output, ownerDocument) => {
                    if (!ownerDocument) return;
                    void readOutput(output).then(file => {
                        if (!canDeliverImageTask(task)) throw new Error('image_generation:source_changed');
                        return copyGeneratedImage(ownerDocument, file.bytes, file.mime, () => {
                            if (!canDeliverImageTask(task)) throw new Error('image_generation:source_changed');
                        });
                    }).then(() => {
                        if (isTaskConversationCurrent() && canDeliverImageTask(task)) {
                            notify(t('plugin.chat.createImage.copied'), 3000);
                        }
                    }).catch(error => {
                        this.host.log('Could not copy generated image', error);
                        if (canNotifyImageActionFailure()) notify(t('plugin.chat.createImage.copyFailed'));
                    });
                },
                save: output => {
                    const saveId = `${task.taskId}:${output.outputId}`;
                    if (pendingImageNoteSaves.has(saveId) || !this.host.imageAssetService
                        || !output.assetRef || !canDeliverImageTask(task)) return;
                    const images = this.host.imageAssetService;
                    const assetRef = cloneImageRef(output.assetRef);
                    new GeneratedImageNotePickerModal(this.app, note => {
                        if (pendingImageNoteSaves.has(saveId) || !canDeliverImageTask(task)) return;
                        pendingImageNoteSaves.add(saveId);
                        void saveGeneratedImageToNote(this.app, images, assetRef, note,
                            `generated_${task.taskId}_${output.providerOrdinal}`, () => {
                                if (!canDeliverImageTask(task)) throw new Error('image_generation:source_changed');
                            }, task.request.attachmentPathHint).then(() => {
                                if (isTaskConversationCurrent() && canDeliverImageTask(task)) {
                                    notify(t('plugin.chat.createImage.savedToNote', { note: note.path }), 3000);
                                }
                            }).catch(error => {
                                this.host.log('Could not save generated image to note', error);
                                if (canNotifyImageActionFailure()) {
                                    notify(t('plugin.chat.createImage.saveToNoteFailed'));
                                }
                            }).finally(() => { pendingImageNoteSaves.delete(saveId); });
                    }).open();
                },
                resolvePreview: async output => {
                    const images = this.host.imageAssetService;
                    const assetRef = output.assetRef;
                    if (!images || !assetRef || !canDeliverImageTask(task)) return null;
                    const lease = await images.resolveVariant(cloneImageRef(assetRef), 'preview', {
                        isCurrent: () => isCurrentSession()
                            && imageTaskCards.get(task.taskId)?.container.isConnected === true
                            && canDeliverImageTask(task),
                    });
                    if (!isCurrentSession()
                        || imageTaskCards.get(task.taskId)?.container.isConnected !== true
                        || !canDeliverImageTask(task)) {
                        lease.release();
                        return null;
                    }
                    const url = URL.createObjectURL(lease.blob);
                    let released = false;
                    return {
                        url,
                        release: () => {
                            if (released) return;
                            released = true;
                            URL.revokeObjectURL(url);
                            lease.release();
                        },
                    };
                },
            };
            const getMessageActions = (): ImageTaskMessageAction[] => {
                const messageActions: ImageTaskMessageAction[] = [];
                const appendMessageAction = (
                    source: HTMLButtonElement | undefined,
                    icon: string,
                    danger = false,
                ) => {
                    if (!source) return;
                    const label = source.getAttribute('aria-label') ?? source.getAttribute('title');
                    if (!label) return;
                    messageActions.push({
                        id: `message-action:${icon}`,
                        label,
                        icon,
                        danger,
                        // More reads the existing action's current capability when it opens.
                        get disabled() { return source.disabled; },
                        run: () => source.click(),
                    });
                };
                const rendered = target.rendered;
                if (rendered) {
                    appendMessageAction(rendered.copyButton, 'copy');
                    appendMessageAction(rendered.addMessageButton, 'file-plus');
                    appendMessageAction(rendered.shareButton, 'share-2');
                    appendMessageAction(rendered.writingButton, 'file-pen-line');
                    appendMessageAction(rendered.retryMessageButton, 'rotate-cw');
                    appendMessageAction(rendered.deleteButton, 'trash-2', true);
                }
                return messageActions;
            };

            let entry = imageTaskCards.get(task.taskId);
            const props = {
                task, actions, getMessageActions, canDeliverOutputs,
                canSaveToNote: Boolean(this.host.imageAssetService), store: chatUiStore,
            };
            if (!entry) {
                const container = this.responseDiv.createDiv({ cls: 'pa-chat-image-task-card-root' });
                entry = { container, handle: mountImageTaskCard(container, props) };
                imageTaskCards.set(task.taskId, entry);
            } else {
                entry.handle.update(props);
            }
            const card = entry.container;
            card.setAttribute('data-created-at', task.createdAt);
            card.setAttribute('data-task-id', task.taskId);
            card.setAttribute('data-pa-reading-id', `task:${task.taskId}`);
            let insertionPoint: Element | undefined = target.before;
            if (insertionPoint) {
                let previous = insertionPoint.previousElementSibling;
                while (
                    previous?.classList.contains('pa-chat-image-task-card-root')
                    && ((previous.getAttribute('data-created-at') ?? '') > task.createdAt
                        || (previous.getAttribute('data-created-at') === task.createdAt
                            && (previous.getAttribute('data-task-id') ?? '') > task.taskId))
                ) {
                    insertionPoint = previous;
                    previous = insertionPoint.previousElementSibling;
                }
            }
            const currentChildren = Array.from(target.parent.children);
            const currentNext = card.parentElement === target.parent
                ? currentChildren[currentChildren.indexOf(card) + 1]
                : undefined;
            if (
                !card.isConnected
                || card.parentElement !== target.parent
                || imageTaskCardTargets.get(task.taskId) !== target
                || (insertionPoint !== undefined && currentNext !== insertionPoint)
            ) {
                if (insertionPoint) target.parent.insertBefore(card, insertionPoint);
                else target.parent.appendChild(card);
                imageTaskCardTargets.set(task.taskId, target);
            }
            this.readingPosition?.notifyLayout();
        };

        const loadImageTaskCards = async () => {
            const conversationId = imageTasksConversationId;
            if (!imageGeneration || !conversationId) return;
            imageHistoryLoading++;
            try {
                const tasks = await imageGeneration.list(conversationId);
                if (!isCurrentSession() || imageTasksConversationId !== conversationId) return;
                tasks.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
                for (const task of tasks) renderImageTaskCard(task);
            } catch (error) { this.host.log('Could not load image tasks', error); }
            finally { imageHistoryLoading--; this.readingPosition?.notifyLayout(); }
        };
        const scheduleCompletedHistoryImageLoad = (epoch: HistoryRenderEpoch | null) => {
            if (!epoch || epoch.pendingImageMessageIds.size > 0 || epoch.imageLoadScheduled) return;
            epoch.imageLoadScheduled = true;
            void loadImageTaskCards();
        };
        const refreshImageHistoryState = async (task: ImageGenerationTask) => {
            if (!isCurrentSession() || task.conversationId !== this.conversationPersistence.activeConversationId) return;
            for (const entry of timelineEntries) {
                if (entry.kind !== 'history' || entry.user.hostProvenance?.messageId !== task.stableMessageId) continue;
                const states = cloneActionStates(entry.assistant.actionStates ?? entry.assistant.canonicalTurn?.actionStates);
                const matching = states.find(state => state.owner === 'image' && state.operationId === task.taskId);
                const imageTerminal = ['completed', 'failed', 'stopped', 'expired'].includes(task.state);
                if (matching && imageGeneration && !imageTerminal) {
                    const conversationId = task.conversationId;
                    const stableMessageId = task.stableMessageId;
                    const persistence = this.conversationPersistence;
                    const { runId, turnId } = matching.origin;
                    imageGeneration.registerContextPersistence(task.taskId, async nextTask => {
                        await persistence.updateActionStates(conversationId, runId, turnId,
                            current => current.map(state => refreshImageActionState(state, nextTask, conversationId, stableMessageId) ?? state));
                    }, conversationId);
                }
                let changed = false;
                const refreshed = states.map(state => {
                    const next = refreshImageActionState(state, task, task.conversationId, task.stableMessageId);
                    if (next && JSON.stringify(next) !== JSON.stringify(state)) { changed = true; return next; }
                    return state;
                });
                if (!changed) {
                    if (this.conversationPersistence.needsFinalizedTurnRevision(entry)) {
                        await this.conversationPersistence.reviseFinalizedTurn(entry, async () => {});
                    }
                    if (matching && imageTerminal && imageGeneration?.hasContextPersistence(task.taskId)) {
                        await this.conversationPersistence.updateActionStatesForOperation(task.conversationId, matching.origin.runId, 'image', task.taskId,
                            current => current.map(state => refreshImageActionState(state, task, task.conversationId, task.stableMessageId) ?? state));
                        imageGeneration?.unregisterContextPersistence(task.taskId);
                    }
                    continue;
                }
                entry.assistant.actionStates = refreshed;
                if (entry.assistant.canonicalTurn) entry.assistant.canonicalTurn.actionStates = refreshed;
                await this.conversationPersistence.reviseFinalizedTurn(entry, async () => {});
            }
        };
        const refreshOperationsHistoryState = async () => {
            if (!isCurrentSession()) return;
            for (const entry of timelineEntries) {
                if (entry.kind !== 'history') continue;
                const states = cloneActionStates(entry.assistant.actionStates ?? entry.assistant.canonicalTurn?.actionStates);
                const refreshed = states.map(state => this.chatService.refreshOperationsActionState(state));
                if (JSON.stringify(refreshed) === JSON.stringify(states)) {
                    if (this.conversationPersistence.needsFinalizedTurnRevision(entry)) {
                        await this.conversationPersistence.reviseFinalizedTurn(entry, async () => {});
                    }
                    continue;
                }
                entry.assistant.actionStates = refreshed;
                if (entry.assistant.canonicalTurn) entry.assistant.canonicalTurn.actionStates = refreshed;
                await this.conversationPersistence.reviseFinalizedTurn(entry, async () => {});
            }
        };
        const refreshWritingHistoryState = async () => {
            if (!this.host.writingSave || !isCurrentSession()) return;
            const conversationId = this.conversationPersistence.activeConversationId;
            let receipts: import('./save-receipt-types').SaveReceipt[];
            try { receipts = await this.host.writingSave.listReceipts(); }
            catch (error) { this.host.log('Could not read Writing save state', error); return; }
            if (!isCurrentSession() || conversationId !== this.conversationPersistence.activeConversationId) return;
            for (const entry of timelineEntries) {
                if (entry.kind !== 'history') continue;
                const states = cloneActionStates(entry.assistant.actionStates ?? entry.assistant.canonicalTurn?.actionStates);
                const refreshed = states.map(state => {
                    const matches = receipts.filter(receipt => receipt.writingVersionId === state.operationId);
                    const writingTerminal = matches.length > 0 && matches.every(receipt => receipt.state === 'completed');
                    if (state.owner === 'writing' && conversationId && this.host.writingSave && !writingTerminal) {
                        const save = this.host.writingSave;
                        const persistence = this.conversationPersistence;
                        const { runId, turnId } = state.origin;
                        const versionId = state.operationId;
                        save.registerContextPersistence(versionId, async () => {
                            const latest = await save.listReceipts(versionId);
                            await persistence.updateActionStates(conversationId, runId, turnId,
                                current => current.map(candidate => refreshWritingSaveStates(candidate, latest) ?? candidate));
                            return latest.length > 0 && latest.every(receipt => receipt.state === 'completed');
                        }, conversationId);
                    }
                    return refreshWritingSaveStates(state, matches) ?? state;
                });
                if (JSON.stringify(refreshed) === JSON.stringify(states)) {
                    if (this.conversationPersistence.needsFinalizedTurnRevision(entry)) {
                        await this.conversationPersistence.reviseFinalizedTurn(entry, async () => {});
                    }
                    if (conversationId) for (const state of refreshed) {
                        if (state.owner !== 'writing' || state.phase !== 'completed'
                            || !this.host.writingSave?.hasContextPersistence(state.operationId)) continue;
                        const latest = receipts.filter(receipt => receipt.writingVersionId === state.operationId);
                        await this.conversationPersistence.updateActionStatesForOperation(conversationId, state.origin.runId, 'writing', state.operationId,
                            current => current.map(candidate => refreshWritingSaveStates(candidate, latest) ?? candidate));
                        this.host.writingSave?.unregisterContextPersistence(state.operationId);
                    }
                    continue;
                }
                entry.assistant.actionStates = refreshed;
                if (entry.assistant.canonicalTurn) entry.assistant.canonicalTurn.actionStates = refreshed;
                await this.conversationPersistence.reviseFinalizedTurn(entry, async () => {});
            }
        };
        const refreshGhostHistoryState = async () => {
            if (!isCurrentSession()) return;
            const conversationId = this.conversationPersistence.activeConversationId;
            for (const entry of timelineEntries) {
                if (entry.kind !== 'history' || !entry.user.hostProvenance) continue;
                const states = cloneActionStates(entry.assistant.actionStates ?? entry.assistant.canonicalTurn?.actionStates);
                const sessionReceipt = ghostSessions.get(entry.user.hostProvenance.messageId)?.getContextReceipt?.();
                const refreshed = [];
                for (const state of states) {
                    if (state.owner === 'ghost' && conversationId) {
                        const session = ghostSessions.get(entry.user.hostProvenance.messageId);
                        const persistence = this.conversationPersistence;
                        const runId = state.origin.runId;
                        const operationId = state.operationId;
                        if (state.phase !== 'completed') session?.registerContextPersistence?.(async receipt => {
                            const updated = await persistence.updateActionStatesForOperation(conversationId, runId, 'ghost', operationId,
                                current => current.map(candidate => refreshGhostActionState(candidate, receipt) ?? candidate));
                            return !updated || updated.some(candidate => candidate.owner === 'ghost'
                                && candidate.operationId === operationId && candidate.phase === 'completed');
                        }, conversationId);
                    }
                    let receipt = state.owner === 'ghost' ? sessionReceipt : undefined;
                    let readFailed = false;
                    if (state.owner === 'ghost' && !receipt) {
                        try { receipt = await this.host.readGhostContextReceipt?.(state.operationId); }
                        catch (error) { readFailed = true; this.host.log('Could not read Ghost context state', error); }
                    }
                    if (!isCurrentSession() || conversationId !== this.conversationPersistence.activeConversationId) return;
                    refreshed.push(receipt ? refreshGhostActionState(state, receipt) ?? state
                        : state.owner === 'ghost' ? markGhostStatusUnavailable(state,
                            readFailed || !this.host.readGhostContextReceipt ? 'status_read_unavailable' : 'operation_not_found') : state);
                }
                if (JSON.stringify(refreshed) === JSON.stringify(states)) {
                    if (this.conversationPersistence.needsFinalizedTurnRevision(entry)) {
                        await this.conversationPersistence.reviseFinalizedTurn(entry, async () => {});
                    }
                    continue;
                }
                entry.assistant.actionStates = refreshed;
                if (entry.assistant.canonicalTurn) entry.assistant.canonicalTurn.actionStates = refreshed;
                await this.conversationPersistence.reviseFinalizedTurn(entry, async () => {});
            }
        };
        this.registerViewTeardown(this.chatService.subscribeOperations(() => {
            void refreshOperationsHistoryState().catch(error => this.host.log('Could not refresh Operations history state', error));
        }));
        if (this.host.writingSave) {
            this.registerViewTeardown(this.host.writingSave.subscribeState(() => {
                void refreshWritingHistoryState().catch(error => this.host.log('Could not refresh Writing history state', error));
            }));
        }
        if (imageGeneration) {
            const unsubscribe = imageGeneration.subscribe(task => {
                if (task.conversationId === imageTasksConversationId) renderImageTaskCard(task);
                void refreshImageHistoryState(task).catch(error => this.host.log('Could not refresh image history state', error));
            });
            this.registerViewTeardown(unsubscribe);
        }
        const isMarkdownNoteAvailable = () => {
            const workspace = this.app.workspace as {
                getActiveFile?: () => { path?: string; extension?: string } | null;
                getActiveViewOfType?: <T>(type: new (...args: never[]) => T) => T | null;
                getMostRecentLeaf?: () => WorkspaceLeaf | null;
                getLeavesOfType?: (type: string) => WorkspaceLeaf[];
            };
            const activeFile = workspace.getActiveFile?.();
            if (activeFile?.extension === 'md' || activeFile?.path?.endsWith('.md')) return true;

            if (workspace.getActiveViewOfType?.(MarkdownView)) return true;

            const isMarkdownLeaf = (leaf?: WorkspaceLeaf | null) => {
                const view: (WorkspaceLeaf['view'] & {
                    file?: { path?: string; extension?: string } | null;
                    getViewType?: () => string;
                }) | undefined = leaf?.view;
                return view instanceof MarkdownView
                    || view?.getViewType?.() === 'markdown'
                    || view?.file?.extension === 'md'
                    || Boolean(view?.file?.path?.endsWith('.md'));
            };
            const mostRecentLeaf = workspace.getMostRecentLeaf?.();
            if (isMarkdownLeaf(mostRecentLeaf)) return true;
            return Boolean(workspace.getLeavesOfType?.('markdown')?.some(isMarkdownLeaf));
        };
        const fillComposer = (prompt: string) => {
            if (composerDraft.hasDraft(textArea.value)) { textArea.focus(); return; }
            textArea.value = prompt;
            composerDraft.touchText();
            hideComposerHint();
            syncComposerControls();
            textArea.focus();
        };
        this.composerTextArea = textArea;
        this.syncComposerControlsForExternalPrefill = () => {
            hideComposerHint();
            renderImageDraft();
            renderSkillTypeahead();
            syncComposerControls();
        };
        const getMemoryChipState = (
            plan?: MemoryMaintenancePlan | null,
            preparation?: MemoryStatusSnapshot['preparation'],
        ): MemoryChipState => {
            if (this.host.settings?.memoryEnabled === false) {
                return { label: t("plugin.chat.memory.unavailable"), visualState: 'unavailable' };
            }
            if (preparation) {
                return {
                    label: t("plugin.chat.memory.preparing"),
                    visualState: 'preparing',
                    actionLabel: t("plugin.chat.memory.viewProgress"),
                    actionKind: 'status',
                };
            }
            if (!plan) return { label: t("plugin.chat.memory"), visualState: 'unavailable' };
            if (plan.reason === 'ready') {
                return { label: t("plugin.chat.memory.ready"), visualState: 'ready' };
            }
            if (plan.reason === 'lexical-profile-stale') {
                return {
                    label: t("plugin.chat.memory.needsUpdate"),
                    visualState: 'needs-update',
                    actionLabel: t("plugin.memory.approval.primary.rebuildSearch"),
                    actionKind: 'prepare',
                };
            }
            if (plan.reason === 'changed-notes') {
                return {
                    label: t("plugin.chat.memory.needsUpdate"),
                    visualState: 'needs-update',
                    actionLabel: t("plugin.chat.memory.update"),
                    actionKind: 'update',
                };
            }
            if (plan.reason === 'settings-changed') {
                return {
                    label: t("plugin.chat.memory.needsUpdate"),
                    visualState: 'needs-update',
                    actionLabel: t("plugin.chat.memory.prepare"),
                    actionKind: 'prepare',
                };
            }
            if (plan.reason === 'first-use' || plan.reason === 'local-memory-missing') {
                return {
                    label: t("plugin.chat.memory.needsSetup"),
                    visualState: 'needs-setup',
                    actionLabel: t("plugin.chat.memory.prepare"),
                    actionKind: 'prepare',
                };
            }
            return { label: t("plugin.chat.memory.unavailable"), visualState: 'unavailable' };
        };
        const setMemoryChipState = (state: MemoryChipState) => {
            memoryChipLabel.setText(state.label);
            compactMemoryLabel?.setText(state.label);
            memoryChip.setAttribute('aria-label', state.label);
            memoryChip.setAttribute('title', state.label);
            memoryChip.classList.remove(...MEMORY_CHIP_STATE_CLASSES);
            memoryChip.classList.add(
                state.visualState === 'preparing'
                    ? 'personal-assistant-ai-statusbar-needs-update'
                    : `personal-assistant-ai-statusbar-${state.visualState}`,
            );
        };
        const readMemoryDisplayState = async (): Promise<{
            plan: MemoryMaintenancePlan | null;
            preparation: MemoryStatusSnapshot['preparation'];
        }> => {
            const readPreparation = (): MemoryStatusSnapshot['preparation'] => {
                try {
                    return this.host.memoryStatus.getStatusSnapshot().preparation;
                } catch (error) {
                    this.host.log?.("Could not read active Memory preparation", error);
                    return undefined;
                }
            };
            const activeBeforePlanRead = readPreparation();
            if (activeBeforePlanRead) return { plan: null, preparation: activeBeforePlanRead };
            try {
                const plan = await this.host.memoryStatus.getMaintenancePlan();
                // A delayed old plan must not overwrite a run that started while it was pending.
                const currentPreparation = readPreparation();
                if (currentPreparation) return { plan: null, preparation: currentPreparation };
                return { plan, preparation: undefined };
            } catch (error) {
                this.host.log?.("Could not read Memory state for chat chip", error);
                const currentPreparation = readPreparation();
                if (currentPreparation) return { plan: null, preparation: currentPreparation };
                return {
                    plan: { reason: 'unavailable', action: 'none', notesToCheck: 0, requiresApproval: false, canAnswerNow: true },
                    preparation: undefined,
                };
            }
        };
        let memoryChipRequestId = 0;
        const refreshMemoryChipState = async () => {
            const requestId = ++memoryChipRequestId;
            const display = await readMemoryDisplayState();
            if (!isCurrentSession() || requestId !== memoryChipRequestId) return;
            setMemoryChipState(getMemoryChipState(display.plan, display.preparation));
        };
        let memoryMenuRequestId = 0;
        const closeMemoryMenu = () => {
            memoryMenuRequestId += 1;
            memoryMenu.hidden = true;
            memoryChip.setAttribute('aria-expanded', 'false');
            compactMemoryButton.setAttribute('aria-expanded', 'false');
            if (composerMenu.hidden) moreButton.setAttribute('aria-expanded', 'false');
        };
        const renderMemoryMenu = async (requestId: number, focusTarget: HTMLElement) => {
            const display = await readMemoryDisplayState();
            const state = getMemoryChipState(display.plan, display.preparation);
            if (!isCurrentSession() || requestId !== memoryMenuRequestId) return;
            memoryMenu.empty();
            this.notifications.setCloseFocusTarget(focusTarget);
            setMemoryChipState(state);
            createChatMenuLabel(memoryMenu, state.label, 'brain');
            if (state.actionLabel && state.actionKind) {
                const actionButton = createChatMenuItem(memoryMenu, {
                    text: state.actionLabel,
                    icon: state.actionKind === 'update' ? 'refresh-cw'
                        : state.actionKind === 'status' ? 'activity' : 'sparkles',
                    cls: 'pa-chat-memory-action',
                });
                actionButton.onclick = () => {
                    closeMemoryMenu();
                    if (state.actionKind === 'status') {
                        this.host.memoryStatus.showTechnicalStatus(
                            this.notifications.target,
                            display.preparation ? 'progress' : 'status',
                        );
                    } else if (state.actionKind === 'update') {
                        void this.host.memoryStatus.updateFromCommand(this.notifications.target).then(refreshMemoryChipState);
                    } else {
                        void this.host.memoryStatus.prepareFromCommand(this.notifications.target).then(refreshMemoryChipState);
                    }
                };
            }
            createChatMenuDivider(memoryMenu);
            const openSettingsButton = createChatMenuItem(memoryMenu, {
                text: t("plugin.chat.action.openSettings"),
                icon: 'settings',
            });
            openSettingsButton.onclick = () => {
                closeMemoryMenu();
                if (this.host.openMemorySettings) {
                    void this.host.openMemorySettings?.();
                    return;
                }
                const appWithSettings = this.app as typeof this.app & {
                    setting?: {
                        open: () => void;
                        openTabById: (id: string) => void;
                    };
                };
                appWithSettings.setting?.open();
                appWithSettings.setting?.openTabById('personal-assistant');
            };
            const technicalButton = createChatMenuItem(memoryMenu, {
                text: t("plugin.chat.action.showMemoryStatus"),
                icon: 'activity',
            });
            technicalButton.onclick = () => {
                closeMemoryMenu();
                this.host.memoryStatus.showTechnicalStatus(this.notifications.target, 'status');
            };
        };
        const renderEmptyState = () => {
            removeElement(emptyStateEl);
            emptyStateEl = null;
            if (timelineEntries.length > 0 || isGenerating()) return;

            const setupIssue = getBlockingAISetupIssue();
            if (setupIssue) {
                emptyStateEl = this.responseDiv.createDiv({ cls: 'pa-chat-empty-state pa-chat-config-banner' });
                emptyStateEl.createDiv({ cls: 'pa-chat-empty-title', text: t("plugin.chat.empty.setupTitle") });

                if (this.host.completeAISetup) {
                    const form = emptyStateEl.createDiv({ cls: 'pa-chat-setup-form' });
                    const fallbackProvider = this.host.settings.aiProvider.trim().toLowerCase();
                    const fallbackBaseURL = this.host.settings.baseURL.trim();
                    const fallbackChatModel = this.host.settings.chatModelName.trim();
                    const fallbackEmbeddingModel = this.host.settings.embeddingModelName?.trim() ?? "";
                    const fallbackIssue = !fallbackProvider
                        ? "provider_missing" as const
                        : !["qwen", "openai"].includes(fallbackProvider)
                            ? "provider_unsupported" as const
                            : !fallbackBaseURL
                                ? "base_url_missing" as const
                                : !fallbackChatModel
                                    ? "chat_model_missing" as const
                                    : "token_missing" as const;
                    const readiness = this.host.getAIReadiness?.("chat") ?? {
                        scope: "chat" as const,
                        ready: false,
                        issue: fallbackIssue,
                        tokenState: "missing" as const,
                        hasToken: false,
                        aiProvider: fallbackProvider,
                        baseURL: fallbackBaseURL,
                        chatModelName: fallbackChatModel,
                        embeddingModelName: fallbackEmbeddingModel,
                    };
                    const needsOnlyToken = readiness.issue === "token_missing"
                        || readiness.issue === "token_unknown";

                    let selectedPreset = "";
                    let tokenState = readiness.tokenState;
                    let busy = false;

                    const setStatus = (message = "", error = false) => {
                        statusEl.setText(message);
                        if (error) statusEl.classList.add("is-error");
                        else statusEl.classList.remove("is-error");
                    };

                    const syncSetupControls = () => {
                        const hasTokenInput = tokenInput.value.trim().length > 0;
                        const providerReady = needsOnlyToken || selectedPreset.length > 0;
                        const tokenReady = tokenState === "present" || hasTokenInput;
                        startButton.disabled = busy || !providerReady || !tokenReady;
                        if (!needsOnlyToken && (!selectedPreset || tokenState === "present")) tokenRow.classList.add("pa-hidden");
                        else tokenRow.classList.remove("pa-hidden");
                    };

                    const setBusy = (value: boolean) => {
                        busy = value;
                        if (value) {
                            form.setAttribute("aria-busy", "true");
                            startButton.setAttribute("aria-busy", "true");
                        } else {
                            form.removeAttribute("aria-busy");
                            startButton.removeAttribute("aria-busy");
                        }
                        startButton.setText(value
                            ? t("plugin.chat.empty.setupSaving")
                            : t("plugin.chat.empty.setupStartButton"));
                        syncSetupControls();
                    };

                    if (needsOnlyToken) {
                        form.createDiv({ cls: 'pa-chat-empty-hint', text: t("plugin.chat.empty.setupAddToken") });
                    } else {
                        const providerHint = form.createDiv({
                            cls: 'pa-chat-empty-hint',
                            text: t("plugin.chat.empty.setupChooseProvider"),
                        });
                        const providerHintId = `pa-chat-setup-provider-label-${this.viewSessionId}`;
                        providerHint.setAttribute("id", providerHintId);
                        const providers = form.createDiv({
                            cls: 'pa-chat-setup-providers',
                            attr: { role: "group", "aria-labelledby": providerHintId },
                        });
                        const presets = [
                            { key: "qwen", label: t("plugin.chat.empty.presetQwen") },
                            { key: "qwen-intl", label: t("plugin.chat.empty.presetQwenIntl") },
                            { key: "openai", label: t("plugin.chat.empty.presetOpenAI") },
                        ];
                        const providerButtons: HTMLButtonElement[] = [];
                        for (const preset of presets) {
                            const btn = providers.createEl("button", {
                                text: preset.label,
                                cls: "pa-chat-empty-chip",
                                attr: { type: "button", "aria-pressed": "false" },
                            });
                            providerButtons.push(btn);
                            btn.onclick = () => {
                                selectedPreset = preset.key;
                                providerButtons.forEach(b => { b.classList.remove("mod-cta"); b.setAttribute("aria-pressed", "false"); });
                                btn.classList.add("mod-cta");
                                btn.setAttribute("aria-pressed", "true");
                                setStatus();
                                if (tokenState === "unknown") {
                                    tokenState = this.host.refreshAPITokenPresence?.() ?? "unknown";
                                }
                                syncSetupControls();
                            };
                        }
                    }

                    const tokenRow = form.createDiv({
                        cls: needsOnlyToken
                            ? 'pa-chat-setup-token-row'
                            : 'pa-chat-setup-token-row pa-hidden',
                    });
                    const tokenInput = tokenRow.createEl("input", {
                        type: "password",
                        cls: "pa-chat-setup-token-input",
                        attr: {
                            placeholder: t("plugin.chat.empty.setupTokenPlaceholder"),
                            "aria-label": t("plugin.chat.empty.setupTokenPlaceholder"),
                            autocomplete: "off",
                            autocapitalize: "none",
                            autocorrect: "off",
                            spellcheck: "false",
                        },
                    });

                    const actions = form.createDiv({ cls: 'pa-chat-empty-chips' });
                    const startButton = actions.createEl("button", {
                        text: t("plugin.chat.empty.setupStartButton"),
                        cls: "pa-chat-empty-chip mod-cta",
                        attr: { type: "button" },
                    });
                    const statusEl = form.createDiv({
                        cls: "pa-chat-setup-status",
                        attr: { role: "status", "aria-live": "polite" },
                    });
                    const submitSetup = async (focusComposerAfterSuccess: boolean) => {
                        const token = tokenInput.value.trim();
                        if (startButton.disabled) return;
                        setStatus();
                        setBusy(true);
                        try {
                            const result = await this.host.completeAISetup!({
                                ...(selectedPreset ? { presetKey: selectedPreset } : {}),
                                ...(token ? { token } : {}),
                            });
                            if (!isCurrentSession()) return;
                            if (!result.ok) {
                                if (result.code === "token_required") {
                                    tokenState = "missing";
                                    setStatus(t("plugin.chat.empty.setupTokenRequired"), true);
                                } else if (result.code === "invalid_configuration") {
                                    setStatus(t("plugin.chat.empty.setupInvalidConfiguration"), true);
                                } else if (result.code === "compensation_failed") {
                                    setStatus(t("plugin.chat.empty.setupCompensationFailed"), true);
                                } else {
                                    setStatus(t("plugin.chat.empty.setupSaveFailed"), true);
                                }
                                setBusy(false);
                                return;
                            }
                        } catch {
                            if (!isCurrentSession()) return;
                            setStatus(t("plugin.chat.empty.setupSaveFailed"), true);
                            setBusy(false);
                            return;
                        }
                        renderEmptyState();
                        if (focusComposerAfterSuccess) {
                            this.focusComposerTextArea(textArea);
                        }
                    };
                    startButton.onclick = (event) => {
                        // Keyboard and assistive-technology button activation
                        // dispatch a click with detail=0. Pointer/touch clicks
                        // carry a positive detail and must not summon a mobile
                        // keyboard after setup completes.
                        return submitSetup(event.detail === 0);
                    };
                    tokenInput.addEventListener("input", () => {
                        setStatus();
                        syncSetupControls();
                    });
                    tokenInput.addEventListener("keydown", (e) => {
                        if (e.key === "Enter" && !startButton.disabled) {
                            e.preventDefault();
                            void submitSetup(true);
                        }
                    });

                    syncSetupControls();

                    const advancedLink = form.createEl("a", {
                        text: t("plugin.chat.empty.setupAdvancedLink"),
                        cls: "pa-chat-setup-advanced-link",
                        attr: { href: "#" },
                    });
                    advancedLink.onclick = (e) => {
                        e.preventDefault();
                        openAIConfigurationSettings('chat');
                    };
                } else {
                    emptyStateEl.createDiv({ cls: 'pa-chat-empty-hint', text: setupIssue });
                    const actions = emptyStateEl.createDiv({ cls: 'pa-chat-empty-chips' });
                    const settingsButton = actions.createEl('button', {
                        text: t("plugin.chat.action.openSettingsTitle"),
                        cls: 'pa-chat-empty-chip mod-cta',
                        attr: { type: 'button' },
                    });
                    settingsButton.onclick = () => {
                        openAIConfigurationSettings('chat');
                    };
                }
                return;
            }

            if (this.pendingPageletHandoff !== null) return;

            const hasNote = isMarkdownNoteAvailable();
            emptyStateEl = this.responseDiv.createDiv({ cls: 'pa-chat-empty-state' });
            emptyStateEl.createDiv({ cls: 'pa-chat-empty-title', text: t("plugin.chat.empty.askTitle") });
            const chips = emptyStateEl.createDiv({ cls: 'pa-chat-empty-chips' });
            const chipSpecs = [
                { label: t("plugin.chat.empty.summarizeCurrentNote"), prompt: t("plugin.chat.prompt.summarizeCurrentNote") },
                { label: t("plugin.chat.empty.findRelatedNotes"), prompt: t("plugin.chat.prompt.findRelatedNotes") },
                { label: t("plugin.chat.empty.draftFromCurrentNote"), prompt: t("plugin.chat.prompt.draftFromCurrentNote") },
            ];
            chipSpecs.forEach((spec) => {
                const chip = chips.createEl('button', {
                    text: spec.label,
                    cls: 'pa-chat-empty-chip',
                    attr: { type: 'button' },
                });
                chip.disabled = !hasNote;
                chip.onclick = () => {
                    if (chip.disabled) {
                        showComposerHint(t("plugin.chat.hint.openNoteToUse"));
                        return;
                    }
                    fillComposer(spec.prompt);
                };
            });
            if (!hasNote) {
                emptyStateEl.createDiv({ cls: 'pa-chat-empty-hint', text: t("plugin.chat.hint.openNoteToUse") });
            }
        };
        renderEmptyStateForPagelet = renderEmptyState;
        const refreshEmptyStateForWorkspace = () => {
            if (!isCurrentSession() || !emptyStateEl) return;
            renderEmptyState();
        };
        const workspaceWithEvents = this.app.workspace as typeof this.app.workspace & {
            on?: (name: 'active-leaf-change' | 'file-open', callback: () => void) => EventRef;
        };
        if (typeof workspaceWithEvents.on === 'function') {
            this.registerEvent(workspaceWithEvents.on('active-leaf-change', refreshEmptyStateForWorkspace));
            this.registerEvent(workspaceWithEvents.on('file-open', refreshEmptyStateForWorkspace));
        }
        const createRenderBuffer = (): HTMLElement => {
            const buffer = getOptionalPlatformDocument()?.win.createDiv()
                ?? this.responseDiv.createDiv({ cls: 'message-render-buffer-detached-fallback' });
            this.knownChatRenderBuffers.add(buffer);
            return buffer;
        };
        const debugRenderedTurns = new WeakMap<RenderedMessage, UiTurn>();
        const debugCommittedMessages = new WeakSet<RenderedMessage>();
        const historyReasoningContents = new WeakMap<HistoryTurnEntry, Map<string, string>>();
        const historyReasoningStates = new WeakMap<HistoryTurnEntry, Map<string, string>>();
        const historyReasoningReadTokens = new WeakMap<HistoryTurnEntry, Map<string, number>>();
        const historyReasoningBlocks = new WeakMap<HistoryTurnEntry, Array<{
            nodeId: string;
            bodyEl: HTMLElement;
            loadButton: HTMLButtonElement;
        }>>();
        let historyDebugCleanupEpoch = 0;
        const recordDebugTextCommit = (rendered: RenderedMessage, buffer: HTMLElement, content: string) => {
            if (!this.host.settings.debug || !this.host.recordAgentDebugTextCommitted
                || debugCommittedMessages.has(rendered) || !content.trim()
                || !buffer.textContent?.trim() || !rendered.contentDiv.isConnected) return;
            const runId = debugRenderedTurns.get(rendered)?.canonicalLifecycle.runId;
            if (!runId || rendered.contentDiv.ownerDocument?.visibilityState === 'hidden') return;
            // A committed buffer in a hidden leaf is not an observed Chat response.
            if (typeof rendered.contentDiv.getClientRects === 'function'
                && rendered.contentDiv.getClientRects().length === 0) return;
            debugCommittedMessages.add(rendered);
            try { this.host.recordAgentDebugTextCommitted(runId); } catch { /* Debug cannot affect rendering. */ }
        };
        const stabilizeMermaidMessageLayout = (
            rendered: RenderedMessage,
            isLiveBuffer: () => boolean,
            { force = false, canDisplay }: { force?: boolean; canDisplay?: () => boolean } = {},
        ) => {
            let stopped = false;
            let observer: ResizeObserver | null = null;
            let observerFrameId: PlatformAnimationFrameHandle | null = null;
            let settleFrameId: PlatformAnimationFrameHandle | null = null;
            let timeoutId: PlatformTimeoutHandle | null = null;
            let settleFrameCount = 0;
            let stableFrameCount = 0;
            let hasSizeSample = false;
            let lastWidth = -1;
            let lastHeight = -1;
            let initialPositionDone = false;
            let activeFramesStopped = false;

            const stop = () => {
                stopped = true;
                observer?.disconnect();
                observer = null;
                if (observerFrameId !== null) {
                    cancelPlatformAnimationFrame(observerFrameId);
                    observerFrameId = null;
                }
                if (settleFrameId !== null) {
                    cancelPlatformAnimationFrame(settleFrameId);
                    settleFrameId = null;
                }
                if (timeoutId !== null) {
                    clearPlatformTimeout(timeoutId);
                    timeoutId = null;
                }
            };
            const isStillCurrent = () => !stopped
                && isLiveBuffer()
                && isCurrentSession()
                && rendered.messageDiv.parentElement === this.responseDiv
                && (canDisplay?.() ?? true);
            const stabilize = () => {
                if (!isStillCurrent()) {
                    stop();
                    return;
                }
                stabilizeChatViewport({ force: force && !initialPositionDone, behavior: 'auto' });
                initialPositionDone = true;
            };
            const stopActiveFrames = () => {
                activeFramesStopped = true;
                if (settleFrameId !== null) {
                    cancelPlatformAnimationFrame(settleFrameId);
                    settleFrameId = null;
                }
            };
            const scheduleObservedStabilize = () => {
                if (stopped || observerFrameId !== null) return;
                if (canDisplay && !canDisplay()) {
                    stop();
                    return;
                }
                observerFrameId = requestPlatformAnimationFrame(() => {
                    observerFrameId = null;
                    stabilize();
                });
            };
            const settleNextFrame = () => {
                settleFrameId = null;
                if (activeFramesStopped) return;
                if (!isStillCurrent()) {
                    stop();
                    return;
                }
                stabilize();
                settleFrameCount += 1;
                stableFrameCount += 1;
                if (typeof ResizeObserver !== 'undefined' && hasSizeSample && stableFrameCount >= 3) {
                    stopActiveFrames();
                    return;
                }
                if (settleFrameCount >= MERMAID_LAYOUT_STABILIZE_FRAME_COUNT) return;
                settleFrameId = requestPlatformAnimationFrame(settleNextFrame);
            };

            if (typeof ResizeObserver !== 'undefined') {
                observer = new ResizeObserver(entries => {
                    for (const entry of entries) {
                        const width = entry.contentRect.width;
                        const height = entry.contentRect.height;
                        if (hasSizeSample && Math.abs(width - lastWidth) < 0.5 && Math.abs(height - lastHeight) < 0.5) {
                            stableFrameCount += 1;
                        } else {
                            stableFrameCount = 0;
                        }
                        hasSizeSample = true;
                        lastWidth = width;
                        lastHeight = height;
                    }
                    scheduleObservedStabilize();
                });
                observer.observe(rendered.messageDiv);
                observer.observe(rendered.contentDiv);
            }

            settleFrameId = requestPlatformAnimationFrame(settleNextFrame);
            timeoutId = setPlatformTimeout(stop, MERMAID_LAYOUT_STABILIZE_TIMEOUT_MS);
            (timeoutId as unknown as { unref?: () => void }).unref?.();
            return stop;
        };
        const markdownRenderTokens = new WeakMap<RenderedMessage, number>();
        const markdownRenderCurrentness = new WeakMap<RenderedMessage, () => boolean>();
        const ensureMarkdownUpdateNotice = (rendered: RenderedMessage, bridge: NativeMarkdownBridge): HTMLElement => {
            if (rendered.markdownUpdateNotice?.isConnected) return rendered.markdownUpdateNotice;
            const notice = rendered.messageDiv.createDiv({
                cls: 'pa-chat-markdown-update',
                attr: { role: 'status' },
            });
            const text = notice.createSpan({ cls: 'pa-chat-markdown-update__text' });
            text.textContent = t('plugin.chat.markdownUpdate.available');
            const button = notice.createEl('button', {
                cls: 'pa-chat-markdown-update__show',
                attr: { type: 'button' },
            });
            button.textContent = t('plugin.chat.markdownUpdate.showLatest');
            button.onclick = () => bridge.showLatest();
            rendered.messageDiv.insertBefore(notice, rendered.actionDiv);
            rendered.markdownUpdateNotice = notice;
            return notice;
        };
        const getMarkdownBridge = (rendered: RenderedMessage): NativeMarkdownBridge => {
            if (rendered.markdownBridge && !rendered.markdownBridge.getState().disposed) return rendered.markdownBridge;
            let stopEffects: (() => void) | undefined;
            let resumeEffects: (() => void) | undefined;
            let effectsPaused = false;
            let canvasDisplayPaused = false;
            const canvasResumeListeners = new Set<() => void>();
            const bridge = new NativeMarkdownBridge(
                rendered.contentDiv,
                rendered.contentDiv.ownerDocument ?? getOptionalPlatformDocument(),
                {
                    createOwner: () => this.createMarkdownRenderOwner(),
                    unloadOwner: owner => {
                        if (!owner) return;
                        this.markdownRenderOwners.delete(owner);
                        owner.unload();
                    },
                    detachOwner: owner => {
                        if (owner) this.markdownRenderOwners.delete(owner);
                    },
                    createBuffer: () => {
                        const document = rendered.contentDiv.ownerDocument;
                        const buffer = document ? document.win.createDiv() : createRenderBuffer();
                        this.knownChatRenderBuffers.add(buffer);
                        return buffer;
                    },
                    prepare: (input: NativeMarkdownInput, phase: NativeMarkdownRenderPhase) => {
                        if (phase === 'error') {
                            return { input, markdown: '', mermaidSources: [], deferred: false, attachStaging: false, phase };
                        }
                        const displayMarkdown = prepareChatMarkdownForDisplay(input.content);
                        const mermaidTransform = input.deferMermaid || phase === 'fallback'
                            ? deferMermaidFences(displayMarkdown)
                            : { markdown: displayMarkdown, deferred: false, sources: getMermaidFenceSources(displayMarkdown) };
                        return {
                            input,
                            markdown: mermaidTransform.markdown,
                            mermaidSources: mermaidTransform.sources,
                            deferred: mermaidTransform.deferred,
                            attachStaging: !mermaidTransform.deferred
                                && mermaidTransform.sources.some(source => source.trim().length > 0)
                                && rendered.contentDiv.parentElement !== null,
                            phase,
                        };
                    },
                    render: (prepared: NativeMarkdownPrepared, buffer: HTMLElement, owner?: Component) =>
                        owner
                            ? renderMarkdownWithOwner(this.host, prepared.markdown, buffer, owner, prepared.input.sourcePath)
                            : Promise.reject(new Error('Native Markdown render owner is missing')),
                    renderError: (prepared: NativeMarkdownPrepared, buffer: HTMLElement, error: unknown) => {
                        buffer.setText(`Could not render message: ${String(error)}`);
                    },
                    shouldFallback: (input: NativeMarkdownInput) =>
                        !input.deferMermaid && containsMermaidFence(prepareChatMarkdownForDisplay(input.content)),
                    canPublish: (input: NativeMarkdownInput) => {
                        void input;
                        return markdownRenderTokens.get(rendered) === rendered.renderToken
                            && isCurrentSession()
                            && (markdownRenderCurrentness.get(rendered) ?? (() => true))();
                    },
                    onPublish: (prepared: NativeMarkdownPrepared, buffer: HTMLElement, owner?: Component) => {
                        stopEffects?.();
                        stopEffects = undefined;
                        resumeEffects = undefined;
                        if (prepared.phase === 'fallback') renderMermaidSourceWarning(buffer);
                        rendered.renderOwner = owner;
                        rendered.renderedContent = prepared.input.content;
                        rendered.renderedContentMode = prepared.deferred ? 'deferred-mermaid' : 'full';
                        this.updateClickableLink(buffer);
                        recordDebugTextCommit(rendered, buffer, prepared.input.content);
                        const canDisplay = () => {
                            const state = bridge.getState();
                            return !state.held && !state.displayPaused;
                        };
                        const isLiveBuffer = () => isCurrentSession()
                            && bridge.isLive(prepared.input)
                            && rendered.renderOwner === owner
                            && buffer.parentElement === rendered.contentDiv;
                        if (owner && this.host.canvasResources && this.host.canvasArtifacts
                            && prepared.phase !== 'error') {
                            const canvasBlocks = parseCanvasBlocks(prepared.input.content, prepared.markdown);
                            const mounts: Array<() => void> = [];
                            for (const match of matchCanvasCodeElements(buffer, canvasBlocks)) {
                                const previewProps = () => ({
                                    app: this.app,
                                    locale: getPluginUiLanguage(),
                                    block: match.block,
                                    capturedSourcePath: prepared.input.sourcePath,
                                    conversationId: rendered.canvasContext?.conversationId ?? null,
                                    turnIndex: rendered.canvasContext?.turnIndex ?? -1,
                                    messageId: rendered.canvasContext?.messageId,
                                    userMessageSourceHash: rendered.canvasContext?.userMessageSourceHash,
                                    messageContent: prepared.input.content,
                                    records: rendered.canvasContext?.records,
                                    recordsInvalid: rendered.canvasContext?.recordsInvalid,
                                    resourcePort: this.host.canvasResources,
                                    artifactService: this.host.canvasArtifacts,
                                    isCurrent: () => isLiveBuffer() && (rendered.canvasContext?.isCurrent() ?? true),
                                    isVisible: () => !bridge.getState().displayPaused,
                                    onDisplayResume: (listener: () => void) => {
                                        canvasResumeListeners.add(listener);
                                        return () => { canvasResumeListeners.delete(listener); };
                                    },
                                    onSettingsChanged: (listener: () => void | Promise<void>) => this.host.onSettingsChanged(listener),
                                });
                                const mount = mountCanvasPreview(match.pre, owner, previewProps());
                                if (mount) mounts.push(() => mount.update(previewProps()));
                            }
                            const refresh = () => {
                                if (isLiveBuffer()) for (const update of mounts) update();
                            };
                            rendered.refreshCanvasBindings = refresh;
                            owner.register(() => {
                                if (rendered.refreshCanvasBindings === refresh) rendered.refreshCanvasBindings = undefined;
                            });
                        }
                        if (owner && prepared.mermaidSources.length > 0
                            && prepared.phase === 'primary' && !prepared.input.deferMermaid) {
                            resumeEffects = () => {
                                if (stopEffects || !canDisplay()) return;
                                const stopLayout = prepared.input.observeMermaidLayout
                                    || prepared.input.forceScroll || isGenerating() || isFinalizing
                                    ? stabilizeMermaidMessageLayout(rendered, isLiveBuffer, { canDisplay })
                                    : undefined;
                                const stopEnhancement = scheduleMermaidEnhancement(
                                    buffer, this.host, prepared.mermaidSources,
                                    isLiveBuffer,
                                    undefined,
                                    () => {
                                        if (canDisplay()) stabilizeChatViewport({ force: false, behavior: 'auto' });
                                    },
                                );
                                stopEffects = () => { stopLayout?.(); stopEnhancement(); };
                            };
                            resumeEffects();
                        }
                        scrollToBottom({
                            force: prepared.input.forceScroll,
                            behavior: prepared.input.forceScroll ? 'smooth' : 'auto',
                            onSettled: prepared.input.onScrollSettled,
                            canScroll: canDisplay,
                        });
                    },
                    onStateChange: state => {
                        if (canvasDisplayPaused && !state.displayPaused && !state.disposed) {
                            for (const listener of canvasResumeListeners) listener();
                        }
                        canvasDisplayPaused = state.displayPaused;
                        if (state.disposed) canvasResumeListeners.clear();
                        this.readingPosition?.notifyLayout();
                        const paused = state.held || state.displayPaused || state.disposed;
                        if (paused) {
                            stopEffects?.();
                            stopEffects = undefined;
                            if (state.disposed) resumeEffects = undefined;
                        } else if (effectsPaused) {
                            resumeEffects?.();
                        }
                        effectsPaused = paused;
                        if (state.disposed) {
                            this.markdownBridges.delete(bridge);
                            rendered.markdownUpdateNotice?.remove();
                            rendered.markdownUpdateNotice = undefined;
                            return;
                        }
                        const shouldShow = state.updateAvailable && state.held && !state.displayPaused;
                        if (!shouldShow) {
                            rendered.markdownUpdateNotice?.setAttribute('hidden', '');
                            return;
                        }
                        const notice = ensureMarkdownUpdateNotice(rendered, bridge);
                        notice.removeAttribute('hidden');
                    },
                },
                LIVE_MARKDOWN_RENDER_COOLDOWN_MS,
            );
            rendered.markdownBridge = bridge;
            this.markdownBridges.add(bridge);
            if (!chatUiStore.getState().viewVisible) bridge.setDisplayPaused('view', true);
            const disclosureParent = rendered.contentDiv.parentElement as HTMLDetailsElement | null;
            if (disclosureParent?.open === false) bridge.setDisplayPaused('disclosure', true);
            return bridge;
        };
        const renderMarkdownInto = (
            rendered: RenderedMessage,
            content: string,
            isLive: () => boolean,
            options: MarkdownRenderOptions = {},
        ): Promise<boolean> => {
            rendered.copyContent = content;
            syncMessageCopyButton(rendered);
            const bridge = getMarkdownBridge(rendered);
            markdownRenderCurrentness.set(rendered, isLive);
            const deferMermaid = Boolean(options.deferMermaid && containsMermaidFence(content));
            const input: NativeMarkdownInput = {
                content,
                sourcePath: rendered.sourcePath,
                mode: deferMermaid ? 'deferred-mermaid' : 'full',
                deferMermaid,
                coalesce: Boolean(options.deferMermaid),
                observeMermaidLayout: options.observeMermaidLayout,
                forceScroll: options.forceScroll,
                onScrollSettled: options.onScrollSettled,
            };
            if (!bridge.isLive(input)) {
                rendered.renderToken += 1;
                markdownRenderTokens.set(rendered, rendered.renderToken);
            }
            return bridge.request(input);
        };

        const renderLiveMarkdownInto = (
            rendered: RenderedMessage,
            content: string,
            isLive: () => boolean,
            options: { forceScroll?: boolean } = {},
        ) => {
            void renderMarkdownInto(rendered, content, isLive, {
                deferMermaid: true,
                forceScroll: options.forceScroll,
            });
        };
        const cancelLiveMarkdownRender = (rendered?: RenderedMessage | null) => {
            if (!rendered) return;
            rendered.renderToken += 1;
            const bridge = rendered.markdownBridge;
            bridge?.cancel();
            if (bridge) this.markdownBridges.delete(bridge);
            rendered.markdownBridge = undefined;
            this.unloadMarkdownRenderOwner(rendered.renderOwner);
            rendered.renderOwner = undefined;
        };
        const settleLiveMarkdownRenderBeforeFinal = async (
            rendered: RenderedMessage,
            finalContent: string,
            isLive: () => boolean,
        ) => {
            const bridge = rendered.markdownBridge;
            if (!bridge) return true;
            const deferMermaid = containsMermaidFence(finalContent);
            const settled = await bridge.settleBeforeFinal({
                content: finalContent,
                sourcePath: rendered.sourcePath,
                mode: deferMermaid ? 'deferred-mermaid' : 'full',
                deferMermaid,
            });
            // A cancelled live render may be discarded while recovery still
            // owns this turn. Let the finalizer render again under its own
            // currentness guard instead of treating the old result as failure.
            return settled && isLive();
        };
        const cancelPendingLiveMarkdownRender = (rendered?: RenderedMessage) => {
            rendered?.markdownBridge?.cancelPending();
        };


        const ensureCompletedMessageActions = (
            rendered: RenderedMessage,
            options: {
                onDelete?: () => void | Promise<void>;
                onAddToEditor?: (content: string) => void | Promise<void>;
                onShareAsCard?: (content: string, sourcePath: string) => void | Promise<void>;
                disableDeleteWhileGenerating?: boolean;
            },
        ) => {
            if (options.onAddToEditor && !rendered.addMessageButton) {
                const addMessageButton = createMessageActionButton(rendered.actionDiv, {
                    icon: 'file-plus',
                    cls: 'add-to-editor-message-button',
                    label: t("plugin.chat.action.addToEditor"),
                });
                rendered.actionDiv.insertBefore(addMessageButton, rendered.actionMenuButton);
                addMessageButton.onclick = () => {
                    void options.onAddToEditor?.(rendered.copyContent);
                };
                rendered.addMessageButton = addMessageButton;
            }

            if (
                options.onShareAsCard
                && rendered.copyContent.trim().length > 0
                && !rendered.shareButton
            ) {
                const shareButton = createMessageActionButton(rendered.actionDiv, {
                    icon: 'share-2',
                    cls: 'share-card-message-button',
                    label: t("plugin.chat.action.shareCard"),
                });
                rendered.actionDiv.insertBefore(shareButton, rendered.actionMenuButton);
                shareButton.onclick = () => {
                    if (rendered.copyContent.trim().length === 0) return;
                    void options.onShareAsCard?.(rendered.copyContent, rendered.sourcePath);
                };
                rendered.shareButton = shareButton;
            }

            if (options.onDelete && !rendered.deleteButton) {
                const deleteButton = createChatMenuItem(rendered.actionMenu, {
                    text: t("plugin.chat.action.delete"),
                    icon: 'trash-2',
                    cls: 'pa-chat-menu-item-danger delete-message-button',
                });
                rendered.deleteButton = deleteButton;
                rendered.actionMenuButton.hidden = false;
            }

            if (options.onDelete && rendered.deleteButton) {
                const deleteButton = rendered.deleteButton;
                deleteButton.disabled = Boolean(options.disableDeleteWhileGenerating && isGenerating());
                deleteButton.onclick = () => {
                    if (deleteButton.disabled) return;
                    void options.onDelete?.();
                };
                if (options.disableDeleteWhileGenerating && !historyDeleteButtons.includes(deleteButton)) {
                    historyDeleteButtons.push(deleteButton);
                }
            }
        };

        const syncMessageCopyButton = (rendered: RenderedMessage) => {
            if (!rendered.copyButton) return;
            rendered.copyButton.disabled = rendered.copyContent.length === 0;
            const proxy = mobileActionProxies.get(rendered.copyButton);
            if (proxy) proxy.disabled = rendered.copyButton.disabled;
        };

        const positionMessageActionMenu = (actionDiv: HTMLElement, actionMenu: HTMLElement) => {
            actionMenu.classList.remove('pa-chat-message-menu-below');
            const container = actionDiv.closest('.llm-chat-container') ?? this.responseDiv;
            const actionRect = actionDiv.getBoundingClientRect();
            const containerRect = container.getBoundingClientRect();
            if (Platform.isMobile && actionMenu.classList.contains('pa-chat-mobile-message-menu')) {
                const message = actionDiv.parentElement!;
                const messageRect = message.getBoundingClientRect();
                const availableHeight = Math.max(0, containerRect.height - 16);
                actionMenu.style.setProperty('--pa-chat-menu-available-width', `${Math.max(0, containerRect.width - 16)}px`);
                actionMenu.style.setProperty('--pa-chat-mobile-menu-max-height', `${availableHeight}px`);
                const menuRect = actionMenu.getBoundingClientRect();
                const height = Math.min(menuRect.height, availableHeight);
                const preferredLeft = message.classList.contains('user')
                    ? messageRect.right - menuRect.width : messageRect.left;
                const left = Math.max(containerRect.left + 8, Math.min(preferredLeft, containerRect.right - menuRect.width - 8));
                let top = messageRect.bottom + 8;
                if (top + height > containerRect.bottom - 8) top = messageRect.top - height - 8;
                top = Math.max(containerRect.top + 8, Math.min(top, containerRect.bottom - height - 8));
                actionMenu.style.setProperty('--pa-chat-mobile-menu-left', `${left - messageRect.left}px`);
                actionMenu.style.setProperty('--pa-chat-mobile-menu-top', `${top - messageRect.top}px`);
                return;
            }
            const menuRect = actionMenu.getBoundingClientRect();
            const menuGap = 8;
            const roomAbove = actionRect.top - containerRect.top;
            const roomBelow = containerRect.bottom - actionRect.bottom;
            if (roomAbove < menuRect.height + menuGap && roomBelow > roomAbove) {
                actionMenu.classList.add('pa-chat-message-menu-below');
            }
        };

        const writingModalHost = (): WritingModalHost | undefined => {
            const versions = this.host.writingVersions;
            if (!versions) return undefined;
            const save = this.host.writingSave;
            const persistence = this.conversationPersistence;
            const conversationId = persistence.activeConversationId;
            // Snapshot only finite owner bindings when opening the Writing UI. The save
            // confirmation can outlive this View without retaining messages or the View.
            const bindings = new Map<string, string>();
            for (const entry of timelineEntries) {
                if (entry.kind !== 'history') continue;
                for (const state of entry.assistant.actionStates ?? entry.assistant.canonicalTurn?.actionStates ?? []) {
                    if (state.owner === 'writing') bindings.set(state.operationId, state.origin.runId);
                }
            }
            return {
                versions, save: this.host.writingSave,
                onSaveStart: versionId => {
                    const runId = bindings.get(versionId);
                    if (!save || !conversationId || !runId) return;
                    save.registerContextPersistence(versionId, async () => {
                        const latest = await save.listReceipts(versionId);
                        const updated = await persistence.updateActionStatesForOperation(conversationId, runId, 'writing', versionId,
                            states => states.map(state => refreshWritingSaveStates(state, latest) ?? state));
                        return !updated || (latest.length > 0 && latest.every(receipt => receipt.state === 'completed'));
                    }, conversationId);
                },
                readStyleReferences: this.host.readWritingStyleReferences?.bind(this.host),
                onReferencesChanged: (listener) => this.host.onWritingReferencesChanged?.(listener) ?? this.host.onSettingsChanged(listener),
                rememberStyle: this.host.rememberWritingStyle
                    ? (versionId, scene) => this.host.rememberWritingStyle!(versionId, scene) : undefined,
                onSelect: (version) => {
                    if (!isCurrentSession() || version.conversationId !== this.conversationPersistence.activeConversationId) return;
                    selectedWritingVersion = version;
                    selectedWritingParentExplicit = true;
                    unresolvedWritingParentId = undefined;
                    composerDraft.setWritingIntent();
                    renderImageDraft();
                    syncComposerControls();
                    showComposerHint(t('plugin.chat.writing.continueHint'));
                },
            };
        };
        const renderWritingActions = (rendered: RenderedMessage, message: ChatMessage) => {
            rendered.writingButton?.remove(); rendered.writingButton = undefined;
            rendered.writingRecoveryNotice?.remove(); rendered.writingRecoveryNotice = undefined;
            const recoveryHint = t(message.writingRecovery?.reason === 'source_changed'
                ? 'plugin.chat.writing.sourceChangedHint' : 'plugin.chat.writing.recoveryHint');
            if (message.writingRecovery && !message.writingVersionId && message.content !== recoveryHint) {
                rendered.writingRecoveryNotice = rendered.messageDiv.createEl('p', {
                    cls: 'pa-chat-writing-recovery-notice', text: recoveryHint,
                    attr: { role: 'status' },
                });
            }
            const host = writingModalHost();
            if (!host || (!message.writingVersionId && !message.writingRecovery)) return;
            const button = createMessageActionButton(rendered.actionDiv, {
                cls: 'pa-chat-writing-action', icon: 'file-pen-line',
                label: t(message.writingVersionId ? 'plugin.chat.writing.title' : 'plugin.chat.writing.recovery'),
            });
            rendered.writingButton = button;
            button.onclick = () => {
                if (message.writingVersionId) { new WritingVersionModal(this.app, host, message.writingVersionId).open(); return; }
                const recovery = message.writingRecovery;
                if (!recovery) return;
                const generationInput = recovery.generationInput;
                const recoveryScope = this.conversationPersistence.currentSourceSelection.scope;
                const generationSourceCurrent = writingRecoverySources.get(message);
                const recordedLineage = generationInput?.schemaVersion === 2
                    ? generationInputSnapshotInputLineage(generationInput) : undefined;
                const requiresSourceConfirmation = !generationInput
                    || Boolean(recovery.parentVersionId)
                    || recordedLineage?.completeness === 'unknown'
                    || recordedLineage?.dependencies.some(dependency => dependency.kind === 'writing-version') === true
                    || generationInputRequiresConfirmationDespiteLiveReceipt(generationInput)
                    || (!generationSourceCurrent
                        && generationInputNeedsRecoveryConfirmation(generationInput));
                new WritingRecoveryModal(this.app, recovery, async (text, origin, confirmedIncompleteSources) => {
                    if (!isCurrentSession()) throw new Error('Writing view closed');
                    if (requiresSourceConfirmation && confirmedIncompleteSources !== true) {
                        throw new Error('Writing recovery requires source confirmation');
                    }
                    const entry = timelineEntries.find((entry) => entry.kind === 'history' && entry.assistant === message);
                    if (!entry || entry.kind !== 'history') throw new Error('Writing turn unavailable');
                    const images = mergeWritingImages(message.images ?? entry.user.images ?? []);
                    let version: WritingVersion | undefined;
                    const persisted = await this.conversationPersistence.reviseFinalizedTurn(entry, async (context, isCurrent) => {
                        // A failed generating receipt is never downgraded to an
                        // incomplete record. Reload confirmation only covers
                        // missing history; recorded sources still need checks.
                        const needsRecordedVerification = generationInput?.schemaVersion === 2
                            || Boolean(recovery.parentVersionId) || !generationSourceCurrent;
                        const prepared = needsRecordedVerification
                            ? await this.host.prepareWritingRecoverySources?.(recovery, images, context.conversationId,
                                readChatHistoryTurnMetadata(message, entry.memoryMetadata), recoveryScope)
                            : undefined;
                        const sourceCurrent = prepared
                            ? () => (!generationSourceCurrent || generationSourceCurrent()) && prepared.isCurrent()
                            : needsRecordedVerification ? undefined : generationSourceCurrent;
                        if (!sourceCurrent) throw new Error('Writing recovery verification unavailable');
                        if (generationInput?.schemaVersion === 2 && prepared?.lineageComplete !== true
                            && confirmedIncompleteSources !== true) {
                            throw new Error('Writing recovery requires source confirmation');
                        }
                        const hasCompleteGenerationIdentity = Boolean(generationInput)
                            && (generationInput?.schemaVersion === 2
                                ? prepared?.lineageComplete === true
                                    && !generationInputRequiresConfirmationDespiteLiveReceipt(generationInput)
                                : !requiresSourceConfirmation);
                        version = await host.versions.create({ ...context, requestId: newWritingActionId(),
                            messageId: recovery.messageId ?? recovery.requestId, text, origin,
                            parentVersionId: recovery.parentVersionId,
                            scene: recovery.scene,
                            backgroundSourceRefs: recovery.backgroundSourceRefs,
                            ...(recovery.generationInput
                                ? { generationInput: cloneGenerationInputSnapshot(recovery.generationInput) } : {}),
                            ...(hasCompleteGenerationIdentity
                                ? { referenceScope: 'request' as const }
                                : { referenceScopeUnverified: true }),
                            images,
                        }, () => isCurrentSession() && isCurrent()
                            && this.conversationPersistence.currentSourceSelection.scope === recoveryScope
                            && sourceCurrent());
                        message.writingVersionId = version.id;
                    });
                    if (!persisted || !version) { delete message.writingVersionId; throw new Error('Writing persistence unavailable'); }
                    if (isCurrentSession() && version.conversationId === this.conversationPersistence.activeConversationId) {
                        selectedWritingVersion = version;
                        selectedWritingParentExplicit = false;
                    }
                    renderWritingActions(rendered, message);
                    return version;
                }, host, requiresSourceConfirmation).open();
            };
        };
        const mobilePressTargets = new WeakMap<HTMLElement, {
            roleEl: HTMLElement; isCurrent: () => boolean; open: () => void;
        }>();
        let activeMobileMessageMenu: { rendered: RenderedMessage; close: () => void } | null = null;
        const closeMobileMessageMenu = (focusTrigger = false) => {
            const active = activeMobileMessageMenu;
            if (!active) return;
            active.close();
            if (focusTrigger) active.rendered.actionMenuButton.focus({ preventScroll: true });
        };
        const mobileLongPress = Platform.isMobile
            ? registerMessageLongPress(this.responseDiv, message => mobilePressTargets.get(message)) : null;
        if (mobileLongPress) transientMenuClosers.add(() => mobileLongPress.cancel());
        if (Platform.isMobile) {
            const doc = containerEl.ownerDocument ?? getOptionalPlatformDocument();
            const onOutsidePointer = (event: Event) => {
                const active = activeMobileMessageMenu;
                if (!active || active.rendered.actionMenu.contains(event.target as Node)
                    || active.rendered.actionMenuButton.contains(event.target as Node)) return;
                closeMobileMessageMenu();
            };
            const onScroll = () => closeMobileMessageMenu();
            const onKeydown = (event: KeyboardEvent) => {
                if (event.key !== 'Escape' || !activeMobileMessageMenu) return;
                event.preventDefault();
                closeMobileMessageMenu(true);
            };
            for (const event of ['pointerdown', 'click']) doc?.addEventListener(event, onOutsidePointer, true);
            this.responseDiv.addEventListener('scroll', onScroll);
            this.responseDiv.addEventListener('keydown', onKeydown);
            this.registerViewTeardown(() => {
                mobileLongPress?.dispose();
                closeMobileMessageMenu();
                for (const event of ['pointerdown', 'click']) doc?.removeEventListener(event, onOutsidePointer, true);
                this.responseDiv.removeEventListener('scroll', onScroll);
                this.responseDiv.removeEventListener('keydown', onKeydown);
            });
        }
        const rebuildMobileMessageMenu = (rendered: RenderedMessage, close: () => void) => {
            rendered.actionMenu.empty();
            const appendAction = (source: HTMLButtonElement | undefined, icon: string, danger = false) => {
                if (!source || source.hidden) return;
                const label = source.getAttribute('aria-label') ?? source.getAttribute('title')!;
                if (danger) createChatMenuDivider(rendered.actionMenu);
                const item = createChatMenuItem(rendered.actionMenu, {
                    text: label, icon, cls: danger ? 'pa-chat-menu-item-danger' : '',
                });
                item.disabled = source.disabled;
                mobileActionProxies.set(source, item);
                item.onclick = () => {
                    if (source.disabled) return;
                    close();
                    source.click();
                };
            };
            appendAction(rendered.copyButton, 'copy');
            appendAction(rendered.addMessageButton, 'file-plus');
            appendAction(rendered.shareButton, 'share-2');
            appendAction(rendered.writingButton, 'file-pen-line');
            appendAction(rendered.retryMessageButton, 'rotate-cw');
            appendAction(rendered.deleteButton, 'trash-2', true);
        };
        const renderSavedPageletAttachment = (messageDiv: HTMLElement, attachment: PageletChatAttachment) => {
            const details = messageDiv.createEl('details', { cls: 'pa-chat-pagelet-attachment pa-chat-pagelet-saved' });
            details.createEl('summary', {
                text: t('plugin.chat.pageletAttachment.historyTitle', {
                    title: extractPageletInsightTitle(attachment.handoff.body),
                }),
            });
            details.createDiv({
                cls: 'pa-chat-pagelet-attachment__verified-at',
                text: t('plugin.chat.pageletAttachment.preparedAt', {
                    time: new Date(attachment.handoff.preparedAt).toLocaleString(
                        getPluginUiLanguage() === 'zh' ? 'zh-CN' : 'en-US',
                    ),
                }),
            });
            renderPageletReadingDetails(details, attachment.handoff);
        };
        const createMessageElement = (
            message: ChatMessage,
            options: {
                animate?: boolean;
                forceScroll?: boolean;
                isLive?: () => boolean;
                onDelete?: () => void | Promise<void>;
                onAddToEditor?: (content: string) => void | Promise<void>;
                onShareAsCard?: (content: string, sourcePath: string) => void | Promise<void>;
                disableDeleteWhileGenerating?: boolean;
                memoryMetadata?: ChatTurnMemoryMetadata;
                showAssistantLoader?: boolean;
                skipInitialRender?: boolean;
                sourcePath?: string;
                canvasContext?: RenderedMessage['canvasContext'];
                insertBefore?: HTMLElement;
            } = {},
        ): RenderedMessage => {
            const messageDiv = this.responseDiv.createDiv({ cls: `llm-message pa-chat-message pa-chat-message-actions-reserved ${message.role}` });
            const readingId = message.hostProvenance?.messageId ?? message.canonicalTurn?.messages
                ?.find(candidate => candidate.role === 'assistant')?.id;
            if (options.insertBefore) this.responseDiv.insertBefore(messageDiv, options.insertBefore);
            if (options.animate) {
                messageDiv.classList.add('llm-message-enter');
                messageDiv.classList.add('pa-chat-message-enter');
            }
            if (options.showAssistantLoader) {
                messageDiv.setAttribute('aria-busy', 'true');
            }
            const { roleEl, loaderEl } = createRoleLabel(messageDiv, message.role === 'user' ? t("plugin.chat.role.you") : t("plugin.chat.role.assistant"), {
                identicon: message.role,
                activeIdenticon: options.showAssistantLoader,
            });
            const contentDiv = messageDiv.createDiv({ cls: 'message-content' }) as HTMLElement;
            if (readingId) contentDiv.setAttribute('data-pa-reading-id', `message:${readingId}`);
            if (message.role === 'user' && message.pageletAttachment) {
                renderSavedPageletAttachment(messageDiv, message.pageletAttachment);
            }
            if (message.images?.length && this.host.imageAssetService) {
                this.messageElementCleanups.set(messageDiv, renderImageAttachments(
                    messageDiv, message.images, this.host.imageAssetService, this.app,
                ));
            }
            const actionDiv = messageDiv.createDiv({
                cls: 'message-actions message-action-toolbar',
                attr: {
                    role: 'group',
                    'aria-label': t("plugin.chat.message.actions"),
                },
            });
            const copyButton = createMessageActionButton(actionDiv, {
                cls: 'copy-message-button',
                icon: 'copy',
                label: t("plugin.chat.action.copyMessage"),
            });
            const menuButton = createMessageActionButton(actionDiv, {
                cls: 'message-more-button',
                icon: 'ellipsis',
                label: t("plugin.chat.action.moreMessageActions"),
            });
            menuButton.setAttribute('aria-expanded', 'false');
            menuButton.hidden = true;
            const actionMenu = actionDiv.createDiv({ cls: 'pa-chat-menu pa-chat-message-menu' });
            if (Platform.isMobile) {
                actionDiv.classList.add('pa-chat-mobile-message-actions');
                actionMenu.classList.add('pa-chat-mobile-message-menu');
            }
            const sourcePath = options.sourcePath ?? this.getMarkdownRenderSourcePath();
            const rendered: RenderedMessage = {
                messageDiv,
                roleEl,
                loaderEl,
                contentDiv,
                actionDiv,
                actionMenu,
                actionMenuButton: menuButton,
                copyButton,
                renderToken: 0,
                copyContent: message.content,
                sourcePath,
                ...(options.canvasContext ? { canvasContext: options.canvasContext } : {}),
                memoryMetadata: options.memoryMetadata ?? message.memoryMetadata,
                canonicalTurn: message.canonicalTurn,
            };
            syncMessageCopyButton(rendered);
            rendered.actionMenu.hidden = true;
            const actionMenuAutoClose = createIdleMenuAutoClose(rendered.actionMenu, menuButton, () => {
                rendered.actionMenu.hidden = true;
                menuButton.setAttribute('aria-expanded', 'false');
                rendered.actionDiv.classList.remove('pa-chat-message-menu-open');
                if (activeMobileMessageMenu?.rendered === rendered) activeMobileMessageMenu = null;
            });
            const previousMessageCleanup = this.messageElementCleanups.get(messageDiv);
            this.messageElementCleanups.set(messageDiv, () => {
                previousMessageCleanup?.();
                actionMenuAutoClose.dispose();
                cancelLiveMarkdownRender(rendered);
            });
            const openMessageActionMenu = (focusFirst = false) => {
                if (Platform.isMobile) {
                    closeMobileMessageMenu();
                    rebuildMobileMessageMenu(rendered, actionMenuAutoClose.close);
                    activeMobileMessageMenu = { rendered, close: actionMenuAutoClose.close };
                }
                rendered.actionMenu.hidden = false;
                rendered.actionDiv.classList.add('pa-chat-message-menu-open');
                updateChatMenuAvailableWidth(rendered.actionMenu);
                positionMessageActionMenu(actionDiv, rendered.actionMenu);
                menuButton.setAttribute('aria-expanded', 'true');
                actionMenuAutoClose.schedule();
                if (focusFirst && Platform.isMobile) {
                    const first = Array.from(rendered.actionMenu.children).find(child =>
                        child.classList.contains('pa-chat-menu-item') && !(child as HTMLButtonElement).disabled);
                    (first as HTMLElement | undefined)?.focus({ preventScroll: true });
                }
            };
            menuButton.onclick = event => {
                if (rendered.actionMenu.hidden) openMessageActionMenu(event.detail === 0);
                else actionMenuAutoClose.close();
            };
            copyButton.onclick = () => {
                if (copyButton.disabled) return;
                const conversationEpoch = recoveryEpoch;
                const conversationId = this.conversationPersistence.activeConversationId;
                navigator.clipboard.writeText(rendered.copyContent).then(() => {
                    if (isCurrentSession() && recoveryEpoch === conversationEpoch) {
                        if (this.conversationPersistence.activeConversationId !== conversationId) return;
                        notify(t("plugin.chat.notice.copied"), 3000);
                    }
                }).catch(err => {
                    console.error('Could not copy text: ', err);
                });
            };

            ensureCompletedMessageActions(rendered, options);
            renderWritingActions(rendered, message);
            if (Platform.isMobile) {
                menuButton.hidden = false;
                mobilePressTargets.set(messageDiv, {
                    roleEl,
                    isCurrent: () => isCurrentSession() && messageDiv.parentElement === this.responseDiv && !actionDiv.hidden,
                    open: () => { if (rendered.actionMenu.hidden) openMessageActionMenu(); },
                });
            }

            if (!options.skipInitialRender) {
                void renderMarkdownInto(rendered, message.content, options.isLive ?? (() => true), {
                    forceScroll: options.forceScroll,
                });
            }
            return rendered;
        };

        const discardPendingOperations = () => {
            for (const session of [...this.operationsReviewSessions.values()]) session.discard();
            this.operationsReviewSessions.clear();
            this.chatService.cancelPendingOperations?.();
        };
        interface OperationsRequestReviewState {
            session: OperationsReviewSession | null;
            runId: string | null;
            discarded: boolean;
            discard: (() => void) | null;
        }

        const requestStateText = (status: string): string => {
            if (status === 'executing' || status === 'pending') return t('plugin.chat.operations.intent.executing');
            if (status === 'completed') return t('plugin.chat.operations.intent.completed');
            if (status === 'partial') return t('plugin.chat.operations.intent.partial');
            if (status === 'failed') return t('plugin.chat.operations.intent.failed');
            if (status === 'undone') return t('plugin.chat.operations.request.undoneAll');
            if (status === 'preview') return t('plugin.chat.operations.request.preview');
            if (status === 'cancelled') return t('plugin.chat.operations.intent.cancelled');
            if (status === 'expired') return t('plugin.chat.operations.intent.expired');
            if (status === 'unavailable') return t('plugin.chat.operations.review.unavailable');
            return t('plugin.chat.operations.request.confirming');
        };

        const requestStatusText = (snapshot: ReturnType<OperationsReviewSession['getSnapshot']>): string => {
            if (snapshot.terminalCause === 'stopped' && snapshot.status !== 'undone') {
                return `${t('plugin.chat.operations.request.stopped')} ${requestStateText(snapshot.status)}`;
            }
            if (snapshot.status === 'unknown') return t('plugin.chat.operations.request.confirming');
            if (snapshot.status === 'undone') return t('plugin.chat.operations.request.undoneAll');
            return requestStateText(snapshot.status);
        };

        const requestUndoFailureText = (
            snapshot: ReturnType<OperationsReviewSession['getSnapshot']>,
        ): string => {
            const blocking = [...snapshot.undoResults].reverse().find(result => result.status !== 'undone');
            if (!blocking) {
                if (snapshot.status === 'unknown') return t('plugin.chat.operations.request.confirming');
                if (snapshot.terminalCause === undefined && snapshot.status !== 'undone') {
                    return t('plugin.chat.operations.request.confirming');
                }
                return '';
            }
            const category = blocking.failureCategory;
            const base = category === 'stale_target'
                ? t('plugin.chat.operations.request.conflict')
                : category === 'expired'
                    ? t('plugin.chat.operations.request.recoveryExpired')
                    : category === 'unknown'
                        ? t('plugin.chat.operations.request.confirming')
                        : t('plugin.chat.operations.intent.undoFailed');
            return base;
        };

        const createOperationsRequestCard = (
            rendered: RenderedMessage,
            runId: string,
            state: OperationsRequestReviewState,
        ): OperationsReviewSession | null => {
            if (!isCurrentSession() || rendered.messageDiv.parentElement !== this.responseDiv) return null;
            const session = new OperationsReviewSession({
                scope: 'request',
                runId,
                controller: {
                    undoRequest: async input => await this.chatService.undoOperationsRequest(input),
                    ...(this.chatService.subscribeOperations ? {
                        subscribe: (listener) => this.chatService.subscribeOperations?.(listener),
                    } : {}),
                },
                sessionIdentity: sessionId,
                isSourceCurrent: () => isCurrentSession(),
                isHostBusy: () => isGenerating(),
                onInvalidate: (reviewId) => this.host.invalidateOperationsReviewSession?.(reviewId),
            });
            this.operationsReviewSessions.set(`request:${runId}`, session);
            this.host.registerOperationsReviewSession?.(session);

            const card = rendered.messageDiv.createDiv({
                cls: 'pa-operations-intent-card pa-operations-request-card',
                attr: {
                    role: 'region',
                    'aria-label': t('plugin.chat.operations.request.title'),
                },
            });
            rendered.messageDiv.insertBefore(card, rendered.actionDiv);
            this.messageElementCleanups.set(card, () => cleanupCard());
            const header = card.createDiv({ cls: 'pa-operations-intent-card__header' });
            header.createDiv({
                cls: 'pa-operations-intent-card__title',
                text: t('plugin.chat.operations.request.title'),
            });
            const status = header.createDiv({
                cls: 'pa-operations-intent-card__status',
                attr: { role: 'status', 'aria-live': 'polite' },
            });
            const summary = card.createDiv({ cls: 'pa-operations-request-card__summary' });
            const historyLabel = card.createDiv({
                cls: 'pa-operations-request-card__history-label',
                text: t('plugin.chat.operations.request.history'),
            });
            historyLabel.hidden = true;
            const details = card.createDiv({ cls: 'pa-operations-request-card__details' });
            details.hidden = true;
            const actualChanges = details.createDiv({ cls: 'pa-operations-request-card__actual' });
            const factRows = details.createDiv({ cls: 'pa-operations-intent-card__list' });
            const previewPartition = details.createDiv({ cls: 'pa-operations-request-card__preview' });
            const previewHeader = previewPartition.createDiv({
                cls: 'pa-operations-request-card__preview-header',
                text: t('plugin.chat.operations.request.preview'),
            });
            previewHeader.hidden = true;
            const previewBody = previewPartition.createDiv();
            // React owns previewBody through mount/unmount only; attachment
            // facts live in their own host so a refresh never drops the
            // committed preview body.
            const previewFacts = previewPartition.createDiv({ cls: 'pa-operations-intent-card__list' });
            let actualDiff: OperationsDiffMountHandle | undefined;
            let previewDiff: OperationsDiffMountHandle | undefined;
            let displayedActualModel: ReturnType<OperationsReviewSession['getSnapshot']>['model'] = null;
            let displayedPreviewModel: ReturnType<OperationsReviewSession['getSnapshot']>['model'] = null;
            const actions = card.createDiv({ cls: 'pa-operations-intent-card__actions' });
            const viewAllButton = actions.createEl('button', {
                cls: 'pa-operations-review-secondary-button',
                text: t('plugin.chat.operations.request.viewAll'),
                attr: { type: 'button', 'aria-expanded': 'false' },
            });
            const openReviewButton = actions.createEl('button', {
                cls: 'pa-operations-review-secondary-button',
                text: t('plugin.chat.operations.review.open'),
                attr: { type: 'button' },
            });
            const undoButton = actions.createEl('button', {
                cls: 'pa-operations-request-card__undo',
                text: t('plugin.chat.operations.request.undo'),
                attr: { type: 'button' },
            });
            const undoReason = card.createDiv({
                cls: 'pa-operations-review-error',
                attr: { role: 'alert' },
            });
            undoReason.hidden = true;
            let undoReasonText = '';

            const summarize = (snapshot: ReturnType<OperationsReviewSession['getSnapshot']>): string => {
                const model = snapshot.model;
                if (!model) return requestStatusText(snapshot);
                const savedGroups = model.groups.filter(group => !group.resourceKind && !group.targetPath);
                const hasResourceEffects = model.groups.some(group => !!group.resourceKind || !!group.targetPath);
                // A reliable note count exists only without resource/move
                // mixing; otherwise the real paths below carry the scope.
                if (!hasResourceEffects) {
                    const savedPaths = new Set(savedGroups
                        .filter(group => group.changeCount > 0)
                        .map(group => group.normalizedPath));
                    if (savedPaths.size > 0) return t('plugin.chat.operations.request.summary', { count: savedPaths.size });
                }
                return hasResourceEffects || savedGroups.some(group => group.changeCount > 0)
                    ? t('plugin.chat.operations.request.filesChanged')
                    : requestStatusText(snapshot);
            };

            type RequestAttachmentFact = NonNullable<
                NonNullable<ReturnType<OperationsReviewSession['getSnapshot']>['model']>['attachments']>[number];

            const targetSummary = (snapshot: ReturnType<OperationsReviewSession['getSnapshot']>): string => {
                const model = snapshot.model;
                if (!model) return '';
                const names: string[] = [];
                for (const group of model.groups) {
                    const name = group.path.split('/').pop() || group.path;
                    if (!names.includes(name)) names.push(name);
                }
                for (const attachment of model.attachments ?? []) {
                    const name = attachment.path.split('/').pop() || attachment.path;
                    if (!names.includes(name)) names.push(name);
                }
                return names.slice(0, 3).join(', ') + (names.length > 3 ? ` +${names.length - 3}` : '');
            };

            const attachmentText = (attachment: RequestAttachmentFact, planned: boolean): string => {
                if (planned) return t('plugin.chat.operations.request.preview');
                if (attachment.blocked) return t('plugin.chat.operations.intent.attachmentDeleteBlocked');
                if (attachment.outcome === 'unknown') return t('plugin.chat.operations.intent.unknown');
                return attachment.action === 'delete'
                    ? t('plugin.chat.operations.intent.attachmentDelete')
                    : t('plugin.chat.operations.intent.attachmentKeep');
            };

            const renderAttachmentRow = (
                container: HTMLElement,
                attachment: RequestAttachmentFact,
                planned: boolean,
            ): void => {
                const rowEl = container.createDiv({ cls: 'pa-operations-intent-card__operation' });
                rowEl.createEl('code', { cls: 'pa-operations-intent-card__path', text: attachment.path });
                rowEl.createSpan({
                    cls: 'pa-operations-intent-card__operation-status',
                    text: attachmentText(attachment, planned),
                });
                void planned;
            };

            const clearChildren = (element: HTMLElement): void => {
                while (element.firstChild) element.removeChild(element.firstChild);
            };

            let cleanupCard: () => void = () => undefined;
            let expanded = false;
            let historyMode = false;
            const collapseCard = (): void => {
                expanded = false;
                historyMode = false;
                details.hidden = true;
                viewAllButton.setAttribute('aria-expanded', 'false');
                actualDiff?.unmount();
                actualDiff = undefined;
                previewDiff?.unmount();
                previewDiff = undefined;
                displayedActualModel = null;
                displayedPreviewModel = null;
            };
            const renderSnapshot = () => {
                if (state.discarded) return;
                const snapshot = session.getSnapshot();
                if (snapshot.status === 'unavailable') {
                    cleanupCard();
                    return;
                }
                if (snapshot.status === 'undone' && expanded && !historyMode) {
                    // All-recovered resets expansion; history stays behind its
                    // explicit labeled entry.
                    collapseCard();
                }
                status.setText(requestStatusText(snapshot));
                summary.setText([summarize(snapshot), targetSummary(snapshot)]
                    .filter(Boolean).join(' · '));
                if (historyMode && !snapshot.historicalModel) {
                    // The snapshot no longer projects history; return the card
                    // to current changes instead of a residual history label.
                    historyMode = false;
                }
                const hasUndoHistory = snapshot.historicalModel !== null
                    && snapshot.undoResults.some(result => result.status === 'undone');
                const model = historyMode && snapshot.historicalModel ? snapshot.historicalModel : snapshot.model;
                const changedCount = snapshot.model?.groups.length ?? 0;
                const showHistory = snapshot.status === 'undone' || hasUndoHistory;
                historyLabel.hidden = !(showHistory && historyMode);
                if (showHistory && !historyMode) {
                    viewAllButton.setText(t('plugin.chat.operations.request.viewHistory'));
                } else if (historyMode) {
                    viewAllButton.setText(t('plugin.chat.operations.request.hideHistory'));
                } else {
                    viewAllButton.setText(expanded
                        ? t('plugin.chat.operations.request.hideAll')
                        : t('plugin.chat.operations.request.viewAll'));
                }
                const hasReviewableFacts = changedCount > 0
                    || (snapshot.model?.blockers?.length ?? 0) > 0
                    || (snapshot.model?.attachments?.length ?? 0) > 0
                    || (snapshot.model?.previewAttachments?.length ?? 0) > 0
                    || (snapshot.model?.previewGroups?.length ?? 0) > 0;
                viewAllButton.hidden = !hasReviewableFacts
                    && !(showHistory && snapshot.historicalModel);
                if (expanded && displayedActualModel !== model) {
                    const actualModel = model
                        && (model.groups.length > 0 || (model.blockers?.length ?? 0) > 0)
                        ? model
                        : null;
                    if (actualModel) {
                        if (actualDiff) actualDiff.update({ model: actualModel, mode: 'request' });
                        else actualDiff = mountOperationsDiff(actualChanges, { model: actualModel, mode: 'request' });
                    } else {
                        actualDiff?.unmount();
                        actualDiff = undefined;
                    }
                    displayedActualModel = model;
                }
                if (expanded && displayedPreviewModel !== snapshot.model) {
                    const previewModel = snapshot.model
                        && ((snapshot.model.previewGroups?.length ?? 0) > 0
                            || (snapshot.model.previewAttachments?.length ?? 0) > 0)
                        ? snapshot.model
                        : null;
                    if (previewModel) {
                        const mountModel = {
                            ...previewModel,
                            groups: previewModel.previewGroups ?? [],
                        };
                        if (previewDiff) previewDiff.update({ model: mountModel, mode: 'request' });
                        else previewDiff = mountOperationsDiff(previewBody, { model: mountModel, mode: 'request' });
                    } else {
                        previewDiff?.unmount();
                        previewDiff = undefined;
                    }
                    displayedPreviewModel = snapshot.model;
                    previewHeader.hidden = !previewModel;
                }
                if (expanded) {
                    // Facts describe the current snapshot only; stale rows are
                    // replaced, never accumulated beside newer outcomes.
                    clearChildren(factRows);
                    for (const row of projectOperationsReviewResultRows(snapshot)) {
                        // A plain successful write is already represented by
                        // the net diff; only failure/unknown/partial/recovery
                        // facts need an explicit row in the request card.
                        if (row.status === 'succeeded' && !row.undoResult) continue;
                        const rowEl = factRows.createDiv({ cls: 'pa-operations-intent-card__operation' });
                        const rowHeader = rowEl.createDiv({ cls: 'pa-operations-intent-card__operation-header' });
                        rowHeader.createEl('code', {
                            cls: 'pa-operations-intent-card__path',
                            text: row.operationResult.targetPath
                                ? `${row.operationResult.path} → ${row.operationResult.targetPath}`
                                : row.operationResult.path,
                        });
                        rowEl.createSpan({
                            cls: 'pa-operations-intent-card__operation-status',
                            text: row.message,
                            attr: { 'data-status': row.status },
                        });
                    }
                    for (const attachment of snapshot.model?.attachments ?? []) {
                        renderAttachmentRow(factRows, attachment, false);
                    }
                    clearChildren(previewFacts);
                    for (const attachment of snapshot.model?.previewAttachments ?? []) {
                        renderAttachmentRow(previewFacts, attachment, true);
                    }
                }
                const undoInFlight = snapshot.actionInFlight !== null;
                undoButton.setText(undoInFlight
                    ? t('plugin.chat.operations.request.undoing')
                    : t('plugin.chat.operations.request.undo'));
                const undoAllowed = session.canUndo();
                undoButton.disabled = !undoAllowed || undoInFlight;
                undoButton.hidden = snapshot.status === 'undone' || snapshot.status === 'preview';
                const blockingReason = requestUndoFailureText(snapshot);
                const remaining = session.activeReceiptIds().length;
                undoReasonText = snapshot.status === 'undone' || snapshot.status === 'preview'
                    ? ''
                    : blockingReason
                        ? (remaining > 0
                            ? `${blockingReason} · ${t('plugin.chat.operations.request.remaining', { count: remaining })}`
                            : blockingReason)
                        : !undoAllowed && snapshot.terminalCause !== undefined
                            ? t('plugin.chat.operations.request.undoUnavailable')
                            : snapshot.error ?? '';
                undoReason.setText(undoReasonText);
                undoReason.hidden = undoButton.hidden || !undoReasonText;
                openReviewButton.disabled = !this.host.openOperationsReview || !model;
            };
            viewAllButton.onclick = () => {
                if (state.discarded) return;
                const snapshot = session.getSnapshot();
                const hasUndoHistory = snapshot.historicalModel !== null
                    && snapshot.undoResults.some(result => result.status === 'undone');
                if ((snapshot.status === 'undone' || hasUndoHistory) && snapshot.historicalModel && !historyMode) {
                    historyMode = true;
                    expanded = true;
                } else if (historyMode) {
                    historyMode = false;
                    expanded = false;
                } else {
                    expanded = !expanded;
                }
                details.hidden = !expanded;
                viewAllButton.setAttribute('aria-expanded', String(expanded));
                if (!expanded) {
                    actualDiff?.unmount();
                    actualDiff = undefined;
                    previewDiff?.unmount();
                    previewDiff = undefined;
                    displayedActualModel = null;
                    displayedPreviewModel = null;
                }
                renderSnapshot();
            };
            openReviewButton.onclick = async () => {
                if (state.discarded || openReviewButton.disabled) return;
                openReviewButton.disabled = true;
                undoReason.hidden = true;
                try {
                    await this.host.openOperationsReview?.(session.reviewId);
                } catch {
                    undoReason.setText(t('plugin.chat.operations.review.openFailed'));
                    undoReason.hidden = false;
                } finally {
                    if (!state.discarded) openReviewButton.disabled = !this.host.openOperationsReview;
                }
            };
            undoButton.onclick = () => {
                if (state.discarded || undoButton.disabled || isGenerating() || !session.canUndo()) return;
                void session.undoRequest();
            };
            const unsubscribe = session.subscribe(() => renderSnapshot());
            const unregisterTeardown = this.registerViewTeardown(() => cleanupCard());
            cleanupCard = () => {
                if (state.discarded) return;
                state.discarded = true;
                actualDiff?.unmount();
                actualDiff = undefined;
                previewDiff?.unmount();
                previewDiff = undefined;
                displayedActualModel = null;
                displayedPreviewModel = null;
                unsubscribe();
                session.invalidate('unavailable');
                this.operationsReviewSessions.delete(`request:${runId}`);
                this.messageElementCleanups.delete(card);
                unregisterTeardown();
            };
            state.discard = cleanupCard;
            renderSnapshot();
            scrollToBottom({ force: true });
            return session;
        };

        const upsertRequestOperationsCard = (
            state: OperationsRequestReviewState,
            rendered: RenderedMessage,
            intent: OperationsIntent,
        ): OperationsReviewSession | null => {
            if (state.session && state.runId !== intent.runId) return state.session;
            state.runId = intent.runId;
            if (!state.session) {
                state.session = createOperationsRequestCard(rendered, intent.runId, state);
            }
            state.session?.addIntent(intent);
            return state.session;
        };

        const removeHistoryEntryView = (entry: HistoryTurnEntry) => {
            const view = historyViews.get(entry);
            const imageEpoch = historyRenderEpoch;
            const stableMessageId = entry.user.hostProvenance?.messageId;
            if (stableMessageId) {
                imageEpoch?.pendingImageMessageIds.delete(stableMessageId);
                imageEpoch?.removedImageMessageIds.add(stableMessageId);
                imageTaskMessageTargets.delete(stableMessageId);
                for (const [taskId, target] of imageTaskCardTargets) {
                    if (target.parent === view?.assistantRendered?.messageDiv) dropImageTaskCard(taskId);
                }
            }
            for (const rendered of [view?.userRendered, view?.assistantRendered]) {
                cancelLiveMarkdownRender(rendered);
                if (rendered) {
                    const elementCleanup = this.messageElementCleanups.get(rendered.messageDiv);
                    if (elementCleanup) {
                        elementCleanup();
                        this.messageElementCleanups.delete(rendered.messageDiv);
                    }
                    historyDeleteButtons = historyDeleteButtons.filter(button => button !== rendered.deleteButton);
                }
                removeElement(rendered?.messageDiv);
            }
            removeElement(view?.statusView?.messageDiv);
            historyViews.delete(entry);
            scheduleCompletedHistoryImageLoad(imageEpoch);
        };
        const refreshHistoryTimelineAfterLocalRemoval = () => {
            const lastAssistant = [...this.chatHistory].reverse().find((message) => message.role === 'assistant' && !isInterruptedAssistant(message));
            this.result = lastAssistant?.content ?? '';
            renderEmptyState();
            const lastEntry = timelineEntries.at(-1);
            for (const entry of timelineEntries) {
                if (entry.kind !== 'history') continue;
                const rendered = historyViews.get(entry)?.assistantRendered;
                if (!rendered) continue;
                for (const message of [historyViews.get(entry)?.userRendered, rendered]) {
                    message?.messageDiv.classList.remove('llm-message-enter', 'pa-chat-message-enter');
                }
                for (const child of Array.from(rendered.messageDiv.children)) {
                    if (child.classList.contains('pa-chat-source-decision-actions')) child.remove();
                }
                if (entry === lastEntry) renderLegacySourceDecisionActions(rendered, entry);
            }
        };

        const deleteHistoryPairForMessages = async (expectedUser: ChatMessage, expectedAssistant: ChatMessage) => {
            if (isGenerating()) return;
            const pairStart = this.chatHistory.indexOf(expectedUser);
            if (pairStart < 0 || this.chatHistory[pairStart + 1] !== expectedAssistant) return;
            const confirmed = await confirmChatAction(this.host, {
                title: t("plugin.chat.confirm.deleteMessage.title"),
                message: t("plugin.chat.confirm.deleteMessage.fullTurn"),
                confirmText: t("plugin.chat.action.delete"),
                danger: true,
            });
            if (!confirmed) return;
            if (!isCurrentSession()) return;
            if (isGenerating()) return;
            const currentPairStart = this.chatHistory.indexOf(expectedUser);
            if (currentPairStart < 0 || this.chatHistory[currentPairStart + 1] !== expectedAssistant) return;
            mobileLongPress?.cancel();
            closeMobileMessageMenu();
            discardPendingOperations();
            for (const card of Array.from(this.responseDiv.querySelectorAll<HTMLElement>('.pa-operations-request-card'))) {
                removeElement(card);
            }
            this.cancelScheduledScroll();
            this.chatHistory.splice(currentPairStart, 2);
            this.chatService.resetContext?.();
            const removedEntries: TimelineEntry[] = [];
            timelineEntries = timelineEntries.filter((entry) => {
                const keep = entry.kind !== 'history' || entry.user !== expectedUser || entry.assistant !== expectedAssistant;
                if (!keep) removedEntries.push(entry);
                return keep;
            });
            for (const entry of removedEntries) {
                if (entry.kind === 'history') removeHistoryEntryView(entry);
                void this.conversationPersistence.deletePersistedTurnForEntry(entry);
                if (entry.kind === 'history') for (const state of entry.assistant.actionStates ?? entry.assistant.canonicalTurn?.actionStates ?? []) {
                    if (state.owner === 'image') imageGeneration?.unregisterContextPersistence(state.operationId);
                    if (state.owner === 'writing') this.host.writingSave?.unregisterContextPersistence(state.operationId);
                    if (state.owner === 'ghost' && entry.user.hostProvenance) ghostSessions.get(entry.user.hostProvenance.messageId)?.unregisterContextPersistence?.();
                }
            }
            refreshHistoryTimelineAfterLocalRemoval();
            notify(t("plugin.chat.notice.messageDeleted"), 3000);
        };

        const isLegacySourceDecisionResult = (message: PaAgentMessage) => message.role === 'toolResult'
            && message.toolName === 'request_source_decision'
            && message.content.metadata?.sourceDecisionRequest === true;

        const readPendingSourceDecision = (assistant: ChatMessage | undefined) => {
            if (assistant?.canonicalTurn?.status !== 'needs_user') return undefined;
            const decision = assistant.canonicalTurn.messages.find(isLegacySourceDecisionResult);
            const metadata = decision?.role === 'toolResult' ? decision.content.metadata : undefined;
            const source = metadata?.requestedSource ?? assistant.sourceDecision?.source;
            const boundary = metadata?.boundary ?? assistant.sourceDecision?.boundary;
            const excludedPath = metadata?.excludedPath ?? assistant.sourceDecision?.excludedPath;
            if (!['other_notes', 'excluded_note', 'web', 'both'].includes(String(source))
                || !isTaskSourceDecisionBoundary(boundary)
                || (source === 'excluded_note' && (typeof excludedPath !== 'string'
                    || !boundary.excludedPaths.includes(excludedPath)))) return undefined;
            return { source: source as TaskSourceDecisionKind, boundary,
                ...(typeof excludedPath === 'string' ? { excludedPath } : {}) };
        };

        let insightReviewsByRun = this.host.getPendingInsightReviewsByRun?.();
        // Reopened turns rebuild a display-only canonical id. Their persisted execution
        // binding still identifies the run which submitted the proposal to Memory.
        const reviewRunId = (entry: HistoryTurnEntry) => entry.assistant.actionStateBinding?.runId
            ?? entry.assistant.agentExecution?.runId ?? entry.assistant.canonicalTurn?.runId;

        const renderPendingMemoryReviews = (rendered: RenderedMessage, entry: HistoryTurnEntry) => {
            const canonical = entry.assistant.canonicalTurn;
            const receipts = canonical?.memoryManagementEvidenceInvalid || entry.memoryMetadata?.memoryManagementEvidenceInvalid
                ? [] : canonical?.memoryManagementEvidence ?? entry.memoryMetadata?.memoryManagementEvidence ?? [];
            const pendingIds = new Set(receipts.filter(receipt => receipt.tool === 'manage_memory'
                && receipt.operation === 'action' && receipt.request.action === 'remember'
                && receipt.request.status === 'needs_confirmation').map(receipt => receipt.request.queueItemId));
            const runId = reviewRunId(entry);
            if (runId) {
                for (const id of insightReviewsByRun?.get(runId) ?? []) pendingIds.add(id);
            }
            for (const button of Array.from(rendered.messageDiv.children)) {
                const id = button.getAttribute('data-pa-memory-review');
                if (!id) continue;
                if (!pendingIds.delete(id) || !this.host.hasPendingMemoryReview?.(id)) button.remove();
            }
            for (const id of pendingIds) {
                if (!id || !this.host.hasPendingMemoryReview?.(id)) continue;
                const button = rendered.messageDiv.createEl('button', {
                    text: t('plugin.chat.memory.reviewPending'), attr: { type: 'button', 'data-pa-memory-review': id },
                });
                rendered.messageDiv.insertBefore(button, rendered.actionDiv);
                button.onclick = async () => {
                    button.disabled = true;
                    try {
                        if (this.host.hasPendingMemoryReview?.(id)) await this.host.openMemorySettings?.(id);
                    } finally {
                        if (this.host.hasPendingMemoryReview?.(id)) button.disabled = false;
                        else button.remove();
                    }
                };
            }
        };

        const renderLegacySourceDecisionActions = (rendered: RenderedMessage, entry: Extract<TimelineEntry, { kind: 'history' }>) => {
            if (timelineEntries.at(-1) !== entry) return;
            const decision = readPendingSourceDecision(entry.assistant);
            if (!decision) return;
            if (Array.from(rendered.messageDiv.children)
                .some(child => child.classList.contains('pa-chat-source-decision-actions'))) return;
            const actions = rendered.messageDiv.createDiv({ cls: 'pa-chat-source-decision-actions' });
            rendered.messageDiv.insertBefore(actions, rendered.actionDiv);
            actions.createEl('p', { text: t('plugin.chat.sourceDecision.legacyUnavailable') });
            const cancel = actions.createEl('button', { text: t('plugin.chat.sourceDecision.cancel') });
            cancel.onclick = () => {
                if (isGenerating() || timelineEntries.at(-1) !== entry) return;
                const original = { content: entry.assistant.content,
                    canonicalTurn: entry.assistant.canonicalTurn, agentExecution: entry.assistant.agentExecution,
                    sourceDecision: entry.assistant.sourceDecision };
                const text = t('plugin.chat.sourceDecision.cancelled');
                entry.assistant.content = text;
                entry.assistant.canonicalTurn = { ...entry.assistant.canonicalTurn!, status: 'aborted',
                    committedFinalText: text };
                entry.assistant.agentExecution = { runId: entry.assistant.canonicalTurn.runId, state: 'cancelled' };
                entry.assistant.sourceDecision = undefined;
                void this.conversationPersistence.reviseFinalizedTurn(entry, async () => undefined).then(persisted => {
                    if (!persisted) {
                        entry.assistant.content = original.content;
                        entry.assistant.canonicalTurn = original.canonicalTurn;
                        entry.assistant.agentExecution = original.agentExecution;
                        entry.assistant.sourceDecision = original.sourceDecision;
                        if (isCurrentSession() && timelineEntries.includes(entry)) {
                            notify(t('plugin.chat.sourceDecision.cancelFailed'));
                        }
                    }
                    renderTimeline();
                });
            };
        };

        const renderTimelineEntry = (
            entry: TimelineEntry,
            entryIndex: number,
            historyOptions: {
                sourcePath?: string;
                insertBefore?: HTMLElement;
                isLive?: () => boolean;
                part?: 'user' | 'metadata' | 'assistant';
                isRestoreTail?: boolean;
            } = {},
        ) => {
            const forceScroll = entryIndex === timelineEntries.length - 1;
            if (entry.kind === 'history') {
                const pairStart = this.chatHistory.indexOf(entry.user);
                if (pairStart === -1 || this.chatHistory[pairStart + 1] !== entry.assistant) return;
                const metadata = readChatHistoryTurnMetadata(entry.assistant, entry.memoryMetadata);
                const contextUsedItems = metadata?.contextUsed ?? entry.contextUsedItems ?? [];
                const runtimeWarnings = entry.assistant.runtimeWarnings ?? [];
                    const historyPart = historyOptions.part;
                    const historyView = historyViews.get(entry) ?? {};
                    historyViews.set(entry, historyView);
                    let userRendered: RenderedMessage | undefined;
                    if (historyPart !== 'assistant' && historyPart !== 'metadata') {
                        userRendered = createMessageElement(entry.user, {
                            onDelete: () => deleteHistoryPairForMessages(entry.user, entry.assistant),
                            disableDeleteWhileGenerating: true,
                            skipInitialRender: historyOptions.sourcePath !== undefined,
                            sourcePath: historyOptions.sourcePath,
                            insertBefore: historyOptions.insertBefore,
                        });
                        historyView.userRendered = userRendered;
                    }
                    if (historyPart === 'user') {
                        if (historyOptions.sourcePath !== undefined && userRendered) {
                            return {
                                userRender: renderMarkdownInto(
                                    userRendered,
                                    entry.user.content,
                                    historyOptions.isLive ?? (() => true),
                                ),
                            };
                        }
                        return;
                    }
                    if ((historyPart === undefined || historyPart === 'metadata') && (
                        entry.providerReasoningObserved
                        || contextUsedItems.length > 0
                        || metadata?.contextTrace?.reduction
                        || (entry.activityDetails?.length ?? 0) > 0
                        || (entry.thinkingActivities?.length ?? 0) > 0
                        || (entry.executionSummary?.steps.length ?? 0) > 0
                        || entry.thinkingElapsedMs !== undefined
                        || entry.executionSummary?.elapsedMs !== undefined
                        || (entry.executionSummary?.debug?.nodes.length ?? 0) > 0
                        || runtimeWarnings.length > 0
                    )) {
                        const statusView = createThinkingStatusView(undefined, historyOptions.insertBefore);
                        historyView.statusView = statusView;
                        const persistedElapsedMs = entry.executionSummary?.elapsedMs ?? entry.thinkingElapsedMs;
                        if (persistedElapsedMs !== undefined) {
                            statusView.timerStartedAt = 0;
                            statusView.timerFrozenAt = persistedElapsedMs;
                            statusView.elapsedEl?.setText(formatThinkingDuration(
                                persistedElapsedMs,
                                thinkingLocale,
                            ));
                        }
                        const activities = entry.thinkingActivities
                            ? projectThinkingActivities(entry.thinkingActivities, entry.executionSummary)
                            : activitiesFromExecutionSummary(entry.executionSummary);
                        const sourceRecords = entry.assistant.canonicalTurn?.sourceRecords
                            ?? entry.assistant.memoryMetadata?.sourceRecords
                            ?? metadata?.sourceRecords
                            ?? [];
                        const sourceRecordsByKey = new Map(sourceRecords.map(record => [record.dedupKey, record]));
                        activities.forEach(activity => {
                            if (!activity.sourceRecordKeys?.length) return;
                            const records = activity.sourceRecordKeys
                                .map(key => sourceRecordsByKey.get(key))
                                .filter((record): record is SourceRecord => Boolean(record));
                            activity.sourceSummary = records.length > 0
                                ? formatSourceSummary(records.map(record => ({ path: record.path ?? record.title ?? record.url ?? record.dedupKey })))
                                : thinkingT('plugin.chat.thinking.sourceMissing');
                        });
                        if (activities.length > 0) {
                            activities.forEach(activity => renderThinkingActivity(statusView, activity));
                        } else {
                            entry.activityDetails?.forEach((detail, index) => {
                                const item = statusView.activityListEl.createDiv({
                                    cls: 'thinking-status-detail-item',
                                    text: detail,
                                });
                                statusView.activityElementsByKey.set(`history:${index}`, item);
                            });
                        }
                        const reasoningSections = [
                            ...(entry.assistant.canonicalTurn?.messages ?? [])
                                .map(message => ({
                                    messageId: message.id,
                                    text: readAssistantReasoning(message),
                                }))
                                .filter(section => section.text),
                            ...(entry.providerReasoningLegacyText
                                ? [{ messageId: 'legacy-stream', text: entry.providerReasoningLegacyText }]
                                : []),
                        ];
                        if (reasoningSections.length > 0) {
                            const contentEl = ensureProviderReasoningSection(statusView);
                            contentEl.empty();
                            reasoningSections.forEach((section, index) => {
                                const sectionEl = contentEl.createDiv({ cls: 'thinking-status-reasoning-message' });
                                sectionEl.dataset.messageId = section.messageId;
                                sectionEl.setText(index === 0 ? section.text : `\n\n${section.text}`);
                            });
                        } else {
                            renderHistoryReasoningSection(statusView, entry);
                            if (
                                (entry.executionSummary?.debug?.nodes.length ?? 0) === 0
                                && entry.providerReasoningObserved
                            ) {
                                renderProviderReasoningHistoryNotice(statusView);
                            }
                        }
                        renderDebugReferences(statusView, entry);
                        renderContextUsedItems(statusView, contextUsedItems, metadata?.contextTrace?.reduction);
                        renderRuntimeWarnings(statusView, runtimeWarnings);
                        completeThinkingStatus(
                            statusView,
                            readPendingSourceDecision(entry.assistant)
                                ? thinkingT('plugin.chat.sourceDecision.legacySummary')
                                : formatCanonicalTerminalSummary(entry.assistant.canonicalTurn?.status, runtimeWarnings, thinkingLocale),
                        );
                    }
                    if (historyPart === 'metadata') return;
                    const canvasHistoryCurrent = () => isCurrentSession()
                        && timelineEntries.includes(entry)
                        && (historyOptions.isLive?.() ?? true);
                    const assistantRendered = createMessageElement(entry.assistant, {
                        forceScroll: historyOptions.sourcePath === undefined && forceScroll,
                        onDelete: () => deleteHistoryPairForMessages(entry.user, entry.assistant),
                        onAddToEditor: isInterruptedAssistant(entry.assistant) ? undefined : (content) => addContentToEditor(content),
                        onShareAsCard: isShareCardEligibleAssistant(entry.assistant)
                            ? (content, sourcePath) => {
                                new ShareCardModal(this.app, {
                                    content,
                                    source: 'chat',
                                    sourceLabel: 'PA Chat',
                                    resourceContext: { basePath: sourcePath },
                                }).open();
                            }
                            : undefined,
                        disableDeleteWhileGenerating: true,
                        memoryMetadata: metadata,
                        skipInitialRender: historyOptions.sourcePath !== undefined,
                        sourcePath: historyOptions.sourcePath,
                        canvasContext: entry.turnIndex !== undefined
                            ? {
                                conversationId: this.conversationPersistence.activeConversationId,
                                turnIndex: entry.turnIndex,
                                ...(entry.assistant.hostProvenance?.messageId
                                    ? { messageId: entry.assistant.hostProvenance.messageId }
                                    : {}),
                                userMessageSourceHash: stableHash(entry.user.content),
                                records: entry.assistant.canvasArtifacts,
                                recordsInvalid: entry.assistant.canvasArtifactsInvalid,
                                isCurrent: canvasHistoryCurrent,
                            }
                            : undefined,
                        insertBefore: historyOptions.insertBefore,
                    });
                    historyView.assistantRendered = assistantRendered;
                    if (entry.assistant.agentExecution?.state === 'interrupted') {
                        const resume = assistantRendered.actionDiv.createEl('button', {
                            cls: 'message-action-button retry-message-button',
                            attr: { 'aria-label': t("plugin.chat.action.retryMessage"), title: t("plugin.chat.action.retryMessage") },
                        });
                        assistantRendered.retryMessageButton = resume;
                        setIcon(resume, 'rotate-cw');
                        resume.onclick = () => {
                            if (resume.disabled || isGenerating()) return;
                            resume.disabled = true;
                            const operationIds = entry.assistant.agentExecution?.operationIds ?? [];
                            const continuation = [
                                'Continue the interrupted task from the safe conversation history.',
                                `Original goal: ${entry.user.content}`,
                                operationIds.length
                                    ? `Before any repeat side effect, verify these recorded operations: ${operationIds.join(', ')}.`
                                    : 'Before any repeat side effect, check whether an earlier operation may already have taken effect.',
                                'Do not assume missing in-memory progress completed.',
                            ].join(' ');
                            void (async () => {
                                const writingAction = entry.user.writingAction;
                                let parent: WritingVersion | undefined;
                                if (writingAction) {
                                    const versions = this.host.writingVersions;
                                    if (!versions) { showComposerHint(t('plugin.chat.writing.actionUnavailable')); return; }
                                    if (writingAction.parentVersionId) {
                                        parent = await versions.get(writingAction.parentVersionId) ?? undefined;
                                        if (!parent || !isCurrentSession()
                                            || parent.conversationId !== this.conversationPersistence.activeConversationId) {
                                            showComposerHint(t('plugin.chat.writing.referenceUnavailable'));
                                            return;
                                        }
                                    }
                                }
                                await sendPrompt(continuation, entry.user.images ?? [], undefined, parent,
                                    undefined, writingAction?.kind === 'writing');
                            })().catch(error => {
                                this.host.log('Could not resume interrupted Chat task', error);
                                showComposerHint(t('plugin.chat.writing.referenceUnavailable'));
                            }).finally(() => { if (resume.isConnected) resume.disabled = false; });
                        };
                    }
                    renderPendingMemoryReviews(assistantRendered, entry);
                    renderLegacySourceDecisionActions(assistantRendered, entry);
                    const stableMessageId = entry.user.hostProvenance?.messageId;
                    if (stableMessageId) imageTaskMessageTargets.set(stableMessageId, {
                        parent: assistantRendered.messageDiv,
                        before: assistantRendered.actionDiv,
                        rendered: assistantRendered,
                    });
                    if (stableMessageId) {
                        const imageEpoch = historyRenderEpoch;
                        imageEpoch?.pendingImageMessageIds.delete(stableMessageId);
                        scheduleCompletedHistoryImageLoad(imageEpoch);
                    }
                    if (historyOptions.sourcePath !== undefined) {
                        const isLive = historyOptions.isLive ?? (() => true);
                        return {
                            assistantRender: renderMarkdownInto(assistantRendered, entry.assistant.content, isLive, {
                                forceScroll: false,
                                observeMermaidLayout: historyOptions.isRestoreTail === true,
                            }),
                        };
                    }
                    return;
                }

                entry.userMessage = createMessageElement(
                    { role: 'user', content: entry.prompt, images: entry.images },
                    { forceScroll },
                );
                createTerminalRow(entry);
                const terminalOperation = imageOperationByTurn.get(entry.id);
                if (terminalOperation && entry.terminalRow) {
                    imageTaskMessageTargets.set(terminalOperation.stableMessageId, { parent: entry.terminalRow });
                }
        };
        const cancelHistoryRendering = () => {
            const epoch = historyRenderEpoch;
            if (!epoch) return;
            if (epoch.frame !== null) cancelPlatformAnimationFrame(epoch.frame);
            epoch.tasks = [];
            epoch.pendingImageMessageIds.clear();
            epoch.removedImageMessageIds.clear();
            removeElement(epoch.boundary);
            historyRenderEpoch = null;
        };
        this.registerViewTeardown(cancelHistoryRendering);
        const isHistoryEpochCurrent = (epoch: HistoryRenderEpoch, entry?: HistoryTurnEntry) => isCurrentSession()
            && this.conversationPersistence.activeConversationId === epoch.conversationId
            && historyRenderEpoch === epoch
            && (!entry || timelineEntries.includes(entry));
        const trackHistoryRenderPromise = (epoch: HistoryRenderEpoch, entry: HistoryTurnEntry, promise: Promise<unknown>) => {
            const tracked = promise.finally(() => {
                if (epoch.inFlight.get(tracked) === entry) epoch.inFlight.delete(tracked);
                this.readingPosition?.notifyLayout();
            });
            epoch.inFlight.set(tracked, entry);
        };
        const runHistoryRenderTask = (task: HistoryRenderTask) => {
            const result = task.run() as Record<string, unknown> | undefined;
            for (const value of Object.values(result ?? {})) {
                if (value instanceof Promise) trackHistoryRenderPromise(historyRenderEpoch!, task.entry, value);
            }
        };
        const drainHistoryRenderEpoch = async (epoch: HistoryRenderEpoch) => {
            const startedAt = performance.now();
            let batchTaskCount = 0;
            while (isHistoryEpochCurrent(epoch) && epoch.tasks.length > 0) {
                if (batchTaskCount >= 8) break;
                if (epoch.inFlight.size >= 4) {
                    await Promise.race(epoch.inFlight.keys());
                    if (!isHistoryEpochCurrent(epoch)) return;
                }
                const task = epoch.tasks.shift()!;
                if (!isHistoryEpochCurrent(epoch, task.entry)) continue;
                try {
                    runHistoryRenderTask(task);
                } catch (error) {
                    this.host.log('Failed to render restored chat history', error);
                }
                batchTaskCount += 1;
                if (performance.now() - startedAt >= 8) break;
            }
            if (!isHistoryEpochCurrent(epoch)) return;
            if (epoch.tasks.length > 0) {
                epoch.frame = requestPlatformAnimationFrame(() => {
                    epoch.frame = null;
                    void drainHistoryRenderEpoch(epoch);
                });
                return;
            }
            if (epoch.inFlight.size > 0) {
                void Promise.all([...epoch.inFlight.keys()]).then(() => {
                    if (isHistoryEpochCurrent(epoch)
                        && epoch.tasks.length === 0
                        && epoch.inFlight.size === 0) {
                        removeElement(epoch.boundary);
                        this.readingPosition?.notifyLayout();
                    }
                });
                return;
            }
            removeElement(epoch.boundary);
            this.readingPosition?.notifyLayout();
        };
        const scheduleHistoryRenderEpoch = (epoch: HistoryRenderEpoch) => {
            if (epoch.frame !== null || epoch.tasks.length === 0) return;
            void drainHistoryRenderEpoch(epoch);
        };
        const renderTimeline = (options: { queueHistory?: boolean } = {}) => {
            cancelHistoryRendering();
            mobileLongPress?.cancel();
            closeMobileMessageMenu();
            discardPendingOperations();
            this.cancelScheduledScroll();
            this.unloadAllMarkdownRenderOwners();
            clearImageTaskCards();
            this.responseDiv.empty();
            historyDeleteButtons = [];
            historyViews = new WeakMap();
            const boundary = this.responseDiv.createDiv({
                cls: 'pa-chat-history-boundary',
                attr: { 'aria-hidden': 'true' },
            });
            boundary.hidden = true;
            if (options.queueHistory) {
                const epoch: HistoryRenderEpoch = {
                    conversationId: this.conversationPersistence.activeConversationId,
                    sourcePath: this.getMarkdownRenderSourcePath(),
                    boundary,
                    tasks: [],
                    inFlight: new Map(),
                    frame: null,
                    pendingImageMessageIds: new Set(),
                    removedImageMessageIds: new Set(),
                    imageLoadScheduled: false,
                };
                historyRenderEpoch = epoch;
                timelineEntries.forEach((entry, entryIndex) => {
                    if (entry.kind === 'history') {
                        const stableMessageId = entry.user.hostProvenance?.messageId;
                        if (stableMessageId) epoch.pendingImageMessageIds.add(stableMessageId);
                        const isRestoreTail = entryIndex === timelineEntries.length - 1;
                        for (const part of ['user', 'metadata', 'assistant'] as const) {
                            epoch.tasks.push({
                                entry,
                                run: () => renderTimelineEntry(entry, entryIndex, {
                                    sourcePath: epoch.sourcePath,
                                    insertBefore: epoch.boundary,
                                    isLive: () => isHistoryEpochCurrent(epoch, entry),
                                    part,
                                    isRestoreTail,
                                }),
                            });
                        }
                        return;
                    }
                });
                scheduleHistoryRenderEpoch(epoch);
            } else {
                timelineEntries.forEach((entry, entryIndex) => renderTimelineEntry(entry, entryIndex));
                removeElement(boundary);
            }
            const lastAssistant = [...this.chatHistory].reverse().find((message) => message.role === 'assistant' && !isInterruptedAssistant(message));
            this.result = lastAssistant?.content ?? '';
            renderEmptyState();
            if (!historyRenderEpoch) {
                void loadImageTaskCards();
            } else {
                scheduleCompletedHistoryImageLoad(historyRenderEpoch);
            }
        };

        const removeTerminalEntry = (entry: TerminalTurnEntry) => {
            timelineEntries = timelineEntries.filter((candidate) => candidate !== entry);
            this.unloadMarkdownRenderOwner(entry.userMessage?.renderOwner);
            removeElement(entry.userMessage?.messageDiv);
            removeElement(entry.statusView?.messageDiv);
            removeElement(entry.terminalRow);
            renderEmptyState();
        };

        const createTerminalRow = (entry: TerminalTurnEntry) => {
            const row = this.responseDiv.createDiv({ cls: `llm-message pa-chat-message system turn-${entry.terminalKind}` });
            createRoleLabel(row, entry.terminalKind === 'error' ? t("plugin.chat.role.error") : t("plugin.chat.role.cancelled"));
            row.createDiv({ cls: 'message-content', text: entry.content });
            const actions = row.createDiv({ cls: 'message-actions turn-terminal-actions' });
            const retryButton = actions.createEl('button', {
                cls: 'message-action-button retry-message-button',
                attr: {
                    'aria-label': t("plugin.chat.action.retryMessage"),
                    title: t("plugin.chat.action.retryMessage"),
                },
            });
            setIcon(retryButton, 'rotate-cw');
            retryButton.onclick = () => {
                if (retryButton.disabled || isGenerating()) return;
                retryButton.disabled = true;
                void sendPrompt(entry.prompt, entry.images ?? [], entry.id,
                    entry.writingSelectedParent ?? entry.writingParent, entry.writingMaterialContext,
                    entry.writingIntent).finally(() => {
                    if (entry.terminalRow?.isConnected) retryButton.disabled = false;
                });
            };

            const deleteButton = actions.createEl('button', {
                cls: 'message-action-button delete-message-button',
                attr: { 'aria-label': t("plugin.chat.action.deleteMessage") },
            });
            setIcon(deleteButton, 'trash');
            deleteButton.onclick = () => {
                if (deleteButton.disabled || isGenerating()) return;
                void confirmChatAction(this.host, {
                    title: t("plugin.chat.confirm.deleteMessage.title"),
                    message: t("plugin.chat.confirm.deleteMessage.unfinishedTurn"),
                    confirmText: t("plugin.chat.action.delete"),
                    danger: true,
                }).then(async (confirmed) => {
                    if (!confirmed) return;
                    if (!isCurrentSession() || isGenerating()) return;
                    if (!entry.terminalRow?.parentElement) return;
                    const imageTaskIds = imageOperationByTurn.get(entry.id)?.taskIds ?? [];
                    if (imageTaskIds.length && imageGeneration) {
                        try { for (const taskId of imageTaskIds) await imageGeneration.forget(taskId); }
                        catch (error) {
                            this.host.log('Could not suppress deleted image request', error);
                            if (isCurrentSession() && timelineEntries.includes(entry)) {
                                notify(t('plugin.chat.createImage.stopFailed'));
                            }
                            return;
                        }
                        for (const taskId of imageTaskIds) dropImageTaskCard(taskId);
                    }
                    const deleted = await this.conversationPersistence.deletePersistedTurnForEntry(entry);
                    if (!deleted) {
                        if (isCurrentSession() && timelineEntries.includes(entry)) {
                            notify(t('plugin.chat.notice.deleteMessageFailed'));
                        }
                        return;
                    }
                    removeTerminalEntry(entry);
                    imageOperationByTurn.delete(entry.id);
                });
            };
            retryButton.disabled = isGenerating();
            deleteButton.disabled = isGenerating();
            historyDeleteButtons.push(retryButton, deleteButton);

            if (entry.terminalKind === 'error') {
                const copyErrorButton = actions.createEl('button', {
                    cls: 'message-action-button copy-error-button',
                    attr: {
                        type: 'button',
                        'aria-label': t("plugin.chat.action.copyError"),
                        title: t("plugin.chat.action.copyError"),
                    },
                });
                setIcon(copyErrorButton, 'copy');
                copyErrorButton.onclick = () => {
                    const conversationEpoch = recoveryEpoch;
                    const conversationId = this.conversationPersistence.activeConversationId;
                    navigator.clipboard.writeText(entry.errorDetail ?? entry.content).then(() => {
                        if (isCurrentSession() && recoveryEpoch === conversationEpoch) {
                            if (this.conversationPersistence.activeConversationId !== conversationId) return;
                            notify(t("plugin.chat.notice.copied"), 3000);
                        }
                    }).catch(err => {
                        console.error('Could not copy error: ', err);
                    });
                };
            }

            entry.terminalRow = row;
            scrollToBottom();
        };

        const createTerminalEntry = (
            turn: UiTurn,
            runId: string,
            content: string,
            terminalKind: TerminalTurnEntry['terminalKind'],
            errorDetail?: string,
        ) => {
            cancelLiveMarkdownRender(turn.assistantMessage);
            removeElement(turn.assistantMessage?.messageDiv);
            turn.chatDeliveredAt ??= Date.now();
            const executionSummary = createThinkingExecutionSummary(turn);
            if (turn.canonicalLifecycle.terminalStatus === undefined) {
                // Legacy errors and cancellation have a known Chat terminal fact without an agent_end event.
                for (const step of executionSummary.steps) {
                    if (step.kind !== 'tool'
                        && turn.canonicalLifecycle.thinkingActivities.get(step.key)?.status === 'active') {
                        step.status = terminalKind === 'error' ? 'failed' : 'stopped';
                    }
                }
            }
            if (turn.statusView) {
                renderFinalizedThinkingActivities(turn, executionSummary);
                turn.statusView.timerFrozenAt ??= turn.chatDeliveredAt;
                completeThinkingStatus(
                    turn.statusView,
                    formatCanonicalTerminalSummary(
                        terminalKind === 'error' ? 'error' : 'aborted',
                        turn.canonicalLifecycle.warnings,
                        thinkingLocale,
                    ),
                );
            } else {
                stopThinkingLoader(turn.statusView);
            }
            const entry: TerminalTurnEntry = {
                kind: 'terminal',
                id: turn.id,
                prompt: turn.prompt,
                writingParent: turn.writingParent,
                writingIntent: turn.writingIntent,
                writingSelectedParent: turn.writingSelectedParent,
                writingMaterialContext: turn.writingMaterialContext,
                images: turn.images ? cloneMessageImages(turn.images) : undefined,
                content,
                terminalKind,
                errorDetail,
                userMessage: turn.userMessage,
                statusView: turn.statusView,
                thinkingElapsedMs: Math.max(0, turn.chatDeliveredAt - turn.chatStartedAt),
                runId,
                executionSummary,
            };
            timelineEntries.push(entry);
            createTerminalRow(entry);
            const imageOperation = imageOperationByTurn.get(turn.id);
            if (imageOperation && entry.terminalRow) {
                imageTaskMessageTargets.set(imageOperation.stableMessageId, { parent: entry.terminalRow });
                void loadImageTaskCards();
            }
            return entry;
        };

        const createThinkingStatusView = (turn?: UiTurn, insertBefore?: HTMLElement): ThinkingStatusView => {
            const messageDiv = this.responseDiv.createDiv({ cls: 'llm-message pa-chat-message system thinking-status' });
            const assistantMessageDiv = turn?.assistantMessage?.messageDiv;
            const referenceChild = assistantMessageDiv?.parentElement === this.responseDiv
                ? assistantMessageDiv
                : insertBefore;
            if (referenceChild) {
                this.responseDiv.insertBefore(messageDiv, referenceChild);
            }
            messageDiv.setAttribute('aria-busy', 'true');
            const headerDiv = messageDiv.createDiv({ cls: 'thinking-status-header' });
            const detailsId = `pa-chat-thinking-details-${sessionId}-${++thinkingStatusId}`;
            const toggleButton = headerDiv.createEl('button', {
                cls: 'thinking-status-toggle',
                attr: {
                    type: 'button',
                    'aria-label': thinkingT("plugin.chat.thinking.showDetails"),
                    'aria-expanded': 'false',
                    'aria-controls': detailsId,
                },
            });
            setIcon(toggleButton, 'chevron-right');
            const { loaderEl } = createRoleLabel(headerDiv, 'THINKING', {
                extraClass: 'thinking-status-role',
                loader: 'thinking',
            });
            const summaryEl = headerDiv.createDiv({ cls: 'thinking-status-summary' });
            summaryEl.setAttribute('aria-live', 'polite');
            const elapsedEl = headerDiv.createDiv({ cls: 'thinking-status-elapsed' });
            const detailsEl = messageDiv.createDiv({ cls: 'thinking-status-details' });
            detailsEl.id = detailsId;
            detailsEl.hidden = true;
            const activitySectionEl = detailsEl.createDiv({ cls: 'thinking-status-section thinking-status-activity' });
            activitySectionEl.createDiv({ cls: 'thinking-status-section-title', text: thinkingT("plugin.chat.thinking.assistantActivity") });
            const activityListEl = activitySectionEl.createDiv({ cls: 'thinking-status-activity-list' });

            const statusView: ThinkingStatusView = {
                messageDiv,
                summaryEl,
                detailsEl,
                activityListEl,
                toggleButton,
                loaderEl,
                expanded: false,
                reasoningExpanded: false,
                activityElementsByKey: new Map(),
                elapsedEl,
            };

            const renderElapsed = () => {
                if (statusView.timerStartedAt === undefined) return;
                const end = statusView.timerFrozenAt ?? Date.now();
                elapsedEl.setText(formatThinkingDuration(
                    Math.max(0, end - statusView.timerStartedAt),
                    thinkingLocale,
                ));
            };
            if (turn && turn.chatDeliveredAt === undefined) {
                statusView.timerStartedAt = turn.chatStartedAt;
                renderElapsed();
                statusView.timerId = setPlatformInterval(renderElapsed, 1000);
                (statusView.timerId as unknown as { unref?: () => void }).unref?.();
                const releaseActiveTimer = () => {
                    if (statusView.timerId === undefined) return;
                    clearPlatformInterval(statusView.timerId);
                    statusView.timerId = undefined;
                };
                this.activeThinkingTimerReleaser = releaseActiveTimer;
                this.registerViewTeardown(() => {
                    releaseActiveTimer();
                    if (this.activeThinkingTimerReleaser === releaseActiveTimer) {
                        this.activeThinkingTimerReleaser = null;
                    }
                });
            }

            const toggleThinkingDetails = () => {
                pauseAutoScroll();
                statusView.expanded = !statusView.expanded;
                detailsEl.hidden = !statusView.expanded;
                toggleButton.setAttribute('aria-expanded', String(statusView.expanded));
                toggleButton.setAttribute(
                    'aria-label',
                    statusView.expanded
                        ? thinkingT("plugin.chat.thinking.hideDetails")
                        : thinkingT("plugin.chat.thinking.showDetails")
                );
                setIcon(toggleButton, statusView.expanded ? 'chevron-down' : 'chevron-right');
            };
            toggleButton.onclick = (event) => {
                event.stopPropagation();
                toggleThinkingDetails();
            };

            return statusView;
        };

        const renderThinkingActivity = (statusView: ThinkingStatusView, activity: ThinkingActivityRecord) => {
            let item = statusView.activityElementsByKey.get(activity.key);
            if (!item) {
                item = statusView.activityListEl.createDiv({
                    cls: 'thinking-status-detail-item thinking-activity-item',
                });
                item.dataset.activityKey = activity.key;
                item.createDiv({ cls: 'thinking-activity-title' });
                item.createDiv({ cls: 'thinking-activity-detail' });
                statusView.activityElementsByKey.set(activity.key, item);
            }
            item.className = `thinking-status-detail-item thinking-activity-item thinking-activity-${activity.kind} activity-${activity.status}`;
            const [titleEl, detailEl] = Array.from(item.children) as [HTMLElement, HTMLElement];
            titleEl.setText(activity.title);
            const detailParts = [
                activity.detail,
                activity.sourceSummary,
                ...(activity.operationId
                    ? [thinkingT('plugin.chat.thinking.operationReference', { id: activity.operationId })]
                    : []),
                formatThinkingResultFact(activity.resultFact, thinkingLocale),
            ].filter((part): part is string => Boolean(part));
            detailEl.setText(detailParts.join(' · '));
        };

        const activityTitleFromSummaryStep = (step: ThinkingExecutionStep): string => {
            if (step.kind === 'tool') {
                return step.outcome
                    ? formatCanonicalToolCompletedStatus(step.toolName ?? 'tool', step.outcome, thinkingLocale)
                    : formatCanonicalToolStatus(step.toolName ?? 'tool', thinkingLocale);
            }
            if (step.status !== 'active') {
                const phase = thinkingT(`plugin.chat.thinking.phase.${step.kind}`);
                const statusKey = step.status === 'succeeded'
                    ? 'completed'
                    : step.status === 'failed'
                        ? 'failed'
                        : step.status === 'stopped'
                            ? 'interrupted'
                            : step.status === 'unknown' ? 'unknown' : undefined;
                return statusKey
                    ? `${phase} · ${thinkingT(`plugin.agentDebug.status.${statusKey}`)}`
                    : phase;
            }
            if (step.kind === 'model') return thinkingT('plugin.chat.thinking.qwenThinking');
            if (step.kind === 'draft') return pluginT('plugin.chat.lifecycle.movingDraftToProgress', thinkingLocale);
            if (step.kind === 'context') {
                return step.outcome === 'tools'
                    ? pluginT('plugin.chat.lifecycle.continuingWithTools', thinkingLocale)
                    : pluginT('plugin.chat.lifecycle.decidingContext', thinkingLocale);
            }
            return thinkingT('plugin.chat.thinking.preparing');
        };

        const projectThinkingActivities = (
            activities: ThinkingActivityRecord[],
            summary: ThinkingExecutionSummary | undefined,
        ): ThinkingActivityRecord[] => {
            const stepsByKey = new Map(summary?.steps
                .filter(step => step.kind !== 'tool' && step.status !== 'active')
                .map(step => [step.key, step]));
            return activities.map(activity => {
                const step = activity.kind !== 'tool' ? stepsByKey.get(activity.key) : undefined;
                return step
                    ? { ...activity, status: step.status, title: activityTitleFromSummaryStep(step) }
                    : { ...activity };
            });
        };

        const renderFinalizedThinkingActivities = (turn: UiTurn, summary: ThinkingExecutionSummary) => {
            const statusView = turn.statusView;
            if (!statusView) return;
            const activities = turn.canonicalLifecycle.thinkingActivityOrder
                .map(key => turn.canonicalLifecycle.thinkingActivities.get(key))
                .filter((activity): activity is ThinkingActivityRecord => Boolean(activity));
            projectThinkingActivities(activities, summary)
                .filter(activity => activity.kind !== 'tool')
                .forEach(activity => renderThinkingActivity(statusView, activity));
        };

        const activitiesFromExecutionSummary = (summary: ThinkingExecutionSummary | undefined): ThinkingActivityRecord[] => {
            if (!summary) return [];
            return [...summary.steps]
                .sort((left, right) => left.order - right.order)
                .map(step => ({
                    key: step.key,
                    kind: step.kind === 'tool' ? 'tool' as const : 'phase' as const,
                    title: activityTitleFromSummaryStep(step),
                    status: step.status,
                    ...(step.runId ? { runId: step.runId } : {}),
                    ...(step.turnId ? { turnId: step.turnId } : {}),
                    ...(step.messageId ? { messageId: step.messageId } : {}),
                    ...(step.toolCallId ? { toolCallId: step.toolCallId } : {}),
                    ...(step.toolName ? { toolName: step.toolName } : {}),
                    ...(step.sourceRecordKeys ? { sourceRecordKeys: [...step.sourceRecordKeys] } : {}),
                    ...(step.operationId ? { operationId: step.operationId } : {}),
                    executionKind: step.kind,
                    ...(step.outcome ? { outcome: step.outcome } : {}),
                }));
        };

        const setHistoryReasoningResult = (
            entry: HistoryTurnEntry,
            node: ThinkingDebugNodeRef,
            state: string,
            text?: string,
        ) => {
            const states = historyReasoningStates.get(entry) ?? new Map<string, string>();
            const contents = historyReasoningContents.get(entry) ?? new Map<string, string>();
            states.set(node.nodeId, state);
            if (text === undefined) contents.delete(node.nodeId);
            else contents.set(node.nodeId, text);
            historyReasoningStates.set(entry, states);
            historyReasoningContents.set(entry, contents);
        };

        const updateHistoryReasoningBlock = (
            bodyEl: HTMLElement,
            loadButton: HTMLButtonElement,
            state: string,
            text?: string,
        ) => {
            bodyEl.setText(text ?? thinkingT(`plugin.chat.thinking.${state}`));
            loadButton.disabled = state === 'reasoningLoading';
        };

        const loadHistoryReasoning = async (
            entry: HistoryTurnEntry,
            node: ThinkingDebugNodeRef,
            bodyEl: HTMLElement,
            loadButton: HTMLButtonElement,
        ) => {
            const traceReader = this.host.readAgentDebugTrace?.bind(this.host);
            const contentReader = this.host.readAgentDebugContents?.bind(this.host);
            if (!traceReader || !contentReader) {
                updateHistoryReasoningBlock(bodyEl, loadButton, 'reasoningUnavailable');
                return;
            }
            const cleanupEpoch = historyDebugCleanupEpoch;
            const readTokens = historyReasoningReadTokens.get(entry) ?? new Map<string, number>();
            const readToken = (readTokens.get(node.nodeId) ?? 0) + 1;
            readTokens.set(node.nodeId, readToken);
            historyReasoningReadTokens.set(entry, readTokens);
            const isCurrentRead = () => isCurrentSession()
                && cleanupEpoch === historyDebugCleanupEpoch
                && readTokens.get(node.nodeId) === readToken;
            updateHistoryReasoningBlock(bodyEl, loadButton, 'reasoningLoading');
            const findTarget = (page: Awaited<ReturnType<NonNullable<ChatHost['readAgentDebugTrace']>>>) =>
                [...page.events, ...page.liveEvents].find(event => event.nodeId === node.nodeId);
            try {
                let page = await traceReader(node.captureId, { limit: 200 });
                if (!isCurrentRead()) return;
                if (!page.run) {
                    setHistoryReasoningResult(entry, node, 'reasoningUnavailable');
                    updateHistoryReasoningBlock(bodyEl, loadButton, 'reasoningUnavailable');
                    return;
                }
                let target = findTarget(page);
                let guard = 0;
                while (!target && page.hasMore && guard++ < 100) {
                    page = await traceReader(node.captureId, { after: page.nextAfter, limit: 200 });
                    if (!isCurrentRead()) return;
                    target = findTarget(page);
                }
                if (!target) {
                    setHistoryReasoningResult(entry, node, 'reasoningMissing');
                    updateHistoryReasoningBlock(bodyEl, loadButton, 'reasoningMissing');
                    return;
                }
                const contents = await contentReader(node.captureId, node.nodeId);
                if (!isCurrentRead()) return;
                const reasoning = contents
                    .filter(content => content.kind === 'reasoning')
                    .map(content => content.text)
                    .join('\n\n');
                if (!reasoning) {
                    const state = target.availability === 'not_provided'
                        ? 'reasoningNotProvided'
                        : 'reasoningUnavailable';
                    setHistoryReasoningResult(entry, node, state);
                    updateHistoryReasoningBlock(bodyEl, loadButton, state);
                    return;
                }
                setHistoryReasoningResult(entry, node, 'ready', reasoning);
                updateHistoryReasoningBlock(bodyEl, loadButton, 'ready', reasoning);
            } catch {
                if (!isCurrentRead()) return;
                setHistoryReasoningResult(entry, node, 'reasoningReadFailed');
                updateHistoryReasoningBlock(bodyEl, loadButton, 'reasoningReadFailed');
            }
        };

        const renderHistoryReasoningSection = (statusView: ThinkingStatusView, entry: HistoryTurnEntry) => {
            const nodes = entry.executionSummary?.debug?.nodes.filter(node => node.kind === 'reasoning') ?? [];
            if (nodes.length === 0) return;
            const contentEl = ensureProviderReasoningSection(statusView);
            contentEl.empty();
            const blocks: Array<{ nodeId: string; bodyEl: HTMLElement; loadButton: HTMLButtonElement }> = [];
            nodes.forEach((node, index) => {
                const messageEl = contentEl.createDiv({ cls: 'thinking-status-reasoning-message' });
                messageEl.dataset.messageId = node.messageId ?? node.nodeId;
                messageEl.createDiv({
                    cls: 'thinking-activity-title',
                    text: `${thinkingT('plugin.chat.thinking.reasoning')} ${index + 1}`,
                });
                const controlsEl = messageEl.createDiv({ cls: 'thinking-status-reasoning-controls' });
                const bodyEl = controlsEl.createDiv({ cls: 'thinking-status-reasoning-state' });
                const loadButton = controlsEl.createEl('button', {
                    cls: 'thinking-status-reasoning-load',
                    text: thinkingT('plugin.chat.thinking.loadReasoning'),
                    attr: { type: 'button' },
                });
                loadButton.onclick = () => {
                    if (!loadButton.disabled) void loadHistoryReasoning(entry, node, bodyEl, loadButton);
                };
                blocks.push({ nodeId: node.nodeId, bodyEl, loadButton });
                const cached = historyReasoningContents.get(entry)?.get(node.nodeId);
                const state = historyReasoningStates.get(entry)?.get(node.nodeId);
                updateHistoryReasoningBlock(
                    bodyEl,
                    loadButton,
                    state ?? 'reasoningNotLoaded',
                    cached,
                );
            });
            historyReasoningBlocks.set(entry, blocks);
        };

        const renderDebugReferences = (statusView: ThinkingStatusView, entry: HistoryTurnEntry) => {
            const debug = entry.executionSummary?.debug;
            if (!this.host.openAgentDebug) return;
            const section = statusView.detailsEl.createDiv({ cls: 'thinking-status-section thinking-status-debug-refs' });
            section.createDiv({
                cls: 'thinking-status-section-title',
                text: thinkingT('plugin.chat.thinking.debugReferences'),
            });
            const listEl = section.createDiv({ cls: 'thinking-status-debug-ref-list' });
            if (!debug || debug.nodes.length === 0) {
                listEl.createDiv({
                    cls: 'thinking-status-debug-target-missing',
                    text: thinkingT('plugin.chat.thinking.debugTargetMissing'),
                });
                const fallbackButton = listEl.createEl('button', {
                    cls: 'thinking-status-debug-ref',
                    text: thinkingT('plugin.chat.thinking.openDebug'),
                    attr: { type: 'button' },
                });
                fallbackButton.onclick = () => {
                    void this.host.openAgentDebug?.({
                        conversationId: this.conversationPersistence.activeConversationId ?? undefined,
                        ...(debug ? { captureId: debug.captureId } : {}),
                    });
                };
            }
            const nodes = debug?.nodes ?? [];
            let reasoningIndex = 0;
            let toolIndex = 0;
            nodes.forEach(node => {
                let targetLabel: string;
                if (node.kind === 'reasoning') {
                    targetLabel = `${thinkingT('plugin.chat.thinking.reasoning')} ${++reasoningIndex}`;
                } else {
                    const step = node.turnId && node.toolCallId
                        ? entry.executionSummary?.steps.find(step => step.kind === 'tool'
                            && step.turnId === node.turnId && step.toolCallId === node.toolCallId)
                        : undefined;
                    const toolName = step?.toolName;
                    const toolLabel = toolName === 'search_memory'
                        ? thinkingT('plugin.chat.formatter.toolLabel.memory')
                        : toolName === 'webSearch'
                            ? thinkingT('plugin.chat.formatter.toolLabel.webSearch')
                            : getToolContextUsedInfo(toolName ?? 'tool', thinkingLocale).label;
                    targetLabel = `${toolLabel} ${++toolIndex}`;
                }
                const button = listEl.createEl('button', {
                    cls: 'thinking-status-debug-ref',
                    text: `${targetLabel} · ${thinkingT('plugin.chat.thinking.openDebug')}`,
                    attr: {
                        type: 'button',
                        'data-capture-id': node.captureId,
                        'data-node-id': node.nodeId,
                    },
                });
                button.onclick = () => {
                    void this.host.openAgentDebug?.({
                        conversationId: this.conversationPersistence.activeConversationId ?? undefined,
                        captureId: node.captureId,
                        nodeId: node.nodeId,
                    });
                };
            });
        };

        const recordActivitySummary = (turn: UiTurn, title: string) => {
            if (turn.activityDetails.at(-1) === title) return;
            turn.activityDetails.push(title);
            while (turn.activityDetails.length > 6) turn.activityDetails.shift();
        };

        const upsertThinkingActivity = (
            turn: UiTurn,
            activity: Omit<ThinkingActivityRecord, 'status'> & { status?: ThinkingActivityRecord['status'] },
        ) => {
            const canonical = turn.canonicalLifecycle;
            const existing = canonical.thinkingActivities.get(activity.key);
            const merged: ThinkingActivityRecord = {
                ...existing,
                ...activity,
                status: activity.status ?? existing?.status ?? 'active',
            };
            if (!existing) canonical.thinkingActivityOrder.push(activity.key);
            canonical.thinkingActivities.set(activity.key, merged);
            turn.statusView ??= createThinkingStatusView(turn);
            renderThinkingActivity(turn.statusView, merged);
            turn.statusView.summaryEl.setText(merged.title);
            recordActivitySummary(turn, merged.title);
            scrollToBottom();
        };

        const addCanonicalActivity = (
            turn: UiTurn,
            content: string,
            key = `phase:${content}`,
            status: ThinkingActivityRecord['status'] = 'active',
            executionKind?: ThinkingActivityRecord['executionKind'],
        ) => {
            upsertThinkingActivity(turn, {
                key,
                kind: 'phase',
                title: content,
                status,
                executionKind,
            });
        };

        const appendThinkingStatus = (statusView: ThinkingStatusView, content: string) => {
            statusView.summaryEl.setText(content);
            const item = statusView.activityListEl.createDiv({ cls: 'thinking-status-detail-item', text: content });
            const key = `legacy:${statusView.activityElementsByKey.size}`;
            statusView.activityElementsByKey.set(key, item);
            scrollToBottom();
        };

        const ensureProviderReasoningSection = (statusView: ThinkingStatusView) => {
            if (statusView.reasoningContentEl && statusView.reasoningToggleButton) return statusView.reasoningContentEl;
            const section = statusView.detailsEl.createDiv({ cls: 'thinking-status-section thinking-status-reasoning' });
            const header = section.createDiv({ cls: 'thinking-reasoning-header' });
            const reasoningId = `pa-chat-thinking-reasoning-${sessionId}-${++thinkingStatusId}`;
            const toggleButton = header.createEl('button', {
                cls: 'thinking-reasoning-toggle',
                attr: {
                    type: 'button',
                    'aria-label': thinkingT('plugin.chat.thinking.showReasoning'),
                    'aria-expanded': 'false',
                    'aria-controls': reasoningId,
                },
            });
            setIcon(toggleButton, 'chevron-right');
            header.createDiv({
                cls: 'thinking-status-section-title',
                text: thinkingT('plugin.chat.thinking.reasoning'),
            });
            const contentEl = section.createDiv({ cls: 'thinking-status-reasoning-content' });
            contentEl.id = reasoningId;
            contentEl.hidden = true;
            toggleButton.onclick = (event) => {
                event.stopPropagation();
                pauseAutoScroll();
                statusView.reasoningExpanded = !statusView.reasoningExpanded;
                contentEl.hidden = !statusView.reasoningExpanded;
                toggleButton.setAttribute('aria-expanded', String(statusView.reasoningExpanded));
                toggleButton.setAttribute(
                    'aria-label',
                    statusView.reasoningExpanded
                        ? thinkingT('plugin.chat.thinking.hideReasoning')
                        : thinkingT('plugin.chat.thinking.showReasoning'),
                );
                setIcon(toggleButton, statusView.reasoningExpanded ? 'chevron-down' : 'chevron-right');
            };
            statusView.reasoningSectionEl = section;
            statusView.reasoningToggleButton = toggleButton;
            statusView.reasoningContentEl = contentEl;
            return contentEl;
        };

        const renderProviderReasoningHistoryNotice = (statusView: ThinkingStatusView) => {
            const contentEl = ensureProviderReasoningSection(statusView);
            contentEl.setText(thinkingT('plugin.chat.thinking.reasoningUnavailable'));
        };

        type ProviderReasoningSection = { messageId: string; text: string };
        const providerReasoningBlocks = new WeakMap<ThinkingStatusView, Map<string, HTMLElement>>();
        const renderProviderReasoningSections = (turn: UiTurn, sections: ProviderReasoningSection[]) => {
            const visibleSections = sections.filter(section => section.text);
            if (visibleSections.length === 0) {
                if (!turn.statusView) return;
                const blocksById = providerReasoningBlocks.get(turn.statusView);
                if (!blocksById || blocksById.size === 0) return;
                for (const sectionEl of [...blocksById.values()]) sectionEl.remove();
                blocksById.clear();
                return;
            }
            turn.providerReasoningObserved = true;
            turn.statusView ??= createThinkingStatusView(turn);
            const contentEl = ensureProviderReasoningSection(turn.statusView);
            const blocksById = providerReasoningBlocks.get(turn.statusView) ?? new Map<string, HTMLElement>();
            providerReasoningBlocks.set(turn.statusView, blocksById);
            const visibleIds = new Set<string>();
            let followingElement: HTMLElement | null = null;
            for (let index = visibleSections.length - 1; index >= 0; index -= 1) {
                const section = visibleSections[index];
                const expectedText = index === 0 ? section.text : `\n\n${section.text}`;
                let sectionEl = blocksById.get(section.messageId);
                if (!sectionEl || sectionEl.parentElement !== contentEl) {
                    sectionEl = contentEl.createDiv({ cls: 'thinking-status-reasoning-message' });
                    sectionEl.dataset.messageId = section.messageId;
                    blocksById.set(section.messageId, sectionEl);
                }
                if (sectionEl.textContent !== expectedText) sectionEl.setText(expectedText);
                if (sectionEl.nextSibling !== followingElement) {
                    contentEl.insertBefore(sectionEl, followingElement);
                }
                visibleIds.add(section.messageId);
                followingElement = sectionEl;
            }
            for (const [messageId, sectionEl] of [...blocksById]) {
                if (visibleIds.has(messageId)) continue;
                sectionEl.remove();
                blocksById.delete(messageId);
            }
            turn.statusView.summaryEl.setText(thinkingT('plugin.chat.thinking.qwenThinking'));
            scrollToBottom();
        };

        const appendProviderReasoning = (turn: UiTurn, delta: string) => {
            if (!delta) return;
            turn.providerReasoningBuffer = `${turn.providerReasoningBuffer ?? ''}${delta}`;
            renderProviderReasoningSections(turn, [{ messageId: 'legacy-stream', text: turn.providerReasoningBuffer }]);
        };

        const ensureWarningList = (statusView: ThinkingStatusView) => {
            if (statusView.warningListEl) return statusView.warningListEl;
            const section = statusView.detailsEl.createDiv({ cls: 'thinking-status-section thinking-status-warnings' });
            section.createDiv({ cls: 'thinking-status-section-title', text: thinkingT("plugin.chat.thinking.warnings") });
            const listEl = section.createDiv({ cls: 'thinking-status-warning-list' });
            statusView.warningSectionEl = section;
            statusView.warningListEl = listEl;
            return listEl;
        };

        const renderRuntimeWarnings = (
            statusView: ThinkingStatusView,
            warnings: RuntimeWarningViewItem[],
        ) => {
            if (warnings.length === 0) {
                removeElement(statusView.warningSectionEl);
                statusView.warningSectionEl = undefined;
                statusView.warningListEl = undefined;
                return;
            }
            const listEl = ensureWarningList(statusView);
            listEl.empty();
            warnings.forEach((warning) => {
                const row = listEl.createDiv({ cls: `thinking-status-warning-item warning-${warning.type}` });
                row.createDiv({
                    cls: 'thinking-status-warning-label',
                    text: formatRuntimeWarningLabel(warning, thinkingLocale),
                });
                const detail = formatRuntimeWarningDetail(warning, thinkingLocale);
                if (detail) {
                    row.createDiv({ cls: 'thinking-status-warning-detail', text: detail });
                }
            });
        };

        const completeThinkingStatus = (statusView: ThinkingStatusView, summary = thinkingT("plugin.chat.thinking.complete")) => {
            if (statusView.timerId !== undefined) {
                clearPlatformInterval(statusView.timerId);
                statusView.timerId = undefined;
            }
            if (statusView.timerStartedAt !== undefined) {
                statusView.timerFrozenAt ??= Date.now();
                statusView.elapsedEl?.setText(formatThinkingDuration(
                    Math.max(0, statusView.timerFrozenAt - statusView.timerStartedAt),
                    thinkingLocale,
                ));
            }
            stopThinkingLoader(statusView);
            statusView.summaryEl.setText(summary);
        };

        const ensureContextUsedList = (statusView: ThinkingStatusView) => {
            if (statusView.contextUsedListEl) return statusView.contextUsedListEl;
            const section = statusView.detailsEl.createDiv({ cls: 'thinking-status-section thinking-status-context-used' });
            section.createDiv({ cls: 'thinking-status-section-title', text: thinkingT("plugin.chat.thinking.contextUsed") });
            const listEl = section.createDiv({ cls: 'thinking-status-context-list' });
            statusView.contextUsedSectionEl = section;
            statusView.contextUsedListEl = listEl;
            return listEl;
        };

        const renderContextUsedItems = (
            statusView: ThinkingStatusView,
            items: ChatContextUsedItem[],
            reduction?: ContextReductionReceipt,
        ) => {
            const reductionLabel = reduction?.budgetLimited
                ? thinkingT('plugin.chat.thinking.contextBudgetLimited')
                : reduction?.historyCompressed || reduction?.toolContextReduced
                    ? thinkingT('plugin.chat.thinking.contextCompressed')
                    : undefined;
            if (items.length === 0 && !reductionLabel) {
                removeElement(statusView.contextUsedSectionEl);
                statusView.contextUsedSectionEl = undefined;
                statusView.contextUsedListEl = undefined;
                return;
            }
            const listEl = ensureContextUsedList(statusView);
            listEl.empty();
            items.forEach((item) => {
                const row = listEl.createDiv({ cls: `thinking-status-context-item context-used-${item.category}` });
                if (item.memoryClaimId && this.host.openMemorySettings) {
                    const target = row.createEl('button', {
                        cls: 'thinking-status-context-label thinking-status-context-memory-link',
                        text: thinkingT("plugin.chat.thinking.savedUnderstanding"),
                    });
                    target.setAttr('type', 'button');
                    target.addEventListener('click', () => { void this.host.openMemorySettings?.(item.memoryClaimId); });
                } else {
                    row.createDiv({ cls: 'thinking-status-context-label', text: item.label });
                }
                const effectDetail = item.memoryEffect === 'future_answers'
                    ? thinkingT("plugin.chat.thinking.savedUnderstandingFutureAnswers")
                    : item.memoryEffect === 'collaboration_default'
                        ? thinkingT("plugin.chat.thinking.savedUnderstandingCollaborationDefault")
                        : item.detail;
                const sourceDetail = item.memorySource
                    ? thinkingT(`plugin.chat.thinking.savedUnderstandingSource.${item.memorySource}`)
                    : undefined;
                const scopeDetail = item.memoryScope
                    ? thinkingT(`plugin.chat.thinking.savedUnderstandingScope.${item.memoryScope}`)
                    : undefined;
                const detail = [sourceDetail, scopeDetail, effectDetail].filter(Boolean).join(' · ');
                if (detail) {
                    row.createDiv({ cls: 'thinking-status-context-detail', text: detail });
                }
                const sourceSummary = item.memoryClaimId ? '' : formatSourceSummary(item.sources);
                if (sourceSummary) {
                    row.createDiv({ cls: 'thinking-status-context-sources', text: sourceSummary });
                }
                if (item.citationEligible) {
                    row.createDiv({ cls: 'thinking-status-context-note', text: thinkingT("plugin.chat.thinking.memoryEligible") });
                } else if (item.statusOnly) {
                    row.createDiv({
                        cls: 'thinking-status-context-note',
                        text: item.memoryClaimId
                            ? thinkingT("plugin.chat.thinking.savedUnderstandingNotCitation")
                            : thinkingT("plugin.chat.thinking.statusOnly"),
                    });
                } else {
                    row.createDiv({ cls: 'thinking-status-context-note', text: thinkingT("plugin.chat.thinking.notMemoryReference") });
                }
            });
            if (reductionLabel) {
                const row = listEl.createDiv({ cls: 'thinking-status-context-item context-reduction' });
                row.createDiv({ cls: 'thinking-status-context-label', text: reductionLabel });
            }
        };

        const addContextUsedItems = (turn: UiTurn, items: ChatContextUsedItem[]) => {
            if (items.length === 0) return;
            turn.contextUsedItems = mergeContextUsedItems(turn.contextUsedItems, items);
            turn.statusView ??= createThinkingStatusView(turn);
            renderContextUsedItems(turn.statusView, turn.contextUsedItems, turn.memoryMetadata?.contextTrace?.reduction);
        };

        const renderAgentStatus = (turn: UiTurn, status: ChatAgentStatus) => {
            turn.statusView ??= createThinkingStatusView(turn);
            const content = formatAgentStatus(status, thinkingLocale);
            addCanonicalActivity(turn, content, `legacy-status:${content}`, 'active', 'context');
            addContextUsedItems(turn, getContextUsedItemsFromStatus(status, thinkingLocale));
        };

        const upsertCanonicalMessage = (turn: UiTurn, message: PaAgentMessage) => {
            turn.canonicalLifecycle.messagesById.set(message.id, message);
            if (message.role === 'assistant') turn.canonicalLifecycle.currentAssistantId = message.id;
            const index = turn.canonicalLifecycle.messages.findIndex((candidate) => candidate.id === message.id);
            if (index >= 0) {
                turn.canonicalLifecycle.messages[index] = message;
            } else {
                turn.canonicalLifecycle.messages.push(message);
            }
        };

        const readAssistantReasoning = (message: PaAgentMessage | undefined) => (
            message?.role === 'assistant'
                ? message.content
                    .filter((part): part is { type: 'thinking'; text: string } => part.type === 'thinking')
                    .map((part) => part.text)
                    .join('')
                : ''
        );

        const readAssistantReasoningPart = (
            message: PaAgentMessage | undefined,
            partIndex: number | undefined,
        ) => {
            if (message?.role !== 'assistant') return '';
            const thinkingParts = message.content.filter((part): part is { type: 'thinking'; text: string } =>
                part.type === 'thinking');
            if (partIndex === undefined) return thinkingParts.map(part => part.text).join('');
            return thinkingParts[partIndex]?.text ?? '';
        };

        const canonicalReasoningSections = (turn: UiTurn) => {
            const sections = turn.canonicalLifecycle.messages
                .map(message => ({
                    messageId: message.id,
                    text: readAssistantReasoning(message),
                }))
                .filter(section => section.text);
            const pendingByMessage = new Map<string, string>();
            for (const pending of turn.canonicalLifecycle.pendingReasoningParts.values()) {
                pendingByMessage.set(
                    pending.messageId,
                    `${pendingByMessage.get(pending.messageId) ?? ''}${pending.text}`,
                );
            }
            for (const [messageId, text] of pendingByMessage) {
                const existing = sections.find(section => section.messageId === messageId);
                if (existing) existing.text = `${existing.text}${text}`;
                else sections.push({ messageId, text });
            }
            return sections;
        };

        const recordCanonicalThinkingDelta = (
            turn: UiTurn,
            messageId: string,
            partIndex: number | undefined,
            delta: string,
        ) => {
            const canonical = turn.canonicalLifecycle;
            const key = `${messageId}:part:${partIndex ?? 'all'}`;
            const snapshot = readAssistantReasoningPart(
                canonical.messagesById.get(messageId),
                partIndex,
            );
            if (snapshot) {
                canonical.pendingReasoningParts.delete(key);
            } else {
                const existing = canonical.pendingReasoningParts.get(key);
                canonical.pendingReasoningParts.set(key, {
                    messageId,
                    partIndex,
                    text: `${existing?.text ?? ''}${delta}`,
                });
            }
            renderProviderReasoningSections(turn, canonicalReasoningSections(turn));
        };

        const toolActivityKey = (turn: UiTurn, turnId: string, toolCallId: string) => (
            `tool:${turn.canonicalLifecycle.runId ?? 'pending'}:${turnId}:${toolCallId}`
        );

        const findFallbackToolActivityKey = (turn: UiTurn, turnId: string, toolCallId: string) => {
            const assistantId = turn.canonicalLifecycle.currentAssistantId;
            if (!assistantId) return undefined;
            const assistant = turn.canonicalLifecycle.messagesById.get(assistantId);
            if (assistant?.role !== 'assistant') return undefined;
            const toolCall = assistant.content.find((part): part is { type: 'toolCall'; id?: string; name: string; input: unknown; index?: number } =>
                part.type === 'toolCall' && part.id === toolCallId);
            const index = toolCall?.index;
            if (index === undefined) return undefined;
            return `tool:${turn.canonicalLifecycle.runId ?? 'pending'}:${turnId}:draft:${assistantId}:${index}`;
        };

        const promoteFallbackToolActivity = (turn: UiTurn, turnId: string, toolCallId: string) => {
            const canonical = turn.canonicalLifecycle;
            const targetKey = toolActivityKey(turn, turnId, toolCallId);
            if (canonical.thinkingActivities.has(targetKey)) return targetKey;
            const fallbackKey = findFallbackToolActivityKey(turn, turnId, toolCallId);
            const fallback = fallbackKey ? canonical.thinkingActivities.get(fallbackKey) : undefined;
            const statusView = turn.statusView;
            const fallbackElement = fallbackKey && statusView ? statusView.activityElementsByKey.get(fallbackKey) : undefined;
            if (fallback && fallbackKey) {
                canonical.thinkingActivities.delete(fallbackKey);
                canonical.thinkingActivities.set(targetKey, { ...fallback, key: targetKey, toolCallId });
                const orderIndex = canonical.thinkingActivityOrder.indexOf(fallbackKey);
                if (orderIndex >= 0) canonical.thinkingActivityOrder[orderIndex] = targetKey;
                if (statusView && fallbackElement) {
                    statusView.activityElementsByKey.delete(fallbackKey);
                    statusView.activityElementsByKey.set(targetKey, fallbackElement);
                    fallbackElement.dataset.activityKey = targetKey;
                }
            }
            return targetKey;
        };

        const updateToolActivity = (
            turn: UiTurn,
            event: Extract<AgentEvent, { type: 'tool_execution_start' | 'tool_execution_update' | 'tool_execution_end' }>,
        ) => {
            const key = promoteFallbackToolActivity(turn, event.turnId, event.toolCallId);
            upsertThinkingActivity(turn, {
                key,
                kind: 'tool',
                title: event.type === 'tool_execution_end'
                    ? formatCanonicalToolCompletedStatus(event.toolName, event.outcome, thinkingLocale)
                    : formatCanonicalToolStatus(event.toolName, thinkingLocale),
                status: event.type === 'tool_execution_end'
                    ? (event.outcome === 'success' || event.outcome === 'control_applied'
                        ? 'succeeded'
                        : event.outcome === 'reused_result' || event.outcome === 'duplicate_skipped'
                            ? 'reused'
                            : event.outcome === 'aborted' || event.outcome === 'abort_timeout'
                                ? 'stopped'
                                : event.outcome === 'budget_exceeded'
                                    ? 'skipped'
                                    : 'failed')
                    : 'active',
                runId: event.runId,
                turnId: event.turnId,
                toolCallId: event.toolCallId,
                toolName: event.toolName,
                executionKind: 'tool',
                ...(event.type === 'tool_execution_end' ? { outcome: event.outcome } : {}),
            });
            if (turn.debugCaptureId) {
                turn.debugNodeRefs.set(`tool:${event.turnId}:${event.toolCallId}`, {
                    captureId: turn.debugCaptureId,
                    nodeId: `${event.turnId}:tool:${event.toolCallId}`,
                    turnId: event.turnId,
                    toolCallId: event.toolCallId,
                    kind: 'tool',
                });
            }
        };

        const isCancelledToolTerminal = (
            turn: UiTurn,
            event: Extract<AgentEvent, { type: 'tool_execution_end' }>,
        ) => {
            const canonical = turn.canonicalLifecycle;
            const activity = canonical.thinkingActivities.get(
                toolActivityKey(turn, event.turnId, event.toolCallId),
            );
            return activity?.executionKind === 'tool'
                && activity.status === 'active'
                && activity.runId === event.runId
                && activity.turnId === event.turnId
                && activity.toolCallId === event.toolCallId
                && activity.toolName === event.toolName;
        };

        const updateToolResultActivity = (
            turn: UiTurn,
            event: Extract<AgentEvent, { type: 'message_end' }>,
            message: Extract<PaAgentMessage, { role: 'toolResult' }>,
        ) => {
            const key = promoteFallbackToolActivity(turn, event.turnId, message.toolCallId);
            const existing = turn.canonicalLifecycle.thinkingActivities.get(key);
            const sourceRecordKeys = [...new Set((message.content.sourceRecords ?? [])
                .map(record => record.dedupKey)
                .filter(Boolean))];
            upsertThinkingActivity(turn, {
                key,
                kind: 'tool',
                title: existing?.title ?? formatCanonicalToolCompletedStatus(
                    message.toolName,
                    message.isError ? 'recoverable_error' : 'success',
                    thinkingLocale,
                ),
                status: message.isError ? 'failed' : (existing?.status ?? 'succeeded'),
                detail: message.content.previewText,
                sourceSummary: formatSourceSummary(message.content.sourceRecords
                    ?.map(record => ({ path: record.path ?? record.title ?? record.url ?? record.dedupKey }))),
                resultFact: message.content.resultFact,
                runId: event.runId,
                turnId: event.turnId,
                toolCallId: message.toolCallId,
                toolName: message.toolName,
                executionKind: 'tool',
                outcome: message.isError ? 'recoverable_error' : (existing?.outcome ?? 'success'),
                ...(sourceRecordKeys.length > 0 ? { sourceRecordKeys } : {}),
                ...(message.content.resultFact && 'operationId' in message.content.resultFact
                    && typeof message.content.resultFact.operationId === 'string'
                    ? { operationId: message.content.resultFact.operationId }
                    : {}),
            });
        };

        const addCanonicalActivityFromEvent = (
            turn: UiTurn,
            event: AgentEvent,
            title: string,
            executionKind?: ThinkingActivityRecord['executionKind'],
        ) => {
            addCanonicalActivity(turn, title, `event:${event.runId}:${event.seq}`, 'active', executionKind);
        };

        const addCanonicalRuntimeWarnings = (turn: UiTurn, warnings: unknown) => {
            if (!Array.isArray(warnings)) return;
            const normalized = warnings
                .map((warning): RuntimeWarningViewItem | null => {
                    if (!warning || typeof warning !== 'object') return null;
                    const record = warning as Record<string, unknown>;
                    const type = typeof record.type === 'string'
                        ? record.type
                        : (typeof record.kind === 'string' ? record.kind : 'runtime_warning');
                    // A rejected attempt may still recover. Only the run's
                    // terminal diagnostic establishes a user-visible failure.
                    if (type === 'provider_context_overflow' && !turn.canonicalLifecycle.terminalStatus) return null;
                    return {
                        type,
                        message: typeof record.message === 'string' ? record.message : undefined,
                        detail: typeof record.detail === 'string' ? record.detail : undefined,
                        capability: typeof record.capability === 'string' ? record.capability : undefined,
                        metadata: record.metadata && typeof record.metadata === 'object'
                            ? record.metadata as Record<string, unknown>
                            : undefined,
                    };
                })
                .filter((warning): warning is RuntimeWarningViewItem => Boolean(warning));
            if (normalized.length === 0) return;
            const existingKeys = new Set(turn.canonicalLifecycle.warnings.map(runtimeWarningKey));
            const nextWarnings = normalized.filter((warning) => {
                const key = runtimeWarningKey(warning);
                if (existingKeys.has(key)) return false;
                existingKeys.add(key);
                return true;
            });
            if (nextWarnings.length === 0) return;
            turn.canonicalLifecycle.warnings = [...turn.canonicalLifecycle.warnings, ...nextWarnings];
            turn.statusView ??= createThinkingStatusView(turn);
            renderRuntimeWarnings(turn.statusView, turn.canonicalLifecycle.warnings);
        };


        const recordUserCancellation = (turn: UiTurn, turnId = turn.canonicalLifecycle.currentTurnId) => {
            turn.canonicalLifecycle.terminalStatus = 'aborted';
            if (turnId) {
                turn.canonicalLifecycle.turnStatuses.set(turnId, 'aborted');
                turn.canonicalLifecycle.finalTurnId = turnId;
            }
            addCanonicalRuntimeWarnings(turn, [{ type: 'user_abort', message: t('plugin.chat.notice.generationCancelled') }]);
        };

        const addCanonicalHostContextMetadata = (turn: UiTurn, hostContext: unknown, turnId: string) => {
            if (!hostContext || typeof hostContext !== 'object') return;
            const record = hostContext as Record<string, unknown>;
            const contextUsed = normalizeContextUsedItems(record.contextUsed);
            const sourceRecords = normalizeSourceRecords(record.sourceRecords)
                .map((sourceRecord) => ({
                    ...sourceRecord,
                    turnId: sourceRecord.turnId ?? turnId,
                }));
            if (contextUsed.length > 0) {
                turn.canonicalLifecycle.hostContextUsedItems = mergeContextUsedItems(
                    turn.canonicalLifecycle.hostContextUsedItems,
                    contextUsed,
                );
                addContextUsedItems(turn, contextUsed);
            }
            if (sourceRecords.length > 0) {
                turn.canonicalLifecycle.hostSourceRecords = mergeSourceRecords(
                    turn.canonicalLifecycle.hostSourceRecords,
                    sourceRecords,
                );
            }
        };

        const addCanonicalContextReduction = (turn: UiTurn, metrics: unknown) => {
            const reduction = mergeContextReductionFromMetrics(turn.memoryMetadata?.contextTrace?.reduction, metrics);
            if (!reduction) return;
            turn.memoryMetadata = {
                hasMemoryContent: false,
                allowedMemorySourcePaths: [],
                ...turn.memoryMetadata,
                contextTrace: {
                    ...createContextPagerStateFromChatContextUsed(
                        turn.canonicalLifecycle.runId ?? `chat-turn-${turn.id}`,
                        turn.contextUsedItems,
                    ).persistedTrace,
                    reduction,
                },
            };
            turn.statusView ??= createThinkingStatusView(turn);
            renderContextUsedItems(turn.statusView, turn.contextUsedItems, reduction);
        };

        const persistCanonicalTurnFromLifecycle = (turn: UiTurn, responseContent: string) => {
            const canonical = turn.canonicalLifecycle;
            if (!canonical.active || !canonical.runId) return undefined;
            const sourceChanged = canonical.warnings.some((warning) => warning.type === 'assistant_source_changed');
            const turnId = canonical.finalTurnId
                ?? [...canonical.turnStatuses.keys()].at(-1)
                ?? canonical.currentTurnId;
            if (!turnId) return undefined;
            const persisted = createPaAgentPersistedTurn({
                runId: canonical.runId,
                turnId,
                status: (canonical.terminalStatus ?? canonical.turnStatuses.get(turnId)) as TurnEndStatus | undefined,
                committedFinalText: sourceChanged ? '' : responseContent,
                sourceRecords: canonical.hostSourceRecords,
                contextUsed: canonical.hostContextUsedItems,
                messages: sourceChanged ? canonical.messages.map((message) => message.role === 'assistant'
                    ? { ...message, content: message.content.filter((part) => part.type !== 'text') }
                    : message) : canonical.messages,
            });
            // A direct call has a real owner preparation before its tool result.
            // Keep that original binding when rebuilding the canonical snapshot.
            const retainedOperations = cloneActionStates(turn.assistantMessage?.canonicalTurn?.actionStates)
                .filter(state => state.owner === 'operations' && state.origin.runId === canonical.runId);
            const collected = persisted.actionStates ?? [];
            persisted.actionStates = cloneActionStates([
                ...collected.map(state => {
                    const prior = state.owner === 'operations'
                        ? retainedOperations.find(candidate => candidate.operationId === state.operationId) : undefined;
                    if (!prior) return state;
                    const refreshed = this.chatService.refreshOperationsActionState(prior);
                    // A trusted direct result still proves its effects after the
                    // owner closes; preserve the original preparation binding.
                    if (state.receipt.kind === 'operations-result'
                        && (refreshed.phase === 'lost' || refreshed.phase === 'pending' || refreshed.phase === 'running')) {
                        return { ...state, origin: prior.origin, inputLineage: prior.inputLineage,
                            revision: refreshed.revision + 1 };
                    }
                    return refreshed;
                }),
                ...retainedOperations.filter(state => !collected.some(candidate => candidate.owner === 'operations'
                    && candidate.operationId === state.operationId)),
            ]).map(state => this.chatService.refreshOperationsActionState({ ...state,
                origin: { ...state.origin, turnId } }));
            if (turn.assistantMessage) turn.assistantMessage.canonicalTurn = persisted;
            return persisted;
        };

        const refreshTurnMetadataFromCanonical = (turn: UiTurn, canonicalTurn: PaAgentPersistedTurn | undefined) => {
            if (!canonicalTurn) return;
            const assistantForMetadata: ChatMessage = {
                role: 'assistant',
                content: canonicalTurn.committedFinalText ?? '',
                canonicalTurn,
            };
            const metadata = readChatHistoryTurnMetadata(assistantForMetadata, turn.memoryMetadata);
            if (!metadata) return;
            turn.memoryMetadata = metadata;
            turn.contextUsedItems = mergeContextUsedItems(turn.contextUsedItems, metadata.contextUsed ?? []);
            if (turn.assistantMessage) {
                turn.assistantMessage.memoryMetadata = metadata;
                turn.assistantMessage.canonicalTurn = canonicalTurn;
            }
            if (turn.statusView) {
                renderContextUsedItems(turn.statusView, turn.contextUsedItems, metadata.contextTrace?.reduction);
            }
        };

        const handleCanonicalLifecycleEvent = (
            turn: UiTurn,
            event: AgentEvent,
            setResponseContent: (content: string) => void,
            isLiveTurn: () => boolean,
        ) => {
            if (!isLiveTurn()) return;
            const canonical = turn.canonicalLifecycle;
            if (canonical.terminalStatus) return;
            const clearRevokedResponse = () => {
                const rendered = turn.assistantMessage;
                if (rendered) {
                    // Revocation removes permission to keep the old body visible,
                    // including a body the reader previously held.
                    cancelLiveMarkdownRender(rendered);
                    rendered.contentDiv.empty();
                    rendered.renderedContent = undefined;
                    rendered.renderedContentMode = undefined;
                }
                setResponseContent('');
            };

            if (event.type === 'agent_start') {
                canonical.active = true;
                canonical.runId = event.runId;
                upsertThinkingActivity(turn, {
                    key: `chat:${turn.id}:preparation`,
                    kind: 'phase',
                    title: thinkingT('plugin.chat.thinking.preparing'),
                    status: 'active',
                    runId: event.runId,
                    executionKind: 'preparation',
                });
                return;
            }
            if (canonical.runId && event.runId !== canonical.runId) return;
            canonical.active = true;
            canonical.runId ??= event.runId;

            switch (event.type) {
                case 'turn_start': {
                    canonical.active = true;
                    canonical.runId ??= event.runId;
                    canonical.currentTurnId = event.turnId;
                    addCanonicalHostContextMetadata(turn, event.metadata?.hostContext, event.turnId);
                    addCanonicalActivityFromEvent(
                        turn,
                        event,
                        event.metadata?.runtimeInstruction
                            ? pluginT('plugin.chat.lifecycle.continuingWithTools', thinkingLocale)
                            : pluginT('plugin.chat.lifecycle.decidingContext', thinkingLocale),
                        'context',
                    );
                    const contextActivity = canonical.thinkingActivities.get(`event:${event.runId}:${event.seq}`);
                    if (contextActivity) contextActivity.outcome = event.metadata?.runtimeInstruction ? 'tools' : 'context';
                    return;
                }
                case 'message_start':
                    upsertCanonicalMessage(turn, event.message);
                    if (event.message.role === 'assistant') {
                        canonical.sawToolCallInAssistantMessage = false;
                    }
                    return;
                case 'message_update':
                    if (event.update.kind === 'thinking_delta') {
                        turn.providerReasoningObserved = true;
                        recordCanonicalThinkingDelta(turn, event.messageId, event.update.partIndex, event.update.text);
                        addCanonicalActivity(
                            turn,
                            thinkingT('plugin.chat.thinking.qwenThinking'),
                            `model:${event.runId}:${event.turnId}:${event.messageId}`,
                            'active',
                            'model',
                        );
                        const modelActivity = canonical.thinkingActivities.get(
                            `model:${event.runId}:${event.turnId}:${event.messageId}`,
                        );
                        if (modelActivity) {
                            modelActivity.runId = event.runId;
                            modelActivity.turnId = event.turnId;
                            modelActivity.messageId = event.messageId;
                        }
                    } else if (event.update.kind === 'text_delta') {
                        setResponseContent((turn.assistantMessage?.copyContent ?? '') + event.update.text);
                    } else if (event.update.kind === 'toolcall_start') {
                        canonical.sawToolCallInAssistantMessage = true;
                        if (typeof event.metadata?.reclassifiedPendingText === 'string') {
                            canonical.pendingAnswerReclassified = true;
                            setResponseContent('');
                            const reclassified = event.metadata.reclassifiedPendingText.trim();
                            if (reclassified) {
                                addCanonicalActivity(
                                    turn,
                                    pluginT('plugin.chat.lifecycle.draftBeforeToolUse', thinkingLocale, { preview: reclassified.slice(0, 240) }),
                                    `draft:${event.runId}:${event.turnId}:${event.messageId}:${event.update.index ?? 0}`,
                                    'active',
                                    'draft',
                                );
                            }
                            addCanonicalActivityFromEvent(
                                turn,
                                event,
                                pluginT('plugin.chat.lifecycle.movingDraftToProgress', thinkingLocale),
                                'draft',
                            );
                        }
                        const toolCallId = event.update.toolCallId;
                        upsertThinkingActivity(turn, {
                            key: toolCallId
                                ? toolActivityKey(turn, event.turnId, toolCallId)
                                : `tool:${canonical.runId ?? event.runId}:${event.turnId}:draft:${event.messageId}:${event.update.index ?? 0}`,
                            kind: 'tool',
                            title: event.update.name
                                ? pluginT('plugin.chat.lifecycle.preparingTool', thinkingLocale, { tool: event.update.name })
                                : pluginT('plugin.chat.lifecycle.preparingToolCall', thinkingLocale),
                            runId: event.runId,
                            turnId: event.turnId,
                            toolCallId,
                            executionKind: 'tool',
                        });
                        if (toolCallId && turn.debugCaptureId) {
                            turn.debugNodeRefs.set(`tool:${event.turnId}:${toolCallId}`, {
                                captureId: turn.debugCaptureId,
                                nodeId: `${event.turnId}:tool:${toolCallId}`,
                                turnId: event.turnId,
                                toolCallId,
                                kind: 'tool',
                            });
                        }
                    } else if (event.update.kind === 'toolcall_delta') {
                        canonical.sawToolCallInAssistantMessage = true;
                    }
                    return;
                case 'message_end':
                    upsertCanonicalMessage(turn, event.message);
                    if (event.message.role === 'assistant') {
                        for (const key of canonical.pendingReasoningParts.keys()) {
                            if (canonical.pendingReasoningParts.get(key)?.messageId === event.message.id) {
                                canonical.pendingReasoningParts.delete(key);
                            }
                        }
                        renderProviderReasoningSections(turn, canonicalReasoningSections(turn));
                        if (event.message.providerCompletion === 'tool_calls'
                            || event.message.content.some((part) => part.type === 'toolCall')) {
                            setResponseContent('');
                            return;
                        }
                        const finalText = event.message.content
                            .filter((part) => part.type === 'text')
                            .map((part) => part.text)
                            .join('');
                        if (finalText) setResponseContent(finalText);
                    } else if (event.message.role === 'toolResult') {
                        addContextUsedItems(turn, event.message.content.contextUsed ?? []);
                        updateToolResultActivity(turn, event, event.message);
                    }
                    return;
                case 'tool_execution_start':
                    updateToolActivity(turn, event);
                    return;
                case 'tool_execution_update':
                    updateToolActivity(turn, event);
                    return;
                case 'tool_execution_end':
                    updateToolActivity(turn, event);
                    return;
                case 'turn_end':
                    canonical.turnStatuses.set(event.turnId, event.status);
                    for (const toolResult of event.toolResults ?? []) {
                        upsertCanonicalMessage(turn, toolResult);
                        addContextUsedItems(turn, toolResult.content.contextUsed ?? []);
                    }
                    addCanonicalContextReduction(turn, event.metadata?.metrics);
                    if (event.metadata?.diagnostics) {
                        addCanonicalRuntimeWarnings(turn, event.metadata.diagnostics);
                    }
                    if (canonical.warnings.some((warning) => warning.type === 'assistant_source_changed')) {
                        clearRevokedResponse();
                    }
                    return;
                case 'agent_end':
                    canonical.terminalStatus = event.status;
                    canonical.finalTurnId = typeof event.metadata?.finalTurnId === 'string'
                        ? event.metadata.finalTurnId
                        : canonical.finalTurnId;
                    addCanonicalRuntimeWarnings(turn, event.metadata?.warnings);
                    addCanonicalRuntimeWarnings(turn, event.metadata?.diagnostics);
                    if (canonical.warnings.some((warning) => warning.type === 'assistant_source_changed')) {
                        clearRevokedResponse();
                    }
                    turn.statusView ??= createThinkingStatusView(turn);
                    turn.statusView.summaryEl.setText(
                        event.status === 'needs_user' && canonical.messages.some(isLegacySourceDecisionResult)
                            ? thinkingT('plugin.chat.sourceDecision.legacySummary')
                            : thinkingT('plugin.chat.thinking.finishingDelivery'),
                    );
                    return;
            }
        };

        const maybeRenderOperationsSaveSuggestion = async (
            turn: UiTurn,
            prompt: string,
            responseContent: string,
        ) => {
            const rendered = turn.assistantMessage;
            if (!rendered || !isCurrentSession()) return;
            const conversationId = this.conversationPersistence.activeConversationId;
            const stateKey = conversationId ?? `view-session:${sessionId}`;
            const persistedState = this.conversationPersistence.operationsSaveSuggestionState;
            const state = this.operationsSuggestionStateByConversation.get(stateKey) ?? persistedState;
            if (!shouldOfferOperationsSaveSuggestion({
                operationsEnabled: this.host.isOperationsAgentEnabled,
                suggestionsEnabled: this.host.settings.operationsProactiveSaveSuggestionsEnabled === true,
                state,
                turnCount: this.conversationPersistence.activeConversationTurnCount,
                prompt,
                response: responseContent,
                contextUsed: turn.contextUsedItems,
            })) return;

            this.operationsSuggestionStateByConversation.set(stateKey, "offered");
            await this.conversationPersistence.setOperationsSaveSuggestionState("offered");
            if (!isCurrentSession() || !rendered.messageDiv.parentElement) return;

            const card = rendered.messageDiv.createDiv({
                cls: 'pa-operations-save-suggestion',
                attr: {
                    role: 'group',
                    'aria-label': t("plugin.chat.operations.suggestion.ariaLabel"),
                },
            });
            rendered.messageDiv.insertBefore(card, rendered.actionDiv);
            card.createDiv({
                cls: 'pa-operations-save-suggestion__text',
                text: t("plugin.chat.operations.suggestion.text"),
            });
            const actions = card.createDiv({ cls: 'pa-operations-save-suggestion__actions' });
            const saveButton = actions.createEl('button', {
                cls: 'mod-cta',
                text: t("plugin.chat.operations.suggestion.save"),
                attr: { type: 'button' },
            });
            const declineButton = actions.createEl('button', {
                text: t("plugin.chat.operations.suggestion.decline"),
                attr: { type: 'button' },
            });
            const status = actions.createDiv({
                cls: 'pa-operations-save-suggestion__status',
                attr: { role: 'status', 'aria-live': 'polite' },
            });
            status.hidden = true;
            const showStatus = (message: string) => {
                status.setText(message);
                status.hidden = false;
            };
            const settle = (next: "accepted" | "declined", message: string) => {
                this.operationsSuggestionStateByConversation.set(stateKey, next);
                void this.conversationPersistence.setOperationsSaveSuggestionState(next);
                saveButton.hidden = true;
                declineButton.hidden = true;
                showStatus(message);
            };
            declineButton.onclick = () => {
                settle("declined", t("plugin.chat.operations.suggestion.declined"));
            };
            saveButton.onclick = () => {
                saveButton.disabled = true;
                declineButton.disabled = true;
                status.hidden = true;
                const request = t("plugin.chat.operations.suggestion.syntheticRequest");
                let sendTimer: PlatformTimeoutHandle | null = null;
                let cancelled = false;
                const sendWhenReady = () => {
                    sendTimer = null;
                    if (cancelled || !isCurrentSession()) return;
                    if (isGenerating()) {
                        sendTimer = setPlatformTimeout(sendWhenReady, 50);
                        (sendTimer as unknown as { unref?: () => void }).unref?.();
                        return;
                    }
                    // Never replace text the user typed while the prior turn was
                    // finalizing. Keep the offer retryable until their draft is free.
                    if (!this.prefillComposer(request)) {
                        saveButton.disabled = false;
                        declineButton.disabled = false;
                        showStatus(t("plugin.chat.operations.suggestion.draftConflict"));
                        return;
                    }
                    settle("accepted", t("plugin.chat.operations.suggestion.accepted"));
                    sendButton.click();
                };
                this.registerViewTeardown(() => {
                    cancelled = true;
                    if (sendTimer !== null) clearPlatformTimeout(sendTimer);
                });
                sendTimer = setPlatformTimeout(sendWhenReady, 0);
                (sendTimer as unknown as { unref?: () => void }).unref?.();
            };
        };

        const rawPromptsByTurn = new WeakMap<UiTurn, string>();
        const acceptedPageletAttachments = new WeakMap<UiTurn, PageletChatAttachment>();
        const finalizeSuccessfulTurn = async (
            turn: UiTurn,
            prompt: string,
            responseContent: string,
            isLiveTurn: () => boolean,
            sawLegacyPartialFailure: boolean,
        ) => {
            const userRendered = turn.userMessage;
            const assistantRendered = turn.assistantMessage;
            if (!userRendered || !assistantRendered) return false;
            const sourceChanged = turn.canonicalLifecycle.warnings.some(
                (warning) => warning.type === 'assistant_source_changed');
            const createFinalizedSummary = () => {
                const summary = createThinkingExecutionSummary(turn);
                if (!turn.canonicalLifecycle.active && turn.canonicalLifecycle.terminalStatus === undefined) {
                    const phaseStatus = sawLegacyPartialFailure || sourceChanged ? 'unknown' : 'succeeded';
                    // Legacy delivery has ended even though it has no canonical terminal event.
                    for (const step of summary.steps) {
                        if (step.kind !== 'tool'
                            && turn.canonicalLifecycle.thinkingActivities.get(step.key)?.status === 'active') {
                            step.status = phaseStatus;
                        }
                    }
                }
                return summary;
            };
            const insightMentionBinding = bindAgentInsightMentions(
                responseContent,
                turn.availableInsightMentions ?? [],
            );
            const deliveredResponseContent = insightMentionBinding.text;
            // Persist the same interruption fact used by live actions so a
            // resolved partial/recovery response cannot become complete on reopen.
            if (sawLegacyPartialFailure && !isInterruptedAssistant({
                role: 'assistant', content: deliveredResponseContent, runtimeWarnings: turn.canonicalLifecycle.warnings,
            })) {
                addCanonicalRuntimeWarnings(turn, [{
                    type: 'partial_output_error', message: t('plugin.chat.terminal.answerStoppedEarly'),
                }]);
            }
            const canonicalTurn = persistCanonicalTurnFromLifecycle(turn, deliveredResponseContent);
            refreshTurnMetadataFromCanonical(turn, canonicalTurn);
            const decisionQuestion = canonicalTurn?.status === 'needs_user'
                ? canonicalTurn.messages.find(isLegacySourceDecisionResult)
                : undefined;
            const visibleContent = decisionQuestion?.role === 'toolResult'
                && decisionQuestion.content.promptText.trim()
                ? decisionQuestion.content.promptText
                : sourceChanged ? t('plugin.chat.writing.sourceChangedHint') : deliveredResponseContent;

            if (!sourceChanged && !decisionQuestion && insightMentionBinding.mentions.length && visibleContent.trim()) {
                const mentions = insightMentionBinding.mentions;
                turn.memoryMetadata = {
                    hasMemoryContent: true, allowedMemorySourcePaths: [], ...turn.memoryMetadata,
                    insightMentions: mentions,
                };
                const references: ChatContextUsedItem[] = mentions.map(({ claimId }) => ({
                    category: 'memory', label: t('plugin.chat.thinking.savedUnderstanding'),
                    memoryClaimId: claimId, memoryEffect: 'future_answers', memorySource: 'interactions',
                    memoryScope: 'current_vault', citationEligible: false, statusOnly: true,
                }));
                addContextUsedItems(turn, references);
                if (canonicalTurn) canonicalTurn.contextUsed = mergeContextUsedItems(canonicalTurn.contextUsed ?? [], references);
            }

            assistantRendered.memoryMetadata = turn.memoryMetadata;
            assistantRendered.canonicalTurn = canonicalTurn;

            const pageletAttachment = !sawLegacyPartialFailure && !sourceChanged
                && (!canonicalTurn || canonicalTurn.status === 'completed')
                ? acceptedPageletAttachments.get(turn) : undefined;
            const userMessage: ChatMessage = { role: 'user', content: rawPromptsByTurn.get(turn) ?? prompt,
                ...(pageletAttachment ? { pageletAttachment } : {}),
                inputLineage: completeInputLineage([{ kind: 'user-text',
                    messageId: turn.userProvenance?.messageId ?? turn.runSourceSelection?.userMessageId ?? String(turn.id) },
                ...(turn.images ?? []).map(image => ({ kind: 'attachment' as const,
                    ownerMessageId: turn.userProvenance?.messageId ?? turn.runSourceSelection?.userMessageId ?? String(turn.id),
                    ref: { ...image.ref } }))]),
                ...(turn.runSourceSelection ? { runSourceSelection: turn.runSourceSelection } : {}),
                ...(turn.images?.length ? { images: cloneMessageImages(turn.images) } : {}),
                ...(turn.writingIntent ? { writingAction: { kind: 'writing' as const,
                    ...((turn.writingSelectedParent ?? turn.writingParent)?.id
                        ? { parentVersionId: (turn.writingSelectedParent ?? turn.writingParent)!.id } : {}) } } : {}),
                ...(turn.userProvenance ? { hostProvenance: turn.userProvenance } : {}),
            };
            const assistantMessage: ChatMessage = {
                role: 'assistant',
                content: visibleContent,
                inputLineage: cloneInputLineage(canonicalTurn?.inputLineage ?? turn.memoryMetadata?.inputLineage)
                    ?? unknownInputLineage(),
                ...(turn.runSourceSelection ? { runSourceSelection: turn.runSourceSelection } : {}),
                hostProvenance: { version: 1, messageId: `${turn.userProvenance?.messageId ?? turn.id}-assistant`, kind: 'ai_draft' },
                ...(turn.writingRecovery ? { writingRecovery: { ...turn.writingRecovery,
                    parentVersionId: turn.writingRecovery.parentVersionId ?? turn.writingParent?.id,
                    backgroundSourceRefs: writingBackgroundSourceRefs(
                        turn.canonicalLifecycle.hostSourceRecords ?? [], turn.writingRecoveryGenerationInput,
                    ),
                    ...(turn.writingRecoveryGenerationInput
                        ? { generationInput: cloneGenerationInputSnapshot(turn.writingRecoveryGenerationInput) } : {}),
                } } : {}),
                ...(turn.writingRequestId ? { images: cloneMessageImages(turn.writingMaterials ?? []) } : {}),
                ...(
                    sawLegacyPartialFailure
                    || (
                        turn.canonicalLifecycle.active
                        && !isExplicitCompletedShareCardStatus(
                            turn.canonicalLifecycle.terminalStatus,
                            turn.canonicalLifecycle.warnings,
                        )
                    )
                    || !isCompletedShareCardStatus(
                        canonicalTurn?.status,
                        turn.canonicalLifecycle.warnings,
                    )
                        ? { shareCardEligible: false }
                        : {}
                ),
                ...(canonicalTurn ? { canonicalTurn } : {}),
                ...(canonicalTurn && turn.memoryMetadata ? { memoryMetadata: turn.memoryMetadata } : {}),
                ...(turn.canonicalLifecycle.warnings.length > 0
                    ? { runtimeWarnings: turn.canonicalLifecycle.warnings.map((warning) => ({ ...warning })) }
                    : {}),
            };
            if (userMessage.hostProvenance?.messageId) {
                userRendered.contentDiv.setAttribute('data-pa-reading-id', `message:${userMessage.hostProvenance.messageId}`);
            }
            if (assistantMessage.hostProvenance?.messageId) {
                assistantRendered.contentDiv.setAttribute('data-pa-reading-id', `message:${assistantMessage.hostProvenance.messageId}`);
                assistantRendered.imageResponseDetails?.setAttribute('data-pa-reading-disclosure', `message:${assistantMessage.hostProvenance.messageId}`);
                restoreImageResponseDisclosure(assistantRendered);
            }
            if (turn.writingRecoverySourceCurrent) writingRecoverySources.set(assistantMessage, turn.writingRecoverySourceCurrent);
            if (canonicalTurn?.status === 'needs_user') {
                assistantMessage.agentExecution = { runId: canonicalTurn.runId, state: 'awaiting_user' };
                assistantMessage.sourceDecision = readPendingSourceDecision(assistantMessage);
            }
            const executionSummary = createFinalizedSummary();
            const historyEntry: TimelineEntry = {
                kind: 'history',
                user: userMessage,
                assistant: assistantMessage,
                memoryMetadata: turn.memoryMetadata,
                contextUsedItems: turn.contextUsedItems,
                activityDetails: turn.activityDetails,
                thinkingActivities: projectThinkingActivities(turn.canonicalLifecycle.thinkingActivityOrder
                    .map(key => turn.canonicalLifecycle.thinkingActivities.get(key))
                    .filter((activity): activity is ThinkingActivityRecord => Boolean(activity)), executionSummary),
                providerReasoningObserved: turn.providerReasoningObserved,
                providerReasoningLegacyText: turn.providerReasoningBuffer,
                executionSummary,
            };
            let committedToHistory = false;
            const isDurableHistoryRender = () => isCurrentSession()
                && assistantRendered.messageDiv.parentElement === this.responseDiv
                && (committedToHistory
                    ? timelineEntries.includes(historyEntry)
                        && historyViews.get(historyEntry)?.assistantRendered === assistantRendered
                    : isLiveTurn());
            assistantRendered.canvasContext = {
                conversationId: null,
                turnIndex: -1,
                messageId: assistantMessage.hostProvenance?.messageId,
                userMessageSourceHash: stableHash(userMessage.content),
                isCurrent: isDurableHistoryRender,
            };
            assistantRendered.refreshCanvasBindings?.();
            const liveRenderSettled = await settleLiveMarkdownRenderBeforeFinal(
                assistantRendered,
                visibleContent,
                isLiveTurn,
            );
            if (!liveRenderSettled || !isLiveTurn()) return false;
            cancelPendingLiveMarkdownRender(assistantRendered);
            if (visibleContent) {
                const rendered = await renderMarkdownInto(
                    assistantRendered,
                    visibleContent,
                    isDurableHistoryRender,
                );
                if (!rendered || !isDurableHistoryRender()) return false;
            }

            if (!isDurableHistoryRender()) return false;
            this.chatHistory.push(userMessage, assistantMessage);
            timelineEntries.push(historyEntry);
            historyViews.set(historyEntry, {
                userRendered,
                assistantRendered,
                statusView: turn.statusView,
            });
            committedToHistory = true;
            if (pageletAttachment) renderSavedPageletAttachment(userRendered.messageDiv, pageletAttachment);
            if (!sawLegacyPartialFailure) this.result = sourceChanged ? '' : visibleContent;
            readConversationImageAnchor();
            let createdWritingVersion: WritingVersion | undefined;
            const persisted = await this.conversationPersistence.persistFinalizedTurn(rawPromptsByTurn.get(turn) ?? prompt, historyEntry,
                turn.writingArtifact && this.host.writingVersions ? async (context, isCurrent) => {
                    const artifact = turn.writingArtifact!;
                    if (artifact.resultFact && (artifact.resultFact.kind !== 'artifact_ready'
                        || artifact.resultFact.requestId !== artifact.requestId)) return;
                    const version = await this.host.writingVersions!.create({ ...context,
                        requestId: artifact.requestId, messageId: artifact.messageId, text: artifact.body,
                        explanation: artifact.explanation, parentVersionId: artifact.writingContext
                            ? artifact.writingContext.parentVersionId : turn.writingParent?.id,
                        images: turn.writingMaterials ?? [], styleRevisionIds: artifact.styleRevisionIds,
                        ...(artifact.generationInput
                            ? { generationInput: cloneGenerationInputSnapshot(artifact.generationInput) } : {}),
                        scene: artifact.writingContext?.scene,
                        backgroundSourceRefs: writingBackgroundSourceRefs(
                            turn.canonicalLifecycle.hostSourceRecords ?? [], artifact.generationInput,
                        ),
                    }, () => isCurrent() && artifact.isSourceCurrent?.() !== false);
                    createdWritingVersion = version;
                    assistantMessage.writingVersionId = version.id;
                    if (canonicalTurn) {
                        const lineage = cloneInputLineage(assistantMessage.inputLineage);
                        if (lineage) {
                            const states = cloneActionStates([...(canonicalTurn.actionStates ?? []), {
                                schemaVersion: 1, owner: 'writing', operationId: version.id, phase: 'ready', revision: 0,
                                origin: { runId: canonicalTurn.runId, turnId: canonicalTurn.turnId,
                                    assistantId: artifact.messageId, resultId: artifact.messageId },
                                inputLineage: lineage, receipt: { kind: 'writing-version', versionId: version.id },
                            }]);
                            canonicalTurn.actionStates = states;
                            assistantMessage.actionStates = states;
                        }
                    }
                } : undefined,
                turn.userProvenance?.messageId,
            );
            if (persisted && isDurableHistoryRender()) {
                const binding = this.conversationPersistence.getPersistedTurnBinding(historyEntry);
                if (binding) {
                    historyEntry.turnIndex = binding.turnIndex;
                    assistantRendered.canvasContext = { ...assistantRendered.canvasContext, ...binding };
                    assistantRendered.refreshCanvasBindings?.();
                }
            }
            if (createdWritingVersion && isCurrentSession()) {
                selectedWritingVersion = createdWritingVersion;
                selectedWritingParentExplicit = false;
                await refreshWritingHistoryState();
            }
            if (imageGeneration && canonicalTurn?.actionStates?.some(state => state.owner === 'image')) {
                for (const state of canonicalTurn.actionStates) {
                    if (state.owner !== 'image') continue;
                    const task = await imageGeneration.get(state.operationId);
                    if (task) await refreshImageHistoryState(task);
                }
            }
            if (canonicalTurn?.actionStates?.some(state => state.owner === 'ghost')) await refreshGhostHistoryState();
            if (turn.writingRequestId && !persisted && isCurrentSession()) {
                notify(t(createdWritingVersion
                    ? 'plugin.chat.writing.historyUnavailable'
                    : 'plugin.chat.writing.versionUnavailable'), 12000);
            }
            if (!turn.writingRequestId && !sawLegacyPartialFailure && !sourceChanged) {
                await maybeRenderOperationsSaveSuggestion(turn, prompt, deliveredResponseContent);
            }
            renderWritingActions(assistantRendered, assistantMessage);
            renderPendingMemoryReviews(assistantRendered, historyEntry);
            renderLegacySourceDecisionActions(assistantRendered, historyEntry);

            const deleteCompletedPair = () => deleteHistoryPairForMessages(userMessage, assistantMessage);
            ensureCompletedMessageActions(userRendered, {
                onDelete: deleteCompletedPair,
                disableDeleteWhileGenerating: true,
            });
            ensureCompletedMessageActions(assistantRendered, {
                onDelete: deleteCompletedPair,
                onAddToEditor: sawLegacyPartialFailure || sourceChanged ? undefined : (content) => addContentToEditor(content),
                onShareAsCard: isShareCardEligibleAssistant(assistantMessage)
                    ? (content, sourcePath) => {
                        new ShareCardModal(this.app, {
                            content,
                            source: 'chat',
                            sourceLabel: 'PA Chat',
                            resourceContext: { basePath: sourcePath },
                        }).open();
                    }
                    : undefined,
                disableDeleteWhileGenerating: true,
            });

            removeElement(assistantRendered.loaderEl);
            assistantRendered.loaderEl = undefined;
            assistantRendered.messageDiv.removeAttribute('aria-busy');
            stopRoleIdenticonScan(assistantRendered.roleEl);
            turn.chatDeliveredAt ??= Date.now();
            historyEntry.thinkingElapsedMs = Math.max(0, turn.chatDeliveredAt - turn.chatStartedAt);
            historyEntry.executionSummary = createFinalizedSummary();
            historyEntry.thinkingActivities = projectThinkingActivities(turn.canonicalLifecycle.thinkingActivityOrder
                .map(key => turn.canonicalLifecycle.thinkingActivities.get(key))
                .filter((activity): activity is ThinkingActivityRecord => Boolean(activity)), historyEntry.executionSummary);
            if (turn.statusView) {
                renderFinalizedThinkingActivities(turn, historyEntry.executionSummary);
                turn.statusView.timerFrozenAt ??= turn.chatDeliveredAt;
                completeThinkingStatus(
                    turn.statusView,
                    decisionQuestion
                        ? thinkingT('plugin.chat.sourceDecision.legacySummary')
                        : formatCanonicalTerminalSummary(
                            turn.canonicalLifecycle.terminalStatus,
                            turn.canonicalLifecycle.warnings,
                            thinkingLocale,
                        ),
                );
            }
            if (persisted && isCurrentSession()) {
                const finalSummaryPersisted = await this.conversationPersistence.updateFinalizedExecutionElapsedMs(
                    historyEntry,
                    historyEntry.thinkingElapsedMs,
                );
                if (!finalSummaryPersisted) {
                    this.host.log('Could not save the finalized Chat execution summary');
                }
            }
            renderEmptyState();
            return true;
        };

        const sendPrompt = async (rawPrompt: string, retryImages?: MessageImage[], retryTurnId?: number, retryWritingParent?: WritingVersion,
            retryWritingMaterialContext?: ChatWritingMaterialContext, retryWritingIntent = false) => {
            if (retryImages === undefined && unresolvedWritingParentId) return;
            const currentDraftBeforeCommand = composerDraft.snapshot(rawPrompt);
            if (retryImages === undefined && currentDraftBeforeCommand.ghostIntent
                && parseGhostCommand(rawPrompt) === null) {
                if (parseCreateImageCommand(rawPrompt) !== null || parseWritingCommand(rawPrompt) !== null) {
                    showComposerHint(t('plugin.chat.action.conflict'));
                    return;
                }
                // The visible command selection retains the user's explicit activation.
                // Keep the existing Host request protocol after consuming its composer token.
                rawPrompt = `@blog2ghost${rawPrompt ? ` ${rawPrompt}` : ''}`;
            }
            const ghostCommand = parseGhostCommand(rawPrompt);
            // Resolve the current-note entry synchronously, before any model or persistence await.
            const ghostCapturedPath = ghostCommand === null ? '' : retryTurnId === undefined
                ? this.getMarkdownRenderSourcePath() : ghostTargetsByTurn.get(retryTurnId) ?? '';
            if (ghostCommand !== null && (!Platform.isDesktop || Platform.isMobile)) {
                showComposerHint(t('plugin.ghost.settings.desktopOnly'));
                return;
            }
            if (ghostCommand !== null && (currentDraftBeforeCommand.imageIntent || currentDraftBeforeCommand.writingIntent)) {
                showComposerHint(t('plugin.chat.action.conflict'));
                return;
            }
            const commandPrompt = parseCreateImageCommand(rawPrompt);
            const commandHasImageSource = currentDraftBeforeCommand?.imageIntent?.textSource !== undefined;
            if (commandPrompt !== null && !commandPrompt && !commandHasImageSource) {
                showComposerHint(t('plugin.chat.createImage.promptRequired'));
                return;
            }
            const writingCommandPrompt = commandPrompt === null ? parseWritingCommand(rawPrompt) : null;
            if (writingCommandPrompt !== null && !writingCommandPrompt) {
                showComposerHint(t('plugin.chat.writing.promptRequired'));
                return;
            }
            const currentDraft = currentDraftBeforeCommand;
            let prompt = commandPrompt ?? writingCommandPrompt ?? rawPrompt;
            if (retryImages === undefined && ((commandPrompt !== null && currentDraft.writingIntent)
                || (writingCommandPrompt !== null && currentDraft.imageIntent))) {
                showComposerHint(t('plugin.chat.action.conflict'));
                return;
            }
            if (isGenerating()) return;
            if (retryImages === undefined ? !composerDraft.canSend(prompt) : !prompt.trim() && !retryImages.length) return;
            if ((retryImages === undefined ? composerDraft.snapshot(prompt).images.length : retryImages.length)
                && this.chatService.getImageCapability?.() === 'unsupported'
                && (!this.host.imageGenerationService || !prompt.trim())) {
                showComposerHint(t('plugin.chat.writing.unsupportedImages')); return;
            }
            if (this.host.getAIReadiness?.("chat").issue === "token_unknown") {
                const tokenState = this.host.refreshAPITokenPresence?.() ?? "unknown";
                if (tokenState === "unknown") {
                    showComposerHint(this.host.getAISetupIssue?.() ?? t("plugin.aiSetup.checkToken"));
                    syncComposerControls();
                    return;
                }
            }
            const setupIssue = getBlockingAISetupIssue();
            if (setupIssue) {
                showComposerHint(setupIssue);
                renderEmptyState();
                syncComposerControls();
                return;
            }
            const writingActionSelected = retryImages === undefined
                ? writingCommandPrompt !== null || currentDraft.writingIntent
                : retryWritingIntent;
            if (writingActionSelected && (!this.host.writingVersions
                || (this.host.writingOutputProtocol === 'native' && !this.host.prepareWritingStyleForScene))) {
                showComposerHint(t('plugin.chat.writing.actionUnavailable'));
                return;
            }
            let sourceUserPromptIsDefault = false;
            const sourceUserRequest = rawPrompt;
            const sourceBeforeTake = currentDraft.imageIntent?.textSource;
            const promptLineageBeforeTake = currentDraft.imageIntent?.promptLineage;
            const sourceReceiptBeforeTake = currentDraft.imageIntent?.sourceReceipt;
            const imageOptionsBeforeTake = currentDraft.imageIntent?.generationOptions;
            const sourceBasedBeforeTake = Boolean(sourceBeforeTake
                || currentDraft.imageIntent?.promptOrigin || promptLineageBeforeTake);
            if ((sourceBasedBeforeTake || currentDraft.imageIntent?.reusePreparedPrompt) && imageOptionsBeforeTake) {
                const connection = this.host.captureImageGenerationConnection?.() ?? null;
                if (!isImageModelSupported(imageOptionsBeforeTake.model, connection)) {
                    showComposerHint(t('plugin.chat.createImage.invalidModel'));
                    return;
                }
                if (!Number.isSafeInteger(imageOptionsBeforeTake.count)
                    || imageOptionsBeforeTake.count < 1 || imageOptionsBeforeTake.count > imageCountLimit(connection)) {
                    showComposerHint(t('plugin.chat.createImage.invalidCount', { maximum: imageCountLimit(connection) }));
                    return;
                }
            }
            if (sourceReceiptBeforeTake && !sourceReceiptBeforeTake()) {
                showComposerHint(t('plugin.chat.createImage.source.changed'));
                return;
            }
            if (sourceBeforeTake) {
                try {
                    await this.host.verifyImageTextSource?.(sourceBeforeTake, 'before-send');
                } catch {
                    showComposerHint(t('plugin.chat.createImage.source.changed'));
                    return;
                }
                // The vault read can outlive an edit, source change or view close.
                // Only consume the draft that was verified for this send.
                if (!isCurrentSession() || !composerDraft.isUnchanged(currentDraft)) return;
                if (this.host.isImageTextSourceCurrent && !this.host.isImageTextSourceCurrent(sourceBeforeTake)) {
                    showComposerHint(t('plugin.chat.createImage.source.changed'));
                    return;
                }
                if (!prompt.trim()) {
                    prompt = t('plugin.chat.createImage.defaultPrompt', { source: sourceBeforeTake.displayName });
                    sourceUserPromptIsDefault = true;
                }
            }
            const consumeRestoredRetry = retryTurnId !== undefined && restoredTerminalDraft?.turnId === retryTurnId
                && composerDraft.isUnchanged(restoredTerminalDraft.snapshot) && textArea.value === restoredTerminalDraft.snapshot.text;
            const sentDraft: SentComposerDraft<MessageImage> | null = retryImages === undefined || consumeRestoredRetry ? composerDraft.take(prompt) : null;
            if (consumeRestoredRetry) restoredTerminalDraft = undefined;
            if (retryImages === undefined && !sentDraft) return;
            const turnImages = cloneMessageImages(retryImages ?? sentDraft!.snapshot.images.map((entry) => entry.value!));
            const retryImageOperation = retryTurnId === undefined ? undefined : imageOperationByTurn.get(retryTurnId);
            const draftImageIntent = sentDraft?.snapshot.imageIntent ?? retryImageOperation?.intent;
            const explicitImageIntent: ComposerImageIntent | undefined = draftImageIntent ?? (commandPrompt !== null
                ? { referenceImageRefs: turnImages.map(image => cloneImageRef(image.ref)) }
                : undefined);
            if (explicitImageIntent) clearSelectedWritingParent();
            if (sentDraft && commandPrompt !== null && !sentDraft.snapshot.imageIntent) {
                sentDraft.snapshot.imageIntent = explicitImageIntent;
            }
            if (sentDraft && writingCommandPrompt !== null) sentDraft.snapshot.writingIntent = true;
            if (sentDraft && ghostCommand !== null) {
                sentDraft.snapshot.ghostIntent = true;
                sentDraft.snapshot.text = ghostCommand;
            }
            // Writing is an explicit composer action, including a selected version
            // or a retry of that action. Ordinary Chat never binds writing tools.
            const explicitWritingIntent = !explicitImageIntent && Boolean(sentDraft?.snapshot.writingIntent
                || writingCommandPrompt !== null || retryWritingIntent);
            const nativeWriting = explicitWritingIntent && this.host.writingOutputProtocol === 'native'
                && !!this.host.writingVersions && !!this.host.prepareWritingStyleForScene;
            const writingRequest = this.host.writingVersions && explicitWritingIntent
                ? { requestId: newWritingActionId() } : undefined;
            const writingParent = !writingRequest || nativeWriting ? undefined : retryImages !== undefined ? retryWritingParent
                : selectedWritingParentExplicit ? selectedWritingVersion : undefined;
            const writingSelectedParent = nativeWriting
                ? (retryImages !== undefined ? retryWritingParent
                    : selectedWritingParentExplicit ? selectedWritingVersion : undefined)
                : undefined;
            // Selecting a version is part of this composer action. Keep the
            // candidate and the captured Retry parent, without binding later requests.
            if (retryImages === undefined && explicitWritingIntent) selectedWritingParentExplicit = false;
            const writingMaterialContext = !writingRequest || nativeWriting ? undefined : retryImages !== undefined ? retryWritingMaterialContext
                : undefined;
            if (retryTurnId !== undefined) {
                const retryEntry = timelineEntries.find((entry): entry is TerminalTurnEntry => entry.kind === 'terminal'
                    && entry.id === retryTurnId);
                if (retryEntry) removeTerminalEntry(retryEntry);
            }
            isStopping = false;
            isFinalizing = false;
            removeElement(emptyStateEl);
            emptyStateEl = null;
            shouldAutoScroll = true;
            recoveredReadingActive = false;
            this.readingPosition?.cancelRestore();
            const chatStartedAt = Date.now();
            const turnId = this.startTurn();
            const turnSourcePath = this.getMarkdownRenderSourcePath();
            const controller = new AbortController();
            this.abortController = controller;
            this.renderPageletHandoffForOpenView?.();
            let acceptingStreamEvents = true;
            const isLiveTurn = () => this.isCurrentTurn(sessionId, turnId, controller);
            const isSameTurn = () => this.isCurrentTurn(sessionId, turnId, controller, { includeCancelled: true });
            const historyConversationId = this.conversationPersistence.activeConversationId;
            const turn: UiTurn = {
                id: ++uiTurnId,
                prompt,
                images: turnImages,
                writingIntent: explicitWritingIntent,
                writingParent,
                writingSelectedParent,
                writingMaterialContext,
                writingMaterials: mergeChatImageMaterials(writingMaterialContext?.associatedImages ?? writingParent?.associatedImages ?? [], turnImages),
                userProvenance: {
                    version: 1,
                    messageId: `chat-${sessionId}-${turnId}-${Date.now()}`,
                    kind: classifyChatUserProvenanceKind(prompt, {
                        hasImages: turnImages.length > 0,
                        writingContext: explicitWritingIntent || ['writing_request', 'user_local_edit'].includes(
                            [...this.chatHistory].reverse().find((message) => message.role === 'user')?.hostProvenance?.kind ?? '',
                        ),
                    }),
                },
                contextUsedItems: [],
                activityDetails: [],
                chatStartedAt,
                canonicalLifecycle: createCanonicalLifecycleState(),
                debugNodeRefs: new Map(),
            };
            rawPromptsByTurn.set(turn, rawPrompt);
            if (ghostCommand !== null) ghostTargetsByTurn.set(turn.id, ghostCapturedPath);
            if (retryImageOperation) turn.userProvenance!.messageId = retryImageOperation.stableMessageId;
            const stableMessageId = turn.userProvenance!.messageId;
            const operationId = retryImageOperation?.operationId ?? `image-${stableMessageId}`;
            const imageOperationRecord: ImageOperationRecord = retryImageOperation ?? {
                stableMessageId, operationId,
                ...(explicitImageIntent ? { intent: explicitImageIntent } : {}),
                reservations: new Map<string, number>(),
                preparations: new Map<string, Promise<string>>(),
                submissionReceipts: new Map<string, {
                    promise: Promise<{ taskId: string }>;
                    count: number;
                    state: 'pending' | 'accepted' | 'unknown';
                }>(),
            };
            let modelHistory: ChatMessage[];
            let turnPageletHandoff: PageletChatHandoffContext | undefined;
            let acceptedPageletHandoffId: string | undefined;
            let previousResult = this.result;
            let runSourceSelection: ReturnType<ConversationPersistence['captureRunSourceSelection']> | undefined;
            let currentUserLineage: InputLineage;
            let persistedUserMessage: ChatMessage = {
                role: 'user',
                content: rawPrompt,
                ...(turnImages.length ? { images: cloneMessageImages(turnImages) } : {}),
                hostProvenance: turn.userProvenance!,
            };
            let acceptedImageTaskId: string | undefined;
            const configuredImageTotal = explicitImageIntent?.generationOptions
                && (explicitImageIntent.textSource || explicitImageIntent.promptOrigin
                    || explicitImageIntent.promptLineage || explicitImageIntent.reusePreparedPrompt)
                ? explicitImageIntent.generationOptions.count : undefined;
            const acceptedImageCounts = new Map<string, number>();
            const requestReview: OperationsRequestReviewState = {
                session: null, runId: null, discarded: false, discard: null,
            };
            for (const liveReview of this.operationsReviewSessions.values()) liveReview.refresh?.();
            let sawLegacyPartialFailure = false;
            let responseContent = '';
            const isUiTurnVisible = () => isCurrentSession()
                && this.activeTurnId === turnId
                && Boolean(turn.userMessage?.messageDiv.parentElement);
            imageOperationByTurn.set(turn.id, imageOperationRecord);

            turn.userMessage = createMessageElement(
                { role: 'user', content: prompt, images: turnImages, hostProvenance: turn.userProvenance },
                { animate: true, skipInitialRender: true, sourcePath: turnSourcePath },
            );
            void renderMarkdownInto(turn.userMessage, prompt, isUiTurnVisible, { forceScroll: true });
            if (sentDraft) textArea.value = '';
            renderImageDraft();
            hideComposerHint();
            setHistoryDeleteButtonsDisabled(true);
            syncComposerControls();
            turn.assistantMessage = createMessageElement(
                { role: 'assistant', content: '', hostProvenance: { version: 1,
                    messageId: `${turn.userProvenance!.messageId}-assistant`, kind: 'ai_draft' } },
                {
                    isLive: isLiveTurn,
                    animate: true,
                    showAssistantLoader: true,
                    skipInitialRender: true,
                    sourcePath: turnSourcePath,
                },
            );
            debugRenderedTurns.set(turn.assistantMessage, turn);
            turn.statusView = createThinkingStatusView(turn);
            turn.statusView.summaryEl.setText(thinkingT('plugin.chat.thinking.preparing'));
            upsertThinkingActivity(turn, {
                key: `chat:${turn.id}:preparation`,
                kind: 'phase',
                title: thinkingT('plugin.chat.thinking.preparing'),
                status: 'active',
                executionKind: 'preparation',
            });
            if (turn.userProvenance?.messageId) {
                imageTaskMessageTargets.set(turn.userProvenance.messageId, {
                    parent: turn.assistantMessage.messageDiv,
                    before: turn.assistantMessage.actionDiv,
                    rendered: turn.assistantMessage,
                });
                void loadImageTaskCards();
            }

            try {
                await refreshOperationsHistoryState();
                await refreshWritingHistoryState();
                await refreshGhostHistoryState();
                if (imageGeneration && historyConversationId) {
                    try {
                        for (const task of await imageGeneration.list(historyConversationId)) await refreshImageHistoryState(task);
                    } catch (error) { this.host.log('Could not refresh image history state', error); }
                    if (!isCurrentSession() || this.conversationPersistence.activeConversationId !== historyConversationId) {
                        throw new DOMException('Chat context changed during preparation', 'AbortError');
                    }
                }
                if (controller.signal.aborted) throw new DOMException('Aborted', 'AbortError');
                modelHistory = this.chatHistory.map((message) => ({ ...message }));
                turnPageletHandoff = this.pendingPageletHandoff ?? undefined;
                previousResult = this.result;
                // Capture before the first persistence/lease await. Later scope edits belong to the next run.
                runSourceSelection = this.conversationPersistence.captureRunSourceSelection(stableMessageId);
                turn.runSourceSelection = runSourceSelection;
                currentUserLineage = completeInputLineage([{ kind: 'user-text', messageId: stableMessageId },
                    ...turnImages.map(image => ({ kind: 'attachment' as const,
                        ownerMessageId: stableMessageId, ref: { ...image.ref } }))]);
                const imageLineageSources = [
                    currentUserLineage,
                    explicitImageIntent?.textSource?.inputLineage,
                    explicitImageIntent?.promptOrigin?.inputLineage,
                    explicitImageIntent?.promptLineage,
                ].filter((lineage): lineage is InputLineage => lineage !== undefined);
                const imageFirstRequestLineage = explicitImageIntent
                    && (explicitImageIntent.textSource || explicitImageIntent.promptOrigin
                        || explicitImageIntent.promptLineage)
                    ? unionInputLineages(...imageLineageSources)
                    : undefined;
                persistedUserMessage = {
                    role: 'user', content: rawPrompt,
                    inputLineage: imageFirstRequestLineage ?? currentUserLineage,
                    runSourceSelection,
                    ...(turnImages.length ? { images: cloneMessageImages(turnImages) } : {}),
                    ...(explicitWritingIntent ? { writingAction: { kind: 'writing' as const,
                        ...((writingSelectedParent ?? writingParent)?.id
                            ? { parentVersionId: (writingSelectedParent ?? writingParent)!.id } : {}) } } : {}),
                    hostProvenance: turn.userProvenance!,
                };
                await this.conversationPersistence.persistRunningTurn(
                    rawPrompt,
                    stableMessageId,
                    persistedUserMessage,
                    createThinkingExecutionSummary(turn),
                );

                const handleStatus = (status: ChatAgentStatus) => {
                    if (!acceptingStreamEvents || !isLiveTurn()) return;
                    if (turn.canonicalLifecycle.active) return;
                    renderAgentStatus(turn, status);
                };
                const handleProviderReasoning = (chunk: string) => {
                    if (!acceptingStreamEvents || !isLiveTurn()) return;
                    if (turn.canonicalLifecycle.active) return;
                    appendProviderReasoning(turn, chunk);
                };
                const handleTurnMetadata = (metadata: ChatTurnMemoryMetadata) => {
                    if (!acceptingStreamEvents || !isLiveTurn()) return;
                    if (metadata.availableInsightMentions) turn.availableInsightMentions = metadata.availableInsightMentions;
                    if (metadata.acceptedPageletHandoffId === turnPageletHandoff?.id) {
                        acceptedPageletHandoffId = metadata.acceptedPageletHandoffId;
                        const attachment = clonePageletChatAttachment(metadata.acceptedPageletAttachment);
                        if (attachment && attachment.handoff.id === turnPageletHandoff?.id
                            && attachment.userMessageId === stableMessageId
                            && attachment.conversationId === conversationIdForMemoryActions) {
                            acceptedPageletAttachments.set(turn, attachment);
                        }
                    }
                    if (turn.canonicalLifecycle.active) return;
                    turn.memoryMetadata = metadata;
                    addContextUsedItems(turn, metadata.contextUsed ?? []);
                    if (turn.assistantMessage) {
                        turn.assistantMessage.memoryMetadata = metadata;
                    }
                };
                const updateResponseContent = (content: string) => {
                    responseContent = content;
                    if (!turn.assistantMessage) {
                        turn.assistantMessage = createMessageElement(
                            { role: 'assistant', content: responseContent },
                            {
                                animate: true,
                                isLive: isLiveTurn,
                                memoryMetadata: turn.memoryMetadata,
                                skipInitialRender: true,
                                sourcePath: turnSourcePath,
                            },
                        );
                    } else {
                        turn.assistantMessage.memoryMetadata = turn.memoryMetadata;
                    }
                    debugRenderedTurns.set(turn.assistantMessage, turn);
                    const visible = bindAgentInsightMentions(responseContent, turn.availableInsightMentions ?? []);
                    renderLiveMarkdownInto(turn.assistantMessage, visible.text, isLiveTurn);
                };

                // Existing image conversations can be reopened after upgrading,
                // without using either add-image entry point first.
                const chatSupportsImages = this.chatService.getImageCapability?.() !== 'unsupported';
                if (chatSupportsImages && (turnImages.length || turn.writingMaterials?.length || modelHistory.some((message) => message.images?.length))) {
                    await showImageProviderNotice(isLiveTurn);
                    if (!isLiveTurn()) throw new DOMException('Cancelled', 'AbortError');
                }
                const conversationIdForMemoryActions = this.conversationPersistence.activeConversationId
                    ?? await this.conversationPersistence.reserveConversationId(prompt);
                imageTasksConversationId = conversationIdForMemoryActions;
                const commandInvocation: PaAgentCommandInvocation | undefined = !conversationIdForMemoryActions
                    ? undefined
                    : ghostCommand !== null
                        ? {
                            definition: paAgentGhostCommandDefinition,
                            conversationId: conversationIdForMemoryActions,
                            stableMessageId,
                            activation: { kind: 'typed-token', token: '@blog2ghost' },
                        }
                        : explicitImageIntent
                            ? {
                                definition: paAgentCreateImageCommandDefinition,
                                conversationId: conversationIdForMemoryActions,
                                stableMessageId,
                                activation: commandPrompt !== null
                                    ? { kind: 'typed-token', token: '@CreateImage' }
                                    : { kind: 'composer-action', action: 'create-image' },
                            }
                            : explicitWritingIntent
                                ? {
                                    definition: paAgentWritingCommandDefinition,
                                    conversationId: conversationIdForMemoryActions,
                                    stableMessageId,
                                    activation: writingCommandPrompt !== null
                                        ? { kind: 'typed-token', token: '@Writing' }
                                        : { kind: 'composer-action', action: 'writing' },
                                }
                                : undefined;
                let writingContextHost: import('../ai-services/pa-agent-runtime').PaAgentRunOptions['writingContextHost'];
                const writingHistoryHost = this.host.writingVersions
                    ? await this.conversationPersistence.prepareWritingHistory(this.host.writingVersions, {
                        isCurrent: isSameTurn, signal: controller.signal,
                    }) : undefined;
                const imageStatus: import('../ai-services/pa-agent-runtime').PaAgentRunOptions['imageStatus'] =
                    imageGeneration && conversationIdForMemoryActions ? {
                        conversationId: conversationIdForMemoryActions,
                        read: (input, signal) => imageGeneration.readStatus(input, {
                            conversationId: conversationIdForMemoryActions,
                            isCurrent: () => isSameTurn() && this.host.imageGenerationService === imageGeneration,
                            canReadTask: task => task.conversationId === conversationIdForMemoryActions,
                            canQueryProvider: () => isSameTurn() && this.host.imageGenerationService === imageGeneration,
                            signal,
                        }),
                    } : undefined;
                const operationsStatus = conversationIdForMemoryActions
                    ? {
                        conversationId: conversationIdForMemoryActions,
                        read: async (
                            input: { intentId: string },
                            signal?: AbortSignal,
                        ): Promise<OperationsStatusObservation> => {
                            if (controller.signal.aborted || signal?.aborted || !isLiveTurn()) {
                                return { intentId: input.intentId, available: false, reason: 'not_visible' };
                            }
                            const entriesSnapshot = timelineEntries;
                            const currentStates = persistCanonicalTurnFromLifecycle(turn, '')?.actionStates ?? [];
                            const visibleStates = entriesSnapshot
                                .flatMap(entry => entry.kind === 'history'
                                    ? entry.assistant.actionStates ?? entry.assistant.canonicalTurn?.actionStates ?? []
                                    : [])
                                .concat(currentStates)
                                .filter(state => state.owner === 'operations' && state.operationId === input.intentId);
                            const visibleOrigins = new Map(visibleStates.map(state => [
                                JSON.stringify([state.origin.runId, state.origin.turnId, state.origin.assistantId]),
                                state.origin,
                            ]));
                            const [sourceOrigin] = visibleOrigins.values();
                            if (!sourceOrigin || visibleOrigins.size !== 1) {
                                return { intentId: input.intentId, available: false, reason: 'not_visible' };
                            }
                            const sourceLifetime = await this.conversationPersistence.captureOperationsSourceLifetime(
                                conversationIdForMemoryActions,
                                signal,
                            );
                            if (!sourceLifetime
                                || !sourceLifetime()
                                || timelineEntries !== entriesSnapshot
                                || !isLiveTurn()) {
                                return { intentId: input.intentId, available: false, reason: 'owner_unavailable' };
                            }
                            return this.chatService.getVisibleOperationsStatus(
                                input.intentId,
                                sourceOrigin.runId,
                            );
                        },
                    }
                    : undefined;
                if (nativeWriting) {
                    const versions = this.host.writingVersions;
                    const getAllowedVersionIds = () => [...new Set([
                        ...timelineEntries.flatMap(entry => entry.kind === 'history' && entry.assistant.writingVersionId
                            ? [entry.assistant.writingVersionId] : []),
                        ...(writingSelectedParent ? [writingSelectedParent.id] : []),
                    ])];
                    const candidates = await this.conversationPersistence.prepareWritingCandidates(versions, {
                        getAllowedVersionIds, isCurrent: isSameTurn, signal: controller.signal,
                    });
                    if (!isLiveTurn()) throw new DOMException('Cancelled', 'AbortError');
                    writingContextHost = {
                        conversationId: candidates.conversationId ?? conversationIdForMemoryActions ?? writingRequest!.requestId,
                        candidates: candidates.candidates, versions,
                        selectedParentVersionId: writingSelectedParent?.id,
                        styles: { prepare: (scene, budget) => this.host.prepareWritingStyleForScene!(scene, budget) },
                        isParentCurrent: candidates.isParentCurrent,
                        isParentSourceCurrent: candidates.isParentSourceCurrent,
                        isCurrent: () => isSameTurn() && this.host.writingVersions === versions
                            && (this.conversationPersistence.activeConversationId === candidates.conversationId
                                // Image submission may persist this turn's reserved conversation before the reply ends.
                                || (candidates.conversationId === null && conversationIdForMemoryActions !== null
                                    && this.conversationPersistence.activeConversationId === conversationIdForMemoryActions)),
                    };
                }
                const authorizedImageRefs = new Map<string, ImageRef>();
                for (const image of turnImages) {
                    authorizedImageRefs.set(imageRefToken(image.ref), cloneImageRef(image.ref));
                }
                const availableVersions: string[] = [];
                const priorImageRequests = new Map<string, ImageGenerationTask>();
                if (imageGeneration && conversationIdForMemoryActions) {
                    try {
                        for (const task of await imageGeneration.list(conversationIdForMemoryActions)) {
                            if (task.stableMessageId === stableMessageId) priorImageRequests.set(task.operationId, task);
                            if (!canDeliverImageTask(task)) continue;
                            for (const output of task.outputs) {
                                if (output.saveState !== 'saved' || !output.assetRef) continue;
                                authorizedImageRefs.set(imageRefToken(output.assetRef), cloneImageRef(output.assetRef));
                                const version = await imageGeneration.getVersionForOutput(task.taskId, output.outputId);
                                if (version) availableVersions.push(`${version.versionId}=${imageRefToken(version.assetRef)}`);
                            }
                        }
                    } catch (error) { this.host.log('Could not load generated image references', error); }
                }
                const chosenRefs = explicitImageIntent?.referenceImageRefs.map(imageRefToken) ?? [];
                const ghostPublishing = ghostCommand !== null && conversationIdForMemoryActions
                    ? this.host.createGhostPublishingBinding?.({
                        conversationId: conversationIdForMemoryActions, stableMessageId,
                        userText: rawPrompt, capturedPath: ghostCapturedPath,
                        isCurrent: () => isCurrentSession() && Boolean(turn.assistantMessage?.messageDiv.isConnected),
                        getSourceSelection: () => this.conversationPersistence.captureRunSourceSelection(stableMessageId),
                        onSession: session => {
                            const message = turn.assistantMessage;
                            if (!message || !isCurrentSession() || !message.messageDiv.isConnected) { session.dispose(); return; }
                            const container = message.messageDiv.createDiv({ cls: 'pa-ghost-publishing-card' });
                            message.messageDiv.insertBefore(container, message.actionDiv);
                            const dispose = renderGhostPublishingCard(container, session, (key, params) => t(key, params));
                            ghostSessions.set(stableMessageId, session);
                            const unsubscribeState = session.subscribe(() => {
                                void refreshGhostHistoryState().catch(error => this.host.log('Could not refresh Ghost history state', error));
                            });
                            ghostCardCleanups.add(unsubscribeState);
                            ghostCardCleanups.add(() => { dispose(); container.remove(); });
                        },
                    }) : undefined;
                const reservedImageRequests = imageOperationRecord.reservations ??= new Map<string, number>();
                const preparedImagePromises = imageOperationRecord.preparations ??= new Map<string, Promise<string>>();
                const imageSubmissionReceipts = imageOperationRecord.submissionReceipts ??= new Map();
                for (const task of priorImageRequests.values()) {
                    reservedImageRequests.set(task.operationId, task.request.count);
                    acceptedImageCounts.set(task.operationId, task.request.count);
                    imageOperationRecord.plan ??= { total: task.request.totalCount ?? task.request.count, frozen: true };
                    imageSubmissionReceipts.set(task.operationId, { promise: Promise.resolve({ taskId: task.taskId }),
                        count: task.request.count, state: 'accepted' });
                }
                for (const [id, receipt] of imageSubmissionReceipts) {
                    if (receipt.state === 'accepted') acceptedImageCounts.set(id, receipt.count);
                }
                const createImage: CreateImageHostBinding | undefined = imageGeneration && conversationIdForMemoryActions ? {
                    conversationId: conversationIdForMemoryActions,
                    stableMessageId,
                    operationId,
                    resolveImageNoteSource: async (input, guard, signal) => {
                        const selected = explicitImageIntent?.textSource;
                        if (selected) {
                            if (input.sourceNotePath && input.sourceNotePath !== selected.path) {
                                throw new ImagePreacceptError('source_conflict');
                            }
                            if (!guard || guard.isNoteDomainAllowed?.() !== true || !guard.isPathAllowed(selected.path)) {
                                throw new ImagePreacceptError('source_changed', 'stale');
                            }
                            return selected;
                        }
                        if (!input.sourceNotePath) return undefined;
                        if (!this.host.resolveImageNoteSource) throw new ImagePreacceptError('source_unavailable');
                        return await this.host.resolveImageNoteSource(input.sourceNotePath, guard, signal);
                    },
                    resolveRequestLineage: (_input, agentRequestLineage) => (
                        explicitImageIntent?.textSource || explicitImageIntent?.promptOrigin
                            || explicitImageIntent?.promptLineage
                            ? imageFirstRequestLineage
                            : agentRequestLineage
                    ),
                    submit: async (input: CreateImageToolInput, isSourceCurrent?: () => boolean,
                        agentRequestLineage?: InputLineage,
                        durableImageSourceCurrent?: () => boolean,
                        runtime?: CreateImageHostRuntime, source?: Parameters<CreateImageHostBinding['submit']>[5]) => {
                        const index = input.subrequestIndex ?? 1;
                        const requestOperationId = imageSubrequestOperationId(operationId, index);
                        const priorTask = priorImageRequests.get(requestOperationId);
                        if (priorTask) {
                            imageOperationRecord.plan ??= { total: priorTask.request.totalCount ?? priorTask.request.count, frozen: true };
                            reservedImageRequests.set(requestOperationId, priorTask.request.count);
                            acceptedImageCounts.set(requestOperationId, priorTask.request.count);
                            return { taskId: priorTask.taskId };
                        }
                        const retained = imageSubmissionReceipts.get(requestOperationId);
                        if (retained) {
                            const accepted = await retained.promise;
                            acceptedImageTaskId = accepted.taskId;
                            acceptedImageCounts.set(requestOperationId, retained.count);
                            return accepted;
                        }
                        if ([...imageSubmissionReceipts.values()].some(receipt => receipt.state === 'unknown'
                            || (retryImageOperation && receipt.state === 'pending'))) {
                            throw new ImagePreacceptError('operation_unresolved', 'needs_user');
                        }
                        if (!isLiveTurn() || !imageGeneration) throw new ImagePreacceptError('source_changed', 'stale');
                        const frozenImageConnection = this.host.captureImageGenerationConnection?.() ?? null;
                        const frozenImageIdentity = frozenImageConnection ? imageGenerationConnectionIdentity(frozenImageConnection) : null;
                        const maximumCount = imageCountLimit(frozenImageConnection);
                        const count = input.count;
                        const total = input.totalCount ?? imageOperationRecord.plan?.total ?? configuredImageTotal ?? count;
                        if (!Number.isSafeInteger(count) || count < 1 || count > maximumCount) {
                            throw new ImagePreacceptError(count > maximumCount ? 'count_exceeds_provider_limit' : 'invalid_request');
                        }
                        if (!Number.isSafeInteger(total) || total < 1 || total > maximumCount || index > total
                            || (configuredImageTotal !== undefined && total !== configuredImageTotal)) {
                            throw new ImagePreacceptError('plan_conflict');
                        }
                        if (imageOperationRecord.plan && imageOperationRecord.plan.total !== total
                            && reservedImageRequests.size > 0) throw new ImagePreacceptError('plan_conflict');
                        const reservedCount = [...reservedImageRequests.values()].reduce((sum, value) => sum + value, 0);
                        if (reservedCount + count > total) throw new ImagePreacceptError('plan_conflict');
                        if (explicitImageIntent?.operation && input.operation !== explicitImageIntent.operation) {
                            throw new ImagePreacceptError('invalid_inputs');
                        }
                        let requestedRefs = input.referenceImageRefs;
                        if (explicitImageIntent?.operation && chosenRefs.length && requestedRefs.length === 0) requestedRefs = chosenRefs;
                        if (explicitImageIntent?.operation && chosenRefs.length && (requestedRefs.length !== chosenRefs.length
                            || requestedRefs.some((ref, offset) => ref !== chosenRefs[offset]))) {
                            throw new ImagePreacceptError('invalid_inputs');
                        }
                        const inputRefs = requestedRefs.map(token => {
                            const ref = authorizedImageRefs.get(token);
                            if (!ref) throw new ImagePreacceptError('invalid_inputs');
                            return cloneImageRef(ref);
                        });
                        if ((input.operation === 'generate' && inputRefs.length)
                            || (input.operation !== 'generate' && !inputRefs.length)) throw new ImagePreacceptError('invalid_inputs');
                        imageOperationRecord.plan = { total, frozen: true };
                        reservedImageRequests.set(requestOperationId, count);
                        let enteredService = false;
                        try {
                            const imageConnectionIsCurrent = () => {
                                const current = this.host.captureImageGenerationConnection?.() ?? null;
                                return current ? imageGenerationConnectionIdentity(current) === frozenImageIdentity
                                    : frozenImageIdentity === null;
                            };
                            const textSource = source?.textSource ?? explicitImageIntent?.textSource;
                            const promptOrigin = explicitImageIntent?.promptOrigin;
                            const sourceBased = textSource || promptOrigin || explicitImageIntent?.promptLineage
                                || explicitImageIntent?.reusePreparedPrompt;
                            const options = sourceBased
                                ? explicitImageIntent?.generationOptions ?? this.sourceImageGenerationOptions() : undefined;
                            const model = options?.model ?? frozenImageConnection?.model
                                ?? this.host.getImageGenerationOptions?.().model ?? 'wan2.7-image';
                            if (!isImageModelSupported(model, frozenImageConnection)) {
                                throw new Error('image_generation:invalid_model');
                            }
                            const requestLineage = agentRequestLineage ?? (
                                textSource || promptOrigin || explicitImageIntent?.promptLineage
                                    ? imageFirstRequestLineage : undefined);
                            const parentVersionId = explicitImageIntent?.parentVersionId ?? input.parentVersionId;
                            if (explicitImageIntent?.parentVersionId && input.parentVersionId
                                && input.parentVersionId !== explicitImageIntent.parentVersionId) {
                                throw new ImagePreacceptError('invalid_inputs');
                            }
                            if (parentVersionId) {
                                const parent = await imageGeneration.getVersion(parentVersionId);
                                const parentTask = parent ? await imageGeneration.get(parent.taskId) : null;
                                if (!parent || parentTask?.conversationId !== conversationIdForMemoryActions
                                    || parentTask.deliverySuppressed
                                    || !inputRefs.some(ref => imageRefToken(ref) === imageRefToken(parent.assetRef))) {
                                    throw new ImagePreacceptError(explicitImageIntent?.parentVersionId ? 'source_changed' : 'invalid_inputs',
                                        explicitImageIntent?.parentVersionId ? 'stale' : 'correct_input');
                                }
                            }
                            if (!isLiveTurn()) throw new Error('Image request is no longer current.');
                            const confirmFirstUse = textSource && this.host.confirmFeaturedImageTextPreparationFirstUse
                                ? this.host.confirmFeaturedImageTextPreparationFirstUse
                                : this.host.confirmImageGenerationFirstUse;
                            if (confirmFirstUse && !await confirmFirstUse()) {
                                throw new DOMException('Cancelled', 'AbortError');
                            }
                            if (!isLiveTurn()) throw new Error('Image request is no longer current.');
                            const durableConversationId = await this.conversationPersistence.ensureConversationForImageRequest(prompt);
                            if (durableConversationId !== conversationIdForMemoryActions || !isLiveTurn()) {
                                throw new Error('Image conversation is unavailable.');
                            }
                            if (!imageConnectionIsCurrent()) {
                                throw new Error('image_generation:connection_changed');
                            }
                            const sourceStillCurrent = () => isLiveTurn()
                                && durableImageSourceCurrent?.() !== false
                                && (!textSource || this.host.isImageTextSourceCurrent?.(textSource) !== false)
                                && (!promptOrigin || this.host.isImagePromptOriginCurrent?.(promptOrigin) !== false)
                                && isSourceCurrent?.() !== false;
                            const acceptedSourceStillCurrent = textSource
                                ? () => durableImageSourceCurrent?.() !== false
                                    && this.host.isImageTextSourceCurrent?.(textSource) !== false
                                : promptOrigin
                                    ? () => durableImageSourceCurrent?.() !== false
                                        && this.host.isImagePromptOriginCurrent?.(promptOrigin) !== false
                                    : () => durableImageSourceCurrent?.() !== false;
                            if (!sourceStillCurrent()) throw new Error('Image prompt sources changed.');
                            let submittedPrompt = input.prompt;
                            if (textSource) {
                                try {
                                    await this.host.verifyImageTextSource?.(textSource, 'before-send');
                                } catch (error) {
                                    throw new ImagePreacceptError('source_changed', 'stale', { cause: error });
                                }
                                if (!sourceStillCurrent()) throw new ImagePreacceptError('source_changed', 'stale');
                                if (!this.host.prepareFeaturedImagePrompt) {
                                    throw new Error('Image prompt preparation is unavailable.');
                                }
                                const preparation = preparedImagePromises.get(requestOperationId) ?? this.host.prepareFeaturedImagePrompt({
                                    sourceText: textSource.text,
                                    userRequest: sourceUserRequest,
                                    ...(count === 1 && total > 1 ? {
                                        imageOrdinal: index, imageTotal: total,
                                    } : {}),
                                    signal: controller.signal,
                                    isSourceCurrent: sourceStillCurrent,
                                }, runtime);
                                preparedImagePromises.set(requestOperationId, preparation);
                                submittedPrompt = await preparation;
                                if (!isLiveTurn() || !sourceStillCurrent()) {
                                    throw new Error('Image request is no longer current.');
                                }
                                if (!imageConnectionIsCurrent()) {
                                    throw new Error('image_generation:connection_changed');
                                }
                            } else if (explicitImageIntent?.reusePreparedPrompt && explicitImageIntent.preparedPrompt) {
                                submittedPrompt = explicitImageIntent.preparedPrompt;
                            }
                            enteredService = true;
                            const acceptedReceipt = imageGeneration.submit({ conversationId: durableConversationId,
                                stableMessageId, operationId: requestOperationId, userPrompt: prompt, submittedPrompt,
                                operation: input.operation, count, totalCount: total, countExplicitlyAuthorized: true,
                                inputRefs, ...(parentVersionId ? { parentVersionId } : {}),
                                model,
                                ...(textSource ? {
                                    promptOrigin: {
                                        kind: textSource.kind,
                                        displayName: textSource.displayName,
                                        path: textSource.path,
                                        ...(textSource.selection ? { selection: { ...textSource.selection } } : {}),
                                        inputLineage: textSource.inputLineage,
                                        ...(sourceUserPromptIsDefault ? { defaultUserPrompt: true } : {}),
                                    },
                                    countExplicitlyAuthorized: true,
                                    attachmentPathHint: options?.attachmentPathHint,
                                } : explicitImageIntent?.promptOrigin || explicitImageIntent?.promptLineage ? {
                                    promptOrigin: explicitImageIntent.promptOrigin,
                                    countExplicitlyAuthorized: true,
                                    attachmentPathHint: options?.attachmentPathHint,
                                } : {}),
                                inputLineage: requestLineage,
                                ...(requestLineage || durableImageSourceCurrent
                                    ? { isSourceCurrent: acceptedSourceStillCurrent } : {}) });
                            const entry = { promise: acceptedReceipt, count, state: 'pending' as 'pending' | 'accepted' | 'unknown' };
                            imageSubmissionReceipts.set(requestOperationId, entry);
                            let accepted: { taskId: string };
                            try {
                                accepted = await acceptedReceipt;
                                if (!accepted?.taskId) throw new Error('Image task receipt missing.');
                                entry.state = 'accepted';
                            } catch (error) {
                                entry.state = 'unknown';
                                if (error instanceof ImagePreacceptError && imageSubmissionReceipts.get(requestOperationId) === entry) {
                                    imageSubmissionReceipts.delete(requestOperationId);
                                }
                                throw error;
                            }
                            acceptedImageTaskId = accepted.taskId;
                            acceptedImageCounts.set(requestOperationId, count);
                            const operation = imageOperationByTurn.get(turn.id);
                            if (operation) operation.taskIds = [...new Set([...(operation.taskIds ?? []), accepted.taskId])];
                            return accepted;
                        } catch (error) {
                            if (!enteredService || error instanceof ImagePreacceptError) {
                                reservedImageRequests.delete(requestOperationId);
                                preparedImagePromises.delete(requestOperationId);
                                if (error instanceof ImagePreacceptError) throw error;
                                if (error instanceof DOMException && error.name === 'AbortError') {
                                    throw new ImagePreacceptError('cancelled', 'needs_user', { cause: error });
                                }
                                throw new ImagePreacceptError('preparation_failed', 'needs_user', { cause: error });
                            }
                            throw error;
                        }
                    },
                } : undefined;
                const imageInstructions = imageGeneration && conversationIdForMemoryActions
                    ? `\n\nImage creation capability: use create_image only when the user asks to create or edit an image. Available image ref tokens: ${[...authorizedImageRefs.keys()].join(', ') || 'none'}. Available generated versions: ${availableVersions.join(', ') || 'none'}. Refs identify only authorized current-user images and this conversation's saved generations. ${chatSupportsImages ? 'Only this request\'s attached image pixels were sent to the Chat model.' : 'The Chat model has not received image pixels. If the user asks what an attached image shows, explain that you cannot view it; do not guess its content.'} For edits, use the exact parent version when available. Discussion or prompt writing may finish without generation. An explicit source control remains binding.`
                    : '';
                const selectedInstruction = explicitImageIntent
                    ? `\n\n@CreateImage selected. Interpret the current request; discussion or prompt writing may finish without generation. Choose operation and authorized references from the request.${explicitImageIntent.operation ? ` The actual selected action fixes operation ${explicitImageIntent.operation} and referenceImageRefs ${JSON.stringify(chosenRefs)}.` : ''}${explicitImageIntent.parentVersionId ? ` Fixed parentVersionId ${explicitImageIntent.parentVersionId}.` : ''}${explicitImageIntent.textSource ? ' The exact text source is bound host-side; the Host prepares the submitted description. Do not read or widen it.' : ' For a note-based image, locate the requested note and pass sourceNotePath. A source control is optional; clarify genuinely ambiguous notes.'}${configuredImageTotal !== undefined ? ` The actual source options fix totalCount ${configuredImageTotal}; clarify conflicts before execution.` : ''} Default to one image; interpret explicit multi-image requests. For a shared description use count; for distinct descriptions use separate subrequestIndex with a consistent totalCount. Preserve each requested description and do not choose extra paid results. Keep the acknowledgement brief.`
                    : '';
                if (explicitImageIntent && !createImage) throw new Error('Image creation is unavailable.');
                const ghostInstructions = ghostPublishing
                    ? '\n\n@blog2ghost is explicitly selected. Interpret the target from the full request, including exclusions and descriptive references, then submit one structurally verifiable path or unique name; the locator need not appear verbatim in the user text. Omit both locators only when the selected target is the Host-captured current note. Correct a Host-reported not-started target error within the authorized scope, and ask only when the intended note remains genuinely ambiguous; do not treat a permission or source rejection as a target correction. Discussion or diagnosis may end without a domain call. One Host-bound preparation operation may include target-correction attempts. Never rewrite the article, submit text, supply remote IDs or claim publication. A draft or restoration preview is prepared; only verified Host facts report whether preview checks passed. Ghost may already have saved, updated, or reused a draft and may have uploaded required media; do not infer which effect occurred. Verified Host operation/card facts own preview checks and final confirmation; first publication is completed in Ghost. Never invent a card or replay an unknown preparation.'
                    : '';
                const commandGuidance = `${imageInstructions}${selectedInstruction}${ghostInstructions}` || undefined;
                const legacyWritingLineage = turn.writingParent && runSourceSelection && this.host.writingVersions
                    ? await resolveWritingVersionInputLineage(turn.writingParent,
                        id => this.host.writingVersions!.get(id)) : undefined;
                if (!isLiveTurn()) throw new DOMException('Cancelled', 'AbortError');
                await this.chatService.streamLLM(
                    prompt,
                    (chunk) => {
                        if (!acceptingStreamEvents || !isLiveTurn()) return;
                        if (turn.canonicalLifecycle.active) return;
                        updateResponseContent(chunk);
                    },
                    controller.signal,
                    chatSupportsImages ? modelHistory : modelHistory.map(message => ({ ...message, images: undefined })),
                    {
                        memoryMode: "auto",
                        userText: rawPrompt,
                        inputLineage: imageFirstRequestLineage,
                        runSourceSelection,
                        conversationId: conversationIdForMemoryActions ?? undefined,
                        commandInvocation,
                        commandGuidance,
                        images: chatSupportsImages ? turnImages : [],
                        createImage,
                        ghostPublishing,
                        imageAssetService: this.host.imageAssetService,
                        writingRequest,
                        writingContextHost,
                        writingHistoryHost,
                        imageStatus,
                        operationsStatus,
                        writingOutputProtocol: nativeWriting ? 'native' : undefined,
                        writingContext: turn.writingParent ? {
                            parentVersionId: turn.writingParent.id, text: turn.writingParent.text,
                            textHash: turn.writingParent.textHash, associatedImages: turn.writingParent.associatedImages,
                            ...(legacyWritingLineage ? { inputLineage: legacyWritingLineage } : {}),
                        } : undefined,
                        writingMaterialContext: turn.writingMaterialContext,
                        pageletHandoff: turnPageletHandoff ?? undefined,
                        onContextUsage: handleContextUsageEvent,
                        onOperationsIntentStaged: (intent) => {
                            if (!acceptingStreamEvents || !isLiveTurn()) return;
                            // Host-owned identity comes first: only the current
                            // canonical user run may enter this turn's action
                            // persistence or request card. Foreign/old staged
                            // events never register observers here.
                            if (!turn.canonicalLifecycle.runId
                                || turn.canonicalLifecycle.runId !== intent.runId) return;
                            if (!turn.assistantMessage) updateResponseContent(responseContent);
                            const prepared = persistCanonicalTurnFromLifecycle(turn, responseContent);
                            // The retained snapshot may still project the last ended turn;
                            // a new intent must belong to the active model turn.
                            if (intent.mode === 'apply' && prepared?.runId === intent.runId
                                && turn.canonicalLifecycle.currentTurnId === intent.turnId
                                && !prepared.actionStates?.some(state => state.owner === 'operations' && state.operationId === intent.id)) {
                                const call = intent.operations[0];
                                const directAssistant = [...turn.canonicalLifecycle.messages].reverse().find(message => message.role === 'assistant'
                                    && message.content.some(part => part.type === 'toolCall' && part.id === call?.toolCallId
                                        && part.name === call.name));
                                // SDK children keep their own call/intent identity. The Host supplies
                                // the real canonical parent and the child's admitted read ancestry.
                                const parent = intent.hostParentBinding;
                                const assistant = directAssistant ?? (parent
                                    ? turn.canonicalLifecycle.messages.find(message => message.role === 'assistant'
                                        && message.id === parent.parentAssistantId
                                        && message.content.some(part => part.type === 'toolCall'
                                            && part.id === parent.parentToolCallId && part.name === 'execute_obsidian_code'))
                                    : undefined);
                                const lineage = cloneInputLineage(directAssistant?.inputLineage ?? intent.inputLineage);
                                if (assistant && lineage && call) {
                                    prepared.actionStates = cloneActionStates([...(prepared.actionStates ?? []), {
                                        schemaVersion: 1, owner: 'operations', operationId: intent.id, phase: 'pending', revision: 0,
                                        origin: { runId: intent.runId, turnId: prepared.turnId, assistantId: assistant.id,
                                            callId: call.toolCallId, resultId: `operations_prepare_${intent.id}` },
                                        inputLineage: lineage, receipt: { kind: 'operations-staged', intentId: intent.id },
                                    }]);
                                }
                            }
                            if (conversationIdForMemoryActions && intent.mode === 'apply') {
                                const conversationId = conversationIdForMemoryActions;
                                const persistence = this.conversationPersistence;
                                const service = this.chatService;
                                service.registerOperationsContextPersistence(intent.id, async (execution, undoResults) => {
                                    const refresh = (states: PaAgentActionState[]) => states.map(state => execution
                                            ? applyOperationsExecutionResult(state, execution) ?? state
                                            : undoResults
                                                ? undoResults.reduce((current, result) =>
                                                    applyOperationsUndoResult(current, result, false) ?? current, state)
                                                : service.refreshOperationsActionState(state));
                                    if (await persistence.updateActionStatesForOperation(
                                        conversationId, intent.runId, 'operations', intent.id, refresh)) return;
                                    const states = persistCanonicalTurnFromLifecycle(turn, '')?.actionStates ?? [];
                                    if (!states.some(state => state.owner === 'operations' && state.operationId === intent.id
                                        && state.origin.runId === intent.runId)
                                        || !await persistence.persistRunningActionStates(conversationId, stableMessageId, states)) {
                                        throw new Error('The original running Operations request is unavailable.');
                                    }
                                    if (!await persistence.updateActionStatesForOperation(
                                        conversationId, intent.runId, 'operations', intent.id, refresh)) {
                                        throw new Error('The original Operations action binding is unavailable.');
                                    }
                                });
                            }
                            if (turn.assistantMessage) {
                                upsertRequestOperationsCard(requestReview, turn.assistantMessage, intent);
                            }
                        },
                        onDebugReference: reference => {
                            if (!acceptingStreamEvents || !isLiveTurn()) return;
                            turn.debugCaptureId = reference.captureId;
                            if (reference.nodeId === undefined || reference.messageId === undefined) return;
                            turn.debugNodeRefs.set(`reasoning:${reference.messageId}`, {
                                captureId: reference.captureId,
                                nodeId: reference.nodeId,
                                turnId: reference.turnId,
                                messageId: reference.messageId,
                                kind: 'reasoning',
                            });
                        },
                        onLifecycleEvent: (event) => {
                            if (!acceptingStreamEvents) return;
                            if (!isLiveTurn() && isSameTurn() && controller.signal.aborted
                                && event.runId === turn.canonicalLifecycle.runId
                                && (event.type === 'turn_end' || event.type === 'agent_end' || event.type === 'tool_execution_end')) {
                                if (event.type === 'tool_execution_end') {
                                    if (isCancelledToolTerminal(turn, event)) updateToolActivity(turn, event);
                                    return;
                                }
                                // Retain terminal status only; cancelled callbacks
                                // cannot append text, tool results or source metadata.
                                recordUserCancellation(turn, event.type === 'turn_end' ? event.turnId : undefined);
                                return;
                            }
                            handleCanonicalLifecycleEvent(
                                turn,
                                event,
                                writingRequest && !nativeWriting ? () => undefined : updateResponseContent,
                                isLiveTurn,
                            );
                        },
                        onCommittedFinalText: snapshot => {
                            if (!acceptingStreamEvents || !isLiveTurn() || responseContent === snapshot) return;
                            updateResponseContent(snapshot);
                        },
                        onStatus: handleStatus,
                        onReasoningChunk: handleProviderReasoning,
                        onTurnMetadata: handleTurnMetadata,
                        onEvent: (event) => {
                            if (!acceptingStreamEvents) return;
                            if (event.kind === 'writing-preview') {
                                if (!isLiveTurn() || event.requestId !== writingRequest?.requestId) return;
                                turn.writingRequestId = event.requestId;
                                updateResponseContent(event.text);
                                return;
                            }
                            if (event.kind === 'writing-artifact') {
                                if (!isLiveTurn() || event.requestId !== writingRequest?.requestId) return;
                                turn.writingRequestId = event.requestId;
                                turn.writingMaterials = cloneMessageImages(event.associatedImages ?? turn.writingMaterials ?? []);
                                turn.writingArtifact = { ...event,
                                    styleRevisionIds: event.styleRevisionIds ? [...event.styleRevisionIds] : undefined,
                                    ...(event.generationInput
                                        ? { generationInput: cloneGenerationInputSnapshot(event.generationInput) } : {}),
                                    ...(event.writingContext ? { writingContext: { ...event.writingContext,
                                        ...(event.writingContext.scene ? { scene: { ...event.writingContext.scene } } : {}) } } : {}),
                                };
                                // The chat reply includes ordinary explanation;
                                // version creation below still uses exact body only.
                                updateResponseContent(event.preamble ? `${event.preamble}\n\n${event.body}` : event.body);
                                return;
                            }
                            if (event.kind === 'writing-recovery') {
                                if (!isSameTurn() || event.requestId !== writingRequest?.requestId) return;
                                turn.writingRequestId = event.requestId;
                                turn.writingRecoverySourceCurrent = event.isSourceCurrent;
                                turn.writingRecoveryGenerationInput = event.generationInput
                                    ? cloneGenerationInputSnapshot(event.generationInput) : undefined;
                                turn.writingMaterials = cloneMessageImages(event.associatedImages ?? turn.writingMaterials ?? []);
                                turn.writingRecovery = { requestId: event.requestId, messageId: event.messageId,
                                    ...(event.writingContext?.parentVersionId ? { parentVersionId: event.writingContext.parentVersionId } : {}),
                                    ...(event.writingContext?.scene ? { scene: { ...event.writingContext.scene } } : {}),
                                    rawText: event.rawText, reason: event.reason };
                                turn.writingRecoveryText = event.reason === 'source_changed'
                                    ? t('plugin.chat.writing.sourceChangedHint')
                                    : event.previewText || t('plugin.chat.writing.recoveryHint');
                                sawLegacyPartialFailure = true;
                                delete turn.writingArtifact;
                                if (isLiveTurn()) updateResponseContent(turn.writingRecoveryText);
                                return;
                            }
                            if (event.kind === 'partial-output-error' || event.kind === 'aborted') {
                                sawLegacyPartialFailure = true;
                            }
                            if (turn.canonicalLifecycle.active) return;
                            if (event.kind === 'activity') {
                                const status = event.detail?.legacyStatus as ChatAgentStatus | undefined;
                                if (status) handleStatus(status);
                                return;
                            }
                            if (event.kind === 'reasoning-chunk') {
                                handleProviderReasoning(event.chunk);
                                return;
                            }
                            if (event.kind === 'turn-metadata') {
                                handleTurnMetadata(event.metadata);
                                return;
                            }
                            if (event.kind === 'partial-output-error') {
                                if (!isLiveTurn()) return;
                                turn.statusView ??= createThinkingStatusView(turn);
                                const content = t("plugin.chat.terminal.answerStoppedEarly");
                                if (turn.activityDetails[turn.activityDetails.length - 1] !== content) {
                                    turn.activityDetails.push(content);
                                    while (turn.activityDetails.length > 6) {
                                        turn.activityDetails.shift();
                                    }
                                }
                                appendThinkingStatus(turn.statusView, content);
                            }
                        },
                    },
                );

                if (!isLiveTurn()) {
                    requestReview.discard?.();
                    return;
                }
                if (imageOperationRecord.plan && [...acceptedImageCounts.values()].reduce((sum, count) => sum + count, 0) !== imageOperationRecord.plan.total) {
                    throw new Error('image_generation:separate_request_incomplete');
                }
                isFinalizing = true;
                syncComposerControls();
                const finalized = await finalizeSuccessfulTurn(
                    turn,
                    prompt,
                    responseContent,
                    isLiveTurn,
                    sawLegacyPartialFailure,
                );
                const completedPageletTurn = !sawLegacyPartialFailure
                    && (
                        turn.canonicalLifecycle.active
                            ? turn.canonicalLifecycle.terminalStatus === 'completed'
                            : true
                    );
                if (
                    finalized
                    && completedPageletTurn
                    && turnPageletHandoff
                    && acceptedPageletHandoffId === turnPageletHandoff.id
                    && this.pendingPageletHandoff?.id === turnPageletHandoff.id
                ) {
                    this.clearPendingPageletHandoff();
                }

            } catch (error) {
                if (!isSameTurn()) return;
                // Recovery may await rendering and persistence. Close callbacks
                // now, while isSameTurn still permits that recovery to finish.
                acceptingStreamEvents = false;
                if (turn.writingRecovery) {
                    // A terminal failure may retain raw output for explicit recovery,
                    // but can never commit the earlier candidate as a writing version.
                    delete turn.writingArtifact;
                    if (controller.signal.aborted) recordUserCancellation(turn);
                    isFinalizing = true;
                    syncComposerControls();
                    await finalizeSuccessfulTurn(turn, prompt, turn.writingRecoveryText ?? t('plugin.chat.writing.recoveryHint'), isSameTurn, true);
                } else if (error instanceof DOMException && error.name === 'AbortError') {
                    const receivedText = !turn.writingRequestId && controller.signal.aborted
                        ? turn.assistantMessage?.copyContent : undefined;
                    // Stopping Chat does not erase an original prepared or
                    // settled action, even before the parent emits reply text.
                    const hasOwnedActions = persistCanonicalTurnFromLifecycle(turn, '')?.actionStates
                        ?.some(state => state.origin.runId === turn.canonicalLifecycle.runId) === true;
                    if (receivedText || hasOwnedActions) {
                        recordUserCancellation(turn);
                        isFinalizing = true;
                        syncComposerControls();
                        await finalizeSuccessfulTurn(turn, prompt,
                            receivedText || t('plugin.chat.notice.generationCancelled'), isSameTurn, true);
                    } else {
                        const cancellationMessage = t("plugin.chat.notice.generationCancelled");
                        const terminalEntry = createTerminalEntry(turn, stableMessageId, cancellationMessage, 'cancelled');
                        await this.conversationPersistence.persistTerminalTurn({
                            prompt: rawPrompt,
                            runId: stableMessageId,
                            user: persistedUserMessage,
                            content: cancellationMessage,
                            state: 'cancelled',
                            executionSummary: terminalEntry.executionSummary,
                        });
                        this.result = previousResult;
                    }
                } else {
                    const localOverflow = error instanceof PaAgentContextOverflowError || turn.canonicalLifecycle.warnings.some(
                        (warning) => warning.type === 'context_local_overflow',
                    );
                    const providerOverflow = turn.canonicalLifecycle.warnings.some(
                        (warning) => warning.type === 'provider_context_overflow',
                    );
                    const imageError = String(error);
                    const failureMessage = imageError.includes('image_generation:count_exceeds_provider_limit')
                        ? t('plugin.chat.createImage.countTooHigh')
                        : imageError.includes('image_generation:separate_request_incomplete')
                            ? t('plugin.chat.createImage.separateIncomplete', {
                                accepted: [...acceptedImageCounts.values()].reduce((sum, count) => sum + count, 0), count: imageOperationRecord.plan?.total ?? 0 })
                        : imageError.includes('image_generation:connection_unavailable')
                            ? t('plugin.chat.createImage.recovery.connectionUnavailable')
                            : imageError.includes('image_generation:credential_unavailable')
                                ? t('plugin.chat.createImage.recovery.credentialUnavailable')
                        : providerOverflow ? t('plugin.chat.formatter.warningProviderContextTooLongDetail')
                        : localOverflow ? t('plugin.chat.formatter.warningContextTooLongDetail')
                            : t("plugin.chat.terminal.answerDidNotFinish");
                    // A transport/runtime failure does not erase text already
                    // delivered. Keep explicit image/source invalidation fail-closed.
                    const sourceInvalidated = error instanceof ChatImageRequestError && error.code !== 'provider_failed';
                    const receivedText = !turn.writingRequestId && !sourceInvalidated
                        ? turn.assistantMessage?.copyContent : undefined;
                    if (receivedText) {
                        turn.canonicalLifecycle.terminalStatus = 'error';
                        const canonicalTurnId = turn.canonicalLifecycle.currentTurnId;
                        if (canonicalTurnId) {
                            turn.canonicalLifecycle.turnStatuses.set(canonicalTurnId, 'error');
                            turn.canonicalLifecycle.finalTurnId = canonicalTurnId;
                        }
                        addCanonicalRuntimeWarnings(turn, [{ type: 'partial_output_error', message: failureMessage }]);
                        isFinalizing = true;
                        syncComposerControls();
                        await finalizeSuccessfulTurn(turn, prompt, receivedText, isSameTurn, true);
                    } else {
                        const terminalEntry = createTerminalEntry(turn, stableMessageId, failureMessage, 'error',
                            localOverflow || providerOverflow ? undefined : String(error));
                        await this.conversationPersistence.persistTerminalTurn({
                            prompt: rawPrompt,
                            runId: stableMessageId,
                            user: persistedUserMessage,
                            content: failureMessage,
                            state: 'failed',
                            executionSummary: terminalEntry.executionSummary,
                        });
                        this.result = previousResult;
                    }
                }
                if (sentDraft && !acceptedImageTaskId) {
                    const restoredText = composerDraft.restore(sentDraft, textArea.value);
                    if (restoredText !== null) {
                        textArea.value = restoredText;
                        restoredTerminalDraft = { turnId: turn.id, snapshot: composerDraft.snapshot(restoredText) };
                        renderImageDraft();
                    }
                }
            } finally {
                requestReview.session?.finishRun(
                    controller.signal.aborted ? 'stopped'
                        : turn.canonicalLifecycle.terminalStatus === 'error' ? 'failed'
                        : 'completed',
                );
                if (!isSameTurn() && turn.statusView?.timerId !== undefined && turn.chatDeliveredAt === undefined) {
                    turn.chatDeliveredAt = Date.now();
                    turn.statusView.timerFrozenAt ??= turn.chatDeliveredAt;
                    completeThinkingStatus(
                        turn.statusView,
                        formatCanonicalTerminalSummary(
                            controller.signal.aborted
                                ? 'aborted'
                                : turn.canonicalLifecycle.terminalStatus ?? (turn.canonicalLifecycle.active ? 'incomplete' : 'error'),
                            turn.canonicalLifecycle.warnings,
                            thinkingLocale,
                        ),
                    );
                }
                if (isSameTurn()) {
                    if (turn.statusView?.timerId !== undefined && turn.chatDeliveredAt === undefined) {
                        turn.chatDeliveredAt = Date.now();
                        turn.statusView.timerFrozenAt ??= turn.chatDeliveredAt;
                        completeThinkingStatus(
                            turn.statusView,
                            formatCanonicalTerminalSummary(
                                controller.signal.aborted
                                    ? 'aborted'
                                    : turn.canonicalLifecycle.terminalStatus ?? (turn.canonicalLifecycle.active ? 'incomplete' : 'error'),
                                turn.canonicalLifecycle.warnings,
                                thinkingLocale,
                            ),
                        );
                    }
                    this.abortController = null;
                    requestReview.session?.refresh?.();
                    for (const liveReview of this.operationsReviewSessions.values()) liveReview.refresh?.();
                    this.activeTurnCancelled = false;
                    isStopping = false;
                    isFinalizing = false;
                    setHistoryDeleteButtonsDisabled(false);
                    syncComposerControls();
                    this.renderPageletHandoffForOpenView?.();
                }
            }
        };

        cancelButton.onclick = () => {
            if (this.abortController && !isFinalizing) {
                this.activeTurnCancelled = true;
                isStopping = true;
                this.abortController.abort();
                syncComposerControls();
                notify(t("plugin.chat.notice.generationCancelled"), 3000);
            }
        };

        sendButton.onclick = () => {
            void sendPrompt(textArea.value);
        };

        clearButton.onclick = async () => {
            const confirmed = await confirmChatAction(this.host, {
                title: t("plugin.chat.confirm.clearChat.title"),
                message: t("plugin.chat.confirm.clearChat.message"),
                confirmText: t("plugin.chat.confirm.clearChat.action"),
                danger: true,
            });
            if (!confirmed) return;
            if (!isCurrentSession()) return;
            const epoch = ++recoveryEpoch;
            const initialDraft = composerDraft.snapshot(textArea.value);
            this.flushRecovery?.();
            discardPendingOperations();
            await this.conversationPersistence.waitForPendingWrites();
            if (!isCurrentSession() || recoveryEpoch !== epoch || !composerDraft.isUnchanged(initialDraft)) return;
            leaveRecoveryRoute();
            const completionEpoch = recoveryEpoch;
            suppressRecovery = true;
            this.clearPendingPageletHandoff();
            this.invalidateActiveTurn();
            isStopping = false;
            isFinalizing = false;
            this.cancelScheduledScroll();
            cancelHistoryRendering();
            const conversationIdToDelete = this.conversationPersistence.activeConversationId;
            imageTasksConversationId = null;
            imageOperationByTurn.clear();
            clearGhostCards();
            clearImageTaskCards();
            this.chatHistory = [];
            timelineEntries = [];
            clearContextUsage();
            this.conversationPersistence.resetActiveConversationState();
            conversationAnchorFile = undefined;
            this.resetRoleIdenticonSessionSeed();
            this.unloadAllMarkdownRenderOwners();
            this.responseDiv.empty();
            textArea.value = '';
            composerDraft.clear();
            selectedWritingVersion = undefined;
            selectedWritingParentExplicit = false;
            unresolvedWritingParentId = undefined;
            renderImageDraft();
            this.result = '';
            hideComposerHint();
            syncComposerControls();
            renderEmptyState();
            suppressRecovery = false;
            this.notifications.clearConversationNotices();
            if (conversationIdToDelete) {
                await this.deleteConversationWithImageDeliveryBoundary(
                    conversationIdToDelete,
                    async () => {
                        const manager = await getReadyHistoryManager();
                        if (manager) await manager.deleteConversation(conversationIdToDelete);
                    },
                );
            } else {
                await this.conversationPersistence.clearActiveConversationPointer();
            }
            if (isCurrentSession()) bindRecovery(null, true);
            if (isCurrentSession() && recoveryEpoch === completionEpoch) notify(t("plugin.chat.notice.currentChatCleared"), 3000);
        };

        const addContentToEditor = async (content: string) => {
            let targetLeaf = this.app.workspace.getMostRecentLeaf();
            if (!targetLeaf || !(targetLeaf.view instanceof MarkdownView)) {
                const markdownLeaves = this.app.workspace.getLeavesOfType('markdown');
                if (markdownLeaves.length > 0) {
                    targetLeaf = markdownLeaves[0];
                } else {
                    notify(t("plugin.chat.notice.openMarkdownFirst"));
                    return;
                }
            }

            if (targetLeaf && targetLeaf.view instanceof MarkdownView && content) {
                this.app.workspace.setActiveLeaf(targetLeaf, { focus: true });
                const editor = targetLeaf.view.editor;
                const cursor = editor.getCursor();
                editor.replaceRange(content, cursor);
                notify(t("plugin.chat.notice.addedResponseToEditor"), 3000);
            }
        };

        copyConversationButton.onclick = () => {
            composerMenuAutoClose.close();
            const conversationEpoch = recoveryEpoch;
            const conversationId = this.conversationPersistence.activeConversationId;
            const conversationText = timelineEntries.map((entry) => {
                if (entry.kind === 'history') {
                    return `${t("plugin.chat.role.you")}:\n${entry.user.content}\n\n${t("plugin.chat.role.assistant")}:\n${entry.assistant.content}`;
                }
                const label = entry.terminalKind === 'error' ? t("plugin.chat.role.error") : t("plugin.chat.role.cancelled");
                return `${t("plugin.chat.role.you")}:\n${entry.prompt}\n\n${label}:\n${entry.content}`;
            }).join('\n\n');
            navigator.clipboard.writeText(conversationText).then(() => {
                if (isCurrentSession() && recoveryEpoch === conversationEpoch) {
                    if (this.conversationPersistence.activeConversationId !== conversationId) return;
                    notify(t("plugin.chat.notice.conversationCopied"), 3000);
                }
            }).catch(err => {
                console.error('Could not copy conversation: ', err);
            });
        };

        const composerMenuAutoClose = createIdleMenuAutoClose(composerMenu, moreButton, () => {
            pendingSavesRequestId += 1;
            composerMenu.hidden = true;
            moreButton.setAttribute('aria-expanded', 'false');
        });
        contextUsageMenuAutoClose = createIdleMenuAutoClose(contextUsageMenu, contextUsageRing, () => {
            closeContextUsageMenu(false);
        });
        closeComposerMenuForContextUsage = () => composerMenuAutoClose.close();
        const composerMenuDocument = containerEl.ownerDocument ?? getOptionalPlatformDocument();
        const onComposerMenuOutsidePointer = (event: Event) => {
            if (composerMenu.hidden || moreControl.contains(event.target as Node)) return;
            composerMenuAutoClose.close();
        };
        const onComposerMenuEscape = (event: Event): void => {
            if (composerMenu.hidden || !isComposerMenuEscape(event as KeyboardEvent, moreControl)) return;
            event.preventDefault();
            composerMenuAutoClose.close();
            moreButton.focus();
        };
        for (const event of ['pointerdown', 'click']) {
            composerMenuDocument?.addEventListener?.(event, onComposerMenuOutsidePointer, true);
        }
        composerMenuDocument?.addEventListener?.('keydown', onComposerMenuEscape, true);
        this.registerViewTeardown(() => {
            composerMenuAutoClose.close();
            for (const event of ['pointerdown', 'click']) {
                composerMenuDocument?.removeEventListener?.(event, onComposerMenuOutsidePointer, true);
            }
            composerMenuDocument?.removeEventListener?.('keydown', onComposerMenuEscape, true);
        });
        const memoryMenuAutoClose = createIdleMenuAutoClose(memoryMenu, memoryChip, closeMemoryMenu);
        const closeSourceScopeMenu = () => {
            sourceScopeMenu.hidden = true;
            sourceScopeButton.setAttribute('aria-expanded', 'false');
        };
        const sourceScopeMenuAutoClose = createIdleMenuAutoClose(
            sourceScopeMenu, sourceScopeButton, closeSourceScopeMenu);
        const closeImageSourceMenu = (focusTrigger = false) => {
            imageSourceMenuAutoClose.clear();
            imageSourceMenu.hidden = true;
            imageSourceButton.setAttribute('aria-expanded', 'false');
            if (focusTrigger) imageSourceButton.focus();
        };
        const imageSourceMenuAutoClose = createIdleMenuAutoClose(
            imageSourceMenu, imageSourceButton, () => closeImageSourceMenu());
        const closeImageOptionsMenu = (focusTrigger = false) => {
            imageOptionsMenuAutoClose.clear();
            imageOptionsMenu.hidden = true;
            imageOptionsButton.setAttribute('aria-expanded', 'false');
            if (focusTrigger) imageOptionsButton.focus();
        };
        const imageOptionsMenuAutoClose = createIdleMenuAutoClose(
            imageOptionsMenu, imageOptionsButton, () => closeImageOptionsMenu());
        closeImageComposerMenus = () => {
            closeImageSourceMenu();
            closeImageOptionsMenu();
        };
        const closeCompetingComposerMenus = () => {
            composerMenuAutoClose.close();
            memoryMenuAutoClose.close();
            sourceScopeMenuAutoClose.close();
        };
        const openImageSourceMenu = () => {
            if (imageIntentEl.hidden || imageSourceControl.hidden) return;
            closeImageOptionsMenu();
            closeCompetingComposerMenus();
            imageSourceMenu.hidden = false;
            imageSourceButton.setAttribute('aria-expanded', 'true');
            updateChatMenuAvailableWidth(imageSourceMenu);
            imageSourceMenuAutoClose.schedule();
            imageUseNoteButton.focus();
        };
        const openImageOptionsMenu = () => {
            if (imageOptionsControl.hidden) return;
            closeImageSourceMenu();
            closeCompetingComposerMenus();
            syncImageOptionsMenu();
            imageOptionsMenu.hidden = false;
            imageOptionsButton.setAttribute('aria-expanded', 'true');
            updateChatMenuAvailableWidth(imageOptionsMenu);
            imageOptionsMenuAutoClose.schedule();
            imageOptionsMenu.focus();
        };
        imageSourceButton.onclick = () => {
            if (imageSourceMenu.hidden) openImageSourceMenu();
            else closeImageSourceMenu(true);
        };
        imageOptionsButton.onclick = () => {
            if (imageOptionsMenu.hidden) openImageOptionsMenu();
            else closeImageOptionsMenu(true);
        };
        for (const [control, closeMenu] of [
            [imageSourceControl, () => closeImageSourceMenu(true)],
            [imageOptionsControl, () => closeImageOptionsMenu(true)],
        ] as const) {
            control.addEventListener('keydown', (event: Event) => {
                const keyboardEvent = event as KeyboardEvent;
                if (keyboardEvent.key !== 'Escape') return;
                keyboardEvent.preventDefault?.();
                closeMenu();
            });
        }
        imageUseNoteButton.onclick = () => {
            changeImageTextSource('note');
            closeImageSourceMenu(true);
        };
        imageUseSelectionButton.onclick = () => {
            changeImageTextSource('selection');
            closeImageSourceMenu(true);
        };
        imageRemoveSourceButton.onclick = () => {
            composerDraft.setImageTextSource(undefined);
            renderImageDraft();
            syncComposerControls();
            imageSourceButton.focus();
        };
        imageCloseButton.onclick = () => {
            closeImageComposerMenus();
            composerDraft.clearImageIntent();
            renderImageDraft();
            syncComposerControls();
            textArea.focus();
        };
        imageModelSelect.onchange = () => {
            const changed = changeImageGenerationOptions(base => ({
                ...base,
                model: imageModelSelect.value,
            }));
            closeImageOptionsMenu(changed ? false : true);
            if (changed) imageOptionsButton.focus();
        };
        imageCountSelect.onchange = () => {
            const value = Number(imageCountSelect.value);
            const changed = Number.isSafeInteger(value) && value >= 1
                && value <= imageCountLimit(this.host.captureImageGenerationConnection?.())
                ? changeImageGenerationOptions(base => ({ ...base, count: value }))
                : false;
            closeImageOptionsMenu(changed ? false : true);
            if (changed) imageOptionsButton.focus();
        };
        const imagePopoverDocument = containerEl.ownerDocument ?? getOptionalPlatformDocument();
        const onImagePopoverOutsidePointer = (event: Event) => {
            const target = event.target as Node;
            if (!imageSourceMenu.hidden && !imageSourceControl.contains(target)) closeImageSourceMenu();
            if (!imageOptionsMenu.hidden && !imageOptionsControl.contains(target)) closeImageOptionsMenu();
        };
        for (const event of ['pointerdown', 'click']) {
            imagePopoverDocument?.addEventListener?.(event, onImagePopoverOutsidePointer, true);
        }
        this.registerViewTeardown(() => {
            closeImageComposerMenus();
            for (const event of ['pointerdown', 'click']) {
                imagePopoverDocument?.removeEventListener?.(event, onImagePopoverOutsidePointer, true);
            }
        });
        const selectedScopeChoice = () => scopeChoices.find(choice =>
            choice.scope === this.conversationPersistence.currentSourceSelection.scope) ?? scopeChoices[0];
        const syncSourceScopeControl = () => {
            const selected = selectedScopeChoice();
            const label = t('plugin.chat.sourceScope.control', { scope: selected.name });
            setIcon(sourceScopeButton, selected.icon);
            sourceScopeButton.setAttribute('aria-label', label);
            sourceScopeButton.setAttribute('title', `${label} — ${selected.description}`);
            sourceScopeButton.setAttribute('data-source-scope', selected.scope);
            sourceScopeMenu.setAttribute('aria-label', label);
            for (const choice of scopeChoices) {
                choice.button.setAttribute('aria-checked', String(choice.scope === selected.scope));
            }
            retrySourceScopeButton.hidden = !this.conversationPersistence.didSourceSelectionSaveFail;
        };
        const openSourceScopeMenu = () => {
            composerMenuAutoClose.close();
            memoryMenuAutoClose.close();
            closeImageComposerMenus();
            syncSourceScopeControl();
            sourceScopeMenu.hidden = false;
            sourceScopeButton.setAttribute('aria-expanded', 'true');
            updateChatMenuAvailableWidth(sourceScopeMenu);
            sourceScopeMenuAutoClose.schedule();
            selectedScopeChoice().button.focus();
        };
        sourceScopeButton.onclick = () => {
            if (sourceScopeMenu.hidden) openSourceScopeMenu();
            else sourceScopeMenuAutoClose.close();
        };
        sourceScopeButton.addEventListener('keydown', (event: KeyboardEvent) => {
            // Enter and Space use the button's native click activation once.
            if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
            event.preventDefault();
            openSourceScopeMenu();
        });
        const historyScopeHint = (before: ChatSourceScope, after: ChatSourceScope) => {
            if (before === after) return '';
            if (after === 'notes') return t('plugin.chat.sourceScope.historyToNotes');
            if (after === 'web') return t('plugin.chat.sourceScope.historyToWeb');
            return '';
        };
        const changeSourceScope = (scope: ChatSourceScope) => {
            sourceScopeMenuAutoClose.close();
            const before = this.conversationPersistence.currentSourceSelection.scope;
            if (scope === before) return;
            const conversationId = this.conversationPersistence.activeConversationId;
            const selectedName = scopeChoices.find(choice => choice.scope === scope)!.name;
            const explanation = historyScopeHint(before, scope);
            const message = [isGenerating() ? t('plugin.chat.sourceScope.nextMessage', { scope: selectedName }) : '',
                explanation].filter(Boolean).join(' ');
            if (message) showComposerHint(message);
            void this.conversationPersistence.selectSourceScope(scope).then(saved => {
                if (!isCurrentSession() || this.conversationPersistence.activeConversationId !== conversationId
                    || this.conversationPersistence.currentSourceSelection.scope !== scope) return;
                syncSourceScopeControl();
                if (!saved && conversationId && this.conversationPersistence.didSourceSelectionSaveFail) {
                    showComposerHint(t('plugin.chat.sourceScope.saveFailed'));
                }
            });
            syncSourceScopeControl();
        };
        const onSourceScopeMenuKeydown = (button: HTMLButtonElement, event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                event.preventDefault();
                sourceScopeMenuAutoClose.close();
                sourceScopeButton.focus();
            } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                const controls = [...scopeChoices.map(choice => choice.button),
                    ...(!retrySourceScopeButton.hidden ? [retrySourceScopeButton] : [])];
                const index = controls.indexOf(button);
                if (index < 0) return;
                controls[(index + (event.key === 'ArrowDown' ? 1 : controls.length - 1))
                    % controls.length].focus();
            }
        };
        scopeChoices.forEach((choice) => {
            choice.button.onclick = () => {
                changeSourceScope(choice.scope);
                sourceScopeButton.focus();
            };
            choice.button.addEventListener('keydown', (event: KeyboardEvent) =>
                onSourceScopeMenuKeydown(choice.button, event));
        });
        retrySourceScopeButton.addEventListener('keydown', (event: KeyboardEvent) =>
            onSourceScopeMenuKeydown(retrySourceScopeButton, event));
        retrySourceScopeButton.onclick = () => {
            sourceScopeMenuAutoClose.close();
            const conversationId = this.conversationPersistence.activeConversationId;
            const scope = this.conversationPersistence.currentSourceSelection.scope;
            void this.conversationPersistence.retryPendingSourceSelection().then(saved => {
                if (!isCurrentSession() || this.conversationPersistence.activeConversationId !== conversationId
                    || this.conversationPersistence.currentSourceSelection.scope !== scope) return;
                syncSourceScopeControl();
                showComposerHint(t(saved ? 'plugin.chat.sourceScope.saved' : 'plugin.chat.sourceScope.saveFailed'));
            });
        };
        const sourceScopeDocument = containerEl.ownerDocument ?? getOptionalPlatformDocument();
        const onSourceScopeOutsidePointer = (event: Event) => {
            if (sourceScopeMenu.hidden || sourceScopeControl.contains(event.target as Node)) return;
            sourceScopeMenuAutoClose.close();
        };
        for (const event of ['pointerdown', 'click']) {
            sourceScopeDocument?.addEventListener?.(event, onSourceScopeOutsidePointer, true);
        }
        let sourceScopeLongPressTimer: PlatformTimeoutHandle | null = null;
        const clearSourceScopeLongPress = () => {
            if (sourceScopeLongPressTimer !== null) clearPlatformTimeout(sourceScopeLongPressTimer);
            sourceScopeLongPressTimer = null;
        };
        sourceScopeButton.addEventListener('touchstart', () => {
            clearSourceScopeLongPress();
            sourceScopeLongPressTimer = setPlatformTimeout(() => {
                sourceScopeLongPressTimer = null;
                if (!isCurrentSession()) return;
                const choice = selectedScopeChoice();
                showComposerHint(`${choice.name}: ${choice.description}`);
            }, 550);
        }, { passive: true });
        for (const event of ['touchend', 'touchcancel']) {
            sourceScopeButton.addEventListener(event, clearSourceScopeLongPress);
        }
        this.registerViewTeardown(() => {
            for (const event of ['pointerdown', 'click']) {
                sourceScopeDocument?.removeEventListener?.(event, onSourceScopeOutsidePointer, true);
            }
            clearSourceScopeLongPress();
        });
        const unsubscribeSourceScope = this.host.chatHistoryManager?.subscribeConversationSourceSelection?.((event) => {
            if (!isCurrentSession() || event.conversationId !== this.conversationPersistence.activeConversationId) return;
            queueMicrotask(() => { if (isCurrentSession()) syncSourceScopeControl(); });
        });
        if (unsubscribeSourceScope) this.registerViewTeardown(unsubscribeSourceScope);
        syncSourceScopeControl();

        let recoveryEpoch = 0;
        let suppressRecovery = false;
        let recoveryEditQueued = false;
        const recoveryStatus = inputDiv.createDiv({ cls: 'pa-chat-recovery-status', attr: { role: 'status' } });
        recoveryStatus.hidden = true;
        const showRecoveryFailure = (error: unknown) => {
            recoveryStatus.setText(t('plugin.chat.recovery.saveFailed'));
            recoveryStatus.hidden = false;
            this.host.log('Chat local recovery is unavailable', error);
        };
        const currentProjection = (emptyText = false) => projectComposerRecovery(
            composerDraft.snapshot(emptyText ? '' : textArea.value),
            selectedWritingParentExplicit ? selectedWritingVersion?.id ?? unresolvedWritingParentId : undefined,
            !emptyText && this.pendingPageletHandoff !== null,
        );
        // Chat owns the model context and visible timeline. A deleted slot alone
        // must never turn an old history into context for a new conversation.
        const resetConversationView = () => {
            suppressRecovery = true;
            try {
                discardPendingOperations();
                this.clearPendingPageletHandoff();
                this.invalidateActiveTurn();
                isStopping = false;
                isFinalizing = false;
                this.cancelScheduledScroll();
                cancelHistoryRendering();
                this.chatHistory = [];
                timelineEntries = [];
                clearContextUsage();
                imageTasksConversationId = null;
                imageOperationByTurn.clear();
                clearImageTaskCards();
                clearGhostCards();
                this.conversationPersistence.resetActiveConversationState();
                syncSourceScopeControl();
                conversationAnchorFile = undefined;
                this.resetRoleIdenticonSessionSeed();
                this.unloadAllMarkdownRenderOwners();
                this.responseDiv.empty();
                textArea.value = '';
                composerDraft.clear();
                clearSelectedWritingParent();
                renderImageDraft();
                this.result = '';
                hideComposerHint();
                syncComposerControls();
                renderEmptyState();
            } finally { suppressRecovery = false; }
        };
        const bindRecovery = (conversationId: string | null, fresh = false, startupRoutePending = false) => {
            this.localRecovery?.close();
            const recovery = new LocalRecovery<ComposerRecoveryDraft>({
                app: this.app,
                route: { ...(!fresh ? this.recoveryRoute : undefined), conversationId },
                fresh,
                startupRoutePending,
                decode: decodeComposerRecovery,
                isEmpty: isEmptyComposerRecovery,
                onFailure: showRecoveryFailure,
                onSaved: workspaceRouteChanged => {
                    recoveryStatus.hidden = true;
                    if (workspaceRouteChanged) this.app.workspace.requestSaveLayout?.();
                },
                onDeleted: () => {
                    recoveryEpoch++;
                    this.readingPosition?.cancelRestore();
                    pendingReadingDisclosures.clear();
                    recoveredReadingActive = false;
                    this.localRecovery = null;
                    this.recoveryRoute = undefined;
                    resetConversationView();
                    this.notifications.clearConversationNotices();
                    bindRecovery(null, true);
                },
            });
            this.localRecovery = recovery;
            this.recoveryRoute = recovery.route;
            this.app.workspace.requestSaveLayout?.();
            if (fresh) recovery.initializeEmpty(projectComposerRecovery(composerDraft.snapshot('')));
            return recovery;
        };
        const captureReading = (snapshot: ReadingSnapshot | null) => {
            if (!snapshot) return;
            const taskId = snapshot.anchorId?.startsWith('task:') ? snapshot.anchorId.slice(5) : undefined;
            const disclosure = Array.from(this.responseDiv.querySelectorAll<HTMLElement>('[data-pa-reading-disclosure]'))
                .find(element => element.getAttribute('data-pa-reading-disclosure') === snapshot.anchorId);
            const disclosures = taskId && chatUiStore.getState().taskDetailsOpen[taskId]
                ? [`task:${taskId}`]
                : disclosure && (disclosure as HTMLDetailsElement).open ? [snapshot.anchorId!] : [];
            this.localRecovery?.setReading({ ...snapshot,
                ...(disclosures.length ? { disclosures } : {}) });
        };
        this.readingPosition = new ReadingPositionController({
            scrollport: this.responseDiv,
            getAnchors: () => Array.from(this.responseDiv.querySelectorAll?.<HTMLElement>('[data-pa-reading-id]') ?? [])
                .map(element => ({ id: element.getAttribute('data-pa-reading-id')!, element })),
            isVisible: () => chatUiStore.getState().viewVisible,
            isReady: () => imageHistoryLoading === 0
                && (!historyRenderEpoch || (historyRenderEpoch.tasks.length === 0 && historyRenderEpoch.inFlight.size === 0))
                && ![...this.markdownBridges].some(bridge => {
                    const state = bridge.getState();
                    return state.rendering && !state.displayPaused && !state.held;
                }),
            onSnapshot: snapshot => { if (userScrollIntent) captureReading(snapshot); },
            onUserIntent: () => {
                recoveredReadingActive = false;
                pendingReadingDisclosures.clear();
                markUserScrollIntent();
            },
            restoreDisclosures: ids => {
                pendingReadingDisclosures.clear();
                for (const id of ids) if (id.startsWith('task:')) chatUiStore.getState().setTaskDetailsOpen(id.slice(5), true);
                for (const id of ids) if (id.startsWith('message:')) pendingReadingDisclosures.add(id);
                for (const target of imageTaskMessageTargets.values()) restoreImageResponseDisclosure(target.rendered);
            },
        });
        const saveCurrentDraft = (consume = false) => {
            if (suppressRecovery || composing || !isCurrentSession()) return;
            const committedDraft = currentProjection(consume);
            const recovery = this.localRecovery ?? bindRecovery(this.conversationPersistence.activeConversationId);
            recovery.edit(committedDraft, consume);
        };
        this.flushRecovery = () => {
            if (recoveryEditQueued && !composing && !suppressRecovery) {
                recoveryEditQueued = false;
                saveCurrentDraft();
            }
            captureReading(this.readingPosition?.capture() ?? null);
            this.localRecovery?.flush();
        };
        this.registerViewTeardown(composerDraft.subscribe(change => {
            if (suppressRecovery) return;
            // Consume/clear is a durable empty projection even before the textarea assignment.
            if (change === 'consume' || change === 'clear') { saveCurrentDraft(true); return; }
            if (recoveryEditQueued) return;
            recoveryEditQueued = true;
            queueMicrotask(() => {
                if (!recoveryEditQueued) return;
                recoveryEditQueued = false;
                saveCurrentDraft();
            });
        }));
        const unsubscribeRecoveryDeletion = this.getChatHistoryManager()?.subscribeDeletedConversations?.(ids => {
            for (const id of ids) {
                try { deleteConversationRecovery(this.app, id); }
                catch (error) { showRecoveryFailure(error); }
            }
        });
        if (unsubscribeRecoveryDeletion) this.registerViewTeardown(unsubscribeRecoveryDeletion);
        const leaveRecoveryRoute = () => {
            this.flushRecovery?.();
            recoveryEpoch++;
            this.readingPosition?.cancelRestore();
            pendingReadingDisclosures.clear();
            this.localRecovery?.close();
            this.localRecovery = null;
            this.recoveryRoute = undefined;
            recoveredReadingActive = false;
        };
        const restoreDraftAndReading = async (recovery: LocalRecovery<ComposerRecoveryDraft>) => {
            const saved = recovery.restored();
            if (!saved) {
                recovery.initializeEmpty(projectComposerRecovery(composerDraft.snapshot('')));
                return;
            }
            const epoch = recoveryEpoch;
            const original = composerDraft.snapshot(textArea.value);
            const current = () => isCurrentSession() && epoch === recoveryEpoch
                && this.localRecovery === recovery && composerDraft.isUnchanged(original);
            const restored = await recoverComposerReferences(saved.draft, this.host.imageAssetService,
                current, t('plugin.chat.recovery.attachmentUnavailable'));
            let parent: WritingVersion | undefined;
            if (saved.draft.writingParentId) {
                try {
                    const candidate = await this.host.writingVersions?.get(saved.draft.writingParentId);
                    if (candidate?.conversationId === recovery.route.conversationId) parent = candidate;
                } catch { /* Missing parents remain a visible explicit choice, never an implicit new task. */ }
            }
            if (!current()) return;
            suppressRecovery = true;
            try {
                composerDraft.loadRecovered(restored);
                textArea.value = restored.text;
                selectedWritingVersion = parent;
                selectedWritingParentExplicit = Boolean(saved.draft.writingParentId);
                unresolvedWritingParentId = parent ? undefined : saved.draft.writingParentId;
                renderImageDraft();
                renderPageletHandoff();
                syncComposerControls();
            } finally { suppressRecovery = false; }
            if (saved.reading) {
                recoveredReadingActive = true;
                pauseAutoScroll();
                this.readingPosition?.restore(saved.reading);
            }
        };

        const applyRestoredConversation = (
            conversation: PersistedConversation,
            turns: PersistedTurn[],
        ) => {
            const hydrated = this.conversationPersistence.hydrateConversation(conversation, turns);
            if (!hydrated) return;
            shouldAutoScroll = true;
            explicitAutoScrollPause = false;
            clearUserScrollIntent();
            syncSourceScopeControl();
            if (this.conversationPersistence.currentSourceSelection.basis === 'conservative-fallback') {
                showComposerHint(t('plugin.chat.sourceScope.legacyChoice'));
            }
            imageTasksConversationId = conversation.id;
            imageOperationByTurn.clear();
            clearGhostCards();
            conversationAnchorFile = undefined;
            composerDraft.clear();
            selectedWritingVersion = undefined;
            selectedWritingParentExplicit = false;
            unresolvedWritingParentId = undefined;
            renderImageDraft();
            this.clearPendingPageletHandoff();
            this.invalidateActiveTurn();
            isStopping = false;
            isFinalizing = false;
            this.cancelScheduledScroll();
            this.chatHistory = hydrated.chatHistory;
            timelineEntries = hydrated.timelineEntries;
            clearContextUsage();
            // Restore only the current task (or its exact failed-parent lineage),
            // never revive an older writing task across a later ordinary turn.
            const restoredTimeline = timelineEntries;
            const restoredTurnId = this.activeTurnId;
            const latestTurn = restoredTimeline.at(-1);
            const latestWritingId = latestTurn?.kind === 'history'
                ? latestTurn.assistant.writingVersionId ?? latestTurn.assistant.writingRecovery?.parentVersionId : undefined;
            if (latestWritingId && this.host.writingVersions) {
                void this.host.writingVersions.get(latestWritingId).then((version) => {
                    if (isCurrentSession() && this.activeTurnId === restoredTurnId
                        && timelineEntries === restoredTimeline && timelineEntries.at(-1) === latestTurn
                        && version?.id === latestWritingId && version.conversationId === this.conversationPersistence.activeConversationId
                        && !selectedWritingVersion && !isGenerating()) selectedWritingVersion = version;
                }).catch(() => undefined);
            }
            this.unloadAllMarkdownRenderOwners();
            this.responseDiv.empty();
            this.result = '';
            renderTimeline({ queueHistory: true });
        };
        const getReadyHistoryManager = async (showNotice = false): Promise<ChatHistoryManager | null> => {
            const manager = await this.conversationPersistence.getReadyManager();
            if (!manager) {
                if (showNotice && isCurrentSession()) notify(t("plugin.chat.notice.historyUnavailable"));
                return null;
            }
            return manager;
        };

        const restoreActiveConversation = async () => {
            const initialDraft = composerDraft.snapshot(textArea.value);
            const epoch = ++recoveryEpoch;
            try {
                const route = this.recoveryRoute;
                // Claim a slot before any history await. Input committed while
                // identity is still loading must remain reachable after close.
                let recovery = this.localRecovery ?? bindRecovery(route?.conversationId ?? null, false, !route);
                const resolvesActiveRoute = recovery.startupRoutePending;
                const pendingSaved = recovery.restored();
                if (recovery.startupRoutePending) {
                    const manager = await getReadyHistoryManager();
                    if (!isCurrentSession() || epoch !== recoveryEpoch || this.localRecovery !== recovery
                        || !recovery.startupRoutePending || isGenerating()) return;
                    const conversationId = manager ? await manager.getActiveConversationId() : null;
                    if (!isCurrentSession() || epoch !== recoveryEpoch || this.localRecovery !== recovery
                        || !recovery.startupRoutePending || isGenerating()) return;
                    if (pendingSaved || !composerDraft.isUnchanged(initialDraft)) {
                        recovery.bindConversation(conversationId);
                        this.app.workspace.requestSaveLayout?.();
                    } else {
                        // No user intent belongs to the provisional slot. Reuse
                        // the selected conversation's ordinary existing slot.
                        recovery.close();
                        this.localRecovery = null;
                        this.recoveryRoute = undefined;
                        recovery = bindRecovery(conversationId);
                    }
                }
                const conversationId = recovery.route.conversationId;
                const ownsRoute = () => isCurrentSession() && epoch === recoveryEpoch
                    && this.localRecovery === recovery && recovery.route.conversationId === conversationId;
                const loaded = conversationId
                    ? await this.conversationPersistence.loadConversation(conversationId) : null;
                if (!ownsRoute()) return;
                if (isGenerating() || this.chatHistory.length > 0 || this.pendingPageletHandoff) return;
                if (conversationId && !loaded) {
                    // Only ordinary startup retains the existing missing-active
                    // cleanup; an explicit workspace route does not own that pointer.
                    if (resolvesActiveRoute) {
                        const manager = await getReadyHistoryManager();
                        if (!ownsRoute()) return;
                        const activeId = await manager?.getActiveConversationId();
                        if (!ownsRoute()) return;
                        if (activeId === conversationId) await manager?.setActiveConversationId(null);
                        if (!ownsRoute()) return;
                    }
                    if (!ownsRoute()) return;
                    recovery.bindConversation(null);
                    this.app.workspace.requestSaveLayout?.();
                }
                if (composerDraft.hasDraft(textArea.value) || !composerDraft.isUnchanged(initialDraft)) return;
                if (loaded) {
                    suppressRecovery = true;
                    try { applyRestoredConversation(loaded.conversation, loaded.turns); }
                    finally { suppressRecovery = false; }
                }
                await restoreDraftAndReading(recovery);
            } catch (error) {
                this.host.log?.("Failed to restore chat history", error);
                showRecoveryFailure(error);
            }
        };
        this.restoreRecoveryRoute = async () => {
            const requested = this.recoveryRoute;
            leaveRecoveryRoute();
            this.recoveryRoute = requested;
            suppressRecovery = true;
            try {
                textArea.value = '';
                composerDraft.clear();
                this.chatHistory = [];
                timelineEntries = [];
                this.conversationPersistence.resetActiveConversationState();
                clearSelectedWritingParent();
                renderTimeline();
                this.notifications.clearConversationNotices();
            } finally { suppressRecovery = false; }
            await restoreActiveConversation();
        };

        const switchActiveConversation = async (conversationId: string) => {
            if (isGenerating()) {
                notify(t("plugin.chat.notice.waitForSwitch"));
                return;
            }
            const initialDraft = composerDraft.snapshot(textArea.value);
            const epoch = ++recoveryEpoch;
            this.flushRecovery?.();
            const canSwitch = () => isCurrentSession() && epoch === recoveryEpoch
                && composerDraft.isUnchanged(initialDraft) && !isGenerating();
            await this.conversationPersistence.waitForPendingWrites();
            const readyManager = await getReadyHistoryManager(true);
            if (!readyManager) return;
            try {
                const loaded = await this.conversationPersistence.loadConversation(conversationId);
                if (!loaded) {
                    if (canSwitch()) notify(t("plugin.chat.notice.conversationMissing"));
                    return;
                }
                if (!canSwitch()) return;
                if (isGenerating()) {
                    notify(t("plugin.chat.notice.waitForSwitch"));
                    return;
                }
                const committed = await this.conversationPersistence.commitActiveConversationPointer(
                    loaded.conversation.id,
                    canSwitch,
                );
                if (!committed) return;
                if (!canSwitch()) return;
                leaveRecoveryRoute();
                suppressRecovery = true;
                try {
                    textArea.value = '';
                    applyRestoredConversation(loaded.conversation, loaded.turns);
                } finally { suppressRecovery = false; }
                const recovery = bindRecovery(loaded.conversation.id);
                this.notifications.clearConversationNotices();
                await restoreDraftAndReading(recovery);
            } catch (error) {
                this.host.log?.("Failed to switch chat conversation", error);
                if (canSwitch()) notify(t("plugin.chat.notice.loadConversationFailed"));
            }
        };

        const startNewConversation = async () => {
            if (isGenerating()) {
                notify(t("plugin.chat.notice.waitForNewChat"));
                return;
            }
            discardPendingOperations();
            const epoch = ++recoveryEpoch;
            const initialDraft = composerDraft.snapshot(textArea.value);
            this.flushRecovery?.();
            await this.conversationPersistence.waitForPendingWrites();
            if (!isCurrentSession() || recoveryEpoch !== epoch || !composerDraft.isUnchanged(initialDraft)) return;
            leaveRecoveryRoute();
            const completionEpoch = recoveryEpoch;
            resetConversationView();
            bindRecovery(null, true);
            this.notifications.clearConversationNotices();
            await this.conversationPersistence.clearActiveConversationPointer();
            if (isCurrentSession() && recoveryEpoch === completionEpoch) {
                notify(t("plugin.chat.notice.startedNewChat"), 3000);
            }
        };

        this.preparePageletHandoffForOpenView = async (context, signal) => {
            if (!isCurrentSession()) return { status: "unavailable" };
            if (signal?.aborted) return { status: "unavailable" };
            if (isGenerating()) return { status: "busy" };
            if (composerDraft.hasDraft(textArea.value)) {
                textArea.focus();
                return { status: "draft-conflict" };
            }

            if (!await this.chatService.validatePageletHandoff(context, signal)) return { status: "invalid" };

            const handoffDraft = composerDraft.snapshot(textArea.value);
            const canCommitHandoff = () => isCurrentSession()
                && !signal?.aborted
                && !isGenerating()
                && !composerDraft.hasDraft(textArea.value)
                && composerDraft.isUnchanged(handoffDraft);
            const clearedActivePointer = await this.conversationPersistence
                .clearActiveConversationPointerForHandoff({
                    hasVisibleConversation: this.chatHistory.length > 0 || timelineEntries.length > 0,
                    canCommit: canCommitHandoff,
                    commit: () => {
                        leaveRecoveryRoute();
                        suppressRecovery = true;
                        discardPendingOperations();
                        this.invalidateActiveTurn();
                        isStopping = false;
                        isFinalizing = false;
                        this.cancelScheduledScroll();
                        cancelHistoryRendering();
                        this.chatHistory = [];
                        timelineEntries = [];
                        imageTasksConversationId = null;
                        imageOperationByTurn.clear();
                        clearImageTaskCards();
                        clearGhostCards();
                        this.conversationPersistence.resetActiveConversationState();
                        syncSourceScopeControl();
                        conversationAnchorFile = undefined;
                        this.resetRoleIdenticonSessionSeed();
                        this.unloadAllMarkdownRenderOwners();
                        this.responseDiv.empty();
                        this.result = '';
                        this.pendingPageletHandoff = context;
                        readConversationImageAnchor();
                        renderPageletHandoff();
                        textArea.value = t("plugin.chat.pageletAttachment.defaultPrompt");
                        composerDraft.touchText();
                        hideComposerHint();
                        syncComposerControls();
                        renderEmptyState();
                        suppressRecovery = false;
                        this.notifications.clearConversationNotices();
                        bindRecovery(null, true);
                        saveCurrentDraft();
                        textArea.focus();
                    },
                });
            if (!clearedActivePointer) {
                if (signal?.aborted) return { status: "unavailable" };
                if (composerDraft.hasDraft(textArea.value)) textArea.focus();
                return isGenerating()
                    ? { status: "busy" }
                    : composerDraft.hasDraft(textArea.value)
                        ? { status: "draft-conflict" }
                        : { status: "unavailable" };
            }
            return { status: "prepared" };
        };

        const openHistoryPicker = async () => {
            const manager = await getReadyHistoryManager(true);
            if (!manager) return;
            try {
                const conversations = await manager.listConversations();
                if (!isCurrentSession()) return;
                conversations.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
                const selection = await pickChatConversation(this.host, {
                    conversations,
                    activeConversationId: this.conversationPersistence.activeConversationId,
                    isStreaming: this.isStreaming,
                });
                if (!selection) return;
                if (!isCurrentSession()) return;
                if (selection.action === 'open') {
                    await switchActiveConversation(selection.conversationId);
                    return;
                }
                if (selection.action === 'delete') {
                    const confirmed = await confirmChatAction(this.host, {
                        title: t("plugin.chat.confirm.deleteConversation.title"),
                        message: t("plugin.chat.confirm.deleteConversation.message"),
                        confirmText: t("plugin.chat.action.delete"),
                        danger: true,
                    });
                    if (!confirmed) return;
                    if (!isCurrentSession()) return;
                    await this.deleteConversationWithImageDeliveryBoundary(
                        selection.conversationId,
                        () => manager.deleteConversation(selection.conversationId),
                    );
                    if (!isCurrentSession()) return;
                    if (selection.conversationId === this.conversationPersistence.activeConversationId) {
                        await startNewConversation();
                    } else {
                        notify(t("plugin.chat.notice.conversationDeleted"), 3000);
                    }
                }
            } catch (error) {
                this.host.log?.("Failed to open chat history picker", error);
                if (isCurrentSession()) notify(t("plugin.chat.notice.openHistoryFailed"));
            }
        };

        newChatButton.onclick = () => {
            composerMenuAutoClose.close();
            void startNewConversation();
        };
        historyButton.onclick = () => {
            composerMenuAutoClose.close();
            void openHistoryPicker();
        };

        moreButton.onclick = () => {
            const willOpen = composerMenu.hidden;
            if (willOpen) {
                contextUsageMenuAutoClose?.close();
                sourceScopeMenuAutoClose.close();
                memoryMenuAutoClose.close();
                closeImageComposerMenus();
                pendingSavesButton.hidden = true;
                composerMenu.hidden = false;
                updateChatMenuAvailableWidth(composerMenu);
                moreButton.setAttribute('aria-expanded', 'true');
                composerMenuAutoClose.schedule();
                const requestId = ++pendingSavesRequestId;
                const save = this.host.writingSave;
                if (save && this.host.writingVersions) {
                    void save.listReceipts().then((receipts) => {
                        if (!isCurrentSession() || composerMenu.hidden || requestId !== pendingSavesRequestId) return;
                        pendingSavesButton.hidden = !receipts.some((receipt) => receipt.state !== 'completed');
                        updateChatMenuAvailableWidth(composerMenu);
                    }).catch((error) => { this.host.log?.('Failed to read unfinished note saves', error); });
                }
            } else {
                composerMenuAutoClose.close();
            }
        };
        technicalMemoryButton.onclick = () => {
            composerMenuAutoClose.close();
            this.notifications.setCloseFocusTarget(moreButton);
            this.host.memoryStatus.showTechnicalStatus(this.notifications.target, 'status');
        };
        settingsButton.onclick = openPluginSettings;

        const toggleMemoryMenu = (anchor: HTMLElement, trigger: HTMLButtonElement) => {
            const willOpen = memoryMenu.hidden;
            sourceScopeMenuAutoClose.close();
            composerMenuAutoClose.close();
            closeImageComposerMenus();
            if (!willOpen) {
                memoryMenuAutoClose.close();
                return;
            }
            if (anchor === moreControl) memoryMenu.classList.add('pa-chat-compact-memory-menu');
            else memoryMenu.classList.remove('pa-chat-compact-memory-menu');
            anchor.appendChild(memoryMenu);
            const requestId = ++memoryMenuRequestId;
            const focusTarget = anchor === moreControl ? moreButton : memoryChip;
            void renderMemoryMenu(requestId, focusTarget).then(() => {
                if (!isCurrentSession() || requestId !== memoryMenuRequestId) return;
                memoryMenu.hidden = false;
                updateChatMenuAvailableWidth(memoryMenu);
                trigger.setAttribute('aria-expanded', 'true');
                if (trigger === compactMemoryButton) {
                    moreButton.setAttribute('aria-expanded', 'true');
                    moreButton.focus();
                }
                memoryMenuAutoClose.schedule();
            });
        };
        memoryChip.onclick = () => toggleMemoryMenu(memoryControl, memoryChip);
        compactMemoryButton.onclick = () => toggleMemoryMenu(moreControl, compactMemoryButton);

        syncComposerControls();
        renderEmptyState();
        void restoreActiveConversation();
        this.memoryStatusUnsubscribe = this.host.memoryStatus.onStatusChanged(async () => {
            if (!isCurrentSession()) return;
            await refreshMemoryChipState();
        });
        this.settingsChangeUnsubscribe = this.host.onSettingsChanged?.(() => {
            if (!isCurrentSession()) return;
            const previous = insightReviewsByRun;
            insightReviewsByRun = this.host.getPendingInsightReviewsByRun?.();
            if (previous?.size || insightReviewsByRun?.size) {
                for (const entry of timelineEntries) {
                    if (entry.kind !== 'history') continue;
                    const runId = reviewRunId(entry);
                    if (!runId || (!previous?.has(runId) && !insightReviewsByRun?.has(runId))) continue;
                    const rendered = historyViews.get(entry)?.assistantRendered;
                    if (rendered) renderPendingMemoryReviews(rendered, entry);
                }
            }
            refreshContextUsageWindow();
            syncComposerControls();
            renderEmptyState();
        }) ?? null;
        this.chatContextWindowUnsubscribe = this.host.onChatContextWindowChanged?.(change => {
            if (!isCurrentSession()) return;
            const currentWindow = readChatContextWindow();
            if (currentWindow?.routeKey !== change.routeKey) return;
            refreshContextUsageWindow();
        }) ?? null;
        this.registerViewTeardown(this.host.subscribeAgentDebug?.(change => {
            if (!isCurrentSession() || !change?.invalidated) return;
            historyDebugCleanupEpoch++;
            for (const entry of timelineEntries) {
                if (entry.kind !== 'history') continue;
                historyReasoningContents.delete(entry);
                historyReasoningStates.delete(entry);
                historyReasoningReadTokens.delete(entry);
                for (const block of historyReasoningBlocks.get(entry) ?? []) {
                    updateHistoryReasoningBlock(block.bodyEl, block.loadButton, 'reasoningUnavailable');
                }
            }
        }) ?? (() => undefined));
        void refreshMemoryChipState();

        // vss cache updates are now handled globally in the plugin
    }

    private async deleteConversationWithImageDeliveryBoundary(
        conversationId: string,
        deleteConversation: () => Promise<void>,
    ): Promise<void> {
        const deliveryBoundary = this.host.imageGenerationService
            ?.beginConversationDeletionBoundary(conversationId);
        try {
            await deleteConversation();
            deliveryBoundary?.confirmConversationDeleted();
        } catch (error) {
            deliveryBoundary?.abandonConversationDeletion();
            throw error;
        }
        this.host.imageGenerationService?.clearContextPersistence(conversationId);
        this.host.writingSave?.clearContextPersistence(conversationId);
        this.host.clearGhostContextPersistence?.(conversationId);
    }

    async onClose() {
        this.finishRecoverySession();
        this.viewSessionId += 1;
        this.invalidateActiveTurn();
        this.runViewTeardownCallbacks();
        if (this.chatServiceInitialized) {
            this.chatService.dispose?.();
            this.chatServiceInitialized = false;
        }
        this.cancelScheduledScroll();
        this.viewDisplayLifecycle?.dispose();
        this.viewDisplayLifecycle = null;
        this.chatUiStore = null;
        this.unloadAllMarkdownRenderOwners();
        this.panelResizeObserver?.disconnect();
        this.panelResizeObserver = null;
        this.disconnectStatusBarClearance();
        this.mobileInputAdapter.disconnectKeyboardClearance();
        this.disconnectMemoryStatusListener();
        this.disconnectSettingsChangeListener();
        this.disconnectChatContextWindowListener();
        this.conversationPersistence.dispose();
        this.mobileInputAdapter.teardownMobileTabBarAutoHide();
        this.clearChatDrawerHost();
        this.clearPendingPageletHandoff();
        this.composerTextArea = null;
        this.composerDraft = null;
        this.syncComposerControlsForExternalPrefill = null;
        this.renderPageletHandoffForOpenView = null;
        this.preparePageletHandoffForOpenView = null;
    }

    private startViewSession(): number {
        this.finishRecoverySession();
        const recreateChatService = this.notifications.targetDisposed || this.notifications.isAttached;
        if (recreateChatService) {
            if (this.chatServiceInitialized) this.chatService.cancelPendingOperations?.();
            this.notifications.dispose();
            this.runViewTeardownCallbacks();
            this.chatService = this.host.createChatService(this.notifications.createTarget());
            this.chatServiceInitialized = true;
        } else {
            this.runViewTeardownCallbacks();
        }
        this.clearPendingPageletHandoff();
        this.cancelScheduledScroll();
        this.mobileInputAdapter.disconnectKeyboardClearance();
        this.disconnectMemoryStatusListener();
        this.disconnectSettingsChangeListener();
        this.disconnectChatContextWindowListener();
        this.viewSessionId += 1;
        return this.viewSessionId;
    }

    private finishRecoverySession(): void {
        this.flushRecovery?.();
        this.localRecovery?.close();
        if (this.localRecovery) this.recoveryRoute = this.localRecovery.workspaceRoute ?? undefined;
        this.localRecovery = null;
        this.flushRecovery = null;
        this.restoreRecoveryRoute = null;
        this.readingPosition?.dispose();
        this.readingPosition = null;
    }

    private clearPendingPageletHandoff(): void {
        const hadContext = this.pendingPageletHandoff !== null;
        this.pendingPageletHandoff = null;
        this.composerDraft?.setPageletReselectionRequired(false);
        if (hadContext) this.composerDraft?.touchText();
        this.renderPageletHandoffForOpenView?.();
    }

    private resetRoleIdenticonSessionSeed(): void {
        this.roleIdenticonSessionSeed = createChatRoleIdenticonSessionSeed();
    }

    private disconnectMemoryStatusListener() {
        this.memoryStatusUnsubscribe?.();
        this.memoryStatusUnsubscribe = null;
    }

    private disconnectSettingsChangeListener() {
        this.settingsChangeUnsubscribe?.();
        this.settingsChangeUnsubscribe = null;
    }

    private disconnectChatContextWindowListener() {
        this.chatContextWindowUnsubscribe?.();
        this.chatContextWindowUnsubscribe = null;
    }

    private markChatDrawerHost(containerEl: HTMLElement) {
        this.clearChatDrawerHost();
        const drawerHost = containerEl.closest<HTMLElement>('.workspace-drawer-inner');
        if (!drawerHost) return;
        drawerHost.classList.add(CHAT_DRAWER_HOST_CLASS);
        this.chatDrawerHost = drawerHost;
    }

    private clearChatDrawerHost() {
        this.chatDrawerHost?.classList.remove(CHAT_DRAWER_HOST_CLASS);
        this.chatDrawerHost = null;
    }

    private observePanelDensity(containerEl: HTMLElement) {
        this.panelResizeObserver?.disconnect();
        this.panelResizeObserver = null;

        const panel = containerEl as HTMLElement & {
            clientWidth?: number;
            getBoundingClientRect?: () => { width: number };
        };
        const updateDensity = (observedWidth?: number) => {
            const width = observedWidth
                ?? panel.getBoundingClientRect?.().width
                ?? panel.clientWidth
                ?? 0;
            containerEl.classList.remove('is-compact', 'is-narrow', 'is-normal', 'is-wide');
            if (!width) return;
            if (width <= 360) {
                containerEl.classList.add('is-compact', 'is-narrow');
            } else if (width <= 520) {
                containerEl.classList.add('is-narrow');
            } else if (width >= 860) {
                containerEl.classList.add('is-wide');
            } else {
                containerEl.classList.add('is-normal');
            }
            containerEl.querySelectorAll<HTMLElement>('.pa-chat-menu').forEach(updateChatMenuAvailableWidth);
        };

        updateDensity();
        if (typeof ResizeObserver === 'undefined') return;

        this.panelResizeObserver = new ResizeObserver((entries) => {
            updateDensity(entries[0]?.contentRect.width);
        });
        this.panelResizeObserver.observe(containerEl);
    }

    private observeStatusBarClearance(containerEl: HTMLElement) {
        this.disconnectStatusBarClearance();

        const updateClearance = () => {
            const clearance = this.calculateStatusBarClearance(containerEl);
            containerEl.setCssProps({ '--pa-chat-status-bar-clearance': `${clearance}px` });
        };
        let observedStatusBarEl: HTMLElement | null = null;
        const syncObservedStatusBar = () => {
            if (!this.statusBarResizeObserver) return;
            const statusBarEl = this.getStatusBarElement();
            if (statusBarEl === observedStatusBarEl) return;
            if (observedStatusBarEl) {
                this.statusBarResizeObserver.unobserve(observedStatusBarEl);
            }
            observedStatusBarEl = statusBarEl;
            if (observedStatusBarEl) {
                this.statusBarResizeObserver.observe(observedStatusBarEl);
            }
        };
        const refreshClearanceNow = () => {
            this.statusBarClearanceFrame = null;
            syncObservedStatusBar();
            updateClearance();
        };
        const refreshClearance = () => {
            if (this.statusBarClearanceFrame !== null) return;
            this.statusBarClearanceFrame = requestPlatformAnimationFrame(refreshClearanceNow);
        };
        const elementIsStatusBarOrChild = (value: unknown): boolean => {
            const element = value as HTMLElement | null;
            if (!element || typeof element !== 'object') return false;
            if (typeof element.classList?.contains === 'function' && element.classList.contains('status-bar')) return true;
            if (typeof element.closest === 'function' && element.closest('.status-bar')) return true;
            return false;
        };
        const elementContainsStatusBar = (value: unknown): boolean => {
            const element = value as HTMLElement | null;
            if (!element || typeof element !== 'object') return false;
            return elementIsStatusBarOrChild(element)
                || Boolean(typeof element.find === 'function' && element.find('.status-bar'));
        };
        const elementIsKnownChatContent = (value: unknown): boolean => {
            const element = value as HTMLElement | null;
            if (!element || typeof element !== 'object') return false;
            if (element === this.responseDiv || this.knownChatRenderBuffers.has(element)) return true;
            return typeof this.responseDiv.contains === 'function' && this.responseDiv.contains(element);
        };
        const mutationTouchesStatusBar = (mutations: MutationRecord[]): boolean => mutations.some((mutation) => {
            if (elementIsStatusBarOrChild(mutation.target)) return true;
            const knownChatNodes = [mutation.target, ...Array.from(mutation.addedNodes ?? [])];
            if (knownChatNodes.some(elementIsKnownChatContent)) return false;
            const addedNodes = Array.from(mutation.addedNodes ?? []);
            if (addedNodes.some(elementContainsStatusBar)) return true;
            const removedNodes = Array.from(mutation.removedNodes ?? []);
            if (removedNodes.some(elementIsKnownChatContent)) return false;
            return removedNodes.some(elementContainsStatusBar);
        });

        updateClearance();

        if (typeof ResizeObserver !== 'undefined') {
            this.statusBarResizeObserver = new ResizeObserver(refreshClearance);
            this.statusBarResizeObserver.observe(containerEl);
            syncObservedStatusBar();
        }

        const doc = getOptionalPlatformDocument();
        if (typeof MutationObserver !== 'undefined' && doc?.body) {
            this.statusBarMutationObserver = new MutationObserver((mutations) => {
                if (mutationTouchesStatusBar(mutations)) refreshClearance();
            });
            this.statusBarMutationObserver.observe(doc.body, {
                attributes: true,
                attributeFilter: ['class', 'style'],
                childList: true,
                subtree: true,
            });
        }

        const win = getOptionalPlatformWindow();
        if (typeof win?.addEventListener === 'function') {
            this.statusBarResizeHandler = refreshClearance;
            this.statusBarResizeWindow = win;
            win.addEventListener('resize', refreshClearance);
        }

        if (this.getStatusBarElement()) {
            refreshClearance();
        }
    }

    private disconnectStatusBarClearance() {
        if (this.statusBarClearanceFrame !== null) {
            cancelPlatformAnimationFrame(this.statusBarClearanceFrame);
            this.statusBarClearanceFrame = null;
        }
        this.statusBarResizeObserver?.disconnect();
        this.statusBarResizeObserver = null;
        this.statusBarMutationObserver?.disconnect();
        this.statusBarMutationObserver = null;

        if (this.statusBarResizeHandler && this.statusBarResizeWindow) {
            this.statusBarResizeWindow.removeEventListener('resize', this.statusBarResizeHandler);
        }
        this.statusBarResizeHandler = null;
        this.statusBarResizeWindow = null;
    }

    private shouldFocusComposerTextArea(
        target: EventTarget | null,
        composerRow: HTMLElement,
        textArea: HTMLTextAreaElement,
    ): boolean {
        const targetElement = target as HTMLElement | null;
        if (!targetElement || typeof targetElement.tagName !== 'string') return false;

        let current: HTMLElement | null = targetElement;
        while (current) {
            if (current === textArea) return false;
            if (current !== composerRow && this.isComposerInteractiveElement(current)) return false;
            if (current === composerRow) return true;
            current = current.parentElement;
        }

        return false;
    }

    private focusComposerTextArea(textArea: HTMLTextAreaElement) {
        try {
            textArea.focus({ preventScroll: true });
        } catch {
            textArea.focus();
        }
    }

    private isComposerInteractiveElement(element: HTMLElement): boolean {
        const tagName = element.tagName?.toLowerCase();
        if (tagName && ['a', 'button', 'input', 'select', 'textarea', 'option', 'summary'].includes(tagName)) {
            return true;
        }
        if (
            element.classList?.contains('llm-buttons')
            || element.classList?.contains('pa-chat-menu')
            || element.classList?.contains('pa-chat-skill-typeahead')
        ) {
            return true;
        }
        if (element.isContentEditable || element.getAttribute?.('contenteditable') === 'true') return true;

        const role = element.getAttribute?.('role');
        return Boolean(role && [
            'button',
            'checkbox',
            'link',
            'listbox',
            'menu',
            'menuitem',
            'option',
            'radio',
            'switch',
            'textbox',
        ].includes(role));
    }

    private getStatusBarElement(): HTMLElement | null {
        const doc = getOptionalPlatformDocument();
        if (!doc) return null;
        return doc.body?.querySelector<HTMLElement>('.status-bar') ?? null;
    }

    private calculateStatusBarClearance(containerEl: HTMLElement): number {
        const statusBarEl = this.getStatusBarElement();
        if (!statusBarEl || !containerEl.getBoundingClientRect || !statusBarEl.getBoundingClientRect) {
            return 0;
        }

        const viewRect = containerEl.getBoundingClientRect();
        const statusRect = statusBarEl.getBoundingClientRect();
        const horizontalOverlap = Math.max(
            0,
            Math.min(viewRect.right, statusRect.right) - Math.max(viewRect.left, statusRect.left),
        );
        const verticalOverlap = Math.max(
            0,
            Math.min(viewRect.bottom, statusRect.bottom) - Math.max(viewRect.top, statusRect.top),
        );

        if (!horizontalOverlap || !verticalOverlap) return 0;
        return Math.ceil(Math.min(statusRect.height, verticalOverlap));
    }

    private startTurn(): number {
        this.activeTurnId += 1;
        this.activeTurnCancelled = false;
        return this.activeTurnId;
    }

    private isCurrentTurn(
        sessionId: number,
        turnId: number,
        controller: AbortController,
        options: { includeCancelled?: boolean } = {},
    ): boolean {
        return this.viewSessionId === sessionId
            && this.activeTurnId === turnId
            && this.abortController === controller
            && (options.includeCancelled || !this.activeTurnCancelled);
    }

    private invalidateActiveTurn() {
        this.activeTurnId += 1;
        this.activeTurnCancelled = true;
        this.activeThinkingTimerReleaser?.();
        this.activeThinkingTimerReleaser = null;
        this.abortController?.abort();
        this.abortController = null;
        this.chatService.resetContext?.();
    }

    private cancelScheduledScroll() {
        if (this.scheduledScrollFrame !== null) {
            cancelPlatformAnimationFrame(this.scheduledScrollFrame);
            this.scheduledScrollFrame = null;
        }
    }

    private updateClickableLink(containerEl: HTMLElement) {
        const links = containerEl.querySelectorAll("a.internal-link");
        links.forEach((node) => {
            const noteHref = node.getAttribute("data-href") ?? node.getAttribute("href");
            if (!noteHref || noteHref.startsWith("obsidian://")) {
                return;
            }
            const link = node as HTMLLinkElement;
            link.addEventListener("click", (evt) => {
                evt.preventDefault();
                evt.stopPropagation();
                const openInNewLeaf = this.isMemoryReferenceLink(link) || evt.metaKey || evt.ctrlKey;
                void this.openChatInternalLink(noteHref, openInNewLeaf).catch((error) => {
                    this.host.log?.("Could not open chat internal link", error);
                    if (link.isConnected) {
                        this.notifications.notify(
                            pluginT("plugin.chat.notice.openNoteFailed", getPluginUiLanguage(), { note: noteHref }),
                            4000,
                        );
                    }
                });
            });
        });
        containerEl.querySelectorAll<HTMLAnchorElement>('a.tag').forEach(tag => {
            // Embedded Markdown/Bases views already own their tag interactions.
            let parent = tag.parentElement;
            while (parent && parent !== containerEl) {
                if (parent.classList.contains('markdown-preview-view') || parent.classList.contains('bases-view')) return;
                parent = parent.parentElement;
            }
            tag.addEventListener('click', event => {
                if (event.button !== 0) return;
                event.preventDefault();
                const tagName = tag.textContent;
                if (tagName) this.openChatTagSearch(tagName);
            });
        });
    }

    private openChatTagSearch(tagName: string): void {
        // Obsidian's native tag handler uses this core-plugin interface; it is not public API.
        const app = this.app as typeof this.app & {
            internalPlugins?: {
                getEnabledPluginById?(id: string): { openGlobalSearch?(query: string): void } | null;
            };
        };
        const search = app.internalPlugins?.getEnabledPluginById?.('global-search');
        search?.openGlobalSearch?.(`tag:${tagName}`);
    }

    private isMemoryReferenceLink(link: HTMLElement): boolean {
        let current: HTMLElement | null = link.parentElement;
        while (current) {
            if (
                current.classList.contains('callout')
                && current.getAttribute('data-callout') === 'personal-assistant-ai'
                && /Memory references|RAG Referenc(?:es?)?/i.test(current.textContent ?? '')
            ) {
                return true;
            }
            current = current.parentElement;
        }
        return false;
    }

    private getMarkdownRenderSourcePath(): string {
        const workspace = this.app.workspace;
        const activeFile = workspace.getActiveFile?.();
        if (activeFile?.path) return activeFile.path;
        const markdownLeaf = this.getMarkdownTargetLeaf();
        return markdownLeaf?.view instanceof MarkdownView ? markdownLeaf.view.file?.path ?? "" : "";
    }

    private async openPageletAttachmentNote(path: string): Promise<boolean> {
        const file = this.app.vault.getAbstractFileByPath(path);
        if (!(file instanceof TFile)) return false;
        try {
            const existingLeaf = this.app.workspace.getLeavesOfType('markdown')
                .find(leaf => leaf.view instanceof MarkdownView && leaf.view.file?.path === file.path);
            if (existingLeaf) {
                await this.app.workspace.revealLeaf(existingLeaf);
                this.app.workspace.setActiveLeaf(existingLeaf, { focus: true });
                return true;
            }
            await this.app.workspace.getLeaf('tab').openFile(file);
            return true;
        } catch {
            return false;
        }
    }

    private async openChatInternalLink(noteHref: string, openInNewLeaf: boolean) {
        const workspace = this.app.workspace;
        const markdownLeaf = this.getMarkdownTargetLeaf();
        const sourcePath = this.getMarkdownRenderSourcePath();

        if (!openInNewLeaf && markdownLeaf) {
            workspace.setActiveLeaf(markdownLeaf, { focus: true });
            await workspace.openLinkText(noteHref, sourcePath, false);
            return;
        }

        await workspace.openLinkText(noteHref, sourcePath, "tab");
    }

    private getMarkdownTargetLeaf(): WorkspaceLeaf | null {
        const mostRecentLeaf = this.app.workspace.getMostRecentLeaf();
        if (mostRecentLeaf?.view instanceof MarkdownView) {
            return mostRecentLeaf;
        }
        return this.app.workspace.getLeavesOfType('markdown')[0] ?? null;
    }

}
