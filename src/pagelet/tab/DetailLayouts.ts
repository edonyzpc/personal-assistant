/* Copyright 2023 edonyzpc */

/**
 * Pagelet -- detail layout renderers.
 *
 * Each function populates a container element with layout-specific
 * DOM content. Layout types:
 *
 *  - review:   Timeline-based review of recent note activity.
 *  - current:  Current note AI analysis.
 *  - discover: Connection map + related notes list.
 *  - summary:  Recap or generated review markdown preview.
 *
 * CSS classes use the `pa-pagelet-detail-` prefix to avoid collisions.
 */

import { Component, MarkdownRenderer } from "obsidian";
import type { App } from "obsidian";

import type { NoteConnection, PageletFinding, PageletReadingPosition } from "./detail-types";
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

export interface PageletLayoutRenderOptions {
    onSuggestionRenderer?: (renderer: SuggestionCardRenderer) => void;
    onSuggestionSourceClick?: (finding: PageletFinding, sourceId: string) => void;
    onSuggestionAccept?: (finding: PageletFinding) => void;
    onSuggestionDismiss?: (finding: PageletFinding) => void;
    onRelatedNoteClick?: (noteName: string, finding: PageletFinding) => void;
    onConnectionNodeClick?: (noteName: string, sourcePath?: string) => void;
    onResearchFinding?: (finding: PageletFinding) => void;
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
        sourcesExpanded: Array.from(body.querySelectorAll(".pa-pagelet-detail-source-toggle"))
            .map(toggle => toggle.getAttribute("aria-expanded") === "true"),
    };
}

export function restorePageletReadingPosition(body: HTMLElement, position: PageletReadingPosition): void {
    Array.from(body.querySelectorAll(".pa-pagelet-detail-source-toggle")).forEach((toggle, index) => {
        setPageletSourceDisclosureExpanded(toggle, position.sourcesExpanded[index] === true);
    });
}

export function restorePageletSourceDisclosures(body: HTMLElement, disclosures: readonly string[]): void {
    for (const toggle of Array.from(body.querySelectorAll<HTMLElement>(".pa-pagelet-detail-source-toggle"))) {
        const disclosure = toggle.getAttribute("data-pa-source-disclosure") ?? "sources";
        setPageletSourceDisclosureExpanded(toggle, disclosures.includes(disclosure));
    }
}

function setPageletSourceDisclosureExpanded(toggle: Element, expanded: boolean): void {
    toggle.setAttribute("aria-expanded", String(expanded));
    const chips = toggle.parentElement?.querySelector(".pa-pagelet-detail-source-chips");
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
        disclosures: Array.from(body.querySelectorAll<HTMLElement>('.pa-pagelet-detail-source-toggle'))
            .filter(toggle => toggle.getAttribute('aria-expanded') === 'true')
            .map(toggle => toggle.getAttribute('data-pa-source-disclosure') ?? 'sources') };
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
    findings: PageletFinding[],
    locale: PageletLocale = "en",
    options: PageletLayoutRenderOptions = {},
): void {
    clearChildren(container);

    const timeline = el("div", "pa-pagelet-detail-timeline");
    if (findings.length === 0) {
        timeline.appendChild(el("div", "pa-pagelet-detail-timeline-section-label",
            pageletT("pagelet.detail.empty", locale)));
        container.appendChild(timeline);
        return;
    }

    // Group findings by date label (uses timestamp or falls back to index)
    const groups = groupByDate(findings);

    let groupIdx = 0;
    for (const [label, items] of groups) {
        if (groupIdx > 0) {
            timeline.appendChild(el("div", "pa-pagelet-detail-timeline-divider"));
        }
        timeline.appendChild(
            el("div", "pa-pagelet-detail-timeline-section-label", label),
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
    findings: PageletFinding[],
): Array<[string, PageletFinding[]]> {
    const groups = new Map<string, PageletFinding[]>();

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
    finding: PageletFinding,
    locale: PageletLocale = "en",
    options: PageletLayoutRenderOptions = {},
    renderInsightAsMarkdown = false,
): HTMLElement {
    const item = el("div", "pa-pagelet-detail-timeline-item");

    if (options.reading) {
        item.classList.add("pa-pagelet-reading-item");
    } else {
        // Left column: dot + connector
        const line = el("div", "pa-pagelet-detail-timeline-line");
        const dotClass = finding.insightText
            ? "pa-pagelet-detail-timeline-dot pa-pagelet-detail-timeline-dot--accent"
            : "pa-pagelet-detail-timeline-dot";
        line.appendChild(el("div", dotClass));
        line.appendChild(el("div", "pa-pagelet-detail-timeline-connector"));
        item.appendChild(line);
    }

    // Right column: content
    const content = el("div", "pa-pagelet-detail-timeline-content");
    if (options.reading) content.classList.add("pa-pagelet-reading-content");
    if (finding.suggestion) {
        const mount = el("div", "pa-pagelet-detail-suggestion-card-host");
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

    const titleDuplicatesMarkdown = options.reading
        && firstMarkdownHeadingMatchesTitle(finding);
    if (!titleDuplicatesMarkdown) {
        content.appendChild(
            el("div", "pa-pagelet-detail-timeline-title", finding.title),
        );
    }
    const descriptionDuplicatesInsight = Boolean(
        finding.description
        && finding.insightText
        && finding.description.trim() === finding.insightText.trim(),
    );
    if (finding.description && !descriptionDuplicatesInsight) {
        content.appendChild(
            el("div", "pa-pagelet-detail-timeline-meta", finding.description),
        );
    }
    if (finding.insightText) {
        const insight = el("div", "pa-pagelet-detail-timeline-insight");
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

    if (finding.actionStatus || finding.actions?.length) {
        const actionRegion = el("div", "pa-pagelet-detail-finding-actions");
        renderPageletFindingActions(actionRegion, finding);
        content.appendChild(actionRegion);
    }

    item.appendChild(content);
    return item;
}

export function renderPageletFindingActions(content: HTMLElement, finding: PageletFinding): void {
    clearChildren(content);
    if (finding.actionStatus) {
        const status = el(
            "div",
            `pa-pagelet-detail-action-status pa-pagelet-detail-action-status--${finding.actionStatus.tone ?? "neutral"}`,
        );
        status.setAttribute("role", "status");
        status.setAttribute("aria-live", "polite");
        if (finding.actionStatus.busy) status.setAttribute("aria-busy", "true");
        status.appendChild(el("div", "pa-pagelet-detail-action-status-label", finding.actionStatus.label));
        if (finding.actionStatus.detail) {
            status.appendChild(el("div", "pa-pagelet-detail-action-status-detail", finding.actionStatus.detail));
        }
        if (finding.actionStatus.preview) {
            status.appendChild(el("pre", "pa-pagelet-detail-action-status-preview", finding.actionStatus.preview));
        }
        content.appendChild(status);
    }

    // Action buttons
    if (finding.actions && finding.actions.length > 0) {
        const actionsRow = el("div", "pa-pagelet-detail-timeline-actions");
        for (const action of finding.actions) {
            const classes = [
                "pa-pagelet-detail-timeline-action-btn",
                action.primary ? "pa-pagelet-detail-timeline-action-btn--primary" : "",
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
    container: HTMLElement, findings: PageletFinding[], locale: PageletLocale,
    options: PageletLayoutRenderOptions,
): void {
    updateRealSourceGraph(container, findings, locale, options);
    const items = Array.from(container.querySelectorAll<HTMLElement>('.pa-pagelet-detail-timeline-item'));
    findings.filter(finding => finding.insightText).forEach((finding, index) => {
        const item = items[index];
        const title = item?.querySelector('.pa-pagelet-detail-timeline-title');
        if (title) title.textContent = finding.title;
        const actions = item?.querySelector<HTMLElement>('.pa-pagelet-detail-finding-actions');
        if (actions) renderPageletFindingActions(actions, finding);
    });
    const sources = container.querySelector<HTMLElement>('.pa-pagelet-detail-source-section');
    const paths = collectDiscoverySourcePaths(findings);
    const currentPaths = Array.from(sources?.querySelectorAll('.pa-pagelet-detail-source-chip') ?? [])
        .map(chip => chip.getAttribute('title'));
    if (paths.length === currentPaths.length && paths.every((path, index) => path === currentPaths[index])) return;
    const expanded = sources?.querySelector('.pa-pagelet-detail-source-toggle')?.getAttribute('aria-expanded') === 'true';
    const wrapper = sources?.parentElement ?? container.querySelector('.pa-pagelet-detail-timeline');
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
            next.querySelector('.pa-pagelet-detail-source-toggle')?.setAttribute('aria-expanded', 'true');
            next.querySelector('.pa-pagelet-detail-source-chips')?.removeAttribute('hidden');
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
    findings: PageletFinding[],
    locale: PageletLocale = "en",
    options: PageletLayoutRenderOptions = {},
): void {
    clearChildren(container);

    const wrapper = el("div", "pa-pagelet-detail-timeline");
    const hasSuggestions = findings.some((finding) => Boolean(finding.suggestion));

    // Summary card (first finding is treated as the summary)
    if (findings.length > 0 && !hasSuggestions) {
        wrapper.appendChild(
            el("div", "pa-pagelet-detail-timeline-section-label", findings[0].title),
        );

        const summaryCard = el("div", "pa-pagelet-detail-summary-card");
        summaryCard.appendChild(
            el("div", "pa-pagelet-detail-summary-title", findings[0].title),
        );
        summaryCard.appendChild(
            el("div", "pa-pagelet-detail-summary-meta", findings[0].description),
        );
        const cardWrap = el("div", "pa-pagelet-detail-card-wrap");
        cardWrap.appendChild(summaryCard);
        wrapper.appendChild(cardWrap);
    }

    // AI analysis items
    const startIndex = hasSuggestions ? 0 : 1;
    if (findings.length > startIndex) {
        wrapper.appendChild(
            el("div", "pa-pagelet-detail-timeline-section-label",
                pageletT("pagelet.detail.current.analysis", locale)),
        );

        for (let i = startIndex; i < findings.length; i++) {
            wrapper.appendChild(renderTimelineItem(findings[i], locale, options));
        }
    } else {
        wrapper.appendChild(el("div", "pa-pagelet-detail-timeline-section-label",
            pageletT("pagelet.detail.cards.empty", locale)));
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
    findings: PageletFinding[],
    connections?: NoteConnection[],
    locale: PageletLocale = "en",
    options: PageletLayoutRenderOptions = {},
): void {
    clearChildren(container);

    const wrapper = el("div", "pa-pagelet-detail-timeline");

    const sourcePaths = collectDiscoverySourcePaths(findings);
    if (options.reading) {
        const layout = el("div", "pa-pagelet-reading-layout");
        const main = el("article", "pa-pagelet-reading-main");
        for (const finding of findings) {
            if (finding.insightText) main.appendChild(renderTimelineItem(finding, locale, options, true));
        }
        const aside = el("aside", "pa-pagelet-reading-aside");
        const graph = renderRealSourceGraph(aside, findings, locale, options);
        if (graph) aside.appendChild(graph);
        if (sourcePaths.length > 0) {
            aside.appendChild(renderCollapsibleSourceSection(
                sourcePaths,
                locale,
                options.sourcePath,
                options.onConnectionNodeClick,
                options.onSourceDisclosureChange,
            ));
        }
        layout.appendChild(main);
        layout.appendChild(aside);
        wrapper.appendChild(layout);
        container.appendChild(wrapper);
        return;
    }
    const singleNoteInsight = findings.some((finding) => finding.insightText)
        && sourcePaths.length === 1
        && !connections?.length;

    // Connection map section
    if (!singleNoteInsight) {
        wrapper.appendChild(
            el("div", "pa-pagelet-detail-timeline-section-label",
                pageletT("pagelet.detail.discovery.map", locale)),
        );
        const mapWrap = el("div", "pa-pagelet-detail-card-wrap");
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
            el("div", "pa-pagelet-detail-timeline-divider"),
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
            el("div", "pa-pagelet-detail-timeline-divider"),
        );
        wrapper.appendChild(
            el("div", "pa-pagelet-detail-timeline-section-label",
                pageletT("pagelet.detail.discovery.connections", locale)),
        );

        for (const conn of connections) {
            wrapper.appendChild(renderConnectionItem(conn, locale));
        }
    }

    // Additional findings below connections
    if (findings.length > 0) {
        wrapper.appendChild(
            el("div", "pa-pagelet-detail-timeline-divider"),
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
const MAX_REAL_SOURCE_GRAPH_NODES = 4;
const REAL_SOURCE_GRAPH_WIDTH = 260;
const REAL_SOURCE_GRAPH_HEIGHT = 220;
const REAL_SOURCE_GRAPH_SVG_NS = "http://www.w3.org/2000/svg";
let connectionGraphTitleSequence = 0;

function createHostElement<K extends keyof HTMLElementTagNameMap>(
    host: Element,
    tag: K,
    className?: string,
    text?: string,
): HTMLElementTagNameMap[K] {
    const node = host.ownerDocument.win.createEl(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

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

function firstMarkdownHeadingMatchesTitle(finding: PageletFinding): boolean {
    if (!finding.insightText) return false;
    const title = finding.title.trim().replace(/…$/, "");
    const heading = /^\s{0,3}#{1,6}[ \t]+(.+?)\s*#*\s*$/m.exec(finding.insightText);
    if (heading?.[1]?.trim().startsWith(title)) return true;
    return finding.insightText.replace(/^\s*[-*>#]+\s*/gm, "").replace(/\s+/g, " ").trim().startsWith(title);
}

function realSourceGraphIdentity(
    findings: readonly PageletFinding[],
): string {
    const primary = findings.find(finding => finding.insightText);
    return [
        primary?.title ?? "",
        ...collectDiscoverySourcePaths(findings),
    ].join("\n");
}

function renderRealSourceGraph(
    host: HTMLElement,
    findings: readonly PageletFinding[],
    locale: PageletLocale,
    options: PageletLayoutRenderOptions,
): HTMLElement | null {
    const primary = findings.find(finding => finding.insightText);
    const allPaths = collectDiscoverySourcePaths(findings);
    const hasMore = allPaths.length > MAX_REAL_SOURCE_GRAPH_NODES;
    const paths = allPaths.slice(0, hasMore ? 3 : MAX_REAL_SOURCE_GRAPH_NODES);
    if (!primary || paths.length === 0) return null;

    const graph = createHostElement(host, "div", "pa-pagelet-source-graph");
    graph.setAttribute("data-pagelet-source-graph", "");
    graph.setAttribute("role", "group");
    graph.setAttribute("aria-label", pageletT("pagelet.reading.sourceGraph.ariaLabel", locale));
    graph.setAttribute("data-pagelet-source-identity", realSourceGraphIdentity(findings));

    const doc = host.ownerDocument;
    const svg = doc.createElementNS(REAL_SOURCE_GRAPH_SVG_NS, "svg");
    svg.setAttribute("class", "pa-pagelet-source-graph-lines");
    svg.setAttribute("viewBox", `0 0 ${REAL_SOURCE_GRAPH_WIDTH} ${REAL_SOURCE_GRAPH_HEIGHT}`);
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("preserveAspectRatio", "none");
    graph.appendChild(svg);

    const center = createHostElement(host, "div", "pa-pagelet-source-graph-center");
    center.setAttribute("aria-hidden", "true");
    const centerIcon = doc.createElementNS(REAL_SOURCE_GRAPH_SVG_NS, "svg");
    centerIcon.setAttribute("viewBox", "0 0 24 24");
    const centerPath = doc.createElementNS(REAL_SOURCE_GRAPH_SVG_NS, "path");
    centerPath.setAttribute("d", "M9 18h6M10 22h4M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5");
    centerIcon.appendChild(centerPath);
    center.appendChild(centerIcon);
    graph.appendChild(center);

    paths.forEach((path, index) => {
        const { xPercent, yPercent } = realSourceGraphPosition(index, paths.length, hasMore);

        const line = doc.createElementNS(REAL_SOURCE_GRAPH_SVG_NS, "line");
        line.setAttribute("class", "pa-pagelet-source-graph-edge");
        line.setAttribute("x1", String(REAL_SOURCE_GRAPH_WIDTH / 2));
        line.setAttribute("y1", String(REAL_SOURCE_GRAPH_HEIGHT / 2));
        line.setAttribute("x2", String(xPercent * REAL_SOURCE_GRAPH_WIDTH / 100));
        line.setAttribute("y2", String(yPercent * REAL_SOURCE_GRAPH_HEIGHT / 100));
        svg.appendChild(line);

        const label = shortSourceGraphLabel(filenameFromPath(path));
        const node = createHostElement(host, "button", "pa-pagelet-source-graph-node");
        node.setAttribute("type", "button");
        node.setAttribute("data-pagelet-source-path", path);
        node.style.setProperty("--pa-pagelet-source-x", `${xPercent}%`);
        node.style.setProperty("--pa-pagelet-source-y", `${yPercent}%`);
        node.setAttribute("title", path);
        node.setAttribute("aria-label", `${label}: ${path}`);
        const dot = createHostElement(host, "span", "pa-pagelet-source-graph-node-dot");
        dot.setAttribute("aria-hidden", "true");
        node.appendChild(dot);
        node.appendChild(createHostElement(host, "span", "pa-pagelet-source-graph-node-label", label));
        node.addEventListener("click", (event) => {
            event.preventDefault();
            event.stopPropagation();
            options.onConnectionNodeClick?.(path, options.sourcePath);
        });
        node.addEventListener("keydown", (event) => {
            if (event.key !== "Enter" && event.key !== " ") return;
            event.preventDefault();
            event.stopPropagation();
            options.onConnectionNodeClick?.(path, options.sourcePath);
        });
        graph.appendChild(node);
    });

    if (hasMore) {
        const more = createHostElement(
            host,
            "div",
            "pa-pagelet-source-graph-more",
            `+${allPaths.length - paths.length}`,
        );
        const moreLabel = pageletT("pagelet.reading.sourceGraph.more", locale, {
            count: allPaths.length - paths.length,
        });
        more.setAttribute("title", moreLabel);
        more.setAttribute("aria-label", moreLabel);
        more.style.setProperty("--pa-pagelet-source-x", "75%");
        more.style.setProperty("--pa-pagelet-source-y", "78%");
        graph.appendChild(more);
    }

    return graph;
}

function realSourceGraphPosition(index: number, count: number, hasMore: boolean): {
    xPercent: number;
    yPercent: number;
} {
    if (count === 1) return { xPercent: 50, yPercent: 14 };
    if (count === 2) {
        return index === 0
            ? { xPercent: 25, yPercent: 22 }
            : { xPercent: 75, yPercent: 78 };
    }
    if (hasMore) {
        return index < 2
            ? { xPercent: index === 0 ? 25 : 75, yPercent: 22 }
            : { xPercent: 25, yPercent: 78 };
    }
    if (count === 3) {
        return index === 2
            ? { xPercent: 50, yPercent: 82 }
            : { xPercent: index === 0 ? 25 : 75, yPercent: 22 };
    }
    const rows = Math.ceil(count / 2);
    const row = Math.floor(index / 2);
    const column = index % 2;
    const yPercent = 22 + (row * 56 / Math.max(rows - 1, 1));
    return { xPercent: column === 0 ? 25 : 75, yPercent };
}

function shortSourceGraphLabel(label: string): string {
    return label.length > 18 ? `${label.slice(0, 15)}…` : label;
}

function updateRealSourceGraph(
    container: HTMLElement,
    findings: readonly PageletFinding[],
    locale: PageletLocale,
    options: PageletLayoutRenderOptions,
): void {
    const host = container.querySelector<HTMLElement>(".pa-pagelet-reading-aside")
        ?? container.querySelector<HTMLElement>(".pa-pagelet-detail-timeline")
        ?? container;
    const current = host.querySelector<HTMLElement>("[data-pagelet-source-graph]");
    const identity = realSourceGraphIdentity(findings);
    if (current?.getAttribute("data-pagelet-source-identity") === identity) return;
    current?.remove();
    if (collectDiscoverySourcePaths(findings).length === 0) return;

    const next = renderRealSourceGraph(host, findings, locale, options);
    if (!next) return;
    const sourceSection = host.querySelector(".pa-pagelet-detail-source-section");
    if (sourceSection) host.insertBefore(next, sourceSection);
    else host.appendChild(next);
}

function collectDiscoverySourcePaths(findings: readonly PageletFinding[]): string[] {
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
    const section = el("div", "pa-pagelet-detail-source-section");

    const toggle = el("button", "pa-pagelet-detail-source-toggle");
    toggle.setAttribute("type", "button");
    toggle.setAttribute("aria-expanded", "false");
    toggle.setAttribute("data-pa-source-disclosure", "sources");
    const chevron = el("span", "pa-pagelet-detail-source-toggle-chevron", "›");
    const label = el("span", "pa-pagelet-detail-source-toggle-label",
        pageletT("pagelet.recap.detail.sources", locale));
    const count = el("span", "pa-pagelet-detail-source-toggle-count",
        String(sourcePaths.length));
    toggle.appendChild(chevron);
    toggle.appendChild(label);
    toggle.appendChild(count);
    section.appendChild(toggle);

    const chipContainer = el("div", "pa-pagelet-detail-source-chips");
    chipContainer.setAttribute("hidden", "");
    for (const path of sourcePaths) {
        const chip = el("span", "pa-pagelet-detail-source-chip", filenameFromPath(path));
        chip.setAttribute("title", path);
        if (onSourceClick) {
            chip.classList.add("pa-pagelet-detail-source-chip--clickable");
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
    findings: PageletFinding[],
    connections?: NoteConnection[],
    locale: PageletLocale = "en",
    sourcePath?: string,
    onNodeClick?: (noteName: string, sourcePath?: string) => void,
    collapsible = false,
): HTMLElement {
    const map = el("div", "pa-pagelet-detail-connection-map");
    const viewport = el("div", "pa-pagelet-detail-connection-graph-wrap");
    map.appendChild(viewport);

    const nodeNames = collectConnectionNodeNames(findings, connections, sourcePath);
    if (nodeNames.length === 0) {
        viewport.appendChild(el("div", "pa-pagelet-detail-connection-empty",
            pageletT("pagelet.detail.discovery.emptyMap", locale)));
        return map;
    }

    renderInteractiveConnectionGraph(viewport, nodeNames, connections, locale, sourcePath, onNodeClick);
    if (!collapsible) return map;

    const details = el("details", "pa-pagelet-detail-connection-graph-details");
    details.open = true;
    const summary = el("summary", "pa-pagelet-detail-connection-graph-summary",
        pageletT("pagelet.detail.discovery.map", locale));
    summary.addEventListener("click", event => {
        event.preventDefault();
        details.open = !details.open;
    });
    details.appendChild(summary);
    details.appendChild(map);
    return details;
}

function collectConnectionNodeNames(
    findings: readonly PageletFinding[],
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
    svg.setAttribute("class", "pa-pagelet-detail-connection-graph");
    svg.setAttribute("viewBox", `0 0 ${CONNECTION_GRAPH_WIDTH} ${CONNECTION_GRAPH_HEIGHT}`);
    svg.setAttribute("role", "group");
    svg.setAttribute("aria-label", pageletT("pagelet.detail.discovery.graphAriaLabel", locale));

    const edgeLayer = doc.createElementNS(CONNECTION_GRAPH_SVG_NS, "g");
    edgeLayer.setAttribute("class", "pa-pagelet-detail-connection-edge-layer");
    const nodeLayer = doc.createElementNS(CONNECTION_GRAPH_SVG_NS, "g");
    nodeLayer.setAttribute("class", "pa-pagelet-detail-connection-node-layer");
    svg.appendChild(edgeLayer);
    svg.appendChild(nodeLayer);

    const edgeElements = edges.map((edge) => {
        const line = doc.createElementNS(CONNECTION_GRAPH_SVG_NS, "line");
        line.setAttribute("class", `pa-pagelet-detail-connection-edge pa-pagelet-detail-connection-edge--${edge.strength}`);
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
            "pa-pagelet-detail-connection-node",
            node.current ? "pa-pagelet-detail-connection-node--current" : "",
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
        hit.setAttribute("class", "pa-pagelet-detail-connection-node-hit");
        hit.setAttribute("r", String(Math.max(node.radius + 12, 26)));
        group.appendChild(hit);

        const circle = doc.createElementNS(CONNECTION_GRAPH_SVG_NS, "circle");
        circle.setAttribute("class", "pa-pagelet-detail-connection-node-dot");
        circle.setAttribute("r", String(node.radius));
        circle.setAttribute("style", `fill: ${node.fill}; stroke: ${node.stroke}`);
        group.appendChild(circle);

        const text = doc.createElementNS(CONNECTION_GRAPH_SVG_NS, "text");
        text.setAttribute("class", "pa-pagelet-detail-connection-node-label");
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
    const label = group.querySelector<SVGTextElement>(".pa-pagelet-detail-connection-node-label");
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
    const item = el("div", "pa-pagelet-detail-timeline-item");

    // Dot with strength-based color
    const line = el("div", "pa-pagelet-detail-timeline-line");
    const dotClass = conn.strength === "strong"
        ? "pa-pagelet-detail-timeline-dot pa-pagelet-detail-timeline-dot--accent"
        : "pa-pagelet-detail-timeline-dot";
    line.appendChild(el("div", dotClass));
    line.appendChild(el("div", "pa-pagelet-detail-timeline-connector"));
    item.appendChild(line);

    // Content
    const content = el("div", "pa-pagelet-detail-timeline-content");
    content.appendChild(
        el("div", "pa-pagelet-detail-timeline-title",
            `${conn.fromNote} ↔ ${conn.toNote}`),
    );

    const strengthLabel = pageletT(
        `pagelet.detail.discovery.strength.${conn.strength}`, locale,
    );
    content.appendChild(
        el("div", "pa-pagelet-detail-timeline-meta", strengthLabel),
    );

    if (conn.sharedConcepts.length > 0) {
        const sep = locale === "zh" ? "、" : ", ";
        content.appendChild(
            el("div", "pa-pagelet-detail-timeline-insight",
                pageletT("pagelet.detail.discovery.sharedConceptsList", locale, {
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

    const wrapper = el("div", "pa-pagelet-detail-timeline");

    wrapper.appendChild(
        el("div", "pa-pagelet-detail-timeline-section-label",
            pageletT("pagelet.detail.layout.summaryPreview", locale)),
    );

    const preview = el("div", "pa-pagelet-detail-summary-preview");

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

    const cardWrap = el("div", "pa-pagelet-detail-card-wrap");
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
            container.appendChild(el("h4", "pa-pagelet-detail-preview-h2", line.slice(3)));
        } else if (line.startsWith("# ")) {
            container.appendChild(el("h3", "pa-pagelet-detail-preview-h1", line.slice(2)));
        } else if (line.startsWith("- ")) {
            container.appendChild(el("div", "pa-pagelet-detail-preview-li", `• ${line.slice(2)}`));
        } else if (line.trim() === "") {
            container.appendChild(el("br"));
        } else {
            container.appendChild(el("p", "pa-pagelet-detail-preview-p", line));
        }
    }
}
