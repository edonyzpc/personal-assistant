/* Copyright 2023 edonyzpc */

import type { PageletLocale } from "../../locales/pagelet";
import type { GeneratedReviewNote } from "../output/types";
import type { NoteConnection, PageletFinding } from "./detail-types";
import type {
    PageletMaintenanceReviewState,
    PageletMemoryGovernanceState,
    PageletGraphDiscoveryState,
    PageletPatternDetectionState,
    PageletSavedInsightState,
} from "./detail-types";
import type { ContextPagerState } from "../../pa";
import type { DeliveryReceipt } from "../attention";
import type { PageletAgentDeliveryCandidate } from "../agent/delivery-adapter";
import type { PageletChatHandoffPreparationResult } from "../../ai-services/pagelet-handoff";
import type { PageletReadingPosition, PageletReadingControls } from "./detail-types";

/**
 * Pagelet -- Tab component types.
 *
 * The Tab is a full editor tab for complex exploration.
 * It shows overview, theme clustering, and action suggestions.
 */

/** A section within the Tab view */
export interface TabSection {
    title: string;
    cards: TabCard[];
}

export type TabCardStyle = "default" | "insight" | "comparison" | "action" | "quote" | "source-list";

/** A card within a Tab section */
export interface TabCard {
    title?: string;
    body: string;
    tags?: string[];
    cardStyle?: TabCardStyle;
    sourceLinks?: Array<{ path: string; title?: string }>;
    actionLabel?: string;
    actionCallback?: () => void;
}

/**
 * A one-shot, in-memory target used only to confirm that one exact delivery
 * reached the rendered Detail DOM. It is deliberately excluded from view
 * state and the Pagelet detail session cache.
 */
export type PageletDetailDeliveryTarget =
    | {
        kind: "tab-card";
        card: TabCard;
        receipt: DeliveryReceipt;
        onVisible: (receipt: DeliveryReceipt) => void;
    };

export type PageletDetailContent = PageletFinding[] | TabSection[];
export type PageletDetailLayoutType = "review" | "current" | "discover" | "summary";

export interface PageletDetailExtra {
    connections?: NoteConnection[];
    markdown?: string;
    contextPager?: ContextPagerState;
    savedInsights?: PageletSavedInsightState;
    memoryGovernance?: PageletMemoryGovernanceState;
    maintenanceReview?: PageletMaintenanceReviewState;
    /** @deprecated Weekly Review decomposed (2026-07-02). Field kept for deserialization compat. */
    weeklyReview?: unknown;
    graphDiscovery?: PageletGraphDiscoveryState;
    patternDetection?: PageletPatternDetectionState;
    /** In-memory orchestration actions; intentionally excluded from cache and workspace state. */
    actions?: PageletDetailActions;
}

export interface PageletDetailActions {
    onSaveAsReviewNote?: (findings: PageletFinding[]) => void | Promise<void>;
    onRunDiscovery?: () => void | Promise<void>;
    onResearchFinding?: (finding: PageletFinding) => void | Promise<void>;
    onToggleHints?: () => void;
    onReviewQueueItemDismiss?: (id: string) => void | Promise<void>;
    onShareAsCard?: (request: { findings: PageletFinding[] }) => void;
}

export type TabEntryReason =
    | "maintenance"
    | "graph-discovery"
    | "pattern-detection"
    | "default";

/** Current-session reading and callbacks; never serialized into workspace state. */
export interface PageletDetailReadingPayload {
    anchorPath: string;
    candidates: readonly PageletAgentDeliveryCandidate[];
    selectedId: string;
    positions: Readonly<Record<string, PageletReadingPosition>>;
    onSelect: (
        candidate: PageletAgentDeliveryCandidate,
        acceptedCandidates?: readonly PageletAgentDeliveryCandidate[],
    ) => void;
    onPositionChange: (id: string, position: PageletReadingPosition) => void;
    /** "reading" validation is display-only; "action" is strict for discuss/save/share. */
    validate: (
        candidate: PageletAgentDeliveryCandidate,
        signal: AbortSignal,
        purpose?: "reading" | "action",
    ) => Promise<boolean>;
    discuss: (candidate: PageletAgentDeliveryCandidate, signal: AbortSignal) => Promise<PageletChatHandoffPreparationResult>;
    getReadingControls: () => PageletReadingControls;
    /** Progress updates the status, controls update navigation, and an untyped event revalidates the reading. */
    subscribe: (listener: (event?: "progress" | "controls") => void) => () => void;
    getLatestCandidates: () => readonly PageletAgentDeliveryCandidate[];
}

export interface PageletDetailPayload {
    title: string;
    content: PageletDetailContent;
    locale: PageletLocale;
    layoutType?: PageletDetailLayoutType;
    extra?: PageletDetailExtra;
    sourcePath?: string;
    summarySaveNote?: GeneratedReviewNote;
    restoredFromState?: boolean;
    entryReason?: TabEntryReason;
    /** Transient exact-target render acknowledgement; never persisted or cached. */
    deliveryTarget?: PageletDetailDeliveryTarget;
    reading?: PageletDetailReadingPayload;
}

export type PageletDetailPathState = "live" | "restored-placeholder" | "none";

export interface PageletDetailOpenOptions {
    /** A user reading action may reveal an existing live note Detail without replacing its body. */
    noteReading?: boolean;
    /** Hydrate the restored-from-state placeholder for the same note in that same leaf. */
    hydrateRestoredFromState?: boolean;
}
