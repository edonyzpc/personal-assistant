/* Copyright 2023 edonyzpc */

import type { PetNativeNavbarVisualState } from "./types";
import { FACES, PAGE_PATH, TASK_MARKS } from "./PetArtwork";

export type PetNativeFrame =
    | "blink"
    | "dot0"
    | "dot1"
    | "dot2"
    | "dip"
    | "rise"
    | "rebound";

const NUDGE_BADGES = {
    static: [3.3, 2.13],
    dip: [4.68, 1.94],
    rise: [2.28, 2.1],
    rebound: [2.65, 2.04],
} as const;

const iconCache = new Map<string, string>();

export function getNativePetIconKey(visual: PetNativeNavbarVisualState): string {
    const key = visual.isError
        ? "error"
        : visual.state === "working"
            ? `working:${visual.taskKind}`
            : visual.state;
    return visual.unread ? `${key}:unread` : key;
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
    // Only the nudge reminder animates the badge; unread stays at the static spot.
    const nudgeBadge = state === "nudge"
        && (frame === "dip" || frame === "rise" || frame === "rebound")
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
    if (state === "nudge" || visual.unread === true) {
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
