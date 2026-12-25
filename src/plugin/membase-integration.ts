import {
    MarkdownView,
    Modal,
    Notice,
    Platform,
    Setting,
    TFile,
    TFolder,
    requestUrl,
    type App,
    type Editor,
    type MarkdownFileInfo,
    type Menu,
    type TAbstractFile,
    type WorkspaceLeaf,
} from "obsidian";

import type { PluginMessageKey } from "../locales/plugin";
import {
    MembaseClient,
    type MembaseCapabilities,
    type MembaseRequest,
    type MembaseRequestGate,
} from "../membase/client";
import { MembaseOperations, type MembaseResult } from "../membase/operations";
import { MembaseScheduler, type MembaseProgress } from "../membase/scheduler";
import {
    MEMBASE_SETTINGS_STORAGE_KEY,
    MembaseSettings,
} from "../membase/settings";
import {
    getMembaseLookupId,
    isMembasePathInAuthorizedDirectory,
    type MembaseEditorView,
    type MembaseSourceHost,
} from "../membase/source";
import { isGhostPublishingSystemPath } from "../pa/contracts";
import { getVaultConfigDir, isVaultPathInConfigDir } from "../obsidian-paths";
import { getOptionalPlatformDocument, getPlatformDocument } from "../platform-dom";

const MEMBASE_MENU_SECTION = "membase";
const MEMBASE_FILES_URL = "https://app.membase.com/files";

export interface MembasePluginIntegrationDependencies {
    readonly app: App;
    readonly document?: Document;
    isCurrent(): boolean;
    request?: MembaseRequest;
    t(key: PluginMessageKey, params?: Readonly<Record<string, string | number>>): string;
}

const RESULT_STATUS_MESSAGES: Partial<Record<MembaseResult["status"], PluginMessageKey>> = {
    accepted: "plugin.membase.result.accepted",
    unchanged: "plugin.membase.result.unchanged",
    removed: "plugin.membase.result.removed",
    "not-found": "plugin.membase.result.notFound",
    cancelled: "plugin.membase.result.cancelled",
    stale: "plugin.membase.result.stale",
    pending: "plugin.membase.result.pending",
    failed: "plugin.membase.result.failed",
    unknown: "plugin.membase.result.unknown",
};

const RESULT_REASON_MESSAGES: Partial<Record<string, PluginMessageKey>> = {
    "not-configured": "plugin.membase.reason.notConfigured",
    "invalid-record": "plugin.membase.reason.localConnection",
    "missing-secret": "plugin.membase.reason.localConnection",
    "secret-unavailable": "plugin.membase.reason.localConnection",
    changing: "plugin.membase.reason.changing",
    "target-mismatch": "plugin.membase.reason.targetChanged",
    unauthorized: "plugin.membase.reason.permissions",
    "rate-limited": "plugin.membase.reason.rateLimited",
    network: "plugin.membase.reason.network",
    "confirmation-required": "plugin.membase.reason.confirmationRequired",
    "document-mismatch": "plugin.membase.reason.documentMismatch",
    "invalid-capabilities": "plugin.membase.settings.error.capabilities",
    "invalid-response": "plugin.membase.reason.response",
    "incomplete-response": "plugin.membase.reason.response",
    "write-target-required": "plugin.membase.settings.error.writeTargetRequired",
    "invalid-input": "plugin.membase.reason.invalidInput",
    "gate-rejected": "plugin.membase.reason.notActive",
    "memory-ambiguous": "plugin.membase.reason.memoryAmbiguous",
};

/** Owns Obsidian lifetime, menu dispatch, confirmation and user-facing feedback. */
export class MembasePluginIntegration {
    readonly settings: MembaseSettings;

    private readonly operations: MembaseOperations;
    private scheduler: MembaseScheduler | null = null;
    private readonly activeModals = new Set<Modal>();
    private readonly request: MembaseRequest;
    private readonly sourceDocument: Document | null;
    private disposed = false;
    private started = false;
    private configured = false;

    constructor(private readonly dependencies: MembasePluginIntegrationDependencies) {
        const { app } = dependencies;
        this.request = dependencies.request ?? (request => requestUrl(request));
        this.sourceDocument = dependencies.document ?? getOptionalPlatformDocument() ?? null;
        this.settings = new MembaseSettings({
            storage: {
                load: () => app.loadLocalStorage(MEMBASE_SETTINGS_STORAGE_KEY),
                save: settings => app.saveLocalStorage(MEMBASE_SETTINGS_STORAGE_KEY, settings),
                clear: () => app.saveLocalStorage(MEMBASE_SETTINGS_STORAGE_KEY, null),
            },
            secrets: {
                getSecret: reference => app.secretStorage.getSecret(reference),
                setSecret: (reference, secret) => app.secretStorage.setSecret(reference, secret),
            },
            verifyCredentials: (apiKey, gate) => (
                new MembaseClient({ apiKey, request: this.request }).capabilities(gate)
            ),
        });

        const host: MembaseSourceHost = {
            vault: app.vault,
            metadataCache: app.metadataCache,
        };
        this.operations = new MembaseOperations({
            host,
            settings: this.settings,
            isActive: () => this.isActive(),
            request: this.request,
        });
    }

    start(): void {
        if (this.disposed || this.started) return;
        this.started = true;
        void this.refreshConnectionState();
        this.getScheduler().start();
    }

    refreshScheduler(): void {
        if (this.disposed) return;
        void this.refreshConnectionState();
        this.getScheduler().refresh();
    }

    syncNow(): void {
        if (this.disposed) return;
        this.getScheduler().syncNow();
    }

    stopScheduler(): void {
        if (this.disposed) return;
        this.getScheduler().stop();
    }

    subscribeProgress(
        listener: (progress: MembaseProgress) => void,
    ): () => void {
        return this.getScheduler().subscribe(listener);
    }

    verifyDraftConnection(
        apiKey: string,
        gate: MembaseRequestGate,
    ): Promise<MembaseCapabilities> {
        const combinedGate: MembaseRequestGate = {
            beforeRequest: async () => {
                if (!this.isActive()) throw new Error("membase-not-active");
                await gate.beforeRequest();
            },
        };
        return new MembaseClient({ apiKey, request: this.request }).capabilities(combinedGate);
    }

    getDirectories(): string[] {
        const directories = new Set<string>(["/"]);
        for (const file of this.dependencies.app.vault.getAllLoadedFiles()) {
            if (file instanceof TFolder && file.path) directories.add(file.path);
        }
        return [...directories].sort((left, right) => {
            if (left === "/") return -1;
            if (right === "/") return 1;
            return left.localeCompare(right);
        });
    }

    countMarkdownFiles(directory: string): number {
        return this.dependencies.app.vault.getMarkdownFiles()
            .filter(file => isMembasePathInAuthorizedDirectory(file.path, [directory])
                && !this.isSystemMarkdownFile(file))
            .length;
    }

    handleEditorMenu(menu: Menu, editor: Editor, info: MarkdownFileInfo): void {
        if (this.disposed) return;
        const file = info.file;
        if (!(file instanceof TFile) || file.extension !== "md") return;
        const clickDocument = (info as { containerEl?: HTMLElement }).containerEl
            ?.ownerDocument ?? this.sourceDocument ?? getPlatformDocument();
        this.addMenuItems(menu, file, clickDocument, () => {
            const currentFile = info.file;
            if (currentFile !== file
                || !(currentFile instanceof TFile)
                || currentFile.extension !== "md") return null;
            if (info.editor !== undefined && info.editor !== editor) return null;
            const editorView: MembaseEditorView = {
                get file() {
                    return info.file;
                },
                editor,
            };
            return { file: currentFile, editorView };
        });
    }

    handleFileMenu(menu: Menu, file: TAbstractFile, leaf?: WorkspaceLeaf): void {
        if (this.disposed) return;
        if (!(file instanceof TFile) || file.extension !== "md") return;
        const view = leaf?.view;
        const editorView = view instanceof MarkdownView && view.file === file
            ? view
            : undefined;
        this.addMenuItems(
            menu,
            file,
            view?.containerEl?.ownerDocument ?? this.sourceDocument ?? getPlatformDocument(),
            () => ({ file, editorView }),
        );
    }

    dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        for (const modal of [...this.activeModals]) modal.close();
        this.activeModals.clear();
        this.scheduler?.dispose();
        this.scheduler = null;
    }

    isActive(): boolean {
        return !this.disposed
            && this.dependencies.isCurrent()
            && (!Platform.isMobile || this.sourceDocument?.visibilityState !== "hidden");
    }

    private async refreshConnectionState(): Promise<void> {
        if (this.disposed) return;
        const status = await this.settings.getCredentialStatus();
        if (this.disposed) return;
        this.configured = status === "configured";
    }

    private getScheduler(): MembaseScheduler {
        if (this.scheduler === null) {
            this.scheduler = new MembaseScheduler({
                app: this.dependencies.app,
                settings: this.settings,
                operations: this.operations,
                document: this.sourceDocument ?? getPlatformDocument(),
                isMobile: Platform.isMobile,
            });
        }
        return this.scheduler;
    }

    private addMenuItems(
        menu: Menu,
        file: TFile,
        clickDocument: Document,
        getActionTarget: () => { file: TFile; editorView?: MembaseEditorView } | null,
    ): void {
        if (this.configured) {
            menu.addItem(item => item
                .setSection(MEMBASE_MENU_SECTION)
                .setTitle(this.dependencies.t("plugin.membase.menu.share"))
                .setIcon("upload")
                .onClick(() => {
                    const target = getActionTarget();
                    if (target === null) {
                        new Notice(this.dependencies.t("plugin.membase.result.stale"), 4000);
                        return;
                    }
                    void this.share(target.file, target.editorView);
                }));
        }
        menu.addItem(item => item
            .setSection(MEMBASE_MENU_SECTION)
            .setTitle(this.dependencies.t("plugin.membase.menu.find"))
            .setIcon("search")
            .onClick(() => {
                void this.find(file, clickDocument);
            }));
        if (!this.configured) return;
        menu.addItem(item => item
            .setSection(MEMBASE_MENU_SECTION)
            .setTitle(this.dependencies.t("plugin.membase.menu.remove"))
            .setIcon("trash")
            .onClick(() => {
                const target = getActionTarget();
                if (target === null) {
                    new Notice(this.dependencies.t("plugin.membase.result.stale"), 4000);
                    return;
                }
                void this.remove(target.file);
            }));
    }

    private isSystemMarkdownFile(file: TFile): boolean {
        return isVaultPathInConfigDir(file.path, getVaultConfigDir(this.dependencies.app.vault))
            || isGhostPublishingSystemPath(file.path)
            || this.dependencies.app.metadataCache.getFileCache(file)?.frontmatter?.pa_system
                === "ghost-publishing";
    }

    private async share(file: TFile, editorView?: MembaseEditorView): Promise<void> {
        if (this.disposed || !this.isActive()) {
            new Notice(this.dependencies.t("plugin.membase.result.stale"), 4000);
            return;
        }
        const result = await this.operations.share(file, editorView);
        if (this.disposed || !this.dependencies.isCurrent()) return;
        this.notifyResult(result);
    }

    private async remove(file: TFile): Promise<void> {
        if (this.disposed || !this.isActive()) {
            new Notice(this.dependencies.t("plugin.membase.result.stale"), 4000);
            return;
        }
        const result = await this.operations.remove(file, preview => this.confirmRemove(preview));
        if (this.disposed || !this.dependencies.isCurrent()) return;
        this.notifyResult(result);
    }

    private async find(file: TFile, clickDocument: Document): Promise<void> {
        if (this.disposed || !this.isActive()) {
            new Notice(this.dependencies.t("plugin.membase.result.stale"), 4000);
            return;
        }
        const lookupId = await getMembaseLookupId(file.path);
        if (this.disposed || !lookupId) {
            if (!this.disposed) {
                new Notice(this.dependencies.t("plugin.membase.find.invalidPath"), 4000);
            }
            return;
        }

        const clickWindow = clickDocument.defaultView;
        let copied = true;
        let opened = true;
        try {
            await clickWindow?.navigator.clipboard.writeText(lookupId);
        } catch {
            copied = false;
        }
        if (this.disposed) return;
        try {
            opened = Boolean(clickWindow?.open(
                MEMBASE_FILES_URL,
                "_blank",
                "noopener,noreferrer",
            ));
        } catch {
            opened = false;
        }
        if (this.disposed) return;

        if (copied && opened) {
            new Notice(this.dependencies.t("plugin.membase.find.copied"), 4000);
            return;
        }
        this.showFindFallback(lookupId, copied, opened);
    }

    private confirmRemove(preview: {
        memoryName: string;
        path: string;
        count: number;
    }): Promise<boolean> {
        if (!this.isActive()) return Promise.resolve(false);
        return new Promise(resolve => {
            let settled = false;
            const settle = (value: boolean) => {
                if (settled) return;
                settled = true;
                resolve(value);
            };
            const modal = new Modal(this.dependencies.app);
            this.activeModals.add(modal);
            modal.onClose = () => {
                this.activeModals.delete(modal);
                settle(false);
            };
            modal.titleEl.setText(this.dependencies.t("plugin.membase.remove.confirmTitle"));
            modal.contentEl.empty();
            modal.contentEl.createEl("p", {
                text: this.dependencies.t("plugin.membase.remove.preview", {
                    memory: preview.memoryName,
                    path: preview.path,
                    count: preview.count,
                }),
            });
            modal.contentEl.createEl("p", {
                text: this.dependencies.t("plugin.membase.remove.impact"),
            });
            new Setting(modal.contentEl)
                .addButton(button => button
                    .setButtonText(this.dependencies.t("plugin.membase.common.cancel"))
                    .onClick(() => modal.close()))
                .addButton(button => button
                    .setButtonText(this.dependencies.t("plugin.membase.remove.confirm"))
                    .setWarning()
                    .onClick(() => {
                        settle(true);
                        modal.close();
                    }));
            modal.open();
        });
    }

    private notifyResult(result: MembaseResult): void {
        if (result.status === "covered") {
            this.showCoveredResult(result);
            return;
        }

        const hasPartialCounts = result.unknown !== undefined
            || result.skipped !== undefined
            || result.failed !== undefined
            || ((result.status === "cancelled" || result.status === "stale")
                && (result.removed ?? 0) > 0);
        const base = hasPartialCounts
            ? this.dependencies.t("plugin.membase.result.partial", {
                removed: result.removed ?? 0,
                unknown: result.unknown ?? 0,
                skipped: result.skipped ?? 0,
                failed: result.failed ?? 0,
            })
            : this.dependencies.t(RESULT_STATUS_MESSAGES[result.status] ?? "plugin.membase.result.unknown", {
                removed: result.removed ?? 0,
            });
        const reasonKey = result.reason === undefined
            ? undefined
            : RESULT_REASON_MESSAGES[result.reason];
        const reason = result.status === "cancelled" && result.reason === "user-cancelled"
            ? ""
            : reasonKey === undefined
                ? result.reason === undefined
                    ? ""
                    : this.dependencies.t("plugin.membase.reason.unknown")
                : this.dependencies.t(reasonKey);
        const gap = result.gap === true
            ? this.dependencies.t("plugin.membase.result.gap")
            : "";
        new Notice([base, reason, gap].filter(Boolean).join(" "), 6000);
    }

    private showCoveredResult(result: MembaseResult): void {
        const modal = new Modal(this.dependencies.app);
        this.activeModals.add(modal);
        modal.onClose = () => this.activeModals.delete(modal);
        modal.titleEl.setText(this.dependencies.t("plugin.membase.remove.coveredTitle"));
        modal.contentEl.empty();
        modal.contentEl.createEl("p", {
            text: this.dependencies.t("plugin.membase.remove.coveredDescription"),
        });
        const list = modal.contentEl.createEl("ul");
        for (const directory of result.directories ?? []) {
            list.createEl("li", { text: directory });
        }
        modal.contentEl.createEl("p", {
            text: this.dependencies.t("plugin.membase.remove.coveredGuidance"),
        });
        new Setting(modal.contentEl).addButton(button => button
            .setButtonText(this.dependencies.t("plugin.membase.common.close"))
            .onClick(() => modal.close()));
        modal.open();
    }

    private showFindFallback(lookupId: string, copied: boolean, opened: boolean): void {
        const modal = new Modal(this.dependencies.app);
        this.activeModals.add(modal);
        modal.onClose = () => this.activeModals.delete(modal);
        modal.titleEl.setText(this.dependencies.t("plugin.membase.find.fallbackTitle"));
        modal.contentEl.empty();
        modal.contentEl.createEl("p", {
            text: [
                copied ? this.dependencies.t("plugin.membase.find.copied") : "",
                copied || !opened ? this.dependencies.t("plugin.membase.find.openFailed") : "",
                copied ? "" : this.dependencies.t("plugin.membase.find.clipboardFailed"),
            ].filter(Boolean).join(" "),
        });
        modal.contentEl.createEl("input", {
            attr: {
                type: "text",
                value: lookupId,
                readonly: "readonly",
                "aria-label": this.dependencies.t("plugin.membase.find.lookupLabel"),
            },
        });
        const link = modal.contentEl.createEl("a", {
            text: this.dependencies.t("plugin.membase.find.openFiles"),
        });
        link.href = MEMBASE_FILES_URL;
        link.setAttr("target", "_blank");
        link.setAttr("rel", "noopener noreferrer");
        if (opened) {
            modal.contentEl.createEl("p", {
                text: this.dependencies.t("plugin.membase.find.opened"),
            });
        }
        new Setting(modal.contentEl).addButton(button => button
            .setButtonText(this.dependencies.t("plugin.membase.common.close"))
            .onClick(() => modal.close()));
        modal.open();
    }
}
