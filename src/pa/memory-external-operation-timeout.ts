import {
    getPlatformRuntimeTimerScope,
} from "../platform-dom";

export const MEMORY_EXTERNAL_OPERATION_TIMEOUT_MS = 10_000;

export class MemoryExternalOperationTimeoutError extends Error {
    constructor(readonly operation: string, readonly timeoutMs: number) {
        super(`Memory external operation ${operation} timed out after ${timeoutMs}ms.`);
        this.name = "MemoryExternalOperationTimeoutError";
    }
}

/**
 * Bounds an external store operation without cancelling its underlying work.
 * Callers retain their existing idempotency/CAS guards for a late completion,
 * while the authoritative Memory state remains pending and retryable.
 */
export function withMemoryExternalOperationTimeout<T>(
    operation: string,
    task: () => Promise<T>,
    timeoutMs = MEMORY_EXTERNAL_OPERATION_TIMEOUT_MS,
): Promise<T> {
    const boundedTimeoutMs = Math.max(1, timeoutMs);
    const timerSource = getPlatformRuntimeTimerScope();
    let timer: ReturnType<typeof timerSource.setTimeout>;
    const timedOut = new Promise<never>((_, reject) => {
        timer = timerSource.setTimeout(() => {
            reject(new MemoryExternalOperationTimeoutError(operation, boundedTimeoutMs));
        }, boundedTimeoutMs);
    });
    return Promise.race([Promise.resolve().then(task), timedOut])
        .finally(() => timerSource.clearTimeout(timer));
}
