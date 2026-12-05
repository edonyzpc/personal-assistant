#!/usr/bin/env node

import { createHash } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_OFFICIAL_INPUT = "catalog-inputs/chat-model-catalog/official-records-v1.json";
const DEFAULT_OUTPUT = "src/ai-services/chat-model-catalog.json";

const ENDPOINT_BASE_URLS = {
    "dashscope-cn": "https://dashscope.aliyuncs.com/compatible-mode/v1",
    "dashscope-intl": "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
    openai: "https://api.openai.com/v1",
};

const NATIVE_LIST_URLS = {
    "dashscope-cn": "https://dashscope.aliyuncs.com/api/v1/models",
    "dashscope-intl": "https://dashscope-intl.aliyuncs.com/api/v1/models",
};

const CAPACITY_FIELDS = [
    "contextWindowTokens",
    "maxInputTokens",
    "maxOutputTokens",
];

const OFFICIAL_SOURCE_HOSTS = new Set([
    "www.alibabacloud.com",
    "help.aliyun.com",
    "developers.openai.com",
]);

function isRecord(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function positiveSafeInteger(value) {
    return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function compareStrings(left, right) {
    return left < right ? -1 : left > right ? 1 : 0;
}

function entryKey(endpointId, modelId, thinking) {
    return `${endpointId}\u0000${modelId}\u0000${thinking ? "thinking" : "default"}`;
}

function snapshotEntryKey(entry) {
    return entryKey(entry.endpointId, entry.modelId, entry.thinking);
}

function compareEntries(left, right) {
    return compareStrings(left.endpointId, right.endpointId)
        || compareStrings(left.modelId, right.modelId)
        || Number(left.thinking) - Number(right.thinking);
}

function parseHttpsUrl(value, context) {
    const url = new URL(value);
    if (url.protocol !== "https:") {
        throw new Error(`${context} must use HTTPS.`);
    }
    return url;
}

function officialSourceName(url) {
    if (url.hostname === "developers.openai.com") {
        return "OpenAI public model documentation";
    }
    return "Alibaba Cloud Model Studio public model page";
}

function readCapacities(values, context) {
    const result = {};
    for (const field of CAPACITY_FIELDS) {
        const value = values[field];
        if (value === undefined) continue;
        if (!positiveSafeInteger(value)) {
            throw new Error(`${context} ${field} must be a positive safe integer.`);
        }
        result[field] = value;
    }
    return result;
}

function createCapacityEntry({ endpointId, modelId, thinking, sourceId, values }) {
    const entry = {
        endpointId,
        modelId,
        thinking,
        provenance: {},
    };
    for (const field of CAPACITY_FIELDS) {
        if (values[field] === undefined) continue;
        entry[field] = values[field];
        entry.provenance[field] = sourceId;
    }
    return entry;
}

function addOrMergeEntry(entries, candidate, { overrideFields = true } = {}) {
    const key = snapshotEntryKey(candidate);
    const existing = entries.get(key);
    if (!existing) {
        entries.set(key, structuredClone(candidate));
        return;
    }

    for (const field of CAPACITY_FIELDS) {
        if (candidate[field] === undefined) continue;
        if (!overrideFields && existing[field] !== undefined) continue;
        existing[field] = candidate[field];
        existing.provenance[field] = candidate.provenance[field];
    }
}

function sourceIdForHash(sourceSha256) {
    return `official:public:${sourceSha256.slice(0, 16)}`;
}

export function parseOfficialRecords(input) {
    if (!isRecord(input) || input.version !== 1 || !Array.isArray(input.records)) {
        throw new Error("Official records input must be version 1 with a records array.");
    }

    const entries = new Map();
    const sourceIndex = new Map();
    const reviewedDates = [];

    for (const record of input.records) {
        if (!isRecord(record)) throw new Error("Official record must be an object.");
        const endpointId = record.route;
        if (!Object.hasOwn(ENDPOINT_BASE_URLS, endpointId)) {
            throw new Error(`Official record has an unsupported route: ${String(endpointId)}`);
        }
        if (typeof record.modelId !== "string" || record.modelId.length === 0) {
            throw new Error("Official record is missing an exact model ID.");
        }
        if (typeof record.observedDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(record.observedDate)) {
            throw new Error(`Official record has an invalid observed date: ${record.modelId}`);
        }
        if (typeof record.sourceSha256 !== "string" || !/^[0-9a-f]{64}$/.test(record.sourceSha256)) {
            throw new Error(`Official record has an invalid source SHA-256: ${record.modelId}`);
        }
        if (typeof record.sourceUrl !== "string") {
            throw new Error(`Official record is missing a source URL: ${record.modelId}`);
        }

        const sourceUrl = parseHttpsUrl(record.sourceUrl, "Official record source URL");
        if (!OFFICIAL_SOURCE_HOSTS.has(sourceUrl.hostname)) {
            throw new Error(`Unsupported official source host: ${sourceUrl.hostname}`);
        }
        const sourceId = sourceIdForHash(record.sourceSha256);
        const source = sourceIndex.get(sourceId);
        if (source === undefined) {
            sourceIndex.set(sourceId, {
                id: sourceId,
                kind: "official",
                name: officialSourceName(sourceUrl),
                url: record.sourceUrl,
                sourceSha256: record.sourceSha256,
                reviewedAt: record.observedDate,
                endpoints: new Set([endpointId]),
            });
        } else {
            if (source.url !== record.sourceUrl || source.sourceSha256 !== record.sourceSha256) {
                throw new Error("Official source ID collision with a different URL or digest.");
            }
            source.endpoints.add(endpointId);
        }
        reviewedDates.push(record.observedDate);

        if (!isRecord(record.general)) {
            throw new Error(`Official record has no general mode: ${record.modelId}`);
        }
        const general = readCapacities(record.general, `Official general mode for ${endpointId}/${record.modelId}`);
        if (Object.keys(general).length === 0) {
            throw new Error(`Official general mode has no capacity fields: ${endpointId}/${record.modelId}`);
        }
        addOrMergeEntry(entries, createCapacityEntry({
            endpointId,
            modelId: record.modelId,
            thinking: false,
            sourceId,
            values: general,
        }));

        if (record.thinking !== undefined) {
            if (!isRecord(record.thinking)) {
                throw new Error(`Official thinking mode is not an object: ${endpointId}/${record.modelId}`);
            }
            const thinking = readCapacities(
                record.thinking,
                `Official thinking mode for ${endpointId}/${record.modelId}`,
            );
            if (thinking.contextWindowTokens === undefined
                && general.contextWindowTokens !== undefined) {
                thinking.contextWindowTokens = general.contextWindowTokens;
            }
            if (Object.keys(thinking).length > 0) {
                addOrMergeEntry(entries, createCapacityEntry({
                    endpointId,
                    modelId: record.modelId,
                    thinking: true,
                    sourceId,
                    values: thinking,
                }));
            }
        }
    }

    const sources = Object.fromEntries([...sourceIndex.entries()]
        .map(([id, source]) => [id, {
            kind: source.kind,
            name: source.name,
            url: source.url,
            sourceSha256: source.sourceSha256,
            reviewedAt: source.reviewedAt,
            endpoints: [...source.endpoints].sort(compareStrings),
        }])
        .sort(([left], [right]) => compareStrings(left, right)));

    return {
        entries,
        sources,
        reviewedAt: reviewedDates.sort().at(-1),
        recordCount: input.records.length,
        omittedCandidateCount: Array.isArray(input.omittedCandidates)
            ? input.omittedCandidates.length
            : 0,
    };
}

export function parseCommunityCandidates(input) {
    if (!isRecord(input)) {
        throw new Error("Community input must be a JSON object.");
    }
    const providerEndpoints = {
        "alibaba-cn": "dashscope-cn",
        alibaba: "dashscope-intl",
        openai: "openai",
    };
    const candidates = new Set();

    for (const [providerId, endpointId] of Object.entries(providerEndpoints)) {
        const provider = input[providerId];
        if (!isRecord(provider) || !isRecord(provider.models)) {
            throw new Error(`Community input is missing provider models: ${providerId}`);
        }
        for (const [modelId, model] of Object.entries(provider.models)) {
            if (!isRecord(model) || model.id !== modelId) continue;
            const output = model.modalities?.output;
            if (Array.isArray(output) && output.includes("text")) {
                candidates.add(entryKey(endpointId, modelId, false));
            }
        }
    }

    return [...candidates].sort(compareStrings);
}

function nativePages(input) {
    if (Array.isArray(input?.pages)) return input.pages;
    return [input];
}

function nativePageSummary(page, endpointId) {
    if (!isRecord(page) || page.code !== null || page.success !== true || !isRecord(page.output)) {
        throw new Error(`Native feed for ${endpointId} is not a successful documented payload.`);
    }
    const output = page.output;
    if (!positiveSafeInteger(output.total) && output.total !== 0) {
        throw new Error(`Native feed for ${endpointId} has an invalid output.total.`);
    }
    if (!positiveSafeInteger(output.page_no) || !positiveSafeInteger(output.page_size)) {
        throw new Error(`Native feed for ${endpointId} has invalid paging metadata.`);
    }
    if (!Array.isArray(output.models)) {
        throw new Error(`Native feed for ${endpointId} has no output.models array.`);
    }
    return {
        total: output.total,
        pageNo: output.page_no,
        pageSize: output.page_size,
        rows: output.models,
    };
}

export function parseNativeFeed(input, {
    endpointId,
    sourceUrl,
    reviewedAt,
}) {
    if (!Object.hasOwn(NATIVE_LIST_URLS, endpointId)) {
        throw new Error(`Unsupported native endpoint: ${endpointId}`);
    }
    if (!isRecord(input)) {
        throw new Error("Native input must be a JSON object with pages.");
    }
    if (input.endpointId !== undefined && input.endpointId !== endpointId) {
        throw new Error("Native input endpoint does not match --native-endpoint.");
    }

    const resolvedSourceUrl = sourceUrl ?? NATIVE_LIST_URLS[endpointId];
    if (resolvedSourceUrl !== NATIVE_LIST_URLS[endpointId]) {
        throw new Error(`Native source URL must be the stock endpoint for ${endpointId}.`);
    }

    const pages = nativePages(input);
    const summaries = pages.map((page) => nativePageSummary(page, endpointId));
    if (summaries.length === 0) throw new Error(`Native feed for ${endpointId} has no pages.`);

    const total = summaries[0].total;
    const pageSize = summaries[0].pageSize;
    if (summaries.some((summary) => summary.total !== total || summary.pageSize !== pageSize)) {
        throw new Error(`Native feed for ${endpointId} has inconsistent paging metadata.`);
    }
    for (let index = 0; index < summaries.length; index += 1) {
        if (summaries[index].pageNo !== index + 1) {
            throw new Error(
                `Incomplete native feed for ${endpointId}: expected page ${index + 1}, got ${summaries[index].pageNo}.`,
            );
        }
    }

    const expectedPageCount = Math.ceil(total / pageSize);
    if (total > 0 && summaries.length !== expectedPageCount) {
        throw new Error(
            `Incomplete native feed for ${endpointId}: got ${summaries.length} of ${expectedPageCount} pages.`,
        );
    }
    if (total === 0 && summaries.length > 1) {
        throw new Error(`Native feed for ${endpointId} has unexpected pages for an empty list.`);
    }
    summaries.forEach((summary, index) => {
        const isLastPage = index === summaries.length - 1;
        let expectedRows = pageSize;
        if (total === 0) {
            expectedRows = 0;
        } else if (isLastPage) {
            expectedRows = total - pageSize * (expectedPageCount - 1);
        }
        if (summary.rows.length !== expectedRows) {
            throw new Error(
                `Incomplete native feed for ${endpointId}: page ${summary.pageNo} has ${summary.rows.length} of ${expectedRows} rows.`,
            );
        }
    });

    const entries = new Map();
    const rows = summaries.flatMap((summary) => summary.rows);
    for (const row of rows) {
        if (!isRecord(row)) throw new Error("Native model row is not an object.");
        const modelId = row.model;
        if (typeof modelId !== "string" || modelId.length === 0) {
            throw new Error("Native model row is missing its exact model field.");
        }
        const responseModality = row.inference_metadata?.response_modality;
        if (!Array.isArray(responseModality) || !responseModality.includes("Text")) continue;

        const modelInfo = isRecord(row.model_info) ? row.model_info : {};
        const sourceId = `official:native:${endpointId}`;
        const general = {
            contextWindowTokens: modelInfo.context_window,
            maxInputTokens: modelInfo.max_input_tokens,
            maxOutputTokens: modelInfo.max_output_tokens,
        };
        const thinking = {
            contextWindowTokens: modelInfo.context_window,
            maxInputTokens: modelInfo.reasoning_max_input_tokens,
            maxOutputTokens: modelInfo.reasoning_max_output_tokens,
        };
        const hasReasoningFields = ["maxInputTokens", "maxOutputTokens"]
            .some((field) => positiveSafeInteger(thinking[field]));

        if (CAPACITY_FIELDS.some((field) => positiveSafeInteger(general[field]))) {
            addOrMergeEntry(entries, createCapacityEntry({
                endpointId,
                modelId,
                thinking: false,
                sourceId,
                values: readCapacities(general, `Native general mode for ${endpointId}/${modelId}`),
            }));
        }
        if (hasReasoningFields) {
            addOrMergeEntry(entries, createCapacityEntry({
                endpointId,
                modelId,
                thinking: true,
                sourceId,
                values: readCapacities(thinking, `Native thinking mode for ${endpointId}/${modelId}`),
            }));
        }
    }

    return {
        endpointId,
        entries,
        source: {
            id: `official:native:${endpointId}`,
            kind: "official",
            name: "DashScope native model list",
            url: resolvedSourceUrl,
            reviewedAt,
            endpoints: [endpointId],
        },
    };
}

function trustedPreviousEntry(entry, sources) {
    if (!isRecord(entry) || typeof entry.endpointId !== "string"
        || typeof entry.modelId !== "string" || typeof entry.thinking !== "boolean") {
        return undefined;
    }
    const trusted = {};
    const provenance = {};
    for (const field of CAPACITY_FIELDS) {
        const sourceId = entry.provenance?.[field];
        if (!positiveSafeInteger(entry[field]) || typeof sourceId !== "string") continue;
        if (sources[sourceId]?.kind !== "official") continue;
        trusted[field] = entry[field];
        provenance[field] = sourceId;
    }
    if (Object.keys(trusted).length === 0) return undefined;
    return {
        endpointId: entry.endpointId,
        modelId: entry.modelId,
        thinking: entry.thinking,
        ...trusted,
        provenance,
    };
}

function entryChangedFields(previous, current) {
    return CAPACITY_FIELDS.filter((field) => !Object.is(previous[field], current[field]));
}

function buildDiff(previousEntries, nextEntries, { allowRemovals, preservedKeys }) {
    const previousBy = new Map(previousEntries.map((entry) => [snapshotEntryKey(entry), entry]));
    const nextBy = new Map(nextEntries.map((entry) => [snapshotEntryKey(entry), entry]));
    const added = [];
    const changed = [];
    for (const [key, entry] of nextBy) {
        const old = previousBy.get(key);
        if (old === undefined) {
            added.push(key);
            continue;
        }
        const changedFields = entryChangedFields(old, entry);
        const changedProvenance = CAPACITY_FIELDS.some((field) => (
            old.provenance?.[field] !== entry.provenance?.[field]
        ));
        if (changedFields.length > 0 || changedProvenance) {
            changed.push({ key, changedFields });
        }
    }
    const absent = [...previousBy.keys()].filter((key) => !nextBy.has(key));
    return {
        added,
        changed,
        preservedFromPrevious: allowRemovals ? 0 : preservedKeys.length,
        removed: allowRemovals ? absent : [],
    };
}

function validateSnapshot(snapshot) {
    const endpointIds = new Set(Object.keys(snapshot.endpoints));
    const sourceIds = new Set(Object.keys(snapshot.sources));
    const keys = new Set();
    for (const entry of snapshot.entries) {
        if (!endpointIds.has(entry.endpointId)) {
            throw new Error(`Unknown catalog endpoint: ${entry.endpointId}`);
        }
        if (typeof entry.modelId !== "string" || entry.modelId.length === 0) {
            throw new Error("Catalog entry has an invalid model ID.");
        }
        if (typeof entry.thinking !== "boolean") {
            throw new Error(`Catalog thinking mode is invalid: ${entry.modelId}`);
        }
        if (entry.aliases !== undefined) {
            throw new Error(`Catalog entry must not contain aliases: ${entry.modelId}`);
        }
        if (CAPACITY_FIELDS.every((field) => !positiveSafeInteger(entry[field]))) {
            throw new Error(`Catalog entry has no capacity fields: ${entry.modelId}`);
        }
        const key = snapshotEntryKey(entry);
        if (keys.has(key)) throw new Error(`Duplicate catalog key: ${key}`);
        keys.add(key);
        for (const field of CAPACITY_FIELDS) {
            if (entry[field] !== undefined && !positiveSafeInteger(entry[field])) {
                throw new Error(`Invalid catalog field ${field} for ${entry.modelId}.`);
            }
            if (entry[field] !== undefined && entry.provenance?.[field] === undefined) {
                throw new Error(`Missing provenance for ${entry.modelId}/${field}.`);
            }
            const sourceId = entry.provenance?.[field];
            if (sourceId !== undefined && !sourceIds.has(sourceId)) {
                throw new Error(`Unknown provenance source: ${sourceId}`);
            }
            if (sourceId !== undefined && snapshot.sources[sourceId].kind !== "official") {
                throw new Error(`Non-official provenance source: ${sourceId}`);
            }
        }
    }
    for (const [id, source] of Object.entries(snapshot.sources)) {
        if (source.kind !== "official") throw new Error(`Non-official catalog source: ${id}`);
        const url = parseHttpsUrl(source.url, `Catalog source ${id}`);
        if (!OFFICIAL_SOURCE_HOSTS.has(url.hostname)
            && !Object.values(NATIVE_LIST_URLS).includes(source.url)) {
            throw new Error(`Unsupported catalog source URL: ${source.url}`);
        }
        if (!Array.isArray(source.endpoints)
            || source.endpoints.some((endpointId) => !endpointIds.has(endpointId))) {
            throw new Error(`Catalog source has invalid endpoints: ${id}`);
        }
    }
}

export function buildChatModelCatalog({
    officialInput,
    nativeFeeds = [],
    previousSnapshot,
    officialInputSha256,
    officialInputId = "official-records-v1",
    catalogVersion,
    reviewedAt,
    allowRemovals = false,
}) {
    if (!/^[0-9a-f]{64}$/.test(officialInputSha256 ?? "")) {
        throw new Error("Official input SHA-256 must be 64 lowercase hex characters.");
    }

    const official = parseOfficialRecords(officialInput);
    const resolvedReviewedAt = reviewedAt ?? official.reviewedAt;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(resolvedReviewedAt)) {
        throw new Error("Reviewed date must use YYYY-MM-DD.");
    }
    const resolvedCatalogVersion = catalogVersion ?? `${resolvedReviewedAt}.0`;
    if (typeof resolvedCatalogVersion !== "string" || resolvedCatalogVersion.length === 0) {
        throw new Error("Catalog version must be a non-empty string.");
    }

    const entries = new Map(official.entries);
    const sources = { ...official.sources };
    for (const feed of nativeFeeds) {
        for (const entry of feed.entries.values()) {
            addOrMergeEntry(entries, entry, { overrideFields: true });
        }
        sources[feed.source.id] = {
            ...feed.source,
            reviewedAt: feed.source.reviewedAt ?? resolvedReviewedAt,
        };
    }

    const previousSources = isRecord(previousSnapshot?.sources)
        ? previousSnapshot.sources
        : {};
    const previousEntries = (Array.isArray(previousSnapshot?.entries) ? previousSnapshot.entries : [])
        .map((entry) => trustedPreviousEntry(entry, previousSources))
        .filter((entry) => entry !== undefined);
    const preservedKeys = [];
    if (!allowRemovals) {
        for (const entry of previousEntries) {
            const key = snapshotEntryKey(entry);
            if (entries.has(key)) {
                addOrMergeEntry(entries, entry, { overrideFields: false });
            } else {
                entries.set(key, structuredClone(entry));
                preservedKeys.push(key);
            }
        }
    }

    for (const entry of entries.values()) {
        for (const sourceId of Object.values(entry.provenance)) {
            if (sources[sourceId] === undefined && previousSources[sourceId] !== undefined) {
                sources[sourceId] = previousSources[sourceId];
            }
        }
    }

    const sortedEntries = [...entries.values()].sort(compareEntries);
    const sortedSources = Object.fromEntries(Object.entries(sources)
        .sort(([left], [right]) => compareStrings(left, right)));
    const snapshot = {
        schemaVersion: 2,
        catalogVersion: resolvedCatalogVersion,
        reviewedAt: resolvedReviewedAt,
        input: {
            id: officialInputId,
            sha256: officialInputSha256,
            version: 1,
            recordCount: official.recordCount,
            omittedCandidateCount: official.omittedCandidateCount,
        },
        endpoints: Object.fromEntries(Object.entries(ENDPOINT_BASE_URLS)
            .sort(([left], [right]) => compareStrings(left, right))
            .map(([endpointId, baseUrl]) => [endpointId, { baseUrl }])),
        normalization: {
            modelIds: "exact-case-sensitive",
            aliases: "none",
            canonicalModelIds: "not-aliases",
            baseUrls: "exact-stock-https-base-url",
        },
        mergePolicy: [
            "Match the service endpoint, full model ID, and thinking mode exactly; preserve case and namespace.",
            "Only official public/native fields enter the catalog; models.dev numeric values are candidate differences only.",
            "Official fields override matching prior fields; an absent official field keeps a prior reviewed field.",
            "Official thinking mode uses the model-wide context window unless it has an explicit mode-specific window; input and output limits remain mode-specific.",
            "Native imports require the documented successful payload and all sequential pages and rows; complete labels do not replace missing pages.",
            "An absent route preserves prior official entries and their source references unless removal is explicitly allowed.",
        ],
        sources: sortedSources,
        entries: sortedEntries,
    };
    validateSnapshot(snapshot);

    return {
        snapshot,
        diff: buildDiff(previousEntries, snapshot.entries, { allowRemovals, preservedKeys }),
    };
}

async function fetchNativeFeed({ endpointId, apiKeyEnvName, reviewedAt }) {
    const apiKey = process.env[apiKeyEnvName];
    if (typeof apiKey !== "string" || apiKey.length === 0) {
        throw new Error(`Missing explicit maintainer API key environment variable: ${apiKeyEnvName}`);
    }

    const baseUrl = NATIVE_LIST_URLS[endpointId];
    const pages = [];
    let rowCount = 0;
    for (let pageNo = 1; pageNo <= 100; pageNo += 1) {
        const requestUrl = new URL(baseUrl);
        requestUrl.searchParams.set("page_no", String(pageNo));
        requestUrl.searchParams.set("page_size", "100");
        const response = await fetch(requestUrl, {
            headers: { Authorization: `Bearer ${apiKey}` },
            redirect: "manual",
        });
        if (!response.ok) {
            throw new Error(`Native catalog fetch failed for ${endpointId}: HTTP ${response.status}`);
        }
        if (response.url !== requestUrl.toString()) {
            throw new Error(`Native catalog fetch for ${endpointId} was redirected.`);
        }
        const page = await response.json();
        pages.push(page);
        const summary = nativePageSummary(page, endpointId);
        rowCount += summary.rows.length;
        if (rowCount >= summary.total) break;
    }
    return parseNativeFeed({ endpointId, pages }, { endpointId, reviewedAt });
}

function usage() {
    return [
        "Usage: node scripts/generate-chat-model-catalog.mjs [options]",
        "",
        "Options:",
        "  --official <file>              Official records JSON (default: catalog-inputs/chat-model-catalog/official-records-v1.json)",
        "  --output <file>                Generated runtime catalog (default: src/ai-services/chat-model-catalog.json)",
        "  --previous <file>              Previous catalog to preserve official fields/routes (default: output)",
        "  --native <file> --native-endpoint <id>",
        "                                 Import a saved DashScope native page set; repeat the pair for multiple regions",
        "  --fetch-native --native-endpoint <id>",
        "                                 Fetch the exact stock DashScope native endpoint; requires an API key env var",
        "  --native-api-key-env <name>    API key environment variable for native fetch (default: DASHSCOPE_API_KEY)",
        "  --community-input <file>       models.dev export used only to report candidate differences",
        "  --expected-source-sha256 <hex> Optional audit pin for this run; future deliberate revisions may change it",
        "  --catalog-version <value>      Catalog version (default: <reviewed-date>.0)",
        "  --reviewed-at <date>           Review date (default: latest official observedDate)",
        "  --allow-removals               Allow this deliberate revision to drop prior official entries/fields",
        "  --json                         Print a JSON generation summary",
        "  --help                         Show this help",
    ].join("\n");
}

function parseArgs(argv) {
    const options = {
        official: DEFAULT_OFFICIAL_INPUT,
        output: DEFAULT_OUTPUT,
        previous: undefined,
        native: [],
        nativeEndpoint: [],
        fetch: false,
        nativeApiKeyEnv: "DASHSCOPE_API_KEY",
        communityInput: undefined,
        expectedSourceSha256: undefined,
        catalogVersion: undefined,
        reviewedAt: undefined,
        allowRemovals: false,
        json: false,
    };

    for (let index = 0; index < argv.length; index += 1) {
        const arg = argv[index];
        const nextValue = () => {
            index += 1;
            if (index >= argv.length || argv[index].startsWith("--")) {
                throw new Error(`Missing value for ${arg}`);
            }
            return argv[index];
        };
        switch (arg) {
            case "--official": options.official = nextValue(); break;
            case "--output": options.output = nextValue(); break;
            case "--previous": options.previous = nextValue(); break;
            case "--native": options.native.push(nextValue()); break;
            case "--native-endpoint": options.nativeEndpoint.push(nextValue()); break;
            case "--fetch-native": options.fetch = true; break;
            case "--native-api-key-env": options.nativeApiKeyEnv = nextValue(); break;
            case "--community-input": options.communityInput = nextValue(); break;
            case "--expected-source-sha256": options.expectedSourceSha256 = nextValue(); break;
            case "--catalog-version": options.catalogVersion = nextValue(); break;
            case "--reviewed-at": options.reviewedAt = nextValue(); break;
            case "--allow-removals": options.allowRemovals = true; break;
            case "--json": options.json = true; break;
            case "--help":
                console.log(usage());
                process.exit(0);
                break;
            default:
                throw new Error(`Unknown argument: ${arg}`);
        }
    }
    return options;
}

async function readJsonFile(path) {
    return JSON.parse(await readFile(path, "utf8"));
}

function communityReport(candidates, snapshot) {
    if (candidates === undefined) return undefined;
    const officialKeys = new Set(snapshot.entries
        .filter((entry) => !entry.thinking)
        .map(snapshotEntryKey));
    const candidateKeys = new Set(candidates);
    return {
        candidateCount: candidates.length,
        officialCovered: [...officialKeys].filter((key) => candidateKeys.has(key)).length,
        communityOnlyCandidates: candidates.filter((key) => !officialKeys.has(key)),
        officialOnlyKeys: [...officialKeys].filter((key) => !candidateKeys.has(key)),
    };
}

async function main() {
    const options = parseArgs(process.argv.slice(2));
    if (options.native.length > 0 && options.native.length !== options.nativeEndpoint.length) {
        throw new Error("Each --native input needs one --native-endpoint value.");
    }
    if ((options.native.length > 0 || options.fetch) && options.nativeEndpoint.length === 0) {
        throw new Error("--native-endpoint is required with --native or --fetch-native.");
    }

    const officialInput = await readJsonFile(options.official);
    const officialInputBytes = await readFile(options.official);
    const officialInputSha256 = createHash("sha256").update(officialInputBytes).digest("hex");
    if (options.expectedSourceSha256 !== undefined
        && officialInputSha256 !== options.expectedSourceSha256) {
        throw new Error(
            `Official input SHA-256 mismatch. Expected ${options.expectedSourceSha256}, got ${officialInputSha256}.`,
        );
    }

    let previousSnapshot;
    try {
        previousSnapshot = await readJsonFile(options.previous ?? options.output);
    } catch (error) {
        if (error?.code !== "ENOENT") throw error;
    }

    const nativeFeeds = [];
    for (let index = 0; index < options.native.length; index += 1) {
        const input = await readJsonFile(options.native[index]);
        nativeFeeds.push(parseNativeFeed(input, {
            endpointId: options.nativeEndpoint[index],
            reviewedAt: options.reviewedAt,
        }));
    }
    if (options.fetch) {
        for (const endpointId of new Set(options.nativeEndpoint)) {
            nativeFeeds.push(await fetchNativeFeed({
                endpointId,
                apiKeyEnvName: options.nativeApiKeyEnv,
                reviewedAt: options.reviewedAt,
            }));
        }
    }

    const { snapshot, diff } = buildChatModelCatalog({
        officialInput,
        nativeFeeds,
        previousSnapshot,
        officialInputSha256,
        officialInputId: basename(options.official).replace(/\.json$/, ""),
        catalogVersion: options.catalogVersion,
        reviewedAt: options.reviewedAt,
        allowRemovals: options.allowRemovals,
    });

    let candidates;
    if (options.communityInput !== undefined) {
        candidates = parseCommunityCandidates(await readJsonFile(options.communityInput));
    }

    const output = `${JSON.stringify(snapshot, null, 2)}\n`;
    const temporaryOutput = `${options.output}.tmp`;
    await writeFile(temporaryOutput, output, "utf8");
    await rename(temporaryOutput, options.output);

    const summary = {
        output: options.output,
        entries: snapshot.entries.length,
        sources: Object.keys(snapshot.sources).length,
        officialRecords: snapshot.input.recordCount,
        officialInputSha256,
        diff,
        community: communityReport(candidates, snapshot),
    };
    if (options.json) {
        console.log(JSON.stringify(summary, null, 2));
    } else {
        console.log(`Generated ${summary.entries} catalog entries from ${summary.officialRecords} official records: ${options.output}`);
        console.log(`Added ${diff.added.length}, changed ${diff.changed.length}, `
            + `preserved ${diff.preservedFromPrevious}, removed ${diff.removed.length}.`);
    }
}

const directRun = process.argv[1] !== undefined
    && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (directRun) {
    main().catch((error) => {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
    });
}
