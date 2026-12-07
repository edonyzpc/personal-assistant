import { getPlatformRuntimeTimerScope } from "../platform-dom";

export type InterruptibleMacrotaskOutcome = "yielded" | "aborted" | "deadline";

export interface InterruptibleMacrotaskOptions {
    signal?: AbortSignal;
    absoluteDeadlineMs?: number;
    now: () => number;
    yieldMacrotask?: () => Promise<void>;
}

/**
 * Runs a fixed parallel group under one derived signal. A rejected branch
 * aborts and drains its siblings before the original rejection escapes.
 */
export async function runInterruptibleParallelGroup<T extends readonly unknown[]>(
    parentSignal: AbortSignal | undefined,
    createTasks: (signal: AbortSignal) => { [K in keyof T]: Promise<T[K]> },
): Promise<T> {
    const controller = new AbortController();
    const abortFromParent = () => controller.abort();
    if (parentSignal?.aborted) controller.abort();
    else parentSignal?.addEventListener("abort", abortFromParent, { once: true });

    let firstError: unknown;
    let hasFirstError = false;
    try {
        const tasks = createTasks(controller.signal);
        const guarded = tasks.map((task) => Promise.resolve(task).catch((error) => {
            if (!hasFirstError) {
                hasFirstError = true;
                firstError = error;
            }
            controller.abort();
            throw error;
        }));
        const settled = await Promise.allSettled(guarded);
        const rejected = settled.find((result): result is PromiseRejectedResult => result.status === "rejected");
        if (rejected) throw hasFirstError ? firstError : rejected.reason;
        return settled.map((result) => (result as PromiseFulfilledResult<unknown>).value) as unknown as T;
    } finally {
        parentSignal?.removeEventListener("abort", abortFromParent);
        controller.abort();
    }
}

/**
 * Yields through a real macrotask without allowing a throttled scheduler to
 * hide work after the parent invocation or absolute deadline has ended.
 */
export async function waitForInterruptibleMacrotask(
    options: InterruptibleMacrotaskOptions,
): Promise<InterruptibleMacrotaskOutcome> {
    const yieldMacrotask = options.yieldMacrotask ?? defaultMacrotask;
    if (options.signal?.aborted) return "aborted";
    if (options.absoluteDeadlineMs !== undefined && options.now() >= options.absoluteDeadlineMs) {
        return "deadline";
    }

    let deadlineTimer: unknown;
    const timerScope = getPlatformRuntimeTimerScope();
    let removeAbortListener = (): void => undefined;
    const cleanup = () => {
        if (deadlineTimer !== undefined) timerScope.clearTimeout(deadlineTimer);
        removeAbortListener();
    };
    const interruption = new Promise<InterruptibleMacrotaskOutcome>(resolve => {
        const onAbort = () => resolve("aborted");
        removeAbortListener = () => options.signal?.removeEventListener("abort", onAbort);
        options.signal?.addEventListener("abort", onAbort, { once: true });
        // Close the check-to-listen race if the signal aborted synchronously.
        if (options.signal?.aborted) {
            resolve("aborted");
            return;
        }
        const scheduleDeadline = () => {
            if (options.absoluteDeadlineMs === undefined) return;
            const remainingMs = options.absoluteDeadlineMs - options.now();
            if (remainingMs <= 0) {
                resolve("deadline");
                return;
            }
            if (!Number.isFinite(remainingMs)) return;
            // Clamp only exceptionally distant deadlines; recheck the injected
            // clock before settling so clock adjustments retain absolute-time
            // semantics.
            deadlineTimer = timerScope.setTimeout(() => {
                deadlineTimer = undefined;
                if (
                    options.absoluteDeadlineMs !== undefined
                    && options.now() >= options.absoluteDeadlineMs
                ) resolve("deadline");
                else scheduleDeadline();
            }, Math.min(remainingMs, 0x7fffffff));
        };
        scheduleDeadline();
    });
    try {
        return await Promise.race([
            yieldMacrotask().then(() => "yielded" as const),
            interruption,
        ]);
    } finally {
        cleanup();
    }
}

function defaultMacrotask(): Promise<void> {
    type SchedulerGlobal = typeof self & {
        scheduler?: {
            postTask?: (
                callback: () => void,
                options?: { priority?: "user-blocking" | "user-visible" | "background" },
            ) => Promise<void>;
        };
    };
    if (typeof self !== "undefined") {
        const schedulerGlobal: SchedulerGlobal = self;
        const taskScheduler = schedulerGlobal.scheduler;
        if (typeof taskScheduler?.postTask === "function") {
            return taskScheduler.postTask(() => undefined, { priority: "user-visible" });
        }
    }
    if (typeof MessageChannel !== "undefined") {
        return new Promise((resolve) => {
            const channel = new MessageChannel();
            channel.port1.onmessage = () => {
                channel.port1.close();
                channel.port2.close();
                resolve();
            };
            channel.port2.postMessage(undefined);
        });
    }
    const timerScope = getPlatformRuntimeTimerScope();
    return new Promise((resolve) => { timerScope.setTimeout(resolve, 0); });
}
