/* Copyright 2023 edonyzpc */

/**
 * Pagelet Detail regressions with a small DOM and an observable Obsidian menu.
 */

import { afterAll, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { installObsidianDocumentHelpers } from "./helpers/obsidian-dom";
import type { SavedInsightListProps } from '../src/pagelet/ui/SavedInsightList';
import { pageletT } from "../src/locales/pagelet";

const mockSavedLists: Array<{ props: SavedInsightListProps; update: jest.Mock<(props: SavedInsightListProps) => void>; notifyLayout: jest.Mock;
    rebindDocument: jest.Mock; unmount: jest.Mock }> = [];
jest.mock('../src/pagelet/ui/SavedInsightList', () => ({
    mountSavedInsightList: (_container: HTMLElement, props: SavedInsightListProps) => {
        const handle = { props, update: jest.fn((next: SavedInsightListProps) => { handle.props = next; }),
            notifyLayout: jest.fn(), rebindDocument: jest.fn(), unmount: jest.fn() };
        mockSavedLists.push(handle);
        return handle;
    },
}));

const mockMarkdownRender = jest.fn((
    _app: unknown,
    markdown: string,
    target: HTMLElement,
    _sourcePath: string,
    _component: unknown,
) => {
    const rendered = (globalThis as unknown as { document: Document }).document.createElement("div");
    rendered.className = "mermaid";
    rendered.textContent = markdown;
    target.appendChild(rendered);
    return Promise.resolve();
});

type ReadingMenuItem = { title: string; disabled: boolean; checked: boolean; click?: () => void };
let mockReadingMenu: ReadingMenuItem[] = [];

jest.mock("obsidian", () => ({
    Notice: jest.fn(),
    addIcon: jest.fn(),
    Menu: class {
        private readonly items: ReadingMenuItem[] = [];
        addItem(callback: (item: {
            setTitle(title: string): void;
            setIcon(icon: string): void;
            setChecked(checked: boolean): void;
            setDisabled(disabled: boolean): void;
            onClick(listener: () => void): void;
        }) => void): this {
            const entry: ReadingMenuItem = { title: "", disabled: false, checked: false };
            callback({
                setTitle: title => { entry.title = title; },
                setIcon: () => undefined,
                setChecked: checked => { entry.checked = checked; },
                setDisabled: disabled => { entry.disabled = disabled; },
                onClick: listener => { entry.click = listener; },
            });
            this.items.push(entry);
            return this;
        }
        addSeparator(): void {}
        showAtMouseEvent(): void { mockReadingMenu = this.items; }
    },
    setIcon: (element: HTMLElement) => {
        element.textContent = "";
        return element;
    },
    Component: class {
        load(): void {}
        unload(): void {}
    },
    MarkdownRenderer: {
        render: mockMarkdownRender,
    },
    ItemView: class {
        app: unknown;
        leaf: unknown;
        contentEl: unknown;

        constructor(leaf: unknown) {
            this.app = { vault: { getFileByPath: () => null } };
            this.leaf = leaf;
            this.contentEl = (globalThis as unknown as { document: Document }).document.createElement("div");
            (this.contentEl as FakeElement).isConnected = true;
        }
    },
}));

type Listener = (event: {
    stopPropagation(): void;
    preventDefault(): void;
    target?: unknown;
    [key: string]: unknown;
}) => void | Promise<void>;

class FakeElement {
    readonly tagName: string;
    className = "";
    private ownText = "";
    private attrs = new Map<string, string>();
    private listeners = new Map<string, Listener[]>();
    children: FakeElement[] = [];
    parent: FakeElement | null = null;
    isConnected = false;
    disabled = false;
    checked = false;
    scrollTop = 0;
    tabIndex = 0;
    value = "";
    hidden = false;
    clientHeight = 220;
    scrollHeight = 2000;
    readonly style = { setProperty: jest.fn() };

    readonly ownerDocument = globalThis.document;
    contains(target: FakeElement | null): boolean {
        for (let node = target; node; node = node.parent) if (node === this) return true;
        return false;
    }
    replaceChildren(...children: FakeElement[]): void {
        for (const child of [...this.children]) this.removeChild(child);
        this.ownText = '';
        for (const child of children) this.appendChild(child);
    }

    constructor(tagName: string) {
        this.tagName = tagName.toUpperCase();
    }

    get textContent(): string {
        return this.ownText + this.children.map((child) => child.textContent).join("");
    }

    set textContent(value: string | null) {
        this.ownText = value ?? "";
        this.children = [];
    }

    set innerHTML(_value: string) {
        this.ownText = "";
        for (const child of this.children) {
            child.parent = null;
            child.isConnected = false;
        }
        this.children = [];
    }

    get offsetWidth(): number {
        return 0;
    }

    get classList(): { add: (...names: string[]) => void; remove: (...names: string[]) => void; contains: (name: string) => boolean } {
        return {
            add: (...names: string[]): void => {
                const classes = new Set(this.className.split(/\s+/).filter(Boolean));
                for (const name of names) classes.add(name);
                this.className = Array.from(classes).join(" ");
            },
            remove: (...names: string[]): void => {
                const remove = new Set(names);
                this.className = this.className
                    .split(/\s+/)
                    .filter((name) => name.length > 0 && !remove.has(name))
                    .join(" ");
            },
            contains: (name: string): boolean => this.className.split(/\s+/).includes(name),
        };
    }

    get firstChild(): FakeElement | null {
        return this.children[0] ?? null;
    }

    get parentElement(): FakeElement | null {
        return this.parent;
    }

    appendChild<T extends FakeElement>(child: T): T {
        if (child.parent) {
            child.parent.children = child.parent.children.filter((candidate) => candidate !== child);
        }
        child.parent = this;
        child.setConnected(this.isConnected);
        this.children.push(child);
        return child;
    }

    prepend<T extends FakeElement>(child: T): T {
        if (child.parent) {
            child.parent.children = child.parent.children.filter((candidate) => candidate !== child);
        }
        child.parent = this;
        child.setConnected(this.isConnected);
        this.children.unshift(child);
        return child;
    }

    insertBefore<T extends FakeElement>(child: T, reference: FakeElement): T {
        if (child.parent) child.parent.children = child.parent.children.filter(node => node !== child);
        child.parent = this;
        child.setConnected(this.isConnected);
        this.children.splice(this.children.indexOf(reference), 0, child);
        return child;
    }

    remove(): void {
        if (this.parent) {
            this.parent.children = this.parent.children.filter((child) => child !== this);
        }
        this.parent = null;
        this.setConnected(false);
    }

    removeChild<T extends FakeElement>(child: T): T {
        this.children = this.children.filter((candidate) => candidate !== child);
        if (this.children.length === 0) this.scrollTop = 0;
        child.parent = null;
        child.setConnected(false);
        return child;
    }

    setAttribute(name: string, value: string): void {
        if (name === "class") {
            this.className = value;
        }
        if (name === "type" && value === "checkbox") {
            this.checked = false;
        }
        this.attrs.set(name, value);
    }

    getAttribute(name: string): string | null {
        return this.attrs.get(name) ?? null;
    }

    toggleAttribute(name: string, force = !this.attrs.has(name)): boolean {
        if (force) this.setAttribute(name, "");
        else this.removeAttribute(name);
        return force;
    }

    removeAttribute(name: string): void {
        this.attrs.delete(name);
    }

    addEventListener(type: string, listener: Listener): void {
        const listeners = this.listeners.get(type) ?? [];
        listeners.push(listener);
        this.listeners.set(type, listeners);
    }

    removeEventListener(type: string, listener: Listener): void {
        const listeners = this.listeners.get(type) ?? [];
        this.listeners.set(type, listeners.filter((candidate) => candidate !== listener));
    }

    async click(): Promise<void> {
        if (this.tagName === "INPUT" && this.getAttribute("type") === "checkbox" && !this.disabled) {
            this.checked = !this.checked;
        }
        for (const listener of this.listeners.get("click") ?? []) {
            await listener({
                stopPropagation: (): void => undefined,
                preventDefault: (): void => undefined,
                target: this,
            });
        }
        for (const listener of this.listeners.get("change") ?? []) {
            await listener({
                stopPropagation: (): void => undefined,
                preventDefault: (): void => undefined,
                target: this,
            });
        }
    }

    async dispatch(type: string, event: Record<string, unknown> = {}): Promise<void> {
        for (const listener of this.listeners.get(type) ?? []) {
            await listener({
                stopPropagation: (): void => undefined,
                preventDefault: (): void => undefined,
                target: this,
                ...event,
            });
        }
    }

    focus(_options?: FocusOptions): void {
        (globalThis as unknown as { document: FakeDocument }).document.activeElement = this;
    }

    getBoundingClientRect(): DOMRect {
        let top = 0;
        for (let ancestor = this.parent; ancestor; ancestor = ancestor.parent) top -= ancestor.scrollTop;
        return {
            top,
            left: 0,
            right: 360,
            bottom: top + 220,
            width: 360,
            height: 220,
            x: 0,
            y: 0,
            toJSON: () => ({}),
        } as DOMRect;
    }

    closest(selector: string): FakeElement | null {
        let current: FakeElement | null = this;
        while (current) {
            if (this.matchesSimpleSelector(current, selector)) return current;
            current = current.parent;
        }
        return null;
    }

    querySelector(selector: string): FakeElement | null {
        return this.querySelectorAll(selector)[0] ?? null;
    }

    querySelectorAll(selector: string): FakeElement[] {
        const matches: FakeElement[] = [];
        const selectors = selector.split(",").map(part => part.trim()).filter(Boolean);
        const visit = (node: FakeElement): void => {
            if (selectors.some(part => this.matchesSimpleSelector(node, part))) matches.push(node);
            for (const child of node.children) visit(child);
        };
        visit(this);
        return matches;
    }

    private matchesSimpleSelector(node: FakeElement, selector: string): boolean {
        if (selector === "*") return true;
        const valued = selector.match(/^\[([\w-]+)(?:=["']([^"']*)["'])?\]$/);
        if (valued) {
            const actual = node.getAttribute(valued[1]!);
            return valued[2] === undefined ? actual !== null : actual === valued[2];
        }
        if (selector.startsWith('[data-') && selector.endsWith(']')) return node.getAttribute(selector.slice(1, -1)) !== null;
        if (selector === "[data-pa-memory-focus-key]") {
            return node.getAttribute("data-pa-memory-focus-key") !== null;
        }
        if (selector === "[data-pa-recall-focus-key]") {
            return node.getAttribute("data-pa-recall-focus-key") !== null;
        }
        if (selector.startsWith(".")) return node.classList.contains(selector.slice(1));
        return node.tagName.toLowerCase() === selector.toLowerCase();
    }

    private setConnected(value: boolean): void {
        this.isConnected = value;
        for (const child of this.children) {
            child.setConnected(value);
        }
    }
}

class FakeDocument {
    readonly head = new FakeElement("head");
    readonly body = new FakeElement("body");
    activeElement: FakeElement | null = null;
    private listeners = new Map<string, Set<(event: unknown) => void>>();
    readonly defaultView = { setTimeout, clearTimeout, performance,
        requestAnimationFrame: (callback: FrameRequestCallback) => { callback(0); return 0; },
        cancelAnimationFrame: () => undefined };

    constructor() {
        this.head.isConnected = true;
        this.body.isConnected = true;
        installObsidianDocumentHelpers(this);
    }

    createElement(tagName: string): FakeElement {
        const element = new FakeElement(tagName);
        Object.defineProperty(element, 'ownerDocument', { value: this });
        return element;
    }

    createElementNS(_namespace: string, tagName: string): FakeElement {
        return this.createElement(tagName);
    }

    getElementById(id: string): FakeElement | null {
        const all = [...this.head.querySelectorAll("*"), ...this.body.querySelectorAll("*")];
        return all.find((node) => node.getAttribute("id") === id) ?? null;
    }

    addEventListener(type: string, listener: (event: unknown) => void): void {
        const listeners = this.listeners.get(type) ?? new Set();
        listeners.add(listener);
        this.listeners.set(type, listeners);
    }
    removeEventListener(type: string, listener: (event: unknown) => void): void {
        this.listeners.get(type)?.delete(listener);
    }
    dispatch(type: string, event: unknown): void {
        for (const listener of this.listeners.get(type) ?? []) listener(event);
    }
}

const globalRecord = globalThis as unknown as Record<string, unknown>;
const originalDocument = globalRecord.document;
const originalRequestAnimationFrame = globalRecord.requestAnimationFrame;
const originalConfirm = globalRecord.confirm;

globalRecord.HTMLElement = FakeElement;
globalRecord.document = new FakeDocument();
globalRecord.requestAnimationFrame = (callback: FrameRequestCallback): number => {
    callback(0);
    return 0;
};

import { TabView } from "../src/pagelet/tab/TabView";
import * as confirmation from "../src/confirm";
import type { PageletDetailReadingPayload } from "../src/pagelet/tab/types";
import type { PageletAgentDeliveryCandidate } from "../src/pagelet/agent/delivery-adapter";
import type { PageletFinding, PageletReadingControls } from "../src/pagelet/tab/detail-types";
import { renderDiscoveryLayout } from "../src/pagelet/tab/DetailLayouts";
import {
    createContextPagerStateFromRetrievalOutcome,
    type ConfirmedMemoryRecord,
    type MaintenanceMoveApplyResult,
    type MaintenanceMoveUndoResult,
    type MaintenanceProposal,
    type ReviewQueueItem,
    type RetrievalOutcome,
    type SavedInsight,
} from "../src/pa";
import {
    PAGELET_DETAIL_ICON,
    PAGELET_DETAIL_VIEW_TYPE,
    PageletDetailView,
    clearPageletDetailSessionCache,
} from "../src/pagelet/tab/PageletDetailView";

describe("Pagelet Detail view regressions", () => {
    function readingButton(content: FakeElement, label: string): FakeElement {
        const button = content.querySelector(".pa-pagelet-reading-header-actions")
            ?.querySelectorAll("button").find(node => node.getAttribute("aria-label") === label);
        if (!button) throw new Error(`Missing reading control: ${label}`);
        return button;
    }

    async function readingMenu(content: FakeElement, label: string): Promise<ReadingMenuItem[]> {
        const button = readingButton(content, label);
        expect(button.disabled).toBe(false);
        expect(button.hidden).toBe(false);
        mockReadingMenu = [];
        await button.click();
        return mockReadingMenu;
    }

    async function chooseReadingAction(content: FakeElement, title: string): Promise<void> {
        const items = await readingMenu(content, "More reading actions");
        const item = items.find(option => option.title === title);
        expect(item?.disabled).toBe(false);
        expect(item?.click).toBeDefined();
        item!.click!();
        await new Promise<void>(resolve => setImmediate(resolve));
    }

    function readingCandidate(id: string, bodyHash = `hash-${id}`): PageletAgentDeliveryCandidate {
        return {
            id,
            title: `Reading ${id}`,
            preparedAt: "2026-10-16T00:00:00Z",
            body: `## Full ${id}\n\nFirst paragraph.\n\n### Last section\nThe complete ending for ${id}.`,
            sourceRefs: [{ path: "notes/anchor.md", title: "Anchor" }],
            pageletAgent: {
                handoff: { id, anchor: { path: "notes/anchor.md" }, bodyHash },
            },
        } as PageletAgentDeliveryCandidate;
    }

    function readingPayload(
        overrides: Partial<PageletDetailReadingPayload> = {},
    ): PageletDetailReadingPayload {
        return {
            anchorPath: "notes/anchor.md",
            candidates: [readingCandidate("first"), readingCandidate("second")],
            selectedId: "second",
            positions: { second: { scrollTop: 371, sourcesExpanded: [true] } },
            onSelect: jest.fn(),
            onPositionChange: jest.fn(),
            validate: async () => true,
            discuss: async () => ({ status: "prepared" }),
            getReadingControls: () => ({ anchorPath: "notes/anchor.md", label: "" }),
            subscribe: () => () => undefined,
            getLatestCandidates: () => [],
            ...overrides,
        };
    }

    it("keeps empty Detail actionable without starting discovery when it opens", async () => {
        const discover = jest.fn();
        const reading = Object.assign(readingPayload({ candidates: [], selectedId: "", positions: {} }), {
            getReadingControls: () => ({
                anchorPath: "notes/anchor.md",
                label: "No content is available for this note yet. You can start a discovery.",
                actions: [{ label: "Start discovery", callback: discover }],
            }),
        });
        const view = new PageletDetailView({} as never, () => "en");
        const content = view.contentEl as unknown as FakeElement;
        content.isConnected = true;
        view.setPayload({ title: "Pagelet", content: [], locale: "en", reading });
        await view.onOpen();
        expect(discover).not.toHaveBeenCalled();
        expect(content.textContent).toContain("No content is available");
        expect(content.querySelector(".pa-pagelet-reading-header")?.getAttribute("hidden")).toBe("");
        const emptyActions = content.querySelector(".pa-pagelet-reading-empty-actions");
        expect(emptyActions?.getAttribute("hidden")).toBeNull();
        expect(emptyActions?.querySelectorAll("button")).toHaveLength(1);
        const button = emptyActions?.querySelector("button");
        expect(button?.textContent).toBe("Start discovery");
        await button?.click();
        expect(discover).toHaveBeenCalledTimes(1);
        await view.onClose();
    });

    it("B-209 keeps empty-state actions mounted while a progress-only update refreshes status", async () => {
        let update: ((event?: "progress") => void) | undefined;
        let label = "No content is available for this note yet. You can start a discovery.";
        const reading = readingPayload({
            candidates: [],
            selectedId: "",
            positions: {},
            getReadingControls: () => ({
                anchorPath: "notes/anchor.md",
                label,
                actions: [
                    { label: "Start discovery", callback: jest.fn(), busy: true, disabled: true },
                    { label: "Overview", callback: jest.fn() },
                ],
            }),
            subscribe: listener => { update = listener; return () => undefined; },
        });
        const view = new PageletDetailView({} as never, () => "en");
        const content = view.contentEl as unknown as FakeElement;
        content.isConnected = true;
        view.setPayload({ title: "Pagelet", content: [], locale: "en", reading });
        await view.onOpen();
        const emptyActions = content.querySelector(".pa-pagelet-reading-empty-actions")!;
        const overview = emptyActions.querySelectorAll("button").find(node => node.textContent === "Overview");
        expect(overview).toBeDefined();
        const status = content.querySelector(".pa-pagelet-reading-status")!;
        expect(status.textContent).toContain("No content is available");
        label = "Reading notes… 2 steps completed";
        update!("progress");
        expect(status.textContent).toBe("Reading notes… 2 steps completed");
        expect(content.querySelector(".pa-pagelet-reading-empty-actions")).toBe(emptyActions);
        expect(emptyActions.querySelectorAll("button").find(node => node.textContent === "Overview")).toBe(overview);
        await view.onClose();
    });

    it("keeps stale Detail text and position while disabling handoff before a click", async () => {
        let current = true;
        let update = (): void => undefined;
        const discuss = jest.fn<PageletDetailReadingPayload["discuss"]>().mockResolvedValue({ status: "prepared" });
        const reading = readingPayload({
            validate: async () => current,
            discuss,
            subscribe: listener => { update = listener; return () => undefined; },
        });
        const view = new PageletDetailView({} as never, () => "en");
        const content = view.contentEl as unknown as FakeElement;
        content.isConnected = true;
        view.setPayload({ title: "Pagelet", content: [], locale: "en", reading });
        await view.onOpen();
        await Promise.resolve();
        const body = content.querySelector(".pa-pagelet-tab-body")!;
        const markdown = content.querySelector(".pa-pagelet-detail-timeline-insight");
        body.scrollTop = 512;
        current = false;
        update();
        await Promise.resolve();
        await Promise.resolve();
        expect(content.querySelector(".pa-pagelet-detail-timeline-insight")).toBe(markdown);
        expect(body.scrollTop).toBe(512);
        expect(content.textContent).toContain("out of date");
        const action = readingButton(content, "Discuss in Chat");
        expect(action?.disabled).toBe(true);
        await action?.click();
        expect(discuss).not.toHaveBeenCalled();
        await view.onClose();
    });

    it("offers a refreshed version of the same insight and hides a permission-revoked reading", async () => {
        const renderPermissionHeadings = async (_app: unknown, markdown: string, target: HTMLElement) => {
            const appendTarget = target as unknown as FakeElement;
            const firstHeading = (globalThis as unknown as { document: FakeDocument }).document.createElement("h2");
            firstHeading.textContent = "First permission-checked section";
            const secondHeading = (globalThis as unknown as { document: FakeDocument }).document.createElement("h3");
            secondHeading.textContent = "Second permission-checked section";
            appendTarget.appendChild(firstHeading);
            appendTarget.appendChild(secondHeading);
            return Promise.resolve();
        };
        mockMarkdownRender.mockImplementationOnce(renderPermissionHeadings);
        mockMarkdownRender.mockImplementationOnce(renderPermissionHeadings);
        const selected = readingCandidate("selected");
        const latest = { ...selected, preparedAt: "2026-10-16T00:01:00Z" };
        let update = (): void => undefined;
        const reading = readingPayload({
            candidates: [selected], selectedId: selected.id,
            getLatestCandidates: () => [latest],
            validate: async candidate => candidate.staleStatus !== "boundary-changed",
            subscribe: listener => { update = listener; return () => undefined; },
        });
        const view = new PageletDetailView({} as never, () => "en");
        const content = view.contentEl as unknown as FakeElement;
        content.isConnected = true;
        view.setPayload({ title: "Pagelet", content: [], locale: "en", reading });
        await view.onOpen();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        const sectionTitles = async () => (await readingMenu(content, "Sections on this page")).map(item => item.title);
        expect(await sectionTitles()).toEqual(["First permission-checked section", "Second permission-checked section"]);
        expect(content.querySelector(".pa-pagelet-reading-count-button")?.hidden).toBe(true);
        const showNew = content.querySelector('[data-pagelet-reading-action="show-new"]');
        expect(showNew).not.toBeNull();
        await showNew!.click();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        expect(reading.onSelect).toHaveBeenCalledWith(latest, [latest]);
        expect(await sectionTitles()).toEqual(["First permission-checked section", "Second permission-checked section"]);
        expect((await readingMenu(content, "More reading actions")).map(item => item.title)).not.toContain("View new insights");
        latest.staleStatus = "boundary-changed";
        update();
        expect(content.querySelector(".pa-pagelet-detail-timeline-insight")).toBeNull();
        expect(content.querySelector("[data-pagelet-source-graph]")).toBeNull();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        expect(content.textContent).not.toContain(selected.body);
        expect(content.querySelector(".pa-pagelet-reading-navigation")?.textContent).not.toContain(selected.title);
        expect(content.querySelector(".pa-pagelet-tab-body")?.textContent).not.toContain("First permission-checked section");
        expect(content.querySelector(".pa-pagelet-tab-body")?.textContent).not.toContain("Second permission-checked section");
        expect(content.querySelector(".pa-pagelet-reading-header")?.getAttribute("hidden")).toBe("");
        expect(content.querySelector("[data-pagelet-source-graph]")).toBeNull();
        expect(content.querySelector(".pa-pagelet-reading-empty-actions")?.textContent).not.toContain("Show new results");
        await view.onClose();
    });

    it("B-209 keeps the read insight in place while a later delivery surfaces the next unread result", async () => {
        const first = readingCandidate("first");
        const second = readingCandidate("second");
        let update: ((event?: "progress") => void) | undefined;
        const reading = readingPayload({
            candidates: [first],
            selectedId: first.id,
            positions: { [first.id]: { scrollTop: 371, sourcesExpanded: [true] } },
            getLatestCandidates: () => [first, second],
            subscribe: listener => { update = listener; return () => undefined; },
        });
        const view = new PageletDetailView({} as never, () => "en");
        const content = view.contentEl as unknown as FakeElement;
        content.isConnected = true;
        view.setPayload({ title: "Pagelet", content: [], locale: "en", reading });
        await view.onOpen();
        await Promise.resolve();
        await new Promise<void>(resolve => setImmediate(resolve));
        const body = content.querySelector(".pa-pagelet-tab-body")!;
        const originalInsight = content.querySelector(".pa-pagelet-detail-timeline-insight");
        const sourceToggle = body.querySelector(".pa-pagelet-detail-source-toggle");
        expect(body.scrollTop).toBe(371);
        expect(sourceToggle?.getAttribute("aria-expanded")).toBe("true");

        // The same Discovery delivers A, then A+B while A stays selected.
        update!();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();

        // The read text, selection, scroll and disclosure state must not move.
        expect(content.querySelector(".pa-pagelet-detail-timeline-insight")).toBe(originalInsight);
        expect(body.scrollTop).toBe(371);
        expect(body.querySelector(".pa-pagelet-detail-source-toggle")).toBe(sourceToggle);
        expect(sourceToggle?.getAttribute("aria-expanded")).toBe("true");

        // A clickable new-insight action appears directly at the top, not only in a menu.
        const showNew = content.querySelector('[data-pagelet-reading-action="show-new"]');
        expect(showNew).not.toBeNull();
        expect(showNew!.closest(".pa-pagelet-reading-navigation")).not.toBeNull();
        expect(showNew!.hidden).toBe(false);

        // Navigation reflects the latest A+B even though A is still being read.
        expect(content.querySelector(".pa-pagelet-reading-count-text")?.textContent).toBe("1/2");
        expect(content.querySelector(".pa-pagelet-reading-count-button")?.hidden).toBe(false);

        // Accepting the new insight enters the earliest unread B, never the already-read A.
        await showNew!.click();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        expect(reading.onSelect).toHaveBeenCalledWith(second, [first, second]);
        expect(content.querySelector(".pa-pagelet-tab-body")?.textContent).toContain(second.body);
        await view.onClose();
    });

    it("B-209 keeps stop bound to the empty wait and turns it into a quiet retained status", async () => {
        let stops = 0;
        let update: ((event?: "progress") => void) | undefined;
        let controls: PageletReadingControls = {
            anchorPath: "notes/anchor.md",
            label: "Exploring this note…",
            busy: true,
            stop: () => { stops += 1; },
        };
        const reading = readingPayload({
            candidates: [],
            selectedId: "",
            positions: {},
            getReadingControls: () => controls,
            subscribe: listener => { update = listener; return () => undefined; },
        });
        const view = new PageletDetailView({} as never, () => "en");
        const content = view.contentEl as unknown as FakeElement;
        content.isConnected = true;
        view.setPayload({ title: "Pagelet", content: [], locale: "en", reading });
        await view.onOpen();
        const stop = content.querySelector('[data-pagelet-reading-action="stop"]')!;
        expect(stop).not.toBeNull();
        expect(stop.hidden).toBe(false);
        expect(stop.closest(".pa-pagelet-reading-navigation")).not.toBeNull();
        await stop.click();
        expect(stops).toBe(1);

        controls = { anchorPath: "notes/anchor.md", label: "", busy: false, stopped: true, retainedCount: 2 };
        update!("progress");
        expect(content.querySelector(".pa-pagelet-reading-status")?.textContent)
            .toBe("Stopped. Kept 2 on this device.");
        expect(content.querySelector('[data-pagelet-reading-action="stop"]')?.hidden).toBe(true);
        await view.onClose();
    });

    it("B-209 refreshes status and unread on progress without revalidating or rebuilding", async () => {
        const first = readingCandidate("first");
        const second = readingCandidate("second");
        let update: ((event?: "progress") => void) | undefined;
        let validations = 0;
        const reading = readingPayload({
            candidates: [first],
            selectedId: first.id,
            validate: async candidate => {
                validations += 1;
                return candidate.staleStatus !== "boundary-changed";
            },
            getReadingControls: () => ({
                anchorPath: "notes/anchor.md",
                label: "Exploring this note… Step 2 complete",
                busy: true,
            }),
            getLatestCandidates: () => [first, second],
            subscribe: listener => { update = listener; return () => undefined; },
        });
        const view = new PageletDetailView({} as never, () => "en");
        const content = view.contentEl as unknown as FakeElement;
        content.isConnected = true;
        view.setPayload({ title: "Pagelet", content: [], locale: "en", reading });
        await view.onOpen();
        await new Promise<void>(resolve => setImmediate(resolve));
        const insight = content.querySelector(".pa-pagelet-detail-timeline-insight");
        const status = content.querySelector(".pa-pagelet-reading-status")!;
        const before = validations;
        update!("progress");
        expect(validations).toBe(before);
        expect(content.querySelector(".pa-pagelet-detail-timeline-insight")).toBe(insight);
        expect(status.textContent).toContain("Exploring this note… Step 2 complete");
        expect(content.querySelector(".pa-pagelet-reading-progress-button")?.getAttribute("data-busy")).toBe("true");
        const showNew = content.querySelector('[data-pagelet-reading-action="show-new"]')!;
        expect(showNew.hidden).toBe(false);
        expect(showNew.textContent).toContain("New insights: 1");
        await view.onClose();
    });

    it("B-209 keeps an older selected reading when a new round replaces latest", async () => {
        const first = readingCandidate("first");
        const second = readingCandidate("second");
        const reading = readingPayload({
            candidates: [first],
            selectedId: first.id,
            getLatestCandidates: () => [second],
        });
        const view = new PageletDetailView({} as never, () => "en");
        const content = view.contentEl as unknown as FakeElement;
        content.isConnected = true;
        view.setPayload({ title: "Pagelet", content: [], locale: "en", reading });
        await view.onOpen();
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(content.querySelector(".pa-pagelet-tab-body")?.textContent).toContain(first.body);
        const showNew = content.querySelector('[data-pagelet-reading-action="show-new"]')!;
        expect(showNew.hidden).toBe(false);
        expect(showNew.textContent).toContain("New insights: 1");
        expect(content.querySelector(".pa-pagelet-reading-count-button")?.hidden).toBe(true);
        await showNew.click();
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(reading.onSelect).toHaveBeenCalledWith(second, [second]);
        expect(content.querySelector(".pa-pagelet-tab-body")?.textContent).toContain(second.body);
        await view.onClose();
    });

    it("keeps pagination on the open edition until a new delivery is chosen", async () => {
        const old = ["one", "two", "three"].map(id => readingCandidate(id));
        const latest = [{ ...old[2]!, preparedAt: "2026-10-16T00:01:00Z" }, readingCandidate("four")];
        const reading = readingPayload({ candidates: old, selectedId: "three", getLatestCandidates: () => latest });
        const view = new PageletDetailView({} as never, () => "en");
        const content = view.contentEl as unknown as FakeElement;
        content.isConnected = true;
        view.setPayload({ title: "Pagelet", content: [], locale: "en", reading });
        await view.onOpen();
        expect((await readingMenu(content, "Reading 3 of 3")).map(item => item.title))
            .toEqual(["Reading one", "Reading two", "Reading three"]);
        await readingButton(content, "Previous result").click();
        expect(reading.onSelect).toHaveBeenCalledWith(old[1]);
        await content.querySelector('[data-pagelet-reading-action="show-new"]')!.click();
        expect(reading.onSelect).toHaveBeenCalledWith(latest[0], latest);
        await view.onClose();
    });

    it("marks a validated selection read only after the native leaf is visible again", async () => {
        const validate = jest.fn<PageletDetailReadingPayload["validate"]>().mockResolvedValue(true);
        const reading = readingPayload({ validate });
        const view = new PageletDetailView({} as never, () => "en");
        const content = view.contentEl as unknown as FakeElement;
        content.isConnected = true;
        let displayed = true;
        (view as unknown as { containerEl: { isShown: () => boolean } }).containerEl = {
            isShown: () => displayed,
        };
        view.setPayload({ title: "Pagelet", content: [], locale: "en", reading });
        await view.onOpen();
        await Promise.resolve();
        let finish!: (valid: boolean) => void;
        validate.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
        await readingButton(content, "Previous result").click();
        displayed = false;
        finish(true);
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(reading.onSelect).toHaveBeenCalledTimes(1);
        displayed = true;
        view.notifyDisplayed();
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(reading.onSelect).toHaveBeenCalledTimes(2);
        expect(reading.onSelect).toHaveBeenLastCalledWith(reading.candidates[0]);
        await view.onClose();
    });

    it("B-209 distinguishes stopped, retained and storage-failure quiet statuses", async () => {
        const candidate = readingCandidate("status");
        let update: ((event?: "progress") => void) | undefined;
        let controls: Record<string, unknown> = { anchorPath: "notes/anchor.md", label: "" };
        const reading = readingPayload({
            candidates: [candidate],
            selectedId: candidate.id,
            getReadingControls: () => controls as never,
            subscribe: listener => { update = listener; return () => undefined; },
        });
        const view = new PageletDetailView({} as never, () => "en");
        const content = view.contentEl as unknown as FakeElement;
        content.isConnected = true;
        view.setPayload({ title: "Pagelet", content: [], locale: "en", reading });
        await view.onOpen();
        const cases: Array<[Record<string, unknown>, string]> = [
            [{ stopped: true, retainedCount: 0 }, "Stopped. No new insights."],
            [{ stopped: true, retainedCount: 2 }, "Stopped. Kept 2 on this device."],
            [{ stopped: true, retentionFailed: true }, "Stopped. These results couldn't be kept on this device."],
            [{ retainedCount: 3 }, "Kept 3 on this device."],
            [{ retentionFailed: true }, "These results couldn't be kept on this device."],
        ];
        for (const [next, expected] of cases) {
            controls = { anchorPath: "notes/anchor.md", label: "", ...next };
            update!("progress");
            const status = content.querySelector(".pa-pagelet-reading-status")!;
            expect(status.textContent).toBe(expected);
            expect(status.getAttribute("data-quiet")).not.toBeNull();
        }
        await view.onClose();
    });

    it("B-209 keeps unread available after stopping", async () => {
        const first = readingCandidate("first");
        const second = readingCandidate("second");
        const reading = readingPayload({
            candidates: [first],
            selectedId: first.id,
            getLatestCandidates: () => [first, second],
            getReadingControls: () => ({
                anchorPath: "notes/anchor.md",
                label: "",
                stopped: true,
                retainedCount: 1,
            }),
        });
        const view = new PageletDetailView({} as never, () => "en");
        const content = view.contentEl as unknown as FakeElement;
        content.isConnected = true;
        view.setPayload({ title: "Pagelet", content: [], locale: "en", reading });
        await view.onOpen();
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(content.querySelector('[data-pagelet-reading-action="stop"]')?.hidden).toBe(true);
        expect(content.querySelector('[data-pagelet-reading-action="show-new"]')?.hidden).toBe(false);
        expect(content.querySelector(".pa-pagelet-reading-status")?.textContent)
            .toBe("Stopped. Kept 1 on this device.");
        await view.onClose();
    });

    it("B-209 surfaces unread and stop inside an empty wait", async () => {
        const first = readingCandidate("first");
        let update: ((event?: "progress") => void) | undefined;
        const reading = readingPayload({
            candidates: [],
            selectedId: "",
            positions: {},
            getReadingControls: () => ({
                anchorPath: "notes/anchor.md",
                label: "Exploring this note…",
                busy: true,
                stop: () => undefined,
                unreadIds: [first.id],
            }),
            getLatestCandidates: () => [first],
            subscribe: listener => { update = listener; return () => undefined; },
        });
        const view = new PageletDetailView({} as never, () => "en");
        const content = view.contentEl as unknown as FakeElement;
        content.isConnected = true;
        view.setPayload({ title: "Pagelet", content: [], locale: "en", reading });
        await view.onOpen();
        const emptyActions = content.querySelector(".pa-pagelet-reading-empty-actions")!;
        const stop = content.querySelector('[data-pagelet-reading-action="stop"]')!;
        expect(stop.hidden).toBe(false);
        expect(stop.closest(".pa-pagelet-reading-empty-actions")).toBe(emptyActions);
        update!("progress");
        const showNew = content.querySelector('[data-pagelet-reading-action="show-new"]')!;
        expect(showNew.hidden).toBe(false);
        expect(showNew.closest(".pa-pagelet-reading-empty-actions")).toBe(emptyActions);
        await view.onClose();
    });

    it("B-209 shows the exploring status while an empty wait has no stage yet", async () => {
        const reading = readingPayload({
            candidates: [],
            selectedId: "",
            positions: {},
            getReadingControls: () => ({
                anchorPath: "notes/anchor.md",
                label: "",
                busy: true,
                stop: () => undefined,
            }),
        });
        const view = new PageletDetailView({} as never, () => "en");
        const content = view.contentEl as unknown as FakeElement;
        content.isConnected = true;
        view.setPayload({ title: "Pagelet", content: [], locale: "en", reading });
        await view.onOpen();
        const status = content.querySelector(".pa-pagelet-reading-status")!;
        expect(status.textContent).toBe("Exploring");
        expect(status.getAttribute("data-busy")).toBe("true");
        await view.onClose();
    });

    it("B-209 marks unread candidates in the native catalog and opens the earliest unread", async () => {
        const first = readingCandidate("first");
        const second = readingCandidate("second");
        const reading = readingPayload({
            candidates: [first],
            selectedId: first.id,
            getLatestCandidates: () => [first, second],
        });
        const view = new PageletDetailView({} as never, () => "en");
        const content = view.contentEl as unknown as FakeElement;
        content.isConnected = true;
        view.setPayload({ title: "Pagelet", content: [], locale: "en", reading });
        await view.onOpen();
        await new Promise<void>(resolve => setImmediate(resolve));
        const openedBeforeCatalog = (reading.onSelect as jest.Mock).mock.calls.length;
        const items = await readingMenu(content, "Reading 1 of 2");
        expect(items.map(item => item.title)).toEqual(["Reading first", "● Reading second"]);
        expect((reading.onSelect as jest.Mock).mock.calls.length).toBe(openedBeforeCatalog);
        items[1]!.click!();
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(reading.onSelect).toHaveBeenCalledWith(second, [first, second]);
        expect(content.querySelector(".pa-pagelet-tab-body")?.textContent).toContain(second.body);
        await view.onClose();
    });

    it("B-209 moves hidden toolbar actions into the native more menu", async () => {
        const reading = readingPayload();
        const view = new PageletDetailView({} as never, () => "en");
        const content = view.contentEl as unknown as FakeElement;
        content.isConnected = true;
        view.setPayload({ title: "Pagelet", content: [], locale: "en", reading });
        await view.onOpen();
        const source = content.querySelector('[data-pagelet-reading-action="source"]') as FakeElement;
        source.hidden = true;
        const sections = readingButton(content, "Sections on this page");
        sections.hidden = true;
        expect(sections.disabled).toBe(true);
        const items = await readingMenu(content, "More reading actions");
        expect(items.map(item => item.title)).toContain("Open source");
        expect(items.map(item => item.title)).not.toContain("Sections on this page");
        await view.onClose();
    });

    it("carries selected full reading, anchor, order and position into Detail", async () => {
        const reading = readingPayload();
        const view = new PageletDetailView({} as never, () => "en");
        const content = view.contentEl as unknown as FakeElement;
        content.isConnected = true;
        view.setPayload({ title: "Pagelet", content: [], locale: "en", reading });
        await view.onOpen();
        await Promise.resolve();
        expect(reading.onSelect).toHaveBeenCalledWith(reading.candidates[1]);

        const body = content.querySelector(".pa-pagelet-tab-body");
        expect(body?.textContent).toContain(reading.candidates[1]!.body);
        expect(content.textContent).not.toContain("notes/anchor.md");
        expect(body?.querySelector(".pa-pagelet-detail-source-chip")?.getAttribute("title"))
            .toBe("notes/anchor.md");
        expect(body?.scrollTop).toBe(371);
        expect(body?.querySelector(".pa-pagelet-detail-source-toggle")?.getAttribute("aria-expanded"))
            .toBe("true");
        const candidates = await readingMenu(content, "Reading 2 of 2");
        expect(candidates.map(item => item.title)).toEqual(["Reading first", "Reading second"]);
        expect(candidates.map(item => item.checked)).toEqual([false, true]);
        candidates[0]!.click!();
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(reading.onSelect).toHaveBeenCalledWith(reading.candidates[0]);
        expect(body?.textContent).toContain(reading.candidates[0]!.body);
        const state = view.getState();
        expect(JSON.stringify(state)).not.toContain("Full second");
        if (body) body.scrollTop = 219;
        await view.onClose();
        const restored = new PageletDetailView({} as never, () => "en");
        const restoredContent = restored.contentEl as unknown as FakeElement;
        restoredContent.isConnected = true;
        await restored.setState(state, {} as never);
        await restored.onOpen();
        expect(restoredContent.querySelector(".pa-pagelet-tab-body")?.scrollTop).toBe(219);
        expect(restoredContent.textContent).toContain(reading.candidates[0]!.body);
        await restored.onClose();
    });

    it("B-177 renders an interactive real source graph for a multi-source reading", async () => {
        const candidate = {
            ...readingCandidate("multi-source"),
            sourceRefs: [
                { path: "notes/anchor.md", title: "Anchor" },
                { path: "first.md", title: "First source" },
                { path: "notes/second.md", title: "Second source" },
            ],
        } as PageletAgentDeliveryCandidate;
        const reading = readingPayload({
            candidates: [candidate],
            selectedId: candidate.id,
            positions: {},
        });
        const files = new Map([
            ["notes/anchor.md", { path: "notes/anchor.md", extension: "md" }],
            ["first.md", { path: "first.md", extension: "md" }],
            ["notes/second.md", { path: "notes/second.md", extension: "md" }],
        ]);
        const openedPaths: string[] = [];
        const app = {
            workspace: {
                getLeaf: () => ({
                    openFile: async (file: { path: string }) => { openedPaths.push(file.path); },
                }),
            },
            vault: {
                getAbstractFileByPath: (path: string) => files.get(path) ?? null,
                getFileByPath: (path: string) => files.get(path) ?? null,
            },
            metadataCache: {
                getFirstLinkpathDest: () => ({ path: "wrong/first.md", extension: "md" }),
                getFileCache: () => null,
            },
        };
        const view = new PageletDetailView({} as never, () => "en");
        (view as unknown as { app: unknown }).app = app;
        const content = view.contentEl as unknown as FakeElement;
        content.isConnected = true;
        view.setPayload({ title: "Pagelet", content: [], locale: "en", reading });
        await view.onOpen();

        const body = content.querySelector(".pa-pagelet-tab-body");
        expect(body?.textContent).toContain(candidate.body);
        const sources = content.querySelector(".pa-pagelet-detail-source-chips");
        expect(sources?.textContent).toContain("first");
        expect(sources?.textContent).toContain("second");
        const graph = content.querySelector("[data-pagelet-source-graph]");
        expect(graph).not.toBeNull();
        const sourcePath = "first.md";
        const sourceNode = (graph?.querySelectorAll("*") ?? []).find(node => {
            const interactive = node.tagName === "BUTTON" || node.tagName === "A" || node.tagName === "G"
                || node.getAttribute("role") === "button";
            const nodePath = node.getAttribute("data-pagelet-source-path")
                ?? node.getAttribute("data-note-path");
            return interactive && (nodePath === sourcePath || node.textContent === sourcePath);
        });
        expect(sourceNode).toBeDefined();
        await sourceNode?.click();
        await Promise.resolve();
        await Promise.resolve();
        expect(openedPaths).toEqual([sourcePath]);
        await view.onClose();
    });

    it("B-209 turns verified inline-code source paths in reading Markdown into native internal links", async () => {
        const sourcePaths = ["目录/原文.md", "归档/原文.md", "独立/唯一.md"];
        const candidate = {
            ...readingCandidate("inline-code-sources"),
            title: "来源引用",
            body: [
                "依据 `目录/原文.md`、`归档/原文.md` 与 `独立/唯一.md`。",
                "",
                "| 来源 | 说明 |",
                "| --- | --- |",
                "| `目录/原文.md` | 主证据 |",
                "| `归档/原文.md` | 同名补充 |",
                "| `独立/唯一.md` | 独立来源 |",
            ].join("\n"),
            sourceRefs: [
                { path: "目录/原文.md", title: "原文" },
                { path: "归档/原文.md", title: "原文" },
                { path: "独立/唯一.md", title: "唯一" },
            ],
        } as PageletAgentDeliveryCandidate;
        const reading = readingPayload({
            anchorPath: "目录/原文.md",
            candidates: [candidate],
            selectedId: candidate.id,
            positions: {},
        });
        const sourceClick = jest.fn();
        const container = new FakeElement("div");
        container.isConnected = true;
        const tab = new TabView("en", { app: {} as never, onSourcePathClick: sourceClick });

        const fakeDocument = (globalThis as unknown as { document: FakeDocument }).document;
        const append = (tag: string, text: string | undefined, parent: FakeElement): FakeElement => {
            const node = fakeDocument.createElement(tag);
            if (text !== undefined) node.textContent = text;
            parent.appendChild(node);
            return node;
        };
        const renderNative = (_app: unknown, _markdown: string, target: HTMLElement): Promise<void> => {
            const root = target as unknown as FakeElement;
            root.textContent = "";

            const paragraph = append("p", undefined, root);
            append("span", "依据 ", paragraph);
            append("code", "目录/原文.md", paragraph);
            append("span", "、", paragraph);
            append("code", "归档/原文.md", paragraph);
            append("span", " 与 ", paragraph);
            append("code", "独立/唯一.md", paragraph);
            append("span", "。", paragraph);

            const table = append("table", undefined, root);
            const head = append("thead", undefined, table);
            const headRow = append("tr", undefined, head);
            append("th", "来源", headRow);
            append("th", "说明", headRow);
            const bodyRows = append("tbody", undefined, table);
            for (const [path, note] of [
                ["目录/原文.md", "主证据"],
                ["归档/原文.md", "同名补充"],
                ["独立/唯一.md", "独立来源"],
            ] as const) {
                const row = append("tr", undefined, bodyRows);
                const cell = append("td", undefined, row);
                append("code", path, cell);
                append("td", note, row);
            }

            const normal = append("p", undefined, root);
            append("span", "命令 ", normal);
            append("code", "printf", normal);

            const unmatched = append("p", undefined, root);
            append("span", "未匹配 ", unmatched);
            append("code", "未匹配/原文.md", unmatched);

            const fenced = append("pre", undefined, root);
            append("code", "目录/原文.md", fenced);

            const existing = append("p", undefined, root);
            const existingLink = append("a", "外部链接", existing);
            existingLink.className = "internal-link";
            existingLink.setAttribute("data-href", "外部/链接.md");
            existingLink.setAttribute("href", "外部/链接.md");

            const embed = append("span", undefined, root);
            embed.className = "internal-embed";
            append("code", "目录/原文.md", embed);
            return Promise.resolve();
        };

        const originalRender = mockMarkdownRender.getMockImplementation();
        mockMarkdownRender.mockReset();
        mockMarkdownRender.mockImplementation(renderNative);

        try {
            tab.mount(container as unknown as HTMLElement);
            tab.open("Pagelet — Detail View", [], { reading });
            await new Promise<void>(resolve => setImmediate(resolve));

            expect(container.querySelector(".pa-pagelet-tab--reading")).not.toBeNull();
            const body = container.querySelector(".pa-pagelet-tab-body")!;
            expect(body.textContent).toContain("依据");
            const internalLinks = (): FakeElement[] => body.querySelectorAll("a")
                .filter(link => link.classList.contains("internal-link"));
            const sourceLinks = internalLinks()
                .filter(link => sourcePaths.includes(link.getAttribute("data-href") ?? ""));
            expect(sourceLinks).toHaveLength(6);
            const table = body.querySelector("table");
            expect(table?.querySelector("thead")).not.toBeNull();
            expect(table?.querySelector("tbody")?.querySelectorAll("tr")).toHaveLength(3);
            const tableLinks = table?.querySelectorAll("a")
                .filter(link => link.classList.contains("internal-link")
                    && sourcePaths.includes(link.getAttribute("data-href") ?? "")) ?? [];
            expect(tableLinks).toHaveLength(3);
            for (const path of sourcePaths) {
                const pathLinks = sourceLinks.filter(link => link.getAttribute("data-href") === path);
                expect(pathLinks).toHaveLength(2);
            }
            const uniqueLinks = sourceLinks.filter(link => link.getAttribute("data-href") === "独立/唯一.md");
            expect(uniqueLinks.map(link => link.textContent)).toEqual(["唯一", "唯一"]);
            const sameNameTexts = sourceLinks
                .filter(link => link.getAttribute("data-href") !== "独立/唯一.md")
                .map(link => link.textContent ?? "");
            expect(sameNameTexts).toHaveLength(4);
            for (const text of sameNameTexts) {
                expect(text).toContain("原文");
                expect(text).not.toContain(".md");
            }
            expect(new Set(sameNameTexts).size).toBe(2);
            expect(sameNameTexts.some(text => text.includes("目录"))).toBe(true);
            expect(sameNameTexts.some(text => text.includes("归档"))).toBe(true);

            for (const path of sourcePaths) {
                for (const link of sourceLinks.filter(item => item.getAttribute("data-href") === path)) {
                    await link.click();
                    expect(sourceClick).toHaveBeenLastCalledWith(path);
                }
            }
            expect(sourceClick).toHaveBeenCalledTimes(6);

            sourceClick.mockClear();
            const normalCode = body.querySelectorAll("code").find(code => code.textContent === "printf")!;
            const unmatchedCode = body.querySelectorAll("code")
                .find(code => code.textContent === "未匹配/原文.md")!;
            const fencedCode = body.querySelector("pre")?.querySelector("code") ?? null;
            const embedCode = body.querySelector(".internal-embed")?.querySelector("code") ?? null;
            const existingLink = internalLinks()
                .find(link => link.getAttribute("data-href") === "外部/链接.md") ?? null;
            expect(body.contains(normalCode)).toBe(true);
            expect(body.contains(unmatchedCode)).toBe(true);
            expect(body.contains(fencedCode)).toBe(true);
            expect(body.contains(embedCode)).toBe(true);
            expect(body.contains(existingLink)).toBe(true);
            for (const code of [normalCode, unmatchedCode, fencedCode, embedCode]) {
                expect(code?.closest("a")).toBeNull();
            }
            expect(internalLinks()
                .filter(link => link.getAttribute("data-href") === "未匹配/原文.md")).toHaveLength(0);
            await normalCode.click();
            await unmatchedCode.click();
            await fencedCode?.click();
            await embedCode?.click();
            await existingLink?.click();
            expect(sourceClick).not.toHaveBeenCalled();
        } finally {
            mockMarkdownRender.mockReset();
            if (originalRender) mockMarkdownRender.mockImplementation(originalRender);
            tab.destroy();
        }
    });

    it("B-209 drops stale source links when the same reading candidate changes its source refs", async () => {
        const candidate = {
            ...readingCandidate("inline-code-refresh"),
            title: "来源刷新",
            body: "依据 `目录/原文.md`。",
            sourceRefs: [{ path: "目录/原文.md", title: "原文" }],
        } as PageletAgentDeliveryCandidate;
        const reading = readingPayload({
            anchorPath: "目录/原文.md",
            candidates: [candidate],
            selectedId: candidate.id,
            positions: {},
        });
        const container = new FakeElement("div");
        container.isConnected = true;
        const tab = new TabView("en", { app: {} as never, onSourcePathClick: jest.fn() });
        const renderNative = (_app: unknown, _markdown: string, target: HTMLElement): Promise<void> => {
            const root = target as unknown as FakeElement;
            const fakeDocument = (globalThis as unknown as { document: FakeDocument }).document;
            root.textContent = "";
            const paragraph = fakeDocument.createElement("p");
            const code = fakeDocument.createElement("code");
            code.textContent = "目录/原文.md";
            paragraph.appendChild(code);
            root.appendChild(paragraph);
            return Promise.resolve();
        };
        const originalRender = mockMarkdownRender.getMockImplementation();
        mockMarkdownRender.mockReset();
        mockMarkdownRender.mockImplementation(renderNative);

        try {
            tab.mount(container as unknown as HTMLElement);
            tab.open("Pagelet — Detail View", [], { reading });
            await new Promise<void>(resolve => setImmediate(resolve));
            const body = container.querySelector(".pa-pagelet-tab-body")!;
            const linksFor = (path: string): FakeElement[] => body.querySelectorAll("a")
                .filter(link => link.classList.contains("internal-link")
                    && link.getAttribute("data-href") === path);
            expect(linksFor("目录/原文.md")).toHaveLength(1);

            candidate.sourceRefs = [{ path: "归档/原文.md", title: "原文" }];
            tab.open("Pagelet — Detail View", [], { reading });
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(linksFor("目录/原文.md")).toHaveLength(0);
            expect(body.querySelectorAll("code").some(code => code.textContent === "目录/原文.md")).toBe(true);
        } finally {
            mockMarkdownRender.mockReset();
            if (originalRender) mockMarkdownRender.mockImplementation(originalRender);
            tab.destroy();
        }
    });

    it("B-209 removes reading source links when a displayed reading is revoked", async () => {
        let valid = true;
        let update = (): void => undefined;
        const candidate = {
            ...readingCandidate("inline-code-revoked"),
            title: "来源撤权",
            body: "依据 `目录/原文.md`。",
            sourceRefs: [{ path: "目录/原文.md", title: "原文" }],
        } as PageletAgentDeliveryCandidate;
        const reading = readingPayload({
            anchorPath: "目录/原文.md",
            candidates: [candidate],
            selectedId: candidate.id,
            positions: {},
            validate: async () => valid,
            subscribe: listener => { update = listener; return () => undefined; },
        });
        const container = new FakeElement("div");
        container.isConnected = true;
        const tab = new TabView("en", { app: {} as never, onSourcePathClick: jest.fn() });
        const renderNative = (_app: unknown, _markdown: string, target: HTMLElement): Promise<void> => {
            const root = target as unknown as FakeElement;
            const fakeDocument = (globalThis as unknown as { document: FakeDocument }).document;
            root.textContent = "";
            const paragraph = fakeDocument.createElement("p");
            const code = fakeDocument.createElement("code");
            code.textContent = "目录/原文.md";
            paragraph.appendChild(code);
            root.appendChild(paragraph);
            return Promise.resolve();
        };
        const originalRender = mockMarkdownRender.getMockImplementation();
        mockMarkdownRender.mockReset();
        mockMarkdownRender.mockImplementation(renderNative);

        try {
            tab.mount(container as unknown as HTMLElement);
            tab.open("Pagelet — Detail View", [], { reading });
            await new Promise<void>(resolve => setImmediate(resolve));
            const body = container.querySelector(".pa-pagelet-tab-body")!;
            const sourceLinks = (): FakeElement[] => body.querySelectorAll("a")
                .filter(link => link.classList.contains("internal-link")
                    && link.getAttribute("data-href") === "目录/原文.md");
            expect(sourceLinks()).toHaveLength(1);

            valid = false;
            update();
            await new Promise<void>(resolve => setImmediate(resolve));
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(sourceLinks()).toHaveLength(0);
            expect(body.querySelectorAll("code").some(code => code.textContent === "目录/原文.md")).toBe(true);
        } finally {
            mockMarkdownRender.mockReset();
            if (originalRender) mockMarkdownRender.mockImplementation(originalRender);
            tab.destroy();
        }
    });

    it("B-209 marks the reading status busy from control actions without changing its live region", async () => {
        let busy = true;
        const reading = readingPayload({
            getReadingControls: () => ({
                anchorPath: "notes/anchor.md",
                label: "Discovering sources in this note…",
                actions: [{ label: "Discover", busy, disabled: true, callback: () => undefined }],
            }),
        });
        const container = new FakeElement("div");
        container.isConnected = true;
        const tab = new TabView("en", { app: {} as never });

        tab.mount(container as unknown as HTMLElement);
        tab.open("Pagelet — Detail View", [], { reading });
        await new Promise<void>(resolve => setImmediate(resolve));
        const status = container.querySelector(".pa-pagelet-reading-status")!;
        expect(status.getAttribute("data-busy")).toBe("true");
        expect(status.getAttribute("role")).toBe("status");
        expect(status.getAttribute("aria-live")).toBe("polite");
        expect(status.textContent).toContain("Discovering sources in this note…");

        busy = false;
        tab.open("Pagelet — Detail View", [], { reading });
        expect(container.querySelector(".pa-pagelet-reading-status")?.getAttribute("data-busy")).toBeNull();
        tab.destroy();
    });

    it("routes validated reading save/share and keeps transient Detail actions out of state", async () => {
        const save = jest.fn((findings: PageletFinding[]) => undefined);
        const share = jest.fn((request: { findings: PageletFinding[] }) => undefined);
        const reading = readingPayload();
        const view = new PageletDetailView({} as never, () => "en");
        const content = view.contentEl as unknown as FakeElement;
        content.isConnected = true;
        view.setPayload({
            title: "Pagelet",
            content: [],
            locale: "en",
            reading,
            extra: {
                actions: {
                    onSaveAsReviewNote: save,
                    onShareAsCard: share,
                },
            },
        });
        await view.onOpen();

        await chooseReadingAction(content, "Save discovery");
        await chooseReadingAction(content, "Share as card");

        const finding = {
            title: reading.candidates[1]!.title,
            description: reading.candidates[1]!.body,
            sourceFile: reading.anchorPath,
        };
        expect(save).toHaveBeenCalledWith([finding]);
        expect(share).toHaveBeenCalledWith({ findings: [finding] });
        const state = view.getState();
        expect(state).not.toHaveProperty("extra");

        const restored = new PageletDetailView({} as never, () => "en");
        await restored.setState(state, {} as never);
        await restored.onOpen();
        await chooseReadingAction(restored.contentEl as unknown as FakeElement, "Share as card");
        expect(share).toHaveBeenCalledTimes(2);
        expect(share).toHaveBeenLastCalledWith({ findings: [finding] });
        clearPageletDetailSessionCache();
        const cold = new PageletDetailView({} as never, () => "en");
        await cold.setState(state, {} as never);
        await cold.onOpen();
        expect((cold.contentEl as unknown as FakeElement).querySelector(".pa-pagelet-reading-header")).toBeNull();
        await cold.onClose();
        await view.onClose();
        await restored.onClose();
    });

    it("does not save or share a reading after its validation fails", async () => {
        const save = jest.fn((findings: PageletFinding[]) => undefined);
        const share = jest.fn((request: { findings: PageletFinding[] }) => undefined);
        const reading = readingPayload({
            validate: async (_candidate, _signal, purpose) => purpose !== "action",
        });
        const view = new PageletDetailView({} as never, () => "en");
        const content = view.contentEl as unknown as FakeElement;
        content.isConnected = true;
        view.setPayload({
            title: "Pagelet",
            content: [],
            locale: "en",
            reading,
            extra: {
                actions: { onSaveAsReviewNote: save, onShareAsCard: share },
            },
        });
        await view.onOpen();

        await chooseReadingAction(content, "Save discovery");
        await chooseReadingAction(content, "Share as card");
        expect(content.textContent).toContain("You can keep reading this insight");
        expect(content.textContent).toContain("The complete ending for second.");
        expect(save).not.toHaveBeenCalled();
        expect(share).not.toHaveBeenCalled();
        await view.onClose();
    });

    it("drops a pending save when the reader switches results before validation finishes", async () => {
        const save = jest.fn<(findings: PageletFinding[]) => void>();
        let finishValidation!: (valid: boolean) => void;
        const validate = jest.fn<PageletDetailReadingPayload["validate"]>().mockResolvedValue(true);
        const reading = readingPayload({ validate });
        const view = new PageletDetailView({} as never, () => "en");
        const content = view.contentEl as unknown as FakeElement;
        view.setPayload({
            title: "Pagelet", content: [], locale: "en", reading,
            extra: { actions: { onSaveAsReviewNote: save } },
        });
        await view.onOpen();
        validate.mockImplementationOnce(() => new Promise(resolve => { finishValidation = resolve; }));
        const menu = await readingMenu(content, "More reading actions");
        menu.find(item => item.title === "Save discovery")!.click!();
        await readingButton(content, "Previous result").click();
        expect(reading.selectedId).toBe("first");
        finishValidation(true);
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(save).not.toHaveBeenCalled();
        await view.onClose();
    });

    it("renders the reading hierarchy, candidate selection and rendered-section positioning", async () => {
        mockMarkdownRender.mockImplementationOnce(async (_app, markdown, target) => {
            target.textContent = "";
            const appendTarget = target as unknown as FakeElement;
            const title = (globalThis as unknown as { document: FakeDocument }).document.createElement("h2");
            title.textContent = "First h2";
            const interleaved = (globalThis as unknown as { document: FakeDocument }).document.createElement("h3");
            interleaved.textContent = "Interleaved h3";
            const ending = (globalThis as unknown as { document: FakeDocument }).document.createElement("h2");
            ending.textContent = "Second h2";
            appendTarget.appendChild(title);
            appendTarget.appendChild(interleaved);
            appendTarget.appendChild(ending);
            return Promise.resolve();
        });
        const reading = readingPayload();
        const view = new PageletDetailView({} as never, () => "en");
        const content = view.contentEl as unknown as FakeElement;
        content.isConnected = true;
        view.setPayload({ title: "Pagelet", content: [], locale: "en", reading });
        await view.onOpen();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();

        const root = content.querySelector(".pa-pagelet-tab");
        expect(root?.classList.contains("pa-pagelet-tab--reading")).toBe(true);
        const navigation = content.querySelector(".pa-pagelet-reading-navigation");
        const header = navigation?.querySelector(".pa-pagelet-reading-header");
        expect(header?.querySelector(".pa-pagelet-reading-count-text")?.textContent).toBe("2/2");
        expect(navigation?.textContent).not.toContain("notes/anchor.md");
        expect(navigation?.textContent).not.toContain("Reading 2 of 2");
        expect(navigation?.querySelectorAll("select")).toHaveLength(0);
        const body = content.querySelector(".pa-pagelet-tab-body")!;
        const headings = body.querySelectorAll("h2, h3");
        expect(headings.map(item => item.textContent)).toEqual(["First h2", "Interleaved h3", "Second h2"]);
        const rect = body.getBoundingClientRect();
        headings.forEach((heading, index) => {
            heading.getBoundingClientRect = () => ({ ...rect, top: index * 200 });
        });
        const scrollIntoView = jest.fn();
        Object.assign(headings[1]!, { scrollIntoView });
        const sections = await readingMenu(content, "Sections on this page");
        expect(sections.map(item => item.title)).toEqual(["First h2", "Interleaved h3", "Second h2"]);
        expect(sections.map(item => item.checked)).toEqual([true, false, false]);
        sections[1]!.click!();
        expect(scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "start" });

        expect(readingButton(content, "Next result").disabled).toBe(true);
        await readingButton(content, "Previous result").click();
        expect(readingButton(content, "Previous result").disabled).toBe(true);
        expect((await readingMenu(content, "Reading 1 of 2")).map(item => item.checked)).toEqual([true, false]);
        await readingButton(content, "Next result").click();
        expect((await readingMenu(content, "Reading 2 of 2")).map(item => item.checked)).toEqual([false, true]);
        await view.onClose();
    });

    it("hydrates an empty waiting reading without rebuilding an occupied reading", async () => {
        let update = (): void => undefined;
        const candidate = readingCandidate("waiting-result");
        const reading = readingPayload({
            candidates: [], selectedId: "", positions: {},
            subscribe: listener => { update = listener; return () => undefined; },
        });
        const view = new PageletDetailView({} as never, () => "en");
        const content = view.contentEl as unknown as FakeElement;
        content.isConnected = true;
        let displayed = false;
        (view as unknown as { containerEl: { isShown: () => boolean } }).containerEl = {
            isShown: () => displayed,
        };
        view.setPayload({ title: "Pagelet", content: [], locale: "en", reading });
        await view.onOpen();
        expect(content.textContent).not.toContain(candidate.body);

        reading.candidates = [candidate];
        reading.selectedId = candidate.id;
        update();
        await Promise.resolve();
        expect(content.querySelector(".pa-pagelet-tab-body")?.textContent).not.toContain(candidate.body);
        expect(reading.onSelect).not.toHaveBeenCalled();
        const hydrated = content.querySelector(".pa-pagelet-detail-timeline-insight");
        update();
        expect(content.querySelector(".pa-pagelet-detail-timeline-insight")).toBe(hydrated);
        displayed = true;
        view.notifyDisplayed();
        await Promise.resolve();
        expect(content.querySelector('.pa-pagelet-tab-body')?.textContent).toContain(candidate.body);
        expect(reading.onSelect).toHaveBeenCalledWith(candidate);
        await view.onClose();
    });

    it("reveals only the exact live reading and reuses an already selected candidate", async () => {
        const first = readingCandidate("first");
        const second = readingCandidate("second");
        const validate = jest.fn<PageletDetailReadingPayload["validate"]>(async candidate => (
            candidate.staleStatus !== "boundary-changed"
        ));
        const reading = readingPayload({
            candidates: [first, second],
            selectedId: second.id,
            positions: {
                first: { scrollTop: 91, sourcesExpanded: [false] },
                second: { scrollTop: 371, sourcesExpanded: [true] },
            },
            validate,
        });
        const view = new PageletDetailView({} as never, () => "en");
        const content = view.contentEl as unknown as FakeElement;
        content.isConnected = true;
        view.setPayload({ title: "Pagelet", content: [], locale: "en", reading });
        await view.onOpen();
        await Promise.resolve();
        await Promise.resolve();
        const initialSelectCount = (reading.onSelect as jest.Mock).mock.calls.length;
        const selectedBody = content.querySelector(".pa-pagelet-detail-timeline-insight");

        expect(view.hasLivePageletReading({
            anchorPath: "notes/anchor.md", candidateId: second.id, bodyHash: "hash-second",
        })).toBe(true);
        await expect(view.revealPageletReading({
            anchorPath: "notes/anchor.md", candidateId: second.id, bodyHash: "hash-second",
        })).resolves.toBe(true);
        expect(content.querySelector(".pa-pagelet-detail-timeline-insight")).toBe(selectedBody);
        expect(reading.onSelect).toHaveBeenCalledTimes(initialSelectCount);

        await expect(view.revealPageletReading({
            anchorPath: "notes/anchor.md", candidateId: first.id, bodyHash: "hash-first",
        })).resolves.toBe(true);
        expect(reading.onSelect).toHaveBeenCalledWith(first);
        expect(content.querySelector(".pa-pagelet-tab-body")?.scrollTop).toBe(91);
        const selectCountAfterFirst = (reading.onSelect as jest.Mock).mock.calls.length;
        const displayedBody = content.querySelector(".pa-pagelet-detail-timeline-insight");
        const displayedBodyText = displayedBody?.textContent ?? "";
        const tabBody = content.querySelector(".pa-pagelet-tab-body");
        const displayedScrollTop = tabBody?.scrollTop ?? 0;

        await expect(view.revealPageletReading({
            anchorPath: "notes/anchor.md", candidateId: first.id, bodyHash: "wrong-hash",
        })).resolves.toBe(false);
        await expect(view.revealPageletReading({
            anchorPath: "notes/anchor.md", candidateId: "missing-candidate", bodyHash: "hash-first",
        })).resolves.toBe(false);
        await expect(view.revealPageletReading({
            anchorPath: "notes/wrong-anchor.md", candidateId: first.id, bodyHash: "hash-first",
        })).resolves.toBe(false);
        expect(reading.onSelect).toHaveBeenCalledTimes(selectCountAfterFirst);
        expect(content.querySelector(".pa-pagelet-detail-timeline-insight")).toBe(displayedBody);
        expect(content.querySelector(".pa-pagelet-tab-body")).toBe(tabBody);
        expect(displayedBody?.textContent).toBe(displayedBodyText);
        expect(tabBody?.scrollTop).toBe(displayedScrollTop);
        first.staleStatus = "boundary-changed";
        expect(view.hasLivePageletReading({
            anchorPath: "notes/anchor.md", candidateId: first.id, bodyHash: "hash-first",
        })).toBe(false);
        await expect(view.revealPageletReading({
            anchorPath: "notes/anchor.md", candidateId: first.id, bodyHash: "hash-first",
        })).resolves.toBe(false);
        expect(reading.onSelect).toHaveBeenCalledTimes(initialSelectCount + 1);
        await view.onClose();
    });

    it("captures reading source disclosure changes before a hidden zero-layout hide and restore", async () => {
        const candidate = readingCandidate("source-disclosure");
        const reading = readingPayload({
            candidates: [candidate],
            selectedId: candidate.id,
            positions: { [candidate.id]: { scrollTop: 123, sourcesExpanded: [false] } },
        });
        const container = new FakeElement("div");
        container.isConnected = true;
        const tab = new TabView("en");
        tab.mount(container as unknown as HTMLElement);
        tab.open("Pagelet — Detail View", [], { reading });
        const body = container.querySelector(".pa-pagelet-tab-body")!;
        const portRect = body.getBoundingClientRect();
        let hidden = false;
        body.getBoundingClientRect = () => hidden
            ? { ...portRect, width: 0, height: 0, bottom: 0 } as DOMRect
            : portRect;
        const toggle = container.querySelector(".pa-pagelet-detail-source-toggle")!;
        const chips = () => container.querySelector(".pa-pagelet-detail-source-chips")!;

        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        await toggle.click();
        expect(toggle.getAttribute("aria-expanded")).toBe("true");
        expect(chips().getAttribute("hidden")).toBeNull();

        hidden = true;
        tab.setDisplayed(false);
        hidden = false;
        tab.setDisplayed(true);
        expect(body.scrollTop).toBe(123);
        expect(toggle.getAttribute("aria-expanded")).toBe("true");
        expect(chips().getAttribute("hidden")).toBeNull();

        await toggle.click();
        expect(toggle.getAttribute("aria-expanded")).toBe("false");
        expect(chips().getAttribute("hidden")).toBe("");

        hidden = true;
        tab.setDisplayed(false);
        hidden = false;
        tab.setDisplayed(true);
        expect(body.scrollTop).toBe(123);
        expect(toggle.getAttribute("aria-expanded")).toBe("false");
        expect(chips().getAttribute("hidden")).toBe("");
        tab.destroy();
    });

    it("updates Detail activity without rebuilding reading, and disposes its subscription", async () => {
        let label = "Analyzing";
        let update = (): void => undefined;
        const unsubscribe = jest.fn();
        const reading = readingPayload({
            getReadingControls: () => ({ anchorPath: "notes/anchor.md", label }),
            subscribe: (listener) => { update = listener; return unsubscribe; },
        });
        const view = new PageletDetailView({} as never, () => "en");
        const content = view.contentEl as unknown as FakeElement;
        content.isConnected = true;
        view.setPayload({ title: "Pagelet", content: [], locale: "en", reading });
        await view.onOpen();
        const body = content.querySelector(".pa-pagelet-tab-body");
        const markdown = content.querySelector(".pa-pagelet-detail-timeline-insight");
        if (body) body.scrollTop = 512;
        label = "New discoveries are available";
        update();
        expect(content.querySelector(".pa-pagelet-detail-timeline-insight")).toBe(markdown);
        expect(body?.scrollTop).toBe(512);
        const navigation = content.querySelector(".pa-pagelet-reading-navigation")?.querySelectorAll("button")[0];
        update();
        expect(content.querySelector(".pa-pagelet-reading-navigation")?.querySelectorAll("button")[0])
            .toBe(navigation);
        expect(content.querySelector(".pa-pagelet-detail-source-toggle")?.getAttribute("aria-expanded"))
            .toBe("true");
        expect(content.textContent).toContain(label);
        await view.onClose();
        expect(unsubscribe).toHaveBeenCalledTimes(1);
        update();
        expect(content.querySelector(".pa-pagelet-tab")).toBeNull();
    });

    it("restores position after asynchronous Markdown layout without applying late work to replacement reading", async () => {
        const view = new PageletDetailView({} as never, () => "en");
        const content = view.contentEl as unknown as FakeElement;
        content.isConnected = true;
        const deferredRender = (): (() => void) => {
            let finish!: () => void;
            mockMarkdownRender.mockImplementationOnce((_app, markdown, target) => {
                const body = content.querySelector(".pa-pagelet-tab-body")!;
                let ready = false;
                let scrollTop = 0;
                Object.defineProperty(body, "scrollTop", {
                    configurable: true,
                    get: () => scrollTop,
                    set: (value: number) => { scrollTop = ready ? value : 0; },
                });
                return new Promise<void>((resolve) => {
                    finish = () => {
                        ready = true;
                        target.textContent = markdown;
                        resolve();
                    };
                });
            });
            return () => finish();
        };
        const finishFirst = deferredRender();
        view.setPayload({ title: "Pagelet", content: [], locale: "en", reading: readingPayload() });
        await view.onOpen();
        expect(content.querySelector(".pa-pagelet-tab-body")?.scrollTop).toBe(0);
        finishFirst();
        await Promise.resolve();
        await Promise.resolve();
        expect(content.querySelector(".pa-pagelet-tab-body")?.scrollTop).toBe(371);

        const finishLate = deferredRender();
        view.setPayload({ title: "Pagelet", content: [], locale: "en", reading: readingPayload() });
        const replacement = readingPayload({
            selectedId: "first", positions: { first: { scrollTop: 219, sourcesExpanded: [false] } },
        });
        // The replacement has laid out while the old renderer is still pending.
        const body = content.querySelector(".pa-pagelet-tab-body")!;
        Object.defineProperty(body, "scrollTop", { configurable: true, writable: true, value: 0 });
        view.setPayload({ title: "Pagelet", content: [], locale: "en", reading: replacement });
        finishLate();
        await Promise.resolve();
        await Promise.resolve();
        expect(body.scrollTop).toBe(219);
        expect(body.textContent).toContain(replacement.candidates[0]!.body);
        await view.onClose();
    });

    it.each(["close", "select another"] as const)("cancels a pending Detail handoff on %s", async (actionKind) => {
        let finishHandoff!: (result: Awaited<ReturnType<PageletDetailReadingPayload["discuss"]>>) => void;
        let handoffSignal: AbortSignal | undefined;
        const discuss = jest.fn<PageletDetailReadingPayload["discuss"]>()
            .mockImplementation((_candidate, signal) => {
                handoffSignal = signal;
                return new Promise(resolve => { finishHandoff = resolve; });
            });
        const reading = readingPayload({ discuss });
        const view = new PageletDetailView({} as never, () => "en");
        const content = view.contentEl as unknown as FakeElement;
        content.isConnected = true;
        view.setPayload({ title: "Pagelet", content: [], locale: "en", reading });
        await view.onOpen();
        const action = readingButton(content, "Discuss in Chat");
        expect(action.disabled).toBe(false);
        const pending = action?.click();
        await Promise.resolve();
        if (actionKind === "close") await view.onClose();
        else {
            await readingButton(content, "Previous result").click();
            await Promise.resolve();
        }
        expect(handoffSignal?.aborted).toBe(true);
        finishHandoff({ status: "prepared" });
        await pending;
        expect(discuss).toHaveBeenCalledTimes(1);
        await view.onClose();
    });

    it("hands the selected full reading to Chat independently and preserves it on preparation failure", async () => {
        const discuss = jest.fn<PageletDetailReadingPayload["discuss"]>()
            .mockResolvedValueOnce({ status: "busy" })
            .mockResolvedValueOnce({ status: "prepared" });
        const reading = readingPayload({ discuss });
        const view = new PageletDetailView({} as never, () => "en");
        const content = view.contentEl as unknown as FakeElement;
        content.isConnected = true;
        view.setPayload({ title: "Pagelet", content: [], locale: "en", reading });
        await view.onOpen();
        const markdown = content.querySelector(".pa-pagelet-detail-timeline-insight");
        const action = readingButton(content, "Discuss in Chat");
        await action?.click();
        await Promise.resolve();
        await Promise.resolve();
        expect(discuss).toHaveBeenCalledWith(reading.candidates[1], expect.any(AbortSignal));
        expect(content.textContent).toContain("Chat is busy");
        expect(content.querySelector(".pa-pagelet-detail-timeline-insight")).toBe(markdown);
        await action?.click();
        await Promise.resolve();
        await Promise.resolve();
        expect(discuss).toHaveBeenCalledTimes(2);
        expect(content.querySelector(".pa-pagelet-detail-timeline-insight")).toBe(markdown);
        await view.onClose();
    });
    beforeEach(() => {
        globalRecord.document = new FakeDocument();
        globalRecord.confirm = originalConfirm;
        clearPageletDetailSessionCache();
        mockMarkdownRender.mockClear();
        mockSavedLists.length = 0;
    });

    afterAll(() => {
        globalRecord.document = originalDocument;
        globalRecord.requestAnimationFrame = originalRequestAnimationFrame;
        globalRecord.confirm = originalConfirm;
    });

    function makeReviewQueueItem(overrides: Partial<ReviewQueueItem> = {}): ReviewQueueItem {
        const status = overrides.status ?? "suggested";
        return {
            id: overrides.id ?? `rq-${status}`,
            type: overrides.type ?? "evidence_insight",
            title: overrides.title ?? "Source-backed insight",
            claim: overrides.claim ?? "This note could use clearer evidence.",
            scope: overrides.scope ?? { kind: "current_note", paths: ["notes/current.md"] },
            sourceRefs: overrides.sourceRefs ?? [{
                path: "notes/current.md",
                excerptHash: "abc123",
                whyShown: ["Saved from Pagelet review"],
                evidenceStrength: "medium",
            }],
            originSurface: overrides.originSurface ?? "pagelet",
            priority: overrides.priority ?? "normal",
            status,
            createdAt: overrides.createdAt ?? "2026-06-28T12:00:00.000Z",
            updatedAt: overrides.updatedAt ?? "2026-06-28T12:00:00.000Z",
            whyShown: overrides.whyShown ?? ["Saved from Pagelet review"],
            dataBoundarySnapshotId: overrides.dataBoundarySnapshotId ?? "boundary-test",
            admissionReason: overrides.admissionReason ?? "user_kept_for_later",
            replayRef: overrides.replayRef,
            metadata: overrides.metadata,
            snoozedUntil: overrides.snoozedUntil,
        };
    }

    it("mounts the shared Detail review section for ordinary current-note payloads", async () => {
        const save = jest.fn((findings: PageletFinding[]) => undefined);
        const container = new FakeElement("div");
        container.isConnected = true;
        const tab = new TabView("en");
        tab.mount(container as unknown as HTMLElement);

        tab.open("Pagelet — Detail View", [{
            title: "Current insight",
            description: "A visible current-note finding.",
            sourceFile: "notes/current.md",
        }], {
            layoutType: "current",
            sourcePath: "notes/current.md",
            extra: {
                actions: { onSaveAsReviewNote: save },
            },
        });

        expect(container.querySelector(".pa-pagelet-detail-review")).not.toBeNull();
        expect(container.querySelector(".pa-pagelet-tab-overview")).toBeNull();
        expect(container.textContent).toContain("Current insight");

        await container.querySelector(".pa-pagelet-detail-review-save")?.click();
        expect(save).toHaveBeenCalledWith([{
            title: "Current insight",
            description: "A visible current-note finding.",
            sourceFile: "notes/current.md",
        }]);

        tab.destroy();
        expect(container.querySelector(".pa-pagelet-detail-review")).toBeNull();
    });

    function makeContextPagerState() {
        const outcome: RetrievalOutcome = {
            id: "pagelet-context",
            status: "partial_evidence",
            sources: [{
                path: "notes/current.md",
                whyShown: ["current note"],
                excerptHash: "abc123",
            }],
            skippedSources: [{
                path: "private/secret.md",
                excerptHash: "def456",
                skippedReason: "data_boundary",
                boundaryReason: "denied_by_data_boundary",
                privateTitle: "Excluded source",
            }],
            missingScopeHints: ["1 note skipped"],
        };
        return createContextPagerStateFromRetrievalOutcome(outcome, { runId: "pagelet-run" });
    }

    function makeSavedInsight(overrides: Partial<SavedInsight> = {}): SavedInsight {
        return {
            id: overrides.id ?? "ins-1",
            type: overrides.type ?? "theme",
            text: overrides.text ?? "Pricing notes keep coming back.",
            origin: overrides.origin ?? "pa-generated",
            sourceRefs: overrides.sourceRefs ?? [{
                path: "notes/current.md",
                excerptHash: "abc123",
                whyShown: ["Recurring theme"],
                evidenceStrength: "medium",
            }],
            whyShown: overrides.whyShown ?? ["Recurring theme"],
            scope: overrides.scope ?? { kind: "current_note", paths: ["notes/current.md"] },
            status: overrides.status ?? "active",
            influencePolicy: "weak-only",
            createdAt: overrides.createdAt ?? "2026-06-28T12:00:00.000Z",
            updatedAt: overrides.updatedAt ?? "2026-06-28T12:00:00.000Z",
            dataBoundarySnapshotId: overrides.dataBoundarySnapshotId,
            replayRef: overrides.replayRef,
            promotedTo: overrides.promotedTo,
        };
    }

    function makeMemoryRecord(overrides: Partial<ConfirmedMemoryRecord> = {}): ConfirmedMemoryRecord {
        const lifecycle = overrides.lifecycle ?? "active";
        return {
            id: overrides.id ?? "mem-1",
            type: overrides.type ?? "preference",
            lifecycle,
            sensitivity: overrides.sensitivity ?? "low",
            summary: overrides.summary ?? (lifecycle === "forgotten_tombstone" ? "" : "Prefers concise weekly planning."),
            sourceRefs: overrides.sourceRefs ?? (lifecycle === "forgotten_tombstone" ? [] : [{
                path: "notes/current.md",
                excerptHash: "def456",
                whyShown: ["Confirmed by user"],
                evidenceStrength: "strong",
            }]),
            scope: overrides.scope ?? { kind: "current_note", paths: ["notes/current.md"], label: "Current note" },
            createdAt: overrides.createdAt ?? "2026-06-28T12:00:00.000Z",
            updatedAt: overrides.updatedAt ?? "2026-06-28T12:00:00.000Z",
            confirmedAt: overrides.confirmedAt,
            archivedAt: overrides.archivedAt,
            forgottenAt: overrides.forgottenAt,
            validFrom: overrides.validFrom,
            validUntil: overrides.validUntil,
            lastVerified: overrides.lastVerified,
            updatePolicy: overrides.updatePolicy,
            confirmationStrength: overrides.confirmationStrength,
            confirmationSource: overrides.confirmationSource,
            originReviewQueueItemId: overrides.originReviewQueueItemId,
            tombstoneReason: overrides.tombstoneReason,
        };
    }

    function makeMaintenanceProposal(overrides: Partial<MaintenanceProposal> = {}): MaintenanceProposal {
        return {
            id: overrides.id ?? "maint-1",
            category: overrides.category ?? "inbox_cleanup",
            actionType: overrides.actionType ?? "move",
            title: overrides.title ?? "Review inbox note destination",
            claim: overrides.claim ?? "Inbox/Untitled.md appears to be in an inbox.",
            confidence: overrides.confidence ?? "medium",
            scope: overrides.scope ?? { kind: "current_note", paths: ["Inbox/Untitled.md"] },
            sourceRefs: overrides.sourceRefs ?? [{ path: "Inbox/Untitled.md", evidenceStrength: "medium" }],
            preview: overrides.preview ?? {
                summary: "Preview move.",
                sourcePath: "Inbox/Untitled.md",
                affectedPaths: ["Inbox/Untitled.md", "Notes/Untitled.md"],
                oldPath: "Inbox/Untitled.md",
                newPath: "Notes/Untitled.md",
            },
            undoMetadata: overrides.undoMetadata ?? {
                strategy: "move_back",
                affectedPaths: ["Inbox/Untitled.md", "Notes/Untitled.md"],
                oldPath: "Inbox/Untitled.md",
                newPath: "Notes/Untitled.md",
                reversible: true,
            },
            actionPlan: overrides.actionPlan ?? {
                actionType: "move",
                previewOnly: true,
                applyBoundary: "blocked_until_user_approval",
            },
            whyShown: overrides.whyShown ?? ["Inbox note"],
            dataBoundarySnapshotId: overrides.dataBoundarySnapshotId ?? "boundary",
            generatedAt: overrides.generatedAt ?? "2026-06-28T12:00:00.000Z",
        };
    }

    it("renders the empty Detail in the native leaf with an accessible title", () => {
        const container = new FakeElement("div");
        container.isConnected = true;
        const tab = new TabView("en");

        tab.mount(container as unknown as HTMLElement);
        tab.open("Pagelet — Detail View", []);

        const root = container.querySelector(".pa-pagelet-tab");
        const label = root?.querySelector(".pa-sr-only");

        expect(root).not.toBeNull();
        expect(root?.getAttribute("aria-label")).toBeNull();
        expect(root?.getAttribute("aria-labelledby")).toBe(label?.getAttribute("id"));
        expect(label?.textContent).toBe("Pagelet — Detail View");
        expect(container.textContent).toContain("No findings yet");
        expect(container.textContent).toContain("latest insights kept on this device");
        expect(container.querySelector(".pa-pagelet-tab-header")).toBeNull();
        expect(container.querySelector(".pa-pagelet-tab-pill")).toBeNull();
        expect(container.querySelector(".pa-pagelet-tab-close")).toBeNull();
    });

    it("exposes Pagelet detail as a native Obsidian item view", async () => {
        const { addIcon: addIconMock } = jest.requireMock("obsidian") as { addIcon: jest.Mock };
        addIconMock.mockClear();
        const view = new PageletDetailView({} as never, () => "en");
        const updateHeader = jest.fn();
        (view as unknown as { leaf: { updateHeader: typeof updateHeader } }).leaf = { updateHeader };
        (view as unknown as { app: unknown }).app = {
            workspace: { getLeavesOfType: () => [] },
        };

        expect(view.getViewType()).toBe(PAGELET_DETAIL_VIEW_TYPE);
        expect(view.getIcon()).toBe(PAGELET_DETAIL_ICON);
        expect(addIconMock).toHaveBeenCalledWith(view.getIcon(), expect.any(String));
        const svg = addIconMock.mock.calls.find(([name]) => name === view.getIcon())?.[1];
        expect(svg).toMatch(/^<svg\b[^>]*>[\s\S]+<\/svg>$/);
        expect(svg).toMatch(/<(?:path|circle|rect|ellipse|line|polyline|polygon)\b/);

        await view.onOpen();
        updateHeader.mockClear();
        view.setPayload({
            title: "Pagelet — Detail View",
            content: [],
            locale: "en",
            sourcePath: "notes/current.md",
        });
        expect(updateHeader).toHaveBeenCalledWith();

        expect(view.getDisplayText()).toBe("Pagelet — current");
        view.setHasNewResults(true);
        expect(updateHeader).toHaveBeenCalledTimes(2);
        expect(view.getDisplayText()).toContain("New");
        const contentEl = view.contentEl as unknown as FakeElement;
        expect(contentEl.textContent).toContain("No findings yet");
        expect(contentEl.querySelector(".pa-pagelet-tab-header")).toBeNull();
    });

    it("notifies the host once when a note Detail closes", async () => {
        const closed: string[] = [];
        const view = new PageletDetailView(
            {} as never,
            () => "en",
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            {},
            closedView => {
                closed.push(closedView.getNoteAnchorPath() ?? "none");
            },
        );
        await view.onOpen();
        view.setPayload({
            title: "Pagelet",
            content: [],
            locale: "en",
            sourcePath: "notes/current.md",
        });
        await view.onClose();
        expect(closed).toEqual(["notes/current.md"]);
    });

    it("opens related notes through a navigable leaf without replacing the current Detail", async () => {
        const relatedFile = { extension: "md" };
        const editorLeaf = { openFile: jest.fn(async (_file: unknown) => undefined) };
        const currentDetailLeaf = { openFile: jest.fn(async () => undefined) };
        const view = new PageletDetailView({} as never, () => "en");
        (view as unknown as { app: unknown }).app = {
            workspace: {
                getLeaf: jest.fn(() => editorLeaf),
                getMostRecentLeaf: jest.fn(() => currentDetailLeaf),
            },
            vault: {
                getAbstractFileByPath: jest.fn(() => relatedFile),
            },
            metadataCache: {
                getFirstLinkpathDest: jest.fn(() => null),
            },
        };
        await view.onOpen();
        view.setPayload({
            title: "Pagelet",
            content: [],
            locale: "en",
            layoutType: "discover",
            sourcePath: "notes/current.md",
            extra: {
                connections: [{
                    fromNote: "notes/current.md",
                    toNote: "notes/related.md",
                    strength: "medium" as const,
                    sharedConcepts: ["shared constraint"],
                }],
            },
        });
        const content = view.contentEl as unknown as FakeElement;
        const node = content.querySelectorAll(".pa-pagelet-detail-connection-node")[1];
        await node?.click();

        expect((view as unknown as { app: { workspace: { getLeaf: jest.Mock } } }).app.workspace.getLeaf)
            .toHaveBeenCalledWith(false);
        expect(editorLeaf.openFile).toHaveBeenCalledWith(relatedFile);
        expect(currentDetailLeaf.openFile).not.toHaveBeenCalled();
        expect(view.getNoteAnchorPath()).toBe("notes/current.md");
        await view.onClose();
    });

    it("renders discovery payloads in the native detail tab", async () => {
        const view = new PageletDetailView({} as never, () => "en");

        await view.onOpen();
        view.setPayload({
            title: "Pagelet — Detail View",
            locale: "en",
            layoutType: "discover",
            content: [{
                title: "Diary thread",
                description: "Shared diary thread",
                insightText: "Shared concepts: current note links to a related diary note.",
                sourceFile: "Diary-2023-04-03.md",
                sourceTitle: "Diary-2023-04-03",
            }],
            extra: {
                connections: [{
                    fromNote: "2.fleeting/Test-2023-04-08.md",
                    toNote: "Diary-2023-04-03.md",
                    strength: "medium",
                    sharedConcepts: ["diary thread"],
                }],
            },
        });

        const contentEl = view.contentEl as unknown as FakeElement;
        expect(mockMarkdownRender).not.toHaveBeenCalled();
        expect(contentEl.textContent).toContain("Connection Map");
        expect(contentEl.textContent).toContain("Discovered Connections");
        expect(contentEl.textContent).toContain("Test-2023-04-08");
        expect(contentEl.textContent).toContain("Diary-2023-04-03");
        expect(contentEl.querySelector(".pa-pagelet-detail-connection-graph")).not.toBeNull();
        expect(contentEl.querySelectorAll(".pa-pagelet-detail-connection-node")).toHaveLength(2);
        expect(contentEl.querySelectorAll(".pa-pagelet-detail-connection-edge")).toHaveLength(1);
        expect(contentEl.textContent).not.toContain("No findings yet");
    });

    it("renders recap markdown in the native detail tab", async () => {
        const view = new PageletDetailView({} as never, () => "en");
        const markdown = [
            "# Scope Recap",
            "",
            "## Summary",
            "A concise source-backed recap.",
            "",
            "- First insight",
        ].join("\n");

        await view.onOpen();
        view.setPayload({
            title: "Pagelet — Detail View",
            locale: "en",
            layoutType: "summary",
            content: [{
                title: "scope-recap.md",
                description: "Raw finding text should not render in the summary tab.",
            }],
            extra: { markdown },
            sourcePath: ".pagelet/scope-recap.md",
        });
        await Promise.resolve();

        const contentEl = view.contentEl as unknown as FakeElement;
        expect(mockMarkdownRender).toHaveBeenCalledTimes(1);
        expect(mockMarkdownRender).toHaveBeenCalledWith(
            expect.anything(),
            markdown,
            expect.anything(),
            ".pagelet/scope-recap.md",
            expect.anything(),
        );
        expect(contentEl.querySelector(".pa-pagelet-detail-summary-preview")).not.toBeNull();
        expect(contentEl.textContent).toContain("Recap Preview");
        expect(contentEl.textContent).toContain("A concise source-backed recap.");
        expect(contentEl.textContent).not.toContain("1 findings found");
        expect(contentEl.textContent).not.toContain("Raw finding text should not render");
    });

    it("renders structured insight and comparison cards with their visual modifier classes", () => {
        const container = new FakeElement("div");
        container.isConnected = true;
        const tab = new TabView("en");

        tab.mount(container as unknown as HTMLElement);
        tab.open("Scope Recap", [{
            title: "Observations",
            cards: [
                {
                    title: "Shared theme",
                    body: "Trust is becoming a shared constraint.",
                    cardStyle: "insight",
                },
                {
                    title: "Product tension",
                    body: "Immediate value and quiet preparation pull in different directions.",
                    cardStyle: "comparison",
                },
            ],
        }]);

        expect(container.querySelector(".pa-pagelet-tab-card--insight")).not.toBeNull();
        expect(container.querySelector(".pa-pagelet-tab-card--comparison")).not.toBeNull();
    });

    it("renders Saved Insight and Memory ledger sections in the native detail tab", () => {
        const container = new FakeElement("div");
        container.isConnected = true;
        const tab = new TabView("en");

        tab.mount(container as unknown as HTMLElement);
        tab.open("Pagelet — Detail View", [], {
            layoutType: "review",
            extra: {
                savedInsights: {
                    items: [makeSavedInsight()],
                    totalCount: 1,
                },
                memoryGovernance: {
                    records: [
                        makeMemoryRecord(),
                        makeMemoryRecord({
                            id: "mem-forgotten",
                            lifecycle: "forgotten_tombstone",
                            type: "open_question",
                            summary: "",
                            sourceRefs: [],
                            forgottenAt: "2026-06-28T12:30:00.000Z",
                            tombstoneReason: "user_forget",
                        }),
                    ],
                    totalCount: 2,
                },
            },
        });

        expect(container.querySelector(".pa-pagelet-tab-saved-insights")).not.toBeNull();
        expect(container.querySelector(".pa-pagelet-tab-memory-governance")).not.toBeNull();
        expect(container.textContent).toContain("Saved Insights");
        expect(mockSavedLists.at(-1)?.props.items).toEqual([makeSavedInsight()]);
        expect(container.textContent).toContain("Memory");
        expect(container.textContent).toContain("Prefers concise weekly planning.");
        expect(container.textContent).toContain("Forgotten. No original content or source is kept here.");
        expect(container.textContent).not.toContain("No findings yet");
    });

    it("maps current and clicked Detail sections through their real aliases", async () => {
        const container = new FakeElement("div");
        container.isConnected = true;
        const tab = new TabView("en");
        tab.mount(container as unknown as HTMLElement);
        tab.open("Pagelet — Detail View", [], {
            layoutType: "review",
            entryReason: "maintenance",
            extra: {
                savedInsights: { items: [makeSavedInsight()], totalCount: 1 },
                memoryGovernance: {
                    records: [makeMemoryRecord()],
                    totalCount: 1,
                },
                maintenanceReview: {
                    generatedAt: "2026-06-28T12:00:00.000Z",
                    previewOnly: true,
                    weeklyScanEnabled: false,
                    totalCount: 1,
                    categories: [{ category: "inbox_cleanup", label: "inbox_cleanup", count: 1 }],
                    proposals: [makeMaintenanceProposal()],
                },
            },
        });

        const body = container.querySelector(".pa-pagelet-tab-body");
        const sections = [
            container.querySelector(".pa-pagelet-tab-maintenance-review"),
            container.querySelector(".pa-pagelet-tab-memory-governance"),
            container.querySelector(".pa-pagelet-tab-saved-insights"),
        ];
        const tops = [-160, -20, 140];
        const scrolledIntoView = sections.map(() => jest.fn());
        sections.forEach((section, index) => {
            if (section) {
                Object.defineProperty(section, "getBoundingClientRect", {
                    value: () => ({ top: tops[index] }),
                });
                Object.defineProperty(section, "scrollIntoView", {
                    value: scrolledIntoView[index],
                });
            }
        });
        await body?.dispatch("scroll");

        const buttons = container.querySelector(".pa-pagelet-tab-nav")?.querySelectorAll("button") ?? [];
        expect(buttons.map((button) => button.textContent)).toEqual([
            "Maintenance Review",
            "Memory",
            "Saved Insights",
        ]);
        expect(buttons.map((button) => button.getAttribute("aria-current"))).toEqual([
            null,
            "true",
            null,
        ]);
        await buttons[1]?.click();
        expect(scrolledIntoView[1]).toHaveBeenCalled();
        expect(scrolledIntoView[2]).not.toHaveBeenCalled();
        tab.destroy();
    });

    it("forgets a Memory only through the host-owned permanent action callback", async () => {
        const container = new FakeElement("div");
        container.isConnected = true;
        const record = makeMemoryRecord({
            id: "mem-auto",
            confirmationStrength: "auto",
        });
        const forgetMemory = jest.fn(async (_record: ConfirmedMemoryRecord) => ({ ok: true, message: "Removed" }));
        const confirmPrompt = jest.fn((_message?: string) => true);
        globalRecord.confirm = confirmPrompt;
        const tab = new TabView("en", {
            onForget: forgetMemory,
        });

        tab.mount(container as unknown as HTMLElement);
        tab.open("Pagelet — Detail View", [], {
            layoutType: "review",
            extra: {
                memoryGovernance: {
                    records: [record],
                    totalCount: 1,
                    confirmedMemoryCount: 30,
                },
            },
        });

        expect(container.textContent).not.toContain("Auto-accepted");
        expect(container.textContent).toContain("Forget permanently");
        await container.querySelector(".pa-pagelet-tab-memory-forget")?.click();
        for (let index = 0; index < 4; index += 1) await Promise.resolve();

        expect(confirmPrompt).not.toHaveBeenCalled();
        expect(forgetMemory).toHaveBeenCalledWith(record);
        expect(container.textContent).toContain("Forgotten. No original content or source is kept here.");
        expect(container.textContent).not.toContain("Prefers concise weekly planning.");
    });

    it("renders meaning-first Memory details and routes exact lifecycle, source, settings, and Undo callbacks", async () => {
        const container = new FakeElement("div");
        container.isConnected = true;
        const record = {
            ...makeMemoryRecord(),
            effect: "future_answers" as const,
            useStatus: "active" as const,
            actionPolicy: {
                correct: true,
                pause: true,
                resume: true,
                forget: true,
            },
        };
        const onCorrect = jest.fn(async (_record: ConfirmedMemoryRecord, summary: string) => ({
            ok: true,
            message: "Correction saved",
            record: { ...record, summary },
        }));
        const onPauseUse = jest.fn(async (_record: ConfirmedMemoryRecord) => ({ ok: true, message: "Use paused" }));
        const onResumeUse = jest.fn(async (_record: ConfirmedMemoryRecord) => ({ ok: true, message: "Use resumed" }));
        const onForget = jest.fn(async (_record: ConfirmedMemoryRecord) => ({ ok: true, message: "Forgotten" }));
        const onUndoRecentChange = jest.fn(async (_change: unknown) => ({ ok: true, message: "Change undone" }));
        const onOpenSource = jest.fn();
        const onOpenMemorySettings = jest.fn();
        const tab = new TabView("en", {
            onCorrect,
            onPauseUse,
            onResumeUse,
            onForget,
            onUndoRecentChange,
            onOpenSource,
            onOpenMemorySettings,
        });

        tab.mount(container as unknown as HTMLElement);
        tab.open("Memory", [], {
            layoutType: "review",
            extra: {
                memoryGovernance: {
                    records: [record],
                    totalCount: 1,
                    recentChanges: [{
                        id: "change-1",
                        claimId: "mem-recent-target",
                        kind: "correct",
                        occurredAt: "2026-07-10T12:30:00.000Z",
                        summary: "Concise weekly planning was corrected.",
                        sourcePath: "notes/current.md",
                        scopeLabel: "Current note",
                        effect: "future_answers",
                        status: "active",
                        undoAvailable: true,
                    }],
                },
            },
        });

        expect(container.querySelectorAll("h4")[0]?.textContent).toBe("Prefers concise weekly planning.");
        expect(container.textContent).toContain("Can shape future answers");
        expect(container.textContent).toContain(new Intl.DateTimeFormat("en", {
            dateStyle: "medium",
            timeStyle: "short",
        }).format(new Date("2026-06-28T12:00:00.000Z")));
        expect(container.textContent).not.toContain("2026-06-28 12:00");
        expect(container.textContent).not.toContain("low sensitivity");
        expect(container.textContent).not.toContain("PreferencePrefers");

        await container.querySelector(".pa-pagelet-tab-source-link")?.click();
        await container.querySelector(".pa-pagelet-tab-memory-settings")?.click();
        await container.querySelector(".pa-pagelet-tab-memory-settings--record")?.click();
        await container.querySelector(".pa-pagelet-tab-memory-settings--change")?.click();
        expect(onOpenSource).toHaveBeenCalledWith("notes/current.md");
        expect(onOpenMemorySettings).toHaveBeenNthCalledWith(1);
        expect(onOpenMemorySettings).toHaveBeenNthCalledWith(2, record.id);
        expect(onOpenMemorySettings).toHaveBeenNthCalledWith(3, "mem-recent-target");

        await container.querySelector(".pa-pagelet-tab-memory-correct")?.click();
        const input = container.querySelector(".pa-pagelet-tab-memory-correction-input");
        expect(input?.value).toBe("Prefers concise weekly planning.");
        expect(input?.getAttribute("data-pa-memory-focus-key")).toBe("record:mem-1:correction-input");
        expect((globalRecord.document as FakeDocument).activeElement).toBe(input);
        if (input) input.value = "Prefer concise source-backed planning.";
        await container.querySelector(".pa-pagelet-tab-memory-correction-save")?.click();
        for (let index = 0; index < 4; index += 1) await Promise.resolve();
        expect(onCorrect).toHaveBeenCalledWith(record, "Prefer concise source-backed planning.");
        expect(container.textContent).toContain("Prefer concise source-backed planning.");
        expect((globalRecord.document as FakeDocument).activeElement)
            .toBe(container.querySelector(".pa-pagelet-tab-memory-correct"));
        await container.querySelector(".pa-pagelet-tab-memory-settings--record")?.click();
        expect(onOpenMemorySettings).toHaveBeenNthCalledWith(4, record.id);

        await container.querySelector(".pa-pagelet-tab-memory-pause")?.click();
        for (let index = 0; index < 4; index += 1) await Promise.resolve();
        expect(onPauseUse).toHaveBeenCalledWith(record);
        expect(container.textContent).toContain("Paused");
        expect((globalRecord.document as FakeDocument).activeElement)
            .toBe(container.querySelector(".pa-pagelet-tab-memory-resume"));
        const recordFeedback = container.querySelector(".pa-pagelet-tab-memory-action-feedback");
        expect(recordFeedback?.getAttribute("role")).toBe("status");
        expect(recordFeedback?.getAttribute("aria-live")).toBe("polite");
        await container.querySelector(".pa-pagelet-tab-memory-resume")?.click();
        for (let index = 0; index < 4; index += 1) await Promise.resolve();
        expect(onResumeUse).toHaveBeenCalledWith(record);
        expect((globalRecord.document as FakeDocument).activeElement)
            .toBe(container.querySelector(".pa-pagelet-tab-memory-pause"));

        await container.querySelector(".pa-pagelet-tab-memory-undo")?.click();
        for (let index = 0; index < 4; index += 1) await Promise.resolve();
        expect(onUndoRecentChange).toHaveBeenCalledWith(expect.objectContaining({ id: "change-1" }));
        const recentCard = container.querySelector(".pa-pagelet-tab-memory-change");
        expect(recentCard?.getAttribute("data-pa-memory-focus-key")).toBe("recent:change-1:card");
        expect((globalRecord.document as FakeDocument).activeElement).toBe(recentCard);
        const recentFeedback = recentCard?.querySelector(".pa-pagelet-tab-memory-action-feedback");
        expect(recentFeedback?.getAttribute("role")).toBe("status");
        expect(recentFeedback?.getAttribute("aria-live")).toBe("polite");
        const recentNodes = recentCard?.querySelectorAll("*") ?? [];
        expect(recentNodes.some((node) => (
            /badge|unread|completion|review-debt/.test(node.className)
        ))).toBe(false);
        expect(recentCard?.textContent.toLowerCase()).not.toMatch(
            /\b(?:pending|completed|unread|needs review|review debt)\b/,
        );

        await container.querySelector(".pa-pagelet-tab-memory-forget")?.click();
        for (let index = 0; index < 4; index += 1) await Promise.resolve();
        expect(onForget).toHaveBeenCalledWith(record);
        expect(container.textContent).toContain("Forgotten. No original content or source is kept here.");
        expect(container.textContent).not.toContain("Prefer concise source-backed planning.");
        expect((globalRecord.document as FakeDocument).activeElement)
            .toBe(container.querySelector(".pa-pagelet-tab-memory-card"));
        const forgottenSettings = container.querySelector(".pa-pagelet-tab-memory-settings--record");
        expect(forgottenSettings).not.toBeNull();
        await forgottenSettings?.click();
        expect(onOpenMemorySettings).toHaveBeenNthCalledWith(5, record.id);
    });

    it('shows the complete style sample and routes correction to the existing Memory settings editor', async () => {
        const container = new FakeElement('div'); container.isConnected = true;
        const onCorrect = jest.fn(async () => ({ ok: true, message: 'corrected' }));
        const onOpenMemorySettings = jest.fn();
        const record = { ...makeMemoryRecord(), effect: 'future_answers' as const, useStatus: 'active' as const,
            actionPolicy: { correct: true, pause: true, resume: true, forget: true },
            writingStyle: { exactText: '  完整样例\n不会被摘要替代。', writingVersionId: 'v1',
                scene: { writingTask: 'copywriting', purpose: 'social_share', audience: 'friends', domain: 'travel' } } };
        const tab = new TabView('en', { onCorrect, onOpenMemorySettings });
        tab.mount(container as unknown as HTMLElement);
        tab.open('Memory', [], { layoutType: 'review', extra: { memoryGovernance: { records: [record], totalCount: 1 } } });
        expect(container.querySelector('textarea')?.value).toBe(record.writingStyle.exactText);
        await container.querySelector('.pa-pagelet-tab-memory-correct')?.click();
        expect(onOpenMemorySettings).toHaveBeenCalledWith(record.id); expect(onCorrect).not.toHaveBeenCalled();
        expect(container.querySelector('.pa-pagelet-tab-memory-correction-save')).toBeNull();
        tab.destroy();
    });

    it("renders contextual governed Memory with only Correct and exact Settings routing", async () => {
        const container = new FakeElement("div");
        container.isConnected = true;
        const onCorrect = jest.fn(async () => ({ ok: true, message: "Corrected" }));
        const onPauseUse = jest.fn(async () => ({ ok: true, message: "Paused" }));
        const onResumeUse = jest.fn(async () => ({ ok: true, message: "Resumed" }));
        const onForget = jest.fn(async () => ({ ok: true, message: "Forgotten" }));
        const onOpenMemorySettings = jest.fn();
        const tab = new TabView("en", {
            onCorrect,
            onPauseUse,
            onResumeUse,
            onForget,
            onOpenMemorySettings,
        });
        tab.mount(container as unknown as HTMLElement);
        tab.open("Memory", [], {
            layoutType: "review",
            extra: {
                memoryGovernance: {
                    governanceMode: "effect_based",
                    contextual: true,
                    records: [{
                        ...makeMemoryRecord(),
                        effect: "stored_not_in_use",
                        useStatus: "stored_not_in_use",
                        durableUseStatus: "active",
                        actionPolicy: {
                            correct: true,
                            pause: false,
                            resume: false,
                            forget: false,
                        },
                    }],
                    recentChanges: [{
                        id: "global-change-must-not-render",
                        claimId: "mem-1",
                        kind: "correct",
                        occurredAt: "2026-07-10T12:00:00.000Z",
                        summary: "Global change",
                        undoAvailable: true,
                    }],
                    totalCount: 1,
                },
            },
        });

        expect(container.textContent).toContain("Saved, not currently used");
        expect(container.textContent).toContain("Saved, not in use");
        expect(container.textContent).toContain("Understanding used for this result");
        expect(container.querySelector(".pa-pagelet-tab-memory-candidates")).toBeNull();
        expect(container.querySelector(".pa-pagelet-tab-memory-candidates-empty")).toBeNull();
        expect(container.textContent).not.toContain("Can shape future answers");
        expect(container.textContent).not.toContain("In use");
        expect(container.textContent).not.toContain("Global change");
        expect(container.querySelector(".pa-pagelet-tab-memory-correct")).not.toBeNull();
        expect(container.querySelector(".pa-pagelet-tab-memory-pause")).toBeNull();
        expect(container.querySelector(".pa-pagelet-tab-memory-resume")).toBeNull();
        expect(container.querySelector(".pa-pagelet-tab-memory-forget")).toBeNull();
        expect(container.querySelectorAll(".pa-pagelet-tab-memory-settings")).toHaveLength(1);
        await container.querySelector(".pa-pagelet-tab-memory-settings--record")?.click();
        expect(onOpenMemorySettings).toHaveBeenCalledWith("mem-1");
    });

    it("keeps explicit legacy Memory records on the legacy Forget-only action path", () => {
        const container = new FakeElement("div");
        container.isConnected = true;
        const tab = new TabView("en", {
            onCorrect: jest.fn(async () => ({ ok: true, message: "Corrected" })),
            onPauseUse: jest.fn(async () => ({ ok: true, message: "Paused" })),
            onResumeUse: jest.fn(async () => ({ ok: true, message: "Resumed" })),
            onForget: jest.fn(async () => ({ ok: true, message: "Forgotten" })),
        });
        tab.mount(container as unknown as HTMLElement);
        tab.open("Memory", [], {
            layoutType: "review",
            extra: {
                memoryGovernance: {
                    governanceMode: "legacy_threshold",
                    records: [makeMemoryRecord()],
                    totalCount: 1,
                    confirmedMemoryCount: 30,
                },
            },
        });

        expect(container.querySelector(".pa-pagelet-tab-memory-correct")).toBeNull();
        expect(container.querySelector(".pa-pagelet-tab-memory-pause")).toBeNull();
        expect(container.querySelector(".pa-pagelet-tab-memory-resume")).toBeNull();
        expect(container.querySelector(".pa-pagelet-tab-memory-forget")).not.toBeNull();
    });

    it("preserves the contextual governed Memory boundary across detail reload", async () => {
        const onCorrect = jest.fn(async () => ({ ok: true, message: "Corrected" }));
        const onOpenMemorySettings = jest.fn();
        const record = {
            ...makeMemoryRecord(),
            effect: "future_answers" as const,
            useStatus: "active" as const,
            durableUseStatus: "active" as const,
            actionPolicy: {
                correct: true,
                pause: true,
                resume: false,
                forget: true,
            },
        };
        const resolveContextualMemory = jest.fn((_claimIds: readonly string[]) => ({
            governanceMode: "effect_based" as const,
            records: [record],
            recentChanges: [{
                id: "private-change",
                claimId: record.id,
                kind: "correct" as const,
                occurredAt: "2026-07-10T12:00:00.000Z",
                summary: "PRIVATE RECENT CHANGE MUST NOT PERSIST",
            }],
            totalCount: 1,
        }));
        const callbacks = { onCorrect, onOpenMemorySettings, resolveContextualMemory };
        const createView = () => new PageletDetailView(
            {} as never,
            () => "en",
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            callbacks,
        );
        const first = createView();
        await first.onOpen();
        first.setPayload({
            title: "Memory",
            content: [],
            locale: "en",
            layoutType: "review",
            sourcePath: "private/context.md",
            extra: {
                memoryGovernance: {
                    governanceMode: "effect_based",
                    contextual: true,
                    records: [record],
                    totalCount: 1,
                },
            },
        });
        const initialContent = first.contentEl as unknown as FakeElement;
        expect(initialContent.querySelector(".pa-pagelet-tab-memory-correct")).not.toBeNull();
        expect(initialContent.querySelector(".pa-pagelet-tab-memory-pause")).toBeNull();
        expect(initialContent.querySelector(".pa-pagelet-tab-memory-resume")).toBeNull();
        expect(initialContent.querySelector(".pa-pagelet-tab-memory-forget")).toBeNull();
        expect(initialContent.querySelector(".pa-pagelet-tab-memory-change")).toBeNull();
        const state = first.getState();
        expect(state).toMatchObject({
            version: 5,
            payload: {
                contextualMemory: {
                    marker: "exact-governed-claims-v1",
                    claimIds: ["mem-1"],
                },
            },
        });
        expect((state as { payload?: { title?: unknown } }).payload?.title).toBeUndefined();
        expect(JSON.stringify(state)).not.toContain(record.summary);
        expect(JSON.stringify(state)).not.toContain("notes/current.md");
        expect(JSON.stringify(state)).not.toContain("private/context.md");
        expect(JSON.stringify(state)).not.toContain("PRIVATE RECENT CHANGE MUST NOT PERSIST");
        clearPageletDetailSessionCache();

        const restored = createView();
        await restored.onOpen();
        await restored.setState(state, {} as never);

        const content = restored.contentEl as unknown as FakeElement;
        expect(content.textContent).toContain("Prefers concise weekly planning.");
        expect(content.querySelector(".pa-pagelet-tab-memory-correct")).not.toBeNull();
        expect(content.querySelector(".pa-pagelet-tab-memory-pause")).toBeNull();
        expect(content.querySelector(".pa-pagelet-tab-memory-resume")).toBeNull();
        expect(content.querySelector(".pa-pagelet-tab-memory-forget")).toBeNull();
        expect(content.querySelectorAll(".pa-pagelet-tab-memory-settings")).toHaveLength(1);
        expect(content.textContent).not.toContain("PRIVATE RECENT CHANGE MUST NOT PERSIST");
        expect(resolveContextualMemory).toHaveBeenCalledWith(["mem-1"]);
        await content.querySelector(".pa-pagelet-tab-memory-settings--record")?.click();
        expect(onOpenMemorySettings).toHaveBeenCalledWith("mem-1");
    });

    it.each([
        ["wrong marker", { marker: "wrong", claimIds: ["mem-1"] }, "present"],
        ["duplicate IDs", {
            marker: "exact-governed-claims-v1",
            claimIds: ["mem-1", "mem-1"],
        }, "present"],
        ["unknown ID", {
            marker: "exact-governed-claims-v1",
            claimIds: ["mem-missing"],
        }, "present"],
        ["removed claim", {
            marker: "exact-governed-claims-v1",
            claimIds: ["mem-1"],
        }, "removed"],
    ] as const)("fails restored contextual Memory closed for %s", async (_label, persisted, source) => {
        const record = {
            ...makeMemoryRecord(),
            effect: "future_answers" as const,
            useStatus: "active" as const,
            durableUseStatus: "active" as const,
            actionPolicy: {
                correct: true,
                pause: true,
                resume: false,
                forget: true,
            },
        };
        const resolveContextualMemory = jest.fn(() => ({
            governanceMode: "effect_based" as const,
            records: source === "removed" ? [] : [record],
            totalCount: source === "removed" ? 0 : 1,
        }));
        const view = new PageletDetailView(
            {} as never,
            () => "en",
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            { resolveContextualMemory, onOpenMemorySettings: jest.fn() },
        );
        await view.onOpen();
        await view.setState({
            version: 5,
            payload: {
                title: "Memory",
                locale: "en",
                sessionId: `restore-${_label}`,
                restoredFromState: true,
                layoutType: "review",
                contextualMemory: persisted,
            },
        }, {} as never);

        const content = view.contentEl as unknown as FakeElement;
        expect(content.querySelector(".pa-pagelet-tab-memory-card")).toBeNull();
        expect(content.querySelector(".pa-pagelet-tab-memory-settings--record")).toBeNull();
    });

    it.each([
        ["wrong marker", { marker: "invalid-marker", claimIds: ["mem-1"] }],
        ["duplicate IDs", {
            marker: "exact-governed-claims-v1",
            claimIds: ["mem-1", "mem-1"],
        }],
        ["unknown ID", {
            marker: "exact-governed-claims-v1",
            claimIds: ["mem-missing"],
        }],
        ["missing marker", undefined],
    ] as const)("does not let %s reuse a matching in-memory contextual payload", async (
        _label,
        persisted,
    ) => {
        const record = {
            ...makeMemoryRecord(),
            effect: "future_answers" as const,
            useStatus: "active" as const,
            durableUseStatus: "active" as const,
            actionPolicy: {
                correct: true,
                pause: true,
                resume: false,
                forget: true,
            },
        };
        const first = new PageletDetailView({} as never, () => "en");
        await first.onOpen();
        first.setPayload({
            title: "Memory",
            content: [],
            locale: "en",
            layoutType: "review",
            extra: {
                memoryGovernance: {
                    governanceMode: "effect_based",
                    contextual: true,
                    records: [record],
                    totalCount: 1,
                },
            },
        });
        const state = first.getState() as {
            payload: { contextualMemory?: { marker: string; claimIds: readonly string[] } };
        };
        if (persisted) state.payload.contextualMemory = persisted;
        else delete state.payload.contextualMemory;

        const restored = new PageletDetailView({} as never, () => "en", undefined, undefined,
            undefined, undefined, undefined, {
                resolveContextualMemory: () => ({
                    governanceMode: "effect_based",
                    records: [record],
                    totalCount: 1,
                }),
            });
        await restored.onOpen();
        await restored.setState(state, {} as never);

        const content = restored.contentEl as unknown as FakeElement;
        expect(content.querySelector(".pa-pagelet-tab-memory-card")).toBeNull();
        expect(content.textContent).toContain("Result no longer available");
    });

    it("fails a duplicate live contextual trace closed without persisting its title or path", async () => {
        const record = {
            ...makeMemoryRecord(),
            effect: "future_answers" as const,
            useStatus: "active" as const,
            durableUseStatus: "active" as const,
            actionPolicy: {
                correct: true,
                pause: false,
                resume: false,
                forget: false,
            },
        };
        const view = new PageletDetailView({} as never, () => "en");
        await view.onOpen();
        view.setPayload({
            title: "PRIVATE OLD RESULT",
            content: [{
                title: "PRIVATE OLD FINDING",
                description: "PRIVATE OLD DESCRIPTION",
                insightText: "PRIVATE OLD INSIGHT",
            }],
            locale: "en",
            layoutType: "review",
        });
        view.setPayload({
            title: "PRIVATE DUPLICATE TITLE",
            content: [],
            locale: "en",
            layoutType: "review",
            sourcePath: "private/duplicate.md",
            extra: {
                memoryGovernance: {
                    governanceMode: "effect_based",
                    contextual: true,
                    records: [record, { ...record }],
                    totalCount: 2,
                },
            },
        });

        const content = view.contentEl as unknown as FakeElement;
        const state = view.getState();
        const stateText = JSON.stringify(state);
        expect(content.textContent).toContain("Result no longer available");
        expect(content.textContent).not.toContain(record.summary);
        expect(stateText).not.toContain("PRIVATE DUPLICATE TITLE");
        expect(stateText).not.toContain("private/duplicate.md");
        expect(stateText).not.toContain(record.summary);

        const restored = new PageletDetailView({} as never, () => "en");
        await restored.onOpen();
        await restored.setState(state, {} as never);
        const restoredContent = restored.contentEl as unknown as FakeElement;
        expect(restoredContent.textContent).toContain("Result no longer available");
        expect(restoredContent.textContent).not.toContain("PRIVATE OLD FINDING");
        expect(restoredContent.textContent).not.toContain("PRIVATE OLD INSIGHT");
    });

    it("does not present contextual candidates as understanding used by the result", async () => {
        const candidate = makeReviewQueueItem({
            id: "candidate-only",
            type: "memory_candidate",
            status: "suggested",
            title: "Remember this preference",
            claim: "Prefers short weekly plans.",
            metadata: {
                memoryType: "preference",
                sensitivity: "low",
            },
        });
        const view = new PageletDetailView({} as never, () => "en");
        await view.onOpen();
        view.setPayload({
            title: "PRIVATE CANDIDATE TITLE",
            content: [],
            locale: "en",
            layoutType: "review",
            sourcePath: "private/candidate-source.md",
            extra: {
                memoryGovernance: {
                    governanceMode: "effect_based",
                    contextual: true,
                    records: [],
                    candidates: [candidate],
                    totalCount: 1,
                },
            },
        });

        const content = view.contentEl as unknown as FakeElement;
        const state = view.getState() as { payload?: { contextualMemory?: unknown } };
        const stateText = JSON.stringify(state);
        expect(content.textContent).not.toContain("Prefers short weekly plans.");
        expect(content.querySelector(".pa-pagelet-tab-memory-candidates")).toBeNull();
        expect(content.querySelector(".pa-pagelet-tab-memory-candidates-empty")).toBeNull();
        expect(content.textContent).not.toContain("Result no longer available");
        expect(state.payload?.contextualMemory).toBeUndefined();
        expect(stateText).not.toContain("PRIVATE CANDIDATE TITLE");
        expect(stateText).not.toContain("private/candidate-source.md");
    });

    it("deletes a non-context cache after an invalid persisted marker so it cannot revive", async () => {
        const first = new PageletDetailView({} as never, () => "en");
        await first.onOpen();
        first.setPayload({
            title: "PRIVATE OLD RESULT",
            content: [{
                title: "PRIVATE OLD FINDING",
                description: "PRIVATE OLD DESCRIPTION",
                insightText: "PRIVATE OLD INSIGHT",
            }],
            locale: "en",
            layoutType: "review",
        });
        const invalidState = first.getState() as {
            payload: { contextualMemory?: unknown };
        };
        invalidState.payload.contextualMemory = {
            marker: "wrong-marker",
            claimIds: ["mem-1"],
        };

        const firstRestore = new PageletDetailView({} as never, () => "en");
        await firstRestore.onOpen();
        await firstRestore.setState(invalidState, {} as never);
        const sanitizedState = firstRestore.getState();
        const firstContent = firstRestore.contentEl as unknown as FakeElement;
        expect(firstContent.textContent).toContain("Result no longer available");
        expect(firstContent.textContent).not.toContain("PRIVATE OLD FINDING");

        const secondRestore = new PageletDetailView({} as never, () => "en");
        await secondRestore.onOpen();
        await secondRestore.setState(sanitizedState, {} as never);
        const secondContent = secondRestore.contentEl as unknown as FakeElement;
        expect(secondContent.textContent).toContain("Result no longer available");
        expect(secondContent.textContent).not.toContain("PRIVATE OLD FINDING");
        expect(secondContent.textContent).not.toContain("PRIVATE OLD INSIGHT");
    });

    it.each(["removed", "throws"] as const)(
        "expires a matching cached contextual payload when the resolver %s",
        async (outcome) => {
            const record = {
                ...makeMemoryRecord(),
                effect: "future_answers" as const,
                useStatus: "active" as const,
                durableUseStatus: "active" as const,
                actionPolicy: {
                    correct: true,
                    pause: true,
                    resume: false,
                    forget: true,
                },
            };
            const first = new PageletDetailView({} as never, () => "en");
            await first.onOpen();
            first.setPayload({
                title: "PRIVATE CACHED TITLE",
                content: [],
                locale: "en",
                layoutType: "current",
                extra: {
                    memoryGovernance: {
                        governanceMode: "effect_based",
                        contextual: true,
                        records: [{ ...record, summary: "PRIVATE CACHED SUMMARY" }],
                        totalCount: 1,
                    },
                },
            });
            const state = first.getState();

            const restored = new PageletDetailView({} as never, () => "en", undefined,
                undefined, undefined, undefined, undefined,
                {
                    resolveContextualMemory: () => {
                        if (outcome === "throws") throw new Error("repository unavailable");
                        return {
                            governanceMode: "effect_based",
                            records: [],
                            totalCount: 0,
                        };
                    },
                });
            await restored.onOpen();
            await restored.setState(state, {} as never);

            const content = restored.contentEl as unknown as FakeElement;
            expect(content.textContent).toContain("Result no longer available");
            expect(content.textContent).not.toContain("PRIVATE CACHED SUMMARY");
            expect(content.querySelector(".pa-pagelet-tab-memory-card")).toBeNull();
        },
    );

    it("fails governed actions closed when a Pagelet action returns a plain record", async () => {
        const record = {
            ...makeMemoryRecord(),
            effect: "stored_not_in_use" as const,
            useStatus: "stored_not_in_use" as const,
            durableUseStatus: "active" as const,
            actionPolicy: {
                correct: true,
                pause: true,
                resume: false,
                forget: true,
            },
        };
        const onPauseUse = jest.fn(async (_record: ConfirmedMemoryRecord) => ({
            ok: true,
            message: "Paused from host",
            record: makeMemoryRecord({ lifecycle: "archived" }),
        }));
        const onResumeUse = jest.fn(async () => ({ ok: true, message: "Resumed from host" }));
        const view = new PageletDetailView(
            {} as never,
            () => "en",
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            { onPauseUse, onResumeUse },
        );
        await view.onOpen();
        view.setPayload({
            title: "Memory",
            content: [],
            locale: "en",
            layoutType: "review",
            extra: {
                memoryGovernance: {
                    records: [record],
                    totalCount: 1,
                },
            },
        });

        const content = view.contentEl as unknown as FakeElement;
        expect(content.querySelector(".pa-pagelet-tab-memory-pause")).not.toBeNull();
        expect(content.querySelector(".pa-pagelet-tab-memory-resume")).toBeNull();

        await content.querySelector(".pa-pagelet-tab-memory-pause")?.click();
        for (let index = 0; index < 4; index += 1) await Promise.resolve();

        expect(onPauseUse).toHaveBeenCalledWith(record);
        expect(content.querySelector(".pa-pagelet-tab-memory-resume")).toBeNull();
        expect(onResumeUse).not.toHaveBeenCalled();
        expect(content.textContent).toContain("Saved, not currently used");
    });

    it("passes Memory lifecycle and deep-link callbacks through PageletDetailView", async () => {
        const onPauseUse = jest.fn(async (_record: ConfirmedMemoryRecord) => ({
            ok: true,
            message: "Paused from host",
        }));
        const onOpenSource = jest.fn((_path: string) => undefined);
        const onOpenMemorySettings = jest.fn((_targetId?: string) => undefined);
        const view = new PageletDetailView(
            {} as never,
            () => "en",
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            { onPauseUse, onOpenSource, onOpenMemorySettings },
        );
        await view.onOpen();
        const record = {
            ...makeMemoryRecord(),
            useStatus: "active" as const,
            actionPolicy: {
                correct: false,
                pause: true,
                resume: false,
                forget: false,
            },
        };
        view.setPayload({
            title: "Memory",
            content: [],
            locale: "en",
            layoutType: "review",
            extra: {
                memoryGovernance: {
                    records: [record],
                    totalCount: 1,
                    recentChanges: [{
                        id: "view-change",
                        claimId: "mem-view-change",
                        kind: "pause",
                        occurredAt: "2026-07-10T12:30:00.000Z",
                        summary: "Use paused.",
                        undoAvailable: false,
                    }],
                },
            },
        });

        const content = view.contentEl as unknown as FakeElement;
        await content.querySelector(".pa-pagelet-tab-source-link")?.click();
        await content.querySelector(".pa-pagelet-tab-memory-settings--record")?.click();
        await content.querySelector(".pa-pagelet-tab-memory-settings--change")?.click();
        await content.querySelector(".pa-pagelet-tab-memory-pause")?.click();
        for (let index = 0; index < 4; index += 1) await Promise.resolve();

        expect(onOpenSource).toHaveBeenCalledWith("notes/current.md");
        expect(onOpenMemorySettings).toHaveBeenNthCalledWith(1, record.id);
        expect(onOpenMemorySettings).toHaveBeenNthCalledWith(2, "mem-view-change");
        expect(onPauseUse).toHaveBeenCalledWith(record);
        expect(content.textContent).toContain("Paused from host");

        await view.onClose();
        await view.onOpen();
        await content.querySelector(".pa-pagelet-tab-memory-settings--record")?.click();
        await content.querySelector(".pa-pagelet-tab-memory-settings--change")?.click();
        expect(onOpenMemorySettings).toHaveBeenNthCalledWith(3, record.id);
        expect(onOpenMemorySettings).toHaveBeenNthCalledWith(4, "mem-view-change");
        await view.onClose();
    });

    it("routes Memory settings to claim IDs from the latest render", async () => {
        const container = new FakeElement("div");
        container.isConnected = true;
        const onOpenMemorySettings = jest.fn((_targetId?: string) => undefined);
        const tab = new TabView("en", { onOpenMemorySettings });
        tab.mount(container as unknown as HTMLElement);

        const renderMemory = (recordId: string, recentClaimId: string): void => {
            tab.open("Memory", [], {
                layoutType: "review",
                extra: {
                    memoryGovernance: {
                        records: [makeMemoryRecord({ id: recordId })],
                        totalCount: 1,
                        recentChanges: [{
                            id: `change-${recentClaimId}`,
                            claimId: recentClaimId,
                            kind: "correct",
                            occurredAt: "2026-07-10T12:30:00.000Z",
                            summary: "Memory updated.",
                            undoAvailable: false,
                        }],
                    },
                },
            });
        };

        renderMemory("mem-first", "mem-change-first");
        await container.querySelector(".pa-pagelet-tab-memory-settings--record")?.click();
        await container.querySelector(".pa-pagelet-tab-memory-settings--change")?.click();
        renderMemory("mem-second", "mem-change-second");
        await container.querySelector(".pa-pagelet-tab-memory-settings--record")?.click();
        await container.querySelector(".pa-pagelet-tab-memory-settings--change")?.click();

        expect(onOpenMemorySettings.mock.calls).toEqual([
            ["mem-first"],
            ["mem-change-first"],
            ["mem-second"],
            ["mem-change-second"],
        ]);
    });

    it("hides unsupported Memory actions and redacts Forget history even if the input carries content", () => {
        const container = new FakeElement("div");
        container.isConnected = true;
        const tab = new TabView("en");
        tab.mount(container as unknown as HTMLElement);
        tab.open("Memory", [], {
            layoutType: "review",
            extra: {
                memoryGovernance: {
                    records: [makeMemoryRecord()],
                    totalCount: 1,
                    recentChanges: [{
                        id: "forgotten-change",
                        claimId: "mem-forgotten",
                        kind: "forget",
                        occurredAt: "2026-07-10T12:30:00.000Z",
                        summary: "SECRET FORGOTTEN CONTENT",
                        sourcePath: "private/secret.md",
                        scopeLabel: "Secret folder",
                        effect: "future_answers",
                        status: "forgotten",
                        undoAvailable: true,
                    }],
                },
            },
        });

        expect(container.querySelector(".pa-pagelet-tab-memory-actions")).toBeNull();
        expect(container.querySelector(".pa-pagelet-tab-memory-settings")).toBeNull();
        expect(container.querySelector(".pa-pagelet-tab-memory-undo")).toBeNull();
        expect(container.textContent).toContain("Memory forgotten");
        expect(container.textContent).toContain("The forgotten content and its source are no longer available.");
        expect(container.textContent).not.toContain("SECRET FORGOTTEN CONTENT");
        expect(container.textContent).not.toContain("private/secret.md");
        expect(container.textContent).not.toContain("Secret folder");
    });

    it("keeps action failures local and renders an explicit quiet Recent changes empty state", async () => {
        const container = new FakeElement("div");
        container.isConnected = true;
        const onPauseUse = jest.fn(async () => ({ ok: false, message: "Could not pause now" }));
        const tab = new TabView("en", { onPauseUse });
        tab.mount(container as unknown as HTMLElement);
        tab.open("Memory", [], {
            layoutType: "review",
            extra: {
                memoryGovernance: {
                    records: [{
                        ...makeMemoryRecord(),
                        useStatus: "active",
                        actionPolicy: {
                            correct: false,
                            pause: true,
                            resume: false,
                            forget: false,
                        },
                    }],
                    totalCount: 1,
                    recentChanges: [],
                },
            },
        });

        expect(container.textContent).toContain("No Memory changes in the last seven days.");
        await container.querySelector(".pa-pagelet-tab-memory-pause")?.click();
        for (let index = 0; index < 4; index += 1) await Promise.resolve();
        const feedback = container.querySelector(".pa-pagelet-tab-memory-action-feedback");
        expect(feedback?.textContent).toBe("Could not pause now");
        expect(feedback?.getAttribute("data-status")).toBe("failed");
        expect(feedback?.getAttribute("role")).toBe("status");
        expect(feedback?.getAttribute("aria-live")).toBe("polite");
        expect((globalRecord.document as FakeDocument).activeElement)
            .toBe(container.querySelector(".pa-pagelet-tab-memory-pause"));
        expect(container.textContent).toContain("In use");
    });


    it("keeps effect-based Pagelet limited to per-item candidate review", () => {
        const container = new FakeElement("div");
        container.isConnected = true;
        const candidates = [1, 2, 3].map((index) => makeReviewQueueItem({
            id: `rq-effect-${index}`,
            type: "memory_candidate",
            title: `Review preference ${index}`,
            claim: `Effect candidate ${index}.`,
            admissionReason: "memory_confirmation_required",
            metadata: {
                memoryType: "preference",
                sensitivity: "low",
                memorySource: index === 1 ? "notes" : index === 2 ? "interactions" : "unknown",
                memoryScope: "current_vault",
                memoryEffect: index === 1 ? "future_answers" : "stored_not_in_use",
            },
        }));
        const tab = new TabView("en", {
            onConfirmMemoryCandidate: jest.fn(async () => ({ ok: true, message: "Confirmed" })),
            onDismissMemoryCandidate: jest.fn(async () => ({ ok: true, message: "Dismissed" })),
            onCorrect: jest.fn(async () => ({ ok: true, message: "Corrected" })),
            onPauseUse: jest.fn(async () => ({ ok: true, message: "Paused" })),
            onForget: jest.fn(async () => ({ ok: true, message: "Forgotten" })),
            onUndoRecentChange: jest.fn(async () => ({ ok: true, message: "Undone" })),
            onOpenMemorySettings: jest.fn(),
        });

        tab.mount(container as unknown as HTMLElement);
        tab.open("Memory", [], {
            layoutType: "review",
            extra: {
                memoryGovernance: {
                    governanceMode: "effect_based",
                    records: [makeMemoryRecord({ summary: "DURABLE RECORD MUST STAY IN SETTINGS" })],
                    candidates,
                    totalCount: 34,
                    confirmedMemoryCount: 30,
                    recentChanges: [{
                        id: "event-private",
                        claimId: "mem-1",
                        kind: "correct",
                        occurredAt: "2026-07-10T12:00:00.000Z",
                        summary: "RECENT CHANGE MUST STAY IN SETTINGS",
                        sourcePath: "private/recent.md",
                        undoAvailable: true,
                    }],
                },
            },
        });

        expect(container.textContent).toContain("Effect candidate 1.");
        expect(container.querySelectorAll(".pa-pagelet-tab-memory-confirm")).toHaveLength(3);
        expect(container.querySelectorAll(".pa-pagelet-tab-memory-dismiss")).toHaveLength(3);
        expect(container.querySelector(".pa-pagelet-tab-memory-confirm-all")).toBeNull();
        expect(container.querySelector(".pa-pagelet-tab-memory-digest")).toBeNull();
        expect(container.querySelector(".pa-pagelet-tab-memory-records")).toBeNull();
        expect(container.querySelector(".pa-pagelet-tab-memory-recent-changes")).toBeNull();
        expect(container.querySelector(".pa-pagelet-tab-memory-settings")).not.toBeNull();
        expect(container.querySelector(".pa-pagelet-tab-memory-settings--record")).toBeNull();
        expect(container.querySelector(".pa-pagelet-tab-memory-settings--change")).toBeNull();
        expect(container.querySelectorAll(".pa-pagelet-tab-tag-chip").map((chip) => chip.textContent))
            .not.toContain("Preference");
        expect(container.textContent).toContain("Your notes");
        expect(container.textContent).toContain("Your interactions with PA");
        expect(container.textContent).toContain("Source not available");
        expect(container.textContent).toContain("Current vault");
        expect(container.textContent).toContain("Can shape future answers");
        expect(container.textContent).toContain("Saved, not currently used");
        expect(container.textContent).not.toContain("current_vault");
        expect(container.textContent).not.toContain("future_answers");
        expect(container.textContent).not.toContain("stored_not_in_use");
        expect(container.textContent).not.toContain("Auto-accepted");
        expect(container.textContent).not.toContain("DURABLE RECORD MUST STAY IN SETTINGS");
        expect(container.textContent).not.toContain("RECENT CHANGE MUST STAY IN SETTINGS");
        expect(container.textContent).not.toContain("30");
    });

    it("renders pending Memory candidates and handles candidate actions", async () => {
        const container = new FakeElement("div");
        container.isConnected = true;
        const candidate = makeReviewQueueItem({
            id: "rq-memory",
            type: "memory_candidate",
            title: "Remember preference",
            claim: "Prefers concise planning notes.",
            admissionReason: "memory_confirmation_required",
            metadata: {
                memoryType: "preference",
                sensitivity: "low",
                memorySource: "interactions",
                memoryScope: "current_vault",
                memoryEffect: "future_answers",
            },
        });
        const confirmCandidate = jest.fn(async (_item: ReviewQueueItem) => ({
            ok: true,
            message: "Confirmed",
        }));
        const dismissCandidate = jest.fn(async (_item: ReviewQueueItem) => ({
            ok: true,
            message: "Dismissed",
        }));
        const tab = new TabView("en", {
            onConfirmMemoryCandidate: confirmCandidate,
            onDismissMemoryCandidate: dismissCandidate,
        });

        tab.mount(container as unknown as HTMLElement);
        tab.open("Pagelet — Detail View", [], {
            layoutType: "review",
            extra: {
                memoryGovernance: {
                    records: [],
                    candidates: [candidate],
                    totalCount: 1,
                },
            },
        });

        expect(container.querySelector(".pa-pagelet-tab-memory-candidates")).not.toBeNull();
        expect(container.textContent).toContain("Suggestions to remember");
        expect(container.textContent).toContain("Prefers concise planning notes.");
        expect(container.textContent).not.toContain("No memory candidates pending");
        expect(container.textContent).not.toContain("Your interactions with PA");
        expect(container.textContent).not.toContain("Can shape future answers");

        const confirmButton = container.querySelector(".pa-pagelet-tab-memory-confirm");
        expect(confirmButton?.getAttribute("data-pa-memory-focus-key")).toBe("candidate:rq-memory:confirm");
        await confirmButton?.click();
        for (let index = 0; index < 4; index += 1) await Promise.resolve();

        expect(confirmCandidate).toHaveBeenCalledWith(candidate);
        expect(container.textContent).toContain("Confirmed");
        expect(dismissCandidate).not.toHaveBeenCalled();
        const candidateCard = container.querySelector(".pa-pagelet-tab-memory-candidate-card");
        expect(candidateCard?.getAttribute("data-pa-memory-focus-key")).toBe("candidate:rq-memory:card");
        expect((globalRecord.document as FakeDocument).activeElement).toBe(candidateCard);
        const candidateFeedback = candidateCard?.querySelector(".pa-pagelet-tab-memory-action-feedback");
        expect(candidateFeedback?.getAttribute("data-status")).toBe("confirmed");
        expect(candidateFeedback?.getAttribute("role")).toBe("status");
        expect(candidateFeedback?.getAttribute("aria-live")).toBe("polite");
    });

    it("allows low-burden batch confirmation for visible Memory candidates", async () => {
        const container = new FakeElement("div");
        container.isConnected = true;
        const app = {} as never;
        const confirmPrompt = jest.spyOn(confirmation, "confirmUserAction").mockResolvedValue(true);
        const firstCandidate = makeReviewQueueItem({
            id: "rq-memory-first",
            type: "memory_candidate",
            title: "Remember first preference",
            claim: "Prefers concise planning notes.",
            admissionReason: "memory_confirmation_required",
            metadata: { memoryType: "preference", sensitivity: "low" },
        });
        const secondCandidate = makeReviewQueueItem({
            id: "rq-memory-second",
            type: "memory_candidate",
            title: "Remember second preference",
            claim: "Prefers source-backed decisions.",
            admissionReason: "memory_confirmation_required",
            metadata: { memoryType: "preference", sensitivity: "low" },
        });
        const confirmCandidate = jest.fn(async (_item: ReviewQueueItem) => ({
            ok: true,
            message: "Confirmed",
        }));
        const tab = new TabView("en", {
            app,
            onConfirmMemoryCandidate: confirmCandidate,
        });

        tab.mount(container as unknown as HTMLElement);
        tab.open("Pagelet — Detail View", [], {
            layoutType: "review",
            extra: {
                memoryGovernance: {
                    records: [],
                    candidates: [firstCandidate, secondCandidate],
                    totalCount: 2,
                },
            },
        });

        const confirmAllButton = container.querySelector(".pa-pagelet-tab-memory-confirm-all");
        expect(confirmAllButton?.textContent).toBe("Confirm visible (2)");
        const confirmButtons = container.querySelectorAll(".pa-pagelet-tab-memory-confirm");
        expect(confirmButtons).toHaveLength(2);

        await confirmAllButton?.click();
        for (let index = 0; index < 8; index += 1) {
            await Promise.resolve();
        }

        try {
            expect(confirmPrompt).toHaveBeenCalledWith(app, {
                title: "Confirm Memory Suggestions",
                message: expect.stringContaining("2 visible Memory suggestions"),
            });
            expect(confirmCandidate).toHaveBeenCalledTimes(2);
            expect(confirmCandidate).toHaveBeenNthCalledWith(1, firstCandidate);
            expect(confirmCandidate).toHaveBeenNthCalledWith(2, secondCandidate);
        } finally {
            confirmPrompt.mockRestore();
        }
    });

    it.each(["current", "destroyed", "replaced"] as const)(
        "admits a delayed batch Memory confirmation only while its Detail is current: %s",
        async (state) => {
            let decide!: (accepted: boolean) => void;
            const decision = new Promise<boolean>(resolve => { decide = resolve; });
            const confirmPrompt = jest.spyOn(confirmation, "confirmUserAction").mockReturnValue(decision);
            const confirmCandidate = jest.fn(async (_item: ReviewQueueItem) => ({ ok: true, message: "Confirmed" }));
            const container = new FakeElement("div");
            container.isConnected = true;
            const tab = new TabView("en", { app: {} as never, onConfirmMemoryCandidate: confirmCandidate });
            const candidates = ["first", "second"].map(id => makeReviewQueueItem({
                id, type: "memory_candidate", metadata: { memoryType: "preference", sensitivity: "low" },
            }));
            try {
                tab.mount(container as unknown as HTMLElement);
                tab.open("Memory", [], { layoutType: "review", extra: {
                    memoryGovernance: { records: [], candidates, totalCount: candidates.length },
                } });
                await container.querySelector(".pa-pagelet-tab-memory-confirm-all")?.click();
                expect(confirmPrompt).toHaveBeenCalledTimes(1);
                expect(confirmCandidate).not.toHaveBeenCalled();
                if (state === "destroyed") tab.destroy();
                if (state === "replaced") tab.open("New result", [], { layoutType: "current" });
                decide(true);
                for (let index = 0; index < 8; index += 1) await Promise.resolve();
                expect(confirmCandidate.mock.calls).toEqual(state === "current" ? candidates.map(item => [item]) : []);
            } finally {
                tab.destroy();
                confirmPrompt.mockRestore();
            }
        },
    );

    it("suppresses the Level 1 Memory digest for the current tab session when Later is clicked", async () => {
        const container = new FakeElement("div");
        container.isConnected = true;
        const candidates = [1, 2, 3].map((index) => makeReviewQueueItem({
            id: `rq-memory-${index}`,
            type: "memory_candidate",
            title: `Remember preference ${index}`,
            claim: `Preference ${index}.`,
            admissionReason: "memory_confirmation_required",
            metadata: { memoryType: "preference", sensitivity: "low" },
        }));
        const tab = new TabView("en");

        tab.mount(container as unknown as HTMLElement);
        tab.open("Pagelet — Detail View", [], {
            layoutType: "review",
            extra: {
                memoryGovernance: {
                    records: [],
                    candidates,
                    totalCount: candidates.length,
                    confirmedMemoryCount: 10,
                },
            },
        });

        expect(container.textContent).toContain("PA learned 3 things from your recent notes.");

        await container.querySelector(".pa-pagelet-tab-memory-dismiss")?.click();

        expect(container.textContent).not.toContain("PA learned 3 things from your recent notes.");
        expect(container.textContent).toContain("Suggestions to remember");
        expect(container.textContent).toContain("Preference 1.");
    });

    it("keeps Level 2 task-constraint Memory candidates manual in the UI", () => {
        const container = new FakeElement("div");
        container.isConnected = true;
        const candidate = makeReviewQueueItem({
            id: "rq-task-constraint",
            type: "memory_candidate",
            title: "Remember task constraint",
            claim: "Prefer source-backed answers.",
            admissionReason: "memory_confirmation_required",
            metadata: { memoryType: "task_constraint", sensitivity: "low" },
        });
        const confirmCandidate = jest.fn(async (_item: ReviewQueueItem) => ({
            ok: true,
            message: "Confirmed",
        }));
        const tab = new TabView("en", {
            onConfirmMemoryCandidate: confirmCandidate,
        });

        tab.mount(container as unknown as HTMLElement);
        tab.open("Pagelet — Detail View", [], {
            layoutType: "review",
            extra: {
                memoryGovernance: {
                    records: [],
                    candidates: [candidate],
                    totalCount: 1,
                    confirmedMemoryCount: 30,
                },
            },
        });

        expect(container.textContent).not.toContain("Auto-accepted");
        expect(container.querySelector(".pa-pagelet-tab-memory-confirm")?.textContent).toBe("Confirm");
    });

    it("keeps Level 2 auto-confirm failures manual while they remain suggested", () => {
        const container = new FakeElement("div");
        container.isConnected = true;
        const candidate = makeReviewQueueItem({
            id: "rq-auto-failed",
            type: "memory_candidate",
            title: "Remember preference",
            claim: "Prefers concise planning notes.",
            status: "suggested",
            admissionReason: "memory_confirmation_required",
            metadata: { memoryType: "preference", sensitivity: "low" },
        });
        const confirmCandidate = jest.fn(async (_item: ReviewQueueItem) => ({
            ok: true,
            message: "Confirmed",
        }));
        const tab = new TabView("en", {
            onConfirmMemoryCandidate: confirmCandidate,
        });

        tab.mount(container as unknown as HTMLElement);
        tab.open("Pagelet — Detail View", [], {
            layoutType: "review",
            extra: {
                memoryGovernance: {
                    records: [],
                    candidates: [candidate],
                    totalCount: 1,
                    confirmedMemoryCount: 30,
                },
            },
        });

        expect(container.textContent).toContain("Suggestions to remember");
        expect(container.textContent).toContain("Suggested");
        expect(container.textContent).not.toContain("Auto-accepted");
        expect(container.textContent).not.toContain("1 eligible Memory suggestion was accepted automatically");
        expect(container.querySelector(".pa-pagelet-tab-memory-confirm")?.textContent).toBe("Confirm");
    });

    it("reveals Saved Insights in place and retains its connected root across same-surface updates", async () => {
        const container = new FakeElement("div");
        container.isConnected = true;
        const tab = new TabView("en");

        tab.mount(container as unknown as HTMLElement);
        const options: Parameters<TabView['open']>[2] = {
            layoutType: "review",
            extra: {
                savedInsights: { items: [makeSavedInsight()], totalCount: 1 },
                memoryGovernance: {
                    records: [makeMemoryRecord()],
                    totalCount: 1,
                },
                maintenanceReview: {
                    generatedAt: "2026-06-28T12:00:00.000Z",
                    previewOnly: true,
                    weeklyScanEnabled: false,
                    totalCount: 1,
                    categories: [{ category: "inbox_cleanup", label: "inbox_cleanup", count: 1 }],
                    proposals: [makeMaintenanceProposal()],
                },
                graphDiscovery: {
                    generatedAt: "2026-06-29T12:00:00.000Z",
                    totalCount: 1,
                    skippedSourceCount: 0,
                    items: [{
                        id: "graph-1",
                        type: "related_note",
                        title: "Related note",
                        claim: "Related note may connect.",
                        scope: { kind: "current_note", paths: ["notes/current.md"] },
                        sourceRefs: [{ path: "notes/current.md", evidenceStrength: "medium" }],
                        whyShown: ["Shares links"],
                        edgeState: "suggested",
                        outcomeStatus: "reviewable",
                        metadata: {},
                        generatedAt: "2026-06-29T12:00:00.000Z",
                    }],
                },
            },
        };
        tab.open("Pagelet — Detail View", [], options);

        const showMoreButton = container.querySelector(".pa-pagelet-tab-show-more");
        const hiddenSections = container.querySelectorAll(".pa-pagelet-tab-section--hidden");
        const controlledIds = showMoreButton?.getAttribute("aria-controls")?.split(" ") ?? [];

        expect(showMoreButton).not.toBeNull();
        expect(hiddenSections.length).toBeGreaterThan(0);
        expect(controlledIds).toEqual(hiddenSections.map((section) => (
            (section as unknown as { id?: string }).id
        )));
        expect(controlledIds.every((id) => Boolean(id))).toBe(true);
        const savedSection = container.querySelector('.pa-pagelet-tab-saved-insights')!;
        expect(savedSection.classList.contains('pa-pagelet-tab-section--hidden')).toBe(true);
        expect(mockSavedLists).toHaveLength(0);
        await showMoreButton?.click();
        expect(mockSavedLists).toHaveLength(1);
        const list = mockSavedLists[0];
        const disconnections: boolean[] = [];
        let connected = savedSection.isConnected;
        Object.defineProperty(savedSection, 'isConnected', {
            get: () => connected,
            set: (value: boolean) => { connected = value; if (!value) disconnections.push(value); },
        });
        const updated = makeSavedInsight({ id: 'updated', text: 'Latest complete saved text.' });
        tab.open('Pagelet — Detail View', [], { ...options,
            extra: { ...options.extra, savedInsights: { items: [updated], totalCount: 1 } } });
        expect(container.querySelector('.pa-pagelet-tab-saved-insights')).toBe(savedSection);
        expect(disconnections).toEqual([]);
        expect(mockSavedLists).toHaveLength(1);
        expect(list.props.items).toEqual([updated]);
        expect(savedSection.classList.contains('pa-pagelet-tab-section--hidden')).toBe(false);
        const sections = container.querySelectorAll('.pa-pagelet-tab-section');
        expect(sections.at(-1)).toBe(savedSection);
        tab.setDisplayed(false);
        expect(list.props.store.getState().viewVisible).toBe(false);
        tab.setDisplayed(true);
        tab.rebindDocument();
        expect(list.rebindDocument).toHaveBeenCalledTimes(1);
        expect(list.unmount).not.toHaveBeenCalled();
        tab.open('Pagelet — Detail View', [], { layoutType: 'review' });
        expect(list.unmount).toHaveBeenCalledTimes(1);
        tab.destroy();
    });

    it('captures the Saved row committed after scroll before restoring its relative position on reveal', async () => {
        const container = new FakeElement('div');
        container.isConnected = true;
        const tab = new TabView('en');
        const insight = makeSavedInsight({ id: 'after-scroll' });
        tab.mount(container as unknown as HTMLElement);
        tab.open('Saved Insights', [], { layoutType: 'review',
            extra: { savedInsights: { items: [insight], totalCount: 1 } } });
        const list = mockSavedLists[0];
        const port = container.querySelector('.pa-pagelet-tab-body')!;
        const portRect = port.getBoundingClientRect();
        let hidden = false;
        port.getBoundingClientRect = () => hidden
            ? { ...portRect, width: 0, height: 0, bottom: 0 } as DOMRect : portRect;

        // The real scroll handler runs before React commits its new virtual range.
        port.scrollTop = 600;
        await port.dispatch('scroll');
        const row = (globalRecord.document as FakeDocument).createElement('div');
        row.setAttribute('data-pa-reading-id', `saved-insight:${insight.id}`);
        let rowLayoutTop = 580;
        row.getBoundingClientRect = () => ({ ...portRect,
            top: rowLayoutTop - port.scrollTop, bottom: rowLayoutTop - port.scrollTop + 120,
            height: hidden ? 0 : 120, width: hidden ? 0 : 360,
        } as DOMRect);
        container.querySelector('.pa-pagelet-tab-saved-insights')!.children[2].appendChild(row);
        list.props.onLayout();

        // Obsidian reports visibility after layout is already zero, so hiding
        // cannot repair a snapshot that was never sampled after the row commit.
        hidden = true;
        tab.setDisplayed(false);
        rowLayoutTop += 300;
        hidden = false;
        tab.setDisplayed(true);
        expect(port.scrollTop).toBe(900);
        expect(row.getBoundingClientRect().top).toBe(-20);
        tab.destroy();
    });

    it("renders preview-only Maintenance Review results in the native detail tab", () => {
        const container = new FakeElement("div");
        container.isConnected = true;
        const tab = new TabView("en");

        tab.mount(container as unknown as HTMLElement);
        tab.open("Maintenance Review", [], {
            layoutType: "review",
            extra: {
                maintenanceReview: {
                    generatedAt: "2026-06-28T12:00:00.000Z",
                    previewOnly: true,
                    weeklyScanEnabled: false,
                    totalCount: 1,
                    categories: [
                        { category: "inbox_cleanup", label: "inbox_cleanup", count: 1 },
                        { category: "better_titles", label: "better_titles", count: 0 },
                        { category: "weak_links", label: "weak_links", count: 0 },
                    ],
                    proposals: [{
                        id: "maint-1",
                        category: "inbox_cleanup",
                        actionType: "move",
                        title: "Review inbox note destination",
                        claim: "Inbox/Untitled.md appears to be in an inbox.",
                        confidence: "medium",
                        scope: { kind: "current_note", paths: ["Inbox/Untitled.md"] },
                        sourceRefs: [{ path: "Inbox/Untitled.md", evidenceStrength: "medium" }],
                        preview: {
                            summary: "Preview move.",
                            sourcePath: "Inbox/Untitled.md",
                            affectedPaths: ["Inbox/Untitled.md", "Notes/Untitled.md"],
                            oldPath: "Inbox/Untitled.md",
                            newPath: "Notes/Untitled.md",
                        },
                        undoMetadata: {
                            strategy: "move_back",
                            affectedPaths: ["Inbox/Untitled.md", "Notes/Untitled.md"],
                            oldPath: "Inbox/Untitled.md",
                            newPath: "Notes/Untitled.md",
                            reversible: true,
                        },
                        actionPlan: {
                            actionType: "move",
                            previewOnly: true,
                            applyBoundary: "blocked_until_user_approval",
                        },
                        whyShown: ["Inbox note"],
                        dataBoundarySnapshotId: "boundary",
                        generatedAt: "2026-06-28T12:00:00.000Z",
                    }],
                },
            },
        });

        expect(container.querySelector(".pa-pagelet-tab-maintenance-review")).not.toBeNull();
        expect(container.textContent).toContain("Maintenance Review");
        expect(container.textContent).toContain("Preview only");
        expect(container.textContent).not.toContain("Weekly scan: configure in Settings");
        expect(container.textContent).toContain("Review inbox note destination");
        expect(container.textContent).toContain("Inbox/Untitled.md");
        expect(container.textContent).toContain("Notes/Untitled.md");
        expect(container.textContent).not.toContain("No findings yet");
    });

    it("applies and undoes one Maintenance Review move from the native detail tab", async () => {
        const container = new FakeElement("div");
        container.isConnected = true;
        const proposal = makeMaintenanceProposal();
        const appliedAction = {
            id: "act-1",
            proposalId: proposal.id,
            reviewQueueItemId: "rq-1",
            actionType: "move" as const,
            status: "applied" as const,
            oldPath: "Inbox/Untitled.md",
            newPath: "Notes/Untitled.md",
            appliedAt: "2026-06-28T12:00:00.000Z",
            sourceRefs: proposal.sourceRefs,
            dataBoundarySnapshotId: "boundary",
            undoStrategy: "move_back" as const,
        };
        const applyMove = jest.fn(async (_proposal: MaintenanceProposal): Promise<MaintenanceMoveApplyResult> => ({
            ok: true,
            action: appliedAction,
            message: "Moved Inbox/Untitled.md to Notes/Untitled.md.",
        }));
        const undoMove = jest.fn(async (_actionId: string): Promise<MaintenanceMoveUndoResult> => ({
            ok: true,
            action: {
                ...appliedAction,
                status: "undone",
                undoneAt: "2026-06-28T12:05:00.000Z",
            },
            message: "Moved Notes/Untitled.md back to Inbox/Untitled.md.",
        }));
        const tab = new TabView("en", {
            onApplyMaintenanceProposal: applyMove,
            onUndoMaintenanceAction: undoMove,
        });

        tab.mount(container as unknown as HTMLElement);
        tab.open("Maintenance Review", [], {
            layoutType: "review",
            extra: {
                maintenanceReview: {
                    generatedAt: "2026-06-28T12:00:00.000Z",
                    previewOnly: true,
                    weeklyScanEnabled: false,
                    totalCount: 1,
                    categories: [{ category: "inbox_cleanup", label: "inbox_cleanup", count: 1 }],
                    proposals: [proposal],
                },
            },
        });

        const applyButton = container.querySelector(".pa-pagelet-tab-maintenance-apply");
        expect(applyButton?.textContent).toBe("Move note");

        await applyButton?.click();
        await Promise.resolve();
        await Promise.resolve();

        expect(applyMove).toHaveBeenCalledWith(proposal);
        expect(container.textContent).toContain("Moved");
        const undoButton = container.querySelector(".pa-pagelet-tab-maintenance-undo");
        expect(undoButton?.textContent).toBe("Undo move");

        await undoButton?.click();
        await Promise.resolve();
        await Promise.resolve();

        expect(undoMove).toHaveBeenCalledWith("act-1");
        expect(container.textContent).toContain("Move undone");
        expect(container.querySelector(".pa-pagelet-tab-maintenance-apply")).toBeNull();
    });

    it("keeps maintenance action state when another tab section forces a full rerender", async () => {
        const container = new FakeElement("div");
        container.isConnected = true;
        const proposal = makeMaintenanceProposal();
        const appliedAction = {
            id: "act-rerender",
            proposalId: proposal.id,
            reviewQueueItemId: "rq-1",
            actionType: "move" as const,
            status: "applied" as const,
            oldPath: "Inbox/Untitled.md",
            newPath: "Notes/Untitled.md",
            appliedAt: "2026-06-28T12:00:00.000Z",
            sourceRefs: proposal.sourceRefs,
            dataBoundarySnapshotId: "boundary",
            undoStrategy: "move_back" as const,
        };
        let resolveApply: (value: MaintenanceMoveApplyResult) => void = () => undefined;
        const applyPromise = new Promise<MaintenanceMoveApplyResult>((resolve) => {
            resolveApply = resolve;
        });
        const applyMove = jest.fn((_proposal: MaintenanceProposal) => applyPromise);
        const undoMove = jest.fn(async (): Promise<MaintenanceMoveUndoResult> => ({
            ok: false,
            reason: "not_reversible",
            message: "not undone",
        }));
        const tab = new TabView("en", {
            onApplyMaintenanceProposal: applyMove,
            onUndoMaintenanceAction: undoMove,
        });

        tab.mount(container as unknown as HTMLElement);
        tab.open("Maintenance Review", [], {
            layoutType: "review",
            extra: {
                maintenanceReview: {
                    generatedAt: "2026-06-28T12:00:00.000Z",
                    previewOnly: true,
                    weeklyScanEnabled: false,
                    totalCount: 1,
                    categories: [{ category: "inbox_cleanup", label: "inbox_cleanup", count: 1 }],
                    proposals: [proposal],
                },
                patternDetection: {
                    generatedAt: "2026-07-02T12:00:00.000Z",
                    totalCount: 1,
                    patterns: [{
                        id: "pattern-project",
                        patternType: "recurring_tag",
                        title: "Recurring tag: #project",
                        summary: "3 recent notes share #project.",
                        sourceRefs: [{ path: "Projects/A.md", evidenceStrength: "medium" }],
                        whyShown: ["At least 3 recent notes share #project."],
                    }],
                },
            },
        });

        await container.querySelector(".pa-pagelet-tab-maintenance-apply")?.click();
        expect(container.textContent).toContain("Moving...");

        await container.querySelector(".pa-pagelet-tab-pattern-dismiss")?.click();
        expect(container.textContent).toContain("Moving...");

        resolveApply({
            ok: true,
            action: appliedAction,
            message: "Moved Inbox/Untitled.md to Notes/Untitled.md.",
        });
        await Promise.resolve();
        await Promise.resolve();

        expect(applyMove).toHaveBeenCalledWith(proposal);
        expect(container.textContent).toContain("Moved");
        expect(container.querySelector(".pa-pagelet-tab-maintenance-undo")).not.toBeNull();
    });

    it("saves recap markdown from the native detail tab", async () => {
        const markdown = "# Scope Recap\n\nA concise source-backed recap.";
        const summarySaveNote = {
            fileName: "scope-recap.md",
            markdown,
            targetFolder: ".pagelet",
            targetPath: ".pagelet/scope-recap.md",
            sources: ["notes/current.md"],
            tokenCost: { input: 1, output: 2 },
        };
        const saveSummary = jest.fn(async (_note: typeof summarySaveNote) => ({
            success: true,
            filePath: ".pagelet/scope-recap.md",
        }));
        const view = new PageletDetailView({} as never, () => "en", saveSummary);

        await view.onOpen();
        view.setPayload({
            title: "Pagelet — Detail View",
            locale: "en",
            layoutType: "summary",
            content: [],
            extra: { markdown, savedInsights: { items: [makeSavedInsight()], totalCount: 1 },
                memoryGovernance: { records: [makeMemoryRecord({ summary: 'Prior Memory fact.' })], totalCount: 1 } },
            sourcePath: summarySaveNote.targetPath,
            summarySaveNote,
        });

        const contentEl = view.contentEl as unknown as FakeElement;
        const saveButton = contentEl.querySelector(".pa-pagelet-tab-summary-save");
        expect(saveButton).not.toBeNull();
        expect(saveButton?.textContent).toBe("Save discovery");
        await Promise.resolve();
        const nativeBody = contentEl.querySelector('.pa-pagelet-detail-summary-preview');
        const savedSection = contentEl.querySelector('.pa-pagelet-tab-saved-insights');
        (globalRecord.document as FakeDocument).dispatch('pointerdown', { target: nativeBody });
        view.setPayload({ title: 'Pagelet — Detail View', locale: 'en', layoutType: 'summary', content: [],
            summarySaveNote, sourcePath: summarySaveNote.targetPath,
            extra: { markdown: markdown + '\nUpdated summary.',
                savedInsights: { items: [makeSavedInsight()], totalCount: 1 },
                memoryGovernance: { records: [makeMemoryRecord({ summary: 'Current Memory fact.' })], totalCount: 1 } },
        });
        expect(contentEl.querySelector('.pa-pagelet-detail-summary-preview')).toBe(nativeBody);
        expect(nativeBody?.textContent).toBe(markdown);
        expect(contentEl.querySelector('.pa-pagelet-tab-saved-insights')).toBe(savedSection);
        expect(mockSavedLists).toHaveLength(1);
        expect(contentEl.textContent).not.toContain('Prior Memory fact.');
        expect(contentEl.textContent).toContain('Current Memory fact.');
        expect(contentEl.querySelector('.pa-pagelet-tab-summary-save')).toBe(saveButton);

        await saveButton?.click();

        expect(saveSummary).toHaveBeenCalledWith(summarySaveNote);
        expect(saveButton?.disabled).toBe(true);
        expect(saveButton?.getAttribute("aria-busy")).toBeNull();
        expect(saveButton?.textContent).toBe("Saved");
        const stateText = JSON.stringify(view.getState());
        expect(stateText).not.toContain(markdown);
        expect((view.getState() as { payload?: { summarySaveNote?: unknown } }).payload?.summarySaveNote).toBeUndefined();
        await view.onClose();
    });

    it("restores unsaved summary markdown from the in-memory native detail session", async () => {
        const markdown = "# Scope Recap\n\nA concise source-backed recap.";
        const summarySaveNote = {
            fileName: "scope-recap.md",
            markdown,
            targetFolder: ".pagelet",
            targetPath: ".pagelet/scope-recap.md",
            sources: ["notes/current.md"],
            tokenCost: { input: 1, output: 2 },
        };
        const view = new PageletDetailView({} as never, () => "en");

        await view.onOpen();
        view.setPayload({
            title: "Pagelet — Detail View",
            locale: "en",
            layoutType: "summary",
            content: [],
            extra: { markdown },
            sourcePath: summarySaveNote.targetPath,
            summarySaveNote,
        });

        const state = view.getState();
        const stateText = JSON.stringify(state);
        expect(stateText).not.toContain(markdown);
        expect(stateText).not.toContain("summarySaveNote");
        expect(stateText).toContain(summarySaveNote.targetPath);

        const restored = new PageletDetailView({} as never, () => "en");
        await restored.onOpen();
        await restored.setState(state, {} as never);

        const contentEl = restored.contentEl as unknown as FakeElement;
        expect(contentEl.textContent).toContain("Recap Preview");
        expect(contentEl.textContent).toContain("A concise source-backed recap.");
        expect(contentEl.textContent).not.toContain("Result no longer available");
    });

    it("restores discovery payloads from the in-memory native detail session", async () => {
        const view = new PageletDetailView({} as never, () => "en");

        await view.onOpen();
        view.setPayload({
            title: "Pagelet — Detail View",
            locale: "en",
            layoutType: "discover",
            content: [{
                title: "Diary thread",
                description: "Shared diary thread",
                insightText: "Shared concepts: current note links to a related diary note.",
                sourceFile: "Diary-2023-04-03.md",
                sourceTitle: "Diary-2023-04-03",
                actions: [{
                    label: "Non serializable action",
                    callback: () => undefined,
                }],
            }],
            extra: {
                connections: [{
                    fromNote: "2.fleeting/Test-2023-04-08.md",
                    toNote: "Diary-2023-04-03.md",
                    strength: "medium",
                    sharedConcepts: ["diary thread"],
                }],
            },
        });
        const serializedState = JSON.parse(JSON.stringify(view.getState()));
        expect(JSON.stringify(serializedState)).not.toContain("Non serializable action");
        expect(JSON.stringify(serializedState)).not.toContain("Diary thread");
        expect(JSON.stringify(serializedState)).not.toContain("diary thread");

        const restored = new PageletDetailView({} as never, () => "en");
        await restored.onOpen();
        await restored.setState(serializedState, {} as never);

        const contentEl = restored.contentEl as unknown as FakeElement;
        expect(contentEl.textContent).not.toContain("Result no longer available");
        expect(contentEl.textContent).toContain("Connection Map");
        expect(contentEl.textContent).toContain("Discovered Connections");
        expect(contentEl.textContent).toContain("Test-2023-04-08");
        expect(contentEl.textContent).toContain("Diary-2023-04-03");
        expect(contentEl.querySelector(".pa-pagelet-detail-connection-graph")).not.toBeNull();
    });

    it("restores ledger payloads from the in-memory native detail session", async () => {
        const view = new PageletDetailView({} as never, () => "en");

        await view.onOpen();
        view.setPayload({
            title: "Pagelet — Detail View",
            locale: "en",
            layoutType: "review",
            content: [],
            extra: {
                savedInsights: {
                    items: [makeSavedInsight()],
                    totalCount: 1,
                },
                memoryGovernance: {
                    records: [makeMemoryRecord()],
                    candidates: [makeReviewQueueItem({
                        id: "rq-memory",
                        type: "memory_candidate",
                        title: "Remember preference",
                        claim: "Prefers concise planning notes.",
                        admissionReason: "memory_confirmation_required",
                        metadata: {
                            memoryType: "preference",
                            sensitivity: "low",
                        },
                    })],
                    routedItems: [makeReviewQueueItem({
                        id: "rq-routed-memory",
                        type: "capture_enrichment",
                        status: "suggested",
                        title: "Routed memory action",
                        claim: "A routed memory-domain action should remain visible.",
                    })],
                    totalCount: 3,
                    confirmedMemoryCount: 30,
                },
                maintenanceReview: {
                    generatedAt: "2026-06-28T12:00:00.000Z",
                    previewOnly: true,
                    weeklyScanEnabled: false,
                    totalCount: 1,
                    categories: [],
                    proposals: [],
                    routedItems: [makeReviewQueueItem({
                        id: "rq-routed-maintenance",
                        type: "maintenance_proposal",
                        status: "suggested",
                        title: "Routed maintenance action",
                        claim: "A routed maintenance action should remain visible.",
                    })],
                },
            },
        });
        const serializedState = JSON.parse(JSON.stringify(view.getState()));
        expect(JSON.stringify(serializedState)).not.toContain("Pricing notes");
        expect(JSON.stringify(serializedState)).not.toContain("Prefers concise");

        const restored = new PageletDetailView({} as never, () => "en");
        await restored.onOpen();
        await restored.setState(serializedState, {} as never);

        const contentEl = restored.contentEl as unknown as FakeElement;
        expect(contentEl.textContent).toContain("Saved Insights");
        expect(mockSavedLists.at(-1)?.props.items[0]?.text).toBe('Pricing notes keep coming back.');
        expect(contentEl.textContent).toContain("Suggestions to remember");
        expect(contentEl.textContent).toContain("Suggested");
        expect(contentEl.textContent).not.toContain("Auto-accepted");
        expect(contentEl.textContent).toContain("Prefers concise planning notes.");
        expect(contentEl.textContent).toContain("A routed memory-domain action should remain visible.");
        expect(contentEl.textContent).toContain("A routed maintenance action should remain visible.");
        expect(contentEl.textContent).toContain("Prefers concise weekly planning.");
        expect(contentEl.textContent).not.toContain("Result no longer available");
    });

    it("restores a removed Memory as a text-free tombstone in the same native detail session", async () => {
        const active = makeMemoryRecord({
            confirmationStrength: "auto",
            originReviewQueueItemId: "rq-memory-origin",
        });
        const forgotten = makeMemoryRecord({
            id: active.id,
            lifecycle: "forgotten_tombstone",
            confirmationStrength: undefined,
            confirmationSource: undefined,
            originReviewQueueItemId: "rq-memory-origin",
            updatedAt: "2026-07-10T12:01:00.000Z",
            forgottenAt: "2026-07-10T12:01:00.000Z",
            tombstoneReason: "user_remove",
        });
        const onForget = jest.fn(async (_record: ConfirmedMemoryRecord) => ({
            ok: true,
            message: "Removed",
            record: forgotten,
        }));
        const view = new PageletDetailView(
            {} as never,
            () => "en",
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            { onForget },
        );

        await view.onOpen();
        view.setPayload({
            title: "Pagelet — Detail View",
            locale: "en",
            layoutType: "review",
            content: [],
            extra: {
                memoryGovernance: {
                    records: [active],
                    totalCount: 1,
                    confirmedMemoryCount: 30,
                },
            },
        });
        const state = view.getState();

        await (view as unknown as {
            forgetConfirmedMemory: (record: ConfirmedMemoryRecord) => Promise<{ ok: boolean; message: string }>;
        }).forgetConfirmedMemory(active);

        const restored = new PageletDetailView({} as never, () => "en");
        await restored.onOpen();
        await restored.setState(state, {} as never);

        const contentEl = restored.contentEl as unknown as FakeElement;
        expect(onForget).toHaveBeenCalledWith(active);
        expect(contentEl.textContent).toContain("Forgotten. No original content or source is kept here.");
        expect(contentEl.textContent).not.toContain("Prefers concise weekly planning.");
        expect(contentEl.textContent).not.toContain("notes/current.md");
        expect(contentEl.querySelector(".pa-pagelet-tab-memory-forget")).toBeNull();
    });

    it("renders pattern detection details with clickable source refs and local dismiss", async () => {
        const sourceClick = jest.fn();
        const container = new FakeElement("div");
        container.isConnected = true;
        const tab = new TabView("en", { onSourcePathClick: sourceClick });

        tab.mount(container as unknown as HTMLElement);
        tab.open("Cross-note patterns", [], {
            layoutType: "review",
            extra: {
                patternDetection: {
                    generatedAt: "2026-07-02T12:00:00.000Z",
                    totalCount: 1,
                    patterns: [{
                        id: "pattern-project",
                        patternType: "recurring_tag",
                        title: "Recurring tag: #project",
                        summary: "3 recent notes share #project.",
                        sourceRefs: [
                            { path: "Projects/A.md", evidenceStrength: "medium" },
                            { path: "Projects/B.md", evidenceStrength: "medium" },
                        ],
                        whyShown: ["At least 3 recent notes share #project."],
                    }],
                },
            },
        });

        expect(container.querySelector(".pa-pagelet-tab-pattern-detection")).not.toBeNull();
        expect(container.querySelector(".pa-pagelet-tab-pattern-card")).not.toBeNull();
        expect(container.textContent).toContain("Recurring tag: #project");
        expect(container.textContent).toContain("Projects/A.md");

        const sourceButton = container.querySelector(".pa-pagelet-tab-source-link");
        await sourceButton?.click();
        expect(sourceClick).toHaveBeenCalledWith("Projects/A.md");

        const dismissButton = container.querySelector(".pa-pagelet-tab-pattern-dismiss");
        await dismissButton?.click();
        expect(container.querySelector(".pa-pagelet-tab-pattern-card")).toBeNull();
        expect(container.textContent).toContain("No patterns left in this view.");
    });

    it("shows the unavailable state when the native detail session is not in memory", async () => {
        const view = new PageletDetailView({} as never, () => "en");

        await view.onOpen();
        view.setPayload({
            title: "Pagelet — Detail View",
            locale: "en",
            layoutType: "discover",
            content: [{
                title: "Diary thread",
                description: "Shared diary thread",
                insightText: "Shared concepts: current note links to a related diary note.",
                sourceFile: "Diary-2023-04-03.md",
                sourceTitle: "Diary-2023-04-03",
            }],
            extra: {
                connections: [{
                    fromNote: "2.fleeting/Test-2023-04-08.md",
                    toNote: "Diary-2023-04-03.md",
                    strength: "medium",
                    sharedConcepts: ["diary thread"],
                }],
            },
        });

        const serializedState = JSON.parse(JSON.stringify(view.getState()));
        serializedState.payload.sessionId = "missing-session";

        const restored = new PageletDetailView({} as never, () => "en");
        await restored.onOpen();
        await restored.setState(serializedState, {} as never);

        const contentEl = restored.contentEl as unknown as FakeElement;
        expect(contentEl.textContent).toContain("Result no longer available");
        expect(contentEl.textContent).toContain("open a saved discovery or summary note");
        expect(contentEl.textContent).not.toContain("Connection Map");
        expect(contentEl.querySelector(".pa-pagelet-detail-connection-graph")).toBeNull();
    });

    it("uses Pet recovery copy only for a restored note-anchored Detail", async () => {
        const restoredNote = new PageletDetailView({} as never, () => "en");
        await restoredNote.onOpen();
        await restoredNote.setState({
            version: 5,
            payload: {
                locale: "en",
                sessionId: "missing-note-session",
                restoredFromState: true,
                sourcePath: "notes/current.md",
                layoutType: "discover",
            },
        }, {} as never);
        let contentEl = restoredNote.contentEl as unknown as FakeElement;
        expect(contentEl.textContent).toContain("Reading paused");
        expect(contentEl.textContent).toContain("select Pagelet to reconnect this tab");
        expect(contentEl.textContent).toContain("after their sources are checked");
        await restoredNote.onClose();

        const restoredAggregate = new PageletDetailView({} as never, () => "en");
        await restoredAggregate.onOpen();
        await restoredAggregate.setState({
            version: 5,
            payload: {
                locale: "en",
                sessionId: "missing-aggregate-session",
                restoredFromState: true,
            },
        }, {} as never);
        contentEl = restoredAggregate.contentEl as unknown as FakeElement;
        expect(contentEl.textContent).toContain("Result no longer available");
        expect(contentEl.textContent).toContain("open a saved discovery or summary note");
        expect(contentEl.textContent).not.toContain("select Pagelet to reconnect this tab");
        await restoredAggregate.onClose();
    });

    it("keeps discovery connections and retired scope data out of native Detail state", async () => {
        const view = new PageletDetailView({} as never, () => "en");
        const connections = [{
            fromNote: "2.fleeting/Test-2023-04-08.md",
            toNote: "Diary-2023-04-03.md",
            strength: "medium" as const,
            sharedConcepts: ["diary thread"],
        }];

        await view.onOpen();
        view.setPayload({
            title: "Pagelet — Detail View",
            locale: "en",
            layoutType: "discover",
            content: [],
            extra: {
                connections,
                scope: {
                    range: "last7",
                    candidates: [],
                    includedCount: 0,
                    skippedCount: 0,
                },
            } as never,
        });

        const state = view.getState() as { payload?: { extra?: Record<string, unknown> } };
        expect(state.payload?.extra).toBeUndefined();
        expect(JSON.stringify(state)).not.toContain("diary thread");
        expect(JSON.stringify(state)).not.toContain("last7");
        await view.onClose();
    });

    it("commits a Recap receipt only when the exact target TabCard is rendered", () => {
        const targetCard = {
            title: "Target insight",
            body: "The exact Recap card.",
            cardStyle: "insight" as const,
        };
        const otherCard = {
            title: "Other insight",
            body: "A different rendered card.",
            cardStyle: "insight" as const,
        };
        const receipt = {
            version: 1 as const,
            kind: "recap" as const,
            fingerprint: "v1:recap:0000000000000002",
        };
        const onVisible = jest.fn();
        const deliveryTarget = {
            kind: "tab-card" as const,
            card: targetCard,
            receipt,
            onVisible,
        };
        const container = new FakeElement("div");
        container.isConnected = true;
        const tab = new TabView("en");
        tab.mount(container as unknown as HTMLElement);

        tab.open("Scope Recap", [{ title: "Observations", cards: [otherCard] }], {
            deliveryTarget,
        });
        expect(onVisible).not.toHaveBeenCalled();

        tab.open("Scope Recap", [{ title: "Observations", cards: [otherCard, targetCard] }], {
            deliveryTarget,
        });
        tab.open("Scope Recap", [{ title: "Observations", cards: [targetCard] }], {
            deliveryTarget,
        });
        expect(onVisible).toHaveBeenCalledTimes(1);
        expect(onVisible).toHaveBeenCalledWith(receipt);
    });

    it("keeps deliveryTarget out of native view state and the detail session cache", async () => {
        const targetCard = {
            title: "Transient target",
            body: "Visible only in the live delivery.",
            cardStyle: "insight" as const,
        };
        const receipt = {
            version: 1 as const,
            kind: "recap" as const,
            fingerprint: "v1:recap:0000000000000003",
        };
        const onVisible = jest.fn();
        const view = new PageletDetailView({} as never, () => "en");
        await view.onOpen();
        view.setPayload({
            title: "Scope Recap",
            locale: "en",
            layoutType: "review",
            content: [{ title: "Observations", cards: [targetCard] }],
            deliveryTarget: {
                kind: "tab-card",
                card: targetCard,
                receipt,
                onVisible,
            },
        });
        expect(onVisible).toHaveBeenCalledTimes(1);

        const state = view.getState();
        expect(JSON.stringify(state)).not.toContain("deliveryTarget");
        expect(JSON.stringify(state)).not.toContain(receipt.fingerprint);

        const restored = new PageletDetailView({} as never, () => "en");
        await restored.onOpen();
        await restored.setState(state, {} as never);
        expect(onVisible).toHaveBeenCalledTimes(1);
        expect((restored as unknown as {
            payloadOptions: { deliveryTarget?: unknown };
        }).payloadOptions.deliveryTarget).toBeUndefined();
    });

    it("shows visible discovery progress and restores the Detail action after discovery", async () => {
        let resolveReview = (): void => undefined;
        const reviewPromise = new Promise<void>((resolve) => {
            resolveReview = resolve;
        });
        const shareAsCard = jest.fn();
        const container = new FakeElement("div");
        container.isConnected = true;
        const tab = new TabView("en");
        const busyLabel = pageletT("pagelet.detail.status.reviewingCurrent", "en");
        const discoverLabel = pageletT("pagelet.reading.discover", "en");
        const options = {
            layoutType: "review" as const,
            extra: {
                actions: {
                    onRunDiscovery: async (): Promise<void> => reviewPromise,
                    onShareAsCard: shareAsCard,
                },
            },
        };

        tab.mount(container as unknown as HTMLElement);
        tab.open("Pagelet — Detail View", [], options);
        const runButton = container.querySelector(".pa-pagelet-detail-save-btn");

        await runButton?.click();

        expect(container.textContent).toContain(busyLabel);
        expect(runButton?.disabled).toBe(true);
        expect(runButton?.getAttribute("aria-busy")).toBe("true");
        const shareButton = container.querySelector(".pa-pagelet-detail-share-btn");
        expect(shareButton?.disabled).toBe(true);
        expect(shareButton?.getAttribute("hidden")).toBe("");
        await shareButton?.click();
        expect(shareAsCard).not.toHaveBeenCalled();

        resolveReview();
        await reviewPromise;
        await Promise.resolve();
        await Promise.resolve();

        expect(runButton?.disabled).toBe(false);
        expect(runButton?.getAttribute("aria-busy")).toBeNull();
        expect(runButton?.textContent).toContain(discoverLabel);
        expect(container.textContent).not.toContain(busyLabel);
        tab.destroy();
    });

    it("does not share replaced findings after Detail content is emptied", async () => {
        const shareAsCard = jest.fn();
        const container = new FakeElement("div");
        container.isConnected = true;
        const tab = new TabView("en");
        const options = {
            layoutType: "review" as const,
            extra: {
                actions: {
                    onShareAsCard: shareAsCard,
                },
            },
        };
        const staleFinding = {
            title: "Earlier result",
            description: "This result is no longer visible after the replacement.",
        };

        tab.mount(container as unknown as HTMLElement);
        tab.open("Pagelet — Detail View", [staleFinding], options);
        const shareButton = container.querySelector(".pa-pagelet-detail-share-btn");
        expect(shareButton?.disabled).toBe(false);
        await shareButton?.click();
        expect(shareAsCard).toHaveBeenCalledTimes(1);

        tab.open("Pagelet — Detail View", [], options);
        const replacementShareButton = container.querySelector(".pa-pagelet-detail-share-btn");
        expect(replacementShareButton?.disabled).toBe(true);
        expect(replacementShareButton?.getAttribute("hidden")).toBe("");
        await replacementShareButton?.click();
        expect(shareAsCard).toHaveBeenCalledTimes(1);
        tab.destroy();
    });

    it("routes the Detail hints command without inventing the current setting", async () => {
        const toggleHints = jest.fn();
        const container = new FakeElement("div");
        container.isConnected = true;
        const tab = new TabView("en");

        tab.mount(container as unknown as HTMLElement);
        tab.open("Pagelet — Detail View", [], {
            layoutType: "review",
            extra: {
                actions: {
                    onToggleHints: toggleHints,
                },
            },
        });

        const button = container.querySelector(".pa-pagelet-detail-review-queue-action");
        expect(button?.textContent).toBe(pageletT("pagelet.command.toggleHints", "en"));

        await button?.click();

        expect(toggleHints).toHaveBeenCalledTimes(1);
        expect(button?.getAttribute("aria-pressed")).toBeNull();
        tab.destroy();
    });

    it("renders compact Context Pager details in the Detail tab", () => {
        const container = new FakeElement("div");
        container.isConnected = true;
        const tab = new TabView("en");
        tab.mount(container as unknown as HTMLElement);
        tab.open("Pagelet — Detail View", [], {
            layoutType: "current",
            extra: { contextPager: makeContextPagerState() },
        });

        expect(container.querySelector(".pa-pagelet-tab-context-pager-details")).not.toBeNull();
        expect(container.textContent).toContain("Used sources");
        expect(container.textContent).toContain("notes/current.md");
        expect(container.textContent).not.toContain("No findings yet");
        tab.destroy();
    });

    it("renders routed ReviewQueue items in Memory and Maintenance sections", async () => {
        const container = new FakeElement("div");
        container.isConnected = true;
        const tab = new TabView("en");

        tab.mount(container as unknown as HTMLElement);
        tab.open("Pagelet — Detail View", [], {
            layoutType: "review",
            extra: {
                memoryGovernance: {
                    records: [],
                    totalCount: 2,
                    routedItems: [
                        makeReviewQueueItem({
                            id: "rq-suggested",
                            type: "evidence_insight",
                            status: "suggested",
                            title: "Needs source decision",
                            claim: "Needs a review decision.",
                        }),
                        makeReviewQueueItem({
                            id: "rq-accepted",
                            type: "capture_enrichment",
                            status: "accepted",
                            title: "Ready to apply",
                            claim: "Ready for the next action.",
                            metadata: {
                                renderStyle: "ai_callout",
                                aiGenerated: true,
                            },
                        }),
                    ],
                },
                maintenanceReview: {
                    generatedAt: "",
                    previewOnly: true,
                    weeklyScanEnabled: false,
                    totalCount: 1,
                    categories: [],
                    proposals: [],
                    routedItems: [
                        makeReviewQueueItem({
                            id: "rq-maintenance",
                            type: "maintenance_proposal",
                            status: "suggested",
                            title: "Maintenance task",
                            claim: "Maintenance action needed.",
                        }),
                    ],
                },
            },
        });

        expect(container.textContent).toContain("Memory");
        expect(container.textContent).toContain("Suggestions");
        expect(container.textContent).toContain("Needs a review decision.");
        expect(container.textContent).toContain("Ready for the next action.");
        expect(container.textContent).toContain("AI-generated suggestion");
        expect(container.querySelector(".pa-pagelet-tab-review-queue-card--ai-callout")).not.toBeNull();
        expect(container.textContent).toContain("Maintenance Review");
        expect(container.textContent).toContain("Maintenance action needed.");
    });

    it("dismisses only the selected suggestion when source ids are shared", async () => {
        const container = new FakeElement("div");
        container.isConnected = true;
        const tab = new TabView("en");
        const findings = [
            {
                title: "Expand",
                description: "First action.",
                sourceFile: "source.md",
                sourceTitle: "source",
                sourceId: "seg-1",
                suggestion: {
                    source_id: "seg-1",
                    kind: "expand" as const,
                    rationale: "First reason.",
                    proposed_action: "First action.",
                    related_notes: [],
                },
            },
            {
                title: "Clarify",
                description: "Second action.",
                sourceFile: "source.md",
                sourceTitle: "source",
                sourceId: "seg-1",
                suggestion: {
                    source_id: "seg-1",
                    kind: "clarify" as const,
                    rationale: "Second reason.",
                    proposed_action: "Second action.",
                    related_notes: [],
                },
            },
        ];

        tab.mount(container as unknown as HTMLElement);
        tab.open("Pagelet — Detail View", findings, {
            layoutType: "current",
            extra: {
                actions: {
                    onSaveAsReviewNote: async () => undefined,
                },
            },
        });

        expect(container.querySelectorAll(".pa-pagelet-suggestion-card")).toHaveLength(2);
        await container.querySelector(".pa-pagelet-suggestion-card__btn--dismiss")?.click();

        expect(container.querySelectorAll(".pa-pagelet-suggestion-card")).toHaveLength(1);
        expect(container.textContent).toContain("Second action.");
        expect(container.textContent).not.toContain("First action.");
        tab.destroy();
    });

    it("shares only visible findings and hides the action when the payload is empty", async () => {
        const shareAsCard = jest.fn();
        const container = new FakeElement("div");
        container.isConnected = true;
        const tab = new TabView("en");
        const options = {
            layoutType: "current" as const,
            sourcePath: "notes/current.md",
            extra: {
                actions: {
                    onShareAsCard: shareAsCard,
                },
            },
        };
        const findings = [
            {
                title: "Expand",
                description: "First action.",
                sourceId: "seg-1",
                suggestion: {
                    source_id: "seg-1",
                    kind: "expand" as const,
                    rationale: "First reason.",
                    proposed_action: "First action.",
                    related_notes: [],
                },
            },
            {
                title: "Clarify",
                description: "Second action.",
                sourceId: "seg-2",
                suggestion: {
                    source_id: "seg-2",
                    kind: "clarify" as const,
                    rationale: "Second reason.",
                    proposed_action: "Second action.",
                    related_notes: [],
                },
            },
        ];

        tab.mount(container as unknown as HTMLElement);
        tab.open("Pagelet — Detail View", findings, options);

        const shareButton = container.querySelector(".pa-pagelet-detail-share-btn");
        expect(shareButton?.disabled).toBe(false);
        expect(shareButton?.getAttribute("hidden")).toBeNull();
        await shareButton?.click();
        expect(shareAsCard).toHaveBeenLastCalledWith({
            findings,
        });

        tab.open("Pagelet — Detail View", [{
            title: "  ",
            description: "\n",
            insightText: "",
        }], options);
        const emptyShareButton = container.querySelector(".pa-pagelet-detail-share-btn");
        expect(emptyShareButton?.disabled).toBe(true);
        expect(emptyShareButton?.getAttribute("hidden")).toBe("");
        await emptyShareButton?.click();
        expect(shareAsCard).toHaveBeenCalledTimes(1);
        tab.destroy();
    });

    it("renders discovery note connections as an interactive SVG graph", async () => {
        const relatedNoteClick = jest.fn();
        const container = new FakeElement("div");
        container.isConnected = true;
        const tab = new TabView("en", { onConnectionNodeClick: relatedNoteClick });

        tab.mount(container as unknown as HTMLElement);
        tab.open("Pagelet — Detail View", [{
            title: "Current note 'Test-2023-04-08' links to",
            description: "Finding prose should not become a graph node.",
        }], {
            layoutType: "discover",
            sourcePath: "2.fleeting/Test-2023-04-08.md",
            extra: {
                connections: [
                    {
                        fromNote: "2.fleeting/Test-2023-04-08.md",
                        toNote: "Diary-2023-04-03.md",
                        strength: "medium" as const,
                        sharedConcepts: ["diary thread"],
                    },
                    {
                        fromNote: "2.fleeting/Test-2023-04-08.md",
                        toNote: "PA-Memory/vault-insights.md",
                        strength: "strong" as const,
                        sharedConcepts: ["tag1"],
                    },
                ],
            },
        });

        expect(mockMarkdownRender).not.toHaveBeenCalled();
        const graph = container.querySelector(".pa-pagelet-detail-connection-graph");
        expect(graph).not.toBeNull();
        expect(container.querySelector(".pa-pagelet-detail-connection-graph-details")).not.toBeNull();
        expect(graph?.getAttribute("role")).toBe("group");
        expect(graph?.getAttribute("aria-label")).toBe("Note connection graph");
        expect(container.querySelector(".pa-pagelet-detail-connection-mermaid")).toBeNull();

        const nodes = container.querySelectorAll(".pa-pagelet-detail-connection-node");
        const edges = container.querySelectorAll(".pa-pagelet-detail-connection-edge");
        const dots = container.querySelectorAll(".pa-pagelet-detail-connection-node-dot");
        expect(nodes).toHaveLength(3);
        expect(edges).toHaveLength(2);
        expect(dots.map((dot) => dot.getAttribute("r"))).toEqual(["3.5", "2.75", "2.75"]);
        expect(nodes.map((node) => node.getAttribute("data-note-path"))).toEqual([
            "2.fleeting/Test-2023-04-08.md",
            "Diary-2023-04-03.md",
            "PA-Memory/vault-insights.md",
        ]);
        expect(nodes[0]?.getAttribute("role")).toBe("button");
        expect(nodes[0]?.getAttribute("aria-label")).toBeNull();
        const firstNodeTitle = nodes[0]?.querySelector("title");
        expect(firstNodeTitle?.textContent).toBe("2.fleeting/Test-2023-04-08.md");
        expect(nodes[0]?.getAttribute("aria-labelledby")).toBe(firstNodeTitle?.getAttribute("id"));
        expect(edges.map((edge) => edge.getAttribute("data-strength"))).toEqual(["medium", "strong"]);
        expect(container.textContent).toContain("Test-2023-04-08");
        expect(container.textContent).toContain("Diary-2023-04-03");
        expect(container.textContent).toContain("vault-insights");
        expect(container.textContent).not.toContain("Current note");

        await nodes[1]?.click();
        expect(relatedNoteClick).toHaveBeenCalledWith(
            "Diary-2023-04-03.md",
            "2.fleeting/Test-2023-04-08.md",
        );
        tab.destroy();
    });

    it("collapses the Detail Discovery graph while retaining its instance and full relationship list", async () => {
        const container = new FakeElement("div");
        container.isConnected = true;
        const tab = new TabView("en");
        tab.mount(container as unknown as HTMLElement);
        tab.open("Pagelet — Detail View", [{
            title: "Current note links to diary",
            description: "Finding prose remains separate from the graph.",
            sourceFile: "2.fleeting/Test-2023-04-08.md",
        }], {
            layoutType: "discover",
            sourcePath: "2.fleeting/Test-2023-04-08.md",
            extra: {
                connections: [{
                    fromNote: "2.fleeting/Test-2023-04-08.md",
                    toNote: "Diary-2023-04-03.md",
                    strength: "medium" as const,
                    sharedConcepts: ["diary thread"],
                }],
            },
        });

        const details = container.querySelector(".pa-pagelet-detail-connection-graph-details") as FakeElement & { open: boolean };
        expect(details.open).toBe(true);
        const graph = container.querySelector(".pa-pagelet-detail-connection-graph");
        expect(container.textContent).toContain("Discovered Connections");
        expect(container.textContent).toContain("diary thread");

        await details.querySelector("summary")?.click();
        expect(details.open).toBe(false);
        expect(container.querySelector(".pa-pagelet-detail-connection-graph")).toBe(graph);
        expect(container.textContent).toContain("Discovered Connections");

        await details.querySelector("summary")?.click();
        expect(details.open).toBe(true);
        expect(container.querySelector(".pa-pagelet-detail-connection-graph")).toBe(graph);
        tab.destroy();
    });

    it("renders duplicated Deep Discover prose once through the markdown renderer", async () => {
        const container = new FakeElement("div");
        container.isConnected = true;
        const markdown = [
            "## Evidence",
            "",
            "- First source-backed point",
            "",
            "<img src=x onerror=alert(1)>",
        ].join("\n");

        renderDiscoveryLayout(container as unknown as HTMLElement, [{
            title: "Deep Discover",
            description: markdown,
            insightText: markdown,
            sourceFile: "notes/evidence.md",
        }], undefined, "en", {
            sourcePath: "notes/current.md",
            app: {} as never,
            renderComponent: {} as never,
        });

        await Promise.resolve();
        expect(mockMarkdownRender).toHaveBeenCalledTimes(1);
        expect(container.querySelectorAll(".pa-pagelet-detail-timeline-meta")).toHaveLength(0);
        expect(container.querySelectorAll(".pa-pagelet-detail-timeline-insight")).toHaveLength(1);
    });

    it("renders Pagelet action preview as a polite status and keeps busy actions inert", async () => {
        const busyCallback = jest.fn();
        const confirmCallback = jest.fn();
        const container = new FakeElement("div");
        container.isConnected = true;

        renderDiscoveryLayout(container as unknown as HTMLElement, [{
            title: "Deep Discover",
            description: "Source-backed insight.",
            insightText: "Source-backed insight.",
            actionStatus: {
                label: "Review this one-note change before confirming.",
                detail: "Target: notes/current.md",
                preview: "Set pa-related: [\"[[notes/related]]\"]",
                busy: true,
            },
            actions: [
                { label: "Preparing", busy: true, callback: busyCallback },
                { label: "Confirm", primary: true, callback: confirmCallback },
            ],
        }], undefined, "en", {
            sourcePath: "notes/current.md",
        });

        const status = container.querySelector(".pa-pagelet-detail-action-status");
        expect(status?.getAttribute("role")).toBe("status");
        expect(status?.getAttribute("aria-live")).toBe("polite");
        expect(status?.getAttribute("aria-busy")).toBe("true");
        expect(container.querySelector(".pa-pagelet-detail-action-status-preview")?.textContent)
            .toBe("Set pa-related: [\"[[notes/related]]\"]");
        const buttons = container.querySelectorAll(".pa-pagelet-detail-timeline-action-btn");
        expect(buttons).toHaveLength(2);
        expect(buttons[0]?.disabled).toBe(true);
        expect(buttons[0]?.getAttribute("aria-busy")).toBe("true");
        expect(buttons[1]?.classList.contains("pa-pagelet-detail-timeline-action-btn--primary")).toBe(true);

        await buttons[0]?.click();
        await buttons[1]?.click();
        expect(busyCallback).not.toHaveBeenCalled();
        expect(confirmCallback).toHaveBeenCalledTimes(1);
    });

    it("shows complete single-note Markdown without an empty connection map", async () => {
        const container = new FakeElement("div");
        container.isConnected = true;
        const body = "## Wording issue\n\nA supported observation.\n\n### Another finding\nThe full text remains readable.";

        renderDiscoveryLayout(container as unknown as HTMLElement, [{
            title: "Wording issue", description: body, insightText: body, sourceFile: "notes/current.md",
        }], undefined, "en", {
            sourcePath: "notes/current.md",
            app: {} as never,
            renderComponent: {} as never,
        });
        await Promise.resolve();

        expect(container.querySelector(".pa-pagelet-detail-connection-graph")).toBeNull();
        expect(container.querySelector(".pa-pagelet-detail-timeline-insight")?.textContent).toBe(body);
        expect(container.querySelectorAll(".pa-pagelet-detail-source-chip")).toHaveLength(1);
        expect(mockMarkdownRender).toHaveBeenCalledWith(
            expect.anything(), body, expect.anything(), "notes/current.md", expect.anything(),
        );
    });

    it("keeps every discovery source visible and clickable outside the capped graph", async () => {
        const relatedNoteClick = jest.fn();
        const container = new FakeElement("div");
        container.isConnected = true;
        const sourcePaths = Array.from(
            { length: 10 },
            (_, index) => `sources/evidence-${index + 1}.md`,
        );

        renderDiscoveryLayout(container as unknown as HTMLElement, sourcePaths.map((sourceFile, index) => ({
            title: `Evidence ${index + 1}`,
            description: index === 0 ? "Source-backed insight." : sourceFile,
            ...(index === 0 ? { insightText: "Source-backed insight." } : {}),
            sourceFile,
        })), undefined, "en", {
            sourcePath: "notes/current.md",
            onConnectionNodeClick: relatedNoteClick,
        });

        expect(container.querySelectorAll(".pa-pagelet-detail-connection-node")).toHaveLength(8);
        const sourceChips = container.querySelectorAll(".pa-pagelet-detail-source-chip");
        expect(sourceChips).toHaveLength(sourcePaths.length);
        expect(sourceChips.map((chip) => chip.textContent)).toEqual(
            sourcePaths.map((p) => p.split("/").pop()!.replace(/\.md$/i, "")),
        );

        await sourceChips[9]?.click();
        expect(relatedNoteClick).toHaveBeenCalledWith(
            sourcePaths[9],
            "notes/current.md",
        );
    });

    it("expires Discovery graph drag click suppression before the next intentional click", async () => {
        jest.useFakeTimers();
        try {
            const relatedNoteClick = jest.fn();
            const container = new FakeElement("div");
            container.isConnected = true;

            renderDiscoveryLayout(container as unknown as HTMLElement, [{
                title: "Diary thread",
                description: "Finding prose should not become a graph node.",
            }], [{
                fromNote: "2.fleeting/Test-2023-04-08.md",
                toNote: "Diary-2023-04-03.md",
                strength: "medium" as const,
                sharedConcepts: ["diary thread"],
            }], "en", {
                sourcePath: "2.fleeting/Test-2023-04-08.md",
                onConnectionNodeClick: relatedNoteClick,
            });

            const graph = container.querySelector(".pa-pagelet-detail-connection-graph");
            const node = container.querySelectorAll(".pa-pagelet-detail-connection-node")[1];
            expect(graph).not.toBeNull();
            expect(node).not.toBeUndefined();

            await node?.dispatch("pointerdown", {
                pointerId: 1,
                pointerType: "mouse",
                clientX: 20,
                clientY: 20,
            });
            await graph?.dispatch("pointermove", {
                pointerId: 1,
                pointerType: "mouse",
                clientX: 60,
                clientY: 60,
            });
            await graph?.dispatch("pointerup", {
                pointerId: 1,
                pointerType: "mouse",
                clientX: 60,
                clientY: 60,
            });

            expect(node?.getAttribute("data-suppress-click")).toBe("true");
            jest.advanceTimersByTime(251);
            expect(node?.getAttribute("data-suppress-click")).toBeNull();

            await node?.click();

            expect(relatedNoteClick).toHaveBeenCalledWith(
                "Diary-2023-04-03.md",
                "2.fleeting/Test-2023-04-08.md",
            );
        } finally {
            jest.useRealTimers();
        }
    });

    it("uses explicit Discovery source path as the current graph node", () => {
        const container = new FakeElement("div");
        container.isConnected = true;

        renderDiscoveryLayout(container as unknown as HTMLElement, [{
            title: "Current note",
            description: "Finding prose should not become a graph node.",
        }], [{
            fromNote: "notes/other.md",
            toNote: "notes/current.md",
            strength: "medium" as const,
            sharedConcepts: ["shared concept"],
        }], "en", {
            sourcePath: "notes/current.md",
            onConnectionNodeClick: () => undefined,
        });

        const nodes = container.querySelectorAll(".pa-pagelet-detail-connection-node");
        expect(nodes.map((node) => node.getAttribute("data-note-path"))).toEqual([
            "notes/current.md",
            "notes/other.md",
        ]);
        expect(nodes[0]?.classList.contains("pa-pagelet-detail-connection-node--current")).toBe(true);
    });

    it("does not turn Discovery status copy into clickable graph nodes", () => {
        const relatedNoteClick = jest.fn();
        const container = new FakeElement("div");
        container.isConnected = true;

        renderDiscoveryLayout(container as unknown as HTMLElement, [{
            title: "Enable Memory to Discover Connections",
            description: "Discovery needs Memory to be prepared first.",
            insightText: "Discovery needs Memory to be prepared first.",
            sourceFile: "",
            sourceTitle: "",
        }], undefined, "en", {
            onConnectionNodeClick: relatedNoteClick,
        });

        expect(container.querySelector(".pa-pagelet-detail-connection-graph")).toBeNull();
        expect(container.querySelectorAll(".pa-pagelet-detail-connection-node")).toHaveLength(0);
        expect(container.textContent).toContain("No connection graph yet.");
        expect(container.textContent).toContain("Enable Memory to Discover Connections");
        expect(relatedNoteClick).not.toHaveBeenCalled();
    });

});
