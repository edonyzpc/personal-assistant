/* Copyright 2023 edonyzpc */

/**
 * Pagelet -- Panel layout renderers.
 *
 * Each function populates a container element with layout-specific
 * DOM content. Layout types:
 *
 *  - review:   Timeline-based review of recent note activity.
 *  - current:  Current note AI analysis.
 *  - discover: Connection map + related notes list.
 *  - summary:  Recap or generated review markdown preview.
 *
 * CSS classes use the `pa-pagelet-panel-` prefix to avoid collisions.
 */

import { Component, MarkdownRenderer } from "obsidian";
import type { App } from "obsidian";

import type { NoteConnection, PanelFinding, PageletReadingControls, PageletReadingPosition } from "./types";
import { pageletT, type PageletLocale } from "../../locales/pagelet";
import {
    createSuggestionCardRenderer,
    type SuggestionCardRenderer,
} from "../ui";
import { clearChildren, el } from "../dom-utils";
import {
    clearPlatformTimeout,
    getPlatformDocument,
    setPlatformTimeout,
    type PlatformTimeoutHandle,
} from "../../platform-dom";
import { clamp } from "../../utils";
import type { ReadingAnchor, ReadingSnapshot } from "../../ui/reading-position";

export interface PanelLayoutRenderOptions {
    onSuggestionRenderer?: (renderer: SuggestionCardRenderer) => void;
    onSuggestionSourceClick?: (finding: PanelFinding, sourceId: string) => void;
    onSuggestionAccept?: (finding: PanelFinding) => void;
    onSuggestionDismiss?: (finding: PanelFinding) => void;
    onRelatedNoteClick?: (noteName: string, finding: PanelFinding) => void;
    onConnectionNodeClick?: (noteName: string, sourcePath?: string) => void;
    onResearchFinding?: (finding: PanelFinding) => void;
    sourcePath?: string;
    app?: App;
    renderComponent?: Component;
    reading?: boolean;
    collapsibleConnectionGraph?: boolean;
    onMarkdownRendered?: () => void;
    renderNativeMarkdown?: (host: HTMLElement, markdown: string) => HTMLElement;
    onSourceDisclosureChange?: () => void;
}

export function capturePageletReadingPosition(body: HTMLElement): PageletReadingPosition {
    return {
        scrollTop: body.scrollTop,
        sourcesExpanded: Array.from(body.querySelectorAll(".pa-pagelet-panel-source-toggle"))
            .map(toggle => toggle.getAttribute("aria-expanded") === "true"),
    };
}

export function restorePageletReadingPosition(body: HTMLElement, position: PageletReadingPosition): void {
    Array.from(body.querySelectorAll(".pa-pagelet-panel-source-toggle")).forEach((toggle, index) => {
        setPageletSourceDisclosureExpanded(toggle, position.sourcesExpanded[index] === true);
    });
}

export function restorePageletSourceDisclosures(body: HTMLElement, disclosures: readonly string[]): void {
    for (const toggle of Array.from(body.querySelectorAll<HTMLElement>(".pa-pagelet-panel-source-toggle"))) {
        const disclosure = toggle.getAttribute("data-pa-source-disclosure") ?? "sources";
        setPageletSourceDisclosureExpanded(toggle, disclosures.includes(disclosure));
    }
}

function setPageletSourceDisclosureExpanded(toggle: Element, expanded: boolean): void {
    toggle.setAttribute("aria-expanded", String(expanded));
    const chips = toggle.parentElement?.querySelector(".pa-pagelet-panel-source-chips");
    if (expanded) chips?.removeAttribute("hidden");
    else chips?.setAttribute("hidden", "");
}

export function pageletReadingAnchors(body: HTMLElement): ReadingAnchor[] {
    const anchors: ReadingAnchor[] = [];
    for (const host of Array.from(body.querySelectorAll<HTMLElement>('[data-pa-reading-id]'))) {
        const id = host.getAttribute('data-pa-reading-id')!;
        const headings = id.startsWith('saved-insight:') ? []
            : Array.from(host.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6'));
        if (!headings.length) { anchors.push({ id, element: host }); continue; }
        const occurrences = new Map<string, number>();
        for (const heading of headings) {
            const name = (heading.id && !heading.id.startsWith('pa-pagelet-reading-section-') ? heading.id : '')
                || heading.textContent?.trim() || 'heading';
            const count = occurrences.get(name) ?? 0;
            occurrences.set(name, count + 1);
            anchors.push({ id: `${id}:heading:${name}:${count}`, element: heading });
        }
        // Long paragraphs can fill the viewport without a heading in sight.
        anchors.push({ id, element: host });
    }
    return anchors;
}

export function pageletReadingSnapshot(position: PageletReadingPosition): ReadingSnapshot {
    return { fallbackTop: position.scrollTop, offset: position.offset ?? 0,
        ...(position.anchorId ? { anchorId: position.anchorId } : {}),
        disclosures: position.disclosures ?? (position.sourcesExpanded.some(Boolean) ? ['sources'] : []) };
}

export function pageletReadingPosition(body: HTMLElement, snapshot: ReadingSnapshot): PageletReadingPosition {
    return { ...capturePageletReadingPosition(body), scrollTop: snapshot.fallbackTop,
        offset: snapshot.offset, ...(snapshot.anchorId ? { anchorId: snapshot.anchorId } : {}),
        disclosures: Array.from(body.querySelectorAll<HTMLElement>('.pa-pagelet-panel-source-toggle'))
            .filter(toggle => toggle.getAttribute('aria-expanded') === 'true')
            .map(toggle => toggle.getAttribute('data-pa-source-disclosure') ?? 'sources') };
}

export function renderPageletReadingControls(container: HTMLElement, controls: PageletReadingControls): void {
    clearChildren(container);
    container.appendChild(el("div", "pa-pagelet-reading-anchor", controls.anchorPath));
    const status = el("div", "pa-pagelet-reading-status", controls.label);
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    container.appendChild(status);
    for (const action of controls.actions ?? []) {
        const button = el("button", "pa-pagelet-panel-timeline-action-btn", action.label);
        button.type = "button";
        button.disabled = action.disabled === true || action.busy === true;
        button.addEventListener("click", () => { if (!button.disabled) action.callback(); });
        container.appendChild(button);
    }
}

// ---------------------------------------------------------------------------
// Review timeline layout
// ---------------------------------------------------------------------------

/**
 * Render timeline-based review content into a container element.
 *
 * Produces a vertical timeline with section labels (e.g., "today",
 * "yesterday"), dot + connector lines, and optional insight cards
 * with accent border.
 */
export function renderReviewTimeline(
    container: HTMLElement,
    findings: PanelFinding[],
    locale: PageletLocale = "en",
    options: PanelLayoutRenderOptions = {},
): void {
    clearChildren(container);

    const timeline = el("div", "pa-pagelet-panel-timeline");
    if (findings.length === 0) {
        timeline.appendChild(el("div", "pa-pagelet-panel-timeline-section-label",
            pageletT("pagelet.panel.empty", locale)));
        container.appendChild(timeline);
        return;
    }

    // Group findings by date label (uses timestamp or falls back to index)
    const groups = groupByDate(findings);

    let groupIdx = 0;
    for (const [label, items] of groups) {
        if (groupIdx > 0) {
            timeline.appendChild(el("div", "pa-pagelet-panel-timeline-divider"));
        }
        timeline.appendChild(
            el("div", "pa-pagelet-panel-timeline-section-label", label),
        );

        for (const finding of items) {
            timeline.appendChild(renderTimelineItem(finding, locale, options));
        }
        groupIdx++;
    }

    container.appendChild(timeline);
}

/** Group findings into date buckets based on their timestamp field. */
function groupByDate(
    findings: PanelFinding[],
): Array<[string, PanelFinding[]]> {
    const groups = new Map<string, PanelFinding[]>();

    for (const f of findings) {
        const label = f.timestamp ?? "​"; // zero-width space as fallback
        if (!groups.has(label)) {
            groups.set(label, []);
        }
        groups.get(label)!.push(f);
    }

    return Array.from(groups.entries());
}

/** Build a single timeline item. */
function renderTimelineItem(
    finding: PanelFinding,
    locale: PageletLocale = "en",
    options: PanelLayoutRenderOptions = {},
    renderInsightAsMarkdown = false,
): HTMLElement {
    const item = el("div", "pa-pagelet-panel-timeline-item");

    // Left column: dot + connector
    const line = el("div", "pa-pagelet-panel-timeline-line");
    const dotClass = finding.insightText
        ? "pa-pagelet-panel-timeline-dot pa-pagelet-panel-timeline-dot--accent"
        : "pa-pagelet-panel-timeline-dot";
    line.appendChild(el("div", dotClass));
    line.appendChild(el("div", "pa-pagelet-panel-timeline-connector"));
    item.appendChild(line);

    // Right column: content
    const content = el("div", "pa-pagelet-panel-timeline-content");
    if (finding.suggestion) {
        const mount = el("div", "pa-pagelet-panel-suggestion-card-host");
        const renderer = createSuggestionCardRenderer(
            mount,
            {
                suggestion: finding.suggestion,
                diagnostics: finding.diagnostics,
                onSourceClick: (sourceId) => options.onSuggestionSourceClick?.(finding, sourceId),
                onAccept: () => options.onSuggestionAccept?.(finding),
                onDismiss: () => options.onSuggestionDismiss?.(finding),
                onRelatedNoteClick: (noteName) => options.onRelatedNoteClick?.(noteName, finding),
                onResearch: () => options.onResearchFinding?.(finding),
            },
            { locale },
        );
        options.onSuggestionRenderer?.(renderer);
        content.appendChild(mount);
        item.appendChild(content);
        return item;
    }

    content.appendChild(
        el("div", "pa-pagelet-panel-timeline-title", finding.title),
    );
    const descriptionDuplicatesInsight = Boolean(
        finding.description
        && finding.insightText
        && finding.description.trim() === finding.insightText.trim(),
    );
    if (finding.description && !descriptionDuplicatesInsight) {
        content.appendChild(
            el("div", "pa-pagelet-panel-timeline-meta", finding.description),
        );
    }
    if (finding.insightText) {
        const insight = el("div", "pa-pagelet-panel-timeline-insight");
        if (renderInsightAsMarkdown && options.renderNativeMarkdown) {
            content.appendChild(insight);
            content.appendChild(options.renderNativeMarkdown(insight, finding.insightText));
        } else if (renderInsightAsMarkdown && options.app && options.renderComponent) {
            void Promise.resolve(MarkdownRenderer.render(
                options.app,
                finding.insightText,
                insight,
                options.sourcePath ?? "",
                options.renderComponent,
            )).catch(() => {
                clearChildren(insight);
                renderSimpleMarkdownPreview(insight, finding.insightText!);
            }).then(() => options.onMarkdownRendered?.());
        } else if (renderInsightAsMarkdown) {
            renderSimpleMarkdownPreview(insight, finding.insightText);
            options.onMarkdownRendered?.();
        } else {
            insight.textContent = finding.insightText;
        }
        if (!insight.parentElement) content.appendChild(insight);
    }

    const actionRegion = el("div", "pa-pagelet-panel-finding-actions");
    renderPageletFindingActions(actionRegion, finding);
    content.appendChild(actionRegion);

    item.appendChild(content);
    return item;
}

export function renderPageletFindingActions(content: HTMLElement, finding: PanelFinding): void {
    clearChildren(content);
    if (finding.actionStatus) {
        const status = el(
            "div",
            `pa-pagelet-panel-action-status pa-pagelet-panel-action-status--${finding.actionStatus.tone ?? "neutral"}`,
        );
        status.setAttribute("role", "status");
        status.setAttribute("aria-live", "polite");
        if (finding.actionStatus.busy) status.setAttribute("aria-busy", "true");
        status.appendChild(el("div", "pa-pagelet-panel-action-status-label", finding.actionStatus.label));
        if (finding.actionStatus.detail) {
            status.appendChild(el("div", "pa-pagelet-panel-action-status-detail", finding.actionStatus.detail));
        }
        if (finding.actionStatus.preview) {
            status.appendChild(el("pre", "pa-pagelet-panel-action-status-preview", finding.actionStatus.preview));
        }
        content.appendChild(status);
    }

    // Action buttons
    if (finding.actions && finding.actions.length > 0) {
        const actionsRow = el("div", "pa-pagelet-panel-timeline-actions");
        for (const action of finding.actions) {
            const classes = [
                "pa-pagelet-panel-timeline-action-btn",
                action.primary ? "pa-pagelet-panel-timeline-action-btn--primary" : "",
            ].filter(Boolean).join(" ");
            const btn = el("button", classes, action.label);
            btn.type = "button";
            btn.disabled = action.disabled === true || action.busy === true;
            if (action.description) btn.title = action.description;
            if (action.busy) btn.setAttribute("aria-busy", "true");
            btn.addEventListener("click", (e) => {
                e.stopPropagation();
                if (btn.disabled) return;
                action.callback();
            });
            actionsRow.appendChild(btn);
        }
        content.appendChild(actionsRow);
    }
}

/** Refresh surrounding facts/actions without replacing a live native body. */
export function updatePageletDiscovery(
    container: HTMLElement, findings: PanelFinding[], locale: PageletLocale,
    options: PanelLayoutRenderOptions,
): void {
    const items = Array.from(container.querySelectorAll<HTMLElement>('.pa-pagelet-panel-timeline-item'));
    findings.filter(finding => finding.insightText).forEach((finding, index) => {
        const item = items[index];
        const title = item?.querySelector('.pa-pagelet-panel-timeline-title');
        if (title) title.textContent = finding.title;
        const actions = item?.querySelector<HTMLElement>('.pa-pagelet-panel-finding-actions');
        if (actions) renderPageletFindingActions(actions, finding);
    });
    const sources = container.querySelector<HTMLElement>('.pa-pagelet-panel-source-section');
    const paths = collectDiscoverySourcePaths(findings);
    const currentPaths = Array.from(sources?.querySelectorAll('.pa-pagelet-panel-source-chip') ?? [])
        .map(chip => chip.getAttribute('title'));
    if (paths.length === currentPaths.length && paths.every((path, index) => path === currentPaths[index])) return;
    const expanded = sources?.querySelector('.pa-pagelet-panel-source-toggle')?.getAttribute('aria-expanded') === 'true';
    const wrapper = sources?.parentElement ?? container.querySelector('.pa-pagelet-panel-timeline');
    sources?.remove();
    if (paths.length && wrapper) {
        const next = renderCollapsibleSourceSection(
            paths,
            locale,
            options.sourcePath,
            options.onConnectionNodeClick,
            options.onSourceDisclosureChange,
        );
        if (expanded) {
            next.querySelector('.pa-pagelet-panel-source-toggle')?.setAttribute('aria-expanded', 'true');
            next.querySelector('.pa-pagelet-panel-source-chips')?.removeAttribute('hidden');
        }
        wrapper.appendChild(next);
    }
}

// ---------------------------------------------------------------------------
// Current note analysis layout
// ---------------------------------------------------------------------------

/**
 * Render current note analysis into a container element.
 *
 * Shows a summary card at the top followed by AI analysis items
 * using the timeline-item structure.
 */
export function renderCurrentNoteAnalysis(
    container: HTMLElement,
    findings: PanelFinding[],
    locale: PageletLocale = "en",
    options: PanelLayoutRenderOptions = {},
): void {
    clearChildren(container);

    const wrapper = el("div", "pa-pagelet-panel-timeline");
    const hasSuggestions = findings.some((finding) => Boolean(finding.suggestion));

    // Summary card (first finding is treated as the summary)
    if (findings.length > 0 && !hasSuggestions) {
        wrapper.appendChild(
            el("div", "pa-pagelet-panel-timeline-section-label", findings[0].title),
        );

        const summaryCard = el("div", "pa-pagelet-panel-summary-card");
        summaryCard.appendChild(
            el("div", "pa-pagelet-panel-summary-title", findings[0].title),
        );
        summaryCard.appendChild(
            el("div", "pa-pagelet-panel-summary-meta", findings[0].description),
        );
        const cardWrap = el("div", "pa-pagelet-panel-card-wrap");
        cardWrap.appendChild(summaryCard);
        wrapper.appendChild(cardWrap);
    }

    // AI analysis items
    const startIndex = hasSuggestions ? 0 : 1;
    if (findings.length > startIndex) {
        wrapper.appendChild(
            el("div", "pa-pagelet-panel-timeline-section-label",
                pageletT("pagelet.panel.current.analysis", locale)),
        );

        for (let i = startIndex; i < findings.length; i++) {
            wrapper.appendChild(renderTimelineItem(findings[i], locale, options));
        }
    } else {
        wrapper.appendChild(el("div", "pa-pagelet-panel-timeline-section-label",
            pageletT("pagelet.panel.cards.empty", locale)));
    }

    container.appendChild(wrapper);
}

// ---------------------------------------------------------------------------
// Discovery layout
// ---------------------------------------------------------------------------

/**
 * Render knowledge discovery map + connections.
 *
 * Creates an interactive note graph, followed by a list of
 * discovered connections with strength indicators.
 */
export function renderDiscoveryLayout(
    container: HTMLElement,
    findings: PanelFinding[],
    connections?: NoteConnection[],
    locale: PageletLocale = "en",
    options: PanelLayoutRenderOptions = {},
): void {
    clearChildren(container);

    const wrapper = el("div", "pa-pagelet-panel-timeline");

    const sourcePaths = collectDiscoverySourcePaths(findings);
    if (options.reading) {
        for (const finding of findings) {
            if (finding.insightText) wrapper.appendChild(renderTimelineItem(finding, locale, options, true));
        }
        if (sourcePaths.length > 0) {
            wrapper.appendChild(renderCollapsibleSourceSection(
                sourcePaths,
                locale,
                options.sourcePath,
                options.onConnectionNodeClick,
                options.onSourceDisclosureChange,
            ));
        }
        container.appendChild(wrapper);
        return;
    }
    const singleNoteInsight = findings.some((finding) => finding.insightText)
        && sourcePaths.length === 1
        && !connections?.length;

    // Connection map section
    if (!singleNoteInsight) {
        wrapper.appendChild(
            el("div", "pa-pagelet-panel-timeline-section-label",
                pageletT("pagelet.panel.discovery.map", locale)),
        );
        const mapWrap = el("div", "pa-pagelet-panel-card-wrap");
        mapWrap.appendChild(renderConnectionMap(
            findings,
            connections,
            locale,
            options.sourcePath,
            options.onConnectionNodeClick,
            options.collapsibleConnectionGraph === true,
        ));
        wrapper.appendChild(mapWrap);
    }

    if (sourcePaths.length > 0) {
        wrapper.appendChild(
            el("div", "pa-pagelet-panel-timeline-divider"),
        );
        wrapper.appendChild(renderCollapsibleSourceSection(
            sourcePaths,
            locale,
            options.sourcePath,
            options.onConnectionNodeClick,
            options.onSourceDisclosureChange,
        ));
    }

    // Connection list section
    if (connections && connections.length > 0) {
        wrapper.appendChild(
            el("div", "pa-pagelet-panel-timeline-divider"),
        );
        wrapper.appendChild(
            el("div", "pa-pagelet-panel-timeline-section-label",
                pageletT("pagelet.panel.discovery.connections", locale)),
        );

        for (const conn of connections) {
            wrapper.appendChild(renderConnectionItem(conn, locale));
        }
    }

    // Additional findings below connections
    if (findings.length > 0) {
        wrapper.appendChild(
            el("div", "pa-pagelet-panel-timeline-divider"),
        );
        for (const finding of findings) {
            if (finding.insightText) {
                wrapper.appendChild(renderTimelineItem(finding, locale, options, true));
            }
        }
    }

    container.appendChild(wrapper);
}

const MAX_CONNECTION_MAP_NODES = 8;
const MAX_CONNECTION_LABEL_CHARS = 34;
const CONNECTION_GRAPH_WIDTH = 360;
const CONNECTION_GRAPH_HEIGHT = 220;
const CONNECTION_GRAPH_SVG_NS = "http://www.w3.org/2000/svg";
const CONNECTION_GRAPH_CLICK_SUPPRESS_MS = 250;
let connectionGraphTitleSequence = 0;

interface ConnectionGraphNode {
    name: string;
    label: string;
    x: number;
    y: number;
    radius: number;
    fill: string;
    stroke: string;
    current: boolean;
}

interface ConnectionGraphEdge {
    from: number;
    to: number;
    strength: NoteConnection["strength"];
    color: string;
}

function collectDiscoverySourcePaths(findings: readonly PanelFinding[]): string[] {
    const paths: string[] = [];
    const seen = new Set<string>();
    for (const finding of findings) {
        const path = normalizeNoteNodeName(finding.sourceFile);
        if (!path || seen.has(path)) continue;
        seen.add(path);
        paths.push(path);
    }
    return paths;
}

function filenameFromPath(path: string): string {
    const segments = path.split("/");
    const file = segments[segments.length - 1] ?? path;
    return file.replace(/\.md$/i, "");
}

function renderCollapsibleSourceSection(
    sourcePaths: readonly string[],
    locale: PageletLocale,
    sourcePath?: string,
    onSourceClick?: (noteName: string, sourcePath?: string) => void,
    onDisclosureChange?: () => void,
): HTMLElement {
    const section = el("div", "pa-pagelet-panel-source-section");

    const toggle = el("button", "pa-pagelet-panel-source-toggle");
    toggle.setAttribute("type", "button");
    toggle.setAttribute("aria-expanded", "false");
    toggle.setAttribute("data-pa-source-disclosure", "sources");
    const chevron = el("span", "pa-pagelet-panel-source-toggle-chevron", "›");
    const label = el("span", "pa-pagelet-panel-source-toggle-label",
        pageletT("pagelet.recap.detail.sources", locale));
    const count = el("span", "pa-pagelet-panel-source-toggle-count",
        String(sourcePaths.length));
    toggle.appendChild(chevron);
    toggle.appendChild(label);
    toggle.appendChild(count);
    section.appendChild(toggle);

    const chipContainer = el("div", "pa-pagelet-panel-source-chips");
    chipContainer.setAttribute("hidden", "");
    for (const path of sourcePaths) {
        const chip = el("span", "pa-pagelet-panel-source-chip", filenameFromPath(path));
        chip.setAttribute("title", path);
        if (onSourceClick) {
            chip.classList.add("pa-pagelet-panel-source-chip--clickable");
            chip.setAttribute("role", "button");
            chip.setAttribute("tabindex", "0");
            chip.addEventListener("click", (event) => {
                event.preventDefault();
                event.stopPropagation();
                onSourceClick(path, sourcePath);
            });
            chip.addEventListener("keydown", (event) => {
                if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    onSourceClick(path, sourcePath);
                }
            });
        }
        chipContainer.appendChild(chip);
    }
    section.appendChild(chipContainer);

    toggle.addEventListener("click", () => {
        const expanded = toggle.getAttribute("aria-expanded") === "true";
        toggle.setAttribute("aria-expanded", String(!expanded));
        if (expanded) {
            chipContainer.setAttribute("hidden", "");
        } else {
            chipContainer.removeAttribute("hidden");
        }
        onDisclosureChange?.();
    });

    return section;
}

/** Build the connection map container with an interactive SVG graph. */
function renderConnectionMap(
    findings: PanelFinding[],
    connections?: NoteConnection[],
    locale: PageletLocale = "en",
    sourcePath?: string,
    onNodeClick?: (noteName: string, sourcePath?: string) => void,
    collapsible = false,
): HTMLElement {
    const map = el("div", "pa-pagelet-panel-connection-map");
    const viewport = el("div", "pa-pagelet-panel-connection-graph-wrap");
    map.appendChild(viewport);

    const nodeNames = collectConnectionNodeNames(findings, connections, sourcePath);
    if (nodeNames.length === 0) {
        viewport.appendChild(el("div", "pa-pagelet-panel-connection-empty",
            pageletT("pagelet.panel.discovery.emptyMap", locale)));
        return map;
    }

    renderInteractiveConnectionGraph(viewport, nodeNames, connections, locale, sourcePath, onNodeClick);
    if (!collapsible) return map;

    const details = el("details", "pa-pagelet-panel-connection-graph-details");
    details.open = true;
    const summary = el("summary", "pa-pagelet-panel-connection-graph-summary",
        pageletT("pagelet.panel.discovery.map", locale));
    summary.addEventListener("click", event => {
        event.preventDefault();
        details.open = !details.open;
    });
    details.appendChild(summary);
    details.appendChild(map);
    return details;
}

function collectConnectionNodeNames(
    findings: readonly PanelFinding[],
    connections?: readonly NoteConnection[],
    sourcePath?: string,
): string[] {
    const nodes: string[] = [];
    const seen = new Set<string>();
    const push = (name: string | undefined): void => {
        const normalized = normalizeNoteNodeName(name);
        if (!normalized || seen.has(normalized)) return;
        seen.add(normalized);
        nodes.push(normalized);
    };

    push(sourcePath);

    if (connections && connections.length > 0) {
        const currentNote = normalizeNoteNodeName(sourcePath).length > 0
            ? sourcePath
            : connections.find((connection) =>
                normalizeNoteNodeName(connection.fromNote).length > 0
            )?.fromNote;
        push(currentNote);
        for (const connection of connections) {
            push(connection.fromNote);
            push(connection.toNote);
        }
    }

    if (nodes.length < 2) {
        for (const finding of findings) {
            push(finding.sourceFile);
        }
    }

    return nodes.slice(0, MAX_CONNECTION_MAP_NODES);
}

function normalizeNoteNodeName(name: string | undefined): string {
    return (name ?? "").trim().replace(/\\/g, "/").replace(/\/+/g, "/");
}

function renderInteractiveConnectionGraph(
    viewport: HTMLElement,
    nodeNames: readonly string[],
    connections?: readonly NoteConnection[],
    locale: PageletLocale = "en",
    sourcePath?: string,
    onNodeClick?: (noteName: string, sourcePath?: string) => void,
): void {
    const doc = getPlatformDocument();
    const { nodes, edges } = buildConnectionGraphModel(nodeNames, connections);
    const titleIdPrefix = `pa-pagelet-connection-node-title-${++connectionGraphTitleSequence}`;
    const svg = doc.createElementNS(CONNECTION_GRAPH_SVG_NS, "svg");
    svg.setAttribute("class", "pa-pagelet-panel-connection-graph");
    svg.setAttribute("viewBox", `0 0 ${CONNECTION_GRAPH_WIDTH} ${CONNECTION_GRAPH_HEIGHT}`);
    svg.setAttribute("role", "group");
    svg.setAttribute("aria-label", pageletT("pagelet.panel.discovery.graphAriaLabel", locale));

    const edgeLayer = doc.createElementNS(CONNECTION_GRAPH_SVG_NS, "g");
    edgeLayer.setAttribute("class", "pa-pagelet-panel-connection-edge-layer");
    const nodeLayer = doc.createElementNS(CONNECTION_GRAPH_SVG_NS, "g");
    nodeLayer.setAttribute("class", "pa-pagelet-panel-connection-node-layer");
    svg.appendChild(edgeLayer);
    svg.appendChild(nodeLayer);

    const edgeElements = edges.map((edge) => {
        const line = doc.createElementNS(CONNECTION_GRAPH_SVG_NS, "line");
        line.setAttribute("class", `pa-pagelet-panel-connection-edge pa-pagelet-panel-connection-edge--${edge.strength}`);
        line.setAttribute("style", `stroke: ${edge.color}`);
        line.setAttribute("data-strength", edge.strength);
        edgeLayer.appendChild(line);
        return line;
    });

    let activeDrag: {
        index: number;
        pointerId: number;
        start: { x: number; y: number };
        pointerType: string;
        moved: boolean;
    } | null = null;
    const suppressClickTimers = new WeakMap<SVGGElement, PlatformTimeoutHandle>();
    const clearSuppressedClick = (group: SVGGElement): void => {
        const timer = suppressClickTimers.get(group);
        if (timer !== undefined) {
            clearPlatformTimeout(timer);
            suppressClickTimers.delete(group);
        }
        group.removeAttribute("data-suppress-click");
    };
    const suppressNextClick = (group: SVGGElement): void => {
        clearSuppressedClick(group);
        group.setAttribute("data-suppress-click", "true");
        const timer = setPlatformTimeout(() => {
            suppressClickTimers.delete(group);
            group.removeAttribute("data-suppress-click");
        }, CONNECTION_GRAPH_CLICK_SUPPRESS_MS);
        suppressClickTimers.set(group, timer);
    };

    const nodeGroups = nodes.map((node, index) => {
        const group = doc.createElementNS(CONNECTION_GRAPH_SVG_NS, "g");
        group.setAttribute("class", [
            "pa-pagelet-panel-connection-node",
            node.current ? "pa-pagelet-panel-connection-node--current" : "",
        ].filter(Boolean).join(" "));
        group.setAttribute("data-note-path", node.name);
        group.setAttribute("role", "button");
        group.setAttribute("tabindex", "0");

        const title = doc.createElementNS(CONNECTION_GRAPH_SVG_NS, "title");
        title.setAttribute("id", `${titleIdPrefix}-${index}`);
        title.textContent = node.name;
        group.appendChild(title);
        group.setAttribute("aria-labelledby", title.getAttribute("id") ?? "");

        const hit = doc.createElementNS(CONNECTION_GRAPH_SVG_NS, "circle");
        hit.setAttribute("class", "pa-pagelet-panel-connection-node-hit");
        hit.setAttribute("r", String(Math.max(node.radius + 12, 26)));
        group.appendChild(hit);

        const circle = doc.createElementNS(CONNECTION_GRAPH_SVG_NS, "circle");
        circle.setAttribute("class", "pa-pagelet-panel-connection-node-dot");
        circle.setAttribute("r", String(node.radius));
        circle.setAttribute("style", `fill: ${node.fill}; stroke: ${node.stroke}`);
        group.appendChild(circle);

        const text = doc.createElementNS(CONNECTION_GRAPH_SVG_NS, "text");
        text.setAttribute("class", "pa-pagelet-panel-connection-node-label");
        text.textContent = node.label;
        group.appendChild(text);

        group.addEventListener("pointerdown", (event) => {
            if (event.pointerType !== "touch") {
                event.preventDefault();
            }
            event.stopPropagation();
            activeDrag = {
                index,
                pointerId: event.pointerId,
                start: pointerToGraphPoint(svg, event),
                pointerType: event.pointerType,
                moved: false,
            };
            group.setAttribute("data-dragging", "true");
            try {
                (group as unknown as { setPointerCapture?: (pointerId: number) => void })
                    .setPointerCapture?.(event.pointerId);
            } catch {
                // Synthetic pointer events used by smoke tests may not own capture.
            }
        });
        group.addEventListener("click", (event) => {
            event.preventDefault();
            event.stopPropagation();
            if (group.getAttribute("data-suppress-click") === "true") {
                clearSuppressedClick(group);
                return;
            }
            onNodeClick?.(node.name, sourcePath);
        });
        group.addEventListener("keydown", (event) => {
            if (event.key !== "Enter" && event.key !== " ") return;
            event.preventDefault();
            event.stopPropagation();
            onNodeClick?.(node.name, sourcePath);
        });

        nodeLayer.appendChild(group);
        updateNodeGroup(group, node);
        return group;
    });

    const updateEdges = (): void => {
        edges.forEach((edge, index) => {
            const from = nodes[edge.from];
            const to = nodes[edge.to];
            const line = edgeElements[index];
            line.setAttribute("x1", String(from.x));
            line.setAttribute("y1", String(from.y));
            line.setAttribute("x2", String(to.x));
            line.setAttribute("y2", String(to.y));
        });
    };
    updateEdges();

    const finishDrag = (event: PointerEvent): void => {
        if (!activeDrag || event.pointerId !== activeDrag.pointerId) return;
        const group = nodeGroups[activeDrag.index];
        group.removeAttribute("data-dragging");
        if (activeDrag.moved) {
            suppressNextClick(group);
        }
        activeDrag = null;
    };

    svg.addEventListener("pointermove", (event) => {
        if (!activeDrag || event.pointerId !== activeDrag.pointerId) return;
        const point = pointerToGraphPoint(svg, event);
        const node = nodes[activeDrag.index];
        const deltaX = point.x - activeDrag.start.x;
        const deltaY = point.y - activeDrag.start.y;
        if (
            activeDrag.pointerType === "touch"
            && !activeDrag.moved
            && Math.abs(deltaY) > 6
            && Math.abs(deltaY) > Math.abs(deltaX)
        ) {
            nodeGroups[activeDrag.index].removeAttribute("data-dragging");
            activeDrag = null;
            return;
        }
        if (Math.abs(deltaX) + Math.abs(deltaY) > 3) {
            activeDrag.moved = true;
        }
        if (!activeDrag.moved) return;
        event.preventDefault();
        node.x = clamp(point.x, 18, CONNECTION_GRAPH_WIDTH - 18);
        node.y = clamp(point.y, 18, CONNECTION_GRAPH_HEIGHT - 18);
        updateNodeGroup(nodeGroups[activeDrag.index], node);
        updateEdges();
    });
    svg.addEventListener("pointerup", finishDrag);
    svg.addEventListener("pointercancel", finishDrag);
    svg.addEventListener("mouseleave", () => {
        if (!activeDrag) return;
        nodeGroups[activeDrag.index].removeAttribute("data-dragging");
        activeDrag = null;
    });

    viewport.appendChild(svg);
}

function findDuplicateBaseLabels(nodeNames: readonly string[]): Set<string> {
    const counts = new Map<string, number>();
    for (const name of nodeNames) {
        const key = basenameWithoutMarkdown(name).toLowerCase();
        counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return new Set([...counts.entries()]
        .filter(([, count]) => count > 1)
        .map(([name]) => name));
}

function formatConnectionGraphLabel(
    noteName: string,
    duplicateBaseLabels: ReadonlySet<string>,
): string {
    const baseName = basenameWithoutMarkdown(noteName);
    const label = duplicateBaseLabels.has(baseName.toLowerCase())
        ? noteName.replace(/\.md$/i, "")
        : baseName;
    return truncateMiddle(label, MAX_CONNECTION_LABEL_CHARS);
}

function basenameWithoutMarkdown(noteName: string): string {
    const normalized = normalizeNoteNodeName(noteName).replace(/\/$/g, "");
    const parts = normalized.split("/").filter(Boolean);
    const baseName = parts.length > 0 ? parts[parts.length - 1] : normalized;
    return (baseName || normalized || "Untitled").replace(/\.md$/i, "");
}

function truncateMiddle(value: string, maxLength: number): string {
    if (value.length <= maxLength) return value;
    const suffixLength = Math.floor((maxLength - 3) / 2);
    const prefixLength = maxLength - 3 - suffixLength;
    return `${value.slice(0, prefixLength)}...${value.slice(value.length - suffixLength)}`;
}

function buildConnectionGraphModel(
    nodeNames: readonly string[],
    connections?: readonly NoteConnection[],
): { nodes: ConnectionGraphNode[]; edges: ConnectionGraphEdge[] } {
    const duplicateBaseLabels = findDuplicateBaseLabels(nodeNames);
    const positions = calculateConnectionGraphPositions(nodeNames.length);
    const nodes = nodeNames.map((name, index): ConnectionGraphNode => {
        const color = CONNECTION_NODE_PALETTE[index % CONNECTION_NODE_PALETTE.length];
        return {
            name,
            label: formatConnectionGraphLabel(name, duplicateBaseLabels),
            x: positions[index]?.x ?? CONNECTION_GRAPH_WIDTH / 2,
            y: positions[index]?.y ?? CONNECTION_GRAPH_HEIGHT / 2,
            radius: index === 0 ? 3.5 : 2.75,
            fill: color.fill,
            stroke: color.stroke,
            current: index === 0,
        };
    });
    const nodeIndex = new Map(nodeNames.map((name, index) => [name, index]));
    const edges: ConnectionGraphEdge[] = [];
    const rendered = new Set<string>();
    const addEdge = (
        fromName: string,
        toName: string,
        strength: NoteConnection["strength"] = "medium",
    ): void => {
        const from = nodeIndex.get(normalizeNoteNodeName(fromName));
        const to = nodeIndex.get(normalizeNoteNodeName(toName));
        if (from === undefined || to === undefined || from === to) return;
        const key = [from, to].sort().join("-");
        if (rendered.has(key)) return;
        rendered.add(key);
        edges.push({ from, to, strength, color: connectionEdgeColor(strength, edges.length) });
    };

    if (connections && connections.length > 0) {
        for (const connection of connections) {
            addEdge(connection.fromNote, connection.toNote, connection.strength);
        }
    } else {
        for (const related of nodeNames.slice(1)) {
            addEdge(nodeNames[0], related);
        }
    }

    return { nodes, edges };
}

const CONNECTION_NODE_PALETTE = [
    { fill: "var(--pa-conn-node-fill-0, #38bdf8)", stroke: "var(--pa-conn-node-stroke-0, #0369a1)" },
    { fill: "var(--pa-conn-node-fill-1, #a78bfa)", stroke: "var(--pa-conn-node-stroke-1, #6d28d9)" },
    { fill: "var(--pa-conn-node-fill-2, #34d399)", stroke: "var(--pa-conn-node-stroke-2, #047857)" },
    { fill: "var(--pa-conn-node-fill-3, #f59e0b)", stroke: "var(--pa-conn-node-stroke-3, #b45309)" },
    { fill: "var(--pa-conn-node-fill-4, #fb7185)", stroke: "var(--pa-conn-node-stroke-4, #be123c)" },
    { fill: "var(--pa-conn-node-fill-5, #2dd4bf)", stroke: "var(--pa-conn-node-stroke-5, #0f766e)" },
    { fill: "var(--pa-conn-node-fill-6, #c084fc)", stroke: "var(--pa-conn-node-stroke-6, #7e22ce)" },
    { fill: "var(--pa-conn-node-fill-7, #84cc16)", stroke: "var(--pa-conn-node-stroke-7, #4d7c0f)" },
];

function calculateConnectionGraphPositions(count: number): Array<{ x: number; y: number }> {
    if (count <= 0) return [];
    const center = { x: 132, y: 112 };
    const positions = [center];
    const relatedCount = count - 1;
    if (relatedCount <= 0) return positions;

    for (let i = 0; i < relatedCount; i++) {
        const angle = relatedCount === 1
            ? 0
            : -Math.PI * 0.52 + (i / (relatedCount - 1)) * Math.PI * 1.04;
        positions.push({
            x: Math.round(center.x + Math.cos(angle) * 112),
            y: Math.round(center.y + Math.sin(angle) * 76),
        });
    }
    return positions.map((point) => ({
        x: clamp(point.x, 28, CONNECTION_GRAPH_WIDTH - 48),
        y: clamp(point.y, 26, CONNECTION_GRAPH_HEIGHT - 26),
    }));
}

function connectionEdgeColor(strength: NoteConnection["strength"], index: number): string {
    if (strength === "strong") return "var(--pa-conn-edge-strong, #0ea5e9)";
    if (strength === "weak") return "var(--pa-conn-edge-weak, rgba(14, 165, 233, 0.3))";
    return ["#22c55e", "#f59e0b", "#ec4899", "#14b8a6"][index % 4];
}

function pointerToGraphPoint(svg: SVGSVGElement, event: PointerEvent): { x: number; y: number } {
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
        return { x: CONNECTION_GRAPH_WIDTH / 2, y: CONNECTION_GRAPH_HEIGHT / 2 };
    }
    return {
        x: ((event.clientX - rect.left) / rect.width) * CONNECTION_GRAPH_WIDTH,
        y: ((event.clientY - rect.top) / rect.height) * CONNECTION_GRAPH_HEIGHT,
    };
}

function updateNodeGroup(group: SVGGElement, node: ConnectionGraphNode): void {
    group.setAttribute("transform", `translate(${node.x} ${node.y})`);
    const label = group.querySelector<SVGTextElement>(".pa-pagelet-panel-connection-node-label");
    if (!label) return;
    const labelOnRight = node.x < CONNECTION_GRAPH_WIDTH * 0.68;
    label.setAttribute("x", String(labelOnRight ? node.radius + 9 : -node.radius - 9));
    label.setAttribute("y", "4");
    label.setAttribute("text-anchor", labelOnRight ? "start" : "end");
}

/** Build a connection item for the list below the map. */
function renderConnectionItem(
    conn: NoteConnection,
    locale: PageletLocale = "en",
): HTMLElement {
    const item = el("div", "pa-pagelet-panel-timeline-item");

    // Dot with strength-based color
    const line = el("div", "pa-pagelet-panel-timeline-line");
    const dotClass = conn.strength === "strong"
        ? "pa-pagelet-panel-timeline-dot pa-pagelet-panel-timeline-dot--accent"
        : "pa-pagelet-panel-timeline-dot";
    line.appendChild(el("div", dotClass));
    line.appendChild(el("div", "pa-pagelet-panel-timeline-connector"));
    item.appendChild(line);

    // Content
    const content = el("div", "pa-pagelet-panel-timeline-content");
    content.appendChild(
        el("div", "pa-pagelet-panel-timeline-title",
            `${conn.fromNote} ↔ ${conn.toNote}`),
    );

    const strengthLabel = pageletT(
        `pagelet.panel.discovery.strength.${conn.strength}`, locale,
    );
    content.appendChild(
        el("div", "pa-pagelet-panel-timeline-meta", strengthLabel),
    );

    if (conn.sharedConcepts.length > 0) {
        const sep = locale === "zh" ? "、" : ", ";
        content.appendChild(
            el("div", "pa-pagelet-panel-timeline-insight",
                pageletT("pagelet.panel.discovery.sharedConceptsList", locale, {
                    concepts: conn.sharedConcepts.join(sep),
                })),
        );
    }

    item.appendChild(content);
    return item;
}

// ---------------------------------------------------------------------------
// Summary preview layout
// ---------------------------------------------------------------------------

/**
 * Render recap or generated review markdown preview.
 *
 * Displays generated markdown content as formatted HTML preview.
 * When an Obsidian `App` and `Component` are provided, uses the
 * native `MarkdownRenderer.render()` for full-fidelity rendering
 * (internal links, callouts, code blocks, etc.).  Falls back to
 * the lightweight `simpleMarkdownRender` for test environments
 * where Obsidian APIs are unavailable.
 */
export function renderSummaryPreview(
    container: HTMLElement,
    markdown: string,
    app?: App,
    component?: Component,
    sourcePath?: string,
    locale: PageletLocale = "en",
    renderNativeMarkdown?: (host: HTMLElement, markdown: string) => HTMLElement,
): void {
    clearChildren(container);

    const wrapper = el("div", "pa-pagelet-panel-timeline");

    wrapper.appendChild(
        el("div", "pa-pagelet-panel-timeline-section-label",
            pageletT("pagelet.panel.layout.summaryPreview", locale)),
    );

    const preview = el("div", "pa-pagelet-panel-summary-preview");

    const controls = renderNativeMarkdown?.(preview, markdown);
    if (!renderNativeMarkdown && app && component) {
        // Use Obsidian's native markdown renderer
        void Promise.resolve(MarkdownRenderer.render(
            app,
            markdown,
            preview,
            sourcePath ?? "",
            component,
        )).catch(() => {
            clearChildren(preview);
            renderSimpleMarkdownPreview(preview, markdown);
        });
    } else if (!renderNativeMarkdown) {
        // Fallback for environments without App/Component (tests)
        renderSimpleMarkdownPreview(preview, markdown);
    }

    const cardWrap = el("div", "pa-pagelet-panel-card-wrap");
    cardWrap.appendChild(preview);
    if (controls) cardWrap.appendChild(controls);
    wrapper.appendChild(cardWrap);

    container.appendChild(wrapper);
}

/** Minimal markdown renderer for preview purposes. */
export function renderSimpleMarkdownPreview(container: HTMLElement, md: string): void {
    const lines = md.split("\n");

    for (const raw of lines) {
        const line = raw.trimEnd();
        if (line.startsWith("## ")) {
            container.appendChild(el("h4", "pa-pagelet-panel-preview-h2", line.slice(3)));
        } else if (line.startsWith("# ")) {
            container.appendChild(el("h3", "pa-pagelet-panel-preview-h1", line.slice(2)));
        } else if (line.startsWith("- ")) {
            container.appendChild(el("div", "pa-pagelet-panel-preview-li", `• ${line.slice(2)}`));
        } else if (line.trim() === "") {
            container.appendChild(el("br"));
        } else {
            container.appendChild(el("p", "pa-pagelet-panel-preview-p", line));
        }
    }
}
