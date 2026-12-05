/* Copyright 2023 edonyzpc */

/**
 * The Pagelet write runtime tracks recent writes by path. The vault event
 * bridge's separate tests exercise how create and modify events use that state.
 */

import { describe, expect, it, jest } from "@jest/globals";

import type { AgentCapabilityContext } from "../src/ai-services/capability-types";
import {
    type DebugObserver,
    type FsProbe,
    type PreviewRenderer,
    type PreviewShowResult,
} from "../src/ai-services/write-action-framework";

import { createPaReviewRuntime } from "../src/pagelet/pa-review-runtime";
import {
    PAGELET_SCHEMA_VERSION,
    type PageletReviewResult,
} from "../src/pagelet/pa-review-schemas";
import { PAGELET_DEFAULTS, type PageletSettings } from "../src/settings/pagelet";
import {
    type PageletWriteReviewOutputInput,
} from "../src/pagelet/pa-review-tool-provider";

// ---------------------------------------------------------------------------
// Shared fixtures (mirror the C1 spec so a single fixture drift in one file
// surfaces consistently — see __tests__/pa-review-tool-provider.test.ts).
// ---------------------------------------------------------------------------

const FIXED_DATE = new Date(Date.UTC(2026, 5, 3, 14, 30, 45));

function makeReviewResult(): PageletReviewResult {
    return {
        schema_version: PAGELET_SCHEMA_VERSION,
        detected_language: "en",
        suggestions: [
            {
                source_id: "seg-1",
                kind: "clarify",
                rationale: "Needs a clearer scope statement near the opening line.",
                proposed_action: "Add a one-sentence scope note after the title.",
            },
        ],
        overall_remark: "Solid draft; one scope clarification away from a publish.",
    };
}

function makeInput(overrides: Partial<PageletWriteReviewOutputInput> = {}): PageletWriteReviewOutputInput {
    return {
        sourcePath: "notes/draft.md",
        reviewResult: makeReviewResult(),
        mode: "basic",
        detectedLanguage: "en",
        dateOverride: FIXED_DATE,
        ...overrides,
    };
}

function makeContext(): AgentCapabilityContext {
    return {
        host: undefined as unknown as AgentCapabilityContext["host"],
        turnId: "turn-no-loop",
    };
}

interface InMemoryAdapter {
    exists: jest.Mock<(p: string) => Promise<boolean>>;
    mkdir: jest.Mock<(p: string) => Promise<void>>;
    write: jest.Mock<(p: string, d: string) => Promise<void>>;
    remove: jest.Mock<(p: string) => Promise<void>>;
    readonly files: Map<string, string>;
    readonly folders: Set<string>;
}

function makeAdapter(): InMemoryAdapter {
    const files = new Map<string, string>();
    const folders = new Set<string>();
    // Seed the default `.pagelet/` parent so Gate 1's `fs.exists(folder)`
    // resolves true (mirrors a vault where the user has already accepted
    // the folder via the onboarding flow).
    folders.add(".pagelet");
    return {
        files,
        folders,
        exists: jest.fn(async (path: string): Promise<boolean> => files.has(path) || folders.has(path)) as InMemoryAdapter["exists"],
        mkdir: jest.fn(async (path: string): Promise<void> => {
            folders.add(path);
        }) as InMemoryAdapter["mkdir"],
        write: jest.fn(async (path: string, data: string): Promise<void> => {
            files.set(path, data);
        }) as InMemoryAdapter["write"],
        remove: jest.fn(async (path: string): Promise<void> => {
            files.delete(path);
        }) as InMemoryAdapter["remove"],
    };
}

function silentRenderer(): PreviewRenderer {
    return {
        show: jest.fn(async (): Promise<PreviewShowResult> => ({ outcome: "confirmed" })) as unknown as PreviewRenderer["show"],
    };
}

function silentObserver(): DebugObserver {
    return { emit: jest.fn() };
}

describe("Pagelet recent self-write registry", () => {
    it("expires self-write suppression using the configured TTL", async () => {
        // Drive the registry off injectable timers via `selfWriteWindowMs`.
        // We pick a short window (50 ms) so jest fake timers can advance
        // past it without slowing the suite — the C1 spec already covers
        // the production default constant (SELF_WRITE_WINDOW_MS = 5000).
        jest.useFakeTimers();
        try {
            const adapter = makeAdapter();
            const settings: PageletSettings = { ...PAGELET_DEFAULTS };
            const fakeApp = { vault: { adapter } } as unknown as Parameters<typeof createPaReviewRuntime>[0]["app"];
            const runtime = createPaReviewRuntime({
                app: fakeApp,
                getPageletSettings: () => settings,
                previewRenderer: silentRenderer(),
                fsProbe: adapter as unknown as FsProbe,
                debugObserver: silentObserver(),
                selfWriteWindowMs: 50,
            });
            const input = makeInput();
            const expectedPath = runtime.toolProvider.capability.getTargetPath(input);

            await runtime.actionExecutor.execute(
                runtime.toolProvider.capability,
                input,
                makeContext(),
            );
            expect(runtime.isRecentSelfWrite(expectedPath)).toBe(true);

            // Advance past the TTL — the path should fall out of the
            // registry so a *subsequent* external modify (e.g., the user
            // editing the review note manually) no longer gets suppressed.
            jest.advanceTimersByTime(60);
            expect(runtime.isRecentSelfWrite(expectedPath)).toBe(false);

            runtime.dispose();
        } finally {
            jest.useRealTimers();
        }
    });

    it("a second Pagelet write inside the window does NOT lose the suppression for either path", async () => {
        // Belt-and-suspenders: two consecutive writes (e.g., a user clicks
        // the ribbon, then quickly clicks again on a different note before
        // the first TTL expires) must each be self-suppressed independently.
        const adapter = makeAdapter();
        const settings: PageletSettings = { ...PAGELET_DEFAULTS };
        const fakeApp = { vault: { adapter } } as unknown as Parameters<typeof createPaReviewRuntime>[0]["app"];
        const runtime = createPaReviewRuntime({
            app: fakeApp,
            getPageletSettings: () => settings,
            previewRenderer: silentRenderer(),
            fsProbe: adapter as unknown as FsProbe,
            debugObserver: silentObserver(),
        });

        const inputA = makeInput({ sourcePath: "notes/alpha.md" });
        const inputB = makeInput({ sourcePath: "notes/bravo.md" });
        const pathA = runtime.toolProvider.capability.getTargetPath(inputA);
        const pathB = runtime.toolProvider.capability.getTargetPath(inputB);
        expect(pathA).not.toBe(pathB);

        await runtime.actionExecutor.execute(runtime.toolProvider.capability, inputA, makeContext());
        await runtime.actionExecutor.execute(runtime.toolProvider.capability, inputB, makeContext());

        expect(runtime.isRecentSelfWrite(pathA)).toBe(true);
        expect(runtime.isRecentSelfWrite(pathB)).toBe(true);
        // Snapshot must contain BOTH paths (the registry is multi-entry).
        const snap = runtime.selfWriteSnapshot();
        expect(snap).toContain(pathA);
        expect(snap).toContain(pathB);

        runtime.dispose();
    });

    it("dispose() empties the registry so listeners cannot fire stale suppression", async () => {
        // The plugin's onunload calls runtime.dispose(). After that, any
        // queued modify event (e.g., from an Obsidian late-flush) must
        // observe the registry as empty so it does not accidentally
        // short-circuit a legitimate user write.
        //
        // H1 fix · prior version computed a hand-rolled `.pagelet/manual.md`
        // path that never matched the executor's deterministic output
        // (`.pagelet/manual-pagelet-review-2026-06-03.md`) AND fired
        // `capability.executeWrite` without awaiting — so the registry was
        // empty when dispose() ran and the post-dispose assertion would
        // trivially pass even if dispose() were a no-op. This rewrite
        // drives the full ActionExecutor, snapshots the path that the
        // framework actually marked, asserts the pre-dispose registry holds
        // it, then calls dispose() and asserts the same path is gone.
        const adapter = makeAdapter();
        const settings: PageletSettings = { ...PAGELET_DEFAULTS };
        const fakeApp = { vault: { adapter } } as unknown as Parameters<typeof createPaReviewRuntime>[0]["app"];
        const runtime = createPaReviewRuntime({
            app: fakeApp,
            getPageletSettings: () => settings,
            previewRenderer: silentRenderer(),
            fsProbe: adapter as unknown as FsProbe,
            debugObserver: silentObserver(),
        });

        const input = makeInput({ sourcePath: "notes/manual.md" });
        const expectedPath = runtime.toolProvider.capability.getTargetPath(input);

        // Drive the full executor so both the framework's pre-execute mark
        // AND the post-execute refresh land in the external registry —
        // matching production semantics.
        const result = await runtime.actionExecutor.execute(
            runtime.toolProvider.capability,
            input,
            makeContext(),
        );
        expect(result.status).toBe("ok");

        // Sanity: BEFORE dispose, the registry holds the just-written path.
        // If this fails, the test's premise (something to dispose of) is
        // broken — surface that loudly rather than silently passing the
        // post-dispose assertion.
        expect(runtime.isRecentSelfWrite(expectedPath)).toBe(true);
        expect(runtime.selfWriteSnapshot()).toContain(expectedPath);

        runtime.dispose();

        // After dispose, the registry must be empty AND the predicate must
        // report `false` for the same path that was held a moment ago. This
        // proves dispose() actually does work (a no-op implementation would
        // leave the path in the snapshot and fail this assertion).
        expect(runtime.isRecentSelfWrite(expectedPath)).toBe(false);
        expect(runtime.selfWriteSnapshot()).toEqual([]);
    });
});
