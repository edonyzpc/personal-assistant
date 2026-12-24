import { describe, expect, it, jest } from "@jest/globals";
import { TFile, type CachedMetadata } from "obsidian";

import {
    createMembaseSourceSnapshot,
    getMembaseLookupId,
    isMembasePathInAuthorizedDirectory,
    parseMembaseCustomId,
    validateMembaseSourceFile,
    verifyMembaseSourceSnapshot,
    type MembaseSourceHost,
} from "../src/membase/source";

const FileCtor = TFile as unknown as { new(): TFile };

const createFile = (
    path: string,
    stat = { ctime: 1, mtime: 10, size: 20 },
): TFile => {
    const file = new FileCtor();
    file.path = path;
    file.name = path.split("/").pop() ?? path;
    file.basename = file.name.replace(/\.md$/, "");
    file.extension = file.name.includes(".") ? file.name.split(".").pop() ?? "" : "";
    file.stat = stat;
    return file;
};

const createHost = (options: {
    files?: TFile[];
    markdown?: string;
    metadata?: Record<string, CachedMetadata | null>;
    read?: (file: TFile) => Promise<string>;
    lookup?: (path: string) => TFile | null;
} = {}): MembaseSourceHost => {
    const files = options.files ?? [];
    return {
        vault: {
            configDir: ".obsidian",
            getName: () => "测试 Vault",
            getFileByPath: (path: string) => options.lookup?.(path)
                ?? files.find((file) => file.path === path)
                ?? null,
            read: options.read ?? (async (file: TFile) => (
                options.markdown?.replace("{path}", file.path) ?? `disk:${file.path}`
            )),
        },
        metadataCache: {
            getFileCache: (file: TFile) => options.metadata?.[file.path] ?? null,
        },
    };
};

describe("membase source", () => {
    it("matches complete path segments and computes the contract lookup IDs without reading", async () => {
        const file = createFile("项目甲/周报.md");
        const read = jest.fn(async () => "must not read");
        const host = createHost({ files: [file], read });

        expect(isMembasePathInAuthorizedDirectory("Team/report.md", ["/"])).toBe(true);
        expect(isMembasePathInAuthorizedDirectory("Team/report.md", [""])).toBe(false);
        expect(isMembasePathInAuthorizedDirectory("Team/report.md", ["."])).toBe(false);
        expect(isMembasePathInAuthorizedDirectory("Team/report.md", [" Team"])).toBe(false);
        expect(isMembasePathInAuthorizedDirectory("Team/report.md", ["Team/"])).toBe(false);
        expect(isMembasePathInAuthorizedDirectory("team/report.md", ["Team"])).toBe(false);
        expect(isMembasePathInAuthorizedDirectory("Team/report.md", ["Team"])).toBe(true);
        expect(isMembasePathInAuthorizedDirectory("Team/Sub/report.md", ["Team"])).toBe(true);
        expect(isMembasePathInAuthorizedDirectory("Team2/report.md", ["Team"])).toBe(false);
        expect(validateMembaseSourceFile(createFile("Team//report.md"), host, { kind: "manual" }))
            .toBe("invalid-path");
        expect(validateMembaseSourceFile(createFile("/Team/report.md"), host, { kind: "manual" }))
            .toBe("invalid-path");
        expect(validateMembaseSourceFile(createFile("Team/../report.md"), host, { kind: "manual" }))
            .toBe("invalid-path");
        expect(await getMembaseLookupId("项目甲/周报.md")).toBe("pa-ac77a20dc1ec");
        expect(await getMembaseLookupId("项目乙/周报.md")).toBe("pa-3e8e6aa167a1");
        expect(read).not.toHaveBeenCalled();
    });

    it("builds path-sensitive identities for same-named same-content notes", async () => {
        const firstFile = createFile("项目甲/周报.md");
        const secondFile = createFile("项目乙/周报.md");
        const host = createHost({
            files: [firstFile, secondFile],
            markdown: "同一正文\n",
        });
        const capture = async (file: TFile) => {
            const result = await createMembaseSourceSnapshot({
                file,
                host,
                authorization: { kind: "manual" },
            });
            expect(result.ok).toBe(true);
            return result.ok ? result.snapshot.identity : null;
        };
        const first = await capture(firstFile);
        const second = await capture(secondFile);
        if (first === null || second === null) throw new Error("snapshot capture failed");

        const firstParts = parseMembaseCustomId(first.customId);
        const secondParts = parseMembaseCustomId(second.customId);

        expect(firstParts).not.toBeNull();
        expect(secondParts).not.toBeNull();
        expect(firstParts?.pathHash).not.toBe(secondParts?.pathHash);
        expect(firstParts?.vaultHash).toBe(secondParts?.vaultHash);
        expect(firstParts?.contentHash).toBe(secondParts?.contentHash);
        expect(first.lookupId).toBe("pa-ac77a20dc1ec");
        expect(parseMembaseCustomId(`${first.customId}-extra`)).toBeNull();
        expect(parseMembaseCustomId(first.customId.toUpperCase())).toBeNull();
    });

    it("captures the matching editor full text synchronously and preserves raw Markdown", async () => {
        const file = createFile("Team/原样.md");
        const markdown = [
            "---",
            "title: 原样",
            "---",
            "",
            "<!-- hidden comment -->",
            "",
            "```md",
            "![[attachment.png]]",
            "```",
            "",
            "[link](../other.md)",
            "",
            "tail",
            "",
        ].join("\n");
        const editor = {
            getValue: jest.fn(() => markdown),
            getSelection: jest.fn(() => "# selected only"),
        };
        const editorView = { file, editor };
        const read = jest.fn(async () => "disk content");
        const host = createHost({ files: [file], read });

        const resultPromise = createMembaseSourceSnapshot({
            file,
            host,
            authorization: { kind: "manual" },
            editorView,
        });
        expect(editor.getValue).toHaveBeenCalledTimes(1);
        const result = await resultPromise;

        expect(result.ok).toBe(true);
        if (result.ok) {
            expect(result.snapshot.identity.title).toBe("原样.md");
            expect(result.snapshot.markdown).toBe(markdown);
        }
        expect(editor.getValue).toHaveBeenCalledTimes(1);
        expect(editor.getSelection).not.toHaveBeenCalled();
        expect(read).not.toHaveBeenCalled();
    });

    it("uses the captured editor view for snapshot verification", async () => {
        const file = createFile("Team/report.md");
        const editorMarkdown = "unsaved full text";
        const diskMarkdowns = ["saved text", "unsaved full text"];
        const read = jest.fn(async () => diskMarkdowns.shift() ?? "unused");
        const host = createHost({ files: [file], read });
        const editor = { getValue: jest.fn(() => editorMarkdown) };
        const editorView = { file, editor };
        const result = await createMembaseSourceSnapshot({
            file,
            host,
            authorization: { kind: "manual" },
            editorView,
        });

        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(await verifyMembaseSourceSnapshot(result.snapshot, host)).toBe(true);

        editor.getValue.mockReturnValue("edited full text");
        expect(await verifyMembaseSourceSnapshot(result.snapshot, host)).toBe(false);

        editorView.file = createFile("Other/report.md");
        expect(await verifyMembaseSourceSnapshot(result.snapshot, host)).toBe(false);
        expect(read).not.toHaveBeenCalled();
    });

    it("rejects vault reads when the path resolves to another file or the file changes", async () => {
        const file = createFile("Team/report.md");
        const replacement = createFile("Team/report.md");
        const replacementHost = createHost({
            files: [file, replacement],
            lookup: () => replacement,
            read: jest.fn(async () => "unused"),
        });
        expect(await createMembaseSourceSnapshot({
            file,
            host: replacementHost,
            authorization: { kind: "manual" },
        })).toEqual({ ok: false, reason: "file-changed" });

        const changedFile = createFile("Team/report.md");
        const changedRead = jest.fn(async (readFile: TFile) => {
            readFile.stat.mtime = 11;
            return "changed while reading";
        });
        const changedHost = createHost({ files: [changedFile], read: changedRead });
        expect(await createMembaseSourceSnapshot({
            file: changedFile,
            host: changedHost,
            authorization: { kind: "manual" },
        })).toEqual({ ok: false, reason: "file-changed" });
        expect(changedRead).toHaveBeenCalledTimes(1);

        const renamedFile = createFile("Team/report.md");
        let vaultName = "测试 Vault";
        const renamedHost: MembaseSourceHost = {
            vault: {
                configDir: ".obsidian",
                getName: () => vaultName,
                getFileByPath: (path: string) => renamedFile.path === path ? renamedFile : null,
                read: async (readFile: TFile) => {
                    readFile.path = "Renamed/report.md";
                    readFile.name = "Renamed.md";
                    vaultName = "新 Vault";
                    return "renamed while reading";
                },
            },
            metadataCache: { getFileCache: () => null },
        };
        expect(await createMembaseSourceSnapshot({
            file: renamedFile,
            host: renamedHost,
            authorization: { kind: "manual" },
        })).toEqual({ ok: false, reason: "file-changed" });

        const failedFile = createFile("Team/report.md");
        const failedHost = createHost({
            files: [failedFile],
            read: () => Promise.reject(new Error("read failed")),
        });
        expect(await createMembaseSourceSnapshot({
            file: failedFile,
            host: failedHost,
            authorization: { kind: "manual" },
        })).toEqual({ ok: false, reason: "read-failed" });
    });

    it("separates manual authorization from Memory exclusions and hard system boundaries", async () => {
        const memoryExcluded = createFile("MemoryPrivate/no-ai.md");
        const ghostRecord = createFile("PA System/Ghost Publishing/site/note.md");
        const movedSystemRecord = createFile("Moved/record.md");
        const configRecord = createFile(".obsidian/note.md");
        const host = createHost({
            files: [memoryExcluded, ghostRecord, movedSystemRecord, configRecord],
            metadata: {
                "Moved/record.md": { frontmatter: { pa_system: "ghost-publishing" } },
            },
        });

        expect(validateMembaseSourceFile(memoryExcluded, host, { kind: "manual" })).toBeNull();
        expect(validateMembaseSourceFile(ghostRecord, host, { kind: "manual" })).toBe("system-data");
        expect(validateMembaseSourceFile(movedSystemRecord, host, { kind: "manual" }))
            .toBe("system-data");
        expect(validateMembaseSourceFile(configRecord, host, { kind: "manual" })).toBe("system-data");
        expect(validateMembaseSourceFile(
            createFile("Team2/report.md"),
            createHost(),
            { kind: "directory", directories: ["Team"] },
        )).toBe("unauthorized");
    });

    it.each([
        { name: "a copied system file", fromEditor: false },
        { name: "an editor-written system marker", fromEditor: true },
    ])("rejects system data in the actual Markdown snapshot for $name", async ({ fromEditor }) => {
        const file = createFile("Moved/system.md");
        const markdown = "---\npa_system: ghost-publishing\n---\n\nbody\n";
        const read = jest.fn(async () => markdown);
        const host = createHost({ files: [file], read });
        const editor = { getValue: jest.fn(() => markdown) };

        const result = await createMembaseSourceSnapshot({
            file,
            host,
            authorization: { kind: "manual" },
            editorView: fromEditor ? { file, editor } : undefined,
        });

        expect(result).toEqual({ ok: false, reason: "system-data" });
        expect(read).toHaveBeenCalledTimes(fromEditor ? 0 : 1);
        if (fromEditor) expect(editor.getValue).toHaveBeenCalledTimes(1);
    });

    it("rechecks the current path and exact full text before reuse", async () => {
        const file = createFile("Team/report.md");
        const markdown = "frontmatter preserved\n\n![[attachment.png]]\n";
        const currentHost = createHost({ files: [file], markdown });
        const result = await createMembaseSourceSnapshot({
            file,
            host: currentHost,
            authorization: { kind: "directory", directories: ["Team"] },
        });

        expect(result.ok).toBe(true);
        if (result.ok) {
            expect(await verifyMembaseSourceSnapshot(result.snapshot, currentHost)).toBe(true);
            const changedHost = createHost({ files: [file], markdown: "# changed\n" });
            expect(await verifyMembaseSourceSnapshot(result.snapshot, changedHost)).toBe(false);
        }
    });
});
