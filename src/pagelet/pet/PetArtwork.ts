/* Copyright 2023 edonyzpc */

import type { PetActionId } from "./types";

const SVG_NAMESPACE = "http://www.w3.org/2000/svg";

export const PAGE_PATH =
    "M 6.4 1.7 H 12.5 Q 13.75 1.7 14.6 2.55 L 18.05 6 Q 18.9 6.85 18.9 8.1 V 17 Q 18.9 20.3 15.6 20.3 H 6.4 Q 3.1 20.3 3.1 17 V 5 Q 3.1 1.7 6.4 1.7 Z M 13.4 2 V 5.55 Q 13.4 7.2 15.05 7.2 H 18.55";

export const NUDGE_EYES = "M 8.25 10.55 v 1.45 M 13.75 10.55 v 1.45";
export const NUDGE_SMILE = "M 8.6 14.8 q 2.4 2.2 4.8 0";

export const FACES = {
    idle: "M 8.35 11.25 v 1.65 M 13.65 11.25 v 1.65",
    resting: "M 7 12.55 q 1.4 1.45 2.8 0 M 12.2 12.55 q 1.4 1.45 2.8 0 M 6.9 6.3 h 2.85 l -2.85 2.8 h 2.85",
    nudge: `${NUDGE_EYES} ${NUDGE_SMILE}`,
    error: "M 11 9.1 V 13.4 M 11 16.25 v .08",
} as const;

export const TASK_MARKS = {
    review: "M 8.5 15 l 1.75 1.65 3.4 -3.4",
    connection: "M 8 14.85 H 14 M 8 14.4 v .9 M 14 14.4 v .9",
    summary: "M 8.15 13.7 h 5.7 M 8.15 16.4 h 3.8",
    background: "M 13.5 15.6 A 2.75 2.75 0 1 1 10.5 12.6 Q 10.65 15.45 13.5 15.6 Z",
} as const;

export const MENU_PATHS: Record<PetActionId, string> = {
    capture:
        "M11.2 3.8H6.3Q2.6 3.8 2.6 7.5V15.9Q2.6 19.6 6.3 19.6H14.7Q18.4 19.6 18.4 15.9V10.8 M8.2 14L9 10.8L17.2 2.6Q18.4 1.4 19.6 2.6Q20.8 3.8 19.6 5L11.4 13.2Z",
    review:
        "M13.1 5.9C13.9 11.1 14.9 12.2 20 13C14.9 13.8 13.9 14.9 13.1 20.1C12.3 14.9 11.3 13.8 6.2 13C11.3 12.2 12.3 11.1 13.1 5.9Z M5.6 1.9V8.3 M2.4 5.1H8.8",
    discover:
        "M7.05 4.8A2.5 2.5 0 1 1 2.05 4.8A2.5 2.5 0 1 1 7.05 4.8Z M19.95 4.8A2.5 2.5 0 1 1 14.95 4.8A2.5 2.5 0 1 1 19.95 4.8Z M13.5 17.5A2.5 2.5 0 1 1 8.5 17.5A2.5 2.5 0 1 1 13.5 17.5Z M4.55 7.3V8.1C4.55 11.7 11 9.8 11 13.6V15 M17.45 7.3V8.1C17.45 11.7 11 9.8 11 13.6",
    shareCard:
        "M7.2 8.4H6.45Q3.4 8.4 3.4 11.45V17Q3.4 20.05 6.45 20.05H15.55Q18.6 20.05 18.6 17V11.45Q18.6 8.4 15.55 8.4H14.8 M11 13.6V1.75 M7.45 5.3L11 1.75L14.55 5.3",
};

export function createPetActionIcon(doc: Document, action: PetActionId): SVGSVGElement {
    const svg = doc.createElementNS(SVG_NAMESPACE, "svg");
    svg.setAttribute("viewBox", "0 0 22 22");
    svg.setAttribute("width", "22");
    svg.setAttribute("height", "22");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke-width", "1.65");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");

    const path = doc.createElementNS(SVG_NAMESPACE, "path");
    path.setAttribute("d", MENU_PATHS[action]);
    svg.appendChild(path);
    return svg;
}
