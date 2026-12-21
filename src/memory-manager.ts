/* Copyright 2023 edonyzpc */

import { Modal, Notice, Platform, Setting, type App } from "obsidian";
import type { MemoryHost } from "./memory";
import type {
    VSS,
    VSSMemoryStatus,
    VSSOperationSummary,
    VSSPreparedRebuildHandle,
    VSSProgressEvent,
} from "./vss";
import { getPluginUiLanguage, pluginT, type PluginLocale } from "./locales/plugin";
import { resolveAIConnection } from "./ai-services/ai-connection-resolver";
import type {
    ChatMemoryCard,
    ChatNotificationTarget,
    MemoryStatusDisplayMode,
} from "./memory/MemoryStatusPort";
import {
    clearPlatformInterval,
    clearPlatformTimeout,
    getOptionalPlatformDocument,
    getOptionalPlatformWindow,
    getPlatformDocument,
    setPlatformInterval,
    setPlatformTimeout,
    type PlatformIntervalHandle,
    type PlatformTimeoutHandle,
} from "./platform-dom";

export type MemoryDecision = "use-memory" | "answer-now" | "cancel";
export type MemoryMode = "auto" | "use-memory" | "skip-memory";

export type MemoryPlanReason =
    | "ready"
    | "first-use"
    | "changed-notes"
    | "local-memory-missing"
    | "settings-changed"
    | "lexical-profile-stale"
    | "unavailable";

export interface MemoryMaintenancePlan {
    reason: MemoryPlanReason;
    action: "none" | "refresh" | "rebuild" | "rebuild-lexical";
    notesToCheck: number;
    notesLikelyToUpdate?: number;
    verificationPending?: number;
    requiresApproval: boolean;
    canAnswerNow: boolean;
}

export interface MemoryPrepareResult {
    ok: boolean;
    partial: boolean;
    summary?: VSSOperationSummary;
    /** Minimal non-user interruption fact for operations without a full summary. */
    aborted?: boolean;
    message?: string;
}

export interface MemoryPreparationStatus {
    action: Exclude<MemoryMaintenancePlan["action"], "none">;
    message: string;
    phase?: VSSProgressEvent["phase"];
    filesDone?: number;
    filesTotal?: number;
    chunksEmbedded?: number;
    chunksTotal?: number;
    lexicalRowsDone?: number;
    lexicalRowsTotal?: number;
    failed?: number;
    startedAt: number;
}

export type MemoryStatus = "disabled" | "preparing" | VSSMemoryStatus;

export interface MemoryStatusSnapshot {
    enabled: boolean;
    status: MemoryStatus;
    indexedDocumentCount?: number;
    dirtyCount: number;
    verificationPending: number;
    lastErrorCode?: string;
    preparation?: MemoryPreparationStatus;
    lastPreparation?: MemoryPreparationOutcome;
}

export interface MemoryPreparationOutcome {
    action: Exclude<MemoryMaintenancePlan["action"], "none">;
    outcome: "completed" | "partial" | "failed" | "cancelled" | "interrupted";
    message: string;
    phase?: VSSProgressEvent["phase"];
    filesDone?: number;
    filesTotal?: number;
    lexicalRowsDone?: number;
    lexicalRowsTotal?: number;
    failed?: number;
    errorCode?: string;
    startedAt: number;
    finishedAt: number;
}

export interface MemoryDecisionResult {
    decision: MemoryDecision;
    message?: string;
    /** Host-only fact for a currently running Chat preparation; never model-facing. */
    preparationState?: "running";
}

export interface MemoryApprovalCopy {
    title: string;
    primaryAction: string;
    secondaryAction: string;
    cancelAction: string;
}

const DECLINE_COOLDOWN_MS = 10 * 60 * 1000;
const AUTO_MEMORY_POLICY = "auto-refresh-after-prepare";
const AUTO_FLUSH_RETRY_DELAYS_MS = [60_000, 5 * 60_000, 15 * 60_000];
const STARTUP_RECONCILE_DELAY_MS = 60_000;
const PREPARE_RECONCILE_DELAY_MS = 5_000;
const RESUME_RECONCILE_DELAY_MS = 30_000;
const PERIODIC_RECONCILE_INTERVAL_MS = 60 * 60_000;
const QUIET_AUTO_FLUSH_DELAY_MS = 30_000;
const DESKTOP_VERIFY_DELAY_MS = 1_000;
const MOBILE_VERIFY_DELAY_MS = 5_000;
type MemoryApprovalContext = "chat" | "command";
type BackgroundTaskKind = "flush" | "reconcile" | "verify";
type MemoryPreparationAction = Exclude<MemoryMaintenancePlan["action"], "none">;
type MemoryRebuildRecoveryReason = "first-use" | "settings-changed" | "local-memory-missing";
interface ActivePreparationIdentity {
    id: number;
    action: MemoryPreparationAction;
    lifecycleVersion: number;
    controller?: AbortController;
}
interface ActivePreparationRun extends ActivePreparationIdentity {
    promise: Promise<MemoryPrepareResult>;
    origin: "chat" | "shared";
    hasSharedConsumer: boolean;
    chatConsumers: Set<number>;
    notificationTarget?: ChatNotificationTarget;
    embeddingConfigurationIdentity?: string;
    userCancelled?: boolean;
}
interface MemoryAdmissionOwner extends ActivePreparationIdentity {
    previousPolicy: string;
}
interface MemoryPolicyAdmissionResult {
    enabled: boolean;
    previousPolicy: string | null;
}
interface MemoryPreparationAcquisition {
    promise: Promise<MemoryPrepareResult>;
    run: ActivePreparationRun | null;
}
type ChatOperationResult<T> =
    | { aborted: true }
    | { aborted: false; value: T };

interface MemoryProgressDisplay {
    notice?: Notice;
    cancelButton?: HTMLButtonElement;
    update(text: string): void;
    showAgain(status: MemoryPreparationStatus): void;
    dispose(): void;
}

type MemoryPreparationDisplayState = {
    active: MemoryPreparationStatus | null;
    lastPreparation: MemoryPreparationOutcome | null;
};
type MemoryPreparationCardInput = Omit<ChatMemoryCard, "progress" | "onClose">;
type MemoryPreparationCardBuilder = (state: MemoryPreparationDisplayState) => MemoryPreparationCardInput | null;

interface MemoryPreparationDisplay {
    mode: MemoryStatusDisplayMode;
    buildCard: MemoryPreparationCardBuilder;
    observedPreparation?: ActivePreparationIdentity;
    settledPreparation?: boolean;
    requestClosed?: () => void;
}

export interface MemoryChatReadinessOptions {
    existingOnly?: boolean;
    /** Return after an accepted Chat preparation starts; the run owner remains cancellable. */
    backgroundPreparation?: boolean;
    /** Admission-time check composed by the actual source-scoped Memory host. */
    beforePreparation?: () => void;
}

function awaitChatOperation<T>(
    operation: Promise<T>,
    signal?: AbortSignal,
): Promise<ChatOperationResult<T>> {
    if (!signal) {
        return operation.then((value) => ({ aborted: false, value }));
    }
    if (signal.aborted) {
        void operation.catch(() => undefined);
        return Promise.resolve({ aborted: true });
    }
    let cleanup = (): void => undefined;
    const aborted = new Promise<ChatOperationResult<T>>(resolve => {
        const onAbort = () => {
            cleanup();
            resolve({ aborted: true });
        };
        cleanup = () => signal.removeEventListener("abort", onAbort);
        signal.addEventListener("abort", onAbort, { once: true });
        if (signal.aborted) {
            onAbort();
        }
    });
    return Promise.race([
        operation.then(
            (value) => {
                cleanup();
                return { aborted: false, value };
            },
            (error) => {
                cleanup();
                throw error;
            },
        ),
        aborted,
    ]);
}

export const MEMORY_USER_FORBIDDEN_TERMS = [
    "VSS",
    "RAG",
    "embedding",
    "SQLite",
    "OPFS",
    "chunks",
    "backend",
    "stale",
    "fallback",
    "vector",
];

export const MEMORY_APPROVAL_SECTIONS = [
    {
        title: "Data",
        body: "Your notes will not be changed or deleted.",
    },
    {
        title: "AI provider",
        body: "To prepare memory, note text may be sent to your configured AI provider.",
    },
    {
        title: "Memory search",
        body: "When Memory is ready, your question may be sent to your configured AI provider to search Memory. This does not send all note text.",
    },
    {
        title: "Background updates",
        body: "After Memory is prepared, changed note text may be sent to your configured AI provider while updates continue in the background. You can turn this off in Advanced memory controls.",
    },
    {
        title: "Cost",
        body: "This may use AI credits or API calls. Unchanged notes will be skipped when possible.",
    },
];

function getLocalizedMemoryApprovalSections(
    plan: MemoryMaintenancePlan,
    locale: PluginLocale,
    connectionName?: string,
): typeof MEMORY_APPROVAL_SECTIONS {
    if (plan.action === "rebuild-lexical") {
        return [
            {
                title: pluginT("plugin.memory.approval.section.lexicalData.title", locale),
                body: pluginT("plugin.memory.approval.section.lexicalData.body", locale),
            },
            {
                title: pluginT("plugin.memory.approval.section.lexicalLocal.title", locale),
                body: pluginT("plugin.memory.approval.section.lexicalLocal.body", locale),
            },
        ];
    }
    return [
        {
            title: pluginT("plugin.memory.approval.section.data.title", locale),
            body: pluginT("plugin.memory.approval.section.data.body", locale),
        },
        {
            title: pluginT("plugin.memory.approval.section.provider.title", locale),
            body: connectionName
                ? pluginT("plugin.memory.approval.section.provider.namedBody", locale, { name: connectionName })
                : pluginT("plugin.memory.approval.section.provider.body", locale),
        },
        {
            title: pluginT("plugin.memory.approval.section.search.title", locale),
            body: pluginT("plugin.memory.approval.section.search.body", locale),
        },
        {
            title: pluginT("plugin.memory.approval.section.background.title", locale),
            body: pluginT("plugin.memory.approval.section.background.body", locale),
        },
        {
            title: pluginT("plugin.memory.approval.section.cost.title", locale),
            body: pluginT("plugin.memory.approval.section.cost.body", locale),
        },
    ];
}

export function getMemoryApprovalCopy(
    plan: MemoryMaintenancePlan,
    context: MemoryApprovalContext = "chat",
    locale: PluginLocale = getPluginUiLanguage(),
): MemoryApprovalCopy {
    const titleByReason: Record<MemoryPlanReason, string> = {
        "ready": pluginT("plugin.memory.approval.title.ready", locale),
        "first-use": pluginT("plugin.memory.approval.title.firstUse", locale),
        "changed-notes": pluginT("plugin.memory.approval.title.changedNotes", locale),
        "local-memory-missing": pluginT("plugin.memory.approval.title.localMissing", locale),
        "settings-changed": pluginT("plugin.memory.approval.title.settingsChanged", locale),
        "lexical-profile-stale": pluginT("plugin.memory.approval.title.lexicalChanged", locale),
        "unavailable": pluginT("plugin.memory.approval.title.unavailable", locale),
    };

    return {
        title: titleByReason[plan.reason],
        primaryAction: plan.action === "refresh"
            ? pluginT("plugin.memory.approval.primary.update", locale)
            : plan.action === "rebuild-lexical"
                ? pluginT("plugin.memory.approval.primary.rebuildSearch", locale)
                : pluginT("plugin.memory.approval.primary.prepare", locale),
        secondaryAction: context === "chat"
            ? pluginT("plugin.memory.approval.secondary.answerNow", locale)
            : pluginT("plugin.memory.approval.secondary.notNow", locale),
        cancelAction: pluginT("plugin.memory.approval.cancel", locale),
    };
}

function memoryT(key: string, params?: Readonly<Record<string, string | number>>, fallback?: string): string {
    return pluginT(key, getPluginUiLanguage(), params, fallback);
}

export class MemoryManager {
    private readonly host: MemoryHost;
    private readonly vss: VSS;
    private lastAnswerNowAt = 0;
    private started = false;
    private autoFlushTimer: PlatformTimeoutHandle | null = null;
    private verifyTimer: PlatformTimeoutHandle | null = null;
    private reconcileTimer: PlatformTimeoutHandle | null = null;
    private periodicReconcileTimer: PlatformIntervalHandle | null = null;
    private maintenanceQueue: Promise<void> = Promise.resolve();
    private backgroundFailureCount = 0;
    private readonly cleanupListeners: Array<() => void> = [];
    private lifecycleVersion = 0;
    private shuttingDown = false;
    private manualCommandInFlight = false;
    private readonly activeOperationControllers = new Set<AbortController>();
    private readonly activeOperationPromises = new Set<Promise<unknown>>();
    private activePreparationStatus: (MemoryPreparationStatus & { id: number; lifecycleVersion: number }) | null = null;
    private activePreparationRun: ActivePreparationRun | null = null;
    private memoryAdmissionOwner: MemoryAdmissionOwner | null = null;
    private nextPreparationId = 1;
    private nextChatPreparationConsumerId = 1;
    private embeddingConfigurationIdentity: string | null = null;
    private embeddingActivationPromise: Promise<void> | null = null;
    private embeddingActivationError: unknown = null;
    private lastPreparation: MemoryPreparationOutcome | null = null;
    private lastPreparationConfigurationIdentity: string | null = null;
    private activePreparationDisplay: MemoryProgressDisplay | null = null;
    private readonly preparationDisplays = new Map<ChatNotificationTarget, MemoryPreparationDisplay>();

    constructor(host: MemoryHost, vss: VSS) {
        this.host = host;
        this.vss = vss;
        if (host.settings.aiConnections) this.embeddingConfigurationIdentity = vss.getEmbeddingConfigurationIdentity();
    }

    /** Configuration owner calls this only after its settings transaction commits. */
    async onEmbeddingConfigurationChanged(): Promise<void> {
        if (!this.host.settings.aiConnections) return;
        const identity = this.vss.getEmbeddingConfigurationIdentity();
        if (identity === this.embeddingConfigurationIdentity && !this.embeddingActivationError) return;
        // Register before draining: the old preparation's admission persistence
        // notifies this same listener and must be allowed to finish.
        this.embeddingConfigurationIdentity = identity;
        this.embeddingActivationError = null;
        this.clearPreparationDisplays();
        this.cancelActivePreparation();
        const lifecycle = this.lifecycleVersion;
        const activate = async () => {
            await this.waitForIdle();
            if (!this.isLifecycleCurrent(lifecycle) || identity !== this.embeddingConfigurationIdentity) return;
            await this.vss.synchronizeEmbeddingConfiguration();
        };
        const previous = this.embeddingActivationPromise;
        const activation = previous ? previous.then(activate, activate) : Promise.resolve().then(activate);
        this.embeddingActivationPromise = activation;
        void activation.then(() => {
            if (this.embeddingActivationPromise !== activation) return;
            this.embeddingActivationPromise = null;
            if (this.isLifecycleCurrent(lifecycle)) this.host.notifyStatusChanged();
        }, (error) => {
            if (this.embeddingActivationPromise !== activation) return;
            this.embeddingActivationPromise = null;
            if (!this.isLifecycleCurrent(lifecycle)) return;
            this.embeddingActivationError = error;
            this.host.log('Could not activate the selected Memory configuration', error);
            this.host.notifyStatusChanged();
        });
        this.host.notifyStatusChanged();
    }

    async getMaintenancePlan(): Promise<MemoryMaintenancePlan> {
        await this.onEmbeddingConfigurationChanged();
        while (this.embeddingActivationPromise) {
            try { await this.embeddingActivationPromise; }
            catch { break; } // Recorded below as a local activation failure, never a first use.
        }
        if (this.embeddingActivationError) return { reason: 'unavailable', action: 'none',
            notesToCheck: 0, requiresApproval: false, canAnswerNow: true };
        return this.vss.getMemoryReadiness();
    }

    getActivePreparationStatus(): MemoryPreparationStatus | null {
        if (!this.activePreparationStatus) return null;
        if (!this.activePreparationRun) return null;
        if (!this.isSamePreparation(this.activePreparationStatus, this.activePreparationRun)) return null;
        if (!this.isLifecycleCurrent(this.activePreparationStatus.lifecycleVersion)) return null;
        return {
            action: this.activePreparationStatus.action,
            message: this.activePreparationStatus.message,
            phase: this.activePreparationStatus.phase,
            filesDone: this.activePreparationStatus.filesDone,
            filesTotal: this.activePreparationStatus.filesTotal,
            chunksEmbedded: this.activePreparationStatus.chunksEmbedded,
            chunksTotal: this.activePreparationStatus.chunksTotal,
            lexicalRowsDone: this.activePreparationStatus.lexicalRowsDone,
            lexicalRowsTotal: this.activePreparationStatus.lexicalRowsTotal,
            failed: this.activePreparationStatus.failed,
            startedAt: this.activePreparationStatus.startedAt,
        };
    }

    getStatusSnapshot(): MemoryStatusSnapshot {
        const vssSnapshot = this.vss.getMemoryStatusSnapshot();
        const enabled = this.isMemoryEnabled();
        const preparation = enabled ? this.getActivePreparationStatus() : null;
        const snapshot: MemoryStatusSnapshot = {
            enabled,
            status: enabled
                ? (preparation ? "preparing" : vssSnapshot.status)
                : "disabled",
            dirtyCount: vssSnapshot.dirtyCount,
            verificationPending: vssSnapshot.verificationPending,
        };
        if (enabled && (this.embeddingActivationPromise || this.embeddingActivationError)) {
            return { enabled, status: this.embeddingActivationError ? 'error' : 'unknown', dirtyCount: 0,
                verificationPending: 0, ...(this.embeddingActivationError ? { lastErrorCode: 'memory-profile-activation-failed' } : {}) };
        }
        if (vssSnapshot.indexedDocumentCount !== undefined) {
            snapshot.indexedDocumentCount = vssSnapshot.indexedDocumentCount;
        }
        if (vssSnapshot.lastErrorCode) {
            snapshot.lastErrorCode = vssSnapshot.lastErrorCode;
        }
        if (preparation) {
            snapshot.preparation = preparation;
        }
        const lastPreparation = this.getSafeLastPreparation();
        if (lastPreparation) snapshot.lastPreparation = lastPreparation;
        return snapshot;
    }

    showPreparationProgress(target?: ChatNotificationTarget): boolean {
        const preparation = this.getActivePreparationStatus();
        if (!preparation) return false;
        if (!target) {
            this.activePreparationDisplay?.showAgain(preparation);
            return true;
        }
        if (target.disposed) return false;
        const display = this.preparationDisplayForActiveRun(target);
        if (display) {
            display.observedPreparation = this.activePreparationRun ?? undefined;
            this.renderPreparationDisplay(target);
            return true;
        }
        return this.showPreparationDisplay(target, "progress", state => (
            state.active ? this.buildDefaultProgressCardInput(state.active) : null
        ));
    }

    showPreparationDisplay(
        target: ChatNotificationTarget,
        mode: MemoryStatusDisplayMode,
        buildCard: MemoryPreparationCardBuilder,
        requestClosed?: () => void,
    ): boolean {
        if (mode === "progress" && !this.getActivePreparationStatus()) return false;
        if (target.disposed) return false;
        this.registerPreparationDisplay(target, mode, buildCard, requestClosed);
        return true;
    }

    private registerPreparationDisplay(
        target: ChatNotificationTarget,
        mode: MemoryStatusDisplayMode,
        buildCard: MemoryPreparationCardBuilder,
        requestClosed?: () => void,
        renderImmediately = true,
    ): void {
        const previous = this.preparationDisplays.get(target);
        // Re-registering the same request only refreshes its card. A different
        // request supersedes this display and must close the previous request.
        if (previous?.requestClosed !== requestClosed) {
            previous?.requestClosed?.();
        }
        this.preparationDisplays.set(target, {
            mode,
            buildCard,
            ...(this.activePreparationRun ? { observedPreparation: this.activePreparationRun } : {}),
            ...(requestClosed ? { requestClosed } : {}),
        });
        if (renderImmediately) this.renderPreparationDisplay(target);
    }

    private preparationDisplayForActiveRun(
        target: ChatNotificationTarget,
    ): MemoryPreparationDisplay | null {
        const display = this.preparationDisplays.get(target);
        const run = this.activePreparationRun;
        if (!display || !run || !this.isActivePreparationCurrent(run)) return null;
        return display;
    }

    private buildDefaultProgressCardInput(status: MemoryPreparationStatus): MemoryPreparationCardInput {
        return {
            title: status.action === "rebuild-lexical"
                ? memoryT("plugin.memory.progress.rebuildingSearch")
                : memoryT("plugin.memory.progress.preparing"),
            summary: "",
            details: [],
            notes: [],
        };
    }

    private renderPreparationDisplay(
        target: ChatNotificationTarget,
        activeOverride?: MemoryPreparationStatus | null,
    ): void {
        const display = this.preparationDisplays.get(target);
        if (!display) return;
        if (target.disposed) {
            this.preparationDisplays.delete(target);
            return;
        }
        const run = this.activePreparationRun;
        if (display.observedPreparation
            && (!run || !this.isSamePreparation(display.observedPreparation, run))) {
            return;
        }
        const active = activeOverride === undefined
            ? this.getActivePreparationStatus()
            : activeOverride;
        const base = display.buildCard({
            active,
            lastPreparation: this.getSafeLastPreparation(),
        });
        if (!base) {
            target.showMemory(null);
            return;
        }
        target.showMemory({
            ...base,
            ...(active
                ? { progress: this.createChatMemoryProgress(active, this.activePreparationRun) }
                : {}),
            onClose: () => this.closePreparationDisplay(target),
        });
    }

    private createChatMemoryProgress(
        status: MemoryPreparationStatus,
        run: ActivePreparationRun | null,
    ): NonNullable<ChatMemoryCard["progress"]> {
        const hasLexicalCount = typeof status.lexicalRowsDone === "number"
            && typeof status.lexicalRowsTotal === "number";
        const hasFileCount = typeof status.filesDone === "number"
            && typeof status.filesTotal === "number";
        const hasCount = status.phase !== "retrying"
            && status.phase !== "finalizing"
            && status.phase !== "cancelling";
        return {
            message: formatChatMemoryProgressMessage(status),
            ...(hasCount && hasLexicalCount
                ? { done: status.lexicalRowsDone, total: status.lexicalRowsTotal }
                : hasCount && hasFileCount
                    ? { done: status.filesDone, total: status.filesTotal }
                    : {}),
            ...(status.action === "rebuild-lexical"
                ? {
                    onCancel: () => {
                        if (status.phase === "finalizing" || status.phase === "cancelling") return;
                        this.cancelPreparationRun(run);
                    },
                    cancelDisabled: status.phase === "finalizing" || status.phase === "cancelling",
                }
                : {}),
        };
    }

    private cancelPreparationRun(run: ActivePreparationRun | null): void {
        if (!run || run.action !== "rebuild-lexical") return;
        if (!this.isActivePreparationCurrent(run)) return;
        run.userCancelled = true;
        run.controller?.abort();
    }

    private closePreparationDisplay(target: ChatNotificationTarget): void {
        const display = this.preparationDisplays.get(target);
        if (!display) return;
        this.preparationDisplays.delete(target);
        display.requestClosed?.();
    }

    private updatePreparationDisplays(activeOverride?: MemoryPreparationStatus | null): void {
        const run = this.activePreparationRun;
        if (!run) return;
        for (const [target, display] of [...this.preparationDisplays]) {
            if (display.observedPreparation
                && this.isSamePreparation(display.observedPreparation, run)) {
                this.renderPreparationDisplay(target, activeOverride);
            }
        }
    }

    private clearPreparationDisplays(): void {
        for (const [target, display] of [...this.preparationDisplays]) {
            this.preparationDisplays.delete(target);
            if (!target.disposed) target.showMemory(null);
            display.requestClosed?.();
        }
    }

    private notifyBoundOrNative(
        message: string,
        target: ChatNotificationTarget | undefined,
        duration: number,
    ): void {
        if (target) {
            target.notify(message, duration);
            return;
        }
        new Notice(message, duration);
    }

    getSafeLastPreparation(): MemoryPreparationOutcome | null {
        const last = this.lastPreparation;
        if (!last) return null;
        if (!this.isMemoryEnabled()) return null;
        const currentIdentity = this.vss.getEmbeddingConfigurationIdentity();
        if (currentIdentity !== this.lastPreparationConfigurationIdentity) return null;
        return { ...last };
    }

    startAutoMaintenance(): void {
        if (this.started) return;
        this.started = true;
        this.shuttingDown = false;
        this.lifecycleVersion++;
        this.scheduleReconcile("startup", STARTUP_RECONCILE_DELAY_MS);
        this.periodicReconcileTimer = setPlatformInterval(() => {
            this.scheduleReconcile("periodic");
        }, PERIODIC_RECONCILE_INTERVAL_MS);

        const scheduleResume = () => this.scheduleReconcile("resume", RESUME_RECONCILE_DELAY_MS);
        const win = getOptionalPlatformWindow();
        if (win) {
            win.addEventListener("focus", scheduleResume);
            this.cleanupListeners.push(() => win.removeEventListener("focus", scheduleResume));
        }
        const doc = getOptionalPlatformDocument();
        if (doc) {
            const onVisibilityChange = () => {
                if (doc.visibilityState === "visible") {
                    scheduleResume();
                }
            };
            doc.addEventListener("visibilitychange", onVisibilityChange);
            this.cleanupListeners.push(() => doc.removeEventListener("visibilitychange", onVisibilityChange));
        }
    }

    cancelActivePreparation(): void {
        this.lifecycleVersion++;
        this.activePreparationRun?.controller?.abort();
        for (const controller of this.activeOperationControllers) {
            controller.abort();
        }
        this.activeOperationControllers.clear();
        this.activePreparationRun = null;
        this.activePreparationStatus = null;
        this.clearPreparationDisplays();
    }

    stopAutoMaintenance(): void {
        this.started = false;
        this.shuttingDown = true;
        this.cancelActivePreparation();
        if (this.autoFlushTimer) {
            clearPlatformTimeout(this.autoFlushTimer);
            this.autoFlushTimer = null;
        }
        if (this.verifyTimer) {
            clearPlatformTimeout(this.verifyTimer);
            this.verifyTimer = null;
        }
        if (this.reconcileTimer) {
            clearPlatformTimeout(this.reconcileTimer);
            this.reconcileTimer = null;
        }
        if (this.periodicReconcileTimer) {
            clearPlatformInterval(this.periodicReconcileTimer);
            this.periodicReconcileTimer = null;
        }
        while (this.cleanupListeners.length > 0) {
            this.cleanupListeners.pop()?.();
        }
    }

    scheduleAutoFlush(reason: string, delayMs = QUIET_AUTO_FLUSH_DELAY_MS): void {
        if (!this.started) return;
        if (!this.isAutoPolicyEnabled()) return;
        if (this.autoFlushTimer) {
            clearPlatformTimeout(this.autoFlushTimer);
        }
        this.autoFlushTimer = setPlatformTimeout(() => {
            this.autoFlushTimer = null;
            this.enqueueBackgroundTask("flush", reason);
        }, Math.max(0, delayMs));
    }

    scheduleVerify(reason: string, delayMs = this.getVerifyDelayMs()): void {
        if (!this.started) return;
        if (!this.isMemoryEnabled()) return;
        if (this.verifyTimer) {
            clearPlatformTimeout(this.verifyTimer);
        }
        this.verifyTimer = setPlatformTimeout(() => {
            this.verifyTimer = null;
            this.enqueueBackgroundTask("verify", reason);
        }, Math.max(0, delayMs));
    }

    scheduleReconcile(reason: string, delayMs = 0): void {
        if (!this.started) return;
        if (!this.isAutoPolicyEnabled()) return;
        if (this.reconcileTimer) {
            clearPlatformTimeout(this.reconcileTimer);
        }
        this.reconcileTimer = setPlatformTimeout(() => {
            this.reconcileTimer = null;
            this.enqueueBackgroundTask("reconcile", reason);
        }, Math.max(0, delayMs));
    }

    async ensureReadyForChat(
        _prompt?: string,
        signal?: AbortSignal,
        preparationOwnerSignal?: AbortSignal,
        options?: MemoryChatReadinessOptions,
        target?: ChatNotificationTarget,
    ): Promise<MemoryDecisionResult> {
        if (signal?.aborted) {
            return { decision: "cancel" };
        }
        const lifecycleToken = this.lifecycleVersion;
        // Only an admitted Chat background run may use its stable owner. A
        // missing or already-aborted owner falls back entirely to the original
        // attempt-synchronous lifecycle.
        const backgroundPreparation = options?.backgroundPreparation === true
            && preparationOwnerSignal !== undefined
            && !preparationOwnerSignal.aborted;
        const embeddingIdentity = this.host.settings.aiConnections ? this.vss.getEmbeddingConfigurationIdentity() : null;
        if (!this.host.settings.memoryEnabled) {
            return { decision: "answer-now" };
        }

        // Restricted task material cannot trigger whole-vault verification or
        // preparation. The actual scoped search still checks the durable marker
        // and current source bodies; this cached status grants no broader read.
        if (options?.existingOnly) {
            return {
                decision: this.isExistingMemoryReadable() ? "use-memory" : "answer-now",
            };
        }

        const initialPlan = await awaitChatOperation(this.getMaintenancePlan(), signal);
        if (initialPlan.aborted) {
            return { decision: "cancel" };
        }
        let plan = initialPlan.value;
        if (!this.isLifecycleCurrent(lifecycleToken)) {
            return { decision: "answer-now" };
        }
        const activePreparation = this.activePreparationRun;
        const canUseActiveExistingMemory = this.isExistingMemoryReadable();
        if (activePreparation
            && this.isActivePreparationCurrent(activePreparation)
            && (backgroundPreparation
                || activePreparation.action === "rebuild"
                || plan.reason === "unavailable"
                || canUseActiveExistingMemory)) {
            if (backgroundPreparation) {
                void this.waitForChatPreparation(activePreparation, preparationOwnerSignal)
                    .catch(() => undefined);
            }
            return {
                decision: canUseActiveExistingMemory ? "use-memory" : "answer-now",
                message: canUseActiveExistingMemory
                    ? memoryT("plugin.memory.message.usingLastPrepared")
                    : memoryT("plugin.memory.message.buildingInBackground"),
                ...(canUseActiveExistingMemory ? {} : { preparationState: "running" as const }),
            };
        }
        if (plan.reason === "unavailable") {
            this.notifyBoundOrNative(memoryT("plugin.memory.notice.unavailableAnswerNow"), target, 5000);
            return {
                decision: "answer-now",
                message: memoryT("plugin.memory.message.prepareFailedAnswerNow"),
            };
        }
        if (this.shouldTryChatFastVerification(plan)) {
            const localMaintenance = await awaitChatOperation(this.canRunLocalMaintenance(), signal);
            if (localMaintenance.aborted) {
                return { decision: "cancel" };
            }
            if (localMaintenance.value) {
                const verification = await awaitChatOperation(
                    this.trackActiveOperation(this.verifyPendingBeforeChat(lifecycleToken, signal)),
                    signal,
                );
                if (verification.aborted) {
                    return { decision: "cancel" };
                }
                if (!this.isLifecycleCurrent(lifecycleToken)) {
                    return { decision: "answer-now" };
                }
                const verifiedPlan = await awaitChatOperation(this.getMaintenancePlan(), signal);
                if (verifiedPlan.aborted) {
                    return { decision: "cancel" };
                }
                plan = verifiedPlan.value;
                if (!this.isLifecycleCurrent(lifecycleToken)) {
                    return { decision: "answer-now" };
                }
            }
        }

        if (plan.reason === "ready" || plan.action === "none" && !plan.requiresApproval) {
            return { decision: "use-memory" };
        }

        if (plan.reason === "changed-notes" && this.isAutoPolicyEnabled()) {
            const autoMaintenance = await awaitChatOperation(this.canRunAutoMaintenance(), signal);
            if (autoMaintenance.aborted) {
                return { decision: "cancel" };
            }
            if (autoMaintenance.value) {
                this.scheduleReconcile("chat", 0);
                if (plan.verificationPending && plan.verificationPending > 0) {
                    this.scheduleVerify("chat");
                }
                this.scheduleAutoFlush("chat", 0);
                return {
                    decision: "use-memory",
                    message: memoryT("plugin.memory.message.usingLastPrepared"),
                };
            } else {
                this.host.log("Memory changed, but background maintenance is waiting for durable local memory.");
                return {
                    decision: "use-memory",
                    message: memoryT("plugin.memory.message.backgroundUnavailable"),
                };
            }
        }

        const canUseExistingMemory = () => this.isExistingMemoryReadable(
            this.getPreparationAction(plan),
        );

        if (plan.reason === "first-use") {
            const effectivePreparationOwnerSignal = preparationOwnerSignal ?? signal;
            if (effectivePreparationOwnerSignal?.aborted) {
                return { decision: "cancel" };
            }
            const prepareLifecycle = this.lifecycleVersion;
            try {
                options?.beforePreparation?.();
            } catch (error) {
                this.host.log("Memory preparation source changed before first-use admission", error);
                return { decision: "answer-now" };
            }
            if (this.host.settings.aiConnections && !await this.vss.consumeFirstUseEligibility()) {
                return { decision: 'answer-now', message: memoryT('plugin.memory.message.prepareFailedAnswerNow') };
            }
            // Durable admission can notify a settings change before it settles.
            // Its first-use permission belongs to the original selection and run.
            if (effectivePreparationOwnerSignal?.aborted) return { decision: 'cancel' };
            if (!this.isLifecycleCurrent(lifecycleToken)
                || embeddingIdentity !== null && embeddingIdentity !== this.vss.getEmbeddingConfigurationIdentity()) {
                return { decision: 'answer-now' };
            }
            try {
                options?.beforePreparation?.();
            } catch (error) {
                this.host.log("Memory preparation source changed after first-use admission", error);
                return { decision: 'answer-now' };
            }
            try {
                void this.startChatPreparation(plan, effectivePreparationOwnerSignal, options, true, target).then((result) => {
                    if (result === null) return;
                    if (!this.isLifecycleCurrent(prepareLifecycle)) return;
                    if (!result.ok) {
                        this.host.log("Background memory prepare did not succeed", result.message);
                    }
                }).catch((error) => {
                    if (this.isLifecycleCurrent(prepareLifecycle)) {
                        this.host.log("Background memory prepare failed", error);
                    }
                });
            } catch (error) {
                if (this.isLifecycleCurrent(prepareLifecycle)) {
                    this.host.log("Background memory prepare failed", error);
                }
            }
            if (signal?.aborted) {
                return { decision: "cancel" };
            }
            return {
                decision: "answer-now",
                message: memoryT("plugin.memory.message.buildingInBackground"),
                preparationState: "running",
            };
        }

        if (this.isAnswerNowCoolingDown()) {
            const useExistingMemory = canUseExistingMemory();
            return {
                decision: useExistingMemory ? "use-memory" : "answer-now",
                message: useExistingMemory
                    ? memoryT("plugin.memory.message.usingLastPrepared")
                    : memoryT("plugin.memory.message.notUsed"),
            };
        }

        const decision = signal
            ? await this.requestApproval(plan, "chat", signal)
            : await this.requestApproval(plan);
        if (signal?.aborted) {
            return { decision: "cancel" };
        }
        if (decision === "cancel") {
            return { decision: "cancel" };
        }

        if (decision === "answer-now") {
            this.lastAnswerNowAt = Date.now();
            const useExistingMemory = canUseExistingMemory();
            return {
                decision: useExistingMemory ? "use-memory" : "answer-now",
                message: useExistingMemory
                    ? memoryT("plugin.memory.message.usingLastPrepared")
                    : memoryT("plugin.memory.message.notUsed"),
            };
        }

        if (!this.isLifecycleCurrent(lifecycleToken) || !this.isMemoryEnabled()) {
            return { decision: "answer-now" };
        }
        if (backgroundPreparation && preparationOwnerSignal?.aborted) {
            return { decision: "cancel" };
        }
        if (embeddingIdentity !== null
            && embeddingIdentity !== this.vss.getEmbeddingConfigurationIdentity()) {
            return { decision: "answer-now" };
        }
        try {
            options?.beforePreparation?.();
        } catch (error) {
            this.host.log("Memory preparation source changed before admission", error);
            return {
                decision: "answer-now",
                message: memoryT("plugin.memory.message.prepareFailedAnswerNow"),
            };
        }

        if (backgroundPreparation) {
            try {
                void this.startChatPreparation(plan, preparationOwnerSignal, options, backgroundPreparation, target).catch((error) => {
                    this.host.log("Background memory prepare failed", error);
                });
            } catch (error) {
                this.host.log("Background memory prepare failed", error);
            }
            const useExistingMemory = canUseExistingMemory();
            return {
                decision: useExistingMemory ? "use-memory" : "answer-now",
                message: useExistingMemory
                    ? memoryT("plugin.memory.message.usingLastPrepared")
                    : memoryT("plugin.memory.message.buildingInBackground"),
                ...(useExistingMemory ? {} : { preparationState: "running" as const }),
            };
        }

        const result = await this.startChatPreparation(plan, signal, options, false, target);
        if (result === null || signal?.aborted) {
            return { decision: "cancel" };
        }
        if (!this.isLifecycleCurrent(lifecycleToken)) {
            return { decision: "answer-now" };
        }
        if (!result.ok) {
            const useExistingMemory = canUseExistingMemory();
            return {
                decision: useExistingMemory ? "use-memory" : "answer-now",
                message: useExistingMemory
                    ? memoryT("plugin.memory.message.usingLastPrepared")
                    : result.message ?? memoryT("plugin.memory.message.prepareFailedAnswerNow"),
            };
        }

        return {
            decision: "use-memory",
            message: result.partial ? memoryT("plugin.memory.notice.updatedPartial") : undefined,
        };
    }

    async prepareMemory(plan: MemoryMaintenancePlan, target?: ChatNotificationTarget): Promise<MemoryPrepareResult> {
        return this.acquirePreparation(plan, "shared", { target }).promise;
    }

    private startChatPreparation(
        plan: MemoryMaintenancePlan,
        ownerSignal?: AbortSignal,
        options?: MemoryChatReadinessOptions,
        detached = false,
        target?: ChatNotificationTarget,
    ): Promise<MemoryPrepareResult | null> {
        if (ownerSignal?.aborted) {
            return Promise.resolve(null);
        }
        const acquisition = this.acquirePreparation(plan, "chat", {
            ownerSignal,
            beforePreparation: options?.beforePreparation,
            target,
        });
        if (!acquisition.run) {
            return acquisition.promise.then((result) => (
                ownerSignal?.aborted ? null : result
            ));
        }
        if (detached) {
            // Keep one real Chat consumer attached until settlement or owner
            // abort. The caller may stop observing this promise immediately.
            void this.waitForChatPreparation(acquisition.run, ownerSignal)
                .catch(() => undefined);
            return acquisition.run.promise;
        }
        return this.waitForChatPreparation(acquisition.run, ownerSignal);
    }

    private acquirePreparation(
        plan: MemoryMaintenancePlan,
        origin: ActivePreparationRun["origin"],
        chatOptions?: {
            ownerSignal?: AbortSignal;
            beforePreparation?: () => void;
            target?: ChatNotificationTarget;
        },
    ): MemoryPreparationAcquisition {
        if (!this.isMemoryEnabled() || this.shuttingDown) {
            return { promise: Promise.resolve({
                ok: false,
                partial: false,
                message: memoryT("plugin.memory.message.prepareFailedAnswerNow"),
            }), run: null };
        }
        const requestedAction = this.getPreparationAction(plan);
        const activePreparation = this.activePreparationRun;
        if (activePreparation) {
            if (this.canReuseActivePreparation(activePreparation, requestedAction)) {
                try {
                    chatOptions?.beforePreparation?.();
                } catch {
                    return {
                        promise: Promise.resolve({
                            ok: false,
                            partial: false,
                            message: memoryT("plugin.memory.message.prepareFailedAnswerNow"),
                        }),
                        run: null,
                    };
                }
                if (origin === "shared") {
                    activePreparation.hasSharedConsumer = true;
                }
                return { promise: activePreparation.promise, run: activePreparation };
            }
            if (this.isActivePreparationCurrent(activePreparation)) {
                return { promise: Promise.resolve({
                    ok: false,
                    partial: false,
                    message: memoryT("plugin.memory.notice.actionAlreadyRunning"),
                }), run: null };
            }
        }

        const activeIdentity: ActivePreparationIdentity = {
            id: this.nextPreparationId++,
            action: requestedAction,
            lifecycleVersion: this.lifecycleVersion,
            controller: new AbortController(),
        };
        chatOptions?.beforePreparation?.();
        const embeddingConfigurationIdentity = this.vss.getEmbeddingConfigurationIdentity();
        const promise = this.trackActiveOperation(
            Promise.resolve().then(() => this.runPreparation(plan, activeIdentity)),
        );
        const run: ActivePreparationRun = {
            ...activeIdentity,
            promise,
            origin,
            hasSharedConsumer: origin === "shared",
            chatConsumers: new Set<number>(),
            ...(chatOptions?.target ? { notificationTarget: chatOptions.target } : {}),
            ...(embeddingConfigurationIdentity !== undefined ? { embeddingConfigurationIdentity } : {}),
        };
        this.activePreparationRun = run;
        for (const [target, display] of [...this.preparationDisplays]) {
            if (target === chatOptions?.target) continue;
            if (display.mode !== "status" || display.observedPreparation || display.settledPreparation) continue;
            display.observedPreparation = run;
            this.renderPreparationDisplay(target);
        }
        const target = chatOptions?.target;
        if (target && !target.disposed) {
            const display = this.preparationDisplays.get(target);
            if (display) {
                display.observedPreparation = run;
                this.renderPreparationDisplay(target);
            } else {
                this.registerPreparationDisplay(
                    target,
                    "progress",
                    state => (state.active ? this.buildDefaultProgressCardInput(state.active) : null),
                    undefined,
                    false,
                );
            }
        }
        const clear = () => {
            this.clearActivePreparation(activeIdentity);
        };
        void promise.then(clear, clear);
        return { promise, run };
    }

    private waitForChatPreparation(
        run: ActivePreparationRun,
        signal?: AbortSignal,
    ): Promise<MemoryPrepareResult | null> {
        const consumerId = this.nextChatPreparationConsumerId++;
        run.chatConsumers.add(consumerId);
        let cleanup = (aborted: boolean): void => undefined;
        const aborted = new Promise<MemoryPrepareResult | null>(resolve => {
            const onAbort = () => {
                cleanup(true);
                resolve(null);
            };
            cleanup = (aborted: boolean) => {
                run.chatConsumers.delete(consumerId);
                signal?.removeEventListener("abort", onAbort);
                if (aborted) {
                    this.abortUnsharedChatPreparation(run);
                }
            };
            signal?.addEventListener("abort", onAbort, { once: true });
            if (signal?.aborted) onAbort();
        });
        return Promise.race([
            run.promise.then(
                (result) => {
                    cleanup(false);
                    return result;
                },
                (error) => {
                    cleanup(false);
                    throw error;
                },
            ),
            aborted,
        ]);
    }

    private abortUnsharedChatPreparation(run: ActivePreparationRun): void {
        if (run.origin !== "chat") return;
        if (run.hasSharedConsumer) return;
        if (run.chatConsumers.size > 0) return;
        if (!this.activePreparationRun || !this.isSamePreparation(this.activePreparationRun, run)) return;
        run.userCancelled = true;
        run.controller?.abort();
    }

    private async runPreparation(plan: MemoryMaintenancePlan, activePreparation: ActivePreparationIdentity): Promise<MemoryPrepareResult> {
        const lifecycleToken = activePreparation.lifecycleVersion;
        const action = activePreparation.action;
        const startedAt = Date.now();
        this.lastPreparation = null;
        this.lastPreparationConfigurationIdentity = null;
        const activeRun = this.activePreparationRun;
        const expectedConfigurationIdentity = activeRun
            && this.isSamePreparation(activeRun, activePreparation)
            ? activeRun.embeddingConfigurationIdentity
            : undefined;
        const setActiveStatus = (
            message: string,
            event?: VSSProgressEvent,
            notify = true,
        ) => {
            if (!this.isActivePreparationCurrent(activePreparation)) return;
            this.activePreparationStatus = {
                id: activePreparation.id,
                lifecycleVersion: activePreparation.lifecycleVersion,
                action,
                message,
                phase: event?.phase,
                filesDone: event?.filesDone,
                filesTotal: event?.filesTotal,
                chunksEmbedded: event?.chunksEmbedded,
                chunksTotal: event?.chunksTotal,
                lexicalRowsDone: event?.lexicalRowsDone,
                lexicalRowsTotal: event?.lexicalRowsTotal,
                failed: event?.failed,
                startedAt,
            };
            if (!notify) return;
            this.host.notifyStatusChanged();
            this.updatePreparationDisplays();
        };
        if (!this.isLifecycleCurrent(lifecycleToken)
            || !this.isMemoryEnabled()
            || expectedConfigurationIdentity !== undefined
                && expectedConfigurationIdentity !== this.vss.getEmbeddingConfigurationIdentity()
            || activePreparation.controller?.signal.aborted) {
            return {
                ok: false,
                partial: false,
                message: memoryT("plugin.memory.message.prepareFailedAnswerNow"),
            };
        }
        const progress = createMemoryProgressDisplay(
            action === "rebuild-lexical"
                ? memoryT("plugin.memory.progress.rebuildingSearch")
                : memoryT("plugin.memory.progress.preparing"),
            action === "rebuild-lexical"
                ? () => this.cancelPreparationRun(activeRun)
                : undefined,
            activeRun?.notificationTarget === undefined,
        );
        this.activePreparationDisplay = progress;
        setActiveStatus(memoryT("plugin.memory.progress.preparing"));
        const shouldUpdateProgress = createMemoryProgressEventGate(
            () => !this.isLifecycleCurrent(lifecycleToken),
        );
        let finalProgressEvent: VSSProgressEvent | undefined;
        const updateProgressAndStatus = (event: VSSProgressEvent) => {
            if (event.phase !== "ready" && event.phase !== "cancelling") {
                finalProgressEvent = event;
            }
            if ((event.phase === "finalizing" || event.phase === "cancelling") && progress.cancelButton) {
                progress.cancelButton.disabled = true;
            }
            const text = formatMemoryProgressEvent(event);
            if (!text) return;
            const shouldUpdate = shouldUpdateProgress(event);
            if (shouldUpdate) progress.update(text);
            setActiveStatus(text, event, shouldUpdate);
        };
        const abortController = activePreparation.controller ?? new AbortController();
        const isRebuild = plan.action !== "refresh";
        const rebuildReason = this.getRebuildRecoveryReason(plan);
        let deferredRebuildHandle: VSSPreparedRebuildHandle | null = null;
        let operationResult: MemoryPrepareResult | undefined;
        let terminalError: unknown;
        let previousApprovalPolicy: string | null = null;
        const rollbackDeferredRebuild = async () => {
            const handle = deferredRebuildHandle;
            if (!handle || !isRebuild) return;
            await this.vss.rollbackPreparedRebuild(handle, rebuildReason);
            if (deferredRebuildHandle === handle) {
                deferredRebuildHandle = null;
            }
        };
        const finishOperation = (result: MemoryPrepareResult): MemoryPrepareResult => {
            operationResult = result;
            return result;
        };
        try {
            if (action === "rebuild-lexical") {
                const lexicalSummary = await this.vss.rebuildLexicalIndex({
                    silent: true,
                    signal: abortController.signal,
                    onProgress: updateProgressAndStatus,
                });
                if (!this.isLifecycleCurrent(lifecycleToken)
                    || abortController.signal.aborted
                    || lexicalSummary.aborted) {
                const aborted = Boolean(lexicalSummary.aborted)
                    && !abortController.signal.aborted
                    && this.isLifecycleCurrent(lifecycleToken);
                operationResult = finishOperation({
                    ok: false,
                    partial: false,
                    aborted,
                    message: memoryT("plugin.memory.message.prepareFailedAnswerNow"),
                });
                return operationResult;
                }
                progress.update(memoryT("plugin.memory.progress.ready"));
                setActiveStatus(memoryT("plugin.memory.progress.ready"));
                this.host.notifyStatusChanged();
                operationResult = finishOperation({ ok: true, partial: false });
                return operationResult;
            }

            progress.update(memoryT("plugin.memory.progress.checking"));
            setActiveStatus(memoryT("plugin.memory.progress.checking"));
            if (this.host.settings.aiConnections) await this.vss.recordPreparationAttempt();
            this.activeOperationControllers.add(abortController);
            if (abortController.signal.aborted) {
                return finishOperation({
                    ok: false,
                    partial: false,
                    message: memoryT("plugin.memory.message.prepareFailedAnswerNow"),
                });
            }
            const operationOptions = {
                silent: true,
                onProgress: updateProgressAndStatus,
                abortSignal: abortController.signal,
                rebuildReason,
                deferAdmission: isRebuild,
            };
            const summary = plan.action === "refresh"
                ? await this.vss.refreshLocalIndex(operationOptions)
                : await this.vss.rebuildLocalIndex(operationOptions);
            const rebuildWasPrepared = isRebuild && !summary.aborted && !(summary.updated === 0 && summary.failed > 0);
            deferredRebuildHandle = rebuildWasPrepared ? summary.preparedRebuildHandle ?? null : null;
            if (rebuildWasPrepared && !deferredRebuildHandle) {
                throw new Error("Memory local state did not return a prepared rebuild handle.");
            }
            if (!this.isLifecycleCurrent(lifecycleToken) || abortController.signal.aborted) {
                await rollbackDeferredRebuild();
                return finishOperation({
                    ok: false,
                    partial: false,
                    summary,
                    message: memoryT("plugin.memory.message.prepareFailedAnswerNow"),
                });
            }
            if (summary.aborted) {
                return finishOperation({
                    ok: false,
                    partial: false,
                    summary,
                    message: memoryT("plugin.memory.message.prepareFailedAnswerNow"),
                });
            }

            if (summary.updated === 0 && summary.failed > 0) {
                return finishOperation({
                    ok: false,
                    partial: false,
                    summary,
                    message: memoryT("plugin.memory.error.prepareFailedAnswerNow"),
                });
            }

            const partial = summary.failed > 0;
            const policyAdmission = await this.enableAutoRefreshAfterPrepare(
                lifecycleToken,
                abortController.signal,
                activePreparation,
            );
            previousApprovalPolicy = policyAdmission.previousPolicy;
            if (!policyAdmission.enabled || !this.isLifecycleCurrent(lifecycleToken) || abortController.signal.aborted) {
                await rollbackDeferredRebuild();
                return finishOperation({
                    ok: false,
                    partial: false,
                    summary,
                    message: memoryT("plugin.memory.message.prepareFailedAnswerNow"),
                });
            }
            if (isRebuild) {
                const rebuildHandle = deferredRebuildHandle;
                if (!rebuildHandle) {
                    throw new Error("Memory local state lost the prepared rebuild handle before admission.");
                }
                const admitted = await this.vss.admitPreparedRebuild(rebuildHandle, { abortSignal: abortController.signal });
                if (!admitted || !this.isLifecycleCurrent(lifecycleToken) || abortController.signal.aborted) {
                    await rollbackDeferredRebuild();
                    if (previousApprovalPolicy !== null) {
                        await this.restoreMemoryApprovalPolicy(previousApprovalPolicy, activePreparation);
                    }
                    return finishOperation({
                        ok: false,
                        partial: false,
                        summary,
                        message: memoryT("plugin.memory.message.prepareFailedAnswerNow"),
                    });
                }
                deferredRebuildHandle = null;
            }
            this.releaseMemoryAdmissionOwner(activePreparation);
            progress.update(memoryT("plugin.memory.progress.ready"));
            setActiveStatus(memoryT("plugin.memory.progress.ready"));
            if (this.isLifecycleCurrent(lifecycleToken)) {
                this.scheduleReconcile("prepare", PREPARE_RECONCILE_DELAY_MS);
                this.host.notifyStatusChanged();
            }
            return finishOperation({
                ok: true,
                partial,
                summary,
                message: summary.storagePersisted === false && Platform.isMobile
                    ? memoryT("plugin.memory.notice.prepareAgainLater")
                    : undefined,
            });
        } catch (error) {
            terminalError = error;
            const shouldRestoreAdmissionPolicy = deferredRebuildHandle !== null
                && previousApprovalPolicy !== null
                && this.isMemoryAdmissionOwner(activePreparation);
            try {
                await rollbackDeferredRebuild();
            } catch (rollbackError) {
                this.host.log("Could not roll back prepared memory", rollbackError);
            }
            if (shouldRestoreAdmissionPolicy && previousApprovalPolicy !== null) {
                try {
                    await this.restoreMemoryApprovalPolicy(previousApprovalPolicy, activePreparation);
                } catch (policyRollbackError) {
                    this.host.log("Could not restore Memory approval policy", policyRollbackError);
                }
            }
            if (!this.isLifecycleCurrent(lifecycleToken) || abortController.signal.aborted) {
                return finishOperation({
                    ok: false,
                    partial: false,
                    message: memoryT("plugin.memory.message.prepareFailedAnswerNow"),
                });
            }
            this.host.log("Could not prepare memory", error);
            return finishOperation({
                ok: false,
                partial: false,
                message: getMemoryPrepareFailureMessage(error),
            });
        } finally {
            this.activeOperationControllers.delete(abortController);
            this.finishPreparationOutcome(
                activePreparation,
                action,
                operationResult,
                terminalError,
                finalProgressEvent,
            );
            this.clearActivePreparationStatus(activePreparation);
            progress.dispose();
            if (this.activePreparationDisplay === progress) this.activePreparationDisplay = null;
        }
    }

    async prepareFromCommand(target?: ChatNotificationTarget): Promise<void> {
        await this.runManualCommand(async () => {
            const activePreparation = this.activePreparationRun;
            if (await this.reuseActivePreparationForCommand("rebuild", target)) return;
            if (activePreparation && this.isActivePreparationCurrent(activePreparation)) {
                this.notifyBoundOrNative(memoryT("plugin.memory.notice.actionAlreadyRunning"), target, 4000);
                return;
            }
            const plan = await this.getMaintenancePlan();
            await this.runApprovedCommandPlan(plan, target);
        }, target);
    }

    async updateFromCommand(target?: ChatNotificationTarget): Promise<void> {
        await this.runManualCommand(async () => {
            const activePreparation = this.activePreparationRun;
            if (await this.reuseActivePreparationForCommand("refresh", target)) return;
            if (activePreparation && this.isActivePreparationCurrent(activePreparation)) {
                this.notifyBoundOrNative(memoryT("plugin.memory.notice.actionAlreadyRunning"), target, 4000);
                return;
            }
            const plan = await this.getMaintenancePlan();
            const actionPlan: MemoryMaintenancePlan = plan.reason === "ready"
                ? {
                    ...plan,
                    reason: "changed-notes",
                    action: "refresh",
                    notesLikelyToUpdate: plan.notesToCheck,
                    requiresApproval: true,
                }
                : plan;
            await this.runApprovedCommandPlan(actionPlan, target);
        }, target);
    }

    private async runManualCommand(command: () => Promise<void>, target?: ChatNotificationTarget): Promise<void> {
        if (this.manualCommandInFlight) {
            this.notifyBoundOrNative(memoryT("plugin.memory.notice.actionAlreadyRunning"), target, 4000);
            return;
        }
        this.manualCommandInFlight = true;
        try {
            await command();
        } finally {
            this.manualCommandInFlight = false;
        }
    }

    private async runApprovedCommandPlan(plan: MemoryMaintenancePlan, target?: ChatNotificationTarget): Promise<void> {
        const requestedAction = this.getPreparationAction(plan);
        if (await this.reuseActivePreparationForCommand(requestedAction, target)) return;
        const activePreparation = this.activePreparationRun;
        if (activePreparation && this.isActivePreparationCurrent(activePreparation)) {
            this.notifyBoundOrNative(memoryT("plugin.memory.notice.actionAlreadyRunning"), target, 4000);
            return;
        }
        if (plan.reason === "ready") {
            this.notifyBoundOrNative(memoryT("plugin.memory.notice.readyNotesUnchanged"), target, 3000);
            return;
        }
        if (plan.reason === "unavailable") {
            this.notifyBoundOrNative(memoryT("plugin.memory.notice.unavailableAskNormally"), target, 5000);
            return;
        }
        const actionPlan: MemoryMaintenancePlan = plan.action === "none"
            ? { ...plan, action: "rebuild", requiresApproval: true }
            : plan;
        const lifecycleToken = this.lifecycleVersion;
        const requestIdentity = this.vss.getEmbeddingConfigurationIdentity();
        const decision = await this.requestApproval(actionPlan, "command");
        if (decision !== "use-memory") return;
        if (!this.isMemoryEnabled() || !this.isLifecycleCurrent(lifecycleToken)
            || requestIdentity !== this.vss.getEmbeddingConfigurationIdentity()) return;
        await this.prepareMemory(actionPlan, target);
    }

    private async reuseActivePreparationForCommand(
        requestedAction: MemoryPreparationAction,
        target?: ChatNotificationTarget,
    ): Promise<boolean> {
        const activePreparation = this.activePreparationRun;
        if (!activePreparation || !this.isActivePreparationCurrent(activePreparation)) return false;
        if (!this.canReuseActivePreparation(activePreparation, requestedAction)) return false;
        if (target) this.showPreparationProgress(target);
        await this.prepareMemory({
            reason: "changed-notes",
            action: requestedAction,
            notesToCheck: 0,
            requiresApproval: true,
            canAnswerNow: true,
        }, target);
        return true;
    }

    private enqueueBackgroundTask(kind: BackgroundTaskKind, reason: string): void {
        const run = this.trackActiveOperation(this.maintenanceQueue.then(
            () => this.runBackgroundTask(kind, reason),
            () => this.runBackgroundTask(kind, reason),
        ));
        this.maintenanceQueue = run.then(() => undefined, () => undefined);
        void run;
    }

    async waitForIdle(): Promise<void> {
        while (this.activeOperationPromises.size > 0) {
            await Promise.allSettled(Array.from(this.activeOperationPromises));
        }
        await this.maintenanceQueue.catch(() => undefined);
    }

    private trackActiveOperation<T>(operation: Promise<T>): Promise<T> {
        this.activeOperationPromises.add(operation);
        const remove = () => this.activeOperationPromises.delete(operation);
        void operation.then(remove, remove);
        return operation;
    }

    private async runBackgroundTask(kind: BackgroundTaskKind, reason: string): Promise<void> {
        const lifecycleToken = this.lifecycleVersion;
        let abortController: AbortController | null = null;
        try {
            if (!this.isLifecycleCurrent(lifecycleToken)) return;
            if (kind === "verify") {
                if (!this.isMemoryEnabled()) return;
                if (!await this.canRunLocalMaintenance()) return;
            } else if (!await this.canRunAutoMaintenance()) {
                return;
            }
            if (!this.isLifecycleCurrent(lifecycleToken)) return;
            abortController = new AbortController();
            this.activeOperationControllers.add(abortController);
            if (!this.isLifecycleCurrent(lifecycleToken)) {
                abortController.abort();
                return;
            }
            if (kind === "flush") {
                const summary = await this.vss.flush({
                    silent: true,
                    reason: "auto-refresh",
                    abortSignal: abortController.signal,
                });
                if (!this.isLifecycleCurrent(lifecycleToken)) return;
                if (summary.aborted) return;
                if (summary.failed > 0) {
                    throw new Error(`Background memory update skipped ${summary.failed} note(s).`);
                }
                this.host.notifyStatusChanged();
                if (this.vss.hasDirtyChanges()) {
                    this.scheduleAutoFlush("dirty-pending", QUIET_AUTO_FLUSH_DELAY_MS);
                }
            } else if (kind === "verify") {
                const summary = await this.vss.verifyPendingChanges({
                    reason,
                    abortSignal: abortController.signal,
                });
                if (!this.isLifecycleCurrent(lifecycleToken)) return;
                if (summary.aborted) return;
                this.host.notifyStatusChanged();
                if (summary.dirtyConfirmed > 0 || this.vss.hasDirtyChanges()) {
                    this.scheduleAutoFlush("verify", 0);
                }
                const hasPendingVerification = summary.hasMore || this.vss.hasPendingVerification();
                if (summary.failed > 0) {
                    this.host.log("Background memory verification skipped some notes", { failed: summary.failed });
                    const delay = AUTO_FLUSH_RETRY_DELAYS_MS[Math.min(this.backgroundFailureCount, AUTO_FLUSH_RETRY_DELAYS_MS.length - 1)];
                    this.backgroundFailureCount++;
                    if (hasPendingVerification) {
                        this.scheduleVerify(`retry:${reason}`, delay);
                    }
                    return;
                }
                if (hasPendingVerification) {
                    this.scheduleVerify(reason);
                }
            } else {
                const summary = await this.vss.reconcileLocalFiles({
                    reason,
                    verifyHashLimit: reason === "periodic" ? 50 : 0,
                    abortSignal: abortController.signal,
                });
                if (!this.isLifecycleCurrent(lifecycleToken)) return;
                if (summary.aborted) return;
                if (summary.failed > 0) {
                    throw new Error(`Background memory reconcile failed for ${summary.failed} note(s).`);
                }
                this.host.notifyStatusChanged();
                if (summary.hasMore) {
                    this.scheduleReconcile(reason, 1_000);
                }
                if (summary.verificationQueued > 0 || this.vss.hasPendingVerification()) {
                    this.scheduleVerify("reconcile");
                }
                if (summary.markedDirty > 0 || this.vss.hasDirtyChanges()) {
                    this.scheduleAutoFlush("reconcile", 0);
                }
            }
            this.backgroundFailureCount = 0;
        } catch (error) {
            if (abortController?.signal.aborted || !this.isLifecycleCurrent(lifecycleToken)) return;
            this.host.log("Background memory maintenance failed", { kind, reason, error });
            const delay = AUTO_FLUSH_RETRY_DELAYS_MS[Math.min(this.backgroundFailureCount, AUTO_FLUSH_RETRY_DELAYS_MS.length - 1)];
            this.backgroundFailureCount++;
            if (kind === "flush") {
                this.scheduleAutoFlush(`retry:${reason}`, delay);
            } else if (kind === "verify") {
                this.scheduleVerify(`retry:${reason}`, delay);
            } else {
                this.scheduleReconcile(`retry:${reason}`, delay);
            }
        } finally {
            if (abortController) {
                this.activeOperationControllers.delete(abortController);
            }
        }
    }

    private shouldTryChatFastVerification(plan: MemoryMaintenancePlan): boolean {
        return (plan.reason === "ready" || plan.action === "none" && !plan.requiresApproval)
            && Boolean(plan.verificationPending && plan.verificationPending > 0);
    }

    private async verifyPendingBeforeChat(
        lifecycleToken: number,
        signal?: AbortSignal,
    ): Promise<void> {
        const abortController = new AbortController();
        const abortFromChat = () => abortController.abort();
        this.activeOperationControllers.add(abortController);
        if (signal?.aborted) {
            abortController.abort();
        } else {
            signal?.addEventListener("abort", abortFromChat, { once: true });
        }
        try {
            if (abortController.signal.aborted) return;
            const summary = await this.vss.verifyPendingChanges({
                reason: "chat",
                fastPath: true,
                abortSignal: abortController.signal,
            });
            if (abortController.signal.aborted || !this.isLifecycleCurrent(lifecycleToken)) return;
            if (summary.aborted) return;
            this.host.notifyStatusChanged();
            if (summary.dirtyConfirmed > 0 || this.vss.hasDirtyChanges()) {
                this.scheduleAutoFlush("verify", 0);
            }
            const hasPendingVerification = summary.hasMore || this.vss.hasPendingVerification();
            if (summary.failed > 0) {
                this.host.log("Chat memory verification skipped some notes", { failed: summary.failed });
                const delay = AUTO_FLUSH_RETRY_DELAYS_MS[Math.min(this.backgroundFailureCount, AUTO_FLUSH_RETRY_DELAYS_MS.length - 1)];
                this.backgroundFailureCount++;
                if (hasPendingVerification) {
                    this.scheduleVerify("chat-retry", delay);
                }
            } else if (hasPendingVerification) {
                this.scheduleVerify("chat");
            }
        } catch (error) {
            if (abortController.signal.aborted || !this.isLifecycleCurrent(lifecycleToken)) return;
            this.host.log("Chat memory verification failed", error);
            this.scheduleVerify("chat-retry");
        } finally {
            signal?.removeEventListener("abort", abortFromChat);
            this.activeOperationControllers.delete(abortController);
        }
    }

    private isAutoPolicyEnabled(): boolean {
        return this.isMemoryEnabled()
            && this.host.settings.memoryApprovalPolicy === AUTO_MEMORY_POLICY;
    }

    private isMemoryEnabled(): boolean {
        return this.host.settings.memoryEnabled;
    }

    /**
     * Existing Memory may answer while lexical or refresh work is pending.
     * This deliberately uses VSS's admitted state, not the UI's preparing overlay;
     * a full rebuild remains answer-now even if the old snapshot is still ready.
     */
    private isExistingMemoryReadable(preparationAction?: MemoryPreparationAction): boolean {
        if (!this.isMemoryEnabled() || this.shuttingDown) return false;
        if (this.embeddingActivationPromise || this.embeddingActivationError) return false;
        if (this.host.settings.aiConnections
            && this.vss.getEmbeddingConfigurationIdentity() !== this.embeddingConfigurationIdentity) return false;
        const activePreparation = this.activePreparationRun;
        if (activePreparation && !this.isActivePreparationCurrent(activePreparation)) return false;
        const action = activePreparation?.action ?? preparationAction;
        if (action === "rebuild") return false;
        return this.vss.getMemoryStatusSnapshot().status === "ready";
    }

    private isLifecycleCurrent(token: number): boolean {
        return !this.shuttingDown && token === this.lifecycleVersion;
    }

    private getPreparationAction(plan: MemoryMaintenancePlan): MemoryPreparationAction {
        if (plan.action === "refresh") return "refresh";
        if (plan.action === "rebuild-lexical") return "rebuild-lexical";
        return "rebuild";
    }

    private canReuseActivePreparation(activePreparation: ActivePreparationRun, requestedAction: MemoryPreparationAction): boolean {
        if (!this.isActivePreparationCurrent(activePreparation)) return false;
        if (activePreparation.controller?.signal.aborted) return false;
        return activePreparation.action === requestedAction
            || activePreparation.action === "rebuild" && requestedAction === "refresh";
    }

    private isActivePreparationCurrent(activePreparation: ActivePreparationIdentity): boolean {
        return Boolean(
            this.activePreparationRun
            && this.isSamePreparation(this.activePreparationRun, activePreparation)
            && this.isLifecycleCurrent(activePreparation.lifecycleVersion),
        );
    }

    private isSamePreparation(left: ActivePreparationIdentity, right: ActivePreparationIdentity): boolean {
        return left.id === right.id && left.lifecycleVersion === right.lifecycleVersion;
    }

    private clearActivePreparation(activePreparation: ActivePreparationIdentity): void {
        if (this.activePreparationRun && this.isSamePreparation(this.activePreparationRun, activePreparation)) {
            this.activePreparationRun = null;
        }
        this.clearActivePreparationStatus(activePreparation);
    }

    private clearActivePreparationStatus(activePreparation: ActivePreparationIdentity): void {
        if (this.activePreparationStatus && this.isSamePreparation(this.activePreparationStatus, activePreparation)) {
            this.activePreparationStatus = null;
        }
    }

    private finishPreparationOutcome(
        activePreparation: ActivePreparationIdentity,
        action: MemoryPreparationAction,
        result: MemoryPrepareResult | undefined,
        error?: unknown,
        finalProgressEvent?: VSSProgressEvent,
    ): void {
        const run = this.activePreparationRun;
        const activeProgress = this.activePreparationStatus
            && this.isSamePreparation(this.activePreparationStatus, activePreparation)
            ? this.activePreparationStatus
            : undefined;
        const progress = finalProgressEvent
            ? {
                action,
                message: formatMemoryProgressEvent(finalProgressEvent),
                phase: finalProgressEvent.phase,
                filesDone: finalProgressEvent.filesDone,
                filesTotal: finalProgressEvent.filesTotal,
                chunksEmbedded: finalProgressEvent.chunksEmbedded,
                chunksTotal: finalProgressEvent.chunksTotal,
                lexicalRowsDone: finalProgressEvent.lexicalRowsDone,
                lexicalRowsTotal: finalProgressEvent.lexicalRowsTotal,
                failed: finalProgressEvent.failed,
                startedAt: activeProgress?.startedAt ?? Date.now(),
            }
            : activeProgress;
        const expectedIdentity = run
            && this.isSamePreparation(run, activePreparation)
            ? run.embeddingConfigurationIdentity ?? null
            : null;
        const currentIdentity = this.vss.getEmbeddingConfigurationIdentity();
        const lifecycleCurrent = this.isActivePreparationCurrent(activePreparation);
        const sameConfiguration = expectedIdentity === currentIdentity;
        if (!lifecycleCurrent || !sameConfiguration) return;

        const outcome: MemoryPreparationOutcome["outcome"] = result?.ok
            ? result.partial ? "partial" : "completed"
            : run?.userCancelled
                ? "cancelled"
                : result?.aborted || result?.summary?.aborted || !this.isLifecycleCurrent(activePreparation.lifecycleVersion)
                    ? "interrupted"
                    : "failed";
        const message = this.getPreparationOutcomeMessage(outcome, action, result, error);
        this.lastPreparationConfigurationIdentity = currentIdentity;
        this.lastPreparation = {
            action,
            outcome,
            message,
            phase: progress?.phase,
            filesDone: progress?.filesDone,
            filesTotal: progress?.filesTotal,
            lexicalRowsDone: progress?.lexicalRowsDone,
            lexicalRowsTotal: progress?.lexicalRowsTotal,
            failed: progress?.failed ?? result?.summary?.failed,
            errorCode: error ? getErrorCode(error) : undefined,
            startedAt: progress?.startedAt ?? Date.now(),
            finishedAt: Date.now(),
        };
        const originHasStatusCard = this.settlePreparationDisplays(run ?? null);
        if (!originHasStatusCard) {
            this.notifyBoundOrNative(
                message,
                run?.notificationTarget,
                outcome === "completed" ? 3000 : 5000,
            );
        }
        this.host.notifyStatusChanged();
    }

    private settlePreparationDisplays(run: ActivePreparationRun | null): boolean {
        let originHasStatusCard = false;
        for (const [target, display] of [...this.preparationDisplays]) {
            const observesRun = display.observedPreparation !== undefined
                && run !== null
                && this.isSamePreparation(display.observedPreparation, run);
            if (!observesRun) continue;
            if (display.mode === "progress") {
                this.preparationDisplays.delete(target);
                if (!target.disposed) target.showMemory(null);
                display.requestClosed?.();
                continue;
            }
            display.observedPreparation = undefined;
            display.settledPreparation = true;
            this.renderPreparationDisplay(target, null);
            if (!target.disposed && run?.notificationTarget === target) originHasStatusCard = true;
        }
        return originHasStatusCard;
    }

    private getPreparationOutcomeMessage(
        outcome: MemoryPreparationOutcome["outcome"],
        action: MemoryPreparationAction,
        result: MemoryPrepareResult | undefined,
        error: unknown,
    ): string {
        if (outcome === "partial") {
            return result?.message ?? memoryT("plugin.memory.notice.updatedPartial");
        }
        if (outcome === "cancelled") return memoryT("plugin.memory.notice.preparationCancelled");
        if (outcome === "interrupted") return memoryT("plugin.memory.notice.preparationInterrupted");
        if (error) return getMemoryPrepareFailureMessage(error);
        if (outcome === "completed") {
            return action === "rebuild-lexical"
                ? memoryT("plugin.memory.notice.searchReadyNotesUnchanged")
                : result?.message ?? memoryT("plugin.memory.notice.readyNotesUnchanged");
        }
        return result?.message ?? memoryT("plugin.memory.message.prepareFailedAnswerNow");
    }

    private async canRunAutoMaintenance(): Promise<boolean> {
        if (!this.isAutoPolicyEnabled()) return false;
        return this.canRunLocalMaintenance();
    }

    private async canRunLocalMaintenance(): Promise<boolean> {
        try {
            return await this.vss.canAutoMaintain();
        } catch (error) {
            this.host.log("Could not check background memory readiness", error);
            return false;
        }
    }

    private async enableAutoRefreshAfterPrepare(
        lifecycleToken: number,
        abortSignal: AbortSignal,
        activePreparation: ActivePreparationIdentity,
    ): Promise<MemoryPolicyAdmissionResult> {
        if (!this.isLifecycleCurrent(lifecycleToken) || abortSignal.aborted || !this.isMemoryEnabled()) {
            return { enabled: false, previousPolicy: null };
        }
        const pendingAdmission = this.memoryAdmissionOwner;
        if (this.host.settings.memoryApprovalPolicy === AUTO_MEMORY_POLICY && !pendingAdmission) {
            return { enabled: true, previousPolicy: null };
        }
        const previousPolicy = pendingAdmission?.previousPolicy ?? this.host.settings.memoryApprovalPolicy;
        this.memoryAdmissionOwner = { ...activePreparation, previousPolicy };
        if (this.host.settings.memoryApprovalPolicy !== AUTO_MEMORY_POLICY) {
            this.host.updateMemorySetting("memoryApprovalPolicy", AUTO_MEMORY_POLICY);
        }
        try {
            await this.host.persistMemoryAdmissionSettings();
        } catch (error) {
            if (!this.isMemoryAdmissionOwner(activePreparation)) {
                throw error;
            }
            if (this.host.settings.memoryApprovalPolicy === AUTO_MEMORY_POLICY) {
                this.host.updateMemorySetting("memoryApprovalPolicy", previousPolicy);
            }
            try {
                await this.host.persistMemoryAdmissionSettings();
            } catch (compensationError) {
                this.releaseMemoryAdmissionOwner(activePreparation);
                throw Object.assign(new Error("Could not persist or compensate the Memory approval policy."), {
                    cause: error,
                    compensationError,
                });
            }
            this.releaseMemoryAdmissionOwner(activePreparation);
            throw error;
        }
        if (this.isLifecycleCurrent(lifecycleToken) && !abortSignal.aborted && this.isMemoryEnabled()) {
            return { enabled: true, previousPolicy };
        }
        if (this.isMemoryAdmissionOwner(activePreparation)
            && this.host.settings.memoryApprovalPolicy === AUTO_MEMORY_POLICY) {
            this.host.updateMemorySetting("memoryApprovalPolicy", previousPolicy);
            await this.host.persistMemoryAdmissionSettings();
        }
        this.releaseMemoryAdmissionOwner(activePreparation);
        return { enabled: false, previousPolicy };
    }

    private async restoreMemoryApprovalPolicy(
        previousPolicy: string,
        activePreparation: ActivePreparationIdentity,
    ): Promise<void> {
        if (!this.isMemoryAdmissionOwner(activePreparation)) return;
        if (this.host.settings.memoryApprovalPolicy !== previousPolicy) {
            this.host.updateMemorySetting("memoryApprovalPolicy", previousPolicy);
        }
        await this.host.persistMemoryAdmissionSettings();
        this.releaseMemoryAdmissionOwner(activePreparation);
    }

    private isMemoryAdmissionOwner(activePreparation: ActivePreparationIdentity): boolean {
        return Boolean(
            this.memoryAdmissionOwner
            && this.isSamePreparation(this.memoryAdmissionOwner, activePreparation),
        );
    }

    private releaseMemoryAdmissionOwner(activePreparation: ActivePreparationIdentity): void {
        if (this.isMemoryAdmissionOwner(activePreparation)) {
            this.memoryAdmissionOwner = null;
        }
    }

    private getRebuildRecoveryReason(plan: MemoryMaintenancePlan): MemoryRebuildRecoveryReason {
        if (plan.reason === "first-use") return "first-use";
        if (plan.reason === "local-memory-missing") return "local-memory-missing";
        return "settings-changed";
    }

    private getVerifyDelayMs(): number {
        return Platform.isMobile ? MOBILE_VERIFY_DELAY_MS : DESKTOP_VERIFY_DELAY_MS;
    }

    private requestApproval(
        plan: MemoryMaintenancePlan,
        context: MemoryApprovalContext = "chat",
        signal?: AbortSignal,
    ): Promise<MemoryDecision> {
        if (signal?.aborted) {
            return Promise.resolve("cancel");
        }
        const connection = this.host.settings.aiConnections
            ? resolveAIConnection(this.host.settings.aiConnections, 'embedding') : undefined;
        const connectionName = connection?.ok ? connection.connection.name : undefined;
        return new Promise((resolve) => {
            new MemoryApprovalModal(this.host.app, plan, resolve, context, signal, connectionName).open();
        });
    }

    private isAnswerNowCoolingDown(): boolean {
        return Date.now() - this.lastAnswerNowAt < DECLINE_COOLDOWN_MS;
    }
}

function getMemoryPrepareFailureMessage(error: unknown): string {
    const code = getErrorCode(error);
    if (code === "opfs-sahpool-locked") {
        return memoryT("plugin.memory.error.localStorageBusy");
    }
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("Local memory storage is busy")) {
        return memoryT("plugin.memory.error.localStorageBusy");
    }
    return memoryT("plugin.memory.message.prepareFailedAnswerNow");
}

function getErrorCode(error: unknown): string | undefined {
    if (error && typeof error === "object" && "code" in error && typeof (error as { code?: unknown }).code === "string") {
        return (error as { code: string }).code;
    }
    return undefined;
}

export class MemoryApprovalModal extends Modal {
    private readonly plan: MemoryMaintenancePlan;
    private readonly onDecision: (decision: MemoryDecision) => void;
    private readonly context: MemoryApprovalContext;
    private readonly signal?: AbortSignal;
    private settled = false;
    private abortListenerAttached = false;

    constructor(
        app: App,
        plan: MemoryMaintenancePlan,
        onDecision: (decision: MemoryDecision) => void,
        context: MemoryApprovalContext = "chat",
        signal?: AbortSignal,
        private readonly connectionName?: string,
    ) {
        super(app);
        this.plan = plan;
        this.onDecision = onDecision;
        this.context = context;
        this.signal = signal;
    }

    onOpen(): void {
        if (this.signal?.aborted) {
            this.resolve("cancel");
            return;
        }
        if (this.signal) {
            this.signal.addEventListener("abort", this.handleAbort, { once: true });
            this.abortListenerAttached = true;
            if (this.signal.aborted) {
                this.resolve("cancel");
                return;
            }
        }
        const { contentEl } = this;
        const locale = getPluginUiLanguage();
        const copy = getMemoryApprovalCopy(this.plan, this.context, locale);
        contentEl.empty();
        contentEl.addClass("pa-memory-modal");
        contentEl.createEl("h2", { text: copy.title });
        contentEl.createEl("p", {
            cls: "pa-memory-modal__intro",
            text: pluginT("plugin.memory.approval.intro", locale),
        });

        for (const section of getLocalizedMemoryApprovalSections(this.plan, locale, this.connectionName)) {
            this.addSection(section.title, section.body);
        }

        const details = contentEl.createDiv({ cls: "pa-memory-modal__details" });
        details.createDiv({
            text: pluginT("plugin.memory.approval.notesToCheck", locale, { count: this.plan.notesToCheck }),
        });
        if (typeof this.plan.notesLikelyToUpdate === "number") {
            details.createDiv({
                text: pluginT("plugin.memory.approval.notesLikelyToUpdate", locale, { count: this.plan.notesLikelyToUpdate }),
            });
        }
        details.createDiv({ text: pluginT("plugin.memory.approval.device", locale) });

        new Setting(contentEl)
            .addButton((button) => {
                button
                    .setCta()
                    .setButtonText(copy.primaryAction)
                    .onClick(() => this.resolve("use-memory"));
            })
            .addButton((button) => {
                if (this.context === "chat") {
                    button
                        .setButtonText(copy.secondaryAction)
                        .onClick(() => this.resolve("answer-now"));
                    return;
                }
                button
                    .setButtonText(copy.cancelAction)
                    .onClick(() => this.resolve("cancel"));
            });
        if (this.context === "chat") {
            new Setting(contentEl)
                .addButton((button) => {
                    button
                        .setButtonText(copy.cancelAction)
                        .onClick(() => this.resolve("cancel"));
                });
        }
    }

    onClose(): void {
        this.contentEl.empty();
        if (!this.settled) {
            this.settle("cancel");
        }
    }

    private addSection(title: string, body: string): void {
        const section = this.contentEl.createDiv({ cls: "pa-memory-modal__section" });
        section.createDiv({ cls: "pa-memory-modal__section-title", text: title });
        section.createDiv({ cls: "pa-memory-modal__section-body", text: body });
    }

    private resolve(decision: MemoryDecision): void {
        if (!this.settle(decision)) return;
        this.close();
    }

    private readonly handleAbort = (): void => {
        this.resolve("cancel");
    };

    private settle(decision: MemoryDecision): boolean {
        if (this.settled) return false;
        this.settled = true;
        if (this.abortListenerAttached) {
            this.signal?.removeEventListener("abort", this.handleAbort);
            this.abortListenerAttached = false;
        }
        this.onDecision(decision);
        return true;
    }
}

function createMemoryProgressNotice(
    title: string,
    onCancel?: () => void,
): MemoryProgressDisplay {
    let notice = createMemoryProgressNoticeInstance(title, onCancel);
    let dismissed = false;
    let lastText: string | undefined;
    const markDismissed = (event: Event) => {
        const target = event.target;
        if (target instanceof HTMLElement && target.closest("button") !== null) return;
        dismissed = true;
    };
    notice.containerEl.addEventListener("click", markDismissed);
    const replaceNotice = () => {
        notice.containerEl.removeEventListener("click", markDismissed);
        notice = createMemoryProgressNoticeInstance(title, onCancel);
        lastText = undefined;
        notice.containerEl.addEventListener("click", markDismissed);
    };
    const setCancelButtonState = (status: MemoryPreparationStatus) => {
        const cancelButton = noticeCancelButtons.get(notice);
        if (cancelButton) {
            cancelButton.disabled = status.phase === "finalizing" || status.phase === "cancelling";
        }
    };
    return {
        get notice() { return notice; },
        get cancelButton() { return noticeCancelButtons.get(notice); },
        update(text: string) {
            if (dismissed || !isNoticeConnected(notice)) {
                if (!isNoticeConnected(notice)) dismissed = true;
                return;
            }
            if (lastText === text) return;
            lastText = text;
            setMemoryProgressStep(notice, text);
        },
        showAgain(status: MemoryPreparationStatus) {
            if (!dismissed && isNoticeConnected(notice)) {
                lastText = status.message;
                setMemoryProgressStep(notice, status.message);
                setCancelButtonState(status);
                return;
            }
            dismissed = false;
            replaceNotice();
            setCancelButtonState(status);
            lastText = status.message;
            setMemoryProgressStep(notice, status.message);
        },
        dispose() {
            notice.containerEl.removeEventListener("click", markDismissed);
            notice.hide();
        },
    };
}

function createMemoryProgressDisplay(
    title: string,
    onCancel?: () => void,
    showInitially = true,
): MemoryProgressDisplay {
    let native = showInitially ? createMemoryProgressNotice(title, onCancel) : null;
    return {
        get notice() { return native?.notice; },
        get cancelButton() { return native?.cancelButton; },
        update(text: string) {
            native?.update(text);
        },
        showAgain(status: MemoryPreparationStatus) {
            native ??= createMemoryProgressNotice(title, onCancel);
            native.showAgain(status);
        },
        dispose() {
            native?.dispose();
            native = null;
        },
    };
}

const noticeCancelButtons = new WeakMap<Notice, HTMLButtonElement>();

function isNoticeConnected(notice: Notice): boolean {
    return notice.containerEl.isConnected && notice.messageEl.isConnected;
}

function createMemoryProgressNoticeInstance(
    title: string,
    onCancel?: () => void,
): Notice {
    const fragment = getPlatformDocument().win.createFragment();
    const wrapper = fragment.createDiv({ attr: { class: "pa-notice" } });
    const header = wrapper.createDiv({ cls: "pa-notice__header" });
    const spinner = header.createDiv({ cls: "pa-notice__spinner" });
    spinner.createSpan({ text: "" });
    header.createSpan({ text: title, attr: { class: "pa-notice__text" } });
    let cancelButton: HTMLButtonElement | undefined;
    if (onCancel) {
        cancelButton = header.createEl("button", {
            text: memoryT("plugin.memory.approval.cancel"),
                attr: { type: "button" },
        });
        cancelButton.addEventListener("click", (event) => {
            event.stopPropagation();
            onCancel();
        }, { once: true });
    }
    wrapper.createDiv({ cls: "pa-notice__body" });
    const notice = new Notice(fragment, 0);
    notice.messageEl.addClass("pa-notice-shell");
    notice.messageEl.parentElement?.addClass("pa-notice-shell");
    notice.messageEl.setCssStyles({
        background: "transparent",
        boxShadow: "none",
        border: "none",
        padding: "0",
    });
    if (cancelButton) noticeCancelButtons.set(notice, cancelButton);
    return notice;
}

function setMemoryProgressStep(notice: Notice, text: string): void {
    const body = notice.messageEl.querySelector<HTMLElement>(".pa-notice__body");
    if (!body) return;
    body.empty();
    body.createDiv({
        cls: "pa-notice__item",
        text,
    });
}

function createMemoryProgressEventGate(
    shouldStop: () => boolean = () => false,
): (event: VSSProgressEvent) => boolean {
    let lastUpdatedAt = 0;
    return (event) => {
        if (shouldStop()) return false;
        const now = Date.now();
        const force = event.phase === "retrying"
            || event.phase === "finalizing"
            || event.phase === "cancelling"
            || event.phase === "ready";
        if (!force && now - lastUpdatedAt < 350) return false;
        lastUpdatedAt = now;
        return true;
    };
}

function formatChatMemoryProgressMessage(status: MemoryPreparationStatus): string {
    if (status.phase === "retrying") return status.message;
    if (status.phase === "ready") return memoryT("plugin.memory.progress.ready");
    if (status.phase === "cancelling") return memoryT("plugin.memory.progress.cancelling");
    if (status.phase === "finalizing") return memoryT("plugin.memory.progress.finalizingSearch");
    if (status.phase === "lexical-rebuilding") {
        return memoryT("plugin.memory.progress.rebuildingSearch");
    }
    if (status.phase === "writing") return memoryT("plugin.memory.progress.savingMemory");
    if (status.phase === "embedding") return memoryT("plugin.memory.progress.preparingNotes");
    if (status.phase === "scanning") return memoryT("plugin.memory.progress.checking");
    return status.message;
}

function formatMemoryProgressEvent(event: VSSProgressEvent): string {
    if (event.phase === "retrying") {
        const seconds = Math.max(1, Math.ceil((event.retryDelayMs ?? 0) / 1000));
        return `Retrying in ${seconds}s`;
    }
    if (event.phase === "ready") {
        return "Ready";
    }
    if (event.phase === "cancelling") {
        return memoryT("plugin.memory.progress.cancelling");
    }
    if (event.phase === "finalizing") {
        return memoryT("plugin.memory.progress.finalizingSearch");
    }
    if (event.phase === "lexical-rebuilding") {
        return formatCountProgress(
            memoryT("plugin.memory.progress.rebuildingSearch"),
            event.lexicalRowsDone,
            event.lexicalRowsTotal,
        );
    }
    if (event.phase === "writing") {
        return formatCountProgress(
            "Saving memory",
            event.filesDone,
            event.filesTotal,
        );
    }
    if (event.phase === "embedding") {
        return formatCountProgress(
            "Preparing notes",
            event.filesDone,
            event.filesTotal,
        );
    }
    if (event.phase === "scanning") {
        return formatCountProgress("Checking notes", event.filesDone, event.filesTotal, event.currentFile);
    }
    return "";
}

function formatCountProgress(label: string, done?: number, total?: number, detail?: string): string {
    const count = typeof done === "number" && typeof total === "number" && total > 0
        ? ` ${Math.min(done, total)}/${total}`
        : "";
    const suffix = detail ? `: ${detail}` : "";
    return `${label}${count}${suffix}`;
}
