import { isAbortError } from "../../ai-services/chat-utils";
import { clonePageletInputEvidence, type PageletInputEvidence } from "../../ai-services/pagelet-handoff";
import {
    anchorSnapshotIdentity,
    hashPageletContent,
    sameSourceSnapshot,
    sourceSnapshotIdentity,
} from "./anchor-snapshot";
import {
    PageletAgentCache,
    createPageletAgentCacheIdentity,
    createPageletInsightCollectionId,
    createPageletInsightId,
    hashPageletInsightBody,
    hashPageletInsightClaim,
    hashPageletAgentCacheIdentity,
    normalizePageletInsightClaim,
    pageletAgentPolicyIdentityKey,
    type PageletAgentCacheMutationSnapshot,
    type PageletAgentPreparedCacheRead,
} from "./pagelet-agent-cache";
import {
    evaluatePageletAgentQuality,
    resolvePageletInsightSourcePaths,
} from "./pagelet-agent-quality-gate";
import {
    isPageletNoInsightTerminal,
    PAGELET_DEEP_DISCOVER_PIPELINE_VERSION,
    PAGELET_DEEP_DISCOVER_WEB_CACHE_TTL_MS,
} from "./types";
import type {
    PageletAgentPolicyIdentity,
    PageletAgentQualityGateResult,
    PageletAgentQualityRejectReason,
    PageletAgentRunMetrics,
    PageletAgentRuntime,
    PageletAgentRuntimeCompletion,
    PageletAgentStagedInsight,
    PageletAgentSourceMaterial,
    PageletAgentSourceSnapshot,
    PageletAgentValidationIdentity,
    PageletAgentVerifiedInsight,
    PageletAgentVerifiedInsightCollection,
    PageletAgentWebObservation,
    PageletAnchorSnapshot,
    PageletDeepDiscoverCommitSeal,
    PageletDeepDiscoverControllerResult,
    PageletDeepDiscoverTriggerReason,
    PageletAgentRunProgress,
} from "./types";

export interface PageletDeepDiscoverControllerRequest {
    path: string;
    triggerReason: PageletDeepDiscoverTriggerReason;
    anchorSnapshot?: PageletAnchorSnapshot;
    force?: boolean;
    signal?: AbortSignal;
    /** Host-owned automatic epoch fence; never a model-facing authority flag. */
    isAutomaticRequestCurrent?: () => boolean;
    /** Session-only scheduler identity, unrelated to evidence or effect authority. */
    requestId?: string;
    /** Scheduler notification at actual runtime entry, after cache/admission. */
    onRuntimeStart?: () => void;
    /** Content-free progress from the runtime and controller validation. */
    onProgress?: (progress: PageletAgentRunProgress) => void;
    /** A verified collection ready for reading while this request is still live. */
    onDelivery?: (result: PageletDeepDiscoverControllerResult, signal?: AbortSignal) => Promise<void> | void;
}

export type PageletDeepDiscoverReadResult =
    | Extract<PageletDeepDiscoverControllerResult, { status: "cache-hit" }>
    | { status: "empty" | "unavailable" | "stale"; reason?: string };

export interface PageletDeepDiscoverControllerRunIdentity {
    readonly schemaVersion: 1;
    /** Controller-owned identity also passed into the canonical Agent runtime. */
    readonly runId: string;
    /** Monotonic within one controller lifecycle. */
    readonly sequence: number;
    readonly anchorPath: string;
    readonly triggerReason: PageletDeepDiscoverTriggerReason;
    readonly force: boolean;
    readonly cacheBefore: PageletAgentCacheMutationSnapshot;
}

export interface PageletDeepDiscoverControllerRunCompletion
    extends PageletDeepDiscoverControllerRunIdentity {
    readonly resultId: string;
    readonly cacheAfter: PageletAgentCacheMutationSnapshot;
}

export interface PageletDeepDiscoverControllerDependencies {
    runtime: PageletAgentRuntime;
    captureSnapshot(path: string, signal?: AbortSignal): Promise<PageletAnchorSnapshot | null>;
    captureSourceMaterial(path: string, signal?: AbortSignal): Promise<PageletAgentSourceMaterial | null>;
    getPolicyIdentity(): PageletAgentPolicyIdentity;
    /** Host-owned content/privacy epoch used to seal grouped latest-source reads. */
    getEvidenceEpoch(this: void): string;
    /** Host lifecycle identity; reset/cancel invalidates already-returning results. */
    controllerEpoch: number;
    isPathAllowed(this: void, path: string): boolean;
    admitRun?(input: {
        path: string;
        triggerReason: PageletDeepDiscoverTriggerReason;
        force: boolean;
        signal?: AbortSignal;
        isAutomaticRequestCurrent?: () => boolean;
    }): Promise<{ ok: true } | { ok: false; reason: "limit" | "unavailable" }>;
    getAnchorRelations?(anchorPath: string): {
        explicitLinks?: readonly string[];
        backlinks?: readonly string[];
    };
    cache?: PageletAgentCache;
    now?: () => number;
    /** Tests may make the otherwise opaque controller-owned identity deterministic. */
    createRunId?: () => string;
    onRunStart?: (
        run: PageletDeepDiscoverControllerRunIdentity,
        request: PageletDeepDiscoverControllerRequest,
    ) => void;
    onResult?: (
        result: PageletDeepDiscoverControllerResult,
        request: PageletDeepDiscoverControllerRequest,
    ) => void;
    onRunComplete?: (
        result: PageletDeepDiscoverControllerResult,
        request: PageletDeepDiscoverControllerRequest,
        run: PageletDeepDiscoverControllerRunCompletion,
    ) => void;
}

export interface PageletDeepDiscoverCommitSealState {
    seal: PageletDeepDiscoverCommitSeal;
    collection: PageletAgentVerifiedInsightCollection;
    controllerEpoch: number;
    evidenceEpoch: string;
    currentPolicyIdentityKey: string;
    controllerPolicyIdentityKey: string | null;
    isPathAllowed(this: void, path: string): boolean;
}

/** Host-side synchronous fence used immediately before candidate publication. */
export function pageletDeepDiscoverCommitSealIsCurrent(
    state: PageletDeepDiscoverCommitSealState,
): boolean {
    const { seal, collection } = state;
    if (
        seal.schemaVersion !== 1
        || seal.controllerEpoch !== state.controllerEpoch
        || seal.evidenceEpoch !== state.evidenceEpoch
        || seal.policyIdentityKey !== state.currentPolicyIdentityKey
        || seal.policyIdentityKey !== state.controllerPolicyIdentityKey
        || !safeAllowed(state.isPathAllowed, collection.anchor.path)
        || collection.insights.length === 0
    ) return false;
    return collection.insights.every((insight) => (
        insight.collectionId === collection.collectionId
        && sameSourceSnapshot(insight.anchor, collection.anchor)
        && sameSourceSnapshot(insight.cacheIdentity.anchor, collection.anchor)
        && pageletAgentPolicyIdentityKey(insight.cacheIdentity) === seal.policyIdentityKey
        && insight.sources.every((source) => safeAllowed(state.isPathAllowed, source.path))
    ));
}

interface ActiveRun {
    path: string;
    force: boolean;
    controller: AbortController;
    validating: boolean;
    stopRequested: boolean;
    promise: Promise<PageletDeepDiscoverControllerResult>;
}

type AcceptedQuality = Extract<PageletAgentQualityGateResult, { accepted: true }>;
type PreparedQuality = AcceptedQuality & {
    insightId: string;
    normalizedClaim: string;
    bodyContentHash: string;
    inputEvidence?: PageletInputEvidence;
    webObservations: PageletAgentWebObservation[];
    preparedAt: number;
};

export class PageletDeepDiscoverController {
    private readonly cache: PageletAgentCache;
    private active?: ActiveRun;
    private disposed = false;
    private nextRunSequence = 0;

    constructor(private readonly dependencies: PageletDeepDiscoverControllerDependencies) {
        this.cache = dependencies.cache ?? new PageletAgentCache();
    }

    run(
        request: PageletDeepDiscoverControllerRequest,
    ): Promise<PageletDeepDiscoverControllerResult> {
        if (this.disposed) {
            return Promise.resolve({ status: "error", reason: "controller-disposed" });
        }
        if (this.active && this.active.path === request.path && !request.force) {
            return this.active.promise;
        }

        this.active?.controller.abort();
        const controller = new AbortController();
        const combined = combineAbortSignals(controller.signal, request.signal);
        const normalizedRequest = { ...request, force: request.force === true };
        const sequence = this.nextRunSequence >= Number.MAX_SAFE_INTEGER
            ? 1
            : this.nextRunSequence + 1;
        this.nextRunSequence = sequence;
        const runId = this.dependencies.createRunId?.() ?? createControllerRunId(sequence);
        const runIdentity: PageletDeepDiscoverControllerRunIdentity = Object.freeze({
            schemaVersion: 1,
            runId,
            sequence,
            anchorPath: normalizedRequest.path,
            triggerReason: normalizedRequest.triggerReason,
            force: normalizedRequest.force,
            cacheBefore: this.cache.getMutationSnapshot(),
        });
        safelyNotify(() => this.dependencies.onRunStart?.(runIdentity, normalizedRequest));
        const promise = this.execute(normalizedRequest, combined.signal, runId, controller)
            .catch((error): PageletDeepDiscoverControllerResult => {
                if (isAbortError(error, combined.signal)) {
                    return { status: "quiet", reason: "aborted" };
                }
                return {
                    status: "error",
                    reason: isFunctionCallingUnsupportedError(error)
                        ? "function-calling-unsupported"
                        : "deep-discover-failed",
                };
            })
            .then((result) => {
                if (!automaticRequestIsCurrent(normalizedRequest)) {
                    const metrics = result.status === "verified"
                        ? result.insight.metrics
                        : "metrics" in result ? result.metrics : undefined;
                    result = {
                        status: "quiet",
                        reason: "aborted",
                        ...(metrics ? { metrics } : {}),
                        ...("runtimeCompletion" in result ? { runtimeCompletion: result.runtimeCompletion } : {}),
                    };
                }
                if (normalizedRequest.requestId) {
                    // Keep the original object: smoke acknowledgement owns its
                    // identity, while reading needs the originating request.
                    Object.assign(result, { requestId: normalizedRequest.requestId });
                }
                const completion: PageletDeepDiscoverControllerRunCompletion = Object.freeze({
                    ...runIdentity,
                    resultId: `${runId}:result`,
                    cacheAfter: this.cache.getMutationSnapshot(),
                });
                safelyNotify(() => this.dependencies.onRunComplete?.(
                    result,
                    normalizedRequest,
                    completion,
                ));
                safelyNotify(() => this.dependencies.onResult?.(result, normalizedRequest));
                return result;
            })
            .finally(() => {
                combined.dispose();
                if (this.active?.controller === controller) this.active = undefined;
            });
        this.active = {
            path: request.path,
            force: request.force === true,
            controller,
            validating: false,
            stopRequested: false,
            promise,
        };
        return promise;
    }

    cancel(): void {
        this.active?.controller.abort();
        this.active = undefined;
    }

    /** A user stop may drain a submitted stage or final. Revocation always uses cancel(). */
    stopAfterValidation(): boolean {
        if (!this.active?.validating) return false;
        this.active.stopRequested = true;
        return true;
    }

    clearCache(): void {
        this.cache.clear();
    }

    /** Read and revalidate existing results without entering or cancelling a run. */
    async readCachedCollection(path: string, signal?: AbortSignal): Promise<PageletDeepDiscoverReadResult> {
        try {
            if (this.disposed || signal?.aborted) return { status: "unavailable", reason: "inactive" };
            if (!safeAllowed(this.dependencies.isPathAllowed, path)) {
                return { status: "unavailable", reason: "data-boundary" };
            }
            const readSignal = signal ?? new AbortController().signal;
            const anchor = await this.dependencies.captureSnapshot(path, readSignal);
            if (this.disposed || readSignal.aborted) return { status: "unavailable", reason: "inactive" };
            if (!anchor) return { status: "stale", reason: "anchor-snapshot-unavailable" };
            const policy = this.dependencies.getPolicyIdentity();
            const cached = await this.readCacheAtStableCommit(anchor, policy, readSignal);
            if (this.disposed || readSignal.aborted) return { status: "unavailable", reason: "inactive" };
            if (cached.status === "miss") return { status: "empty", reason: "cache-miss" };
            if (cached.status === "stale") return { status: "stale", reason: cached.reason };
            const sealed = this.sealStableCommit(
                policy, cached.evidenceEpoch, collectionSourcePaths(cached.prepared.collection), readSignal,
            );
            if (sealed.status === "stale") return { status: "stale", reason: sealed.reason };
            if (this.disposed || readSignal.aborted) return { status: "unavailable", reason: "inactive" };
            const collection = this.cache.commitPreparedCollection(cached.prepared);
            return collection ? {
                status: "cache-hit", insight: collection.insights[0], insights: collection.insights,
                collection, commitSeal: sealed.commitSeal,
            } : { status: "empty", reason: "cache-miss" };
        } catch {
            return { status: "unavailable", reason: signal?.aborted ? "aborted" : "cache-unavailable" };
        }
    }

    /**
     * Revalidate a delivered insight without invoking the model or refreshing
     * the cache. Pagelet actions and Chat handoff fail closed when any source,
     * policy, pipeline, or web-backed reuse boundary changed.
     */
    async validateInsight(
        identity: PageletAgentValidationIdentity,
        signal?: AbortSignal,
    ): Promise<boolean> {
        try {
            if (this.disposed || signal?.aborted) return false;
            const expected = identity.cacheIdentity;
            if (
                expected.pipelineVersion !== PAGELET_DEEP_DISCOVER_PIPELINE_VERSION
                || hashPageletAgentCacheIdentity(expected) !== identity.cacheIdentityHash
                || createPageletInsightId({
                    anchor: expected.anchor,
                    normalizedBody: identity.normalizedBody,
                    normalizedClaim: identity.normalizedClaim,
                    sources: expected.sources,
                }) !== identity.insightId
            ) return false;
            if (
                identity.webObservations.length > 0
                && (this.dependencies.now ?? Date.now)() - identity.preparedAt
                    >= PAGELET_DEEP_DISCOVER_WEB_CACHE_TTL_MS
            ) return false;

            const snapshots = new Map<string, PageletAgentSourceSnapshot>();
            for (const source of expected.sources) snapshots.set(source.path, source);
            snapshots.set(expected.anchor.path, expected.anchor);
            for (let attempt = 0; attempt < 2; attempt += 1) {
                throwIfAborted(signal);
                const epochBefore = this.readEvidenceEpoch();
                if (!epochBefore.ok) continue;
                const policyBefore = this.dependencies.getPolicyIdentity();
                throwIfAborted(signal);
                if (this.disposed || !samePolicyIdentity(expected, policyBefore)) return false;

                let current = true;
                for (const snapshot of snapshots.values()) {
                    throwIfAborted(signal);
                    if (!safeAllowed(this.dependencies.isPathAllowed, snapshot.path)) {
                        current = false;
                        break;
                    }
                    const material = await this.dependencies.captureSourceMaterial(snapshot.path, signal);
                    throwIfAborted(signal);
                    if (
                        !material
                        || !safeAllowed(this.dependencies.isPathAllowed, snapshot.path)
                        || !sameSourceSnapshot(snapshot, material)
                    ) {
                        current = false;
                        break;
                    }
                }

                const policyAfter = this.dependencies.getPolicyIdentity();
                throwIfAborted(signal);
                if (this.disposed) return false;
                const epochAfter = this.readEvidenceEpoch();
                if (
                    !epochAfter.ok
                    || epochAfter.value !== epochBefore.value
                ) continue;
                return current && samePolicyIdentity(expected, policyAfter);
            }
            return false;
        } catch {
            return false;
        }
    }

    dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        this.cancel();
        this.cache.clear();
    }

    private async execute(
        request: PageletDeepDiscoverControllerRequest & { force: boolean },
        signal: AbortSignal,
        runId: string,
        controller: AbortController,
    ): Promise<PageletDeepDiscoverControllerResult> {
        throwIfRequestAborted(request, signal);
        if (!safeAllowed(this.dependencies.isPathAllowed, request.path)) {
            return { status: "denied", reason: "data-boundary" };
        }
        const anchor = request.anchorSnapshot?.path === request.path
            ? request.anchorSnapshot
            : await this.dependencies.captureSnapshot(request.path, signal);
        if (!anchor) return { status: "stale", reason: "anchor-snapshot-unavailable" };
        throwIfRequestAborted(request, signal);
        const policyIdentity = this.dependencies.getPolicyIdentity();
        if (!request.force) {
            const cached = await this.readCacheAtStableCommit(
                anchor,
                policyIdentity,
                signal,
            );
            throwIfRequestAborted(request, signal);
            if (cached.status === "stale") {
                return { status: "stale", reason: cached.reason };
            }
            if (cached.status === "hit") {
                const sealed = this.sealStableCommit(
                    policyIdentity,
                    cached.evidenceEpoch,
                    collectionSourcePaths(cached.prepared.collection),
                    signal,
                );
                if (sealed.status === "stale") {
                    return { status: "stale", reason: sealed.reason };
                }
                throwIfRequestAborted(request, signal);
                const collection = this.cache.commitPreparedCollection(cached.prepared);
                if (collection) {
                    return {
                        status: "cache-hit",
                        insight: collection.insights[0],
                        insights: collection.insights,
                        collection,
                        commitSeal: sealed.commitSeal,
                    };
                }
            }
        }

        throwIfRequestAborted(request, signal);
        const admission = await this.dependencies.admitRun?.({
            path: anchor.path,
            triggerReason: request.triggerReason,
            force: request.force,
            signal,
            isAutomaticRequestCurrent: request.isAutomaticRequestCurrent,
        }) ?? { ok: true as const };
        if (!admission.ok) return { status: "limit", reason: admission.reason };
        throwIfRequestAborted(request, signal);

        safelyNotify(() => request.onRuntimeStart?.());
        let latestProgress: PageletAgentRunProgress | undefined;
        let runtimeProgressClosed = false;
        const onProgress = request.onProgress
            ? (progress: PageletAgentRunProgress) => {
                if (runtimeProgressClosed || signal.aborted || !automaticRequestIsCurrent(request)) return;
                latestProgress = progress;
                safelyNotify(() => request.onProgress?.(progress));
            }
            : undefined;
        const staged = new Map<string, PreparedQuality>();
        const onStage = async (draft: PageletAgentStagedInsight): Promise<void> => {
            const deliverySignal = draft.toolSignal ?? signal;
            if (runtimeProgressClosed || signal.aborted || deliverySignal.aborted || !automaticRequestIsCurrent(request)) return;
            try {
                const prepared = await this.prepareQuality(anchor, draft.quality, draft.webObservations, draft.inputEvidence);
                if (runtimeProgressClosed || deliverySignal.aborted || staged.has(prepared.insightId)) return;
                throwIfRequestAborted(request, signal);
                const qualities = [...staged.values(), prepared];
                const commit = await this.filterCurrentQualitiesAtStableCommit(anchor, qualities, policyIdentity, deliverySignal);
                if (runtimeProgressClosed || deliverySignal.aborted || commit.status === "stale" || !commit.qualities.includes(prepared)) return;
                const result = this.buildVerifiedResult({
                    request, anchor, policyIdentity, signal, commit, metrics: draft.metrics,
                });
                if (result.status !== "verified") return;
                staged.set(prepared.insightId, prepared);
                await request.onDelivery?.(result, deliverySignal);
            } catch (error) {
                // A view or storage failure cannot invalidate the completed draft.
                if (isAbortError(error, signal)) throw error;
            }
        };
        const run = await this.dependencies.runtime.run({
            anchor,
            triggerReason: request.triggerReason,
            runId,
            signal,
            ...(onProgress ? { onProgress } : {}),
            ...(request.onDelivery ? {
                onStage,
                beginStageValidation: () => {
                    // stage_pagelet_insight runs sequentially. Drain before the next tool or turn.
                    const active = this.active;
                    if (active?.controller !== controller) return () => undefined;
                    active.validating = true;
                    return () => {
                        active.validating = false;
                        if (active.stopRequested) controller.abort();
                    };
                },
            } : {}),
        }).finally(() => { runtimeProgressClosed = true; });
        const active = this.active?.controller === controller ? this.active : undefined;
        try {
            throwIfRequestAborted(request, signal);
            if (run.loopResult.status === "aborted") {
                return {
                    status: "quiet",
                    reason: "aborted",
                    metrics: run.metrics,
                    runtimeCompletion: run.runtimeCompletion,
                };
            }
            if (!safeAllowed(this.dependencies.isPathAllowed, anchor.path)) {
                return {
                    status: "stale",
                    reason: "data-boundary-changed",
                    metrics: run.metrics,
                    runtimeCompletion: run.runtimeCompletion,
                };
            }
            if (!samePolicyIdentity(policyIdentity, this.dependencies.getPolicyIdentity())) {
                return {
                    status: "stale",
                    reason: "policy-identity-changed",
                    metrics: run.metrics,
                    runtimeCompletion: run.runtimeCompletion,
                };
            }
            const completed = run.loopResult.status === "completed";
            const candidateDrafts = run.insightDrafts ?? (
                run.finalText && !isPageletNoInsightTerminal(run.finalText)
                    ? [{ body: run.finalText, origin: "terminal" as const, declaredSourceIds: [] }]
                    : []
            );
            const drafts = candidateDrafts.filter((draft) => (
                (completed || draft.origin === "staged")
                && !isPageletNoInsightTerminal(draft.body)
            ));
            if (drafts.length === 0 && staged.size === 0) {
                if (run.loopResult.status === "error") {
                    return {
                        status: "error",
                        reason: "deep-discover-failed",
                        metrics: run.metrics,
                        runtimeCompletion: run.runtimeCompletion,
                    };
                }
                return {
                    status: "quiet",
                    reason: completed && isPageletNoInsightTerminal(run.finalText)
                        ? "no-insight"
                        : completed ? "empty" : "runtime-incomplete",
                    metrics: run.metrics,
                    runtimeCompletion: run.runtimeCompletion,
                };
            }

            if (active && request.onDelivery) active.validating = true;
            if (onProgress && automaticRequestIsCurrent(request)) {
                safelyNotify(() => request.onProgress?.({
                    stage: "verifying-sources",
                    completedSteps: latestProgress?.completedSteps ?? 0,
                }));
            }
            const acceptedQualities = new Map(staged);
            const deliveredBodies = new Set([...staged.values()].map(quality => quality.body));
            let firstRejectReason: PageletAgentQualityRejectReason | undefined;
            for (const draft of drafts) {
                if (deliveredBodies.has(draft.body)) continue;
                try {
                    const resolvedSources = resolvePageletInsightSourcePaths(
                        draft.body,
                        run.sourceSnapshots.map((snapshot) => snapshot.path),
                    );
                    const draftSourceSnapshots = run.sourceSnapshots.filter((snapshot) => (
                        resolvedSources.paths.includes(snapshot.path)
                    ));
                    const sourceMaterials = resolvedSources.hasUngroundedPath
                        ? new Map<string, PageletAgentSourceMaterial>()
                        : await this.captureRunSourceMaterials(
                            draftSourceSnapshots,
                            signal,
                        );
                    if (!sourceMaterials) {
                        firstRejectReason ??= "stale-source";
                        continue;
                    }
                    const quality = await evaluatePageletAgentQuality({
                        run: resolvedSources.hasUngroundedPath
                            ? run
                            : { ...run, sourceSnapshots: draftSourceSnapshots },
                        body: draft.body,
                        sourceMaterials,
                        readCurrentSourceSnapshot: async (path, readSignal) => {
                            const material = await this.dependencies.captureSourceMaterial(path, readSignal);
                            return material ? sourceSnapshotIdentity(material) : null;
                        },
                        isPathAllowed: this.dependencies.isPathAllowed,
                        signal,
                    });
                    if (!quality.accepted) {
                        firstRejectReason ??= quality.reason;
                        continue;
                    }
                    const prepared = await this.prepareQuality(anchor, quality, run.webObservations, draft.inputEvidence);
                    throwIfRequestAborted(request, signal);
                    if (!acceptedQualities.has(prepared.insightId)) {
                        acceptedQualities.set(prepared.insightId, prepared);
                    }
                } catch (error) {
                    if (isAbortError(error, signal)) throw error;
                    firstRejectReason ??= "stale-source";
                }
            }
            if (acceptedQualities.size === 0) {
                return {
                    status: "quiet",
                    reason: firstRejectReason ?? "duplicate",
                    metrics: run.metrics,
                    runtimeCompletion: run.runtimeCompletion,
                };
            }
            const commit = await this.filterCurrentQualitiesAtStableCommit(
                anchor,
                [...acceptedQualities.values()],
                policyIdentity,
                signal,
            );
            throwIfRequestAborted(request, signal);
            if (commit.status === "stale") {
                return {
                    status: "stale",
                    reason: commit.reason,
                    metrics: run.metrics,
                    runtimeCompletion: run.runtimeCompletion,
                };
            }
            const result = this.buildVerifiedResult({
                request, anchor, policyIdentity, signal, commit, firstRejectReason,
                metrics: run.metrics, runtimeCompletion: run.runtimeCompletion,
            });
            if (active?.stopRequested) {
                if (result.status === "verified" && result.insights.some(insight => !staged.has(insight.insightId))) {
                    await request.onDelivery?.(result, signal);
                }
                return { status: "quiet", reason: "aborted", metrics: run.metrics, runtimeCompletion: run.runtimeCompletion };
            }
            if (completed && result.status === "verified") this.cache.putCollection(result.collection);
            return result;
        } catch (error) {
            if (isAbortError(error, signal)) {
                return {
                    status: "quiet",
                    reason: "aborted",
                    metrics: run.metrics,
                    runtimeCompletion: run.runtimeCompletion,
                };
            }
            return {
                status: "error",
                reason: isFunctionCallingUnsupportedError(error)
                    ? "function-calling-unsupported"
                    : "deep-discover-failed",
                metrics: run.metrics,
                runtimeCompletion: run.runtimeCompletion,
            };
        } finally {
            if (active) active.validating = false;
        }
    }

    private async prepareQuality(
        anchor: PageletAnchorSnapshot,
        quality: AcceptedQuality,
        observations: readonly PageletAgentWebObservation[],
        inputEvidence?: PageletInputEvidence,
    ): Promise<PreparedQuality> {
        const normalizedClaim = normalizePageletInsightClaim(quality.body);
        const insightId = createPageletInsightId({
            anchor: anchorSnapshotIdentity(anchor),
            normalizedBody: quality.normalizedBody,
            normalizedClaim,
            sources: quality.sources,
        });
        // Later exploration cannot add sources or a Web lifetime to this finding.
        const webSourceUrls = new Set(inputEvidence?.sourceRecords
            .filter(source => source.sourceBoundary === "web" && !source.redacted && !source.statusOnly
                && inputEvidence.lineage.dependencies.some(dependency => dependency.kind === "web"
                    && dependency.providerId === source.providerId && dependency.resultKey === source.dedupKey))
            .map(source => source.url));
        return {
            ...quality,
            insightId,
            normalizedClaim,
            bodyContentHash: await hashPageletContent(quality.body),
            preparedAt: (this.dependencies.now ?? Date.now)(),
            ...(inputEvidence ? { inputEvidence: clonePageletInputEvidence(inputEvidence) } : {}),
            webObservations: observations.filter(observation => webSourceUrls.has(observation.url)),
        };
    }

    /** No asynchronous gap between this seal and the caller's publication or cache write. */
    private buildVerifiedResult(options: {
        request: PageletDeepDiscoverControllerRequest;
        anchor: PageletAnchorSnapshot;
        signal: AbortSignal;
        policyIdentity: PageletAgentPolicyIdentity;
        commit: { qualities: PreparedQuality[]; evidenceEpoch: string };
        metrics: PageletAgentRunMetrics;
        runtimeCompletion?: PageletAgentRuntimeCompletion;
        firstRejectReason?: PageletAgentQualityRejectReason;
    }): PageletDeepDiscoverControllerResult {
        const { request, anchor, signal, policyIdentity, commit, metrics, runtimeCompletion } = options;
        throwIfRequestAborted(request, signal);
        const commitQualities = commit.qualities;
        const sealed = this.sealStableCommit(
            policyIdentity,
            commit.evidenceEpoch,
            [
                anchor.path,
                ...commitQualities.flatMap((quality) => (
                    quality.sources.map((source) => source.path)
                )),
            ],
            signal,
        );
        if (sealed.status === "stale") {
            return sealed.reason === "data-boundary-changed"
                ? {
                    status: "quiet",
                    reason: "stale-source",
                    metrics,
                    runtimeCompletion,
                }
                : {
                    status: "stale",
                    reason: sealed.reason,
                    metrics,
                    runtimeCompletion,
                };
        }
        if (commitQualities.length === 0) {
            return {
                status: "quiet",
                reason: options.firstRejectReason ?? "stale-source",
                metrics,
                runtimeCompletion,
            };
        }

        const anchorIdentity = anchorSnapshotIdentity(anchor);
        const collectionId = createPageletInsightCollectionId(
            commitQualities.map((quality) => quality.insightId),
        );
        const insights: PageletAgentVerifiedInsight[] = commitQualities.map((quality) => {
            const cacheIdentity = createPageletAgentCacheIdentity({
                anchor,
                sources: quality.sources,
                policyIdentity,
            });
            return {
                insightId: quality.insightId,
                collectionId,
                bodyContentHash: quality.bodyContentHash,
                ...(quality.inputEvidence
                    ? { inputEvidence: clonePageletInputEvidence(quality.inputEvidence) } : {}),
                body: quality.body,
                normalizedBody: quality.normalizedBody,
                normalizedClaim: quality.normalizedClaim,
                bodyHash: hashPageletInsightBody(quality.normalizedBody),
                claimHash: hashPageletInsightClaim(quality.normalizedClaim),
                anchor: anchorIdentity,
                sources: quality.sources,
                sourceRefs: quality.sourceRefs,
                cacheIdentity,
                cacheIdentityHash: hashPageletAgentCacheIdentity(cacheIdentity),
                triggerReason: request.triggerReason,
                preparedAt: quality.preparedAt,
                metrics,
                webObservations: quality.webObservations,
            };
        });
        const collection: PageletAgentVerifiedInsightCollection = {
            collectionId,
            anchor: anchorIdentity,
            insights,
            preparedAt: insights[0].preparedAt,
        };
        throwIfRequestAborted(request, signal);
        return {
            status: "verified",
            insight: insights[0],
            insights,
            collection,
            commitSeal: sealed.commitSeal,
            ...(request.requestId ? { requestId: request.requestId } : {}),
            ...(runtimeCompletion ? { runtimeCompletion } : {}),
        };
    }

    private async readCacheAtStableCommit(
        anchor: PageletAnchorSnapshot,
        policyIdentity: PageletAgentPolicyIdentity,
        signal: AbortSignal,
    ): Promise<
        | {
            status: "hit";
            prepared: PageletAgentPreparedCacheRead;
            evidenceEpoch: string;
        }
        | { status: "miss" }
        | { status: "stale"; reason: "evidence-epoch-changed" | "policy-identity-changed" }
    > {
        for (let attempt = 0; attempt < 2; attempt += 1) {
            throwIfAborted(signal);
            const epochBefore = this.readEvidenceEpoch();
            if (!epochBefore.ok) continue;
            const prepared = await this.cache.prepareValidCollection({
                anchor,
                policyIdentity,
                isPathAllowed: this.dependencies.isPathAllowed,
                readSourceSnapshot: async (path, readSignal) => {
                    const material = await this.dependencies.captureSourceMaterial(path, readSignal);
                    return material ? sourceSnapshotIdentity(material) : null;
                },
                now: (this.dependencies.now ?? Date.now)(),
                signal,
                getEvidenceEpoch: this.dependencies.getEvidenceEpoch,
            });
            throwIfAborted(signal);
            const policyAfterRead = this.dependencies.getPolicyIdentity();
            throwIfAborted(signal);
            const epochAfter = this.readEvidenceEpoch();
            if (!epochAfter.ok || epochAfter.value !== epochBefore.value) continue;
            if (!samePolicyIdentity(policyIdentity, policyAfterRead)) {
                if (prepared) this.cache.deletePreparedCollection(prepared);
                return { status: "stale", reason: "policy-identity-changed" };
            }
            if (!prepared) return { status: "miss" };
            return {
                status: "hit",
                prepared,
                evidenceEpoch: epochAfter.value,
            };
        }
        return { status: "stale", reason: "evidence-epoch-changed" };
    }

    private async captureRunSourceMaterials(
        snapshots: readonly PageletAgentSourceSnapshot[],
        signal: AbortSignal,
    ): Promise<Map<string, PageletAgentSourceMaterial> | null> {
        const materials = new Map<string, PageletAgentSourceMaterial>();
        for (const snapshot of snapshots) {
            throwIfAborted(signal);
            const material = await this.dependencies.captureSourceMaterial(snapshot.path, signal);
            if (!material || !sameSourceSnapshot(snapshot, material)) return null;
            materials.set(snapshot.path, material);
        }
        return materials;
    }

    /**
     * The quality gate is intentionally not the commit point: a source may
     * change or leave the provider boundary while another draft is being
     * checked. Re-read every source for every accepted insight immediately
     * before it enters cache/delivery state so one stale sibling cannot poison
     * an otherwise-current insight.
     */
    private async isQualityCurrentAtCommit(
        anchor: PageletAnchorSnapshot,
        sources: readonly PageletAgentSourceSnapshot[],
        signal: AbortSignal,
        snapshots: Map<string, PageletAgentSourceSnapshot | null>,
    ): Promise<boolean> {
        const anchorIdentity = anchorSnapshotIdentity(anchor);
        const citedAnchor = sources.find((source) => source.path === anchor.path);
        if (!citedAnchor || !sameSourceSnapshot(citedAnchor, anchorIdentity)) return false;
        const expectedByPath = new Map<string, PageletAgentSourceSnapshot>();
        for (const source of sources) expectedByPath.set(source.path, source);
        expectedByPath.set(anchor.path, anchorIdentity);

        for (const expected of expectedByPath.values()) {
            throwIfAborted(signal);
            if (!safeAllowed(this.dependencies.isPathAllowed, expected.path)) return false;
            let current = snapshots.get(expected.path);
            if (current === undefined) {
                const material = await this.dependencies.captureSourceMaterial(expected.path, signal);
                current = material ? sourceSnapshotIdentity(material) : null;
                snapshots.set(expected.path, current);
            }
            throwIfAborted(signal);
            if (
                !current
                || !safeAllowed(this.dependencies.isPathAllowed, expected.path)
                || !sameSourceSnapshot(expected, current)
            ) return false;
        }
        return true;
    }

    private async filterCurrentQualitiesAtStableCommit<T extends {
        sources: readonly PageletAgentSourceSnapshot[];
    }>(
        anchor: PageletAnchorSnapshot,
        qualities: readonly T[],
        expectedPolicyIdentity: PageletAgentPolicyIdentity,
        signal: AbortSignal,
    ): Promise<
        | {
            status: "current";
            qualities: T[];
            evidenceEpoch: string;
        }
        | { status: "stale"; reason: "evidence-epoch-changed" | "policy-identity-changed" }
    > {
        for (let attempt = 0; attempt < 2; attempt += 1) {
            throwIfAborted(signal);
            const epochBefore = this.readEvidenceEpoch();
            if (!epochBefore.ok) continue;
            const current: T[] = [];
            const snapshots = new Map<string, PageletAgentSourceSnapshot | null>();
            for (const quality of qualities) {
                try {
                    if (await this.isQualityCurrentAtCommit(anchor, quality.sources, signal, snapshots)) {
                        current.push(quality);
                    }
                } catch (error) {
                    if (isAbortError(error, signal)) throw error;
                }
            }
            const policyAfterReads = this.dependencies.getPolicyIdentity();
            throwIfAborted(signal);
            const epochAfter = this.readEvidenceEpoch();
            if (!epochAfter.ok || epochAfter.value !== epochBefore.value) continue;
            if (!samePolicyIdentity(expectedPolicyIdentity, policyAfterReads)) {
                return { status: "stale", reason: "policy-identity-changed" };
            }
            return {
                status: "current",
                qualities: current,
                evidenceEpoch: epochAfter.value,
            };
        }
        return { status: "stale", reason: "evidence-epoch-changed" };
    }

    private sealStableCommit(
        expectedPolicyIdentity: PageletAgentPolicyIdentity,
        expectedEvidenceEpoch: string,
        sourcePaths: readonly string[],
        signal: AbortSignal,
    ):
        | { status: "current"; commitSeal: PageletDeepDiscoverCommitSeal }
        | {
            status: "stale";
            reason: "evidence-epoch-changed" | "policy-identity-changed" | "data-boundary-changed";
        } {
        throwIfAborted(signal);
        const policyAtCommit = this.dependencies.getPolicyIdentity();
        throwIfAborted(signal);
        if (!samePolicyIdentity(expectedPolicyIdentity, policyAtCommit)) {
            return { status: "stale", reason: "policy-identity-changed" };
        }
        const epochAtCommit = this.readEvidenceEpoch();
        throwIfAborted(signal);
        if (!epochAtCommit.ok || epochAtCommit.value !== expectedEvidenceEpoch) {
            return { status: "stale", reason: "evidence-epoch-changed" };
        }
        if (sourcePaths.some((path) => !safeAllowed(this.dependencies.isPathAllowed, path))) {
            return { status: "stale", reason: "data-boundary-changed" };
        }
        throwIfAborted(signal);
        return {
            status: "current",
            commitSeal: createCommitSeal(
                this.dependencies.controllerEpoch,
                epochAtCommit.value,
                policyAtCommit,
            ),
        };
    }

    private readEvidenceEpoch():
    | { ok: true; value: string }
    | { ok: false } {
        try {
            const value = this.dependencies.getEvidenceEpoch();
            return value ? { ok: true, value } : { ok: false };
        } catch {
            return { ok: false };
        }
    }
}

/** Only an explicit provider rejection proves that the configured model cannot accept tools. */
export function isFunctionCallingUnsupportedError(error: unknown): boolean {
    if (!error || typeof error !== "object") return false;
    const candidate = error as { status?: unknown; message?: unknown; error?: unknown };
    if (candidate.status !== 400 && candidate.status !== 422) return false;
    const detail = [candidate.message, candidate.error]
        .filter((value): value is string => typeof value === "string")
        .join(" ")
        .toLowerCase();
    return /(?:function[ _-]?calling|tool[ _-]?calls?|tools)/.test(detail)
        && /(?:not supported|unsupported|does not support|doesn't support)/.test(detail);
}

function samePolicyIdentity(
    left: PageletAgentPolicyIdentity,
    right: PageletAgentPolicyIdentity,
): boolean {
    return left.dataBoundaryIdentity === right.dataBoundaryIdentity
        && left.providerPolicyIdentity === right.providerPolicyIdentity
        && left.modelIdentity === right.modelIdentity
        && normalizeLocale(left.locale) === normalizeLocale(right.locale);
}

function createCommitSeal(
    controllerEpoch: number,
    evidenceEpoch: string,
    policyIdentity: PageletAgentPolicyIdentity,
): PageletDeepDiscoverCommitSeal {
    return Object.freeze({
        schemaVersion: 1,
        controllerEpoch,
        evidenceEpoch,
        policyIdentityKey: pageletAgentPolicyIdentityKey(policyIdentity),
    });
}

function collectionSourcePaths(
    collection: PageletAgentVerifiedInsightCollection,
): string[] {
    return [
        collection.anchor.path,
        ...collection.insights.flatMap((insight) => (
            insight.sources.map((source) => source.path)
        )),
    ];
}

function normalizeLocale(locale: string): string {
    return locale.normalize("NFKC").trim().toLowerCase();
}

function safeAllowed(predicate: (path: string) => boolean, path: string): boolean {
    try {
        return predicate(path) === true;
    } catch {
        return false;
    }
}

function combineAbortSignals(
    primary: AbortSignal,
    secondary: AbortSignal | undefined,
): { signal: AbortSignal; dispose(): void } {
    if (!secondary) return { signal: primary, dispose: () => undefined };
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (primary.aborted || secondary.aborted) {
        controller.abort();
    } else {
        primary.addEventListener("abort", abort, { once: true });
        secondary.addEventListener("abort", abort, { once: true });
    }
    return {
        signal: controller.signal,
        dispose: () => {
            primary.removeEventListener("abort", abort);
            secondary.removeEventListener("abort", abort);
        },
    };
}

function throwIfAborted(signal: AbortSignal | undefined): void {
    if (!signal?.aborted) return;
    const error = new Error("Aborted");
    error.name = "AbortError";
    throw error;
}

function automaticRequestIsCurrent(request: PageletDeepDiscoverControllerRequest): boolean {
    if (request.triggerReason === "explicit" || !request.isAutomaticRequestCurrent) return true;
    try {
        return request.isAutomaticRequestCurrent() === true;
    } catch {
        return false;
    }
}

function throwIfRequestAborted(
    request: PageletDeepDiscoverControllerRequest,
    signal: AbortSignal,
): void {
    throwIfAborted(signal);
    if (automaticRequestIsCurrent(request)) return;
    const error = new Error("Automatic request is no longer current");
    error.name = "AbortError";
    throw error;
}

let controllerRunNonce = 0;

function createControllerRunId(sequence: number): string {
    controllerRunNonce = controllerRunNonce >= Number.MAX_SAFE_INTEGER
        ? 1
        : controllerRunNonce + 1;
    return [
        "pagelet-run",
        Date.now().toString(36),
        controllerRunNonce.toString(36),
        sequence.toString(36),
    ].join(":");
}

function safelyNotify(callback: () => void): void {
    try {
        callback();
    } catch {
        // Evidence observers are read-only and must never affect product behavior.
    }
}
