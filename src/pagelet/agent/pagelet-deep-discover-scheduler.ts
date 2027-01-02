import type {
    PageletDeepDiscoverController,
    PageletDeepDiscoverControllerRequest,
    PageletDeepDiscoverReadResult,
} from "./pagelet-deep-discover-controller";
import type {
    PageletAgentValidationIdentity,
    PageletDeepDiscoverControllerResult,
    PageletAgentRuntimeCompletion,
    PageletAgentRunProgress,
} from "./types";
import { getPlatformRuntimeTimerScope } from "../../platform-dom";
import { sameSourceSnapshot } from "./anchor-snapshot";

export interface PageletDeepDiscoverActivity {
    readonly phase: "idle" | "queued" | "preparing" | "running";
    readonly requestId: string | null;
    /** Which lane owns the activity; automatic work may be preempted explicitly. */
    readonly kind?: "automatic" | "explicit";
    /** Latest real runtime/controller progress, only while the run is live. */
    readonly progress?: PageletAgentRunProgress;
    /** The latest valid delivery could not be retained on this device. */
    readonly retentionFailed?: boolean;
    readonly terminal?: {
        readonly status: PageletDeepDiscoverControllerResult["status"];
        readonly reason?: string;
        readonly runtimeCompletion?: PageletAgentRuntimeCompletion;
    };
}

interface ScheduledRequest {
    request: PageletDeepDiscoverControllerRequest;
    automaticEpoch: number;
    timer?: ReturnType<typeof setTimeout>;
    ready: boolean;
    waiters: Array<{
        resolve(result: PageletDeepDiscoverControllerResult): void;
    }>;
}

interface ExplicitRequest {
    request: PageletDeepDiscoverControllerRequest;
    settled: boolean;
    started: boolean;
    abortListener?: () => void;
    resolve(result: PageletDeepDiscoverControllerResult): void;
}

interface ActiveScheduledRun {
    kind: "automatic" | "explicit";
    request: PageletDeepDiscoverControllerRequest;
    preemptedByExplicit: boolean;
    cancelled: boolean;
    finished: boolean;
    /** Settled once, so late controller results cannot replace a stopped result. */
    settled: boolean;
    stopped: boolean;
    completion: Promise<PageletDeepDiscoverControllerResult>;
    settle(result: PageletDeepDiscoverControllerResult): void;
    phase: "preparing" | "running";
    progress?: PageletAgentRunProgress;
}

export interface PageletDeepDiscoverSchedulerOptions {
    controller: PageletDeepDiscoverController;
    delayMs?: number;
    setTimer?: (callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
    clearTimer?: (timer: ReturnType<typeof setTimeout>) => void;
}

/**
 * Host-agnostic debounce/coalescing seam for leave/open/edit-idle triggers.
 * It stores paths and trigger metadata only; snapshots and provider/tool
 * dependencies stay owned by the controller/runtime.
 */
export class PageletDeepDiscoverScheduler {
    private readonly pending = new Map<string, ScheduledRequest>();
    private readonly delayMs: number;
    private readonly setTimer: NonNullable<PageletDeepDiscoverSchedulerOptions["setTimer"]>;
    private readonly clearTimer: NonNullable<PageletDeepDiscoverSchedulerOptions["clearTimer"]>;
    private readonly readyPaths: string[] = [];
    private readonly explicitQueue: ExplicitRequest[] = [];
    private activeRun?: ActiveScheduledRun;
    private disposed = false;
    private automaticEnabled = true;
    private automaticEpoch = 0;
    private nextRequestSequence = 0;
    private readonly activityListeners = new Set<(path: string) => void>();

    constructor(private readonly options: PageletDeepDiscoverSchedulerOptions) {
        this.delayMs = Math.max(0, options.delayMs ?? 5_000);
        const timerScope = getPlatformRuntimeTimerScope();
        this.setTimer = options.setTimer ?? ((callback, delayMs) => timerScope.setTimeout(callback, delayMs) as ReturnType<typeof setTimeout>);
        this.clearTimer = options.clearTimer ?? ((timer) => timerScope.clearTimeout(timer));
    }

    schedule(
        request: PageletDeepDiscoverControllerRequest,
    ): Promise<PageletDeepDiscoverControllerResult> {
        if (request.triggerReason === "explicit") return this.runNow(request);
        if (this.disposed || !this.automaticEnabled || request.signal?.aborted) {
            return Promise.resolve({ status: "quiet", reason: "aborted" });
        }
        const joined = this.joinRunning(request);
        if (joined) return joined;
        request = this.identifyRequest(request);
        const existing = this.pending.get(request.path);
        if (existing?.timer) this.clearTimer(existing.timer);

        return new Promise((resolve) => {
            const waiters = existing?.waiters ?? [];
            waiters.push({ resolve });
            const pending: ScheduledRequest = {
                request,
                automaticEpoch: this.automaticEpoch,
                waiters,
                ready: existing?.ready ?? false,
            };
            if (!pending.ready) {
                pending.timer = this.setTimer(() => {
                    if (
                        pending.automaticEpoch === this.automaticEpoch
                        && this.pending.get(request.path) === pending
                    ) this.markReady(request.path);
                }, this.delayMs);
            }
            this.pending.set(request.path, pending);
            this.notifyActivity(request.path);
        });
    }

    async runNow(
        request: PageletDeepDiscoverControllerRequest,
    ): Promise<PageletDeepDiscoverControllerResult> {
        // The trusted trigger identifies user intent. Cache bypass alone never
        // promotes background work into the explicit lane.
        if (request.triggerReason !== "explicit") return this.schedule(request);
        if (this.disposed || request.signal?.aborted) {
            return { status: "quiet", reason: "aborted" };
        }
        const joined = this.joinRunning(request);
        if (joined) return joined;
        request = this.identifyRequest(request);
        this.cancelPending(request.path);
        return await new Promise((resolve) => {
            const explicit: ExplicitRequest = {
                request,
                resolve,
                settled: false,
                started: false,
            };
            if (request.signal) {
                explicit.abortListener = () => {
                    if (explicit.settled) return;
                    if (explicit.started) {
                        const active = this.activeRun;
                        if (active?.request === explicit.request) {
                            active.cancelled = true;
                            this.options.controller.cancel();
                            active.settle(abortedResult());
                        } else {
                            this.options.controller.cancel();
                            this.settleExplicit(explicit, abortedResult());
                        }
                    } else {
                        const index = this.explicitQueue.indexOf(explicit);
                        if (index >= 0) this.explicitQueue.splice(index, 1);
                        this.settleExplicit(explicit, abortedResult());
                    }
                    this.notifyActivity(request.path);
                };
                request.signal.addEventListener("abort", explicit.abortListener, { once: true });
            }
            this.explicitQueue.push(explicit);
            this.notifyActivity(request.path);
            if (this.activeRun?.kind === "automatic") {
                this.activeRun.preemptedByExplicit = true;
                this.activeRun.cancelled = true;
                this.options.controller.cancel();
            }
            this.pump();
        });
    }

    /**
     * Continue the live same-version run instead of starting or queuing another
     * runtime pass. The returned result keeps the original request identity and
     * its delivery callbacks stay owned by that run; a joiner never adds a
     * second delivery observer.
     */
    joinRunning(
        request: PageletDeepDiscoverControllerRequest,
    ): Promise<PageletDeepDiscoverControllerResult> | null {
        const active = this.joinableActive(request);
        return active ? active.completion : null;
    }

    async flush(path: string): Promise<PageletDeepDiscoverControllerResult | null> {
        const pending = this.pending.get(path);
        if (!pending) return null;
        return await new Promise((resolve) => {
            pending.waiters.push({ resolve });
            if (pending.timer) this.clearTimer(pending.timer);
            pending.timer = undefined;
            this.markReady(path);
        });
    }

    cancelPending(path: string): void {
        const pending = this.pending.get(path);
        if (!pending) return;
        this.pending.delete(path);
        if (pending.timer) this.clearTimer(pending.timer);
        const result: PageletDeepDiscoverControllerResult = {
            status: "quiet",
            reason: "aborted",
        };
        for (const waiter of pending.waiters) waiter.resolve(result);
        this.notifyActivity(path);
    }

    /**
     * Stop exactly the request identified by path and requestId. Matching
     * active, queued-explicit and pending-automatic waiters resolve promptly;
     * other requests and already-settled identities are left untouched.
     */
    stop(path: string, requestId: string): boolean {
        if (this.disposed || !requestId) return false;
        const stopped: PageletDeepDiscoverControllerResult = {
            status: "quiet",
            reason: "stopped",
            requestId,
        };
        let matched = false;

        const active = this.activeRun;
        if (active && !active.settled
            && active.request.path === path
            && active.request.requestId === requestId) {
            active.stopped = true;
            // Drain an already-submitted stage or final before the runtime
            // aborts; the controller result is converted to stopped below.
            if (this.options.controller.stopAfterValidation?.() !== true) {
                active.cancelled = true;
                this.options.controller.cancel();
                active.settle(stopped);
            }
            matched = true;
        }

        const queuedIndex = this.explicitQueue.findIndex((item) => (
            !item.settled
            && item.request.path === path
            && item.request.requestId === requestId
        ));
        if (queuedIndex >= 0) {
            const [explicit] = this.explicitQueue.splice(queuedIndex, 1);
            this.settleExplicit(explicit, stopped);
            matched = true;
        }

        const pending = this.pending.get(path);
        if (pending && pending.request.requestId === requestId) {
            this.pending.delete(path);
            if (pending.timer) this.clearTimer(pending.timer);
            for (const waiter of pending.waiters) waiter.resolve(stopped);
            matched = true;
        }

        if (matched) this.notifyActivity(path);
        return matched;
    }

    /** Pause only future/background work, preserving explicit work and cache. */
    setAutomaticEnabled(enabled: boolean): void {
        if (this.disposed || this.automaticEnabled === enabled) return;
        this.automaticEnabled = enabled;
        this.automaticEpoch += 1;
        if (enabled) return;
        for (const path of [...this.pending.keys()]) this.cancelPending(path);
        this.readyPaths.length = 0;
        if (this.activeRun?.kind === "automatic") {
            this.activeRun.cancelled = true;
            this.options.controller.cancel();
            this.activeRun.settle(abortedResult());
        }
    }

    /** Provider-free exact-source validation for delivered Pagelet actions. */
    async validateInsight(
        identity: PageletAgentValidationIdentity,
        signal?: AbortSignal,
    ): Promise<boolean> {
        if (this.disposed || signal?.aborted) return false;
        return await this.options.controller.validateInsight(identity, signal);
    }

    readCachedCollection(path: string, signal?: AbortSignal): Promise<PageletDeepDiscoverReadResult> {
        if (this.disposed || signal?.aborted) return Promise.resolve({ status: "unavailable", reason: "inactive" });
        return this.options.controller.readCachedCollection(path, signal);
    }

    getActivity(path: string): PageletDeepDiscoverActivity {
        if (this.disposed) return { phase: "idle", requestId: null };
        const queuedExplicit = [...this.explicitQueue].reverse()
            .find(item => !item.settled && item.request.path === path)?.request;
        if (queuedExplicit) {
            return {
                phase: "queued",
                requestId: queuedExplicit.requestId ?? null,
                kind: "explicit",
            };
        }
        const active = this.activeRun;
        // An active explicit run keeps the path even while newer automatic work
        // is queued behind it; explicit intent outranks automatic reordering.
        const activeExplicit = active?.kind === "explicit"
            && active.request.path === path
            && !active.cancelled
            && !active.finished
            ? active
            : undefined;
        if (activeExplicit) {
            return {
                phase: activeExplicit.phase,
                requestId: activeExplicit.request.requestId ?? null,
                kind: "explicit",
                ...(activeExplicit.phase === "running" && activeExplicit.progress
                    ? { progress: activeExplicit.progress }
                    : {}),
            };
        }
        const queued = this.pending.get(path)?.request;
        if (queued) {
            return {
                phase: "queued",
                requestId: queued.requestId ?? null,
                kind: "automatic",
            };
        }
        return active && active.request.path === path && !active.cancelled && !active.finished
            ? {
                phase: active.phase,
                requestId: active.request.requestId ?? null,
                kind: active.kind,
                ...(active.phase === "running" && active.progress ? { progress: active.progress } : {}),
            }
            : { phase: "idle", requestId: null };
    }

    subscribeActivity(listener: (path: string) => void): () => void {
        this.activityListeners.add(listener);
        return () => { this.activityListeners.delete(listener); };
    }

    dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        for (const path of [...this.pending.keys()]) this.cancelPending(path);
        this.readyPaths.length = 0;
        for (const explicit of this.explicitQueue.splice(0)) {
            this.settleExplicit(explicit, abortedResult());
        }
        if (this.activeRun) this.activeRun.cancelled = true;
        this.activeRun?.settle(abortedResult());
        this.options.controller.dispose();
        this.activityListeners.clear();
    }

    private markReady(path: string): void {
        if (!this.automaticEnabled || this.disposed) return;
        const pending = this.pending.get(path);
        if (!pending) return;
        pending.timer = undefined;
        if (!pending.ready) {
            pending.ready = true;
            this.readyPaths.push(path);
        }
        this.pump();
    }

    private pump(): void {
        if (this.disposed || this.activeRun) return;

        const explicit = this.takeNextExplicit();
        if (explicit) {
            this.startExplicit(explicit);
            return;
        }

        if (!this.automaticEnabled) return;

        while (this.readyPaths.length > 0) {
            const path = this.readyPaths.shift();
            if (!path) continue;
            const pending = this.pending.get(path);
            if (!pending?.ready) continue;
            this.pending.delete(path);
            this.startAutomatic(pending);
            return;
        }
    }

    private takeNextExplicit(): ExplicitRequest | undefined {
        while (this.explicitQueue.length > 0) {
            const explicit = this.explicitQueue.shift();
            if (!explicit || explicit.settled) continue;
            if (explicit.request.signal?.aborted) {
                this.settleExplicit(explicit, abortedResult());
                continue;
            }
            explicit.started = true;
            return explicit;
        }
        return undefined;
    }

    private startExplicit(explicit: ExplicitRequest): void {
        this.startControllerRun(
            "explicit",
            explicit.request,
            (result) => this.settleExplicit(explicit, result),
        );
    }

    private startAutomatic(pending: ScheduledRequest): void {
        let settled = false;
        const isCurrent = () => (
            !this.disposed
            && this.automaticEnabled
            && pending.automaticEpoch === this.automaticEpoch
            && (pending.request.isAutomaticRequestCurrent?.() ?? true)
        );
        const request = { ...pending.request, isAutomaticRequestCurrent: isCurrent };
        const active = this.startControllerRun("automatic", request, (result) => {
            if (settled) return;
            settled = true;
            if (active.stopped) {
                for (const waiter of pending.waiters) waiter.resolve(result);
                return;
            }
            if (
                active.preemptedByExplicit
                && isCurrent()
                && result.status === "quiet"
                && result.reason === "aborted"
                && !this.hasQueuedExplicitForPath(pending.request.path)
            ) {
                this.requeueAutomatic(pending);
                return;
            }
            for (const waiter of pending.waiters) waiter.resolve(isCurrent() ? result : abortedResult());
        });
    }

    private startControllerRun(
        kind: ActiveScheduledRun["kind"],
        request: PageletDeepDiscoverControllerRequest,
        settle: (result: PageletDeepDiscoverControllerResult) => void,
    ): ActiveScheduledRun {
        let resolveCompletion!: (result: PageletDeepDiscoverControllerResult) => void;
        const completion = new Promise<PageletDeepDiscoverControllerResult>((resolve) => {
            resolveCompletion = resolve;
        });
        const active: ActiveScheduledRun = {
            kind,
            request,
            preemptedByExplicit: false,
            cancelled: false,
            finished: false,
            settled: false,
            stopped: false,
            completion,
            settle: (result) => {
                if (active.settled) return;
                active.settled = true;
                const finalResult = active.stopped
                    ? stoppedResult(request.requestId, result)
                    : result;
                settle(finalResult);
                resolveCompletion(request.requestId && finalResult.requestId !== request.requestId
                    ? { ...finalResult, requestId: request.requestId }
                    : finalResult);
            },
            phase: "preparing",
        };
        this.activeRun = active;
        this.notifyActivity(request.path);
        void this.runController({
            ...request,
            onRuntimeStart: () => {
                if (
                    this.activeRun !== active
                    || this.disposed
                    || active.cancelled
                    || active.finished
                    || active.settled
                ) return;
                active.phase = "running";
                this.notifyActivity(request.path);
            },
            onProgress: (progress) => {
                if (!this.isLiveActive(active)) return;
                const previous = active.progress;
                const stageChanged = previous?.stage !== progress.stage;
                const countChanged = previous?.completedSteps !== progress.completedSteps;
                active.progress = progress;
                if (stageChanged || countChanged) this.notifyActivity(request.path);
                try {
                    request.onProgress?.(progress);
                } catch {
                    // A caller observer cannot stop discovery or corrupt activity.
                }
            },
            ...(request.onDelivery ? {
                onDelivery: (delivered: PageletDeepDiscoverControllerResult, signal?: AbortSignal) => {
                    if (!this.isLiveActive(active)) return;
                    return request.onDelivery?.({
                        ...delivered,
                        requestId: active.request.requestId ?? delivered.requestId,
                    }, signal);
                },
            } : {}),
        })
            .then((result) => {
                if (this.activeRun === active) this.activeRun = undefined;
                active.finished = true;
                active.settle(result);
            })
            .finally(() => {
                if (this.activeRun === active) this.activeRun = undefined;
                active.finished = true;
                this.notifyActivity(request.path);
                this.pump();
            });
        return active;
    }

    private async runController(
        request: PageletDeepDiscoverControllerRequest,
    ): Promise<PageletDeepDiscoverControllerResult> {
        try {
            return await this.options.controller.run(request);
        } catch {
            return { status: "error", reason: "deep-discover-failed" };
        }
    }

    private settleExplicit(
        explicit: ExplicitRequest,
        result: PageletDeepDiscoverControllerResult,
    ): void {
        if (explicit.settled) return;
        explicit.settled = true;
        this.removeExplicitAbortListener(explicit);
        explicit.resolve(result);
    }

    private removeExplicitAbortListener(explicit: ExplicitRequest): void {
        if (!explicit.abortListener || !explicit.request.signal) return;
        explicit.request.signal.removeEventListener("abort", explicit.abortListener);
        explicit.abortListener = undefined;
    }

    private requeueAutomatic(interrupted: ScheduledRequest): void {
        const path = interrupted.request.path;
        const newer = this.pending.get(path);
        if (!newer) {
            this.pending.set(path, {
                request: interrupted.request,
                automaticEpoch: interrupted.automaticEpoch,
                waiters: interrupted.waiters,
                ready: true,
            });
            this.readyPaths.push(path);
            return;
        }

        if (newer.timer) this.clearTimer(newer.timer);
        newer.timer = undefined;
        newer.waiters.unshift(...interrupted.waiters);
        if (!newer.ready) {
            newer.ready = true;
            this.readyPaths.push(path);
        }
    }

    private hasQueuedExplicitForPath(path: string): boolean {
        return this.explicitQueue.some((explicit) => (
            !explicit.settled && explicit.request.path === path
        ));
    }

    private joinableActive(
        request: PageletDeepDiscoverControllerRequest,
    ): ActiveScheduledRun | undefined {
        if (this.disposed || request.signal?.aborted) return undefined;
        if (request.triggerReason !== "explicit"
            && request.isAutomaticRequestCurrent?.() === false) return undefined;
        const active = this.activeRun;
        if (!active || active.settled || active.cancelled || active.finished) return undefined;
        if (active.request.signal?.aborted) return undefined;
        if (active.stopped) return undefined;
        // Only a run already admitted to its runtime can be continued; queued
        // or preparing work still yields to the manual request.
        if (active.phase !== "running" || active.request.path !== request.path) return undefined;
        // A missing snapshot is not evidence of the same version.
        if (!request.anchorSnapshot || !active.request.anchorSnapshot) return undefined;
        if (!sameSourceSnapshot(request.anchorSnapshot, active.request.anchorSnapshot)) return undefined;
        // The live run keeps the controller and policy that admitted it; that
        // controller still revalidates policy before any commit.
        if (active.kind === "automatic" && (!this.automaticEnabled
            || active.request.isAutomaticRequestCurrent?.() === false)) return undefined;
        return active;
    }

    private isLiveActive(active: ActiveScheduledRun): boolean {
        return this.activeRun === active
            && !this.disposed
            && !active.cancelled
            && !active.finished
            && !active.settled
            && active.phase === "running";
    }

    private identifyRequest(request: PageletDeepDiscoverControllerRequest): PageletDeepDiscoverControllerRequest {
        return request.requestId ? request : {
            ...request, requestId: `pagelet-scheduled-${++this.nextRequestSequence}`,
        };
    }

    private notifyActivity(path: string): void {
        for (const listener of this.activityListeners) {
            try { listener(path); } catch { /* A view listener cannot stop discovery. */ }
        }
    }
}

function abortedResult(): PageletDeepDiscoverControllerResult {
    return { status: "quiet", reason: "aborted" };
}

function stoppedResult(
    requestId: string | undefined,
    result?: PageletDeepDiscoverControllerResult,
): PageletDeepDiscoverControllerResult {
    return {
        status: "quiet",
        reason: "stopped",
        ...(requestId ? { requestId } : {}),
        ...(result && "metrics" in result && result.metrics ? { metrics: result.metrics } : {}),
        ...(result && "runtimeCompletion" in result && result.runtimeCompletion
            ? { runtimeCompletion: result.runtimeCompletion }
            : {}),
    };
}
