/* Copyright 2023 edonyzpc */

/**
 * Pagelet Pet DOM lifecycle manager.
 *
 * Owns: wrapper div, SVG element, notification dot, event listeners.
 * Does NOT own: the state machine or analysis pipeline. Callers drive
 * state via `setState()`.
 */

import { Platform, setIcon } from "obsidian";
import type { App } from "obsidian";
import type {
    ActionRingCloseReason,
    PetCallbacks,
    PetActionItem,
    PetCorner,
    PetRenderer,
    PetRendererOptions,
    PetState,
    PetTaskKind,
} from "./types";
import { pageletT, type PageletLocale } from "../../locales/pagelet";
import {
    clearPlatformTimeout,
    getOptionalPlatformDocument,
    getOptionalPlatformWindow,
    getPlatformDocument,
    setPlatformTimeout,
    type PlatformTimeoutHandle,
} from "../../platform-dom";
import { clamp } from "../../utils";
import { createHtmlElement } from "../dom-utils";
import { createPetActionIcon } from "./PetArtwork";
import {
    installPetNativeNavbar,
    type PetNativeNavbarHandle,
} from "./PetNativeNavbar";
import { createPetSvgElement, updatePetSvgState } from "./PetSvg";
import { PetStateMachine } from "./PetStateMachine";

export function getPetAriaLabel(locale: PageletLocale, state?: PetState, taskKind?: PetTaskKind): string {
    const base = pageletT("pagelet.pet.ariaLabel", locale);
    if (state === "working" && taskKind) {
        return `${base}: ${pageletT(`pagelet.pet.task.${taskKind}`, locale)}`;
    }
    return state ? `${base}: ${pageletT(`pagelet.pet.${state}`, locale)}` : base;
}

export function getPetActionRingLabels(locale: PageletLocale): {
    ariaLabel: string;
    capture: string;
    discover: string;
    shareCard: string;
} {
    return {
        ariaLabel: pageletT("pagelet.pet.actionRing.ariaLabel", locale),
        capture: pageletT("pagelet.pet.actionRing.capture", locale),
        discover: pageletT("pagelet.pet.actionRing.discover", locale),
        shareCard: pageletT("pagelet.pet.actionRing.shareCard", locale),
    };
}

export type PetMountTarget = {
    mountEl: HTMLElement;
    insertAfterEl: HTMLElement | null;
    mobileToolbar: boolean;
};

export function usesPhoneActionRingLayout(doc: Document): boolean {
    const win = doc.defaultView ?? getOptionalPlatformWindow();
    const viewportWidth = win?.innerWidth ?? doc.documentElement.clientWidth;
    const viewportHeight = win?.innerHeight ?? doc.documentElement.clientHeight;
    const shortEdge = Math.min(
        viewportWidth > 0 ? viewportWidth : Number.POSITIVE_INFINITY,
        viewportHeight > 0 ? viewportHeight : Number.POSITIVE_INFINITY,
    );
    const isDesktopPhoneSimulation = Platform.isDesktop
        && doc.body.classList.contains("is-mobile")
        && shortEdge <= 600;
    return Platform.isPhone || isDesktopPhoneSimulation;
}

export function resolvePetMountTarget(containerEl: HTMLElement): PetMountTarget {
    const doc = containerEl.ownerDocument ?? getPlatformDocument();
    if (!usesPhoneActionRingLayout(doc)) {
        return { mountEl: containerEl, insertAfterEl: null, mobileToolbar: false };
    }

    // Scope the host lookup to the current Markdown leaf. A global query can
    // select chrome from another split leaf and recreate the same detached
    // overlay problem this path is meant to avoid.
    const leafContent = containerEl.closest<HTMLElement>(".workspace-leaf-content");
    const toolbarLeft = leafContent?.querySelector<HTMLElement>(".view-header-left") ?? null;
    if (!toolbarLeft) {
        return { mountEl: containerEl, insertAfterEl: null, mobileToolbar: false };
    }

    const sidebarToggle = toolbarLeft.querySelector<HTMLElement>(
        ".sidebar-toggle-button.mod-left",
    );
    return {
        mountEl: toolbarLeft,
        insertAfterEl: sidebarToggle?.parentElement === toolbarLeft ? sidebarToggle : null,
        mobileToolbar: true,
    };
}

const ACTION_RING_HOLD_MS = 520;
const ACTION_RING_DISMISS_MS = 3000;
const ROOT_GESTURE_MOVE_THRESHOLD_PX = 12;
const ACTION_RING_VIEWPORT_GUTTER_PX = 8;
const ACTION_RING_ITEM_GAP_PX = 8;
let nextActionRingId = 1;

export interface ActionRingLayoutRect {
    left: number;
    top: number;
    width: number;
    height: number;
}

export interface ActionRingItemSize {
    width: number;
    height: number;
}

export interface ActionRingItemPosition {
    left: number;
    top: number;
}

export interface ActionRingSafeAreaInsets {
    top: number;
    right: number;
    bottom: number;
    left: number;
}

/**
 * Limit viewport-relative Ring geometry to the visible Markdown surface.
 * Desktop Pet DOM lives inside that surface, whose overflow can clip children
 * even when they still fit inside the browser visual viewport.
 */
export function intersectActionRingViewport(
    viewport: ActionRingLayoutRect,
    constraint: ActionRingLayoutRect,
): ActionRingLayoutRect {
    const viewportRight = viewport.left + Math.max(0, viewport.width);
    const viewportBottom = viewport.top + Math.max(0, viewport.height);
    const constraintRight = constraint.left + Math.max(0, constraint.width);
    const constraintBottom = constraint.top + Math.max(0, constraint.height);
    const left = Math.max(viewport.left, constraint.left);
    const top = Math.max(viewport.top, constraint.top);
    const right = Math.max(left, Math.min(viewportRight, constraintRight));
    const bottom = Math.max(top, Math.min(viewportBottom, constraintBottom));
    return {
        left,
        top,
        width: right - left,
        height: bottom - top,
    };
}

/**
 * Compute quarter-arc positions that fan items away from the screen edge and
 * into the visible Markdown surface.
 */
export function computeArcPositions(
    corner: PetCorner,
    itemCount: number,
    radius = 64,
): ActionRingItemPosition[] {
    if (itemCount < 1) return [];
    const interiorArc: Record<PetCorner, readonly [number, number]> = {
        "top-left": [0, Math.PI / 2],
        "top-right": [Math.PI / 2, Math.PI],
        "bottom-right": [Math.PI, (3 * Math.PI) / 2],
        "bottom-left": [-Math.PI / 2, 0],
    };
    const [arcStart, arcEnd] = interiorArc[corner];
    if (itemCount === 1) {
        const angle = (arcStart + arcEnd) / 2;
        return [{
            left: Math.round(radius * Math.cos(angle)),
            top: Math.round(radius * Math.sin(angle)),
        }];
    }
    return Array.from({ length: itemCount }, (_, i) => {
        const angle = arcStart + ((arcEnd - arcStart) * i) / (itemCount - 1);
        return {
            left: Math.round(radius * Math.cos(angle)),
            top: Math.round(radius * Math.sin(angle)),
        };
    });
}

/**
 * Resolve positions inside the current visual viewport. The preferred desktop
 * result is an inward arc. Phone-toolbar actions form a horizontal row beneath
 * the Pet and degrade to a compact column only when their full labels cannot
 * fit without clipping or overlap.
 */
export function computeActionRingLayout(input: {
    viewport: ActionRingLayoutRect;
    anchor: ActionRingLayoutRect;
    items: readonly ActionRingItemSize[];
    corner: PetCorner;
    mobileToolbar: boolean;
    mobileToolbarMounted?: boolean;
    gutter?: number;
    safeAreaInsets?: Partial<ActionRingSafeAreaInsets>;
}): ActionRingItemPosition[] {
    const gutter = Math.max(0, input.gutter ?? ACTION_RING_VIEWPORT_GUTTER_PX);
    const safeAreaInsets = {
        top: Math.max(0, finiteDimension(input.safeAreaInsets?.top ?? 0, 0)),
        right: Math.max(0, finiteDimension(input.safeAreaInsets?.right ?? 0, 0)),
        bottom: Math.max(0, finiteDimension(input.safeAreaInsets?.bottom ?? 0, 0)),
        left: Math.max(0, finiteDimension(input.safeAreaInsets?.left ?? 0, 0)),
    };
    const viewportRight = input.viewport.left + input.viewport.width;
    const viewportBottom = input.viewport.top + input.viewport.height;
    const minLeft = input.viewport.left + gutter + safeAreaInsets.left;
    const minTop = input.viewport.top + gutter + safeAreaInsets.top;
    const maxRight = viewportRight - gutter - safeAreaInsets.right;
    const maxBottom = viewportBottom - gutter - safeAreaInsets.bottom;
    const anchorCenterX = input.anchor.left + input.anchor.width / 2;
    const anchorCenterY = input.anchor.top + input.anchor.height / 2;
    const sizes = input.items.map((item) => ({
        width: Math.max(44, finiteDimension(item.width, 44)),
        height: Math.max(44, finiteDimension(item.height, 44)),
    }));

    if (input.mobileToolbar) {
        const mobileToolbarMounted = input.mobileToolbarMounted ?? true;
        const placeBelow = mobileToolbarMounted || input.corner.startsWith("top-");
        const alignRight = !mobileToolbarMounted && input.corner.endsWith("-right");
        const horizontal = buildMobileToolbarHorizontalActionRingLayout({
            sizes,
            anchor: input.anchor,
            minLeft,
            minTop,
            maxRight,
            maxBottom,
            gutter,
            placeBelow,
            alignRight,
        });
        if (!actionRingPositionsOverlap(horizontal, sizes)) return horizontal;

        return buildMobileToolbarVerticalActionRingFallback({
            sizes,
            anchor: input.anchor,
            minLeft,
            minTop,
            maxRight,
            maxBottom,
            gutter,
            placeBelow,
            alignRight,
        });
    }

    // Three full labels need a wider arc than the old icon-sized 108px cap.
    // Search only the space that opens inward from the Pet's current corner;
    // the overlap check below still falls back as a whole on narrow surfaces.
    const inwardWidth = input.corner.endsWith("left")
        ? maxRight - anchorCenterX
        : anchorCenterX - minLeft;
    const inwardHeight = input.corner.startsWith("top")
        ? maxBottom - anchorCenterY
        : anchorCenterY - minTop;
    const maxRadius = Math.max(64, Math.min(inwardWidth, inwardHeight));
    for (let radius = 64; radius <= maxRadius; radius += 4) {
        const preferredOffsets = computeArcPositions(input.corner, sizes.length, radius);
        const preferred = sizes.map((size, index) => {
            const offset = preferredOffsets[index] ?? { left: 0, top: 0 };
            return clampActionRingPosition({
                left: anchorCenterX + offset.left - size.width / 2,
                top: anchorCenterY + offset.top - size.height / 2,
            }, size, { minLeft, minTop, maxRight, maxBottom });
        });
        if (!actionRingPositionsOverlap(preferred, sizes)) return preferred;
    }

    const horizontal = buildHorizontalActionRingFallback({
        sizes,
        anchor: input.anchor,
        viewport: input.viewport,
        minLeft,
        minTop,
        maxRight,
        maxBottom,
    });
    if (!actionRingPositionsOverlap(horizontal, sizes)) return horizontal;

    return buildVerticalActionRingFallback({
        sizes,
        anchor: input.anchor,
        viewport: input.viewport,
        minLeft,
        minTop,
        maxRight,
        maxBottom,
    });
}

function buildMobileToolbarHorizontalActionRingLayout(input: {
    sizes: readonly ActionRingItemSize[];
    anchor: ActionRingLayoutRect;
    minLeft: number;
    minTop: number;
    maxRight: number;
    maxBottom: number;
    gutter: number;
    placeBelow: boolean;
    alignRight: boolean;
}): ActionRingItemPosition[] {
    const availableWidth = Math.max(0, input.maxRight - input.minLeft);
    const widthSum = input.sizes.reduce((sum, item) => sum + item.width, 0);
    const gap = input.sizes.length > 1
        ? clamp(
            (availableWidth - widthSum) / (input.sizes.length - 1),
            0,
            ACTION_RING_ITEM_GAP_PX,
        )
        : 0;
    const totalWidth = widthSum + gap * Math.max(0, input.sizes.length - 1);
    let cursor = clamp(
        input.alignRight
            ? input.anchor.left + input.anchor.width - totalWidth
            : input.anchor.left,
        input.minLeft,
        Math.max(input.minLeft, input.maxRight - totalWidth),
    );
    const maxHeight = Math.max(44, ...input.sizes.map((item) => item.height));
    const top = clamp(
        input.placeBelow
            ? input.anchor.top + input.anchor.height + input.gutter
            : input.anchor.top - input.gutter - maxHeight,
        input.minTop,
        Math.max(input.minTop, input.maxBottom - maxHeight),
    );
    return input.sizes.map((size) => {
        const position = clampActionRingPosition(
            { left: cursor, top },
            size,
            input,
        );
        cursor += size.width + gap;
        return position;
    });
}

function buildMobileToolbarVerticalActionRingFallback(input: {
    sizes: readonly ActionRingItemSize[];
    anchor: ActionRingLayoutRect;
    minLeft: number;
    minTop: number;
    maxRight: number;
    maxBottom: number;
    gutter: number;
    placeBelow: boolean;
    alignRight: boolean;
}): ActionRingItemPosition[] {
    const availableHeight = Math.max(0, input.maxBottom - input.minTop);
    const heightSum = input.sizes.reduce((sum, item) => sum + item.height, 0);
    const gap = input.sizes.length > 1
        ? clamp(
            (availableHeight - heightSum) / (input.sizes.length - 1),
            0,
            ACTION_RING_ITEM_GAP_PX,
        )
        : 0;
    const totalHeight = heightSum + gap * Math.max(0, input.sizes.length - 1);
    let cursor = clamp(
        input.placeBelow
            ? input.anchor.top + input.anchor.height + input.gutter
            : input.anchor.top - input.gutter - totalHeight,
        input.minTop,
        Math.max(input.minTop, input.maxBottom - totalHeight),
    );
    const maxWidth = Math.max(44, ...input.sizes.map((item) => item.width));
    const left = clamp(
        input.alignRight
            ? input.anchor.left + input.anchor.width - maxWidth
            : input.anchor.left,
        input.minLeft,
        Math.max(input.minLeft, input.maxRight - maxWidth),
    );
    return input.sizes.map((size) => {
        const position = clampActionRingPosition(
            { left, top: cursor },
            size,
            input,
        );
        cursor += size.height + gap;
        return position;
    });
}

function buildHorizontalActionRingFallback(input: {
    sizes: readonly ActionRingItemSize[];
    anchor: ActionRingLayoutRect;
    viewport: ActionRingLayoutRect;
    minLeft: number;
    minTop: number;
    maxRight: number;
    maxBottom: number;
}): ActionRingItemPosition[] {
    const availableWidth = Math.max(0, input.maxRight - input.minLeft);
    const widths = input.sizes.map((item) => item.width);
    const widthSum = widths.reduce((sum, width) => sum + width, 0);
    const gap = input.sizes.length > 1
        ? clamp(
            (availableWidth - widthSum) / (input.sizes.length - 1),
            0,
            ACTION_RING_ITEM_GAP_PX,
        )
        : 0;
    const totalWidth = widthSum + gap * Math.max(0, input.sizes.length - 1);
    let cursor = clamp(
        input.anchor.left + input.anchor.width / 2 - totalWidth / 2,
        input.minLeft,
        Math.max(input.minLeft, input.maxRight - totalWidth),
    );
    const maxHeight = Math.max(44, ...input.sizes.map((item) => item.height));
    const placeAbove = input.anchor.top + input.anchor.height / 2
        >= input.viewport.top + input.viewport.height / 2;
    const top = clamp(
        placeAbove
            ? input.anchor.top - maxHeight - 12
            : input.anchor.top + input.anchor.height + 12,
        input.minTop,
        Math.max(input.minTop, input.maxBottom - maxHeight),
    );
    return input.sizes.map((size) => {
        const position = clampActionRingPosition(
            { left: cursor, top },
            size,
            input,
        );
        cursor += size.width + gap;
        return position;
    });
}

function buildVerticalActionRingFallback(input: {
    sizes: readonly ActionRingItemSize[];
    anchor: ActionRingLayoutRect;
    viewport: ActionRingLayoutRect;
    minLeft: number;
    minTop: number;
    maxRight: number;
    maxBottom: number;
}): ActionRingItemPosition[] {
    const availableHeight = Math.max(0, input.maxBottom - input.minTop);
    const heights = input.sizes.map((item) => item.height);
    const heightSum = heights.reduce((sum, height) => sum + height, 0);
    const gap = input.sizes.length > 1
        ? clamp(
            (availableHeight - heightSum) / (input.sizes.length - 1),
            0,
            ACTION_RING_ITEM_GAP_PX,
        )
        : 0;
    const totalHeight = heightSum + gap * Math.max(0, input.sizes.length - 1);
    let cursor = clamp(
        input.anchor.top + input.anchor.height / 2 - totalHeight / 2,
        input.minTop,
        Math.max(input.minTop, input.maxBottom - totalHeight),
    );
    const maxWidth = Math.max(44, ...input.sizes.map((item) => item.width));
    const placeLeft = input.anchor.left + input.anchor.width / 2
        >= input.viewport.left + input.viewport.width / 2;
    const left = clamp(
        placeLeft
            ? input.anchor.left - maxWidth - 12
            : input.anchor.left + input.anchor.width + 12,
        input.minLeft,
        Math.max(input.minLeft, input.maxRight - maxWidth),
    );
    return input.sizes.map((size) => {
        const position = clampActionRingPosition(
            { left, top: cursor },
            size,
            input,
        );
        cursor += size.height + gap;
        return position;
    });
}

function clampActionRingPosition(
    position: ActionRingItemPosition,
    size: ActionRingItemSize,
    bounds: {
        minLeft: number;
        minTop: number;
        maxRight: number;
        maxBottom: number;
    },
): ActionRingItemPosition {
    return {
        left: clamp(
            position.left,
            bounds.minLeft,
            Math.max(bounds.minLeft, bounds.maxRight - size.width),
        ),
        top: clamp(
            position.top,
            bounds.minTop,
            Math.max(bounds.minTop, bounds.maxBottom - size.height),
        ),
    };
}

function readActionRingSafeAreaInsets(doc: Document): ActionRingSafeAreaInsets {
    const win = doc.defaultView;
    if (!win || typeof win.getComputedStyle !== "function" || !doc.body) {
        return { top: 0, right: 0, bottom: 0, left: 0 };
    }
    const probe = doc.win.createSpan();
    probe.className = "pa-pagelet-action-ring-safe-area-probe";
    doc.body.appendChild(probe);
    try {
        const style = win.getComputedStyle(probe);
        return {
            top: positiveCssPixels(style.paddingTop),
            right: positiveCssPixels(style.paddingRight),
            bottom: positiveCssPixels(style.paddingBottom),
            left: positiveCssPixels(style.paddingLeft),
        };
    } finally {
        probe.remove();
    }
}

function positiveCssPixels(value: string): number {
    const parsed = Number.parseFloat(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function actionRingPositionsOverlap(
    positions: readonly ActionRingItemPosition[],
    sizes: readonly ActionRingItemSize[],
): boolean {
    for (let leftIndex = 0; leftIndex < positions.length; leftIndex += 1) {
        const leftPosition = positions[leftIndex];
        const leftSize = sizes[leftIndex];
        if (!leftPosition || !leftSize) continue;
        for (let rightIndex = leftIndex + 1; rightIndex < positions.length; rightIndex += 1) {
            const rightPosition = positions[rightIndex];
            const rightSize = sizes[rightIndex];
            if (!rightPosition || !rightSize) continue;
            const separated = leftPosition.left + leftSize.width + 2 <= rightPosition.left
                || rightPosition.left + rightSize.width + 2 <= leftPosition.left
                || leftPosition.top + leftSize.height + 2 <= rightPosition.top
                || rightPosition.top + rightSize.height + 2 <= leftPosition.top;
            if (!separated) return true;
        }
    }
    return false;
}

function finiteDimension(value: number, fallback: number): number {
    return Number.isFinite(value) && value > 0 ? value : fallback;
}


type RootGesture =
    | {
        source: "pointer";
        pointerId: number;
        startX: number;
        startY: number;
        valid: boolean;
        openedActionRing: boolean;
    }
    | {
        source: "touch";
        touchIdentifier: number | null;
        startX: number;
        startY: number;
        valid: boolean;
        openedActionRing: boolean;
    };

export class PetView implements PetRenderer {
    private _state: PetState;
    private _taskKind: PetTaskKind;
    private _corner: PetCorner;
    private readonly _app: App | undefined;
    private readonly _callbacks: PetCallbacks;
    private readonly _stateMachine: PetStateMachine;

    private _rootEl: HTMLDivElement | null = null;
    private _triggerEl: HTMLButtonElement | null = null;
    private _notificationEl: HTMLSpanElement | null = null;
    private _svgWrapEl: HTMLElement | null = null;
    private _svgEl: SVGElement | null = null;
    private _containerEl: HTMLElement | null = null;
    private _phoneArtwork = false;
    private _destroyed = false;
    private _recentTouch = false;
    private _quickCaptureHoldTriggered = false;
    private _rootGesture: RootGesture | null = null;
    private _rootGestureDocumentCleanup: (() => void) | null = null;
    private _suppressNextRootClick = false;
    private _touchSuppressTimer: PlatformTimeoutHandle | null = null;
    private _errorTimer: PlatformTimeoutHandle | null = null;
    private _quickCaptureHoldTimer: PlatformTimeoutHandle | null = null;
    private readonly _actionRingId = `pa-pagelet-action-ring-${nextActionRingId++}`;
    private _actionRingOpening = false;
    private _actionRingEl: HTMLElement | null = null;
    private _actionRingDismissTimer: PlatformTimeoutHandle | null = null;
    private _actionRingFocusRestoreTimer: PlatformTimeoutHandle | null = null;
    private _actionRingOutsideListener: ((e: Event) => void) | null = null;
    private _actionRingTouchCleanup: (() => void) | null = null;
    private _actionRingLayoutCleanup: (() => void) | null = null;
    private _actionRingActivityCleanup: (() => void) | null = null;
    private _nativeNavbarAdapter: PetNativeNavbarHandle | null = null;
    private _themeObserver: MutationObserver | null = null;
    private _nudgeKey: string | null = null;
    private _nudgeOnStart: (() => void) | null = null;
    private _discoveryWorking = false;
    private _discoveryUnread = false;
    private _cueDocument: Document | null = null;
    private _cueWindowMigrationCleanup: (() => void) | null = null;
    private readonly _getLocale: () => PageletLocale;

    // Bound handlers for clean removal
    private readonly _handleClick: (e: MouseEvent) => void;
    private readonly _handleKeydown: (e: KeyboardEvent) => void;
    private readonly _handlePointerDown: (e: PointerEvent) => void;
    private readonly _handlePointerMove: (e: PointerEvent) => void;
    private readonly _handlePointerUp: (e: PointerEvent) => void;
    private readonly _handlePointerCancel: (e: PointerEvent) => void;
    private readonly _handlePointerLeave: (e: PointerEvent) => void;
    private readonly _handleTouchstart: (e: TouchEvent) => void;
    private readonly _handleTouchmove: (e: TouchEvent) => void;
    private readonly _handleTouchend: (e: TouchEvent) => void;
    private readonly _handleTouchcancel: (e: TouchEvent) => void;
    private readonly _handleCueAnimationStart: (e: Event) => void;
    private readonly _handleCueAnimationEnd: (e: Event) => void;
    private readonly _handleDocumentVisibilityChange: () => void;

    constructor(options: PetRendererOptions) {
        this._state = options.initialState ?? "idle";
        this._taskKind = options.initialTaskKind ?? "review";
        this._corner = options.corner ?? "bottom-right";
        this._app = options.app;
        this._callbacks = options.callbacks;
        this._getLocale = options.getLocale ?? (() => "en");

        this._stateMachine = new PetStateMachine({
            initialState: this._state,
            onTransition: (prev, next) => {
                this._state = next;
                this.applyState();
                this.playStateTransitionCue(prev, next);
            },
        });

        this._handleClick = (e) => {
            if (this.isActionRingEvent(e)) return;
            if (this._recentTouch) return;
            if (this._suppressNextRootClick) {
                this._suppressNextRootClick = false;
                this._quickCaptureHoldTriggered = false;
                return;
            }
            if (this.consumeQuickCaptureHold()) return;
            this.handleShortActivation();
        };
        this._handleKeydown = (e: KeyboardEvent) => {
            if (e.key === "Escape" && this.actionRingOpen) {
                e.preventDefault();
                e.stopPropagation();
                this.dismissActionRingFromEscape();
                return;
            }
            if (this.isActionRingEvent(e)) return;
            if ((e.shiftKey && e.key === "F10") || e.key === "ContextMenu" || e.key === "Apps") {
                e.preventDefault();
                this.openActionRing();
                return;
            }
            if (e.shiftKey && e.key === "Enter") {
                e.preventDefault();
                if (this.actionRingOpen) {
                    this.closeActionRing(false, "action");
                }
                this.openQuickCapture();
                return;
            }
            if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                this.handleShortActivation();
            }
        };
        this._handlePointerDown = (e: PointerEvent) => {
            if (this.isActionRingEvent(e) || e.pointerType === "touch") return;
            if (e.button !== 0 || e.isPrimary === false) {
                if (this._rootGesture) this.cancelRootGestureAndRollbackOpenedRing();
                return;
            }
            if (this._rootGesture) {
                this.cancelRootGestureAndRollbackOpenedRing();
                return;
            }
            this.startPointerHold(e);
        };
        this._handlePointerMove = (e: PointerEvent) => {
            const gesture = this._rootGesture;
            if (!gesture || gesture.source !== "pointer") return;
            if (
                e.pointerId !== gesture.pointerId
                || e.isPrimary === false
                || !this.isWithinRootMoveThreshold(gesture, e.clientX, e.clientY)
            ) {
                this.cancelRootGestureAndRollbackOpenedRing();
            }
        };
        this._handlePointerUp = (e: PointerEvent) => {
            const gesture = this._rootGesture;
            if (!gesture || gesture.source !== "pointer") return;
            if (
                !gesture.valid
                || e.pointerId !== gesture.pointerId
                || !this.isWithinRootMoveThreshold(gesture, e.clientX, e.clientY)
            ) {
                this.cancelRootGestureAndRollbackOpenedRing();
                this._rootGesture = null;
                return;
            }
            this.finishPointerGesture();
        };
        this._handlePointerCancel = (e: PointerEvent) => {
            const gesture = this._rootGesture;
            if (!gesture || gesture.source !== "pointer" || e.pointerId !== gesture.pointerId) return;
            this.cancelRootGestureAndRollbackOpenedRing();
            this._rootGesture = null;
        };
        this._handlePointerLeave = (e: PointerEvent) => {
            const gesture = this._rootGesture;
            if (!gesture || gesture.source !== "pointer" || e.pointerId !== gesture.pointerId) return;
            this.cancelRootGestureAndRollbackOpenedRing();
            this._rootGesture = null;
        };
        this._handleTouchstart = (e: TouchEvent) => {
            if (this.isActionRingEvent(e)) return;
            if (this._rootGesture || e.touches.length !== 1) {
                this.cancelRootGestureAndRollbackOpenedRing();
                return;
            }
            this.startTouchHold(e.touches[0]);
        };
        this._handleTouchmove = (e: TouchEvent) => {
            if (this.isActionRingEvent(e)) return;
            const gesture = this._rootGesture;
            if (!gesture || gesture.source !== "touch") return;
            if (e.touches.length !== 1) {
                this.cancelRootGestureAndRollbackOpenedRing();
                return;
            }
            const touch = e.touches[0];
            if (
                !this.isMatchingTouch(gesture, touch)
                || !this.isWithinRootMoveThreshold(gesture, touch.clientX, touch.clientY)
            ) {
                this.cancelRootGestureAndRollbackOpenedRing();
            }
        };
        this._handleTouchend = (e: TouchEvent) => {
            if (this.isActionRingEvent(e)) return;
            e.preventDefault();
            this.suppressClicksAfterTouch();
            const gesture = this._rootGesture;
            if (!gesture || gesture.source !== "touch") return;
            const changedTouch = Array.from(e.changedTouches).find((touch) =>
                this.isMatchingTouch(gesture, touch),
            );
            const valid = gesture.valid
                && e.touches.length === 0
                && e.changedTouches.length === 1
                && changedTouch !== undefined
                && this.isWithinRootMoveThreshold(
                    gesture,
                    changedTouch.clientX,
                    changedTouch.clientY,
                );
            if (!valid) {
                this.cancelRootGestureAndRollbackOpenedRing();
                this._rootGesture = null;
                return;
            }
            const holdTriggered = this.consumeQuickCaptureHold();
            this.clearRootGestureDocumentGuard();
            this._rootGesture = null;
            if (holdTriggered) return;
            this.handleShortActivation();
        };
        this._handleTouchcancel = (e: TouchEvent) => {
            if (this.isActionRingEvent(e)) return;
            this.cancelRootGestureAndRollbackOpenedRing();
            this._rootGesture = null;
        };
        this._handleCueAnimationStart = (e) => {
            const event = e as AnimationEvent;
            if (
                this._rootEl?.getAttribute("data-pet-cue") !== "nudge"
                || event.animationName !== "pa-pagelet-cue-nudge"
                || event.target !== this._notificationEl
            ) return;
            const onStart = this._nudgeOnStart;
            this._nudgeOnStart = null;
            onStart?.();
        };
        this._handleCueAnimationEnd = (e) => {
            const event = e as AnimationEvent;
            const root = this._rootEl;
            const cue = root?.getAttribute("data-pet-cue");
            if (!root || !cue) return;
            if (event.animationName !== `pa-pagelet-cue-${cue}`) return;
            if (cue === "nudge" && event.target !== this._notificationEl) return;
            if (cue === "working") {
                const target = event.target as Element | null;
                if (!target?.classList?.contains("pa-pagelet-pet-dot-3")) return;
            }
            this.clearPetCue();
        };
        this._handleDocumentVisibilityChange = () => {
            const doc = this._cueDocument;
            if (!doc) return;
            if (doc.hidden) {
                this.clearPetCue();
                return;
            }
            if (this._state === "nudge") this._callbacks.onNudgeVisible?.();
        };
    }

    /** Mount the Pet into the active Markdown leaf or its phone toolbar. */
    mount(containerEl: HTMLElement): void {
        if (this._destroyed) return;
        if (this._rootEl) return; // already mounted

        const mountTarget = resolvePetMountTarget(containerEl);
        const mountEl = mountTarget.mountEl;
        this._containerEl = containerEl;
        const doc = containerEl.ownerDocument ?? getPlatformDocument();
        this._phoneArtwork = usesPhoneActionRingLayout(doc);
        const continuousPetArtwork = this._phoneArtwork || Platform.isAndroidApp;

        // Build DOM structure
        const root = createHtmlElement("div");
        root.className = "pa-pagelet-pet";
        root.setAttribute("data-state", this.displayState);
        root.setAttribute("data-task", this.displayTaskKind);
        root.setAttribute("data-corner", this._corner);
        if (mountTarget.mobileToolbar) {
            root.classList.add("pa-pagelet-pet--mobile-toolbar");
        }
        if (continuousPetArtwork) {
            root.classList.add("pa-pagelet-pet--continuous");
        }

        const trigger = createHtmlElement("button");
        trigger.className = "pa-pagelet-pet-wrapper pa-pagelet-pet-trigger clickable-icon";
        trigger.setAttribute("type", "button");
        trigger.setAttribute("aria-live", "polite");
        trigger.setAttribute("aria-controls", this._actionRingId);
        trigger.setAttribute("aria-expanded", "false");

        const notification = createHtmlElement("span");
        notification.className = "pa-pagelet-pet-notification";

        const svgWrap = createHtmlElement("span");
        svgWrap.className = "pa-pagelet-pet-svg-wrap";
        svgWrap.setAttribute("role", "img");
        svgWrap.setAttribute(
            "aria-label",
            getPetAriaLabel(this._getLocale(), this.displayState, this.displayTaskKind),
        );

        let isLight = this.detectLightTheme();
        const svgEl = createPetSvgElement(
            this.displayState,
            this.displayTaskKind,
            isLight,
            this._phoneArtwork,
        );

        svgWrap.appendChild(svgEl);
        trigger.appendChild(notification);
        trigger.appendChild(svgWrap);
        root.appendChild(trigger);

        trigger.setAttribute(
            "aria-keyshortcuts",
            this._callbacks.onQuickCaptureOpen
                ? "Shift+Enter Shift+F10 ContextMenu"
                : "Shift+F10 ContextMenu",
        );

        // Event listeners
        root.addEventListener("click", this._handleClick);
        root.addEventListener("keydown", this._handleKeydown);
        root.addEventListener("pointerdown", this._handlePointerDown);
        root.addEventListener("pointermove", this._handlePointerMove);
        root.addEventListener("pointerup", this._handlePointerUp);
        root.addEventListener("pointercancel", this._handlePointerCancel);
        root.addEventListener("pointerleave", this._handlePointerLeave);
        root.addEventListener("touchstart", this._handleTouchstart, { passive: true });
        root.addEventListener("touchmove", this._handleTouchmove, { passive: true });
        root.addEventListener("touchend", this._handleTouchend, { passive: false });
        root.addEventListener("touchcancel", this._handleTouchcancel);
        root.addEventListener("animationstart", this._handleCueAnimationStart);
        root.addEventListener("animationend", this._handleCueAnimationEnd);
        this.setCueDocument(doc);
        this._cueWindowMigrationCleanup = root.onWindowMigrated?.((win) => {
            this.clearPetCue();
            this.setCueDocument(win.document);
            this._handleDocumentVisibilityChange();
        }) ?? null;

        if (mountTarget.insertAfterEl) {
            mountEl.insertBefore(root, mountTarget.insertAfterEl.nextSibling);
        } else {
            mountEl.appendChild(root);
        }

        this._rootEl = root;
        this._triggerEl = trigger;
        this._notificationEl = notification;
        this._svgWrapEl = svgWrap;
        this._svgEl = svgEl;
        this.applyDiscoveryState();
        this.mountNativeNavbar(root);

        const body = getPlatformDocument().body;
        let nativeChrome = body.classList.contains("has-native-chrome");
        this._themeObserver = new MutationObserver(() => {
            const nextLight = this.detectLightTheme();
            if (isLight !== nextLight) {
                isLight = nextLight;
                this.applyThemeColors(nextLight);
            }

            const nextNativeChrome = body.classList.contains("has-native-chrome");
            if (nativeChrome !== nextNativeChrome) {
                nativeChrome = nextNativeChrome;
                this._nativeNavbarAdapter?.refreshIcon();
            }
        });
        this._themeObserver.observe(body, {
            attributes: true,
            attributeFilter: ["class"],
        });
    }

    /** Return whether the Pet is still connected in this container's actual mount target. */
    isMountedIn(containerEl: HTMLElement): boolean {
        const root = this._rootEl;
        if (!root?.isConnected) return false;
        return this._containerEl === containerEl
            && root.parentElement === resolvePetMountTarget(containerEl).mountEl;
    }

    /** Unmount from current container. */
    unmount(): void {
        this.clearTouchSuppression();
        this.cancelRootGesture();
        this._rootGesture = null;
        this.detachCueLifecycle();
        this.closeActionRing(false, "passive");
        this._quickCaptureHoldTriggered = false;
        this._suppressNextRootClick = false;
        this._recentTouch = false;

        this._nativeNavbarAdapter?.destroy();
        this._nativeNavbarAdapter = null;

        this._themeObserver?.disconnect();
        this._themeObserver = null;

        if (!this._rootEl) return;

        this._rootEl.removeEventListener("click", this._handleClick);
        this._rootEl.removeEventListener("keydown", this._handleKeydown);
        this._rootEl.removeEventListener("pointerdown", this._handlePointerDown);
        this._rootEl.removeEventListener("pointermove", this._handlePointerMove);
        this._rootEl.removeEventListener("pointerup", this._handlePointerUp);
        this._rootEl.removeEventListener("pointercancel", this._handlePointerCancel);
        this._rootEl.removeEventListener("pointerleave", this._handlePointerLeave);
        this._rootEl.removeEventListener("touchstart", this._handleTouchstart);
        this._rootEl.removeEventListener("touchmove", this._handleTouchmove);
        this._rootEl.removeEventListener("touchend", this._handleTouchend);
        this._rootEl.removeEventListener("touchcancel", this._handleTouchcancel);
        this._rootEl.removeEventListener(
            "animationstart",
            this._handleCueAnimationStart,
        );
        this._rootEl.removeEventListener("animationend", this._handleCueAnimationEnd);
        this._rootEl.remove();
        this._rootEl = null;
        this._triggerEl = null;
        this._notificationEl = null;
        this._svgWrapEl = null;
        this._svgEl = null;
        this._containerEl = null;
    }

    get rootEl(): HTMLElement | null {
        // External surfaces use this as both geometry anchor and focus-return
        // target; expose the native trigger, not the positioning container.
        return this.interactionElement();
    }

    get state(): PetState {
        return this._state;
    }

    get taskKind(): PetTaskKind {
        return this.displayTaskKind;
    }

    /** Set state (delegates to state machine, which triggers applyState). */
    setState(state: PetState): void {
        if (this._destroyed) return;
        if (state === this._state) return;
        this._stateMachine.forceState(state);
    }

    /**
     * Render externally supplied discovery work and unread insights.
     *
     * This is display-only: it never starts/stops a run, schedules work, or
     * marks results read. The unread badge is independent of the Pet state so
     * it can coexist with working and survive a stop.
     */
    setDiscoveryState(working: boolean, unread: boolean): void {
        if (this._destroyed) return;
        if (working === this._discoveryWorking && unread === this._discoveryUnread) return;
        const workingChanged = working !== this._discoveryWorking;
        this._discoveryWorking = working;
        this._discoveryUnread = unread;
        if (workingChanged) {
            this.applyState();
            if (working) this.playPetCue("working");
        }
        this.applyDiscoveryState();
    }

    /** Expose the state machine for event-driven transitions. */
    get stateMachine(): PetStateMachine {
        return this._stateMachine;
    }

    /** Set the current task visualized while the Pet is working. */
    setTaskKind(taskKind: PetTaskKind): void {
        if (this._destroyed) return;
        if (taskKind === this._taskKind) return;
        this._taskKind = taskKind;
        this._rootEl?.setAttribute("data-task", this.displayTaskKind);
        if (this.displayState === "working") {
            this._nativeNavbarAdapter?.refreshIcon();
            this._svgWrapEl?.setAttribute(
                "aria-label",
                getPetAriaLabel(this._getLocale(), this.displayState, this.displayTaskKind),
            );
            this.applyThemeColors();
        }
    }

    /** Set corner position. */
    setCorner(corner: PetCorner): void {
        if (this._destroyed) return;
        this._corner = corner;
        this._rootEl?.setAttribute("data-corner", corner);
        if (this._actionRingEl) {
            this._actionRingEl.setAttribute("data-corner", corner);
            this.installActionRingLayout(this._actionRingEl);
        }
    }

    get corner(): PetCorner {
        return this._corner;
    }

    get actionRingOpen(): boolean {
        return this._actionRingOpening || this._actionRingEl !== null;
    }

    /** Close the Ring for Escape and restore Pet focus after host key handling. */
    dismissActionRingFromEscape(): void {
        if (!this.actionRingOpen) return;
        // Obsidian may move focus after handling Escape. Restore Pet after the
        // key event completes so its fallback cannot win.
        this.closeActionRing(false, "passive");
        this.scheduleActionRingFocusRestore();
    }

    /** Open the action Ring. Re-opening only refreshes its inactivity timer. */
    openActionRing(): void {
        if (this._destroyed || !this._rootEl) return;
        this.clearPetCue();
        this.clearActionRingFocusRestoreTimer();
        if (this.actionRingOpen) {
            this.refreshActionRingDismissTimer();
            return;
        }

        this._actionRingOpening = true;
        this.interactionElement()?.setAttribute("aria-expanded", "true");
        if (this._destroyed || !this._rootEl || !this._actionRingOpening) return;

        const ring = this.createActionRing();
        this._rootEl.appendChild(ring);
        this._actionRingEl = ring;
        this._actionRingOpening = false;
        this.installActionRingLayout(ring);
        this.installActionRingActivityListeners(ring);
        this.installActionRingOutsideListener(ring);
        this.refreshActionRingDismissTimer();
        ring.querySelector<HTMLButtonElement>("button:not([disabled])")?.focus();
    }

    /** Close the Ring, optionally returning focus to Pet. */
    closeActionRing(
        restoreFocus = true,
        reason: ActionRingCloseReason = "passive",
    ): void {
        this.clearActionRingFocusRestoreTimer();
        if (!this.actionRingOpen) return;
        this._actionRingOpening = false;
        this._actionRingTouchCleanup?.();
        this._actionRingLayoutCleanup?.();
        this._actionRingActivityCleanup?.();
        this.clearActionRingDismissTimer();
        if (this._actionRingOutsideListener) {
            getPlatformDocument().removeEventListener(
                "pointerdown",
                this._actionRingOutsideListener,
                true,
            );
            this._actionRingOutsideListener = null;
        }
        this._actionRingEl?.remove();
        this._actionRingEl = null;
        this.interactionElement()?.setAttribute("aria-expanded", "false");
        if (restoreFocus && reason === "passive") {
            this.interactionElement()?.focus();
        }
        this._callbacks.onActionRingClosed?.(reason);
    }

    /** Flash error state for a duration then restore the previous state. */
    flashError(durationMs = 1500): void {
        if (this._destroyed) return;
        if (this._errorTimer !== null) {
            clearPlatformTimeout(this._errorTimer);
        }

        this.clearPetCue();
        this._rootEl?.setAttribute("data-state", "error");
        this._rootEl?.classList.add("pa-pagelet-pet--error");
        this._nativeNavbarAdapter?.refreshIcon();
        if (!this._phoneArtwork) this.applyThemeColors();

        this._errorTimer = setPlatformTimeout(() => {
            this._errorTimer = null;
            if (this._destroyed) return;
            this._rootEl?.classList.remove("pa-pagelet-pet--error");
            // Read current state from state machine (not a stale capture)
            this._state = this._stateMachine.state;
            this.applyState();
        }, durationMs);
    }

    /** Clean up all resources. */
    destroy(): void {
        if (this._destroyed) return;
        this._destroyed = true;
        if (this._errorTimer !== null) {
            clearPlatformTimeout(this._errorTimer);
            this._errorTimer = null;
        }
        this.unmount();
    }

    // -----------------------------------------------------------------------
    // Internals
    // -----------------------------------------------------------------------

    private applyState(): void {
        if (!this._rootEl || !this._svgEl) return;
        this._rootEl.setAttribute("data-state", this.displayState);
        this._rootEl.setAttribute("data-task", this.displayTaskKind);
        this._svgWrapEl?.setAttribute(
            "aria-label",
            getPetAriaLabel(this._getLocale(), this.displayState, this.displayTaskKind),
        );
        this.applyThemeColors();
        this._nativeNavbarAdapter?.refreshIcon();
    }

    /** Artwork state: discovery work can be shown without owning the state machine. */
    private get displayState(): PetState {
        return this._discoveryWorking ? "working" : this._state;
    }

    /** Artwork task: current-note discovery work replaces the configured task. */
    private get displayTaskKind(): PetTaskKind {
        return this._discoveryWorking ? "discovery" : this._taskKind;
    }

    private applyDiscoveryState(): void {
        const root = this._rootEl;
        if (root) {
            if (this._discoveryWorking) {
                root.setAttribute("data-discovery-working", "true");
            } else {
                root.removeAttribute("data-discovery-working");
            }
            if (this._discoveryUnread) {
                root.setAttribute("data-discovery-unread", "true");
            } else {
                root.removeAttribute("data-discovery-unread");
            }
        }
        this._nativeNavbarAdapter?.refreshIcon();
    }

    private playStateTransitionCue(prev: PetState, next: PetState): void {
        if (prev === "resting" && next === "idle") {
            this.playPetCue("wake");
        } else if (prev === "idle" && next === "resting") {
            this.playPetCue("rest");
        } else if (next === "working") {
            this.playPetCue("working");
        }
    }

    private playPetCue(cue: "wake" | "rest" | "working" | "nudge"): boolean {
        const root = this._rootEl;
        // Phone artwork loops independently. Only the reminder is a one-shot cue.
        if (cue !== "nudge" && root?.classList.contains("pa-pagelet-pet--continuous")) return false;
        if (
            !root
            || !root.isConnected
            || !this._cueDocument
            || root.classList.contains("pa-pagelet-pet--error")
            || this.actionRingOpen
            || root.ownerDocument?.visibilityState !== "visible"
        ) return false;

        root.setAttribute("data-pet-cue", cue);
        return true;
    }

    /** Report the first visible frame of a one-shot reminder. */
    playNudgeCue(key: string, onStart: () => void): void {
        if (this.displayState !== "nudge" || this._nudgeKey === key) return;
        const root = this._rootEl;
        const trigger = this._triggerEl;
        const oldNotification = this._notificationEl;
        if (!root || !trigger) return;
        if (this._nativeNavbarAdapter) {
            // The native navbar hides this root, so CSS animationstart cannot
            // report the cue. Drive the existing frame animation instead and
            // let the adapter fire onStart on the first displayed frame.
            this._nudgeKey = key;
            this._nudgeOnStart = onStart;
            this._nativeNavbarAdapter.playNudgeCue(() => {
                const start = this._nudgeOnStart;
                this._nudgeOnStart = null;
                start?.();
            });
            return;
        }
        const overlap = this._nudgeKey !== null;
        if (!this.playPetCue("nudge")) return;
        this._nudgeKey = key;
        this._nudgeOnStart = onStart;
        if (overlap && oldNotification) {
            // Re-setting the same CSS value does not restart the animation.
            const nextNotification = trigger.ownerDocument.win.createSpan();
            nextNotification.className = oldNotification.className;
            trigger.insertBefore(nextNotification, oldNotification);
            oldNotification.remove();
            this._notificationEl = nextNotification;
        }
    }

    cancelStaleNudgeCue(currentKey: string): void {
        if (this._nudgeKey !== null && this._nudgeKey !== currentKey) this.clearPetCue();
    }

    private clearPetCue(): void {
        this._rootEl?.removeAttribute("data-pet-cue");
        this._nudgeKey = null;
        this._nudgeOnStart = null;
        this._nativeNavbarAdapter?.cancelNudgeCue();
    }

    private setCueDocument(doc: Document | null): void {
        this._cueDocument?.removeEventListener(
            "visibilitychange",
            this._handleDocumentVisibilityChange,
        );
        this._cueDocument = doc;
        doc?.addEventListener(
            "visibilitychange",
            this._handleDocumentVisibilityChange,
        );
    }

    private detachCueLifecycle(): void {
        this.clearPetCue();
        this._cueWindowMigrationCleanup?.();
        this._cueWindowMigrationCleanup = null;
        this.setCueDocument(null);
    }

    private mountNativeNavbar(root: HTMLElement): void {
        if (!this._app) return;
        this._nativeNavbarAdapter = installPetNativeNavbar({
            app: this._app,
            root,
            isCurrent: () => this._rootEl === root && !this._destroyed,
            getTitle: () => getPetAriaLabel(this._getLocale(), this.displayState, this.displayTaskKind),
            getVisualState: () => ({
                state: this.displayState,
                taskKind: this.displayTaskKind,
                isError: this._rootEl === root
                    && root.classList.contains("pa-pagelet-pet--error"),
                unread: this._discoveryUnread,
            }),
            getActions: () => this.getPetActions(),
            onShortActivation: () => this.handleShortActivation(),
            onNudgeCueInterrupted: () => {
                if (this._nudgeOnStart !== null) this.clearPetCue();
            },
        });
    }

    private clearTouchSuppression(): void {
        if (this._touchSuppressTimer !== null) {
            clearPlatformTimeout(this._touchSuppressTimer);
            this._touchSuppressTimer = null;
        }
    }

    private suppressClicksAfterTouch(): void {
        this._recentTouch = true;
        this.clearTouchSuppression();
        this._touchSuppressTimer = setPlatformTimeout(() => {
            this._touchSuppressTimer = null;
            if (this._destroyed) return;
            this._recentTouch = false;
        }, 400);
    }

    private clearQuickCaptureHoldTimer(): void {
        if (this._quickCaptureHoldTimer !== null) {
            clearPlatformTimeout(this._quickCaptureHoldTimer);
            this._quickCaptureHoldTimer = null;
        }
        this._rootEl?.removeAttribute("data-capture-hold");
    }

    private handleShortActivation(): void {
        if (this.actionRingOpen) {
            this.closeActionRing(true, "passive");
            return;
        }
        this._callbacks.onOpenDetail();
    }

    private interactionElement(): HTMLElement | null {
        return this._triggerEl ?? this._rootEl;
    }

    private isWithinRootMoveThreshold(
        gesture: Pick<RootGesture, "startX" | "startY">,
        clientX: number,
        clientY: number,
    ): boolean {
        const dx = clientX - gesture.startX;
        const dy = clientY - gesture.startY;
        return dx * dx + dy * dy <= ROOT_GESTURE_MOVE_THRESHOLD_PX ** 2;
    }

    private isMatchingTouch(
        gesture: Extract<RootGesture, { source: "touch" }>,
        touch: Touch,
    ): boolean {
        return gesture.touchIdentifier === null
            || touch.identifier === undefined
            || touch.identifier === gesture.touchIdentifier;
    }

    private installRootGestureDocumentGuard(): void {
        this.clearRootGestureDocumentGuard();
        const doc = this.interactionElement()?.ownerDocument
            ?? getOptionalPlatformDocument();
        // Legacy/test seams can start a hold before mounting. A mounted Pet
        // always has an ownerDocument, but the unmounted seam must fail safe
        // instead of throwing.
        if (!doc) return;
        const handlePointerDown = (e: PointerEvent) => {
            const gesture = this._rootGesture;
            if (!gesture) return;
            if (gesture.source !== "pointer" || e.pointerId !== gesture.pointerId) {
                this.cancelRootGestureAndRollbackOpenedRing();
            }
        };
        const handleTouchStart = (e: TouchEvent) => {
            const gesture = this._rootGesture;
            if (!gesture) return;
            if (
                gesture.source !== "touch"
                || e.touches.length !== 1
                || !this.isMatchingTouch(gesture, e.touches[0])
            ) {
                this.cancelRootGestureAndRollbackOpenedRing();
            }
        };
        doc.addEventListener("pointerdown", handlePointerDown, true);
        doc.addEventListener("touchstart", handleTouchStart, true);
        this._rootGestureDocumentCleanup = () => {
            doc.removeEventListener("pointerdown", handlePointerDown, true);
            doc.removeEventListener("touchstart", handleTouchStart, true);
            this._rootGestureDocumentCleanup = null;
        };
    }

    private clearRootGestureDocumentGuard(): void {
        this._rootGestureDocumentCleanup?.();
    }

    private startRootHold(gesture: RootGesture): void {
        if (this._destroyed) return;
        this.clearQuickCaptureHoldTimer();
        this._rootGesture = gesture;
        this.installRootGestureDocumentGuard();
        this._quickCaptureHoldTriggered = false;
        this._suppressNextRootClick = false;
        this._rootEl?.setAttribute("data-capture-hold", "true");
        this._quickCaptureHoldTimer = setPlatformTimeout(() => {
            this._quickCaptureHoldTimer = null;
            if (
                this._destroyed
                || !this._rootGesture
                || !this._rootGesture.valid
            ) {
                return;
            }
            this._quickCaptureHoldTriggered = true;
            this._rootEl?.removeAttribute("data-capture-hold");
            const gesture = this._rootGesture;
            const ringWasAlreadyOpen = this.actionRingOpen;
            this.openActionRing();
            if (
                gesture
                && this._rootGesture === gesture
                && !ringWasAlreadyOpen
                && this.actionRingOpen
            ) {
                gesture.openedActionRing = true;
            }
        }, ACTION_RING_HOLD_MS);
    }

    private startPointerHold(e: PointerEvent): void {
        this.startRootHold({
            source: "pointer",
            pointerId: e.pointerId,
            startX: e.clientX,
            startY: e.clientY,
            valid: true,
            openedActionRing: false,
        });
    }

    private startTouchHold(touch: Touch): void {
        this.startRootHold({
            source: "touch",
            touchIdentifier: touch.identifier ?? null,
            startX: touch.clientX,
            startY: touch.clientY,
            valid: true,
            openedActionRing: false,
        });
    }

    private finishPointerGesture(): void {
        this.clearQuickCaptureHoldTimer();
        this.clearRootGestureDocumentGuard();
        const holdTriggered = this._quickCaptureHoldTriggered;
        this._quickCaptureHoldTriggered = false;
        this._rootGesture = null;
        if (holdTriggered) this._suppressNextRootClick = true;
    }

    private cancelRootGesture(): void {
        if (this._rootGesture) {
            this._rootGesture.valid = false;
            this._suppressNextRootClick = true;
        }
        this.clearRootGestureDocumentGuard();
        this.clearQuickCaptureHoldTimer();
        this._quickCaptureHoldTriggered = false;
    }

    private cancelRootGestureAndRollbackOpenedRing(): void {
        const ringOpenedByGesture = Boolean(
            this._rootGesture?.openedActionRing
            && this.actionRingOpen,
        );
        this.cancelRootGesture();
        if (!ringOpenedByGesture) return;
        this.closeActionRing(false, "passive");
        this.scheduleActionRingFocusRestore();
    }

    private isActionRingEvent(e?: Event): boolean {
        const target = e?.target as Node | null | undefined;
        return Boolean(this._actionRingEl && target && this._actionRingEl.contains(target));
    }

    private createActionRing(): HTMLElement {
        const doc = getPlatformDocument();
        const ring = doc.win.createDiv();
        ring.id = this._actionRingId;
        ring.className = "pa-pagelet-action-ring";
        ring.setAttribute("data-corner", this._corner);
        ring.setAttribute(
            "data-mobile-toolbar",
            this.mobileToolbarMounted()
                ? "true"
                : "false",
        );
        ring.setAttribute("role", "group");
        const labels = getPetActionRingLabels(this._getLocale());
        ring.setAttribute("aria-label", labels.ariaLabel);

        type ActiveActionTouch = {
            target: HTMLButtonElement;
            valid: boolean;
            startX: number;
            startY: number;
        };
        let activeActionTouch: ActiveActionTouch | null = null;
        const isWithinTouchMoveThreshold = (gesture: ActiveActionTouch, touch: Touch): boolean => {
            const dx = touch.clientX - gesture.startX;
            const dy = touch.clientY - gesture.startY;
            return dx * dx + dy * dy <= ROOT_GESTURE_MOVE_THRESHOLD_PX ** 2;
        };
        const stopActionTouchTracking = () => {
            doc.removeEventListener("touchstart", handleDocumentTouchChange, true);
            doc.removeEventListener("touchmove", handleDocumentTouchChange, true);
            doc.removeEventListener("touchend", handleDocumentTouchEnd, true);
            doc.removeEventListener("touchcancel", handleDocumentTouchCancel, true);
            activeActionTouch = null;
            if (this._actionRingTouchCleanup === stopActionTouchTracking) {
                this._actionRingTouchCleanup = null;
            }
        };
        const handleDocumentTouchChange = (e: TouchEvent) => {
            if (!activeActionTouch) return;
            if (
                e.touches.length !== 1
                || !isWithinTouchMoveThreshold(activeActionTouch, e.touches[0])
            ) {
                activeActionTouch.valid = false;
            }
        };
        const handleDocumentTouchEnd = (e: TouchEvent) => {
            if (!activeActionTouch) return;
            if (e.touches.length > 0 || e.changedTouches.length !== 1) {
                activeActionTouch.valid = false;
            }
            if (
                e.touches.length === 0
                && !activeActionTouch.target.contains(e.target as Node | null)
            ) {
                stopActionTouchTracking();
            }
        };
        const handleDocumentTouchCancel = () => {
            stopActionTouchTracking();
        };
        const startActionTouchTracking = (target: HTMLButtonElement, e: TouchEvent) => {
            if (activeActionTouch) {
                activeActionTouch.valid = false;
                return;
            }
            const touch = e.touches[0];
            activeActionTouch = {
                target,
                valid: e.touches.length === 1 && touch !== undefined,
                startX: touch?.clientX ?? 0,
                startY: touch?.clientY ?? 0,
            };
            doc.addEventListener("touchstart", handleDocumentTouchChange, true);
            doc.addEventListener("touchmove", handleDocumentTouchChange, true);
            doc.addEventListener("touchend", handleDocumentTouchEnd, true);
            doc.addEventListener("touchcancel", handleDocumentTouchCancel, true);
            this._actionRingTouchCleanup = stopActionTouchTracking;
        };

        const items = this.getPetActions(labels);
        for (const item of items) {
            const btn = doc.win.createEl("button");
            btn.className = "pa-pagelet-action-ring-item";
            btn.setAttribute("type", "button");
            btn.setAttribute("data-action", item.action);
            btn.setAttribute("aria-label", item.label);
            if (this._phoneArtwork) {
                setIcon(btn, item.icon);
            } else {
                const icon = createPetActionIcon(btn.ownerDocument, item.action);
                icon.setAttribute("class", "svg-icon");
                btn.appendChild(icon);
            }
            const visibleLabel = doc.win.createSpan();
            visibleLabel.className = "pa-pagelet-action-ring-label";
            visibleLabel.textContent = item.label;
            btn.appendChild(visibleLabel);
            const cb = item.callback;
            if (!cb) {
                btn.setAttribute("disabled", "");
                btn.setAttribute("aria-disabled", "true");
            }
            let actionExecuted = false;
            const executeAction = () => {
                if (actionExecuted || !cb) return;
                actionExecuted = true;
                this.closeActionRing(false, "action");
                cb();
            };
            btn.addEventListener("touchstart", (e) => {
                e.stopPropagation();
                startActionTouchTracking(btn, e);
            }, { passive: true });
            btn.addEventListener("touchmove", (e) => {
                e.stopPropagation();
                if (!activeActionTouch || activeActionTouch.target !== btn) return;
                if (
                    e.touches.length !== 1
                    || !isWithinTouchMoveThreshold(activeActionTouch, e.touches[0])
                ) {
                    activeActionTouch.valid = false;
                }
            }, { passive: true });
            btn.addEventListener("touchend", (e) => {
                e.stopPropagation();
                e.preventDefault();
                this.suppressClicksAfterTouch();
                if (!activeActionTouch || activeActionTouch.target !== btn) return;
                const gesture = activeActionTouch;
                const gestureValid = gesture.valid;
                stopActionTouchTracking();
                if (!gestureValid || e.touches.length > 0 || e.changedTouches.length !== 1) return;
                const changedTouch = e.changedTouches[0];
                if (!isWithinTouchMoveThreshold(gesture, changedTouch)) return;
                executeAction();
            });
            btn.addEventListener("touchcancel", (e) => {
                e.stopPropagation();
                this.suppressClicksAfterTouch();
                stopActionTouchTracking();
            });
            btn.addEventListener("click", (e) => {
                e.stopPropagation();
                if (this._recentTouch) return;
                executeAction();
            });
            btn.addEventListener("keydown", (e) => {
                if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    e.stopPropagation();
                    executeAction();
                }
            });
            ring.appendChild(btn);
        }

        return ring;
    }

    private getPetActions(
        labels = getPetActionRingLabels(this._getLocale()),
    ): PetActionItem[] {
        const locale = this._getLocale();
        return [
            {
                action: "capture",
                icon: "notebook-pen",
                label: labels.capture,
                quickTitle: pageletT("pagelet.pet.hold.capture", locale),
                callback: this._callbacks.onQuickCaptureOpen,
            },
            {
                action: "discover",
                icon: "compass",
                label: labels.discover,
                quickTitle: pageletT("pagelet.pet.hold.discover", locale),
                callback: this._callbacks.onDiscover,
            },
            {
                action: "shareCard",
                icon: "share-2",
                label: labels.shareCard,
                quickTitle: pageletT("pagelet.pet.hold.shareCard", locale),
                callback: this._callbacks.onShareCard,
            },
        ];
    }

    private installActionRingLayout(ring: HTMLElement): void {
        this._actionRingLayoutCleanup?.();
        const root = this._rootEl;
        if (!root || typeof root.getBoundingClientRect !== "function") return;
        const doc = root.ownerDocument ?? getPlatformDocument();
        const win = doc.defaultView ?? getOptionalPlatformWindow();
        if (!win) return;
        const reposition = () => {
            if (this._actionRingEl !== ring || !ring.isConnected) return;
            const rootRect = root.getBoundingClientRect();
            const visualViewport = win.visualViewport;
            const visualViewportRect = {
                left: visualViewport?.offsetLeft ?? 0,
                top: visualViewport?.offsetTop ?? 0,
                width: visualViewport?.width
                    ?? win.innerWidth
                    ?? doc.documentElement.clientWidth,
                height: visualViewport?.height
                    ?? win.innerHeight
                    ?? doc.documentElement.clientHeight,
            };
            const buttons = Array.from(ring.children) as HTMLElement[];
            const mobileToolbarMounted = this.mobileToolbarMounted();
            const phoneLayout = usesPhoneActionRingLayout(doc);
            const containerRect = !mobileToolbarMounted
                && typeof this._containerEl?.getBoundingClientRect === "function"
                ? this._containerEl.getBoundingClientRect()
                : null;
            const viewport = containerRect
                && containerRect.width > 0
                && containerRect.height > 0
                ? intersectActionRingViewport(visualViewportRect, {
                    left: containerRect.left,
                    top: containerRect.top,
                    width: containerRect.width,
                    height: containerRect.height,
                })
                : visualViewportRect;
            const safeAreaInsets = readActionRingSafeAreaInsets(doc);
            const positions = computeActionRingLayout({
                viewport,
                anchor: {
                    left: rootRect.left,
                    top: rootRect.top,
                    width: rootRect.width,
                    height: rootRect.height,
                },
                items: buttons.map((button) => {
                    const rect = typeof button.getBoundingClientRect === "function"
                        ? button.getBoundingClientRect()
                        : null;
                    return {
                        // offset* is layout geometry before the entry
                        // scale animation; transformed client rects can
                        // underestimate the final hit target.
                        width: button.offsetWidth > 0
                            ? button.offsetWidth
                            : rect?.width ?? 44,
                        height: button.offsetHeight > 0
                            ? button.offsetHeight
                            : rect?.height ?? 44,
                    };
                }),
                corner: this._corner,
                mobileToolbar: phoneLayout,
                mobileToolbarMounted,
                safeAreaInsets,
            });
            const originLeft = mobileToolbarMounted
                ? rootRect.left
                : rootRect.left + rootRect.width / 2;
            const originTop = mobileToolbarMounted
                ? rootRect.top + rootRect.height + ACTION_RING_VIEWPORT_GUTTER_PX
                : rootRect.top + rootRect.height / 2;
            buttons.forEach((button, index) => {
                const position = positions[index];
                if (!position || typeof button.style?.setProperty !== "function") return;
                button.style.setProperty(
                    "--pa-action-ring-x",
                    `${position.left - originLeft}px`,
                );
                button.style.setProperty(
                    "--pa-action-ring-y",
                    `${position.top - originTop}px`,
                );
            });
        };
        reposition();
        win.addEventListener("resize", reposition);
        win.addEventListener("orientationchange", reposition);
        win.visualViewport?.addEventListener("resize", reposition);
        win.visualViewport?.addEventListener("scroll", reposition);
        this._actionRingLayoutCleanup = () => {
            win.removeEventListener("resize", reposition);
            win.removeEventListener("orientationchange", reposition);
            win.visualViewport?.removeEventListener("resize", reposition);
            win.visualViewport?.removeEventListener("scroll", reposition);
            if (this._actionRingLayoutCleanup) this._actionRingLayoutCleanup = null;
        };
    }

    private mobileToolbarMounted(): boolean {
        const root = this._rootEl as (HTMLElement & { classList?: DOMTokenList }) | null;
        return Boolean(root?.classList?.contains("pa-pagelet-pet--mobile-toolbar"));
    }

    private installActionRingOutsideListener(ring: HTMLElement): void {
        const doc = getPlatformDocument();
        const dismissOnOutside = (e: Event) => {
            const target = e.target as Node | null;
            if (target && (ring.contains(target) || this._rootEl?.contains(target))) return;
            // Pointer default focus runs after this capture listener. Restore
            // Pet on the next task so the passive-close focus contract wins.
            this.closeActionRing(false, "passive");
            this.scheduleActionRingFocusRestore();
        };
        this._actionRingOutsideListener = dismissOnOutside;
        doc.addEventListener("pointerdown", dismissOnOutside, true);
    }

    private installActionRingActivityListeners(ring: HTMLElement): void {
        this._actionRingActivityCleanup?.();
        const pause = () => this.clearActionRingDismissTimer();
        const resume = () => this.refreshActionRingDismissTimer();
        const refresh = () => this.refreshActionRingDismissTimer();
        ring.addEventListener("focusin", pause, { passive: true });
        ring.addEventListener("focusout", resume, { passive: true });
        ring.addEventListener("keydown", refresh, { passive: true });
        ring.addEventListener("pointerdown", pause, { passive: true });
        ring.addEventListener("pointermove", refresh, { passive: true });
        ring.addEventListener("pointerup", resume, { passive: true });
        ring.addEventListener("pointercancel", resume, { passive: true });
        ring.addEventListener("touchstart", pause, { passive: true });
        ring.addEventListener("touchend", resume, { passive: true });
        ring.addEventListener("touchcancel", resume, { passive: true });
        this._actionRingActivityCleanup = () => {
            ring.removeEventListener("focusin", pause);
            ring.removeEventListener("focusout", resume);
            ring.removeEventListener("keydown", refresh);
            ring.removeEventListener("pointerdown", pause);
            ring.removeEventListener("pointermove", refresh);
            ring.removeEventListener("pointerup", resume);
            ring.removeEventListener("pointercancel", resume);
            ring.removeEventListener("touchstart", pause);
            ring.removeEventListener("touchend", resume);
            ring.removeEventListener("touchcancel", resume);
            if (this._actionRingActivityCleanup) this._actionRingActivityCleanup = null;
        };
    }

    private refreshActionRingDismissTimer(): void {
        this.clearActionRingDismissTimer();
        if (!this.actionRingOpen || this.actionRingHasFocus()) return;
        this._actionRingDismissTimer = setPlatformTimeout(() => {
            this._actionRingDismissTimer = null;
            if (this.actionRingHasFocus()) return;
            this.closeActionRing(true, "passive");
        }, ACTION_RING_DISMISS_MS);
    }

    private actionRingHasFocus(): boolean {
        const ring = this._actionRingEl;
        if (!ring) return false;
        const activeElement = ring.ownerDocument?.activeElement ?? null;
        return Boolean(activeElement && ring.contains(activeElement));
    }

    private clearActionRingDismissTimer(): void {
        if (this._actionRingDismissTimer !== null) {
            clearPlatformTimeout(this._actionRingDismissTimer);
            this._actionRingDismissTimer = null;
        }
    }

    private scheduleActionRingFocusRestore(): void {
        this.clearActionRingFocusRestoreTimer();
        this._actionRingFocusRestoreTimer = setPlatformTimeout(() => {
            this._actionRingFocusRestoreTimer = null;
            if (this._destroyed || this.actionRingOpen) return;
            this.interactionElement()?.focus();
        }, 0);
    }

    private clearActionRingFocusRestoreTimer(): void {
        if (this._actionRingFocusRestoreTimer !== null) {
            clearPlatformTimeout(this._actionRingFocusRestoreTimer);
            this._actionRingFocusRestoreTimer = null;
        }
    }

    private consumeQuickCaptureHold(): boolean {
        this.clearQuickCaptureHoldTimer();
        const triggered = this._quickCaptureHoldTriggered;
        this._quickCaptureHoldTriggered = false;
        return triggered;
    }

    private openQuickCapture(): void {
        if (this._destroyed) return;
        this._callbacks.onQuickCaptureOpen?.();
    }

    private applyThemeColors(isLight?: boolean): void {
        if (!this._svgEl) return;
        this.clearPetCue();
        const state =
            !this._phoneArtwork &&
            this._rootEl?.getAttribute("data-state") === "error"
                ? "error"
                : this.displayState;
        updatePetSvgState(
            this._svgEl,
            state,
            isLight ?? this.detectLightTheme(),
            this.displayTaskKind,
            this._phoneArtwork,
        );
    }

    private detectLightTheme(): boolean {
        // Walk up to find a [data-theme="light"] ancestor or check
        // common Obsidian theme classes.
        const doc = getPlatformDocument();
        const root = doc.documentElement;
        if (root.getAttribute("data-theme") === "light") return true;
        if (doc.body.classList.contains("theme-light")) return true;
        return false;
    }
}
