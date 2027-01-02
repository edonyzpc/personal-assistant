/* Copyright 2023 edonyzpc */

import type { App } from "obsidian";

const RASTER_IMAGE_EXTENSIONS = new Set([
    "png",
    "jpg",
    "jpeg",
    "webp",
    "avif",
    "gif",
]);

const EXISTING_VISUAL_PATTERN = /!\[[^\]]*\]\([^)]*\)|!\[\[[^\]]*\]\]|<img\b|(^|\n)\s*```mermaid\b/i;

export function createReadingImage(
    app: App | undefined,
    doc: Document,
    anchorPath: string | undefined,
    sourcePaths: readonly string[],
    body: string,
    isAllowed: (path: string) => boolean,
): HTMLImageElement | null {
    if (
        !app
        || !anchorPath
        || !sourcePaths.includes(anchorPath)
        || body.trim().length === 0
        || EXISTING_VISUAL_PATTERN.test(body)
    ) return null;

    const anchorFile = app.vault.getFileByPath(anchorPath);
    if (anchorFile?.extension !== "md") return null;

    const embeds = app.metadataCache.getFileCache(anchorFile)?.embeds ?? [];
    for (const embed of embeds) {
        if (/^(?:[a-z][\w+.-]*:|\/\/)/i.test(embed.link.trim())) continue;
        const file = app.metadataCache.getFirstLinkpathDest(embed.link, anchorPath);
        if (!file || !RASTER_IMAGE_EXTENSIONS.has(file.extension.toLowerCase()) || !isAllowed(file.path)) continue;

        const image = doc.win.createEl("img");
        image.alt = file.basename;
        image.className = "pa-pagelet-reading-image";
        image.decoding = "async";
        image.addEventListener("error", () => { image.remove(); });
        image.src = app.vault.getResourcePath(file);
        return image;
    }
    return null;
}
