import {
    getFrontMatterInfo,
    TFile,
    type Editor,
    type MarkdownView,
    type MetadataCache,
    parseYaml,
    type Vault,
} from "obsidian";

import { getVaultConfigDir, isVaultPathInConfigDir } from "../obsidian-paths";
import { isGhostPublishingSystemPath } from "../pa/contracts";
import { sha256TextHex } from "../platform-dom";

export type MembaseSourceVault = Pick<
    Vault,
    "configDir" | "getName" | "getFileByPath" | "read"
>;

export interface MembaseSourceHost {
    vault: MembaseSourceVault;
    metadataCache?: Pick<MetadataCache, "getFileCache">;
}

export type MembaseEditorView = Pick<MarkdownView, "file"> & {
    readonly editor: Pick<Editor, "getValue">;
}

export type MembaseSourceAuthorization =
    | { readonly kind: "manual" }
    | { readonly kind: "directory"; readonly directories: readonly string[] };

export interface MembaseSourceIdentity {
    readonly path: string;
    readonly vaultName: string;
    readonly title: string;
    readonly pathHash: string;
    readonly vaultHash: string;
    readonly contentHash: string;
    readonly customId: string;
    readonly lookupId: string;
}

export interface MembaseSourceSnapshot {
    readonly file: TFile;
    readonly identity: MembaseSourceIdentity;
    readonly markdown: string;
    /** In-memory only; disk snapshots do not retain an editor view. */
    readonly editorView: MembaseEditorView | null;
}

export type MembaseSourceFailureReason =
    | "not-file"
    | "not-markdown"
    | "invalid-path"
    | "system-data"
    | "unauthorized"
    | "file-changed"
    | "read-failed";

export type MembaseSourceCaptureResult =
    | { readonly ok: true; readonly snapshot: MembaseSourceSnapshot }
    | { readonly ok: false; readonly reason: MembaseSourceFailureReason };

export interface ParsedMembaseCustomId {
    readonly pathHash: string;
    readonly vaultHash: string;
    readonly contentHash: string;
}

const CUSTOM_ID_PATTERN = /^pa-([0-9a-f]{64})-([0-9a-f]{64})-([0-9a-f]{64})$/;
const WINDOWS_DRIVE_PATH = /^[A-Za-z]:[\\/]/;

function parseMembaseVaultFilePath(path: string): string | null {
    if (path === "" || path.startsWith("/") || path.includes("\\") || WINDOWS_DRIVE_PATH.test(path)) {
        return null;
    }
    const segments = path.split("/");
    if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) return null;
    return path;
}

function parseMembaseAuthorizedDirectory(path: string): string | null {
    return path === "/" ? "" : parseMembaseVaultFilePath(path);
}

export function isMembasePathInAuthorizedDirectory(
    path: string,
    directories: readonly string[],
): boolean {
    const parsedPath = parseMembaseVaultFilePath(path);
    if (parsedPath === null) return false;
    return directories.some((directory) => {
        const parsedDirectory = parseMembaseAuthorizedDirectory(directory);
        if (parsedDirectory === null) return false;
        return parsedDirectory === ""
            || parsedPath.startsWith(`${parsedDirectory}/`);
    });
}

export function parseMembaseCustomId(customId: string): ParsedMembaseCustomId | null {
    const match = CUSTOM_ID_PATTERN.exec(customId);
    if (!match) return null;
    return {
        pathHash: match[1],
        vaultHash: match[2],
        contentHash: match[3],
    };
}

export async function getMembaseLookupId(path: string): Promise<string | null> {
    if (parseMembaseVaultFilePath(path) === null) return null;
    const pathHash = await sha256TextHex(path);
    return `pa-${pathHash.slice(0, 12)}`;
}

async function buildMembaseSourceIdentity(input: {
    readonly path: string;
    readonly name: string;
    readonly vaultName: string;
    readonly markdown: string;
}): Promise<MembaseSourceIdentity> {
    const [pathHash, vaultHash, contentHash] = await Promise.all([
        sha256TextHex(input.path),
        sha256TextHex(input.vaultName),
        sha256TextHex(`${input.name}\n${input.markdown}`),
    ]);
    return {
        path: input.path,
        vaultName: input.vaultName,
        title: input.name,
        pathHash,
        vaultHash,
        contentHash,
        customId: `pa-${pathHash}-${vaultHash}-${contentHash}`,
        lookupId: `pa-${pathHash.slice(0, 12)}`,
    };
}

function getMatchingMembaseEditorView(
    view: MembaseEditorView | undefined,
    file: TFile,
): MembaseEditorView | null {
    if (view === undefined || view.file !== file || !view.editor) return null;
    return view;
}

function isGhostPublishingSystemMarkdown(markdown: string): boolean | "read-failed" {
    const frontmatterInfo = getFrontMatterInfo(markdown);
    if (!frontmatterInfo.exists) return false;

    let frontmatter: Record<string, unknown> = {};
    if (frontmatterInfo.frontmatter.trim()) {
        let parsed: unknown;
        try {
            parsed = parseYaml(frontmatterInfo.frontmatter);
        } catch {
            return "read-failed";
        }
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
        frontmatter = parsed as Record<string, unknown>;
    }
    return frontmatter.pa_system === "ghost-publishing";
}

export function validateMembaseSourceFile(
    file: TFile,
    host: MembaseSourceHost,
    authorization: MembaseSourceAuthorization,
): MembaseSourceFailureReason | null {
    if (!(file instanceof TFile)) return "not-file";
    if (file.extension !== "md") return "not-markdown";
    if (parseMembaseVaultFilePath(file.path) === null) return "invalid-path";
    if (
        isVaultPathInConfigDir(file.path, getVaultConfigDir(host.vault))
        || isGhostPublishingSystemPath(file.path)
        || host.metadataCache?.getFileCache?.(file)?.frontmatter?.pa_system === "ghost-publishing"
    ) return "system-data";
    if (authorization.kind === "directory"
        && !isMembasePathInAuthorizedDirectory(file.path, authorization.directories)) {
        return "unauthorized";
    }
    return null;
}

function isSameMembaseFileAtPath(
    host: MembaseSourceHost,
    file: TFile,
    path: string,
    title: string,
    vaultName: string,
): boolean {
    return file.path === path
        && file.name === title
        && host.vault.getName() === vaultName
        && host.vault.getFileByPath(path) === file;
}

function isSameMembaseFileStat(
    file: TFile,
    stat: { readonly mtime: number; readonly size: number },
): boolean {
    return file.stat.mtime === stat.mtime && file.stat.size === stat.size;
}

export async function createMembaseSourceSnapshot(input: {
    readonly file: TFile;
    readonly host: MembaseSourceHost;
    readonly authorization: MembaseSourceAuthorization;
    readonly editorView?: MembaseEditorView;
}): Promise<MembaseSourceCaptureResult> {
    if (!(input.file instanceof TFile)) return { ok: false, reason: "not-file" };

    const path = input.file.path;
    const title = input.file.name;
    const vaultName = input.host.vault.getName();
    // Keep the editor read in the synchronous part of the click before hashing.
    const editorView = getMatchingMembaseEditorView(input.editorView, input.file);
    const rejection = validateMembaseSourceFile(
        input.file,
        input.host,
        input.authorization,
    );
    if (rejection !== null) return { ok: false, reason: rejection };
    if (!isSameMembaseFileAtPath(input.host, input.file, path, title, vaultName)) {
        return { ok: false, reason: "file-changed" };
    }

    let markdown: string;
    let statBeforeRead: { readonly mtime: number; readonly size: number } | null = null;
    if (editorView !== null) {
        markdown = editorView.editor.getValue();
    } else {
        statBeforeRead = { mtime: input.file.stat.mtime, size: input.file.stat.size };
        try {
            markdown = await input.host.vault.read(input.file);
        } catch {
            return { ok: false, reason: "read-failed" };
        }
        if (
            !isSameMembaseFileAtPath(input.host, input.file, path, title, vaultName)
            || !isSameMembaseFileStat(input.file, statBeforeRead)
        ) return { ok: false, reason: "file-changed" };
    }
    const systemMarkdown = isGhostPublishingSystemMarkdown(markdown);
    if (systemMarkdown === "read-failed") {
        return { ok: false, reason: "read-failed" };
    }
    if (systemMarkdown) {
        return { ok: false, reason: "system-data" };
    }

    const identity = await buildMembaseSourceIdentity({
        path,
        name: title,
        vaultName,
        markdown,
    });
    if (
        !isSameMembaseFileAtPath(input.host, input.file, path, title, vaultName)
        || (statBeforeRead !== null && !isSameMembaseFileStat(input.file, statBeforeRead))
    ) return { ok: false, reason: "file-changed" };

    return { ok: true, snapshot: { file: input.file, identity, markdown, editorView } };
}

export async function verifyMembaseSourceSnapshot(
    snapshot: MembaseSourceSnapshot,
    host: MembaseSourceHost,
): Promise<boolean> {
    const isSameFile = isSameMembaseFileAtPath(
        host,
        snapshot.file,
        snapshot.identity.path,
        snapshot.identity.title,
        snapshot.identity.vaultName,
    );
    if (!isSameFile) return false;

    if (snapshot.editorView !== null) {
        return snapshot.editorView.file === snapshot.file
            && snapshot.editorView.editor.getValue() === snapshot.markdown;
    }

    const statBeforeRead = {
        mtime: snapshot.file.stat.mtime,
        size: snapshot.file.stat.size,
    };
    let markdown: string;
    try {
        markdown = await host.vault.read(snapshot.file);
    } catch {
        return false;
    }
    return isSameMembaseFileAtPath(
        host,
        snapshot.file,
        snapshot.identity.path,
        snapshot.identity.title,
        snapshot.identity.vaultName,
    )
        && isSameMembaseFileStat(snapshot.file, statBeforeRead)
        && markdown === snapshot.markdown;
}
