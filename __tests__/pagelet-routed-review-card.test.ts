/* Copyright 2023 edonyzpc */

import { afterAll, beforeAll, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { installObsidianDocumentHelpers } from "./helpers/obsidian-dom";
import type { ReviewQueueItem } from "../src/pa";
import type { TabSectionCallbacks } from "../src/pagelet/tab/sections/types";
import { splitReviewQueueForSections } from "../src/pagelet/tab/review-queue-routing";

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

type MemorySectionModule = typeof import("../src/pagelet/tab/sections/MemoryGovernanceSection");
type MaintenanceSectionModule = typeof import("../src/pagelet/tab/sections/MaintenanceReviewSection");
let MemoryGovernanceSection: MemorySectionModule["MemoryGovernanceSection"];
let MaintenanceReviewSection: MaintenanceSectionModule["MaintenanceReviewSection"];

beforeAll(async () => {
    ({ MemoryGovernanceSection } = await import("../src/pagelet/tab/sections/MemoryGovernanceSection"));
    ({ MaintenanceReviewSection } = await import("../src/pagelet/tab/sections/MaintenanceReviewSection"));
});

beforeEach(() => {
    document.body.replaceChildren();
});

afterAll(() => {
    for (const [key, descriptor] of Object.entries(originalGlobals)) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalRecord, key);
    }
    dom.window.close();
});

function makeQueueItem(
    id: string,
    type: ReviewQueueItem["type"],
    status: ReviewQueueItem["status"] = "suggested",
): ReviewQueueItem {
    return {
        id,
        type,
        title: `${id} title`,
        claim: `${id} claim.`,
        scope: { kind: "current_note", paths: ["notes/current.md"] },
        sourceRefs: [{ path: "notes/current.md" }],
        originSurface: "pagelet",
        priority: "normal",
        status,
        createdAt: "2026-10-17T00:00:00Z",
        updatedAt: "2026-10-17T00:00:00Z",
        whyShown: [],
        dataBoundarySnapshotId: "test-boundary",
    };
}

function createSectionCallbacks(
    requestRerender: () => void,
): TabSectionCallbacks {
    return {
        requestRerender,
        canCommitActionState: () => true,
        routedReviewDismissState: new Map(),
    };
}

function actionButtons(host: HTMLElement): HTMLButtonElement[] {
    return Array.from(
        host.querySelectorAll<HTMLButtonElement>(".pa-pagelet-detail-review-queue-action"),
    );
}

describe("routed review queue cards in tab sections", () => {
    it("restores source and dismiss actions for the memory route", async () => {
        const host = document.createElement("div");
        document.body.appendChild(host);
        const requestRerender = jest.fn();
        const onOpenSource = jest.fn();
        const dismiss = jest.fn<(id: string) => Promise<void>>(async () => undefined);
        const item = makeQueueItem("memory-queue", "evidence_insight");
        const { memory } = splitReviewQueueForSections([item]);

        const callbacks = {
            ...createSectionCallbacks(requestRerender),
            onOpenSource,
            onReviewQueueItemDismiss: dismiss,
        };
        const createSection = () => new MemoryGovernanceSection("en", {
            records: [],
            routedItems: memory,
            totalCount: memory.length,
        }, {}, { ...callbacks });
        const section = createSection();
        section.render(host);

        const buttons = actionButtons(host);
        expect(buttons.map((button) => button.textContent)).toEqual(["Open source", "Dismiss"]);
        await buttons[0].click();
        await buttons[1].click();
        await dismiss.mock.results[0]?.value;
        await Promise.resolve();

        expect(onOpenSource).toHaveBeenCalledWith("notes/current.md");
        expect(dismiss).toHaveBeenCalledWith("memory-queue");
        expect(requestRerender).toHaveBeenCalledTimes(1);
        section.destroy();
        host.replaceChildren();
        const recreated = createSection();
        expect(recreated.hasContent()).toBe(false);
        recreated.render(host);
        expect(host.textContent).not.toContain(item.title);
        expect(item.status).toBe("suggested");
    });

    it("restores source and dismiss actions for the maintenance route", async () => {
        const host = document.createElement("div");
        document.body.appendChild(host);
        const requestRerender = jest.fn();
        const onOpenSource = jest.fn();
        const dismiss = jest.fn<(id: string) => Promise<void>>(async () => undefined);
        const item = makeQueueItem("maintenance-queue", "related_note");
        const { maintenance } = splitReviewQueueForSections([item]);

        const section = new MaintenanceReviewSection("en", {
            categories: [],
            proposals: [],
            generatedAt: "",
            totalCount: maintenance.length,
            previewOnly: true,
            weeklyScanEnabled: false,
            routedItems: maintenance,
        }, {}, {
            ...createSectionCallbacks(requestRerender),
            onOpenSource,
            onReviewQueueItemDismiss: dismiss,
        });
        section.render(host);

        const buttons = actionButtons(host);
        expect(buttons.map((button) => button.textContent)).toEqual(["Open source", "Dismiss"]);
        await buttons[0].click();
        await buttons[1].click();
        await dismiss.mock.results[0]?.value;
        await Promise.resolve();

        expect(onOpenSource).toHaveBeenCalledWith("notes/current.md");
        expect(dismiss).toHaveBeenCalledWith("maintenance-queue");
        section.rerender();
        expect(host.textContent).not.toContain(item.title);
        expect(item.status).toBe("suggested");
    });

    it("keeps a rejected routed dismissal and allows retry without changing item status", async () => {
        const host = document.createElement("div");
        document.body.appendChild(host);
        let rejectDismiss!: (error: Error) => void;
        const dismiss = jest.fn<(id: string) => Promise<void>>(() => new Promise<void>((_, reject) => {
            rejectDismiss = reject;
        }));
        const item = makeQueueItem("retryable-queue", "evidence_insight");
        const { memory } = splitReviewQueueForSections([item]);

        const section = new MemoryGovernanceSection("en", {
            records: [],
            routedItems: memory,
            totalCount: memory.length,
        }, {}, {
            ...createSectionCallbacks(jest.fn()),
            onReviewQueueItemDismiss: dismiss,
        });
        section.render(host);

        const dismissButton = actionButtons(host).find((button) => button.textContent === "Dismiss")!;
        await dismissButton.click();
        dismissButton.click();
        expect(dismiss).toHaveBeenCalledTimes(1);

        rejectDismiss(new Error("dismiss failed"));
        await expect(dismiss.mock.results[0].value).rejects.toThrow("dismiss failed");
        await Promise.resolve();

        expect(host.textContent).toContain(item.title);
        expect(dismissButton.disabled).toBe(false);
        expect(dismissButton.hasAttribute("aria-busy")).toBe(false);
        await dismissButton.click();
        expect(dismiss).toHaveBeenCalledTimes(2);
        expect(item.status).toBe("suggested");
    });

    it("does not dismiss terminal routed items", async () => {
        const host = document.createElement("div");
        document.body.appendChild(host);
        const dismiss = jest.fn<(id: string) => Promise<void>>(async () => undefined);
        const applied = makeQueueItem("applied-queue", "evidence_insight", "applied");
        const dismissed = makeQueueItem("dismissed-queue", "evidence_insight", "dismissed");
        const expired = makeQueueItem("expired-queue", "evidence_insight", "expired");
        const { memory } = splitReviewQueueForSections([applied, dismissed, expired]);

        const section = new MemoryGovernanceSection("en", {
            records: [],
            routedItems: memory,
            totalCount: memory.length,
        }, {}, {
            ...createSectionCallbacks(jest.fn()),
            onOpenSource: jest.fn(),
            onReviewQueueItemDismiss: dismiss,
        });
        section.render(host);

        expect(actionButtons(host).map((button) => button.textContent)).toEqual([
            "Open source",
            "Open source",
            "Open source",
        ]);
        expect(dismiss).not.toHaveBeenCalled();
    });
});
