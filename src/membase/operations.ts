import type { TFile } from "obsidian";

import {
    MembaseClient,
    MembaseClientError,
    validateMembaseUpload,
    type MembaseDocument,
    type MembaseLearningScope,
    type MembaseRequest,
    type MembaseRequestGate,
} from "./client";
import {
    MembaseSettingsError,
    type MembaseCredentialSnapshot,
    type MembaseSettings,
} from "./settings";
import {
    createMembaseSourceSnapshot,
    isMembasePathInAuthorizedDirectory,
    parseMembaseCustomId,
    verifyMembaseSourceSnapshot,
    type MembaseEditorView,
    type MembaseSourceHost,
    type MembaseSourceSnapshot,
} from "./source";

type MembaseOperationsSettings = Pick<
    MembaseSettings,
    "getRevision" | "getCredentialSnapshot" | "setDirectories"
>;

export interface MembaseOperationsInput {
    readonly host: MembaseSourceHost;
    readonly settings: MembaseOperationsSettings;
    readonly isActive: () => boolean;
    readonly request?: MembaseRequest;
}

export type MembaseResult = {
    status: "accepted" | "unchanged" | "removed" | "not-found" | "covered" | "cancelled"
        | "stale" | "pending" | "failed" | "unknown";
    directories?: string[];
    removed?: number;
    unknown?: number;
    skipped?: number;
    failed?: number;
    gap?: boolean;
    reason?: string;
    stopBatch?: boolean;
};

export interface MembaseRemovePreview {
    readonly memoryName: string;
    readonly path: string;
    readonly count: number;
}

export interface MembaseOperationBatch {
    sync(file: TFile): Promise<MembaseResult>;
}

interface OperationContext {
    readonly revision: number;
    readonly apiKey: string;
    readonly memoryName: string | null;
    readonly directories: readonly string[] | null;
    readonly isCurrent?: () => boolean;
    readonly snapshot?: MembaseSourceSnapshot;
    readonly gateFailure: { reason?: GateFailureReason };
}

interface ConfirmedMembaseDocument {
    readonly id: string;
    readonly customId: string;
}

type MembaseFileDocument = MembaseDocument & {
    readonly kind: "file";
    readonly customId: string;
};

interface BatchState {
    documents: MembaseDocument[] | null;
    remoteFactRevision: number | null;
    inventoryTarget: string | null;
    blockedResult: MembaseResult | null;
}

type GateFailureReason =
    | "inactive" | "batch-stopped" | "authorization" | "file" | "rate-limited";

class OperationGateError extends Error {
    constructor(readonly reason: GateFailureReason) {
        super(reason);
    }
}

const BATCH_STOP_CODES = new Set([
    "unauthorized",
    "rate-limited",
    "invalid-capabilities",
    "incomplete-response",
    "invalid-response",
    "confirmation-required",
    "not-found",
    "network",
    "http",
    "write-target-required",
]);

function sameDirectories(left: readonly string[], right: readonly string[]): boolean {
    return left.length === right.length
        && left.every((directory, index) => directory === right[index]);
}

function sameMemory(
    credential: MembaseCredentialSnapshot,
    memoryName: string | null,
): boolean {
    const configuredMemory = credential.settings.memory;
    if (configuredMemory === null) return memoryName === null;
    return memoryName !== null
        && configuredMemory.name === memoryName
        && configuredMemory.kind === "text";
}

function targetKey(credential: MembaseCredentialSnapshot): string {
    const memoryName = credential.settings.memory?.name ?? null;
    return JSON.stringify([
        credential.settings.secretReference,
        memoryName,
    ]);
}

function uniqueMemoryName(
    learning: readonly MembaseLearningScope[] | undefined,
): string | null {
    return learning?.length === 1 ? learning[0].memoryName : null;
}

function sourceKey(identity: MembaseSourceSnapshot["identity"]): string {
    return `${identity.pathHash}\u0000${identity.vaultHash}`;
}

function sortedDocuments<T extends MembaseDocument>(documents: readonly T[]): T[] {
    return [...documents].sort((left, right) => left.id.localeCompare(right.id));
}

function sameConfirmedDocuments(
    left: readonly ConfirmedMembaseDocument[],
    right: readonly ConfirmedMembaseDocument[],
): boolean {
    if (left.length !== right.length) return false;
    const leftSorted = [...left].sort((a, b) => a.id.localeCompare(b.id));
    const rightSorted = [...right].sort((a, b) => a.id.localeCompare(b.id));
    return leftSorted.every((document, index) => (
        document.id === rightSorted[index].id
        && document.customId === rightSorted[index].customId
    ));
}

/** Owns the single serial write channel and all Membase side effects. */
export class MembaseOperations {
    private readonly host: MembaseSourceHost;
    private readonly settings: MembaseOperationsSettings;
    private readonly isActive: () => boolean;
    private readonly request: MembaseRequest | undefined;
    private writeQueue: Promise<void> = Promise.resolve();
    private remoteFactRevision = 0;
    private rateLimitedUntil = 0;
    private readonly pendingSubmissions = new Map<string, Map<string, string>>();

    constructor(input: MembaseOperationsInput) {
        this.host = input.host;
        this.settings = input.settings;
        this.isActive = input.isActive;
        this.request = input.request;
    }

    async share(file: TFile, editorView?: MembaseEditorView): Promise<MembaseResult> {
        if (!this.isActive()) return { status: "cancelled", reason: "inactive" };

        const snapshotPromise = createMembaseSourceSnapshot({
            file,
            host: this.host,
            authorization: { kind: "manual" },
            editorView,
        });
        let credential: MembaseCredentialSnapshot;
        let snapshotResult: Awaited<ReturnType<typeof createMembaseSourceSnapshot>>;
        try {
            [snapshotResult, credential] = await Promise.all([
                snapshotPromise,
                this.settings.getCredentialSnapshot(),
            ]);
        } catch (error) {
            return this.settingsFailure(error);
        }
        if (!snapshotResult.ok) {
            return { status: "failed", reason: snapshotResult.reason };
        }

        return this.runExclusive(async () => this.updateSnapshot({
            snapshot: snapshotResult.snapshot,
            credential,
            directories: null,
            documents: null,
            onMutated: () => {
                this.remoteFactRevision += 1;
            },
        }));
    }

    async remove(
        file: TFile,
        confirm: (preview: MembaseRemovePreview) => Promise<boolean>,
    ): Promise<MembaseResult> {
        if (!this.isActive()) return { status: "cancelled", reason: "inactive" };

        const snapshotPromise = createMembaseSourceSnapshot({
            file,
            host: this.host,
            authorization: { kind: "manual" },
        });
        let credential: MembaseCredentialSnapshot;
        let snapshotResult: Awaited<ReturnType<typeof createMembaseSourceSnapshot>>;
        try {
            [snapshotResult, credential] = await Promise.all([
                snapshotPromise,
                this.settings.getCredentialSnapshot(),
            ]);
        } catch (error) {
            return this.settingsFailure(error);
        }
        if (!snapshotResult.ok) {
            return { status: "failed", reason: snapshotResult.reason };
        }
        const snapshot = snapshotResult.snapshot;

        const coveringDirectories = credential.settings.directories.filter(directory => (
            isMembasePathInAuthorizedDirectory(snapshot.identity.path, [directory])
        ));
        if (coveringDirectories.length > 0) {
            return { status: "covered", directories: coveringDirectories };
        }

        const context = this.createContext({
            credential,
            directories: credential.settings.directories,
            snapshot,
        });
        const gate = this.createGate(context);
        const client = this.createClient(credential);
        const fixedName = credential.settings.memory?.name ?? null;

        let candidates: MembaseFileDocument[] | null = [];
        let documents: MembaseDocument[];
        let verifyingDetails = false;
        let previewMemoryName: string | null = null;
        try {
            await this.verifyTarget(client, credential, gate);
            documents = await client.listDocuments(gate);
            this.clearVerifiedPendingSubmissions(documents, credential);
            if (this.hasPendingSubmission(credential, snapshot.identity)) {
                return { status: "pending", reason: "pending-submission" };
            }
            candidates = this.getSourceDocuments(
                documents,
                snapshot.identity,
                fixedName,
            );
            if (candidates === null) {
                return { status: "failed", reason: "document-mismatch" };
            }
            if (candidates.length === 0) return { status: "not-found" };

            verifyingDetails = true;
            const memoryNames = new Set<string>();
            for (const document of sortedDocuments(candidates)) {
                const detail = await client.getDocument(document.id, {
                    customId: document.customId,
                    memoryName: fixedName,
                }, gate);
                const memoryName = uniqueMemoryName(detail.learning);
                if (memoryName === null) {
                    return { status: "failed", reason: "document-mismatch" };
                }
                previewMemoryName = memoryName;
                memoryNames.add(memoryName);
            }
            if (fixedName === null && memoryNames.size !== 1) {
                return { status: "failed", reason: "memory-ambiguous" };
            }
        } catch (error) {
            return this.requestFailure(error, context, verifyingDetails);
        }
        if (previewMemoryName === null) {
            return { status: "failed", reason: "document-mismatch" };
        }

        const confirmed = sortedDocuments(candidates).map(document => ({
            id: document.id,
            customId: document.customId,
        }));
        let confirmedByUser: boolean;
        try {
            confirmedByUser = await confirm({
                memoryName: previewMemoryName,
                path: snapshot.identity.path,
                count: confirmed.length,
            });
        } catch {
            return { status: "failed", reason: "confirmation-failed" };
        }
        if (!confirmedByUser) return { status: "cancelled", reason: "user-cancelled" };

        return this.runExclusive(async () => this.removeConfirmedDocuments({
            snapshot,
            credential,
            memoryName: previewMemoryName,
            directories: credential.settings.directories,
            confirmed,
        }));
    }

    createBatch(isCurrent: () => boolean): MembaseOperationBatch {
        const batch: BatchState = {
            documents: null,
            remoteFactRevision: null,
            inventoryTarget: null,
            blockedResult: null,
        };

        return {
            sync: async (file: TFile) => {
                if (!this.isActive() || !isCurrent()) {
                    return { status: "cancelled", reason: this.isActive() ? "batch-stopped" : "inactive" };
                }

                let credential: MembaseCredentialSnapshot;
                try {
                    credential = await this.settings.getCredentialSnapshot();
                } catch (error) {
                    return this.settingsFailure(error);
                }

                const snapshot = await createMembaseSourceSnapshot({
                    file,
                    host: this.host,
                    authorization: {
                        kind: "directory",
                        directories: credential.settings.directories,
                    },
                });
                if (!snapshot.ok) {
                    return {
                        status: snapshot.reason === "unauthorized" ? "stale" : "failed",
                        reason: snapshot.reason,
                    };
                }

                return this.runExclusive(async () => {
                    if (!this.isActive() || !isCurrent()) {
                        return {
                            status: "cancelled",
                            reason: this.isActive() ? "batch-stopped" : "inactive",
                        };
                    }
                    if (batch.blockedResult !== null) return batch.blockedResult;

                    const inventoryTarget = targetKey(credential);

                    const context = this.createContext({
                        credential,
                        directories: credential.settings.directories,
                        snapshot: snapshot.snapshot,
                        isCurrent,
                    });
                    const gate = this.createGate(context);
                    const client = this.createClient(credential);

                    if (batch.documents === null
                        || batch.inventoryTarget !== inventoryTarget
                        || batch.remoteFactRevision !== this.remoteFactRevision) {
                        try {
                            await this.verifyTarget(client, credential, gate);
                            batch.documents = await client.listDocuments(gate);
                            this.clearVerifiedPendingSubmissions(batch.documents, credential);
                            batch.remoteFactRevision = this.remoteFactRevision;
                            batch.inventoryTarget = inventoryTarget;
                        } catch (error) {
                            const result = this.requestFailure(error, context);
                            if (result.stopBatch === true) {
                                batch.blockedResult = result;
                                return result;
                            }
                            return result;
                        }
                    }

                    const result = await this.updateSnapshot({
                        snapshot: snapshot.snapshot,
                        credential,
                        directories: credential.settings.directories,
                        documents: batch.documents,
                        isCurrent,
                        onMutated: () => {
                            this.remoteFactRevision += 1;
                            batch.remoteFactRevision = this.remoteFactRevision;
                        },
                    });
                    if (result.status === "cancelled"
                        || (result.status === "stale" && result.reason === "authorization-changed")) {
                        batch.documents = null;
                    }
                    if (result.stopBatch === true) batch.blockedResult = result;
                    return result;
                });
            },
        };
    }

    private async runExclusive<T>(action: () => Promise<T>): Promise<T> {
        const previous = this.writeQueue;
        let release: () => void = () => undefined;
        this.writeQueue = new Promise<void>(resolve => {
            release = resolve;
        });
        await previous;
        try {
            return await action();
        } finally {
            release();
        }
    }

    private createContext(input: {
        readonly credential: MembaseCredentialSnapshot;
        readonly directories: readonly string[] | null;
        readonly snapshot?: MembaseSourceSnapshot;
        readonly isCurrent?: () => boolean;
    }): OperationContext {
        return {
            revision: input.credential.revision,
            apiKey: input.credential.apiKey,
            memoryName: input.credential.settings.memory?.name ?? null,
            directories: input.directories,
            snapshot: input.snapshot,
            isCurrent: input.isCurrent,
            gateFailure: {},
        };
    }

    private createGate(
        context: OperationContext,
        options: {
            readonly verifySource?: boolean;
            readonly onAuthorized?: () => void;
        } = {},
    ): MembaseRequestGate {
        return {
            beforeRequest: async () => {
                context.gateFailure.reason = undefined;
                this.assertLifecycle(context);

                if (options.verifySource === true && context.snapshot !== undefined) {
                    const sourceCurrent = await verifyMembaseSourceSnapshot(
                        context.snapshot,
                        this.host,
                    );
                    if (!sourceCurrent) this.rejectGate(context, "file");

                    this.assertLifecycle(context);
                }

                await this.assertCredential(context);
                this.assertLifecycle(context);
                if (Date.now() < this.rateLimitedUntil) {
                    this.rejectGate(context, "rate-limited");
                }
                options.onAuthorized?.();
            },
        };
    }

    private assertLifecycle(context: OperationContext): void {
        if (!this.isActive()) this.rejectGate(context, "inactive");
        if (context.isCurrent !== undefined && !context.isCurrent()) {
            this.rejectGate(context, "batch-stopped");
        }
        if (this.settings.getRevision() !== context.revision) {
            this.rejectGate(context, "authorization");
        }
    }

    private async assertCredential(context: OperationContext): Promise<void> {
        let credential: MembaseCredentialSnapshot;
        try {
            credential = await this.settings.getCredentialSnapshot(context.revision);
            if (credential.apiKey !== context.apiKey
                || !sameMemory(credential, context.memoryName)) {
                this.rejectGate(context, "authorization");
            }
            if (context.directories !== null
                && !sameDirectories(credential.settings.directories, context.directories)) {
                this.rejectGate(context, "authorization");
            }
        } catch {
            this.rejectGate(context, "authorization");
        }
    }

    private rejectGate(context: OperationContext, reason: GateFailureReason): never {
        context.gateFailure.reason = reason;
        throw new OperationGateError(reason);
    }

    private createClient(credential: MembaseCredentialSnapshot): MembaseClient {
        return new MembaseClient({
            apiKey: credential.apiKey,
            request: this.request,
        });
    }

    private async verifyTarget(
        client: MembaseClient,
        credential: MembaseCredentialSnapshot,
        gate: MembaseRequestGate,
    ): Promise<void> {
        const capabilities = await client.capabilities(gate);
        const memoryName = credential.settings.memory?.name ?? null;
        if (memoryName === null) return;
        if (!sameMemory(credential, capabilities.memory?.name ?? null)) {
            throw new MembaseClientError("invalid-capabilities", "failed");
        }
    }

    private getSourceDocuments(
        documents: readonly MembaseDocument[],
        identity: MembaseSourceSnapshot["identity"],
        memoryName: string | null,
    ): MembaseFileDocument[] | null {
        const candidates = documents.filter((document): document is MembaseFileDocument => {
            if (document.kind !== "file" || document.customId === null) return false;
            const parsed = parseMembaseCustomId(document.customId);
            if (parsed === null) return false;
            if (parsed.pathHash !== identity.pathHash
                || parsed.vaultHash !== identity.vaultHash) return false;
            return true;
        });
        if (memoryName !== null && candidates.some(document => (
            document.learning !== undefined
            && (document.learning.length !== 1
                || document.learning[0].memoryName !== memoryName)
        ))) return null;
        return candidates;
    }

    private async updateSnapshot(input: {
        readonly snapshot: MembaseSourceSnapshot;
        readonly credential: MembaseCredentialSnapshot;
        readonly directories: readonly string[] | null;
        readonly documents: MembaseDocument[] | null;
        readonly isCurrent?: () => boolean;
        readonly onMutated?: () => void;
    }): Promise<MembaseResult> {
        const context = this.createContext({
            credential: input.credential,
            directories: input.directories,
            snapshot: input.snapshot,
            isCurrent: input.isCurrent,
        });
        const readGate = this.createGate(context);
        const deleteAttempt = { issued: false };
        const deleteGate = this.createGate(context, {
            verifySource: true,
            onAuthorized: () => {
                deleteAttempt.issued = true;
            },
        });
        const uploadAttempt = { issued: false };
        const uploadGate = this.createGate(context, {
            verifySource: true,
            onAuthorized: () => {
                uploadAttempt.issued = true;
            },
        });
        const client = this.createClient(input.credential);
        const upload = {
            title: input.snapshot.identity.title,
            content: input.snapshot.markdown,
            customId: input.snapshot.identity.customId,
        };
        const fixedName = input.credential.settings.memory?.name ?? null;

        let documents: MembaseDocument[];
        if (input.documents === null) {
            try {
                await this.verifyTarget(client, input.credential, readGate);
                documents = await client.listDocuments(readGate);
                this.clearVerifiedPendingSubmissions(documents, input.credential);
            } catch (error) {
                return this.requestFailure(error, context);
            }
        } else {
            documents = input.documents;
        }
        if (this.hasPendingSubmission(input.credential, input.snapshot.identity)) {
            return { status: "pending", reason: "pending-submission" };
        }

        const sourceDocuments = this.getSourceDocuments(
            documents,
            input.snapshot.identity,
            fixedName,
        );
        if (sourceDocuments === null) {
            return { status: "failed", reason: "document-mismatch" };
        }
        const candidates = sortedDocuments(sourceDocuments);
        const current = candidates.filter(document => (
            document.customId === input.snapshot.identity.customId
        ));
        if (fixedName === null && current.length > 0) return { status: "unchanged" };

        let removed = 0;
        let failureCounts = { removed: 0, skipped: 0, gap: false };
        let writeIssued = false;
        let failureStage: "upload" | "detail" | "delete" = "upload";
        const send = async (): Promise<Awaited<ReturnType<MembaseClient["addDocument"]>>> => {
            uploadAttempt.issued = false;
            failureStage = "upload";
            try {
                await this.verifyTarget(client, input.credential, readGate);
                const receipt = await client.addDocument(upload, uploadGate);
                this.recordPendingSubmission(input.credential, input.snapshot.identity);
                input.onMutated?.();
                return receipt;
            } catch (error) {
                writeIssued = uploadAttempt.issued;
                throw error;
            }
        };
        const deleteDocuments = async (
            removals: readonly MembaseFileDocument[],
            memoryName: string,
        ): Promise<void> => {
            for (const [index, document] of removals.entries()) {
                deleteAttempt.issued = false;
                writeIssued = false;
                failureStage = "delete";
                try {
                    await this.deleteVerifiedDocument(
                        client,
                        document,
                        input.credential,
                        memoryName,
                        readGate,
                        deleteGate,
                    );
                } catch (error) {
                    if (fixedName === null
                        && document.learning === undefined
                        && error instanceof MembaseClientError
                        && error.code === "document-mismatch") {
                        continue;
                    }
                    writeIssued = deleteAttempt.issued;
                    failureCounts = {
                        removed,
                        skipped: error instanceof MembaseClientError
                            && error.code === "gate-rejected"
                            ? removals.length - index
                            : removals.length - index - 1,
                        gap: fixedName !== null && current.length === 0 && removed > 0,
                    };
                    throw error;
                }
                input.onMutated?.();
                this.removeDocument(documents, document.id);
                removed += 1;
            }
            failureCounts = {
                removed,
                skipped: 0,
                gap: fixedName !== null && current.length === 0 && removed > 0,
            };
        };

        try {
            validateMembaseUpload(upload);
            if (fixedName === null) {
                const receipt = await send();
                const status = receipt.id === null ? "pending" : "accepted";
                if (receipt.id === null || candidates.length === 0) return { status };

                let targetMemory = uniqueMemoryName(receipt.learning);
                if (targetMemory === null) {
                    if (receipt.learning !== undefined && receipt.learning.length > 1) {
                        return { status };
                    }
                    failureStage = "detail";
                    writeIssued = false;
                    try {
                        const detail = await client.getDocument(receipt.id, {
                            customId: input.snapshot.identity.customId,
                            memoryName: null,
                        }, readGate);
                        targetMemory = uniqueMemoryName(detail.learning);
                    } catch (error) {
                        failureCounts = { removed: 0, skipped: 0, gap: false };
                        throw error;
                    }
                }
                if (targetMemory === null) {
                    return {
                        status: "failed",
                        reason: "document-mismatch",
                        failed: 1,
                        skipped: 0,
                    };
                }

                const removals = candidates.filter(document => (
                    document.learning === undefined
                    || (document.learning.length === 1
                        && document.learning[0].memoryName === targetMemory)
                ));
                await deleteDocuments(removals, targetMemory);
                return removed > 0 ? { status: "accepted", removed } : { status: "accepted" };
            }

            const removals = current.length > 0
                ? candidates.filter(document => document !== current[0])
                : candidates;
            await deleteDocuments(removals, fixedName);
            if (current.length > 0) {
                return removed > 0 ? { status: "unchanged", removed } : { status: "unchanged" };
            }

            const receipt = await send();
            const status = receipt.id === null ? "pending" : "accepted";
            return removed > 0 ? { status, removed } : { status };
        } catch (error) {
            if (this.isUnknownMutation(error, writeIssued)) {
                input.onMutated?.();
                if (error instanceof MembaseClientError && error.status === 202) {
                    this.recordPendingSubmission(input.credential, input.snapshot.identity);
                }
            }
            return this.mutationFailure(
                error,
                context,
                failureCounts,
                writeIssued,
                failureStage === "upload"
                    ? !(writeIssued && this.isSingleSourceUploadError(error))
                    : !this.isSingleSourceDetailError(error),
            );
        }
    }

    private async deleteVerifiedDocument(
        client: MembaseClient,
        document: MembaseFileDocument,
        credential: MembaseCredentialSnapshot,
        memoryName: string,
        readGate: MembaseRequestGate,
        writeGate: MembaseRequestGate,
    ): Promise<void> {
        await this.verifyTarget(client, credential, readGate);
        await client.getDocument(document.id, {
            customId: document.customId,
            memoryName,
        }, readGate);
        await client.deleteDocument(document.id, writeGate);
    }

    private async removeConfirmedDocuments(input: {
        readonly snapshot: MembaseSourceSnapshot;
        readonly credential: MembaseCredentialSnapshot;
        readonly memoryName: string;
        readonly directories: readonly string[];
        readonly confirmed: readonly ConfirmedMembaseDocument[];
    }): Promise<MembaseResult> {
        const context = this.createContext({
            credential: input.credential,
            directories: input.directories,
            snapshot: input.snapshot,
        });
        const readGate = this.createGate(context);
        const deleteAttempt = { issued: false };
        const deleteGate = this.createGate(context, {
            verifySource: true,
            onAuthorized: () => {
                deleteAttempt.issued = true;
            },
        });
        const client = this.createClient(input.credential);

        let documents: MembaseDocument[];
        try {
            await this.verifyTarget(client, input.credential, readGate);
            documents = await client.listDocuments(readGate);
        } catch (error) {
            return this.requestFailure(error, context);
        }
        this.clearVerifiedPendingSubmissions(documents, input.credential);
        if (this.hasPendingSubmission(input.credential, input.snapshot.identity)) {
            return { status: "pending", reason: "pending-submission" };
        }

        const candidates = this.getSourceDocuments(
            documents,
            input.snapshot.identity,
            input.memoryName,
        );
        if (candidates === null) {
            return { status: "failed", reason: "document-mismatch" };
        }
        const current = candidates.map(document => ({
            id: document.id,
            customId: document.customId,
        }));
        if (!sameConfirmedDocuments(input.confirmed, current)) {
            return { status: "stale", reason: "confirmed-members-changed" };
        }

        if (input.credential.settings.memory?.name == null) {
            try {
                for (const document of sortedDocuments(candidates)) {
                    await client.getDocument(document.id, {
                        customId: document.customId,
                        memoryName: input.memoryName,
                    }, readGate);
                }
            } catch (error) {
                return this.requestFailure(error, context);
            }
        }

        let removed = 0;
        for (const document of sortedDocuments(candidates)) {
            deleteAttempt.issued = false;
            try {
                await this.deleteVerifiedDocument(
                    client,
                    document,
                    input.credential,
                    input.memoryName,
                    readGate,
                    deleteGate,
                );
            } catch (error) {
                if (this.isUnknownMutation(error, deleteAttempt.issued)) {
                    this.remoteFactRevision += 1;
                }
                return this.mutationFailure(error, context, {
                    removed,
                    skipped: (error instanceof MembaseClientError
                        && error.code === "gate-rejected"
                        ? input.confirmed.length - removed
                        : input.confirmed.length - removed - 1),
                    gap: removed > 0,
                }, deleteAttempt.issued);
            }
            this.remoteFactRevision += 1;
            this.removeDocument(documents, document.id);
            removed += 1;
        }

        return { status: "removed", removed };
    }

    private removeDocument(documents: MembaseDocument[], id: string): void {
        const index = documents.findIndex(document => document.id === id);
        if (index >= 0) documents.splice(index, 1);
    }

    private recordPendingSubmission(
        credential: MembaseCredentialSnapshot,
        identity: MembaseSourceSnapshot["identity"],
    ): void {
        const key = targetKey(credential);
        let sources = this.pendingSubmissions.get(key);
        if (sources === undefined) {
            sources = new Map();
            this.pendingSubmissions.set(key, sources);
        }
        sources.set(sourceKey(identity), identity.customId);
    }

    private clearVerifiedPendingSubmissions(
        documents: readonly MembaseDocument[],
        credential: MembaseCredentialSnapshot,
    ): void {
        const key = targetKey(credential);
        const sources = this.pendingSubmissions.get(key);
        if (sources === undefined) return;

        for (const document of documents) {
            if (document.kind !== "file" || document.customId === null) continue;
            const parsed = parseMembaseCustomId(document.customId);
            if (parsed === null) continue;
            const key = `${parsed.pathHash}\u0000${parsed.vaultHash}`;
            if (sources.get(key) === document.customId) sources.delete(key);
        }
        if (sources.size === 0) this.pendingSubmissions.delete(key);
    }

    private hasPendingSubmission(
        credential: MembaseCredentialSnapshot,
        identity: MembaseSourceSnapshot["identity"],
    ): boolean {
        return this.pendingSubmissions.get(targetKey(credential))?.has(sourceKey(identity)) === true;
    }

    private settingsFailure(error: unknown): MembaseResult {
        const reason = error instanceof MembaseSettingsError ? error.code : "settings-error";
        return { status: "failed", reason, stopBatch: true };
    }

    private requestFailure(
        error: unknown,
        context: OperationContext,
        notFoundIsUnknown = false,
    ): MembaseResult {
        if (!(error instanceof MembaseClientError)) {
            return { status: "failed", reason: "operation-error" };
        }
        if (error.code === "gate-rejected") {
            return this.gateFailure(context);
        }
        this.recordRateLimit(error);

        const status = notFoundIsUnknown && error.code === "not-found" ? "unknown" : "failed";
        return {
            status,
            reason: error.code,
            stopBatch: BATCH_STOP_CODES.has(error.code) || undefined,
        };
    }

    private gateFailure(context: OperationContext): MembaseResult {
        switch (context.gateFailure.reason) {
            case "inactive":
                return { status: "cancelled", reason: "inactive" };
            case "batch-stopped":
                return { status: "cancelled", reason: "batch-stopped" };
            case "file":
                return { status: "stale", reason: "file-changed" };
            case "authorization":
                return { status: "stale", reason: "authorization-changed" };
            case "rate-limited":
                return { status: "failed", reason: "rate-limited", stopBatch: true };
        }
        return { status: "stale", reason: "authorization-changed" };
    }

    private mutationFailure(
        error: unknown,
        context: OperationContext,
        counts: {
            readonly removed: number;
            readonly skipped?: number;
            readonly gap?: boolean;
        },
        writeIssued: boolean,
        stopBatch = true,
    ): MembaseResult {
        if (!(error instanceof MembaseClientError)) {
            return {
                status: "failed",
                reason: "operation-error",
                ...this.countFields(counts, "failed"),
            };
        }
        if (error.code === "gate-rejected") {
            const result = this.gateFailure(context);
            return {
                ...result,
                ...this.partialFields(counts),
            };
        }
        this.recordRateLimit(error);

        const unknown = writeIssued
            && (error.outcome === "unknown" || error.code === "not-found");
        const status = unknown ? "unknown" : "failed";
        const shouldStopBatch = stopBatch && BATCH_STOP_CODES.has(error.code);
        return {
            status,
            reason: error.code,
            ...this.countFields(counts, status),
            stopBatch: shouldStopBatch || undefined,
        };
    }

    private isSingleSourceDetailError(error: unknown): boolean {
        return error instanceof MembaseClientError
            && (error.code === "document-mismatch"
                || (error.code === "not-found" && error.sourceDetail === true));
    }

    private isSingleSourceUploadError(error: unknown): boolean {
        return error instanceof MembaseClientError
            && error.code === "http"
            && error.status === 422;
    }

    private countFields(
        counts: { readonly removed: number; readonly skipped?: number; readonly gap?: boolean },
        status: "failed" | "unknown",
    ): Pick<MembaseResult, "removed" | "failed" | "unknown" | "skipped" | "gap"> {
        return {
            removed: counts.removed > 0 ? counts.removed : undefined,
            ...(status === "failed" ? { failed: 1 } : { unknown: 1 }),
            skipped: counts.skipped ?? 0,
            gap: counts.gap === true || undefined,
        };
    }

    private partialFields(
        counts: { readonly removed: number; readonly skipped?: number; readonly gap?: boolean },
    ): Pick<MembaseResult, "removed" | "skipped" | "gap"> {
        return {
            ...(counts.removed > 0 ? { removed: counts.removed } : {}),
            ...(counts.skipped !== undefined && counts.skipped > 0
                ? { skipped: counts.skipped }
                : {}),
            ...(counts.gap === true ? { gap: true } : {}),
        };
    }

    private recordRateLimit(error: MembaseClientError): void {
        if (error.code !== "rate-limited" || error.retryAfterMs === undefined) return;
        const retryAt = Date.now() + error.retryAfterMs;
        if (retryAt > this.rateLimitedUntil) this.rateLimitedUntil = retryAt;
    }

    private isUnknownMutation(error: unknown, writeIssued: boolean): boolean {
        return writeIssued
            && error instanceof MembaseClientError
            && (error.outcome === "unknown" || error.code === "not-found");
    }
}
