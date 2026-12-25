import { Modal, Notice, Setting } from "obsidian";
import type { App, ButtonComponent, DropdownComponent, TextComponent } from "obsidian";

import type { PluginMessageKey } from "../locales/plugin";
import {
    MembaseClientError,
    type MembaseCapabilities,
    type MembaseRequestGate,
} from "./client";
import type { MembaseProgress } from "./scheduler";
import {
    MEMBASE_INFORMED_VERSION,
    MembaseSettings,
    MembaseSettingsError,
    type MembaseSettingsErrorCode,
} from "./settings";

export interface MembaseSettingsHost {
    readonly app: App;
    readonly settings: MembaseSettings;
    verifyDraftConnection(apiKey: string, gate: MembaseRequestGate): Promise<MembaseCapabilities>;
    isCurrent(): boolean;
    getDirectories(): string[];
    countMarkdownFiles(directory: string): number;
    refreshScheduler(): void;
    syncNow(): void;
    stopScheduler(): void;
    subscribeProgress(listener: (progress: MembaseProgress) => void): () => void;
    t(key: PluginMessageKey, params?: Readonly<Record<string, string | number>>): string;
}

export interface MembaseSettingsDisposer {
    (): void;
    clearSensitiveDraft(): void;
}

interface ConnectionSnapshot {
    revision: number;
    memoryName: string | null;
    directories: string[];
}

const SETTINGS_ERROR_MESSAGES: Record<MembaseSettingsErrorCode, PluginMessageKey> = {
    "invalid-input": "plugin.membase.settings.error.invalidInput",
    changing: "plugin.membase.settings.error.changing",
    "target-mismatch": "plugin.membase.settings.error.targetMismatch",
    "save-failed": "plugin.membase.settings.error.saveFailed",
    "cleanup-failed": "plugin.membase.settings.error.cleanupFailed",
    "not-configured": "plugin.membase.settings.error.notConfigured",
    "invalid-record": "plugin.membase.settings.error.localConnection",
    "missing-secret": "plugin.membase.settings.error.localConnection",
    "secret-unavailable": "plugin.membase.settings.error.localConnection",
    "disconnect-failed": "plugin.membase.settings.error.disconnectFailed",
};

const DISCONNECTABLE_SETTINGS_ERRORS: readonly MembaseSettingsErrorCode[] = [
    "invalid-record",
    "missing-secret",
    "secret-unavailable",
];

const CLIENT_ERROR_MESSAGES: Record<MembaseClientError["code"], PluginMessageKey> = {
    "invalid-input": "plugin.membase.settings.error.invalidInput",
    "gate-rejected": "plugin.membase.settings.error.closed",
    network: "plugin.membase.settings.error.network",
    unauthorized: "plugin.membase.settings.error.permissions",
    "rate-limited": "plugin.membase.settings.error.rateLimited",
    "invalid-capabilities": "plugin.membase.settings.error.capabilities",
    "incomplete-response": "plugin.membase.settings.error.response",
    "invalid-response": "plugin.membase.settings.error.response",
    "document-mismatch": "plugin.membase.settings.error.targetMismatch",
    "confirmation-required": "plugin.membase.settings.error.confirmationRequired",
    "not-found": "plugin.membase.settings.error.response",
    "write-target-required": "plugin.membase.settings.error.writeTargetRequired",
    http: "plugin.membase.settings.error.response",
};

/** Native settings surface. It holds no persisted secret and subscribes only while mounted. */
export function renderMembaseSettings(
    container: HTMLElement,
    host: MembaseSettingsHost,
    onLayoutChange?: () => void,
): MembaseSettingsDisposer {
    const t = host.t.bind(host);
    let alive = true;
    let busy = false;
    let apiKey = "";
    let connection: ConnectionSnapshot | null = null;
    let disconnectable = false;
    let connectionError: string | null = null;
    let selectedDirectory = "/";
    let progress: MembaseProgress | null = null;
    let activeModal: Modal | null = null;
    let unsubscribe: (() => void) | null = null;
    let connectionRefresh = 0;
    let keyInput!: TextComponent;
    let connectButton!: ButtonComponent;
    let disconnectButton!: ButtonComponent;
    let directoryDropdown!: DropdownComponent;
    let addDirectoryButton!: ButtonComponent;
    let syncNowButton!: ButtonComponent;
    let stopButton!: ButtonComponent;

    const requestGate: MembaseRequestGate = {
        beforeRequest: async () => {
            if (!alive || !host.isCurrent()) throw new Error("membase-settings-closed");
        },
    };

    container.createEl("p", { text: t("plugin.membase.settings.description") });
    const connectionStatus = container.createDiv({
        cls: "pa-membase-settings-status",
        attr: { role: "status", "aria-live": "polite", "aria-atomic": "true" },
    });

    new Setting(container)
        .setName(t("plugin.membase.settings.key.name"))
        .setDesc(t("plugin.membase.settings.key.description"))
        .addText(text => {
            keyInput = text;
            text.inputEl.type = "password";
            text.inputEl.autocomplete = "new-password";
            text.inputEl.autocapitalize = "none";
            text.inputEl.spellcheck = false;
            text.inputEl.setAttribute("autocorrect", "off");
            text.setPlaceholder(t("plugin.membase.settings.key.placeholder"))
                .setValue("")
                .onChange(value => {
                    if (!alive || busy) return;
                    apiKey = value;
                    updateControls();
                });
        })
        .addButton(button => {
            connectButton = button;
            button.setButtonText(t("plugin.membase.settings.connect.action"))
                .setCta()
                .onClick(() => {
                    void connect();
                });
        });

    new Setting(container)
        .setName(t("plugin.membase.settings.disconnect.name"))
        .setDesc(t("plugin.membase.settings.disconnect.description"))
        .addButton(button => {
            disconnectButton = button;
            button.setButtonText(t("plugin.membase.settings.disconnect.action"))
                .setWarning()
                .onClick(() => {
                    void disconnect();
                });
        });

    new Setting(container)
        .setName(t("plugin.membase.settings.directories.title"))
        .setDesc(t("plugin.membase.settings.directories.description"))
        .addDropdown(dropdown => {
            directoryDropdown = dropdown;
            for (const directory of host.getDirectories()) {
                dropdown.addOption(directory, directoryLabel(directory));
            }
            dropdown.setValue(selectedDirectory).onChange(value => {
                if (!alive || busy) return;
                selectedDirectory = value;
                updateDirectoryCount();
                updateControls();
            });
        })
        .addButton(button => {
            addDirectoryButton = button;
            button.setButtonText(t("plugin.membase.settings.directories.add"))
                .onClick(() => {
                    void addDirectory();
                });
        });
    const selectedDirectoryStatus = container.createDiv({
        cls: "pa-membase-settings-directory-status",
        attr: { role: "status", "aria-live": "polite", "aria-atomic": "true" },
    });
    const directoriesBody = container.createDiv();

    const progressStatus = container.createDiv({
        cls: "pa-membase-settings-progress",
        attr: { role: "status", "aria-live": "polite", "aria-atomic": "true" },
    });
    new Setting(container)
        .setName(t("plugin.membase.settings.progress.title"))
        .addButton(button => {
            syncNowButton = button;
            button.setButtonText(t("plugin.membase.settings.progress.syncNow"))
                .onClick(() => host.syncNow());
        })
        .addButton(button => {
            stopButton = button;
            button.setButtonText(t("plugin.membase.settings.progress.stop"))
                .setWarning()
                .onClick(() => host.stopScheduler());
        });

    const feedback = container.createDiv({
        cls: "pa-membase-settings-feedback",
        attr: { role: "status", "aria-live": "polite", "aria-atomic": "true" },
    });

    function directoryLabel(directory: string): string {
        return directory === "/"
            ? t("plugin.membase.settings.directories.root")
            : directory;
    }

    function errorMessage(error: unknown): string {
        if (error instanceof MembaseSettingsError) return t(SETTINGS_ERROR_MESSAGES[error.code]);
        if (error instanceof MembaseClientError) return t(CLIENT_ERROR_MESSAGES[error.code]);
        return t("plugin.membase.settings.error.unknown");
    }

    function updateConnectionStatus(): void {
        if (connection) {
            connectionStatus.textContent = connection.memoryName === null
                ? t("plugin.membase.settings.connection.configuredWritesTo", {
                    count: connection.directories.length,
                })
                : t("plugin.membase.settings.connection.configured", {
                    memory: connection.memoryName,
                    count: connection.directories.length,
                });
            return;
        }
        connectionStatus.textContent = connectionError
            ?? t("plugin.membase.settings.connection.checking");
    }

    function updateDirectoryCount(): void {
        selectedDirectoryStatus.textContent = t("plugin.membase.settings.directories.count", {
            path: directoryLabel(selectedDirectory),
            count: host.countMarkdownFiles(selectedDirectory),
        });
    }

    function renderDirectories(): void {
        directoriesBody.empty();
        if (!connection) {
            directoriesBody.createEl("p", {
                text: t("plugin.membase.settings.directories.notConnected"),
            });
            return;
        }
        if (connection.directories.length === 0) {
            directoriesBody.createEl("p", {
                text: t("plugin.membase.settings.directories.none"),
            });
            return;
        }

        for (const directory of connection.directories) {
            new Setting(directoriesBody)
                .setName(directoryLabel(directory))
                .setDesc(t("plugin.membase.settings.directories.count", {
                    path: directoryLabel(directory),
                    count: host.countMarkdownFiles(directory),
                }))
                .addButton(button => button
                    .setButtonText(t("plugin.membase.settings.directories.remove"))
                    .onClick(() => {
                        void removeDirectory(directory);
                    }));
        }
        onLayoutChange?.();
    }

    function updateProgress(): void {
        if (!progress) {
            progressStatus.textContent = t("plugin.membase.settings.progress.idle");
            return;
        }
        if (progress.running) {
            const runningGap = progress.lastResult?.gap === true
                ? t("plugin.membase.result.gap")
                : "";
            progressStatus.textContent = [
                t("plugin.membase.settings.progress.running", {
                    done: progress.done,
                    total: progress.total,
                    failed: progress.failed,
                }),
                runningGap,
            ].filter(Boolean).join(" ");
            return;
        }

        const lastResult = progress.lastResult;
        const gap = lastResult?.gap === true
            ? t("plugin.membase.result.gap")
            : "";
        if (lastResult?.status === "unknown") {
            progressStatus.textContent = [
                t("plugin.membase.settings.progress.incomplete"),
                gap,
            ].filter(Boolean).join(" ");
            return;
        }
        const stopped = lastResult?.status === "cancelled" || lastResult?.reason === "not-configured";
        if (stopped || progress.failed === 0) {
            progressStatus.textContent = [
                t("plugin.membase.settings.progress.idle"),
                gap,
            ].filter(Boolean).join(" ");
            return;
        }
        const failed = t("plugin.membase.settings.progress.failed", { count: progress.failed });
        const reason = lastResult?.status === "failed"
            ? progressReasonMessage(lastResult.reason)
            : undefined;
        progressStatus.textContent = [failed, reason, gap].filter(Boolean).join(" ");
    }

    function progressReasonMessage(reason: string | undefined): string | undefined {
        if (reason === undefined) return undefined;
        const key = SETTINGS_ERROR_MESSAGES[reason as MembaseSettingsErrorCode]
            ?? CLIENT_ERROR_MESSAGES[reason as MembaseClientError["code"]];
        return t(key ?? "plugin.membase.settings.error.unknown");
    }

    function updateControls(): void {
        const disabled = !alive || busy;
        keyInput.inputEl.disabled = disabled;
        connectButton.setDisabled(disabled || apiKey.trim().length === 0);
        disconnectButton.setDisabled(disabled || !disconnectable);
        directoryDropdown.setDisabled(disabled || connection === null);
        addDirectoryButton.setDisabled(
            disabled
            || connection === null
            || connection.directories.includes(selectedDirectory),
        );
        syncNowButton.setDisabled(
            disabled
            || connection === null
            || connection.directories.length === 0
            || progress?.running === true,
        );
        stopButton.setDisabled(disabled || progress?.running !== true);
    }

    function showConfirmation(input: {
        title: string;
        paragraphs: string[];
        confirmText: string;
    }): Promise<boolean> {
        return new Promise(resolve => {
            let settled = false;
            const settle = (value: boolean) => {
                if (settled) return;
                settled = true;
                resolve(value);
            };
            const modal = new Modal(host.app);
            activeModal = modal;
            modal.onClose = () => {
                if (activeModal === modal) activeModal = null;
                settle(false);
            };
            modal.titleEl.setText(input.title);
            modal.contentEl.empty();
            for (const paragraph of input.paragraphs) {
                modal.contentEl.createEl("p", { text: paragraph });
            }
            new Setting(modal.contentEl)
                .addButton(button => button
                    .setButtonText(t("plugin.membase.common.cancel"))
                    .onClick(() => modal.close()))
                .addButton(button => button
                    .setButtonText(input.confirmText)
                    .setWarning()
                    .onClick(() => {
                        settle(true);
                        modal.close();
                    }));
            modal.open();
        });
    }

    async function refreshConnection(): Promise<void> {
        const refresh = ++connectionRefresh;
        connectionError = null;
        disconnectable = false;
        connectionStatus.textContent = t("plugin.membase.settings.connection.checking");
        try {
            const snapshot = await host.settings.getCredentialSnapshot();
            connection = {
                revision: snapshot.revision,
                memoryName: snapshot.settings.memory?.name ?? null,
                directories: [...snapshot.settings.directories],
            };
            disconnectable = true;
        } catch (error) {
            connection = null;
            connectionError = errorMessage(error);
            disconnectable = error instanceof MembaseSettingsError
                && DISCONNECTABLE_SETTINGS_ERRORS.includes(error.code);
        }
        if (!alive || refresh !== connectionRefresh) return;
        updateConnectionStatus();
        renderDirectories();
        updateControls();
    }

    async function connect(): Promise<void> {
        if (!alive || busy) return;
        const key = apiKey.trim();
        if (!key) return;

        busy = true;
        feedback.textContent = t("plugin.membase.settings.connect.checking");
        updateControls();
        try {
            const capabilities = await host.verifyDraftConnection(key, requestGate);
            if (!alive) return;
            const confirmed = await showConfirmation({
                title: t("plugin.membase.settings.risk.title"),
                paragraphs: [
                    capabilities.memory === null
                        ? t("plugin.membase.settings.risk.writesTo")
                        : t("plugin.membase.settings.risk.memory", {
                            memory: capabilities.memory.name,
                        }),
                    t("plugin.membase.settings.risk.scope"),
                    t("plugin.membase.settings.risk.cost"),
                    t("plugin.membase.settings.risk.removal"),
                    t("plugin.membase.settings.risk.otherClients"),
                    t("plugin.membase.settings.risk.authorization"),
                ],
                confirmText: t("plugin.membase.settings.risk.confirm"),
            });
            if (!alive || !confirmed) {
                feedback.textContent = t("plugin.membase.settings.connect.cancelled");
                return;
            }

            await host.settings.save({
                apiKey: key,
                memoryName: capabilities.memory === null
                    ? null
                    : capabilities.memory.name,
                informedVersion: MEMBASE_INFORMED_VERSION,
                directories: [],
            }, requestGate);
            if (!alive) return;
            apiKey = "";
            keyInput.setValue("");
            host.refreshScheduler();
            feedback.textContent = t("plugin.membase.settings.connect.saved");
            new Notice(t("plugin.membase.settings.connect.saved"), 3000);
            await refreshConnection();
        } catch (error) {
            if (!alive) return;
            feedback.textContent = errorMessage(error);
            host.refreshScheduler();
            await refreshConnection();
        } finally {
            busy = false;
            if (alive) updateControls();
        }
    }

    async function disconnect(): Promise<void> {
        if (!alive || busy || !disconnectable) return;
        busy = true;
        updateControls();
        const confirmed = await showConfirmation({
            title: t("plugin.membase.settings.disconnect.confirmTitle"),
            paragraphs: [
                t("plugin.membase.settings.disconnect.confirmDescription"),
            ],
            confirmText: t("plugin.membase.settings.disconnect.action"),
        });
        if (!alive || !confirmed) {
            busy = false;
            if (alive) updateControls();
            return;
        }

        feedback.textContent = t("plugin.membase.settings.disconnect.working");
        try {
            await host.settings.disconnect();
            if (!alive) return;
            apiKey = "";
            keyInput.setValue("");
            host.refreshScheduler();
            feedback.textContent = t("plugin.membase.settings.disconnect.done");
            new Notice(t("plugin.membase.settings.disconnect.done"), 3000);
            await refreshConnection();
        } catch (error) {
            if (!alive) return;
            feedback.textContent = errorMessage(error);
            host.refreshScheduler();
            await refreshConnection();
        } finally {
            busy = false;
            if (alive) updateControls();
        }
    }

    async function addDirectory(): Promise<void> {
        if (!alive || busy || !connection) return;
        if (connection.directories.includes(selectedDirectory)) return;
        if (!host.getDirectories().includes(selectedDirectory)) {
            feedback.textContent = t("plugin.membase.settings.error.invalidInput");
            return;
        }
        busy = true;
        updateControls();
        const count = host.countMarkdownFiles(selectedDirectory);
        const confirmed = await showConfirmation({
            title: t("plugin.membase.settings.directories.confirmTitle"),
            paragraphs: [
                t("plugin.membase.settings.directories.confirmPath", {
                        memory: connection.memoryName === null
                            ? t("plugin.membase.settings.writesTo")
                            : connection.memoryName,
                    path: directoryLabel(selectedDirectory),
                }),
                t("plugin.membase.settings.directories.confirmCount", { count }),
                t("plugin.membase.settings.directories.confirmFuture"),
                t("plugin.membase.settings.directories.confirmCost"),
                t("plugin.membase.settings.directories.confirmRemoveImpact"),
            ],
            confirmText: t("plugin.membase.settings.directories.add"),
        });
        if (!alive || !confirmed) {
            busy = false;
            if (alive) updateControls();
            return;
        }

        try {
            host.settings.setDirectories(
                [...connection.directories, selectedDirectory],
                connection.revision,
            );
            if (!alive) return;
            host.refreshScheduler();
            host.syncNow();
            feedback.textContent = t("plugin.membase.settings.directories.saved");
            await refreshConnection();
        } catch (error) {
            if (alive) feedback.textContent = errorMessage(error);
        } finally {
            busy = false;
            if (alive) updateControls();
        }
    }

    async function removeDirectory(directory: string): Promise<void> {
        if (!alive || busy || !connection) return;
        busy = true;
        updateControls();
        const confirmed = await showConfirmation({
            title: t("plugin.membase.settings.directories.removeConfirmTitle"),
            paragraphs: [
                t("plugin.membase.settings.directories.removeConfirmDescription", {
                    path: directoryLabel(directory),
                }),
            ],
            confirmText: t("plugin.membase.settings.directories.remove"),
        });
        if (!alive || !confirmed) {
            busy = false;
            if (alive) updateControls();
            return;
        }

        try {
            host.settings.setDirectories(
                connection.directories.filter(item => item !== directory),
                connection.revision,
            );
            if (!alive) return;
            host.refreshScheduler();
            feedback.textContent = t("plugin.membase.settings.directories.removed");
            await refreshConnection();
        } catch (error) {
            if (alive) feedback.textContent = errorMessage(error);
        } finally {
            busy = false;
            if (alive) updateControls();
        }
    }

    updateConnectionStatus();
    updateDirectoryCount();
    updateProgress();
    updateControls();
    void refreshConnection();
    unsubscribe = host.subscribeProgress(next => {
        if (!alive) return;
        progress = next;
        updateProgress();
        updateControls();
    });

    const clearSensitiveDraft = () => {
        apiKey = "";
        keyInput.setValue("");
    };
    const dispose = () => {
        if (!alive) return;
        alive = false;
        clearSensitiveDraft();
        unsubscribe?.();
        unsubscribe = null;
        activeModal?.close();
        activeModal = null;
        updateProgress();
        updateControls();
    };
    dispose.clearSensitiveDraft = clearSensitiveDraft;
    onLayoutChange?.();
    return dispose;
}
