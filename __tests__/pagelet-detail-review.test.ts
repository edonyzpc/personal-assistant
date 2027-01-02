/* Copyright 2023 edonyzpc */

import { afterAll, beforeAll, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { installObsidianDocumentHelpers } from "./helpers/obsidian-dom";
import type { PageletFinding } from "../src/pagelet/tab/detail-types";
import { pageletT } from "../src/locales/pagelet";

jest.mock("obsidian", () => ({
    Component: class {
        load(): void {}
        unload(): void {}
    },
    MarkdownRenderer: {
        render: async () => undefined,
    },
}));

const { JSDOM } = require("jsdom") as {
    JSDOM: new (html: string) => { window: Window & typeof globalThis };
};

const dom = new JSDOM("<!doctype html><html><body></body></html>");
const document = dom.window.document;
const globalRecord = globalThis as unknown as Record<string, unknown>;
const originalGlobals = {
    document: Object.getOwnPropertyDescriptor(globalThis, "document"),
    window: Object.getOwnPropertyDescriptor(globalThis, "window"),
    HTMLElement: Object.getOwnPropertyDescriptor(globalThis, "HTMLElement"),
};

globalRecord.document = installObsidianDocumentHelpers(document);
globalRecord.window = dom.window;
globalRecord.HTMLElement = dom.window.HTMLElement;

type DetailReviewModule = typeof import("../src/pagelet/tab/DetailReview");
let mountDetailReview: DetailReviewModule["mountDetailReview"];

beforeAll(async () => {
    ({ mountDetailReview } = await import("../src/pagelet/tab/DetailReview"));
});

beforeEach(() => {
    document.body.replaceChildren();
});

afterAll(() => {
    for (const [key, descriptor] of Object.entries(originalGlobals)) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
    }
    dom.window.close();
});

function suggestionFinding(id: string, action: string): PageletFinding {
    return {
        title: `${id} suggestion`,
        description: action,
        sourceFile: "notes/current.md",
        sourceTitle: "Current",
        sourceId: id,
        suggestion: {
            source_id: id,
            kind: "expand",
            rationale: `${id} reason`,
            proposed_action: action,
            related_notes: [],
        },
    };
}

function createHost(): HTMLElement {
    const host = document.createElement("div");
    document.body.appendChild(host);
    return host;
}

describe("mountDetailReview", () => {
    it("saves an edited suggestion draft and unmounts cleanly", async () => {
        const host = createHost();
        const save = jest.fn<(findings: PageletFinding[]) => Promise<void>>(async () => undefined);
        const cleanup = mountDetailReview(
            host,
            [suggestionFinding("sug-1", "Original action")],
            "en",
            {
                layoutType: "current",
                extra: { actions: { onSaveAsReviewNote: save } },
            },
        );

        await host.querySelector<HTMLButtonElement>(".pa-pagelet-suggestion-card__btn--accept")?.click();
        const textarea = host.querySelector<HTMLTextAreaElement>(".pa-pagelet-detail-draft-textarea")!;
        textarea.value = "Edited action";
        textarea.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
        await host.querySelector<HTMLButtonElement>(".pa-pagelet-detail-review-save")?.click();

        expect(save).toHaveBeenCalledTimes(1);
        expect(save).toHaveBeenCalledWith([{
            title: "sug-1 suggestion",
            description: "Edited action",
            sourceFile: "notes/current.md",
            sourceTitle: "Current",
            timestamp: undefined,
            sourceId: expect.stringContaining("sug-1"),
            suggestion: {
                source_id: "sug-1",
                kind: "expand",
                rationale: "sug-1 reason",
                proposed_action: "Edited action",
                related_notes: [],
            },
        }]);
        cleanup();
        expect(host.querySelector(".pa-pagelet-detail-review")).toBeNull();
        expect(host.children).toHaveLength(0);
    });

    it("shares only findings that remain visible after dismissal", async () => {
        const host = createHost();
        const share = jest.fn();
        const findings = [
            suggestionFinding("sug-1", "First action"),
            suggestionFinding("sug-2", "Second action"),
        ];
        mountDetailReview(host, findings, "en", {
            layoutType: "review",
            extra: { actions: { onShareAsCard: share } },
        });

        await host.querySelector<HTMLButtonElement>(".pa-pagelet-suggestion-card__btn--dismiss")?.click();
        await host.querySelector<HTMLButtonElement>(".pa-pagelet-detail-share-btn")?.click();

        expect(share).toHaveBeenCalledTimes(1);
        expect(share).toHaveBeenCalledWith({ findings: [findings[1]] });
    });

    it("runs an explicit discovery action from the empty state", async () => {
        const host = createHost();
        const run = jest.fn(async () => undefined);
        mountDetailReview(host, [], "en", {
            layoutType: "review",
            extra: { actions: { onRunDiscovery: run } },
        });

        const runButton = host.querySelector<HTMLButtonElement>(".pa-pagelet-detail-save-btn");
        expect(runButton?.textContent).toBe(pageletT("pagelet.reading.discover", "en"));
        expect(run).not.toHaveBeenCalled();
        await runButton?.click();
        expect(run).toHaveBeenCalledTimes(1);
    });
});
