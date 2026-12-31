/* Copyright 2023 edonyzpc */

import type { PetNativeNavbarVisualState } from "./types";

export type PetNativeFrame =
    | "blink"
    | "dot0"
    | "dot1"
    | "dot2"
    | "dip"
    | "rise"
    | "rebound";

const PAGE_PATH = "M 6.4 1.7 H 12.5 Q 13.75 1.7 14.6 2.55 L 18.05 6 Q 18.9 6.85 18.9 8.1 V 17 Q 18.9 20.3 15.6 20.3 H 6.4 Q 3.1 20.3 3.1 17 V 5 Q 3.1 1.7 6.4 1.7 Z M 13.4 2 V 5.55 Q 13.4 7.2 15.05 7.2 H 18.55";
const FACES = {
    idle: "M 8.35 11.25 v 1.65 M 13.65 11.25 v 1.65",
    resting: "M 7 12.55 q 1.4 1.45 2.8 0 M 12.2 12.55 q 1.4 1.45 2.8 0 M 6.9 6.3 h 2.85 l -2.85 2.8 h 2.85",
    nudge: "M 8.25 10.55 v 1.45 M 13.75 10.55 v 1.45 M 8.6 14.8 q 2.4 2.2 4.8 0",
    error: "M 11 9.1 V 13.4 M 11 16.25 v .08",
} as const;
const TASK_MARKS = {
    review: "M 8.5 15 l 1.75 1.65 3.4 -3.4",
    connection: "M 8 14.85 H 14 M 8 14.4 v .9 M 14 14.4 v .9",
    summary: "M 8.15 13.7 h 5.7 M 8.15 16.4 h 3.8",
    background: "M 13.5 15.6 A 2.75 2.75 0 1 1 10.5 12.6 Q 10.65 15.45 13.5 15.6 Z",
} as const;
const NUDGE_BADGES = {
    static: [3.3, 2.13],
    dip: [4.68, 1.94],
    rise: [2.28, 2.1],
    rebound: [2.65, 2.04],
} as const;

const iconCache = new Map<string, string>();

export function getNativePetIconKey(visual: PetNativeNavbarVisualState): string {
    return visual.isError
        ? "error"
        : visual.state === "working"
            ? `working:${visual.taskKind}`
            : visual.state;
}

export function getNativePetIcon(
    doc: Document,
    visual: PetNativeNavbarVisualState,
    frame?: PetNativeFrame,
): string | null {
    const key = getNativePetIconKey(visual);
    const cacheKey = frame === undefined ? key : `${key}:${frame}`;
    const cached = iconCache.get(cacheKey);
    if (cached) return cached;

    // Draw the mask at 22 points @3x to match host navbar sizing.
    const canvas = doc.win.createEl("canvas");
    canvas.width = 66;
    canvas.height = 66;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;

    const stroke = (path: string): void => ctx.stroke(new Path2D(path));
    const dot = (x: number, y: number, radius: number): void => {
        ctx.beginPath();
        ctx.arc(x, y, radius, 0, 2 * Math.PI);
        ctx.fill();
    };
    const state = visual.isError ? "error" : visual.state;
    const nudgeBadge = frame === "dip" || frame === "rise" || frame === "rebound"
        ? NUDGE_BADGES[frame]
        : NUDGE_BADGES.static;
    const [nudgeY, nudgeRadius] = nudgeBadge;

    ctx.scale(3, 3);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.lineWidth = 1.65;
    stroke(PAGE_PATH);
    if (state === "working") {
        if (!frame) {
            for (const x of [7.7, 11, 14.3]) dot(x, 10.5, 0.98);
        } else {
            [7.7, 11, 14.3].forEach((x, index) => {
                const isSelected = frame === `dot${index}`;
                dot(x, isSelected ? 8.9 : 10.9, isSelected ? 1.22 : 0.88);
            });
        }
        ctx.lineWidth = 1.38;
        stroke(TASK_MARKS[visual.taskKind]);
    } else {
        ctx.lineWidth = state === "resting" ? 1.42 : 1.78;
        stroke(state === "idle" && frame === "blink"
            ? "M7.1 12.3q1.25 1.05 2.5 0 M12.4 12.3q1.25 1.05 2.5 0"
            : FACES[state]);
    }
    if (state === "nudge") {
        ctx.globalCompositeOperation = "destination-out";
        dot(18.85, nudgeY, nudgeRadius + 1.22);
        ctx.globalCompositeOperation = "source-over";
        dot(18.85, nudgeY, nudgeRadius);
    }

    const image = canvas.toDataURL("image/png").split(",").pop();
    if (!image) return null;
    iconCache.set(cacheKey, image);
    return image;
}
