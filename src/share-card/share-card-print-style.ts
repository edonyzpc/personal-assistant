/* Copyright 2023 edonyzpc */

/** Share Card Xerox needs a visible trace even when it has no H1-H3. */
export const SHARE_CARD_BODY_XEROX_PARAMETERS = {
    lowFrequency: "0.01 0.02",
    lowOctaves: 2,
    lowScale: 1.6,
    highFrequency: "0.6",
    highOctaves: 2,
    highScale: 1.25,
    echoDx: 1.3,
    echoDy: 0.9,
    echoOpacity: 0.25,
    seed: 6,
    filterBounds: { x: "-8%", y: "-18%", width: "116%", height: "136%" },
} as const;

const SHARE_CARD_HEADING_XEROX_PARAMETERS = {
    lowFrequency: "0.01 0.02",
    lowOctaves: 2,
    lowScale: 5,
    highFrequency: "1",
    highOctaves: 2,
    highScale: 1.4,
    dx: -3,
    dy: -3,
    ghostOpacity: 0.28,
    seed: 6,
} as const;

const SHARE_CARD_INK_PARAMETERS = {
    spread: 0.05,
    dropout: 0.05,
} as const;

export interface ShareCardPrintStyleReport {
    headingRunCount: number;
    bodyRunCount: number;
    filterIds: string[];
}

const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
const SHARE_CARD_PRINT_INTENSITY = 0.75;
const PROTECTED_TAGS = new Set([
    "canvas", "code", "img", "kbd", "picture", "pre", "samp", "svg",
]);
const PROTECTED_CLASSES = [
    "pa-share-card-resource-placeholder",
    "pa-share-card-visual-block",
    "block-language-mermaid",
    "internal-embed",
    "media-embed",
    "mermaid",
];

let nextShareCardPrintFilterSequence = 0;

function allocateFilterId(kind: "heading" | "body"): string {
    nextShareCardPrintFilterSequence += 1;
    return `pa-share-card-print-${kind}-${nextShareCardPrintFilterSequence}`;
}

function isProtectedElement(element: Element): boolean {
    if (PROTECTED_TAGS.has(element.tagName.toLowerCase())) return true;
    return PROTECTED_CLASSES.some((className) => element.classList.contains(className));
}

function isPrintWrapper(element: Element): boolean {
    return element.classList.contains("pa-share-card-print-text");
}

function appendFilterReference(element: HTMLElement, filterId: string): void {
    element.style.setProperty("filter", `url(#${filterId})`);
}

function appendTurbulence(
    filter: SVGElement,
    result: string,
    frequency: string,
    octaves: number,
    seed: number,
): void {
    const turbulence = createElement(filter.ownerDocument, "feTurbulence", {
        baseFrequency: frequency,
        numOctaves: String(octaves),
        result,
        seed: String(seed),
        stitchTiles: "noStitch",
        type: "turbulence",
    });
    filter.appendChild(turbulence);
}

function appendDisplacement(
    filter: SVGElement,
    input: string,
    noise: string,
    result: string,
    scale: number,
): void {
    const displacement = createElement(filter.ownerDocument, "feDisplacementMap", {
        in: input,
        in2: noise,
        result,
        scale: String(scale),
        xChannelSelector: "R",
        yChannelSelector: "G",
    });
    filter.appendChild(displacement);
}

function createElement(
    ownerDocument: Document,
    tagName: keyof SVGElementTagNameMap,
    attributes: Readonly<Record<string, string>>,
): SVGElement {
    const element = ownerDocument.win.createSvg(tagName);
    for (const [name, value] of Object.entries(attributes)) {
        element.setAttribute(name, value);
    }
    return element;
}

function appendFilterDefinition(
    cardEl: HTMLElement,
    filterId: string,
    filterBounds: Readonly<Record<"x" | "y" | "width" | "height", string>>,
): SVGElement {
    const svg = createElement(cardEl.ownerDocument, "svg", {
        "aria-hidden": "true",
        "focusable": "false",
        "height": "0",
        "width": "0",
    });
    svg.classList.add("pa-share-card-print-defs");

    const defs = createElement(cardEl.ownerDocument, "defs", {});
    const filter = createElement(cardEl.ownerDocument, "filter", {
        id: filterId,
        "color-interpolation-filters": "sRGB",
        filterUnits: "objectBoundingBox",
        ...filterBounds,
    });
    defs.appendChild(filter);
    svg.appendChild(defs);
    cardEl.appendChild(svg);
    return filter;
}

function appendXeroxFilterDefinition(
    cardEl: HTMLElement,
    filterId: string,
    intensity: number,
): void {
    const parameters = SHARE_CARD_HEADING_XEROX_PARAMETERS;
    const filter = appendFilterDefinition(cardEl, filterId, {
        x: "-10%",
        y: "-25%",
        width: "120%",
        height: "500%",
    });
    appendTurbulence(filter, "lowNoise", parameters.lowFrequency, parameters.lowOctaves, parameters.seed);
    appendDisplacement(
        filter,
        "SourceGraphic",
        "lowNoise",
        "warped",
        parameters.lowScale * intensity,
    );
    const firstComposite = createElement(cardEl.ownerDocument, "feComposite", {
        in: "SourceGraphic",
        in2: "warped",
        operator: "atop",
        result: "mergedBase",
    });
    filter.appendChild(firstComposite);
    appendTurbulence(filter, "highNoise", parameters.highFrequency, parameters.highOctaves, parameters.seed);
    appendDisplacement(
        filter,
        "mergedBase",
        "highNoise",
        "grained",
        parameters.highScale * intensity,
    );
    const secondComposite = createElement(cardEl.ownerDocument, "feComposite", {
        in: "mergedBase",
        in2: "grained",
        operator: "atop",
        result: "offsetBase",
    });
    filter.appendChild(secondComposite);
    const offset = createElement(cardEl.ownerDocument, "feOffset", {
        in: "offsetBase",
        dx: String(parameters.dx * intensity),
        dy: String(parameters.dy * intensity),
        result: "shiftedInk",
    });
    filter.appendChild(offset);
    const ghost = createElement(cardEl.ownerDocument, "feComponentTransfer", {
        in: "SourceGraphic",
        result: "registrationGhost",
    });
    ghost.appendChild(createElement(cardEl.ownerDocument, "feFuncA", {
        type: "linear",
        slope: String(parameters.ghostOpacity * intensity),
    }));
    filter.appendChild(ghost);
    filter.appendChild(createElement(cardEl.ownerDocument, "feComposite", {
        in: "shiftedInk",
        in2: "registrationGhost",
        operator: "over",
        result: "printedInk",
    }));
    appendInkTexture(filter, parameters.seed, intensity);
}

function appendXeroxBodyFilterDefinition(
    cardEl: HTMLElement,
    filterId: string,
    intensity: number,
): void {
    const parameters = SHARE_CARD_BODY_XEROX_PARAMETERS;
    const filter = appendFilterDefinition(cardEl, filterId, parameters.filterBounds);
    appendTurbulence(filter, "lowNoise", parameters.lowFrequency, parameters.lowOctaves, parameters.seed);
    appendDisplacement(
        filter,
        "SourceGraphic",
        "lowNoise",
        "warped",
        parameters.lowScale * intensity,
    );
    appendTurbulence(filter, "highNoise", parameters.highFrequency, parameters.highOctaves, parameters.seed);
    appendDisplacement(
        filter,
        "warped",
        "highNoise",
        "grained",
        parameters.highScale * intensity,
    );

    const echo = createElement(cardEl.ownerDocument, "feOffset", {
        in: "grained",
        dx: String(parameters.echoDx * intensity),
        dy: String(parameters.echoDy * intensity),
        result: "echo",
    });
    filter.appendChild(echo);
    const faintEcho = createElement(cardEl.ownerDocument, "feComponentTransfer", {
        in: "echo",
        result: "faintEcho",
    });
    faintEcho.appendChild(createElement(cardEl.ownerDocument, "feFuncA", {
        type: "linear",
        slope: String(parameters.echoOpacity * intensity),
    }));
    filter.appendChild(faintEcho);
    filter.appendChild(createElement(cardEl.ownerDocument, "feComposite", {
        in: "grained",
        in2: "faintEcho",
        operator: "over",
        result: "printedInk",
    }));
    appendInkTexture(filter, parameters.seed, intensity);
}

/** Keep the owner's selected preview algorithm on both heading and body ink. */
function appendInkTexture(filter: SVGElement, seed: number, intensity: number): void {
    const parameters = SHARE_CARD_INK_PARAMETERS;
    filter.appendChild(createElement(filter.ownerDocument, "feMorphology", {
        in: "printedInk",
        operator: "dilate",
        radius: String(parameters.spread * intensity),
        result: "spreadInk",
    }));
    appendTurbulence(filter, "tonerNoise", ".9", 2, seed);
    filter.appendChild(createElement(filter.ownerDocument, "feColorMatrix", {
        in: "tonerNoise",
        type: "matrix",
        values: "0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  1 0 0 0 0",
        result: "tonerAlpha",
    }));
    const tonerMask = createElement(filter.ownerDocument, "feComponentTransfer", {
        in: "tonerAlpha",
        result: "tonerMask",
    });
    tonerMask.appendChild(createElement(filter.ownerDocument, "feFuncA", {
        type: "linear",
        slope: "8",
        intercept: String(1 - parameters.dropout * intensity * 12),
    }));
    filter.appendChild(tonerMask);
    filter.appendChild(createElement(filter.ownerDocument, "feComposite", {
        in: "spreadInk",
        in2: "tonerMask",
        operator: "in",
        result: "wornInk",
    }));
    filter.appendChild(createElement(filter.ownerDocument, "feOffset", {
        in: "wornInk",
        dx: "0",
        dy: "0",
    }));
}

/**
 * SnapDOM puts the card into an SVG foreignObject before rasterizing it. In that
 * image document, a CSS filter URL cannot resolve the card's fragment defs.
 * Repoint only the themed capture card's text runs to copies of those same local
 * SVG filters, then restore the preview reference after PNG conversion.
 */
export function prepareShareCardPrintStyleForCapture(cardEl: HTMLElement): () => void {
    const wrappers = Array.from(
        cardEl.querySelectorAll<HTMLElement>(".pa-share-card-print-text"),
    );
    if (wrappers.length === 0) return () => undefined;

    const filters = new Map<string, Element>();
    for (const definition of Array.from(cardEl.querySelectorAll(".pa-share-card-print-defs"))) {
        if (definition.parentElement !== cardEl || definition.namespaceURI !== SVG_NAMESPACE) {
            continue;
        }
        const filter = definition.querySelector("filter");
        const filterId = filter?.getAttribute("id") ?? "";
        if (!filter || !/^pa-share-card-print-(?:heading|body)-\d+$/u.test(filterId)
            || !filter.outerHTML) {
            throw new Error("Share Card print filter definition is incomplete.");
        }
        filters.set(filterId, filter.cloneNode(true) as Element);
    }

    const originalFilters = wrappers.map((wrapper) => wrapper.style.getPropertyValue("filter"));
    const captureFilters = originalFilters.map((reference, index) => {
        const match = /^url\(["']?#([^"'()]+)["']?\)$/u.exec(reference.trim());
        const originalId = match?.[1];
        const definition = originalId ? filters.get(originalId) : undefined;
        if (!definition) {
            throw new Error("Share Card print filter reference cannot be captured.");
        }
        // Shared SVG filter resources can drop multiline text during capture.
        // Give each run a distinct payload without changing its ink primitives.
        const filter = definition.cloneNode(true) as Element;
        const filterId = `${originalId}-run-${index}`;
        filter.setAttribute("id", filterId);
        const svg = `<svg xmlns="${SVG_NAMESPACE}"><defs>${filter.outerHTML}</defs></svg>`;
        return `url("data:image/svg+xml,${encodeURIComponent(svg)}#${filterId}")`;
    });

    const restore = (): void => {
        wrappers.forEach((wrapper, index) => {
            wrapper.style.setProperty("filter", originalFilters[index]);
        });
    };
    try {
        wrappers.forEach((wrapper, index) => {
            wrapper.style.setProperty("filter", captureFilters[index]);
        });
    } catch (error) {
        restore();
        throw error;
    }
    return restore;
}

/**
 * Apply the shared Xerox texture to one final card clone. Prepared Markdown
 * prototypes stay unstyled, so print styling never reruns a processor.
 */
export function applyShareCardPrintStyle(
    cardEl: HTMLElement,
    bodyEl: HTMLElement,
): ShareCardPrintStyleReport {
    if (bodyEl.querySelector(".pa-share-card-print-text")) {
        return { headingRunCount: 0, bodyRunCount: 0, filterIds: [] };
    }

    const headingFilterId = allocateFilterId("heading");
    const bodyFilterId = allocateFilterId("body");
    let headingRunCount = 0;
    let bodyRunCount = 0;

    const wrapTextRun = (
        parent: HTMLElement,
        run: readonly ChildNode[],
        isHeading: boolean,
    ): void => {
        const text = run.map((node) => node.textContent ?? "").join("");
        if (text.trim().length === 0) return;
        const wrapper = parent.ownerDocument.win.createSpan();
        wrapper.classList.add("pa-share-card-print-text");
        wrapper.setAttribute(
            "data-pa-share-card-print-text",
            isHeading ? "heading" : "body",
        );
        parent.insertBefore(wrapper, run[0] ?? null);
        for (const node of run) wrapper.appendChild(node);
        appendFilterReference(wrapper, isHeading ? headingFilterId : bodyFilterId);
        if (isHeading) headingRunCount += 1;
        else bodyRunCount += 1;
    };

    const visit = (parent: HTMLElement, headingScope: boolean): void => {
        const children = Array.from(parent.childNodes);
        for (let index = 0; index < children.length; index += 1) {
            let end = index + 1;
            while (
                end < children.length
                && children[index].nodeType === 3
                && children[end].nodeType === 3
            ) end += 1;

            const node = children[index];
            if (node.nodeType === 3) {
                wrapTextRun(parent, children.slice(index, end), headingScope);
                index = end - 1;
                continue;
            }
            if (node.nodeType !== 1) continue;
            const element = node as HTMLElement;
            if (isProtectedElement(element) || isPrintWrapper(element)) continue;
            const tagName = element.tagName.toLowerCase();
            visit(element, headingScope || tagName === "h1" || tagName === "h2" || tagName === "h3");
        }
    };

    visit(bodyEl, false);
    const intensity = SHARE_CARD_PRINT_INTENSITY;
    const filterIds: string[] = [];
    if (headingRunCount > 0) {
        appendXeroxFilterDefinition(cardEl, headingFilterId, intensity);
        filterIds.push(headingFilterId);
    }
    if (bodyRunCount > 0) {
        appendXeroxBodyFilterDefinition(cardEl, bodyFilterId, intensity);
        filterIds.push(bodyFilterId);
    }
    return { headingRunCount, bodyRunCount, filterIds };
}
