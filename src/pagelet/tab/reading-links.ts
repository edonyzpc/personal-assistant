/**
 * Display-only source links for the reading tab.
 *
 * Markdown inline code that exactly matches a current, verified source path is
 * shown as an Obsidian native internal link. The Markdown itself is never
 * rewritten: the transformation only touches the already published native DOM,
 * after MarkdownRenderer has built tables and fenced code.
 */

export interface ReadingSourceRef {
    path: string;
    title?: string;
}

const DECORATED_LINK = "data-pa-reading-source-link";

function stripMarkdownExtension(path: string): string {
    return path.replace(/\.md$/i, "") || path;
}

function baseLabel(ref: ReadingSourceRef): string {
    const title = ref.title?.trim();
    if (title) return stripMarkdownExtension(title);
    const segment = ref.path.split("/").pop() ?? ref.path;
    return stripMarkdownExtension(segment) || ref.path;
}

/**
 * Replace exact inline-code source paths with native internal links.
 *
 * Idempotent: links created here are unwrapped first so a refresh always
 * reflects the current source mapping, including removal after revocation.
 */
export function decorateReadingSourceLinks(
    host: HTMLElement,
    refs: readonly ReadingSourceRef[],
    onSourcePathClick?: (path: string) => void,
): void {
    const doc = host.ownerDocument;
    for (const link of Array.from(host.querySelectorAll<HTMLElement>("a"))) {
        if (link.getAttribute(DECORATED_LINK) === null) continue;
        const path = link.getAttribute("data-href") ?? link.getAttribute(DECORATED_LINK) ?? "";
        const parent = link.parentElement;
        if (!path || !parent) {
            link.remove();
            continue;
        }
        const code = doc.win.createEl("code");
        code.textContent = path;
        parent.insertBefore(code, link);
        link.remove();
    }
    if (refs.length === 0 || !onSourcePathClick) return;

    const byPath = new Map<string, ReadingSourceRef>();
    for (const ref of refs) {
        if (ref.path && !byPath.has(ref.path)) byPath.set(ref.path, ref);
    }
    const baseCounts = new Map<string, number>();
    for (const ref of byPath.values()) {
        const base = baseLabel(ref);
        baseCounts.set(base, (baseCounts.get(base) ?? 0) + 1);
    }
    const labels = new Map<string, string>();
    for (const [path, ref] of byPath) {
        const base = baseLabel(ref);
        labels.set(path, (baseCounts.get(base) ?? 0) > 1 ? stripMarkdownExtension(path) : base);
    }
    const labelCounts = new Map<string, number>();
    for (const label of labels.values()) labelCounts.set(label, (labelCounts.get(label) ?? 0) + 1);
    for (const [path, label] of labels) {
        if ((labelCounts.get(label) ?? 0) > 1) labels.set(path, path);
    }

    for (const code of Array.from(host.querySelectorAll<HTMLElement>("code"))) {
        if (code.closest("pre") || code.closest("a") || code.closest("button")
            || code.closest(".internal-embed")) continue;
        const path = (code.textContent ?? "").trim();
        const parent = code.parentElement;
        if (!path || !parent || !byPath.has(path)) continue;
        const link = doc.win.createEl("a");
        link.className = "internal-link";
        link.setAttribute("data-href", path);
        link.setAttribute("href", path);
        link.setAttribute(DECORATED_LINK, path);
        link.textContent = labels.get(path) ?? stripMarkdownExtension(path);
        link.addEventListener("click", (event) => {
            event.preventDefault();
            event.stopPropagation();
            onSourcePathClick(path);
        });
        parent.insertBefore(link, code);
        code.remove();
    }
}
