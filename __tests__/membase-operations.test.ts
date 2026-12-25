import { describe, expect, it, jest } from "@jest/globals";
import { TFile, type CachedMetadata } from "obsidian";

import type { MembaseRequest } from "../src/membase/client";
import { MembaseOperations, type MembaseRemovePreview } from "../src/membase/operations";
import {
    MembaseSettingsError,
    type MembaseStoredSettings,
} from "../src/membase/settings";
import {
    createMembaseSourceSnapshot,
    type MembaseSourceHost,
} from "../src/membase/source";

const FileCtor = TFile as unknown as { new(): TFile };
const API_ORIGIN = "https://api.app.membase.com";

const createFile = (path: string): TFile => {
    const file = new FileCtor();
    file.path = path;
    file.name = path.split("/").pop() ?? path;
    file.basename = file.name.replace(/\.md$/, "");
    file.extension = "md";
    file.stat = { ctime: 1, mtime: 10, size: 20 };
    return file;
};

class TestSettings {
    private readonly memory: MembaseStoredSettings["memory"];

    constructor(memory: MembaseStoredSettings["memory"] = { name: "Memory", kind: "text" }) {
        this.memory = memory;
    }

    revision = 1;
    apiKey = "key-1";
    secretReference = "pa-membase-00000000000000000000000000000000";
    directories: string[] = [];

    getRevision(): number {
        return this.revision;
    }

    async getCredentialSnapshot(expectedRevision?: number) {
        if (expectedRevision !== undefined && expectedRevision !== this.revision) {
            throw new MembaseSettingsError("changing");
        }
        const settings: MembaseStoredSettings = {
            version: 1,
            secretReference: this.secretReference,
            memory: this.memory,
            informedVersion: "informed",
            directories: [...this.directories],
        };
        return { revision: this.revision, apiKey: this.apiKey, settings };
    }

    setDirectories(directories: readonly string[], expectedRevision: number): void {
        if (expectedRevision !== this.revision) throw new MembaseSettingsError("changing");
        this.directories = [...directories];
        this.revision += 1;
    }
}

interface RemoteDocument {
    id: string;
    kind: "file";
    custom_id: string;
    learning?: { memory_name: string; status: string }[];
}

const remoteDocument = (id: string, customId: string, memoryName = "Memory"): RemoteDocument => ({
    id,
    kind: "file",
    custom_id: customId,
    learning: [{ memory_name: memoryName, status: "succeeded" }],
});

const customIdForContent = async (path: string, markdown: string) => {
    const file = createFile(path);
    return customIdFor(
        createHost({ files: [file], markdown: () => markdown }),
        file,
        markdown,
    );
};

const createHost = (options: {
    files: TFile[];
    markdown: (file: TFile) => string;
    beforeRead?: () => void | Promise<void>;
}): MembaseSourceHost => ({
    vault: {
        configDir: ".obsidian",
        getName: () => "测试 Vault",
        getFileByPath: (path: string) => options.files.find(file => file.path === path) ?? null,
        read: async (file: TFile) => {
            await options.beforeRead?.();
            return options.markdown(file);
        },
    },
    metadataCache: {
        getFileCache: (file: TFile): CachedMetadata | null => options.files.includes(file)
            ? null : null,
    },
});

const customIdFor = async (host: MembaseSourceHost, file: TFile, markdown: string) => {
    const capture = await createMembaseSourceSnapshot({
        file,
        host,
        authorization: { kind: "manual" },
    });
    if (!capture.ok) throw new Error("test identity capture failed");
    return capture.snapshot.identity.customId;
};

const createHarness = (options: {
    files: TFile[];
    markdown: (file: TFile) => string;
    documents?: RemoteDocument[];
    fail?: (
        method: string,
        route: string,
    ) => {
        status?: number;
        headers?: Record<string, string>;
        json?: unknown;
        throw?: boolean;
    } | undefined;
    onRequest?: (method: string, route: string) => void;
    nullAddId?: boolean;
    beforeRead?: () => void | Promise<void>;
    delayAddRegistration?: number;
    followWritesTo?: boolean;
    omitAddLearning?: boolean;
}) => {
    const settings = new TestSettings(
        options.followWritesTo === true
            ? null
            : { name: "Memory", kind: "text" },
    );
    const host = createHost({
        files: options.files,
        markdown: options.markdown,
        beforeRead: options.beforeRead,
    });
    const documents = [...(options.documents ?? [])];
    const requests: string[] = [];
    const authorizations: string[] = [];
    const bodies: { title: string; content: string; custom_id: string }[] = [];
    const delayedDocuments: RemoteDocument[] = [];
    let listRequests = 0;
    let active = true;

    const request: MembaseRequest = async input => {
        const route = input.url.slice(API_ORIGIN.length).split("?")[0];
        const method = input.method ?? "GET";
        requests.push(`${method} ${route}`);
        authorizations.push(String(input.headers?.Authorization ?? ""));
        options.onRequest?.(method, route);
        const failure = options.fail?.(method, route);
        if (failure?.throw) throw new Error("network failed");
        if (failure?.status !== undefined) {
            return {
                status: failure.status,
                json: failure.json ?? {},
                headers: failure.headers,
            };
        }

        if (route === "/v1/capabilities") {
            return {
                status: 200,
                json: {
                    memories: options.followWritesTo === true
                        ? [
                            { name: "Memory", kind: "text" },
                            { name: "Other", kind: "text" },
                        ]
                        : [{ name: "Memory", kind: "text" }],
                    actions: [
                        "documents.list", "documents.get", "documents.add", "documents.delete",
                    ],
                },
            };
        }
        if (route === "/v1/documents") {
            listRequests += 1;
            if (delayedDocuments.length > 0
                && listRequests > (options.delayAddRegistration ?? 0) + 1) {
                documents.push(...delayedDocuments);
                delayedDocuments.length = 0;
            }
            return {
                status: 200,
                json: {
                    items: options.omitAddLearning
                        ? documents.map(({ learning: _learning, ...document }) => document)
                        : documents,
                    partial: [],
                    has_more: false,
                    next_cursor: null,
                },
            };
        }
        if (route === "/v1/documents/add") {
            const body = JSON.parse(String(input.body)) as {
                title: string; content: string; custom_id: string;
            };
            bodies.push(body);
            const memoryName = options.followWritesTo === true
                ? "Other"
                : "Memory";
            const learning = [{ memory_name: memoryName, status: "succeeded" }];
            const id = `doc-${documents.length + 1}`;
            const document: RemoteDocument = {
                id,
                kind: "file",
                custom_id: body.custom_id,
                learning,
            };
            if (options.delayAddRegistration) delayedDocuments.push(document);
            else documents.push(document);
            return {
                status: 202,
                json: {
                    id: options.nullAddId ? null : id,
                    ...(options.followWritesTo === true && !options.omitAddLearning
                        ? { learning }
                        : {}),
                },
            };
        }
        if (route.endsWith("/delete")) {
            const id = decodeURIComponent(route.split("/")[3]);
            const index = documents.findIndex(document => document.id === id);
            if (index < 0) return { status: 404, json: {} };
            documents.splice(index, 1);
            return { status: 200, json: { id, status: "deleted" } };
        }

        const id = decodeURIComponent(route.split("/")[3]);
        const document = documents.find(item => item.id === id);
        if (!document) return { status: 404, json: {} };
        return {
            status: 200,
            json: document.learning === undefined
                ? { ...document, learning: [{ memory_name: "Memory", status: "succeeded" }] }
                : document,
        };
    };

    const operations = new MembaseOperations({
        host,
        settings,
        isActive: () => active,
        request,
    });

    return {
        operations,
        settings,
        host,
        documents,
        requests,
        authorizations,
        bodies,
        deactivate: () => { active = false; },
    };
};

describe("membase operations", () => {
    it("records a pending add without an ID and does not retransmit a repeat", async () => {
        const file = createFile("Team/report.md");
        const markdown = "full note\n";
        const harness = createHarness({
            files: [file],
            markdown: () => markdown,
            nullAddId: true,
        });

        expect(await harness.operations.share(file)).toEqual({ status: "pending" });
        expect(await harness.operations.share(file)).toEqual({ status: "unchanged" });
        expect(harness.bodies).toEqual([{
            title: "report.md",
            content: markdown,
            custom_id: harness.documents[0].custom_id,
        }]);
        expect(harness.requests).toEqual([
            "GET /v1/capabilities",
            "GET /v1/documents",
            "GET /v1/capabilities",
            "POST /v1/documents/add",
            "GET /v1/capabilities",
            "GET /v1/documents",
        ]);
    });

    it("waits for a delayed 202 registration before repeating a null-ID add", async () => {
        const file = createFile("Team/report.md");
        const markdown = "full note\n";
        const harness = createHarness({
            files: [file],
            markdown: () => markdown,
            nullAddId: true,
            delayAddRegistration: 1,
        });

        expect(await harness.operations.share(file)).toEqual({ status: "pending" });
        expect(await harness.operations.share(file)).toEqual({
            status: "pending",
            reason: "pending-submission",
        });
        expect(await harness.operations.share(file)).toEqual({ status: "unchanged" });
        expect(harness.bodies).toHaveLength(1);
    });

    it("records a pending add when a 202 response is invalid", async () => {
        const file = createFile("Team/report.md");
        const harness = createHarness({
            files: [file],
            markdown: () => "full note\n",
            fail: (method, route) => (
                method === "POST" && route === "/v1/documents/add" ? { status: 202 } : undefined
            ),
        });

        expect(await harness.operations.share(file)).toEqual({
            status: "unknown",
            reason: "invalid-response",
            unknown: 1,
            skipped: 0,
            stopBatch: true,
        });
        expect(await harness.operations.share(file)).toEqual({
            status: "pending",
            reason: "pending-submission",
        });
        expect(harness.requests.filter(request => request === "POST /v1/documents/add"))
            .toHaveLength(1);
    });

    it("keeps an unresolved submission scoped to its credential target", async () => {
        const file = createFile("Team/report.md");
        const harness = createHarness({
            files: [file],
            markdown: () => "full note\n",
            nullAddId: true,
        });

        expect(await harness.operations.share(file)).toEqual({ status: "pending" });
        harness.settings.apiKey = "key-2";
        harness.settings.secretReference = "pa-membase-11111111111111111111111111111111";
        harness.documents.length = 0;

        expect(await harness.operations.share(file)).toEqual({ status: "pending" });
        expect(harness.bodies).toHaveLength(2);
        expect(harness.authorizations.at(-1)).toBe("Bearer key-2");
    });

    it("fixes the share target before a delayed source read", async () => {
        const file = createFile("Team/report.md");
        let harness!: ReturnType<typeof createHarness>;
        harness = createHarness({
            files: [file],
            markdown: () => "content\n",
            beforeRead: async () => {
                await Promise.resolve();
                harness.settings.apiKey = "key-2";
            },
        });

        expect(await harness.operations.share(file)).toEqual({
            status: "stale",
            reason: "authorization-changed",
        });
        expect(harness.requests).toEqual([]);
    });

    it("fixes the remove target before a delayed source read", async () => {
        const file = createFile("Team/report.md");
        const customId = await customIdForContent("Team/report.md", "content\n");
        let harness!: ReturnType<typeof createHarness>;
        harness = createHarness({
            files: [file],
            markdown: () => "content\n",
            documents: [remoteDocument("remove-id", customId)],
            beforeRead: async () => {
                await Promise.resolve();
                harness.settings.apiKey = "key-2";
            },
        });
        const confirm = jest.fn(async (_preview: MembaseRemovePreview) => true);

        expect(await harness.operations.remove(file, confirm)).toEqual({
            status: "stale",
            reason: "authorization-changed",
        });
        expect(confirm).not.toHaveBeenCalled();
        expect(harness.requests).toEqual([]);
    });

    it("verifies a listed same-source document when list omits learning", async () => {
        const file = createFile("Team/report.md");
        const oldCustomId = await customIdForContent("Team/report.md", "old\n");
        const harness = createHarness({
            files: [file],
            markdown: () => "current\n",
            documents: [{
                ...remoteDocument("old-id", oldCustomId),
                learning: undefined,
            }],
        });

        expect(await harness.operations.share(file)).toEqual({
            status: "accepted",
            removed: 1,
        });
        expect(harness.requests).toContain("GET /v1/documents/old-id");
        expect(harness.requests).toContain("POST /v1/documents/old-id/delete");
    });

    it("rejects an invalid replacement before deleting an old version", async () => {
        const file = createFile("Team/report.md");
        const oldCustomId = await customIdForContent("Team/report.md", "old\n");
        const harness = createHarness({
            files: [file],
            markdown: () => "   \n",
            documents: [remoteDocument("old-id", oldCustomId)],
        });

        expect(await harness.operations.share(file)).toEqual({
            status: "failed",
            failed: 1,
            skipped: 0,
            reason: "invalid-input",
        });
        expect(harness.documents).toHaveLength(1);
        expect(harness.requests).toEqual([
            "GET /v1/capabilities",
            "GET /v1/documents",
        ]);
    });

    it("rejects a lone same-source document that lists learning for another memory", async () => {
        const file = createFile("Team/report.md");
        const oldCustomId = await customIdForContent("Team/report.md", "old\n");
        const harness = createHarness({
            files: [file],
            markdown: () => "current\n",
            documents: [
                {
                    ...remoteDocument("other-memory-id", oldCustomId),
                    learning: [{ memory_name: "Other", status: "succeeded" }],
                },
            ],
        });

        expect(await harness.operations.share(file)).toEqual({
            status: "failed",
            reason: "document-mismatch",
        });
        expect(harness.requests).toEqual([
            "GET /v1/capabilities",
            "GET /v1/documents",
        ]);
    });

    it.each([false, true])(
        "uploads before deleting only the old version in the server-selected memory (learning omitted: %p)",
        async omitAddLearning => {
            const file = createFile("Team/report.md");
            const oldCustomId = await customIdForContent("Team/report.md", "old\n");
            const harness = createHarness({
                files: [file],
                markdown: () => "current\n",
                documents: [
                    remoteDocument("first-library-id", oldCustomId, "Memory"),
                    remoteDocument("second-library-id", oldCustomId, "Other"),
                ],
                followWritesTo: true,
                omitAddLearning,
            });

            expect(await harness.operations.share(file)).toEqual({
                status: "accepted",
                removed: 1,
            });
            expect(harness.requests.filter(request => request.startsWith("POST "))).toEqual([
                "POST /v1/documents/add",
                "POST /v1/documents/second-library-id/delete",
            ]);
            if (omitAddLearning) {
                expect(harness.requests).toContain("GET /v1/documents/doc-3");
            }
            expect(harness.documents.map(document => document.id)).toEqual([
                "first-library-id",
                "doc-3",
            ]);
        },
    );

    it("keeps old versions when an accepted receipt cannot be verified", async () => {
        const file = createFile("Team/report.md");
        const oldCustomId = await customIdForContent("Team/report.md", "old\n");
        const harness = createHarness({
            files: [file],
            markdown: () => "current\n",
            documents: [
                remoteDocument("first-library-id", oldCustomId, "Memory"),
                remoteDocument("second-library-id", oldCustomId, "Other"),
            ],
            followWritesTo: true,
            omitAddLearning: true,
            fail: (method, route) => (
                method === "GET" && route === "/v1/documents/doc-3"
                    ? { status: 404 }
                    : undefined
            ),
        });

        expect(await harness.operations.share(file)).toEqual({
            status: "failed",
            failed: 1,
            skipped: 0,
            reason: "not-found",
        });
        expect(harness.requests.filter(request => request.endsWith("/delete"))).toEqual([]);
        expect(harness.documents.map(document => document.id)).toEqual([
            "first-library-id",
            "second-library-id",
            "doc-3",
        ]);
    });

    it("stops a batch without deleting old versions when the write target is required", async () => {
        const file = createFile("Team/report.md");
        const oldCustomId = await customIdForContent("Team/report.md", "old\n");
        const harness = createHarness({
            files: [file],
            markdown: () => "current\n",
            documents: [
                remoteDocument("first-library-id", oldCustomId, "Memory"),
                remoteDocument("second-library-id", oldCustomId, "Other"),
            ],
            followWritesTo: true,
            fail: (method, route) => (
                method === "POST" && route === "/v1/documents/add"
                    ? {
                        status: 422,
                        json: { error: { code: "write_target_required" } },
                    }
                    : undefined
            ),
        });
        harness.settings.directories = ["Team"];
        const batch = harness.operations.createBatch(() => true);
        const expected = {
            status: "failed",
            failed: 1,
            skipped: 0,
            reason: "write-target-required",
            stopBatch: true,
        } as const;

        expect(await batch.sync(file)).toEqual(expected);
        const requestCountAfterFirstSync = harness.requests.length;
        expect(await batch.sync(file)).toEqual(expected);
        expect(harness.requests).toHaveLength(requestCountAfterFirstSync);
        expect(harness.requests.filter(request => request.startsWith("POST ")))
            .toEqual(["POST /v1/documents/add"]);
        expect(harness.requests.filter(request => request.endsWith("/delete"))).toEqual([]);
        expect(harness.documents.map(document => document.id)).toEqual([
            "first-library-id",
            "second-library-id",
        ]);
    });

    it("replaces an old version only after detail verification and reports a gap when upload is unknown", async () => {
        const file = createFile("Team/report.md");
        let markdown = "new\n";
        const oldCustomId = await customIdForContent("Team/report.md", "old\n");
        let failAdd = true;
        const harness = createHarness({
            files: [file],
            markdown: () => markdown,
            documents: [remoteDocument("old-id", oldCustomId)],
            fail: (method, route) => method === "POST" && route === "/v1/documents/add"
                ? (failAdd ? { throw: true } : undefined) : undefined,
        });

        expect(await harness.operations.share(file)).toEqual({
            status: "unknown",
            removed: 1,
            unknown: 1,
            skipped: 0,
            gap: true,
            reason: "network",
            stopBatch: true,
        });
        expect(harness.documents).toEqual([]);
        expect(harness.requests).toEqual([
            "GET /v1/capabilities",
            "GET /v1/documents",
            "GET /v1/capabilities",
            "GET /v1/documents/old-id",
            "POST /v1/documents/old-id/delete",
            "GET /v1/capabilities",
            "POST /v1/documents/add",
        ]);

        failAdd = false;
        expect(await harness.operations.share(file)).toEqual({ status: "accepted" });
        expect(harness.bodies).toHaveLength(1);
        expect(harness.requests.filter(request => request === "POST /v1/documents/add"))
            .toHaveLength(2);
    });

    it("does not upload stale content after an issued delete has returned", async () => {
        const file = createFile("Team/report.md");
        let markdown = "new\n";
        const oldCustomId = await customIdForContent("Team/report.md", "old\n");
        const harness = createHarness({
            files: [file],
            markdown: () => markdown,
            documents: [remoteDocument("old-id", oldCustomId)],
            onRequest: (method, route) => {
                if (method === "POST" && route === "/v1/documents/old-id/delete") {
                    markdown = "changed while delete was in flight\n";
                }
            },
        });

        expect(await harness.operations.share(file)).toEqual({
            status: "stale",
            removed: 1,
            gap: true,
            reason: "file-changed",
        });
        expect(harness.requests).toEqual([
            "GET /v1/capabilities",
            "GET /v1/documents",
            "GET /v1/capabilities",
            "GET /v1/documents/old-id",
            "POST /v1/documents/old-id/delete",
            "GET /v1/capabilities",
        ]);
    });

    it("restores content A after updating the same source to B and back to A", async () => {
        const file = createFile("Team/report.md");
        const firstCustomId = await customIdForContent("Team/report.md", "A\n");
        const secondCustomId = await customIdForContent("Team/report.md", "B\n");
        let markdown = "A\n";
        const harness = createHarness({
            files: [file],
            markdown: () => markdown,
        });

        expect(await harness.operations.share(file)).toEqual({ status: "accepted" });
        markdown = "B\n";
        expect(await harness.operations.share(file)).toEqual({ status: "accepted", removed: 1 });
        markdown = "A\n";
        expect(await harness.operations.share(file)).toEqual({ status: "accepted", removed: 1 });

        expect(harness.bodies.map(body => body.custom_id))
            .toEqual([firstCustomId, secondCustomId, firstCustomId]);
        expect(harness.documents).toHaveLength(1);
        expect(harness.documents[0].custom_id).toBe(firstCustomId);
    });

    it("blocks remove while a directory still covers the path and makes confirmation wait outside the write channel", async () => {
        const removedFile = createFile("Team/remove.md");
        const sharedFile = createFile("Other/share.md");
        const coveredFile = createFile("Team/covered.md");
        const coveredCustomId = await customIdForContent("Team/covered.md", "covered\n");
        const removedCustomId = await customIdForContent("Team/remove.md", "remove\n");
        const harness = createHarness({
            files: [removedFile, sharedFile, coveredFile],
            markdown: file => file.path === "Team/remove.md" ? "remove\n"
                : file.path === "Team/covered.md" ? "covered\n" : "shared\n",
            documents: [
                remoteDocument("remove-id", removedCustomId),
                remoteDocument("covered-id", coveredCustomId),
            ],
        });
        harness.settings.directories = ["Team"];

        expect(await harness.operations.remove(coveredFile, jest.fn(async () => true)))
            .toEqual({ status: "covered", directories: ["Team"] });
        harness.settings.directories = [];

        const confirm = jest.fn(async (_preview: MembaseRemovePreview) => {
            await harness.operations.share(sharedFile);
            return true;
        });
        expect(await harness.operations.remove(removedFile, confirm)).toEqual({
            status: "removed",
            removed: 1,
        });
        expect(confirm).toHaveBeenCalledWith({
            memoryName: "Memory",
            path: "Team/remove.md",
            count: 1,
        });
        expect(harness.requests).toEqual([
            "GET /v1/capabilities",
            "GET /v1/documents",
            "GET /v1/documents/remove-id",
            "GET /v1/capabilities",
            "GET /v1/documents",
            "GET /v1/capabilities",
            "POST /v1/documents/add",
            "GET /v1/capabilities",
            "GET /v1/documents",
            "GET /v1/capabilities",
            "GET /v1/documents/remove-id",
            "POST /v1/documents/remove-id/delete",
        ]);
        expect(harness.documents.map(document => document.id)).toEqual(["covered-id", "doc-3"]);
    });

    it("rejects active remove when same-source documents span multiple memories", async () => {
        const file = createFile("Team/report.md");
        const oldCustomId = await customIdForContent("Team/report.md", "old\n");
        const confirm = jest.fn(async (_preview: MembaseRemovePreview) => true);
        const harness = createHarness({
            files: [file],
            markdown: () => "current\n",
            documents: [
                remoteDocument("memory-id", oldCustomId, "Memory"),
                remoteDocument("other-id", oldCustomId, "Other"),
            ],
            followWritesTo: true,
        });

        expect(await harness.operations.remove(file, confirm)).toEqual({
            status: "failed",
            reason: "memory-ambiguous",
        });
        expect(confirm).not.toHaveBeenCalled();
        expect(harness.requests.filter(request => request.endsWith("/delete"))).toEqual([]);
    });

    it("confirms and removes only a verified multi-memory scope", async () => {
        const file = createFile("Team/report.md");
        const olderCustomId = await customIdForContent("Team/report.md", "older\n");
        const oldCustomId = await customIdForContent("Team/report.md", "old\n");
        const confirm = jest.fn(async (_preview: MembaseRemovePreview) => true);
        const harness = createHarness({
            files: [file],
            markdown: () => "current\n",
            documents: [
                remoteDocument("older-id", olderCustomId, "Other"),
                remoteDocument("old-id", oldCustomId, "Other"),
            ],
            followWritesTo: true,
        });

        expect(await harness.operations.remove(file, confirm)).toEqual({
            status: "removed",
            removed: 2,
        });
        expect(confirm).toHaveBeenCalledWith({
            memoryName: "Other",
            path: "Team/report.md",
            count: 2,
        });
        expect(harness.requests.filter(request => request.endsWith("/delete"))).toEqual([
            "POST /v1/documents/old-id/delete",
            "POST /v1/documents/older-id/delete",
        ]);
        expect(harness.documents).toEqual([]);
    });

    it("does not replay a confirmed remove after the confirmed member set changes", async () => {
        const file = createFile("Team/report.md");
        const firstCustomId = await customIdForContent("Team/report.md", "first\n");
        const secondCustomId = await customIdForContent("Team/report.md", "second\n");
        const harness = createHarness({
            files: [file],
            markdown: () => "current\n",
            documents: [
                remoteDocument("first-id", firstCustomId),
                remoteDocument("second-id", secondCustomId),
            ],
        });
        const confirm = jest.fn(async (_preview: MembaseRemovePreview) => {
            harness.documents.splice(
                harness.documents.findIndex(document => document.id === "second-id"),
                1,
            );
            harness.documents.push(remoteDocument("third-id", secondCustomId));
            return true;
        });

        expect(await harness.operations.remove(file, confirm)).toEqual({
            status: "stale",
            reason: "confirmed-members-changed",
        });
        expect(confirm).toHaveBeenCalledWith({
            memoryName: "Memory",
            path: "Team/report.md",
            count: 2,
        });
        expect(harness.requests).toEqual([
            "GET /v1/capabilities",
            "GET /v1/documents",
            "GET /v1/documents/first-id",
            "GET /v1/documents/second-id",
            "GET /v1/capabilities",
            "GET /v1/documents",
        ]);
    });

    it("stops a confirmed remove when directory authorization is restored", async () => {
        const file = createFile("Team/report.md");
        const customId = await customIdForContent("Team/report.md", "content\n");
        const harness = createHarness({
            files: [file],
            markdown: () => "content\n",
            documents: [remoteDocument("remove-id", customId)],
        });

        expect(await harness.operations.remove(file, async () => {
            harness.settings.directories = ["Team"];
            return true;
        })).toEqual({ status: "stale", reason: "authorization-changed" });
        expect(harness.requests).toEqual([
            "GET /v1/capabilities",
            "GET /v1/documents",
            "GET /v1/documents/remove-id",
        ]);
    });

    it("treats a missing precheck detail as unknown and does not ask for confirmation", async () => {
        const file = createFile("Team/report.md");
        const customId = await customIdForContent("Team/report.md", "content\n");
        const confirm = jest.fn(async (_preview: MembaseRemovePreview) => true);
        const harness = createHarness({
            files: [file],
            markdown: () => "content\n",
            documents: [remoteDocument("missing-id", customId)],
            fail: (method, route) => method === "GET"
                && route === "/v1/documents/missing-id" ? { status: 404 } : undefined,
        });

        expect(await harness.operations.remove(file, confirm)).toEqual({
            status: "unknown",
            reason: "not-found",
            stopBatch: true,
        });
        expect(confirm).not.toHaveBeenCalled();
    });

    it("reports partial remove results and stops on extra confirmation", async () => {
        const file = createFile("Team/report.md");
        const firstCustomId = await customIdForContent("Team/report.md", "first\n");
        const secondCustomId = await customIdForContent("Team/report.md", "second\n");
        const thirdCustomId = await customIdForContent("Team/report.md", "third\n");
        const harness = createHarness({
            files: [file],
            markdown: () => "current\n",
            documents: [
                remoteDocument("first-id", firstCustomId),
                remoteDocument("second-id", secondCustomId),
                remoteDocument("third-id", thirdCustomId),
            ],
            fail: (method, route) => method === "POST"
                && route === "/v1/documents/second-id/delete" ? { status: 428 } : undefined,
        });

        expect(await harness.operations.remove(file, async () => true)).toEqual({
            status: "failed",
            removed: 1,
            failed: 1,
            skipped: 1,
            gap: true,
            reason: "confirmation-required",
            stopBatch: true,
        });
        expect(harness.documents.map(document => document.id)).toEqual(["second-id", "third-id"]);
        expect(harness.requests).toEqual([
            "GET /v1/capabilities",
            "GET /v1/documents",
            "GET /v1/documents/first-id",
            "GET /v1/documents/second-id",
            "GET /v1/documents/third-id",
            "GET /v1/capabilities",
            "GET /v1/documents",
            "GET /v1/capabilities",
            "GET /v1/documents/first-id",
            "POST /v1/documents/first-id/delete",
            "GET /v1/capabilities",
            "GET /v1/documents/second-id",
            "POST /v1/documents/second-id/delete",
        ]);
    });

    it("does not count an unissued delete after a detail GET times out", async () => {
        const file = createFile("Team/report.md");
        const firstCustomId = await customIdForContent("Team/report.md", "first\n");
        const secondCustomId = await customIdForContent("Team/report.md", "second\n");
        let failSecondDetail = false;
        const harness = createHarness({
            files: [file],
            markdown: () => "current\n",
            documents: [
                remoteDocument("first-id", firstCustomId),
                remoteDocument("second-id", secondCustomId),
            ],
            fail: (method, route) => failSecondDetail && method === "GET"
                && route === "/v1/documents/second-id" ? { throw: true } : undefined,
        });

        expect(await harness.operations.remove(file, async () => {
            failSecondDetail = true;
            return true;
        })).toEqual({
            status: "failed",
            removed: 1,
            failed: 1,
            skipped: 0,
            gap: true,
            reason: "network",
            stopBatch: true,
        });
        expect(harness.requests).not.toContain("POST /v1/documents/second-id/delete");
    });

    it("rechecks authorization after the final source read and counts unexecuted members", async () => {
        const file = createFile("Team/report.md");
        const firstCustomId = await customIdForContent("Team/report.md", "first\n");
        const secondCustomId = await customIdForContent("Team/report.md", "second\n");
        const thirdCustomId = await customIdForContent("Team/report.md", "third\n");
        let reads = 0;
        let harness!: ReturnType<typeof createHarness>;
        harness = createHarness({
            files: [file],
            markdown: () => "current\n",
            documents: [
                remoteDocument("first-id", firstCustomId),
                remoteDocument("second-id", secondCustomId),
                remoteDocument("third-id", thirdCustomId),
            ],
            beforeRead: () => {
                reads += 1;
                if (reads === 3) harness.settings.directories = ["Team"];
            },
        });

        expect(await harness.operations.remove(file, async () => true)).toEqual({
            status: "stale",
            reason: "authorization-changed",
            removed: 1,
            skipped: 2,
            gap: true,
        });
        expect(harness.requests).not.toContain("POST /v1/documents/second-id/delete");
    });

    it("does not issue a write after background starts during the final source read", async () => {
        const file = createFile("Team/report.md");
        const firstCustomId = await customIdForContent("Team/report.md", "first\n");
        const secondCustomId = await customIdForContent("Team/report.md", "second\n");
        let reads = 0;
        let harness!: ReturnType<typeof createHarness>;
        harness = createHarness({
            files: [file],
            markdown: () => "current\n",
            documents: [
                remoteDocument("first-id", firstCustomId),
                remoteDocument("second-id", secondCustomId),
            ],
            beforeRead: () => {
                reads += 1;
                if (reads === 3) harness.deactivate();
            },
        });

        expect(await harness.operations.remove(file, async () => true)).toEqual({
            status: "cancelled",
            reason: "inactive",
            removed: 1,
            skipped: 1,
            gap: true,
        });
        expect(harness.requests).not.toContain("POST /v1/documents/second-id/delete");
    });

    it("does not stop the whole batch for one document mismatch", async () => {
        const files = [createFile("Batch/one.md"), createFile("Batch/two.md")];
        const identities = await Promise.all(files.map(async (file, index) => ({
            file,
            customId: await customIdForContent(file.path, `old-${index}\n`),
        })));
        const harness = createHarness({
            files,
            markdown: file => `current-${files.findIndex(item => item === file)}\n`,
            documents: identities.map((item, index) => (
                remoteDocument(`mismatch-${index}`, item.customId)
            )),
            onRequest: (method, route) => {
                if (method === "GET" && route === "/v1/documents/mismatch-0") {
                    harness.documents[0].learning = [
                        { memory_name: "Other", status: "succeeded" },
                    ];
                }
            },
        });
        harness.settings.directories = ["Batch"];
        const batch = harness.operations.createBatch(() => true);

        expect(await batch.sync(files[0])).toEqual({
            status: "failed",
            failed: 1,
            skipped: 0,
            reason: "document-mismatch",
        });
        expect(await batch.sync(files[1])).toEqual({ status: "accepted", removed: 1 });
    });

    it("does not stop the whole batch for a single-source detail miss or upload rejection", async () => {
        const files = [
            createFile("Batch/missing.md"),
            createFile("Batch/rejected.md"),
            createFile("Batch/precheck.md"),
        ];
        const missingCustomId = await customIdForContent("Batch/missing.md", "old\n");
        let rejectedUploads = 1;
        let capabilityRequests = 0;
        const harness = createHarness({
            files,
            markdown: file => `current-${files.findIndex(item => item === file)}\n`,
            documents: [remoteDocument("missing-detail", missingCustomId)],
            onRequest: (method, route) => {
                if (method === "GET" && route === "/v1/capabilities") capabilityRequests += 1;
            },
            fail: (method, route) => {
                if (method === "GET" && route === "/v1/documents/missing-detail") {
                    return { status: 404 };
                }
                if (method === "POST" && route === "/v1/documents/add" && rejectedUploads > 0) {
                    rejectedUploads -= 1;
                    return { status: 422 };
                }
                if (method === "GET" && route === "/v1/capabilities" && capabilityRequests === 4) {
                    return { status: 422 };
                }
                return undefined;
            },
        });
        harness.settings.directories = ["Batch"];
        const batch = harness.operations.createBatch(() => true);

        expect(await batch.sync(files[0])).toEqual({
            status: "failed",
            failed: 1,
            skipped: 0,
            reason: "not-found",
        });
        expect(await batch.sync(files[1])).toEqual({
            status: "failed",
            failed: 1,
            skipped: 0,
            reason: "http",
        });
        expect(await batch.sync(files[2])).toEqual({
            status: "failed",
            failed: 1,
            skipped: 0,
            reason: "http",
            stopBatch: true,
        });
        expect(harness.requests.filter(request => request.endsWith("/delete"))).toEqual([]);
        expect(harness.bodies.map(body => body.title)).toEqual([]);
    });

    it("reuses one batch inventory and refreshes it after a manual insertion", async () => {
        const files = [
            createFile("Batch/one.md"),
            createFile("Batch/two.md"),
            createFile("Manual/three.md"),
            createFile("Batch/four.md"),
        ];
        const identities = await Promise.all(files.map(async (file, index) => ({
            file,
            customId: await customIdForContent(file.path, `content-${index}\n`),
        })));
        const harness = createHarness({
            files,
            markdown: file => `content-${files.findIndex(item => item === file)}\n`,
            documents: identities
                .map((item, index) => remoteDocument(`batch-${index}`, item.customId))
                .filter((_, index) => index !== 2),
        });
        harness.settings.directories = ["Batch"];
        const batch = harness.operations.createBatch(() => true);

        expect(await batch.sync(files[0])).toEqual({ status: "unchanged" });
        expect(await batch.sync(files[1])).toEqual({ status: "unchanged" });
        expect(await harness.operations.share(files[2])).toEqual({ status: "accepted" });
        expect(await batch.sync(files[3])).toEqual({ status: "unchanged" });

        expect(harness.requests.filter(request => request === "GET /v1/documents")).toHaveLength(3);
        expect(harness.bodies).toHaveLength(1);
    });

    it("refreshes the inventory after a cancelled batch sync resumes", async () => {
        const file = createFile("Team/report.md");
        const oldCustomId = await customIdForContent("Team/report.md", "old\n");
        let current = true;
        let sawFirstInventory = false;
        const harness = createHarness({
            files: [file],
            markdown: () => "current\n",
            documents: [remoteDocument("old-id", oldCustomId)],
            onRequest: (method, route) => {
                if (method === "GET" && route === "/v1/documents" && !sawFirstInventory) {
                    sawFirstInventory = true;
                    current = false;
                }
            },
        });
        harness.settings.directories = ["Team"];
        const batch = harness.operations.createBatch(() => current);

        expect(await batch.sync(file)).toEqual({
            status: "cancelled",
            reason: "batch-stopped",
            skipped: 1,
        });
        current = true;
        expect(await batch.sync(file)).toEqual({ status: "accepted", removed: 1 });
        expect(harness.requests.filter(request => request === "GET /v1/documents"))
            .toHaveLength(2);
    });

    it("uploads two new batch files against one inventory", async () => {
        const files = [createFile("Batch/one.md"), createFile("Batch/two.md")];
        const harness = createHarness({
            files,
            markdown: file => `content-${files.findIndex(item => item === file)}\n`,
        });
        harness.settings.directories = ["Batch"];
        const batch = harness.operations.createBatch(() => true);

        expect(await batch.sync(files[0])).toEqual({ status: "accepted" });
        expect(await batch.sync(files[1])).toEqual({ status: "accepted" });
        expect(harness.requests.filter(request => request === "GET /v1/documents")).toHaveLength(1);
        expect(harness.bodies.map(body => body.title)).toEqual(["one.md", "two.md"]);
    });

    it("marks a blocked batch once and does not repeat the failed inventory request", async () => {
        const file = createFile("Team/report.md");
        const harness = createHarness({
            files: [file],
            markdown: () => "content\n",
            fail: (method, route) => method === "GET" && route === "/v1/documents"
                ? { status: 429, headers: { "Retry-After": "60" } } : undefined,
        });
        harness.settings.directories = ["Team"];
        const batch = harness.operations.createBatch(() => true);

        expect(await batch.sync(file)).toEqual({
            status: "failed",
            reason: "rate-limited",
            stopBatch: true,
        });
        expect(await batch.sync(file)).toEqual({
            status: "failed",
            reason: "rate-limited",
            stopBatch: true,
        });
        expect(await harness.operations.createBatch(() => true).sync(file)).toEqual({
            status: "failed",
            reason: "rate-limited",
            stopBatch: true,
        });
        expect(harness.requests).toEqual([
            "GET /v1/capabilities",
            "GET /v1/documents",
        ]);
    });

    it("blocks a later batch after a rate-limited upload receives Retry-After", async () => {
        const file = createFile("Team/report.md");
        const harness = createHarness({
            files: [file],
            markdown: () => "content\n",
            fail: (method, route) => method === "POST" && route === "/v1/documents/add"
                ? { status: 429, headers: { "Retry-After": "60" } } : undefined,
        });
        harness.settings.directories = ["Team"];

        expect(await harness.operations.share(file)).toEqual({
            status: "failed",
            failed: 1,
            skipped: 0,
            reason: "rate-limited",
            stopBatch: true,
        });
        expect(await harness.operations.createBatch(() => true).sync(file)).toEqual({
            status: "failed",
            reason: "rate-limited",
            stopBatch: true,
        });
        expect(harness.requests).toEqual([
            "GET /v1/capabilities",
            "GET /v1/documents",
            "GET /v1/capabilities",
            "POST /v1/documents/add",
        ]);
    });

    it("does not cover a rebuilt file that only shares a removed directory name", async () => {
        const file = createFile("Team");
        const harness = createHarness({
            files: [file],
            markdown: () => "content\n",
        });
        harness.settings.directories = ["Team"];
        const batch = harness.operations.createBatch(() => true);

        expect(await batch.sync(file)).toEqual({ status: "stale", reason: "unauthorized" });
        expect(harness.requests).toEqual([]);
    });
});
