import { describe, expect, it } from '@jest/globals';

import type { AgentEvent } from '../src/ai-services/chat-types';
import { PageletDiscoveryTimingTracker } from '../src/pagelet/agent/pagelet-discovery-timing';

const ALLOWED_TOOL_NAMES: ReadonlySet<string> = new Set([
    'read_note',
    'stage_pagelet_insight',
]);
const STAGE_TOOL_NAME = 'stage_pagelet_insight';

function event(partial: Partial<AgentEvent> & Pick<AgentEvent, 'type'>): AgentEvent {
    return {
        version: 2,
        runId: 'run-1',
        turnId: 'turn-1',
        scope: 'turn',
        seq: 0,
        timestamp: 0,
        ...partial,
    } as AgentEvent;
}

function tracker(options: { now?: () => number; responseDelivery?: 'incremental' | 'buffered' } = {}) {
    return new PageletDiscoveryTimingTracker({
        runId: 'run-1',
        now: options.now ?? (() => 0),
        allowedToolNames: ALLOWED_TOOL_NAMES,
        stageToolName: STAGE_TOOL_NAME,
        responseDelivery: options.responseDelivery ?? 'incremental',
    });
}

describe('PageletDiscoveryTimingTracker', () => {
    it('records loop events, fixed allowed tool names and stage submissions without content', () => {
        let clock = 1_000;
        const timing = tracker({ now: () => clock, responseDelivery: 'buffered' });

        timing.onEvent(event({ type: 'turn_start', metadata: { turnIndex: 0 } }));
        clock = 1_010;
        timing.onEvent(event({ type: 'tool_execution_start', toolCallId: 'stage-1', toolName: STAGE_TOOL_NAME }));
        clock = 1_020;
        timing.onEvent(event({
            type: 'tool_execution_end',
            toolCallId: 'stage-1',
            toolName: STAGE_TOOL_NAME,
            outcome: 'success',
            metadata: { timing: { elapsedMs: 10 } },
        }));
        clock = 1_025;
        timing.onEvent(event({
            type: 'tool_execution_end',
            toolCallId: 'read-1',
            toolName: 'read_note',
            outcome: 'reused_result',
        }));
        timing.onEvent(event({
            type: 'tool_execution_end',
            toolCallId: 'unknown-1',
            toolName: 'not_an_allowed_tool',
            outcome: 'success',
            metadata: { timing: { elapsedMs: 7 } },
        }));
        clock = 1_050;
        timing.onEvent(event({
            type: 'turn_end',
            status: 'completed',
            metadata: { timing: { turnIndex: 0, elapsedMs: 50, modelElapsedMs: 30, toolCallCount: 2 } },
        }));
        clock = 1_060;
        timing.onEvent(event({
            type: 'agent_end',
            status: 'completed',
            metadata: { endTiming: { physicalAttemptCount: 3, reusedToolResultCount: 1 } },
        }));
        timing.finish('completed');

        const snapshot = timing.snapshot();
        expect(snapshot).toMatchObject({
            responseDelivery: 'buffered',
            runtimeElapsedMs: 60,
            runtimeEnded: true,
            loopStatus: 'completed',
            turnCount: 1,
            physicalAttemptCount: 3,
            reusedToolResultCount: 1,
            stage: { submissionCount: 1, firstSubmissionAtMs: 10 },
        });
        expect(snapshot.turns).toEqual([expect.objectContaining({
            turnIndex: 0,
            toolCallCount: 2,
            elapsedMs: 50,
            modelElapsedMs: 30,
        })]);
        expect(Object.keys(snapshot.tools).sort()).toEqual(['read_note', 'stage_pagelet_insight']);
        expect(snapshot.tools.read_note).toMatchObject({ reused: 1 });
        expect(snapshot.tools.stage_pagelet_insight).toMatchObject({ executions: 1, executionElapsedMs: 10 });
    });

    it('counts an execution only when the loop reports valid timing', () => {
        const timing = tracker();
        timing.onEvent(event({
            type: 'tool_execution_end',
            toolCallId: 'exec-0',
            toolName: 'read_note',
            outcome: 'success',
            metadata: { preflightOnly: true, timing: { elapsedMs: 0 } },
        }));
        timing.onEvent(event({
            type: 'tool_execution_end',
            toolCallId: 'no-timing',
            toolName: 'read_note',
            outcome: 'success',
        }));
        timing.onEvent(event({
            type: 'tool_execution_end',
            toolCallId: 'reused-1',
            toolName: 'read_note',
            outcome: 'reused_result',
        }));

        expect(timing.snapshot().tools.read_note).toEqual({
            executions: 1,
            executionElapsedMs: 0,
            reused: 1,
            failures: 0,
            cancellations: 0,
        });
        expect(timing.snapshot().physicalAttemptCount).toBe(1);
    });

    it('keeps failure and cancellation counts and seals the run', () => {
        const timing = tracker();
        timing.onEvent(event({
            type: 'tool_execution_end',
            toolCallId: 'read-1',
            toolName: 'read_note',
            outcome: 'aborted',
            metadata: { timing: { elapsedMs: 4 } },
        }));
        timing.onEvent(event({ type: 'turn_end', status: 'aborted' }));
        timing.finish('aborted');

        expect(timing.snapshot()).toMatchObject({
            runtimeEnded: true,
            loopStatus: 'aborted',
            physicalAttemptCount: 1,
            reusedToolResultCount: 0,
            tools: { read_note: { cancellations: 1, executions: 1 } },
        });
    });

    it('marks only the first accepted delivery for the exact run', () => {
        let clock = 100;
        const timing = tracker({ now: () => clock });
        expect(timing.markAcceptedDelivery('another-run', 2)).toBe(false);

        clock = 150;
        expect(timing.markAcceptedDelivery('run-1', 2)).toBe(true);
        clock = 200;
        expect(timing.markAcceptedDelivery('run-1', 5)).toBe(false);

        expect(timing.snapshot().delivery).toEqual({
            firstAcceptedAtMs: 50,
            firstAcceptedInsightCount: 2,
        });
    });

    it('does not treat agent_end as the runtime end and seals only once', () => {
        let clock = 0;
        const timing = tracker({ now: () => clock });
        timing.onEvent(event({ type: 'agent_end', status: 'completed' }));

        expect(timing.snapshot()).toMatchObject({
            runtimeEnded: false,
            runtimeElapsedMs: 0,
            loopStatus: 'completed',
        });

        clock = 40;
        timing.finish('completed');
        expect(timing.snapshot()).toMatchObject({
            runtimeEnded: true,
            runtimeElapsedMs: 40,
        });

        clock = 90;
        timing.finish('completed');
        expect(timing.snapshot().runtimeElapsedMs).toBe(40);

        clock = 120;
        expect(timing.markAcceptedDelivery('run-1', 3)).toBe(true);
        expect(timing.snapshot().delivery).toEqual({
            firstAcceptedAtMs: 120,
            firstAcceptedInsightCount: 3,
        });
    });

    it('accounts validation phases and observation revalidations independently', async () => {
        let clock = 0;
        const timing = tracker({ now: () => clock });

        timing.onEvent(event({ type: 'turn_start', metadata: { turnIndex: 0 } }));
        await timing.measureValidationPhase('promptProjection', async () => {
            timing.noteObservationRevalidation();
            clock += 5;
        });
        await timing.measureValidationPhase('bindingProjection', async () => {
            timing.noteObservationRevalidation();
            timing.noteObservationRevalidation();
            clock += 7;
        });
        timing.onEvent(event({
            type: 'turn_end',
            status: 'completed',
            metadata: { timing: { turnIndex: 0, elapsedMs: 12, modelElapsedMs: 0, toolCallCount: 0 } },
        }));

        const snapshot = timing.snapshot();
        expect(snapshot.validation).toEqual({
            promptProjection: { count: 1, elapsedMs: 5, observationRevalidateCount: 1 },
            bindingProjection: { count: 1, elapsedMs: 7, observationRevalidateCount: 2 },
            observationRevalidateCount: 3,
        });
        expect(snapshot.turns[0]).toMatchObject({
            promptProjectionMs: 5,
            bindingProjectionMs: 7,
            observationRevalidateCount: 3,
        });
    });

    it('does not let events for an older tracker pollute a newer run', () => {
        const oldTiming = tracker();
        const newTiming = tracker();
        oldTiming.onEvent(event({ type: 'tool_execution_start', toolCallId: 'stage-old', toolName: STAGE_TOOL_NAME }));
        oldTiming.markAcceptedDelivery('run-1', 1);

        expect(oldTiming.snapshot().stage.submissionCount).toBe(1);
        expect(newTiming.snapshot().stage.submissionCount).toBe(0);
        expect(newTiming.snapshot().delivery.firstAcceptedAtMs).toBeNull();
    });
});
