import { clonePageletInputEvidence, type PageletInputEvidence } from "../../ai-services/pagelet-handoff";
import { getPlatformIndexedDB, getPlatformRuntimeTimerScope } from "../../platform-dom";
import type { PageletReadingPosition } from "../tab/detail-types";
import { sameSourceSnapshot } from "./anchor-snapshot";
import {
    createPageletInsightCollectionId, hashPageletInsightBody, hashPageletInsightClaim,
    isPageletVerifiedInsightIdentityValid, normalizePageletInsightBody, normalizePageletInsightClaim,
} from "./pagelet-agent-cache";
import type {
    PageletAgentCacheIdentity, PageletAgentSourceSnapshot, PageletAgentVerifiedInsight,
    PageletAgentVerifiedInsightCollection, PageletAgentWebObservation,
} from "./types";

/** The latest readable delivery is separate from the controller's completed-run cache. */
export interface DiscoveryRecord {
    collection?: PageletAgentVerifiedInsightCollection;
    complete?: boolean;
    selectedId?: string;
    positions?: Record<string, PageletReadingPosition>;
    stopped?: PageletAgentSourceSnapshot;
}

interface StoredInsight {
    insightId: string;
    body: string;
    bodyContentHash: string;
    cacheIdentity: PageletAgentCacheIdentity;
    cacheIdentityHash: string;
    triggerReason: string;
    preparedAt: number;
    inputEvidence: PageletInputEvidence;
    webObservations: PageletAgentWebObservation[];
}

interface StoredDiscovery {
    collectionId?: string;
    complete?: boolean;
    preparedAt?: number;
    insights?: StoredInsight[];
    selectedId?: string;
    positions?: Record<string, PageletReadingPosition>;
    stopped?: PageletAgentSourceSnapshot;
}

export interface DiscoveryStorage {
    read(key: string): Promise<unknown>;
    write(key: string, value: unknown): Promise<void>;
}

const storeName = "latest";

function transact(key: string, value?: unknown): Promise<unknown> {
    return new Promise((resolve, reject) => {
        const factory = getPlatformIndexedDB();
        if (!factory) {
            if (value === undefined) resolve(undefined);
            else reject(new Error("Discovery storage unavailable"));
            return;
        }
        const opening = factory.open("personal-assistant-pagelet-discovery", 1);
        opening.onupgradeneeded = () => opening.result.createObjectStore(storeName);
        opening.onerror = () => reject(opening.error);
        let blocked = false;
        opening.onblocked = () => {
            blocked = true;
            reject(new Error("Discovery storage blocked"));
        };
        opening.onsuccess = () => {
            const db = opening.result;
            if (blocked) { db.close(); return; }
            try {
                const transaction = db.transaction(storeName, value === undefined ? "readonly" : "readwrite");
                const store = transaction.objectStore(storeName);
                const request = value === undefined ? store.get(key) : store.put(value, key);
                transaction.oncomplete = () => resolve(request.result);
                transaction.onabort = () => reject(transaction.error ?? new Error("Discovery storage aborted"));
            } catch (error) {
                reject(error);
            } finally {
                db.close();
            }
        };
    });
}

const deviceStorage: DiscoveryStorage = {
    read: key => transact(key),
    write: async (key, value) => { await transact(key, value); },
};

function snapshot({ path, mtime, size, contentHash }: PageletAgentSourceSnapshot): PageletAgentSourceSnapshot {
    if (!path || typeof path !== "string" || !Number.isFinite(mtime) || !Number.isFinite(size)
        || !contentHash || typeof contentHash !== "string") throw new Error("Invalid discovery source");
    return { path, mtime, size, contentHash };
}

function storedInsight(value: PageletAgentVerifiedInsight | StoredInsight): StoredInsight {
    const { insightId, body, bodyContentHash, cacheIdentity, cacheIdentityHash, triggerReason,
        preparedAt, inputEvidence, webObservations } = value;
    if (!inputEvidence || typeof body !== "string" || !bodyContentHash || !Number.isFinite(preparedAt)
        || typeof triggerReason !== "string" || !Array.isArray(webObservations)) {
        throw new Error("Invalid discovery insight");
    }
    const { pipelineVersion, anchor, sources, dataBoundaryIdentity, providerPolicyIdentity,
        modelIdentity, locale } = cacheIdentity;
    return {
        insightId, body, bodyContentHash, cacheIdentityHash, triggerReason, preparedAt,
        cacheIdentity: {
            pipelineVersion, anchor: snapshot(anchor), sources: sources.map(snapshot),
            dataBoundaryIdentity, providerPolicyIdentity, modelIdentity, locale,
        },
        inputEvidence: clonePageletInputEvidence(inputEvidence),
        webObservations: webObservations.map(({ url, observationHash }) => {
            if (typeof url !== "string" || !/^https?:\/\//u.test(url) || typeof observationHash !== "string") {
                throw new Error("Invalid discovery web evidence");
            }
            return { url, observationHash };
        }),
    };
}

function readingState(record: DiscoveryRecord | StoredDiscovery, insights: readonly { insightId: string }[]) {
    const positions: Record<string, PageletReadingPosition> = {};
    const selectedId = insights.find(item => item.insightId === record.selectedId)?.insightId;
    for (const { insightId } of insights) {
        const position = record.positions?.[insightId];
        if (!position || !Number.isFinite(position.scrollTop) || !Array.isArray(position.sourcesExpanded)) continue;
        positions[insightId] = {
            scrollTop: position.scrollTop, sourcesExpanded: position.sourcesExpanded.map(Boolean),
            ...(typeof position.anchorId === "string" ? { anchorId: position.anchorId } : {}),
            ...(Number.isFinite(position.offset) ? { offset: position.offset } : {}),
            ...(Array.isArray(position.disclosures)
                ? { disclosures: position.disclosures.filter(item => typeof item === "string") } : {}),
        };
    }
    return { selectedId, positions };
}

function serialize(record: DiscoveryRecord): StoredDiscovery {
    const { collection, stopped } = record;
    return {
        ...(stopped ? { stopped: snapshot(stopped) } : {}),
        ...(collection ? {
            collectionId: collection.collectionId, preparedAt: collection.preparedAt, complete: record.complete,
            insights: collection.insights.map(storedInsight), ...readingState(record, collection.insights),
        } : {}),
    };
}

function restore(input: unknown, path: string): DiscoveryRecord {
    const value = input as StoredDiscovery | undefined;
    const stopped = value?.stopped?.path === path ? snapshot(value.stopped) : undefined;
    if (!value?.insights?.length) return { stopped };
    const { collectionId, preparedAt } = value;
    if (!collectionId || typeof preparedAt !== "number" || !Number.isFinite(preparedAt)
        || collectionId !== createPageletInsightCollectionId(value.insights.map(item => item.insightId))) {
        throw new Error("Invalid discovery collection");
    }
    const insights = value.insights.map(item => {
        const stored = storedInsight(item);
        // A process-local epoch can repeat after a restart. Only a bound aggregate can be rechecked.
        // This downgrade only affects strict Agent evidence reuse; historical
        // reading does not revalidate lineage or the hidden scan set.
        const lineage = stored.inputEvidence.lineage;
        if (lineage.dependencies.some(source => source.kind === "run-notes-observation" && !source.observationId)) {
            lineage.completeness = "unknown";
        }
        const normalizedBody = normalizePageletInsightBody(stored.body);
        const normalizedClaim = normalizePageletInsightClaim(stored.body);
        const { anchor, sources } = stored.cacheIdentity;
        const insight: PageletAgentVerifiedInsight = {
            ...stored, collectionId, anchor, sources: [...sources], sourceRefs: sources.map(({ path }) => ({ path })),
            normalizedBody, normalizedClaim, bodyHash: hashPageletInsightBody(normalizedBody),
            claimHash: hashPageletInsightClaim(normalizedClaim),
            metrics: { modelTurns: 0, toolCalls: 0, wallTimeMs: 0 },
        };
        if (anchor.path !== path || !isPageletVerifiedInsightIdentityValid(insight)) {
            throw new Error("Invalid discovery identity");
        }
        return insight;
    });
    const anchor = insights[0].anchor;
    if (!insights.every(item => sameSourceSnapshot(item.anchor, anchor))) throw new Error("Mixed discovery anchors");
    return {
        collection: { collectionId, preparedAt, anchor, insights }, complete: value.complete === true,
        ...readingState(value, insights), stopped,
    };
}

/** Serialize writes per note; a failed device write must not discard the live delivery. */
export class PageletDiscoveryRetention {
    private readonly notes = new Map<string, DiscoveryRecord>();
    private readonly pending = new Map<string, Promise<void>>();
    private readonly failed = new Set<string>();
    private readonly positionFlushes = new Map<string, (persist?: boolean) => void>();
    private readonly unpersistedStops = new Map<string, PageletAgentSourceSnapshot>();

    constructor(
        private readonly scope: () => string | null,
        private readonly notify: (path: string) => void,
        private readonly storage = deviceStorage,
    ) {}

    private key(path: string): string {
        return JSON.stringify([this.scope(), path]);
    }

    hasFailed(path: string): boolean {
        return this.failed.has(this.key(path));
    }

    peek(path: string): DiscoveryRecord | undefined {
        return this.notes.get(this.key(path));
    }

    async read(path: string): Promise<DiscoveryRecord | undefined> {
        const key = this.key(path);
        const current = this.notes.get(key);
        if (current) return current;
        let result: DiscoveryRecord;
        try {
            result = this.scope() ? restore(await this.storage.read(key), path) : {};
        } catch {
            this.failed.add(key);
            return undefined;
        }
        if (this.notes.has(key)) return this.notes.get(key);
        const stopped = this.unpersistedStops.get(key);
        if (stopped && key === this.key(path)) {
            await this.update(path, { ...result, stopped });
            return this.notes.get(key);
        }
        this.failed.delete(key);
        if (result.collection || result.stopped) this.notes.set(key, result);
        return result;
    }

    async stop(path: string, stopped: PageletAgentSourceSnapshot): Promise<void> {
        const key = this.key(path);
        const record = this.notes.get(key);
        if (!record && this.failed.has(key)) {
            // A failed read says nothing about existing deliveries. Merge on the next successful read.
            this.unpersistedStops.set(key, stopped);
            return;
        }
        await this.update(path, { ...record, stopped });
    }

    remember(path: string, selectedId: string, positions: Record<string, PageletReadingPosition>): void {
        const key = this.key(path);
        const record = this.notes.get(key);
        if (!record?.collection?.insights.some(item => item.insightId === selectedId)) return;
        const changed = record.selectedId !== selectedId;
        Object.assign(record, readingState({ selectedId, positions }, record.collection.insights));
        if (changed) {
            void this.update(path, record);
        } else if (!this.positionFlushes.has(key)) {
            // Capture every scroll locally, but coalesce device writes while reading.
            const timers = getPlatformRuntimeTimerScope();
            const flush = (persist = true) => {
                timers.clearTimeout(handle);
                this.positionFlushes.delete(key);
                if (persist && this.peek(path) === record) void this.update(path, record);
            };
            const handle = timers.setTimeout(flush, 400);
            this.positionFlushes.set(key, flush);
        }
    }

    flushPositions(): void {
        for (const flush of this.positionFlushes.values()) flush();
    }

    update(path: string, record: DiscoveryRecord): Promise<void> {
        const key = this.key(path);
        this.positionFlushes.get(key)?.(false);
        this.notes.set(key, record);
        this.unpersistedStops.delete(key);
        const scoped = Boolean(this.scope());
        const write = (this.pending.get(key) ?? Promise.resolve()).then(async () => {
            if (this.notes.get(key) !== record) return;
            const before = this.failed.has(key);
            try {
                if (!scoped) throw new Error("Discovery storage has no vault");
                await this.storage.write(key, serialize(record));
                this.failed.delete(key);
            } catch {
                this.failed.add(key);
            }
            if (before !== this.failed.has(key)) this.notify(path);
        }).finally(() => {
            if (this.pending.get(key) === write) this.pending.delete(key);
        });
        this.pending.set(key, write);
        return write;
    }
}
