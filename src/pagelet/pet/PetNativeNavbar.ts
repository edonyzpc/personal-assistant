/* Copyright 2023 edonyzpc */

import { Platform } from "obsidian";
import type { App, MenuPositionDef } from "obsidian";

import { getNativePetIcon, getNativePetIconKey } from "./PetNativeIcon";
import type { PetNativeFrame } from "./PetNativeIcon";
import { showPetNativeMenu } from "./PetNativeMenu";
import type { PetActionItem, PetNativeNavbarVisualState } from "./types";

interface PetNativeNavbarAdapterOptions {
    app: App;
    root: HTMLElement;
    isCurrent: () => boolean;
    getTitle: () => string;
    getVisualState: () => PetNativeNavbarVisualState;
    getActions: () => readonly PetActionItem[];
    onShortActivation: () => void;
}

export interface PetNativeNavbarHandle {
    refreshIcon: () => void;
    destroy: () => void;
}

interface NativeNavbarButtonSource {
    el: HTMLElement | null;
    title: string;
    enabled: boolean;
    onClick: () => void;
    menu: {
        on: "hold";
        show: (position: MenuPositionDef) => void;
    };
}

interface NativeNavbarChrome {
    requestPost: () => void;
    isShown: () => boolean;
    getNavbarButtons: (...args: unknown[]) => unknown;
    getNativeButton: (
        id: string,
        source: NativeNavbarButtonSource,
        options: { image: string },
    ) => unknown;
}

const BUTTON_ID = "navbar:pa-pagelet";
const SEARCH_BUTTON_ID = "navbar:quick-switcher";
const NATIVE_CLASS = "pa-pagelet-pet--native-navbar";

type AnimationFrames = readonly (PetNativeFrame | undefined)[];

const IDLE_WAKE_FRAMES: AnimationFrames = [
    undefined, "blink", undefined,
];
const WORKING_FRAMES: AnimationFrames = [
    "dot0", "dot1", "dot2", "dot0", "dot1", "dot2", undefined,
];
const NUDGE_FRAMES: AnimationFrames = [
    "dip", "rise", "dip", "rebound", undefined,
];

interface NativePetAnimation {
    sequence: AnimationFrames;
    intervalMs: number;
    nextIndex: number;
    timeoutId: number | null;
    window: Window;
    finishOnNextStep: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null;
}

function isNativeNavbarChrome(value: unknown): value is NativeNavbarChrome {
    return isRecord(value)
        && typeof value.requestPost === "function"
        && typeof value.isShown === "function"
        && typeof value.getNavbarButtons === "function"
        && typeof value.getNativeButton === "function";
}

function isNativeButton(value: unknown): boolean {
    return isRecord(value)
        && value.id === BUTTON_ID
        && typeof value.title === "string"
        && value.title.length > 0
        && value.enabled === true
        && value.menu === "hold"
        && typeof value.image === "string"
        && value.image.length > 0;
}

export function installPetNativeNavbar(
    options: PetNativeNavbarAdapterOptions,
): PetNativeNavbarHandle | null {
    const { app, root } = options;
    if (!Platform.isIosApp || !Platform.isPhone || !root.isConnected) return null;
    const chrome = (app as { nativeChrome?: unknown }).nativeChrome;
    if (!isNativeNavbarChrome(chrome)) return null;

    const original = chrome.getNavbarButtons;
    const originalOwn = Object.prototype.hasOwnProperty.call(
        chrome,
        "getNavbarButtons",
    );
    let inserted = false;
    let destroyed = false;
    let lastIconKey: string | null = null;
    let animation: NativePetAnimation | null = null;
    let activeFrame: PetNativeFrame | undefined;
    const source: NativeNavbarButtonSource = {
        el: null,
        title: options.getTitle(),
        enabled: false,
        onClick: () => {
            if (!inserted || !options.isCurrent()) return;
            endAnimationOnNextStep();
            options.onShortActivation();
        },
        menu: {
            on: "hold",
            show: (position) => {
                if (!inserted || !options.isCurrent()) return;
                endAnimationOnNextStep();
                showPetNativeMenu(
                    options.getActions(),
                    position,
                    (action) => {
                        if (!inserted || !options.isCurrent()) return;
                        action.callback?.();
                    },
                );
            },
        },
    };

    const stopAnimation = (): void => {
        if (!animation) return;
        if (animation.timeoutId !== null) {
            animation.window.clearTimeout(animation.timeoutId);
        }
        animation = null;
        activeFrame = undefined;
    };
    const deactivate = (): void => {
        stopAnimation();
        inserted = false;
        source.enabled = false;
        source.el = null;
        if (root.classList.contains(NATIVE_CLASS)) root.classList.remove(NATIVE_CLASS);
    };
    const requestRedraw = (): void => {
        try {
            chrome.requestPost();
        } catch {
            // requestPost is advisory; never fail Pet mount/unmount for redraw.
        }
    };
    const getAnimationSequence = (
        previousKey: string | null,
        currentKey: string,
    ): AnimationFrames | null => {
        if (previousKey === null || previousKey === "error") return null;
        if (previousKey === "resting" && currentKey === "idle") {
            return IDLE_WAKE_FRAMES;
        }
        if (currentKey.startsWith("working:") && !previousKey.startsWith("working:")) {
            return WORKING_FRAMES;
        }
        if (currentKey === "nudge") return NUDGE_FRAMES;
        return null;
    };
    const isAnimationLive = (current: NativePetAnimation): boolean => {
        try {
            if (destroyed || !inserted || !root.isConnected || !options.isCurrent()) {
                return false;
            }
            if (!chrome.isShown()) return false;
            const view = root.ownerDocument?.defaultView;
            return view === current.window && !view.document.hidden;
        } catch {
            return false;
        }
    };
    const advanceAnimation = (current: NativePetAnimation): void => {
        if (!isAnimationLive(current)) {
            stopAnimation();
            return;
        }

        const frame = current.finishOnNextStep
            ? undefined
            : current.sequence[current.nextIndex];
        current.nextIndex += 1;
        activeFrame = frame;
        if (current.nextIndex >= current.sequence.length || frame === undefined) {
            stopAnimation();
        } else {
            scheduleAnimationTimer(current);
        }
        requestRedraw();
    };
    const scheduleAnimationTimer = (current: NativePetAnimation): void => {
        try {
            current.timeoutId = current.window.setTimeout(
                () => {
                    if (animation !== current) return;
                    advanceAnimation(current);
                },
                current.intervalMs,
            );
        } catch {
            stopAnimation();
        }
    };
    const startAnimation = (sequence: AnimationFrames): void => {
        const view = root.ownerDocument?.defaultView;
        if (!view || view.document.hidden) {
            activeFrame = undefined;
            return;
        }

        activeFrame = sequence[0];
        const current: NativePetAnimation = {
            sequence,
            intervalMs: sequence === WORKING_FRAMES ? 250 : 200,
            nextIndex: 1,
            timeoutId: null,
            window: view,
            finishOnNextStep: false,
        };
        animation = current;
        scheduleAnimationTimer(current);
    };
    const endAnimationOnNextStep = (): void => {
        if (animation) animation.finishOnNextStep = true;
    };

    const wrapped = (...args: unknown[]): unknown => {
        const buttons = original.apply(chrome, args);
        if (destroyed) return buttons;

        try {
            if (!chrome.isShown() || !options.isCurrent()) {
                deactivate();
                return buttons;
            }
            if (!Array.isArray(buttons)) {
                deactivate();
                return buttons;
            }

            const capacity = args[2];
            if (typeof capacity !== "number" || !Number.isFinite(capacity)) {
                deactivate();
                return buttons;
            }
            const searchIndex = buttons.findIndex((button) =>
                isRecord(button) && button.id === SEARCH_BUTTON_ID
            );
            if (
                buttons.length >= capacity
                || searchIndex < 0
                || buttons.some((button) => isRecord(button) && button.id === BUTTON_ID)
            ) {
                deactivate();
                return buttons;
            }

            const visual = options.getVisualState();
            let icon: string | null = null;
            try {
                icon = getNativePetIcon(root.ownerDocument, visual, activeFrame);
            } catch {
                icon = null;
            }
            if (!icon && activeFrame !== undefined) {
                stopAnimation();
                icon = getNativePetIcon(root.ownerDocument, visual);
            }
            if (!icon) {
                deactivate();
                return buttons;
            }

            source.title = options.getTitle();
            source.enabled = true;
            source.el = root;
            const nativeButton = chrome.getNativeButton(
                BUTTON_ID,
                source,
                { image: icon },
            );
            if (!isNativeButton(nativeButton)) {
                deactivate();
                return buttons;
            }

            inserted = true;
            lastIconKey = getNativePetIconKey(visual);
            if (!root.classList.contains(NATIVE_CLASS)) root.classList.add(NATIVE_CLASS);
            const result = buttons.slice();
            result.splice(searchIndex + 1, 0, nativeButton);
            return result;
        } catch {
            deactivate();
            return buttons;
        }
    };

    try {
        chrome.getNavbarButtons = wrapped;
    } catch {
        return null;
    }
    if (chrome.getNavbarButtons !== wrapped) return null;

    const refreshIcon = (): void => {
        if (destroyed) return;
        try {
            if (!chrome.isShown() || !root.isConnected || !options.isCurrent()) {
                deactivate();
                return;
            }
            const key = getNativePetIconKey(options.getVisualState());
            if (inserted && key === lastIconKey) return;
            const sequence = inserted
                ? getAnimationSequence(lastIconKey, key)
                : null;
            lastIconKey = key;
            stopAnimation();
            if (sequence) startAnimation(sequence);
        } catch {
            deactivate();
        }
        requestRedraw();
    };
    const destroy = (): void => {
        if (destroyed) return;
        destroyed = true;
        deactivate();
        if (chrome.getNavbarButtons === wrapped) {
            if (originalOwn) {
                chrome.getNavbarButtons = original;
            } else {
                Reflect.deleteProperty(chrome, "getNavbarButtons");
            }
        }
        requestRedraw();
    };

    refreshIcon();
    return { refreshIcon, destroy };
}
