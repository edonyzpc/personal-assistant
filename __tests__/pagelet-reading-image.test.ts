/* Copyright 2023 edonyzpc */

import { afterAll, beforeEach, describe, expect, it, jest } from "@jest/globals";

import { createReadingImage } from "../src/pagelet/tab/reading-image";
import { installObsidianDocumentHelpers } from "./helpers/obsidian-dom";

const { JSDOM } = require("jsdom") as {
    JSDOM: new (html: string) => { window: Window & typeof globalThis };
};

const dom = new JSDOM("<!doctype html><html><body></body></html>");
const document = installObsidianDocumentHelpers(dom.window.document);

type TestFile = {
    path: string;
    name: string;
    basename: string;
    extension: string;
};

type TestEmbed = { link: string };

function makeFile(path: string, extension: string): TestFile {
    const name = path.split("/").pop() ?? path;
    return {
        path,
        name,
        basename: extension ? name.slice(0, -(extension.length + 1)) : name,
        extension,
    };
}

function makeApp(options: {
    anchorFile?: TestFile | null;
    embeds?: TestEmbed[];
    resolve?: (linkpath: string) => TestFile | null;
    resourcePath?: string;
} = {}) {
    const anchorFile = options.anchorFile ?? makeFile("notes/anchor.md", "md");
    const imageFile = makeFile("attachments/cover.png", "png");
    return {
        vault: {
            getFileByPath: jest.fn((_path: string) => anchorFile),
            getResourcePath: jest.fn((_file: TestFile) => options.resourcePath ?? "app://local/attachments/cover.png"),
        },
        metadataCache: {
            getFileCache: jest.fn(() => ({ embeds: options.embeds ?? [] })),
            getFirstLinkpathDest: jest.fn((linkpath: string, _sourcePath: string) => (
                options.resolve ? options.resolve(linkpath) : linkpath === "attachments/cover.png" ? imageFile : null
            )),
        },
    };
}

beforeEach(() => {
    document.body.replaceChildren();
});

afterAll(() => {
    dom.window.close();
});

describe("createReadingImage", () => {
    it("creates an image from the first resolvable local raster attachment", () => {
        const anchorFile = makeFile("notes/anchor.md", "md");
        const vectorFile = makeFile("attachments/vector.svg", "svg");
        const imageFile = makeFile("attachments/cover.png", "png");
        const app = makeApp({
            anchorFile,
            embeds: [{ link: "attachments/vector.svg" }, { link: "attachments/cover.png" }],
            resolve: linkpath => (
                linkpath === "attachments/vector.svg" ? vectorFile
                    : linkpath === "attachments/cover.png" ? imageFile
                        : null
            ),
        });

        const image = createReadingImage(
            app as never,
            document,
            "notes/anchor.md",
            ["notes/other.md", "notes/anchor.md"],
            "A reading without visuals.", () => true,
        );

        expect(image).not.toBeNull();
        expect(image?.src).toBe("app://local/attachments/cover.png");
        expect(image?.alt).toBe("cover");
        expect(image?.className).toBe("pa-pagelet-reading-image");
        expect(image?.decoding).toBe("async");
        expect(app.vault.getFileByPath).toHaveBeenCalledWith("notes/anchor.md");
        expect(app.metadataCache.getFirstLinkpathDest).toHaveBeenNthCalledWith(1, "attachments/vector.svg", "notes/anchor.md");
        expect(app.metadataCache.getFirstLinkpathDest).toHaveBeenNthCalledWith(2, "attachments/cover.png", "notes/anchor.md");
        expect(app.vault.getResourcePath).toHaveBeenCalledWith(imageFile);

        document.body.appendChild(image!);
        image?.dispatchEvent(new dom.window.Event("error"));
        expect(image?.isConnected).toBe(false);
    });

    it("does not draw when the verified source list does not contain the anchor path", () => {
        const app = makeApp();

        const image = createReadingImage(
            app as never,
            document,
            "notes/anchor.md",
            ["notes/other.md"],
            "A reading without visuals.", () => true,
        );

        expect(image).toBeNull();
        expect(app.vault.getFileByPath).not.toHaveBeenCalled();
        expect(app.metadataCache.getFileCache).not.toHaveBeenCalled();
    });

    it("checks the resolved attachment path before giving the host a resource URL", () => {
        const app = makeApp({
            embeds: [{ link: "cover.png" }],
            resolve: () => makeFile("private/cover.png", "png"),
        });
        const allowed = jest.fn((path: string) => !path.startsWith("private/"));
        const image = createReadingImage(
            app as never, document, "notes/anchor.md", ["notes/anchor.md"], "Text", allowed,
        );
        expect(allowed).toHaveBeenCalledWith("private/cover.png");
        expect(image).toBeNull();
        expect(app.vault.getResourcePath).not.toHaveBeenCalled();
    });

    it("does not draw for an external link", () => {
        const app = makeApp({
            embeds: [{ link: "https://example.com/remote.png" }],
            resolve: () => null,
        });

        const image = createReadingImage(
            app as never,
            document,
            "notes/anchor.md",
            ["notes/anchor.md"],
            "A reading without visuals.", () => true,
        );

        expect(image).toBeNull();
        expect(app.metadataCache.getFirstLinkpathDest).not.toHaveBeenCalled();
        expect(app.vault.getResourcePath).not.toHaveBeenCalled();
    });

    it("does not draw when no supported local image is available", () => {
        const app = makeApp({
            embeds: [{ link: "attachments/vector.svg" }],
            resolve: () => makeFile("attachments/vector.svg", "svg"),
        });

        const image = createReadingImage(
            app as never,
            document,
            "notes/anchor.md",
            ["notes/anchor.md"],
            "A reading without visuals.", () => true,
        );

        expect(image).toBeNull();
        expect(app.vault.getResourcePath).not.toHaveBeenCalled();
    });

    it("does not duplicate an image already present in the reading body", () => {
        const app = makeApp({
            embeds: [{ link: "attachments/cover.png" }],
        });

        const image = createReadingImage(
            app as never,
            document,
            "notes/anchor.md",
            ["notes/anchor.md"],
            "A reading that already has ![existing](attachments/existing.png).", () => true,
        );

        expect(image).toBeNull();
        expect(app.metadataCache.getFileCache).not.toHaveBeenCalled();
        expect(app.vault.getResourcePath).not.toHaveBeenCalled();
    });
});
