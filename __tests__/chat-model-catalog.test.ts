import { describe, expect, it } from "@jest/globals";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
    CHAT_MODEL_CATALOG_SNAPSHOT,
    getCatalogChatSpec,
} from "../src/ai-services/chat-model-catalog";
import {
    FALLBACK_CHAT_CONTEXT_WINDOW_TOKENS,
    resolveChatContextWindow,
} from "../src/ai-services/chat-model-context-window";

const ROOT = join(__dirname, "..");
const OFFICIAL_RECORDS_PATH = join(
    ROOT,
    "catalog-inputs/chat-model-catalog/official-records-v1.json",
);
const OFFICIAL_RECORDS = JSON.parse(readFileSync(OFFICIAL_RECORDS_PATH, "utf8")) as {
    version: number;
    records: Array<{
        route: "dashscope-cn" | "dashscope-intl" | "openai";
        modelId: string;
        observedDate: string;
        general: Record<"contextWindowTokens" | "maxInputTokens" | "maxOutputTokens", number | undefined>;
        thinking?: Record<"contextWindowTokens" | "maxInputTokens" | "maxOutputTokens", number | undefined>;
    }>;
    omittedCandidates: unknown[];
};
const OFFICIAL_REVIEWED_AT = OFFICIAL_RECORDS.records.reduce(
    (latest, record) => (record.observedDate > latest ? record.observedDate : latest),
    "",
);

const BASE_URLS = {
    "dashscope-cn": "https://dashscope.aliyuncs.com/compatible-mode/v1",
    "dashscope-intl": "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
    openai: "https://api.openai.com/v1",
} as const;

describe("chat model catalog", () => {
    it("matches every official record in normal and known thinking modes", () => {
        const differences: unknown[] = [];
        for (const record of OFFICIAL_RECORDS.records) {
            const expected = expectedCapacitySpec(record.general);
            const actual = getCatalogChatSpec(BASE_URLS[record.route], record.modelId, false);
            if (!specEquals(actual, expected)) {
                differences.push({ route: record.route, modelId: record.modelId, thinking: false, actual, expected });
            }

            if (record.thinking === undefined) continue;
            const expectedThinking = expectedCapacitySpec({
                ...record.thinking,
                contextWindowTokens: record.thinking.contextWindowTokens
                    ?? record.general.contextWindowTokens,
            });
            const actualThinking = getCatalogChatSpec(BASE_URLS[record.route], record.modelId, true);
            if (!specEquals(actualThinking, expectedThinking)) {
                differences.push({
                    route: record.route,
                    modelId: record.modelId,
                    thinking: true,
                    actual: actualThinking,
                    expected: expectedThinking,
                });
            }
        }

        expect(differences).toEqual([]);
    });

    it("uses the model-wide official window for documented thinking mode", () => {
        const flashSpec = getCatalogChatSpec(
            BASE_URLS["dashscope-cn"],
            "deepseek-v4.1-flash",
            true,
        );
        const flash = CHAT_MODEL_CATALOG_SNAPSHOT.entries.find((entry) => (
            entry.endpointId === "dashscope-cn"
            && entry.modelId === "deepseek-v4.1-flash"
            && entry.thinking
        ));
        const sourceId = flash?.provenance.contextWindowTokens;
        const source = sourceId === undefined
            ? undefined
            : CHAT_MODEL_CATALOG_SNAPSHOT.sources[sourceId];
        const officialFlashRecord = OFFICIAL_RECORDS.records.find((record) => (
            record.route === "dashscope-cn"
            && record.modelId === "deepseek-v4.1-flash"
        ));

        expect(flashSpec).toEqual({
            contextWindowTokens: 1_000_000,
            maxInputTokens: 1_000_000,
            maxOutputTokens: 393_216,
        });
        expect(flash?.contextWindowTokens).toBe(1_000_000);
        expect(flash?.provenance.contextWindowTokens).toBe(flash?.provenance.maxInputTokens);
        expect(source).toMatchObject({
            kind: "official",
            reviewedAt: officialFlashRecord?.observedDate,
        });

        for (const endpointId of ["dashscope-cn", "dashscope-intl"] as const) {
            expect(getCatalogChatSpec(BASE_URLS[endpointId], "qwen4-35b-a3b", true))
                .toEqual({ contextWindowTokens: 1_000_000 });
        }

        const resolved = resolveChatContextWindow({
            route: {
                connectionId: "test",
                endpoint: BASE_URLS["dashscope-cn"],
                model: "uncatalogued-thinking-model",
                thinking: true,
            },
        });

        expect(resolved.contextWindowTokens).toBe(FALLBACK_CHAT_CONTEXT_WINDOW_TOKENS);
        expect(resolved.windowSource).toBe("default");
        expect(resolved.maxInputTokens).toBeUndefined();
        expect(resolved.maxOutputTokens).toBeUndefined();

        for (const endpoint of [
            BASE_URLS["dashscope-cn"],
            BASE_URLS["dashscope-intl"],
        ] as const) {
            expect(getCatalogChatSpec(endpoint, "deepseek-v4-pro", true)).toEqual({
                contextWindowTokens: 1_000_000,
            });
        }
        expect(getCatalogChatSpec("https://custom.example/v1", "deepseek-v4-pro", true))
            .toBeUndefined();
    });

    it("preserves route-specific namespaces and missing official fields", () => {
        expect(getCatalogChatSpec(BASE_URLS["dashscope-cn"], "MiniMax/MiniMax-M4", false)).toEqual({
            contextWindowTokens: 1_048_576,
            maxInputTokens: 1_048_576,
        });
        expect(getCatalogChatSpec(BASE_URLS["dashscope-cn"], "ZHIPU/GLM-5.4", true)).toEqual({
            contextWindowTokens: 1_048_576,
            maxInputTokens: 1_048_576,
            maxOutputTokens: 131_072,
        });
        expect(getCatalogChatSpec(BASE_URLS["dashscope-cn"], "kimi/kimi-k3.1-pro-highspeed", false))
            .toEqual({
                contextWindowTokens: 1_048_576,
                maxInputTokens: 1_048_576,
                maxOutputTokens: 1_048_576,
            });
        expect(getCatalogChatSpec(BASE_URLS["dashscope-cn"], "kimi-k3.1-pro-highspeed", false))
            .toBeUndefined();
        expect(getCatalogChatSpec(BASE_URLS["dashscope-intl"], "ZHIPU/GLM-5.3", true)).toEqual({
            contextWindowTokens: 1_048_576,
            maxInputTokens: 1_048_576,
            maxOutputTokens: 131_072,
        });
    });

    it("recognizes only exact stock HTTPS endpoint identities", () => {
        expect(getCatalogChatSpec(`${BASE_URLS.openai}/`, "gpt-6.1-terra", false)).toEqual({
            contextWindowTokens: 1_050_000,
            maxInputTokens: 922_000,
            maxOutputTokens: 128_000,
        });
        expect(getCatalogChatSpec("https://custom.example/v1", "gpt-6.1-terra", false))
            .toBeUndefined();
        expect(getCatalogChatSpec(`${BASE_URLS.openai}?debug=true`, "gpt-6.1-terra", false))
            .toBeUndefined();
        expect(getCatalogChatSpec("http://api.openai.com/v1", "gpt-6.1-terra", false))
            .toBeUndefined();
    });

    it("keeps the snapshot official, sorted, and provenance-reviewable", () => {
        const snapshot = CHAT_MODEL_CATALOG_SNAPSHOT;
        const sourceDigest = createHash("sha256")
            .update(readFileSync(OFFICIAL_RECORDS_PATH))
            .digest("hex");
        expect(snapshot.schemaVersion).toBe(2);
        expect(snapshot.reviewedAt).toBe(OFFICIAL_REVIEWED_AT);
        expect(snapshot.input).toEqual({
            id: "official-records-v1",
            sha256: sourceDigest,
            version: OFFICIAL_RECORDS.version,
            recordCount: OFFICIAL_RECORDS.records.length,
            omittedCandidateCount: OFFICIAL_RECORDS.omittedCandidates.length,
        });
        expect(snapshot.sources["community:models-dev"]).toBeUndefined();
        expect(snapshot.entries.every((entry) => (
            !Object.prototype.hasOwnProperty.call(entry, "aliases")
        ))).toBe(true);

        const keys = snapshot.entries.map(({ endpointId, modelId, thinking }) => (
            [endpointId, modelId, thinking] as const
        ));
        expect(keys).toEqual([...keys].sort(compareCatalogKeys));
        for (const source of Object.values(snapshot.sources)) {
            expect(source.kind).toBe("official");
            expect(source.reviewedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
            expect(source.url.startsWith("https://")).toBe(true);
        }
        for (const entry of snapshot.entries) {
            for (const sourceId of Object.values(entry.provenance)) {
                expect(snapshot.sources[sourceId]).toBeDefined();
            }
        }
    });

    it("treats models.dev numeric fields as candidate differences only", () => {
        const temporaryRoot = mkdtempSync(join(tmpdir(), "chat-model-catalog-test-"));
        try {
            const officialPath = join(temporaryRoot, "official.json");
            const communityPath = join(temporaryRoot, "community.json");
            const output = join(temporaryRoot, "catalog.json");
            const officialUrl = "https://developers.openai.com/api/docs/models/official-model.md";
            writeFileSync(officialPath, JSON.stringify({
                version: 1,
                records: [{
                    route: "openai",
                    modelId: "official-model",
                    general: { contextWindowTokens: 100_000 },
                    sourceUrl: officialUrl,
                    sourceSha256: "a".repeat(64),
                    observedDate: "2026-12-05",
                }],
                omittedCandidates: [],
            }));
            writeFileSync(communityPath, JSON.stringify({
                "alibaba-cn": { models: {} },
                alibaba: { models: {} },
                openai: { models: {
                    "official-model": {
                        id: "official-model",
                        modalities: { output: ["text"] },
                        limit: { context: 12_345, input: 11_000 },
                    },
                    "community-model": {
                        id: "community-model",
                        modalities: { output: ["text"] },
                        limit: { context: 32_000 },
                    },
                } },
            }));

            const summary = JSON.parse(execFileSync(process.execPath, [
                "scripts/generate-chat-model-catalog.mjs", "--official", officialPath,
                "--community-input", communityPath, "--output", output, "--json",
            ], { cwd: ROOT, encoding: "utf8" }));
            expect(summary.community).toEqual({
                candidateCount: 2,
                officialCovered: 1,
                communityOnlyCandidates: ["openai\u0000community-model\u0000default"],
                officialOnlyKeys: [],
            });
            const snapshot = JSON.parse(readFileSync(output, "utf8"));
            const sourceId = `official:public:${"a".repeat(16)}`;
            expect(snapshot.entries).toEqual([{
                endpointId: "openai", modelId: "official-model", thinking: false,
                contextWindowTokens: 100_000, provenance: { contextWindowTokens: sourceId },
            }]);
            expect(snapshot.sources).toEqual({
                [sourceId]: expect.objectContaining({ kind: "official", url: officialUrl }),
            });
        } finally {
            rmSync(temporaryRoot, { recursive: true, force: true });
        }
    });

    it("imports the documented native payload and rejects missing pages", () => {
        const probe = runGeneratorProbe(`
            const nativeRow = {
                model: "native-chat",
                inference_metadata: { response_modality: ["Text"] },
                model_info: {
                    context_window: 64000,
                    max_input_tokens: 60000,
                    max_output_tokens: 8192,
                    reasoning_max_input_tokens: 58000,
                    reasoning_max_output_tokens: 8192,
                },
            };
            const success = parseNativeFeed({
                endpointId: "dashscope-cn",
                pages: [nativePage(1, 1, 1, [nativeRow])],
            }, { endpointId: "dashscope-cn", reviewedAt: "2026-12-05" });
            const errors = {};
            for (const [name, input] of Object.entries({
                missingPage: {
                    endpointId: "dashscope-cn",
                    pages: [
                        nativePage(3, 1, 2, [{}, {}]),
                        nativePage(3, 3, 2, [{}]),
                    ],
                },
            })) {
                try { parseNativeFeed(input, { endpointId: "dashscope-cn" }); }
                catch (error) { errors[name] = error.message; }
            }
            function nativePage(total, pageNo, pageSize, models) {
                return { code: null, success: true, output: { total, page_no: pageNo, page_size: pageSize, models } };
            }
            process.stdout.write(JSON.stringify({
                entries: [...success.entries.values()],
                source: success.source,
                errors,
            }));
        `);

        expect(probe.entries).toHaveLength(2);
        expect(probe.entries[0]).toEqual({
            endpointId: "dashscope-cn",
            modelId: "native-chat",
            thinking: false,
            contextWindowTokens: 64000,
            maxInputTokens: 60000,
            maxOutputTokens: 8192,
            provenance: {
                contextWindowTokens: "official:native:dashscope-cn",
                maxInputTokens: "official:native:dashscope-cn",
                maxOutputTokens: "official:native:dashscope-cn",
            },
        });
        expect(probe.entries[1]).toMatchObject({
            thinking: true,
            contextWindowTokens: 64000,
            maxInputTokens: 58000,
            maxOutputTokens: 8192,
        });
        expect(probe.source.url).toBe("https://dashscope.aliyuncs.com/api/v1/models");
        expect(probe.errors.missingPage).toBe(
            "Incomplete native feed for dashscope-cn: expected page 2, got 3.",
        );
    });

    it("preserves another route, its fields, and source refs during a partial refresh", () => {
        const probe = runGeneratorProbe(`
            const retainedSourceId = "official:public:" + "b".repeat(16);
            const retainedFieldSourceId = "official:public:" + "c".repeat(16);
            const officialInput = {
                version: 1,
                records: [{
                    route: "dashscope-cn",
                    modelId: "partial-model",
                    general: { contextWindowTokens: 128000 },
                    sourceUrl: "https://www.alibabacloud.com/help/en/model-studio/partial-model",
                    sourceSha256: "a".repeat(64),
                    observedDate: "2026-12-05",
                }],
                omittedCandidates: [],
            };
            const previousSnapshot = {
                sources: {
                    [retainedSourceId]: {
                        kind: "official",
                        name: "Alibaba Cloud Model Studio public model page",
                        url: "https://www.alibabacloud.com/help/en/model-studio/retained-model",
                        reviewedAt: "2026-11-01",
                        endpoints: ["dashscope-intl"],
                    },
                    [retainedFieldSourceId]: {
                        kind: "official",
                        name: "Alibaba Cloud Model Studio public model page",
                        url: "https://www.alibabacloud.com/help/en/model-studio/partial-model",
                        reviewedAt: "2026-11-01",
                        endpoints: ["dashscope-cn"],
                    },
                },
                entries: [
                    {
                        endpointId: "dashscope-intl",
                        modelId: "retained-intl-model",
                        thinking: false,
                        contextWindowTokens: 32000,
                        provenance: { contextWindowTokens: retainedSourceId },
                    },
                    {
                        endpointId: "dashscope-cn",
                        modelId: "partial-model",
                        thinking: false,
                        contextWindowTokens: 96000,
                        maxInputTokens: 120000,
                        provenance: {
                            contextWindowTokens: retainedFieldSourceId,
                            maxInputTokens: retainedFieldSourceId,
                        },
                    },
                ],
            };
            const generated = buildChatModelCatalog({
                officialInput,
                previousSnapshot,
                officialInputSha256: "0".repeat(64),
                officialInputId: "fixture",
            });
            const retained = generated.snapshot.entries.find((entry) => (
                entry.endpointId === "dashscope-intl" && entry.modelId === "retained-intl-model"
            ));
            const partial = generated.snapshot.entries.find((entry) => (
                entry.endpointId === "dashscope-cn" && entry.modelId === "partial-model"
            ));
            process.stdout.write(JSON.stringify({
                retained,
                partial,
                retainedSource: generated.snapshot.sources[retainedSourceId],
                retainedFieldSource: generated.snapshot.sources[retainedFieldSourceId],
                preserved: generated.diff.preservedFromPrevious,
            }));
        `);

        expect(probe.retained?.contextWindowTokens).toBe(32000);
        expect(probe.retained?.provenance.contextWindowTokens).toBe(`official:public:${"b".repeat(16)}`);
        expect(probe.retainedSource).toBeDefined();
        expect(probe.partial).toEqual({
            endpointId: "dashscope-cn",
            modelId: "partial-model",
            thinking: false,
            contextWindowTokens: 128000,
            maxInputTokens: 120000,
            provenance: {
                contextWindowTokens: `official:public:${"a".repeat(16)}`,
                maxInputTokens: `official:public:${"c".repeat(16)}`,
            },
        });
        expect(probe.retainedFieldSource).toBeDefined();
        expect(probe.preserved).toBe(1);
    });

    it("does not replace the previous catalog when a native feed is interrupted", () => {
        const temporaryRoot = mkdtempSync(join(tmpdir(), "chat-model-catalog-test-"));
        try {
            const output = join(temporaryRoot, "catalog.json");
            const nativeInput = join(temporaryRoot, "native.json");
            const previous = `${JSON.stringify({ schemaVersion: 2, sources: {}, entries: [] }, null, 2)}\n`;
            writeFileSync(output, previous, "utf8");
            writeFileSync(nativeInput, JSON.stringify({
                endpointId: "dashscope-cn",
                complete: true,
                pages: [{
                    code: null,
                    success: true,
                    output: { total: 2, page_no: 1, page_size: 2, models: [] },
                }],
            }), "utf8");

            let failure: unknown;
            try {
                execFileSync(process.execPath, [
                    "scripts/generate-chat-model-catalog.mjs",
                    "--official", OFFICIAL_RECORDS_PATH,
                    "--native", nativeInput,
                    "--native-endpoint", "dashscope-cn",
                    "--output", output,
                ], { cwd: ROOT, encoding: "utf8" });
            } catch (error) {
                failure = error;
            }

            expect((failure as { status?: number }).status).toBe(1);
            expect(String((failure as { stderr?: string }).stderr)).toContain(
                "Incomplete native feed for dashscope-cn: page 1 has 0 of 2 rows.",
            );
            expect(readFileSync(output, "utf8")).toBe(previous);
        } finally {
            rmSync(temporaryRoot, { recursive: true, force: true });
        }
    });

    it("accepts fetch-only native endpoint lists and requires an explicit API key", () => {
        const temporaryRoot = mkdtempSync(join(tmpdir(), "chat-model-catalog-test-"));
        try {
            const output = join(temporaryRoot, "catalog.json");
            let failure: unknown;
            try {
                execFileSync(process.execPath, [
                    "scripts/generate-chat-model-catalog.mjs",
                    "--official", OFFICIAL_RECORDS_PATH,
                    "--fetch-native",
                    "--native-endpoint", "dashscope-cn",
                    "--native-endpoint", "dashscope-intl",
                    "--output", output,
                ], {
                    cwd: ROOT,
                    encoding: "utf8",
                    env: { ...process.env, DASHSCOPE_API_KEY: "" },
                });
            } catch (error) {
                failure = error;
            }

            expect((failure as { status?: number }).status).toBe(1);
            expect(String((failure as { stderr?: string }).stderr)).toContain(
                "Missing explicit maintainer API key environment variable: DASHSCOPE_API_KEY",
            );
            expect(existsSync(output)).toBe(false);
        } finally {
            rmSync(temporaryRoot, { recursive: true, force: true });
        }
    });
});

type CapacitySpec = {
    contextWindowTokens?: number;
    maxInputTokens?: number;
    maxOutputTokens?: number;
};

function expectedCapacitySpec(values: CapacitySpec): CapacitySpec {
    return {
        contextWindowTokens: values.contextWindowTokens,
        maxInputTokens: values.maxInputTokens,
        maxOutputTokens: values.maxOutputTokens,
    };
}

function specEquals(left: CapacitySpec | undefined, right: CapacitySpec): boolean {
    return left?.contextWindowTokens === right.contextWindowTokens
        && left?.maxInputTokens === right.maxInputTokens
        && left?.maxOutputTokens === right.maxOutputTokens;
}

function compareCatalogKeys(
    left: readonly [string, string, boolean],
    right: readonly [string, string, boolean],
): number {
    if (left[0] !== right[0]) return left[0] < right[0] ? -1 : 1;
    if (left[1] !== right[1]) return left[1] < right[1] ? -1 : 1;
    return Number(left[2]) - Number(right[2]);
}

function runGeneratorProbe(script: string) {
    return JSON.parse(execFileSync(process.execPath, [
        "--input-type=module",
        "--eval",
        `import { buildChatModelCatalog, parseNativeFeed } from "./scripts/generate-chat-model-catalog.mjs";\n${script}`,
    ], {
        cwd: ROOT,
        encoding: "utf8",
    }));
}
