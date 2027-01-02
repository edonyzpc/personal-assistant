import type { AgentEvent, ToolExecutionOutcome } from "../../ai-services/chat-types";
import type {
    PageletDiscoveryTimingSnapshot,
    PageletDiscoveryTurnTiming,
    PageletDiscoveryValidationPhase,
} from "./types";

interface MutableToolTiming {
    executions: number;
    reused: number;
    executionElapsedMs: number;
    failures: number;
    cancellations: number;
}

interface MutableValidationTiming {
    count: number;
    elapsedMs: number;
    observationRevalidateCount: number;
}

interface ActiveTurnCounters {
    readonly turnIndex: number;
    readonly startedAtMs: number;
    toolCallCount: number;
    readonly promptProjectionMs: number;
    readonly bindingProjectionMs: number;
    readonly observationRevalidateCount: number;
}

const FAILURE_OUTCOMES: ReadonlySet<ToolExecutionOutcome> = new Set([
    "recoverable_error",
    "schema_invalid",
    "policy_rejected",
    "budget_exceeded",
]);

const CANCELLATION_OUTCOMES: ReadonlySet<ToolExecutionOutcome> = new Set([
    "aborted",
    "abort_timeout",
]);

function metadataOf(event: AgentEvent): Record<string, unknown> | undefined {
    const metadata = (event as { metadata?: unknown }).metadata;
    return metadata && typeof metadata === "object"
        ? metadata as Record<string, unknown>
        : undefined;
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
    return value && typeof value === "object" ? value as Record<string, unknown> : undefined;
}

function nonNegativeNumber(value: unknown): number | undefined {
    return typeof value === "number" && Number.isFinite(value) && value >= 0
        ? value
        : undefined;
}

function nonNegativeInteger(value: unknown, fallback = 0): number {
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
        ? value
        : fallback;
}

/**
 * Observational timing for one real Pagelet discovery run. It only receives
 * loop lifecycle events and fixed allowed tool names; no note text, paths,
 * URLs, arguments or error details enter this structure.
 */
export class PageletDiscoveryTimingTracker {
    private readonly runId: string;
    private readonly now: () => number;
    private readonly allowedToolNames: ReadonlySet<string>;
    private readonly stageToolName: string;
    private readonly responseDelivery: PageletDiscoveryTimingSnapshot["responseDelivery"];
    private readonly startedAt: number;
    private readonly toolTimings = new Map<string, MutableToolTiming>();
    private readonly turns: PageletDiscoveryTurnTiming[] = [];
    private readonly validation: Record<PageletDiscoveryValidationPhase, MutableValidationTiming> = {
        promptProjection: { count: 0, elapsedMs: 0, observationRevalidateCount: 0 },
        bindingProjection: { count: 0, elapsedMs: 0, observationRevalidateCount: 0 },
    };
    private activeValidationPhase: PageletDiscoveryValidationPhase | undefined;
    private activeTurn: ActiveTurnCounters | undefined;
    private stageSubmissionCount = 0;
    private firstStageSubmissionAtMs: number | undefined;
    private firstAcceptedDeliveryAtMs: number | undefined;
    private firstAcceptedInsightCount: number | undefined;
    private physicalAttemptCount = 0;
    private reusedToolResultCount = 0;
    private unattributedRevalidateCount = 0;
    private runtimeEndedAtMs: number | undefined;
    private loopStatus: string | null = null;

    constructor(options: {
        runId: string;
        now: () => number;
        allowedToolNames: ReadonlySet<string>;
        stageToolName: string;
        responseDelivery: PageletDiscoveryTimingSnapshot["responseDelivery"];
    }) {
        this.runId = options.runId;
        this.now = options.now;
        this.allowedToolNames = options.allowedToolNames;
        this.stageToolName = options.stageToolName;
        this.responseDelivery = options.responseDelivery;
        this.startedAt = this.now();
    }

    onEvent(event: AgentEvent): void {
        try {
            switch (event.type) {
                case "turn_start":
                    this.beginTurn(event);
                    break;
                case "turn_end":
                    this.endTurn(event);
                    break;
                case "tool_execution_start":
                    this.recordToolStart(event);
                    break;
                case "tool_execution_end":
                    this.recordToolEnd(event);
                    break;
                case "agent_end":
                    this.recordAgentEnd(event);
                    break;
                default:
                    break;
            }
        } catch {
            // Timing is observational and must never affect discovery.
        }
    }

    getRunId(): string {
        return this.runId;
    }

    /** Seals the runtime duration; later calls keep the first seal. */
    finish(loopStatus?: string): void {
        if (loopStatus) this.loopStatus = loopStatus;
        this.runtimeEndedAtMs ??= this.elapsedNow();
    }

    async measureValidationPhase<T>(
        phase: PageletDiscoveryValidationPhase,
        operation: () => Promise<T>,
    ): Promise<T> {
        const startedAt = this.now();
        const previous = this.activeValidationPhase;
        this.activeValidationPhase = phase;
        try {
            return await operation();
        } finally {
            this.activeValidationPhase = previous;
            this.validation[phase].elapsedMs += Math.max(0, this.now() - startedAt);
            this.validation[phase].count += 1;
        }
    }

    /** Counts one host observation revalidation inside the active phase. */
    noteObservationRevalidation(): void {
        const phase = this.activeValidationPhase;
        if (phase) this.validation[phase].observationRevalidateCount += 1;
        else this.unattributedRevalidateCount += 1;
    }

    /** Marks only the first locally accepted delivery of this exact run. */
    markAcceptedDelivery(runId: string, insightCount: number): boolean {
        if (runId !== this.runId || this.firstAcceptedDeliveryAtMs !== undefined) return false;
        this.firstAcceptedDeliveryAtMs = this.elapsedNow();
        this.firstAcceptedInsightCount = nonNegativeInteger(insightCount);
        return true;
    }

    snapshot(): PageletDiscoveryTimingSnapshot {
        const runtimeEndedAtMs = this.runtimeEndedAtMs;
        return {
            responseDelivery: this.responseDelivery,
            runtimeElapsedMs: runtimeEndedAtMs ?? this.elapsedNow(),
            runtimeEnded: runtimeEndedAtMs !== undefined,
            loopStatus: this.loopStatus,
            turnCount: this.turns.length,
            turns: this.turns.map(turn => ({ ...turn })),
            physicalAttemptCount: this.physicalAttemptCount,
            reusedToolResultCount: this.reusedToolResultCount,
            tools: Object.fromEntries(
                [...this.toolTimings.entries()]
                    .sort(([left], [right]) => left.localeCompare(right))
                    .map(([toolName, timing]) => [toolName, { ...timing }]),
            ),
            stage: {
                submissionCount: this.stageSubmissionCount,
                firstSubmissionAtMs: this.firstStageSubmissionAtMs ?? null,
            },
            delivery: {
                firstAcceptedAtMs: this.firstAcceptedDeliveryAtMs ?? null,
                firstAcceptedInsightCount: this.firstAcceptedInsightCount ?? null,
            },
            validation: {
                promptProjection: { ...this.validation.promptProjection },
                bindingProjection: { ...this.validation.bindingProjection },
                observationRevalidateCount: this.totalRevalidations() + this.unattributedRevalidateCount,
            },
        };
    }

    private elapsedNow(): number {
        return Math.max(0, this.now() - this.startedAt);
    }

    private totalRevalidations(): number {
        return this.validation.promptProjection.observationRevalidateCount
            + this.validation.bindingProjection.observationRevalidateCount;
    }

    private beginTurn(event: AgentEvent): void {
        if (event.type !== "turn_start") return;
        const metadata = metadataOf(event);
        const turnIndex = nonNegativeInteger(metadata?.turnIndex, this.turns.length);
        this.activeTurn = {
            turnIndex,
            startedAtMs: this.elapsedNow(),
            toolCallCount: 0,
            promptProjectionMs: this.validation.promptProjection.elapsedMs,
            bindingProjectionMs: this.validation.bindingProjection.elapsedMs,
            observationRevalidateCount: this.totalRevalidations(),
        };
    }

    private endTurn(event: AgentEvent): void {
        if (event.type !== "turn_end") return;
        const metadata = metadataOf(event);
        const timing = recordOf(metadata?.timing);
        const active = this.activeTurn;
        const turnIndex = nonNegativeInteger(timing?.turnIndex, active?.turnIndex ?? this.turns.length);
        const endedAtMs = this.elapsedNow();
        const elapsedMs = nonNegativeNumber(timing?.elapsedMs);
        const startedAtMs = active?.startedAtMs
            ?? Math.max(0, endedAtMs - (elapsedMs ?? 0));
        this.turns.push({
            turnIndex,
            startedAtMs,
            endedAtMs,
            elapsedMs: elapsedMs ?? Math.max(0, endedAtMs - startedAtMs),
            modelElapsedMs: nonNegativeNumber(timing?.modelElapsedMs) ?? 0,
            toolCallCount: Math.max(
                nonNegativeInteger(timing?.toolCallCount),
                active?.toolCallCount ?? 0,
            ),
            promptProjectionMs: Math.max(
                0,
                this.validation.promptProjection.elapsedMs - (active?.promptProjectionMs ?? 0),
            ),
            bindingProjectionMs: Math.max(
                0,
                this.validation.bindingProjection.elapsedMs - (active?.bindingProjectionMs ?? 0),
            ),
            observationRevalidateCount: Math.max(
                0,
                this.totalRevalidations() - (active?.observationRevalidateCount ?? 0),
            ),
        });
        this.activeTurn = undefined;
    }

    private recordToolStart(event: AgentEvent): void {
        if (event.type !== "tool_execution_start") return;
        if (this.activeTurn) this.activeTurn.toolCallCount += 1;
        if (event.toolName !== this.stageToolName) return;
        this.stageSubmissionCount += 1;
        this.firstStageSubmissionAtMs ??= this.elapsedNow();
    }

    private recordToolEnd(event: AgentEvent): void {
        if (event.type !== "tool_execution_end") return;
        if (!this.allowedToolNames.has(event.toolName)) return;
        const metadata = metadataOf(event);
        const timing = recordOf(metadata?.timing);
        const executionElapsedMs = nonNegativeNumber(timing?.elapsedMs);
        const stat = this.toolTiming(event.toolName);
        if (event.outcome === "reused_result") {
            stat.reused += 1;
            this.reusedToolResultCount += 1;
        } else if (executionElapsedMs !== undefined) {
            // Only loop timing proves the executor ran; preflightOnly alone does not.
            stat.executions += 1;
            stat.executionElapsedMs += executionElapsedMs;
            this.physicalAttemptCount += 1;
        }
        if (FAILURE_OUTCOMES.has(event.outcome)) stat.failures += 1;
        if (CANCELLATION_OUTCOMES.has(event.outcome)) stat.cancellations += 1;
    }

    private recordAgentEnd(event: AgentEvent): void {
        if (event.type !== "agent_end") return;
        const metadata = metadataOf(event);
        const endTiming = recordOf(metadata?.endTiming);
        const physicalAttemptCount = nonNegativeInteger(endTiming?.physicalAttemptCount, -1);
        const reusedToolResultCount = nonNegativeInteger(endTiming?.reusedToolResultCount, -1);
        if (physicalAttemptCount >= 0) this.physicalAttemptCount = physicalAttemptCount;
        if (reusedToolResultCount >= 0) this.reusedToolResultCount = reusedToolResultCount;
        this.loopStatus = typeof event.status === "string" ? event.status : null;
        // agent_end precedes final delivery work; only finish() seals the runtime.
        this.activeTurn = undefined;
    }

    private toolTiming(toolName: string): MutableToolTiming {
        let timing = this.toolTimings.get(toolName);
        if (!timing) {
            timing = {
                executions: 0,
                reused: 0,
                executionElapsedMs: 0,
                failures: 0,
                cancellations: 0,
            };
            this.toolTimings.set(toolName, timing);
        }
        return timing;
    }
}
