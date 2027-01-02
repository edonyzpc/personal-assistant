import { getFrontMatterInfo } from "obsidian";
import type {
    QueryNotesInput,
    InspectNoteCoverage,
    InspectObsidianNoteOutput,
    QueryNotesCoverage,
    QueryNotesOutput,
    ReadNoteOutput,
    ReadNoteRange,
    SearchVaultSnippetPart,
    SearchVaultSnippetsMode,
    VaultSnippetRange,
    VaultSnippetSearchOutput,
} from "./chat-tool-types";
import type { AiServiceHost } from "./AiServiceHost";
import type { ChatMessage, PaAgentMessage } from "./chat-types";
import { computeContentHash } from "../vss-helpers";
import { cloneSourceRecord } from "./source-store";
import { getReadNotePartView } from "./read-note-tool-helpers";
import {
    isInStaticQueryScope,
    projectQueryMetadata,
    type QueryNotesPublicSnapshot,
} from "./query-notes-tool-helpers";
import {
    countVaultSnippetQuotes,
    captureVaultSnippetStat,
    createVaultSnippetMatcher,
    enumerateScopedFilesCooperatively,
    getVaultSnippetSearchPartViews,
} from "./vault-snippet-search-tool-helpers";
import {
    INSPECT_NOTE_MAX_BACKLINK_SOURCES,
    INSPECT_NOTE_MAX_HEADINGS,
    INSPECT_NOTE_MAX_LINKS,
    INSPECT_NOTE_MAX_PROPERTIES,
    INSPECT_NOTE_MAX_TAGS,
    INSPECT_NOTE_MAX_TASKS,
    FRONTMATTER_VALUE_MAX_CHARS,
} from "./chat-tool-constants";
import { canonicalizeQueryNotesInput, validateQueryNotesInput } from "./chat-tool-guards";
import { getMarkdownFilesCooperatively } from "./chat-tool-execution-helpers";
import { throwIfAborted } from "./chat-utils";
import { createCooperativeTask, sortCooperatively } from './cooperative-task';
import { canonicalContextJsonAsync, cloneCanonicalContextJsonAsync } from './context/PaAgentContextSerialization';

export const VAULT_OBSERVATION_CONTRACT_VERSION = 1;
export const MAX_VAULT_OBSERVATION_ENVELOPE_UTF8_BYTES = 128_000;
export const MAX_VAULT_OBSERVATION_ENVELOPES_PER_TURN = 64;
export const MAX_VAULT_OBSERVATION_TURN_UTF8_BYTES = 512_000;

const HASH40 = /^[0-9a-f]{40}$/;
const OBSERVATION_ID_MAX = 256;
const SCOPE_PATHS_MAX = 500;
export type VaultObservationTool =
    | "read_note"
    | "query_notes"
    | "search_vault_snippets"
    | "inspect_obsidian_note";

export interface VaultObservationFingerprint {
    algorithm: "sha1";
    canonicalizationVersion: 1;
}

export interface VaultObservationScope {
    allowedPaths: string[] | null;
    excludedPaths: string[];
}

export interface ReadObservationCoverage {
    complete: boolean;
    truncated: boolean;
    endOfPart: boolean;
}

export interface ReadObservationItem {
    kind: "read-result";
    outputDigest: string;
    path: string;
    contentHash: string;
    part: "body" | "properties";
    range: ReadNoteRange;
}

export interface QueryObservationItem {
    kind: "query-match";
    index: number;
    outputDigest: string;
    path: string;
    metadataDigest: string;
}

export interface SnippetObservationItem {
    kind: "snippet-match";
    index: number;
    outputDigest: string;
    path: string;
    contentHash: string;
    part: SearchVaultSnippetPart;
    range: VaultSnippetRange;
}

export interface InspectObservationItem {
    kind: "inspect-result";
    outputDigest: string;
    path: string;
    cacheProjectionDigest: string;
    linkFactsDigest: string;
    bodyRead: boolean;
    bodyHash?: string;
}

export interface QueryObservationAggregate {
    kind: "query";
    query: Omit<QueryNotesInput, "limit" | "cursor">;
    candidateSetDigest: string;
    metadataSetDigest: string;
    evaluatedCandidates: number;
    completeCandidateSet: boolean;
    projectionComplete: boolean;
}

export interface SnippetObservationAggregate {
    kind: "snippets";
    query: string;
    scope?: string;
    part: SearchVaultSnippetPart;
    caseSensitive: boolean;
    /** Echoed only for the opt-in quote mode; legacy observations omit it. */
    mode?: SearchVaultSnippetsMode;
    candidateSetDigest: string;
    scannedVersionDigest: string;
    evaluatedCandidates: number;
}

export interface VaultObservationEvidenceBase {
    schemaVersion: 1;
    observationId: string;
    tool: VaultObservationTool;
    fingerprint: VaultObservationFingerprint;
    scope: VaultObservationScope;
}

export interface ReadVaultObservationEvidence extends VaultObservationEvidenceBase {
    tool: "read_note";
    coverage: ReadObservationCoverage;
    items: [ReadObservationItem];
}

export interface QueryVaultObservationEvidence extends VaultObservationEvidenceBase {
    tool: "query_notes";
    coverage: QueryNotesCoverage;
    items: QueryObservationItem[];
    aggregate: QueryObservationAggregate;
}

export interface SnippetVaultObservationEvidence extends VaultObservationEvidenceBase {
    tool: "search_vault_snippets";
    coverage: VaultSnippetSearchOutput["coverage"];
    items: SnippetObservationItem[];
    aggregate: SnippetObservationAggregate;
}

export interface InspectVaultObservationEvidence extends VaultObservationEvidenceBase {
    tool: "inspect_obsidian_note";
    coverage: InspectNoteCoverage;
    items: [InspectObservationItem];
}

export type VaultObservationEvidence =
    | ReadVaultObservationEvidence
    | QueryVaultObservationEvidence
    | SnippetVaultObservationEvidence
    | InspectVaultObservationEvidence;

export interface VaultObservationRevalidation {
    observationId: string;
    validItemIndexes: number[];
    aggregateCurrent: boolean;
    /**
      * Host-local gate input only: the exact inspect backlink sources that participated
      * in the verified `linkFactsDigest` (after scope filtering and scan-cap truncation).
      * Present only for a fully verified `inspect_obsidian_note` observation.
      */
    verifiedInspectSources?: readonly string[];
}

export interface VaultObservationRevalidationOptions {
    signal?: AbortSignal;
    isPathAllowed?: (path: string) => boolean;
    /**
     * Read/hash memo for one stable revalidation batch. `revalidateGroup` creates
     * it per attempt; never reuse it across batches, retries or source changes.
     */
    batch?: VaultObservationRevalidationBatch;
}

/**
 * Read/hash memo scoped to one stable revalidation batch. A fresh batch is
 * created for every `revalidateGroup` attempt, so a retry or a source change
 * re-reads. Only evidence-referenced note bodies are retained; full-vault
 * snippet scans keep hashes rather than whole-vault text. Scope enumeration
 * snapshots and aggregate digests are batch-local and never store authorization.
 */
export interface VaultObservationRevalidationBatch {
    /** Read one note at most once per path; raw text stays inside this batch. */
    readNote(path: string, read: () => Promise<string>, signal?: AbortSignal): Promise<string>;
    /** Hash one whole note at most once per path and version. */
    hashNote(path: string, version: string, compute: () => Promise<string>, signal?: AbortSignal): Promise<string>;
    /** Hash one note partition at most once per path and part. */
    hashPartition(
        path: string,
        part: "body" | "properties",
        compute: () => Promise<string>,
        signal?: AbortSignal,
    ): Promise<string>;
    /**
     * Enumerate one host/scope at most once per stable batch. The returned
     * snapshot is scope-filtered and sorted but carries no authorization; every
     * caller re-applies its own dynamic permission check and treats it as
     * read-only.
     */
    enumerateScopedFiles<T>(
        host: AiServiceHost,
        scope: string | undefined,
        enumerate: () => Promise<T[]>,
        signal?: AbortSignal,
    ): Promise<T[]>;
    /**
     * Hash one aggregate set at most once per stable batch and exact host/set
     * key. Only the digest is retained; no source text or authorization.
     */
    hashAggregate(
        host: AiServiceHost,
        key: string,
        compute: () => Promise<string>,
        signal?: AbortSignal,
    ): Promise<string>;
}

export function createVaultObservationRevalidationBatch(
    observations: Iterable<VaultObservationEvidence>,
): VaultObservationRevalidationBatch {
    const retainPaths = new Set<string>();
    for (const observation of observations) {
        if (observation.tool === "query_notes") continue;
        for (const item of observation.items) retainPaths.add(item.path);
    }
    const reads = new Map<string, Promise<string>>();
    const hashes = new Map<string, Promise<string>>();
    const enumerations = new WeakMap<AiServiceHost, Map<string, Promise<unknown[]>>>();
    const aggregateHashes = new WeakMap<AiServiceHost, Map<string, Promise<string>>>();
    const memo = async (
        cache: Map<string, Promise<string>>,
        key: string,
        compute: () => Promise<string>,
        signal?: AbortSignal,
    ): Promise<string> => {
        throwIfAborted(signal);
        let cached = cache.get(key);
        if (!cached) {
            const pending = Promise.resolve().then(compute).catch(error => {
                cache.delete(key);
                throw error;
            });
            cache.set(key, pending);
            cached = pending;
        }
        const value = await cached;
        throwIfAborted(signal);
        return value;
    };
    const enumerateScopedFiles = async <T>(
        host: AiServiceHost,
        scope: string | undefined,
        enumerate: () => Promise<T[]>,
        signal?: AbortSignal,
    ): Promise<T[]> => {
        throwIfAborted(signal);
        let scopeCache = enumerations.get(host);
        if (!scopeCache) {
            scopeCache = new Map();
            enumerations.set(host, scopeCache);
        }
        const cache = scopeCache;
        const key = scope === undefined ? "\u0000all" : `\u0000scope\u0000${scope}`;
        let pending = cache.get(key);
        if (!pending) {
            const created = Promise.resolve().then(enumerate);
            cache.set(key, created);
            pending = created.catch(error => {
                if (cache.get(key) === created) cache.delete(key);
                throw error;
            });
        }
        const value = await pending;
        throwIfAborted(signal);
        return value as T[];
    };
    const hashAggregate = (
        host: AiServiceHost,
        key: string,
        compute: () => Promise<string>,
        signal?: AbortSignal,
    ): Promise<string> => {
        let hostHashes = aggregateHashes.get(host);
        if (!hostHashes) {
            hostHashes = new Map();
            aggregateHashes.set(host, hostHashes);
        }
        return memo(hostHashes, key, compute, signal);
    };
    const readNote = async (path: string, read: () => Promise<string>, signal?: AbortSignal): Promise<string> => {
        if (!retainPaths.has(path)) {
            throwIfAborted(signal);
            const value = await read();
            throwIfAborted(signal);
            return value;
        }
        return memo(reads, path, read, signal);
    };
    return {
        readNote,
        hashNote: (path, version, compute, signal) =>
            memo(hashes, `${path}\u0000note\u0000${version}`, compute, signal),
        hashPartition: (path, part, compute, signal) =>
            memo(hashes, `${path}\u0000partition\u0000${part}`, compute, signal),
        enumerateScopedFiles,
        hashAggregate,
    };
}

export type VaultObservationEvidenceParseResult =
    | { ok: true; evidence: VaultObservationEvidence }
    | { ok: false; reason: string };

export async function hashObservationValue(value: unknown, signal?: AbortSignal): Promise<string> {
    const canonical = await canonicalContextJsonAsync(value, signal);
    throwIfAborted(signal);
    return await computeContentHash(canonical, signal);
}

export function stableJson(value: unknown): string {
    return JSON.stringify(sortJsonValue(value)) ?? "null";
}

function sortJsonValue(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(sortJsonValue);
    if (!value || typeof value !== "object") return value;
    const record = value as Record<string, unknown>;
    const result = Object.create(null) as Record<string, unknown>;
    for (const key of Object.keys(record).sort()) result[key] = sortJsonValue(record[key]);
    return result;
}

let nextObservationSequence = 0;
export function createVaultObservationId(prefix: string): string {
    nextObservationSequence += 1;
    return `${prefix}-observation-${Date.now().toString(36)}-${nextObservationSequence}`;
}

export function buildReadObservationEvidence(options: {
    observationId: string;
    scope: VaultObservationScope;
    output: ReadNoteOutput;
    partitionContent: string;
    signal?: AbortSignal;
}): Promise<ReadVaultObservationEvidence> {
    return withEnvelopeBudget(async () => ({
        schemaVersion: 1,
        observationId: options.observationId,
        tool: "read_note",
        fingerprint: { algorithm: "sha1", canonicalizationVersion: 1 },
        scope: cloneScope(options.scope),
        coverage: {
            complete: options.output.complete,
            truncated: options.output.truncated,
            endOfPart: options.output.endOfPart,
        },
        items: [{
            kind: "read-result",
            outputDigest: await hashObservationValue(options.output, options.signal),
            path: options.output.path,
            contentHash: await computeContentHash(options.partitionContent, options.signal),
            part: options.output.part,
            range: { ...options.output.range },
        }],
    }), options.signal);
}

export async function buildQueryObservationEvidence(options: {
    observationId: string;
    scope: VaultObservationScope;
    output: QueryNotesOutput;
    candidatePaths: readonly string[];
    metadataSnapshots: readonly unknown[];
    matchMetadataSnapshots?: readonly unknown[];
    signal?: AbortSignal;
}): Promise<QueryVaultObservationEvidence> {
    const evidence: QueryVaultObservationEvidence = {
        schemaVersion: 1,
        observationId: options.observationId,
        tool: "query_notes",
        fingerprint: { algorithm: "sha1", canonicalizationVersion: 1 },
        scope: cloneScope(options.scope),
        coverage: { ...options.output.coverage },
        aggregate: {
            kind: "query",
            query: options.output.query,
            candidateSetDigest: await hashObservationValue(options.candidatePaths, options.signal),
            metadataSetDigest: await hashObservationValue(options.metadataSnapshots, options.signal),
            evaluatedCandidates: options.output.coverage.evaluatedCandidates,
            completeCandidateSet: options.output.coverage.state === "complete"
                && !options.output.coverage.candidateCapExceeded,
            projectionComplete: !options.output.coverage.projectionBudgetExceeded,
        },
        items: await Promise.all(options.output.matches.map(async (match, index) => ({
            kind: "query-match" as const,
            index,
            outputDigest: await hashObservationValue(match, options.signal),
            path: match.path,
            metadataDigest: await hashObservationValue(
                (options.matchMetadataSnapshots ?? options.metadataSnapshots)[index] ?? null, options.signal,
            ),
        }))),
    };
    await assertEnvelopeBudget(evidence, options.signal);
    return evidence;
}

export async function buildSnippetObservationEvidence(options: {
    observationId: string;
    scope: VaultObservationScope;
    output: VaultSnippetSearchOutput;
    candidatePaths: readonly string[];
    scannedVersions: readonly unknown[];
    signal?: AbortSignal;
}): Promise<SnippetVaultObservationEvidence> {
    const evidence: SnippetVaultObservationEvidence = {
        schemaVersion: 1,
        observationId: options.observationId,
        tool: "search_vault_snippets",
        fingerprint: { algorithm: "sha1", canonicalizationVersion: 1 },
        scope: cloneScope(options.scope),
        coverage: { ...options.output.coverage },
        aggregate: {
            kind: "snippets",
            query: options.output.query,
            ...(options.output.scope === undefined ? {} : { scope: options.output.scope }),
            part: options.output.part,
            caseSensitive: options.output.caseSensitive,
            ...(options.output.mode === undefined ? {} : { mode: options.output.mode }),
            candidateSetDigest: await hashObservationValue(options.candidatePaths, options.signal),
            scannedVersionDigest: await hashObservationValue(options.scannedVersions, options.signal),
            evaluatedCandidates: options.output.coverage.evaluatedCandidates,
        },
        items: await Promise.all(options.output.matches.map(async (match, index) => ({
            kind: "snippet-match" as const,
            index,
            outputDigest: await hashObservationValue(match, options.signal),
            path: match.path,
            contentHash: match.sourceVersion,
            part: match.part,
            range: { ...match.range },
        }))),
    };
    await assertEnvelopeBudget(evidence, options.signal);
    return evidence;
}

export async function buildInspectObservationEvidence(options: {
    observationId: string;
    scope: VaultObservationScope;
    output: InspectObsidianNoteOutput;
    cacheProjection: unknown;
    linkFacts: unknown;
    bodyContent?: string;
    signal?: AbortSignal;
}): Promise<InspectVaultObservationEvidence> {
    const coverage = options.output.coverage;
    if (!coverage) throw new Error("inspect_obsidian_note new-contract result has no coverage.");
    const [outputDigest, cacheProjectionDigest, linkFactsDigest, bodyHash] = await Promise.all([
        hashObservationValue(options.output, options.signal),
        hashObservationValue(options.cacheProjection, options.signal),
        hashObservationValue(options.linkFacts, options.signal),
        coverage.bodyRead && options.bodyContent !== undefined
            ? computeContentHash(options.bodyContent, options.signal)
            : Promise.resolve(undefined),
    ]);
    const evidence: InspectVaultObservationEvidence = {
        schemaVersion: 1,
        observationId: options.observationId,
        tool: "inspect_obsidian_note",
        fingerprint: { algorithm: "sha1", canonicalizationVersion: 1 },
        scope: cloneScope(options.scope),
        coverage: { ...coverage },
        items: [{
            kind: "inspect-result",
            outputDigest,
            path: options.output.path,
            cacheProjectionDigest,
            linkFactsDigest,
            bodyRead: coverage.bodyRead,
            ...(bodyHash === undefined ? {} : { bodyHash }),
        }],
    };
    await assertEnvelopeBudget(evidence, options.signal);
    return evidence;
}

export function parseVaultObservationEvidence(value: unknown): VaultObservationEvidenceParseResult {
    try {
        const evidence = parseStrict(value);
        return { ok: true, evidence };
    } catch (error) {
        return { ok: false, reason: error instanceof Error ? error.message : "invalid vault observation evidence" };
    }
}

export function cloneVaultObservationEvidence(value: VaultObservationEvidence): VaultObservationEvidence {
    const parsed = parseVaultObservationEvidence(value);
    if (!parsed.ok) throw new Error(parsed.reason);
    return deepCloneEvidence(parsed.evidence);
}

export function assertVaultObservationHistory(values: readonly unknown[]): void {
    if (values.length > MAX_VAULT_OBSERVATION_ENVELOPES_PER_TURN) {
        throw new Error("Vault observation evidence history exceeds its envelope count budget.");
    }
    let total = 0;
    for (const value of values) {
        const parsed = parseStrict(value);
        if (parsed.tool !== "query_notes" && parsed.tool !== "search_vault_snippets") {
            total += byteCountForJson(parsed);
        }
        if (total > MAX_VAULT_OBSERVATION_TURN_UTF8_BYTES) {
            throw new Error("Vault observation evidence history exceeds its byte budget.");
        }
    }
}

function byteCountForJson(value: unknown): number {
    return new TextEncoder().encode(stableJson(value)).length;
}

function assertParsedEnvelopeBudget(value: VaultObservationEvidence): void {
    if (value.tool === "query_notes" || value.tool === "search_vault_snippets") return;
    if (byteCountForJson(value) > MAX_VAULT_OBSERVATION_ENVELOPE_UTF8_BYTES) {
        throw new Error("Vault observation evidence exceeds its envelope budget.");
    }
}

function deepCloneEvidence(value: VaultObservationEvidence): VaultObservationEvidence {
    return JSON.parse(stableJson(value)) as VaultObservationEvidence;
}

async function withEnvelopeBudget<T extends VaultObservationEvidence>(build: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const evidence = await build();
    await assertEnvelopeBudget(evidence, signal);
    return evidence;
}

async function assertEnvelopeBudget(value: unknown, signal?: AbortSignal): Promise<void> {
    if (value && typeof value === "object" && !Array.isArray(value)) {
        const tool = (value as { tool?: unknown }).tool;
        if (tool === "query_notes" || tool === "search_vault_snippets") return;
    }
    const json = await canonicalContextJsonAsync(value, signal);
    const encoder = new TextEncoder();
    const task = createCooperativeTask(signal);
    let bytes = 0;
    for (let offset = 0; offset < json.length;) {
        await task.checkpoint();
        // Canonical JSON escapes lone surrogates, and its valid pairs must stay together.
        let end = Math.min(offset + 16_384, json.length);
        if (end < json.length && json.charCodeAt(end - 1) >= 0xd800 && json.charCodeAt(end - 1) <= 0xdbff) end--;
        bytes += encoder.encode(json.slice(offset, end)).length;
        if (bytes > MAX_VAULT_OBSERVATION_ENVELOPE_UTF8_BYTES) {
            throw new Error("Vault observation evidence exceeds its envelope budget.");
        }
        offset = end;
    }
}

function cloneScope(scope: VaultObservationScope): VaultObservationScope {
    return {
        allowedPaths: scope.allowedPaths === null ? null : [...scope.allowedPaths],
        excludedPaths: [...scope.excludedPaths],
    };
}

function parseStrict(value: unknown): VaultObservationEvidence {
    const record = asRecord(value);
    expectKeys(record, ["schemaVersion", "observationId", "tool", "fingerprint", "scope", "coverage", "items"], ["aggregate"]);
    if (record.schemaVersion !== 1) throw new Error("Unsupported vault observation schema.");
    const observationId = string(record.observationId, "observationId", OBSERVATION_ID_MAX);
    const fingerprint = asRecord(record.fingerprint);
    expectKeys(fingerprint, ["algorithm", "canonicalizationVersion"]);
    if (fingerprint.algorithm !== "sha1" || fingerprint.canonicalizationVersion !== 1) {
        throw new Error("Unsupported vault observation fingerprint.");
    }
    const scopeRecord = asRecord(record.scope);
    expectKeys(scopeRecord, ["allowedPaths", "excludedPaths"]);
    const allowedPaths = scopeRecord.allowedPaths === null ? null : pathArray(scopeRecord.allowedPaths, "allowedPaths");
    const excludedPaths = pathArray(scopeRecord.excludedPaths, "excludedPaths");
    const tool = record.tool;
    if ((tool === "read_note" || tool === "inspect_obsidian_note")
        && Object.prototype.hasOwnProperty.call(record, "aggregate")) {
        throw new Error("Vault observation aggregate is not valid for this tool.");
    }
    const evidence = tool === "read_note"
        ? parseRead(record, observationId, allowedPaths, excludedPaths)
        : tool === "query_notes"
            ? parseQuery(record, observationId, allowedPaths, excludedPaths)
            : tool === "search_vault_snippets"
                ? parseSnippet(record, observationId, allowedPaths, excludedPaths)
                : tool === "inspect_obsidian_note"
                    ? parseInspect(record, observationId, allowedPaths, excludedPaths)
                    : undefined;
    if (!evidence) throw new Error("Unknown vault observation tool.");
    assertParsedEnvelopeBudget(evidence);
    return evidence;
    throw new Error("Unknown vault observation tool.");
}

function parseRead(record: Record<string, unknown>, observationId: string, allowedPaths: string[] | null, excludedPaths: string[]): ReadVaultObservationEvidence {
    const coverage = asRecord(record.coverage);
    expectKeys(coverage, ["complete", "truncated", "endOfPart"]);
    booleans(coverage, ["complete", "truncated", "endOfPart"]);
    if (!Array.isArray(record.items) || record.items.length !== 1) throw new Error("read_note requires one item.");
    const item = asRecord(record.items[0]);
    expectKeys(item, ["kind", "outputDigest", "path", "contentHash", "part", "range"]);
    if (item.kind !== "read-result") throw new Error("Invalid read_note item kind.");
    const range = asRecord(item.range);
    expectKeys(range, ["startLine", "endLine", "startOffset", "endOffset", "partialLine"]);
    integers(range, ["startLine", "endLine", "startOffset", "endOffset"]);
    const startLine = integer(range.startLine);
    const endLine = integer(range.endLine);
    const startOffset = integer(range.startOffset);
    const endOffset = integer(range.endOffset);
    if (typeof range.partialLine !== "boolean"
        || startLine < 1 || endLine < startLine
        || startOffset < 0 || endOffset < startOffset) {
        throw new Error("Invalid read_note range.");
    }
    const part = item.part;
    if (part !== "body" && part !== "properties") throw new Error("Invalid read_note part.");
    const complete = boolean(coverage.complete);
    const truncated = boolean(coverage.truncated);
    const endOfPart = boolean(coverage.endOfPart);
    return {
        schemaVersion: 1,
        observationId,
        tool: "read_note",
        fingerprint: { algorithm: "sha1", canonicalizationVersion: 1 },
        scope: { allowedPaths, excludedPaths },
        coverage: { complete, truncated, endOfPart },
        items: [{
            kind: "read-result",
            outputDigest: hash(item.outputDigest),
            path: path(item.path),
            contentHash: hash(item.contentHash),
            part,
            range: {
                startLine,
                endLine,
                startOffset,
                endOffset,
                partialLine: range.partialLine,
            },
        }],
    };
}

function parseQuery(record: Record<string, unknown>, observationId: string, allowedPaths: string[] | null, excludedPaths: string[]): QueryVaultObservationEvidence {
    const coverage = parseQueryCoverage(record.coverage);
    const aggregate = asRecord(record.aggregate);
    expectKeys(aggregate, ["kind", "query", "candidateSetDigest", "metadataSetDigest", "evaluatedCandidates", "completeCandidateSet", "projectionComplete"]);
    if (aggregate.kind !== "query") throw new Error("Invalid query aggregate kind.");
    const queryRecord = asRecord(aggregate.query);
    const query = validateQueryNotesInput({ ...(queryRecord as object), limit: 1 });
    if (Object.prototype.hasOwnProperty.call(queryRecord, "limit")
        || Object.prototype.hasOwnProperty.call(queryRecord, "cursor")) {
        throw new Error("query_notes aggregate query must not contain paging fields.");
    }
    const canonicalQuery = JSON.parse(canonicalizeQueryNotesInput(query)) as Omit<QueryNotesInput, "limit" | "cursor">;
    const evidence = {
        schemaVersion: 1,
        observationId,
        tool: "query_notes",
        fingerprint: { algorithm: "sha1", canonicalizationVersion: 1 },
        scope: { allowedPaths, excludedPaths },
        coverage,
        aggregate: {
            kind: "query",
            query: canonicalQuery,
            candidateSetDigest: hash(aggregate.candidateSetDigest),
            metadataSetDigest: hash(aggregate.metadataSetDigest),
            evaluatedCandidates: safeInteger(aggregate.evaluatedCandidates),
            completeCandidateSet: boolean(aggregate.completeCandidateSet),
            projectionComplete: boolean(aggregate.projectionComplete),
        },
        items: parseIndexedItems(record.items, item => {
            expectKeys(item, ["kind", "index", "outputDigest", "path", "metadataDigest"]);
            if (item.kind !== "query-match") throw new Error("Invalid query item kind.");
            return {
                kind: "query-match",
                index: safeInteger(item.index),
                outputDigest: hash(item.outputDigest),
                path: path(item.path),
                metadataDigest: hash(item.metadataDigest),
            };
        }),
    } satisfies QueryVaultObservationEvidence;
    assertParsedEnvelopeBudget(evidence);
    return evidence;
}

function parseSnippet(record: Record<string, unknown>, observationId: string, allowedPaths: string[] | null, excludedPaths: string[]): SnippetVaultObservationEvidence {
    const coverage = parseSnippetCoverage(record.coverage);
    const aggregate = asRecord(record.aggregate);
    expectKeys(aggregate, ["kind", "query", "part", "caseSensitive", "candidateSetDigest", "scannedVersionDigest", "evaluatedCandidates"], ["scope", "mode"]);
    if (aggregate.kind !== "snippets") throw new Error("Invalid snippets aggregate kind.");
    return {
        schemaVersion: 1,
        observationId,
        tool: "search_vault_snippets",
        fingerprint: { algorithm: "sha1", canonicalizationVersion: 1 },
        scope: { allowedPaths, excludedPaths },
        coverage,
        aggregate: {
            kind: "snippets",
            query: string(aggregate.query, "query", 2_000),
            ...(aggregate.scope === undefined ? {} : { scope: string(aggregate.scope, "scope") }),
            part: parseSnippetPart(aggregate.part),
            caseSensitive: boolean(aggregate.caseSensitive),
            ...(aggregate.mode === undefined
                ? {}
                : { mode: enumeration<SearchVaultSnippetsMode>(aggregate.mode, ["quotes"]) }),
            candidateSetDigest: hash(aggregate.candidateSetDigest),
            scannedVersionDigest: hash(aggregate.scannedVersionDigest),
            evaluatedCandidates: safeInteger(aggregate.evaluatedCandidates),
        },
        items: parseIndexedItems(record.items, item => {
            expectKeys(item, ["kind", "index", "outputDigest", "path", "contentHash", "part", "range"]);
            if (item.kind !== "snippet-match") throw new Error("Invalid snippet item kind.");
            const range = asRecord(item.range);
            expectKeys(range, ["startOffset", "endOffset", "startLine", "endLine", "startColumn", "endColumn"]);
            integers(range, ["startOffset", "endOffset", "startLine", "endLine", "startColumn", "endColumn"]);
            const startOffset = integer(range.startOffset);
            const endOffset = integer(range.endOffset);
            const startLine = integer(range.startLine);
            const endLine = integer(range.endLine);
            const startColumn = integer(range.startColumn);
            const endColumn = integer(range.endColumn);
            if (startOffset < 0 || endOffset < startOffset
                || startLine < 1 || endLine < startLine
                || startColumn < 1 || endColumn < 1
                || (startLine === endLine && endColumn < startColumn)) {
                throw new Error("Invalid snippet observation range.");
            }
            return {
                kind: "snippet-match",
                index: safeInteger(item.index),
                outputDigest: hash(item.outputDigest),
                path: path(item.path),
                contentHash: hash(item.contentHash),
                part: enumeration(item.part, ["body", "properties"]),
                range: {
                    startOffset,
                    endOffset,
                    startLine,
                    endLine,
                    startColumn,
                    endColumn,
                },
            };
        }),
    };
}

function parseInspect(record: Record<string, unknown>, observationId: string, allowedPaths: string[] | null, excludedPaths: string[]): InspectVaultObservationEvidence {
    const coverage = parseInspectCoverage(record.coverage);
    if (!Array.isArray(record.items) || record.items.length !== 1) throw new Error("inspect_obsidian_note requires one item.");
    const raw = asRecord(record.items[0]);
    expectKeys(raw, ["kind", "outputDigest", "path", "cacheProjectionDigest", "linkFactsDigest", "bodyRead"], ["bodyHash"]);
    if (raw.kind !== "inspect-result") throw new Error("Invalid inspect item kind.");
    const bodyRead = boolean(raw.bodyRead);
    const hasBodyHash = Object.prototype.hasOwnProperty.call(raw, "bodyHash");
    if (bodyRead !== hasBodyHash) throw new Error("Invalid inspect_obsidian_note body hash coupling.");
    return {
        schemaVersion: 1,
        observationId,
        tool: "inspect_obsidian_note",
        fingerprint: { algorithm: "sha1", canonicalizationVersion: 1 },
        scope: { allowedPaths, excludedPaths },
        coverage,
        items: [{
            kind: "inspect-result",
            outputDigest: hash(raw.outputDigest),
            path: path(raw.path),
            cacheProjectionDigest: hash(raw.cacheProjectionDigest),
            linkFactsDigest: hash(raw.linkFactsDigest),
            bodyRead,
            ...(hasBodyHash ? { bodyHash: hash(raw.bodyHash) } : {}),
        }],
    };
}

function parseQueryCoverage(value: unknown): QueryNotesCoverage {
    const record = asRecord(value);
    expectKeys(record, ["state", "scannedPermittedNotes", "evaluatedCandidates"], ["candidateCapExceeded", "projectionBudgetExceeded", "cacheUnknown"]);
    return {
        state: enumeration(record.state, ["complete", "partial"]),
        scannedPermittedNotes: safeInteger(record.scannedPermittedNotes),
        evaluatedCandidates: safeInteger(record.evaluatedCandidates),
        ...(record.candidateCapExceeded === undefined ? {} : { candidateCapExceeded: boolean(record.candidateCapExceeded) }),
        ...(record.projectionBudgetExceeded === undefined ? {} : { projectionBudgetExceeded: boolean(record.projectionBudgetExceeded) }),
        ...(record.cacheUnknown === undefined ? {} : { cacheUnknown: boolean(record.cacheUnknown) }),
    };
}

function parseSnippetCoverage(value: unknown): VaultSnippetSearchOutput["coverage"] {
    const record = asRecord(value);
    expectKeys(record, ["state", "scannedPermittedNotes", "evaluatedCandidates", "readNotes", "readBytes", "evaluatedBytes"], ["skippedFiles", "candidateCapExceeded", "fileCapExceeded", "byteCapExceeded", "unknownFileSize"]);
    return {
        state: enumeration(record.state, ["complete", "partial"]),
        scannedPermittedNotes: safeInteger(record.scannedPermittedNotes),
        evaluatedCandidates: safeInteger(record.evaluatedCandidates),
        readNotes: safeInteger(record.readNotes),
        readBytes: safeInteger(record.readBytes),
        evaluatedBytes: safeInteger(record.evaluatedBytes),
        ...(record.skippedFiles === undefined ? {} : { skippedFiles: safeInteger(record.skippedFiles) }),
        ...(record.candidateCapExceeded === undefined ? {} : { candidateCapExceeded: boolean(record.candidateCapExceeded) }),
        ...(record.fileCapExceeded === undefined ? {} : { fileCapExceeded: boolean(record.fileCapExceeded) }),
        ...(record.byteCapExceeded === undefined ? {} : { byteCapExceeded: boolean(record.byteCapExceeded) }),
        ...(record.unknownFileSize === undefined ? {} : { unknownFileSize: boolean(record.unknownFileSize) }),
    };
}

function parseInspectCoverage(value: unknown): InspectNoteCoverage {
    const record = asRecord(value);
    expectKeys(record, ["state", "cacheState", "bodyRead", "bodyRequired", "evaluatedBacklinkSources"], ["cacheCoverage", "backlinkScanCapExceeded", "outputTruncated"]);
    return {
        state: enumeration(record.state, ["complete", "partial"]),
        cacheState: enumeration(record.cacheState, ["known", "unknown"]),
        bodyRead: boolean(record.bodyRead),
        bodyRequired: boolean(record.bodyRequired),
        evaluatedBacklinkSources: safeInteger(record.evaluatedBacklinkSources),
        ...(record.cacheCoverage === undefined
            ? {}
            : { cacheCoverage: enumeration<"existing-items-only">(record.cacheCoverage, ["existing-items-only"]) }),
        ...(record.backlinkScanCapExceeded === undefined ? {} : { backlinkScanCapExceeded: boolean(record.backlinkScanCapExceeded) }),
        ...(record.outputTruncated === undefined ? {} : { outputTruncated: boolean(record.outputTruncated) }),
    };
}

function parseIndexedItems<T>(value: unknown, parse: (record: Record<string, unknown>) => T): T[] {
    if (!Array.isArray(value)) throw new Error("Invalid observation item count.");
    const seen = new Set<number>();
    return value.map(raw => {
        const record = asRecord(raw);
        const item = parse(record);
        const index = safeInteger(record.index);
        if (seen.has(index) || index < 0 || index >= value.length) throw new Error("Invalid observation item index.");
        seen.add(index);
        return item;
    });
}

export async function revalidateVaultObservationWithHost(
    host: AiServiceHost,
    evidence: VaultObservationEvidence,
    options: VaultObservationRevalidationOptions = {},
): Promise<VaultObservationRevalidation> {
    throwIfAborted(options.signal);
    if (!host.revalidateVaultObservation) throw new Error("Vault observation revalidation is unavailable.");
    const result = await host.revalidateVaultObservation(evidence, {
        signal: options.signal,
        isPathAllowed: options.isPathAllowed,
        ...(options.batch ? { batch: options.batch } : {}),
    });
    if (!result || result.observationId !== evidence.observationId
        || !Array.isArray(result.validItemIndexes)
        || result.validItemIndexes.length !== new Set(result.validItemIndexes).size
        || result.validItemIndexes.some(index => !Number.isSafeInteger(index)
            || index < 0 || index >= evidence.items.length)
        || typeof result.aggregateCurrent !== "boolean") {
        throw new Error("Vault observation revalidation returned an invalid result.");
    }
    return result;
}

export async function readObservationPartition(content: string, part: "body" | "properties"): Promise<string> {
    return getReadNotePartView(content, part).text;
}

export function frontmatterExists(content: string): boolean {
    return getFrontMatterInfo(content).exists;
}


function boundedArray(value: unknown, max: number): unknown[] | undefined {
    return Array.isArray(value) ? value.slice(0, max) : undefined;
}

function normalizeInsightHeading(value: unknown): Record<string, unknown> | null {
    if (!value || typeof value !== "object") return null;
    const record = value as Record<string, unknown>;
    return {
        level: typeof record.level === "number" && Number.isFinite(record.level) ? record.level : 0,
        text: typeof record.heading === "string" ? record.heading.trim() : "",
    };
}

function normalizeCacheTask(value: unknown): Record<string, unknown> | null {
    if (!value || typeof value !== "object") return null;
    const record = value as Record<string, unknown>;
    if (typeof record.task !== "string") return null;
    const position = record.position as { start?: { line?: unknown } } | undefined;
    const line = position?.start?.line;
    return {
        line: typeof line === "number" && Number.isInteger(line) && line >= 0 ? line + 1 : 0,
        status: record.task,
        checked: record.task !== " ",
    };
}

function normalizeOutputTask(value: unknown): Record<string, unknown> | null {
    if (!value || typeof value !== "object") return null;
    const record = value as Record<string, unknown>;
    if (typeof record.status !== "string" || typeof record.line !== "number" || typeof record.checked !== "boolean") {
        return null;
    }
    return { line: record.line, status: record.status, checked: record.checked };
}

function normalizeCacheLink(value: unknown): string | null {
    if (!value || typeof value !== "object") return null;
    const link = (value as Record<string, unknown>).link;
    return typeof link === "string" && link ? link : null;
}

function normalizeCacheTag(value: unknown): string | null {
    if (!value || typeof value !== "object") return null;
    const tag = (value as Record<string, unknown>).tag;
    return typeof tag === "string" && tag ? tag.replace(/^#/, "").trim() : null;
}

function renderBoundedFrontmatterValue(value: unknown, depth = 0): string {
    if (value === null || value === undefined) return "";
    if (typeof value === "string") return value;
    if (typeof value === "number" || typeof value === "boolean") return String(value);
    if (Array.isArray(value)) {
        return value.slice(0, 64)
            .map(entry => renderBoundedFrontmatterValue(entry, depth + 1))
            .filter(entry => entry.length > 0)
            .join(", ");
    }
    return "";
}

function projectFrontmatterRecord(value: unknown): Record<string, string> {
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const record = value as Record<string, unknown>;
    const result = Object.create(null) as Record<string, string>;
    for (const key of Object.keys(record).slice(0, INSPECT_NOTE_MAX_PROPERTIES)) {
        const rendered = renderBoundedFrontmatterValue(record[key]);
        if (rendered) {
            result[key] = rendered.length <= FRONTMATTER_VALUE_MAX_CHARS
                ? rendered
                : `${rendered.slice(0, FRONTMATTER_VALUE_MAX_CHARS)}...`;
        }
    }
    return result;
}

export function projectInspectCache(cache: unknown): Record<string, unknown> {
    if (!cache || typeof cache !== "object") return { known: false };
    const record = cache as Record<string, unknown>;
    const tags = [
        ...(boundedArray(record.tags, INSPECT_NOTE_MAX_TAGS) ?? []).map(normalizeCacheTag),
        ...projectFrontmatterTags(record.frontmatter),
    ].filter((tag): tag is string => Boolean(tag));
    return {
        known: true,
        headings: (boundedArray(record.headings, INSPECT_NOTE_MAX_HEADINGS) ?? [])
            .map(normalizeInsightHeading).filter(Boolean),
        tags: [...new Set(tags)].slice(0, INSPECT_NOTE_MAX_TAGS),
        tasks: (boundedArray(record.listItems, INSPECT_NOTE_MAX_TASKS) ?? [])
            .map(normalizeCacheTask).filter(Boolean),
        links: (boundedArray(record.links, INSPECT_NOTE_MAX_LINKS) ?? [])
            .map(normalizeCacheLink).filter(Boolean),
        embeds: (boundedArray(record.embeds, INSPECT_NOTE_MAX_LINKS) ?? [])
            .map(normalizeCacheLink).filter(Boolean),
        frontmatter: projectFrontmatterRecord(record.frontmatter),
    };
}

export function projectInspectCacheFromOutput(output: InspectObsidianNoteOutput): Record<string, unknown> {
    return {
        known: true,
        headings: (output.headings ?? []).slice(0, INSPECT_NOTE_MAX_HEADINGS),
        tags: (output.tags ?? []).slice(0, INSPECT_NOTE_MAX_TAGS),
        tasks: (output.tasks ?? []).slice(0, INSPECT_NOTE_MAX_TASKS)
            .map(normalizeOutputTask).filter(Boolean),
        links: (output.wikilinks ?? []).slice(0, INSPECT_NOTE_MAX_LINKS),
        embeds: (output.embeds ?? []).slice(0, INSPECT_NOTE_MAX_LINKS),
        frontmatter: projectFrontmatterRecord(output.properties ?? {}),
    };
}

function projectFrontmatterTags(value: unknown): string[] {
    if (!value || typeof value !== "object" || Array.isArray(value)) return [];
    const record = value as Record<string, unknown>;
    return ["tags", "tag"].flatMap(key => {
        const current = record[key];
        if (Array.isArray(current)) return current.filter((tag): tag is string => typeof tag === "string");
        return typeof current === "string" ? [current] : [];
    }).map(tag => tag.replace(/^#/, "").trim()).filter(Boolean);
}

export function projectInspectLinkFacts(
    path: string,
    metadataCache: {
        resolvedLinks?: Record<string, Record<string, number>>;
        unresolvedLinks?: Record<string, Record<string, number>>;
    } | undefined,
    isPathAllowed: (path: string) => boolean = () => true,
): Record<string, unknown> {
    const resolved = metadataCache?.resolvedLinks ?? {};
    const unresolved = metadataCache?.unresolvedLinks ?? {};
    const sourcePaths = Object.keys(resolved).filter(isPathAllowed);
    const scannedSources = sourcePaths.slice(0, INSPECT_NOTE_MAX_BACKLINK_SOURCES);
    const backlinks = scannedSources.filter(source =>
        resolved[source] !== undefined && path in resolved[source] && isPathAllowed(path));
    backlinks.sort((left, right) => compareObservationPaths(left, right));
    const filterTargets = (targets: Record<string, number> | undefined) => Object.keys(targets ?? {})
        .sort().filter(isPathAllowed).slice(0, INSPECT_NOTE_MAX_LINKS);
    return {
        path,
        scannedSources,
        evaluatedSources: scannedSources.length,
        scanCapExceeded: sourcePaths.length > scannedSources.length,
        backlinks,
        outgoing: filterTargets(resolved[path]),
        unresolvedTargets: filterTargets(unresolved[path]),
    };
}

export function projectInspectLinkFactsFromBacklinkEvaluation(
    path: string,
    facts: InspectBacklinkEvidenceFacts,
    metadataCache: {
        resolvedLinks?: Record<string, Record<string, number>>;
        unresolvedLinks?: Record<string, Record<string, number>>;
    } | undefined,
    isPathAllowed: (path: string) => boolean = () => true,
): Record<string, unknown> {
    const resolved = metadataCache?.resolvedLinks ?? {};
    const unresolved = metadataCache?.unresolvedLinks ?? {};
    const filterTargets = (targets: Record<string, number> | undefined) => Object.keys(targets ?? {})
        .sort().filter(isPathAllowed).slice(0, INSPECT_NOTE_MAX_LINKS);
    return {
        path,
        scannedSources: facts.scannedSources,
        evaluatedSources: facts.evaluatedSources,
        scanCapExceeded: facts.capExceeded,
        backlinks: [...facts.backlinks].sort((left, right) => compareObservationPaths(left, right)),
        outgoing: filterTargets(resolved[path]),
        unresolvedTargets: filterTargets(unresolved[path]),
    };
}

export interface InspectBacklinkEvidenceFacts {
    scannedSources: readonly string[];
    evaluatedSources: number;
    capExceeded: boolean;
    backlinks: readonly string[];
}

/** Link-facts projection exposing the scanned sources hashed into `linkFactsDigest`. */
export type InspectLinkFactsProjection = Record<string, unknown> & {
    scannedSources: readonly string[];
};

export async function projectInspectLinkFactsFromBacklinkEvaluationAsync(
    path: string,
    facts: InspectBacklinkEvidenceFacts,
    metadataCache: Parameters<typeof projectInspectLinkFacts>[1],
    isPathAllowed: (path: string) => boolean = () => true,
    signal?: AbortSignal,
): Promise<InspectLinkFactsProjection> {
    const task = createCooperativeTask(signal);
    const checkpoint = async () => { await task.checkpoint(); };
    const filterTargets = async (targets: Record<string, number> | undefined): Promise<string[]> => {
        const keys = await sortCooperatively(Object.keys(targets ?? {}), compareObservationPaths, checkpoint);
        const result: string[] = [];
        for (const key of keys) {
            await checkpoint();
            if (isPathAllowed(key) && result.length < INSPECT_NOTE_MAX_LINKS) result.push(key);
        }
        return result;
    };
    return { path, scannedSources: facts.scannedSources, evaluatedSources: facts.evaluatedSources,
        scanCapExceeded: facts.capExceeded,
        backlinks: await sortCooperatively(facts.backlinks, compareObservationPaths, checkpoint),
        outgoing: await filterTargets(metadataCache?.resolvedLinks?.[path]),
        unresolvedTargets: await filterTargets(metadataCache?.unresolvedLinks?.[path]) };
}

async function projectInspectLinkFactsAsync(
    path: string,
    metadataCache: Parameters<typeof projectInspectLinkFacts>[1],
    isPathAllowed: (path: string) => boolean,
    signal?: AbortSignal,
): Promise<InspectLinkFactsProjection> {
    const task = createCooperativeTask(signal);
    const sourcePaths: string[] = [];
    const resolved = metadataCache?.resolvedLinks ?? {};
    for (const source of Object.keys(resolved)) {
        await task.checkpoint();
        if (isPathAllowed(source)) sourcePaths.push(source);
    }
    const scannedSources = sourcePaths.slice(0, INSPECT_NOTE_MAX_BACKLINK_SOURCES);
    const backlinks: string[] = [];
    for (const source of scannedSources) {
        await task.checkpoint();
        if (resolved[source] !== undefined && path in resolved[source] && isPathAllowed(path)) backlinks.push(source);
    }
    return await projectInspectLinkFactsFromBacklinkEvaluationAsync(path,
        { scannedSources, evaluatedSources: scannedSources.length, capExceeded: sourcePaths.length > scannedSources.length, backlinks },
        metadataCache, isPathAllowed, signal);
}

export async function revalidateVaultObservationFromApp(
    host: AiServiceHost,
    evidence: VaultObservationEvidence,
    options: VaultObservationRevalidationOptions = {},
): Promise<VaultObservationRevalidation> {
    const task = createCooperativeTask(options.signal);
    throwIfAborted(options.signal);
    const scopeAllows = (path: string): boolean => {
        if (evidence.scope.allowedPaths !== null && !evidence.scope.allowedPaths.includes(path)) return false;
        if (evidence.scope.excludedPaths.includes(path)) return false;
        return options.isPathAllowed?.(path) ?? true;
    };
    const batch = options.batch;
    const readNote = (path: string, read: () => Promise<string>): Promise<string> =>
        batch ? batch.readNote(path, read, options.signal) : read();
    const hashNote = (path: string, version: string, compute: () => Promise<string>): Promise<string> =>
        batch ? batch.hashNote(path, version, compute, options.signal) : compute();
    const hashPartition = (
        path: string,
        part: "body" | "properties",
        compute: () => Promise<string>,
    ): Promise<string> => batch ? batch.hashPartition(path, part, compute, options.signal) : compute();
    const vault = host.app.vault as unknown as {
        getMarkdownFiles?: () => unknown;
        getAbstractFileByPath?: (path: string) => unknown;
        cachedRead?: (file: unknown) => Promise<string>;
    };
    const metadataCache = host.app.metadataCache as unknown as {
        getFileCache?: (file: unknown) => unknown;
        resolvedLinks?: Record<string, Record<string, number>>;
        unresolvedLinks?: Record<string, Record<string, number>>;
    } | undefined;
    if (evidence.tool === "query_notes") {
        if (typeof vault.getMarkdownFiles !== "function") {
            throw new Error("Vault markdown enumeration is unavailable.");
        }
        const files = await getMarkdownFilesCooperatively(host, async () => { await task.checkpoint(); });
        if (!Array.isArray(files)) throw new Error("Vault markdown enumeration is unavailable.");
        const permitted: Array<{ path: string; stat?: { ctime?: unknown; mtime?: unknown } }> = [];
        for (const file of files) {
            await task.checkpoint();
            if (file && typeof file === 'object' && typeof file.path === 'string'
                && scopeAllows(file.path) && isInStaticQueryScope(file.path, evidence.aggregate.query)) permitted.push(file);
        }
        const scoped = await sortCooperatively(permitted, (left, right) => compareObservationPaths(left.path, right.path),
            async () => { await task.checkpoint(); });
        const candidatePaths: string[] = [];
        for (const file of scoped) { await task.checkpoint(); candidatePaths.push(file.path); }
        const needsMetadataCache = Boolean(
            evidence.aggregate.query.tags?.length
            || (evidence.aggregate.query.properties ?? []).some(property => property.operator !== undefined)
            || evidence.aggregate.query.date?.field === "property",
        );
        if (needsMetadataCache
            && (!metadataCache || typeof metadataCache.getFileCache !== "function")) {
            throw new Error("MetadataCache getFileCache is unavailable.");
        }
        const snapshots: QueryNotesPublicSnapshot[] = [];
        const snapshotByPath = new Map<string, QueryNotesPublicSnapshot>();
        for (const file of scoped) {
            await task.checkpoint();
            throwIfAborted(options.signal);
            const cache = needsMetadataCache ? metadataCache?.getFileCache?.(file) : undefined;
            const snapshot = projectQueryMetadata(file, cache, evidence.aggregate.query);
            snapshots.push(snapshot);
            snapshotByPath.set(file.path, snapshot);
        }
        const aggregateCurrent = await hashObservationValue(candidatePaths, options.signal) === evidence.aggregate.candidateSetDigest
            && await hashObservationValue(snapshots, options.signal) === evidence.aggregate.metadataSetDigest
            && snapshots.length === evidence.aggregate.evaluatedCandidates;
        const validItemIndexes: number[] = [];
        for (const [index, item] of evidence.items.entries()) {
            const snapshot = snapshotByPath.get(item.path);
            if (snapshot === undefined) continue;
            const digest = await hashObservationValue(snapshot, options.signal);
            if (digest === item.metadataDigest) validItemIndexes.push(index);
        }
        return { observationId: evidence.observationId, validItemIndexes, aggregateCurrent };
    }
    if (evidence.tool === "search_vault_snippets") {
        return revalidateSnippetObservation(host, evidence, scopeAllows, options.signal, batch);
    }
    if (evidence.tool === "inspect_obsidian_note") {
        const item = evidence.items[0];
        const file = vault.getAbstractFileByPath?.(item.path);
        if (!file || !scopeAllows(item.path)) {
            return { observationId: evidence.observationId, validItemIndexes: [], aggregateCurrent: false };
        }
        const cache = metadataCache?.getFileCache?.(file);
        const cacheCurrent = await hashObservationValue(projectInspectCache(cache), options.signal) === item.cacheProjectionDigest;
        const linkFacts = await projectInspectLinkFactsAsync(item.path, metadataCache, scopeAllows, options.signal);
        const linksCurrent = await hashObservationValue(linkFacts, options.signal) === item.linkFactsDigest;
        let bodyCurrent = !item.bodyHash;
        if (item.bodyHash) {
            const cachedRead = vault.cachedRead;
            const content = typeof cachedRead === "function"
                ? await readNote(item.path, () => cachedRead.call(vault, file))
                : undefined;
            bodyCurrent = typeof content === "string"
                && await hashNote(item.path, "", () => computeContentHash(content, options.signal)) === item.bodyHash;
        }
        const current = cacheCurrent && linksCurrent && bodyCurrent;
        return {
            observationId: evidence.observationId,
            validItemIndexes: current ? [0] : [],
            aggregateCurrent: current,
            ...(current ? { verifiedInspectSources: linkFacts.scannedSources } : {}),
        };
    }
    const item = evidence.items[0];
    const file = vault.getAbstractFileByPath?.(item.path);
    if (!file || !scopeAllows(item.path) || typeof vault.cachedRead !== "function") {
        return { observationId: evidence.observationId, validItemIndexes: [], aggregateCurrent: false };
    }
    const cachedRead = vault.cachedRead;
    const content = await readNote(item.path, () => cachedRead.call(vault, file));
    const partition = getReadNotePartView(content, item.part).text;
    const current = await hashPartition(
        item.path,
        item.part,
        () => computeContentHash(partition, options.signal),
    ) === item.contentHash;
    return {
        observationId: evidence.observationId,
        validItemIndexes: current ? [0] : [],
        aggregateCurrent: current,
    };
}

async function revalidateSnippetObservation(
    host: AiServiceHost,
    evidence: Extract<VaultObservationEvidence, { tool: "search_vault_snippets" }>,
    scopeAllows: (path: string) => boolean,
    signal?: AbortSignal,
    batch?: VaultObservationRevalidationBatch,
): Promise<VaultObservationRevalidation> {
    const task = createCooperativeTask(signal);
    const readNote = (path: string, read: () => Promise<string>): Promise<string> =>
        batch ? batch.readNote(path, read, signal) : read();
    const hashNote = (path: string, version: string, compute: () => Promise<string>): Promise<string> =>
        batch ? batch.hashNote(path, version, compute, signal) : compute();
    const checkpoint = async () => { await task.checkpoint(); };
    const scope = evidence.aggregate.scope;
    // One stable batch shares only the scope snapshot and exact-set digests;
    // every observation still applies its own dynamic permission and aggregate.
    const candidates = batch
        ? await batch.enumerateScopedFiles(
            host,
            scope,
            () => enumerateScopedFilesCooperatively(host, scope, checkpoint),
            signal,
        )
        : await enumerateScopedFilesCooperatively(host, scope, checkpoint);
    const files: typeof candidates = [];
    const candidatePaths: string[] = [];
    for (const file of candidates) {
        await task.checkpoint();
        if (scopeAllows(file.path)) { files.push(file); candidatePaths.push(file.path); }
    }
    const scannedVersions: Array<{ path: string; state: string; contentHash?: string }> = [];
    const currentContent = new Map<string, { text: string; digest: string }>();
    const evidencePaths = new Set(evidence.items.map(item => item.path));
    for (const file of files) {
        await task.checkpoint();
        throwIfAborted(signal);
        const stat = captureVaultSnippetStat(file);
        const capture = (state: "read" | "unknown-size" | "skipped-size", contentHash?: string) => {
            scannedVersions.push({
                path: file.path,
                state,
                ...(contentHash ? { contentHash } : {}),
            });
        };
        if (!stat) {
            capture("unknown-size");
            continue;
        }
        const vault = host.app.vault as unknown as { cachedRead?: (file: unknown) => Promise<string> };
        if (typeof vault.cachedRead !== "function") {
            capture("unknown-size");
            continue;
        }
        const cachedRead = vault.cachedRead;
        const version = `${stat.mtime}:${stat.size}`;
        const readCurrent = () => readNote(file.path, () => cachedRead.call(vault, file));
        let text: string | undefined;
        const contentHash = await hashNote(file.path, version, async () => {
            text = await readCurrent();
            if (typeof text !== "string") throw new Error("Vault cachedRead did not return a string.");
            return computeContentHash(text, signal);
        });
        if (evidencePaths.has(file.path)) {
            currentContent.set(file.path, { text: text ?? await readCurrent(), digest: contentHash });
        }
        capture("read", contentHash);
    }
    // The same candidate+version set has the same digest. Reuse it per batch
    // while each observation compares against its own expected aggregate.
    const candidateSetKey = JSON.stringify([scope ?? null, candidatePaths]);
    const scannedVersionSetKey = JSON.stringify([scope ?? null, candidatePaths, scannedVersions]);
    const hashSet = (key: string, value: unknown): Promise<string> => batch
        ? batch.hashAggregate(host, key, () => hashObservationValue(value, signal), signal)
        : hashObservationValue(value, signal);
    const aggregateCurrent = await hashSet(`candidates\u0000${candidateSetKey}`, candidatePaths) === evidence.aggregate.candidateSetDigest
        && await hashSet(`scanned-versions\u0000${scannedVersionSetKey}`, scannedVersions) === evidence.aggregate.scannedVersionDigest
        && scannedVersions.length === evidence.aggregate.evaluatedCandidates;
    const validItemIndexes: number[] = [];
    for (const [index, item] of evidence.items.entries()) {
        const content = currentContent.get(item.path);
        if (!content || content.digest !== item.contentHash) continue;
        if (!snippetMatchIsAtRange(content.text, evidence.aggregate, item)) continue;
        validItemIndexes.push(index);
    }
    return { observationId: evidence.observationId, validItemIndexes, aggregateCurrent };
}

function snippetMatchIsAtRange(
    content: string,
    aggregate: Extract<VaultObservationEvidence, { tool: "search_vault_snippets" }>["aggregate"],
    item: Extract<VaultObservationEvidence, { tool: "search_vault_snippets" }>["items"][number],
): boolean {
    const matcher = createVaultSnippetMatcher(aggregate.query, aggregate.caseSensitive);
    for (const partView of getVaultSnippetSearchPartViews(content, aggregate.part)) {
        if (partView.part !== item.part) continue;
        matcher.lastIndex = 0;
        let match = matcher.exec(partView.text);
        while (match) {
            const start = partView.start + match.index;
            const end = start + match[0].length;
            if (start === item.range.startOffset && end === item.range.endOffset) return true;
            matcher.lastIndex = match.index + match[0].length;
            match = matcher.exec(partView.text);
        }
    }
    return false;
}

function compareObservationPaths(left: string, right: string): number {
    if (left === right) return 0;
    return left < right ? -1 : 1;
}

export interface VaultObservationPhysicalBinding {
    prepare(signal?: AbortSignal | null): Promise<void>;
    assertCurrent(): void;
    assertCurrentAsync?(signal?: AbortSignal | null): Promise<void>;
}

export interface VaultObservationProjectionOptions {
    transcript: readonly PaAgentMessage[];
    history: readonly ChatMessage[];
    revalidate: (evidence: VaultObservationEvidence, options?: VaultObservationRevalidationOptions) => Promise<VaultObservationRevalidation>;
    getEpoch?: () => string;
    /** Reliable authorization/identity revision; ordinary content edits alone do not withdraw a read snapshot. */
    getAuthorityEpoch?: () => string;
    isPathAllowed?: (path: string) => boolean;
    signal?: AbortSignal;
    /**
     * `current` revalidates note contents against the live vault. `read_snapshot`
     * keeps the exact, evidence-bound observation that was already returned to
     * this run while still rechecking current path authorization. The latter is
     * the ordinary Chat contract: a later edit makes the observation older, not
     * unauthorized.
     */
    validationMode?: "current" | "read_snapshot";
    /**
     * Pagelet physical send only: synchronously receives the projected transcript
     * just before the helper returns, after the retained-result and epoch checks.
     * The caller compares it against its own fixed transcript and throws a
     * projection-changed error, which then wins over the generic evidence error.
     */
    assertFixedTranscript?: (transcript: readonly PaAgentMessage[]) => void;
}

export interface VaultObservationProjection {
    transcript: PaAgentMessage[];
    history: ChatMessage[];
    binding: VaultObservationPhysicalBinding;
    hasContractMaterial: boolean;
    serializedInput?: unknown;
}

export async function prepareVaultObservationProjection(options: VaultObservationProjectionOptions): Promise<VaultObservationProjection> {
    const task = createCooperativeTask(options.signal);
    const transcript: PaAgentMessage[] = [];
    for (const message of options.transcript) {
        await task.checkpoint();
        transcript.push(await cloneProjectionMessageAsync(message, options.signal));
    }
    const history: ChatMessage[] = [];
    for (const message of options.history) {
        await task.checkpoint();
        history.push({ ...message });
    }
    const toolEntries = await collectToolEvidenceAsync(transcript, options.signal);
    const historyEntries = await collectHistoryEvidenceAsync(history, options.signal);
    const hasContractMaterial = toolEntries.some(entry => entry.contract)
        || historyEntries.some(entry => entry.contract)
        || transcript.some(message => message.role === "toolResult" && message.content.metadata?.vaultObservationContractVersion === 1)
        || history.some(message => evidenceState(message).contract);
    let boundEpoch: string | undefined;
    let currentBoundEpoch: string | undefined;
    let currentAuthorityEpoch: string | undefined;
    let revalidations: VaultObservationRevalidation[] = [];
    if (hasContractMaterial) {
        if (options.validationMode === "read_snapshot") {
            const snapshot = await snapshotRevalidationWithStableAuthority(toolEntries, historyEntries, options);
            revalidations = snapshot.results;
            currentAuthorityEpoch = snapshot.authorityEpoch;
        } else {
            const startEpoch = sealEpoch(options);
            revalidations = await revalidateGroup(toolEntries, historyEntries, options);
            if (sealEpoch(options) !== startEpoch) {
                const retryEpoch = sealEpoch(options);
                revalidations = await revalidateGroup(toolEntries, historyEntries, options);
                if (sealEpoch(options) !== retryEpoch) {
                    throw new Error("Vault observations continued changing during preparation.");
                }
                boundEpoch = retryEpoch;
            } else {
                boundEpoch = startEpoch;
            }
            currentBoundEpoch = boundEpoch;
        }
    }
    const validByObservation = new Map<string, VaultObservationRevalidation>();
    for (const result of revalidations) validByObservation.set(result.observationId, result);
    await projectTranscriptObservations(transcript, validByObservation, options.signal);
    await projectHistoryObservationsAsync(history, validByObservation, options.signal);
    const boundToolEntries = await collectToolEvidenceAsync(transcript, options.signal);
    const boundHistoryEntries = await collectHistoryEvidenceAsync(history, options.signal);
    const fixedPayload = hasContractMaterial ? await canonicalContextJsonAsync({ transcript, history }, options.signal) : undefined;
    const payloadDigest = fixedPayload === undefined ? undefined : await computeContentHash(fixedPayload, options.signal);
    const assertSnapshotProjection = async (results: readonly VaultObservationRevalidation[], signal?: AbortSignal) => {
        throwIfAborted(signal);
        throwIfAborted(options.signal);
        if (!await boundResultsStillSupportProjectionAsync(boundToolEntries, boundHistoryEntries, results, signal)
            || await canonicalContextJsonAsync({ transcript, history }, signal) !== fixedPayload) {
            throw new Error("Vault observation authorization changed before dispatch.");
        }
        throwIfAborted(options.signal);
    };
    // The caller's fixed-transcript comparison runs after the retained-result and
    // epoch checks so a projection change wins over the generic evidence error.
    // Reuse this preparation's revalidations; never add a second physical read.
    if (options.assertFixedTranscript && options.validationMode !== "read_snapshot") {
        const supported = !hasContractMaterial || await boundResultsStillSupportProjectionAsync(
            boundToolEntries, boundHistoryEntries, revalidations, options.signal);
        const epochCurrent = !hasContractMaterial || sealEpoch(options) === boundEpoch;
        options.assertFixedTranscript(transcript);
        if (!supported || !epochCurrent) {
            throw new Error("Vault observation evidence changed before dispatch.");
        }
    }
    // Projection/serialization can yield after the first check. Seal the retained
    // snapshot again if an intervening ordinary edit changed the host revision.
    if (hasContractMaterial && options.validationMode === "read_snapshot" && options.getAuthorityEpoch
        && options.getAuthorityEpoch() !== currentAuthorityEpoch) {
        const snapshot = await snapshotRevalidationWithStableAuthority(boundToolEntries, boundHistoryEntries,
            options, results => assertSnapshotProjection(results, options.signal));
        currentAuthorityEpoch = snapshot.authorityEpoch;
    }
    return {
        transcript,
        history,
        hasContractMaterial,
        ...(payloadDigest === undefined ? {} : { serializedInput: { payloadDigest } }),
        binding: {
            async prepare(signal) {
                throwIfAborted(signal ?? undefined);
                throwIfAborted(options.signal);
                if (!hasContractMaterial) return;
                if (options.validationMode === "read_snapshot") {
                    const prepareOptions = { ...options, signal: signal ?? options.signal };
                    const snapshot = await withAbortSignals(
                        snapshotRevalidationWithStableAuthority(boundToolEntries, boundHistoryEntries, prepareOptions,
                            results => assertSnapshotProjection(results, prepareOptions.signal)),
                        [signal, options.signal],
                    );
                    throwIfAborted(options.signal);
                    currentAuthorityEpoch = snapshot.authorityEpoch;
                    return;
                }
                if (boundEpoch === undefined) return;
                const prepareStartEpoch = sealEpoch(options);
                const results = await withAbortSignals(
                    revalidateGroup(boundToolEntries, boundHistoryEntries, { ...options, signal: signal ?? options.signal }),
                    [signal, options.signal],
                );
                throwIfAborted(signal ?? undefined);
                throwIfAborted(options.signal);
                if (await canonicalContextJsonAsync({ transcript, history }, signal ?? options.signal) !== fixedPayload
                    || !await boundResultsStillSupportProjectionAsync(boundToolEntries, boundHistoryEntries, results, signal ?? options.signal)
                    || sealEpoch(options) !== prepareStartEpoch) {
                    throw new Error("Vault observation evidence changed before dispatch.");
                }
                currentBoundEpoch = prepareStartEpoch;
            },
            assertCurrent() {
                if (!hasContractMaterial) return;
                if (options.validationMode === "read_snapshot") {
                    if (options.getAuthorityEpoch) {
                        if (currentAuthorityEpoch === undefined || options.getAuthorityEpoch() !== currentAuthorityEpoch) {
                            throw new Error("Vault observation authorization changed before dispatch.");
                        }
                        return;
                    }
                    if (!snapshotPathsAllowed(boundToolEntries, boundHistoryEntries, options)) {
                        throw new Error("Vault observation authorization changed before dispatch.");
                    }
                    return;
                }
                if (hasContractMaterial && currentBoundEpoch !== undefined && sealEpoch(options) !== currentBoundEpoch) {
                    throw new Error("Vault observation evidence changed before dispatch.");
                }
            },
            async assertCurrentAsync(signal) {
                throwIfAborted(signal ?? options.signal);
                throwIfAborted(options.signal);
                if (!hasContractMaterial) return;
                if (options.validationMode !== 'read_snapshot') {
                    this.assertCurrent();
                    return;
                }
                const prepareOptions = { ...options, signal: signal ?? options.signal };
                const snapshot = await withAbortSignals(snapshotRevalidationWithStableAuthority(
                    boundToolEntries, boundHistoryEntries, prepareOptions,
                    results => assertSnapshotProjection(results, prepareOptions.signal),
                ), [signal, options.signal]);
                currentAuthorityEpoch = snapshot.authorityEpoch;
            },
        },
    };
}

async function snapshotRevalidationWithStableAuthority(
    toolEntries: readonly EvidenceEntry[],
    historyEntries: readonly EvidenceEntry[],
    options: VaultObservationProjectionOptions,
    assertProjection?: (results: readonly VaultObservationRevalidation[]) => Promise<void>,
): Promise<{ results: VaultObservationRevalidation[]; authorityEpoch: string | undefined }> {
    const task = createCooperativeTask(options.signal);
    // An authority revision can include ordinary edits. Recheck permissions,
    // but cap retries and let cancellation/deadlines run between attempts.
    for (let attempt = 0; attempt < 3; attempt++) {
        await task.checkpoint(attempt > 0);
        const authorityEpoch = options.getAuthorityEpoch?.();
        const results = await snapshotRevalidationGroupAsync(toolEntries, historyEntries, options);
        await assertProjection?.(results);
        throwIfAborted(options.signal);
        if (authorityEpoch === options.getAuthorityEpoch?.()) return { results, authorityEpoch };
    }
    throw new Error("Vault observation authorization changed before dispatch.");
}

async function snapshotRevalidationGroupAsync(
    toolEntries: readonly EvidenceEntry[],
    historyEntries: readonly EvidenceEntry[],
    options: VaultObservationProjectionOptions,
): Promise<VaultObservationRevalidation[]> {
    const task = createCooperativeTask(options.signal);
    const unique = new Map<string, VaultObservationEvidence>();
    for (const entry of [...toolEntries, ...historyEntries]) {
        await task.checkpoint();
        if (!entry.evidence || unique.has(entry.evidence.observationId)) continue;
        unique.set(entry.evidence.observationId, entry.evidence);
    }
    const results: VaultObservationRevalidation[] = [];
    for (const evidence of unique.values()) {
        const validItemIndexes: number[] = [];
        for (const [index, item] of evidence.items.entries()) {
            await task.checkpoint();
            if (options.isPathAllowed?.(item.path) !== false) validItemIndexes.push(index);
        }
        results.push({
            observationId: evidence.observationId,
            validItemIndexes,
            aggregateCurrent: validItemIndexes.length === evidence.items.length,
        });
    }
    return results;
}

function snapshotPathsAllowed(
    toolEntries: readonly EvidenceEntry[],
    historyEntries: readonly EvidenceEntry[],
    options: VaultObservationProjectionOptions,
): boolean {
    return [...toolEntries, ...historyEntries].every((entry) => (
        entry.evidence !== undefined
        && entry.evidence.items.every((item) => options.isPathAllowed?.(item.path) !== false)
    ));
}

interface EvidenceEntry {
    contract: true;
    evidence?: VaultObservationEvidence;
    aggregateRequired?: boolean;
    invalid?: boolean;
}

async function boundResultsStillSupportProjectionAsync(
    toolEntries: readonly EvidenceEntry[],
    historyEntries: readonly EvidenceEntry[],
    results: readonly VaultObservationRevalidation[],
    signal?: AbortSignal,
): Promise<boolean> {
    const task = createCooperativeTask(signal);
    const byObservation = new Map<string, VaultObservationRevalidation>();
    for (const result of results) {
        await task.checkpoint();
        byObservation.set(result.observationId, result);
    }
    const byEntry = new Map<string, { evidence: VaultObservationEvidence; aggregateRequired: boolean }>();
    for (const entry of [...toolEntries, ...historyEntries]) {
        await task.checkpoint();
        if (!entry.evidence) continue;
        const existing = byEntry.get(entry.evidence.observationId);
        byEntry.set(entry.evidence.observationId, {
            evidence: entry.evidence,
            aggregateRequired: (existing?.aggregateRequired ?? false) || entry.aggregateRequired !== false,
        });
    }
    if (byEntry.size === 0) return false;
    for (const { evidence, aggregateRequired } of byEntry.values()) {
        await task.checkpoint();
        const result = byObservation.get(evidence.observationId);
        const indexes = new Set(result?.validItemIndexes);
        if (result === undefined
            || result.validItemIndexes.length !== evidence.items.length
            || evidence.items.some((_item, index) => !indexes.has(index))) {
            return false;
        }
        if (!result.aggregateCurrent && aggregateRequired) return false;
    }
    return true;
}

async function withAbortSignals<T>(promise: Promise<T>, signals: ReadonlyArray<AbortSignal | null | undefined>): Promise<T> {
    const active = signals.filter((signal): signal is AbortSignal => Boolean(signal));
    if (active.some(signal => signal.aborted)) throwIfAborted(active.find(signal => signal.aborted));
    if (active.length === 0) return await promise;
    let cleanup = (): void => undefined;
    const cleanups = new Set<() => void>();
    const aborted = new Promise<never>((_, reject) => {
        for (const signal of active) {
            const onAbort = () => {
                cleanup();
                const error = new Error("Aborted");
                error.name = "AbortError";
                reject(error);
            };
            signal.addEventListener("abort", onAbort, { once: true });
            cleanups.add(() => signal.removeEventListener("abort", onAbort));
        }
        cleanup = () => {
            for (const removeListener of cleanups) removeListener();
            cleanups.clear();
        };
    });
    return await Promise.race([
        promise.then(
            value => {
                cleanup();
                return value;
            },
            error => {
                cleanup();
                throw error;
            },
        ),
        aborted,
    ]);
}

async function cloneProjectionMessageAsync(message: PaAgentMessage, signal?: AbortSignal): Promise<PaAgentMessage> {
    if (message.role !== "toolResult") return message;
    const metadata = message.content.metadata;
    if (metadata?.vaultObservationContractVersion === 1) {
        const parsed = parseVaultObservationEvidence(metadata.vaultObservationEvidence);
        if (!parsed.ok) {
            // Do not serialize or traverse invalid raw metadata (including
            // unknown getters). Preserve only the strict failure state.
            return {
                ...message,
                content: {
                    ...message.content,
                    sourceRecords: [],
                    metadata: {
                        vaultObservationContractVersion: 1,
                        vaultObservationEvidenceInvalid: true,
                    },
                },
            };
        }
    }
    const sourceRecords: NonNullable<Extract<PaAgentMessage, { role: 'toolResult' }>['content']['sourceRecords']> = [];
    const task = createCooperativeTask(signal);
    for (const record of message.content.sourceRecords ?? []) {
        await task.checkpoint();
        sourceRecords.push(cloneSourceRecord(record));
    }
    return {
        ...message,
        content: {
            ...message.content,
            sourceRecords: message.content.sourceRecords === undefined ? undefined : sourceRecords,
            metadata: metadata ? await cloneCanonicalContextJsonAsync(metadata, signal) as Record<string, unknown> : undefined,
        },
    };
}

function collectToolEvidence(transcript: readonly PaAgentMessage[]): EvidenceEntry[] {
    return transcript.flatMap((message): EvidenceEntry[] => {
        if (message.role !== "toolResult" || message.content.metadata?.vaultObservationContractVersion !== 1) return [];
        const parsed = parseVaultObservationEvidence(message.content.metadata.vaultObservationEvidence);
        const valid = parsed.ok && parsed.evidence.tool === message.toolName;
        return [{
            contract: true,
            ...(valid ? { evidence: parsed.evidence } : { invalid: true }),
            aggregateRequired: valid
                ? observationCarriesAggregatePromise(message.content.promptText)
                : true,
        }];
    });
}

async function collectToolEvidenceAsync(transcript: readonly PaAgentMessage[], signal?: AbortSignal): Promise<EvidenceEntry[]> {
    const task = createCooperativeTask(signal);
    const entries: EvidenceEntry[] = [];
    for (const message of transcript) {
        await task.checkpoint();
        entries.push(...collectToolEvidence([message]));
    }
    return entries;
}

async function collectHistoryEvidenceAsync(history: readonly ChatMessage[], signal?: AbortSignal): Promise<EvidenceEntry[]> {
    const task = createCooperativeTask(signal);
    const entries: EvidenceEntry[] = [];
    for (const message of history) {
        await task.checkpoint();
        const state = evidenceState(message);
        if (!state.contract) continue;
        for (const evidence of state.evidence) {
            await task.checkpoint();
            const parsed = parseVaultObservationEvidence(evidence);
            entries.push({
                contract: true as const,
                ...(parsed.ok ? { evidence: parsed.evidence } : { invalid: true }),
                // History summaries are derived free text without a narrow
                // payload proof. Retained aggregate facts must stay aggregate-current.
                aggregateRequired: true,
            });
        }
    }
    return entries;
}

function observationCarriesAggregatePromise(promptText: string): boolean {
    try {
        const envelope = JSON.parse(promptText) as { tool?: unknown; observation?: Record<string, unknown> };
        const observation = envelope.observation;
        if (!observation || typeof observation !== "object" || Array.isArray(observation)) return true;
        if (envelope.tool !== "query_notes" && envelope.tool !== "search_vault_snippets") return true;
        const keys = envelope.tool === "query_notes"
            ? ["query", "matches", "matchCount", "matchCountKind", "coverage", "partialResultGuidance"]
            : ["kind", "query", "part", "caseSensitive", "matches", "matchCount", "matchCountKind", "coverage", "partialResultGuidance"];
        const present = new Set(Object.keys(observation));
        if (present.has("nextCursor") || present.has("sort") || present.has("page")) return true;
        if (!keys.every(key => present.has(key))) return true;
        const coverage = observation.coverage as Record<string, unknown> | undefined;
        if (!coverage || typeof coverage !== "object" || Array.isArray(coverage)) return true;
        return Object.keys(coverage).length !== 1 || coverage.state !== "partial";
    } catch {
        return true;
    }
}

function evidenceState(message: ChatMessage): {
    contract: boolean;
    evidence: unknown[];
    hasEvidenceArray: boolean;
    invalid: boolean;
} {
    const metadata = message.memoryMetadata ?? message.canonicalTurn;
    return {
        contract: metadata?.vaultObservationContractVersion === 1,
        evidence: Array.isArray(metadata?.vaultObservationEvidence) ? metadata.vaultObservationEvidence : [],
        hasEvidenceArray: Array.isArray(metadata?.vaultObservationEvidence),
        invalid: metadata?.vaultObservationEvidenceInvalid === true,
    };
}

async function revalidateGroup(
    toolEntries: readonly EvidenceEntry[],
    historyEntries: readonly EvidenceEntry[],
    options: VaultObservationProjectionOptions,
): Promise<VaultObservationRevalidation[]> {
    const task = createCooperativeTask(options.signal);
    const unique = new Map<string, VaultObservationEvidence>();
    for (const entry of [...toolEntries, ...historyEntries]) {
        await task.checkpoint();
        if (!entry.evidence || unique.has(entry.evidence.observationId)) continue;
        unique.set(entry.evidence.observationId, entry.evidence);
    }
    const batch = createVaultObservationRevalidationBatch(unique.values());
    const results: VaultObservationRevalidation[] = [];
    for (const evidence of unique.values()) {
        await task.checkpoint();
        results.push(await options.revalidate(evidence, {
            signal: options.signal,
            isPathAllowed: options.isPathAllowed,
            batch,
        }));
    }
    return results;
}

function sealEpoch(options: VaultObservationProjectionOptions): string {
    if (!options.getEpoch) throw new Error("Vault observation evidence epoch is unavailable.");
    return options.getEpoch();
}

async function projectTranscriptObservations(
    transcript: PaAgentMessage[],
    revalidations: ReadonlyMap<string, VaultObservationRevalidation>,
    signal?: AbortSignal,
): Promise<void> {
    const task = createCooperativeTask(signal);
    for (const message of transcript) {
        await task.checkpoint();
        if (message.role !== "toolResult" || message.content.metadata?.vaultObservationContractVersion !== 1) continue;
        const parsed = parseVaultObservationEvidence(message.content.metadata.vaultObservationEvidence);
        if (!parsed.ok || parsed.evidence.tool !== message.toolName) {
            withdrawToolObservation(message);
            continue;
        }
        const result = revalidations.get(parsed.evidence.observationId);
        if (!result || !(await projectStructuredObservation(message, parsed.evidence, result, signal))) {
            withdrawToolObservation(message);
        }
    }
}

async function projectHistoryObservationsAsync(
    history: ChatMessage[],
    revalidations: ReadonlyMap<string, VaultObservationRevalidation>,
    signal?: AbortSignal,
): Promise<void> {
    const task = createCooperativeTask(signal);
    for (let index = history.length - 1; index >= 0; index -= 1) {
        await task.checkpoint();
        const message = history[index];
        const state = evidenceState(message);
        if (!state.contract) continue;
        const evidence: VaultObservationEvidenceParseResult[] = [];
        for (const value of state.evidence) {
            await task.checkpoint();
            evidence.push(parseVaultObservationEvidence(value));
        }
        if (state.invalid || !state.hasEvidenceArray || state.evidence.length === 0
            || evidence.some(parsed => !parsed.ok) || evidence.some(parsed => {
            if (!parsed.ok) return true;
            const result = revalidations.get(parsed.evidence.observationId);
            if (!result || result.validItemIndexes.length !== parsed.evidence.items.length) return true;
            return result.aggregateCurrent !== true;
        })) {
            history.splice(index, 1);
        }
    }
}

async function projectStructuredObservation(
    message: Extract<PaAgentMessage, { role: "toolResult" }>,
    evidence: VaultObservationEvidence,
    result: VaultObservationRevalidation,
    signal?: AbortSignal,
): Promise<boolean> {
    let envelope: { tool?: unknown; status?: unknown; observation?: Record<string, unknown> };
    try {
        envelope = JSON.parse(message.content.promptText) as typeof envelope;
    } catch {
        return false;
    }
    if (envelope.tool !== evidence.tool || envelope.status !== "ok" || !envelope.observation) return false;
    const observation = envelope.observation;
    if (!result || !Array.isArray(result.validItemIndexes)
        || result.validItemIndexes.length !== new Set(result.validItemIndexes).size
        || result.validItemIndexes.some(index => !Number.isSafeInteger(index) || index < 0 || index >= evidence.items.length)
        || typeof result.aggregateCurrent !== "boolean") {
        return false;
    }
    if (evidence.tool !== "query_notes" && evidence.tool !== "search_vault_snippets") {
        return result.validItemIndexes.length === evidence.items.length
            && result.aggregateCurrent === true
            && await hashObservationValue(observation, signal) === evidence.items[0].outputDigest;
    }
    const matches = observation.matches as unknown[];
    if (!Array.isArray(matches)) return false;
    if (matches.length !== evidence.items.length) return false;
    for (const [index, item] of evidence.items.entries()) {
        const match = matches[index];
        if (!match || typeof match !== "object" || Array.isArray(match)) return false;
        const matchRecord = match as Record<string, unknown>;
        if (matchRecord.path !== item.path) return false;
        const digest = await hashObservationValue(match, signal);
        if (digest !== item.outputDigest) return false;
    }
    const retainedIndexes = new Set(result.validItemIndexes);
    const allItemsValid = evidence.items.every((_item, index) => retainedIndexes.has(index));
    if (allItemsValid && result.aggregateCurrent === true) {
        synchronizeProjectedSearchFact(message, evidence, retainedIndexes);
        return true;
    }
    if (retainedIndexes.size === 0) return false;
    const originalMatches = [...matches];
    const projectedMatches = originalMatches.filter((_match, index) => retainedIndexes.has(index));
    const projectedObservation: Record<string, unknown> = {
        ...(evidence.tool === "search_vault_snippets" ? { kind: observation.kind } : {}),
        ...(observation.query === undefined ? {} : { query: observation.query }),
        ...(evidence.tool === "search_vault_snippets" && observation.scope !== undefined ? { scope: observation.scope } : {}),
        ...(evidence.tool === "search_vault_snippets" ? { part: observation.part, caseSensitive: observation.caseSensitive } : {}),
        ...(evidence.tool === "search_vault_snippets"
            ? projectSnippetQuoteFields(observation, projectedMatches)
            : {}),
        matches: projectedMatches,
        matchCount: projectedMatches.length,
        matchCountKind: "lower-bound",
        coverage: { state: "partial" },
        partialResultGuidance: evidence.tool === "query_notes"
            ? "Some matches are no longer current. Re-query for current ordering and full coverage."
            : "Some snippets are no longer current. Re-search for current pagination and full coverage.",
    };
    envelope.observation = projectedObservation;
    message.content.promptText = JSON.stringify(envelope);
    message.content.sourceRecords = (message.content.sourceRecords ?? []).filter(record => {
        if (!record.path) return false;
        return evidence.items.some((item, index) => retainedIndexes.has(index) && item.path === record.path);
    });
    message.content.metadata = {
        ...message.content.metadata,
        vaultObservationEvidence: await rebindStructuredEvidence(evidence, observation, result, originalMatches, signal),
        vaultObservationContractVersion: 1,
    };
    synchronizeProjectedSearchFact(message, evidence, retainedIndexes);
    return projectedMatches.length > 0;
}

/** Quote facts describe the retained returned subset, never the withdrawn whole scan. */
function projectSnippetQuoteFields(
    observation: Record<string, unknown>,
    matches: readonly unknown[],
): Record<string, unknown> {
    if (observation.mode !== "quotes") return {};
    const { quoteCount, quotedNotes } = countVaultSnippetQuotes(matches);
    return {
        mode: "quotes",
        quoteCount,
        quoteCoverage: {
            state: quotedNotes === matches.length ? "complete" : "partial",
            returnedNotes: matches.length,
            quotedNotes,
        },
    };
}

function synchronizeProjectedSearchFact(
    message: Extract<PaAgentMessage, { role: "toolResult" }>,
    evidence: Extract<VaultObservationEvidence, { tool: "query_notes" | "search_vault_snippets" }>,
    retainedIndexes: ReadonlySet<number>,
): void {
    const sourceRefs = [...new Set(evidence.items.filter((_item, index) => retainedIndexes.has(index))
        .map(item => item.path))];
    if (sourceRefs.length > 0) {
        message.content.resultFact = { kind: "evidence", sourceRefs };
        return;
    }
    const expectedSearch = evidence.tool === "query_notes" ? "metadata" : "snippet";
    if (message.content.resultFact?.kind !== "no_match"
        || message.content.resultFact.search !== expectedSearch) delete message.content.resultFact;
}

async function rebindStructuredEvidence(
    evidence: Extract<VaultObservationEvidence, { tool: "query_notes" | "search_vault_snippets" }>,
    observation: Record<string, unknown>,
    result: VaultObservationRevalidation,
    originalMatches: readonly unknown[],
    signal?: AbortSignal,
): Promise<VaultObservationEvidence> {
    const retained = new Set(result.validItemIndexes);
    if (evidence.tool === "query_notes") {
        const copy = await cloneCanonicalContextJsonAsync(evidence, signal) as Extract<typeof evidence, { tool: "query_notes" }>;
        const originalItems = copy.items;
        copy.items = [];
        for (const [index, item] of originalItems.entries()) {
            if (!retained.has(index)) continue;
            copy.items.push({
                ...item,
                index: copy.items.length,
                outputDigest: await hashObservationValue(originalMatches[index], signal),
            });
        }
        copy.coverage = {
            ...copy.coverage,
            state: "partial",
        };
        copy.aggregate.completeCandidateSet = false;
        copy.aggregate.projectionComplete = false;
        return copy;
    }
    const copy = await cloneCanonicalContextJsonAsync(evidence, signal) as Extract<typeof evidence, { tool: "search_vault_snippets" }>;
    const originalItems = copy.items;
    copy.items = [];
    for (const [index, item] of originalItems.entries()) {
        if (!retained.has(index)) continue;
        copy.items.push({
                ...item,
                index: copy.items.length,
            outputDigest: await hashObservationValue(originalMatches[index], signal),
        });
    }
    copy.coverage = {
        ...copy.coverage,
        state: "partial",
    };
    return copy;
}

function withdrawToolObservation(message: Extract<PaAgentMessage, { role: "toolResult" }>): void {
    message.content.promptText = JSON.stringify({
        tool: message.toolName,
        status: "unavailable",
        error: "Vault observation evidence is currently unavailable.",
    });
    message.content.sourceRecords = [];
    message.content.resultFact = { kind: "unavailable", capability: message.toolName,
        reason: "vault_observation_unavailable" };
    message.content.metadata = {
        ...message.content.metadata,
        vaultObservationEvidenceInvalid: true,
        vaultObservationContractVersion: 1,
    };
    delete message.content.metadata.vaultObservationEvidence;
}

function parseSnippetPart(value: unknown): SearchVaultSnippetPart {
    return enumeration(value, ["body", "properties", "all"]);
}

function asRecord(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Vault observation value must be an object.");
    return value as Record<string, unknown>;
}

function expectKeys(record: Record<string, unknown>, required: readonly string[], optional: readonly string[] = []): void {
    const expected = new Set([...required, ...optional]);
    for (const key of Object.keys(record)) if (!expected.has(key)) throw new Error(`Unknown vault observation field: ${key}.`);
    for (const key of required) if (!Object.prototype.hasOwnProperty.call(record, key)) throw new Error(`Missing vault observation field: ${key}.`);
}

function string(value: unknown, name: string, max?: number): string {
    if (typeof value !== "string" || !value || (max !== undefined && value.length > max)) {
        throw new Error(`Invalid ${name}.`);
    }
    return value;
}

function path(value: unknown, max?: number): string {
    return string(value, "path", max);
}

function hash(value: unknown): string {
    if (typeof value !== "string" || !HASH40.test(value)) throw new Error("Invalid vault observation hash.");
    return value;
}

function boolean(value: unknown): boolean {
    if (typeof value !== "boolean") throw new Error("Invalid vault observation boolean.");
    return value;
}

function booleans(record: Record<string, unknown>, keys: readonly string[]): void {
    for (const key of keys) boolean(record[key]);
}

function safeInteger(value: unknown): number {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw new Error("Invalid vault observation integer.");
    return value;
}

function integers(record: Record<string, unknown>, keys: readonly string[]): void {
    for (const key of keys) safeInteger(record[key]);
}

function integer(value: unknown): number {
    return safeInteger(value);
}

function enumeration<T extends string>(value: unknown, values: readonly T[]): T {
    if (typeof value !== "string" || !values.includes(value as T)) throw new Error("Invalid vault observation enumeration.");
    return value as T;
}

function pathArray(value: unknown, name: string): string[] {
    if (!Array.isArray(value) || value.length > SCOPE_PATHS_MAX) throw new Error(`Invalid ${name}.`);
    return value.map(item => path(item));
}
