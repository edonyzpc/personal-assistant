/* Copyright 2023 edonyzpc */

import { describe, expect, it, jest } from "@jest/globals";

jest.mock("obsidian", () => ({
    Notice: jest.fn(),
    normalizePath: (path: string) => path.replace(/\\/g, "/").replace(/\/+/g, "/").replace(/\/$/g, ""),
}));

import {
    ReviewNoteSaveFlow,
    type ReviewNoteSaveHost,
    type ReviewNoteSaveCallbacks,
} from "../src/pagelet/ReviewNoteSaveFlow";
import type { PageletFinding } from "../src/pagelet/tab/detail-types";
import type { PageletAgentDeliveryCandidate } from "../src/pagelet/agent/delivery-adapter";
import type { GeneratedReviewNote, WriteResult } from "../src/pagelet/output/types";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeHost(overrides: Partial<ReviewNoteSaveHost> = {}): ReviewNoteSaveHost {
    const activeFile = {
        path: "notes/current.md",
        basename: "current",
        extension: "md",
    };
    return {
        app: {
            workspace: {
                getActiveFile: jest.fn(() => activeFile),
            },
        } as unknown as ReviewNoteSaveHost["app"],
        settings: {
            pagelet: {
                reviewsFolder: ".pagelet",
            },
        },
        log: jest.fn(),
        writeReviewNote: jest.fn(async () => ({
            success: true,
            filePath: ".pagelet/test-review.md",
        })),
        ...overrides,
    };
}

function makeCallbacks(overrides: Partial<ReviewNoteSaveCallbacks> = {}): ReviewNoteSaveCallbacks {
    return {
        petTransition: jest.fn(),
        petFlashError: jest.fn(),
        ...overrides,
    };
}

function makeFinding(overrides: Partial<PageletFinding> = {}): PageletFinding {
    return {
        title: "Test Finding Title",
        description: "This is a test finding with sufficient length for validation.",
        sourceFile: "notes/current.md",
        sourceTitle: "current",
        ...overrides,
    };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("ReviewNoteSaveFlow", () => {
    describe("saveFindingsAsReviewNote — normal save (review layout)", () => {
        it("writes a review note without closing the native Detail owner", async () => {
            const writeReviewNote = jest.fn<(note: GeneratedReviewNote) => Promise<WriteResult>>(
                async () => ({ success: true, filePath: ".pagelet/review.md" }),
            );
            const host = makeHost({ writeReviewNote });
            const callbacks = makeCallbacks();
            const flow = new ReviewNoteSaveFlow(host, callbacks);
            const findings = [makeFinding()];

            await flow.saveFindingsAsReviewNote(findings, "review");

            expect(writeReviewNote).toHaveBeenCalledTimes(1);
            const writtenNote = writeReviewNote.mock.calls[0][0];
            expect(writtenNote.markdown).toContain("pagelet");
            expect(writtenNote.targetFolder).toBe(".pagelet");
            expect(callbacks.petTransition).toHaveBeenCalledWith("analysis-start");
            expect(callbacks.petTransition).toHaveBeenCalledWith("analysis-done");
            expect(flow.isSaveInProgress).toBe(false);
        });

        it("flashes error on write failure", async () => {
            const writeReviewNote = jest.fn<(note: GeneratedReviewNote) => Promise<WriteResult>>(
                async () => ({ success: false, error: "disk full" }),
            );
            const host = makeHost({ writeReviewNote });
            const callbacks = makeCallbacks();
            const flow = new ReviewNoteSaveFlow(host, callbacks);

            await flow.saveFindingsAsReviewNote([makeFinding()], "review");

            expect(callbacks.petFlashError).toHaveBeenCalledTimes(1);
            expect(flow.isSaveInProgress).toBe(false);
        });

        it("handles thrown exception during write", async () => {
            const writeReviewNote = jest.fn<(note: GeneratedReviewNote) => Promise<WriteResult>>(
                async () => { throw new Error("unexpected IO error"); },
            );
            const host = makeHost({ writeReviewNote });
            const callbacks = makeCallbacks();
            const flow = new ReviewNoteSaveFlow(host, callbacks);

            await flow.saveFindingsAsReviewNote([makeFinding()], "review");

            expect(callbacks.petTransition).toHaveBeenCalledWith("analysis-done");
            expect(callbacks.petFlashError).toHaveBeenCalledTimes(1);
            expect(host.log).toHaveBeenCalled();
            expect(flow.isSaveInProgress).toBe(false);
        });
    });

    describe("saveFindingsAsReviewNote — empty findings", () => {
        it("shows notice and does not write when findings are empty (non-summary layout)", async () => {
            const writeReviewNote = jest.fn<(note: GeneratedReviewNote) => Promise<WriteResult>>();
            const host = makeHost({ writeReviewNote });
            const callbacks = makeCallbacks();
            const flow = new ReviewNoteSaveFlow(host, callbacks);

            await flow.saveFindingsAsReviewNote([], "review");

            expect(writeReviewNote).not.toHaveBeenCalled();
            expect(callbacks.petTransition).not.toHaveBeenCalled();
            expect(flow.isSaveInProgress).toBe(false);
        });
    });

    describe("double-save guard", () => {
        it("rejects a second save while the first is in progress", async () => {
            let resolveFirst!: () => void;
            const firstGate = new Promise<void>((r) => { resolveFirst = r; });
            const writeReviewNote = jest.fn<(note: GeneratedReviewNote) => Promise<WriteResult>>(
                async () => {
                    await firstGate;
                    return { success: true, filePath: ".pagelet/review.md" };
                },
            );
            const host = makeHost({ writeReviewNote });
            const callbacks = makeCallbacks();
            const flow = new ReviewNoteSaveFlow(host, callbacks);

            const findings = [makeFinding()];
            const first = flow.saveFindingsAsReviewNote(findings, "review");

            // Second call while first is in flight
            await flow.saveFindingsAsReviewNote(findings, "review");

            // Only one write should have been initiated
            expect(writeReviewNote).toHaveBeenCalledTimes(1);

            resolveFirst();
            await first;

            // Guard should be released after completion
            expect(flow.isSaveInProgress).toBe(false);
        });
    });

    describe("normalizeReviewField edge cases", () => {
        it.each([
            ["empty", "", ""],
            ["short", "short", "tiny"],
        ])("uses fallback for %s string values", async (_label, title, description) => {
            const writeReviewNote = jest.fn<(note: GeneratedReviewNote) => Promise<WriteResult>>(
                async () => ({ success: true, filePath: ".pagelet/review.md" }),
            );
            const host = makeHost({ writeReviewNote });
            const callbacks = makeCallbacks();
            const flow = new ReviewNoteSaveFlow(host, callbacks);

            const finding = makeFinding({
                title,
                description,
                sourceTitle: "",
                sourceFile: "",
                insightText: "",
                suggestion: undefined,
            });

            await flow.saveFindingsAsReviewNote([finding], "review");

            expect(writeReviewNote).toHaveBeenCalledTimes(1);
            const writtenNote = writeReviewNote.mock.calls[0][0];
            expect(writtenNote.markdown).toContain("**Rationale**: Pagelet found a review point.\n");
            expect(writtenNote.markdown).toContain("**Proposed action**: Use this finding to improve the note.\n");
        });

        it("preserves normal-length strings", async () => {
            const writeReviewNote = jest.fn<(note: GeneratedReviewNote) => Promise<WriteResult>>(
                async () => ({ success: true, filePath: ".pagelet/review.md" }),
            );
            const host = makeHost({ writeReviewNote });
            const callbacks = makeCallbacks();
            const flow = new ReviewNoteSaveFlow(host, callbacks);

            const finding = makeFinding({
                title: "A sufficiently long title for the finding",
                description: "A sufficiently long description that exceeds the minimum threshold.",
                suggestion: undefined,
            });

            await flow.saveFindingsAsReviewNote([finding], "review");

            expect(writeReviewNote).toHaveBeenCalledTimes(1);
            const writtenNote = writeReviewNote.mock.calls[0][0];
            // Normal strings should appear in the output
            expect(writtenNote.markdown).toContain("A sufficiently long title for the finding");
            expect(writtenNote.markdown).toContain(finding.description);
        });

        it("handles string with newlines by trimming", async () => {
            const writeReviewNote = jest.fn<(note: GeneratedReviewNote) => Promise<WriteResult>>(
                async () => ({ success: true, filePath: ".pagelet/review.md" }),
            );
            const host = makeHost({ writeReviewNote });
            const callbacks = makeCallbacks();
            const flow = new ReviewNoteSaveFlow(host, callbacks);

            const finding = makeFinding({
                title: "\n  A title with leading newlines and spaces  \n",
                description: "Description with\nnewlines\ninside the text body.",
                suggestion: undefined,
            });

            await flow.saveFindingsAsReviewNote([finding], "review");

            expect(writeReviewNote).toHaveBeenCalledTimes(1);
            const writtenNote = writeReviewNote.mock.calls[0][0];
            expect(writtenNote.markdown).toContain("**Rationale**: A title with leading newlines and spaces\n");
            expect(writtenNote.markdown).toContain("**Proposed action**: Description with\nnewlines\ninside the text body.\n");
        });
    });

    it("saves a full discovery with its own anchor and cited sources even if another note is active", async () => {
        const host = makeHost();
        const body = "# Reading\n\n" + "A long paragraph. ".repeat(40) + "\n\nEnd of the discovery.";
        const sourceRefs = [{ path: "notes/original.md" }, { path: "notes/second.md" }];
        await new ReviewNoteSaveFlow(host, makeCallbacks()).saveFindingsAsReviewNote(
            [makeFinding({ sourceFile: "notes/original.md", description: body })],
            "discover",
            {
                candidate: { body, sourceRefs } as PageletAgentDeliveryCandidate,
                validate: async () => true,
            },
        );
        const note = jest.mocked(host.writeReviewNote).mock.calls[0][0];
        expect(note.fileName).toMatch(/^pagelet-discovery-original-/);
        expect(note.markdown).toContain(body);
        expect(note.sources).toEqual(["[[notes/original.md]]", "[[notes/second.md]]"]);
        expect(note.markdown).toContain("[[notes/second.md]]");
    });

    describe("layout-specific file naming", () => {
        it("generates discover layout filename", async () => {
            const writeReviewNote = jest.fn<(note: GeneratedReviewNote) => Promise<WriteResult>>(
                async () => ({ success: true, filePath: ".pagelet/disc.md" }),
            );
            const host = makeHost({ writeReviewNote });
            const callbacks = makeCallbacks();
            const flow = new ReviewNoteSaveFlow(host, callbacks);

            await flow.saveFindingsAsReviewNote([makeFinding()], "discover");

            const writtenNote = writeReviewNote.mock.calls[0][0];
            expect(writtenNote.fileName).toMatch(/^pagelet-discovery-/);
        });

        it("generates current layout filename", async () => {
            const writeReviewNote = jest.fn<(note: GeneratedReviewNote) => Promise<WriteResult>>(
                async () => ({ success: true, filePath: ".pagelet/curr.md" }),
            );
            const host = makeHost({ writeReviewNote });
            const callbacks = makeCallbacks();
            const flow = new ReviewNoteSaveFlow(host, callbacks);

            await flow.saveFindingsAsReviewNote([makeFinding()], "current");

            const writtenNote = writeReviewNote.mock.calls[0][0];
            expect(writtenNote.fileName).toMatch(/^pagelet-analysis-/);
        });

        it("generates review layout filename", async () => {
            const writeReviewNote = jest.fn<(note: GeneratedReviewNote) => Promise<WriteResult>>(
                async () => ({ success: true, filePath: ".pagelet/rev.md" }),
            );
            const host = makeHost({ writeReviewNote });
            const callbacks = makeCallbacks();
            const flow = new ReviewNoteSaveFlow(host, callbacks);

            await flow.saveFindingsAsReviewNote([makeFinding()], "review");

            const writtenNote = writeReviewNote.mock.calls[0][0];
            expect(writtenNote.fileName).toMatch(/^pagelet-review-/);
        });
    });
});
