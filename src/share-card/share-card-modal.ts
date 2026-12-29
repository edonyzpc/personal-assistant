/* Copyright 2023 edonyzpc */

import { AbstractInputSuggest, Modal, Notice, normalizePath, setIcon, type App, type TFolder } from "obsidian";
import { getPluginUiLanguage, pluginT } from "../locales/plugin";
import { prepareShareCardMarkdown } from "./share-card-markdown";
import {
    registerShareCardFontFace,
    unregisterShareCardFontFace,
} from "./share-card-font";
import {
    ShareCardResourceAbortedError,
    createShareCardResourceCache,
    localizeShareCardResources,
    type ShareCardCompletenessReport,
    type ShareCardResourceCache,
} from "./share-card-resources";
import {
    ShareCardPaginationError,
    paginateShareCardMarkdown,
    type ShareCardFitPredicate,
    type ShareCardPaginationOptions,
} from "./share-card-paginator";
import {
    CARD_HEIGHT,
    CARD_WIDTH,
    type CardPage,
    type ShareCardData,
    type ShareCardTheme,
} from "./share-card-types";
import {
    SHARE_CARD_FOLDER,
    ShareCardClipboardUnavailableError,
    ShareCardExporter,
    type ShareCardExportAppearance,
} from "./share-card-export";
import {
    ShareCardRenderCancelledError,
    ShareCardRenderer,
    type ShareCardPreparedCompletenessSummary,
    type ShareCardRenderHandle,
} from "./share-card-renderer";

let shareCardModalId = 0;
const openShareCardModals = new Set<ShareCardModal>();
const MIN_PREVIEW_SCALE = 0.45;
type ShareCardAppearanceChoice = "auto" | ShareCardTheme | "light-ma-shan-zheng";

function t(key: string, params?: Readonly<Record<string, string | number>>): string {
    return pluginT(key, getPluginUiLanguage(), params);
}

const SHARE_CARD_PAGINATION_STATUS_KEYS = {
    "measurement-failed": "plugin.shareCard.measurementFailed",
    "unpageable-content": "plugin.shareCard.unpageableContent",
} as const;

function shareCardPreparationFailureMessage(error: unknown): string {
    return error instanceof ShareCardPaginationError
        ? t(SHARE_CARD_PAGINATION_STATUS_KEYS[error.code])
        : t("plugin.shareCard.prepareFailed");
}

function waitForShareCardPaginationFrame(ownerDocument: Document): Promise<void> {
    const ownerWindow = ownerDocument.defaultView;
    if (ownerWindow && typeof ownerWindow.requestAnimationFrame === "function") {
        return new Promise((resolve) => {
            ownerWindow.requestAnimationFrame(() => resolve());
        });
    }
    return Promise.resolve();
}

export interface ShareCardModalDependencies {
    localizeResources?: typeof localizeShareCardResources;
    createResourceCache?: typeof createShareCardResourceCache;
    prepareMarkdown?: typeof prepareShareCardMarkdown;
    paginate?: typeof paginateShareCardMarkdown;
    createRenderer?: (app: App, ownerDocument: Document) => ShareCardRenderer;
    createExporter?: (
        app: App,
        ownerDocument: Document,
        renderer: ShareCardRenderer,
        appearance: ShareCardExportAppearance,
    ) => ShareCardExporter;
}

export class ShareCardModal extends Modal {
    private pages: CardPage[] = [];
    private currentPageIndex = 0;
    private theme: ShareCardTheme = "light";
    private useMaShanZheng = false;
    private renderer: ShareCardRenderer | null = null;
    private exporter: ShareCardExporter | null = null;
    private appearance: ShareCardExportAppearance | null = null;
    private fontRegistrationHeld = false;
    private previewRender: ShareCardRenderHandle | null = null;
    private statusEl: HTMLElement | null = null;
    private viewportEl: HTMLElement | null = null;
    private previewScaleEl: HTMLElement | null = null;
    private zoomEl: HTMLElement | null = null;
    private zoomViewportEl: HTMLElement | null = null;
    private zoomCloseButton: HTMLButtonElement | null = null;
    private zoomOpen = false;
    private navEl: HTMLElement | null = null;
    private previousButton: HTMLButtonElement | null = null;
    private nextButton: HTMLButtonElement | null = null;
    private pageIndicatorEl: HTMLElement | null = null;
    private copyButton: HTMLButtonElement | null = null;
    private saveButton: HTMLButtonElement | null = null;
    private appearanceSelectEl: HTMLSelectElement | null = null;
    private appearanceMaShanZhengOptionEl: HTMLOptionElement | null = null;
    private sharerNameInputEl: HTMLInputElement | null = null;
    private folderInputEl: HTMLInputElement | null = null;
    private folderSuggest: FolderSuggestController | null = null;
    private ownerWindow: Window | null = null;
    private resourceController: AbortController | null = null;
    private resourceCache: ShareCardResourceCache | null = null;
    private completenessReport: ShareCardCompletenessReport | null = null;
    private preparedCompleteness: ShareCardPreparedCompletenessSummary = {
        sanitizationIssueCount: 0,
        usedPlainTextFallback: false,
    };
    private readonly pageCompleteness = new Map<number, ShareCardPreparedCompletenessSummary>();
    private openState = false;
    private busy = false;
    private sharerName = "";
    private operationToken = 0;
    private readonly handleResize = (): void => this.updatePreviewScale();
    private readonly handleZoomKeydown = (event: KeyboardEvent): void => {
        if (!this.zoomOpen) return;
        if (event.key === "Escape") {
            event.preventDefault();
            event.stopImmediatePropagation();
            this.closeZoom();
        } else if (event.key === "Tab") {
            event.preventDefault();
            this.zoomCloseButton?.focus();
        }
    };

    constructor(
        app: App,
        private readonly data: ShareCardData,
        private readonly dependencies: ShareCardModalDependencies = {},
    ) {
        super(app);
    }

    onOpen(): void {
        openShareCardModals.add(this);
        this.openState = true;
        this.busy = false;
        this.folderSuggest?.detach();
        this.folderSuggest = null;
        this.pages = [];
        this.currentPageIndex = 0;
        this.appearance = null;
        this.sharerName = "";
        this.useMaShanZheng = false;
        this.fontRegistrationHeld = false;
        this.completenessReport = null;
        this.preparedCompleteness = {
            sanitizationIssueCount: 0,
            usedPlainTextFallback: false,
        };
        this.pageCompleteness.clear();
        this.resourceController = new AbortController();
        this.resourceCache = (
            this.dependencies.createResourceCache ?? createShareCardResourceCache
        )();

        const ownerDocument = this.contentEl.ownerDocument;
        this.ownerWindow = ownerDocument.defaultView;
        this.theme = detectShareCardTheme(ownerDocument);
        this.renderer = this.dependencies.createRenderer?.(this.app, ownerDocument)
            ?? new ShareCardRenderer(this.app, ownerDocument);

        this.modalEl.classList.add("pa-share-card-modal-shell");
        clearElement(this.contentEl);
        this.contentEl.classList.add("pa-share-card-modal");
        this.contentEl.setAttribute("aria-busy", "true");

        const titleId = `pa-share-card-title-${++shareCardModalId}`;
        const titleEl = ownerDocument.win.createEl("h2");
        titleEl.id = titleId;
        titleEl.textContent = t("plugin.shareCard.title");
        this.contentEl.appendChild(titleEl);
        this.modalEl.setAttribute("aria-labelledby", titleId);

        this.statusEl = ownerDocument.win.createDiv();
        this.statusEl.classList.add("pa-share-card-status");
        this.statusEl.setAttribute("role", "status");
        this.statusEl.setAttribute("aria-live", "polite");
        this.statusEl.textContent = t("plugin.shareCard.preparing");
        this.contentEl.appendChild(this.statusEl);

        this.viewportEl = ownerDocument.win.createDiv();
        this.viewportEl.classList.add("pa-share-card-preview-viewport");
        this.viewportEl.hidden = true;
        this.previewScaleEl = ownerDocument.win.createDiv();
        this.previewScaleEl.classList.add("pa-share-card-preview-scale");
        this.viewportEl.appendChild(this.previewScaleEl);
        this.viewportEl.setAttribute("role", "button");
        this.viewportEl.setAttribute("tabindex", "0");
        this.viewportEl.setAttribute("aria-label", t("plugin.shareCard.enlargePreview"));
        this.viewportEl.addEventListener("click", (event) => {
            event.preventDefault();
            this.openZoom();
        });
        this.viewportEl.addEventListener("keydown", (event) => {
            if (event.key !== "Enter" && event.key !== " ") return;
            event.preventDefault();
            this.openZoom();
        });
        this.contentEl.appendChild(this.viewportEl);

        const controlsEl = ownerDocument.win.createDiv();
        controlsEl.classList.add("pa-share-card-controls");
        this.contentEl.appendChild(controlsEl);
        this.createNavigation(ownerDocument, controlsEl);
        this.createActions(ownerDocument, titleId, controlsEl);
        this.createZoom(ownerDocument);
        this.ownerWindow?.addEventListener("resize", this.handleResize);

        const token = this.nextToken();
        void this.probeMaShanZhengFont();
        void this.prepare(token).catch((error) => {
            if (error instanceof ShareCardResourceAbortedError || !this.isCurrent(token)) return;
            console.error("Share Card preparation failed.", error);
            this.contentEl.setAttribute("aria-busy", "false");
            this.setStatus(shareCardPreparationFailureMessage(error), "error");
            this.updateControls();
        });
    }

    onClose(): void {
        openShareCardModals.delete(this);
        this.openState = false;
        this.busy = false;
        this.nextToken();
        this.resourceController?.abort();
        this.resourceController = null;
        this.resourceCache = null;
        if (this.fontRegistrationHeld) {
            unregisterShareCardFontFace(this.contentEl.ownerDocument);
            this.fontRegistrationHeld = false;
        }
        this.completenessReport = null;
        this.preparedCompleteness = {
            sanitizationIssueCount: 0,
            usedPlainTextFallback: false,
        };
        this.pageCompleteness.clear();
        this.closeZoom(false);
        this.zoomEl?.remove();
        this.zoomEl = null;
        this.zoomViewportEl = null;
        this.zoomCloseButton = null;
        this.ownerWindow?.removeEventListener("resize", this.handleResize);
        this.ownerWindow = null;
        this.previewRender?.cleanup();
        this.previewRender = null;
        this.renderer?.cleanup();
        this.renderer = null;
        this.exporter = null;
        this.appearance = null;
        this.useMaShanZheng = false;
        this.pages = [];
        this.folderSuggest?.detach();
        this.folderSuggest = null;
        this.resetElementReferences();
        clearElement(this.contentEl);
    }

    private async prepare(token: number): Promise<void> {
        const renderer = this.renderer;
        if (!renderer) return;
        const controller = this.resourceController;
        const cache = this.resourceCache;
        if (!controller || !cache) throw new ShareCardResourceAbortedError();
        const localized = await (
            this.dependencies.localizeResources ?? localizeShareCardResources
        )(this.app, this.data.content, {
            resourceBasePath: this.data.resourceContext?.basePath,
            signal: controller.signal,
            cache,
        }, {
            placeholderText: ({ label }) => t("plugin.shareCard.resourcePlaceholder", { label }),
        });
        if (!this.isCurrent(token)) return;
        this.completenessReport = localized.report;
        if (!this.fontRegistrationHeld) {
            this.fontRegistrationHeld = true;
            try {
                await registerShareCardFontFace(this.contentEl.ownerDocument);
            } catch (error) {
                if (this.isCurrent(token) && this.fontRegistrationHeld) {
                    unregisterShareCardFontFace(this.contentEl.ownerDocument);
                    this.fontRegistrationHeld = false;
                }
                throw error;
            }
        }
        if (!this.isCurrent(token)) return;
        const prepared = (this.dependencies.prepareMarkdown ?? prepareShareCardMarkdown)(
            localized.markdown,
        );
        const renderOptions = {
            theme: this.theme,
            useMaShanZheng: this.useMaShanZheng,
            sourceLabel: this.data.sourceLabel,
            sourcePath: this.data.resourceContext?.basePath,
            sharerName: this.sharerName || undefined,
            fontSize: 24,
        };
        const usesPreparedRenderer = typeof renderer.createPreparedFitPredicate === "function";
        if (usesPreparedRenderer) {
            await renderer.prepareBlocks(prepared.blocks, renderOptions);
            if (!this.isCurrent(token)) return;
        }
        const fit = usesPreparedRenderer
            ? renderer.createPreparedFitPredicate(renderOptions)
            : (content: string, pageIndex: number) => (
                renderer.fits(content, pageIndex, renderOptions)
            );
        const paginationOptions: ShareCardPaginationOptions = {
            signal: controller.signal,
            yieldToPlatform: () => waitForShareCardPaginationFrame(
                this.contentEl.ownerDocument,
            ),
        };
        const runPagination = (
            candidateFit: ShareCardFitPredicate,
            candidateOptions: ShareCardExportAppearance,
        ) => (
            (this.dependencies.paginate ?? paginateShareCardMarkdown)(
                prepared.blocks,
                candidateFit,
                {
                    ...paginationOptions,
                    refineBoundaries: typeof renderer.prepareBlockBoundaryWindow === "function"
                        ? (blockIndex, sourceStart, sourceEnd) => (
                            renderer.prepareBlockBoundaryWindow(
                                blockIndex,
                                sourceStart,
                                sourceEnd,
                                candidateOptions,
                            )
                        )
                        : undefined,
                },
            )
        );
        let pages = await runPagination(fit, renderOptions);
        if (!this.isCurrent(token)) return;

        let finalRenderOptions = renderOptions;

        if (pages.length === 1 && usesPreparedRenderer) {
            const ENLARGED_FONT_SIZES = [26, 28, 30, 32] as const;
            for (const fontSize of ENLARGED_FONT_SIZES) {
                if (!this.isCurrent(token)) return;
                const enlargedOptions = { ...renderOptions, fontSize };
                try {
                    const enlargedFit = renderer.createPreparedFitPredicate(enlargedOptions);
                    const enlargedPages = await runPagination(enlargedFit, enlargedOptions);
                    if (!this.isCurrent(token)) return;
                    if (enlargedPages.length === 1) {
                        pages = enlargedPages;
                        finalRenderOptions = enlargedOptions;
                    } else {
                        break;
                    }
                } catch {
                    break;
                }
            }
        }

        finalRenderOptions.sharerName = this.sharerName || undefined;
        if (typeof renderer.recordPreparedFinalPages === "function") {
            renderer.recordPreparedFinalPages(pages, finalRenderOptions);
        }
        this.refreshPreparedCompleteness(renderer);
        this.pages = pages;
        this.currentPageIndex = Math.max(0, Math.min(this.currentPageIndex, pages.length - 1));
        this.appearance = finalRenderOptions;
        this.exporter = this.createExporterForAppearance(finalRenderOptions);
        if (!this.busy) this.contentEl.setAttribute("aria-busy", "false");
        await this.renderPreview(token);
    }

    private createNavigation(ownerDocument: Document, controlsEl: HTMLElement): void {
        const navEl = ownerDocument.win.createDiv();
        navEl.classList.add("pa-share-card-nav");
        navEl.hidden = true;

        const previousButton = ownerDocument.win.createEl("button");
        previousButton.type = "button";
        previousButton.setAttribute("aria-label", t("plugin.shareCard.previousPage"));
        previousButton.title = t("plugin.shareCard.previousPage");
        setIcon(previousButton, "chevron-left");
        previousButton.addEventListener("click", () => {
            void this.navigate(-1);
        });
        navEl.appendChild(previousButton);

        const pageIndicatorEl = ownerDocument.win.createSpan();
        pageIndicatorEl.setAttribute("aria-live", "polite");
        navEl.appendChild(pageIndicatorEl);

        const nextButton = ownerDocument.win.createEl("button");
        nextButton.type = "button";
        nextButton.setAttribute("aria-label", t("plugin.shareCard.nextPage"));
        nextButton.title = t("plugin.shareCard.nextPage");
        setIcon(nextButton, "chevron-right");
        nextButton.addEventListener("click", () => {
            void this.navigate(1);
        });
        navEl.appendChild(nextButton);

        this.navEl = navEl;
        this.previousButton = previousButton;
        this.nextButton = nextButton;
        this.pageIndicatorEl = pageIndicatorEl;
        controlsEl.appendChild(navEl);
    }

    private createExporterForAppearance(appearance: ShareCardExportAppearance): ShareCardExporter {
        const renderer = this.renderer;
        if (!renderer) throw new Error("Share Card renderer is unavailable.");
        const dependencyExporter = this.dependencies.createExporter;
        if (dependencyExporter) {
            return dependencyExporter(
                this.app,
                this.contentEl.ownerDocument,
                renderer,
                appearance,
            );
        }
        return new ShareCardExporter(
            this.app,
            this.contentEl.ownerDocument,
            renderer,
            appearance,
            { signal: this.resourceController?.signal },
        );
    }

    private createActions(ownerDocument: Document, titleId: string, controlsEl: HTMLElement): void {
        const fieldsEl = ownerDocument.win.createDiv();
        fieldsEl.classList.add("pa-share-card-fields");
        controlsEl.appendChild(fieldsEl);

        const appearanceLabel = ownerDocument.win.createEl("label");
        appearanceLabel.classList.add("pa-share-card-appearance-label");
        appearanceLabel.textContent = t("plugin.shareCard.appearance");
        const appearanceSelect = ownerDocument.win.createEl("select");
        appearanceSelect.id = `${titleId}-appearance`;
        appearanceSelect.classList.add("dropdown", "pa-share-card-appearance-select");
        appearanceLabel.setAttribute("for", appearanceSelect.id);
        for (const [value, key] of [
            ["auto", "plugin.shareCard.appearanceAuto"],
            ["light", "plugin.shareCard.appearanceLight"],
            ["light-ma-shan-zheng", "plugin.shareCard.appearanceLightMaShanZheng"],
            ["dark", "plugin.shareCard.appearanceDark"],
        ]) {
            const option = ownerDocument.win.createEl("option");
            option.value = value;
            option.textContent = t(key);
            if (value === "light-ma-shan-zheng") {
                option.disabled = true;
                option.textContent = t("plugin.shareCard.appearanceLightMaShanZhengUnavailable");
                this.appearanceMaShanZhengOptionEl = option;
            }
            appearanceSelect.appendChild(option);
        }
        appearanceSelect.value = "auto";
        appearanceSelect.disabled = true;
        appearanceSelect.addEventListener("change", () => {
            void this.changeAppearance(appearanceSelect.value as ShareCardAppearanceChoice);
        });
        fieldsEl.appendChild(appearanceLabel);
        fieldsEl.appendChild(appearanceSelect);
        this.appearanceSelectEl = appearanceSelect;

        const sharerLabel = ownerDocument.win.createEl("label");
        sharerLabel.classList.add("pa-share-card-sharer-label");
        const sharerLabelText = ownerDocument.win.createSpan();
        sharerLabelText.textContent = t("plugin.shareCard.sharerName");
        sharerLabel.appendChild(sharerLabelText);
        const sharerOptional = ownerDocument.win.createSpan();
        sharerOptional.classList.add("pa-share-card-sharer-optional");
        sharerOptional.textContent = ` ${t("plugin.shareCard.sharerNameOptional")}`;
        sharerLabel.appendChild(sharerOptional);
        const sharerInput = ownerDocument.win.createEl("input");
        const sharerInputId = `${titleId}-sharer-name`;
        sharerLabel.setAttribute("for", sharerInputId);
        sharerInput.type = "text";
        sharerInput.id = sharerInputId;
        sharerInput.classList.add("pa-share-card-sharer-input");
        sharerInput.value = "";
        sharerInput.setAttribute("placeholder", t("plugin.shareCard.sharerNamePlaceholder"));
        sharerInput.spellcheck = false;
        sharerInput.autocomplete = "off";
        sharerInput.addEventListener("input", () => {
            this.updateSharerName(sharerInput.value);
        });
        fieldsEl.appendChild(sharerLabel);
        fieldsEl.appendChild(sharerInput);
        this.sharerNameInputEl = sharerInput;

        const folderLabel = ownerDocument.win.createEl("label");
        folderLabel.classList.add("pa-share-card-folder-label");
        folderLabel.textContent = t("plugin.shareCard.saveFolder");
        const folderInput = ownerDocument.win.createEl("input");
        const folderInputId = `${titleId}-save-folder`;
        folderLabel.setAttribute("for", folderInputId);
        const folderField = ownerDocument.win.createDiv();
        folderField.classList.add("pa-share-card-folder-field");
        const folderIcon = ownerDocument.win.createSpan();
        folderIcon.classList.add("pa-share-card-folder-icon");
        folderIcon.setAttribute("aria-hidden", "true");
        setIcon(folderIcon, "folder");
        folderField.appendChild(folderIcon);
        folderInput.type = "text";
        folderInput.id = folderInputId;
        folderInput.classList.add("pa-share-card-folder-input");
        folderInput.value = resolveShareCardDefaultFolder(this.app);
        folderInput.spellcheck = false;
        folderField.appendChild(folderInput);
        const rootDescription = ownerDocument.win.createSpan();
        rootDescription.classList.add("pa-share-card-folder-root");
        rootDescription.id = `${folderInputId}-root`;
        rootDescription.textContent = t("plugin.shareCard.vaultRoot");
        folderField.appendChild(rootDescription);
        const updateFolderDescription = () => {
            const isRoot = folderInput.value.trim() === "/";
            folderField.classList.toggle("is-root", isRoot);
            rootDescription.hidden = !isRoot;
            if (isRoot) folderInput.setAttribute("aria-describedby", rootDescription.id);
            else folderInput.removeAttribute("aria-describedby");
        };
        folderInput.addEventListener("input", updateFolderDescription);
        updateFolderDescription();
        fieldsEl.appendChild(folderLabel);
        fieldsEl.appendChild(folderField);
        this.folderInputEl = folderInput;
        this.folderSuggest = attachFolderSuggest(this.app, folderInput);

        const actionsEl = ownerDocument.win.createDiv();
        actionsEl.classList.add("pa-share-card-actions");

        const copyButton = ownerDocument.win.createEl("button");
        copyButton.type = "button";
        copyButton.textContent = t("plugin.shareCard.copyCurrentPage");
        copyButton.disabled = true;
        copyButton.addEventListener("click", () => {
            void this.copyCurrentPage();
        });
        actionsEl.appendChild(copyButton);

        const saveButton = ownerDocument.win.createEl("button");
        saveButton.type = "button";
        saveButton.classList.add("mod-cta");
        saveButton.textContent = t("plugin.shareCard.saveImage");
        saveButton.disabled = true;
        saveButton.addEventListener("click", () => {
            void this.savePages();
        });
        actionsEl.appendChild(saveButton);

        this.copyButton = copyButton;
        this.saveButton = saveButton;
        controlsEl.appendChild(actionsEl);
    }

    private createZoom(ownerDocument: Document): void {
        const zoomEl = ownerDocument.win.createDiv();
        zoomEl.classList.add("pa-share-card-zoom");
        zoomEl.hidden = true;
        zoomEl.setAttribute("role", "dialog");
        zoomEl.setAttribute("aria-modal", "true");
        zoomEl.setAttribute("aria-label", t("plugin.shareCard.zoomedPreview"));

        const backdrop = ownerDocument.win.createDiv();
        backdrop.classList.add("pa-share-card-zoom-backdrop");
        backdrop.setAttribute("aria-hidden", "true");
        backdrop.addEventListener("click", () => this.closeZoom());
        zoomEl.appendChild(backdrop);

        const panel = ownerDocument.win.createDiv();
        panel.classList.add("pa-share-card-zoom-panel");
        const closeButton = ownerDocument.win.createEl("button");
        closeButton.type = "button";
        closeButton.classList.add("pa-share-card-zoom-close");
        closeButton.setAttribute("aria-label", t("plugin.shareCard.closePreview"));
        setIcon(closeButton, "x");
        closeButton.addEventListener("click", () => this.closeZoom());
        panel.appendChild(closeButton);

        const zoomViewport = ownerDocument.win.createDiv();
        zoomViewport.classList.add("pa-share-card-zoom-viewport");
        zoomViewport.addEventListener("click", (event) => event.preventDefault());
        panel.appendChild(zoomViewport);
        zoomEl.appendChild(panel);
        this.modalEl.appendChild(zoomEl);

        this.zoomEl = zoomEl;
        this.zoomViewportEl = zoomViewport;
        this.zoomCloseButton = closeButton;
    }

    private openZoom(): void {
        const host = this.previewScaleEl;
        const zoom = this.zoomEl;
        const zoomViewport = this.zoomViewportEl;
        if (!this.previewRender || !host || !zoom || !zoomViewport || this.zoomOpen) return;
        this.zoomOpen = true;
        zoom.hidden = false;
        zoomViewport.appendChild(host);
        this.updatePreviewScale();
        this.ownerWindow?.addEventListener("keydown", this.handleZoomKeydown, true);
        this.zoomCloseButton?.focus();
        this.contentEl.setAttribute("aria-hidden", "true");
        this.contentEl.setAttribute("inert", "");
    }

    private async changeAppearance(choice: ShareCardAppearanceChoice): Promise<void> {
        if (!this.openState || this.busy || this.appearanceSelectEl?.disabled) return;
        const useMaShanZheng = choice === "light-ma-shan-zheng";
        const theme = choice === "auto"
            ? detectShareCardTheme(this.contentEl.ownerDocument)
            : useMaShanZheng
                ? "light"
                : choice;
        if (
            theme === this.theme
            && useMaShanZheng === this.useMaShanZheng
            && this.previewRender
        ) return;

        const token = this.beginBusy(null, t("plugin.shareCard.preparing"));
        this.closeZoom(false);
        this.previewRender?.cleanup();
        this.previewRender = null;
        if (this.viewportEl) this.viewportEl.hidden = true;
        this.pages = [];
        this.appearance = null;
        this.exporter = null;
        this.completenessReport = null;
        this.preparedCompleteness = {
            sanitizationIssueCount: 0,
            usedPlainTextFallback: false,
        };
        this.pageCompleteness.clear();
        this.theme = theme;
        this.useMaShanZheng = useMaShanZheng;
        this.updateControls();
        try {
            await this.prepare(token);
        } catch (error) {
            if (error instanceof ShareCardResourceAbortedError || !this.isCurrent(token)) return;
            console.error("Share Card appearance preparation failed.", error);
            this.setStatus(shareCardPreparationFailureMessage(error), "error");
        } finally {
            if (this.isCurrent(token)) this.endBusy();
        }
    }

    private closeZoom(restoreFocus = true): void {
        if (!this.zoomOpen) return;
        this.zoomOpen = false;
        this.ownerWindow?.removeEventListener("keydown", this.handleZoomKeydown, true);
        if (this.zoomEl) this.zoomEl.hidden = true;
        this.contentEl.removeAttribute("aria-hidden");
        this.contentEl.removeAttribute("inert");
        if (this.viewportEl && this.previewScaleEl) {
            this.viewportEl.appendChild(this.previewScaleEl);
            this.updatePreviewScale();
            if (restoreFocus) this.viewportEl.focus();
        }
    }

    private async navigate(delta: -1 | 1): Promise<void> {
        if (this.busy || this.pages.length < 2) return;
        const targetIndex = this.currentPageIndex + delta;
        if (targetIndex < 0 || targetIndex >= this.pages.length) return;
        const previousIndex = this.currentPageIndex;
        this.currentPageIndex = targetIndex;
        if (!await this.renderPreview() && this.openState) {
            this.currentPageIndex = previousIndex;
            this.updateControls(this.previewRender === null);
        }
    }

    private async renderPreview(
        token = this.nextToken(),
    ): Promise<boolean> {
        const renderer = this.renderer;
        const host = this.previewScaleEl;
        const page = this.pages[this.currentPageIndex];
        const appearance = this.appearance;
        if (!renderer || !host || !page || !appearance) return false;

        const previousRender = this.previewRender;
        this.updateControls(true);
        let render: ShareCardRenderHandle;
        try {
            render = await renderer.renderPage(page, {
                ...appearance,
                host,
            });
        } catch (error) {
            if (!(error instanceof ShareCardRenderCancelledError)) {
                console.error("Share Card preview render failed.", error);
            }
            if (this.isCurrent(token)) {
                this.setStatus(shareCardPreparationFailureMessage(error), "error");
                this.updateControls();
            }
            return false;
        }
        if (!this.isCurrent(token) || !host.isConnected) {
            render.cleanup();
            return false;
        }

        renderer.updateCardSharer(render.cardEl, this.sharerName);
        previousRender?.cleanup();
        this.previewRender = render;
        this.pageCompleteness.set(page.pageIndex, {
            sanitizationIssueCount: render.sanitizationIssues?.length ?? 0,
            usedPlainTextFallback: render.usedPlainTextFallback,
        });
        if (this.viewportEl) this.viewportEl.hidden = false;
        this.updatePreviewScale();
        this.setReadyStatus();
        this.updateControls();
        return true;
    }

    private async copyCurrentPage(): Promise<void> {
        const exporter = this.exporter;
        const page = this.pages[this.currentPageIndex];
        if (!exporter || !page || this.busy) return;
        const token = this.beginBusy(this.copyButton, t("plugin.shareCard.copying"));
        try {
            await exporter.copyCurrentPage(page);
            if (!this.isCurrent(token)) return;
            new Notice(t("plugin.shareCard.copySuccess"));
            this.refreshPreparedCompleteness();
            this.setReadyStatus();
        } catch (error) {
            if (!this.isCurrent(token)) return;
            const message = error instanceof ShareCardClipboardUnavailableError
                ? t("plugin.shareCard.clipboardUnavailable")
                : t("plugin.shareCard.copyFailed");
            new Notice(message);
            this.setStatus(message, "error");
        } finally {
            if (this.isCurrent(token)) this.endBusy();
        }
    }

    private async savePages(): Promise<void> {
        const exporter = this.exporter;
        if (!exporter || this.pages.length === 0 || this.busy) return;
        const pages = this.pages.length === 1 ? [this.pages[0]] : [...this.pages];
        const rawFolder = this.folderInputEl?.value?.trim();
        const selectedFolder = rawFolder !== undefined && rawFolder !== ""
            ? rawFolder
            : SHARE_CARD_FOLDER;
        const folder = selectedFolder === "/" ? "/" : normalizePath(selectedFolder);
        const token = this.beginBusy(this.saveButton, t("plugin.shareCard.saving"));
        try {
            const result = await exporter.savePages(pages, folder);
            if (!this.isCurrent(token)) return;
            let message: string;
            if (result.savedPaths.length === result.attempted) {
                message = t("plugin.shareCard.saveSuccess", {
                    count: result.savedPaths.length,
                    path: folder,
                });
            } else if (result.savedPaths.length > 0) {
                message = t("plugin.shareCard.savePartial", {
                    saved: result.savedPaths.length,
                    attempted: result.attempted,
                    path: folder,
                });
            } else {
                message = t("plugin.shareCard.saveFailed");
            }
            new Notice(message);
            if (result.savedPaths.length === result.attempted) {
                this.refreshPreparedCompleteness();
                this.setReadyStatus();
            } else {
                this.setStatus(message, "error");
            }
        } catch (error) {
            console.error("Share Card save operation failed.", error);
            if (!this.isCurrent(token)) return;
            const message = t("plugin.shareCard.saveFailed");
            new Notice(message);
            this.setStatus(message, "error");
        } finally {
            if (this.isCurrent(token)) this.endBusy();
        }
    }

    private updateSharerName(value: string): void {
        if (this.busy) return;
        const normalizedSharerName = value.trim();
        this.sharerName = normalizedSharerName;
        if (this.appearance) {
            this.appearance.sharerName = normalizedSharerName || undefined;
        }
        const render = this.previewRender;
        if (render) this.renderer?.updateCardSharer(render.cardEl, normalizedSharerName);
    }

    private beginBusy(activeButton: HTMLButtonElement | null, status: string): number {
        this.busy = true;
        const token = this.nextToken();
        this.contentEl.dataset.busy = "true";
        this.contentEl.setAttribute("aria-busy", "true");
        activeButton?.setAttribute("aria-busy", "true");
        this.setStatus(status);
        this.updateControls();
        return token;
    }

    private endBusy(): void {
        this.busy = false;
        delete this.contentEl.dataset.busy;
        this.contentEl.setAttribute("aria-busy", "false");
        this.copyButton?.removeAttribute("aria-busy");
        this.saveButton?.removeAttribute("aria-busy");
        this.updateControls();
    }

    private updateControls(rendering = false): void {
        const unavailable = rendering || this.pages.length === 0 || this.previewRender === null;
        if (this.appearanceSelectEl) this.appearanceSelectEl.disabled = this.busy || rendering;
        if (this.copyButton) this.copyButton.disabled = unavailable || this.busy;
        if (this.saveButton) {
            this.saveButton.disabled = unavailable || this.busy;
            this.saveButton.textContent = this.pages.length > 1
                ? t("plugin.shareCard.saveAllPages", { count: this.pages.length })
                : t("plugin.shareCard.saveImage");
        }
        if (this.navEl) this.navEl.hidden = this.pages.length < 2;
        if (this.previousButton) {
            this.previousButton.disabled = unavailable || this.busy || this.currentPageIndex === 0;
        }
        if (this.nextButton) {
            this.nextButton.disabled = unavailable
                || this.busy
                || this.currentPageIndex >= this.pages.length - 1;
        }
        if (this.pageIndicatorEl && this.pages.length > 0) {
            this.pageIndicatorEl.textContent = t("plugin.shareCard.pageIndicator", {
                current: this.currentPageIndex + 1,
                total: this.pages.length,
            });
        }
        if (this.sharerNameInputEl) this.sharerNameInputEl.disabled = this.busy;
    }

    private updatePreviewScale(): void {
        const viewport = this.viewportEl;
        const scaleEl = this.previewScaleEl;
        if (!viewport || !scaleEl) return;
        const fallbackWidth = Math.max(1, Math.min(
            CARD_WIDTH,
            (this.ownerWindow?.innerWidth ?? CARD_WIDTH) - 48,
        ));
        const availableWidth = viewport.clientWidth || fallbackWidth;
        const availableHeight = Math.max(1, viewport.clientHeight);
        const scale = this.zoomOpen
            ? 1
            : Math.min(
                1,
                availableWidth / CARD_WIDTH,
                Math.max(MIN_PREVIEW_SCALE, availableHeight / CARD_HEIGHT),
            );
        viewport.classList.toggle(
            "is-scrollable",
            !this.zoomOpen && CARD_HEIGHT * scale > availableHeight,
        );
        scaleEl.style.setProperty("--pa-share-card-preview-scale", String(scale));
        scaleEl.style.width = `${CARD_WIDTH * scale}px`;
        scaleEl.style.height = `${CARD_HEIGHT * scale}px`;
    }

    private setReadyStatus(): void {
        const incomplete = this.incompleteResourceCount()
            + this.incompleteRenderCount();
        const usedPlainTextFallback = this.preparedCompleteness.usedPlainTextFallback
            || [...this.pageCompleteness.values()].some((summary) => (
                summary.usedPlainTextFallback
            ));
        if (incomplete > 0) {
            const message = t("plugin.shareCard.resourceIncomplete", { count: incomplete });
            this.setStatus(usedPlainTextFallback
                ? `${message} ${t("plugin.shareCard.renderFallback")}`
                : message, "warning");
        } else if (usedPlainTextFallback) {
            this.setStatus(t("plugin.shareCard.renderFallback"), "warning");
        } else {
            this.setStatus("");
        }
    }

    private refreshPreparedCompleteness(renderer = this.renderer): void {
        if (!renderer || typeof renderer.getPreparedCompletenessSummary !== "function") return;
        this.preparedCompleteness = renderer.getPreparedCompletenessSummary();
    }

    private incompleteRenderCount(): number {
        const finalPageIssueCount = [...this.pageCompleteness.values()].reduce(
            (total, summary) => total + summary.sanitizationIssueCount,
            0,
        );
        return Math.max(
            this.preparedCompleteness.sanitizationIssueCount,
            finalPageIssueCount,
        );
    }

    private incompleteResourceCount(): number {
        const report = this.completenessReport;
        if (!report) return 0;
        return report.placeholderCount + report.failedCount;
    }

    private setStatus(message: string, tone?: "error" | "warning"): void {
        if (!this.statusEl) return;
        this.statusEl.textContent = message;
        if (tone) this.statusEl.dataset.tone = tone;
        else delete this.statusEl.dataset.tone;
        if (this.previewRender) this.updatePreviewScale();
    }

    private nextToken(): number {
        this.operationToken += 1;
        return this.operationToken;
    }

    private isCurrent(token: number): boolean {
        return this.openState && token === this.operationToken;
    }

    private async probeMaShanZhengFont(): Promise<void> {
        const option = this.appearanceMaShanZhengOptionEl;
        const FontFaceConstructor = this.contentEl.ownerDocument.defaultView?.FontFace;
        if (typeof FontFaceConstructor !== "function") return;
        try {
            const fontFace = new FontFaceConstructor(
                "Ma Shan Zheng",
                'local("Ma Shan Zheng"), local("Ma Shan Zheng Regular"), local("MaShanZheng-Regular")',
            );
            await fontFace.load();
            if (!option || !this.openState || this.appearanceMaShanZhengOptionEl !== option) return;
            option.disabled = false;
            option.textContent = t("plugin.shareCard.appearanceLightMaShanZheng");
        } catch { /* unavailable; keep the disabled option */ }
    }

    private resetElementReferences(): void {
        this.statusEl = null;
        this.viewportEl = null;
        this.previewScaleEl = null;
        this.navEl = null;
        this.previousButton = null;
        this.nextButton = null;
        this.pageIndicatorEl = null;
        this.copyButton = null;
        this.saveButton = null;
        this.appearanceSelectEl = null;
        this.appearanceMaShanZhengOptionEl = null;
        this.sharerNameInputEl = null;
        this.folderInputEl = null;
    }
}

/** Close every open Share Card Modal during plugin teardown. */
export function closeAllShareCardModals(): void {
    for (const modal of [...openShareCardModals]) {
        openShareCardModals.delete(modal);
        try {
            modal.close();
        } catch (error) {
            console.error("Failed to close a Share Card modal.", error);
        }
    }
}

export function detectShareCardTheme(ownerDocument: Document): ShareCardTheme {
    const root = ownerDocument.documentElement;
    const body = ownerDocument.body;
    return root?.classList.contains("theme-dark") || body?.classList.contains("theme-dark")
        ? "dark"
        : "light";
}

function clearElement(element: HTMLElement): void {
    while (element.firstChild) element.removeChild(element.firstChild);
}

function resolveShareCardDefaultFolder(app: App): string {
    try {
        const vaultConfig = app.vault as typeof app.vault & { getConfig?: (key: string) => unknown };
        const attachmentFolder = vaultConfig.getConfig?.("attachmentFolderPath");
        const trimmedFolder = typeof attachmentFolder === "string"
            ? attachmentFolder.trim()
            : "";
        if (
            trimmedFolder
            && !trimmedFolder.startsWith(".")
        ) {
            return trimmedFolder;
        }
    } catch { /* vault config unavailable */ }
    return SHARE_CARD_FOLDER;
}

interface FolderSuggestController {
    detach(): void;
}

function attachFolderSuggest(app: App, inputEl: HTMLInputElement): FolderSuggestController | null {
    if (!AbstractInputSuggest) return null;
    class FolderSuggest extends AbstractInputSuggest<TFolder> {
        getSuggestions(query: string): TFolder[] {
            const lowerQuery = query.toLowerCase();
            const folders = this.app.vault.getAllFolders();
            if (!lowerQuery) return folders.slice(0, 30);
            return folders
                .filter((f) => f.path.toLowerCase().includes(lowerQuery))
                .slice(0, 30);
        }

        renderSuggestion(folder: TFolder, el: HTMLElement): void {
            el.setText(folder.path || "/");
        }

        selectSuggestion(folder: TFolder): void {
            inputEl.value = folder.path || "/";
            inputEl.dispatchEvent(new Event("input"));
            this.close();
        }
    }

    let folderSuggest: FolderSuggest | null = null;
    const handleInput = () => {
        refreshFromUser();
    };
    const handleKeyboardActivation = (event: KeyboardEvent) => {
        if (event.key !== "ArrowDown") return;
        refreshFromUser();
    };
    const refreshFromUser = () => {
        if (!folderSuggest) {
            folderSuggest = new FolderSuggest(app, inputEl);
            inputEl.removeEventListener("input", handleInput);
            inputEl.removeEventListener("keydown", handleKeyboardActivation);
        }
        inputEl.dispatchEvent(new Event("input"));
    };
    const detach = () => {
        inputEl.removeEventListener("click", refreshFromUser);
        inputEl.removeEventListener("input", handleInput);
        inputEl.removeEventListener("keydown", handleKeyboardActivation);
        folderSuggest?.close();
        folderSuggest = null;
    };

    inputEl.addEventListener("click", refreshFromUser);
    inputEl.addEventListener("input", handleInput);
    inputEl.addEventListener("keydown", handleKeyboardActivation);
    return { detach };
}
