/* Copyright 2023 edonyzpc */

/**
 * Pagelet -- detail view content DOM lifecycle manager.
 *
 * The detail view content is hosted by Obsidian's native WorkspaceLeaf
 * via PageletDetailView. This renderer owns only the view content:
 *
 *   - Overview section (summary card with tag chips)
 *   - Theme clustering (cards grouped by AI-detected themes)
 *   - Action suggestions (insight cards with numbered recommendations)
 */

import { Menu, setIcon, type App } from "obsidian";
import { confirmUserAction } from "../../confirm";
import type { PageletReadingTarget } from "../../ai-services/pagelet-handoff";

import type { GeneratedReviewNote, WriteResult } from "../output/types";
import type {
    PageletFinding,
    PageletMemoryRecentChange,
    PageletReadingControls,
    PageletReadingPosition,
} from "./detail-types";
import type { PageletAgentDeliveryCandidate } from "../agent/delivery-adapter";
import type {
    PageletDetailDeliveryTarget,
    PageletDetailPayload,
    PageletDetailReadingPayload,
    TabCard,
    TabEntryReason,
    TabSection,
} from "./types";
import {
    type ConfirmedMemoryRecord,
    type ContextPagerState,
    type GraphDiscoveryItem,
    type MaintenanceMoveApplyResult,
    type MaintenanceMoveUndoResult,
    type MaintenanceProposal,
    type ReviewQueueItem,
} from "../../pa";
import { pageletT, type PageletLocale } from "../../locales/pagelet";
import { clearChildren, el, renderEmptyCard } from "../dom-utils";
import {
    restorePageletReadingPosition,
    restorePageletSourceDisclosures,
    renderDiscoveryLayout,
    renderSummaryPreview,
    updatePageletDiscovery,
} from "./DetailLayouts";
import type {
    MaintenanceActionUiState,
    MemoryCandidateActionState,
    MemoryCandidateActionResult,
    TabSectionCallbacks,
    TabSectionRenderer,
} from "./sections/types";
import type { MemoryRecordActionResult } from "../../memory/plugin-governance-actions";
import { MemoryGovernanceSection } from "./sections/MemoryGovernanceSection";
import { MaintenanceReviewSection } from "./sections/MaintenanceReviewSection";
import { PageletNativeMarkdown } from "../native-markdown";
import { decorateReadingSourceLinks } from "./reading-links";
import { ReadingPositionController, type ReadingSnapshot } from "../../ui/reading-position";
import { pageletReadingAnchors, pageletReadingPosition, pageletReadingSnapshot, renderSimpleMarkdownPreview } from "./DetailLayouts";
import { createPageletUiStore } from "../ui/pagelet-ui-store";
import { mountSavedInsightList, type SavedInsightListHandle } from "../ui/SavedInsightList";
import { createReadingImage } from "./reading-image";
import { mountDetailReview } from "./DetailReview";

export interface TabViewOptions {
    app?: App;
    isAttachmentAllowed?: (path: string) => boolean;
    isViewDisplayed?: () => boolean;
    onConnectionNodeClick?: (noteName: string, sourcePath?: string) => void;
    onSourcePathClick?: (path: string) => void;
    onSaveSummaryNote?: (note: GeneratedReviewNote) => Promise<WriteResult>;
    onApplyMaintenanceProposal?: (proposal: MaintenanceProposal) => Promise<MaintenanceMoveApplyResult>;
    onUndoMaintenanceAction?: (actionId: string) => Promise<MaintenanceMoveUndoResult>;
    onConfirmMemoryCandidate?: (item: ReviewQueueItem) => Promise<MemoryCandidateActionResult>;
    onDismissMemoryCandidate?: (item: ReviewQueueItem) => Promise<MemoryCandidateActionResult>;
    onCorrect?: (record: ConfirmedMemoryRecord, summary: string) => Promise<MemoryRecordActionResult>;
    onPauseUse?: (record: ConfirmedMemoryRecord) => Promise<MemoryRecordActionResult>;
    onResumeUse?: (record: ConfirmedMemoryRecord) => Promise<MemoryRecordActionResult>;
    onForget?: (record: ConfirmedMemoryRecord) => Promise<MemoryRecordActionResult>;
    onUndoRecentChange?: (change: PageletMemoryRecentChange) => Promise<MemoryRecordActionResult>;
    onOpenSource?: (path: string) => void;
    onOpenMemorySettings?: (targetId?: string) => void;
}

type TabOpenOptions = Pick<PageletDetailPayload, "layoutType" | "extra" | "sourcePath" | "summarySaveNote" | "restoredFromState" | "entryReason" | "deliveryTarget" | "reading">;
type DetailExtra = NonNullable<PageletDetailPayload["extra"]>;

let tabLabelSequence = 0;

const ENTRY_REASON_TO_PRIMARY_SECTION: Partial<Record<TabEntryReason, string>> = {
    "maintenance": "maintenance",
    "graph-discovery": "graph-discovery",
    "pattern-detection": "pattern-detection",
};

const SECTION_TARGET_SUFFIXES: Partial<Record<string, readonly string[]>> = {
    memory: ["memory-governance", "memory"],
    maintenance: ["maintenance-review", "maintenance"],
    "context-pager": ["context-pager-details", "context-pager"],
};

// ---------------------------------------------------------------------------
// TabView
// ---------------------------------------------------------------------------

/**
 * Pagelet detail content DOM lifecycle manager.
 *
 * Usage:
 *   const tab = new TabView("en");
 *   tab.mount(itemView.contentEl);
 *   tab.open("Title", findings);
 *   // ... later
 *   tab.destroy();
 */
export class TabView {
    private locale: PageletLocale;
    private rootEl: HTMLDivElement | null = null;
    private bodyEl: HTMLDivElement | null = null;
    private labelEl: HTMLElement | null = null;
    private containerEl: HTMLElement | null = null;
    private _isOpen = false;
    private readonly options: TabViewOptions;
    private currentContent: PageletFinding[] | TabSection[] = [];
    private currentOptions: TabOpenOptions = {};
    private readonly sectionRenderers: TabSectionRenderer[] = [];
    private readonly ui = createPageletUiStore();
    private savedSection: HTMLElement | null = null;
    private savedListHost: HTMLElement | null = null;
    private savedList: SavedInsightListHandle | null = null;
    private detailReviewCleanup: (() => void) | null = null;
    private savedInsights: DetailExtra["savedInsights"];
    private readingPosition: ReadingPositionController | null = null;
    private lastPosition: PageletReadingPosition = { scrollTop: 0, sourcesExpanded: [] };
    private listPosition: ReadingSnapshot | null = null;
    private nativeBodies: PageletNativeMarkdown[] = [];
    private nativeEntity: string | null = null;
    private summaryEntity: GeneratedReviewNote | undefined;
    private readonly dismissedPatternIds = new Set<string>();
    private readonly memoryCandidateActionState = new Map<string, MemoryCandidateActionState>();
    private readonly routedReviewDismissState = new Map<string, "dismissing" | "dismissed">();
    private readonly maintenanceActionState = new Map<string, MaintenanceActionUiState>();
    private memoryDigestDeferred = false;
    private actionStateGeneration = 0;
    private disposed = false;
    private readonly committedDeliveryTargets = new WeakSet<object>();
    private reading: PageletDetailReadingPayload | null = null;
    private selectedReading: PageletAgentDeliveryCandidate | null = null;
    private readingNavigationEl: HTMLElement | null = null;
    private readingActionsRowEl: HTMLElement | null = null;
    private readingToolbarEl: HTMLElement | null = null;
    private readingPaginationEl: HTMLElement | null = null;
    private readingActionGroupEl: HTMLElement | null = null;
    private readingEmptyActionsEl: HTMLElement | null = null;
    private readingSourceButtonEl: HTMLButtonElement | null = null;
    private readingPreviousButtonEl: HTMLButtonElement | null = null;
    private readingNextButtonEl: HTMLButtonElement | null = null;
    private readingCountButtonEl: HTMLButtonElement | null = null;
    private readingCountTextEl: HTMLElement | null = null;
    private readingSectionButtonEl: HTMLButtonElement | null = null;
    private readingDiscussButtonEl: HTMLButtonElement | null = null;
    private readingUnreadButtonEl: HTMLButtonElement | null = null;
    private readingUnreadTextEl: HTMLElement | null = null;
    private readingStatusButtonEl: HTMLButtonElement | null = null;
    private readingStatusEl: HTMLElement | null = null;
    private readingStatusTextEl: HTMLElement | null = null;
    private readingStopButtonEl: HTMLButtonElement | null = null;
    private readonly readingOpenedKeys = new Set<string>();
    private sectionScrollHandler: (() => void) | null = null;
    private pendingReadingSelection?: { candidates?: readonly PageletAgentDeliveryCandidate[] };
    private readingUnsubscribe: (() => void) | null = null;
    private readingAction: AbortController | null = null;
    private readingHandoffPending = false;
    private readingValidation: AbortController | null = null;
    private readingValidationTask: Promise<boolean> | null = null;
    private readingMessage = "";
    private readingUnavailable = false;

    constructor(locale: PageletLocale = "en", options: TabViewOptions = {}) {
        this.locale = locale;
        this.options = options;
    }

    // -----------------------------------------------------------------------
    // Public API
    // -----------------------------------------------------------------------

    /**
     * Register the mount root. The native WorkspaceLeaf owns the tab chrome;
     * this renderer appends only content under the leaf's `view-content`.
     */
    mount(containerEl: HTMLElement): void {
        this.containerEl = containerEl;
    }

    /** Build (if needed) and attach the tab root to the container. */
    private ensureMounted(): void {
        if (!this.containerEl) return;
        if (!this.rootEl) {
            this.rootEl = this.buildDOM();
            this.containerEl.appendChild(this.rootEl);
        } else if (!this.rootEl.isConnected) {
            this.containerEl.appendChild(this.rootEl);
        }
    }

    /**
     * Open the tab with a title and content.
     *
     * @param title   - used as the content region's accessible name
     * @param content - findings to display, or TabSection[] for structured content
     */
    open(
        title: string,
        content: PageletFinding[] | TabSection[],
        options: TabOpenOptions = {},
    ): void {
        this.ensureMounted();
        if (!this.rootEl || !this.bodyEl) return;

        this.disposed = false;
        if (this.currentContent !== content || this.currentOptions !== options) {
            this.clearSectionActionState(this.currentOptions.layoutType !== options.layoutType
                || this.currentOptions.sourcePath !== options.sourcePath);
        }
        this.currentContent = content;
        this.currentOptions = options;
        if (this.labelEl) {
            this.labelEl.textContent = title;
        }
        this.renderContent(content, options);
        this._isOpen = true;
    }

    /** Update locale before the next render. */
    setLocale(locale: PageletLocale): void {
        this.locale = locale;
    }

    /** Whether the tab is currently open. */
    get isOpen(): boolean {
        return this._isOpen;
    }

    /** Recheck a displayed reading after its native leaf becomes visible. */
    notifyDisplayed(): void {
        this.savedList?.notifyLayout();
        this.readingPosition?.notifyLayout();
        if (this.pendingReadingSelection) void this.validateDisplayedReading();
    }

    hasLivePageletReading(target: PageletReadingTarget): boolean {
        const candidate = this.findExactReadingCandidate(target);
        return candidate !== null && candidate.staleStatus !== "boundary-changed";
    }

    async revealPageletReading(target: PageletReadingTarget): Promise<boolean> {
        const reading = this.reading;
        const candidate = this.findExactReadingCandidate(target);
        if (!reading || !candidate || this.disposed || candidate.staleStatus === "boundary-changed") return false;

        if (this.selectedReading === candidate) {
            if (this.readingAction) return false;
            await this.validateDisplayedReading();
            if (this.disposed || this.reading !== reading || this.selectedReading !== candidate) return false;
            return this.hasLivePageletReading(target);
        }

        return this.selectReading(candidate, reading.candidates.includes(candidate)
            ? undefined : this.latestReadingCandidates(reading));
    }

    setDisplayed(visible: boolean): void {
        const wasVisible = this.ui.getState().viewVisible;
        if (!visible) this.readingPosition?.capture();
        this.ui.getState().setViewVisible(visible);
        for (const body of this.nativeBodies) body.setVisible(visible);
        if (visible) {
            if (!wasVisible) {
                const snapshot = this.reading ? pageletReadingSnapshot(this.lastPosition) : this.listPosition;
                if (snapshot) this.restorePosition(snapshot);
            }
            this.notifyDisplayed();
        }
    }

    rebindDocument(): void {
        for (const body of this.nativeBodies) body.rebindDocument();
        this.savedList?.rebindDocument();
        this.readingPosition?.rebindDocument();
    }

    /** Clean up -- remove DOM, detach listeners. */
    destroy(): void {
        this.disposed = true;
        this.releaseReading();
        this.readingPosition?.dispose();
        this.readingPosition = null;
        this.disposeSavedList();
        this.disposeNativeBodies();
        if (this.bodyEl && this.sectionScrollHandler) {
            this.bodyEl.removeEventListener("scroll", this.sectionScrollHandler);
        }
        this.sectionScrollHandler = null;
        this.destroySectionRenderers();
        this.disposeDetailReview();
        if (this.rootEl) {
            this.rootEl.remove();
            this.rootEl = null;
        }
        this.bodyEl = null;
        this.labelEl = null;
        this.containerEl = null;
        this._isOpen = false;
        this.dismissedPatternIds.clear();
        this.clearSectionActionState();
    }

    private destroySectionRenderers(): void {
        for (const renderer of this.sectionRenderers) {
            renderer.destroy();
        }
        this.sectionRenderers.length = 0;
    }

    private disposeDetailReview(): void {
        this.detailReviewCleanup?.();
        this.detailReviewCleanup = null;
    }

    private clearSectionActionState(resetExpansion = true): void {
        this.actionStateGeneration += 1;
        if (resetExpansion) this.ui.getState().setSectionsExpanded(false);
        this.memoryCandidateActionState.clear();
        this.maintenanceActionState.clear();
        this.routedReviewDismissState.clear();
    }

    private createSectionCallbacks(): TabSectionCallbacks {
        const generation = this.actionStateGeneration;
        const app = this.options.app;
        return {
            requestRerender: () => this.handleSectionRerender(),
            onOpenSource: this.options.onSourcePathClick ?? this.options.onOpenSource,
            onReviewQueueItemDismiss: this.currentOptions.extra?.actions?.onReviewQueueItemDismiss,
            routedReviewDismissState: this.routedReviewDismissState,
            canCommitActionState: () => !this.disposed && generation === this.actionStateGeneration,
            confirmAction: app
                ? (options) => confirmUserAction(app, options)
                : undefined,
        };
    }

    private renderExtractedSection<T>(
        data: T | undefined,
        factory: (data: T) => TabSectionRenderer,
        afterAppend?: (renderer: TabSectionRenderer) => void,
    ): boolean {
        if (!this.bodyEl || !data) return false;
        const renderer = factory(data);
        if (!renderer.hasContent()) {
            renderer.destroy();
            return false;
        }
        const wrapper = el("div");
        renderer.render(wrapper);
        this.bodyEl.appendChild(wrapper);
        this.sectionRenderers.push(renderer);
        afterAppend?.(renderer);
        return true;
    }

    private commitDeliveryTarget(target: PageletDetailDeliveryTarget | undefined): void {
        if (!target || this.committedDeliveryTargets.has(target)) return;
        this.committedDeliveryTargets.add(target);
        target.onVisible(target.receipt);
    }

    private handleSectionRerender(): void {
        const position = this.readingPosition?.capture();
        for (const renderer of this.sectionRenderers) {
            renderer.rerender();
        }
        this.savedList?.notifyLayout();
        if (position) this.restorePosition(position);
    }

    private rerenderCurrentContentPreservingScroll(): void {
        const position = this.readingPosition?.capture();
        this.renderContent(this.currentContent, this.currentOptions);
        if (position) this.restorePosition(position);
    }

    // -----------------------------------------------------------------------
    // DOM construction
    private renderSectionNav(slots: { id: string; labelKey: string }[]): void {
        if (!this.bodyEl) return;
        const nav = el("div", "pa-pagelet-tab-nav");
        nav.setAttribute("role", "navigation");
        nav.setAttribute("aria-label", pageletT("pagelet.tab.nav.ariaLabel", this.locale));
        for (const slot of slots) {
            const btn = el("button", "pa-pagelet-tab-nav-item", pageletT(slot.labelKey, this.locale));
            btn.setAttribute("type", "button");
            btn.setAttribute("data-section-id", slot.id);
            btn.addEventListener("click", () => {
                const target = this.resolveSectionTarget(slot.id, slots);
                if (!target) return;
                this.scrollTabNavTarget(target);
            });
            nav.appendChild(btn);
        }
        this.bodyEl.prepend(nav);
        this.updateSectionNavigationCurrent();
    }

    private scrollTabNavTarget(target: Element): void {
        this.readingPosition?.cancelRestore();
        this.ui.getState().setSavedInsightRestoreTargetId(null);
        const details = target.closest<HTMLDetailsElement>(".pa-pagelet-tab-context-pager-details");
        if (details) {
            details.open = true;
            details.scrollIntoView({ behavior: "smooth", block: "start" });
            return;
        }
        target.scrollIntoView({ behavior: "smooth", block: "start" });
    }

    private updateSectionNavigationCurrent(): void {
        const body = this.bodyEl;
        if (!body) return;
        const buttons = Array.from(body.querySelectorAll("button"))
            .filter(button => button.getAttribute("data-section-id") !== null);
        if (buttons.length === 0) return;
        const bodyTop = body.getBoundingClientRect().top;
        let currentId = buttons[0]?.getAttribute("data-section-id") ?? "";
        const slots = buttons
            .map(button => button.getAttribute("data-section-id"))
            .filter((id): id is string => id !== null)
            .map(id => ({ id }));
        for (const button of buttons) {
            const sectionId = button.getAttribute("data-section-id");
            const target = sectionId ? this.resolveSectionTarget(sectionId, slots) : null;
            if (target && target.getBoundingClientRect().top - bodyTop <= 120) {
                currentId = sectionId ?? currentId;
            }
        }
        for (const button of buttons) {
            const sectionId = button.getAttribute("data-section-id");
            if (sectionId === currentId) button.setAttribute("aria-current", "true");
            else button.removeAttribute("aria-current");
        }
    }

    private resolveSectionTarget(
        sectionId: string,
        slots: readonly { id: string }[],
    ): Element | null {
        const body = this.bodyEl;
        if (!body) return null;
        const targetSuffixes = SECTION_TARGET_SUFFIXES[sectionId] ?? [sectionId];
        for (const suffix of targetSuffixes) {
            const target = body.querySelector(`.pa-pagelet-tab-${suffix}`);
            if (target) return target;
        }

        const sections = body.querySelectorAll(".pa-pagelet-tab-section, .pa-pagelet-tab-context-pager-details");
        const slotIndex = slots.findIndex(slot => slot.id === sectionId);
        return sections[slotIndex] ?? null;
    }

    // -----------------------------------------------------------------------

    private buildDOM(): HTMLDivElement {
        const root = el("div");
        root.className = "pa-pagelet-tab";
        root.setAttribute("role", "region");

        const label = el("h1", "pa-sr-only", pageletT("pagelet.tab.ariaLabel", this.locale));
        label.setAttribute("id", `pa-pagelet-tab-label-${++tabLabelSequence}`);
        this.labelEl = label;
        root.setAttribute("aria-labelledby", label.getAttribute("id") ?? "");
        root.appendChild(label);

        // Body
        const body = el("div", "pa-pagelet-tab-body");
        this.bodyEl = body;
        this.sectionScrollHandler = () => this.updateSectionNavigationCurrent();
        body.addEventListener("scroll", this.sectionScrollHandler);
        root.appendChild(body);
        this.readingPosition = new ReadingPositionController({
            scrollport: body,
            getAnchors: () => pageletReadingAnchors(body),
            isVisible: () => this.ui.getState().viewVisible,
            isReady: () => {
                if (!this.nativeBodies.every(native => native.isReady())) return false;
                const target = this.ui.getState().savedInsightRestoreTargetId;
                if (!target || !this.savedInsights?.items.some(item => item.id === target)) return true;
                const anchor = pageletReadingAnchors(body).find(item => item.id === `saved-insight:${target}`);
                const rect = anchor?.element.getBoundingClientRect();
                return !!rect && rect.width > 0 && rect.height > 0;
            },
            onSnapshot: snapshot => {
                this.lastPosition = pageletReadingPosition(body, snapshot);
                if (this.reading && this.selectedReading) {
                    this.reading.onPositionChange(this.selectedReading.id, this.lastPosition);
                } else this.listPosition = snapshot;
            },
            onUserIntent: () => this.ui.getState().setSavedInsightRestoreTargetId(null),
            restoreDisclosures: ids => restorePageletSourceDisclosures(body, ids),
        });

        return root;
    }

    // -----------------------------------------------------------------------
    // Content rendering
    // -----------------------------------------------------------------------

    private renderContent(
        content: PageletFinding[] | TabSection[],
        options: TabOpenOptions = {},
    ): void {
        if (!this.bodyEl) return;
        if (options.reading && this.reading === options.reading && !options.restoredFromState) {
            this.renderSelectedReading();
            this.refreshReadingNavigation();
            return;
        }
        const keepSummary = options.layoutType === 'summary' && options.summarySaveNote
            && this.summaryEntity === options.summarySaveNote
            && this.nativeEntity === `summary:${options.summarySaveNote.targetPath}`;
        if (keepSummary && this.nativeBodies.length && typeof options.extra?.markdown === 'string') {
            this.nativeBodies[0].update(options.extra.markdown, options.sourcePath ?? '');
            this.renderSavedInsightContent(options.extra?.savedInsights);
            this.destroySectionRenderers();
            this.bodyEl.querySelector('.pa-pagelet-tab-memory-governance')?.parentElement?.remove();
            this.renderMemoryGovernance(options.extra?.memoryGovernance);
            this.activateSavedList();
            return;
        }
        const position = this.readingPosition?.capture();
        this.readingPosition?.cancelRestore();
        this.ui.getState().setSavedInsightRestoreTargetId(null);
        this.releaseReading();
        this.disposeNativeBodies();
        if (options.reading || options.restoredFromState || !options.extra?.savedInsights?.items.length
            || options.layoutType === 'discover' || options.layoutType === 'summary') this.disposeSavedList();
        this.destroySectionRenderers();
        this.disposeDetailReview();
        for (const child of Array.from(this.bodyEl.children)) {
            if (child !== this.savedSection) child.remove();
        }

        if (options.reading && !options.restoredFromState) {
            this.renderReading(options.reading);
            return;
        }

        if (options.restoredFromState) {
            this.renderRestoredState();
            return;
        }

        const sectionCallbacks = this.createSectionCallbacks();

        if (options.layoutType === "summary") {
            const markdown = options.extra?.markdown;
            if (typeof markdown === "string" && markdown.trim().length > 0) {
                this.renderSummaryContent(markdown, options);
                this.renderSavedInsightContent(options.extra?.savedInsights);
                this.renderExtractedSection(options.extra?.memoryGovernance, (data) =>
                    new MemoryGovernanceSection(this.locale, data, {
                        onConfirm: this.options.onConfirmMemoryCandidate,
                        onDismiss: this.options.onDismissMemoryCandidate,
                        onCorrect: this.options.onCorrect,
                        onPauseUse: this.options.onPauseUse,
                        onResumeUse: this.options.onResumeUse,
                        onForget: this.options.onForget,
                        onUndoRecentChange: this.options.onUndoRecentChange,
                        onOpenSource: this.options.onOpenSource,
                        onOpenMemorySettings: this.options.onOpenMemorySettings,
                        isDigestDeferred: () => this.memoryDigestDeferred,
                        onDeferDigest: () => { this.memoryDigestDeferred = true; },
                    }, sectionCallbacks, this.memoryCandidateActionState),
                );
            } else {
                const renderedSavedInsights = this.renderSavedInsightContent(options.extra?.savedInsights);
                const renderedMemoryGovernance = this.renderExtractedSection(options.extra?.memoryGovernance, (data) =>
                    new MemoryGovernanceSection(this.locale, data, {
                        onConfirm: this.options.onConfirmMemoryCandidate,
                        onDismiss: this.options.onDismissMemoryCandidate,
                        onCorrect: this.options.onCorrect,
                        onPauseUse: this.options.onPauseUse,
                        onResumeUse: this.options.onResumeUse,
                        onForget: this.options.onForget,
                        onUndoRecentChange: this.options.onUndoRecentChange,
                        onOpenSource: this.options.onOpenSource,
                        onOpenMemorySettings: this.options.onOpenMemorySettings,
                        isDigestDeferred: () => this.memoryDigestDeferred,
                        onDeferDigest: () => { this.memoryDigestDeferred = true; },
                    }, sectionCallbacks, this.memoryCandidateActionState),
                );
                if (!renderedSavedInsights && !renderedMemoryGovernance) this.renderEmptyState();
            }
            this.activateSavedList();
            if (position) this.restorePosition(position);
            return;
        }

        if (options.layoutType === "discover" && !isTabSections(content)) {
            renderDiscoveryLayout(
                this.bodyEl,
                content,
                options.extra?.connections,
                this.locale,
                {
                    sourcePath: options.sourcePath,
                    onConnectionNodeClick: this.options.onConnectionNodeClick,
                    collapsibleConnectionGraph: true,
                },
            );
            return;
        }

        type SectionSlot = { id: string; labelKey: string; render: () => boolean };
        const allSlots: SectionSlot[] = [
            { id: "memory", labelKey: "pagelet.tab.memory.title", render: () => this.renderExtractedSection(options.extra?.memoryGovernance, (data) =>
                new MemoryGovernanceSection(this.locale, data, {
                    onConfirm: this.options.onConfirmMemoryCandidate,
                    onDismiss: this.options.onDismissMemoryCandidate,
                    onCorrect: this.options.onCorrect,
                    onPauseUse: this.options.onPauseUse,
                    onResumeUse: this.options.onResumeUse,
                    onForget: this.options.onForget,
                    onUndoRecentChange: this.options.onUndoRecentChange,
                    onOpenSource: this.options.onOpenSource,
                    onOpenMemorySettings: this.options.onOpenMemorySettings,
                    isDigestDeferred: () => this.memoryDigestDeferred,
                    onDeferDigest: () => { this.memoryDigestDeferred = true; },
                }, sectionCallbacks, this.memoryCandidateActionState)) },
            { id: "maintenance", labelKey: "pagelet.tab.maintenance.title", render: () => this.renderExtractedSection(options.extra?.maintenanceReview, (data) =>
                new MaintenanceReviewSection(this.locale, data, {
                    onApply: this.options.onApplyMaintenanceProposal,
                    onUndo: this.options.onUndoMaintenanceAction,
                }, sectionCallbacks, this.maintenanceActionState)) },
            { id: "graph-discovery", labelKey: "pagelet.tab.graphDiscovery.title", render: () => this.renderGraphDiscoveryContent(options.extra?.graphDiscovery) },
            { id: "pattern-detection", labelKey: "pagelet.tab.patterns.title", render: () => this.renderPatternDetectionContent(options.extra?.patternDetection) },
            { id: "saved-insights", labelKey: "pagelet.tab.savedInsights.title", render: () => this.renderSavedInsightContent(options.extra?.savedInsights, true) },
        ];

        const entryReason = options.entryReason ?? "default";
        const primaryId = ENTRY_REASON_TO_PRIMARY_SECTION[entryReason];
        const sorted = primaryId
            ? [
                ...allSlots.filter((s) => s.id === primaryId),
                ...allSlots.filter((s) => s.id !== primaryId),
            ]
            : allSlots;

        const renderedSlots: SectionSlot[] = [];
        for (const slot of sorted) {
            if (slot.render()) renderedSlots.push(slot);
        }

        const ordinaryReviewLayout = options.layoutType === "review"
            || options.layoutType === "current"
            || options.layoutType === undefined;
        const shouldMountDetailReview = ordinaryReviewLayout
            && !isTabSections(content)
            && Boolean(options.extra?.actions);
        let mountedDetailReview = false;
        if (shouldMountDetailReview && this.bodyEl) {
            this.detailReviewCleanup = mountDetailReview(
                this.bodyEl,
                content,
                this.locale,
                {
                    layoutType: options.layoutType,
                    sourcePath: options.sourcePath,
                    extra: options.extra,
                    onSourcePathClick: this.options.onSourcePathClick,
                    onConnectionNodeClick: this.options.onConnectionNodeClick,
                },
            );
            mountedDetailReview = true;
        }

        if (content.length > 0) {
            if (isTabSections(content)) {
                this.renderTabSections(content);
            } else if (!mountedDetailReview) {
                this.renderFromFindings(content);
            }
            if (!mountedDetailReview) {
                renderedSlots.push({ id: "findings", labelKey: "pagelet.tab.overview", render: () => true });
            }
        }
        if (mountedDetailReview) {
            renderedSlots.push({ id: "detail-review", labelKey: "pagelet.tab.findings", render: () => true });
        }

        if (this.renderContextPagerAsDetails(options.extra?.contextPager)) {
            renderedSlots.push({ id: "context-pager", labelKey: "pagelet.detail.contextPager.usedSources", render: () => true });
        }

        const visibleSlots = (renderedSlots.length > 3 && !this.ui.getState().sectionsExpanded)
            ? renderedSlots.slice(0, 3)
            : renderedSlots;
        if (visibleSlots.length >= 3) {
            this.renderSectionNav(visibleSlots);
        }

        if (renderedSlots.length > 3 && !this.ui.getState().sectionsExpanded && this.bodyEl) {
            const allSections = Array.from(this.bodyEl.querySelectorAll(".pa-pagelet-tab-section"));
            let visibleCount = 0;
            for (const sectionEl of allSections) {
                if (visibleCount >= 3) {
                    sectionEl.classList.add("pa-pagelet-tab-section--hidden");
                }
                visibleCount++;
            }
            const overflowId = `pa-tab-overflow-${++tabLabelSequence}`;
            const controlledIds: string[] = [];
            for (const [index, sectionEl] of allSections.slice(3).entries()) {
                const sectionId = sectionEl.id || `${overflowId}-${index + 1}`;
                sectionEl.id = sectionId;
                sectionEl.setAttribute("data-overflow-group", overflowId);
                controlledIds.push(sectionId);
            }
            const showMoreBtn = el("button", "pa-pagelet-tab-show-more",
                pageletT("pagelet.tab.showMore", this.locale, { count: renderedSlots.length - 3 }));
            showMoreBtn.setAttribute("type", "button");
            showMoreBtn.setAttribute("aria-expanded", "false");
            showMoreBtn.setAttribute("aria-controls", controlledIds.join(" "));
            showMoreBtn.addEventListener("click", () => {
                this.readingPosition?.cancelRestore();
                this.ui.getState().setSavedInsightRestoreTargetId(null);
                this.ui.getState().setSectionsExpanded(true);
                showMoreBtn.setAttribute("aria-expanded", "true");
                for (const section of allSections) section.classList.remove('pa-pagelet-tab-section--hidden');
                showMoreBtn.remove();
                this.bodyEl?.querySelector('.pa-pagelet-tab-nav')?.remove();
                this.renderSectionNav(renderedSlots);
                this.activateSavedList();
            });
            this.bodyEl.appendChild(showMoreBtn);
        }

        if (renderedSlots.length === 0) {
            this.renderEmptyState();
        }
        this.activateSavedList();
        if (position) this.restorePosition(position);
    }

    private renderReading(reading: PageletDetailReadingPayload): void {
        this.reading = reading;
        this.readingOpenedKeys.clear();
        this.rootEl?.classList.add("pa-pagelet-tab--reading");
        this.selectedReading = reading.candidates.find(candidate => candidate.id === reading.selectedId) ?? null;
        this.pendingReadingSelection = this.selectedReading ? {} : undefined;
        this.readingUnavailable = this.selectedReading?.staleStatus === "stale";
        this.readingMessage = this.readingUnavailable ? pageletT("pagelet.reading.stale", this.locale) : "";
        const navigation = this.buildReadingNavigation(reading);
        this.rootEl?.prepend(navigation);
        this.renderSelectedReading();
        this.refreshReadingNavigation();
        this.readingUnsubscribe = reading.subscribe(event => {
            if (this.disposed || this.reading !== reading) return;
            if (event === "progress") {
                this.refreshReadingChrome();
                return;
            }
            if (event === "controls") {
                this.refreshReadingNavigation();
                return;
            }
            if (this.selectedReading?.staleStatus === "boundary-changed") {
                this.readingValidation?.abort();
                this.markDisplayedReadingStale();
                return;
            }
            const hydrated = !this.selectedReading
                && reading.candidates.find(candidate => candidate.id === reading.selectedId);
            if (hydrated) {
                this.selectedReading = hydrated;
                this.pendingReadingSelection = {};
                this.renderSelectedReading();
            }
            if (this.selectedReading?.staleStatus === "stale") this.markDisplayedReadingStale();
            this.refreshReadingNavigation();
            void this.validateDisplayedReading();
        });
        void this.validateDisplayedReading();
    }

    private buildReadingNavigation(reading: PageletDetailReadingPayload): HTMLElement {
        const navigation = el("nav", "pa-pagelet-reading-navigation");
        navigation.setAttribute("aria-label", pageletT("pagelet.reading.navigation.ariaLabel", this.locale));

        const header = el("header", "pa-pagelet-reading-header");
        const toolbar = el("div", "pa-pagelet-reading-header-actions");
        this.readingToolbarEl = toolbar;
        const pagination = el("div", "pa-pagelet-reading-pagination");
        this.readingPaginationEl = pagination;

        const source = el("button", "clickable-icon pa-pagelet-reading-icon-button pa-pagelet-reading-source-button");
        source.setAttribute("type", "button");
        source.setAttribute("data-pagelet-reading-action", "source");
        const sourceLabel = pageletT("pagelet.detail.reviewQueue.openSource", this.locale);
        source.setAttribute("aria-label", sourceLabel);
        source.title = sourceLabel;
        setIcon(source, "book-open");
        source.addEventListener("click", () => {
            if (this.reading === reading) this.openReadingSources();
        });
        this.readingSourceButtonEl = source;

        const previous = el("button", "clickable-icon pa-pagelet-reading-icon-button");
        previous.setAttribute("type", "button");
        previous.setAttribute("data-pagelet-reading-action", "previous");
        const previousLabel = pageletT("pagelet.reading.previous", this.locale);
        previous.setAttribute("aria-label", previousLabel);
        previous.title = previousLabel;
        setIcon(previous, "chevron-left");
        previous.addEventListener("click", () => {
            if (this.reading === reading) this.selectAdjacentReading(-1);
        });
        this.readingPreviousButtonEl = previous;

        const count = el("button", "clickable-icon pa-pagelet-reading-icon-button pa-pagelet-reading-count-button");
        count.setAttribute("type", "button");
        count.setAttribute("data-pagelet-reading-action", "candidates");
        count.setAttribute("aria-haspopup", "menu");
        count.setAttribute("aria-live", "polite");
        const countText = el("span", "pa-pagelet-reading-count-text", "");
        this.readingCountTextEl = countText;
        const countIcon = el("span", "pa-pagelet-reading-count-icon");
        setIcon(countIcon, "chevron-down");
        count.appendChild(countText);
        count.appendChild(countIcon);
        count.addEventListener("click", (event) => this.openReadingCandidatesMenu(event, reading));
        this.readingCountButtonEl = count;

        const next = el("button", "clickable-icon pa-pagelet-reading-icon-button");
        next.setAttribute("type", "button");
        next.setAttribute("data-pagelet-reading-action", "next");
        const nextLabel = pageletT("pagelet.detail.agentInsight.nextResult", this.locale);
        next.setAttribute("aria-label", nextLabel);
        next.title = nextLabel;
        setIcon(next, "chevron-right");
        next.addEventListener("click", () => {
            if (this.reading === reading) this.selectAdjacentReading(1);
        });
        this.readingNextButtonEl = next;

        pagination.appendChild(previous);
        pagination.appendChild(count);
        pagination.appendChild(next);

        const unread = el("button", "pa-pagelet-reading-unread-button");
        unread.setAttribute("type", "button");
        unread.setAttribute("data-pagelet-reading-action", "show-new");
        unread.setAttribute("hidden", "");
        unread.appendChild(el("span", "pa-pagelet-reading-unread-dot"));
        const unreadText = el("span", "pa-pagelet-reading-unread-text", "");
        this.readingUnreadTextEl = unreadText;
        unread.appendChild(unreadText);
        unread.addEventListener("click", () => this.openEarliestUnread(reading));
        this.readingUnreadButtonEl = unread;

        const progress = el("button", "pa-pagelet-reading-progress-button");
        progress.setAttribute("type", "button");
        progress.setAttribute("data-pagelet-reading-action", "progress");
        progress.setAttribute("hidden", "");
        const progressLabel = pageletT("pagelet.reading.progress.ariaLabel", this.locale);
        progress.setAttribute("aria-label", progressLabel);
        progress.title = progressLabel;
        progress.addEventListener("click", (event) => this.openReadingProgressMenu(event, reading));
        this.readingStatusButtonEl = progress;

        const status = el("span", "pa-pagelet-reading-status", "");
        status.setAttribute("role", "status");
        status.setAttribute("aria-live", "polite");
        status.setAttribute("hidden", "");
        const statusText = el("span", "pa-pagelet-reading-status-text", "");
        this.readingStatusTextEl = statusText;
        status.appendChild(statusText);
        status.addEventListener("click", (event) => {
            if (this.readingStatusEl?.parentElement === this.readingStatusButtonEl) return;
            this.openReadingProgressMenu(event as MouseEvent, reading);
        });
        this.readingStatusEl = status;
        progress.appendChild(status);

        const stop = el("button", "pa-pagelet-reading-stop-button");
        stop.setAttribute("type", "button");
        stop.setAttribute("data-pagelet-reading-action", "stop");
        stop.setAttribute("hidden", "");
        const stopIcon = el("span", "pa-pagelet-reading-stop-icon");
        setIcon(stopIcon, "square");
        stop.appendChild(stopIcon);
        const stopLabel = pageletT("pagelet.reading.stop", this.locale);
        stop.appendChild(el("span", "pa-pagelet-reading-stop-text", stopLabel));
        stop.setAttribute("aria-label", stopLabel);
        stop.title = stopLabel;
        stop.addEventListener("click", () => {
            if (this.reading !== reading) return;
            reading.getReadingControls().stop?.();
        });
        this.readingStopButtonEl = stop;

        const actionGroup = el("div", "pa-pagelet-reading-action-group");
        this.readingActionGroupEl = actionGroup;

        const sections = el("button", "clickable-icon pa-pagelet-reading-icon-button pa-pagelet-reading-section-button");
        sections.setAttribute("type", "button");
        sections.setAttribute("data-pagelet-reading-action", "sections");
        sections.setAttribute("aria-haspopup", "menu");
        const sectionsLabel = pageletT("pagelet.reading.sections.ariaLabel", this.locale);
        sections.setAttribute("aria-label", sectionsLabel);
        sections.title = sectionsLabel;
        setIcon(sections, "list");
        sections.addEventListener("click", (event) => {
            if (this.reading === reading) this.openReadingSectionsMenu(event);
        });
        this.readingSectionButtonEl = sections;

        const discuss = el("button", "clickable-icon pa-pagelet-reading-icon-button pa-pagelet-reading-discuss-button");
        discuss.setAttribute("type", "button");
        discuss.setAttribute("data-pagelet-reading-action", "discuss");
        const discussLabel = pageletT("pagelet.detail.agentInsight.discuss", this.locale);
        discuss.setAttribute("aria-label", discussLabel);
        discuss.title = discussLabel;
        setIcon(discuss, "message-circle");
        discuss.addEventListener("click", () => {
            if (this.reading !== reading) return;
            const candidate = this.selectedReading;
            if (candidate) void this.discussReading(candidate);
        });
        this.readingDiscussButtonEl = discuss;

        const more = el("button", "clickable-icon pa-pagelet-reading-icon-button");
        more.setAttribute("type", "button");
        more.setAttribute("data-pagelet-reading-action", "more");
        const moreLabel = pageletT("pagelet.reading.moreActions", this.locale);
        more.setAttribute("aria-haspopup", "menu");
        more.setAttribute("aria-label", moreLabel);
        more.title = moreLabel;
        setIcon(more, "ellipsis");
        more.addEventListener("click", (event) => this.openReadingActionsMenu(event, reading));

        actionGroup.appendChild(source);
        actionGroup.appendChild(sections);
        actionGroup.appendChild(discuss);
        actionGroup.appendChild(more);

        toolbar.appendChild(pagination);
        toolbar.appendChild(unread);
        toolbar.appendChild(progress);
        toolbar.appendChild(stop);
        toolbar.appendChild(actionGroup);
        header.appendChild(toolbar);
        navigation.appendChild(header);

        this.readingActionsRowEl = header;
        this.readingEmptyActionsEl = el("div", "pa-pagelet-reading-empty-actions");
        this.readingEmptyActionsEl.setAttribute("hidden", "");
        navigation.appendChild(this.readingEmptyActionsEl);

        navigation.addEventListener("keydown", (event) => {
            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
            const target = event.target as HTMLElement | null;
            if (!target?.closest(".pa-pagelet-reading-header-actions")) return;
            event.preventDefault();
            if (this.reading === reading) {
                this.selectAdjacentReading(event.key === "ArrowLeft" ? -1 : 1);
            }
        });

        this.readingNavigationEl = navigation;
        return navigation;
    }

    private rememberReadingPosition(): void {
        if (!this.reading || !this.selectedReading || !this.bodyEl
            || this.selectedReading.staleStatus === "boundary-changed") return;
        this.readingPosition?.capture();
        const position = this.lastPosition;
        this.reading.positions = { ...this.reading.positions, [this.selectedReading.id]: position };
        this.reading.onPositionChange(this.selectedReading.id, position);
    }

    private releaseReading(): void {
        this.rememberReadingPosition();
        this.rootEl?.classList.remove("pa-pagelet-tab--reading");
        this.readingUnsubscribe?.();
        this.readingUnsubscribe = null;
        this.readingAction?.abort();
        this.readingAction = null;
        this.readingHandoffPending = false;
        this.readingValidation?.abort();
        this.readingValidation = null;
        this.readingValidationTask = null;
        this.readingNavigationEl?.remove();
        this.readingNavigationEl = null;
        this.readingActionsRowEl = null;
        this.readingToolbarEl = null;
        this.readingPaginationEl = null;
        this.readingActionGroupEl = null;
        this.readingEmptyActionsEl = null;
        this.readingSourceButtonEl = null;
        this.readingPreviousButtonEl = null;
        this.readingNextButtonEl = null;
        this.readingCountButtonEl = null;
        this.readingCountTextEl = null;
        this.readingSectionButtonEl = null;
        this.readingDiscussButtonEl = null;
        this.readingUnreadButtonEl = null;
        this.readingUnreadTextEl = null;
        this.readingStatusButtonEl = null;
        this.readingStatusEl = null;
        this.readingStatusTextEl = null;
        this.readingStopButtonEl = null;
        this.readingOpenedKeys.clear();
        this.pendingReadingSelection = undefined;
        this.reading = null;
        this.selectedReading = null;
        this.readingMessage = "";
        this.readingUnavailable = false;
    }

    private renderSelectedReading(): void {
        if (!this.bodyEl || !this.reading) return;
        const candidate = this.selectedReading;
        const body = this.bodyEl;
        if (!candidate || candidate.staleStatus === 'boundary-changed') {
            this.readingPosition?.cancelRestore();
            this.disposeNativeBodies();
            clearChildren(body);
            this.renderReadingSectionNavigation();
            return;
        }
        const position: PageletReadingPosition = this.reading.positions[candidate.id]
            ?? { scrollTop: 0, sourcesExpanded: [] };
        const findings: PageletFinding[] = candidate.sourceRefs.map((source, index) => ({
            title: index === 0 ? candidate.title : source.title ?? source.path,
            description: index === 0 ? candidate.body : source.path,
            sourceFile: source.path,
            ...(index === 0 ? { insightText: candidate.body } : {}),
        }));
        if (findings.length === 0) {
            findings.push({
                title: candidate.title,
                description: candidate.body,
                insightText: candidate.body,
            });
        }
        if (this.nativeEntity === `candidate:${candidate.id}` && this.nativeBodies.length) {
            this.nativeBodies[0].update(candidate.body, this.reading.anchorPath);
            // The same candidate can arrive with updated or revoked source refs
            // while its Markdown stays byte-identical; do not keep the old mapping.
            this.nativeBodies[0].refresh();
            updatePageletDiscovery(body, findings, this.locale, { sourcePath: this.reading.anchorPath,
                onConnectionNodeClick: this.options.onSourcePathClick,
                onSourceDisclosureChange: () => this.readingPosition?.capture() });
            this.readingPosition?.notifyLayout();
            return;
        }
        this.readingPosition?.cancelRestore();
        this.disposeNativeBodies();
        clearChildren(body);
        this.nativeEntity = `candidate:${candidate.id}`;
        renderDiscoveryLayout(body, findings, undefined, this.locale, {
            sourcePath: this.reading.anchorPath,
            onConnectionNodeClick: this.options.onSourcePathClick,
            onSourceDisclosureChange: () => this.readingPosition?.capture(),
            reading: true,
            renderNativeMarkdown: (host, markdown) => this.mountNativeBody(
                host, markdown, this.reading?.anchorPath ?? '', buffer => this.decorateReadingSourceLinks(buffer)),
        });
        restorePageletReadingPosition(body, position);
        this.lastPosition = position;
        this.restorePosition(pageletReadingSnapshot(position));
        this.renderReadingSectionNavigation();
    }

    private syncReadingImage(candidate: PageletAgentDeliveryCandidate): void {
        if (!this.options.isAttachmentAllowed) return;
        const content = this.bodyEl?.querySelector<HTMLElement>(".pa-pagelet-reading-content");
        if (!content) return;
        const previous = content.querySelector<HTMLImageElement>(".pa-pagelet-reading-image");
        const image = createReadingImage(
            this.options.app, content.ownerDocument, this.reading?.anchorPath,
            candidate.sourceRefs.map(source => source.path), candidate.body, this.options.isAttachmentAllowed,
        );
        if (previous && previous.src === image?.src) return;
        previous?.remove();
        if (!image) return;
        image.addEventListener("load", () => this.readingPosition?.notifyLayout(), { once: true });
        content.insertBefore(image, content.querySelector(".pa-pagelet-detail-timeline-insight"));
    }

    private refreshReadingNavigation(): void {
        const reading = this.reading;
        if (!reading || !this.readingNavigationEl || !this.readingActionsRowEl || !this.readingEmptyActionsEl) return;
        reading.candidates = reading.candidates.filter(candidate => candidate.staleStatus !== "boundary-changed");
        const controls = reading.getReadingControls();

        const candidate = this.selectedReading;
        if (!candidate || candidate.staleStatus === "boundary-changed" || !reading.candidates.length) {
            this.renderReadingEmptyActions(reading, controls);
            return;
        }

        this.readingActionsRowEl.removeAttribute("hidden");
        this.readingEmptyActionsEl.setAttribute("hidden", "");
        if (this.readingSourceButtonEl) this.readingSourceButtonEl.disabled = !reading.anchorPath;
        this.refreshReadingChrome(controls);
        this.renderReadingSectionNavigation();
    }

    private refreshReadingChrome(controls?: PageletReadingControls): void {
        const reading = this.reading;
        if (!reading) return;
        const currentControls = controls ?? reading.getReadingControls();
        this.syncReadingStatus(currentControls);
        this.syncReadingUnread(reading, currentControls);
        this.syncReadingStop(currentControls);
        this.syncReadingPagination(reading);
        this.syncReadingDiscuss();
        this.placeReadingChrome();
    }

    private syncReadingPagination(reading: PageletDetailReadingPayload): void {
        const candidate = this.selectedReading;
        const candidates = this.readingPages(reading);
        const index = candidate
            ? candidates.findIndex(item => item.id === candidate.id) : -1;
        const currentIndex = index + 1;
        const total = candidates.length;
        const showPagination = index >= 0 && total > 1;
        if (this.readingPaginationEl) this.readingPaginationEl.hidden = !showPagination;
        if (this.readingPreviousButtonEl) {
            this.readingPreviousButtonEl.hidden = !showPagination;
            this.readingPreviousButtonEl.disabled = index <= 0;
        }
        if (this.readingNextButtonEl) {
            this.readingNextButtonEl.hidden = !showPagination;
            this.readingNextButtonEl.disabled = index < 0 || index >= total - 1;
        }
        if (this.readingCountButtonEl && this.readingCountTextEl) {
            this.readingCountButtonEl.hidden = !showPagination;
            const countLabel = `${currentIndex}/${total}`;
            const countAriaLabel = pageletT("pagelet.reading.candidateCount", this.locale, {
                current: currentIndex,
                total,
            });
            this.readingCountTextEl.textContent = countLabel;
            this.readingCountButtonEl.setAttribute("aria-label", countAriaLabel);
            this.readingCountButtonEl.title = countAriaLabel;
        }
    }

    private syncReadingDiscuss(): void {
        if (this.readingDiscussButtonEl) {
            const candidate = this.selectedReading;
            this.readingDiscussButtonEl.disabled = this.readingUnavailable
                || this.readingAction !== null
                || !candidate
                || candidate.staleStatus === "stale";
        }
    }

    private syncReadingStatus(controls: PageletReadingControls): void {
        if (!this.readingStatusEl) return;
        const partial = this.selectedReading?.pageletAgent.runIncomplete
            ? pageletT("pagelet.deepDiscover.partialResults", this.locale) : "";
        const busy = controls.busy === true || Boolean(controls.actions?.some(action => action.busy));
        const parts: string[] = [];
        if (this.readingMessage) parts.push(this.readingMessage);
        const retained = controls.retainedCount;
        let quiet = false;
        if (controls.stopped) {
            quiet = true;
            parts.push(controls.retentionFailed
                ? pageletT("pagelet.reading.stoppedRetentionFailed", this.locale)
                : retained !== undefined && retained > 0
                    ? pageletT("pagelet.reading.stoppedRetained", this.locale, { count: retained })
                    : retained === 0
                        ? pageletT("pagelet.reading.stoppedEmpty", this.locale)
                        : pageletT("pagelet.reading.stopped", this.locale));
        } else if (controls.retentionFailed) {
            quiet = true;
            parts.push(pageletT("pagelet.reading.retentionFailed", this.locale));
        } else {
            const newResultsLabel = pageletT("pagelet.reading.newResults", this.locale);
            const controlLabel = (typeof controls.label === "string" ? controls.label : "")
                .split(newResultsLabel).join(" ").replace(/\s+/g, " ").trim();
            if (controlLabel) parts.push(controlLabel);
            if (retained !== undefined && retained > 0) {
                parts.push(pageletT("pagelet.reading.retained", this.locale, { count: retained }));
                quiet = !busy;
            }
        }
        if (partial && !parts.includes(partial) && !controls.stopped) parts.push(partial);
        if (busy && parts.length === 0) parts.push(pageletT("pagelet.reading.exploring", this.locale));
        const status = parts.filter(Boolean).join(" ");
        if (this.readingStatusEl) {
            if (this.readingStatusTextEl) this.readingStatusTextEl.textContent = status;
            else this.readingStatusEl.textContent = status;
            if (busy) this.readingStatusEl.setAttribute("data-busy", "true");
            else this.readingStatusEl.removeAttribute("data-busy");
            this.readingStatusEl.toggleAttribute("data-quiet", quiet);
            this.readingStatusEl.title = status;
            if (status) this.readingStatusEl.removeAttribute("hidden");
            else this.readingStatusEl.setAttribute("hidden", "");
        }
        if (this.readingStatusButtonEl) {
            this.readingStatusButtonEl.hidden = !status;
            if (busy) this.readingStatusButtonEl.setAttribute("data-busy", "true");
            else this.readingStatusButtonEl.removeAttribute("data-busy");
            const label = status || pageletT("pagelet.reading.progress.ariaLabel", this.locale);
            this.readingStatusButtonEl.setAttribute("aria-label", label);
            this.readingStatusButtonEl.title = label;
        }
    }

    private syncReadingUnread(reading: PageletDetailReadingPayload, controls?: PageletReadingControls): void {
        const unread = this.readingUnreadCandidates(reading, controls);
        const count = unread.length;
        const entryLabel = pageletT("pagelet.reading.showNew", this.locale);
        if (this.readingUnreadButtonEl) {
            this.readingUnreadButtonEl.hidden = count === 0;
            this.readingUnreadButtonEl.setAttribute("data-unread-count", String(count));
            this.readingUnreadButtonEl.setAttribute("data-short-label",
                pageletT("pagelet.reading.unreadShort", this.locale, { count }));
            this.readingUnreadButtonEl.setAttribute("aria-label", `${entryLabel} (${count})`);
            this.readingUnreadButtonEl.title = `${entryLabel} (${count})`;
        }
        if (this.readingUnreadTextEl) {
            this.readingUnreadTextEl.textContent = count > 0
                ? pageletT("pagelet.reading.unread", this.locale, { count }) : "";
        }
    }

    private syncReadingStop(controls: PageletReadingControls): void {
        if (this.readingStopButtonEl) {
            this.readingStopButtonEl.hidden = !(controls.stop && controls.stopped !== true);
        }
    }

    private latestReadingCandidates(reading: PageletDetailReadingPayload): PageletAgentDeliveryCandidate[] {
        return reading.getLatestCandidates().filter(candidate => candidate.staleStatus !== "boundary-changed");
    }

    private readingPages(reading: PageletDetailReadingPayload): readonly PageletAgentDeliveryCandidate[] {
        const selected = this.selectedReading;
        const latest = this.latestReadingCandidates(reading);
        // Append new pages only while the current edition is still part of this delivery.
        return selected && latest.some(item => item.id === selected.id && item.preparedAt === selected.preparedAt)
            ? latest : reading.candidates;
    }

    private readingUnreadCandidates(
        reading: PageletDetailReadingPayload,
        controls?: PageletReadingControls,
    ): PageletAgentDeliveryCandidate[] {
        const latest = this.latestReadingCandidates(reading);
        const unreadIds = (controls ?? reading.getReadingControls()).unreadIds;
        if (unreadIds) {
            const ids = new Set(unreadIds);
            return latest.filter(candidate => ids.has(candidate.id)
                && !this.readingOpenedKeys.has(`${candidate.id}:${candidate.preparedAt}`));
        }
        return latest.filter(candidate => !reading.candidates.some(current => current.id === candidate.id
            && current.preparedAt === candidate.preparedAt));
    }

    private openEarliestUnread(reading: PageletDetailReadingPayload): void {
        if (this.reading !== reading) return;
        const candidate = this.readingUnreadCandidates(reading)[0];
        if (!candidate) return;
        void this.selectReading(candidate, this.latestReadingCandidates(reading));
    }

    private openReadingProgressMenu(event: MouseEvent, reading: PageletDetailReadingPayload): void {
        if (this.reading !== reading) return;
        const status = (this.readingStatusTextEl?.textContent ?? "").trim();
        if (!status) return;
        const menu = new Menu();
        menu.addItem(item => {
            item.setTitle(status);
            item.setDisabled(true);
        });
        menu.showAtMouseEvent(event);
    }

    private placeReadingChrome(): void {
        const emptyState = this.readingActionsRowEl?.getAttribute("hidden") !== null;
        if (emptyState) {
            const hasChrome = Boolean(this.readingStatusTextEl?.textContent)
                || Boolean(this.readingUnreadButtonEl && !this.readingUnreadButtonEl.hidden)
                || Boolean(this.readingStopButtonEl && !this.readingStopButtonEl.hidden);
            if (this.readingEmptyActionsEl && hasChrome) this.readingEmptyActionsEl.removeAttribute("hidden");
            this.placeReadingChromeInEmptyActions();
            return;
        }
        this.placeReadingChromeInHeader();
    }

    private placeReadingChromeInHeader(): void {
        const toolbar = this.readingToolbarEl;
        const statusButton = this.readingStatusButtonEl;
        if (!toolbar || !statusButton) return;
        if (this.readingStatusEl && this.readingStatusEl.parentElement !== statusButton) {
            statusButton.appendChild(this.readingStatusEl);
        }
        if (this.readingUnreadButtonEl && this.readingUnreadButtonEl.parentElement !== toolbar) {
            toolbar.insertBefore(this.readingUnreadButtonEl, statusButton);
        }
        if (this.readingStopButtonEl && this.readingStopButtonEl.parentElement !== toolbar) {
            toolbar.insertBefore(this.readingStopButtonEl, this.readingActionGroupEl);
        }
    }

    private placeReadingChromeInEmptyActions(): void {
        const host = this.readingEmptyActionsEl;
        if (!host) return;
        if (this.readingStatusEl && this.readingStatusEl.parentElement !== host) {
            host.insertBefore(this.readingStatusEl, host.firstChild);
        }
        const unread = this.readingUnreadButtonEl;
        if (unread && !unread.hidden && unread.parentElement !== host) {
            const firstAction = host.querySelector(".pa-pagelet-reading-action-button");
            if (firstAction) host.insertBefore(unread, firstAction);
            else host.appendChild(unread);
        }
        const stop = this.readingStopButtonEl;
        if (stop && !stop.hidden && stop.parentElement !== host) {
            const firstAction = host.querySelector(".pa-pagelet-reading-action-button");
            if (firstAction) host.insertBefore(stop, firstAction);
            else host.appendChild(stop);
        }
    }

    private selectAdjacentReading(direction: -1 | 1): void {
        const reading = this.reading;
        if (!reading || !this.selectedReading) return;
        const candidates = this.readingPages(reading);
        const index = candidates.findIndex(candidate => candidate.id === this.selectedReading?.id);
        if (index < 0) return;
        const next = candidates[index + direction];
        if (next) void this.selectReading(next, candidates === reading.candidates ? undefined : candidates);
    }

    private openReadingActionsMenu(event: MouseEvent, reading: PageletDetailReadingPayload): void {
        if (this.reading !== reading) return;
        const candidate = this.selectedReading;
        if (!candidate || !reading) return;
        const actions = this.readingMenuActions(candidate);
        const controlActions = reading.getReadingControls().actions ?? [];
        const overflow = this.readingOverflowActions(event);
        if (actions.length === 0 && controlActions.length === 0 && overflow.length === 0) return;

        const menu = new Menu();
        for (const action of overflow) {
            menu.addItem((item) => {
                item.setTitle(action.label);
                item.setIcon(action.icon);
                item.onClick(() => {
                    if (this.reading === reading) action.callback();
                });
            });
        }
        for (const action of controlActions) {
            menu.addItem((item) => {
                item.setTitle(action.label);
                if (action.disabled === true || action.busy === true) item.setDisabled(true);
                else item.onClick(() => action.callback());
            });
        }
        if ((overflow.length > 0 || controlActions.length > 0) && actions.length > 0) menu.addSeparator();
        for (const action of actions) {
            menu.addItem((item) => {
                item.setTitle(action.label);
                item.setIcon(action.icon);
                if (action.disabled) item.setDisabled(true);
                else item.onClick(() => { void action.callback(); });
            });
        }
        menu.showAtMouseEvent(event);
    }

    private readingOverflowActions(event: MouseEvent): Array<{ label: string; icon: string; callback: () => void }> {
        const result: Array<{ label: string; icon: string; callback: () => void }> = [];
        if (this.inReadingOverflow(this.readingSourceButtonEl)) {
            result.push({
                label: pageletT("pagelet.detail.reviewQueue.openSource", this.locale),
                icon: "book-open",
                callback: () => this.openReadingSources(),
            });
        }
        if (this.inReadingOverflow(this.readingSectionButtonEl)) {
            result.push({
                label: pageletT("pagelet.reading.sections.ariaLabel", this.locale),
                icon: "list",
                callback: () => this.openReadingSectionsMenu(event),
            });
        }
        if (this.inReadingOverflow(this.readingDiscussButtonEl)) {
            result.push({
                label: pageletT("pagelet.detail.agentInsight.discuss", this.locale),
                icon: "message-circle",
                callback: () => {
                    const candidate = this.selectedReading;
                    if (candidate) void this.discussReading(candidate);
                },
            });
        }
        return result;
    }

    private inReadingOverflow(button: HTMLButtonElement | null): boolean {
        return Boolean(button && !button.disabled && (button.hidden || button.getClientRects?.().length === 0));
    }

    private renderReadingEmptyActions(
        reading: PageletDetailReadingPayload,
        controls: PageletReadingControls,
    ): void {
        const host = this.readingEmptyActionsEl;
        if (!host) return;
        this.syncReadingStatus(controls);
        clearChildren(host);
        this.readingActionsRowEl?.setAttribute("hidden", "");
        this.syncReadingUnread(reading, controls);
        this.syncReadingStop(controls);
        if (this.readingStatusEl) host.appendChild(this.readingStatusEl);
        if (this.readingUnreadButtonEl && !this.readingUnreadButtonEl.hidden) host.appendChild(this.readingUnreadButtonEl);
        if (this.readingStopButtonEl && !this.readingStopButtonEl.hidden) host.appendChild(this.readingStopButtonEl);
        const actions = controls.actions ?? [];
        for (const action of actions) {
            const button = el("button", "pa-pagelet-reading-action-button", action.label);
            button.setAttribute("type", "button");
            button.disabled = action.disabled === true || action.busy === true;
            if (action.description) button.title = action.description;
            if (action.busy) button.setAttribute("aria-busy", "true");
            button.addEventListener("click", () => { if (!button.disabled) action.callback(); });
            host.appendChild(button);
        }
        const hasContent = Boolean(this.readingStatusEl?.textContent)
            || Boolean(this.readingUnreadButtonEl && !this.readingUnreadButtonEl.hidden)
            || Boolean(this.readingStopButtonEl && !this.readingStopButtonEl.hidden)
            || actions.length > 0;
        host.toggleAttribute("hidden", !hasContent);
    }

    private openReadingCandidatesMenu(event: MouseEvent, reading: PageletDetailReadingPayload): void {
        if (this.reading !== reading) return;
        const candidates = this.readingPages(reading);
        if (candidates.length === 0) return;
        const unread = this.readingUnreadCandidates(reading);
        const selectedId = this.selectedReading?.id;
        const menu = new Menu();
        for (const candidate of candidates) {
            menu.addItem((item) => {
                const isUnread = unread.some(item => item.id === candidate.id && item.preparedAt === candidate.preparedAt);
                item.setTitle(isUnread ? `● ${candidate.title}` : candidate.title);
                item.setChecked(candidate.id === selectedId);
                item.onClick(() => {
                    if (this.reading !== reading) return;
                    void this.selectReading(candidate, candidates === reading.candidates ? undefined : candidates);
                });
            });
        }
        menu.showAtMouseEvent(event);
    }

    private openReadingSectionsMenu(event: MouseEvent): void {
        const body = this.bodyEl;
        if (!body) return;
        const headings = Array.from(body.querySelectorAll<HTMLElement>("h1, h2, h3"))
            .filter(heading => (heading.textContent ?? "").trim().length > 0);
        if (headings.length <= 1) return;

        const bodyTop = body.getBoundingClientRect().top;
        let current = headings[0];
        for (const heading of headings) {
            if (heading.getBoundingClientRect().top - bodyTop <= 112) current = heading;
        }
        const menu = new Menu();
        headings.forEach((heading) => {
            if (!heading.id) heading.id = `pa-pagelet-reading-section-${++tabLabelSequence}`;
            const label = (heading.textContent ?? "").trim();
            menu.addItem((item) => {
                item.setTitle(label);
                item.setChecked(heading === current);
                item.onClick(() => this.scrollTabNavTarget(heading));
            });
        });
        menu.showAtMouseEvent(event);
    }

    private openReadingSources(): void {
        const section = this.bodyEl?.querySelector<HTMLElement>(".pa-pagelet-detail-source-section");
        if (section) {
            const toggle = section.querySelector<HTMLButtonElement>(".pa-pagelet-detail-source-toggle");
            if (toggle && toggle.getAttribute("aria-expanded") !== "true") toggle.click();
            this.scrollTabNavTarget(section);
            return;
        }
        const path = this.reading?.anchorPath;
        if (path) this.options.onSourcePathClick?.(path);
    }

    private renderReadingSectionNavigation(): void {
        const button = this.readingSectionButtonEl;
        if (!button || !this.bodyEl) return;
        const headings = Array.from(this.bodyEl.querySelectorAll("h1, h2, h3"))
            .filter(heading => (heading.textContent ?? "").trim().length > 0);
        button.disabled = headings.length <= 1;
    }

    private acknowledgeDisplayedReading(reading: PageletDetailReadingPayload, candidate: PageletAgentDeliveryCandidate): void {
        const pending = this.pendingReadingSelection;
        if (!pending || !this.ui.getState().viewVisible || this.options.isViewDisplayed?.() === false) return;
        this.pendingReadingSelection = undefined;
        this.readingOpenedKeys.add(`${candidate.id}:${candidate.preparedAt}`);
        if (pending.candidates) reading.onSelect(candidate, pending.candidates);
        else reading.onSelect(candidate);
    }

    private async validateDisplayedReading(): Promise<boolean> {
        const reading = this.reading;
        const candidate = this.selectedReading;
        if (!reading || !candidate) return false;
        if (this.readingValidation && this.readingValidationTask
            && !this.readingValidation.signal.aborted
            && this.reading === reading
            && this.selectedReading === candidate) return this.readingValidationTask;
        this.readingValidation?.abort();
        const controller = new AbortController();
        this.readingValidation = controller;
        const validation = (async () => {
            let valid = false;
            try {
                valid = await reading.validate(candidate, controller.signal);
            } catch { /* Source validation is unavailable. */ }
            if (controller.signal.aborted || this.reading !== reading || this.selectedReading !== candidate) return false;
            this.readingValidation = null;
            this.readingValidationTask = null;
            if (valid) {
                candidate.staleStatus = "fresh";
                this.syncReadingImage(candidate);
                this.acknowledgeDisplayedReading(reading, candidate);
                if (this.readingUnavailable) {
                    this.readingUnavailable = false;
                    this.readingMessage = "";
                    this.nativeBodies[0]?.refresh();
                    this.refreshReadingNavigation();
                }
                return true;
            }
            this.markDisplayedReadingStale();
            return false;
        })();
        this.readingValidationTask = validation;
        return validation;
    }

    private readingMenuActions(candidate: PageletAgentDeliveryCandidate): Array<{
        label: string;
        icon: string;
        disabled?: boolean;
        callback: () => void | Promise<void>;
    }> {
        const actions = this.currentOptions.extra?.actions;
        const invalid = this.readingUnavailable
            || candidate.staleStatus === "stale"
            || candidate.staleStatus === "boundary-changed";
        const result: Array<{
            label: string;
            icon: string;
            disabled?: boolean;
            callback: () => void | Promise<void>;
        }> = [];

        if (actions?.onSaveAsReviewNote) {
            result.push({
                label: pageletT("pagelet.detail.save", this.locale),
                icon: "file-plus",
                disabled: invalid,
                callback: () => this.saveValidatedReadingCandidate(candidate),
            });
        }
        if (actions?.onShareAsCard) {
            result.push({
                label: pageletT("pagelet.detail.action.shareCard", this.locale),
                icon: "image",
                disabled: invalid,
                callback: () => this.shareValidatedReadingCandidate(candidate),
            });
        }
        if (actions?.onToggleHints) {
            result.push({
                label: pageletT("pagelet.command.toggleHints", this.locale),
                icon: "lightbulb",
                callback: () => actions.onToggleHints?.(),
            });
        }
        return result;
    }

    private async buildValidatedReadingFinding(
        candidate: PageletAgentDeliveryCandidate,
    ): Promise<PageletFinding | null> {
        const reading = this.reading;
        if (!reading || this.disposed || this.selectedReading !== candidate || this.readingAction) return null;
        const controller = new AbortController();
        this.readingAction = controller;
        let valid = false;
        try {
            valid = await reading.validate(candidate, controller.signal, "action");
        } catch { /* Source validation is unavailable. */ }
        if (controller.signal.aborted || this.disposed || this.reading !== reading
            || this.selectedReading !== candidate) return null;
        if (this.readingAction === controller) this.readingAction = null;
        if (!valid) {
            this.reportReadingActionUnavailable(candidate);
            return null;
        }
        this.refreshReadingNavigation();
        return {
            title: candidate.title,
            description: candidate.body,
            sourceFile: reading.anchorPath,
        };
    }

    /** A strict save/share/discuss rejection keeps the body readable; only the action is refused. */
    private reportReadingActionUnavailable(candidate: PageletAgentDeliveryCandidate): void {
        if (candidate.staleStatus === "boundary-changed") {
            this.markDisplayedReadingStale();
            return;
        }
        this.readingMessage = pageletT("pagelet.reading.actionUnavailable", this.locale);
        this.refreshReadingNavigation();
    }

    private async saveValidatedReadingCandidate(candidate: PageletAgentDeliveryCandidate): Promise<void> {
        const finding = await this.buildValidatedReadingFinding(candidate);
        if (!finding) return;
        try {
            await this.currentOptions.extra?.actions?.onSaveAsReviewNote?.([finding]);
        } catch (error) {
            console.error("Pagelet reading save failed", error);
        }
    }

    private async shareValidatedReadingCandidate(candidate: PageletAgentDeliveryCandidate): Promise<void> {
        const finding = await this.buildValidatedReadingFinding(candidate);
        if (!finding) return;
        this.currentOptions.extra?.actions?.onShareAsCard?.({ findings: [finding] });
    }

    private markDisplayedReadingStale(): void {
        const candidate = this.selectedReading;
        if (!candidate) return;
        this.readingUnavailable = true;
        const boundaryChanged = candidate.staleStatus === "boundary-changed";
        if (!boundaryChanged) candidate.staleStatus = "stale";
        this.readingMessage = pageletT(boundaryChanged ? "pagelet.deepDiscover.boundaryDenied" : "pagelet.reading.stale", this.locale);
        if (this.readingHandoffPending) {
            this.readingAction?.abort();
            this.readingAction = null;
            this.readingHandoffPending = false;
        }
        if (boundaryChanged) this.renderSelectedReading();
        else {
            this.bodyEl?.querySelector(".pa-pagelet-reading-image")?.remove();
            this.nativeBodies[0]?.refresh();
        }
        this.refreshReadingNavigation();
    }

    private findExactReadingCandidate(target: PageletReadingTarget): PageletAgentDeliveryCandidate | null {
        const reading = this.reading;
        if (!reading) return null;
        const matches = (candidate: PageletAgentDeliveryCandidate): boolean => (
            reading.anchorPath === target.anchorPath
            && candidate.id === target.candidateId
            && candidate.pageletAgent.handoff.id === target.candidateId
            && candidate.pageletAgent.handoff.anchor.path === target.anchorPath
            && candidate.pageletAgent.handoff.bodyHash === target.bodyHash
        );
        return reading.candidates.find(matches)
            ?? this.latestReadingCandidates(reading).find(matches)
            ?? null;
    }

    private async selectReading(
        candidate: PageletAgentDeliveryCandidate,
        candidates?: readonly PageletAgentDeliveryCandidate[],
    ): Promise<boolean> {
        const reading = this.reading;
        if (!reading || this.disposed) return false;
        this.readingAction?.abort();
        this.readingHandoffPending = false;
        const controller = new AbortController();
        this.readingAction = controller;
        let valid = false;
        try { valid = await reading.validate(candidate, controller.signal); } catch { /* Keep the current reading on validation failure. */ }
        if (controller.signal.aborted || this.reading !== reading) return false;
        this.readingAction = null;
        if (!valid && (candidate.staleStatus === "boundary-changed" || candidates)) {
            this.readingMessage = pageletT("pagelet.deepDiscover.stale", this.locale);
            this.refreshReadingNavigation();
            return false;
        }
        this.rememberReadingPosition();
        this.readingValidation?.abort();
        this.readingValidation = null;
        if (candidates) reading.candidates = candidates;
        this.selectedReading = candidate;
        reading.selectedId = candidate.id;
        this.readingMessage = valid ? "" : pageletT("pagelet.reading.stale", this.locale);
        this.readingUnavailable = !valid;
        if (!valid) candidate.staleStatus = "stale";
        this.pendingReadingSelection = { candidates };
        this.renderSelectedReading();
        if (valid) {
            this.syncReadingImage(candidate);
            this.acknowledgeDisplayedReading(reading, candidate);
        }
        else this.bodyEl?.querySelector(".pa-pagelet-reading-image")?.remove();
        this.refreshReadingNavigation();
        return candidate.staleStatus !== "boundary-changed";
    }

    private async discussReading(candidate: PageletAgentDeliveryCandidate): Promise<void> {
        const reading = this.reading;
        if (!reading || this.disposed || this.selectedReading !== candidate || this.readingAction || this.readingUnavailable
            || candidate.staleStatus === "stale" || candidate.staleStatus === "boundary-changed") return;
        const controller = new AbortController();
        this.readingAction = controller;
        this.readingHandoffPending = true;
        this.readingMessage = pageletT("pagelet.detail.agentInsight.handoffOpening", this.locale);
        this.refreshReadingNavigation();
        try {
            const result = await reading.discuss(candidate, controller.signal);
            if (controller.signal.aborted || this.reading !== reading || this.selectedReading !== candidate) return;
            if (result.status === "invalid") {
                this.reportReadingActionUnavailable(candidate);
                return;
            }
            const key = result.status === "busy" ? "pagelet.detail.agentInsight.handoffBusy"
                : result.status === "draft-conflict" ? "pagelet.detail.agentInsight.handoffDraft"
                    : "pagelet.detail.agentInsight.handoffUnavailable";
            this.readingMessage = result.status === "prepared" ? "" : pageletT(key, this.locale);
        } catch {
            if (!controller.signal.aborted && this.reading === reading && this.selectedReading === candidate) {
                this.readingMessage = pageletT("pagelet.detail.agentInsight.handoffUnavailable", this.locale);
            }
        } finally {
            if (this.readingAction === controller) {
                this.readingAction = null;
                this.readingHandoffPending = false;
                this.refreshReadingNavigation();
            }
        }
    }

    private renderContextPagerContent(contextPager: ContextPagerState | undefined): boolean {
        if (!this.bodyEl || !contextPager) return false;
        const section = el("div", "pa-pagelet-tab-section pa-pagelet-tab-context-pager");
        section.appendChild(el("h2", undefined, pageletT("pagelet.detail.contextPager.usedSources", this.locale)));
        const skipped = contextPager.summary.skippedSourceCount
            + contextPager.summary.droppedMemoryCount
            + contextPager.summary.skippedScopeCount;
        section.appendChild(el("p", "pa-pagelet-tab-review-queue-summary",
            pageletT("pagelet.detail.contextPager.summary", this.locale, {
                sources: contextPager.summary.usedSourceCount,
                memories: contextPager.summary.usedMemoryCount,
                skipped,
            })));

        const appendList = (label: string, items: string[]): void => {
            if (items.length === 0) return;
            const group = el("div", "pa-pagelet-tab-review-queue-group");
            group.appendChild(el("h3", undefined, label));
            const card = el("div", "pa-pagelet-tab-insight-card");
            const list = el("ul", "pa-pagelet-tab-context-pager-list");
            for (const item of items) {
                const row = el("li");
                row.textContent = item;
                list.appendChild(row);
            }
            card.appendChild(list);
            group.appendChild(card);
            section.appendChild(group);
        };

        appendList(
            pageletT("pagelet.detail.contextPager.usedSources", this.locale),
            contextPager.usedSources.map((item) => item.label ?? item.path),
        );
        appendList(
            pageletT("pagelet.detail.contextPager.skippedSources", this.locale),
            contextPager.skippedSources.map((item) =>
                `${item.label ?? item.path} · ${item.reason ?? pageletT("pagelet.detail.contextPager.reason.notUsed", this.locale)}`),
        );
        appendList(
            pageletT("pagelet.detail.contextPager.usedMemories", this.locale),
            contextPager.usedMemories.map((item) => item.label ?? item.id),
        );
        appendList(
            pageletT("pagelet.detail.contextPager.droppedMemories", this.locale),
            contextPager.droppedMemories.map((item) =>
                `${item.label ?? item.id} · ${item.reason ?? pageletT("pagelet.detail.contextPager.reason.notUsed", this.locale)}`),
        );

        this.bodyEl.appendChild(section);
        return true;
    }

    private renderContextPagerAsDetails(contextPager: ContextPagerState | undefined): boolean {
        if (!this.bodyEl || !contextPager) return false;
        const details = el("details", "pa-pagelet-tab-context-pager-details");
        const summary = el("summary");
        summary.textContent = pageletT("pagelet.detail.contextPager.usedSources", this.locale);
        details.appendChild(summary);
        const wrapper = el("div");
        const saved = this.bodyEl;
        this.bodyEl = wrapper;
        this.renderContextPagerContent(contextPager);
        this.bodyEl = saved;
        details.appendChild(wrapper);
        this.bodyEl.appendChild(details);
        return true;
    }

    private renderSavedInsightContent(savedInsights: DetailExtra["savedInsights"], placeAfterRenderedSections = false): boolean {
        if (!this.bodyEl || !savedInsights?.items.length) { this.disposeSavedList(); return false; }
        this.savedInsights = savedInsights;
        if (!this.savedSection) {
            this.savedSection = el('div', 'pa-pagelet-tab-section pa-pagelet-tab-saved-insights');
            this.savedSection.appendChild(el('h2'));
            this.savedSection.appendChild(el('p', 'pa-pagelet-tab-review-queue-summary'));
            this.savedListHost = el('div');
            this.savedSection.appendChild(this.savedListHost);
        }
        this.savedSection.classList.remove('pa-pagelet-tab-section--hidden');
        this.savedSection.querySelector('h2')!.textContent = pageletT('pagelet.tab.savedInsights.title', this.locale);
        this.savedSection.querySelector('p')!.textContent = pageletT('pagelet.tab.savedInsights.summary', this.locale, { count: savedInsights.totalCount });
        if (this.savedSection.parentElement !== this.bodyEl) this.bodyEl.appendChild(this.savedSection);
        else if (placeAfterRenderedSections) {
            // Keep the live React host connected; only move newly built preceding sections.
            for (const child of Array.from(this.bodyEl.children)) {
                if (child !== this.savedSection) this.bodyEl.insertBefore(child, this.savedSection);
            }
        }
        return true;
    }

    private renderMemoryGovernance(data: DetailExtra['memoryGovernance']): boolean {
        return this.renderExtractedSection(data, value => new MemoryGovernanceSection(this.locale, value, {
            onConfirm: this.options.onConfirmMemoryCandidate,
            onDismiss: this.options.onDismissMemoryCandidate,
            onCorrect: this.options.onCorrect,
            onPauseUse: this.options.onPauseUse,
            onResumeUse: this.options.onResumeUse,
            onForget: this.options.onForget,
            onUndoRecentChange: this.options.onUndoRecentChange,
            onOpenSource: this.options.onOpenSource,
            onOpenMemorySettings: this.options.onOpenMemorySettings,
            isDigestDeferred: () => this.memoryDigestDeferred,
            onDeferDigest: () => { this.memoryDigestDeferred = true; },
        }, this.createSectionCallbacks(), this.memoryCandidateActionState));
    }

    private activateSavedList(): void {
        if (!this.savedListHost || !this.savedInsights || !this.bodyEl
            || this.savedSection?.classList.contains('pa-pagelet-tab-section--hidden')) {
            this.savedList?.notifyLayout();
            return;
        }
        const props = { items: this.savedInsights.items, locale: this.locale, scrollport: this.bodyEl,
            store: this.ui, isRestoring: () => this.readingPosition?.isRestoring() ?? false,
            onLayout: () => {
                this.readingPosition?.notifyLayout();
                if (this.ui.getState().savedInsightRestoreTargetId === null) {
                    this.readingPosition?.capture();
                }
            } };
        if (this.savedList) this.savedList.update(props);
        else this.savedList = mountSavedInsightList(this.savedListHost, props);
        this.savedList.notifyLayout();
    }

    private disposeSavedList(): void {
        this.savedList?.unmount();
        this.savedList = null;
        this.savedSection?.remove();
        this.savedSection = null;
        this.savedListHost = null;
        this.savedInsights = undefined;
        this.listPosition = null;
        this.ui.getState().setSavedInsightRestoreTargetId(null);
    }

    private restorePosition(snapshot: ReadingSnapshot): void {
        this.ui.getState().setSavedInsightRestoreTargetId(snapshot.anchorId?.startsWith('saved-insight:')
            ? snapshot.anchorId.slice('saved-insight:'.length) : null);
        this.readingPosition?.restore(snapshot);
        this.savedList?.notifyLayout();
    }

    private mountNativeBody(
        host: HTMLElement,
        markdown: string,
        sourcePath: string,
        decorate?: (host: HTMLElement) => void,
    ): HTMLElement {
        if (this.nativeEntity) host.setAttribute('data-pa-reading-id', this.nativeEntity);
        const native = new PageletNativeMarkdown(host, { app: this.options.app, locale: this.locale,
            visible: this.ui.getState().viewVisible, fallback: renderSimpleMarkdownPreview,
            decorate,
            onLayout: () => {
                this.renderReadingSectionNavigation();
                this.readingPosition?.notifyLayout();
                this.savedList?.notifyLayout();
            } });
        this.nativeBodies.push(native);
        native.update(markdown, sourcePath);
        return native.controls;
    }

    private decorateReadingSourceLinks(host: HTMLElement): void {
        const candidate = this.selectedReading;
        if (!candidate || candidate.staleStatus === "stale" || candidate.staleStatus === "boundary-changed") {
            decorateReadingSourceLinks(host, [], undefined);
            return;
        }
        const onSourcePathClick = this.options.onSourcePathClick;
        decorateReadingSourceLinks(host, candidate.sourceRefs,
            onSourcePathClick ? path => onSourcePathClick(path) : undefined);
    }

    private disposeNativeBodies(): void {
        for (const native of this.nativeBodies) native.dispose();
        this.nativeBodies = [];
        this.nativeEntity = null;
        this.summaryEntity = undefined;
    }

    private renderGraphDiscoveryContent(graphDiscovery: DetailExtra["graphDiscovery"]): boolean {
        if (!this.bodyEl || !graphDiscovery) return false;

        const section = el("div", "pa-pagelet-tab-section pa-pagelet-tab-graph-discovery");
        section.appendChild(el("h2", undefined, pageletT("pagelet.tab.graphDiscovery.title", this.locale)));
        section.appendChild(el("p", "pa-pagelet-tab-review-queue-summary",
            pageletT("pagelet.tab.graphDiscovery.summary", this.locale, {
                count: graphDiscovery.totalCount,
                skipped: graphDiscovery.skippedSourceCount,
            })));

        const overviewCard = el("div", "pa-pagelet-tab-insight-card pa-pagelet-tab-graph-overview-card");
        const tagRow = el("div", "pa-pagelet-tab-tag-row");
        tagRow.appendChild(el("span", "pa-pagelet-tab-muted", pageletT("pagelet.tab.graphDiscovery.previewOnly", this.locale)));
        overviewCard.appendChild(tagRow);
        section.appendChild(overviewCard);

        if (graphDiscovery.items.length === 0) {
            section.appendChild(renderEmptyCard(
                "pa-pagelet-tab-graph-empty", "pagelet.graphDiscovery.none", undefined, this.locale));
            this.bodyEl.appendChild(section);
            return true;
        }

        const group = el("div", "pa-pagelet-tab-review-queue-group pa-pagelet-tab-graph-items");
        group.appendChild(el("h3", undefined, pageletT("pagelet.tab.graphDiscovery.items", this.locale)));
        for (const item of graphDiscovery.items) {
            group.appendChild(this.renderGraphDiscoveryItem(item));
        }
        section.appendChild(group);
        this.bodyEl.appendChild(section);
        return true;
    }

    private renderGraphDiscoveryItem(item: GraphDiscoveryItem): HTMLElement {
        const cardEl = el("div", "pa-pagelet-tab-insight-card pa-pagelet-tab-graph-card");
        cardEl.appendChild(el("h4", undefined, item.title));
        cardEl.appendChild(el("p", undefined, item.claim));

        const tagRow = el("div", "pa-pagelet-tab-tag-row");
        tagRow.appendChild(el("span", "pa-pagelet-tab-tag-chip",
            pageletT(`pagelet.tab.graphDiscovery.type.${item.type}`, this.locale)));
        tagRow.appendChild(el("span", "pa-pagelet-tab-tag-chip",
            pageletT(`pagelet.tab.graphDiscovery.edge.${item.edgeState}`, this.locale)));
        tagRow.appendChild(el("span", "pa-pagelet-tab-tag-chip",
            pageletT(`pagelet.tab.graphDiscovery.outcome.${item.outcomeStatus}`, this.locale)));
        cardEl.appendChild(tagRow);

        if (item.whyShown.length > 0) {
            cardEl.appendChild(el("p", "pa-pagelet-tab-review-queue-why",
                pageletT("pagelet.tab.common.whyNow", this.locale, { reason: item.whyShown.slice(0, 2).join("; ") })));
        }

        const sourcePaths = [...new Set(item.sourceRefs.map((ref) => ref.path).filter(Boolean))].slice(0, 6);
        if (sourcePaths.length > 0) {
            const list = el("ul", "pa-pagelet-tab-context-pager-list");
            for (const path of sourcePaths) {
                list.appendChild(el("li", undefined, path));
            }
            cardEl.appendChild(list);
        }
        return cardEl;
    }

    private renderPatternDetectionContent(patternDetection: DetailExtra["patternDetection"]): boolean {
        if (!this.bodyEl || !patternDetection) return false;
        const visiblePatterns = patternDetection.patterns.filter((pattern) => !this.dismissedPatternIds.has(pattern.id));

        const section = el("div", "pa-pagelet-tab-section pa-pagelet-tab-pattern-detection");
        section.appendChild(el("h2", undefined, pageletT("pagelet.tab.patterns.title", this.locale)));
        section.appendChild(el("p", "pa-pagelet-tab-review-queue-summary",
            pageletT("pagelet.tab.patterns.summary", this.locale, { count: visiblePatterns.length })));

        if (visiblePatterns.length === 0) {
            section.appendChild(el("div", "pa-pagelet-tab-empty-card", pageletT("pagelet.tab.patterns.empty", this.locale)));
            this.bodyEl.appendChild(section);
            return true;
        }

        const group = el("div", "pa-pagelet-tab-review-queue-group pa-pagelet-tab-pattern-items");
        for (const pattern of visiblePatterns) {
            const cardEl = el("div", "pa-pagelet-tab-insight-card pa-pagelet-tab-pattern-card");
            cardEl.appendChild(el("h4", undefined, pattern.title));
            cardEl.appendChild(el("p", undefined, pattern.summary));

            const tagRow = el("div", "pa-pagelet-tab-tag-row");
            tagRow.appendChild(el("span", "pa-pagelet-tab-tag-chip",
                pageletT(`pagelet.tab.patterns.type.${pattern.patternType}`, this.locale)));
            cardEl.appendChild(tagRow);

            if (pattern.whyShown.length > 0) {
                cardEl.appendChild(el("p", "pa-pagelet-tab-review-queue-why",
                    pageletT("pagelet.tab.common.whyNow", this.locale, { reason: pattern.whyShown.slice(0, 2).join("; ") })));
            }

            const sourcePaths = [...new Set(pattern.sourceRefs.map((ref) => ref.path).filter(Boolean))].slice(0, 8);
            if (sourcePaths.length > 0) {
                const list = el("ul", "pa-pagelet-tab-context-pager-list");
                for (const path of sourcePaths) {
                    const item = el("li");
                    if (this.options.onSourcePathClick) {
                        const button = el("button", "pa-pagelet-tab-source-link", path);
                        button.setAttribute("type", "button");
                        button.addEventListener("click", (event) => {
                            event.preventDefault();
                            this.options.onSourcePathClick?.(path);
                        });
                        item.appendChild(button);
                    } else {
                        item.textContent = path;
                    }
                    list.appendChild(item);
                }
                cardEl.appendChild(list);
            }

            const actions = el("div", "pa-pagelet-tab-memory-candidate-actions");
            const dismissButton = el("button", "pa-pagelet-tab-pattern-dismiss",
                pageletT("pagelet.tab.patterns.dismiss", this.locale));
            dismissButton.setAttribute("type", "button");
            dismissButton.addEventListener("click", (event) => {
                event.preventDefault();
                this.dismissedPatternIds.add(pattern.id);
                this.rerenderCurrentContentPreservingScroll();
            });
            actions.appendChild(dismissButton);
            cardEl.appendChild(actions);
            group.appendChild(cardEl);
        }
        section.appendChild(group);
        this.bodyEl.appendChild(section);
        return true;
    }

    /** Render an explicit no-content state instead of a blank detail view. */
    private renderEmptyState(): void {
        if (!this.bodyEl) return;

        const section = el("div", "pa-pagelet-tab-section");
        section.appendChild(el("h2", undefined,
            pageletT("pagelet.tab.overview", this.locale)));

        section.appendChild(renderEmptyCard(
            "", "pagelet.tab.empty.title", "pagelet.tab.empty.body", this.locale));

        this.bodyEl.appendChild(section);
    }

    /** Render state restored from Obsidian without hidden full AI output. */
    private renderRestoredState(): void {
        if (!this.bodyEl) return;

        const hasNoteAnchor = Boolean(
            this.currentOptions.reading?.anchorPath
            ?? (this.currentOptions.layoutType === "discover" ? this.currentOptions.sourcePath : undefined),
        );
        const titleKey = hasNoteAnchor
            ? "pagelet.tab.restoredNote.title"
            : "pagelet.tab.restored.title";
        const bodyKey = hasNoteAnchor
            ? "pagelet.tab.restoredNote.body"
            : "pagelet.tab.restored.body";
        const section = el("div", "pa-pagelet-tab-section");
        section.appendChild(el("h2", undefined,
            pageletT("pagelet.tab.overview", this.locale)));

        const card = el("div", "pa-pagelet-tab-empty-card");
        card.appendChild(el("div", "pa-pagelet-tab-empty-title",
            pageletT(titleKey, this.locale)));
        card.appendChild(el("div", "pa-pagelet-tab-empty-body",
            pageletT(bodyKey, this.locale)));
        section.appendChild(card);

        this.bodyEl.appendChild(section);
    }

    /** Render structured TabSection content. */
    private renderTabSections(sections: TabSection[]): void {
        if (!this.bodyEl) return;

        for (const section of sections) {
            const sectionEl = el("div", "pa-pagelet-tab-section");
            sectionEl.appendChild(el("h2", undefined, section.title));
            let renderedTarget = false;

            for (const card of section.cards) {
                sectionEl.appendChild(this.renderStyledCard(card));
                if (
                    this.currentOptions.deliveryTarget?.kind === "tab-card"
                    && this.currentOptions.deliveryTarget.card === card
                ) {
                    renderedTarget = true;
                }
            }

            this.bodyEl.appendChild(sectionEl);
            if (renderedTarget) {
                this.commitDeliveryTarget(this.currentOptions.deliveryTarget);
            }
        }
    }

    private renderStyledCard(card: TabCard): HTMLElement {
        const style = card.cardStyle ?? "default";
        switch (style) {
            case "insight": return this.renderInsightStyleCard(card);
            case "action": return this.renderActionStyleCard(card);
            case "quote": return this.renderQuoteStyleCard(card);
            case "comparison": return this.renderComparisonStyleCard(card);
            case "source-list": return this.renderSourceListStyleCard(card);
            default: return this.renderDefaultStyleCard(card);
        }
    }

    private renderDefaultStyleCard(card: TabCard): HTMLElement {
        const cardEl = el("div", "pa-pagelet-tab-insight-card");
        if (card.title) cardEl.appendChild(el("h4", undefined, card.title));
        const bodyP = el("p");
        bodyP.textContent = card.body;
        cardEl.appendChild(bodyP);
        this.appendCardTags(cardEl, card);
        this.appendCardSources(cardEl, card);
        return cardEl;
    }

    private renderInsightStyleCard(card: TabCard): HTMLElement {
        const cardEl = el("div", "pa-pagelet-tab-insight-card pa-pagelet-tab-card--insight");
        if (card.title) cardEl.appendChild(el("h4", undefined, card.title));
        const bodyP = el("p");
        bodyP.textContent = card.body;
        cardEl.appendChild(bodyP);
        this.appendCardTags(cardEl, card);
        this.appendCardSources(cardEl, card);
        return cardEl;
    }

    private renderActionStyleCard(card: TabCard): HTMLElement {
        const cardEl = el("div", "pa-pagelet-tab-insight-card pa-pagelet-tab-card--action");
        if (card.title) cardEl.appendChild(el("h4", undefined, card.title));
        const bodyP = el("p");
        bodyP.textContent = card.body;
        cardEl.appendChild(bodyP);
        if (card.actionLabel && card.actionCallback) {
            const btn = el("button", "pa-pagelet-tab-card-action-btn");
            btn.setAttribute("type", "button");
            btn.textContent = card.actionLabel;
            btn.addEventListener("click", card.actionCallback);
            cardEl.appendChild(btn);
        }
        this.appendCardTags(cardEl, card);
        return cardEl;
    }

    private renderQuoteStyleCard(card: TabCard): HTMLElement {
        const cardEl = el("div", "pa-pagelet-tab-card--quote");
        const quoteP = el("p", "pa-pagelet-tab-card-quote-text");
        quoteP.textContent = card.body;
        cardEl.appendChild(quoteP);
        if (card.title) {
            const attr = el("span", "pa-pagelet-tab-card-quote-attr");
            attr.textContent = card.title;
            cardEl.appendChild(attr);
        }
        return cardEl;
    }

    private renderComparisonStyleCard(card: TabCard): HTMLElement {
        const cardEl = el("div", "pa-pagelet-tab-insight-card pa-pagelet-tab-card--comparison");
        if (card.title) cardEl.appendChild(el("h4", undefined, card.title));
        const bodyP = el("p");
        bodyP.textContent = card.body;
        cardEl.appendChild(bodyP);
        this.appendCardSources(cardEl, card);
        this.appendCardTags(cardEl, card);
        return cardEl;
    }

    private renderSourceListStyleCard(card: TabCard): HTMLElement {
        const cardEl = el("div", "pa-pagelet-tab-card--source-list");
        if (card.title) cardEl.appendChild(el("h4", undefined, card.title));
        this.appendCardSources(cardEl, card);
        return cardEl;
    }

    private appendCardTags(cardEl: HTMLElement, card: TabCard): void {
        if (!card.tags || card.tags.length === 0) return;
        const tagRow = el("div", "pa-pagelet-tab-tag-row");
        for (const tag of card.tags) {
            tagRow.appendChild(el("span", "pa-pagelet-tab-tag-chip", tag));
        }
        cardEl.appendChild(tagRow);
    }

    private appendCardSources(cardEl: HTMLElement, card: TabCard): void {
        if (!card.sourceLinks || card.sourceLinks.length === 0) return;
        const sourceRow = el("div", "pa-pagelet-tab-tag-row");
        for (const src of card.sourceLinks) {
            const link = el("button", "pa-pagelet-tab-tag-chip pa-pagelet-tab-tag-chip--link");
            link.setAttribute("type", "button");
            link.textContent = src.title ?? src.path.split("/").pop() ?? src.path;
            link.addEventListener("click", () => {
                this.options.onSourcePathClick?.(src.path);
            });
            sourceRow.appendChild(link);
        }
        cardEl.appendChild(sourceRow);
    }

    /**
     * Render PageletFinding[] content as an auto-generated layout:
     * overview section + findings grouped into theme cards + action suggestions.
     */
    private renderFromFindings(findings: PageletFinding[]): void {
        if (!this.bodyEl) return;

        // Overview section
        const overviewSection = el("div", "pa-pagelet-tab-section");
        overviewSection.appendChild(el("h2", undefined,
            pageletT("pagelet.tab.overview", this.locale)));

        const overviewCard = el("div", "pa-pagelet-tab-insight-card");
        const overviewP = el("p");
        overviewP.textContent = pageletT(
            "pagelet.tab.overview.summary", this.locale,
            { count: findings.length },
        );
        overviewCard.appendChild(overviewP);

        // Tag chips for stats
        const tagRow = el("div", "pa-pagelet-tab-tag-row");
        tagRow.appendChild(
            el("span", "pa-pagelet-tab-tag-chip",
                pageletT("pagelet.tab.tag.findings", this.locale,
                    { count: findings.length })),
        );
        const withInsight = findings.filter(f => f.insightText).length;
        if (withInsight > 0) {
            tagRow.appendChild(
                el("span", "pa-pagelet-tab-tag-chip",
                    pageletT("pagelet.tab.tag.insights", this.locale,
                        { count: withInsight })),
            );
        }
        const withSource = findings.filter(f => f.sourceFile).length;
        if (withSource > 0) {
            tagRow.appendChild(
                el("span", "pa-pagelet-tab-tag-chip",
                    pageletT("pagelet.tab.tag.sources", this.locale,
                        { count: withSource })),
            );
        }
        overviewCard.appendChild(tagRow);
        overviewSection.appendChild(overviewCard);
        this.bodyEl.appendChild(overviewSection);

        // Findings as individual insight cards
        if (findings.length > 0) {
            const findingsSection = el("div", "pa-pagelet-tab-section");
            findingsSection.appendChild(el("h2", undefined,
                pageletT("pagelet.tab.findings", this.locale)));

            for (let i = 0; i < findings.length; i++) {
                const f = findings[i];
                const card = el("div", "pa-pagelet-tab-insight-card");

                if (f.title) {
                    card.appendChild(el("h4", undefined, f.title));
                }

                const desc = el("p");
                desc.textContent = f.insightText ?? f.description;
                card.appendChild(desc);

                if (f.sourceFile) {
                    const sourceTag = el("div", "pa-pagelet-tab-tag-row");
                    sourceTag.appendChild(
                        el("span", "pa-pagelet-tab-tag-chip",
                            f.sourceTitle ?? f.sourceFile),
                    );
                    card.appendChild(sourceTag);
                }

                findingsSection.appendChild(card);
            }

            this.bodyEl.appendChild(findingsSection);
        }
    }

    private renderSummaryContent(markdown: string, options: TabOpenOptions): void {
        if (!this.bodyEl) return;
        this.summaryEntity = options.summarySaveNote;
        this.nativeEntity = options.summarySaveNote ? `summary:${options.summarySaveNote.targetPath}` : null;

        renderSummaryPreview(
            this.bodyEl,
            markdown,
            this.options.app,
            undefined,
            options.sourcePath ?? "",
            this.locale,
            (host, text) => this.mountNativeBody(host, text, options.sourcePath ?? ''),
        );
        this.renderSummaryActions(options.summarySaveNote);
    }

    private renderSummaryActions(summarySaveNote?: GeneratedReviewNote): void {
        if (!this.bodyEl || !summarySaveNote || !this.options.onSaveSummaryNote) return;

        const actions = el("div", "pa-pagelet-tab-summary-actions");
        const saveBtn = el("button", "pa-pagelet-tab-summary-save", pageletT("pagelet.detail.save", this.locale));
        saveBtn.addEventListener("click", (event) => {
            event.preventDefault();
            void this.handleSummarySaveClick(saveBtn, summarySaveNote).catch((error) => {
                console.error("Pagelet summary save failed", error);
                saveBtn.removeAttribute("aria-busy");
                saveBtn.disabled = false;
                saveBtn.setAttribute("aria-disabled", "false");
                saveBtn.textContent = pageletT("pagelet.detail.save", this.locale);
            });
        });
        actions.appendChild(saveBtn);
        this.bodyEl.appendChild(actions);
    }

    private async handleSummarySaveClick(
        saveBtn: HTMLButtonElement,
        summarySaveNote: GeneratedReviewNote,
    ): Promise<void> {
        if (saveBtn.disabled) return;
        saveBtn.disabled = true;
        saveBtn.setAttribute("aria-busy", "true");
        saveBtn.textContent = pageletT("pagelet.detail.status.saving", this.locale);

        const result = await this.options.onSaveSummaryNote?.(summarySaveNote);
        saveBtn.removeAttribute("aria-busy");
        if (result?.success) {
            saveBtn.textContent = pageletT("pagelet.tab.summarySaved", this.locale);
            saveBtn.setAttribute("aria-disabled", "true");
            return;
        }

        saveBtn.disabled = false;
        saveBtn.setAttribute("aria-disabled", "false");
        saveBtn.textContent = pageletT("pagelet.detail.save", this.locale);
    }

}

// ---------------------------------------------------------------------------
// Type guard
// ---------------------------------------------------------------------------

/** Check if content is TabSection[] (has `cards` property on first element). */
function isTabSections(
    content: PageletFinding[] | TabSection[],
): content is TabSection[] {
    return (
        content.length > 0 &&
        "cards" in content[0] &&
        Array.isArray(content[0].cards)
    );
}
