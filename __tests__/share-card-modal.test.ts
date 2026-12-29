jest.mock("../src/share-card/share-card-font", () => ({
    registerShareCardFontFace: jest.fn().mockResolvedValue(undefined),
    unregisterShareCardFontFace: jest.fn(),
}));

jest.mock("obsidian", () => {
    const actual = jest.requireActual<typeof import("../__mocks__/obsidian")>(
        "../__mocks__/obsidian",
    );
    type AbstractInputSuggestConstructor = typeof actual.AbstractInputSuggest;
    class LocalAbstractInputSuggest<T = unknown> extends actual.AbstractInputSuggest<T> {
        static instances: unknown[] = [];
        constructor(
            app: ConstructorParameters<AbstractInputSuggestConstructor>[0],
            inputEl: ConstructorParameters<AbstractInputSuggestConstructor>[1],
        ) {
            super(app, inputEl);
            LocalAbstractInputSuggest.instances.push(this);
        }
    }
    return { ...actual, AbstractInputSuggest: LocalAbstractInputSuggest };
});

import { AbstractInputSuggest, Notice, type App, type TFolder } from "obsidian";
import {
    ShareCardModal,
    closeAllShareCardModals,
    detectShareCardTheme,
    type ShareCardModalDependencies,
} from "../src/share-card/share-card-modal";
import {
    registerShareCardFontFace,
    unregisterShareCardFontFace,
} from "../src/share-card/share-card-font";
import { ShareCardClipboardUnavailableError } from "../src/share-card/share-card-export";
import type { ShareCardExporter } from "../src/share-card/share-card-export";
import type {
    ShareCardPreparedCompletenessSummary,
    ShareCardRenderOptions,
    ShareCardRenderer,
} from "../src/share-card/share-card-renderer";
import {
    ShareCardResourceAbortedError,
    type LocalizedShareCardResources,
    type ShareCardResourceContext,
} from "../src/share-card/share-card-resources";
import {
    ShareCardPaginationError,
    type ShareCardPaginationErrorCode,
} from "../src/share-card/share-card-paginator";
import {
    type CardPage,
    type ShareCardData,
} from "../src/share-card/share-card-types";
import {
    ShareCardTestDocument,
    ShareCardTestElement,
    asDocument,
    asElement,
    flushShareCardTasks,
} from "./helpers/share-card-dom";

type NoticeConstructor = typeof Notice & {
    messages: Array<{ message?: unknown; timeout?: number }>;
};

type FolderSuggestProbe = {
    getSuggestions(query: string): TFolder[];
    open(): void;
    close(): void;
    selectSuggestion(folder: TFolder): void;
};

describe("ShareCardModal", () => {
    const notices = (Notice as NoticeConstructor).messages;
    const registerFont = jest.mocked(registerShareCardFontFace);
    const unregisterFont = jest.mocked(unregisterShareCardFontFace);
    const openedFolderSuggests: FolderSuggestProbe[] = [];
    const suggestLifecycle: string[] = [];
    const constructedFolderSuggests = (
        AbstractInputSuggest as unknown as { instances: FolderSuggestProbe[] }
    ).instances;
    const openFolderSuggest = jest.fn(function (this: FolderSuggestProbe) {
        openedFolderSuggests.push(this);
        suggestLifecycle.push("open");
    });
    const closeFolderSuggest = jest.fn(() => {
        suggestLifecycle.push("close");
    });
    const originalFolderSuggestClose = AbstractInputSuggest.prototype.close;

    beforeEach(() => {
        notices.length = 0;
        registerFont.mockReset().mockResolvedValue(undefined);
        unregisterFont.mockReset();
        openedFolderSuggests.length = 0;
        suggestLifecycle.length = 0;
        constructedFolderSuggests.length = 0;
        openFolderSuggest.mockClear();
        closeFolderSuggest.mockClear();
        Object.defineProperty(AbstractInputSuggest.prototype, "open", {
            value: openFolderSuggest,
            configurable: true,
        });
        Object.defineProperty(AbstractInputSuggest.prototype, "close", {
            value: closeFolderSuggest,
            configurable: true,
        });
    });

    afterEach(() => {
        closeAllShareCardModals();
        delete (AbstractInputSuggest.prototype as { open?: unknown }).open;
        Object.defineProperty(AbstractInputSuggest.prototype, "close", {
            value: originalFolderSuggestClose,
            writable: true,
            configurable: true,
        });
    });

    it("shows preparing state, renders responsive navigation, and cleans the Modal owner", async () => {
        const document = new ShareCardTestDocument();
        document.documentElement.classList.add("theme-dark");
        let resolvePages!: (pages: CardPage[]) => void;
        const paginate = jest.fn(() => new Promise<CardPage[]>((resolve) => {
            resolvePages = resolve;
        }));
        const renderCleanups: jest.Mock[] = [];
        const renderer = createRenderer(document, renderCleanups);
        const exporter = createExporter();
        const modal = createModal(document, {
            prepareMarkdown: () => ({ markdown: "one\n\ntwo", blocks: ["one", "two"] }),
            paginate,
            createRenderer: () => renderer,
            createExporter: () => exporter,
        });

        modal.onOpen();

        const status = document.body.querySelector(".pa-share-card-status")!;
        const viewport = document.body.querySelector(".pa-share-card-preview-viewport")!;
        viewport.clientHeight = 720;
        const actions = document.body.querySelector(".pa-share-card-actions")!;
        const title = document.body.querySelector("h2")!;
        const folderLabel = document.body.querySelector(".pa-share-card-folder-label")!;
        const folderInput = document.body.querySelector(".pa-share-card-folder-input")!;
        expect(status.textContent).toContain("Preparing");
        expect(status.getAttribute("role")).toBe("status");
        expect(status.getAttribute("aria-live")).toBe("polite");
        expect((modal.modalEl as unknown as ShareCardTestElement).getAttribute("aria-labelledby"))
            .toBe(title.id);
        expect(folderLabel.tagName).toBe("label");
        expect(folderLabel.getAttribute("for")).toBe(folderInput.id);
        const appearanceLabel = document.body.querySelector(".pa-share-card-appearance-label")!;
        const appearanceSelect = document.body.querySelector(".pa-share-card-appearance-select")!;
        expect(appearanceLabel.textContent).toBe("Appearance");
        expect(appearanceLabel.getAttribute("for")).toBe(appearanceSelect.id);
        expect(appearanceSelect.value).toBe("auto");
        expect(appearanceSelect.children.map((option) => [option.value, option.textContent]))
            .toEqual([
                ["auto", "Use Obsidian theme"],
                ["light", "Light"],
                ["light-ma-shan-zheng", "Light · Ma Shan Zheng (unavailable)"],
                ["dark", "Dark"],
            ]);
        expect(appearanceSelect.disabled).toBe(true);
        emitAppearanceChange(appearanceSelect, "auto");
        expect(viewport.hidden).toBe(true);
        expect(actions.children.every((child) => child.disabled)).toBe(true);
        expect(document.listenerCount("resize")).toBe(1);

        await flushShareCardTasks();
        resolvePages([
            { content: "one", pageIndex: 0, totalPages: 2 },
            { content: "two", pageIndex: 1, totalPages: 2 },
        ]);
        await flushShareCardTasks();

        const scale = document.body.querySelector(".pa-share-card-preview-scale")!;
        const nav = document.body.querySelector(".pa-share-card-nav")!;
        expect(detectShareCardTheme(asDocument(document))).toBe("dark");
        expect(viewport.hidden).toBe(false);
        expect(scale.style.values.get("--pa-share-card-preview-scale")).toBe("1");
        expect(nav.hidden).toBe(false);
        expect(nav.children[0]!.getAttribute("aria-label")).toBeTruthy();
        expect(nav.children[0]!.disabled).toBe(true);
        expect(nav.children[2]!.disabled).toBe(false);
        expect(nav.children[1]!.textContent).toContain("1");
        expect(actions.children[1]!.textContent).toBe("Save 2 images");
        expect(appearanceSelect.disabled).toBe(false);
        expect(paginate).toHaveBeenCalledTimes(1);
        expect(renderer.renderPage).toHaveBeenLastCalledWith(
            expect.objectContaining({ pageIndex: 0 }),
            expect.objectContaining({ theme: "dark", host: asElement(scale) }),
        );

        nav.children[2]!.click();
        await flushShareCardTasks();
        expect(nav.children[1]!.textContent).toContain("2");
        expect(nav.children[2]!.disabled).toBe(true);

        modal.onClose();
        expect(document.listenerCount("resize")).toBe(0);
        expect(renderer.cleanup).toHaveBeenCalledTimes(1);
        expect(renderCleanups.some((cleanup) => cleanup.mock.calls.length > 0)).toBe(true);
        expect((modal.contentEl as unknown as ShareCardTestElement).children).toHaveLength(0);
    });

    it("scales a narrow preview without changing the fixed render page", async () => {
        const document = new ShareCardTestDocument();
        const renderer = createRenderer(document, []);
        const modal = createModal(document, {
            prepareMarkdown: () => ({ markdown: "one", blocks: ["one"] }),
            paginate: async () => [{ content: "one", pageIndex: 0, totalPages: 1 }],
            createRenderer: () => renderer,
            createExporter: () => createExporter(),
        });

        modal.onOpen();
        const viewport = document.body.querySelector(".pa-share-card-preview-viewport")!;
        viewport.clientWidth = 270;
        await flushShareCardTasks();

        const scale = document.body.querySelector(".pa-share-card-preview-scale")!;
        expect(scale.style.values.get("--pa-share-card-preview-scale")).toBe("0.5");
        expect(scale.style.width).toBe("270px");
        expect(scale.style.height).toBe("360px");
        expect(renderer.renderPage).toHaveBeenCalledWith(
            expect.objectContaining({ content: "one" }),
            expect.objectContaining({ host: asElement(scale) }),
        );
        modal.onClose();
    });

    it("fits preview height and opens the same card at full size for inspection", async () => {
        const document = new ShareCardTestDocument();
        const renderer = createRenderer(document, []);
        const modal = createModal(document, {
            prepareMarkdown: () => ({ markdown: "one", blocks: ["one"] }),
            paginate: async () => [{ content: "one", pageIndex: 0, totalPages: 1 }],
            createRenderer: () => renderer,
            createExporter: () => createExporter(),
        });

        modal.onOpen();
        const viewport = document.body.querySelector(".pa-share-card-preview-viewport")!;
        viewport.clientHeight = 360;
        await flushShareCardTasks();

        const scale = document.body.querySelector(".pa-share-card-preview-scale")!;
        const zoom = document.body.querySelector(".pa-share-card-zoom")!;
        const zoomViewport = document.body.querySelector(".pa-share-card-zoom-viewport")!;
        const close = document.body.querySelector(".pa-share-card-zoom-close")!;
        expect(scale.style.values.get("--pa-share-card-preview-scale")).toBe("0.5");
        expect(scale.style.height).toBe("360px");
        expect(viewport.getAttribute("aria-label")).toBe("Enlarge card preview");

        viewport.click();
        expect(zoom.hidden).toBe(false);
        expect(scale.parentElement).toBe(zoomViewport);
        expect(scale.style.values.get("--pa-share-card-preview-scale")).toBe("1");
        expect(scale.style.height).toBe("720px");
        expect(document.activeElement).toBe(close);
        expect(document.listenerCount("keydown")).toBe(1);

        expect(document.dispatchWindowKeydown("Escape")).toEqual({ prevented: true, stopped: true });
        expect(zoom.hidden).toBe(true);
        expect(scale.parentElement).toBe(viewport);
        expect(scale.style.values.get("--pa-share-card-preview-scale")).toBe("0.5");
        expect(document.activeElement).toBe(viewport);
        expect(document.listenerCount("keydown")).toBe(0);

        viewport.clientHeight = 150;
        document.dispatchWindowResize();
        expect(scale.style.values.get("--pa-share-card-preview-scale")).toBe("0.45");
        expect(viewport.classList.contains("is-scrollable")).toBe(true);

        viewport.click();
        document.body.querySelector(".pa-share-card-zoom-backdrop")!.click();
        expect(zoom.hidden).toBe(true);
        expect(viewport.keydown("Enter")).toBe(true);
        expect(zoom.hidden).toBe(false);
        close.click();
        expect(zoom.hidden).toBe(true);
        modal.onClose();
        expect(document.body.querySelector(".pa-share-card-zoom")).toBeNull();
    });

    it("opens directly with the theme-selected appearance and no print-style selector", async () => {
        const document = new ShareCardTestDocument();
        const renderer = createRenderer(document, []);
        const exporter = createExporter();
        const createExporterForAppearance = jest.fn(() => exporter);
        const modal = createModal(document, {
            prepareMarkdown: () => ({ markdown: "one", blocks: ["one"] }),
            paginate: async () => [{ content: "one", pageIndex: 0, totalPages: 1 }],
            createRenderer: () => renderer,
            createExporter: createExporterForAppearance,
        });

        modal.onOpen();
        await flushShareCardTasks();

        expect(document.body.querySelector(".pa-share-card-print-style-group")).toBeNull();
        expect(document.body.querySelector("[data-print-style]")).toBeNull();
        expect(document.body.textContent).not.toContain("Original");
        expect(document.body.textContent).not.toContain("Light print");
        expect(renderer.renderPage).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ theme: "light" }),
        );
        expect(createExporterForAppearance).toHaveBeenCalledWith(
            expect.anything(),
            expect.anything(),
            renderer,
            expect.objectContaining({ theme: "light" }),
        );
        const modalData = (modal as unknown as { data: ShareCardData }).data;
        expect(JSON.stringify(modalData)).not.toContain("printStyle");

        document.body.querySelector(".pa-share-card-actions")!.children[0]!.click();
        await flushShareCardTasks();
        document.body.querySelector(".pa-share-card-actions")!.children[1]!.click();
        await flushShareCardTasks();
        expect(exporter.copyCurrentPage).toHaveBeenCalledTimes(1);
        expect(exporter.savePages).toHaveBeenCalledTimes(1);

        modal.onClose();
        modal.onOpen();
        await flushShareCardTasks();
        expect(document.body.querySelector(".pa-share-card-print-style-group")).toBeNull();
        expect(renderer.renderPage).toHaveBeenLastCalledWith(
            expect.anything(),
            expect.objectContaining({ theme: "light" }),
        );
        modal.onClose();
    });

    it("keeps the sharer local, synchronous, and shared by preview and export", async () => {
        const {
            document, renderer, exporter, createExporterForAppearance,
            localizeResources, prepareMarkdown, paginate, modal,
        } = createSharerModalFixture(1);

        modal.onOpen();
        const sharerLabel = document.body.querySelector(".pa-share-card-sharer-label")!;
        const sharerInput = document.body.querySelector(".pa-share-card-sharer-input")!;
        expect(sharerLabel.tagName).toBe("label");
        expect(sharerLabel.getAttribute("for")).toBe(sharerInput.id);
        expect(sharerLabel.textContent).toBe("Author (optional, default: EZ)");
        expect(sharerInput.getAttribute("placeholder")).toBe("Your name");
        emitShareCardInput(sharerInput, "  Ada  ");
        await flushShareCardTasks();

        expect(renderer.renderPage).toHaveBeenCalledTimes(1);
        expect(renderer.renderPage).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ sharerName: "Ada" }),
        );
        expect(createExporterForAppearance).toHaveBeenCalledTimes(1);
        expect(document.body.querySelector(".pa-share-card-actions")!.children[1]!.textContent)
            .toBe("Save image");
        const appearance = createExporterForAppearance.mock.calls[0]?.[3];
        expect(appearance).toEqual(expect.objectContaining({ sharerName: "Ada" }));

        emitShareCardInput(sharerInput, " \t ");
        expect(appearance?.sharerName).toBeUndefined();
        emitShareCardInput(sharerInput, " Grace ");
        expect(appearance?.sharerName).toBe("Grace");
        expect(renderer.updateCardSharer).toHaveBeenLastCalledWith(
            expect.objectContaining({ classList: expect.anything() }),
            "Grace",
        );
        expect(renderer.renderPage).toHaveBeenCalledTimes(1);
        expect(localizeResources).toHaveBeenCalledTimes(1);
        expect(prepareMarkdown).toHaveBeenCalledTimes(1);
        expect(paginate).toHaveBeenCalledTimes(1);

        let finishCopy!: () => void;
        (exporter.copyCurrentPage as jest.Mock).mockImplementationOnce(
            () => new Promise<void>((resolve) => {
                finishCopy = resolve;
            }),
        );
        document.body.querySelector(".pa-share-card-actions")!.children[0]!.click();
        expect(sharerInput.disabled).toBe(true);
        expect(document.body.querySelector(".pa-share-card-appearance-select")!.disabled).toBe(true);
        emitShareCardInput(sharerInput, "Blocked");
        expect(appearance?.sharerName).toBe("Grace");
        finishCopy();
        await flushShareCardTasks();
        expect(sharerInput.disabled).toBe(false);
        expect(document.body.querySelector(".pa-share-card-appearance-select")!.disabled).toBe(false);

        modal.onClose();
        modal.onOpen();
        const reopenedInput = document.body.querySelector(".pa-share-card-sharer-input")!;
        expect(reopenedInput.value).toBe("");
        await flushShareCardTasks();
        expect(createExporterForAppearance.mock.calls[1]?.[3])
            .toEqual(expect.objectContaining({ sharerName: undefined }));
        expect(renderer.renderPage).toHaveBeenLastCalledWith(
            expect.anything(),
            expect.objectContaining({ sharerName: undefined }),
        );
        modal.onClose();
    });

    it("reprepares explicit and automatic appearances while preserving the current share", async () => {
        const {
            document, renderer, createExporterForAppearance, paginate, modal,
        } = createSharerModalFixture(3);
        const prepareBlocks = jest.fn(async () => undefined);
        Object.assign(renderer, {
            prepareBlocks,
            createPreparedFitPredicate: jest.fn(() => jest.fn(async () => true)),
        });
        paginate.mockResolvedValueOnce(createPages(3)).mockResolvedValueOnce(createPages(2));
        modal.onOpen();
        await flushShareCardTasks();
        const select = document.body.querySelector(".pa-share-card-appearance-select")!;
        const name = document.body.querySelector(".pa-share-card-sharer-input")!;
        const folder = document.body.querySelector(".pa-share-card-folder-input")!;
        emitShareCardInput(name, "  Ada  ");
        folder.value = "Cards/Shared";
        const nav = document.body.querySelector(".pa-share-card-nav")!;
        nav.children[2]!.click();
        await flushShareCardTasks();
        nav.children[2]!.click();
        await flushShareCardTasks();

        emitAppearanceChange(select, "dark");
        await flushShareCardTasks();
        expect(renderer.renderPage).toHaveBeenLastCalledWith(
            expect.objectContaining({ pageIndex: 1, totalPages: 2 }),
            expect.objectContaining({ theme: "dark", sharerName: "Ada" }),
        );
        expect(createExporterForAppearance).toHaveBeenLastCalledWith(
            expect.anything(), expect.anything(), renderer,
            expect.objectContaining({ theme: "dark", sharerName: "Ada" }),
        );
        expect(name.value).toBe("  Ada  ");
        expect(folder.value).toBe("Cards/Shared");
        expect(select.disabled).toBe(false);

        document.documentElement.classList.add("theme-dark");
        emitAppearanceChange(select, "light");
        await flushShareCardTasks();
        expect(renderer.renderPage).toHaveBeenLastCalledWith(
            expect.objectContaining({ pageIndex: 1 }),
            expect.objectContaining({ theme: "light" }),
        );
        emitAppearanceChange(select, "auto");
        await flushShareCardTasks();
        expect(prepareBlocks).toHaveBeenCalledTimes(4);
        expect(createExporterForAppearance).toHaveBeenLastCalledWith(
            expect.anything(), expect.anything(), renderer,
            expect.objectContaining({ theme: "dark", sharerName: "Ada" }),
        );
        expect(renderer.renderPage).toHaveBeenLastCalledWith(
            expect.objectContaining({ pageIndex: 1 }),
            expect.objectContaining({ theme: "dark", sharerName: "Ada" }),
        );
        expect(registerFont).toHaveBeenCalledTimes(1);
        expect(renderer.cleanup).not.toHaveBeenCalled();

        modal.onClose();
        expect(unregisterFont).toHaveBeenCalledTimes(1);
        modal.onOpen();
        await flushShareCardTasks();
        expect(document.body.querySelector(".pa-share-card-appearance-select")!.value).toBe("auto");
        expect(renderer.renderPage).toHaveBeenLastCalledWith(
            expect.anything(), expect.objectContaining({ theme: "dark", sharerName: undefined }),
        );
        modal.onClose();
        expect(registerFont).toHaveBeenCalledTimes(2);
        expect(unregisterFont).toHaveBeenCalledTimes(2);
    });

    it("prepares the local Ma Shan Zheng appearance only after an independent font probe", async () => {
        const {
            document, renderer, createExporterForAppearance, paginate, modal,
        } = createSharerModalFixture(1);
        const fontFaces = installMaShanZhengFontFace(document, async () => ({ status: "loaded" }));
        modal.onOpen();
        await flushShareCardTasks();
        const select = document.body.querySelector(".pa-share-card-appearance-select")!;
        const maShanZhengOption = select.children[2]!;
        expect(fontFaces).toEqual([
            {
                family: "Ma Shan Zheng",
                source: 'local("Ma Shan Zheng"), local("Ma Shan Zheng Regular"), local("MaShanZheng-Regular")',
            },
        ]);
        expect(maShanZhengOption.disabled).toBe(false);
        expect(maShanZhengOption.textContent).toBe("Light · Ma Shan Zheng");

        emitAppearanceChange(select, "light-ma-shan-zheng");
        await flushShareCardTasks();
        expect(renderer.renderPage).toHaveBeenLastCalledWith(
            expect.anything(),
            expect.objectContaining({
                theme: "light",
                useMaShanZheng: true,
            }),
        );
        expect(paginate).toHaveBeenCalledTimes(2);
        expect(createExporterForAppearance).toHaveBeenLastCalledWith(
            expect.anything(), expect.anything(), renderer,
            expect.objectContaining({ theme: "light", useMaShanZheng: true }),
        );

        emitAppearanceChange(select, "light");
        await flushShareCardTasks();
        expect(renderer.renderPage).toHaveBeenLastCalledWith(
            expect.anything(),
            expect.objectContaining({ theme: "light", useMaShanZheng: false }),
        );
        expect(paginate).toHaveBeenCalledTimes(3);

        emitAppearanceChange(select, "light-ma-shan-zheng");
        await flushShareCardTasks();

        emitAppearanceChange(select, "auto");
        await flushShareCardTasks();
        expect(renderer.renderPage).toHaveBeenLastCalledWith(
            expect.anything(),
            expect.objectContaining({ theme: "light", useMaShanZheng: false }),
        );
        expect(paginate).toHaveBeenCalledTimes(5);

        modal.onClose();
        modal.onOpen();
        await flushShareCardTasks();
        expect(document.body.querySelector(".pa-share-card-appearance-select")!.value).toBe("auto");
        expect(renderer.renderPage).toHaveBeenLastCalledWith(
            expect.anything(),
            expect.objectContaining({ theme: "light", useMaShanZheng: false }),
        );
        expect(fontFaces).toHaveLength(2);
        modal.onClose();
    });

    it("keeps the local Ma Shan Zheng option disabled when the font is unavailable", async () => {
        const { document, renderer, modal } = createSharerModalFixture(1);
        installMaShanZhengFontFace(document, async () => {
            throw new Error("Font unavailable");
        });
        modal.onOpen();
        await flushShareCardTasks();
        const select = document.body.querySelector(".pa-share-card-appearance-select")!;
        const maShanZhengOption = select.children[2]!;

        expect(maShanZhengOption.disabled).toBe(true);
        expect(maShanZhengOption.textContent).toBe("Light · Ma Shan Zheng (unavailable)");
        expect(renderer.renderPage).toHaveBeenCalledTimes(1);
        modal.onClose();
    });

    it("freezes appearance changes through preparation and page navigation", async () => {
        const { document, renderer, localizeResources, paginate, modal } = createSharerModalFixture(2);
        modal.onOpen();
        await flushShareCardTasks();
        let finishPrepare!: (pages: CardPage[]) => void;
        paginate.mockImplementationOnce(() => new Promise<CardPage[]>((resolve) => {
            finishPrepare = resolve;
        }));
        const select = document.body.querySelector(".pa-share-card-appearance-select")!;
        emitAppearanceChange(select, "dark");
        await flushShareCardTasks();
        expect(select.disabled).toBe(true);
        emitAppearanceChange(select, "dark");
        await flushShareCardTasks();
        expect(localizeResources).toHaveBeenCalledTimes(2);
        expect(paginate).toHaveBeenCalledTimes(2);
        expect(document.body.querySelector(".pa-share-card-actions")!.children
            .every((button) => button.disabled)).toBe(true);
        finishPrepare(createPages(2));
        await flushShareCardTasks();
        expect(select.disabled).toBe(false);

        const renderNext = renderer.renderPage.getMockImplementation()!;
        let finishPage!: () => void;
        renderer.renderPage.mockImplementationOnce((...args) => new Promise((resolve) => {
            finishPage = () => resolve(renderNext(...args));
        }));
        document.body.querySelector(".pa-share-card-nav")!.children[2]!.click();
        expect(select.disabled).toBe(true);
        finishPage();
        await flushShareCardTasks();
        expect(select.disabled).toBe(false);
        modal.onClose();
    });

    it.each(["prepare", "preview"] as const)(
        "recovers from an appearance %s failure without exporting the previous theme",
        async (failureStage) => {
            const { document, renderer, exporter, modal } = createSharerModalFixture(2);
            const prepareBlocks = jest.fn(async () => undefined);
            Object.assign(renderer, {
                prepareBlocks,
                createPreparedFitPredicate: jest.fn(() => jest.fn(async () => true)),
            });
            modal.onOpen();
            await flushShareCardTasks();
            if (failureStage === "prepare") prepareBlocks.mockRejectedValueOnce(new Error("prepare failed"));
            else renderer.renderPage.mockRejectedValueOnce(new Error("preview failed"));

            const select = document.body.querySelector(".pa-share-card-appearance-select")!;
            emitAppearanceChange(select, "dark");
            await flushShareCardTasks();
            expect(select.disabled).toBe(false);
            const actions = document.body.querySelector(".pa-share-card-actions")!;
            expect(actions.children.every((button) => button.disabled)).toBe(true);
            actions.children[0]!.click();
            actions.children[1]!.click();
            expect(exporter.copyCurrentPage).not.toHaveBeenCalled();
            expect(exporter.savePages).not.toHaveBeenCalled();
            expect(document.body.querySelector(".pa-share-card-status")!.textContent)
                .toContain("Could not prepare");

            emitAppearanceChange(select, "light");
            await flushShareCardTasks();
            expect(actions.children.every((button) => button.disabled)).toBe(false);
            expect(renderer.renderPage).toHaveBeenLastCalledWith(
                expect.anything(), expect.objectContaining({ theme: "light" }),
            );
            expect(registerFont).toHaveBeenCalledTimes(1);
            modal.onClose();
            expect(unregisterFont).toHaveBeenCalledTimes(1);
        },
    );

    it("does not publish an appearance preparation completed after close", async () => {
        const { document, renderer, createExporterForAppearance, paginate, modal } = createSharerModalFixture(2);
        modal.onOpen();
        await flushShareCardTasks();
        let finishPrepare!: (pages: CardPage[]) => void;
        paginate.mockImplementationOnce(() => new Promise<CardPage[]>((resolve) => {
            finishPrepare = resolve;
        }));
        emitAppearanceChange(document.body.querySelector(".pa-share-card-appearance-select")!, "dark");
        await flushShareCardTasks();
        modal.onClose();
        finishPrepare(createPages(2));
        await flushShareCardTasks();
        expect(renderer.renderPage).toHaveBeenCalledTimes(1);
        expect(createExporterForAppearance).toHaveBeenCalledTimes(1);
        expect(document.body.querySelector(".pa-share-card-status")).toBeNull();
        expect(unregisterFont).toHaveBeenCalledTimes(1);
    });

    it("publishes a sharer name typed during block preparation", async () => {
        const {
            document, renderer, createExporterForAppearance, prepareMarkdown, paginate, modal,
        } = createSharerModalFixture(2);
        const createPreparedFitPredicate = jest.fn(() => jest.fn(async () => true));
        let finishPrepareBlocks!: () => void;
        const prepareBlocks = jest.fn((
            _blocks: readonly string[],
            _options: Omit<ShareCardRenderOptions, "host">,
        ) => new Promise<void>((resolve) => {
            finishPrepareBlocks = resolve;
        }));
        Object.assign(renderer, { createPreparedFitPredicate, prepareBlocks });

        modal.onOpen();
        await flushShareCardTasks();
        expect(prepareBlocks).toHaveBeenCalledTimes(1);
        expect(prepareBlocks.mock.calls[0]?.[1]?.sharerName).toBeUndefined();
        const sharerInput = document.body.querySelector(".pa-share-card-sharer-input")!;
        emitShareCardInput(sharerInput, "  Ada  ");
        expect(sharerInput.value).toBe("  Ada  ");
        expect(renderer.updateCardSharer).not.toHaveBeenCalled();

        finishPrepareBlocks();
        await flushShareCardTasks();

        expect(renderer.recordPreparedFinalPages).toHaveBeenCalledWith(
            expect.any(Array),
            expect.objectContaining({ sharerName: "Ada" }),
        );
        expect(renderer.renderPage).toHaveBeenLastCalledWith(
            expect.anything(),
            expect.objectContaining({ sharerName: "Ada" }),
        );
        expect(createExporterForAppearance).toHaveBeenCalledWith(
            expect.anything(),
            asDocument(document),
            renderer,
            expect.objectContaining({ sharerName: "Ada" }),
        );
        expect(prepareBlocks).toHaveBeenCalledTimes(1);
        expect(prepareMarkdown).toHaveBeenCalledTimes(1);
        expect(paginate).toHaveBeenCalledTimes(1);
        modal.onClose();
    });

    it.each([
        { label: "a new name", input: "  Ada  ", expectedName: "Ada", expectedDisplay: "Ada" },
        { label: "the default EZ signature", input: " \t ", expectedName: undefined, expectedDisplay: "EZ" },
    ])("publishes the latest sharer after an awaited prepared page render: $label", async ({
        input,
        expectedName,
        expectedDisplay,
    }) => {
        const {
            document, renderer, createExporterForAppearance, prepareMarkdown, paginate, modal,
        } = createSharerModalFixture(2);
        const prepareBlocks = jest.fn(async () => undefined);
        const createPreparedFitPredicate = jest.fn(() => jest.fn(async () => true));
        Object.assign(renderer, { prepareBlocks, createPreparedFitPredicate });
        renderer.updateCardSharer.mockImplementation((cardEl: HTMLElement, name?: string) => {
            cardEl.dataset.sharer = name || "EZ";
        });

        modal.onOpen();
        await flushShareCardTasks();
        const sharerInput = document.body.querySelector(".pa-share-card-sharer-input")!;
        const previousCard = document.body.querySelector(".pa-share-card")!;
        const appearance = createExporterForAppearance.mock.calls[0]?.[3];
        emitShareCardInput(sharerInput, "Before");
        expect(previousCard.dataset.sharer).toBe("Before");
        expect(appearance?.sharerName).toBe("Before");

        let finishRender!: () => void;
        let pendingCard: ShareCardTestElement | undefined;
        renderer.renderPage.mockImplementationOnce(async (
            _page: CardPage,
            options: Pick<ShareCardRenderOptions, "host" | "sharerName">,
        ) => {
            const card = document.createElement("div");
            card.classList.add("pa-share-card");
            card.dataset.sharer = options.sharerName || "EZ";
            pendingCard = card;
            (options.host as unknown as ShareCardTestElement).appendChild(card);
            await new Promise<void>((resolve) => {
                finishRender = resolve;
            });
            return {
                cardEl: asElement(card),
                bodyEl: asElement(document.createElement("div")),
                signal: new AbortController().signal,
                sanitizationIssues: [],
                usedPlainTextFallback: false,
                fits: () => true,
                cleanup: jest.fn(() => card.remove()),
            };
        });
        document.body.querySelector(".pa-share-card-nav")!.children[2]!.click();
        await flushShareCardTasks();
        expect(pendingCard?.dataset.sharer).toBe("Before");
        expect(sharerInput.disabled).toBe(false);

        emitShareCardInput(sharerInput, input);
        expect(previousCard.dataset.sharer).toBe(expectedDisplay);
        expect(appearance?.sharerName).toBe(expectedName);
        finishRender();
        await flushShareCardTasks();

        const publishedCards = document.body.querySelectorAll(".pa-share-card");
        expect(publishedCards).toHaveLength(1);
        expect(publishedCards[0]).toBe(pendingCard);
        expect(publishedCards[0]?.dataset.sharer).toBe(expectedDisplay);
        expect(publishedCards[0]?.dataset.sharer).toBe(appearance?.sharerName ?? "EZ");
        expect(renderer.renderPage).toHaveBeenCalledTimes(2);
        expect(prepareBlocks).toHaveBeenCalledTimes(1);
        expect(prepareMarkdown).toHaveBeenCalledTimes(1);
        expect(paginate).toHaveBeenCalledTimes(1);
        expect(createExporterForAppearance).toHaveBeenCalledTimes(1);
        modal.onClose();
    });

    it("discards and cleans a stale page render after close", async () => {
        const document = new ShareCardTestDocument();
        const renderer = createRenderer(document, []);
        const modal = createModal(document, {
            prepareMarkdown: () => ({ markdown: "one", blocks: ["one"] }),
            paginate: async () => [
                { content: "one", pageIndex: 0, totalPages: 2 },
                { content: "two", pageIndex: 1, totalPages: 2 },
            ],
            createRenderer: () => renderer,
            createExporter: () => createExporter(),
        });

        modal.onOpen();
        await flushShareCardTasks();
        let finishRender!: (handle: unknown) => void;
        renderer.renderPage.mockImplementationOnce(async (page: CardPage, options: {
            host?: HTMLElement;
        }) => {
            const card = document.createElement("div");
            card.classList.add("pa-share-card");
            (options.host as unknown as ShareCardTestElement).appendChild(card);
            const cleanup = jest.fn(() => card.remove());
            await new Promise((resolve) => {
                finishRender = resolve;
            });
            return {
                cardEl: asElement(card),
                bodyEl: asElement(document.createElement("div")),
                signal: new AbortController().signal,
                sanitizationIssues: [],
                usedPlainTextFallback: false,
                fits: () => true,
                cleanup,
            };
        });
        const nextButton = document.body
            .querySelector(".pa-share-card-nav")!.children[2]!;
        nextButton.click();
        await Promise.resolve();
        expect(nextButton.disabled).toBe(true);

        modal.onClose();
        finishRender(null);
        await flushShareCardTasks();
        const pendingCall = renderer.renderPage.mock.calls[1];
        expect(pendingCall?.[1].theme).toBe("light");
        const pendingHandle = await (renderer.renderPage.mock.results[1]!.value as Promise<{
            cleanup: jest.Mock;
        }>);
        expect(pendingHandle.cleanup).toHaveBeenCalledTimes(1);
        expect(document.body.querySelectorAll(".pa-share-card")).toHaveLength(0);
    });

    it.each([
        ["uses the configured attachment folder", "Attachments", "Attachments"],
        ["uses the configured Vault root", "/", "/"],
        ["falls back for an empty attachment setting", "", "PA-Cards"],
        ["falls back for a current-note-relative attachment setting", "./", "PA-Cards"],
        ["falls back for a nested relative attachment setting", " ./assets ", "PA-Cards"],
        ["falls back for a parent-relative attachment setting", "../assets", "PA-Cards"],
        ["falls back for a non-string attachment setting", null, "PA-Cards"],
    ])("%s", (_label, attachmentFolderPath, expectedFolder) => {
        const document = new ShareCardTestDocument();
        const getConfig = jest.fn(() => attachmentFolderPath);
        const app = {
            vault: {
                getConfig,
                getAllFolders: jest.fn(() => []),
            },
        } as unknown as App;
        const modal = createModal(document, {
            prepareMarkdown: () => ({ markdown: "one", blocks: ["one"] }),
            paginate: async () => createPages(1),
            createRenderer: () => createRenderer(document, []),
            createExporter: () => createExporter(),
        }, undefined, app);

        modal.onOpen();

        const folderInput = document.body.querySelector(".pa-share-card-folder-input")!;
        const rootDescription = document.body.querySelector(".pa-share-card-folder-root")!;
        expect((folderInput as unknown as { value: string }).value).toBe(expectedFolder);
        expect(rootDescription.hidden).toBe(expectedFolder !== "/");
        expect(folderInput.getAttribute("aria-describedby"))
            .toBe(expectedFolder === "/" ? rootDescription.id : null);
        expect(getConfig).toHaveBeenCalledWith("attachmentFolderPath");
        modal.onClose();
    });

    it("describes the Vault root only while it is selected or typed", () => {
        const { document, modal } = createSharerModalFixture(1);
        modal.onOpen();
        const folderInput = document.body.querySelector(".pa-share-card-folder-input")!;
        const rootDescription = document.body.querySelector(".pa-share-card-folder-root")!;
        (folderInput as unknown as { dispatchEvent: (event: Event) => boolean }).dispatchEvent
            = (event: Event) => {
                for (const listener of folderInput.listeners.get("input") ?? []) listener(event);
                return true;
            };

        emitShareCardInput(folderInput, " / ");
        expect(folderInput.value).toBe(" / ");
        expect(rootDescription.textContent).toBe("Vault root");
        expect(rootDescription.hidden).toBe(false);
        expect(folderInput.getAttribute("aria-describedby")).toBe(rootDescription.id);

        emitShareCardInput(folderInput, "Cards/New");
        expect(rootDescription.hidden).toBe(true);
        expect(folderInput.getAttribute("aria-describedby")).toBeNull();

        constructedFolderSuggests.at(-1)!.selectSuggestion({ path: "" } as TFolder);
        expect(folderInput.value).toBe("/");
        expect(rootDescription.hidden).toBe(false);
        expect(folderInput.getAttribute("aria-describedby")).toBe(rootDescription.id);

        emitShareCardInput(folderInput, "");
        expect(rootDescription.hidden).toBe(true);
        expect(folderInput.getAttribute("aria-describedby")).toBeNull();
        modal.onClose();
    });

    it("gates folder suggestions behind explicit Save-to input actions", async () => {
        const document = new ShareCardTestDocument();
        const folders = [
            { path: "" },
            { path: "Cards" },
            { path: "Notes/Daily" },
        ] as TFolder[];
        const app = {
            vault: {
                getConfig: () => "Cards",
                getAllFolders: jest.fn(() => folders),
            },
        } as unknown as App;
        const modal = createModal(document, {
            prepareMarkdown: () => ({ markdown: "one", blocks: ["one"] }),
            paginate: async () => createPages(1),
            createRenderer: () => createRenderer(document, []),
            createExporter: () => createExporter(),
        }, undefined, app);

        modal.onOpen();
        const folderInput = document.body.querySelector(".pa-share-card-folder-input")!;
        const nativeInputQueries: string[] = [];
        const installNativeInputWiring = (inputEl: ShareCardTestElement) => {
            inputEl.addEventListener("input", () => {
                if (document.activeElement !== inputEl) return;
                const suggestEl = constructedFolderSuggests.at(-1);
                if (!suggestEl) return;
                const query = (inputEl as unknown as HTMLInputElement).value;
                nativeInputQueries.push(query);
                if (suggestEl.getSuggestions(query).length === 0) {
                    suggestEl.close();
                } else {
                    suggestEl.open();
                }
            });
            (inputEl as unknown as { dispatchEvent: (event: Event) => boolean }).dispatchEvent
                = jest.fn((event: Event) => {
                    for (const listener of inputEl.listeners.get("input") ?? []) listener(event);
                    return true;
                });
        };
        installNativeInputWiring(folderInput);
        folderInput.focus();
        await flushShareCardTasks();
        expect(openFolderSuggest).not.toHaveBeenCalled();

        folderInput.click();
        expect(openFolderSuggest).toHaveBeenCalledTimes(1);
        expect(nativeInputQueries).toEqual(["Cards"]);
        const suggest = openedFolderSuggests[0]!;
        expect(suggest.getSuggestions("notes")).toEqual([folders[2]]);
        expect(suggest.getSuggestions("")).toEqual(folders);

        suggest.selectSuggestion(folders[2]!);
        expect((folderInput as unknown as HTMLInputElement).value).toBe("Notes/Daily");
        expect(nativeInputQueries).toEqual(["Cards", "Notes/Daily"]);
        expect(closeFolderSuggest).toHaveBeenCalledTimes(1);
        expect(openFolderSuggest).toHaveBeenCalledTimes(2);
        expect(suggestLifecycle.at(-1)).toBe("close");

        (folderInput as unknown as HTMLInputElement).value = "Missing";
        folderInput.click();
        expect(nativeInputQueries).toEqual(["Cards", "Notes/Daily", "Missing"]);
        expect(openFolderSuggest).toHaveBeenCalledTimes(2);
        expect(suggestLifecycle.at(-1)).toBe("close");

        (folderInput as unknown as HTMLInputElement).value = "Notes/Daily";
        folderInput.click();
        expect(nativeInputQueries).toEqual([
            "Cards",
            "Notes/Daily",
            "Missing",
            "Notes/Daily",
        ]);
        expect(openFolderSuggest).toHaveBeenCalledTimes(3);
        const inputClickListeners = folderInput.listeners.get("click")?.length ?? 0;
        modal.onClose();
        expect(closeFolderSuggest).toHaveBeenCalledTimes(3);
        expect(inputClickListeners).toBe(1);
        expect(folderInput.listeners.get("click")).toHaveLength(0);

        modal.onOpen();
        const reopenedInput = document.body.querySelector(".pa-share-card-folder-input")!;
        reopenedInput.focus();
        await flushShareCardTasks();
        expect(openFolderSuggest).toHaveBeenCalledTimes(3);
        reopenedInput.keydown("a");
        expect(openFolderSuggest).toHaveBeenCalledTimes(3);
        installNativeInputWiring(reopenedInput);
        (reopenedInput as unknown as HTMLInputElement).value = "Notes";
        (reopenedInput as unknown as HTMLInputElement).dispatchEvent(new Event("input"));
        expect(openFolderSuggest).toHaveBeenCalledTimes(4);
        modal.onClose();
        expect(closeFolderSuggest).toHaveBeenCalledTimes(4);

        modal.onOpen();
        const keyboardInput = document.body.querySelector(".pa-share-card-folder-input")!;
        keyboardInput.focus();
        await flushShareCardTasks();
        installNativeInputWiring(keyboardInput);
        keyboardInput.keydown("ArrowDown");
        expect(openFolderSuggest).toHaveBeenCalledTimes(5);
        modal.onClose();
        expect(closeFolderSuggest).toHaveBeenCalledTimes(5);
    });

    it("routes custom, Vault-root, and empty save destinations without persisting them", async () => {
        const document = new ShareCardTestDocument();
        const savePages = jest.fn(async (_pages: readonly CardPage[], folder = "") => ({
            savedPaths: [`${folder || "/"}/card.png`],
            attempted: 1,
        }));
        const modal = createModal(document, {
            prepareMarkdown: () => ({ markdown: "one", blocks: ["one"] }),
            paginate: async () => createPages(1),
            createRenderer: () => createRenderer(document, []),
            createExporter: () => createExporter({ savePages }),
        });
        modal.onOpen();
        await flushShareCardTasks();
        await flushShareCardTasks();

        const folderInput = (
            document.body.querySelector(".pa-share-card-folder-input")!
        ) as unknown as { value: string };
        const saveButton = document.body.querySelector(".pa-share-card-actions")!.children[1]!;

        for (const folder of ["Cards/Shared", "/", ""]) {
            folderInput.value = folder;
            saveButton.click();
            await flushShareCardTasks();
        }

        expect(savePages.mock.calls.map(([, folder]) => folder)).toEqual([
            "Cards/Shared",
            "/",
            "PA-Cards",
        ]);
        modal.onClose();
    });

    it("keeps multi-page content at the 24px baseline without smaller probes", async () => {
        const document = new ShareCardTestDocument();
        const renderer = createRenderer(document, []);
        const createPreparedFitPredicate = jest.fn((
            options: { fontSize?: number },
        ) => Object.assign(jest.fn(async () => true), {
            fontSize: options.fontSize ?? 24,
        }));
        const prepareBlocks = jest.fn(async () => undefined);
        Object.assign(renderer, { createPreparedFitPredicate, prepareBlocks });
        const paginate = jest.fn(async () => createPages(3));
        const exporter = createExporter();
        const createExporterMock = jest.fn(() => exporter);
        const modal = createModal(document, {
            prepareMarkdown: () => ({ markdown: "one\n\ntwo", blocks: ["one", "two"] }),
            paginate: paginate as unknown as NonNullable<ShareCardModalDependencies["paginate"]>,
            createRenderer: () => renderer,
            createExporter: createExporterMock,
        });

        modal.onOpen();
        await flushShareCardTasks();
        await flushShareCardTasks();

        expect(createPreparedFitPredicate.mock.calls.map(([options]) => options.fontSize))
            .toEqual([24]);
        expect(prepareBlocks).toHaveBeenCalledWith(
            ["one", "two"],
            expect.objectContaining({ fontSize: 24 }),
        );
        expect(createExporterMock).toHaveBeenCalledWith(
            expect.anything(),
            asDocument(document),
            renderer,
            expect.objectContaining({ fontSize: 24 }),
        );
        expect(renderer.recordPreparedFinalPages).toHaveBeenCalledWith(
            expect.any(Array),
            expect.objectContaining({ fontSize: 24 }),
        );
        expect(renderer.renderPage).toHaveBeenLastCalledWith(
            expect.objectContaining({ pageIndex: 0 }),
            expect.objectContaining({ fontSize: 24 }),
        );

        const nav = document.body.querySelector(".pa-share-card-nav")!;
        nav.children[2]!.click();
        await flushShareCardTasks();
        for (const [, options] of renderer.renderPage.mock.calls) {
            expect(options).toEqual(expect.objectContaining({ fontSize: 24 }));
        }
        expect(prepareBlocks).toHaveBeenCalledTimes(1);
        modal.onClose();
    });

    it.each([
        ["uses 32px when every enlarged candidate fits", { 24: 1, 26: 1, 28: 1, 30: 1, 32: 1 }, 32, [24, 26, 28, 30, 32]],
        ["uses 30px when 32px no longer fits", { 24: 1, 26: 1, 28: 1, 30: 1, 32: 2 }, 30, [24, 26, 28, 30, 32]],
        ["uses 28px when 30px no longer fits", { 24: 1, 26: 1, 28: 1, 30: 2, 32: 2 }, 28, [24, 26, 28, 30]],
        ["uses 26px when 28px no longer fits", { 24: 1, 26: 1, 28: 2, 30: 2, 32: 2 }, 26, [24, 26, 28]],
        ["keeps 24px when 26px no longer fits", { 24: 1, 26: 2, 28: 2, 30: 2, 32: 2 }, 24, [24, 26]],
    ])("%s", async (_label, counts, expectedFontSize, expectedProbedFontSizes) => {
        const document = new ShareCardTestDocument();
        const renderer = createRenderer(document, []);
        const createPreparedFitPredicate = jest.fn((options: { fontSize?: number }) => (
            Object.assign(jest.fn(async () => true), {
                fontSize: options.fontSize ?? 24,
            })
        ));
        const prepareBlocks = jest.fn(async () => undefined);
        Object.assign(renderer, {
            createPreparedFitPredicate,
            prepareBlocks,
        });
        const createExporterMock = jest.fn(() => createExporter());
        const paginate = jest.fn(async (
            _blocks: readonly string[],
            fit: { fontSize: number },
        ) => createPages(counts[fit.fontSize as keyof typeof counts]));
        const modal = createModal(document, {
            prepareMarkdown: () => ({ markdown: "one", blocks: ["one"] }),
            paginate: paginate as unknown as NonNullable<ShareCardModalDependencies["paginate"]>,
            createRenderer: () => renderer,
            createExporter: createExporterMock,
        });

        modal.onOpen();
        await flushShareCardTasks();
        await flushShareCardTasks();

        expect(createPreparedFitPredicate.mock.calls.map(([options]) => options.fontSize))
            .toEqual(expectedProbedFontSizes);
        expect(prepareBlocks).toHaveBeenCalledTimes(1);
        expect(renderer.recordPreparedFinalPages).toHaveBeenCalledWith(
            createPages(1),
            expect.objectContaining({ fontSize: expectedFontSize }),
        );
        expect(renderer.renderPage).toHaveBeenCalledWith(
            expect.objectContaining({ pageIndex: 0 }),
            expect.objectContaining({ fontSize: expectedFontSize }),
        );
        expect(createExporterMock).toHaveBeenCalledWith(
            expect.anything(),
            asDocument(document),
            renderer,
            expect.objectContaining({ fontSize: expectedFontSize }),
        );
        modal.onClose();
    });

    it.each([
        [26, 24, [24, 26]],
        [28, 26, [24, 26, 28]],
        [30, 28, [24, 26, 28, 30]],
        [32, 30, [24, 26, 28, 30, 32]],
    ])(
        "keeps the last validated size when the %ipx enlarged-size probe fails",
        async (failedFontSize, expectedFontSize, expectedProbedFontSizes) => {
            const document = new ShareCardTestDocument();
            const renderer = createRenderer(document, []);
            const createPreparedFitPredicate = jest.fn((options: { fontSize?: number }) => (
                Object.assign(jest.fn(async () => true), {
                    fontSize: options.fontSize ?? 24,
                })
            ));
            Object.assign(renderer, {
                createPreparedFitPredicate,
                prepareBlocks: jest.fn(async () => undefined),
            });
            const paginate = jest.fn(async (
                _blocks: readonly string[],
                fit: { fontSize: number },
            ) => {
                if (fit.fontSize === failedFontSize) {
                    throw new Error(`${failedFontSize}px probe failed`);
                }
                return createPages(1);
            });
            const createExporterMock = jest.fn(() => createExporter());
            const modal = createModal(document, {
                prepareMarkdown: () => ({ markdown: "one", blocks: ["one"] }),
                paginate: paginate as unknown as NonNullable<
                    ShareCardModalDependencies["paginate"]
                >,
                createRenderer: () => renderer,
                createExporter: createExporterMock,
            });

            modal.onOpen();
            await flushShareCardTasks();
            await flushShareCardTasks();

            expect(createPreparedFitPredicate.mock.calls.map(([options]) => options.fontSize))
                .toEqual(expectedProbedFontSizes);
            expect(renderer.recordPreparedFinalPages).toHaveBeenCalledWith(
                createPages(1),
                expect.objectContaining({ fontSize: expectedFontSize }),
            );
            expect(renderer.renderPage).toHaveBeenCalledWith(
                expect.objectContaining({ pageIndex: 0 }),
                expect.objectContaining({ fontSize: expectedFontSize }),
            );
            expect(createExporterMock).toHaveBeenCalledWith(
                expect.anything(),
                asDocument(document),
                renderer,
                expect.objectContaining({ fontSize: expectedFontSize }),
            );
            modal.onClose();
        },
    );

    it("fails closed when the bundled preview font cannot load", async () => {
        const document = new ShareCardTestDocument();
        const createExporterMock = jest.fn(() => createExporter());
        registerFont.mockRejectedValueOnce(new Error("font decode failed"));
        const modal = createModal(document, {
            prepareMarkdown: () => ({ markdown: "one", blocks: ["one"] }),
            paginate: async () => createPages(1),
            createRenderer: () => createRenderer(document, []),
            createExporter: createExporterMock,
        });

        modal.onOpen();
        await flushShareCardTasks();

        expect(document.body.querySelector(".pa-share-card-status")!.textContent)
            .toContain("Could not prepare");
        expect(createExporterMock).not.toHaveBeenCalled();
        expect(unregisterFont).toHaveBeenCalledTimes(1);
        modal.onClose();
        expect(unregisterFont).toHaveBeenCalledTimes(1);
    });

    it.each<[ShareCardPaginationErrorCode, string]>([
        ["unpageable-content", "This content could not be split into card pages safely."],
        ["measurement-failed", "Could not finish measuring this card content."],
    ])("reports the specific preparation reason for %s", async (code, expectedStatus) => {
        const document = new ShareCardTestDocument();
        const renderer = createRenderer(document, []);
        const modal = createModal(document, {
            prepareMarkdown: () => ({ markdown: "one", blocks: ["one"] }),
            paginate: async () => {
                throw new ShareCardPaginationError(code, "typed pagination failure");
            },
            createRenderer: () => renderer,
            createExporter: () => createExporter(),
        });

        modal.onOpen();
        await flushShareCardTasks();

        const status = document.body.querySelector(".pa-share-card-status")!;
        const actions = document.body.querySelector(".pa-share-card-actions")!;
        expect(status.textContent).toBe(expectedStatus);
        expect(actions.children.every((child) => child.disabled)).toBe(true);
        modal.onClose();
    });

    it("reports a typed pagination preview failure with its specific reason", async () => {
        const document = new ShareCardTestDocument();
        const renderer = createRenderer(document, []);
        renderer.renderPage.mockRejectedValueOnce(
            new ShareCardPaginationError("unpageable-content", "preview pagination failure"),
        );
        const modal = createModal(document, {
            prepareMarkdown: () => ({ markdown: "one", blocks: ["one"] }),
            paginate: async () => createPages(1),
            createRenderer: () => renderer,
            createExporter: () => createExporter(),
        });

        modal.onOpen();
        await flushShareCardTasks();

        expect(document.body.querySelector(".pa-share-card-status")!.textContent)
            .toBe("This content could not be split into card pages safely.");
        modal.onClose();
    });

    it("does not report a typed pagination rejection after the modal closes", async () => {
        const document = new ShareCardTestDocument();
        const renderer = createRenderer(document, []);
        let rejectPagination!: (error: unknown) => void;
        const modal = createModal(document, {
            prepareMarkdown: () => ({ markdown: "one", blocks: ["one"] }),
            paginate: () => new Promise((_resolve, reject) => {
                rejectPagination = reject;
            }) as ReturnType<NonNullable<ShareCardModalDependencies["paginate"]>>,
            createRenderer: () => renderer,
            createExporter: () => createExporter(),
        });

        modal.onOpen();
        await flushShareCardTasks();
        modal.onClose();
        rejectPagination(
            new ShareCardPaginationError("measurement-failed", "late pagination failure"),
        );
        await flushShareCardTasks();

        expect(document.body.querySelector(".pa-share-card-status")).toBeNull();
        expect(renderer.renderPage).not.toHaveBeenCalled();
    });

    it("releases the font exactly once when the modal closes during loading", async () => {
        const document = new ShareCardTestDocument();
        let resolveFont!: () => void;
        registerFont.mockImplementationOnce(() => new Promise<void>((resolve) => {
            resolveFont = resolve;
        }));
        const createExporterMock = jest.fn(() => createExporter());
        const modal = createModal(document, {
            prepareMarkdown: () => ({ markdown: "one", blocks: ["one"] }),
            paginate: async () => createPages(1),
            createRenderer: () => createRenderer(document, []),
            createExporter: createExporterMock,
        });

        modal.onOpen();
        await flushShareCardTasks();
        expect(registerFont).toHaveBeenCalledTimes(1);
        modal.onClose();
        expect(unregisterFont).toHaveBeenCalledTimes(1);

        resolveFont();
        await flushShareCardTasks();
        expect(createExporterMock).not.toHaveBeenCalled();
        expect(unregisterFont).toHaveBeenCalledTimes(1);
    });

    it("does not release a reopened modal's font when the previous load rejects late", async () => {
        const document = new ShareCardTestDocument();
        let rejectOldFont!: (error: Error) => void;
        registerFont.mockImplementationOnce(() => new Promise<void>((_resolve, reject) => {
            rejectOldFont = reject;
        }));
        const createExporterMock = jest.fn(() => createExporter());
        const modal = createModal(document, {
            prepareMarkdown: () => ({ markdown: "one", blocks: ["one"] }),
            paginate: async () => createPages(1),
            createRenderer: () => createRenderer(document, []),
            createExporter: createExporterMock,
        });

        modal.onOpen();
        await flushShareCardTasks();
        modal.onClose();
        modal.onOpen();
        await flushShareCardTasks();
        expect(registerFont).toHaveBeenCalledTimes(2);
        expect(createExporterMock).toHaveBeenCalledTimes(1);
        expect(unregisterFont).toHaveBeenCalledTimes(1);

        rejectOldFont(new Error("previous font load failed"));
        await flushShareCardTasks();
        expect(unregisterFont).toHaveBeenCalledTimes(1);
        expect(document.body.querySelector(".pa-share-card-status")!.textContent).toBe("");
        modal.onClose();
        expect(unregisterFont).toHaveBeenCalledTimes(2);
    });

    it("localizes explicit resources with invisible base-path context before pagination", async () => {
        const document = new ShareCardTestDocument();
        const localized: LocalizedShareCardResources = {
            markdown: "![missing](data:image/svg+xml,placeholder)",
            report: {
                complete: false,
                resolvedCount: 0,
                placeholderCount: 1,
                failedCount: 0,
                uniqueResourceCount: 1,
                totalResolvedBytes: 0,
                resources: [{
                    id: "resource-1",
                    kind: "markdown-image",
                    reference: "missing.png",
                    status: "placeholder",
                    failureReason: "resource-not-found",
                }],
            },
        };
        const contexts: ShareCardResourceContext[] = [];
        const localizeResources = jest.fn(async (
            _app: App,
            _markdown: string,
            context: ShareCardResourceContext,
        ) => {
            contexts.push(context);
            return localized;
        });
        const prepareMarkdown = jest.fn(() => ({
            markdown: localized.markdown,
            blocks: [localized.markdown],
        }));
        const paginate = jest.fn(async () => [{
            content: localized.markdown,
            pageIndex: 0,
            totalPages: 1,
        }]);
        const modal = createModal(document, {
            localizeResources: localizeResources as unknown as NonNullable<
                ShareCardModalDependencies["localizeResources"]
            >,
            prepareMarkdown,
            paginate,
            createRenderer: () => createRenderer(document, []),
            createExporter: () => createExporter(),
        });

        modal.onOpen();
        await flushShareCardTasks();

        expect(localizeResources).toHaveBeenCalledWith(
            expect.anything(),
            "share me",
            expect.objectContaining({ resourceBasePath: "source.md" }),
            expect.objectContaining({ placeholderText: expect.any(Function) }),
        );
        expect(contexts[0]?.cache).toBeDefined();
        expect(contexts[0]?.signal?.aborted).toBe(false);
        expect(prepareMarkdown).toHaveBeenCalledWith(localized.markdown);
        expect(paginate).toHaveBeenCalledWith(
            [localized.markdown],
            expect.any(Function),
            {
                signal: expect.any(AbortSignal),
                yieldToPlatform: expect.any(Function),
            },
        );
        const status = document.body.querySelector(".pa-share-card-status")!;
        expect(status.textContent).toContain("placeholder (1)");
        expect(status.dataset.tone).toBe("warning");
        expect(document.body.querySelectorAll("*").some((element) => (
            element.textContent.includes("source.md")
        ))).toBe(false);
        modal.onClose();
    });

    it("keeps a current-page render warning after copy succeeds", async () => {
        const document = new ShareCardTestDocument();
        const copyCurrentPage = jest.fn(async () => undefined);
        const renderer = createRenderer(document, [], {
            pageCompleteness: {
                0: { sanitizationIssueCount: 1, usedPlainTextFallback: false },
            },
        });
        const modal = createModal(document, {
            prepareMarkdown: () => ({ markdown: "one", blocks: ["one"] }),
            paginate: async () => [{ content: "one", pageIndex: 0, totalPages: 1 }],
            createRenderer: () => renderer,
            createExporter: () => createExporter({ copyCurrentPage }),
        });

        modal.onOpen();
        await flushShareCardTasks();
        const status = document.body.querySelector(".pa-share-card-status")!;
        expect(status.textContent).toContain("placeholder (1)");

        document.body.querySelector(".pa-share-card-actions")!.children[0]!.click();
        await flushShareCardTasks();

        expect(copyCurrentPage).toHaveBeenCalledTimes(1);
        expect(notices).toHaveLength(1);
        expect(String(notices[0]!.message)).toContain("copied");
        expect(status.textContent).toContain("placeholder (1)");
        expect(status.textContent).not.toContain("copied");
        expect(status.dataset.tone).toBe("warning");
        modal.onClose();
    });

    it("keeps a non-current prepared-page warning after Save all succeeds", async () => {
        const document = new ShareCardTestDocument();
        const pages = [0, 1].map((pageIndex) => ({
            content: `page ${pageIndex + 1}`,
            pageIndex,
            totalPages: 2,
        }));
        const renderer = createRenderer(document, [], {
            preparedCompleteness: {
                sanitizationIssueCount: 1,
                usedPlainTextFallback: false,
            },
        });
        const savePages = jest.fn(async () => ({
            savedPaths: ["PA-Cards/card-1.png", "PA-Cards/card-2.png"],
            attempted: 2,
        }));
        const modal = createModal(document, {
            prepareMarkdown: () => ({ markdown: "pages", blocks: ["page 1", "page 2"] }),
            paginate: async () => pages,
            createRenderer: () => renderer,
            createExporter: () => createExporter({ savePages }),
        });

        modal.onOpen();
        await flushShareCardTasks();
        expect(renderer.renderPage).toHaveBeenCalledTimes(1);
        expect(renderer.recordPreparedFinalPages).toHaveBeenCalledWith(
            pages,
            expect.objectContaining({ theme: "light" }),
        );

        document.body.querySelector(".pa-share-card-actions")!.children[1]!.click();
        await flushShareCardTasks();

        const status = document.body.querySelector(".pa-share-card-status")!;
        expect(savePages).toHaveBeenCalledWith(pages, expect.any(String));
        expect(notices).toHaveLength(1);
        expect(String(notices[0]!.message)).toContain("Images saved: 2");
        expect(status.textContent).toContain("placeholder (1)");
        expect(status.textContent).not.toContain("Images saved");
        expect(status.dataset.tone).toBe("warning");
        modal.onClose();
    });

    it("combines a resource placeholder warning with prepared plain-text fallback", async () => {
        const document = new ShareCardTestDocument();
        const localized: LocalizedShareCardResources = {
            markdown: "localized",
            report: {
                complete: false,
                resolvedCount: 0,
                placeholderCount: 1,
                failedCount: 0,
                uniqueResourceCount: 1,
                totalResolvedBytes: 0,
                resources: [{
                    id: "resource-1",
                    kind: "markdown-image",
                    reference: "missing.png",
                    status: "placeholder",
                    failureReason: "resource-not-found",
                }],
            },
        };
        const renderer = createRenderer(document, [], {
            preparedCompleteness: {
                sanitizationIssueCount: 0,
                usedPlainTextFallback: true,
            },
        });
        const modal = createModal(document, {
            localizeResources: jest.fn(async () => localized) as unknown as NonNullable<
                ShareCardModalDependencies["localizeResources"]
            >,
            prepareMarkdown: () => ({ markdown: localized.markdown, blocks: [localized.markdown] }),
            paginate: async () => [{ content: localized.markdown, pageIndex: 0, totalPages: 1 }],
            createRenderer: () => renderer,
            createExporter: () => createExporter(),
        });

        modal.onOpen();
        await flushShareCardTasks();

        const status = document.body.querySelector(".pa-share-card-status")!;
        expect(status.textContent).toContain("placeholder (1)");
        expect(status.textContent).toContain("Plain text");
        expect(status.dataset.tone).toBe("warning");
        modal.onClose();
    });

    it("aborts pending resource preparation when the Modal closes", async () => {
        const document = new ShareCardTestDocument();
        let preparationSignal: AbortSignal | undefined;
        const localizeResources = jest.fn((
            _app: App,
            _markdown: string,
            context: ShareCardResourceContext,
        ) => {
            preparationSignal = context.signal;
            return new Promise<LocalizedShareCardResources>((_resolve, reject) => {
                context.signal?.addEventListener("abort", () => {
                    reject(new ShareCardResourceAbortedError());
                }, { once: true });
            });
        });
        const modal = createModal(document, {
            localizeResources: localizeResources as unknown as NonNullable<
                ShareCardModalDependencies["localizeResources"]
            >,
            createRenderer: () => createRenderer(document, []),
            createExporter: () => createExporter(),
        });

        modal.onOpen();
        await Promise.resolve();
        expect(preparationSignal?.aborted).toBe(false);
        modal.onClose();
        await flushShareCardTasks();

        expect(preparationSignal?.aborted).toBe(true);
        expect(notices).toHaveLength(0);
    });

    it("enforces exactly-once busy state and ignores completion after close", async () => {
        const document = new ShareCardTestDocument();
        let finishCopy!: () => void;
        const copyCurrentPage = jest.fn(() => new Promise<void>((resolve) => {
            finishCopy = resolve;
        }));
        const exporter = createExporter({ copyCurrentPage });
        const renderer = createRenderer(document, []);
        const modal = createModal(document, {
            prepareMarkdown: () => ({ markdown: "one", blocks: ["one"] }),
            paginate: async () => [{ content: "one", pageIndex: 0, totalPages: 1 }],
            createRenderer: () => renderer,
            createExporter: () => exporter,
        });
        modal.onOpen();
        await flushShareCardTasks();

        const content = modal.contentEl as unknown as ShareCardTestElement;
        const copyButton = document.body.querySelector(".pa-share-card-actions")!.children[0]!;
        copyButton.click();
        copyButton.click();

        expect(copyCurrentPage).toHaveBeenCalledTimes(1);
        expect(content.dataset.busy).toBe("true");
        expect(content.getAttribute("aria-busy")).toBe("true");
        expect(copyButton.getAttribute("aria-busy")).toBe("true");
        expect(document.body.querySelector(".pa-share-card-status")?.textContent)
            .toContain("Copying");

        modal.onClose();
        finishCopy();
        await flushShareCardTasks();
        expect(notices).toHaveLength(0);
    });

    it("announces saving while the export is in progress", async () => {
        const document = new ShareCardTestDocument();
        let finishSave!: (result: {
            savedPaths: string[];
            attempted: number;
        }) => void;
        const savePages = jest.fn(() => new Promise<{
            savedPaths: string[];
            attempted: number;
        }>((resolve) => {
            finishSave = resolve;
        }));
        const modal = createModal(document, {
            prepareMarkdown: () => ({ markdown: "one", blocks: ["one"] }),
            paginate: async () => [{ content: "one", pageIndex: 0, totalPages: 1 }],
            createRenderer: () => createRenderer(document, []),
            createExporter: () => createExporter({ savePages }),
        });
        modal.onOpen();
        await flushShareCardTasks();

        const content = modal.contentEl as unknown as ShareCardTestElement;
        const saveButton = document.body.querySelector(".pa-share-card-actions")!.children[1]!;
        saveButton.click();

        expect(savePages).toHaveBeenCalledTimes(1);
        expect(content.getAttribute("aria-busy")).toBe("true");
        expect(saveButton.getAttribute("aria-busy")).toBe("true");
        expect(document.body.querySelector(".pa-share-card-status")?.textContent)
            .toContain("Saving");

        finishSave({ savedPaths: ["PA-Cards/card.png"], attempted: 1 });
        await flushShareCardTasks();
        expect(content.getAttribute("aria-busy")).toBe("false");
        expect(saveButton.getAttribute("aria-busy")).toBeNull();
        modal.onClose();
    });

    it("copies the navigated current page but saves the complete ordered batch", async () => {
        const document = new ShareCardTestDocument();
        const pages = [0, 1, 2].map((pageIndex) => ({
            content: `page ${pageIndex + 1}`,
            pageIndex,
            totalPages: 3,
        }));
        const copyCurrentPage = jest.fn(async () => undefined);
        const savePages = jest.fn(async (received: readonly CardPage[]) => ({
            savedPaths: received.map((_, index) => `PA-Cards/card-${index + 1}.png`),
            attempted: received.length,
        }));
        const modal = createModal(document, {
            prepareMarkdown: () => ({ markdown: "pages", blocks: ["pages"] }),
            paginate: async () => pages,
            createRenderer: () => createRenderer(document, []),
            createExporter: () => createExporter({ copyCurrentPage, savePages }),
        });
        modal.onOpen();
        await flushShareCardTasks();

        const nav = document.body.querySelector(".pa-share-card-nav")!;
        nav.children[2]!.click();
        await flushShareCardTasks();
        document.body.querySelector(".pa-share-card-actions")!.children[0]!.click();
        await flushShareCardTasks();
        document.body.querySelector(".pa-share-card-actions")!.children[1]!.click();
        await flushShareCardTasks();

        expect(copyCurrentPage).toHaveBeenCalledWith(pages[1]);
        expect(savePages).toHaveBeenCalledWith(pages, expect.any(String));
        expect(notices).toHaveLength(2);
        expect(String(notices[0]!.message)).toContain("copied");
        expect(String(notices[1]!.message)).toContain("Images saved: 3");
        expect(document.body.querySelector(".pa-share-card-status")?.textContent).toBe("");
        modal.onClose();
    });

    it("bases preview, Copy, and Save on one complete long batch", async () => {
        const document = new ShareCardTestDocument();
        const pages = Array.from({ length: 30 }, (_, pageIndex) => ({
            content: pageIndex === 29
                ? "final ordered page with the last sentence"
                : `ordered page ${pageIndex + 1}`,
            pageIndex,
            totalPages: 30,
        }));
        const copyCurrentPage = jest.fn(async () => undefined);
        const savePages = jest.fn(async (received: readonly CardPage[]) => ({
            savedPaths: received.map((_, index) => `PA-Cards/card-${index + 1}.png`),
            attempted: received.length,
        }));
        const renderer = createRenderer(document, []);
        const modal = createModal(document, {
            prepareMarkdown: () => ({ markdown: "long", blocks: ["long"] }),
            paginate: async () => pages,
            createRenderer: () => renderer,
            createExporter: () => createExporter({ copyCurrentPage, savePages }),
        });

        modal.onOpen();
        await flushShareCardTasks();
        const actions = document.body.querySelector(".pa-share-card-actions")!;

        actions.children[0]!.click();
        await flushShareCardTasks();
        actions.children[1]!.click();
        await flushShareCardTasks();

        expect(pages).toHaveLength(30);
        expect(renderer.renderPage).toHaveBeenCalledWith(
            expect.objectContaining({ pageIndex: 0, totalPages: 30 }),
            expect.objectContaining({ host: expect.anything() }),
        );
        expect(copyCurrentPage).toHaveBeenCalledWith(pages[0]);
        expect(savePages).toHaveBeenCalledTimes(1);
        expect(savePages).toHaveBeenCalledWith(pages, expect.any(String));
        expect(savePages.mock.calls[0]?.[0]?.[29]).toEqual(pages[29]);
        expect(String(notices[1]!.message)).toContain("Images saved: 30");
        modal.onClose();
    });

    it("reports one truthful partial result and remains retryable", async () => {
        const document = new ShareCardTestDocument();
        const pages = [0, 1].map((pageIndex) => ({
            content: `page ${pageIndex + 1}`,
            pageIndex,
            totalPages: 2,
        }));
        const savePages = jest.fn()
            .mockResolvedValueOnce({
                savedPaths: ["PA-Cards/card-1.png"],
                attempted: 2,
                failedPageIndex: 1,
            })
            .mockResolvedValueOnce({
                savedPaths: ["PA-Cards/card-1-2.png", "PA-Cards/card-2-2.png"],
                attempted: 2,
            });
        const modal = createModal(document, {
            prepareMarkdown: () => ({ markdown: "pages", blocks: ["pages"] }),
            paginate: async () => pages,
            createRenderer: () => createRenderer(document, []),
            createExporter: () => createExporter({ savePages }),
        });
        modal.onOpen();
        await flushShareCardTasks();

        const saveButton = document.body.querySelector(".pa-share-card-actions")!.children[1]!;
        saveButton.click();
        saveButton.click();
        await flushShareCardTasks();

        expect(savePages).toHaveBeenCalledTimes(1);
        expect(notices).toHaveLength(1);
        expect(String(notices[0]!.message)).toContain("Saved 1 of 2");
        expect(document.body.querySelector(".pa-share-card-status")?.dataset.tone).toBe("error");
        expect(saveButton.disabled).toBe(false);

        saveButton.click();
        await flushShareCardTasks();
        expect(savePages).toHaveBeenCalledTimes(2);
        expect(notices).toHaveLength(2);
        expect(String(notices[1]!.message)).toContain("Images saved: 2");
        modal.onClose();
    });

    it("reports zero-saved and thrown save failures once without stale UI after close", async () => {
        const document = new ShareCardTestDocument();
        let finishClosedSave!: (result: { savedPaths: string[]; attempted: number }) => void;
        const savePages = jest.fn()
            .mockResolvedValueOnce({ savedPaths: [], attempted: 1, failedPageIndex: 0 })
            .mockRejectedValueOnce(new Error("folder unavailable"))
            .mockImplementationOnce(() => new Promise((resolve) => {
                finishClosedSave = resolve;
            }));
        const modal = createModal(document, {
            prepareMarkdown: () => ({ markdown: "one", blocks: ["one"] }),
            paginate: async () => [{ content: "one", pageIndex: 0, totalPages: 1 }],
            createRenderer: () => createRenderer(document, []),
            createExporter: () => createExporter({ savePages }),
        });
        modal.onOpen();
        await flushShareCardTasks();
        const saveButton = document.body.querySelector(".pa-share-card-actions")!.children[1]!;

        saveButton.click();
        await flushShareCardTasks();
        expect(notices).toHaveLength(1);
        expect(String(notices[0]!.message)).toContain("Could not save");

        saveButton.click();
        await flushShareCardTasks();
        expect(notices).toHaveLength(2);
        expect(String(notices[1]!.message)).toContain("Could not save");

        saveButton.click();
        expect(savePages).toHaveBeenCalledTimes(3);
        modal.onClose();
        finishClosedSave({ savedPaths: ["PA-Cards/card.png"], attempted: 1 });
        await flushShareCardTasks();
        expect(notices).toHaveLength(2);
    });

    it("passes one live cancellation signal to every pagination attempt", async () => {
        const document = new ShareCardTestDocument();
        const renderer = createRenderer(document, []);
        const prepareBlocks = jest.fn(async () => undefined);
        const createPreparedFitPredicate = jest.fn((options: { fontSize?: number }) => (
            Object.assign(jest.fn(async () => true), {
                fontSize: options.fontSize ?? 24,
            })
        ));
        Object.assign(renderer, { createPreparedFitPredicate, prepareBlocks });
        let resolveCandidate!: (pages: CardPage[]) => void;
        const paginate = jest.fn(async (
            _blocks: readonly string[],
            fit: { fontSize: number },
            options: { signal: AbortSignal; yieldToPlatform: () => Promise<void> },
        ) => {
            await options.yieldToPlatform();
                if (fit.fontSize === 24) return createPages(1);
            return new Promise<CardPage[]>((resolve) => {
                resolveCandidate = resolve;
            });
        });
        const createExporterMock = jest.fn(() => createExporter());
        const modal = createModal(document, {
            prepareMarkdown: () => ({ markdown: "one\n\ntwo", blocks: ["one", "two"] }),
            paginate: paginate as unknown as NonNullable<
                ShareCardModalDependencies["paginate"]
            >,
            createRenderer: () => renderer,
            createExporter: createExporterMock,
        });

        modal.onOpen();
        await flushShareCardTasks();
        await flushShareCardTasks();
        expect(resolveCandidate).toBeDefined();
        expect(paginate).toHaveBeenCalledTimes(2);
        expect(paginate.mock.calls[0]?.[2]?.signal).toBeInstanceOf(AbortSignal);
        expect(paginate.mock.calls[0]?.[2]?.signal)
            .toBe(paginate.mock.calls[1]?.[2]?.signal);
        expect(paginate.mock.calls[0]?.[2]?.signal.aborted).toBe(false);

        modal.onClose();
        expect(paginate.mock.calls[0]?.[2]?.signal.aborted).toBe(true);
        resolveCandidate(createPages(2));
        await flushShareCardTasks();
        expect(renderer.renderPage).not.toHaveBeenCalled();
        expect(createExporterMock).not.toHaveBeenCalled();
        modal.onClose();
    });

    it("closes each registered modal exactly once during teardown", async () => {
        const document = new ShareCardTestDocument();
        const dependencies: ShareCardModalDependencies = {
            prepareMarkdown: () => ({ markdown: "one", blocks: ["one"] }),
            paginate: async () => [{ content: "one", pageIndex: 0, totalPages: 1 }],
            createRenderer: () => createRenderer(document, []),
            createExporter: () => createExporter(),
        };
        const first = createModal(document, dependencies);
        const second = createModal(document, dependencies);
        first.onOpen();
        second.onOpen();
        await flushShareCardTasks();
        const firstClose = jest.spyOn(first, "close").mockImplementation(() => first.onClose());
        const secondClose = jest.spyOn(second, "close").mockImplementation(() => second.onClose());

        closeAllShareCardModals();
        closeAllShareCardModals();

        expect(firstClose).toHaveBeenCalledTimes(1);
        expect(secondClose).toHaveBeenCalledTimes(1);
    });

    it("reports clipboard failure without escalating to a Vault save", async () => {
        const document = new ShareCardTestDocument();
        const copyCurrentPage = jest.fn(async () => {
            throw new ShareCardClipboardUnavailableError();
        });
        const savePages = jest.fn();
        const exporter = createExporter({ copyCurrentPage, savePages });
        const renderer = createRenderer(document, []);
        const modal = createModal(document, {
            prepareMarkdown: () => ({ markdown: "one", blocks: ["one"] }),
            paginate: async () => [{ content: "one", pageIndex: 0, totalPages: 1 }],
            createRenderer: () => renderer,
            createExporter: () => exporter,
        });
        modal.onOpen();
        await flushShareCardTasks();

        const copyButton = document.body.querySelector(".pa-share-card-actions")!.children[0]!;
        copyButton.click();
        await flushShareCardTasks();

        expect(copyCurrentPage).toHaveBeenCalledTimes(1);
        expect(savePages).not.toHaveBeenCalled();
        expect(notices).toHaveLength(1);
        expect(String(notices[0]!.message)).toContain("unavailable");
        expect(copyButton.disabled).toBe(false);
        modal.onClose();
    });

    it("reports an unexpected preview failure without an unhandled navigation rejection", async () => {
        const document = new ShareCardTestDocument();
        const renderer = createRenderer(document, []);
        renderer.renderPage.mockRejectedValueOnce(new Error("preview failed"));
        const modal = createModal(document, {
            prepareMarkdown: () => ({ markdown: "one", blocks: ["one"] }),
            paginate: async () => [{ content: "one", pageIndex: 0, totalPages: 1 }],
            createRenderer: () => renderer,
            createExporter: () => createExporter(),
        });

        modal.onOpen();
        await flushShareCardTasks();

        const status = document.body.querySelector(".pa-share-card-status")!;
        const actions = document.body.querySelector(".pa-share-card-actions")!;
        expect(status.textContent).toContain("Could not prepare");
        expect(actions.children.every((child) => child.disabled)).toBe(true);
        modal.onClose();
    });
});

function createSharerModalFixture(pageCount: number) {
    const document = new ShareCardTestDocument();
    const renderer = createRenderer(document, []);
    const exporter = createExporter();
    const createExporterForAppearance = jest.fn((
        _app: App,
        _ownerDocument: Document,
        _renderer: ShareCardRenderer,
        _appearance: { sharerName?: string },
    ) => exporter);
    const pages = createPages(pageCount);
    const blocks = pages.map((page) => page.content);
    const markdown = blocks.join("\n\n");
    const localizeResources = jest.fn(async (): Promise<LocalizedShareCardResources> => ({
        markdown,
        report: {
            complete: true,
            resolvedCount: 0,
            placeholderCount: 0,
            failedCount: 0,
            uniqueResourceCount: 0,
            totalResolvedBytes: 0,
            resources: [],
        },
    }));
    const prepareMarkdown = jest.fn(() => ({ markdown, blocks }));
    const paginate = jest.fn(async () => pages);
    const modal = createModal(document, {
        localizeResources,
        prepareMarkdown,
        paginate,
        createRenderer: () => renderer,
        createExporter: createExporterForAppearance,
    });
    return {
        document, renderer, exporter, createExporterForAppearance,
        localizeResources, prepareMarkdown, paginate, modal,
    };
}

function createModal(
    document: ShareCardTestDocument,
    dependencies: ShareCardModalDependencies,
    data: ShareCardData = {
        content: "share me",
        source: "chat",
        sourceLabel: "PA Chat",
        resourceContext: { basePath: "source.md" },
    },
    app: App = {} as App,
): ShareCardModal {
    const modal = new ShareCardModal(app, data, dependencies);
    const contentEl = document.createElement("div");
    const modalEl = document.createElement("div");
    modalEl.appendChild(contentEl);
    document.body.appendChild(modalEl);
    (modal as unknown as { contentEl: HTMLElement }).contentEl = asElement(contentEl);
    (modal as unknown as { modalEl: HTMLElement }).modalEl = asElement(modalEl);
    return modal;
}

function createRenderer(
    document: ShareCardTestDocument,
    renderCleanups: jest.Mock[],
    completeness: {
        preparedCompleteness?: ShareCardPreparedCompletenessSummary;
        pageCompleteness?: Readonly<Record<number, ShareCardPreparedCompletenessSummary>>;
    } = {},
): ShareCardRenderer & {
    renderPage: jest.Mock;
    updateCardSharer: jest.Mock;
    cleanup: jest.Mock;
} {
    const renderPage = jest.fn(async (page: CardPage, options: { host?: HTMLElement }) => {
        const card = document.createElement("div");
        card.classList.add("pa-share-card");
        (options.host as unknown as ShareCardTestElement).appendChild(card);
        const cleanup = jest.fn(() => card.remove());
        renderCleanups.push(cleanup);
        const pageCompleteness = completeness.pageCompleteness?.[page.pageIndex] ?? {
            sanitizationIssueCount: 0,
            usedPlainTextFallback: false,
        };
        return {
            cardEl: asElement(card),
            bodyEl: asElement(document.createElement("div")),
            signal: new AbortController().signal,
            sanitizationIssues: Array.from(
                { length: pageCompleteness.sanitizationIssueCount },
                () => ({ tagName: "img", reason: "decode-failed" as const }),
            ),
            usedPlainTextFallback: pageCompleteness.usedPlainTextFallback,
            fits: () => true,
            cleanup,
        };
    });
    return {
        renderPage,
        updateCardSharer: jest.fn(),
        fits: jest.fn(async () => true),
        recordPreparedFinalPages: jest.fn(),
        getPreparedCompletenessSummary: jest.fn(() => (
            completeness.preparedCompleteness ?? {
                sanitizationIssueCount: 0,
                usedPlainTextFallback: false,
            }
        )),
        cleanup: jest.fn(),
    } as unknown as ShareCardRenderer & {
        renderPage: jest.Mock;
        updateCardSharer: jest.Mock;
        cleanup: jest.Mock;
    };
}

function emitShareCardInput(
    inputEl: ShareCardTestElement,
    value: string,
): void {
    inputEl.value = value;
    for (const listener of [...inputEl.listeners.get("input") ?? []]) listener();
}

function installMaShanZhengFontFace(
    document: ShareCardTestDocument,
    load: () => Promise<unknown>,
): Array<{ family: string; source: string }> {
    const fontFaces: Array<{ family: string; source: string }> = [];
    class TestFontFace {
        constructor(family: string, source: string) {
            fontFaces.push({ family, source });
        }

        load(): Promise<unknown> {
            return load();
        }
    }
    (document.defaultView as { FontFace?: unknown }).FontFace = TestFontFace;
    return fontFaces;
}

function emitAppearanceChange(inputEl: ShareCardTestElement, value: string): void {
    inputEl.value = value;
    for (const listener of [...inputEl.listeners.get("change") ?? []]) listener();
}

function createExporter(overrides: Partial<{
    copyCurrentPage: (page: CardPage) => Promise<void>;
    savePages: (pages: readonly CardPage[], folder?: string) => Promise<{
        savedPaths: string[];
        attempted: number;
        failedPageIndex?: number;
    }>;
}> = {}): ShareCardExporter {
    return {
        canCopyImage: () => true,
        copyCurrentPage: jest.fn(async () => undefined),
        savePages: jest.fn(async (pages: readonly CardPage[]) => ({
            savedPaths: pages.map((_, index) => `PA-Cards/card-${index + 1}.png`),
            attempted: pages.length,
        })),
        ...overrides,
    } as unknown as ShareCardExporter;
}

function createPages(count: number): CardPage[] {
    return Array.from({ length: count }, (_, pageIndex) => ({
        content: `page ${pageIndex + 1}`,
        pageIndex,
        totalPages: count,
    }));
}
