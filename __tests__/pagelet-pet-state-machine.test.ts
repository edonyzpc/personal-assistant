/* Copyright 2023 edonyzpc */

import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { readFileSync } from "fs";
import { installObsidianDocumentHelpers } from "./helpers/obsidian-dom";
import { Platform } from "obsidian";

import { PetStateMachine } from "../src/pagelet/pet/PetStateMachine";
import {
    getPetAriaLabel,
    PetView,
    resolvePetMountTarget,
    usesPhoneActionRingLayout,
} from "../src/pagelet/pet/PetView";

afterEach(() => {
    jest.useRealTimers();
});

type TestRootPointerGesture = {
    source: "pointer";
    pointerId: number;
    startX: number;
    startY: number;
    valid: boolean;
    openedActionRing: boolean;
};

function startPointerHold(view: PetView): void {
    (view as unknown as {
        startRootHold(gesture: TestRootPointerGesture): void;
    }).startRootHold({
        source: "pointer",
        pointerId: 1,
        startX: 10,
        startY: 20,
        valid: true,
        openedActionRing: false,
    });
}

type HoldMenuListener = EventListenerOrEventListenerObject;
type HoldMenuFakeEventExtra = Partial<
    Event & TouchEvent & MouseEvent & KeyboardEvent & { animationName: string }
>;

class HoldMenuFakeElement {
    id = "";
    className = "";
    textContent: string | null = null;
    readonly children: HoldMenuFakeElement[] = [];
    readonly ownerDocument: HoldMenuFakeDocument | null;
    private readonly listeners = new Map<string, HoldMenuListener[]>();
    private readonly attributes = new Map<string, string>();
    private readonly windowMigratedListeners: Array<(win: Window) => void> = [];
    private parent: HoldMenuFakeElement | null = null;

    constructor(ownerDocument: HoldMenuFakeDocument | null = null) {
        this.ownerDocument = ownerDocument;
    }

    appendChild(child: HoldMenuFakeElement): HoldMenuFakeElement {
        child.parent = this;
        this.children.push(child);
        return child;
    }

    insertBefore(child: HoldMenuFakeElement, reference: HoldMenuFakeElement | null): HoldMenuFakeElement {
        child.parent = this;
        const index = reference ? this.children.indexOf(reference) : -1;
        if (index < 0) this.children.push(child);
        else this.children.splice(index, 0, child);
        return child;
    }

    removeChild(child: HoldMenuFakeElement): HoldMenuFakeElement {
        const index = this.children.indexOf(child);
        if (index >= 0) this.children.splice(index, 1);
        child.parent = null;
        return child;
    }

    get firstChild(): HoldMenuFakeElement | null {
        return this.children[0] ?? null;
    }

    get nextSibling(): HoldMenuFakeElement | null {
        if (!this.parent) return null;
        const index = this.parent.children.indexOf(this);
        return this.parent.children[index + 1] ?? null;
    }

    get isConnected(): boolean {
        return this === this.ownerDocument?.body || (this.parent?.isConnected ?? false);
    }

    setAttribute(name: string, value: string): void {
        this.attributes.set(name, value);
    }

    removeAttribute(name: string): void {
        this.attributes.delete(name);
    }

    getAttribute(name: string): string | null {
        return this.attributes.get(name) ?? null;
    }

    addEventListener(type: string, listener: HoldMenuListener, _options?: AddEventListenerOptions | boolean): void {
        const listeners = this.listeners.get(type) ?? [];
        listeners.push(listener);
        this.listeners.set(type, listeners);
    }

    removeEventListener(type: string, listener: HoldMenuListener): void {
        this.listeners.set(type, (this.listeners.get(type) ?? []).filter((item) => item !== listener));
    }

    get classList(): {
        contains: (name: string) => boolean;
        add: (...names: string[]) => void;
        remove: (...names: string[]) => void;
    } {
        return {
            contains: (name: string) => this.className.split(/\s+/).includes(name),
            add: (...names: string[]) => {
                const current = new Set(this.className.split(/\s+/).filter(Boolean));
                names.forEach((name) => current.add(name));
                this.className = [...current].join(" ");
            },
            remove: (...names: string[]) => {
                const removed = new Set(names);
                this.className = this.className
                    .split(/\s+/)
                    .filter((name) => name && !removed.has(name))
                    .join(" ");
            },
        };
    }

    dispatch(type: string, extra?: HoldMenuFakeEventExtra): Event {
        const path: HoldMenuFakeElement[] = [];
        let node: HoldMenuFakeElement | null = this;
        while (node) {
            path.push(node);
            node = node.parent;
        }
        let propagationStopped = false;
        let defaultPrevented = false;
        const event = {
            target: this,
            type,
            stopPropagation: jest.fn(() => { propagationStopped = true; }),
            preventDefault: jest.fn(() => { defaultPrevented = true; }),
            composedPath: () => path,
            touches: [],
            changedTouches: [],
            ...extra,
        } as unknown as Event & { currentTarget: HoldMenuFakeElement; defaultPrevented: boolean };
        Object.defineProperty(event, "defaultPrevented", {
            configurable: true,
            get: () => defaultPrevented,
        });
        this.ownerDocument?.dispatchCapturedEvent(type, event);
        for (const currentTarget of path) {
            event.currentTarget = currentTarget as unknown as EventTarget & HoldMenuFakeElement;
            for (const listener of currentTarget.listeners.get(type) ?? []) {
                if (typeof listener === "function") listener(event);
                else listener.handleEvent(event);
            }
            if (propagationStopped) break;
        }
        return event;
    }

    closest(): HoldMenuFakeElement | null {
        return null;
    }

    querySelector(selector?: string): HoldMenuFakeElement | null {
        if (selector === "button:not([disabled])") {
            return this.children.find((child) =>
                child.getAttribute("type") === "button"
                && child.getAttribute("disabled") === null
            ) ?? null;
        }
        return null;
    }

    contains(target: Node | null): boolean {
        const candidate = target as unknown as HoldMenuFakeElement | null;
        return candidate === this || this.children.some((child) => child.contains(target));
    }

    remove(): void {
        if (!this.parent) return;
        const index = this.parent.children.indexOf(this);
        if (index >= 0) this.parent.children.splice(index, 1);
        this.parent = null;
    }

    focus(): void {
        if (this.ownerDocument) this.ownerDocument.activeElement = this;
    }

    onWindowMigrated(listener: (win: Window) => void): () => void {
        this.windowMigratedListeners.push(listener);
        return () => {
            const index = this.windowMigratedListeners.indexOf(listener);
            if (index >= 0) this.windowMigratedListeners.splice(index, 1);
        };
    }

    get windowMigratedListenerCount(): number {
        return this.windowMigratedListeners.length;
    }

    migrateToDocument(doc: HoldMenuFakeDocument): void {
        Object.assign(this, { ownerDocument: doc });
        for (const listener of [...this.windowMigratedListeners]) {
            listener({ document: doc } as unknown as Window);
        }
    }
}

class HoldMenuFakeDocument {
    private readonly listeners = new Map<string, HoldMenuListener[]>();
    readonly body: HoldMenuFakeElement;
    readonly documentElement: HoldMenuFakeElement;
    readonly defaultView = { innerWidth: 1440, innerHeight: 900 };
    activeElement: HoldMenuFakeElement | null = null;
    hidden = false;

    get visibilityState(): "visible" | "hidden" {
        return this.hidden ? "hidden" : "visible";
    }

    constructor() {
        this.body = new HoldMenuFakeElement(this);
        this.documentElement = new HoldMenuFakeElement(this);
        installObsidianDocumentHelpers(this);
    }

    createElement(): HoldMenuFakeElement {
        return new HoldMenuFakeElement(this);
    }

    createElementNS(): HoldMenuFakeElement {
        return new HoldMenuFakeElement(this);
    }

    addEventListener(type: string, listener: HoldMenuListener): void {
        const listeners = this.listeners.get(type) ?? [];
        listeners.push(listener);
        this.listeners.set(type, listeners);
    }

    removeEventListener(type: string, listener: HoldMenuListener): void {
        this.listeners.set(type, (this.listeners.get(type) ?? []).filter((item) => item !== listener));
    }

    listenerCount(type: string): number {
        return (this.listeners.get(type) ?? []).length;
    }

    dispatchCapturedEvent(type: string, event: Event): void {
        for (const listener of [...(this.listeners.get(type) ?? [])]) {
            if (typeof listener === "function") listener(event);
            else listener.handleEvent(event);
        }
    }

    dispatch(type: string, target: HoldMenuFakeElement): void {
        const event = {
            target,
            type,
            composedPath: () => [target],
            stopPropagation: jest.fn(),
            preventDefault: jest.fn(),
        } as unknown as Event;
        for (const listener of [...(this.listeners.get(type) ?? [])]) {
            if (typeof listener === "function") listener(event);
            else listener.handleEvent(event);
        }
    }
}

function withHoldMenuDocument(run: (doc: HoldMenuFakeDocument) => void): void {
    const globals = globalThis as typeof globalThis & {
        activeDocument?: Document;
        document?: Document;
    };
    const originalActiveDocument = globals.activeDocument;
    const originalDocument = globals.document;
    const originalHTMLElement = globalThis.HTMLElement;
    const originalMutationObserver = globalThis.MutationObserver;
    const doc = new HoldMenuFakeDocument();
    Object.defineProperty(globals, "activeDocument", {
        configurable: true,
        writable: true,
        value: doc as unknown as Document,
    });
    Object.defineProperty(globals, "document", {
        configurable: true,
        writable: true,
        value: doc as unknown as Document,
    });
    Object.defineProperty(globalThis, "HTMLElement", {
        configurable: true,
        writable: true,
        value: HoldMenuFakeElement,
    });
    Object.defineProperty(globalThis, "MutationObserver", {
        configurable: true,
        writable: true,
        value: class {
            observe(): void { /* no-op */ }
            disconnect(): void { /* no-op */ }
        },
    });
    try {
        run(doc);
    } finally {
        Object.defineProperty(globals, "activeDocument", {
            configurable: true,
            writable: true,
            value: originalActiveDocument,
        });
        Object.defineProperty(globals, "document", {
            configurable: true,
            writable: true,
            value: originalDocument,
        });
        Object.defineProperty(globalThis, "HTMLElement", {
            configurable: true,
            writable: true,
            value: originalHTMLElement,
        });
        Object.defineProperty(globalThis, "MutationObserver", {
            configurable: true,
            writable: true,
            value: originalMutationObserver,
        });
    }
}

type MountedHoldMenuFixture = {
    doc: HoldMenuFakeDocument;
    view: PetView;
    root: HoldMenuFakeElement;
    trigger: HoldMenuFakeElement;
    menu: HoldMenuFakeElement;
    items: HoldMenuFakeElement[];
    onToggleBubble: jest.Mock;
    targetCallbacks: jest.Mock[];
};

function withMountedHoldMenu(run: (fixture: MountedHoldMenuFixture) => void): void {
    jest.useFakeTimers();
    withHoldMenuDocument((doc) => {
        const onToggleBubble = jest.fn();
        const targetCallbacks = [jest.fn(), jest.fn(), jest.fn()];
        const view = new PetView({
            callbacks: {
                onToggleBubble,
                onQuickCaptureOpen: targetCallbacks[0],
                onReviewCurrentNote: targetCallbacks[1],
                onDiscoverConnections: targetCallbacks[2],
            },
            getLocale: () => "en",
        });
        const container = doc.createElement();
        view.mount(container as unknown as HTMLElement);
        const root = container.children[0];
        const trigger = root.children[0];
        root.dispatch("pointerdown", {
            button: 0,
            pointerId: 1,
            pointerType: "mouse",
            isPrimary: true,
            clientX: 0,
            clientY: 0,
        } as never);
        jest.advanceTimersByTime(520);
        const menu = root.children.find((child) => child.className === "pa-pagelet-action-ring");
        if (!menu) throw new Error("Expected the Pet hold menu to open after 520ms.");
        root.dispatch("pointerup", {
            pointerId: 1,
            isPrimary: true,
            clientX: 0,
            clientY: 0,
        } as never);

        try {
            run({
                doc,
                view,
                root,
                trigger,
                menu,
                items: [...menu.children],
                onToggleBubble,
                targetCallbacks,
            });
        } finally {
            view.destroy();
        }
    });
}

describe("PetStateMachine", () => {
    describe("initial state", () => {
        it("defaults to idle", () => {
            const sm = new PetStateMachine();
            expect(sm.state).toBe("idle");
        });

    });

    describe("transitions", () => {
        it("resting + note-activity -> idle", () => {
            const sm = new PetStateMachine({ initialState: "resting" });
            expect(sm.state).toBe("resting");
            expect(sm.transition("note-activity")).toBe("idle");
            expect(sm.state).toBe("idle");
        });

        it("resting + analysis-start -> working (global override)", () => {
            const sm = new PetStateMachine({ initialState: "resting" });
            expect(sm.transition("analysis-start")).toBe("working");
            expect(sm.state).toBe("working");
        });

        it("resting + long-idle -> resting (no change)", () => {
            const sm = new PetStateMachine({ initialState: "resting" });
            expect(sm.transition("long-idle")).toBe("resting");
            expect(sm.state).toBe("resting");
        });

        it("idle + long-idle -> resting", () => {
            const sm = new PetStateMachine({ initialState: "idle" });
            expect(sm.transition("long-idle")).toBe("resting");
            expect(sm.state).toBe("resting");
        });

        it("idle + analysis-start -> working", () => {
            const sm = new PetStateMachine({ initialState: "idle" });
            expect(sm.transition("analysis-start")).toBe("working");
            expect(sm.state).toBe("working");
        });

        it("idle + note-activity -> idle (no change)", () => {
            const sm = new PetStateMachine({ initialState: "idle" });
            expect(sm.transition("note-activity")).toBe("idle");
            expect(sm.state).toBe("idle");
        });

        it("working + analysis-done -> idle", () => {
            const sm = new PetStateMachine({ initialState: "working" });
            expect(sm.transition("analysis-done")).toBe("idle");
            expect(sm.state).toBe("idle");
        });

        it("working + insights-ready -> nudge (when hints enabled)", () => {
            const sm = new PetStateMachine({
                initialState: "working",
                proactiveHintsEnabled: true,
            });
            expect(sm.transition("insights-ready")).toBe("nudge");
            expect(sm.state).toBe("nudge");
        });

        it("working + user-interact -> working (no change)", () => {
            const sm = new PetStateMachine({ initialState: "working" });
            expect(sm.transition("user-interact")).toBe("working");
            expect(sm.state).toBe("working");
        });

        it("nudge + user-interact -> idle", () => {
            const sm = new PetStateMachine({ initialState: "nudge" });
            expect(sm.transition("user-interact")).toBe("idle");
            expect(sm.state).toBe("idle");
        });

        it("nudge + analysis-start -> working (global override)", () => {
            const sm = new PetStateMachine({ initialState: "nudge" });
            expect(sm.transition("analysis-start")).toBe("working");
            expect(sm.state).toBe("working");
        });

        it("nudge + long-idle -> nudge (no change)", () => {
            const sm = new PetStateMachine({ initialState: "nudge" });
            expect(sm.transition("long-idle")).toBe("nudge");
            expect(sm.state).toBe("nudge");
        });
    });

    describe("forceState", () => {
        it("changes state bypassing transition table", () => {
            const sm = new PetStateMachine({ initialState: "idle" });
            sm.forceState("nudge");
            expect(sm.state).toBe("nudge");
        });

        it("fires listener on change", () => {
            const transitions: Array<[string, string]> = [];
            const sm = new PetStateMachine({
                initialState: "idle",
                onTransition: (prev, next) => transitions.push([prev, next]),
            });
            sm.forceState("working");
            expect(transitions).toEqual([["idle", "working"]]);
        });

        it("does not fire listener when same state", () => {
            const transitions: Array<[string, string]> = [];
            const sm = new PetStateMachine({
                initialState: "idle",
                onTransition: (prev, next) => transitions.push([prev, next]),
            });
            sm.forceState("idle");
            expect(transitions).toEqual([]);
        });
    });

    describe("proactiveHintsEnabled", () => {
        it("getter returns current value", () => {
            const sm = new PetStateMachine({ proactiveHintsEnabled: true });
            expect(sm.proactiveHintsEnabled).toBe(true);
        });

        it("setter updates value", () => {
            const sm = new PetStateMachine({ proactiveHintsEnabled: false });
            sm.proactiveHintsEnabled = true;
            expect(sm.proactiveHintsEnabled).toBe(true);
        });

        it("affects insights-ready transition", () => {
            const sm = new PetStateMachine({
                initialState: "working",
                proactiveHintsEnabled: false,
            });
            // disabled: insights-ready -> idle
            expect(sm.transition("insights-ready")).toBe("idle");
            expect(sm.state).toBe("idle");

            // re-enter working, then enable hints
            sm.forceState("working");
            sm.proactiveHintsEnabled = true;
            // enabled: insights-ready -> nudge
            expect(sm.transition("insights-ready")).toBe("nudge");
        });
    });

    describe("listener", () => {
        it("fires on transition with (prev, next) args", () => {
            const transitions: Array<[string, string]> = [];
            const sm = new PetStateMachine({
                initialState: "idle",
                onTransition: (prev, next) => transitions.push([prev, next]),
            });
            sm.transition("long-idle");
            expect(transitions).toEqual([["idle", "resting"]]);
        });

        it("does not fire when state unchanged", () => {
            const transitions: Array<[string, string]> = [];
            const sm = new PetStateMachine({
                initialState: "idle",
                onTransition: (prev, next) => transitions.push([prev, next]),
            });
            sm.transition("note-activity"); // idle + note-activity -> idle (no change)
            expect(transitions).toEqual([]);
        });
    });
});

describe("PetView locale labels", () => {
    it("resolves English aria-label when the Pagelet UI locale is en", () => {
        expect(getPetAriaLabel("en")).toBe("Pagelet assistant");
    });

    it("resolves Chinese aria-label when the Pagelet UI locale is zh", () => {
        expect(getPetAriaLabel("zh")).toBe("拾页助手");
    });

    it("resolves task-specific aria-label while working", () => {
        expect(getPetAriaLabel("en", "working", "connection")).toBe("Pagelet assistant: discovering connections");
        expect(getPetAriaLabel("zh", "working", "summary")).toBe("拾页助手: 正在准备回顾");
    });

});

describe("PetView state transition cues", () => {
    type PetCueFixture = Pick<MountedHoldMenuFixture, "doc" | "view" | "root"> & {
        container: HoldMenuFakeElement;
    };

    function withPetCueView(
        initialState: "idle" | "resting" | "working" | "nudge",
        run: (fixture: PetCueFixture) => void,
        options: { onNudgeVisible?: () => void } = {},
    ): void {
        withHoldMenuDocument((doc) => {
            const view = new PetView({
                initialState,
                callbacks: {
                    onToggleBubble: jest.fn(),
                    ...options,
                },
                getLocale: () => "en",
            });
            try {
                const container = doc.createElement();
                doc.body.appendChild(container);
                view.mount(container as unknown as HTMLElement);
                run({ doc, view, container, root: container.children[0] });
            } finally {
                view.destroy();
            }
        });
    }

    function dispatchCueEnd(
        root: HoldMenuFakeElement,
        cue: string,
        target = root,
    ): void {
        root.dispatch("animationend", {
            animationName: `pa-pagelet-cue-${cue}`,
            target: target as unknown as EventTarget,
        });
    }

    it("plays finite desktop cues and does not replay task changes", () => {
        withPetCueView("resting", ({ doc, view, root }) => {
            expect(root.classList.contains("pa-pagelet-pet--continuous")).toBe(false);
            for (const [event, cue] of [["note-activity", "wake"], ["long-idle", "rest"]] as const) {
                view.stateMachine.transition(event);
                expect(root.getAttribute("data-pet-cue")).toBe(cue);
                dispatchCueEnd(root, cue);
                expect(root.getAttribute("data-pet-cue")).toBeNull();
            }
            view.stateMachine.transition("analysis-start");
            expect(root.getAttribute("data-pet-cue")).toBe("working");
            dispatchCueEnd(root, "working", doc.createElement());
            expect(root.getAttribute("data-pet-cue")).toBe("working");
            const lastDot = doc.createElement();
            lastDot.className = "pa-pagelet-pet-dot-3";
            dispatchCueEnd(root, "working", lastDot);
            expect(root.getAttribute("data-pet-cue")).toBeNull();
            view.setTaskKind("summary");
            view.setTaskKind("background");
            expect(root.getAttribute("data-pet-cue")).toBeNull();
        });
    });

    it("requires explicit nudge playback and clears interrupted cues", () => {
        const onStart = jest.fn(() => undefined);
        withPetCueView("working", ({ doc, view, container, root }) => {
            view.stateMachine.proactiveHintsEnabled = true;
            view.stateMachine.transition("insights-ready");
            expect(view.state).toBe("nudge");
            expect(root.getAttribute("data-pet-cue")).toBeNull();
            view.playNudgeCue("legacy", onStart);
            expect(root.getAttribute("data-pet-cue")).toBe("nudge");
            view.stateMachine.transition("user-interact");
            view.stateMachine.transition("long-idle");
            expect(root.getAttribute("data-pet-cue")).toBe("rest");
            expect(onStart).not.toHaveBeenCalled();
            doc.hidden = true;
            doc.dispatch("visibilitychange", doc.body);
            expect(root.getAttribute("data-pet-cue")).toBeNull();
            doc.hidden = false;
            view.unmount();
            expect(root.getAttribute("data-pet-cue")).toBeNull();
            view.mount(container as unknown as HTMLElement);
            expect(container.children[0].getAttribute("data-pet-cue")).toBeNull();
            expect(onStart).not.toHaveBeenCalled();
        });
        jest.useFakeTimers();
        withPetCueView("resting", ({ view, root }) => {
            view.stateMachine.transition("note-activity");
            view.openActionRing();
            expect(view.actionRingOpen).toBe(true);
            expect(root.getAttribute("data-pet-cue")).toBeNull();
            view.closeActionRing(false, "passive");
            view.stateMachine.transition("long-idle");
            expect(root.getAttribute("data-pet-cue")).toBe("rest");
            view.flashError(100);
            expect(root.getAttribute("data-state")).toBe("error");
            expect(root.getAttribute("data-pet-cue")).toBeNull();
        });
    });

    it("starts keyed nudge callbacks only on matching animationstart", () => {
        withPetCueView("working", ({ container, view, root }) => {
            view.stateMachine.proactiveHintsEnabled = true;
            view.stateMachine.transition("insights-ready");
            const onStart = jest.fn(() => undefined);

            view.playNudgeCue("a", onStart);
            const dot = root.children[0].children[0];
            view.playNudgeCue("a", onStart);
            expect(root.children[0].children[0]).toBe(dot);
            expect(root.getAttribute("data-pet-cue")).toBe("nudge");
            expect(onStart).not.toHaveBeenCalled();

            dot.dispatch("animationstart", { animationName: "pa-pagelet-cue-working" });
            expect(onStart).not.toHaveBeenCalled();

            view.stateMachine.transition("analysis-start");
            expect(root.getAttribute("data-pet-cue")).toBe("working");
            view.unmount();
            expect(root.getAttribute("data-pet-cue")).toBeNull();
            expect(onStart).not.toHaveBeenCalled();

            view.mount(container as unknown as HTMLElement);
            view.stateMachine.transition("insights-ready");
            const retryRoot = container.children[0];
            view.playNudgeCue("a", onStart);
            const retryDot = retryRoot.children[0].children[0];
            retryDot.dispatch("animationstart", { animationName: "pa-pagelet-cue-nudge" });
            expect(onStart).toHaveBeenCalledTimes(1);
            expect(retryRoot.getAttribute("data-pet-cue")).toBe("nudge");
        });
    });

    it("replaces active nudge animations when the key changes", () => {
        withPetCueView("working", ({ view, root }) => {
            view.stateMachine.proactiveHintsEnabled = true;
            view.stateMachine.transition("insights-ready");
            const onAStart = jest.fn(() => undefined);
            const onBStart = jest.fn(() => undefined);

            view.playNudgeCue("a", onAStart);
            const trigger = root.children[0];
            const dotA = trigger.children[0];
            dotA.dispatch("animationstart", { animationName: "pa-pagelet-cue-nudge" });
            expect(onAStart).toHaveBeenCalledTimes(1);

            view.playNudgeCue("b", onBStart);
            const dotB = trigger.children[0];
            expect(dotB).not.toBe(dotA);
            expect(trigger.children).not.toContain(dotA);
            dotA.dispatch("animationend", { animationName: "pa-pagelet-cue-nudge" });
            expect(root.getAttribute("data-pet-cue")).toBe("nudge");
            expect(onBStart).not.toHaveBeenCalled();

            dotB.dispatch("animationstart", { animationName: "pa-pagelet-cue-nudge" });
            expect(onBStart).toHaveBeenCalledTimes(1);
            view.cancelStaleNudgeCue("b");
            expect(onBStart).toHaveBeenCalledTimes(1);
            expect(root.getAttribute("data-pet-cue")).toBe("nudge");
            dotB.dispatch("animationend", { animationName: "pa-pagelet-cue-nudge" });
            expect(root.getAttribute("data-pet-cue")).toBeNull();
            expect(onAStart).toHaveBeenCalledTimes(1);
            const onCStart = jest.fn(() => undefined);
            view.playNudgeCue("c", onCStart);
            view.cancelStaleNudgeCue("b");
            expect(root.getAttribute("data-pet-cue")).toBeNull();
            trigger.children[0].dispatch(
                "animationstart",
                { animationName: "pa-pagelet-cue-nudge" },
            );
            expect(onCStart).not.toHaveBeenCalled();
        });
    });

    it("waits for visibility before playing or reconciling a nudge", () => {
        const onNudgeVisible = jest.fn(() => undefined);
        const onStart = jest.fn(() => undefined);
        withPetCueView(
            "working",
            ({ doc, view, root }) => {
                view.stateMachine.proactiveHintsEnabled = true;
                doc.hidden = true;
                doc.dispatch("visibilitychange", doc.body);
                view.stateMachine.transition("insights-ready");

                view.playNudgeCue("hidden", onStart);
                expect(root.getAttribute("data-pet-cue")).toBeNull();
                expect(onStart).not.toHaveBeenCalled();
                expect(onNudgeVisible).not.toHaveBeenCalled();

                doc.hidden = false;
                doc.dispatch("visibilitychange", doc.body);
                expect(onNudgeVisible).toHaveBeenCalledTimes(1);
                expect(root.getAttribute("data-pet-cue")).toBeNull();

                view.playNudgeCue("hidden", onStart);
                root.children[0].children[0].dispatch(
                    "animationstart",
                    { animationName: "pa-pagelet-cue-nudge" },
                );
                expect(root.getAttribute("data-pet-cue")).toBe("nudge");
                expect(onStart).toHaveBeenCalledTimes(1);
            },
            { onNudgeVisible },
        );
    });

    it("rebinds nudge visibility cleanup across window migration", () => {
        withPetCueView("working", ({ doc, view, root }) => {
            view.stateMachine.proactiveHintsEnabled = true;
            view.stateMachine.transition("insights-ready");
            const newDoc = new HoldMenuFakeDocument();

            expect(doc.listenerCount("visibilitychange")).toBe(1);
            root.migrateToDocument(newDoc);
            expect(doc.listenerCount("visibilitychange")).toBe(0);
            expect(newDoc.listenerCount("visibilitychange")).toBe(1);

            const onStart = jest.fn(() => undefined);
            view.playNudgeCue("migrated", onStart);
            doc.hidden = true;
            doc.dispatch("visibilitychange", doc.body);
            expect(root.getAttribute("data-pet-cue")).toBe("nudge");
            newDoc.hidden = true;
            newDoc.dispatch("visibilitychange", newDoc.body);
            expect(root.getAttribute("data-pet-cue")).toBeNull();
            expect(onStart).not.toHaveBeenCalled();

            view.unmount();
            expect(doc.listenerCount("visibilitychange")).toBe(0);
            expect(newDoc.listenerCount("visibilitychange")).toBe(0);
            expect(root.windowMigratedListenerCount).toBe(0);
        });
    });

    it.each([
        ["phone", true, false],
        ["Android", false, true],
    ] as const)("keeps %s artwork on continuous animations", (_label, isPhone, isAndroidApp) => {
        const platform = Platform as unknown as { isPhone: boolean; isAndroidApp: boolean | undefined };
        const { isPhone: originalPhone, isAndroidApp: originalAndroid } = platform;
        try {
            platform.isPhone = isPhone;
            platform.isAndroidApp = isAndroidApp;
            withPetCueView("resting", ({ view, root }) => {
                expect(root.classList.contains("pa-pagelet-pet--continuous")).toBe(true);
                view.stateMachine.transition("note-activity");
                expect(root.getAttribute("data-pet-cue")).toBeNull();
            });
        } finally {
            [platform.isPhone, platform.isAndroidApp] = [originalPhone, originalAndroid];
        }
    });
});

describe("PetView task kind", () => {
    it("keeps the native Pet trigger and Action Ring as non-nested siblings", () => {
        withMountedHoldMenu(({ root, trigger, menu }) => {
            expect(root.getAttribute("role")).toBeNull();
            expect(trigger.getAttribute("type")).toBe("button");
            expect(trigger.getAttribute("aria-controls")).toBe(menu.id);
            expect(trigger.getAttribute("aria-expanded")).toBe("true");
            expect(trigger.contains(menu as unknown as Node)).toBe(false);
            expect(root.children).toEqual(expect.arrayContaining([trigger, menu]));
        });
    });

    it("defaults to review and can switch task kind before mounting", () => {
        const view = new PetView({
            callbacks: { onToggleBubble: () => undefined },
        });

        expect(view.taskKind).toBe("review");

        view.setTaskKind("summary");

        expect(view.taskKind).toBe("summary");
    });

    it("marks hold triggered from the hold path without calling the bubble callback", () => {
        jest.useFakeTimers();
        type PetViewCaptureInternals = {
            _quickCaptureHoldTriggered: boolean;
        };
        const onToggleBubble = jest.fn();
        const onQuickCaptureOpen = jest.fn();
        const view = new PetView({
            callbacks: { onToggleBubble, onQuickCaptureOpen },
            getLocale: () => "en",
        });
        const internals = view as unknown as PetViewCaptureInternals;

        startPointerHold(view);
        jest.advanceTimersByTime(520);

        expect(internals._quickCaptureHoldTriggered).toBe(true);
        expect(onToggleBubble).not.toHaveBeenCalled();
    });

    it("routes every hold-menu button to its exact callback without toggling Bubble", () => {
        jest.useFakeTimers();
        withHoldMenuDocument(() => {
            const onToggleBubble = jest.fn();
            const callbacks = [jest.fn(), jest.fn(), jest.fn()];
            const view = new PetView({
                callbacks: {
                    onToggleBubble,
                    onQuickCaptureOpen: callbacks[0],
                    onReviewCurrentNote: callbacks[1],
                    onDiscoverConnections: callbacks[2],
                },
                getLocale: () => "en",
            });
            const root = new HoldMenuFakeElement();
            const internals = view as unknown as {
                _rootEl: HTMLElement | null;
            };
            internals._rootEl = root as unknown as HTMLElement;

            for (let index = 0; index < callbacks.length; index += 1) {
                startPointerHold(view);
                jest.advanceTimersByTime(520);
                const menu = root.children.find((child) => child.className === "pa-pagelet-action-ring");
                expect(menu?.children.map((item) => item.getAttribute("aria-label"))).toEqual([
                    "Capture",
                    "Review",
                    "Discover",
                    "Share as card",
                ]);

                menu?.children[index]?.dispatch("click");

                expect(callbacks[index]).toHaveBeenCalledTimes(1);
                expect(onToggleBubble).not.toHaveBeenCalled();
                expect(root.children).toHaveLength(0);
            }

            view.unmount();
        });
    });

    it("routes menu-origin touch events to target callback without toggling Pet root", () => {
        jest.useFakeTimers();
        withHoldMenuDocument(() => {
            const onToggleBubble = jest.fn();
            const onCapture = jest.fn();
            const onReview = jest.fn();
            const onDiscover = jest.fn();
            const view = new PetView({
                callbacks: {
                    onToggleBubble,
                    onQuickCaptureOpen: onCapture,
                    onReviewCurrentNote: onReview,
                    onDiscoverConnections: onDiscover,
                },
                getLocale: () => "en",
            });
            const root = new HoldMenuFakeElement();
            const internals = view as unknown as {
                _rootEl: HTMLElement | null;
            };
            internals._rootEl = root as unknown as HTMLElement;

            const allCallbacks = [onCapture, onReview, onDiscover];
            for (let index = 0; index < allCallbacks.length; index += 1) {
                onToggleBubble.mockClear();
                allCallbacks.forEach((cb) => cb.mockClear());

                startPointerHold(view);
                jest.advanceTimersByTime(520);
                const menu = root.children.find((child) => child.className === "pa-pagelet-action-ring");
                const btn = menu?.children[index];
                expect(btn).toBeDefined();

                const touch = { clientX: 100, clientY: 200 };
                btn!.dispatch("touchstart", { touches: [touch] } as never);
                btn!.dispatch("touchend", {
                    touches: [],
                    changedTouches: [touch],
                } as never);

                expect(allCallbacks[index]).toHaveBeenCalledTimes(1);
                expect(onToggleBubble).not.toHaveBeenCalled();
                expect(root.children.filter((c) => c.className === "pa-pagelet-action-ring")).toHaveLength(0);
            }
            view.unmount();
        });
    });

    it("prevents duplicate callback when synthetic click follows touch on menu item", () => {
        jest.useFakeTimers();
        withHoldMenuDocument(() => {
            const onToggleBubble = jest.fn();
            const onCapture = jest.fn();
            const view = new PetView({
                callbacks: {
                    onToggleBubble,
                    onQuickCaptureOpen: onCapture,
                },
                getLocale: () => "en",
            });
            const root = new HoldMenuFakeElement();
            const internals = view as unknown as {
                _rootEl: HTMLElement | null;
            };
            internals._rootEl = root as unknown as HTMLElement;

            startPointerHold(view);
            jest.advanceTimersByTime(520);
            const menu = root.children.find((child) => child.className === "pa-pagelet-action-ring");
            const btn = menu?.children[0];

            const touch = { clientX: 100, clientY: 200 };
            btn!.dispatch("touchstart", { touches: [touch] } as never);
            btn!.dispatch("touchend", { touches: [], changedTouches: [touch] } as never);
            btn!.dispatch("click");

            expect(onCapture).toHaveBeenCalledTimes(1);
            expect(onToggleBubble).not.toHaveBeenCalled();
            view.unmount();
        });
    });

    it("cancels menu item callback on touchcancel", () => {
        jest.useFakeTimers();
        withHoldMenuDocument(() => {
            const onCapture = jest.fn();
            const onToggleBubble = jest.fn();
            const view = new PetView({
                callbacks: { onToggleBubble, onQuickCaptureOpen: onCapture },
                getLocale: () => "en",
            });
            const root = new HoldMenuFakeElement();
            const internals = view as unknown as {
                _rootEl: HTMLElement | null;
            };
            internals._rootEl = root as unknown as HTMLElement;

            startPointerHold(view);
            jest.advanceTimersByTime(520);
            const btn = root.children
                .find((c) => c.className === "pa-pagelet-action-ring")
                ?.children[0];

            btn!.dispatch("touchstart", { touches: [{ clientX: 0, clientY: 0 }] } as never);
            btn!.dispatch("touchcancel");

            expect(onCapture).not.toHaveBeenCalled();
            expect(onToggleBubble).not.toHaveBeenCalled();
            view.unmount();
        });
    });

    it("cancels menu item callback on movement exceeding 12px", () => {
        jest.useFakeTimers();
        withHoldMenuDocument(() => {
            const onCapture = jest.fn();
            const onToggleBubble = jest.fn();
            const view = new PetView({
                callbacks: { onToggleBubble, onQuickCaptureOpen: onCapture },
                getLocale: () => "en",
            });
            const root = new HoldMenuFakeElement();
            const internals = view as unknown as {
                _rootEl: HTMLElement | null;
            };
            internals._rootEl = root as unknown as HTMLElement;

            startPointerHold(view);
            jest.advanceTimersByTime(520);
            const btn = root.children
                .find((c) => c.className === "pa-pagelet-action-ring")
                ?.children[0];

            const start = { clientX: 100, clientY: 100 };
            btn!.dispatch("touchstart", { touches: [start] } as never);
            btn!.dispatch("touchend", {
                touches: [],
                changedTouches: [{ clientX: 115, clientY: 100 }],
            } as never);

            expect(onCapture).not.toHaveBeenCalled();
            expect(onToggleBubble).not.toHaveBeenCalled();
            view.unmount();
        });
    });

    it("executes menu item callback via keyboard Enter without Pet root toggle", () => {
        jest.useFakeTimers();
        withHoldMenuDocument(() => {
            const onCapture = jest.fn();
            const onToggleBubble = jest.fn();
            const view = new PetView({
                callbacks: { onToggleBubble, onQuickCaptureOpen: onCapture },
                getLocale: () => "en",
            });
            const root = new HoldMenuFakeElement();
            const internals = view as unknown as {
                _rootEl: HTMLElement | null;
            };
            internals._rootEl = root as unknown as HTMLElement;

            startPointerHold(view);
            jest.advanceTimersByTime(520);
            const btn = root.children
                .find((c) => c.className === "pa-pagelet-action-ring")
                ?.children[0];

            btn!.dispatch("keydown", { key: "Enter" } as never);

            expect(onCapture).toHaveBeenCalledTimes(1);
            expect(onToggleBubble).not.toHaveBeenCalled();
            view.unmount();
        });
    });

    it("clears a pending or visible hold menu when unmounted between leaves", () => {
        jest.useFakeTimers();
        withHoldMenuDocument((doc) => {
            const view = new PetView({
                callbacks: {
                    onToggleBubble: jest.fn(),
                    onQuickCaptureOpen: jest.fn(),
                    onReviewCurrentNote: jest.fn(),
                    onDiscoverConnections: jest.fn(),
                },
            });
            const firstRoot = new HoldMenuFakeElement();
            const internals = view as unknown as {
                _rootEl: HTMLElement | null;
                _quickCaptureHoldTriggered: boolean;
            };
            internals._rootEl = firstRoot as unknown as HTMLElement;

            startPointerHold(view);
            jest.advanceTimersByTime(519);
            view.unmount();

            const nextRoot = new HoldMenuFakeElement();
            internals._rootEl = nextRoot as unknown as HTMLElement;
            jest.advanceTimersByTime(1);
            expect(nextRoot.children).toHaveLength(0);
            expect(internals._quickCaptureHoldTriggered).toBe(false);
            expect(jest.getTimerCount()).toBe(0);

            startPointerHold(view);
            jest.advanceTimersByTime(520);
            expect(nextRoot.children).toHaveLength(1);
            // The unmounted legacy seam has no pointerup. Both the active
            // gesture guard and the visible Ring outside listener must exist
            // until teardown.
            expect(doc.listenerCount("pointerdown")).toBe(2);

            view.unmount();

            expect(nextRoot.children).toHaveLength(0);
            expect(doc.listenerCount("pointerdown")).toBe(0);
            expect(internals._quickCaptureHoldTriggered).toBe(false);
            expect(jest.getTimerCount()).toBe(0);
        });
    });
});

describe("PetView hold-menu input boundary", () => {
    const expectNoAction = (fixture: MountedHoldMenuFixture): void => {
        fixture.targetCallbacks.forEach((callback) => expect(callback).not.toHaveBeenCalled());
        expect(fixture.onToggleBubble).not.toHaveBeenCalled();
    };
    const expectNoGlobalTouchTracking = (doc: HoldMenuFakeDocument): void => {
        expect(doc.listenerCount("touchstart")).toBe(0);
        expect(doc.listenerCount("touchmove")).toBe(0);
        expect(doc.listenerCount("touchend")).toBe(0);
        expect(doc.listenerCount("touchcancel")).toBe(0);
    };

    it("fails closed when a menu touch starts with more than one finger", () => {
        withMountedHoldMenu((fixture) => {
            const first = { clientX: 100, clientY: 100 };
            const second = { clientX: 120, clientY: 100 };
            const capture = fixture.items[0];

            capture.dispatch("touchstart", { touches: [first, second] } as never);
            capture.dispatch("touchend", { touches: [], changedTouches: [first] } as never);
            capture.dispatch("click");

            expectNoAction(fixture);
            expect(fixture.root.children).toContain(fixture.menu);
            expectNoGlobalTouchTracking(fixture.doc);
        });
    });

    it("keeps a cancelled menu touch invalid through touchend and synthetic click", () => {
        withMountedHoldMenu((fixture) => {
            const touch = { clientX: 100, clientY: 100 };
            const capture = fixture.items[0];

            capture.dispatch("touchstart", { touches: [touch] } as never);
            capture.dispatch("touchcancel");
            capture.dispatch("touchend", { touches: [], changedTouches: [touch] } as never);
            capture.dispatch("click");

            expectNoAction(fixture);
            expect(fixture.root.children).toContain(fixture.menu);
            expectNoGlobalTouchTracking(fixture.doc);
        });
    });

    it("fails closed after the touch trajectory crosses 12px even if it returns before touchend", () => {
        withMountedHoldMenu((fixture) => {
            const capture = fixture.items[0];
            const start = { clientX: 100, clientY: 100 };
            const outsideThreshold = { clientX: 113, clientY: 100 };
            const returnedInside = { clientX: 101, clientY: 100 };

            capture.dispatch("touchstart", {
                touches: [start],
            } as never);
            capture.dispatch("touchmove", {
                touches: [outsideThreshold],
            } as never);
            capture.dispatch("touchmove", {
                touches: [returnedInside],
            } as never);
            capture.dispatch("touchend", {
                touches: [],
                changedTouches: [returnedInside],
            } as never);
            capture.dispatch("click");

            expectNoAction(fixture);
            expect(fixture.root.children).toContain(fixture.menu);
        });
    });

    it("fails closed when a second finger appears during the touch trajectory", () => {
        withMountedHoldMenu((fixture) => {
            const capture = fixture.items[0];
            const first = { clientX: 100, clientY: 100 };
            const second = { clientX: 104, clientY: 100 };

            capture.dispatch("touchstart", { touches: [first] } as never);
            capture.dispatch("touchmove", { touches: [first, second] } as never);
            capture.dispatch("touchmove", { touches: [first] } as never);
            capture.dispatch("touchend", { touches: [], changedTouches: [first] } as never);
            capture.dispatch("click");

            expectNoAction(fixture);
            expect(fixture.root.children).toContain(fixture.menu);
        });
    });

    it("fails closed when a second finger lands on another menu item", () => {
        withMountedHoldMenu((fixture) => {
            const capture = fixture.items[0];
            const review = fixture.items[1];
            const first = { clientX: 100, clientY: 100 };
            const second = { clientX: 104, clientY: 100 };

            capture.dispatch("touchstart", { touches: [first] } as never);
            review.dispatch("touchstart", { touches: [first, second] } as never);
            review.dispatch("touchend", { touches: [first], changedTouches: [second] } as never);
            capture.dispatch("touchend", { touches: [], changedTouches: [first] } as never);
            capture.dispatch("click");

            expectNoAction(fixture);
            expect(fixture.root.children).toContain(fixture.menu);
            expectNoGlobalTouchTracking(fixture.doc);
        });
    });

    it("executes an all-within-threshold touch trajectory exactly once", () => {
        withMountedHoldMenu((fixture) => {
            const capture = fixture.items[0];
            const start = { clientX: 100, clientY: 100 };
            const moved = { clientX: 106, clientY: 106 };
            const end = { clientX: 108, clientY: 104 };

            capture.dispatch("touchstart", { touches: [start] } as never);
            capture.dispatch("touchmove", { touches: [moved] } as never);
            capture.dispatch("touchend", { touches: [], changedTouches: [end] } as never);
            capture.dispatch("click");

            expect(fixture.targetCallbacks[0]).toHaveBeenCalledTimes(1);
            expect(fixture.targetCallbacks[1]).not.toHaveBeenCalled();
            expect(fixture.targetCallbacks[2]).not.toHaveBeenCalled();
            expect(fixture.onToggleBubble).not.toHaveBeenCalled();
            expect(fixture.root.children).not.toContain(fixture.menu);
        });
    });

    it("executes a focused menu item once on Space without toggling the Pet root", () => {
        withMountedHoldMenu((fixture) => {
            const keydown = fixture.items[0].dispatch("keydown", { key: " " });
            fixture.items[0].dispatch("click");

            expect(keydown.defaultPrevented).toBe(true);
            expect(fixture.targetCallbacks[0]).toHaveBeenCalledTimes(1);
            expect(fixture.targetCallbacks[1]).not.toHaveBeenCalled();
            expect(fixture.targetCallbacks[2]).not.toHaveBeenCalled();
            expect(fixture.onToggleBubble).not.toHaveBeenCalled();
            expect(fixture.root.children).not.toContain(fixture.menu);
        });
    });

    it("pauses dismissal while focused and dismisses 3s after focus leaves", () => {
        withMountedHoldMenu((fixture) => {
            jest.advanceTimersByTime(6000);
            expect(fixture.root.children).toContain(fixture.menu);

            const outside = fixture.doc.createElement();
            outside.focus();
            fixture.items[0].dispatch("focusout", { relatedTarget: outside } as never);
            jest.advanceTimersByTime(2999);
            expect(fixture.root.children).toContain(fixture.menu);
            expect(fixture.doc.listenerCount("pointerdown")).toBe(1);

            jest.advanceTimersByTime(1);

            expect(fixture.root.children).not.toContain(fixture.menu);
            expect(fixture.doc.listenerCount("pointerdown")).toBe(0);
            expectNoAction(fixture);
            expect(jest.getTimerCount()).toBe(0);
        });
    });

    it("dismisses on an outside pointer without executing any action", () => {
        withMountedHoldMenu((fixture) => {
            const outside = fixture.doc.createElement();

            fixture.items[0].dispatch("touchstart", {
                touches: [{ clientX: 100, clientY: 100 }],
            } as never);
            expect(fixture.doc.listenerCount("touchstart")).toBe(1);

            fixture.doc.dispatch("pointerdown", outside);
            outside.focus();
            jest.advanceTimersByTime(0);

            expect(fixture.root.children).not.toContain(fixture.menu);
            expect(fixture.doc.listenerCount("pointerdown")).toBe(0);
            expectNoGlobalTouchTracking(fixture.doc);
            expectNoAction(fixture);
            expect(fixture.doc.activeElement).toBe(fixture.trigger);
            expect(jest.getTimerCount()).toBe(0);
        });
    });

    it("cleans active global touch tracking when destroyed", () => {
        withMountedHoldMenu((fixture) => {
            fixture.items[0].dispatch("touchstart", {
                touches: [{ clientX: 100, clientY: 100 }],
            } as never);
            expect(fixture.doc.listenerCount("touchstart")).toBe(1);

            fixture.view.destroy();

            expectNoGlobalTouchTracking(fixture.doc);
            expect(fixture.root.children).not.toContain(fixture.menu);
            expectNoAction(fixture);
        });
    });
});

describe("PetView touch suppression", () => {
    type PetViewInternals = {
        _handleTouchend: (e: Pick<TouchEvent, "preventDefault">) => void;
        _handleClick: () => void;
    };

    function createView(onToggleBubble = jest.fn()): PetView {
        return new PetView({
            callbacks: { onToggleBubble },
        });
    }

    it("keeps click suppression active for 400ms after the most recent touchend", () => {
        jest.useFakeTimers();
        const onToggleBubble = jest.fn();
        const view = createView(onToggleBubble);
        const internals = view as unknown as PetViewInternals;
        const touch = { preventDefault: jest.fn() };

        internals._handleTouchend(touch);
        jest.advanceTimersByTime(300);
        internals._handleTouchend(touch);
        jest.advanceTimersByTime(399);

        internals._handleClick();
        expect(onToggleBubble).not.toHaveBeenCalled();

        jest.advanceTimersByTime(1);
        internals._handleClick();
        expect(onToggleBubble).toHaveBeenCalledTimes(1);
    });

    it("clears pending touch suppression timers on destroy", () => {
        jest.useFakeTimers();
        const view = createView();
        const internals = view as unknown as PetViewInternals;

        internals._handleTouchend({ preventDefault: jest.fn() });
        expect(jest.getTimerCount()).toBe(1);

        view.destroy();

        expect(jest.getTimerCount()).toBe(0);
    });

    it("cancels an in-progress hold when the platform cancels the touch", () => {
        jest.useFakeTimers();
        type PetViewHoldInternals = {
            _handleTouchcancel: () => void;
            _quickCaptureHoldTriggered: boolean;
        };
        const view = new PetView({
            callbacks: {
                onToggleBubble: jest.fn(),
                onQuickCaptureOpen: jest.fn(),
            },
        });
        const internals = view as unknown as PetViewHoldInternals;

        startPointerHold(view);
        internals._handleTouchcancel();
        jest.advanceTimersByTime(520);

        expect(internals._quickCaptureHoldTriggered).toBe(false);
        expect(jest.getTimerCount()).toBe(0);
    });
});

describe("PetView mobile toolbar mounting", () => {
    function makeMountFixture(options: {
        mobile: boolean;
        width: number;
        height: number;
        toolbar: boolean;
    }) {
        const sidebarToggle = { parentElement: null as unknown };
        const toolbarLeft = {
            querySelector: jest.fn((selector: string) => (
                selector === ".sidebar-toggle-button.mod-left" ? sidebarToggle : null
            )),
        };
        sidebarToggle.parentElement = toolbarLeft;
        const leafContent = {
            querySelector: jest.fn((selector: string) => (
                options.toolbar && selector === ".view-header-left" ? toolbarLeft : null
            )),
        };
        const ownerDocument = {
            body: {
                classList: {
                    contains: (className: string) => options.mobile && className === "is-mobile",
                },
            },
            documentElement: {
                clientWidth: options.width,
                clientHeight: options.height,
            },
            defaultView: {
                innerWidth: options.width,
                innerHeight: options.height,
            },
        };
        const containerEl = {
            ownerDocument,
            closest: jest.fn((selector: string) => (
                selector === ".workspace-leaf-content" ? leafContent : null
            )),
        };
        return {
            containerEl: containerEl as unknown as HTMLElement,
            leafContent: leafContent as unknown as HTMLElement,
            toolbarLeft: toolbarLeft as unknown as HTMLElement,
            sidebarToggle: sidebarToggle as unknown as HTMLElement,
        };
    }

    it("anchors a phone pet beside the current Markdown leaf sidebar toggle", () => {
        const fixture = makeMountFixture({ mobile: true, width: 390, height: 844, toolbar: true });

        const target = resolvePetMountTarget(fixture.containerEl);

        expect(target).toEqual({
            mountEl: fixture.toolbarLeft,
            insertAfterEl: fixture.sidebarToggle,
            mobileToolbar: true,
        });
    });

    it("keeps the toolbar anchor when the phone rotates to landscape", () => {
        const fixture = makeMountFixture({ mobile: true, width: 844, height: 390, toolbar: true });

        expect(resolvePetMountTarget(fixture.containerEl).mobileToolbar).toBe(true);
    });

    it("does not treat a narrow iPad split as an iPhone", () => {
        const platform = Platform as unknown as { isDesktop: boolean; isPhone: boolean };
        const originalDesktop = platform.isDesktop;
        const originalPhone = platform.isPhone;
        platform.isDesktop = false;
        platform.isPhone = false;
        const fixture = makeMountFixture({ mobile: true, width: 500, height: 1024, toolbar: true });

        try {
            expect(resolvePetMountTarget(fixture.containerEl).mobileToolbar).toBe(false);
        } finally {
            platform.isDesktop = originalDesktop;
            platform.isPhone = originalPhone;
        }
    });

    it("uses the native phone signal regardless of orientation dimensions", () => {
        const platform = Platform as unknown as { isDesktop: boolean; isPhone: boolean };
        const originalDesktop = platform.isDesktop;
        const originalPhone = platform.isPhone;
        platform.isDesktop = false;
        platform.isPhone = true;
        const fixture = makeMountFixture({ mobile: true, width: 1024, height: 768, toolbar: true });

        try {
            expect(resolvePetMountTarget(fixture.containerEl).mobileToolbar).toBe(true);
        } finally {
            platform.isDesktop = originalDesktop;
            platform.isPhone = originalPhone;
        }
    });

    it("falls back to the current note content instead of document.body", () => {
        const fixture = makeMountFixture({ mobile: true, width: 390, height: 844, toolbar: false });

        expect(resolvePetMountTarget(fixture.containerEl)).toEqual({
            mountEl: fixture.containerEl,
            insertAfterEl: null,
            mobileToolbar: false,
        });
        expect(usesPhoneActionRingLayout(fixture.containerEl.ownerDocument)).toBe(true);
    });

    it("keeps desktop pets in the Markdown content container", () => {
        const fixture = makeMountFixture({ mobile: false, width: 1440, height: 900, toolbar: true });

        expect(resolvePetMountTarget(fixture.containerEl).mountEl).toBe(fixture.containerEl);
    });

    it("inserts toolbar pets after the native left toggle and marks their placement", () => {
        const source = readFileSync("src/pagelet/pet/PetView.ts", "utf8");

        expect(source).toContain('root.classList.add("pa-pagelet-pet--mobile-toolbar")');
        expect(source).toContain("mountEl.insertBefore(root, mountTarget.insertAfterEl.nextSibling)");
    });
});
