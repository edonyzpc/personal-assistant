/* Copyright 2023 edonyzpc */

import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { Menu } from "obsidian";
import type { App, MenuPositionDef } from "obsidian";
import { installPetNativeNavbar } from "../src/pagelet/pet/PetNativeNavbar";
import { getNativePetIcon } from "../src/pagelet/pet/PetNativeIcon";
import type {
    PetActionItem,
    PetNativeNavbarVisualState,
} from "../src/pagelet/pet/types";
import type { PetNativeFrame } from "../src/pagelet/pet/PetNativeIcon";

jest.mock("obsidian", () => {
    const { JSDOM } = require("jsdom") as { JSDOM: new () => { window: Window } };
    const doc = new JSDOM().window.document;

    class FakeItem {
        title = "";
        section = "menu";
        shortTitle?: string;
        accessible?: string;
        icon?: string;
        disabled = false;
        callback?: () => void;

        constructor(readonly iconEl: HTMLElement) {}

        setTitle(title: string): this { this.title = title; return this; }
        setIcon(icon: string): this { this.icon = icon; return this; }
        setSection(section: string): this { this.section = section; return this; }
        setQuickTitle(shortTitle: string, accessible?: string): this {
            this.shortTitle = shortTitle;
            this.accessible = accessible;
            return this;
        }
        setDisabled(disabled: boolean): this { this.disabled = disabled; return this; }
        onClick(callback: () => void): this { this.callback = callback; return this; }
    }

    class MockMenu {
        static shown: MockMenu[] = [];
        static useNativeMenu = true;
        static sortMode: "stable" | "unexpected" = "stable";
        static iconElAvailable = true;

        useNativeMenu = MockMenu.useNativeMenu;
        items: Array<FakeItem | null> = [];

        mapItems(): Array<FakeItem | null> { return this.items.slice(); }

        sort(): this {
            const items = this.items.filter((item): item is FakeItem => item !== null);
            items.sort((left, right) => left.section.localeCompare(right.section));
            const quick = items.some((item) => item.section === "quick");
            if (MockMenu.sortMode === "unexpected" && quick) items.reverse();
            this.items = items;
            return this;
        }

        addItem(callback: (item: FakeItem) => void): this {
            const iconEl = doc.createElement("div");
            if (!MockMenu.iconElAvailable) {
                Object.defineProperty(iconEl, "replaceChildren", { value: undefined });
            }
            const item = new FakeItem(iconEl);
            callback(item);
            this.items.push(item);
            return this;
        }

        addSeparator(): this { this.items.push(null); return this; }

        showAtPosition(_position: MenuPositionDef): this {
            this.sort();
            MockMenu.shown.push(this);
            return this;
        }
    }

    return { Menu: MockMenu, Platform: { isIosApp: true, isPhone: true } };
});

jest.mock("../src/pagelet/pet/PetNativeIcon", () => ({
    ...jest.requireActual<typeof import("../src/pagelet/pet/PetNativeIcon")>(
        "../src/pagelet/pet/PetNativeIcon",
    ),
    getNativePetIcon: jest.fn((
        _doc: unknown,
        _visual: PetNativeNavbarVisualState,
        frame?: PetNativeFrame,
    ) => frame === undefined ? "QUJD" : `QUJD:${frame}`),
}));

interface NativeSource {
    el: unknown;
    title: string;
    enabled: boolean;
    onClick: () => void;
    menu: { on: "hold"; show: (position: MenuPositionDef) => void };
}

interface MockMenuItem {
    title: string;
    shortTitle?: string;
    accessible?: string;
    icon?: string;
    iconEl: HTMLElement;
    callback?: () => void;
}

interface MockMenuInstance {
    items: Array<MockMenuItem | null>;
    sort(): MockMenuInstance;
}

interface MockMenuState {
    shown: MockMenuInstance[];
    useNativeMenu: boolean;
    sortMode: "stable" | "unexpected";
    iconElAvailable: boolean;
}

class FakeClassList {
    private readonly classes = new Set<string>();
    contains(name: string): boolean { return this.classes.has(name); }
    add(name: string): void { this.classes.add(name); }
    remove(name: string): void { this.classes.delete(name); }
}

class FakeRoot {
    readonly classList = new FakeClassList();
    readonly ownerDocument = {
        defaultView: { document: { hidden: false }, setTimeout, clearTimeout },
    };
    connected = true;
    get isConnected(): boolean { return this.connected; }
}

const iconMock = getNativePetIcon as jest.Mock;
const menuState = Menu as unknown as MockMenuState;

function makeFixture(
    isShown = true,
    initialVisual: PetNativeNavbarVisualState = {
        state: "idle", taskKind: "review", isError: false,
    },
) {
    const root = new FakeRoot();
    const visual: PetNativeNavbarVisualState = { ...initialVisual };
    const shortActivation = jest.fn();
    const nudgeInterrupted = jest.fn();
    const action = jest.fn();
    const actions: PetActionItem[] = [{
        action: "capture", icon: "notebook-pen", label: "Capture",
        quickTitle: "Cap", callback: action,
    }];
    const sourceButtons = [{ id: "navbar:quick-switcher" }, { id: "navbar:more" }];
    const chrome = {
        requestPost: jest.fn(),
        isShown: jest.fn(() => isShown),
        getNavbarButtons: jest.fn((...args: unknown[]) => (void args, sourceButtons)),
        getNativeButton: jest.fn((
            id: string, source: NativeSource, { image }: { image: string },
        ) => ({
            id, title: source.title, enabled: source.enabled, menu: "hold", image,
        })),
    };
    const original = chrome.getNavbarButtons;
    const navbar = installPetNativeNavbar({
        app: { nativeChrome: chrome } as unknown as App,
        root: root as unknown as HTMLElement,
        isCurrent: () => root.isConnected,
        getTitle: () => "Pagelet assistant",
        getVisualState: () => visual,
        getActions: () => actions,
        onShortActivation: shortActivation,
        onNudgeCueInterrupted: nudgeInterrupted,
    });
    return {
        navbar, chrome, original, root, sourceButtons, shortActivation,
        action, actions, visual, nudgeInterrupted,
    };
}

function makeQuickActions() {
    const picked = jest.fn((action: string) => {});
    const definitions = [
        ["capture", "notebook-pen", "Capture", "Capture"],
        ["discover", "compass", "Discovery", "Discovery"],
        ["shareCard", "share-2", "Share", "Share"],
    ] as const;
    const actions: PetActionItem[] = definitions.map(([action, icon, label, quickTitle]) => ({
        action, icon, label, quickTitle, callback: () => picked(action),
    }));
    return { actions, picked };
}

function installQuickActions(fixture: ReturnType<typeof makeFixture>) {
    const quick = makeQuickActions();
    fixture.actions.splice(0, fixture.actions.length, ...quick.actions);
    return quick.picked;
}

function lastIconFrame(): PetNativeFrame | undefined {
    const calls = iconMock.mock.calls as Array<
        [unknown, PetNativeNavbarVisualState, PetNativeFrame | undefined]
    >;
    return calls[calls.length - 1]?.[2];
}

beforeEach(() => {
    menuState.shown.length = 0;
    menuState.useNativeMenu = true;
    menuState.sortMode = "stable";
    menuState.iconElAvailable = true;
});

describe("Pet native navbar", () => {
    it("inserts after Search, propagates host errors, and disables stale sources", () => {
        const fixture = makeFixture();
        const args = ["markdown", { type: "hold" }, 5, "extra"];
        const result = fixture.chrome.getNavbarButtons(...args) as { id: string }[];
        expect(result.map((button) => button.id)).toEqual([
            "navbar:quick-switcher", "navbar:pa-pagelet", "navbar:more",
        ]);
        expect(result).not.toBe(fixture.sourceButtons);
        expect(fixture.original.mock.calls[0]).toEqual(args);
        const source = fixture.chrome.getNativeButton.mock.calls[0][1] as NativeSource;
        source.menu.show({ x: 12, y: 34 });
        const menu = menuState.shown[0];
        menu.items[0]?.callback?.();
        source.onClick();
        expect(fixture.action).toHaveBeenCalledTimes(1);
        expect(fixture.shortActivation).toHaveBeenCalledTimes(1);
        const error = new Error("host failure");
        fixture.original.mockImplementationOnce(() => {
            throw error;
        });
        expect(() => fixture.chrome.getNavbarButtons("markdown", {}, 5)).toThrow(error);
        fixture.navbar?.destroy();
        expect(fixture.chrome.getNavbarButtons).toBe(fixture.original);
        source.menu.show({ x: 12, y: 34 });
        menu.items[0]?.callback?.();
        source.onClick();
        expect(fixture.action).toHaveBeenCalledTimes(1);
        expect(fixture.shortActivation).toHaveBeenCalledTimes(1);
        expect(source.enabled).toBe(false);
        expect(source.el).toBeNull();
    });

    it("returns the original list without throwing on plugin-owned failures", () => {
        const fixture = makeFixture();
        iconMock.mockImplementationOnce(() => {
            throw new Error("icon failure");
        });
        expect(fixture.chrome.getNavbarButtons("markdown", {}, 5))
            .toBe(fixture.sourceButtons);
        fixture.chrome.getNativeButton.mockImplementationOnce(() => {
            throw new Error("native button failure");
        });
        expect(fixture.chrome.getNavbarButtons("markdown", {}, 5))
            .toBe(fixture.sourceButtons);
        const source = fixture.chrome.getNativeButton.mock.calls[0][1] as NativeSource;
        source.onClick();
        expect(fixture.shortActivation).not.toHaveBeenCalled();
        expect(fixture.root.classList.contains("pa-pagelet-pet--native-navbar"))
            .toBe(false);
    });

    it("falls back for short calls, missing Search, and full bars", () => {
        const fixture = makeFixture();
        expect(fixture.chrome.getNavbarButtons()).toBe(fixture.sourceButtons);
        fixture.sourceButtons.shift();
        expect(fixture.chrome.getNavbarButtons("markdown", {}, 5))
            .toBe(fixture.sourceButtons);
        fixture.sourceButtons.unshift({ id: "navbar:quick-switcher" });
        expect(fixture.chrome.getNavbarButtons("markdown", {}, 2))
            .toBe(fixture.sourceButtons);
        expect(fixture.root.classList.contains("pa-pagelet-pet--native-navbar"))
            .toBe(false);
    });

    it("does not intercept or request redraw while native chrome is hidden", () => {
        const fixture = makeFixture(false);
        expect(fixture.navbar).not.toBeNull();
        fixture.navbar?.refreshIcon();
        expect(fixture.original).not.toHaveBeenCalled();
        expect(fixture.chrome.requestPost).not.toHaveBeenCalled();
        expect(fixture.chrome.getNavbarButtons("markdown", {}, 5))
            .toBe(fixture.sourceButtons);
    });

    const transitions = [
        {
            from: "resting",
            to: "idle",
            ms: 200,
            frames: [undefined, "blink", undefined] as const,
        },
        {
            from: "idle",
            to: "working",
            ms: 250,
            frames: ["dot0", "dot1", "dot2", "dot0", "dot1", "dot2", undefined] as const,
        },
    ] as const;

    it.each(transitions)("plays once from $from to $to", ({ from, to, ms, frames }) => {
        try {
            jest.useFakeTimers();
            const fixture = makeFixture(true, {
                state: from, taskKind: "review", isError: false,
            });
            fixture.chrome.getNavbarButtons("markdown", {}, 5);
            fixture.chrome.requestPost.mockClear();
            fixture.visual.state = to;
            fixture.navbar?.refreshIcon();
            for (const expected of frames) {
                fixture.chrome.getNavbarButtons("markdown", {}, 5);
                expect(lastIconFrame()).toBe(expected);
                fixture.navbar?.refreshIcon();
                jest.advanceTimersByTime(ms);
            }
            jest.advanceTimersByTime(5000);
            expect(fixture.chrome.requestPost.mock.calls.length).toBe(frames.length);
        } finally {
            jest.useRealTimers();
        }
    });

    it("plays nudge only from playNudgeCue and reports the first shown frame once", () => {
        try {
            jest.useFakeTimers();
            const fixture = makeFixture(true);
            fixture.visual.state = "nudge";
            fixture.navbar?.refreshIcon();
            const onStart = jest.fn();
            fixture.navbar?.playNudgeCue(onStart);

            // No host draw yet: the cue has not been shown.
            expect(onStart).not.toHaveBeenCalled();
            fixture.chrome.getNavbarButtons("markdown", {}, 5);
            expect(lastIconFrame()).toBe("dip");
            expect(onStart).toHaveBeenCalledTimes(1);

            // A state refresh and ordinary redraw never replay the cue.
            fixture.navbar?.refreshIcon();
            fixture.chrome.getNavbarButtons("markdown", {}, 5);
            expect(lastIconFrame()).toBe("dip");
            expect(onStart).toHaveBeenCalledTimes(1);

            jest.advanceTimersByTime(200);
            fixture.chrome.getNavbarButtons("markdown", {}, 5);
            expect(lastIconFrame()).toBe("rise");
            expect(onStart).toHaveBeenCalledTimes(1);

            // Leaving and re-entering nudge through refreshIcon never replays it.
            fixture.visual.state = "idle";
            fixture.navbar?.refreshIcon();
            fixture.chrome.getNavbarButtons("markdown", {}, 5);
            expect(lastIconFrame()).toBeUndefined();
            fixture.visual.state = "nudge";
            fixture.navbar?.refreshIcon();
            fixture.chrome.getNavbarButtons("markdown", {}, 5);
            expect(lastIconFrame()).toBeUndefined();
            expect(onStart).toHaveBeenCalledTimes(1);
        } finally {
            jest.useRealTimers();
        }
    });

    it("drops an unseen nudge and allows a retry after visibility returns", () => {
        try {
            jest.useFakeTimers();
            const fixture = makeFixture(true);
            fixture.chrome.getNavbarButtons("markdown", {}, 5);
            fixture.visual.state = "nudge";
            fixture.navbar?.refreshIcon();
            fixture.root.ownerDocument.defaultView.document.hidden = true;
            const onStart = jest.fn();
            fixture.navbar?.playNudgeCue(onStart);
            expect(onStart).not.toHaveBeenCalled();
            expect(fixture.nudgeInterrupted).toHaveBeenCalledTimes(1);

            fixture.root.ownerDocument.defaultView.document.hidden = false;
            fixture.navbar?.playNudgeCue(onStart);
            fixture.chrome.getNavbarButtons("markdown", {}, 5);
            expect(lastIconFrame()).toBe("dip");
            expect(onStart).toHaveBeenCalledTimes(1);
            expect(fixture.nudgeInterrupted).toHaveBeenCalledTimes(1);
        } finally {
            jest.useRealTimers();
        }
    });

    it("stops working motion on task switch and destroy", () => {
        try {
            jest.useFakeTimers();
            const fixture = makeFixture(true);
            fixture.chrome.getNavbarButtons("markdown", {}, 5);
            fixture.visual.state = "working";
            fixture.navbar?.refreshIcon();
            fixture.chrome.getNavbarButtons("markdown", {}, 5);
            expect(lastIconFrame()).toBe("dot0");

            jest.advanceTimersByTime(250);
            fixture.chrome.getNavbarButtons("markdown", {}, 5);
            expect(lastIconFrame()).toBe("dot1");

            fixture.visual.taskKind = "summary";
            fixture.navbar?.refreshIcon();
            fixture.chrome.getNavbarButtons("markdown", {}, 5);
            expect(lastIconFrame()).toBeUndefined();
            const switchedRequestCount = fixture.chrome.requestPost.mock.calls.length;
            jest.advanceTimersByTime(250);
            fixture.chrome.getNavbarButtons("markdown", {}, 5);
            expect(lastIconFrame()).toBeUndefined();
            expect(fixture.chrome.requestPost.mock.calls.length).toBe(switchedRequestCount);

            fixture.visual.state = "nudge";
            fixture.navbar?.refreshIcon();
            fixture.chrome.getNavbarButtons("markdown", {}, 5);
            // A state change alone never starts the nudge reminder.
            expect(lastIconFrame()).toBeUndefined();
            fixture.navbar?.destroy();
            const destroyedRequestCount = fixture.chrome.requestPost.mock.calls.length;
            jest.advanceTimersByTime(1000);
            expect(fixture.chrome.requestPost.mock.calls.length).toBe(destroyedRequestCount);
        } finally {
            jest.useRealTimers();
        }
    });

    it("keeps working motion and adds the static unread badge on redraw", () => {
        try {
            jest.useFakeTimers();
            const fixture = makeFixture(true, {
                state: "idle", taskKind: "discovery", isError: false, unread: false,
            });
            fixture.chrome.getNavbarButtons("markdown", {}, 5);
            fixture.visual.state = "working";
            fixture.navbar?.refreshIcon();
            fixture.chrome.getNavbarButtons("markdown", {}, 5);
            expect(lastIconFrame()).toBe("dot0");

            jest.advanceTimersByTime(250);
            fixture.chrome.getNavbarButtons("markdown", {}, 5);
            expect(lastIconFrame()).toBe("dot1");

            fixture.visual.unread = true;
            fixture.navbar?.refreshIcon();
            fixture.chrome.getNavbarButtons("markdown", {}, 5);
            expect(lastIconFrame()).toBe("dot1");
            expect(iconMock.mock.calls.at(-1)?.[1]).toMatchObject({
                state: "working", unread: true,
            });

            fixture.visual.state = "idle";
            fixture.navbar?.refreshIcon();
            fixture.chrome.getNavbarButtons("markdown", {}, 5);
            expect(lastIconFrame()).toBeUndefined();
            expect(iconMock.mock.calls.at(-1)?.[1]).toMatchObject({
                state: "idle", unread: true,
            });
        } finally {
            jest.useRealTimers();
        }
    });

    it("shows the sorted native quick menu and routes host item clicks", () => {
        const fixture = makeFixture();
        const picked = installQuickActions(fixture);
        fixture.chrome.getNavbarButtons("markdown", {}, 5);
        const source = fixture.chrome.getNativeButton.mock.calls[0][1] as NativeSource;
        source.menu.show({ x: 12, y: 34 });
        const menu = menuState.shown[0];
        menu.sort();
        menu.sort();

        const cells = [menu.items[0], menu.items[1], menu.items[3]]
            .filter((item): item is MockMenuItem => item !== null);
        expect(menu.items[2]).toBeNull();
        expect(cells.map((item) => [item.title, item.shortTitle, item.accessible])).toEqual([
            ["Capture", "Capture", "Capture"],
            ["Discovery", "Discovery", "Discovery"],
            ["Share", "Share", "Share"],
        ]);
        const paths = cells.map((item) => item.iconEl.querySelector("path")?.getAttribute("d"));
        expect(paths.every((path) => typeof path === "string" && path.length > 0)).toBe(true);
        expect(new Set(paths).size).toBe(3);
        expect(picked).not.toHaveBeenCalled();

        menu.items[1]?.callback?.();
        menu.items[3]?.callback?.();
        expect(picked.mock.calls).toEqual([["discover"], ["shareCard"]]);
    });

    it("keeps the long-press menu usable and lands the next nudge step on static", () => {
        try {
            jest.useFakeTimers();
            const fixture = makeFixture(true);
            const picked = installQuickActions(fixture);
            fixture.chrome.getNavbarButtons("markdown", {}, 5);
            const source = fixture.chrome.getNativeButton.mock.calls[0][1] as NativeSource;

            fixture.visual.state = "nudge";
            fixture.navbar?.refreshIcon();
            const onStart = jest.fn();
            fixture.navbar?.playNudgeCue(onStart);
            fixture.chrome.getNavbarButtons("markdown", {}, 5);
            expect(lastIconFrame()).toBe("dip");
            expect(onStart).toHaveBeenCalledTimes(1);

            const requestCount = fixture.chrome.requestPost.mock.calls.length;
            source.menu.show({ x: 12, y: 34 });
            expect(fixture.chrome.requestPost.mock.calls.length).toBe(requestCount);
            const menu = menuState.shown[0];
            expect(menu.items.map((it) => it?.shortTitle ?? null)).toEqual([
                "Capture", "Discovery", null, "Share",
            ]);
            menu.items[0]?.callback?.();
            menu.items[1]?.callback?.();
            expect(picked.mock.calls).toEqual([["capture"], ["discover"]]);

            jest.advanceTimersByTime(200);
            fixture.chrome.getNavbarButtons("markdown", {}, 5);
            expect(lastIconFrame()).toBeUndefined();
            expect(onStart).toHaveBeenCalledTimes(1);
            const finalRequestCount = fixture.chrome.requestPost.mock.calls.length;
            jest.advanceTimersByTime(200);
            expect(fixture.chrome.requestPost.mock.calls.length).toBe(finalRequestCount);
        } finally {
            jest.useRealTimers();
        }
    });

    const fallbackModes = [
        ["native menus are unavailable", {
            useNativeMenu: false, sortMode: "stable", iconElAvailable: true,
        }],
        ["host sorting is unexpected", {
            useNativeMenu: true, sortMode: "unexpected", iconElAvailable: true,
        }],
        ["icon elements are unavailable", {
            useNativeMenu: true, sortMode: "stable", iconElAvailable: false,
        }],
    ] as const;

    it.each(fallbackModes)("falls back to one ordinary menu when %s", (_name, mode) => {
        const fixture = makeFixture();
        const picked = installQuickActions(fixture);
        fixture.chrome.getNavbarButtons("markdown", {}, 5);
        const source = fixture.chrome.getNativeButton.mock.calls[0][1] as NativeSource;
        menuState.useNativeMenu = mode.useNativeMenu;
        menuState.sortMode = mode.sortMode;
        menuState.iconElAvailable = mode.iconElAvailable;
        source.menu.show({ x: 12, y: 34 });

        expect(menuState.shown).toHaveLength(1);
        const items = menuState.shown[0].items
            .filter((item): item is MockMenuItem => item !== null);
        expect(items.map((item) => [item.title, item.icon])).toEqual([
            ["Capture", "notebook-pen"],
            ["Discovery", "compass"],
            ["Share", "share-2"],
        ]);
        expect(items.every((item) =>
            item.shortTitle === undefined && item.accessible === undefined
            && item.iconEl.querySelector("svg") === null,
        )).toBe(true);
        expect(picked).not.toHaveBeenCalled();

        menuState.shown[0].items[2]?.callback?.();
        expect(picked).toHaveBeenCalledTimes(1);
        expect(picked).toHaveBeenCalledWith("shareCard");
    });
});
