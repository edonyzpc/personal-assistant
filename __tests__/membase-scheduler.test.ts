import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { TFile, TFolder, type App, type EventRef, type TAbstractFile } from "obsidian";

import {
    MembaseScheduler,
    type MembaseProgress,
} from "../src/membase/scheduler";
import type {
    MembaseCredentialSnapshot,
    MembaseSettings,
} from "../src/membase/settings";
import type {
    MembaseOperationBatch,
    MembaseOperations,
    MembaseResult,
} from "../src/membase/operations";

type VaultEventHandler = (file: TAbstractFile, oldPath?: string) => void;

interface FakeRecordedEventRef extends EventRef {
    readonly event: string;
    readonly callback: VaultEventHandler;
}

function markdownFile(path: string): TFile {
    const name = path.split("/").pop() ?? path;
    const file = new TFile();
    file.path = path;
    file.name = name;
    file.extension = "md";
    file.basename = name.endsWith(".md") ? name.slice(0, -3) : name;
    return file;
}

function createHarness(input: {
    directories?: readonly string[];
    isMobile?: boolean;
} = {}) {
    const files = new Map<string, TFile>();
    const handlers = new Map<string, VaultEventHandler[]>();
    const visibilityListeners = new Set<(event: Event) => void>();
    let currentSnapshot: MembaseCredentialSnapshot = {
        revision: 1,
        apiKey: "test-key",
        settings: {
            version: 1,
            secretReference: "pa-membase-00000000000000000000000000000000",
            memory: { name: "Memory", kind: "text" },
            informedVersion: "2026-12-23",
            directories: [...(input.directories ?? ["project"])],
        },
    };
    const synced: TFile[] = [];
    let syncFile: (file: TFile) => Promise<MembaseResult> = async file => {
        synced.push(file);
        return { status: "unchanged" };
    };

    const vault = {
        configDir: ".obsidian",
        getName: () => "test-vault",
        read: jest.fn(async () => ""),
        getFileByPath: jest.fn((path: string) => files.get(path) ?? null),
        on: jest.fn((event: "create" | "modify" | "rename" | "delete", callback: VaultEventHandler) => {
            const listeners = handlers.get(event) ?? [];
            listeners.push(callback);
            handlers.set(event, listeners);
            return { event, callback };
        }),
        offref: jest.fn((eventRef: FakeRecordedEventRef) => {
            const listeners = handlers.get(eventRef.event) ?? [];
            const index = listeners.indexOf(eventRef.callback);
            if (index >= 0) listeners.splice(index, 1);
        }),
        getMarkdownFiles: jest.fn(() => [...files.values()]),
    };
    const document = {
        visibilityState: "visible",
        addEventListener: (_event: "visibilitychange", listener: (event: Event) => void) => {
            visibilityListeners.add(listener);
        },
        removeEventListener: (_event: "visibilitychange", listener: (event: Event) => void) => {
            visibilityListeners.delete(listener);
        },
    };
    const settings = {
        getCredentialSnapshot: jest.fn(async () => currentSnapshot),
    };
    const createBatch = jest.fn(
        (): MembaseOperationBatch => ({
            sync: (file: TFile) => syncFile(file),
        }),
    );
    const progressEvents: MembaseProgress[] = [];

    const scheduler = new MembaseScheduler({
        app: { vault } as unknown as App,
        settings: settings as Pick<MembaseSettings, "getCredentialSnapshot">,
        operations: { createBatch } as Pick<MembaseOperations, "createBatch">,
        document: document as unknown as Document,
        isMobile: input.isMobile === true,
    });
    scheduler.subscribe(progress => progressEvents.push(progress));

    return {
        scheduler,
        settings,
        vault,
        files,
        handlers,
        progressEvents,
        createBatch,
        recordSyncs(): TFile[] {
            return synced;
        },
        setSyncFile(next: (file: TFile) => Promise<MembaseResult>): void {
            syncFile = next;
        },
        addFile(path: string): TFile {
            const file = markdownFile(path);
            files.set(path, file);
            return file;
        },
        removeFile(path: string): void {
            files.delete(path);
        },
        emit(event: "create" | "modify" | "delete", file: TAbstractFile): void {
            for (const listener of handlers.get(event) ?? []) listener(file);
        },
        emitRename(file: TAbstractFile, oldPath: string): void {
            for (const listener of handlers.get("rename") ?? []) listener(file, oldPath);
        },
        setVisibility(visible: boolean): void {
            document.visibilityState = visible ? "visible" : "hidden";
            for (const listener of visibilityListeners) listener({} as Event);
        },
        updateDirectories(directories: readonly string[]): void {
            currentSnapshot = {
                ...currentSnapshot,
                revision: currentSnapshot.revision + 1,
                settings: { ...currentSnapshot.settings, directories: [...directories] },
            };
        },
    };
}

async function flushMicrotasks(count = 30): Promise<void> {
    for (let index = 0; index < count; index += 1) {
        await Promise.resolve();
    }
}

async function startAndSettle(): Promise<void> {
    await flushMicrotasks();
}

describe("MembaseScheduler", () => {
    beforeEach(() => {
        jest.useFakeTimers();
        jest.setSystemTime(new Date("2026-12-23T08:00:00.000Z"));
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    it("delays the cold-start full check and deduplicates overlapping directories", async () => {
        const harness = createHarness({ directories: ["/", "project"] });
        harness.addFile("project/a.md");
        harness.addFile("project/sub/b.md");
        harness.addFile("other/c.md");
        harness.addFile(".obsidian/system.md");
        const synced = harness.recordSyncs();

        harness.scheduler.start();
        await startAndSettle();
        expect(harness.createBatch).not.toHaveBeenCalled();
        expect(jest.getTimerCount()).toBe(1);

        await jest.advanceTimersByTimeAsync(5 * 60_000);
        expect(synced.map(file => file.path)).toEqual([
            "project/a.md",
            "project/sub/b.md",
            "other/c.md",
        ]);
        expect(harness.createBatch).toHaveBeenCalledTimes(1);
        expect(harness.progressEvents.at(-1)).toMatchObject({
            running: false,
            done: 3,
            total: 3,
            failed: 0,
        });
        expect(jest.getTimerCount()).toBe(0);
    });

    it("coalesces staggered idle edits and defers active notes", async () => {
        const harness = createHarness();
        const first = harness.addFile("project/first.md");
        const second = harness.addFile("project/second.md");
        const active = harness.addFile("project/active.md");
        const synced = harness.recordSyncs();

        harness.scheduler.start();
        await startAndSettle();
        harness.scheduler.stop();
        harness.vault.getMarkdownFiles.mockClear();

        harness.emit("modify", first);
        await jest.advanceTimersByTimeAsync(100);
        harness.emit("modify", second);
        await jest.advanceTimersByTimeAsync(2 * 60_000 + 59_900);
        harness.emit("modify", first);
        await jest.advanceTimersByTimeAsync(60_000 + 100);
        expect(jest.getTimerCount()).toBe(1);

        harness.emit("modify", active);
        await jest.advanceTimersByTimeAsync(59_900);
        expect(synced.map(file => file.path)).toEqual(["project/first.md", "project/second.md"]);
        expect(harness.vault.getFileByPath).toHaveBeenCalledWith("project/first.md");
        expect(harness.vault.getMarkdownFiles).not.toHaveBeenCalled();
        expect(harness.createBatch).toHaveBeenCalledTimes(1);
        expect(harness.progressEvents.at(-1)).toMatchObject({
            running: false,
            done: 2,
            total: 2,
        });
        expect(jest.getTimerCount()).toBe(1);

        await jest.advanceTimersByTimeAsync(4 * 60_000 + 100);
        expect(synced.map(file => file.path)).toEqual([
            "project/first.md",
            "project/second.md",
            "project/active.md",
        ]);
        expect(harness.createBatch).toHaveBeenCalledTimes(2);
        expect(harness.progressEvents.at(-1)).toMatchObject({
            running: false,
            done: 1,
            total: 1,
        });
        expect(jest.getTimerCount()).toBe(0);
    });

    it("moves only a renamed subtree and keeps same-prefix siblings separate", async () => {
        const harness = createHarness();
        const sibling = harness.addFile("project/old-note/a.md");
        const synced = harness.recordSyncs();
        harness.scheduler.start();
        await startAndSettle();
        harness.scheduler.stop();
        harness.emit("modify", sibling);

        harness.emit("modify", markdownFile("project/old/a.md"));
        harness.removeFile("project/old/a.md");
        const moved = harness.addFile("project/new/a.md");
        const folder = new TFolder();
        folder.path = "project/new";
        folder.name = "new";
        folder.children = [moved];
        harness.emitRename(folder, "project/old");
        await jest.advanceTimersByTimeAsync(5 * 60_000);

        expect(harness.createBatch).toHaveBeenCalledTimes(1);
        expect(synced.map(file => file.path)).toEqual([
            "project/old-note/a.md",
            "project/new/a.md",
        ]);
        expect(sibling.path).toBe("project/old-note/a.md");
        expect(moved.path).toBe("project/new/a.md");
    });

    it("keeps authorization for a missing directory and syncs a recreated note", async () => {
        const harness = createHarness();
        harness.scheduler.start();
        await startAndSettle();
        harness.scheduler.stop();
        const synced = harness.recordSyncs();

        const recreated = harness.addFile("project/recreated.md");
        harness.emit("create", recreated);
        await jest.advanceTimersByTimeAsync(5 * 60_000);

        expect(synced.map(file => file.path)).toEqual(["project/recreated.md"]);
        expect(harness.createBatch).toHaveBeenCalledTimes(1);
    });

    it("releases listeners when the last directory is removed and restores them after refresh", async () => {
        const harness = createHarness();
        harness.addFile("project/a.md");
        harness.scheduler.start();
        await startAndSettle();
        harness.scheduler.stop();
        expect(harness.handlers.get("modify")).toHaveLength(1);

        harness.updateDirectories([]);
        harness.scheduler.refresh();
        await startAndSettle();
        expect(harness.handlers.get("modify") ?? []).toHaveLength(0);
        expect(jest.getTimerCount()).toBe(0);

        harness.updateDirectories(["project"]);
        harness.scheduler.refresh();
        await startAndSettle();
        expect(harness.handlers.get("modify")).toHaveLength(1);

        const synced = harness.recordSyncs();
        harness.scheduler.syncNow();
        await jest.advanceTimersByTimeAsync(0);
        expect(synced.map(file => file.path)).toEqual(["project/a.md"]);
        expect(harness.createBatch).toHaveBeenCalledTimes(1);
    });

    it("ignores a configuration result that resolves after disposal", async () => {
        const harness = createHarness();
        harness.addFile("project/a.md");
        const snapshot = await harness.settings.getCredentialSnapshot();
        let resolveSnapshot!: (snapshot: MembaseCredentialSnapshot) => void;
        harness.settings.getCredentialSnapshot.mockImplementationOnce(
            () => new Promise<MembaseCredentialSnapshot>(resolve => {
                resolveSnapshot = resolve;
            }),
        );

        harness.scheduler.start();
        await flushMicrotasks(1);
        harness.scheduler.dispose();
        resolveSnapshot(snapshot);
        await startAndSettle();

        expect(harness.handlers.get("modify") ?? []).toHaveLength(0);
        expect(jest.getTimerCount()).toBe(0);
    });

    it("stops scheduled work and releases listeners when credential reads fail", async () => {
        const harness = createHarness();
        harness.addFile("project/a.md");
        harness.scheduler.start();
        await startAndSettle();
        expect(harness.handlers.get("modify")).toHaveLength(1);

        harness.settings.getCredentialSnapshot.mockRejectedValueOnce(new Error("disconnected"));
        harness.scheduler.refresh();
        await startAndSettle();

        expect(harness.handlers.get("modify")).toHaveLength(0);
        expect(jest.getTimerCount()).toBe(0);
        expect(harness.progressEvents.at(-1)).toMatchObject({ running: false });
    });

    it("merges a second Sync now into a running full check", async () => {
        const harness = createHarness();
        harness.addFile("project/first.md");
        harness.addFile("project/second.md");
        const synced = harness.recordSyncs();
        let releaseFirst!: (result: MembaseResult) => void;
        harness.setSyncFile(file => {
            synced.push(file);
            if (file.path !== "project/first.md") return Promise.resolve({ status: "unchanged" });
            return new Promise(resolve => {
                releaseFirst = resolve;
            });
        });

        harness.scheduler.syncNow();
        await jest.advanceTimersByTimeAsync(0);
        await flushMicrotasks();
        expect(harness.progressEvents.at(-1)).toMatchObject({ running: true, done: 0, total: 2 });
        harness.scheduler.syncNow();
        await jest.advanceTimersByTimeAsync(0);
        await flushMicrotasks();
        expect(harness.createBatch).toHaveBeenCalledTimes(1);

        releaseFirst({ status: "unchanged" });
        await jest.advanceTimersByTimeAsync(0);
        expect(synced.map(file => file.path)).toEqual(["project/first.md", "project/second.md"]);
        expect(harness.createBatch).toHaveBeenCalledTimes(1);
    });

    it("requires a full check when root authorization is added", async () => {
        const harness = createHarness({ directories: ["project"] });
        harness.addFile("project/a.md");
        harness.addFile("other/b.md");
        const synced = harness.recordSyncs();
        harness.scheduler.start();
        await startAndSettle();
        harness.scheduler.stop();

        harness.updateDirectories(["/"]);
        harness.scheduler.refresh();
        await startAndSettle();
        await jest.advanceTimersByTimeAsync(0);

        expect(synced.map(file => file.path)).toEqual(["project/a.md", "other/b.md"]);
        expect(harness.createBatch).toHaveBeenCalledTimes(1);
    });

    it.each([
        ["project", "other"],
        ["project", "project/sub"],
    ] as const)("rechecks an interrupted path after one authorized directory is removed (%s to %s)", async (
        retainedDirectory,
        removedDirectory,
    ) => {
        const scopeHarness = createHarness({
            directories: ["project", removedDirectory],
        });
        const covered = scopeHarness.addFile("project/a.md");
        scopeHarness.addFile(`${removedDirectory}/b.md`);
        const scopeSynced = scopeHarness.recordSyncs();
        let releaseCovered!: (result: MembaseResult) => void;
        scopeHarness.scheduler.start();
        await startAndSettle();
        scopeHarness.scheduler.stop();
        scopeHarness.setSyncFile(file => {
            scopeSynced.push(file);
            if (file.path !== covered.path || scopeSynced.length > 1) {
                return Promise.resolve({ status: "unchanged" });
            }
            return new Promise(resolve => {
                releaseCovered = resolve;
            });
        });

        scopeHarness.scheduler.syncNow();
        await jest.advanceTimersByTimeAsync(0);
        await flushMicrotasks();
        scopeHarness.vault.getMarkdownFiles.mockClear();
        scopeHarness.updateDirectories([retainedDirectory]);
        scopeHarness.scheduler.refresh();
        await flushMicrotasks();
        releaseCovered({ status: "stale", reason: "authorization-changed" });
        await flushMicrotasks();

        expect(scopeSynced.map(file => file.path)).toEqual([
            "project/a.md",
            "project/a.md",
            ...(removedDirectory === "project/sub" ? [`${removedDirectory}/b.md`] : []),
        ]);
        expect(scopeHarness.createBatch).toHaveBeenCalledTimes(1);
        expect(scopeHarness.vault.getMarkdownFiles).not.toHaveBeenCalled();
        expect(scopeHarness.progressEvents.at(-1)).toMatchObject({
            running: false,
            done: 2,
            total: 2,
            failed: 0,
        });
        expect(jest.getTimerCount()).toBe(0);
    });

    it("lets a UI segment run continue after ten files", async () => {
        const harness = createHarness({ directories: ["/"] });
        for (let index = 0; index < 11; index += 1) {
            harness.addFile(`notes/${index}.md`);
        }
        const synced = harness.recordSyncs();

        harness.scheduler.syncNow();
        await jest.advanceTimersByTimeAsync(0);
        await flushMicrotasks();
        expect(synced).toHaveLength(10);
        expect(harness.progressEvents.at(-1)).toMatchObject({
            running: true,
            done: 10,
            total: 11,
        });
        expect(jest.getTimerCount()).toBe(1);

        await jest.advanceTimersByTimeAsync(1);
        expect(synced).toHaveLength(11);
        expect(harness.createBatch).toHaveBeenCalledTimes(1);
        expect(harness.progressEvents.at(-1)).toMatchObject({
            running: false,
            done: 11,
            total: 11,
        });
        expect(jest.getTimerCount()).toBe(0);
    });

    it("stops the current round but keeps listening for later edits", async () => {
        const harness = createHarness();
        const first = harness.addFile("project/first.md");
        const second = harness.addFile("project/second.md");
        const synced = harness.recordSyncs();
        let releaseFirst!: (result: MembaseResult) => void;
        harness.scheduler.start();
        await startAndSettle();
        harness.scheduler.stop();
        harness.setSyncFile(file => {
            synced.push(file);
            if (file.path !== "project/first.md") return Promise.resolve({ status: "unchanged" });
            return new Promise(resolve => {
                releaseFirst = resolve;
            });
        });

        harness.scheduler.syncNow();
        await jest.advanceTimersByTimeAsync(0);
        await flushMicrotasks();
        harness.scheduler.stop();
        releaseFirst({ status: "unchanged" });
        await jest.advanceTimersByTimeAsync(0);
        expect(synced).toHaveLength(1);
        expect(jest.getTimerCount()).toBe(0);
        expect(harness.handlers.get("modify")).toHaveLength(1);

        harness.emit("modify", second);
        await jest.advanceTimersByTimeAsync(5 * 60_000);
        expect(synced.map(file => file.path)).toEqual(["project/first.md", "project/second.md"]);
        expect(harness.createBatch).toHaveBeenCalledTimes(2);
        expect(first.path).toBe("project/first.md");
    });

    it("stops a rate-limited round without retrying it automatically", async () => {
        const harness = createHarness();
        const first = harness.addFile("project/first.md");
        const second = harness.addFile("project/second.md");
        const third = harness.addFile("project/third.md");
        const editedDuringRound = harness.addFile("project/fourth.md");
        const nextTrigger = harness.addFile("project/fifth.md");
        const synced = harness.recordSyncs();
        let releaseFirst!: (result: MembaseResult) => void;
        harness.scheduler.start();
        await startAndSettle();
        harness.scheduler.stop();
        harness.setSyncFile(file => {
            synced.push(file);
            if (file === first) {
                return new Promise(resolve => {
                    releaseFirst = resolve;
                });
            }
            return Promise.resolve(file === second
                ? { status: "failed", reason: "rate-limited", stopBatch: true }
                : { status: "unchanged" });
        });

        harness.scheduler.syncNow();
        await jest.advanceTimersByTimeAsync(0);
        await flushMicrotasks();
        harness.emit("modify", editedDuringRound);
        releaseFirst({ status: "unchanged" });
        await flushMicrotasks();
        expect(synced.map(file => file.path)).toEqual(["project/first.md", "project/second.md"]);
        expect(third.path).toBe("project/third.md");
        expect(harness.progressEvents.at(-1)).toMatchObject({
            running: false,
            done: 2,
            total: 5,
            failed: 1,
            lastResult: { status: "failed", reason: "rate-limited", stopBatch: true },
        });
        expect(jest.getTimerCount()).toBe(0);

        harness.setSyncFile(async file => {
            synced.push(file);
            return { status: "unchanged" };
        });
        harness.emit("modify", nextTrigger);
        await jest.advanceTimersByTimeAsync(5 * 60_000);
        expect(synced.slice(2).map(file => file.path)).toEqual(
            expect.arrayContaining([
                "project/second.md",
                "project/third.md",
                "project/fourth.md",
                "project/fifth.md",
            ]),
        );
        expect(synced).toHaveLength(6);
        expect(harness.createBatch).toHaveBeenCalledTimes(2);
    });

    it("does not start another request while a background request is still in flight", async () => {
        const harness = createHarness({ isMobile: true });
        const first = harness.addFile("project/first.md");
        harness.addFile("project/second.md");
        const synced = harness.recordSyncs();
        let releaseFirst!: (result: MembaseResult) => void;
        harness.scheduler.start();
        await startAndSettle();
        harness.scheduler.stop();
        harness.setSyncFile(file => {
            synced.push(file);
            if (file !== first) return Promise.resolve({ status: "unchanged" });
            return new Promise(resolve => {
                releaseFirst = resolve;
            });
        });

        harness.scheduler.syncNow();
        await jest.advanceTimersByTimeAsync(0);
        await flushMicrotasks();
        harness.setVisibility(false);
        harness.setVisibility(true);
        await jest.advanceTimersByTimeAsync(0);
        expect(synced.map(file => file.path)).toEqual(["project/first.md"]);
        expect(jest.getTimerCount()).toBe(0);

        releaseFirst({ status: "stale", removed: 1, gap: true, reason: "file-changed" });
        await flushMicrotasks();
        expect(synced.map(file => file.path)).toEqual(["project/first.md", "project/second.md"]);
        expect(harness.createBatch).toHaveBeenCalledTimes(1);
        expect(harness.progressEvents.at(-1)).toMatchObject({
            lastResult: { status: "unchanged", gap: true },
        });
    });

    it("pauses mobile work in the background and resumes the same round in the foreground", async () => {
        const harness = createHarness({ isMobile: true });
        harness.addFile("project/first.md");
        harness.addFile("project/second.md");
        harness.addFile("project/third.md");
        const synced = harness.recordSyncs();
        let releaseFirst!: (result: MembaseResult) => void;
        harness.scheduler.start();
        await startAndSettle();
        harness.scheduler.stop();
        harness.setSyncFile(file => {
            synced.push(file);
            if (file.path !== "project/first.md") return Promise.resolve({ status: "unchanged" });
            return new Promise(resolve => {
                releaseFirst = resolve;
            });
        });

        harness.scheduler.syncNow();
        await jest.advanceTimersByTimeAsync(0);
        await flushMicrotasks();
        harness.setVisibility(false);
        releaseFirst({ status: "unchanged" });
        await flushMicrotasks();
        expect(synced).toHaveLength(1);
        expect(jest.getTimerCount()).toBe(0);

        harness.setVisibility(true);
        expect(jest.getTimerCount()).toBe(1);
        await jest.advanceTimersByTimeAsync(0);
        expect(synced).toHaveLength(3);
        expect(harness.createBatch).toHaveBeenCalledTimes(1);
    });

    it("resumes the only note after a background gate cancels its result", async () => {
        const harness = createHarness({ isMobile: true });
        harness.addFile("project/only.md");
        const synced = harness.recordSyncs();
        let releaseFirst!: (result: MembaseResult) => void;
        harness.scheduler.start();
        await startAndSettle();
        harness.scheduler.stop();
        harness.setSyncFile(file => {
            synced.push(file);
            if (synced.length === 1) {
                return new Promise(resolve => {
                    releaseFirst = resolve;
                });
            }
            return Promise.resolve({ status: "unchanged" });
        });

        harness.scheduler.syncNow();
        await jest.advanceTimersByTimeAsync(0);
        await flushMicrotasks();
        harness.setVisibility(false);
        harness.setVisibility(true);
        releaseFirst({ status: "cancelled", reason: "batch-stopped" });
        await flushMicrotasks();
        expect(jest.getTimerCount()).toBe(1);

        await jest.advanceTimersByTimeAsync(0);
        expect(synced.map(file => file.path)).toEqual([
            "project/only.md",
            "project/only.md",
        ]);
        expect(harness.createBatch).toHaveBeenCalledTimes(1);
        expect(harness.progressEvents.at(-1)).toMatchObject({
            running: false,
            done: 1,
            total: 1,
            failed: 0,
        });
    });

    it("does not apply a stopped round's late gap to a newer stopped round", async () => {
        const harness = createHarness({ isMobile: true });
        harness.addFile("project/first.md");
        harness.addFile("project/second.md");
        const synced = harness.recordSyncs();
        const releases: Array<(result: MembaseResult) => void> = [];
        harness.scheduler.start();
        await startAndSettle();
        harness.scheduler.stop();
        harness.setSyncFile(file => {
            synced.push(file);
            return new Promise(resolve => {
                releases.push(resolve);
            });
        });

        harness.scheduler.syncNow();
        await jest.advanceTimersByTimeAsync(0);
        await flushMicrotasks();
        harness.setVisibility(false);
        harness.scheduler.stop();
        harness.setVisibility(true);
        harness.scheduler.syncNow();
        await jest.advanceTimersByTimeAsync(0);
        await flushMicrotasks();
        harness.setVisibility(false);
        harness.scheduler.stop();
        harness.setVisibility(true);
        releases[0]({ status: "unknown", removed: 1, unknown: 1, skipped: 0, gap: true, reason: "network" });
        releases[1]({ status: "unchanged" });
        await jest.advanceTimersByTimeAsync(0);
        await flushMicrotasks();
        expect(synced.map(file => file.path)).toEqual(["project/first.md", "project/first.md"]);
        expect(harness.createBatch).toHaveBeenCalledTimes(2);
        expect(jest.getTimerCount()).toBe(0);
        expect(harness.progressEvents.at(-1)?.lastResult).toEqual({
            status: "cancelled",
            reason: "user-stopped",
        });
    });

    it("cleans listeners and ignores a late result after disposal", async () => {
        const harness = createHarness();
        harness.addFile("project/first.md");
        harness.addFile("project/second.md");
        const synced = harness.recordSyncs();
        let releaseFirst!: (result: MembaseResult) => void;
        harness.setSyncFile(file => {
            synced.push(file);
            return new Promise(resolve => {
                releaseFirst = resolve;
            });
        });

        harness.scheduler.start();
        await startAndSettle();
        harness.scheduler.syncNow();
        await jest.advanceTimersByTimeAsync(0);
        await flushMicrotasks();
        harness.scheduler.dispose();
        releaseFirst({ status: "unknown", removed: 1, unknown: 1, skipped: 0, gap: true, reason: "network" });
        await jest.advanceTimersByTimeAsync(0);

        expect(synced.map(file => file.path)).toEqual(["project/first.md"]);
        expect(harness.handlers.get("modify")).toHaveLength(0);
        expect(jest.getTimerCount()).toBe(0);
        expect(harness.progressEvents.at(-1)).toMatchObject({
            running: false,
            lastResult: { status: "cancelled", reason: "disposed" },
        });
    });
});
