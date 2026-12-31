/* Copyright 2023 edonyzpc */

/**
 * Pagelet Pet SVG builder and updater.
 *
 * Desktop/iPad renders the shared 22-grid iPhone artwork inside a 44-grid
 * transform. Phone keeps its legacy DOM geometry and animation nodes, with
 * intentional ±0.1~0.3 jitter for its Tldraw-like hand-drawn feel (D005).
 * Do NOT tidy the decimals.
 */

import type { PetState, PetTaskKind } from "./types";
import { FACES, NUDGE_EYES, NUDGE_SMILE, PAGE_PATH, TASK_MARKS } from "./PetArtwork";
import { getPlatformDocument } from "../../platform-dom";

// ---------------------------------------------------------------------------
// SVG geometry constants
// ---------------------------------------------------------------------------

const VIEWBOX = "0 0 44 44";
const SVG_NS = "http://www.w3.org/2000/svg";
type PetSvgState = PetState | "error";

const BODY_D = "M10.2 8.3 L30 8 L36.1 14.2 L36 37.8 L10 38.1 Z";
const FOLD_D = "M30 8.1 L29.9 14.2 L36 14";

const PHONE_OUTLINE_STROKE_WIDTH = 1.6;
const PHONE_DETAIL_STROKE_WIDTH = 1.4;
const PAGE_STROKE_WIDTH = 1.5;
const FACE_STROKE_WIDTH = 1.6;
const RESTING_FACE_STROKE_WIDTH = 1.36;
const TASK_MARK_STROKE_WIDTH = 1.33;
const OUTLINE_STROKE_CLASS = "pa-pagelet-pet-stroke-outline";
const DETAIL_STROKE_CLASS = "pa-pagelet-pet-stroke-detail";
const ERROR_COLOR = "#ff6b6b";

const EYE_LEFT_D = "M16.8 22.1 Q19 22.9 21.2 21.8";
const EYE_RIGHT_D = "M24.8 22 Q27 23 29.1 21.9";

const SLEEP_EYE_LEFT_D = "M16 22.5 L21 22.5";
const SLEEP_EYE_RIGHT_D = "M25 22.5 L30 22.5";

const MOUTH_D = "M19 28 Q23 31 27 28";

const DOTS = [
    { cx: 18, cy: 28, r: 1.2 },
    { cx: 23, cy: 28, r: 1.2 },
    { cx: 28, cy: 28, r: 1.2 },
] as const;

const SHARED_WORKING_DOTS = [
    { cx: 7.7, cy: 10.5, r: 0.98 },
    { cx: 11, cy: 10.5, r: 0.98 },
    { cx: 14.3, cy: 10.5, r: 0.98 },
] as const;

// ---------------------------------------------------------------------------
// Color maps
// ---------------------------------------------------------------------------

const DARK_STROKE: Readonly<Record<PetState, string>> = {
    resting: "#d8d8d8",
    idle: "#f2f2f2",
    working: "#7c9eff",
    nudge: "#5dd39e",
};

const LIGHT_STROKE: Readonly<Record<PetState, string>> = {
    resting: "#2f3437",
    idle: "#1f2328",
    working: "#5a7de6",
    nudge: "#3dba82",
};

const TASK_STROKE: Readonly<Record<PetTaskKind, string>> = {
    review: "#4f73e6",
    connection: "#14936b",
    summary: "#c77700",
    background: "#7c3aed",
};

function strokeColor(state: PetSvgState, isLight: boolean, taskKind: PetTaskKind): string {
    if (state === "error") {
        return ERROR_COLOR;
    }
    if (state === "working") {
        return TASK_STROKE[taskKind];
    }
    return isLight ? LIGHT_STROKE[state] : DARK_STROKE[state];
}

function createSvgElement<K extends keyof SVGElementTagNameMap>(
    tag: K,
): SVGElementTagNameMap[K] {
    return getPlatformDocument().createElementNS(SVG_NS, tag);
}

function createPath(d: string, sw: number, color: string, cls?: string): SVGPathElement {
    const path = createSvgElement("path");
    path.setAttribute("d", d);
    path.setAttribute("fill", "none");
    path.setAttribute("stroke", color);
    path.setAttribute("stroke-width", String(sw));
    path.setAttribute("stroke-linecap", "round");
    path.setAttribute("stroke-linejoin", "round");
    if (cls) {
        path.setAttribute("class", cls);
    }
    return path;
}

function createCircle(cx: number, cy: number, r: number, color: string, cls: string): SVGCircleElement {
    const circle = createSvgElement("circle");
    circle.setAttribute("cx", String(cx));
    circle.setAttribute("cy", String(cy));
    circle.setAttribute("r", String(r));
    circle.setAttribute("fill", color);
    circle.setAttribute("class", cls);
    return circle;
}

function createText(
    x: number,
    y: number,
    fontSize: number,
    color: string,
    opacity: string,
    cls: string,
    text: string,
): SVGTextElement {
    const textEl = createSvgElement("text");
    textEl.setAttribute("x", String(x));
    textEl.setAttribute("y", String(y));
    textEl.setAttribute("font-size", String(fontSize));
    textEl.setAttribute("fill", color);
    textEl.setAttribute("opacity", opacity);
    textEl.setAttribute("font-family", "monospace");
    textEl.setAttribute("class", cls);
    textEl.textContent = text;
    return textEl;
}

function makeSleepZzz(color: string): SVGElement {
    const zzz = createSvgElement("g");
    zzz.setAttribute("class", "pa-pagelet-pet-sleep-zzz");
    zzz.appendChild(createText(34, 12, 7, color, "0.4", "pa-pagelet-pet-zzz1", "z"));
    zzz.appendChild(createText(37, 7, 5, color, "0.25", "pa-pagelet-pet-zzz2", "z"));
    return zzz;
}

function replaceSvgChildren(svgEl: SVGElement, children: SVGElement[]): void {
    while (svgEl.firstChild) {
        svgEl.removeChild(svgEl.firstChild);
    }
    for (const child of children) {
        svgEl.appendChild(child);
    }
}

export function createPetSvgElement(
    state: PetState,
    taskKind: PetTaskKind = "review",
    isLightTheme = false,
    phone = false,
): SVGSVGElement {
    const svg = createSvgElement("svg");
    svg.setAttribute("xmlns", SVG_NS);
    svg.setAttribute("viewBox", VIEWBOX);
    svg.setAttribute("width", "52");
    svg.setAttribute("height", "52");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    const color = strokeColor(state, isLightTheme, taskKind);
    const children = phone
        ? buildPhoneNodes(state, color)
        : buildSharedNodes(state, taskKind, color);
    replaceSvgChildren(svg, children);
    return svg;
}

function buildPhoneNodes(state: PetSvgState, color: string): SVGElement[] {
    const parts: SVGElement[] = [
        createPath(BODY_D, PHONE_OUTLINE_STROKE_WIDTH, color, OUTLINE_STROKE_CLASS),
        createPath(FOLD_D, PHONE_OUTLINE_STROKE_WIDTH, color, OUTLINE_STROKE_CLASS),
    ];

    switch (state) {
        case "resting": {
            parts.push(createPath(SLEEP_EYE_LEFT_D, PHONE_DETAIL_STROKE_WIDTH, color, DETAIL_STROKE_CLASS));
            parts.push(createPath(SLEEP_EYE_RIGHT_D, PHONE_DETAIL_STROKE_WIDTH, color, DETAIL_STROKE_CLASS));
            parts.push(makeSleepZzz(color));
            break;
        }

        case "idle": {
            const left = createSvgElement("g");
            left.setAttribute("class", "pa-pagelet-pet-blink-group");
            left.appendChild(createPath(EYE_LEFT_D, PHONE_DETAIL_STROKE_WIDTH, color, DETAIL_STROKE_CLASS));
            parts.push(left);

            const right = createSvgElement("g");
            right.setAttribute("class", "pa-pagelet-pet-blink-group");
            right.appendChild(createPath(EYE_RIGHT_D, PHONE_DETAIL_STROKE_WIDTH, color, DETAIL_STROKE_CLASS));
            parts.push(right);
            break;
        }

        case "working": {
            parts.push(createPath(EYE_LEFT_D, PHONE_DETAIL_STROKE_WIDTH, color, DETAIL_STROKE_CLASS));
            parts.push(createPath(EYE_RIGHT_D, PHONE_DETAIL_STROKE_WIDTH, color, DETAIL_STROKE_CLASS));

            const dots = createSvgElement("g");
            dots.setAttribute("class", "pa-pagelet-pet-think-dots");
            DOTS.forEach((dot, i) => {
                dots.appendChild(createCircle(dot.cx, dot.cy, dot.r, color, `pa-pagelet-pet-dot pa-pagelet-pet-dot-${i + 1}`));
            });
            parts.push(dots);
            break;
        }

        case "nudge": {
            const left = createSvgElement("g");
            left.setAttribute("class", "pa-pagelet-pet-blink-group");
            left.appendChild(createPath(EYE_LEFT_D, PHONE_DETAIL_STROKE_WIDTH, color, DETAIL_STROKE_CLASS));
            parts.push(left);

            const right = createSvgElement("g");
            right.setAttribute("class", "pa-pagelet-pet-blink-group");
            right.appendChild(createPath(EYE_RIGHT_D, PHONE_DETAIL_STROKE_WIDTH, color, DETAIL_STROKE_CLASS));
            parts.push(right);
            parts.push(createPath(MOUTH_D, PHONE_DETAIL_STROKE_WIDTH, color, DETAIL_STROKE_CLASS));
            break;
        }
    }

    return parts;
}

function buildSharedNodes(
    state: PetSvgState,
    taskKind: PetTaskKind,
    color: string,
): SVGElement[] {
    const artwork = createSvgElement("g");
    artwork.setAttribute("transform", "translate(4.4 5.2) scale(1.6)");
    artwork.appendChild(createPath(PAGE_PATH, PAGE_STROKE_WIDTH, color, OUTLINE_STROKE_CLASS));

    switch (state) {
        case "resting": {
            artwork.appendChild(createPath(
                FACES.resting,
                RESTING_FACE_STROKE_WIDTH,
                color,
                DETAIL_STROKE_CLASS,
            ));
            return [artwork, makeSleepZzz(color)];
        }

        case "idle":
        case "nudge": {
            const blink = createSvgElement("g");
            blink.setAttribute("class", "pa-pagelet-pet-blink-group");
            blink.appendChild(createPath(
                state === "idle" ? FACES.idle : NUDGE_EYES,
                FACE_STROKE_WIDTH,
                color,
                DETAIL_STROKE_CLASS,
            ));
            artwork.appendChild(blink);
            if (state === "nudge") {
                artwork.appendChild(createPath(
                    NUDGE_SMILE,
                    FACE_STROKE_WIDTH,
                    color,
                    DETAIL_STROKE_CLASS,
                ));
            }
            break;
        }

        case "working": {
            const dots = createSvgElement("g");
            dots.setAttribute("class", "pa-pagelet-pet-think-dots");
            SHARED_WORKING_DOTS.forEach((dot, i) => {
                const circle = createCircle(
                    dot.cx,
                    dot.cy,
                    dot.r,
                    color,
                    `pa-pagelet-pet-dot pa-pagelet-pet-dot-${i + 1}`,
                );
                dots.appendChild(circle);
            });
            artwork.appendChild(dots);
            artwork.appendChild(createPath(
                TASK_MARKS[taskKind],
                TASK_MARK_STROKE_WIDTH,
                color,
                DETAIL_STROKE_CLASS,
            ));
            break;
        }

        case "error": {
            artwork.appendChild(createPath(FACES.error, FACE_STROKE_WIDTH, color, DETAIL_STROKE_CLASS));
            break;
        }
    }

    return [artwork];
}

// ---------------------------------------------------------------------------
// DOM updater — mutates an existing SVG element in place
// ---------------------------------------------------------------------------

/**
 * Update an existing SVG element to reflect the given state and theme.
 * Replaces all children (cheap — max ~10 nodes). This avoids state-leak
 * where e.g. the nudge mouth lingers after switching to idle.
 */
export function updatePetSvgState(
    svgEl: SVGElement,
    state: PetSvgState,
    isLightTheme: boolean,
    taskKind: PetTaskKind = "review",
    phone = false,
): void {
    const color = strokeColor(state, isLightTheme, taskKind);
    const children = phone
        ? buildPhoneNodes(state, color)
        : buildSharedNodes(state, taskKind, color);
    replaceSvgChildren(svgEl, children);
}
