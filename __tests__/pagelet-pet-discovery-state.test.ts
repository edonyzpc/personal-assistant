/* Copyright 2023 edonyzpc */

import { describe, expect, it, jest } from "@jest/globals";
import type { App } from "obsidian";
import { installObsidianDocumentHelpers } from "./helpers/obsidian-dom";
import { getNativePetIcon, getNativePetIconKey } from "../src/pagelet/pet/PetNativeIcon";
import { installPetNativeNavbar, type PetNativeNavbarHandle } from "../src/pagelet/pet/PetNativeNavbar";
import { PetView } from "../src/pagelet/pet/PetView";
import { FACES, TASK_MARKS } from "../src/pagelet/pet/PetArtwork";
import type { PetNativeNavbarVisualState } from "../src/pagelet/pet/types";

const { JSDOM } = jest.requireActual<{
    JSDOM: new (html: string, options: { pretendToBeVisual: boolean }) => { window: Window & typeof globalThis };
}>("jsdom");

jest.mock("obsidian", () => ({
    Platform: {
        isDesktop: true,
        isPhone: false,
        isAndroidApp: false,
        isIosApp: false,
    },
    setIcon: jest.fn(),
}));

jest.mock("../src/pagelet/pet/PetNativeNavbar", () => ({
    installPetNativeNavbar: jest.fn(() => null),
}));

type DrawCall = [string, ...unknown[]];

class FakePath2D {
    constructor(readonly path: string) {}
}

Object.defineProperty(globalThis, "Path2D", {
    configurable: true,
    writable: true,
    value: FakePath2D,
});

function makeIconDoc(): { doc: Document; calls: DrawCall[] } {
    const calls: DrawCall[] = [];
    const ctx = {
        globalCompositeOperation: "source-over",
        lineCap: "",
        lineJoin: "",
        lineWidth: 0,
        scale: (...args: number[]) => calls.push(["scale", ...args]),
        stroke: (path: FakePath2D) => calls.push(["stroke", path.path]),
        beginPath: () => calls.push(["beginPath"]),
        arc: (x: number, y: number, r: number) => calls.push(["arc", x, y, r]),
        fill: () => calls.push(["fill"]),
    };
    const canvas = {
        width: 0,
        height: 0,
        getContext: () => ctx,
        toDataURL: () => "data:image/png;base64,QUJD",
    };
    return {
        doc: {
            win: {
                createEl: (tag: string) => {
                    if (tag === "canvas") return canvas;
                    throw new Error(`Unexpected element: ${tag}`);
                },
            },
        } as unknown as Document,
        calls,
    };
}

function badgeArcs(calls: DrawCall[]): DrawCall[] {
    return calls.filter((call) => call[0] === "arc" && call[1] === 18.85);
}

function withPetDom(run: (context: {
    doc: Document;
    win: Window;
    container: HTMLElement;
}) => void): void {
    const dom = new JSDOM(
        '<!doctype html><html><body><div id="container"></div></body></html>',
        { pretendToBeVisual: true },
    );
    const doc = installObsidianDocumentHelpers(dom.window.document);
    const globals = globalThis as typeof globalThis & {
        activeDocument?: Document;
        activeWindow?: Window;
        document?: Document;
        window?: Window;
        HTMLElement?: typeof HTMLElement;
        MutationObserver?: typeof MutationObserver;
    };
    const previous = {
        activeDocument: globals.activeDocument,
        activeWindow: globals.activeWindow,
        document: globals.document,
        window: globals.window,
        HTMLElement: globals.HTMLElement,
        MutationObserver: globals.MutationObserver,
    };
    Object.defineProperty(globals, "activeDocument", {
        configurable: true, writable: true, value: doc,
    });
    Object.defineProperty(globals, "activeWindow", {
        configurable: true, writable: true, value: dom.window,
    });
    Object.defineProperty(globals, "document", {
        configurable: true, writable: true, value: doc,
    });
    Object.defineProperty(globals, "window", {
        configurable: true, writable: true, value: dom.window,
    });
    Object.defineProperty(globals, "HTMLElement", {
        configurable: true, writable: true, value: dom.window.HTMLElement,
    });
    Object.defineProperty(globals, "MutationObserver", {
        configurable: true, writable: true, value: dom.window.MutationObserver,
    });

    try {
        run({
            doc,
            win: dom.window,
            container: doc.getElementById("container") as HTMLElement,
        });
    } finally {
        for (const [key, value] of Object.entries(previous)) {
            if (value === undefined) {
                Reflect.deleteProperty(globals, key);
            } else {
                Object.defineProperty(globals, key, {
                    configurable: true, writable: true, value,
                });
            }
        }
    }
}

describe("Pet discovery state", () => {
    it("renders working and unread together, then keeps unread after work stops", () => {
        withPetDom(({ container }) => {
            const onNudgeVisible = jest.fn();
            const view = new PetView({
                callbacks: { onOpenDetail: jest.fn(), onNudgeVisible },
                getLocale: () => "en",
            });
            try {
                view.mount(container);
                const root = container.firstElementChild as HTMLElement;
                expect(root.getAttribute("data-state")).toBe("idle");
                expect(root.getAttribute("data-discovery-unread")).toBeNull();

                view.setDiscoveryState(true, true);
                // Discovery status leaves the foreground state machine unchanged.
                expect(view.state).toBe("idle");
                expect(root.getAttribute("data-state")).toBe("working");
                expect(root.getAttribute("data-task")).toBe("discovery");
                expect(root.getAttribute("data-discovery-working")).toBe("true");
                expect(root.getAttribute("data-discovery-unread")).toBe("true");
                expect(root.querySelector(".pa-pagelet-pet-notification")).not.toBeNull();
                expect(view.taskKind).toBe("discovery");
                expect(root.querySelector(".pa-pagelet-pet-svg-wrap")?.getAttribute("aria-label"))
                    .toBe("Pagelet assistant: discovering insights and connections");

                view.setDiscoveryState(false, true);
                expect(view.state).toBe("idle");
                expect(root.getAttribute("data-state")).toBe("idle");
                expect(root.getAttribute("data-task")).toBe("review");
                expect(root.getAttribute("data-discovery-working")).toBeNull();
                expect(root.getAttribute("data-discovery-unread")).toBe("true");
                expect(view.taskKind).toBe("review");

                view.setDiscoveryState(false, false);
                expect(root.getAttribute("data-discovery-unread")).toBeNull();
                expect(onNudgeVisible).not.toHaveBeenCalled();
            } finally {
                view.destroy();
            }
        });
    });

    it("applies pending discovery state on mount", () => {
        withPetDom(({ container }) => {
            const view = new PetView({ callbacks: { onOpenDetail: jest.fn() } });
            try {
                view.setDiscoveryState(true, true);
                view.mount(container);
                const root = container.firstElementChild as HTMLElement;
                expect(root.getAttribute("data-state")).toBe("working");
                expect(root.getAttribute("data-task")).toBe("discovery");
                expect(root.getAttribute("data-discovery-working")).toBe("true");
                expect(root.getAttribute("data-discovery-unread")).toBe("true");
            } finally {
                view.destroy();
            }
        });
    });

    it("keeps an externally owned working state", () => {
        withPetDom(({ container }) => {
            const view = new PetView({ callbacks: { onOpenDetail: jest.fn() } });
            try {
                view.mount(container);
                const root = container.firstElementChild as HTMLElement;
                view.setDiscoveryState(true, false);
                expect(root.getAttribute("data-task")).toBe("discovery");
                view.setState("working");
                view.setDiscoveryState(false, true);
                expect(view.state).toBe("working");
                expect(root.getAttribute("data-state")).toBe("working");
                expect(root.getAttribute("data-task")).toBe("review");
                expect(root.getAttribute("data-discovery-working")).toBeNull();
                expect(root.getAttribute("data-discovery-unread")).toBe("true");
            } finally {
                view.destroy();
            }
        });
    });

    it("passes current-note discovery work to the native navbar", () => {
        const install = jest.mocked(installPetNativeNavbar);
        const handle = {
            refreshIcon: jest.fn(),
            playNudgeCue: jest.fn<PetNativeNavbarHandle["playNudgeCue"]>(),
            cancelNudgeCue: jest.fn(),
            destroy: jest.fn(),
        };
        let visual: PetNativeNavbarVisualState | undefined;
        let title = "";
        install.mockImplementation(options => {
            const capture = (): void => {
                visual = options.getVisualState();
                title = options.getTitle();
            };
            handle.refreshIcon.mockImplementation(capture);
            capture();
            return handle;
        });
        try {
            withPetDom(({ container }) => {
                const view = new PetView({
                    app: {} as App,
                    callbacks: { onOpenDetail: jest.fn() },
                    getLocale: () => "en",
                });
                try {
                    view.mount(container);
                    view.setDiscoveryState(true, false);
                    expect(visual).toMatchObject({ state: "working", taskKind: "discovery" });
                    expect(title).toBe("Pagelet assistant: discovering insights and connections");

                    view.setDiscoveryState(false, false);
                    expect(visual).toMatchObject({ state: "idle", taskKind: "review" });
                } finally {
                    view.destroy();
                }
            });
        } finally {
            install.mockReset();
            install.mockReturnValue(null);
        }
    });

    it("routes native nudge playback and retries an interrupted cue", () => {
        const install = jest.mocked(installPetNativeNavbar);
        const handle = {
            refreshIcon: jest.fn(),
            playNudgeCue: jest.fn<PetNativeNavbarHandle["playNudgeCue"]>(),
            cancelNudgeCue: jest.fn(),
            destroy: jest.fn(),
        };
        let interrupted: (() => void) | undefined;
        install.mockImplementation(options => {
            interrupted = options.onNudgeCueInterrupted;
            return handle;
        });
        try {
            withPetDom(({ container }) => {
                const view = new PetView({
                    app: {} as App,
                    callbacks: { onOpenDetail: jest.fn() },
                    getLocale: () => "en",
                });
                try {
                    view.mount(container);
                    view.stateMachine.forceState("nudge");
                    const onStart = jest.fn();
                    handle.cancelNudgeCue.mockClear();

                    view.playNudgeCue("ticket", onStart);
                    expect(handle.playNudgeCue).toHaveBeenCalledTimes(1);
                    expect(onStart).not.toHaveBeenCalled();

                    // An unseen cue releases the key so the coordinator can retry.
                    interrupted?.();
                    expect(handle.cancelNudgeCue).toHaveBeenCalledTimes(1);

                    view.playNudgeCue("ticket", onStart);
                    expect(handle.playNudgeCue).toHaveBeenCalledTimes(2);
                    handle.playNudgeCue.mock.calls[1][0]();
                    expect(onStart).toHaveBeenCalledTimes(1);

                    // The same key is not sent again while it is active.
                    view.playNudgeCue("ticket", onStart);
                    expect(handle.playNudgeCue).toHaveBeenCalledTimes(2);
                    view.cancelStaleNudgeCue("other");
                    expect(handle.cancelNudgeCue).toHaveBeenCalledTimes(2);
                } finally {
                    view.destroy();
                }
            });
        } finally {
            install.mockReset();
            install.mockReturnValue(null);
        }
    });
});

describe("Pet native discovery icon", () => {
    it("draws a static unread badge alongside working and after work stops", () => {
        const working = makeIconDoc();
        getNativePetIcon(working.doc, {
            state: "working", taskKind: "discovery", isError: false, unread: true,
        });
        expect(working.calls).toContainEqual(["arc", 7.7, 10.5, 0.98]);
        expect(working.calls).toContainEqual(["stroke", TASK_MARKS.discovery]);
        expect(badgeArcs(working.calls).map((call) => call[2])).toEqual([3.3, 3.3]);

        const stopped = makeIconDoc();
        getNativePetIcon(stopped.doc, {
            state: "idle", taskKind: "review", isError: false, unread: true,
        });
        expect(stopped.calls).toContainEqual(["stroke", FACES.idle]);
        expect(badgeArcs(stopped.calls).map((call) => call[2])).toEqual([3.3, 3.3]);

        const read = makeIconDoc();
        getNativePetIcon(read.doc, {
            state: "working", taskKind: "summary", isError: false, unread: false,
        });
        expect(badgeArcs(read.calls)).toHaveLength(0);

        const framed = makeIconDoc();
        getNativePetIcon(framed.doc, {
            state: "working", taskKind: "background", isError: false, unread: true,
        }, "dip");
        expect(badgeArcs(framed.calls).map((call) => call[2])).toEqual([3.3, 3.3]);

        const nudge = makeIconDoc();
        getNativePetIcon(nudge.doc, {
            state: "nudge", taskKind: "review", isError: false,
        });
        expect(badgeArcs(nudge.calls)).toHaveLength(2);
    });

    it("includes unread in the native icon cache key", () => {
        const visual: PetNativeNavbarVisualState = {
            state: "working", taskKind: "review", isError: false, unread: true,
        };
        expect(getNativePetIconKey(visual)).toBe("working:review:unread");
        expect(getNativePetIconKey({ ...visual, unread: false })).toBe("working:review");
    });
});
