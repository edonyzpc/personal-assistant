import { describe, expect, it, jest } from "@jest/globals";

import {
    rewriteQueryForSearch,
    REWRITE_SYSTEM_PROMPT,
    parseRewrittenQuery,
    isShortQuery,
    type RewriteInvoker,
} from "../src/ai-services/query-rewriter";

function makeInvoker(content: string): RewriteInvoker {
    return jest.fn(async () => content);
}

function makeFailingInvoker(): RewriteInvoker {
    return jest.fn(async () => { throw new Error("network timeout"); });
}

describe("rewriteQueryForSearch", () => {
    it("asks the model for deterministic clause delimiters used by production clause_OR", () => {
        expect(REWRITE_SYSTEM_PROMPT).toContain("semicolon-separated keyword phrases");
        expect(REWRITE_SYSTEM_PROMPT).toContain("ASCII semicolon (;)");
    });

    it("extracts keywords from valid JSON response", async () => {
        const invoke = makeInvoker('{"keywords":"React useMemo 性能优化"}');
        const result = await rewriteQueryForSearch("React 组件 渲染性能 怎么优化 useMemo有用吗", invoke);
        expect(result).toEqual({ keywords: "React useMemo 性能优化", temporal: "none" });
        expect(invoke).toHaveBeenCalledWith("React 组件 渲染性能 怎么优化 useMemo有用吗", undefined);
    });

    it("skips the model for a three-token query", async () => {
        const invoke = makeInvoker('{"keywords":"a b c"}');
        const result = await rewriteQueryForSearch("a b c", invoke);
        expect(result).toEqual({ keywords: null, temporal: "none" });
        expect(invoke).not.toHaveBeenCalled();
    });

    it("invokes for 4+ token query", async () => {
        const invoke = makeInvoker('{"keywords":"a b c d"}');
        const result = await rewriteQueryForSearch("a b c d", invoke);
        expect(result.keywords).toBe("a b c d");
        expect(invoke).toHaveBeenCalled();
    });

    it("invokes for long CJK single-token query", async () => {
        const invoke = makeInvoker('{"keywords":"猫类行为 观察方法"}');
        const result = await rewriteQueryForSearch("猫类行为研究有哪些常见的观察方法", invoke);
        expect(result.keywords).toBe("猫类行为 观察方法");
        expect(invoke).toHaveBeenCalled();
    });

    it("skips the model for a short CJK query", async () => {
        const invoke = makeInvoker('{"keywords":"你好"}');
        const result = await rewriteQueryForSearch("你好", invoke);
        expect(result).toEqual({ keywords: null, temporal: "none" });
        expect(invoke).not.toHaveBeenCalled();
    });

    it("returns no keywords or temporal intent for unstructured model output", async () => {
        const invoke = makeInvoker("here are some keywords: React, useMemo");
        const result = await rewriteQueryForSearch("how to optimize React component rendering performance", invoke);
        expect(result).toEqual({ keywords: null, temporal: "none" });
    });

    it("propagates invoker exceptions", async () => {
        const invoke = makeFailingInvoker();
        await expect(
            rewriteQueryForSearch("how to optimize React component rendering performance", invoke),
        ).rejects.toThrow("network timeout");
    });

    it("does not word-scan a concise query for temporal intent", async () => {
        const invoke = makeInvoker('{"keywords":"ignored","temporal":"none"}');
        const result = await rewriteQueryForSearch("latest notes", invoke);
        expect(result).toEqual({ keywords: null, temporal: "none" });
        expect(invoke).not.toHaveBeenCalled();
    });

    it("keeps rewritten keywords and temporal intent from the model", async () => {
        const invoke = makeInvoker('  { "keywords" : "Memory refresh", "temporal" : "recent_7d" }  ');
        const query = "what changed in Memory refresh last week";
        const controller = new AbortController();
        const result = await rewriteQueryForSearch(query, invoke, controller.signal);
        expect(result).toEqual({ keywords: "Memory refresh", temporal: "recent_7d" });
        expect(invoke).toHaveBeenCalledWith(query, controller.signal);
    });
});

describe("isShortQuery", () => {
    it.each([
        ["x".repeat(15), true],
        ["x".repeat(16), false],
    ] as const)("classifies %j independently", (query, expected) => {
        expect(isShortQuery(query)).toBe(expected);
    });
});

describe("parseRewrittenQuery", () => {
    it("parses JSON with extra fields", () => {
        expect(parseRewrittenQuery('{"keywords":"test","confidence":0.9}').keywords).toBe("test");
    });

    it("returns null for empty string", () => {
        expect(parseRewrittenQuery("").keywords).toBeNull();
    });

    it("returns null when keywords field is missing", () => {
        expect(parseRewrittenQuery('{"query":"test"}').keywords).toBeNull();
    });

    it("trims whitespace from keywords", () => {
        expect(parseRewrittenQuery('{"keywords":"  React hooks  "}').keywords).toBe("React hooks");
    });
    it("preserves the semicolon clause contract for production query planning", () => {
        expect(parseRewrittenQuery('{"keywords":"差旅报销;电子发票","temporal":"none"}')).toEqual({
            keywords: "差旅报销;电子发票",
            temporal: "none",
        });
    });

    it("preserves temporal intent even when the model returns empty keywords", () => {
        expect(parseRewrittenQuery('{"keywords":"","temporal":"recent_30d"}')).toEqual({
            keywords: null,
            temporal: "recent_30d",
        });
    });

    it("parses temporal intent from markdown fenced JSON", () => {
        expect(parseRewrittenQuery('```json\n{"keywords":"渲染 优化","temporal":"recent_7d"}\n```'))
            .toEqual({ keywords: "渲染 优化", temporal: "recent_7d" });
    });

    it("parses range: temporal intent with valid date range", () => {
        expect(parseRewrittenQuery('{"keywords":"project notes","temporal":"range:2025-01-01..2025-03-31"}')).toEqual({
            keywords: "project notes",
            temporal: "range:2025-01-01..2025-03-31",
        });
        expect(parseRewrittenQuery('{"keywords":"leap day","temporal":"range:2024-02-29..2024-02-29"}')).toEqual({
            keywords: "leap day",
            temporal: "range:2024-02-29..2024-02-29",
        });
    });

    it("rejects range: temporal with invalid dates", () => {
        expect(parseRewrittenQuery('{"keywords":"notes","temporal":"range:invalid..dates"}')).toEqual({
            keywords: "notes",
            temporal: "none",
        });
        for (const temporal of ["range:2026-02-31..2026-03-01", "range:2023-02-29..2023-03-01"]) {
            expect(parseRewrittenQuery(`{"keywords":"notes","temporal":"${temporal}"}`)).toEqual({
                keywords: "notes",
                temporal: "none",
            });
        }
    });

    it("rejects range: temporal with missing separator", () => {
        expect(parseRewrittenQuery('{"keywords":"notes","temporal":"range:2025-01-01"}')).toEqual({
            keywords: "notes",
            temporal: "none",
        });
    });
});
