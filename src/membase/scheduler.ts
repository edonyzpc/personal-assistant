import { TFile, TFolder, type App, type EventRef, type TAbstractFile } from "obsidian";

import {
    clearPlatformTimeout,
    setPlatformTimeout,
    type PlatformTimeoutHandle,
} from "../platform-dom";
import { MembaseSettingsError, type MembaseCredentialSnapshot, type MembaseSettings } from "./settings";
import { isMembasePathInAuthorizedDirectory, validateMembaseSourceFile } from "./source";
import type { MembaseOperations, MembaseResult } from "./operations";

export type MembaseProgress = {
    running: boolean;
    done: number;
    total: number;
    failed: number;
    lastResult?: MembaseResult;
};

export interface MembaseSchedulerInput {
    readonly app: App;
    readonly settings: Pick<MembaseSettings, "getCredentialSnapshot">;
    readonly operations: Pick<MembaseOperations, "createBatch">;
    readonly document: Document;
    readonly isMobile: boolean;
}

interface SchedulerRun {
    readonly kind: "full" | "changes";
    readonly directories: readonly string[];
    readonly files: readonly TFile[];
    readonly batch: ReturnType<Pick<MembaseOperations, "createBatch">["createBatch"]>;
    index: number;
    processing: boolean;
    done: number;
    failed: number;
    stoppedProgress?: MembaseProgress;
}

const EDIT_IDLE_DELAY_MS = 5 * 60_000;
const EDIT_STABLE_DELAY_MS = 60_000;
const STARTUP_CHECK_DELAY_MS = 5 * 60_000;
const SEGMENT_FILE_COUNT = 10;
const SEGMENT_TIME_MS = 2_000;

function isPathAtOrBelow(path: string, root: string): boolean {
    return root === "/" || path === root || path.startsWith(`${root}/`);
}

function directoriesCoverDirectories(
    directories: readonly string[],
    coveredBy: readonly string[],
): boolean {
    return directories.every(directory => (
        coveredBy.some(covering => isPathAtOrBelow(directory, covering))
    ));
}

/** Schedules directory checks without owning write decisions or transport retries. */
export class MembaseScheduler {
    private readonly app: App;
    private readonly settings: Pick<MembaseSettings, "getCredentialSnapshot">;
    private readonly operations: Pick<MembaseOperations, "createBatch">;
    private readonly document: Document;
    private readonly isMobile: boolean;
    private readonly listeners = new Set<(progress: MembaseProgress) => void>();
    private readonly eventRefs: EventRef[] = [];
    private readonly pendingPaths = new Map<string, number>();
    private progress: MembaseProgress = { running: false, done: 0, total: 0, failed: 0 };
    private configurationQueue: Promise<void> = Promise.resolve();
    private directories: readonly string[] = [];
    private memoryName: string | null = null;
    private run: SchedulerRun | null = null;
    private idleTimer: PlatformTimeoutHandle | null = null;
    private resumeTimer: PlatformTimeoutHandle | null = null;
    private fullScanAt: number | null = null;
    private changesDeadline: number | null = null;
    private started = false;
    private listening = false;
    private disposed = false;

    constructor(input: MembaseSchedulerInput) {
        this.app = input.app;
        this.settings = input.settings;
        this.operations = input.operations;
        this.document = input.document;
        this.isMobile = input.isMobile;
    }

    start(): void {
        if (this.started || this.disposed) return;
        this.started = true;
        if (this.isMobile) {
            this.document.addEventListener("visibilitychange", this.handleVisibilityChange);
        }
        this.enqueueConfigurationTask(async () => {
            const snapshot = await this.readCredentialSnapshot();
            if (this.disposed) return;
            if (snapshot === null) {
                this.stopForUnavailableCredential();
                return;
            }
            this.applyCredentialSnapshot(snapshot);
            if (this.directories.length === 0) return;
            this.registerListeners();
            this.fullScanAt = Date.now() + STARTUP_CHECK_DELAY_MS;
            this.schedulePendingWork();
        });
    }

    refresh(): void {
        if (this.disposed) return;
        this.enqueueConfigurationTask(async () => {
            const snapshot = await this.readCredentialSnapshot();
            if (this.disposed) return;
            if (snapshot === null) {
                this.stopForUnavailableCredential();
                return;
            }
            const previousDirectories = this.directories;
            const previousMemoryName = this.memoryName;
            this.applyCredentialSnapshot(snapshot);

            if (this.directories.length === 0) {
                this.cancelCurrentRun({ status: "cancelled", reason: "authorization-changed" });
                this.clearPendingWork();
                this.releaseListeners();
                return;
            }

            this.registerListeners();
            this.removeUncoveredPendingPaths();
            if (previousMemoryName !== null && previousMemoryName !== this.memoryName) {
                this.cancelCurrentRun({ status: "cancelled", reason: "authorization-changed" });
            }
            if (!directoriesCoverDirectories(this.directories, previousDirectories)) {
                this.fullScanAt = Date.now();
            }
            if (this.run !== null && !directoriesCoverDirectories(this.directories, this.run.directories)) {
                this.fullScanAt = Date.now();
            }
            this.schedulePendingWork();
        });
    }

    syncNow(): void {
        if (this.disposed) return;
        this.enqueueConfigurationTask(async () => {
            const snapshot = await this.readCredentialSnapshot();
            if (this.disposed) return;
            if (snapshot === null) {
                this.stopForUnavailableCredential();
                return;
            }
            this.applyCredentialSnapshot(snapshot);
            if (this.directories.length === 0) {
                this.cancelCurrentRun({ status: "cancelled", reason: "authorization-changed" });
                this.clearPendingWork();
                this.releaseListeners();
                this.reportImmediateFailure({ status: "failed", reason: "not-configured" });
                return;
            }

            this.registerListeners();
            this.removeUncoveredPendingPaths();
            if (this.run !== null) {
                if (this.run.kind === "full"
                    && directoriesCoverDirectories(this.directories, this.run.directories)) return;
                this.fullScanAt = Date.now();
                return;
            }

            this.fullScanAt = Date.now();
            this.schedulePendingWork();
        });
    }

    stop(): void {
        if (this.disposed) return;
        const run = this.run;
        this.cancelCurrentRun({ status: "cancelled", reason: "user-stopped" });
        if (run !== null) run.stoppedProgress = this.progress;
        this.clearPendingWork();
    }

    dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        this.cancelCurrentRun({ status: "cancelled", reason: "disposed" });
        this.clearPendingWork();
        this.releaseListeners();
        if (this.isMobile) {
            this.document.removeEventListener("visibilitychange", this.handleVisibilityChange);
        }
    }

    subscribe(listener: (progress: MembaseProgress) => void): () => void {
        this.listeners.add(listener);
        listener(this.copyProgress());
        return () => {
            this.listeners.delete(listener);
        };
    }

    private enqueueConfigurationTask(task: () => Promise<void>): void {
        this.configurationQueue = this.configurationQueue.then(task).catch(error => {
            this.reportImmediateFailure({
                status: "failed",
                reason: error instanceof MembaseSettingsError ? error.code : "operation-error",
            });
        });
    }

    private async readCredentialSnapshot(): Promise<MembaseCredentialSnapshot | null> {
        try {
            return await this.settings.getCredentialSnapshot();
        } catch {
            return null;
        }
    }

    private applyCredentialSnapshot(snapshot: MembaseCredentialSnapshot): void {
        this.directories = snapshot.settings.directories;
        this.memoryName = snapshot.settings.memory?.name ?? null;
    }

    private stopForUnavailableCredential(): void {
        this.cancelCurrentRun({ status: "cancelled", reason: "credential-unavailable" });
        this.clearPendingWork();
        this.releaseListeners();
    }

    private registerListeners(): void {
        if (this.disposed || !this.started || this.listening || this.directories.length === 0) return;
        this.listening = true;
        this.eventRefs.push(
            this.app.vault.on("create", file => this.handleVaultChange(file)),
            this.app.vault.on("modify", file => this.handleVaultChange(file)),
            this.app.vault.on("rename", (file, oldPath) => this.handleVaultRename(file, oldPath)),
            this.app.vault.on("delete", file => this.handleVaultDelete(file)),
        );
    }

    private releaseListeners(): void {
        if (!this.listening) return;
        for (const eventRef of this.eventRefs) this.app.vault.offref(eventRef);
        this.eventRefs.length = 0;
        this.listening = false;
    }

    private handleVaultChange(file: TAbstractFile): void {
        if (this.disposed || !this.listening || !(file instanceof TFile)) return;
        if (!this.isFileEligible(file)) return;
        const previousDeadline = this.changesDeadline;
        this.addPendingPath(file.path);
        if (this.run === null
            && (this.idleTimer === null || previousDeadline === null)) {
            this.schedulePendingWork();
        }
    }

    private handleVaultRename(file: TAbstractFile, oldPath?: string): void {
        if (this.disposed || !this.listening) return;
        this.removePendingAtOrBelow(oldPath ?? file.path);
        if (file instanceof TFile) {
            this.handleVaultChange(file);
            return;
        }

        this.addPendingFilesAtOrBelow(file);
        if (this.run === null) this.schedulePendingWork();
    }

    private addPendingFilesAtOrBelow(file: TAbstractFile): void {
        if (file instanceof TFile) {
            if (this.isFileEligible(file)) this.addPendingPath(file.path);
            return;
        }
        if (file instanceof TFolder) {
            for (const child of file.children) this.addPendingFilesAtOrBelow(child);
        }
    }

    private handleVaultDelete(file: TAbstractFile): void {
        if (this.disposed || !this.listening) return;
        this.removePendingAtOrBelow(file.path);
    }

    private removePendingAtOrBelow(path: string): void {
        for (const pendingPath of this.pendingPaths.keys()) {
            if (isPathAtOrBelow(pendingPath, path)) this.pendingPaths.delete(pendingPath);
        }
        this.releaseChangesDeadline();
        this.reschedulePendingWork();
    }

    private removeUncoveredPendingPaths(): void {
        for (const pendingPath of this.pendingPaths.keys()) {
            if (!isMembasePathInAuthorizedDirectory(pendingPath, this.directories)) {
                this.pendingPaths.delete(pendingPath);
            }
        }
        this.releaseChangesDeadline();
        this.reschedulePendingWork();
    }

    private addPendingPath(path: string, changedAt = Date.now()): void {
        this.pendingPaths.set(path, changedAt);
        const nextDeadline = changedAt + EDIT_IDLE_DELAY_MS;
        this.changesDeadline = this.changesDeadline === null
            ? nextDeadline
            : Math.min(this.changesDeadline, nextDeadline);
    }

    private isFileEligible(file: TFile): boolean {
        return this.app.vault.getFileByPath(file.path) === file
            && validateMembaseSourceFile(
                file,
                { vault: this.app.vault, metadataCache: this.app.metadataCache },
                { kind: "directory", directories: this.directories },
            ) === null;
    }

    private schedulePendingWork(): void {
        if (this.disposed || this.run !== null || !this.isForeground()) return;
        const now = Date.now();
        let delay = Number.POSITIVE_INFINITY;
        if (this.fullScanAt !== null) {
            delay = Math.max(0, (this.fullScanAt ?? now) - now);
        }
        if (this.changesDeadline !== null) {
            delay = Math.min(delay, Math.max(0, this.changesDeadline - now));
        }
        if (!Number.isFinite(delay)) return;

        this.clearIdleTimer();
        this.idleTimer = setPlatformTimeout(() => {
            this.idleTimer = null;
            this.runPendingWork();
        }, delay);
    }

    private runPendingWork(): void {
        if (this.disposed || this.run !== null || !this.isForeground()) return;
        const now = Date.now();
        if (this.fullScanAt !== null && now >= this.fullScanAt) {
            this.startFullRun();
            return;
        }

        if (this.changesDeadline === null || now < this.changesDeadline) {
            this.schedulePendingWork();
            return;
        }

        const stablePaths: string[] = [];
        for (const [path, changedAt] of this.pendingPaths) {
            if (now - changedAt >= EDIT_STABLE_DELAY_MS) {
                stablePaths.push(path);
                this.pendingPaths.delete(path);
            }
        }
        this.updateChangesDeadline();
        if (stablePaths.length > 0) {
            this.startChangesRun(stablePaths);
            return;
        }
        this.schedulePendingWork();
    }

    private startFullRun(): void {
        this.fullScanAt = null;
        this.pendingPaths.clear();
        this.changesDeadline = null;
        const files = this.getAuthorizedMarkdownFiles();
        if (files.length === 0) {
            this.progress = {
                running: false,
                done: 0,
                total: 0,
                failed: 0,
                lastResult: { status: "unchanged" },
            };
            this.notifyProgress();
            return;
        }
        this.startRun("full", files);
    }

    private startChangesRun(paths: readonly string[]): void {
        const selectedFiles: TFile[] = [];
        for (const path of paths) {
            const file = this.app.vault.getFileByPath(path);
            if (file !== null && this.isFileEligible(file)) selectedFiles.push(file);
            else this.pendingPaths.delete(path);
        }
        if (selectedFiles.length === 0) {
            this.schedulePendingWork();
            return;
        }
        this.startRun("changes", selectedFiles);
    }

    private startRun(
        kind: "full" | "changes",
        files: readonly TFile[],
    ): void {
        const run: SchedulerRun = {
            kind,
            directories: [...this.directories],
            files,
            batch: this.operations.createBatch(() => this.isCurrentRun(run)),
            index: 0,
            processing: false,
            done: 0,
            failed: 0,
        };
        this.run = run;
        this.progress = { running: true, done: 0, total: files.length, failed: 0 };
        this.notifyProgress();
        void this.processRun(run);
    }

    private async processRun(run: SchedulerRun): Promise<void> {
        if (run.processing) return;
        if (this.run !== run) return;
        run.processing = true;
        const segmentStart = Date.now();
        let processedCount = 0;

        try {
            while (run.index < run.files.length
                && processedCount < SEGMENT_FILE_COUNT
                && Date.now() - segmentStart < SEGMENT_TIME_MS) {
                if (!this.isForeground()) return;
                if (this.run !== run || this.disposed) return;
                const file = run.files[run.index];
                run.index += 1;
                processedCount += 1;
                if (!this.isFileEligible(file)) {
                    run.done += 1;
                    continue;
                }

                const directoriesBeforeSync = this.directories;
                const result = await run.batch.sync(file);
                if (this.run !== run) {
                    this.recordStoppedGapResult(run, result);
                    return;
                }
                if (result.status === "stale" && result.reason === "authorization-changed") {
                    await this.configurationQueue;
                    if (this.run !== run || this.disposed) return;
                    if (directoriesBeforeSync.some(directory => !this.directories.includes(directory))
                        && this.isFileEligible(file)) {
                        run.index -= 1;
                        continue;
                    }
                }
                if (result.status === "cancelled"
                    && (result.reason === "inactive" || result.reason === "batch-stopped")) {
                    run.index -= 1;
                    if (this.isForeground()) {
                        this.clearResumeTimer();
                        this.resumeTimer = setPlatformTimeout(() => {
                            this.resumeTimer = null;
                            void this.processRun(run);
                        }, 0);
                    }
                    return;
                }
                run.done += 1;
                if (result.status === "failed" || result.status === "unknown") run.failed += 1;
                this.progress = {
                    running: true,
                    done: run.done,
                    total: run.files.length,
                    failed: run.failed,
                    lastResult: this.withCurrentRunGap(result),
                };
                this.notifyProgress();
                if (result.stopBatch === true) {
                    this.finishRun(
                        run,
                        false,
                        result.status === "failed" || result.status === "unknown",
                    );
                    return;
                }
            }

            if (run.index >= run.files.length) {
                this.finishRun(run, true);
                return;
            }
            if (!this.isForeground()) return;
            if (this.run !== run || this.disposed) return;
            this.clearResumeTimer();
            this.resumeTimer = setPlatformTimeout(() => {
                this.resumeTimer = null;
                void this.processRun(run);
            }, 0);
        } finally {
            run.processing = false;
        }
    }

    private finishRun(
        run: SchedulerRun,
        allowPendingWork: boolean,
        retryLastFile = false,
    ): void {
        if (this.run !== run) return;
        this.run = null;
        this.progress = {
            running: false,
            done: run.done,
            total: run.files.length,
            failed: run.failed,
            lastResult: this.progress.lastResult,
        };
        this.notifyProgress();
        if (!allowPendingWork) {
            const firstUnprocessedIndex = retryLastFile
                ? Math.max(0, run.done - 1)
                : run.done;
            for (const file of run.files.slice(firstUnprocessedIndex)) {
                this.addPendingPath(file.path);
            }
            return;
        }
        this.schedulePendingWork();
    }

    private cancelCurrentRun(lastResult: MembaseResult): void {
        const run = this.run;
        if (run === null) {
            if (!this.progress.running) return;
            this.progress = {
                ...this.progress,
                running: false,
                lastResult: this.withCurrentRunGap(lastResult),
            };
            this.notifyProgress();
            return;
        }
        this.run = null;
        this.clearResumeTimer();
        this.progress = {
            running: false,
            done: run.done,
            total: run.files.length,
            failed: run.failed,
            lastResult: this.withCurrentRunGap(lastResult),
        };
        this.notifyProgress();
    }

    private updateChangesDeadline(): void {
        let deadline: number | null = null;
        for (const changedAt of this.pendingPaths.values()) {
            const nextDeadline = changedAt + EDIT_IDLE_DELAY_MS;
            deadline = deadline === null ? nextDeadline : Math.min(deadline, nextDeadline);
        }
        this.changesDeadline = deadline;
    }

    private releaseChangesDeadline(): void {
        if (this.pendingPaths.size > 0) return;
        this.changesDeadline = null;
    }

    private reschedulePendingWork(): void {
        if (this.fullScanAt === null && this.changesDeadline === null) {
            this.clearIdleTimer();
            return;
        }
        this.schedulePendingWork();
    }

    private recordStoppedGapResult(run: SchedulerRun, result: MembaseResult): void {
        const lastResult = this.progress.lastResult;
        if (result.gap !== true
            || this.disposed
            || run.stoppedProgress !== this.progress
            || lastResult === undefined) return;
        this.progress = {
            ...this.progress,
            running: false,
            lastResult: { ...lastResult, gap: true },
        };
        this.notifyProgress();
    }

    private withCurrentRunGap(result: MembaseResult): MembaseResult {
        return (this.progress.lastResult?.gap === true || result.gap === true)
            ? { ...result, gap: true }
            : result;
    }

    private clearPendingWork(): void {
        this.clearIdleTimer();
        this.pendingPaths.clear();
        this.fullScanAt = null;
        this.changesDeadline = null;
    }

    private clearIdleTimer(): void {
        if (this.idleTimer === null) return;
        clearPlatformTimeout(this.idleTimer);
        this.idleTimer = null;
    }

    private clearResumeTimer(): void {
        if (this.resumeTimer === null) return;
        clearPlatformTimeout(this.resumeTimer);
        this.resumeTimer = null;
    }

    private getAuthorizedMarkdownFiles(): TFile[] {
        const filesByPath = new Map<string, TFile>();
        for (const file of this.app.vault.getMarkdownFiles()) {
            if (this.isFileEligible(file)) {
                filesByPath.set(file.path, file);
            }
        }
        return [...filesByPath.values()];
    }

    private isCurrentRun(run: SchedulerRun): boolean {
        return this.run === run && !this.disposed && this.isForeground();
    }

    private isForeground(): boolean {
        return !this.isMobile || this.document.visibilityState === "visible";
    }

    private readonly handleVisibilityChange = (): void => {
        if (this.disposed) return;
        if (!this.isForeground()) {
            this.clearIdleTimer();
            this.clearResumeTimer();
            return;
        }
        const run = this.run;
        if (run !== null) {
            if (run.processing) return;
            this.clearResumeTimer();
            this.resumeTimer = setPlatformTimeout(() => {
                this.resumeTimer = null;
                void this.processRun(run);
            }, 0);
            return;
        }
        this.schedulePendingWork();
    };

    private reportImmediateFailure(result: MembaseResult): void {
        this.progress = {
            running: false,
            done: 0,
            total: 0,
            failed: 1,
            lastResult: result,
        };
        this.notifyProgress();
    }

    private notifyProgress(): void {
        const progress = this.copyProgress();
        for (const listener of this.listeners) listener(progress);
    }

    private copyProgress(): MembaseProgress {
        return {
            ...this.progress,
            lastResult: this.progress.lastResult === undefined
                ? undefined
                : { ...this.progress.lastResult },
        };
    }
}
