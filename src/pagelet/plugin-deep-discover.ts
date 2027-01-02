import { normalizePath, Platform, TFile } from "obsidian";

import {
    AIUtils,
    isDashScopeCompatibleBaseURL,
    type CreateChatModelOptions,
    type QwenRequestOptions,
} from "../ai-services/ai-utils";
import { stableStringify } from "../ai-services/agent-utils";
import {
    getBailianWebSearchEndpointForBaseURL,
} from "../ai-services/chat-service";
import { probeDashScopeFunctionCalling } from "./agent/dashscope-model-capability";
import {
    BuiltinWebSearchProvider,
    createBailianWebSearchNetworkPolicy,
    requestBailianWebSearchMcp,
} from "../ai-services/builtin-web-search-provider";
import type {
    AgentCapability,
    AgentRuntimePlatform,
} from "../ai-services/capability-types";
import {
    MemorySearchTool,
    createRelaxedMemorySearchInvocation,
    createStandardMemorySearchInvocation,
    runWithMemorySearchInvocation,
} from "../ai-services/memory-search-tool";
import { projectQueryMetadata } from "../ai-services/query-notes-tool-helpers";
import { hashObservationValue } from "../ai-services/vault-observation-evidence";
import type { AiServiceHost } from "../ai-services/AiServiceHost";
import type { AgentRunLease } from "../ai-services/agent-run-coordinator";
import type { GraphBoundarySnapshotSource } from "../graph/graph-boundary-snapshot";
import { getPlatformLocalStorage } from "../platform-dom";
import { stableHash } from "../pa/helpers";
import type { PageletCostEntry, PageletCostTracker } from "./pa-review-cost";
import {
    defaultNextLocalMidnight,
    PageletRateLimiter,
    type PageletRateLimitStorage,
} from "./pa-review-rate-limit";
import type { PageletProviderCallAdmission } from "./provider-call-admission";
import {
    PageletDeepDiscoverController,
    PageletDeepDiscoverScheduler,
    PageletDeepDiscoverSmokeEvidenceStore,
    anchorSnapshotIdentity,
    capturePageletAnchorSnapshot,
    capturePageletSourceMaterial,
    capturePageletSourceSnapshot,
    createPageletInsightId,
    PageletAgentCache,
    createPageletAgentRuntime,
    createPageletNativeModel,
    hashPageletAgentCacheIdentity,
    hashPageletContent,
    isPageletVerifiedInsightIdentityValid,
    sameSourceSnapshot,
    sourceSnapshotIdentity,
    regroupCollection,
    pageletAgentPolicyIdentityKey,
    pageletReadingSourcePaths,
    pageletDeepDiscoverCommitSealIsCurrent,
    validatePageletInputEvidence,
    type PageletAgentPolicyIdentity,
    type PageletAgentDeliveryCandidate,
    type PageletAgentSourceSnapshot,
    type PageletAgentValidationIdentity,
    type PageletAgentSourceMaterial,
    type PageletAgentVerifiedInsight,
    type PageletAgentVerifiedInsightCollection,
    type PageletAgentRuntime,
    type PageletAnchorSnapshot,
    type PageletDeepDiscoverCommitSeal,
    type PageletDeepDiscoverControllerRequest,
    type PageletDeepDiscoverControllerResult,
    type PageletDeepDiscoverReadResult,
    type PageletDeepDiscoverActivity,
    type PageletDeepDiscoverSmokeSnapshot,
    type PageletDiscoveryTimingSnapshot,
} from "./agent";
import { PageletDiscoveryRetention, type DiscoveryRecord, type DiscoveryStorage } from "./agent/pagelet-discovery-retention";
import type { PageletReadingPosition } from "./tab/detail-types";
import { resolveB125RetrievalOptimizationFlags } from "../retrieval-optimization-platform-policy";

export const DEEP_DISCOVER_CALL_LIMITS = Object.freeze({ hourly: 12, daily: 36 });

export interface DeepDiscoverSourceCapability {
    isPageletProviderPathAllowed(path: string): boolean;
    isMemoryProviderPathAllowed(path: string): boolean;
    isPageletProviderSourceAllowedFile(file: TFile, markdown?: string): boolean;
    captureLatestMemorySource(
        path: string,
        isPathAllowed: (path: string) => boolean,
        consumer: "pagelet",
        signal?: AbortSignal,
    ): Promise<import("../plugin/source-access").LatestMemorySource | null>;
}

export interface DeepDiscoverGraphCapability {
    getMemoryGraphTopologyEpoch(): string;
    createMemoryGraphBoundarySnapshotSource(): GraphBoundarySnapshotSource | undefined;
    getResolvedOutgoingLinks(path: string): string[];
    buildGraphDiscoveryBacklinkMap(): Map<string, string[]>;
}

export interface DeepDiscoverPolicySnapshot {
    pagelet: {
        excludedFolders: string[];
        excludedTags: string[];
        excludedPatterns: string[];
        reviewsFolder: string;
    };
    provider: string;
    providerPreset: string | null;
    endpoint: string;
    webSearchEnabled: boolean;
    licenseTier: string;
    platform: AgentRuntimePlatform;
    retrievalOptimizationFlags: ReturnType<typeof resolveB125RetrievalOptimizationFlags>;
    chatModel: string;
    policyModel: string;
    embeddingModel: string;
    qwenThinkingEnabled: boolean;
    locale: "zh" | "en";
}

export interface DeepDiscoverCostRecorder {
    record(entry: Parameters<PageletCostTracker["record"]>[0]): PageletCostEntry;
}

interface DiscoveryRequestState {
    readonly path: string;
    readonly id: string;
    readonly sequence: number;
    completion?: Promise<PageletDeepDiscoverControllerResult>;
    verifiedEpoch?: string;
    /** Controller run identity used only to match the in-memory timing snapshot. */
    runId?: string;
    readonly epoch: number;
    readonly scope: string | null;
    stopped: boolean;
    anchor?: PageletAgentSourceSnapshot;
}

export interface DeepDiscoverPluginIntegrationDependencies {
    app: {
        vault: {
            getAbstractFileByPath(path: string): unknown;
        };
    };
    source: DeepDiscoverSourceCapability;
    graph: DeepDiscoverGraphCapability;
    getPolicySnapshot(): DeepDiscoverPolicySnapshot;
    getDataBoundaryFingerprint(): string;
    createLiveHost(): AiServiceHost;
    isRuntimeCurrent(): boolean;
    isPageletEnabled(): boolean;
    getBackgroundDiscoveryState(): { enabled: boolean; epoch: number };
    ensureAIConfigured(): boolean;
    getAISetupIssue(): string | null;
    getAPIToken(): Promise<string>;
    getProviderCallAdmission(): PageletProviderCallAdmission;
    getCostTracker(): DeepDiscoverCostRecorder;
    acquirePageletTurnLease(signal?: AbortSignal): AgentRunLease | PromiseLike<AgentRunLease>;
    createRateLimitStorage(vaultStorageScope: string | null): PageletRateLimitStorage;
    getVaultStorageScope(): string | null;
    getRateLimitStorageKey(vaultStorageScope: string | null): string;
    discoveryStorage?: DiscoveryStorage;
    log(message: string, detail?: unknown): void;
}

function normalizeDeepDiscoverUsageCount(value: unknown): number {
    return typeof value === "number"
        && Number.isSafeInteger(value)
        && value >= 0
        ? value
        : 0;
}

function createPageletProviderAbortError(): Error {
    const error = new Error("Pagelet provider call aborted");
    error.name = "PageletProviderCallAbortError";
    return error;
}

interface ReadSealBinding {
    readonly scope: string | null;
    readonly collection: PageletAgentVerifiedInsightCollection;
    readonly purpose: "reading" | "action";
}

interface RetainedSourceReader {
    readonly host: AiServiceHost;
    readonly evidenceEpoch: string;
    readonly snapshots: Map<string, PageletAgentSourceSnapshot>;
    read(this: void, source: string, readSignal?: AbortSignal): Promise<PageletAgentSourceSnapshot | null>;
}

export class DeepDiscoverPluginIntegration {
    private rateLimiter: PageletRateLimiter | null = null;
    private readonly retention: PageletDiscoveryRetention;
    private readonly requests = new Map<string, DiscoveryRequestState>();
    private readonly readSeals = new WeakMap<PageletDeepDiscoverCommitSeal, ReadSealBinding>();
    private readonly latestAccepted = new Map<string, number>();
    private smokeEvidence: PageletDeepDiscoverSmokeEvidenceStore | undefined =
        new PageletDeepDiscoverSmokeEvidenceStore();
    private scheduler: PageletDeepDiscoverScheduler | null = null;
    private controllerPolicyIdentitySnapshot: string | null = null;
    private initialization: Promise<PageletDeepDiscoverScheduler | null> | null = null;
    private initializationIdentity: string | null = null;
    private controllerEpoch = 0;
    private nextActivitySequence = 0;
    private readonly readingActivity = new Map<string, PageletDeepDiscoverActivity>();
    private readonly activityListeners = new Set<(path: string) => void>();
    private runtime: PageletAgentRuntime | undefined;
    private lastDiscoveryTiming: PageletDiscoveryTimingSnapshot | undefined;

    constructor(private readonly dependencies: DeepDiscoverPluginIntegrationDependencies) {
        this.retention = new PageletDiscoveryRetention(
            () => dependencies.getVaultStorageScope(), path => this.notifyActivity(path), dependencies.discoveryStorage,
        );
    }

    async readDeepDiscover(
        input: { path: string; signal?: AbortSignal },
        purpose: "reading" | "action" = "reading",
    ): Promise<PageletDeepDiscoverReadResult> {
        const { path, signal } = input;
        const scheduler = this.scheduler;
        const epoch = this.controllerEpoch;
        const policyIdentity = this.getPolicyIdentity();
        const policy = pageletAgentPolicyIdentityKey(policyIdentity);
        const dataBoundaryIdentity = policyIdentity.dataBoundaryIdentity;
        const scope = this.dependencies.getVaultStorageScope();
        const current = () => {
            if (signal?.aborted || this.controllerEpoch !== epoch
                || !this.dependencies.isRuntimeCurrent() || !this.dependencies.isPageletEnabled()
                || !this.isPageletMemoryPathAllowed(path)
                || this.dependencies.getVaultStorageScope() !== scope) return false;
            const livePolicy = this.getPolicyIdentity();
            if (livePolicy.dataBoundaryIdentity !== dataBoundaryIdentity) return false;
            if (purpose === "reading") return true;
            return pageletAgentPolicyIdentityKey(livePolicy) === policy
                && (!this.scheduler || this.controllerPolicyIdentitySnapshot === policy);
        };
        if (!current()) return { status: "unavailable", reason: "not-initialized" };
        const record = await this.retention.read(path);
        if (!current()) return { status: "stale", reason: "reading-context-changed" };
        if (!record) return { status: "unavailable", reason: "storage-unavailable" };
        // A partial delivery supersedes an older completed cache for reading only.
        if (record.collection) {
            try {
                const result = await this.readRetained(path, record, policy, signal, purpose);
                if (current() && this.retention.peek(path)?.collection === record.collection) return result;
            } catch {
                return { status: "unavailable", reason: "cache-unavailable" };
            }
            return { status: "stale", reason: "reading-context-changed" };
        }
        if (!scheduler) return { status: "empty", reason: "not-initialized" };
        const result = await scheduler.readCachedCollection(path, signal);
        if (!current() || this.scheduler !== scheduler || this.retention.peek(path)?.collection) {
            return { status: "stale", reason: "reading-context-changed" };
        }
        return result;
    }

    private createRetainedSourceReader(host: AiServiceHost, signal?: AbortSignal): RetainedSourceReader {
        const allowed = (candidate: string) => this.isPageletMemoryPathAllowed(candidate);
        const evidenceEpoch = this.dependencies.graph.getMemoryGraphTopologyEpoch();
        const snapshots = new Map<string, PageletAgentSourceSnapshot>();
        return {
            host,
            evidenceEpoch,
            snapshots,
            read: async (source, readSignal) => {
                if (readSignal?.aborted || signal?.aborted
                    || this.dependencies.graph.getMemoryGraphTopologyEpoch() !== evidenceEpoch
                    || !allowed(source)) return null;
                const seen = snapshots.get(source);
                if (seen) return seen;
                const material = await this.captureSourceMaterial(host, source, allowed, readSignal);
                if (!material) return null;
                const snapshot = sourceSnapshotIdentity(material);
                snapshots.set(source, snapshot);
                return snapshot;
            },
        };
    }

    private async readRetained(
        path: string, record: DiscoveryRecord, policy: string, signal?: AbortSignal,
        purpose: "reading" | "action" = "action",
    ): Promise<PageletDeepDiscoverReadResult> {
        const stale = { status: "stale", reason: "retained-source-changed" } as const;
        const host = this.dependencies.createLiveHost();
        const allowed = (candidate: string) => this.isPageletMemoryPathAllowed(candidate);
        const reader = this.createRetainedSourceReader(host, signal);
        const anchor = await this.captureAnchorSnapshot(host, path, allowed, signal);
        if (!anchor || !record.collection) return stale;
        reader.snapshots.set(path, anchorSnapshotIdentity(anchor));
        let candidates = record.collection;
        if (purpose === "action") {
            const cache = new PageletAgentCache();
            cache.putCollection(record.collection);
            const prepared = await cache.prepareValidCollection({
                anchor, policyIdentity: this.getPolicyIdentity(), isPathAllowed: allowed, signal,
                getEvidenceEpoch: () => this.dependencies.graph.getMemoryGraphTopologyEpoch(),
                readSourceSnapshot: reader.read,
            });
            if (!prepared || prepared.evidenceEpoch !== reader.evidenceEpoch) return stale;
            candidates = prepared.collection;
        } else if (!sameSourceSnapshot(candidates.anchor, anchorSnapshotIdentity(anchor))) return stale;
        const survivors: PageletAgentVerifiedInsight[] = [];
        for (const insight of candidates.insights) {
            if (signal?.aborted) return stale;
            if (insight.bodyContentHash !== await hashPageletContent(insight.body)) continue;
            const valid = purpose === "reading"
                ? await this.validateRetainedReadingInputs(insight, host, reader.read, signal)
                : await this.validateEvidence(insight, host, signal, reader.read);
            if (valid) survivors.push(insight);
        }
        if (!survivors.length || signal?.aborted) return stale;
        // Keep mutable retained records private when handing a collection to the UI.
        const collection = regroupCollection(candidates, survivors);
        const commitSeal: PageletDeepDiscoverCommitSeal = {
            schemaVersion: 1, controllerEpoch: this.controllerEpoch,
            evidenceEpoch: reader.evidenceEpoch, policyIdentityKey: policy,
        };
        this.readSeals.set(commitSeal, {
            scope: this.dependencies.getVaultStorageScope(), collection, purpose,
        });
        if (!this.isCommitSealCurrent(commitSeal, collection)) return stale;
        return {
            status: "cache-hit", insight: collection.insights[0], insights: collection.insights, collection, commitSeal,
            readingState: {
                selectedId: survivors.find(item => item.insightId === record.selectedId)?.insightId
                    ?? collection.insights[0].insightId,
                positions: record.positions,
                stopped: Boolean(record.stopped && sameSourceSnapshot(record.stopped, collection.anchor)),
            },
        };
    }

    rememberDeepDiscoverReading(
        path: string, selectedId: string, positions: Record<string, PageletReadingPosition>,
    ): void {
        if (this.dependencies.isRuntimeCurrent() && this.dependencies.isPageletEnabled()
            && this.isPageletMemoryPathAllowed(path)) this.retention.remember(path, selectedId, positions);
    }

    private isPageletMemoryPathAllowed(path: string): boolean {
        return this.dependencies.source.isMemoryProviderPathAllowed(path)
            && this.dependencies.source.isPageletProviderPathAllowed(path);
    }

    getDeepDiscoverActivity(path: string): PageletDeepDiscoverActivity {
        if (!this.dependencies.isRuntimeCurrent() || !this.dependencies.isPageletEnabled()) {
            return { phase: "idle", requestId: null };
        }
        if (this.scheduler && this.controllerPolicyIdentitySnapshot !== this.getPolicyIdentityKey()) {
            return { phase: "idle", requestId: null };
        }
        const latest = this.readingActivity.get(path);
        const scheduled = this.scheduler?.getActivity(path);
        const activity = scheduled && scheduled.phase !== "idle" && (!latest || scheduled.requestId === latest.requestId)
            ? scheduled : latest ?? { phase: "idle" as const, requestId: null };
        return this.retention.hasFailed(path) ? { ...activity, retentionFailed: true } : activity;
    }

    /**
     * An explicit request owns this path's activity until its terminal state is
     * published, including the brief idle window after it is queued. Automatic
     * work still runs and keeps its results; it only cannot replace the
     * projection that an explicit reader is waiting on.
     */
    private hasInFlightExplicitActivity(path: string): boolean {
        const current = this.readingActivity.get(path);
        return current?.kind === "explicit" && !current.terminal;
    }

    subscribeDeepDiscoverActivity(listener: (path: string) => void): () => void {
        this.activityListeners.add(listener);
        return () => { this.activityListeners.delete(listener); };
    }

    private notifyActivity(path: string): void {
        for (const listener of this.activityListeners) {
            try { listener(path); } catch { /* Reading cannot interrupt a discovery run. */ }
        }
    }

    getSmokeEvidence(): PageletDeepDiscoverSmokeEvidenceStore {
        return (this.smokeEvidence ??= new PageletDeepDiscoverSmokeEvidenceStore());
    }

    getSmokeSnapshot(): Promise<PageletDeepDiscoverSmokeSnapshot | null> {
        return this.getSmokeEvidence().snapshot();
    }

    async validateInsight(
        identity: Parameters<PageletDeepDiscoverScheduler["validateInsight"]>[0],
        signal?: AbortSignal,
        purpose: "reading" | "action" = "action",
    ): Promise<boolean> {
        if (purpose === "reading") return this.validateReadingIdentity(identity, signal);
        const scheduler = this.scheduler;
        const epoch = this.controllerEpoch;
        const policy = this.getPolicyIdentityKey();
        const isCurrent = () => !signal?.aborted && this.scheduler === scheduler && this.controllerEpoch === epoch
            && this.dependencies.isRuntimeCurrent() && this.dependencies.isPageletEnabled()
            && (!scheduler || this.controllerPolicyIdentitySnapshot === policy) && this.getPolicyIdentityKey() === policy;
        if (!isCurrent() || !identity.inputEvidence) return false;
        try {
            if (!scheduler) {
                const path = identity.cacheIdentity.anchor.path;
                const record = this.retention.peek(path);
                const stored = record?.collection?.insights.find(item => item.insightId === identity.insightId);
                if (!record?.collection || !stored || stored.preparedAt !== identity.preparedAt
                    || stored.cacheIdentityHash !== identity.cacheIdentityHash
                    || stored.normalizedBody !== identity.normalizedBody || stored.normalizedClaim !== identity.normalizedClaim
                    || stableStringify(stored.cacheIdentity) !== stableStringify(identity.cacheIdentity)
                    || stableStringify(stored.webObservations) !== stableStringify(identity.webObservations)
                    || stableStringify(stored.inputEvidence) !== stableStringify(identity.inputEvidence)) return false;
                const collection = regroupCollection(record.collection, [stored]);
                const result = await this.readRetained(path, { collection }, policy, signal);
                return isCurrent() && result.status === "cache-hit";
            }
            if (!await scheduler.validateInsight(identity, signal) || !isCurrent()) return false;
            return await this.validateEvidence(identity, this.dependencies.createLiveHost(), signal) && isCurrent();
        } catch {
            return false;
        }
    }

    /**
     * Historical reading only rechecks the inputs that actually shaped the
     * retained text. It deliberately ignores model, platform, locale, web TTL
     * and process-local epoch history; those belong to strict Agent reuse.
     */
    private async validateReadingIdentity(
        identity: PageletAgentValidationIdentity, signal?: AbortSignal,
    ): Promise<boolean> {
        if (signal?.aborted || !identity.inputEvidence) return false;
        if (!this.dependencies.isRuntimeCurrent() || !this.dependencies.isPageletEnabled()) return false;
        if (
            hashPageletAgentCacheIdentity(identity.cacheIdentity) !== identity.cacheIdentityHash
            || createPageletInsightId({
                anchor: identity.cacheIdentity.anchor,
                normalizedBody: identity.normalizedBody,
                normalizedClaim: identity.normalizedClaim,
                sources: identity.cacheIdentity.sources,
            }) !== identity.insightId
        ) return false;
        const scope = this.dependencies.getVaultStorageScope();
        const reader = this.createRetainedSourceReader(this.dependencies.createLiveHost(), signal);
        const valid = await this.validateRetainedReadingInputs(identity, reader.host, reader.read, signal);
        return valid && !signal?.aborted
            && this.dependencies.isRuntimeCurrent() && this.dependencies.isPageletEnabled()
            && this.dependencies.getVaultStorageScope() === scope
            && this.dependencies.graph.getMemoryGraphTopologyEpoch() === reader.evidenceEpoch
            && this.isReadingSourceSetAllowed(identity);
    }

    private async validateRetainedReadingInputs(
        subject: Pick<PageletAgentValidationIdentity, "cacheIdentity" | "inputEvidence">,
        host: AiServiceHost,
        readSourceSnapshot: (path: string, signal?: AbortSignal) => Promise<PageletAgentSourceSnapshot | null>,
        signal?: AbortSignal,
    ): Promise<boolean> {
        if (signal?.aborted || !subject.inputEvidence) return false;
        if (!subject.inputEvidence.sourceSnapshots.some(
            snapshot => sameSourceSnapshot(snapshot, subject.cacheIdentity.anchor),
        )) return false;
        for (const snapshot of [
            subject.cacheIdentity.anchor,
            ...subject.cacheIdentity.sources,
            ...subject.inputEvidence.sourceSnapshots,
        ]) {
            if (signal?.aborted || !this.isPageletMemoryPathAllowed(snapshot.path)) return false;
            const current = await readSourceSnapshot(snapshot.path, signal);
            if (!current || !sameSourceSnapshot(snapshot, current)) return false;
        }
        for (const observation of subject.inputEvidence.vaultObservations) {
            if (signal?.aborted) return false;
            for (const item of observation.items) {
                if (!this.isPageletMemoryPathAllowed(item.path)) return false;
            }
            if (observation.tool !== "query_notes") continue;
            for (const item of observation.items) {
                if (!await this.isQueryMetadataDigestCurrent(
                    item.path, item.metadataDigest, observation.aggregate.query, host, signal,
                )) return false;
            }
        }
        return !signal?.aborted;
    }

    private async isQueryMetadataDigestCurrent(
        path: string,
        metadataDigest: string,
        query: Parameters<typeof projectQueryMetadata>[2],
        host: AiServiceHost,
        signal?: AbortSignal,
    ): Promise<boolean> {
        try {
            if (signal?.aborted) return false;
            const file = host.app.vault.getAbstractFileByPath(path);
            if (!(file instanceof TFile)) return false;
            const snapshot = projectQueryMetadata(file, host.app.metadataCache.getFileCache(file), query);
            return await hashObservationValue(snapshot, signal) === metadataDigest;
        } catch {
            return false;
        }
    }

    private validateEvidence(
        identity: PageletAgentValidationIdentity, host: AiServiceHost, signal?: AbortSignal,
        readSourceSnapshot?: (path: string, signal?: AbortSignal) => Promise<PageletAgentSourceSnapshot | null>,
    ): Promise<boolean> {
        const isPathAllowed = (path: string) => host.isDataBoundaryAllowedPath?.(path) !== false;
        return validatePageletInputEvidence(identity.inputEvidence, {
            anchor: identity.cacheIdentity.anchor,
            isPathAllowed,
            isAuthoringPathAllowed: path => this.dependencies.source.isPageletProviderPathAllowed(path),
            readCurrentSourceSnapshot: readSourceSnapshot ?? ((path, readSignal) => capturePageletSourceSnapshot({
                host, path, signal: readSignal, isPathAllowed,
            })),
            revalidateVaultObservation: host.revalidateVaultObservation?.bind(host),
            getEvidenceEpoch: host.getMemoryEvidenceEpoch?.bind(host),
            getAuthoringEvidenceEpoch: () => this.dependencies.graph.getMemoryGraphTopologyEpoch(),
            signal,
        });
    }

    acknowledgeOrchestratorResult(
        result: PageletDeepDiscoverControllerResult,
        acceptedCandidates: readonly PageletAgentDeliveryCandidate[],
    ): void {
        this.getSmokeEvidence().acknowledgeOrchestratorResult(result, acceptedCandidates);
    }

    discardOrchestratorResult(result: PageletDeepDiscoverControllerResult): void {
        this.smokeEvidence?.discardOrchestratorResult(result);
    }

    setAutomaticEnabled(enabled: boolean): void {
        this.scheduler?.setAutomaticEnabled(enabled);
    }

    resetForFeatureDisable(): void {
        this.resetController();
    }

    disposeFeature(): void {
        this.retention.flushPositions();
        this.rateLimiter = null;
        this.activityListeners.clear();
    }

    getRateLimiter(): PageletRateLimiter {
        if (!this.rateLimiter) {
            const vaultStorageScope = this.dependencies.getVaultStorageScope();
            this.rateLimiter = new PageletRateLimiter({
                storage: this.dependencies.createRateLimitStorage(vaultStorageScope),
                ...(vaultStorageScope ? {
                    coordinationKey: this.dependencies.getRateLimitStorageKey(vaultStorageScope),
                } : {}),
                config: {
                    hourlyCap: DEEP_DISCOVER_CALL_LIMITS.hourly,
                    dailyCap: DEEP_DISCOVER_CALL_LIMITS.daily,
                },
            });
        }
        return this.rateLimiter;
    }

    async runPageletDeepDiscover(
        input: PageletDeepDiscoverControllerRequest,
    ): Promise<PageletDeepDiscoverControllerResult> {
        const sequence = ++this.nextActivitySequence;
        const requestId = `pagelet-${this.controllerEpoch}-${sequence}`;
        const kind = input.triggerReason === "explicit" ? "explicit" : "automatic";
        const state: DiscoveryRequestState = {
            path: input.path, id: requestId, sequence, stopped: false, epoch: this.controllerEpoch,
            scope: this.dependencies.getVaultStorageScope(),
        };
        this.requests.set(requestId, state);
        // Keep a running request visible until the incoming snapshot proves whether to join it.
        const active = this.scheduler?.getActivity(input.path);
        const running = active?.phase === "running";
        const previousId = running ? active.requestId : this.readingActivity.get(input.path)?.requestId;
        const previous = previousId ? this.requests.get(previousId) : undefined;
        if (!running && (kind === "explicit" || !this.hasInFlightExplicitActivity(input.path))) {
            this.readingActivity.set(input.path, { phase: "preparing", requestId, kind });
            this.notifyActivity(input.path);
        }
        let result: PageletDeepDiscoverControllerResult;
        try {
            state.completion = this.executeDeepDiscover({ ...input, requestId }, state,
                previous?.stopped && kind === "explicit" ? undefined : previous);
            result = await state.completion;
            if (state.stopped) {
                result = { status: "quiet", reason: "stopped", requestId };
                if (state.anchor && this.isRequestCurrent(state) && this.readingActivity.get(input.path)?.requestId === requestId) {
                    await this.retention.stop(input.path, state.anchor);
                }
            }
        } catch (error) {
            if (this.readingActivity.get(input.path)?.requestId === requestId) {
                this.readingActivity.set(input.path, {
                    phase: "idle", requestId, kind,
                    terminal: { status: "error", reason: "deep-discover-failed" },
                });
                this.notifyActivity(input.path);
            }
            throw error;
        } finally {
            this.requests.delete(requestId);
        }
        if (this.readingActivity.get(input.path)?.requestId === requestId) {
            this.readingActivity.set(input.path, {
                phase: "idle", requestId, kind,
                terminal: {
                    status: result.status,
                    ...("reason" in result ? { reason: result.reason } : {}),
                    ...("runtimeCompletion" in result ? { runtimeCompletion: result.runtimeCompletion } : {}),
                },
            });
            this.notifyActivity(input.path);
        }
        return result;
    }

    stopDeepDiscover(path: string, requestId: string): boolean {
        const state = this.requests.get(requestId);
        if (!state || state.path !== path || state.stopped || !this.isRequestCurrent(state)
            || this.getDeepDiscoverActivity(path).requestId !== requestId) return false;
        state.stopped = true;
        const scheduled = this.scheduler?.getActivity(path);
        if (!this.scheduler || scheduled?.requestId !== requestId || !this.scheduler.stop(path, requestId)) {
            // Before scheduling there may still be a local source read in progress.
            this.readingActivity.set(path, {
                phase: "idle", requestId, kind: this.readingActivity.get(path)?.kind,
                terminal: { status: "quiet", reason: "stopped" },
            });
            this.notifyActivity(path);
        }
        return true;
    }

    /**
     * Content-free timing of the most recent real discovery run. Device-local
     * and read-only; never persisted or exposed to the model, notes or cost.
     */
    getLastDiscoveryTiming(): PageletDiscoveryTimingSnapshot | undefined {
        return this.runtime?.getLastDiscoveryTiming?.() ?? this.lastDiscoveryTiming;
    }

    private isRequestCurrent(state: DiscoveryRequestState): boolean {
        return this.requests.get(state.id) === state && state.epoch === this.controllerEpoch
            && state.scope === this.dependencies.getVaultStorageScope()
            && this.dependencies.isRuntimeCurrent() && this.dependencies.isPageletEnabled();
    }

    private async executeDeepDiscover(
        input: PageletDeepDiscoverControllerRequest,
        state: DiscoveryRequestState,
        previous: DiscoveryRequestState | undefined,
    ): Promise<PageletDeepDiscoverControllerResult> {
        const automaticEpoch = this.dependencies.getBackgroundDiscoveryState().epoch;
        const isAutomaticRequestCurrent = () => input.triggerReason === "explicit" || (
            this.dependencies.getBackgroundDiscoveryState().enabled
            && automaticEpoch === (this.dependencies.getBackgroundDiscoveryState().epoch)
            && input.isAutomaticRequestCurrent?.() !== false
        );
        // Only a new forced foreground attempt invalidates older smoke
        // evidence. Automatic runs are product work, not smoke candidates.
        if (input.triggerReason === "explicit" && input.force === true) {
            this.smokeEvidence?.clear();
        }
        if (input.signal?.aborted) return { status: "quiet", reason: "aborted" };
        if (
            !this.dependencies.isRuntimeCurrent()
            || !this.dependencies.isPageletEnabled()
            || !isAutomaticRequestCurrent()
        ) {
            return { status: "limit", reason: "unavailable" };
        }

        // Startup deliberately leaves SecretStorage unread so passive Pagelet
        // work cannot surface a Keychain prompt. A user-triggered Pagelet run
        // is an explicit provider action, though, and must resolve the retained
        // token exactly as Chat and manual Memory actions do. Automatic runs
        // stay silent and fail closed until another explicit surface has
        // established readiness.
        if (input.triggerReason === "explicit") {
            if (!this.dependencies.ensureAIConfigured()) {
                return { status: "limit", reason: "unavailable" };
            }
        } else if (this.dependencies.getAISetupIssue() !== null) {
            return { status: "limit", reason: "unavailable" };
        }

        const path = normalizePath(input.path);
        if (!this.dependencies.source.isPageletProviderPathAllowed(path)) {
            return { status: "denied", reason: "data-boundary" };
        }
        const snapshotHost = this.dependencies.createLiveHost();
        const anchorSnapshot = await this.captureAnchorSnapshot(
            snapshotHost,
            path,
            (candidatePath) => this.dependencies.source.isPageletProviderPathAllowed(candidatePath),
            input.signal,
        );
        if (!anchorSnapshot) {
            return { status: "stale", reason: "anchor-snapshot-unavailable" };
        }
        state.anchor = anchorSnapshotIdentity(anchorSnapshot);
        const record = await this.retention.read(path);
        const current = () => !input.signal?.aborted && isAutomaticRequestCurrent() && this.isRequestCurrent(state);
        if (!current() || state.stopped) return { status: "quiet", reason: "aborted" };
        if (input.triggerReason !== "explicit") {
            if (!record) return { status: "limit", reason: "unavailable" };
            if (record.stopped && sameSourceSnapshot(record.stopped, anchorSnapshot)) {
                return { status: "quiet", reason: "stopped", requestId: state.id };
            }
            if (record.complete && record.collection && sameSourceSnapshot(record.collection.anchor, anchorSnapshot)
                && this.scheduler?.getActivity(path).phase !== "running") {
                // Automatic reuse is not historical reading: it keeps the full
                // policy, epoch, completeness and TTL fence.
                const restored = await this.readDeepDiscover(
                    { path, signal: input.signal }, "action",
                );
                if (!current() || state.stopped) return { status: "quiet", reason: "aborted" };
                if (restored.status === "cache-hit" && restored.collection.collectionId === record.collection.collectionId) {
                    return { ...restored, requestId: state.id };
                }
            }
        }
        const scheduler = await this.getOrCreateScheduler();
        if (!scheduler) return { status: "limit", reason: "unavailable" };
        if (!current() || state.stopped) return { status: "quiet", reason: "aborted" };

        // A stop can win while an incoming click is still reading the same note.
        if (previous?.stopped && (!previous.anchor || sameSourceSnapshot(previous.anchor, anchorSnapshot))) {
            return { status: "quiet", reason: "stopped", requestId: previous.id };
        }
        if (input.triggerReason !== "explicit" && this.hasInFlightExplicitActivity(path)) {
            const manualId = this.readingActivity.get(path)?.requestId;
            const manual = manualId ? this.requests.get(manualId) : undefined;
            // Never queue a duplicate behind the user's pending run. A known new version can wait.
            if (manual && (!manual.anchor || sameSourceSnapshot(manual.anchor, anchorSnapshot))) {
                return { status: "quiet", reason: "duplicate", requestId: manual.id };
            }
        }
        const request: PageletDeepDiscoverControllerRequest = {
            ...input,
            path,
            anchorSnapshot,
            // Reuse was decided against the full retained evidence above. Never fall back to a
            // previous completed-run cache that only checked cited sources. Admission stays automatic.
            force: true,
            ...(input.triggerReason !== "explicit" ? { isAutomaticRequestCurrent } : {}),
            onDelivery: async (result, signal) => {
                const live = () => !signal?.aborted && current();
                if (await this.acceptDelivery(state, result, live, snapshotHost, signal ?? input.signal)) {
                    await input.onDelivery?.(result, signal);
                }
            },
        };
        const active = this.scheduler === scheduler ? scheduler.getActivity(path) : undefined;
        if (active?.phase === "running" && active.requestId) {
            const joined = scheduler.joinRunning(request);
            if (joined) {
                // Joiners also wait for the original owner's terminal proof, never the raw model result.
                const owner = this.requests.get(active.requestId);
                return this.sharedResult(await joined, owner, path);
            }
        }
        if (input.triggerReason === "explicit" || !this.hasInFlightExplicitActivity(path)) {
            this.readingActivity.set(path, {
                phase: "preparing", requestId: state.id,
                kind: input.triggerReason === "explicit" ? "explicit" : "automatic",
            });
        }
        const result = await (input.triggerReason === "explicit"
            ? scheduler.runNow(request)
            : scheduler.schedule(request));
        if (result.status !== "verified") return result;
        if (result.requestId !== state.id) {
            // Debounced automatic events may be resolved by the newest request for this path.
            return this.sharedResult(result, result.requestId ? this.requests.get(result.requestId) : undefined, path);
        }
        if (!await this.acceptDelivery(state, result, current, snapshotHost, input.signal, true)) {
            return { status: "stale", reason: "source-changed", requestId: state.id };
        }
        if (state.stopped) await input.onDelivery?.(result, input.signal);
        return result;
    }

    private sharedResult(
        result: PageletDeepDiscoverControllerResult, owner: DiscoveryRequestState | undefined, path: string,
    ): Promise<PageletDeepDiscoverControllerResult> | PageletDeepDiscoverControllerResult {
        if (result.status !== "verified") return result;
        return owner?.path === path && owner.completion ? owner.completion
            : { status: "stale", reason: "missing-delivery-owner", requestId: result.requestId };
    }

    private async acceptDelivery(
        state: DiscoveryRequestState, result: PageletDeepDiscoverControllerResult, current: () => boolean,
        host: AiServiceHost, signal?: AbortSignal, terminal = false,
    ): Promise<boolean> {
        if (result.status !== "verified" || result.requestId !== state.id || !state.anchor
            || !sameSourceSnapshot(result.collection.anchor, state.anchor)) return false;
        const { collection, commitSeal } = result;
        const valid = () => current() && (this.latestAccepted.get(state.path) ?? 0) <= state.sequence
            && this.isCommitSealCurrent(commitSeal, collection);
        if (!valid()) return false;
        const previous = this.retention.peek(state.path);
        const earlier = this.latestAccepted.get(state.path) === state.sequence ? previous?.collection : undefined;
        const complete = terminal && result.runtimeCompletion?.loopStatus === "completed";
        const additions = collection.insights.filter(item =>
            state.verifiedEpoch !== commitSeal.evidenceEpoch || !earlier?.insights.some(prior =>
                prior.insightId === item.insightId && prior.preparedAt === item.preparedAt
                && prior.bodyContentHash === item.bodyContentHash));
        if (earlier && additions.length === 0 && !complete) return true;
        for (const insight of additions) {
            if (!isPageletVerifiedInsightIdentityValid(insight) || !insight.inputEvidence
                || insight.bodyContentHash !== await hashPageletContent(insight.body)
                || !await this.validateEvidence(insight, host, signal)) return false;
        }
        if (!valid()) return false;
        state.verifiedEpoch = commitSeal.evidenceEpoch;
        this.latestAccepted.set(state.path, state.sequence);
        const reading = this.retention.peek(state.path);
        await this.retention.update(state.path, {
            collection, complete,
            ...(earlier ? { selectedId: reading?.selectedId, positions: reading?.positions } : {}),
        });
        if (!valid()) return false;
        if (additions.length > 0) this.markDiscoveryDeliveryAccepted(state, additions.length);
        return true;
    }

    private markDiscoveryDeliveryAccepted(state: DiscoveryRequestState, insightCount: number): void {
        if (!state.runId) return;
        this.runtime?.markDiscoveryDeliveryAccepted?.(state.runId, insightCount);
        const timing = this.runtime?.getLastDiscoveryTiming?.(state.runId);
        if (timing) this.lastDiscoveryTiming = timing;
    }

    syncControllerIdentity(): void {
        if (
            !this.dependencies.isPageletEnabled()
        ) {
            if (
                this.scheduler
                || this.initialization
            ) {
                this.resetController();
            }
            return;
        }
        const identity = this.getPolicyIdentityKey();
        if (
            (
                this.controllerPolicyIdentitySnapshot !== null
                && this.controllerPolicyIdentitySnapshot !== identity
            )
            || (
                this.initializationIdentity !== null
                && this.initializationIdentity !== identity
            )
        ) {
            this.resetController();
        }
        this.scheduler?.setAutomaticEnabled(this.dependencies.getBackgroundDiscoveryState().enabled);
    }

    resetController(): void {
        this.retention.flushPositions();
        const paths = [...this.readingActivity.keys()];
        this.controllerEpoch += 1;
        // A snapshot captured mid-run is not a completed run's current timing.
        if (!this.lastDiscoveryTiming?.runtimeEnded) this.lastDiscoveryTiming = undefined;
        this.runtime = undefined;
        this.smokeEvidence?.clear();
        this.scheduler?.dispose();
        this.scheduler = null;
        this.controllerPolicyIdentitySnapshot = null;
        this.initialization = null;
        this.initializationIdentity = null;
        this.readingActivity.clear();
        this.requests.clear();
        this.latestAccepted.clear();
        for (const path of paths) this.notifyActivity(path);
    }

    async getOrCreateScheduler(): Promise<PageletDeepDiscoverScheduler | null> {
        if (this.dependencies.getAISetupIssue() !== null) return null;
        const identity = this.getPolicyIdentityKey();
        if (
            this.scheduler
            && this.controllerPolicyIdentitySnapshot === identity
        ) {
            this.scheduler.setAutomaticEnabled(this.dependencies.getBackgroundDiscoveryState().enabled);
            return this.scheduler;
        }
        if (
            this.scheduler
            || (
                this.initializationIdentity !== null
                && this.initializationIdentity !== identity
            )
        ) {
            this.resetController();
        }
        if (
            this.initialization
            && this.initializationIdentity === identity
        ) {
            return this.initialization;
        }

        const epoch = this.controllerEpoch;
        const initialization = this.createScheduler(identity, epoch)
            .catch((error) => {
                this.dependencies.log("Pagelet Deep Discover runtime initialization failed", {
                    errorType: error instanceof Error ? error.name : "unknown",
                });
                return null;
            });
        this.initialization = initialization;
        this.initializationIdentity = identity;
        try {
            const scheduler = await initialization;
            if (!scheduler) return null;
            if (
                epoch !== this.controllerEpoch
                || !this.dependencies.isRuntimeCurrent()
                || !this.dependencies.isPageletEnabled()
                || identity !== this.getPolicyIdentityKey()
            ) {
                scheduler.dispose();
                return null;
            }
            this.scheduler = scheduler;
            scheduler.setAutomaticEnabled(this.dependencies.getBackgroundDiscoveryState().enabled);
            this.controllerPolicyIdentitySnapshot = identity;
            return scheduler;
        } finally {
            if (this.initialization === initialization) {
                this.initialization = null;
                this.initializationIdentity = null;
            }
        }
    }

    async createScheduler(
        expectedPolicyIdentity: string,
        controllerEpoch: number,
    ): Promise<PageletDeepDiscoverScheduler | null> {
        const liveHost = this.dependencies.createLiveHost();
        const isPageletMemoryPathAllowed = (path: string) => this.isPageletMemoryPathAllowed(path);
        const runtimeHost: AiServiceHost = {
            ...liveHost,
            settings: { ...liveHost.settings },
            isDataBoundaryAllowedPath: isPageletMemoryPathAllowed,
            getMemoryEvidenceEpoch: () => this.dependencies.graph.getMemoryGraphTopologyEpoch(),
            getGraphBoundarySnapshotSource: () => this.dependencies.graph.createMemoryGraphBoundarySnapshotSource(),
            readLatestMemorySource: (path, signal) => this.dependencies.source.captureLatestMemorySource(
                path,
                isPageletMemoryPathAllowed,
                "pagelet",
                signal,
            ),
        };
        const aiUtils = new AIUtils(runtimeHost);
        const runtimePlatform: AgentRuntimePlatform = Platform.isMobile
            ? "mobile"
            : "desktop";
        const webCapabilities = await this.loadWebCapabilities(
            aiUtils,
            runtimeHost,
            runtimePlatform,
        );
        const memorySearch = new MemorySearchTool(runtimeHost, aiUtils, "pagelet");
        const providerResponseDelivery = aiUtils
            .resolveChatTransport("native")
            .responseDelivery;
        const qwenRequestOptions = this.qwenRequestOptions(
            runtimeHost.settings,
        );
        const isPathAllowed = isPageletMemoryPathAllowed;
        const handleRuntimeResult = this.createRuntimeResultHandler(runtimeHost);
        const runtime = createPageletAgentRuntime({
            host: runtimeHost,
            providerResponseDelivery,
            createModel: (context) => createPageletNativeModel({
                registry: context.registry,
                allowedToolNames: context.allowedToolNames,
                schemas: context.schemas,
                toolDefinitions: context.toolDefinitions,
                providerRequestScope: context.providerRequestScope,
                bindVaultObservationProjection: context.bindVaultObservationProjection,
                recordPromptProjection: context.recordPromptProjection,
                createChatModel: (temperature, requestOptions) => (
                    this.createChatModel(
                        aiUtils,
                        runtimeHost.settings,
                        qwenRequestOptions,
                        temperature,
                        requestOptions,
                    )
                ),
                signal: context.signal,
            }),
            executeMemorySearch: (input, context, control) => {
                const signal = context.signal ?? new AbortController().signal;
                return runWithMemorySearchInvocation(
                    createStandardMemorySearchInvocation({
                        // Discovery can join a background run. Use the existing-only readiness
                        // check in either lane so a tool call never opens Chat's rebuild dialog.
                        memoryReadinessPreflighted: true,
                        ...(input.temporal !== undefined ? { temporalIntent: input.temporal } : {}),
                        captureRecoverySeed:
                            resolveB125RetrievalOptimizationFlags(
                                runtimeHost.getRetrievalOptimizationFlags?.()
                                ?? runtimeHost.settings.retrievalOptimizationFlags,
                            ).relaxedRecovery,
                        ...(control?.runEpoch ? { runEpoch: control.runEpoch } : {}),
                        ...(control?.absoluteDeadlineMs !== undefined
                            ? { absoluteDeadlineMs: control.absoluteDeadlineMs }
                            : {}),
                        ...(control?.providerRequestScope
                            ? { providerRequestScope: control.providerRequestScope }
                            : {}),
                        ...(control?.memoryPreparationOwnerSignal
                            ? { memoryPreparationOwnerSignal: control.memoryPreparationOwnerSignal }
                            : {}),
                    }),
                    signal,
                    () => memorySearch.search(
                        input.query,
                        signal,
                        context.onBeforeVssSearch,
                    ),
                );
            },
            executeRelaxedMemorySearch: (seed, context, _goal, control) => {
                if (!seed.recoverySeed) return Promise.resolve(seed);
                const signal = context.signal ?? new AbortController().signal;
                return runWithMemorySearchInvocation(
                    createRelaxedMemorySearchInvocation(seed.recoverySeed, {
                        ...(control?.runEpoch ? { runEpoch: control.runEpoch } : {}),
                        ...(control?.absoluteDeadlineMs !== undefined
                            ? { absoluteDeadlineMs: control.absoluteDeadlineMs }
                            : {}),
                        ...(control?.providerRequestScope
                            ? { providerRequestScope: control.providerRequestScope }
                            : {}),
                        ...(control?.memoryPreparationOwnerSignal
                            ? { memoryPreparationOwnerSignal: control.memoryPreparationOwnerSignal }
                            : {}),
                    }),
                    signal,
                    () => memorySearch.search(
                        seed.query,
                        signal,
                        context.onBeforeVssSearch,
                    ),
                );
            },
            revalidateMemorySearch: (result, signal) => (
                memorySearch.revalidateForProvider(result, signal)
            ),
            captureSourceMaterial: (path, signal) => (
                this.captureSourceMaterial(
                    runtimeHost,
                    path,
                    isPathAllowed,
                    signal,
                )
            ),
            isPathAllowed,
            webCapabilities,
            runtimePlatform,
            turnLeaseProvider: ({ signal }) => (
                this.dependencies.acquirePageletTurnLease(signal)
            ),
        });
        // A superseded initialization must not replace a newer run's runtime.
        if (controllerEpoch === this.controllerEpoch) this.runtime = runtime;
        const controller = new PageletDeepDiscoverController({
            runtime,
            captureSnapshot: (path, signal) => this.captureAnchorSnapshot(
                runtimeHost,
                path,
                isPathAllowed,
                signal,
            ),
            captureSourceMaterial: (path, signal) => this.captureSourceMaterial(
                runtimeHost,
                path,
                isPathAllowed,
                signal,
            ),
            getPolicyIdentity: () => this.getPolicyIdentity(),
            getEvidenceEpoch: () => runtimeHost.getMemoryEvidenceEpoch?.() ?? "",
            controllerEpoch,
            isPathAllowed,
            admitRun: (input) => this.admitRun(
                expectedPolicyIdentity,
                input,
            ),
            getAnchorRelations: (path) => this.getAnchorRelations(path),
            onRunStart: (run, request) => {
                this.getSmokeEvidence().begin(run);
                if (request.requestId) {
                    const state = this.requests.get(request.requestId);
                    if (state) state.runId = run.runId;
                }
            },
            onRunComplete: (result, _request, run) => {
                this.getSmokeEvidence().stageControllerResult(run, result);
                const timing = runtime.getLastDiscoveryTiming?.(run.runId);
                if (timing?.runtimeEnded && this.runtime === runtime) this.lastDiscoveryTiming = timing;
            },
            onResult: handleRuntimeResult,
        });
        const scheduler = new PageletDeepDiscoverScheduler({
            controller,
            delayMs: 3_000,
        });
        scheduler.subscribeActivity(path => {
            // A different version queued behind a manual read owns the controls once it actually starts.
            const active = scheduler.getActivity(path);
            if (active.phase === "running" && active.kind === "automatic"
                && active.requestId && this.requests.has(active.requestId)
                && this.readingActivity.get(path)?.requestId !== active.requestId
                && !this.hasInFlightExplicitActivity(path)) {
                this.readingActivity.set(path, active);
            }
            this.notifyActivity(path);
        });
        return scheduler;
    }

    async loadWebCapabilities(
        aiUtils: AIUtils,
        host: AiServiceHost,
        runtimePlatform: AgentRuntimePlatform,
    ): Promise<AgentCapability[]> {
        if (
            host.settings.aiProvider !== "qwen"
            || host.settings.webSearchEnabled !== true
            || !isDashScopeCompatibleBaseURL(host.settings.baseURL)
        ) {
            return [];
        }
        try {
            const apiKey = await aiUtils.getAPIToken();
            if (!apiKey) return [];
            const provider = new BuiltinWebSearchProvider({
                policy: createBailianWebSearchNetworkPolicy(
                    getBailianWebSearchEndpointForBaseURL(host.settings.baseURL),
                ),
                apiKey,
                request: requestBailianWebSearchMcp,
            });
            const loaded = await provider.load({
                turnId: "pagelet-deep-discover:capability-preload",
                platform: runtimePlatform,
                settings: host.settings,
            });
            if (loaded.status === "available") return loaded.capabilities;
            this.dependencies.log("Pagelet Deep Discover optional WebSearch unavailable", {
                providerId: provider.id,
                reason: loaded.unavailableReason,
            });
        } catch (error) {
            this.dependencies.log("Pagelet Deep Discover optional WebSearch initialization failed", {
                errorType: error instanceof Error ? error.name : "unknown",
            });
        }
        return [];
    }

    qwenRequestOptions(
        settings: AiServiceHost["settings"],
    ): QwenRequestOptions | undefined {
        if (
            settings.aiProvider !== "qwen"
            || settings.qwenThinkingEnabled !== true
            || !isDashScopeCompatibleBaseURL(settings.baseURL)
        ) {
            return undefined;
        }
        return { enableThinking: true };
    }

    async getFunctionCallingCapability(): Promise<
        "supported" | "unsupported" | "unknown"
    > {
        const { provider: aiProvider, endpoint: baseURL, chatModel: chatModelName } = this.dependencies.getPolicySnapshot();
        if (aiProvider !== "qwen" || !isDashScopeCompatibleBaseURL(baseURL)) {
            return "unknown";
        }
        try {
            return await probeDashScopeFunctionCalling({
                baseURL,
                model: chatModelName,
                apiKey: await this.dependencies.getAPIToken(),
            });
        } catch {
            return "unknown";
        }
    }

    createChatModel(
        aiUtils: Pick<AIUtils, "createChatModel">,
        settings: AiServiceHost["settings"],
        qwenRequestOptions: QwenRequestOptions | undefined,
        temperature: number,
        options: Record<string, unknown>,
    ) {
        const requestOptions = options as CreateChatModelOptions;
        return aiUtils.createChatModel(temperature, {
            ...requestOptions,
            modelName: settings.chatModelName,
            transport: "native",
            ...(qwenRequestOptions ? { qwenRequestOptions } : {}),
            providerRequestScope: requestOptions.providerRequestScope,
            onProviderRequestStart: requestOptions.onProviderRequestStart,
        });
    }

    async captureAnchorSnapshot(
        host: AiServiceHost,
        path: string,
        isPathAllowed: (path: string) => boolean,
        signal?: AbortSignal,
    ): Promise<PageletAnchorSnapshot | null> {
        const snapshot = await capturePageletAnchorSnapshot({
            host,
            path,
            isPathAllowed,
            signal,
        });
        return snapshot && this.materialIsAllowed(snapshot)
            ? snapshot
            : null;
    }

    async captureSourceMaterial(
        host: AiServiceHost,
        path: string,
        isPathAllowed: (path: string) => boolean,
        signal?: AbortSignal,
    ): Promise<PageletAgentSourceMaterial | null> {
        const material = await capturePageletSourceMaterial({
            host,
            path,
            isPathAllowed,
            signal,
        });
        return material && this.materialIsAllowed(material)
            ? material
            : null;
    }

    materialIsAllowed(material: {
        path: string;
        content: string;
        mtime: number;
        size: number;
    }): boolean {
        const file = this.dependencies.app.vault.getAbstractFileByPath(normalizePath(material.path));
        return file instanceof TFile
            && file.extension === "md"
            && file.stat.mtime === material.mtime
            && file.stat.size === material.size
            && this.dependencies.source.isPageletProviderSourceAllowedFile(file, material.content);
    }

    getPolicyIdentity(): PageletAgentPolicyIdentity {
        const snapshot = this.dependencies.getPolicySnapshot();
        const pagelet = snapshot.pagelet;
        const endpoint = (snapshot.endpoint ?? "").trim().replace(/\/+$/, "");
        const platform: AgentRuntimePlatform = snapshot.platform;
        const retrievalOptimizationFlags = snapshot.retrievalOptimizationFlags;
        return {
            dataBoundaryIdentity: `pagelet-agent-boundary:${stableHash(stableStringify({
                version: 1,
                shared: this.dependencies.getDataBoundaryFingerprint(),
                excludedFolders: [...pagelet.excludedFolders].sort(),
                excludedTags: [...pagelet.excludedTags].sort(),
                excludedPatterns: [...pagelet.excludedPatterns].sort(),
                reviewsFolder: pagelet.reviewsFolder,
            }))}`,
            providerPolicyIdentity: `pagelet-agent-provider:${stableHash(stableStringify({
                version: 2,
                provider: snapshot.provider,
                providerPreset: snapshot.providerPreset ?? null,
                endpoint,
                webSearchEnabled: snapshot.webSearchEnabled === true,
                licenseTier: snapshot.licenseTier,
                platform,
                retrievalOptimizationFlags: {
                    lexicalProfile: retrievalOptimizationFlags.lexicalProfile,
                    strictReranker: retrievalOptimizationFlags.strictReranker,
                    graphPpr: retrievalOptimizationFlags.graphPpr,
                    relaxedRecovery: retrievalOptimizationFlags.relaxedRecovery,
                },
            }))}`,
            modelIdentity: `pagelet-agent-model:${stableHash(stableStringify({
                version: 1,
                model: snapshot.chatModel,
                policyModel: snapshot.policyModel,
                embeddingModel: snapshot.embeddingModel,
                qwenThinkingEnabled: snapshot.qwenThinkingEnabled === true,
            }))}`,
            locale: snapshot.locale,
        };
    }

    getPolicyIdentityKey(): string {
        return pageletAgentPolicyIdentityKey(this.getPolicyIdentity());
    }

    isCommitSealCurrent(
        seal: PageletDeepDiscoverCommitSeal,
        collection: PageletAgentVerifiedInsightCollection,
    ): boolean {
        if (!this.dependencies.isRuntimeCurrent() || !this.dependencies.isPageletEnabled()) return false;
        const binding = this.readSeals.get(seal);
        if (binding) {
            if (seal.schemaVersion !== 1
                || binding.scope !== this.dependencies.getVaultStorageScope()
                || binding.collection !== collection) return false;
            if (binding.purpose === "reading") {
                return seal.controllerEpoch === this.controllerEpoch
                    && seal.evidenceEpoch === this.dependencies.graph.getMemoryGraphTopologyEpoch()
                    && collection.insights.length > 0
                    && collection.insights.every(insight => this.isReadingSourceSetAllowed(insight));
            }
        } else if (!this.scheduler) return false;
        return pageletDeepDiscoverCommitSealIsCurrent({
            seal,
            collection,
            controllerEpoch: this.controllerEpoch,
            evidenceEpoch: this.dependencies.graph.getMemoryGraphTopologyEpoch(),
            currentPolicyIdentityKey: this.getPolicyIdentityKey(),
            controllerPolicyIdentityKey: this.controllerPolicyIdentitySnapshot ?? seal.policyIdentityKey,
            isPathAllowed: (path) => this.isPageletMemoryPathAllowed(path),
        });
    }

    private isReadingSourceSetAllowed(insight: PageletAgentValidationIdentity): boolean {
        return pageletReadingSourcePaths(insight).every(path => this.isPageletMemoryPathAllowed(path));
    }

    async admitRun(
        expectedPolicyIdentity: string,
        input: {
            path: string;
            signal?: AbortSignal;
            force?: boolean;
            triggerReason?: PageletDeepDiscoverControllerRequest["triggerReason"];
            isAutomaticRequestCurrent?: () => boolean;
        },
    ): Promise<{ ok: true } | { ok: false; reason: "limit" | "unavailable" }> {
        if (input.signal?.aborted) throw createPageletProviderAbortError();
        if (!this.admissionIsCurrent(expectedPolicyIdentity, input)) {
            return { ok: false, reason: "unavailable" };
        }

        // Explicit runs remain provider calls, but they do not read, reserve,
        // or commit the automatic-run pool. This also prevents an automatic
        // storage failure from blocking a user-initiated run.
        if (input.triggerReason === "explicit") {
            try {
                await this.dependencies.getProviderCallAdmission().admitStandardCall();
                if (input.signal?.aborted) throw createPageletProviderAbortError();
                if (!this.admissionIsCurrent(expectedPolicyIdentity, input)) {
                    return { ok: false, reason: "unavailable" };
                }
                return { ok: true };
            } catch (error) {
                if (input.signal?.aborted) throw createPageletProviderAbortError();
                this.dependencies.log("Pagelet Deep Discover provider admission failed", {
                    errorType: error instanceof Error ? error.name : "unknown",
                });
                return { ok: false, reason: "unavailable" };
            }
        }

        let decision: Awaited<ReturnType<PageletRateLimiter["reserveLeaseIf"]>>;
        try {
            decision = await this.getRateLimiter().reserveLeaseIf(() => (
                this.admissionIsCurrent(expectedPolicyIdentity, input)
            ));
        } catch (error) {
            if (input.signal?.aborted) throw createPageletProviderAbortError();
            this.dependencies.log("Pagelet Deep Discover admission storage unavailable", {
                errorType: error instanceof Error ? error.name : "unknown",
            });
            return { ok: false, reason: "unavailable" };
        }
        if (input.signal?.aborted) {
            if (decision.ok) await decision.reservation.rollback();
            throw createPageletProviderAbortError();
        }
        if (!decision.ok) {
            return {
                ok: false,
                reason: decision.reason === "condition" ? "unavailable" : "limit",
            };
        }

        const reservation = decision.reservation;
        try {
            if (!this.admissionIsCurrent(expectedPolicyIdentity, input)) {
                await reservation.rollback();
                return { ok: false, reason: "unavailable" };
            }
            await this.dependencies.getProviderCallAdmission().admitStandardCall();
            if (input.signal?.aborted) throw createPageletProviderAbortError();
            if (!this.admissionIsCurrent(expectedPolicyIdentity, input)) {
                await reservation.rollback();
                return { ok: false, reason: "unavailable" };
            }
            reservation.commit();
            return { ok: true };
        } catch (error) {
            await reservation.rollback();
            if (input.signal?.aborted) throw createPageletProviderAbortError();
            this.dependencies.log("Pagelet Deep Discover provider admission failed", {
                errorType: error instanceof Error ? error.name : "unknown",
            });
            return { ok: false, reason: "unavailable" };
        }
    }

    admissionIsCurrent(
        expectedPolicyIdentity: string,
        input: {
            path: string;
            signal?: AbortSignal;
            triggerReason?: PageletDeepDiscoverControllerRequest["triggerReason"];
            isAutomaticRequestCurrent?: () => boolean;
        },
    ): boolean {
        if (
            input.signal?.aborted
            || !this.dependencies.isRuntimeCurrent()
            || !this.dependencies.isPageletEnabled()
            || input.isAutomaticRequestCurrent?.() === false
            || (input.triggerReason !== "explicit" && !this.dependencies.getBackgroundDiscoveryState().enabled)
            || this.dependencies.getAISetupIssue() !== null
            || expectedPolicyIdentity !== this.getPolicyIdentityKey()
            || !this.dependencies.source.isPageletProviderPathAllowed(input.path)
        ) {
            return false;
        }
        return true;
    }

    getAnchorRelations(path: string): {
        explicitLinks: string[];
        backlinks: string[];
    } {
        const allowed = (candidate: string) => this.dependencies.source.isPageletProviderPathAllowed(candidate);
        return {
            explicitLinks: this.dependencies.graph.getResolvedOutgoingLinks(path).filter(allowed),
            backlinks: (this.dependencies.graph.buildGraphDiscoveryBacklinkMap().get(normalizePath(path)) ?? [])
                .filter(allowed),
        };
    }

    handleResult(
        result: PageletDeepDiscoverControllerResult,
        request: PageletDeepDiscoverControllerRequest,
        providerIdentity = {
            provider: this.dependencies.getPolicySnapshot().provider,
            model: this.dependencies.getPolicySnapshot().chatModel,
        },
    ): void {
        const metrics = result.status === "verified"
            ? result.insight.metrics
            : "metrics" in result
                ? result.metrics
                : undefined;
        if (!metrics) return;
        const usageDailyResetAt = request.triggerReason === "explicit"
            ? defaultNextLocalMidnight(Date.now())
            : undefined;
        void this.recordUsageMetrics(metrics, usageDailyResetAt).catch((error) => {
            this.dependencies.log("Pagelet Deep Discover metrics persistence failed", {
                errorType: error instanceof Error ? error.name : "unknown",
            });
        });
        const inputTokens = normalizeDeepDiscoverUsageCount(metrics.tokenUsage?.inputTokens);
        const outputTokens = normalizeDeepDiscoverUsageCount(metrics.tokenUsage?.outputTokens);
        if (inputTokens > 0 || outputTokens > 0) {
            this.dependencies.getCostTracker().record({
                inputTokens,
                outputTokens,
                provider: providerIdentity.provider,
                model: providerIdentity.model,
            });
        }
        this.dependencies.log("Pagelet Deep Discover run completed", {
            status: result.status,
            triggerReason: request.triggerReason,
            modelTurns: metrics.modelTurns,
            toolCalls: metrics.toolCalls,
            wallTimeMs: metrics.wallTimeMs,
            inputTokens,
            outputTokens,
        });
    }

    async getDeepDiscoverUsage(): Promise<{
        runs: number;
        dailyCap: number;
        modelTurns: number;
        toolCalls: number;
    }> {
        const limiterState = await this.getRateLimiter().getStateSnapshot();
        const metrics = this.readUsageMetrics(limiterState.dailyResetAt);
        return {
            runs: limiterState.dailyCount,
            dailyCap: DEEP_DISCOVER_CALL_LIMITS.daily,
            modelTurns: metrics.modelTurns,
            toolCalls: metrics.toolCalls,
        };
    }

    async recordUsageMetrics(metrics: {
        modelTurns?: number;
        toolCalls?: number;
    }, usageDailyResetAt?: number): Promise<void> {
        let dailyResetAt = usageDailyResetAt;
        if (dailyResetAt === undefined) {
            dailyResetAt = (await this.getRateLimiter().getStateSnapshot()).dailyResetAt;
        }
        const current = this.readUsageMetrics(dailyResetAt);
        const storage = getPlatformLocalStorage();
        const key = this.usageStorageKey();
        if (!storage || !key) return;
        storage.setItem(key, JSON.stringify({
            dailyResetAt,
            modelTurns: current.modelTurns + normalizeDeepDiscoverUsageCount(metrics.modelTurns),
            toolCalls: current.toolCalls + normalizeDeepDiscoverUsageCount(metrics.toolCalls),
        }));
    }

    readUsageMetrics(dailyResetAt: number): {
        modelTurns: number;
        toolCalls: number;
    } {
        const storage = getPlatformLocalStorage();
        const key = this.usageStorageKey();
        if (!storage || !key) return { modelTurns: 0, toolCalls: 0 };
        try {
            const parsed = JSON.parse(storage.getItem(key) ?? "null") as {
                dailyResetAt?: unknown;
                modelTurns?: unknown;
                toolCalls?: unknown;
            } | null;
            if (!parsed || parsed.dailyResetAt !== dailyResetAt) {
                return { modelTurns: 0, toolCalls: 0 };
            }
            return {
                modelTurns: normalizeDeepDiscoverUsageCount(parsed.modelTurns),
                toolCalls: normalizeDeepDiscoverUsageCount(parsed.toolCalls),
            };
        } catch {
            return { modelTurns: 0, toolCalls: 0 };
        }
    }

    usageStorageKey(): string | null {
        const scope = this.dependencies.getVaultStorageScope();
        return scope
            ? ["pa-pagelet-deep-discover-usage", "v1", scope].join(":")
            : null;
    }

    createResultHandler(providerIdentity: {
        provider: string;
        model: string;
        endpoint: string;
    }): (result: PageletDeepDiscoverControllerResult, request: PageletDeepDiscoverControllerRequest) => void {
        return (result, request) => this.handleResult(result, request, providerIdentity);
    }

    createRuntimeResultHandler(runtimeHost: AiServiceHost): (
        result: PageletDeepDiscoverControllerResult,
        request: PageletDeepDiscoverControllerRequest,
    ) => void {
        return this.createResultHandler({
            provider: runtimeHost.settings.aiProvider,
            model: runtimeHost.settings.chatModelName,
            endpoint: runtimeHost.settings.baseURL,
        });
    }
}
