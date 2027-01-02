/* Copyright 2023 edonyzpc */

/**
 * Pagelet Orchestrator -- central integration layer.
 *
 * Coordinates the Pagelet icon, native Detail, and foreground review.
 */

import {
    MarkdownView,
    Notice,
    normalizePath,
    View,
} from "obsidian";
import type { WorkspaceLeaf } from "obsidian";

import { getPageletUiLanguage, pageletT } from "../locales/pagelet";
import {
    getPlatformRuntimeTimerScope,
    clearPlatformTimeout,
    setPlatformTimeout,
    type PlatformTimeoutHandle,
} from "../platform-dom";
import {
    AttentionAwareDeliveryStore,
} from "./attention";
import { buildContextualGovernedMemoryState } from "./contextual-memory";
import type {
    PageletFinding,
    PageletAction,
    PageletLayoutType,
    PageletMemoryGovernanceState,
    PageletOpenExtra,
    PageletReadingPosition,
    PageletReadingControls,
} from "./tab/detail-types";
import type { PageletCommandCallbacks } from "./commands";
import { ProactiveHints } from "./hints/ProactiveHints";
import type { PetCorner, PetTaskKind } from "./pet/types";
import { PetView } from "./pet/PetView";
import { ResearchManager } from "./research";

import { AnalysisSessionManager } from "./AnalysisSessionManager";
import { ReviewNoteSaveFlow } from "./ReviewNoteSaveFlow";
import type { PageletHost } from "./PageletHost";
import { serializePageletFindings } from "../share-card/share-card-markdown";
import { ShareCardModal } from "../share-card/share-card-modal";
import {
    createShareCardNoteData,
    createShareCardSelectionData,
} from "../share-card/share-card-source";
import type { ShareCardData } from "../share-card/share-card-types";
import {
    pageletAgentCollectionToDeliveryCandidates,
    pageletReadingSourcePaths,
} from "./agent/delivery-adapter";
import type { PageletAgentDeliveryCandidate } from "./agent/delivery-adapter";
import type { PageletDeepDiscoverActivity } from "./agent/pagelet-deep-discover-scheduler";
import {
    type PageletAgentRunProgress,
    type PageletDeepDiscoverControllerResult,
} from "./agent/types";
import type {
    PageletDetailActions,
    PageletDetailPayload,
    PageletDetailReadingPayload,
} from "./tab/types";
import { splitReviewQueueForSections } from "./tab/review-queue-routing";
import {
    createContextPagerStateFromRetrievalOutcome,
    reviewQueueItemHasUserIntentOrDurableConsequence,
    toReplaySourceRef,
    type PersistedSourceRef,
    type PatternDetectionResult,
    type RetrievalOutcome,
} from "../pa";

// Re-export so existing `import { PageletHost } from "./orchestrator"` keeps working.
export type { PageletHost } from "./PageletHost";

type OnboardingNudgeKind = "maintenance_scan" | "quick_capture";

interface PageletRecentReading {
    memoryReady?: boolean;
    anchorPath: string;
    candidates: PageletAgentDeliveryCandidate[];
    selectedId: string;
    positions: Record<string, PageletReadingPosition>;
    waitingRequestId: string | null;
    emptyReason?: string;
    /** Cold-read projection of the last stopped run for this note. */
    stopped?: boolean;
}

interface PageletDetailReadingSession {
    readonly payload: PageletDetailReadingPayload;
    isActive(): boolean;
    replaceCandidates(
        candidates: readonly PageletAgentDeliveryCandidate[],
        validated?: boolean,
    ): void;
    setWaiting(emptyReason: string, waitingRequestId: string | null): void;
    acceptWaitingResult(requestId: string, candidates: readonly PageletAgentDeliveryCandidate[]): boolean;
}

export class PageletOrchestrator {
    // ---- Components -------------------------------------------------------
    private petView: PetView | null = null;
    private readonly proactiveHints: ProactiveHints;
    private readonly researchManager: ResearchManager;

    // ---- Delegates --------------------------------------------------------
    private readonly sessionManager: AnalysisSessionManager;
    private readonly attentionStore: AttentionAwareDeliveryStore;
    private readonly saveFlow: ReviewNoteSaveFlow;

    // ---- State ------------------------------------------------------------
    private idleTimer: PlatformTimeoutHandle | null = null;
    private hintTimer: unknown = null;
    private readonly activityDebounceTimers = new Map<string, PlatformTimeoutHandle>();
    private currentMarkdownAnchorPath: string | null = null;
    /** Reading invalidation tracks only the data boundary; Agent runs keep the full policy identity. */
    private readingBoundaryIdentity: string | null = null;
    private readonly recentReadings = new Map<string, PageletRecentReading>();
    private readonly availableAgentInsights = new Map<string, PageletAgentDeliveryCandidate[]>();
    private readonly detailReadingSessions = new Map<string, PageletDetailReadingSession[]>();
    private readonly detailReadingSessionsByPayload = new WeakMap<PageletDetailReadingPayload, PageletDetailReadingSession>();
    private readonly detailReadingOpenings = new Map<string, Promise<boolean>>();
    private readonly detailReadingAbortControllers = new Map<string, AbortController>();
    private readonly readingListeners = new Set<(path?: string, event?: "progress" | "controls") => void>();
    private unsubscribeReadingActivity: (() => void) | undefined;
    /** One reminder for the latest delivery on each note, even as its collection grows. */
    private readonly discoveryReminders = new Map<string, { run: string; played: boolean }>();
    private readonly detailNewResultsState = new Map<string, boolean>();
    private onboardingNudge: { kind: OnboardingNudgeKind; generatedAt: string } | null = null;
    private onboardingNudgeAdmissionKey: string | null = null;
    get hasActiveOnboardingNudge(): boolean { return this.onboardingNudge !== null; }
    private patternDetectionNudge: PatternDetectionResult | null = null;
    private patternDetectionNudgeAdmissionKey: string | null = null;
    private foregroundRouteToken = 0;
    private backgroundDiscoveryEnabled: boolean;
    private backgroundDiscoveryEpoch = 0;
    private readonly activeForegroundTimers = new Set<unknown>();
    private readonly runtimeTimers = getPlatformRuntimeTimerScope();
    private destroyed = false;

    // ---- Constants --------------------------------------------------------
    /** 120 s ceiling for any single foreground provider-backed call. */
    private static readonly FOREGROUND_TIMEOUT_MS = 120_000;
    /** 10 minutes of no activity -> Pet enters resting state. */
    private static readonly IDLE_TIMEOUT_MS = 10 * 60 * 1000;
    /** 5 s debounce for note-activity detection (vault modify events). */
    private static readonly ACTIVITY_DEBOUNCE_MS = 5_000;

    constructor(private readonly host: PageletHost) {
        const s = host.settings.pagelet;
        this.backgroundDiscoveryEnabled = s.backgroundDiscoveryEnabled;
        this.attentionStore = new AttentionAwareDeliveryStore({
            storage: host.createPageletAttentionStorage?.(),
            onDiagnostic: (diagnostic) => {
                host.log("Pagelet attention delivery storage fallback", diagnostic);
            },
        });
        // Delegate: analysis session manager
        this.sessionManager = new AnalysisSessionManager();

        // Delegate: review note save flow
        this.saveFlow = new ReviewNoteSaveFlow(host, {
            petTransition: (event) => this.transitionPet(event, "review"),
            petFlashError: () => this.petView?.flashError(),
        });

        // Proactive hints
        this.proactiveHints = new ProactiveHints({
            enabled: s.proactiveHints,
            cooldownMinutes: s.proactiveHintsCooldown,
            quietHours: s.proactiveHintsQuietHours,
        });

        this.unsubscribeReadingActivity = host.subscribeDeepDiscoverActivity?.((path: string) => {
            const activity = this.host.getDeepDiscoverActivity?.(path);
            if (activity && activity.phase !== "idle") this.bindWaitingDetailReading(path);
            const event = activity?.phase === "running" && activity.progress
                ? "progress"
                : "controls";
            for (const listener of this.readingListeners) listener(path, event);
            this.syncPetDiscoveryState();
            if (activity?.phase === "idle" && path === this.currentMarkdownAnchorPath) this.reconcilePetNudge();
        });

        this.researchManager = new ResearchManager(host.app, {
            onResearchComplete: () => undefined,
            onResearchError: (error) => {
                this.host.log("Pagelet research failed", error);
                new Notice(this.t("pagelet.detail.status.actionFailed"), 4000);
            },
        });
    }

    private t(key: string, params?: Readonly<Record<string, string | number>>): string {
        return pageletT(key, getPageletUiLanguage(), params);
    }

    /** Prefer the focused leaf; Pagelet detail can remain the "most recent" leaf after navigation. */
    private getCurrentWorkspaceLeaf(): WorkspaceLeaf | null {
        return this.host.app.workspace.getActiveViewOfType(View)?.leaf
            ?? this.host.app.workspace.getMostRecentLeaf();
    }

    // ======================================================================
    // Public lifecycle
    // ======================================================================

    /**
     * Initialize all components and start the feature lifecycle.
     * Call from `plugin.onload()` after the workspace is ready.
     */
    initialize(): void {
        if (this.destroyed) return;
        const featureScope = this.host.pageletFeatureScope;
        if (!this.host.isFeatureScopeCurrent(featureScope)) return;

        // Workspace event: re-mount Pet when the active leaf changes
        this.host.registerEvent(
            this.host.app.workspace.on("active-leaf-change", (leaf) => {
                if (!this.isFeatureEventCurrent(featureScope)) return;
                this.handleLeafChange(leaf);
            }),
        );
        this.host.registerEvent(
            this.host.app.workspace.on("file-open", () => {
                if (!this.isFeatureEventCurrent(featureScope)) return;
                this.handleFileOpen();
            }),
        );

        // Vault events: markdown-only activity tracking
        this.host.registerEvent(
            this.host.app.vault.on("modify", (file) => {
                if (!this.isFeatureEventCurrent(featureScope)) return;
                if (file.path.endsWith(".md")) {
                    this.handleMarkdownModify(file.path);
                }
            }),
        );
        this.host.registerEvent(
            this.host.app.vault.on("create", (file) => {
                if (!this.isFeatureEventCurrent(featureScope)) return;
                if (file.path.endsWith(".md")) this.invalidateAgentInsightForPaths([file.path]);
            }),
        );
        this.host.registerEvent(
            this.host.app.vault.on("delete", (file) => {
                if (!this.isFeatureEventCurrent(featureScope)) return;
                if (file.path.endsWith(".md")) {
                    this.invalidateAgentInsightForPaths([file.path]);
                }
            }),
        );
        this.host.registerEvent(
            this.host.app.vault.on("rename", (file, oldPath) => {
                if (!this.isFeatureEventCurrent(featureScope)) return;
                if (file.path.endsWith(".md") || oldPath.endsWith(".md")) {
                    this.invalidateAgentInsightForPaths([oldPath, file.path]);
                }
            }),
        );
        this.host.registerEvent(
            this.host.app.metadataCache.on("changed", (file) => {
                if (!this.isFeatureEventCurrent(featureScope) || !file.path.endsWith(".md")) return;
                // Tag-based exclusions may only become visible after vault.modify.
                if (!this.host.isPathAllowedForPagelet(file.path)) {
                    this.invalidateAgentInsightForPaths([file.path]);
                } else {
                    for (const listener of this.readingListeners) listener();
                }
            }),
        );

        // Mount Pet on whatever leaf is currently active. Deep Discover
        // owns all provider-backed background work; legacy preload stays dormant.
        const initialLeaf = this.getCurrentWorkspaceLeaf();
        if (initialLeaf) {
            if (this.isFeatureEventCurrent(featureScope)) this.handleLeafChange(initialLeaf);
        }

        // Begin idle tracking
        if (this.isFeatureEventCurrent(featureScope)) this.resetIdleTimer();
    }

    /**
     * Tear down all components. Call from `plugin.onunload()`.
     * Safe to call multiple times.
     */
    destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;

        this.clearIdleTimer();
        this.clearHintTimer();
        this.clearActivityDebounce();
        for (const timer of this.activeForegroundTimers) this.runtimeTimers.clearTimeout(timer);
        this.activeForegroundTimers.clear();
        this.host.cancelDeepDiscover?.();
        this.unsubscribeReadingActivity?.();
        this.unsubscribeReadingActivity = undefined;
        this.detailReadingOpenings.clear();
        this.clearAgentInsight();
        this.readingListeners.clear();
        this.petView?.destroy();
        this.petView = null;
    }

    /** Synchronously unmount Pet. */
    releasePet(): void {
        if (this.destroyed) return;
        this.clearHintTimer();
        this.petView?.destroy();
        this.petView = null;
    }

    private isFeatureEventCurrent(featureScope: object): boolean {
        return !this.destroyed && this.host.isFeatureScopeCurrent(featureScope);
    }

    /** Apply latest settings to all runtime collaborators. */
    syncSettings(): void {
        if (this.destroyed) return;
        const s = this.host.settings.pagelet;
        if (this.backgroundDiscoveryEnabled !== s.backgroundDiscoveryEnabled) {
            this.backgroundDiscoveryEnabled = s.backgroundDiscoveryEnabled;
            this.backgroundDiscoveryEpoch += 1;
        }
        this.proactiveHints.updateConfig({
            enabled: s.proactiveHints,
            cooldownMinutes: s.proactiveHintsCooldown,
            quietHours: s.proactiveHintsQuietHours,
        });
        if (!s.proactiveHints) this.clearGenericNudgeAdmissions();
        if (!s.enabled) {
            this.host.cancelDeepDiscover?.();
            this.clearAgentInsight();
        } else {
            this.invalidateReadingIfBoundaryChanged();
        }
        if (this.petView) {
            this.petView.stateMachine.proactiveHintsEnabled = s.proactiveHints;
            this.petView.setCorner(s.petCorner);
        }
        this.syncPetVisibility();

        this.refreshHintControls();
        this.syncPetDiscoveryState();
    }

    // ======================================================================
    // Command callbacks
    // ======================================================================

    getCommandCallbacks(): PageletCommandCallbacks {
        return {
            onOpenDetail: () => this.openReadingDetail(),
            onDiscover: () => this.runExplicitDeepDiscoverInDetail(),
            onMaintenanceReview: () => this.runMaintenanceReview(),
            onGraphDiscovery: () => this.runGraphDiscovery(),
            onToggleProactiveHints: () => this.toggleProactiveHints(),
            onMovePetCorner: () => {
                this.cyclePetCorner();
            },
            onTogglePetVisibility: () => {
                this.togglePetVisibility();
            },
        };
    }

    handlePageletDetailClosed(path: string): void {
        if (this.destroyed) return;
        // The host reports the last leaf for this note. A new click must not
        // join its pending cache read. Discovery has an independent lifetime.
        this.detailReadingOpenings.delete(path);
        this.detailReadingAbortControllers.get(path)?.abort();
        this.detailReadingAbortControllers.delete(path);
        this.detailNewResultsState.delete(path);
        if (path === this.currentMarkdownAnchorPath) this.reconcilePetNudge();
        this.syncPetDiscoveryState();
    }

    private async openReadingDetail(): Promise<void> {
        const path = this.host.app.workspace.getActiveFile?.()?.path;
        if (!path?.endsWith(".md")) return;
        await this.openReadingDetailForPath(path);
    }

    private async openReadingDetailForPath(path: string): Promise<boolean> {
        if (this.host.getPageletDetailPathState?.(path) === "live") {
            try {
                if (await this.host.revealPageletDetailViewForPath?.(path)) {
                    this.syncPetDiscoveryState();
                    return true;
                }
            } catch (error) {
                this.host.log("Failed to reveal Pagelet detail view", error);
                new Notice(this.t("pagelet.detail.status.error"), 4000);
                return false;
            }
        }

        const pending = this.detailReadingOpenings.get(path);
        if (pending) {
            return await pending;
        }

        const opening = this.openReadingDetailLeaf(path);
        this.detailReadingOpenings.set(path, opening);
        try {
            return await opening;
        } finally {
            if (this.detailReadingOpenings.get(path) === opening) {
                this.detailReadingOpenings.delete(path);
            }
        }
    }

    private async runExplicitDeepDiscoverInDetail(path?: string): Promise<void> {
        const activeFile = this.host.app.workspace.getActiveFile?.();
        const targetPath = path ?? activeFile?.path;
        if (!targetPath?.endsWith(".md")) return;
        if (!await this.openReadingDetailForPath(targetPath)) return;
        await this.runExplicitDeepDiscover(targetPath);
    }

    private async openReadingDetailLeaf(path: string): Promise<boolean> {
        this.invalidateReadingIfBoundaryChanged();
        this.detailReadingAbortControllers.get(path)?.abort();
        const controller = new AbortController();
        this.detailReadingAbortControllers.set(path, controller);
        const reading = this.recentReadings.get(path) ?? this.createReading(path);
        const boundaryIdentity = this.readingBoundaryIdentity;
        const isReadCurrent = (): boolean => !this.destroyed
            && !controller.signal.aborted
            && this.detailReadingAbortControllers.get(path) === controller
            && this.recentReadings.get(path) === reading;

        if (!this.host.isPathAllowedForPagelet(path)) {
            reading.emptyReason = "stale";
            reading.waitingRequestId = null;
        } else {
            reading.emptyReason = "checking";
            const activity = this.host.getDeepDiscoverActivity?.(path);
            reading.waitingRequestId = reading.candidates.length === 0 && activity && activity.phase !== "idle"
                ? activity.requestId
                : null;
        }

        const payload = this.detailReadingPayload(reading);
        const session = this.detailReadingSessionsByPayload.get(payload);
        if (!session) throw new Error("Expected a registered Pagelet Detail reading session");

        let payloadDelivered = false;
        try {
            await this.host.openPageletDetailView({
                title: pageletT("pagelet.tab.title", getPageletUiLanguage()),
                content: [],
                locale: getPageletUiLanguage(),
                layoutType: "discover",
                sourcePath: path,
                extra: { actions: this.readingDetailActions(payload) },
                reading: payload,
            }, { noteReading: true, hydrateRestoredFromState: true });
            payloadDelivered = true;
            this.syncPetDiscoveryState();
            if (!isReadCurrent()) return false;
            const candidates = await this.readReadingCandidates(path, reading, controller.signal, boundaryIdentity);
            if (candidates === null || !isReadCurrent()) return false;
            if (candidates.length > 0) {
                session.replaceCandidates(candidates, true);
                return true;
            }
            const activity = this.host.getDeepDiscoverActivity?.(path);
            session.setWaiting(
                reading.emptyReason === "checking" ? "empty" : reading.emptyReason ?? "empty",
                activity && activity.phase !== "idle" ? activity.requestId : null,
            );
            if (reading.emptyReason === "empty") {
                void this.refreshReadingSetup(reading);
            }
            return true;
        } catch (error) {
            if (!isReadCurrent()) return false;
            reading.emptyReason = "unavailable";
            reading.waitingRequestId = null;
            session.setWaiting("unavailable", null);
            this.host.log("Failed to open Pagelet detail reading", error);
            if (!payloadDelivered) new Notice(this.t("pagelet.detail.status.error"), 4000);
            return false;
        } finally {
            if (this.detailReadingAbortControllers.get(path) === controller) {
                this.detailReadingAbortControllers.delete(path);
            }
            if (!payloadDelivered) this.removeDetailReadingSession(path, payload);
        }
    }

    private createReading(path: string): PageletRecentReading {
        this.readingBoundaryIdentity = this.host.getDeepDiscoverReadingBoundary?.() ?? null;
        const reading: PageletRecentReading = {
            anchorPath: path, candidates: [], selectedId: "", positions: {}, waitingRequestId: null,
        };
        this.recentReadings.set(path, reading);
        return reading;
    }

    private async readReadingCandidates(
        path: string,
        reading: PageletRecentReading,
        signal: AbortSignal,
        boundaryIdentity: string | null,
    ): Promise<PageletAgentDeliveryCandidate[] | null> {
        let candidates = await this.validateReadingCandidates(reading.candidates, signal, true);
        if (signal.aborted) return null;
        if (candidates.length === 0) {
            const available = this.availableAgentInsights.get(path) ?? [];
            candidates = await this.validateReadingCandidates(available, signal);
            if (signal.aborted) return null;
        }
        if (candidates.length > 0 || !this.host.readDeepDiscover) return candidates;

        const availableBeforeRead = this.availableAgentInsights.get(path) ?? [];
        const result = await this.host.readDeepDiscover({ path, signal });
        // Filtering stale items can also replace the array. Only new deliveries supersede the read.
        const latest = this.availableAgentInsights.get(path) ?? [];
        if (signal.aborted || latest.some(candidate => !availableBeforeRead.includes(candidate))) return null;
        if (result.status !== "cache-hit") {
            reading.emptyReason = result.status;
            return [];
        }

        // The read has checked each source. Commit synchronously while that result is current.
        const cacheIsCurrent = boundaryIdentity === (this.host.getDeepDiscoverReadingBoundary?.() ?? null)
            && this.host.isPathAllowedForPagelet(path)
            && this.host.isDeepDiscoverCommitSealCurrent?.(result.commitSeal, result.collection) === true;
        if (cacheIsCurrent) {
            candidates = pageletAgentCollectionToDeliveryCandidates(result.collection, getPageletUiLanguage());
            this.availableAgentInsights.set(path, candidates);
            this.applyColdReadingState(reading, result, candidates);
        } else candidates = [];
        if (candidates.length === 0) reading.emptyReason = "stale";
        return candidates;
    }

    /**
     * A cold read may carry the last persisted reading projection. Restore it
     * only when this session has no newer in-memory selection or position.
     */
    private applyColdReadingState(
        reading: PageletRecentReading,
        result: Awaited<ReturnType<NonNullable<PageletHost["readDeepDiscover"]>>>,
        candidates: readonly PageletAgentDeliveryCandidate[],
    ): void {
        if (result.status !== "cache-hit") return;
        const readingState = result.readingState;
        if (!readingState || typeof readingState !== "object") return;
        if (!reading.selectedId && typeof readingState.selectedId === "string") {
            reading.selectedId = candidates.some(candidate => candidate.id === readingState.selectedId)
                ? readingState.selectedId
                : "";
        }
        if (readingState.positions && typeof readingState.positions === "object") {
            for (const [id, position] of Object.entries(readingState.positions) as Array<[
                string,
                PageletReadingPosition,
            ]>) {
                if (!(id in reading.positions)) reading.positions[id] = position;
            }
        }
        if (readingState.stopped === true) reading.stopped = true;
    }

    private rememberDeepDiscoverReading(reading: PageletRecentReading): void {
        if (!reading.selectedId || !this.host.isPathAllowedForPagelet(reading.anchorPath)) return;
        try {
            this.host.rememberDeepDiscoverReading?.(
                reading.anchorPath,
                reading.selectedId,
                { ...reading.positions },
            );
        } catch (error) {
            this.host.log("Pagelet Deep Discover reading position was not retained", error);
        }
    }

    private async validateReadingCandidates(
        candidates: readonly PageletAgentDeliveryCandidate[], signal: AbortSignal, preserveStale = false,
    ): Promise<PageletAgentDeliveryCandidate[]> {
        const valid: PageletAgentDeliveryCandidate[] = [];
        for (const candidate of candidates) {
            if (signal.aborted) return [];
            try {
                const current = await this.validateAgentInsight(candidate, signal, "reading");
                if (current || (preserveStale && candidate.staleStatus === "stale")) valid.push(candidate);
            } catch { /* Fail closed per text. */ }
        }
        return valid;
    }

    private readingActivityLabel(path: string): string {
        const activity = this.host.getDeepDiscoverActivity?.(path);
        if (!activity) return "";
        if (activity.phase !== "idle") {
            return activity.phase === "running" && activity.progress
                ? this.readingProgressLabel(activity.progress)
                : this.t(`pagelet.reading.${activity.phase}`);
        }
        const terminal = activity.terminal;
        if (!terminal || terminal.status === "cache-hit") return "";
        if (terminal.status === "verified") {
            return terminal.runtimeCompletion && terminal.runtimeCompletion.loopStatus !== "completed"
                ? this.t("pagelet.deepDiscover.partialResults") : "";
        }
        if (terminal.status === "quiet") {
            if (terminal.reason === "stopped") return "";
            return this.t(terminal.reason === "no-insight" ? "pagelet.deepDiscover.noInsight"
                : terminal.reason === "aborted" ? "pagelet.deepDiscover.cancelled"
                    : terminal.reason === "duplicate" ? "pagelet.deepDiscover.noNewResults"
                        : "pagelet.deepDiscover.incomplete");
        }
        if (terminal.status === "limit") {
            return this.t(terminal.reason === "unavailable"
                ? "pagelet.deepDiscover.unavailable"
                : "pagelet.deepDiscover.limitReached");
        }
        return this.t(terminal.status === "stale" ? "pagelet.deepDiscover.stale"
            : terminal.status === "denied" ? "pagelet.deepDiscover.boundaryDenied"
                : "pagelet.deepDiscover.failed");
    }

    private readingProgressLabel(progress: PageletAgentRunProgress): string {
        const stage = progress.stage === "reading-notes" ? "pagelet.reading.progress.readingNotes"
            : progress.stage === "verifying-sources" ? "pagelet.reading.progress.verifyingSources"
                : "pagelet.reading.progress.organizing";
        const steps = progress.completedSteps > 0
            ? this.t("pagelet.reading.progress.steps", { count: progress.completedSteps })
            : "";
        return [this.t(stage), steps].filter(Boolean).join(" ");
    }

    private async refreshReadingSetup(reading: PageletRecentReading): Promise<void> {
        try {
            const ready = await this.host.isMemoryReadyForPageletDiscovery();
            if (this.recentReadings.get(reading.anchorPath) !== reading || reading.candidates.length) return;
            reading.memoryReady = ready;
            this.handleReadingActivity(reading.anchorPath);
        } catch (error) {
            this.host.log("Pagelet Memory status unavailable", error);
        }
    }

    private emptyReadingHint(reading: PageletRecentReading, actions: PageletAction[], hasStatus: boolean): string {
        const path = reading.anchorPath;
        const preparing = this.host.getMemoryPreparationStatus?.();
        if (preparing) {
            const total = preparing.filesTotal || preparing.chunksTotal;
            const current = preparing.filesTotal ? preparing.filesDone : preparing.chunksEmbedded;
            return total && current !== undefined
                ? this.t("pagelet.detail.preparing.progress", { current, total })
                : this.t("pagelet.detail.preparing");
        }
        if (reading.memoryReady === false) {
            actions.push({
                label: this.t("pagelet.detail.needsSetup.prepare"),
                callback: () => {
                    const pending = this.host.prepareMemoryForPagelet();
                    this.handleReadingActivity(path);
                    void Promise.resolve(pending).then(() => {
                        const current = this.recentReadings.get(path);
                        if (current) return this.refreshReadingSetup(current);
                    }).catch(() => new Notice(this.t("pagelet.detail.status.actionFailed"), 4000));
                },
            });
            return this.t("pagelet.detail.needsSetup");
        }
        const file = this.host.app.vault.getFileByPath?.(path);
        if (file && file.stat.size < 50) {
            actions.push({ label: this.t("pagelet.pet.actionRing.capture"), callback: () => this.host.openQuickCapture() });
            return this.t("pagelet.detail.contextLimited.short");
        }
        if (hasStatus || !this.proactiveHints.enabled || this.host.settings.focusMode) return "";
        const nudge = this.onboardingNudge;
        const hint = nudge?.kind === "maintenance_scan" ? "pagelet.onboarding.maintenanceScan"
            : nudge ? "pagelet.onboarding.quickCapture"
                : reading.memoryReady && !this.attentionStore.isExplanationAcknowledged("ready-empty", "ready-empty-v1")
                    ? "pagelet.detail.readyEmptyTeaching" : null;
        if (!hint) return "";
        actions.push({
            label: this.t("pagelet.onboarding.gotIt"),
            callback: () => {
                if (nudge) {
                    if (nudge !== this.onboardingNudge) return;
                    this.setOnboardingNudge(null);
                    this.host.updatePageletSetting(nudge.kind === "maintenance_scan"
                        ? "maintenanceScanSuggested" : "quickCaptureExplained", true);
                } else {
                    this.attentionStore.acknowledgeExplanation("ready-empty", "ready-empty-v1");
                    this.refreshHintControls();
                }
            },
        });
        return this.t(hint);
    }

    private readingControls(reading: PageletRecentReading): PageletReadingControls {
        const path = reading.anchorPath;
        if (!this.host.isPathAllowedForPagelet(path)) {
            return {
                anchorPath: path,
                label: this.t("pagelet.detail.contextLimited.boundary"),
                actions: [{
                    label: this.t("pagelet.detail.contextLimited.settings"),
                    callback: () => this.host.openPageletSettings(),
                }],
            };
        }
        const latest = this.availableAgentInsights.get(path) ?? [];
        const unreadIds = this.unreadCandidateIds(path);
        const activity = this.host.getDeepDiscoverActivity?.(path);
        const activityLabel = this.readingActivityLabel(path);
        const busy = this.deepDiscoverBusy(path);
        const working = Boolean(activity && activity.phase !== "idle");
        const stopped = !working && (activity?.terminal?.reason === "stopped" || (!activity?.terminal && reading.stopped === true));
        const retentionFailed = activity?.retentionFailed === true;
        const emptyLabel = reading.emptyReason === "checking" ? "pagelet.reading.checking"
            : reading.emptyReason === "stale" ? "pagelet.deepDiscover.stale"
                : reading.emptyReason === "unavailable" ? "pagelet.reading.unavailable" : "pagelet.reading.empty";
        const actions: PageletAction[] = [];
        const hint = !working && !stopped && !latest.length && !reading.candidates.length
            && reading.emptyReason === "empty" ? this.emptyReadingHint(reading, actions, Boolean(activityLabel)) : "";
        const pattern = this.patternDetectionNudge;
        if (pattern && this.canShowPattern(pattern)) {
            actions.push({
                label: this.t("pagelet.tab.patterns.title"),
                callback: () => { void this.openPatternDetail(pattern); },
            }, {
                label: this.t("pagelet.tab.patterns.dismiss"),
                callback: () => {
                    if (this.patternDetectionNudge !== pattern) return;
                    this.setPatternDetectionNudge(null);
                },
            });
        }
        const reminder = this.discoveryReminders.get(path);
        if (reminder && unreadIds.length) {
            actions.push({
                label: this.t("pagelet.detail.later"),
                callback: () => {
                    if (this.discoveryReminders.get(path) !== reminder) return;
                    reminder.played = true;
                    this.reconcilePetNudge();
                },
            });
        }
        const label = stopped ? "" : [
            activityLabel,
            !activityLabel
            && latest.length === 0
            && (reading.candidates.length === 0 || reading.emptyReason === "checking")
                ? hint || this.t(emptyLabel)
                : "",
        ].filter(Boolean).join(" ");
        const stopRequestId = activity && activity.phase !== "idle" ? activity.requestId : null;
        const retainedCandidates = (latest.length > 0 ? latest : reading.candidates)
            .filter(candidate => candidate.staleStatus !== "boundary-changed");
        return {
            anchorPath: path,
            label,
            busy: working,
            actions: [
                {
                    label: this.t("pagelet.reading.discover"),
                    ...(busy ? { busy: true, disabled: true } : {}),
                    callback: () => {
                        if (this.deepDiscoverBusy(path)) return;
                        void this.runExplicitDeepDiscover(path);
                    },
                },
                { label: this.t("pagelet.tab.overview"), callback: () => { void this.openOverviewDetail(path); } },
                ...actions,
            ],
            ...(stopRequestId
                ? {
                    stop: () => {
                        if (!this.host.stopDeepDiscover?.(path, stopRequestId)) return;
                        this.handleReadingActivity(path);
                        this.reconcilePetNudge();
                    },
                }
                : {}),
            unreadIds,
            ...(stopped ? { stopped: true, retainedCount: retainedCandidates.length } : {}),
            ...(retentionFailed ? { retentionFailed: true } : {}),
        };
    }

    private deepDiscoverBusy(path: string): boolean {
        return this.deepDiscoverActivityBusy(this.host.getDeepDiscoverActivity?.(path));
    }

    private deepDiscoverActivityBusy(activity: PageletDeepDiscoverActivity | undefined): boolean {
        if (!activity || activity.phase === "idle") return false;
        // Automatic background work may be preempted by an explicit user run.
        // Unknown/legacy activity is treated as owned by an explicit request.
        return activity.kind !== "automatic";
    }

    private detailReadingPayload(reading: PageletRecentReading): PageletDetailReadingPayload {
        const payload: PageletDetailReadingPayload = {
            anchorPath: reading.anchorPath,
            candidates: [...reading.candidates],
            selectedId: reading.selectedId,
            positions: reading.positions,
            onSelect: () => undefined,
            onPositionChange: (id, position) => {
                reading.positions[id] = position;
                this.rememberDeepDiscoverReading(reading);
            },
            validate: async (candidate, signal, purpose = "reading") => {
                const valid = await this.validateAgentInsight(candidate, signal, purpose);
                if (valid && purpose === "reading") validatedCandidates.add(candidate);
                return valid;
            },
            discuss: async (candidate, signal) => {
                if (!await this.validateAgentInsight(candidate, signal, "action") || signal.aborted) return { status: "invalid" };
                return await this.host.openPageletChatHandoff?.(candidate.pageletAgent.handoff, signal)
                    ?? { status: "unavailable" };
            },
            getReadingControls: () => this.readingControls({
                ...reading, candidates: [...payload.candidates], selectedId: payload.selectedId,
            }),
            subscribe: () => () => undefined,
            getLatestCandidates: () => this.availableAgentInsights.get(reading.anchorPath) ?? [],
        };
        let activeReadingViews = 0;
        const notifyReadingListeners = (): void => {
            for (const listener of this.readingListeners) listener(reading.anchorPath);
        };
        const replaceCandidates = (
            candidates: readonly PageletAgentDeliveryCandidate[],
            validated = false,
        ): void => {
            reading.candidates = [...candidates];
            if (validated) {
                for (const candidate of candidates) {
                    if (candidate.staleStatus === "fresh") validatedCandidates.add(candidate);
                }
            }
            const selected = candidates.find(candidate => candidate.id === reading.selectedId) ?? candidates[0];
            reading.selectedId = selected?.id ?? "";
            reading.emptyReason = undefined;
            reading.waitingRequestId = null;
            payload.candidates = [...candidates];
            payload.selectedId = reading.selectedId;
            notifyReadingListeners();
        };
        const setWaiting = (emptyReason: string, waitingRequestId: string | null): void => {
            reading.emptyReason = emptyReason;
            reading.waitingRequestId = waitingRequestId;
            reading.selectedId = "";
            payload.candidates = [];
            payload.selectedId = "";
            notifyReadingListeners();
        };
        const session: PageletDetailReadingSession = {
            payload,
            isActive: () => activeReadingViews > 0,
            replaceCandidates,
            setWaiting,
            acceptWaitingResult: (requestId, candidates) => {
                if (
                    reading.candidates.length > 0
                    || reading.waitingRequestId !== requestId
                ) return false;
                replaceCandidates(candidates);
                return true;
            },
        };
        const validatedCandidates = new WeakSet<PageletAgentDeliveryCandidate>();
        payload.onSelect = (candidate, acceptedCandidates) => {
            if (acceptedCandidates) {
                reading.candidates = [...acceptedCandidates];
                payload.candidates = [...acceptedCandidates];
            }
            reading.selectedId = candidate.id;
            payload.selectedId = candidate.id;
            if (
                candidate.deliveryReceipt
                && (validatedCandidates.has(candidate)
                    || acceptedCandidates?.includes(candidate) === true
                    || reading.candidates.includes(candidate))
            ) {
                this.attentionStore.markSeen(candidate.deliveryReceipt);
            }
            this.markDetailNewResults(
                reading.anchorPath,
                this.unreadCandidateIds(reading.anchorPath).length > 0,
            );
            this.rememberDeepDiscoverReading(reading);
            this.handleReadingActivity(reading.anchorPath);
            this.reconcilePetNudge();
        };
        payload.subscribe = listener => {
            // Native history can remount a cached payload after its last view unsubscribed.
            const sessions = this.detailReadingSessions.get(reading.anchorPath) ?? [];
            if (!sessions.includes(session) && this.recentReadings.get(reading.anchorPath) === reading) {
                this.detailReadingSessions.set(reading.anchorPath, [...sessions, session]);
            }
            const refresh = (path?: string, event?: "progress" | "controls"): void => {
                if (path !== undefined && path !== reading.anchorPath) return;
                if (event) {
                    listener(event);
                    return;
                }
                for (const candidate of payload.candidates) {
                    if (!this.readingBoundaryIsCurrent(candidate)) candidate.staleStatus = "boundary-changed";
                }
                listener();
            };
            activeReadingViews += 1;
            this.readingListeners.add(refresh);
            return () => {
                activeReadingViews -= 1;
                this.readingListeners.delete(refresh);
                if (activeReadingViews === 0) {
                    this.removeDetailReadingSession(reading.anchorPath, payload);
                }
            };
        };
        this.detailReadingSessionsByPayload.set(payload, session);
        const sessions = this.detailReadingSessions.get(reading.anchorPath) ?? [];
        this.detailReadingSessions.set(reading.anchorPath, [
            ...sessions.filter(item => item !== session && item.isActive()),
            session,
        ]);
        return payload;
    }

    private removeDetailReadingSession(
        path: string,
        payload: PageletDetailReadingPayload,
    ): void {
        const sessions = this.detailReadingSessions.get(path);
        if (!sessions?.some(session => session.payload === payload)) return;
        const remaining = sessions.filter(session => session.payload !== payload);
        if (remaining.length === 0) this.detailReadingSessions.delete(path);
        else this.detailReadingSessions.set(path, remaining);
    }

    private handleReadingActivity(path: string): void {
        for (const listener of this.readingListeners) listener(path, "controls");
        this.syncPetDiscoveryState();
        // A terminal activity does not identify which request produced the cache.
        // Only the accepted result carrying this waiting request may fill its reader.
    }

    private markDetailNewResults(path: string, hasNewResults: boolean, force = false): void {
        if (!force && this.detailNewResultsState.get(path) === hasNewResults) return;
        this.detailNewResultsState.set(path, hasNewResults);
        this.host.markPageletDetailNewResults?.(path, hasNewResults);
    }

    async runMaintenanceReview(): Promise<void> {
        const routeToken = this.beginForegroundRoute("review");
        if (routeToken === null) return;
        try {
            const maintenanceReview = await this.withForegroundTimeout(this.host.runMaintenanceReview({ enqueueProposals: false }));
            if (!this.isCurrentForegroundRoute(routeToken)) return;
            this.transitionPet("analysis-done");
            const locale = getPageletUiLanguage();
            const extra = this.withGlobalLedgerExtra(
                this.withGlobalReviewQueueExtra({ maintenanceReview }),
            );
            const payload: PageletDetailPayload = {
                title: pageletT("pagelet.tab.maintenance.title", locale),
                content: [],
                locale,
                layoutType: "review",
                entryReason: "maintenance",
            };
            const detailExtra = this.detailExtraForTab(extra);
            if (detailExtra) payload.extra = detailExtra;
            await Promise.resolve(this.host.openPageletDetailView(payload));
        } catch (error) {
            if (!this.isCurrentForegroundRoute(routeToken)) return;
            this.transitionPet("analysis-done");
            this.petView?.flashError();
            this.host.log("Pagelet maintenance review failed", error);
            new Notice(this.t("pagelet.detail.status.error"), 4000);
        } finally {
            this.finishForegroundReview();
        }
    }

    async runGraphDiscovery(): Promise<void> {
        const routeToken = this.beginForegroundRoute("discovery");
        if (routeToken === null) return;
        try {
            const graphDiscovery = await this.withForegroundTimeout(this.host.runGraphDiscovery({ enqueueItems: false }));
            if (!this.isCurrentForegroundRoute(routeToken)) return;
            this.transitionPet("analysis-done");
            const locale = getPageletUiLanguage();
            const extra = this.withGlobalLedgerExtra(
                this.withGlobalReviewQueueExtra({ graphDiscovery }),
            );
            const payload: PageletDetailPayload = {
                title: pageletT("pagelet.tab.graphDiscovery.title", locale),
                content: [],
                locale,
                layoutType: "review",
                entryReason: "graph-discovery",
            };
            const detailExtra = this.detailExtraForTab(extra);
            if (detailExtra) payload.extra = detailExtra;
            await Promise.resolve(this.host.openPageletDetailView(payload));
            if (graphDiscovery.totalCount === 0) {
                new Notice(pageletT("pagelet.graphDiscovery.none", locale), 4000);
            }
        } catch (error) {
            if (!this.isCurrentForegroundRoute(routeToken)) return;
            this.transitionPet("analysis-done");
            this.petView?.flashError();
            this.host.log("Pagelet graph discovery failed", error);
            new Notice(this.t("pagelet.detail.status.error"), 4000);
        } finally {
            this.finishForegroundReview();
        }
    }

    private canShowPattern(result: PatternDetectionResult): boolean {
        return this.proactiveHints.enabled && !this.host.settings.focusMode
            && result.patterns.every(pattern => pattern.sourceRefs.every(ref => this.host.isPathAllowedForPagelet(ref.path)));
    }

    private refreshHintControls(): void {
        for (const listener of this.readingListeners) listener(undefined, "controls");
        this.reconcilePetNudge();
    }

    setPatternDetectionNudge(result: PatternDetectionResult | null): void {
        const next = result && result.totalCount > 0 ? result : null;
        if (next && this.patternDetectionNudge?.generatedAt === next.generatedAt) {
            this.patternDetectionNudge = next;
            this.refreshHintControls();
            return;
        }
        this.patternDetectionNudge = next;
        this.patternDetectionNudgeAdmissionKey = null;
        if (this.patternDetectionNudge && this.canAdmitGenericNudge()) {
            const key = `pattern:${this.patternDetectionNudge.generatedAt}`;
            if (this.proactiveHints.onInsightsReady()) {
                this.patternDetectionNudgeAdmissionKey = key;
            }
        }
        this.refreshHintControls();
    }

    setOnboardingNudge(kind: OnboardingNudgeKind | null): boolean {
        if (!kind) {
            this.onboardingNudge = null;
            this.onboardingNudgeAdmissionKey = null;
            this.refreshHintControls();
            return true;
        }
        if (this.onboardingNudge?.kind === kind) {
            this.reconcilePetNudge();
            return this.onboardingNudgeAdmissionKey !== null;
        }
        this.onboardingNudge = { kind, generatedAt: new Date().toISOString() };
        this.onboardingNudgeAdmissionKey = null;
        if (this.canAdmitGenericNudge() && this.proactiveHints.onInsightsReady()) {
            this.onboardingNudgeAdmissionKey = `onboarding:${kind}:${this.onboardingNudge.generatedAt}`;
        }
        this.refreshHintControls();
        return this.onboardingNudgeAdmissionKey !== null;
    }

    private canAdmitGenericNudge(): boolean {
        return Boolean(
            this.host.settings.pagelet.enabled
            && this.host.settings.pagelet.petVisible
            && this.host.settings.pagelet.proactiveHints
            && !this.host.settings.focusMode
            && this.petView,
        );
    }

    private clearGenericNudgeAdmissions(): void {
        this.patternDetectionNudgeAdmissionKey = null;
        this.onboardingNudgeAdmissionKey = null;
    }

    /** Latest delivered candidates that have not been opened as a single item. */
    private unreadCandidateIds(path: string): string[] {
        return (this.availableAgentInsights.get(path) ?? [])
            .filter(candidate => (
                candidate.staleStatus !== "boundary-changed"
                && !(candidate.deliveryReceipt && this.attentionStore.isSeen(candidate.deliveryReceipt))
            ))
            .map(candidate => candidate.id);
    }

    private clearAgentInsight(): void {
        this.saveFlow.cancelReadingSave();
        for (const controller of this.detailReadingAbortControllers.values()) controller.abort();
        this.detailReadingAbortControllers.clear();
        this.detailReadingSessions.clear();
        for (const reading of this.recentReadings.values()) {
            for (const candidate of reading.candidates) candidate.staleStatus = "boundary-changed";
            if (reading.candidates.length === 0) reading.emptyReason = "stale";
        }
        this.readingBoundaryIdentity = null;
        this.recentReadings.clear();
        this.availableAgentInsights.clear();
        this.detailNewResultsState.clear();
        this.discoveryReminders.clear();
        for (const listener of this.readingListeners) listener();
    }

    private invalidateReadingIfBoundaryChanged(): void {
        if (
            this.recentReadings.size === 0
            && this.availableAgentInsights.size === 0
        ) return;
        const current = this.host.getDeepDiscoverReadingBoundary?.() ?? null;
        if (current === this.readingBoundaryIdentity) return;
        this.clearAgentInsight();
    }

    private invalidateAgentInsightForPaths(paths: readonly string[]): void {
        const changed = new Set(paths.map((path) => normalizePath(path)));
        const touches = (
            candidate: PageletAgentDeliveryCandidate | null,
        ): boolean => Boolean(candidate && pageletReadingSourcePaths(candidate.pageletAgent.validationIdentity)
            .some(path => changed.has(normalizePath(path))));
        this.saveFlow.cancelReadingSave(touches);
        for (const [path, candidates] of this.availableAgentInsights) {
            const remaining = candidates.filter(candidate => !touches(candidate));
            if (remaining.length === candidates.length) continue;
            this.availableAgentInsights.set(path, remaining);
            this.markDetailNewResults(path, this.unreadCandidateIds(path).length > 0);
        }
        for (const reading of this.recentReadings.values()) {
            for (const candidate of reading.candidates) {
                if (touches(candidate)) candidate.staleStatus = this.readingBoundaryIsCurrent(candidate) ? "stale" : "boundary-changed";
            }
            reading.candidates = reading.candidates.filter(candidate => candidate.staleStatus !== "boundary-changed");
            if (!reading.candidates.some(candidate => candidate.id === reading.selectedId)) reading.selectedId = "";
        }
        for (const listener of this.readingListeners) listener();
        this.reconcilePetNudge();
        this.syncPetDiscoveryState();
    }

    private handleMarkdownModify(path: string): void {
        this.invalidateAgentInsightForPaths([path]);
        this.handleNoteActivity(path);
    }

    private setPetTaskKind(taskKind: PetTaskKind): void {
        this.petView?.setTaskKind?.(taskKind);
    }

    /** A background Recap owns the Pet only when no task or nudge already owns it. */

    private beginForegroundRoute(taskKind: PetTaskKind): number | null {
        if (this.sessionManager.isForegroundRunInProgress) {
            new Notice(this.t("pagelet.notice.alreadyReviewing"), 4000);
            return null;
        }
        this.sessionManager.beginForegroundRouteRun();
        const routeToken = ++this.foregroundRouteToken;
        this.transitionPet("analysis-start", taskKind);
        return routeToken;
    }

    private finishForegroundReview(): void {
        this.sessionManager.finishForegroundReviewRun();
        if (!this.destroyed && this.petView?.stateMachine.state === "working") {
            this.transitionPet("analysis-done");
        }
    }

    private isCurrentForegroundRoute(routeToken: number): boolean {
        return !this.destroyed && routeToken === this.foregroundRouteToken;
    }

    private withForegroundTimeout<T>(promise: Promise<T>): Promise<T> {
        let timer: unknown;
        const cleanup = (): void => { this.runtimeTimers.clearTimeout(timer); this.activeForegroundTimers.delete(timer); };
        return Promise.race([
            promise.finally(cleanup),
            new Promise<never>((_, reject) => {
                timer = this.runtimeTimers.setTimeout(() => { cleanup(); reject(new Error("Foreground LLM call timed out")); },
                    PageletOrchestrator.FOREGROUND_TIMEOUT_MS);
                this.activeForegroundTimers.add(timer);
            }),
        ]);
    }

    private transitionPet(event: "analysis-start" | "analysis-done" | "insights-ready", taskKind?: PetTaskKind): void {
        if (event === "analysis-start" && taskKind) {
            this.setPetTaskKind(taskKind);
        }
        this.petView?.stateMachine.transition(event);
        if (event !== "analysis-start") this.reconcilePetNudge();
    }

    private clearHintTimer(): void {
        if (this.hintTimer !== null) this.runtimeTimers.clearTimeout(this.hintTimer);
        this.hintTimer = null;
    }

    private reconcilePetNudge(): void {
        this.clearHintTimer();
        if (this.destroyed) return;
        const pet = this.petView;
        if (!pet?.rootEl) return;
        const path = this.currentMarkdownAnchorPath;
        const reminder = path && this.host.isPathAllowedForPagelet(path)
            && !this.pageletDetailIsVisible(path) && this.unreadCandidateIds(path).length
            ? this.discoveryReminders.get(path) : undefined;
        const key = this.canAdmitGenericNudge() && !pet.actionRingOpen
            ? reminder ? "discovery:" + path + ":" + reminder.run
                : this.patternDetectionNudgeAdmissionKey ?? this.onboardingNudgeAdmissionKey
            : null;
        pet.cancelStaleNudgeCue?.(key ?? "");
        if (key && reminder?.played) return;
        const delay = key ? this.proactiveHints.delayUntilEligibleMs() : null;
        if (!key || delay !== 0) {
            if (pet.stateMachine.state === "nudge") pet.stateMachine.forceState("idle");
            if (delay !== null && delay > 0) {
                this.hintTimer = this.runtimeTimers.setTimeout(() => this.reconcilePetNudge(), delay);
            }
            return;
        }
        if (pet.stateMachine.state === "working") return;
        if (pet.stateMachine.state !== "nudge") pet.stateMachine.forceState("nudge");
        pet.playNudgeCue?.(key, () => {
            if (this.destroyed || pet !== this.petView || path !== this.currentMarkdownAnchorPath) return;
            if (reminder) reminder.played = true;
            else if (key === this.patternDetectionNudgeAdmissionKey) this.patternDetectionNudgeAdmissionKey = null;
            else if (key === this.onboardingNudgeAdmissionKey) this.onboardingNudgeAdmissionKey = null;
            else return;
            this.proactiveHints.recordHintPresented();
        });
    }

    private withContextPagerExtra(extra: PageletOpenExtra | undefined, layoutType: PageletLayoutType): PageletOpenExtra | undefined {
        if (!this.host.settings.contextPager.enabled) return extra;
        if (extra?.contextPager) return extra;
        const outcome = this.contextPagerOutcomeForDetail(extra, layoutType);
        if (!outcome) return extra;
        return {
            ...(extra ?? {}),
            contextPager: createContextPagerStateFromRetrievalOutcome(outcome, {
                runId: `pagelet-${layoutType}-${outcome.id}`,
                skippedScopes: outcome.missingScopeHints ?? [],
            }),
        };
    }

    private contextPagerOutcomeForDetail(
        extra: PageletOpenExtra | undefined,
        layoutType: PageletLayoutType,
    ): RetrievalOutcome | null {
        const used = new Map<string, PersistedSourceRef>();
        const skipped = new Map<string, RetrievalOutcome["skippedSources"][number]>();
        const addUsedPath = (path: string, whyShown: string[]): void => {
            const normalized = normalizePath(path);
            if (!normalized || used.has(normalized)) return;
            used.set(normalized, toReplaySourceRef({ path: normalized, whyShown }));
        };
        const addSkippedPath = (path: string, reason: "privacy excluded"): void => {
            const normalized = normalizePath(path);
            if (!normalized || skipped.has(normalized)) return;
            skipped.set(normalized, {
                ...toReplaySourceRef({ path: normalized, whyShown: [reason] }),
                skippedReason: reason,
                boundaryReason: "data_boundary",
            });
        };
        if (extra?.sourcePath) {
            if (this.host.isPathAllowedForPagelet(extra.sourcePath)) addUsedPath(extra.sourcePath, ["Current note"]);
            else addSkippedPath(extra.sourcePath, "privacy excluded");
        }
        for (const connection of extra?.connections ?? []) {
            addUsedPath(connection.fromNote, ["Connection discovery source"]);
            addUsedPath(connection.toNote, ["Related source"]);
        }
        if (used.size === 0 && skipped.size === 0) return null;

        const skippedSources: RetrievalOutcome["skippedSources"] = [];
        skippedSources.push(...skipped.values());
        return {
            id: `${Date.now().toString(36)}-${layoutType}`,
            status: used.size > 0
                ? skippedSources.length > 0 ? "partial_evidence" : "evidence_found"
                : "blocked_by_privacy",
            taskKind: `pagelet_${layoutType}`,
            scope: layoutType,
            sources: [...used.values()],
            skippedSources,
            whyShown: [used.size > 0
                ? "Pagelet used the active anchor and its returned sources"
                : "Pagelet kept the excluded active note outside the request"],
            dataBoundarySnapshotId: "current-policy",
            lanes: ["source", "activity"],
        };
    }

    private withReviewQueueExtra(extra: PageletOpenExtra | undefined): PageletOpenExtra | undefined {
        const scopePaths = extra?.sourcePath && this.detailSourceIsAllowed(extra.sourcePath) ? [normalizePath(extra.sourcePath)] : [];
        if (scopePaths.length === 0) return extra;
        const items = this.host.listReviewQueueItems({
            scopePaths,
            statuses: ["suggested", "accepted", "edited", "snoozed", "failed"],
        }).filter(reviewQueueItemHasUserIntentOrDurableConsequence);
        if (items.length === 0) return extra;
        return {
            ...(extra ?? {}),
            reviewQueue: {
                items,
                totalCount: items.length,
            },
        };
    }

    private async dismissReviewQueueItem(id: string): Promise<void> {
        const result = await this.host.dismissReviewQueueItem(id);
        if (!result.ok) {
            this.host.log("Failed to dismiss Review Queue item", result.reason);
            throw new Error(result.reason);
        }
    }

    private async runAutomaticDeepDiscover(
        path: string,
        triggerReason: "leave-note" | "edit-idle" | "open-changed-note",
    ): Promise<void> {
        if (
            this.destroyed
            || !this.host.settings.pagelet.enabled
            || !this.host.settings.pagelet.backgroundDiscoveryEnabled
            || !this.host.runDeepDiscover
            || !path.endsWith(".md")
            || !this.host.isPathAllowedForPagelet(path)
        ) return;
        const automaticEpoch = this.backgroundDiscoveryEpoch;
        try {
            const pending = this.host.runDeepDiscover({
                path,
                triggerReason,
                onDelivery: (delivered) => {
                    if (!this.isAutomaticDeliveryCurrent(path, automaticEpoch, delivered)) return;
                    this.acceptDeepDiscoverResult(delivered, { path });
                },
            });
            this.bindWaitingDetailReading(path);
            const result = await pending;
            if (
                this.destroyed
                || !this.host.settings.pagelet.enabled
                || !this.host.settings.pagelet.backgroundDiscoveryEnabled
                || automaticEpoch !== this.backgroundDiscoveryEpoch
            ) {
                this.host.discardDeepDiscoverResult?.(result);
                return;
            }
            this.acceptDeepDiscoverResult(result, { path });
        } catch (error) {
            this.host.log("Pagelet Deep Discover background run failed", {
                triggerReason,
                error: error instanceof Error ? error.name : "unknown",
            });
        }
    }

    private isAutomaticDeliveryCurrent(
        path: string,
        automaticEpoch: number,
        result: PageletDeepDiscoverControllerResult,
    ): boolean {
        return Boolean(
            !this.destroyed
            && this.host.settings.pagelet.enabled
            && this.host.settings.pagelet.backgroundDiscoveryEnabled
            && automaticEpoch === this.backgroundDiscoveryEpoch
            && this.host.isPathAllowedForPagelet(path)
            && this.deliveryBelongsToActiveRequest(path, result)
        );
    }

    private isExplicitDeliveryCurrent(
        path: string,
        result: PageletDeepDiscoverControllerResult,
    ): boolean {
        return Boolean(
            !this.destroyed
            && this.host.settings.pagelet.enabled
            && this.host.isPathAllowedForPagelet(path)
            && this.deliveryBelongsToActiveRequest(path, result)
        );
    }

    private deliveryBelongsToActiveRequest(
        path: string,
        result: PageletDeepDiscoverControllerResult,
    ): boolean {
        if (result.status !== "verified") return false;
        if (result.insight.anchor.path !== path) return false;
        if (!result.requestId) return true;
        const activity = this.host.getDeepDiscoverActivity?.(path);
        return Boolean(
            activity
            && activity.phase !== "idle"
            && activity.requestId === result.requestId
        );
    }

    private bindWaitingDetailReading(path: string): void {
        const activity = this.host.getDeepDiscoverActivity?.(path);
        const requestId = activity && activity.phase !== "idle" ? activity.requestId : null;
        const reading = this.recentReadings.get(path);
        if (reading && requestId) {
            reading.stopped = false;
        }
        if (!requestId || !reading || reading.candidates.length > 0 || reading.waitingRequestId === requestId) return;
        for (const session of [...this.detailReadingSessions.get(path) ?? []]) {
            session.setWaiting("checking", requestId);
        }
    }

    private async runExplicitDeepDiscover(readingAnchorPath?: string): Promise<void> {
        const activeFile = this.host.app.workspace.getActiveFile?.();
        const path = readingAnchorPath ?? activeFile?.path;
        if (!path?.endsWith(".md")) return;
        if (this.deepDiscoverBusy(path)) return;
        if (!this.host.settings.pagelet.enabled || !this.host.runDeepDiscover) {
            new Notice(this.t("pagelet.deepDiscover.unavailable"), 5000);
            return;
        }
        if (!this.host.isPathAllowedForPagelet(path)) {
            new Notice(this.t("pagelet.deepDiscover.boundaryDenied"), 5000);
            return;
        }

        this.invalidateReadingIfBoundaryChanged();
        const routeToken = ++this.foregroundRouteToken;
        const modelPolicyIdentity = this.host.getDeepDiscoverPolicyIdentity?.();
        let result: PageletDeepDiscoverControllerResult | undefined;
        try {
            this.bindWaitingDetailReading(path);
            const pending = this.host.runDeepDiscover({
                path,
                triggerReason: "explicit",
                force: true,
                onDelivery: (delivered) => {
                    if (!this.isExplicitDeliveryCurrent(path, delivered)) return;
                    this.acceptDeepDiscoverResult(delivered, { path });
                },
            });
            this.bindWaitingDetailReading(path);
            result = await pending;
            // A newer foreground action owns notices, but not another note's delivery.
            const activity = this.host.getDeepDiscoverActivity?.(path);
            const belongsToNote = result.requestId && activity?.requestId === result.requestId;
            if (this.destroyed || !this.host.settings.pagelet.enabled
                || (!belongsToNote && !this.isCurrentForegroundRoute(routeToken))
                || (result.requestId && activity && !belongsToNote)) {
                this.host.discardDeepDiscoverResult?.(result);
                return;
            }
            let acceptedCandidates: readonly PageletAgentDeliveryCandidate[] = [];
            const accepted = this.acceptDeepDiscoverResult(
                result,
                { path },
                (candidates) => { acceptedCandidates = candidates; },
            );
            if (!this.isCurrentForegroundRoute(routeToken)) return;
            if (
                !accepted
                && (result.status === "verified" || result.status === "cache-hit")
            ) return;
            this.host.acknowledgeDeepDiscoverResult?.(result, acceptedCandidates);
            if (accepted) return;
            if (result.status === "limit") {
                new Notice(this.t(
                    result.reason === "limit"
                        ? "pagelet.deepDiscover.limitReached"
                        : "pagelet.deepDiscover.unavailable",
                ), 5000);
            } else if (result.status === "denied") {
                new Notice(this.t("pagelet.deepDiscover.boundaryDenied"), 5000);
            } else if (result.status === "error") {
                new Notice(this.t(result.reason === "function-calling-unsupported"
                    ? "pagelet.deepDiscover.functionCallingUnsupported"
                    : "pagelet.deepDiscover.failed"), 5000);
            } else if (
                result.status === "quiet"
                && result.reason === "runtime-incomplete"
                && (result.metrics?.modelTurns ?? 0) > 0
                && result.metrics?.toolCalls === 0
            ) {
                if (this.host.getDeepDiscoverPolicyIdentity?.() !== modelPolicyIdentity) return;
                const capability = await this.host.getDeepDiscoverFunctionCallingCapability?.()
                    .catch(() => "unknown") ?? "unknown";
                if (
                    !this.isCurrentForegroundRoute(routeToken)
                    || this.host.getDeepDiscoverPolicyIdentity?.() !== modelPolicyIdentity
                ) return;
                new Notice(this.t(capability === "unsupported"
                    ? "pagelet.deepDiscover.functionCallingUnsupported"
                    : "pagelet.deepDiscover.noToolCalls"), 5000);
            } else if (result.status === "quiet") {
                if (result.reason === "stopped") {
                    this.handleReadingActivity(path);
                    return;
                }
                const key = result.reason === "no-insight"
                    ? "pagelet.deepDiscover.noInsight"
                    : result.reason === "duplicate"
                        ? "pagelet.deepDiscover.noNewResults"
                        : result.reason === "aborted"
                            ? "pagelet.deepDiscover.cancelled"
                            : "pagelet.deepDiscover.incomplete";
                new Notice(this.t(key), 5000);
            } else if (result.status === "stale") {
                new Notice(this.t("pagelet.deepDiscover.stale"), 5000);
            }
        } catch (error) {
            if (result) this.host.discardDeepDiscoverResult?.(result);
            if (!this.isCurrentForegroundRoute(routeToken)) return;
            this.host.log("Pagelet Deep Discover foreground run failed", {
                error: error instanceof Error ? error.name : "unknown",
            });
            this.petView?.flashError();
            new Notice(this.t("pagelet.deepDiscover.failed"), 5000);
        }
    }

    private acceptDeepDiscoverResult(
        result: PageletDeepDiscoverControllerResult,
        options: { path: string },
        onAccepted?: (candidates: readonly PageletAgentDeliveryCandidate[]) => void,
    ): PageletAgentDeliveryCandidate | null {
        if (result.status !== "verified" && result.status !== "cache-hit") return null;
        if (!this.host.isPathAllowedForPagelet(options.path)) {
            this.host.discardDeepDiscoverResult?.(result);
            return null;
        }
        if (
            result.insight.anchor.path !== options.path
            || this.host.isDeepDiscoverCommitSealCurrent?.(
                result.commitSeal,
                result.collection,
            ) !== true
        ) {
            this.host.discardDeepDiscoverResult?.(result);
            return null;
        }
        this.invalidateReadingIfBoundaryChanged();
        const candidates = pageletAgentCollectionToDeliveryCandidates(
            result.collection,
            getPageletUiLanguage(),
        ).map((candidate) => ({
            ...candidate,
            pageletAgent: {
                ...candidate.pageletAgent,
                runIncomplete: result.status === "verified"
                    && result.runtimeCompletion !== undefined
                    && result.runtimeCompletion.loopStatus !== "completed",
            },
        })).filter((candidate, index, all) => (
            all.findIndex(item => item.id === candidate.id) === index
        ));
        const candidate = candidates[0];
        if (!candidate) return null;
        const previousAvailable = this.availableAgentInsights.get(options.path) ?? [];
        const collectionIdentity = (value: readonly PageletAgentDeliveryCandidate[]): string => JSON.stringify(
            value.map(item => [item.id, item.preparedAt]),
        );
        const isSameCollection = collectionIdentity(previousAvailable) === collectionIdentity(candidates);
        const acceptedCandidates = isSameCollection && previousAvailable.length > 0
            ? previousAvailable
            : candidates;
        if (!isSameCollection) {
            this.availableAgentInsights.set(options.path, candidates);
            this.readingBoundaryIdentity = this.host.getDeepDiscoverReadingBoundary?.() ?? null;
            const reading = this.recentReadings.get(options.path);
            if (result.status === "cache-hit") {
                this.applyColdReadingState(reading ?? this.createReading(options.path), result, acceptedCandidates);
            } else {
                if (reading) reading.stopped = false;
                const run = result.requestId ?? candidate.deliveryReceipt?.fingerprint ?? candidate.id;
                if (this.discoveryReminders.get(options.path)?.run !== run) {
                    this.discoveryReminders.set(options.path, { run, played: false });
                }
            }
        }
        onAccepted?.(acceptedCandidates);
        if (result.requestId) {
            const currentActivityRequestId = this.host.getDeepDiscoverActivity?.(options.path)?.requestId;
            if (currentActivityRequestId === result.requestId) {
                for (const session of [...this.detailReadingSessions.get(options.path) ?? []]) {
                    session.acceptWaitingResult(result.requestId, acceptedCandidates);
                }
            }
        }
        if (this.host.getPageletDetailPathState?.(options.path) === "live") {
            this.markDetailNewResults(
                options.path,
                this.unreadCandidateIds(options.path).length > 0,
                !isSameCollection,
            );
        }
        this.handleReadingActivity(options.path);
        if (options.path === this.currentMarkdownAnchorPath) this.reconcilePetNudge();
        return acceptedCandidates[0] ?? null;
    }

    private pageletDetailIsVisible(path: string): boolean {
        if (this.host.isPageletDetailVisible) return this.host.isPageletDetailVisible(path);
        if (this.host.getPageletDetailPathState?.(path) !== "live") return false;
        if (!this.host.getPageletDetailLeafAnchorPath) return true;
        const activeLeaf = this.host.app.workspace.activeLeaf;
        return Boolean(
            activeLeaf
            && this.host.getPageletDetailLeafAnchorPath(activeLeaf) === path
        );
    }

    private syncPetDiscoveryState(): void {
        if (this.destroyed) return;
        const path = this.currentMarkdownAnchorPath;
        const visible = path && !this.pageletDetailIsVisible(path) && this.host.isPathAllowedForPagelet(path);
        const activity = visible ? this.host.getDeepDiscoverActivity?.(path) : undefined;
        const unread = Boolean(visible && this.unreadCandidateIds(path).length);
        this.petView?.setDiscoveryState?.(Boolean(activity && activity.phase !== "idle"), unread);
    }

    private async validateAgentInsight(
        candidate: PageletAgentDeliveryCandidate,
        signal: AbortSignal,
        purpose: "reading" | "action" = "action",
    ): Promise<boolean> {
        if (!this.readingBoundaryIsCurrent(candidate)) {
            candidate.staleStatus = "boundary-changed";
            return false;
        }
        const valid = await this.host.validateDeepDiscoverInsight?.(
            candidate.pageletAgent.validationIdentity,
            signal,
            purpose,
        ) === true;
        if (signal.aborted) return false;
        if (!this.readingBoundaryIsCurrent(candidate)) {
            candidate.staleStatus = "boundary-changed";
            return false;
        }
        if (purpose === "reading") candidate.staleStatus = valid ? "fresh" : "stale";
        return valid;
    }

    private readingBoundaryIsCurrent(candidate: PageletAgentDeliveryCandidate): boolean {
        if (this.destroyed || candidate.staleStatus === "boundary-changed"
            || (this.host.getDeepDiscoverReadingBoundary?.() ?? null) !== this.readingBoundaryIdentity) return false;
        return pageletReadingSourcePaths(candidate.pageletAgent.validationIdentity).every(path => {
            // A removed source makes the reading out of date; an existing source
            // excluded by current permissions must no longer be displayed.
            return !this.host.app.vault.getAbstractFileByPath(path) || this.host.isPathAllowedForPagelet(path);
        });
    }

    // ======================================================================
    // Pet lifecycle
    // ======================================================================

    /** Re-mount Pet on leaf change. */
    private handleLeafChange(leaf: WorkspaceLeaf | null): void {
        if (!this.isFeatureEventCurrent(this.host.pageletFeatureScope)) return;
        const previousPath = this.currentMarkdownAnchorPath;
        const detailAnchorPath = leaf ? this.host.getPageletDetailLeafAnchorPath?.(leaf) ?? null : null;
        const nextPath = leaf?.view?.getViewType() === "markdown"
            ? (leaf.view as MarkdownView).file?.path ?? null
            : detailAnchorPath;
        const sameNoteReadingTransition = Boolean(previousPath && previousPath === nextPath);
        if (previousPath && previousPath !== nextPath) {
            void this.runAutomaticDeepDiscover(previousPath, "leave-note");
        }
        this.currentMarkdownAnchorPath = nextPath;
        this.syncPetDiscoveryState();
        if (nextPath && !sameNoteReadingTransition) {
            void this.runAutomaticDeepDiscover(nextPath, "open-changed-note");
        }

        // Always unmount from previous location
        this.petView?.unmount();

        // Only mount on markdown views (D029/R1)
        if (!leaf || leaf.view?.getViewType() !== "markdown") return;
        if (!this.host.settings.pagelet.petVisible) return;

        const markdownView = leaf.view as MarkdownView;
        const containerEl = markdownView.contentEl;
        if (!containerEl) return;

        // Lazy-create Pet on first eligible leaf
        if (!this.petView) {
            this.petView = new PetView({
                app: this.host.app,
                corner: this.host.settings.pagelet.petCorner,
                getLocale: getPageletUiLanguage,
                callbacks: {
                    onOpenDetail: () => this.handlePetClick(),
                    onQuickCaptureOpen: () => this.host.openQuickCapture(),
                    onDiscover: () => { void this.runExplicitDeepDiscoverInDetail(); },
                    onShareCard: () => this.shareActiveNoteOrSelectionAsCard(),
                    onActionRingClosed: () => this.handleActionRingClosed(),
                    onNudgeVisible: () => this.reconcilePetNudge(),
                },
            });
            // Sync proactive-hints flag into state machine
            this.petView.stateMachine.proactiveHintsEnabled =
                this.host.settings.pagelet.proactiveHints;
        }

        this.petView.mount(containerEl);
        this.reconcilePetNudge();
        this.syncPetDiscoveryState();
    }

    private handleFileOpen(): void {
        const activeLeaf = this.getCurrentWorkspaceLeaf();
        this.handleLeafChange(activeLeaf ?? null);
    }

    /** Handle a click/tap on the Pet element. Suppressed by Focus Mode. */
    private handlePetClick(): void {
        if (this.host.settings.focusMode) return;
        this.petView?.stateMachine.transition("user-interact");
        void this.openReadingDetail();
    }

    private handleActionRingClosed(): void {
        // Closing never steals focus on the action path, but a delivery that
        // arrived while the Ring was open must regain Pet ownership after
        // both passive and action closes.
        this.reconcilePetNudge();
    }

    private shareActiveNoteOrSelectionAsCard(): void {
        const view = this.host.app.workspace.getActiveViewOfType(MarkdownView);
        if (!view?.file) {
            new Notice(this.t("pagelet.notice.shareCardNoMarkdown"), 4000);
            this.petView?.rootEl?.focus();
            return;
        }
        const data = this.projectShareCardData(view);
        if (!data) {
            new Notice(this.t("pagelet.notice.shareCardEmpty"), 4000);
            view.editor?.focus();
            return;
        }
        new ShareCardModal(this.host.app, data).open();
    }

    private projectShareCardData(view: MarkdownView): ShareCardData | null {
        const file = view.file;
        if (!file) return null;
        const editor = view.editor;
        const rawSelection = editor?.getSelection?.() ?? "";
        const basePath = file.path;
        const selectionData = createShareCardSelectionData(rawSelection, basePath);
        if (selectionData) return selectionData;
        const rawNote = editor?.getValue?.() ?? "";
        return createShareCardNoteData(rawNote, file.basename, basePath);
    }

    private syncPetVisibility(): void {
        if (!this.host.settings.pagelet.petVisible) {
            this.releasePet();
            return;
        }

        const activeLeaf = this.getCurrentWorkspaceLeaf();
        if (!activeLeaf) return;
        if (this.shouldReuseMountedPet(activeLeaf)) {
            if (this.petView?.actionRingOpen) {
                this.petView.closeActionRing(false, "passive");
            }
            return;
        }
        this.handleLeafChange(activeLeaf);
    }

    private shouldReuseMountedPet(leaf: WorkspaceLeaf): boolean {
        if (leaf.view?.getViewType() !== "markdown") return false;
        const view = leaf.view as MarkdownView;
        const path = view.file?.path;
        if (!path || path !== this.currentMarkdownAnchorPath || !view.contentEl) return false;
        return this.petView?.isMountedIn(view.contentEl) ?? false;
    }

    // ======================================================================
    // Idle timer + note activity
    // ======================================================================

    /** Debounced note-activity handler. */
    private handleNoteActivity(modifiedPath?: string): void {
        const debounceKey = modifiedPath ? normalizePath(modifiedPath) : "__pagelet_activity__";
        this.clearActivityDebounce(debounceKey);
        const timer = setPlatformTimeout(() => {
            this.activityDebounceTimers.delete(debounceKey);
            this.petView?.stateMachine.transition("note-activity");
            if (modifiedPath) {
                void this.runAutomaticDeepDiscover(modifiedPath, "edit-idle");
            }
            this.resetIdleTimer();
        }, PageletOrchestrator.ACTIVITY_DEBOUNCE_MS);
        this.activityDebounceTimers.set(debounceKey, timer);
    }

    /** (Re)start the idle timer. When it fires, Pet enters resting. */
    private resetIdleTimer(): void {
        this.clearIdleTimer();
        this.idleTimer = setPlatformTimeout(() => {
            this.idleTimer = null;
            this.petView?.stateMachine.transition("long-idle");
        }, PageletOrchestrator.IDLE_TIMEOUT_MS);
    }

    private clearIdleTimer(): void {
        if (this.idleTimer !== null) {
            clearPlatformTimeout(this.idleTimer);
            this.idleTimer = null;
        }
    }

    private clearActivityDebounce(path?: string): void {
        if (path !== undefined) {
            const timer = this.activityDebounceTimers.get(path);
            if (timer !== undefined) {
                clearPlatformTimeout(timer);
                this.activityDebounceTimers.delete(path);
            }
            return;
        }
        for (const timer of this.activityDebounceTimers.values()) {
            clearPlatformTimeout(timer);
        }
        this.activityDebounceTimers.clear();
    }

    // ======================================================================
    // Command helpers
    // ======================================================================

    /** Cycle Pet corner: BR -> BL -> TR -> TL -> BR. */
    private cyclePetCorner(): void {
        const corners: PetCorner[] = [
            "bottom-right",
            "bottom-left",
            "top-right",
            "top-left",
        ];
        const currentIdx = corners.indexOf(
            this.petView?.corner ?? "bottom-right",
        );
        const nextCorner = corners[(currentIdx + 1) % corners.length];
        this.petView?.setCorner(nextCorner);
        this.host.updatePageletSetting("petCorner", nextCorner);
    }

    private toggleProactiveHints(): void {
        const newState = this.proactiveHints.toggle();
        if (!newState) this.clearGenericNudgeAdmissions();
        if (this.petView) {
            this.petView.stateMachine.proactiveHintsEnabled = newState;
        }
        this.host.updatePageletSetting("proactiveHints", newState);
        this.refreshHintControls();
    }

    /** Toggle Pet visibility (persisted). */
    private togglePetVisibility(): void {
        if (this.host.settings.pagelet.petVisible) {
            this.releasePet();
            this.host.updatePageletSetting("petVisible", false);
            this.reconcilePetNudge();
        } else {
            this.host.updatePageletSetting("petVisible", true);
            const activeLeaf = this.getCurrentWorkspaceLeaf();
            if (activeLeaf) {
                this.handleLeafChange(activeLeaf);
            }
            this.reconcilePetNudge();
        }
    }

    private async openOverviewDetail(anchorPath: string): Promise<void> {
        const sourcePath = anchorPath.endsWith(".md") ? anchorPath : undefined;
        const current = this.withReviewQueueExtra(this.withContextPagerExtra({ sourcePath }, "review"));
        const extra = this.withGlobalLedgerExtra(this.withGlobalReviewQueueExtra(current));
        const locale = getPageletUiLanguage();
        try {
            // The overview owns a separate unanchored leaf. Opening it must not replace the note reading.
            await this.host.openPageletDetailView({
                title: pageletT("pagelet.tab.title", locale),
                content: [],
                locale,
                layoutType: "review",
                entryReason: "default",
                extra: this.detailExtraForTab(extra, sourcePath),
            });
        } catch (error: unknown) {
            this.host.log("Failed to open Pagelet detail view", error);
            new Notice(this.t("pagelet.detail.status.error"), 4000);
        }
    }

    private withGlobalReviewQueueExtra(extra: PageletOpenExtra | undefined): PageletOpenExtra | undefined {
        const items = this.host.listReviewQueueItems({
            statuses: ["suggested", "accepted", "edited", "snoozed", "applied", "dismissed", "expired", "failed", "undone"],
        });
        if (items.length === 0) return extra;
        return {
            ...(extra ?? {}),
            reviewQueue: {
                items,
                totalCount: items.length,
            },
        };
    }

    private withGlobalLedgerExtra(extra: PageletOpenExtra | undefined): PageletOpenExtra | undefined {
        const savedInsights = this.host.listSavedInsights();
        const rawMemoryState: PageletMemoryGovernanceState = this.host.getPageletMemoryGovernanceState?.()
            ?? (() => {
                const records = this.host.listConfirmedMemories();
                return { records, totalCount: records.length };
            })();
        const memoryState: PageletMemoryGovernanceState = rawMemoryState.governanceMode === "effect_based"
            ? buildContextualGovernedMemoryState(
                rawMemoryState,
                extra?.usedGovernedMemoryClaimIds,
            )
            : rawMemoryState;
        const memories = memoryState.records;
        const memoryCandidates = this.host.listReviewQueueItems({
            types: ["memory_candidate", "memory_conflict"],
            statuses: ["suggested", "edited", "snoozed"],
        });
        if (savedInsights.length === 0
            && memories.length === 0
            && memoryCandidates.length === 0
            && (memoryState.recentChanges?.length ?? 0) === 0) return extra;
        return {
            ...(extra ?? {}),
            ...(savedInsights.length > 0 ? {
                savedInsights: {
                    items: savedInsights,
                    totalCount: savedInsights.length,
                },
            } : {}),
            ...(memories.length > 0 ? {
                memoryGovernance: {
                    ...memoryState,
                    records: memories,
                    ...(memoryCandidates.length > 0 ? { candidates: memoryCandidates } : {}),
                    totalCount: memories.length + memoryCandidates.length,
                    ...(memoryState.governanceMode !== "effect_based"
                        && memoryState.governanceMode !== "unavailable" ? {
                        confirmedMemoryCount: this.host.settings.confirmedMemoryCount ?? 0,
                    } : {}),
                },
            } : memoryCandidates.length > 0 || (memoryState.recentChanges?.length ?? 0) > 0 ? {
                memoryGovernance: {
                    ...memoryState,
                    records: [],
                    ...(memoryCandidates.length > 0 ? { candidates: memoryCandidates } : {}),
                    totalCount: memoryCandidates.length,
                    ...(memoryState.governanceMode !== "effect_based"
                        && memoryState.governanceMode !== "unavailable" ? {
                        confirmedMemoryCount: this.host.settings.confirmedMemoryCount ?? 0,
                    } : {}),
                },
            } : {}),
        };
    }

    private detailActionsFor(
        sourcePath: string | undefined,
        layout: PageletLayoutType,
    ): PageletDetailActions {
        return {
            onSaveAsReviewNote: async findings => {
                if (sourcePath && !this.detailSourceIsAllowed(sourcePath)) {
                    new Notice(this.t("pagelet.deepDiscover.boundaryDenied"), 4000);
                    return;
                }
                const allowed = this.detailFindingsForAction(findings, sourcePath);
                if (allowed.length === 0) {
                    new Notice(this.t("pagelet.notice.noFindingsToSave"), 3000);
                    return;
                }
                await this.saveFindingsAsReviewNote(allowed, layout);
            },
            ...(sourcePath ? {
                onRunDiscovery: () => this.runExplicitDeepDiscoverInDetail(sourcePath),
            } : {}),
            onResearchFinding: finding => {
                const source = finding.sourceFile ?? sourcePath;
                if (source && !this.detailSourceIsAllowed(source)) {
                    new Notice(this.t("pagelet.deepDiscover.boundaryDenied"), 4000);
                    return;
                }
                return this.handleResearchFinding(finding);
            },
            onToggleHints: () => this.toggleProactiveHints(),
            onReviewQueueItemDismiss: id => this.dismissReviewQueueItem(id),
            onShareAsCard: request => {
                this.shareDetailAsCard(request.findings, sourcePath);
            },
        };
    }

    private readingDetailActions(payload: PageletDetailReadingPayload): PageletDetailActions {
        const selectedFinding = (findings: readonly PageletFinding[]) => {
            const candidate = payload.candidates.find(item => item.id === payload.selectedId);
            const finding = findings[0];
            if (findings.length !== 1 || !candidate || candidate.staleStatus !== "fresh"
                || finding?.title !== candidate.title || finding.description !== candidate.body
                || finding.sourceFile !== payload.anchorPath || !this.detailSourceIsAllowed(payload.anchorPath)
                || !this.readingBoundaryIsCurrent(candidate)) {
                new Notice(this.t("pagelet.reading.stale"), 4000);
                return null;
            }
            return candidate;
        };
        return {
            onSaveAsReviewNote: findings => {
                const candidate = selectedFinding(findings);
                if (candidate) return this.saveFlow.saveFindingsAsReviewNote(findings, "discover", {
                    candidate,
                    validate: signal => this.validateAgentInsight(candidate, signal, "action"),
                });
            },
            onShareAsCard: ({ findings }) => {
                const candidate = selectedFinding(findings);
                if (candidate) this.openShareCard(candidate.body, payload.anchorPath);
            },
            onToggleHints: () => this.toggleProactiveHints(),
        };
    }

    private detailSourceIsAllowed(sourcePath: string | undefined): boolean {
        return Boolean(sourcePath?.endsWith(".md") && this.host.isPathAllowedForPagelet(sourcePath));
    }

    private detailFindingsForAction(
        findings: readonly PageletFinding[],
        sourcePath: string | undefined,
    ): PageletFinding[] {
        const allowed = findings.filter(finding => this.detailSourceIsAllowed(finding.sourceFile ?? sourcePath));
        if (sourcePath && !allowed.some(finding => (finding.sourceFile ?? sourcePath) === sourcePath)) return [];
        return allowed;
    }

    private shareDetailAsCard(
        findings: readonly PageletFinding[],
        sourcePath: string | undefined,
    ): void {
        if (sourcePath && !this.detailSourceIsAllowed(sourcePath)) {
            new Notice(this.t("pagelet.deepDiscover.boundaryDenied"), 4000);
            return;
        }
        const allowed = this.detailFindingsForAction(findings, sourcePath);
        if (allowed.length === 0) {
            new Notice(this.t("pagelet.notice.noFindingsToSave"), 3000);
            return;
        }
        this.openShareCard(serializePageletFindings(allowed), sourcePath);
    }

    private openShareCard(content: string, sourcePath?: string): void {
        if (content.trim().length === 0) {
            new Notice(this.t("pagelet.notice.noFindingsToSave"), 3000);
            return;
        }
        new ShareCardModal(this.host.app, {
            content,
            source: "pagelet",
            sourceLabel: "PA Pagelet",
            ...(sourcePath ? { resourceContext: { basePath: sourcePath } } : {}),
        }).open();
    }

    private detailExtraForTab(
        extra: PageletOpenExtra | undefined,
        sourcePath?: string,
        layout: PageletLayoutType = "review",
    ): PageletDetailPayload["extra"] {
        const detailExtra: NonNullable<PageletDetailPayload["extra"]> = {};
        if (!extra) {
            detailExtra.actions = this.detailActionsFor(sourcePath, layout);
            return detailExtra;
        }
        if (extra.connections && extra.connections.length > 0) {
            detailExtra.connections = extra.connections;
        }
        if (typeof extra.markdown === "string") {
            detailExtra.markdown = extra.markdown;
        }
        if (extra.memoryGovernance) {
            detailExtra.memoryGovernance = extra.memoryGovernance;
        }
        if (extra.maintenanceReview) {
            detailExtra.maintenanceReview = extra.maintenanceReview;
        }
        if (extra.reviewQueue) {
            const { memory, maintenance } = splitReviewQueueForSections(extra.reviewQueue.items);
            if (memory.length > 0) {
                detailExtra.memoryGovernance = {
                    ...(detailExtra.memoryGovernance ?? { records: [], totalCount: 0 }),
                    routedItems: memory,
                };
                detailExtra.memoryGovernance.totalCount = (detailExtra.memoryGovernance.totalCount ?? 0) + memory.length;
            }
            if (maintenance.length > 0) {
                detailExtra.maintenanceReview = {
                    ...(detailExtra.maintenanceReview ?? { proposals: [], categories: [], totalCount: 0, generatedAt: "", previewOnly: true as const, weeklyScanEnabled: false as const }),
                    routedItems: maintenance,
                };
            }
        }
        if (extra.contextPager) {
            detailExtra.contextPager = extra.contextPager;
        }
        if (extra.savedInsights) {
            detailExtra.savedInsights = extra.savedInsights;
        }
        if (extra.graphDiscovery) {
            detailExtra.graphDiscovery = extra.graphDiscovery;
        }
        if (extra.patternDetection) {
            detailExtra.patternDetection = extra.patternDetection;
        }
        detailExtra.actions = this.detailActionsFor(sourcePath, layout);
        return detailExtra;
    }

    private async saveFindingsAsReviewNote(
        findings: PageletFinding[],
        layout: PageletLayoutType,
    ): Promise<void> {
        await this.saveFlow.saveFindingsAsReviewNote(findings, layout);
    }

    /** Navigate to a source note by vault path. */
    private async handleResearchFinding(finding: PageletFinding): Promise<void> {
        const suggestion = finding.suggestion;
        const findingText = suggestion
            ? `${suggestion.rationale}\n${suggestion.proposed_action}`
            : finding.description || finding.insightText || finding.title;
        await this.researchManager.research({
            findingText,
            sourceFile: finding.sourceFile,
            sourceTitle: finding.sourceTitle || finding.title,
        });
    }

    private async openPatternDetail(result: PatternDetectionResult): Promise<void> {
        if (this.patternDetectionNudge !== result || !this.canShowPattern(result)) return;
        this.setPatternDetectionNudge(null);
        const locale = getPageletUiLanguage();
        const payload: PageletDetailPayload = {
            title: pageletT("pagelet.tab.patterns.title", locale),
            content: [],
            locale,
            layoutType: "review",
            extra: this.detailExtraForTab({ patternDetection: result }),
            entryReason: "pattern-detection",
        };
        await Promise.resolve(this.host.openPageletDetailView(payload));
    }

}
