/* Copyright 2023 edonyzpc */

/**
 * Pagelet -- shared detail layout and payload types.
 *
 * These types describe the scenario-adaptive layouts used for review,
 * current note, discovery, and summary content.
 */

import type { PageletReviewDiagnostics } from "../pa-review-model";
import type { PageletSuggestion } from "../pa-review-schemas";
import type {
    ConfirmedMemoryRecord,
    ContextPagerState,
    GraphDiscoveryRunResult,
    MaintenanceReviewRunResult,
    PatternDetectionResult,
    ReviewQueueItem,
    SavedInsight,
} from "../../pa";
import type { MemoryControlCenterEffect } from "../../pa/memory-control-center";

/** Which scenario opened the detail view -- determines layout */
export type PageletLayoutType = "review" | "current" | "discover" | "summary";

export type PageletFindingDiagnostics = Pick<
    PageletReviewDiagnostics,
    "truncated" | "partial" | "droppedSuggestionsCount" | "costEntry"
>;

/** A detail finding item */
export interface PageletFinding {
    title: string;
    description: string;
    sourceFile?: string;
    sourceTitle?: string;
    insightText?: string;
    timestamp?: string;
    actionStatus?: PageletActionStatus;
    actions?: PageletAction[];
    suggestion?: PageletSuggestion;
    diagnostics?: PageletFindingDiagnostics;
    sourceId?: string;
}

export interface PageletActionStatus {
    label: string;
    detail?: string;
    preview?: string;
    busy?: boolean;
    tone?: "neutral" | "success" | "error";
}

/** Detail action button */
export interface PageletAction {
    label: string;
    description?: string;
    disabled?: boolean;
    busy?: boolean;
    primary?: boolean;
    callback: () => void;
}

export interface PageletReadingPosition {
    scrollTop: number;
    sourcesExpanded: boolean[];
    anchorId?: string;
    offset?: number;
    disclosures?: string[];
}

export interface PageletReadingControls {
    anchorPath: string;
    label: string;
    actions?: PageletAction[];
    /** True while the owning request is still working, including an empty wait. */
    busy?: boolean;
    /** Stops only the request bound to this reading; present while it can still be stopped. */
    stop?: () => void;
    /** Candidates the owner still considers unread. Older callers may omit it. */
    unreadIds?: readonly string[];
    /** Valid deliveries retained on this device for the current note. */
    retainedCount?: number;
    /** The request ended because the user stopped it. */
    stopped?: boolean;
    /** A terminal or stopped delivery could not be retained on this device. */
    retentionFailed?: boolean;
}

export interface PageletReviewQueueState {
    items: ReviewQueueItem[];
    totalCount: number;
}

export interface PageletSavedInsightState {
    items: SavedInsight[];
    totalCount: number;
}

export type PageletMemoryUseStatus = "active" | "paused" | "stored_not_in_use";

export interface PageletMemoryActionPolicy {
    correct: boolean;
    pause: boolean;
    resume: boolean;
    forget: boolean;
}

/** UI-facing projection over a legacy record; optional fields keep old payloads compatible. */
export interface PageletMemoryGovernanceRecord extends ConfirmedMemoryRecord {
    writingStyle?: import('../../pa/memory-governance-view').GovernedMemoryRecordView['writingStyle'];
    /** Read-only revision identity captured when the record was displayed. */
    revisionId?: string;
    effect?: MemoryControlCenterEffect;
    /** Gate-aware status shown to the user. */
    useStatus?: PageletMemoryUseStatus;
    /** Durable lifecycle status used to choose Pause versus Resume. */
    durableUseStatus?: PageletMemoryUseStatus;
    /** Shared Settings/Pagelet action policy; current durable status selects pause/resume. */
    actionPolicy?: PageletMemoryActionPolicy;
}

export type PageletMemoryRecentChangeKind =
    | "add"
    | "replace"
    | "auto_remove"
    | "correct"
    | "pause"
    | "resume"
    | "undo"
    | "change_scope"
    | "forget";

/** Seven-day audit projection. Forget rows deliberately ignore all optional content fields. */
export interface PageletMemoryRecentChange {
    id: string;
    claimId: string;
    kind: PageletMemoryRecentChangeKind;
    occurredAt: string;
    summary?: string;
    sourcePath?: string;
    scopeLabel?: string;
    effect?: MemoryControlCenterEffect;
    status?: "active" | "paused" | "restored" | "forgotten";
    undoAvailable?: boolean;
}

export interface PageletMemoryGovernanceState {
    governanceMode?: "effect_based" | "legacy_threshold" | "unavailable";
    /** Records are an exact current-result trace, not the global durable ledger. */
    contextual?: boolean;
    records: PageletMemoryGovernanceRecord[];
    candidates?: ReviewQueueItem[];
    totalCount: number;
    /** Routed ReviewQueue items (memory-domain) merged from the review queue. */
    routedItems?: ReviewQueueItem[];
    /** Number of confirmed memories (for graduated trust model). */
    confirmedMemoryCount?: number;
    /** Real change-event projection; never synthesized from record.updatedAt. */
    recentChanges?: PageletMemoryRecentChange[];
}

export interface PageletMaintenanceReviewState extends MaintenanceReviewRunResult {
    /** Routed ReviewQueue items (maintenance-domain) merged from the review queue. */
    routedItems?: ReviewQueueItem[];
}
export type PageletGraphDiscoveryState = GraphDiscoveryRunResult;
export type PageletPatternDetectionState = PatternDetectionResult;

export interface PageletOpenExtra {
    connections?: NoteConnection[];
    markdown?: string;
    sourcePath?: string;
    reviewQueue?: PageletReviewQueueState;
    contextPager?: ContextPagerState;
    /** Opaque claims proven to have participated in the current Pagelet result. */
    usedGovernedMemoryClaimIds?: string[];
    savedInsights?: PageletSavedInsightState;
    memoryGovernance?: PageletMemoryGovernanceState;
    maintenanceReview?: PageletMaintenanceReviewState;
    /** @deprecated Weekly Review decomposed (2026-07-02). Field kept for deserialization compat. */
    weeklyReview?: unknown;
    graphDiscovery?: PageletGraphDiscoveryState;
    patternDetection?: PageletPatternDetectionState;
}

/** Discovery connection between notes */
export interface NoteConnection {
    fromNote: string;
    toNote: string;
    strength: "strong" | "medium" | "weak";
    sharedConcepts: string[];
}
