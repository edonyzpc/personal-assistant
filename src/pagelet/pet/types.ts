/* Copyright 2023 edonyzpc */

import type { App } from "obsidian";
import type { PageletLocale } from "../../locales/pagelet";

/** Pet states — system-driven, user cannot manually control */
export type PetState = "resting" | "idle" | "working" | "nudge";

/** Current Pagelet task visualized while the Pet is working. */
export type PetTaskKind = "review" | "discovery" | "summary" | "background";

/** Configurable corner position */
export type PetCorner = "bottom-right" | "bottom-left" | "top-right" | "top-left";

/** Why the Action Ring closed. Passive closes return focus to Pet; actions hand focus off. */
export type ActionRingCloseReason = "passive" | "action";

export type PetActionId = "capture" | "discover" | "shareCard";

/** The three localized actions shared by the DOM Action Ring and native hold menu. */
export interface PetActionItem {
    action: PetActionId;
    icon: string;
    label: string;
    quickTitle: string;
    callback: (() => void) | undefined;
}

/** Visual state used by the iPhone native navbar bitmap. */
export interface PetNativeNavbarVisualState {
    state: PetState;
    taskKind: PetTaskKind;
    isError: boolean;
    /** Static unread badge; independent of the current Pet state. */
    unread?: boolean;
}

/** Callback interface for Pet interactions */
export interface PetCallbacks {
    onOpenDetail: () => void;
    onQuickCaptureOpen?: () => void;
    onDiscover?: () => void;
    onShareCard?: () => void;
    onActionRingClosed?: (reason: ActionRingCloseReason) => void;
    onNudgeVisible?: () => void;
}

/** Options for creating a PetRenderer */
export interface PetRendererOptions {
    initialState?: PetState;
    initialTaskKind?: PetTaskKind;
    corner?: PetCorner;
    callbacks: PetCallbacks;
    prefersReducedMotion?: () => boolean;
    getLocale?: () => PageletLocale;
    app?: App;
}

/** Public renderer contract */
export interface PetRenderer {
    readonly state: PetState;
    readonly taskKind: PetTaskKind;
    readonly corner: PetCorner;
    readonly actionRingOpen: boolean;
    mount(containerEl: HTMLElement): void;
    unmount(): void;
    setState(state: PetState): void;
    setTaskKind(taskKind: PetTaskKind): void;
    /** Show discovery work and/or unread insights without owning scheduling. */
    setDiscoveryState(working: boolean, unread: boolean): void;
    setCorner(corner: PetCorner): void;
    openActionRing(): void;
    closeActionRing(restoreFocus?: boolean, reason?: ActionRingCloseReason): void;
    flashError(durationMs?: number): void;
    destroy(): void;
}
