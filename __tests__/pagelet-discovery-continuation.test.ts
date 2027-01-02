import { describe, expect, it, jest } from '@jest/globals';
import type {
    PageletDeepDiscoverController,
    PageletDeepDiscoverControllerRequest,
} from '../src/pagelet/agent/pagelet-deep-discover-controller';
import {
    PageletDeepDiscoverScheduler,
} from '../src/pagelet/agent/pagelet-deep-discover-scheduler';
import type {
    PageletAnchorSnapshot,
    PageletDeepDiscoverControllerResult,
} from '../src/pagelet/agent/types';

type Delivery = NonNullable<PageletDeepDiscoverControllerRequest['onDelivery']>;

interface ControlledRun {
    request: PageletDeepDiscoverControllerRequest;
    finish(result: PageletDeepDiscoverControllerResult): void;
}

function snapshot(overrides: Partial<PageletAnchorSnapshot> = {}): PageletAnchorSnapshot {
    return {
        path: 'notes/anchor.md',
        content: '# Anchor\n验证反馈后再发布',
        mtime: 10,
        size: 22,
        contentHash: 'a'.repeat(64),
        capturedAt: 100,
        ...overrides,
    };
}

function createScheduler(options: { stopAfterValidation?: () => boolean } = {}) {
    const timers: Array<() => void> = [];
    const runs: ControlledRun[] = [];
    const cancel = jest.fn();
    const dispose = jest.fn();
    const stopAfterValidation = jest.fn(options.stopAfterValidation ?? (() => false));
    const run = jest.fn((request: PageletDeepDiscoverControllerRequest) => {
        request.onRuntimeStart?.();
        let finish!: (result: PageletDeepDiscoverControllerResult) => void;
        const promise = new Promise<PageletDeepDiscoverControllerResult>((resolve) => {
            finish = resolve;
        });
        runs.push({ request, finish });
        return promise;
    });
    const scheduler = new PageletDeepDiscoverScheduler({
        controller: {
            run, cancel, dispose, stopAfterValidation,
        } as unknown as PageletDeepDiscoverController,
        delayMs: 5_000,
        setTimer: (callback) => {
            timers.push(callback);
            return timers.length as unknown as ReturnType<typeof setTimeout>;
        },
        clearTimer: jest.fn(),
    });
    return { scheduler, run, cancel, dispose, stopAfterValidation, runs, timers };
}

function startAutomatic(
    scheduler: PageletDeepDiscoverScheduler,
    request: PageletDeepDiscoverControllerRequest,
): Promise<PageletDeepDiscoverControllerResult> {
    const pending = scheduler.schedule(request);
    void scheduler.flush(request.path);
    return pending;
}

async function waitFor(ready: () => boolean, phase: string): Promise<void> {
    for (let step = 0; step < 100 && !ready(); step += 1) {
        await new Promise<void>((resolve) => { setImmediate(resolve); });
    }
    if (!ready()) throw new Error(`B-209 continuation fixture did not reach ${phase}.`);
}

describe('B-209 same-version discovery continuation', () => {
    it('continues a running same-version automatic run once and keeps the original delivery owner', async () => {
        const { scheduler, run, cancel, runs } = createScheduler();
        const originalDelivery = jest.fn<Delivery>();
        const joinerDelivery = jest.fn<Delivery>();
        const automatic = startAutomatic(scheduler, {
            path: snapshot().path,
            triggerReason: 'leave-note',
            anchorSnapshot: snapshot(),
            requestId: 'automatic-1',
            onDelivery: originalDelivery,
        });
        expect(run).toHaveBeenCalledTimes(1);
        expect(scheduler.joinRunning({
            path: snapshot().path,
            triggerReason: 'explicit',
            anchorSnapshot: snapshot(),
        })).toBeInstanceOf(Promise);

        const explicit = scheduler.runNow({
            path: snapshot().path,
            triggerReason: 'explicit',
            force: true,
            anchorSnapshot: snapshot(),
            requestId: 'explicit-join',
            onDelivery: joinerDelivery,
        });

        expect(cancel).not.toHaveBeenCalled();
        expect(run).toHaveBeenCalledTimes(1);
        expect(scheduler.getActivity(snapshot().path).requestId).toBe('automatic-1');
        const delivered = { status: 'quiet', reason: 'no-insight' } as const;
        const validation = new AbortController();
        await runs[0]?.request.onDelivery?.(delivered, validation.signal);
        expect(originalDelivery).toHaveBeenCalledWith({ ...delivered, requestId: 'automatic-1' }, validation.signal);
        expect(joinerDelivery).not.toHaveBeenCalled();

        const result = { status: 'quiet', reason: 'no-insight' } as const;
        runs[0]?.finish(result);
        await expect(automatic).resolves.toEqual(result);
        await expect(explicit).resolves.toMatchObject({ ...result, requestId: 'automatic-1' });
        expect(run).toHaveBeenCalledTimes(1);
        expect(scheduler.joinRunning({
            path: snapshot().path,
            triggerReason: 'explicit',
            anchorSnapshot: snapshot(),
        })).toBeNull();
        scheduler.dispose();
    });

    it('does not join a running automatic run when the explicit snapshot is missing or different', async () => {
        const cases: Array<[string, PageletAnchorSnapshot | undefined]> = [
            ['missing', undefined],
            ['different', snapshot({ contentHash: 'b'.repeat(64) })],
        ];
        for (const [label, joinerSnapshot] of cases) {
            const { scheduler, run, cancel, runs } = createScheduler();
            const automatic = startAutomatic(scheduler, {
                path: snapshot().path,
                triggerReason: 'leave-note',
                anchorSnapshot: snapshot(),
            });
            expect(run).toHaveBeenCalledTimes(1);
            const explicit = scheduler.runNow({
                path: snapshot().path,
                triggerReason: 'explicit',
                force: true,
                ...(joinerSnapshot ? { anchorSnapshot: joinerSnapshot } : {}),
            });
            expect(cancel).toHaveBeenCalledTimes(1);
            runs[0]?.finish({ status: 'quiet', reason: 'aborted' });
            await automatic;
            await waitFor(() => runs.length === 2, `${label} snapshot replacement run`);
            expect(run).toHaveBeenCalledTimes(2);
            runs[1]?.finish({ status: 'quiet', reason: 'no-insight' });
            await explicit;
            scheduler.dispose();
        }
    });

    it('does not join a preparing run that has not entered its runtime', async () => {
        const runs: ControlledRun[] = [];
        const cancel = jest.fn();
        const run = jest.fn((request: PageletDeepDiscoverControllerRequest) => {
            let finish!: (result: PageletDeepDiscoverControllerResult) => void;
            const promise = new Promise<PageletDeepDiscoverControllerResult>((resolve) => {
                finish = resolve;
            });
            runs.push({ request, finish });
            return promise;
        });
        const scheduler = new PageletDeepDiscoverScheduler({
            controller: { run, cancel, dispose: jest.fn() } as unknown as PageletDeepDiscoverController,
            delayMs: 5_000,
            setTimer: () => 1 as unknown as ReturnType<typeof setTimeout>,
            clearTimer: jest.fn(),
        });
        const automatic = startAutomatic(scheduler, {
            path: snapshot().path,
            triggerReason: 'leave-note',
            anchorSnapshot: snapshot(),
        });
        expect(scheduler.getActivity(snapshot().path).phase).toBe('preparing');
        expect(scheduler.joinRunning({
            path: snapshot().path,
            triggerReason: 'explicit',
            anchorSnapshot: snapshot(),
        })).toBeNull();

        const explicit = scheduler.runNow({
            path: snapshot().path,
            triggerReason: 'explicit',
            force: true,
            anchorSnapshot: snapshot(),
        });
        expect(cancel).toHaveBeenCalledTimes(1);
        runs[0]?.finish({ status: 'quiet', reason: 'aborted' });
        await automatic;
        await waitFor(() => runs.length === 2, 'explicit run after preparing preemption');
        expect(run).toHaveBeenCalledTimes(2);
        runs[1]?.finish({ status: 'quiet', reason: 'no-insight' });
        await explicit;
        scheduler.dispose();
    });

    it('does not join when the running request has no snapshot', async () => {
        const { scheduler, run, cancel, runs } = createScheduler();
        const automatic = startAutomatic(scheduler, {
            path: snapshot().path,
            triggerReason: 'leave-note',
        });
        expect(run).toHaveBeenCalledTimes(1);
        expect(scheduler.joinRunning({
            path: snapshot().path,
            triggerReason: 'explicit',
            anchorSnapshot: snapshot(),
        })).toBeNull();

        const explicit = scheduler.runNow({
            path: snapshot().path,
            triggerReason: 'explicit',
            force: true,
            anchorSnapshot: snapshot(),
        });
        expect(cancel).toHaveBeenCalledTimes(1);
        runs[0]?.finish({ status: 'quiet', reason: 'aborted' });
        await automatic;
        await waitFor(() => runs.length === 2, 'explicit run without a joinable snapshot');
        runs[1]?.finish({ status: 'quiet', reason: 'no-insight' });
        await explicit;
        scheduler.dispose();
    });

    it('does not join queued-only work and lets the explicit request start', async () => {
        const { scheduler, run, cancel, runs } = createScheduler();
        const queued = scheduler.schedule({
            path: snapshot().path,
            triggerReason: 'edit-idle',
            anchorSnapshot: snapshot(),
            requestId: 'queued-1',
        });
        expect(run).not.toHaveBeenCalled();
        expect(scheduler.joinRunning({
            path: snapshot().path,
            triggerReason: 'explicit',
            anchorSnapshot: snapshot(),
        })).toBeNull();

        const explicit = scheduler.runNow({
            path: snapshot().path,
            triggerReason: 'explicit',
            force: true,
            anchorSnapshot: snapshot(),
            requestId: 'explicit-1',
        });
        expect(run).toHaveBeenCalledTimes(1);
        expect(run.mock.calls[0]?.[0].requestId).toBe('explicit-1');
        expect(cancel).not.toHaveBeenCalled();
        await expect(queued).resolves.toEqual({ status: 'quiet', reason: 'aborted' });
        runs[0]?.finish({ status: 'quiet', reason: 'no-insight' });
        await explicit;
        scheduler.dispose();
    });

    it('does not restart a running explicit task for a same-version explicit request', async () => {
        const { scheduler, run, cancel, runs } = createScheduler();
        const first = scheduler.runNow({
            path: snapshot().path,
            triggerReason: 'explicit',
            force: true,
            anchorSnapshot: snapshot(),
            requestId: 'explicit-a',
        });
        const second = scheduler.runNow({
            path: snapshot().path,
            triggerReason: 'explicit',
            force: true,
            anchorSnapshot: snapshot(),
            requestId: 'explicit-b',
        });

        expect(cancel).not.toHaveBeenCalled();
        expect(run).toHaveBeenCalledTimes(1);
        runs[0]?.finish({ status: 'quiet', reason: 'no-insight' });
        await expect(first).resolves.toEqual({ status: 'quiet', reason: 'no-insight' });
        await expect(second).resolves.toMatchObject({
            status: 'quiet',
            reason: 'no-insight',
            requestId: 'explicit-a',
        });
        expect(run).toHaveBeenCalledTimes(1);
        scheduler.dispose();
    });

    it('coalesces frequent same-version background events into the running request', async () => {
        const { scheduler, run, cancel, runs } = createScheduler();
        const first = startAutomatic(scheduler, {
            path: snapshot().path,
            triggerReason: 'edit-idle',
            anchorSnapshot: snapshot(),
            requestId: 'auto-1',
        });
        const second = scheduler.schedule({
            path: snapshot().path,
            triggerReason: 'open-changed-note',
            anchorSnapshot: snapshot(),
            requestId: 'auto-2',
        });
        const third = scheduler.schedule({
            path: snapshot().path,
            triggerReason: 'edit-idle',
            anchorSnapshot: snapshot(),
            requestId: 'auto-3',
        });

        expect(cancel).not.toHaveBeenCalled();
        expect(run).toHaveBeenCalledTimes(1);
        expect(scheduler.getActivity(snapshot().path).requestId).toBe('auto-1');
        const result = { status: 'quiet', reason: 'no-insight' } as const;
        runs[0]?.finish(result);
        await expect(first).resolves.toEqual(result);
        await expect(second).resolves.toMatchObject({ ...result, requestId: 'auto-1' });
        await expect(third).resolves.toMatchObject({ ...result, requestId: 'auto-1' });
        expect(run).toHaveBeenCalledTimes(1);
        scheduler.dispose();
    });

    it('does not merge a different-version background event into the running request', async () => {
        const { scheduler, run, runs, timers } = createScheduler();
        const first = startAutomatic(scheduler, {
            path: snapshot().path,
            triggerReason: 'edit-idle',
            anchorSnapshot: snapshot(),
            requestId: 'auto-1',
        });
        const second = scheduler.schedule({
            path: snapshot().path,
            triggerReason: 'edit-idle',
            anchorSnapshot: snapshot({ contentHash: 'b'.repeat(64) }),
            requestId: 'auto-2',
        });
        expect(scheduler.getActivity(snapshot().path)).toMatchObject({
            phase: 'queued',
            requestId: 'auto-2',
        });

        runs[0]?.finish({ status: 'quiet', reason: 'no-insight' });
        await first;
        timers[1]?.();
        await waitFor(() => runs.length === 2, 'different-version run');
        expect(run).toHaveBeenCalledTimes(2);
        runs[1]?.finish({ status: 'quiet', reason: 'no-insight' });
        await second;
        scheduler.dispose();
    });

    it('resolves a joined waiter with the stopped result of the original request', async () => {
        const { scheduler, runs } = createScheduler();
        const automatic = startAutomatic(scheduler, {
            path: snapshot().path,
            triggerReason: 'edit-idle',
            anchorSnapshot: snapshot(),
            requestId: 'auto-1',
        });
        const joined = scheduler.joinRunning({
            path: snapshot().path,
            triggerReason: 'explicit',
            anchorSnapshot: snapshot(),
            requestId: 'explicit-join',
        });
        expect(joined).not.toBeNull();

        expect(scheduler.stop(snapshot().path, 'auto-1')).toBe(true);
        await expect(automatic).resolves.toEqual({
            status: 'quiet',
            reason: 'stopped',
            requestId: 'auto-1',
        });
        await expect(joined).resolves.toEqual({
            status: 'quiet',
            reason: 'stopped',
            requestId: 'auto-1',
        });
        runs[0]?.finish({ status: 'quiet', reason: 'aborted' });
        await waitFor(() => scheduler.getActivity(snapshot().path).phase === 'idle', 'idle after joined stop');
        scheduler.dispose();
    });
});

describe('B-209 discovery stop', () => {
    it('stops a running automatic request exactly and rejects its late result', async () => {
        const { scheduler, run, cancel, runs } = createScheduler();
        const delivery = jest.fn<Delivery>();
        const automatic = startAutomatic(scheduler, {
            path: snapshot().path,
            triggerReason: 'edit-idle',
            anchorSnapshot: snapshot(),
            requestId: 'auto-stop',
            onDelivery: delivery,
        });
        expect(scheduler.stop(snapshot().path, 'other-request')).toBe(false);
        expect(scheduler.stop('notes/other.md', 'auto-stop')).toBe(false);
        expect(cancel).not.toHaveBeenCalled();

        expect(scheduler.stop(snapshot().path, 'auto-stop')).toBe(true);
        expect(cancel).toHaveBeenCalledTimes(1);
        await expect(automatic).resolves.toEqual({
            status: 'quiet',
            reason: 'stopped',
            requestId: 'auto-stop',
        });

        runs[0]?.request.onDelivery?.({ status: 'quiet', reason: 'no-insight' });
        expect(delivery).not.toHaveBeenCalled();
        runs[0]?.finish({ status: 'quiet', reason: 'aborted' });
        await waitFor(() => scheduler.getActivity(snapshot().path).phase === 'idle', 'idle after stop');
        expect(run).toHaveBeenCalledTimes(1);
        expect(scheduler.stop(snapshot().path, 'auto-stop')).toBe(false);
        scheduler.dispose();
    });

    it('stops a running explicit request exactly', async () => {
        const { scheduler, run, cancel, runs } = createScheduler();
        const explicit = scheduler.runNow({
            path: snapshot().path,
            triggerReason: 'explicit',
            force: true,
            requestId: 'explicit-stop',
        });
        expect(run).toHaveBeenCalledTimes(1);
        expect(scheduler.stop(snapshot().path, 'explicit-stop')).toBe(true);
        expect(cancel).toHaveBeenCalledTimes(1);
        await expect(explicit).resolves.toEqual({
            status: 'quiet',
            reason: 'stopped',
            requestId: 'explicit-stop',
        });
        runs[0]?.finish({ status: 'quiet', reason: 'aborted' });
        await waitFor(() => scheduler.getActivity(snapshot().path).phase === 'idle', 'idle after stop');
        expect(run).toHaveBeenCalledTimes(1);
        scheduler.dispose();
    });

    it('drains the current validation before resolving a stopped request', async () => {
        let validating = false;
        const { scheduler, run, cancel, runs, stopAfterValidation } = createScheduler({
            stopAfterValidation: () => validating,
        });
        const delivery = jest.fn<Delivery>();
        const automatic = startAutomatic(scheduler, {
            path: snapshot().path,
            triggerReason: 'edit-idle',
            anchorSnapshot: snapshot(),
            requestId: 'drain-1',
            onDelivery: delivery,
        });
        validating = true;

        expect(scheduler.stop(snapshot().path, 'drain-1')).toBe(true);
        expect(stopAfterValidation).toHaveBeenCalledTimes(1);
        expect(cancel).not.toHaveBeenCalled();

        const delivered = { status: 'quiet', reason: 'no-insight' } as const;
        runs[0]?.request.onDelivery?.(delivered);
        expect(delivery).toHaveBeenCalledWith({ ...delivered, requestId: 'drain-1' }, undefined);

        runs[0]?.finish({
            status: 'quiet',
            reason: 'aborted',
            metrics: { modelTurns: 1, toolCalls: 0, wallTimeMs: 5 },
        });
        await expect(automatic).resolves.toEqual({
            status: 'quiet',
            reason: 'stopped',
            requestId: 'drain-1',
            metrics: { modelTurns: 1, toolCalls: 0, wallTimeMs: 5 },
        });
        expect(run).toHaveBeenCalledTimes(1);
        expect(cancel).not.toHaveBeenCalled();
        scheduler.dispose();
    });

    it('stops only the matching queued explicit request', async () => {
        const { scheduler, run, cancel, runs } = createScheduler();
        const first = scheduler.runNow({
            path: snapshot().path,
            triggerReason: 'explicit',
            force: true,
            requestId: 'explicit-a',
        });
        const queuedB = scheduler.runNow({
            path: snapshot().path,
            triggerReason: 'explicit',
            force: true,
            requestId: 'explicit-b',
        });
        const queuedC = scheduler.runNow({
            path: snapshot().path,
            triggerReason: 'explicit',
            force: true,
            requestId: 'explicit-c',
        });
        expect(run).toHaveBeenCalledTimes(1);

        expect(scheduler.stop(snapshot().path, 'explicit-b')).toBe(true);
        expect(cancel).not.toHaveBeenCalled();
        await expect(queuedB).resolves.toEqual({
            status: 'quiet',
            reason: 'stopped',
            requestId: 'explicit-b',
        });

        runs[0]?.finish({ status: 'quiet', reason: 'no-insight' });
        await first;
        await waitFor(() => runs.length === 2, 'remaining explicit run');
        expect(run).toHaveBeenCalledTimes(2);
        expect(run.mock.calls[1]?.[0].requestId).toBe('explicit-c');
        runs[1]?.finish({ status: 'quiet', reason: 'no-insight' });
        await queuedC;
        scheduler.dispose();
    });

    it('stops only the matching pending automatic request', async () => {
        const { scheduler, run, cancel, runs, timers } = createScheduler();
        const first = scheduler.schedule({
            path: snapshot().path,
            triggerReason: 'edit-idle',
            requestId: 'auto-a',
        });
        const second = scheduler.schedule({
            path: 'notes/other.md',
            triggerReason: 'edit-idle',
            requestId: 'auto-b',
        });
        expect(run).not.toHaveBeenCalled();

        expect(scheduler.stop(snapshot().path, 'auto-other')).toBe(false);
        expect(scheduler.stop(snapshot().path, 'auto-a')).toBe(true);
        expect(cancel).not.toHaveBeenCalled();
        await expect(first).resolves.toEqual({
            status: 'quiet',
            reason: 'stopped',
            requestId: 'auto-a',
        });
        expect(scheduler.getActivity(snapshot().path)).toEqual({ phase: 'idle', requestId: null });

        timers[1]?.();
        await waitFor(() => runs.length === 1, 'other pending request');
        expect(run.mock.calls[0]?.[0].requestId).toBe('auto-b');
        runs[0]?.finish({ status: 'quiet', reason: 'no-insight' });
        await expect(second).resolves.toEqual({ status: 'quiet', reason: 'no-insight' });
        scheduler.dispose();
    });
});
