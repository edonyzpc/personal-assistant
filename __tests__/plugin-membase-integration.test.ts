import { describe, expect, it, jest, beforeEach } from "@jest/globals";
import { MarkdownView, TFile } from "obsidian";
import type { App, Editor, MarkdownFileInfo, Menu, WorkspaceLeaf } from "obsidian";

import { MembasePluginIntegration } from "../src/plugin/membase-integration";
import type { MembaseRequest } from "../src/membase/client";
import {
    MEMBASE_INFORMED_VERSION,
    MEMBASE_SETTINGS_STORAGE_KEY,
} from "../src/membase/settings";

const TFileCtor = TFile as unknown as new (path: string) => TFile;
const MarkdownViewCtor = MarkdownView as unknown as new (
    editor?: unknown,
    file?: TFile | null,
) => MarkdownView;

interface MenuItemLike {
    setSection(section: string): unknown;
    setTitle(title: string): unknown;
    setIcon(icon: string): unknown;
    onClick(callback: () => void): unknown;
}

interface MockOperations {
    share: jest.Mock;
    remove: jest.Mock;
    createBatch: jest.Mock;
}

interface MockScheduler {
    start: jest.Mock;
    refresh: jest.Mock;
    syncNow: jest.Mock;
    stop: jest.Mock;
    dispose: jest.Mock;
    subscribe: jest.Mock;
}

const mockOperationsInstances: MockOperations[] = [];
const mockSchedulerInstances: MockScheduler[] = [];

jest.mock("../src/membase/operations", () => ({
    MembaseOperations: class {
        share = jest.fn(async () => ({ status: "accepted" as const }));
        remove = jest.fn(async () => ({ status: "cancelled" as const }));
        createBatch = jest.fn(() => ({ sync: jest.fn() }));

        constructor() {
            mockOperationsInstances.push(this as unknown as MockOperations);
        }
    },
}));

jest.mock("../src/membase/scheduler", () => ({
    MembaseScheduler: class {
        start = jest.fn();
        refresh = jest.fn();
        syncNow = jest.fn();
        stop = jest.fn();
        dispose = jest.fn();
        subscribe = jest.fn((listener: (progress: unknown) => void) => {
            listener({ running: false, done: 0, total: 0, failed: 0 });
            return jest.fn();
        });

        constructor() {
            mockSchedulerInstances.push(this as unknown as MockScheduler);
        }
    },
}));

async function flushAsync(): Promise<void> {
    await new Promise(resolve => setImmediate(resolve));
}

function createMenu() {
    const clicks: Array<() => void> = [];
    const menu = {
        addItem: jest.fn((builder: (item: MenuItemLike) => unknown) => {
            const item = {} as MenuItemLike;
            Object.assign(item, {
                setSection: jest.fn(() => item),
                setTitle: jest.fn(() => item),
                setIcon: jest.fn(() => item),
                onClick: jest.fn((callback: () => void) => {
                    clicks.push(callback);
                    return item;
                }),
            });
            builder(item);
        }),
    } as unknown as Menu;
    return { menu, clicks };
}

function createStoredConnection() {
    return {
        version: 1,
        secretReference: "pa-membase-0123456789abcdef0123456789abcdef",
        memory: { name: "Memory", kind: "text" },
        informedVersion: MEMBASE_INFORMED_VERSION,
        directories: [],
    };
}

describe("MembasePluginIntegration", () => {
    beforeEach(() => {
        mockOperationsInstances.length = 0;
        mockSchedulerInstances.length = 0;
    });

    it("uses the actual file-menu file and matching editor for Share", async () => {
        const storage = new Map<string, unknown>([
            [MEMBASE_SETTINGS_STORAGE_KEY, createStoredConnection()],
        ]);
        const app = {
            loadLocalStorage: jest.fn((key: string) => storage.get(key) ?? null),
            saveLocalStorage: jest.fn((key: string, value: unknown) => {
                if (value === null) storage.delete(key);
                else storage.set(key, value);
            }),
            secretStorage: {
                getSecret: jest.fn((_reference: string) => "secret"),
                setSecret: jest.fn(),
            },
            vault: {
                getMarkdownFiles: jest.fn(() => []),
                getAllLoadedFiles: jest.fn(() => []),
            },
            metadataCache: {},
        } as unknown as App;
        const request = jest.fn<MembaseRequest>();
        const integration = new MembasePluginIntegration({
            app,
            document: { visibilityState: "visible" } as Document,
            isCurrent: () => true,
            request,
            t: key => key,
        });
        integration.start();
        await flushAsync();

        const file = new TFileCtor("Notes/Source.md");
        const editor = { getValue: jest.fn(() => "# Whole note") } as unknown as Editor;
        const view = new MarkdownViewCtor(editor, file);
        const leaf = { view } as unknown as WorkspaceLeaf;
        const { menu, clicks } = createMenu();

        integration.handleFileMenu(menu, file, leaf);
        expect(menu.addItem).toHaveBeenCalledTimes(3);

        clicks[0]!();
        await flushAsync();

        const operations = mockOperationsInstances[0]!;
        expect(operations.share).toHaveBeenCalledTimes(1);
        expect(operations.share.mock.calls[0]![0]).toBe(file);
        expect(operations.share.mock.calls[0]![1]).toBe(view);
        expect(request).not.toHaveBeenCalled();
    });

    it("Find copies the lookup ID and opens the fixed Files page in the click window", async () => {
        const storage = new Map<string, unknown>([
            [MEMBASE_SETTINGS_STORAGE_KEY, createStoredConnection()],
        ]);
        const app = {
            loadLocalStorage: jest.fn((key: string) => storage.get(key) ?? null),
            saveLocalStorage: jest.fn(),
            secretStorage: {
                getSecret: jest.fn((_reference: string) => "secret"),
                setSecret: jest.fn(),
            },
            vault: {
                getMarkdownFiles: jest.fn(() => []),
                getAllLoadedFiles: jest.fn(() => []),
            },
            metadataCache: {},
        } as unknown as App;
        const request = jest.fn<MembaseRequest>();
        const integration = new MembasePluginIntegration({
            app,
            document: { visibilityState: "visible" } as Document,
            isCurrent: () => true,
            request,
            t: key => key,
        });
        integration.start();
        await flushAsync();

        const file = new TFileCtor("项目甲/周报.md");
        const editor = { getValue: jest.fn(() => "# Whole note") } as unknown as Editor;
        const clipboardWrite = jest.fn(async (_text: string) => undefined);
        const open = jest.fn((_url: string, _target: string, _features: string) => ({}) as Window);
        const clickDocument = {
            visibilityState: "visible",
            defaultView: {
                navigator: { clipboard: { writeText: clipboardWrite } },
                open,
            },
        } as unknown as Document;
        const info = {
            file,
            containerEl: { ownerDocument: clickDocument },
        } as unknown as MarkdownFileInfo;
        const { menu, clicks } = createMenu();

        integration.handleEditorMenu(menu, editor, info);
        clicks[1]!();
        await flushAsync();
        await flushAsync();

        expect(clipboardWrite).toHaveBeenCalledTimes(1);
        expect(clipboardWrite.mock.calls[0]![0]).toMatch(/^pa-[a-f0-9]{12}$/);
        expect(open).toHaveBeenCalledWith(
            "https://app.membase.com/files",
            "_blank",
            "noopener,noreferrer",
        );
        expect(request).not.toHaveBeenCalled();
        expect(mockOperationsInstances[0]!.share).not.toHaveBeenCalled();
    });

    it("shows Find in the editor menu when no key is configured", async () => {
        const storage = new Map<string, unknown>();
        const app = {
            loadLocalStorage: jest.fn((key: string) => storage.get(key) ?? null),
            saveLocalStorage: jest.fn(),
            secretStorage: {
                getSecret: jest.fn((_reference: string) => null),
                setSecret: jest.fn(),
            },
            vault: {
                getMarkdownFiles: jest.fn(() => []),
                getAllLoadedFiles: jest.fn(() => []),
            },
            metadataCache: {},
        } as unknown as App;
        const request = jest.fn<MembaseRequest>();
        const integration = new MembasePluginIntegration({
            app,
            document: { visibilityState: "visible" } as Document,
            isCurrent: () => true,
            request,
            t: key => key,
        });
        integration.start();
        await flushAsync();

        const file = new TFileCtor("Notes/NoKey.md");
        const editor = { getValue: jest.fn(() => "# Whole note") } as unknown as Editor;
        const clipboardWrite = jest.fn(async (_text: string) => undefined);
        const open = jest.fn((_url: string, _target: string, _features: string) => ({}) as Window);
        const clickDocument = {
            visibilityState: "visible",
            defaultView: {
                navigator: { clipboard: { writeText: clipboardWrite } },
                open,
            },
        } as unknown as Document;
        const info = {
            file,
            containerEl: { ownerDocument: clickDocument },
        } as unknown as MarkdownFileInfo;
        const { menu, clicks } = createMenu();

        integration.handleEditorMenu(menu, editor, info);
        expect(menu.addItem).toHaveBeenCalledTimes(1);
        clicks[0]!();
        await flushAsync();
        await flushAsync();

        expect(clipboardWrite).toHaveBeenCalledTimes(1);
        expect(open).toHaveBeenCalledWith(
            "https://app.membase.com/files",
            "_blank",
            "noopener,noreferrer",
        );
        expect(request).not.toHaveBeenCalled();
        expect(mockOperationsInstances[0]!.share).not.toHaveBeenCalled();
    });

    it("rejects editor-menu Share after the view switches files", async () => {
        const storage = new Map<string, unknown>([
            [MEMBASE_SETTINGS_STORAGE_KEY, createStoredConnection()],
        ]);
        const app = {
            loadLocalStorage: jest.fn((key: string) => storage.get(key) ?? null),
            saveLocalStorage: jest.fn(),
            secretStorage: {
                getSecret: jest.fn((_reference: string) => "secret"),
                setSecret: jest.fn(),
            },
            vault: {
                getMarkdownFiles: jest.fn(() => []),
                getAllLoadedFiles: jest.fn(() => []),
            },
            metadataCache: {},
        } as unknown as App;
        const integration = new MembasePluginIntegration({
            app,
            document: { visibilityState: "visible" } as Document,
            isCurrent: () => true,
            request: jest.fn<MembaseRequest>(),
            t: key => key,
        });
        integration.start();
        await flushAsync();

        const file = new TFileCtor("Notes/Original.md");
        const switchedFile = new TFileCtor("Notes/Switched.md");
        const editor = { getValue: jest.fn(() => "# Whole note") } as unknown as Editor;
        const info = new MarkdownViewCtor(editor, file);
        const { menu, clicks } = createMenu();

        integration.handleEditorMenu(menu, editor, info);
        info.file = switchedFile;
        clicks[0]!();
        await flushAsync();

        expect(mockOperationsInstances[0]!.share).not.toHaveBeenCalled();
    });

    it("dispose disposes the scheduler and prevents later menu actions", async () => {
        const storage = new Map<string, unknown>([
            [MEMBASE_SETTINGS_STORAGE_KEY, createStoredConnection()],
        ]);
        const app = {
            loadLocalStorage: jest.fn((key: string) => storage.get(key) ?? null),
            saveLocalStorage: jest.fn(),
            secretStorage: {
                getSecret: jest.fn((_reference: string) => "secret"),
                setSecret: jest.fn(),
            },
            vault: {
                getMarkdownFiles: jest.fn(() => []),
                getAllLoadedFiles: jest.fn(() => []),
            },
            metadataCache: {},
        } as unknown as App;
        const integration = new MembasePluginIntegration({
            app,
            document: { visibilityState: "visible" } as Document,
            isCurrent: () => true,
            request: jest.fn<MembaseRequest>(),
            t: key => key,
        });
        integration.start();
        await flushAsync();

        integration.dispose();
        const scheduler = mockSchedulerInstances[0]!;
        expect(scheduler.dispose).toHaveBeenCalledTimes(1);

        const file = new TFileCtor("Notes/Source.md");
        const { menu } = createMenu();
        integration.handleFileMenu(menu, file);
        expect(menu.addItem).not.toHaveBeenCalled();
    });
});
