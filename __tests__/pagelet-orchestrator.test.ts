import { beforeAll, afterAll, describe, expect, it, jest } from "@jest/globals";

jest.mock("obsidian", () => {
    class MockTFile {
        path: string;
        basename: string;
        extension: string;
        stat: { size: number; mtime: number; ctime: number };

        constructor(path: string, stat: { size?: number; mtime?: number; ctime?: number } = {}) {
            this.path = path;
            const name = path.split("/").pop() ?? path;
            this.extension = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1) : "";
            this.basename = this.extension ? name.slice(0, -this.extension.length - 1) : name;
            this.stat = {
                size: stat.size ?? 100,
                mtime: stat.mtime ?? Date.now(),
                ctime: stat.ctime ?? Date.now(),
            };
        }
    }

    class MockMarkdownView {}
    class MockView {}

    const getFrontMatterInfo = (markdown: string) => {
        const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(markdown);
        return {
            contentStart: match?.[0].length ?? 0,
            exists: match !== null,
            frontmatter: match?.[1] ?? "",
        };
    };

    return {
        getFrontMatterInfo,
        MarkdownView: MockMarkdownView,
        View: MockView,
        Notice: jest.fn(),
        parseYaml: (yaml: string) => {
            if (yaml.includes("[unfinished")) throw new Error("Invalid YAML");
            return {};
        },
        TFile: MockTFile,
        normalizePath: (path: string) => path.replace(/\\/g, "/").replace(/\/+/g, "/").replace(/\/$/g, ""),
    };
});

jest.mock("../src/share-card/share-card-modal", () => ({
    ShareCardModal: jest.fn().mockImplementation(() => ({ open: jest.fn() })),
}));
import { Notice, TFile } from "obsidian";

import { registerPageletCommands } from "../src/pagelet/commands";
import { PageletOrchestrator, type PageletHost } from "../src/pagelet/orchestrator";
import { ShareCardModal } from "../src/share-card/share-card-modal";
import type { PageletChatHandoffPreparationResult } from "../src/ai-services/pagelet-handoff";
import type { DeliveryReceipt } from "../src/pagelet/attention";
import {
    PAGELET_DEEP_DISCOVER_PIPELINE_VERSION,
    type PageletAgentRunProgress,
    type PageletDeepDiscoverControllerResult,
    type PageletDeepDiscoverTriggerReason,
} from "../src/pagelet/agent/types";
import type { PageletAgentDeliveryCandidate } from "../src/pagelet/agent/delivery-adapter";
import type { PageletDeepDiscoverActivity } from "../src/pagelet/agent/pagelet-deep-discover-scheduler";
import type { PageletFinding, PageletLayoutType, PageletOpenExtra } from "../src/pagelet/tab/detail-types";
import type { PageletDetailPayload } from "../src/pagelet/tab/types";
import type {
    ConfirmedMemoryRecord,
    PatternDetectionResult,
    MaintenanceReviewRunResult,
    ReviewQueueItem,
    SavedInsight,
} from "../src/pa";

function latestDetailPayload(openPageletDetailView: unknown): PageletDetailPayload {
    const calls = (openPageletDetailView as unknown as { mock?: { calls: Array<[PageletDetailPayload]> } })
        .mock?.calls ?? [];
    return calls.at(-1)?.[0] as PageletDetailPayload;
}

function latestDetailReading(openPageletDetailView: unknown): NonNullable<PageletDetailPayload["reading"]> {
    const reading = latestDetailPayload(openPageletDetailView).reading;
    if (!reading) throw new Error("Expected a Pagelet Detail reading payload");
    return reading;
}

function selectedReadingCandidate(
    openPageletDetailView: unknown,
): PageletAgentDeliveryCandidate | null {
    const reading = latestDetailReading(openPageletDetailView);
    return reading.candidates.find(candidate => candidate.id === reading.selectedId) ?? null;
}

function selectedReadingBody(openPageletDetailView: unknown): string {
    return selectedReadingCandidate(openPageletDetailView)?.body ?? "";
}

function selectReadingCandidate(
    openPageletDetailView: unknown,
    candidateId: string,
): void {
    const reading = latestDetailReading(openPageletDetailView);
    const candidate = reading.candidates.find(item => item.id === candidateId);
    if (!candidate) throw new Error(`missing Detail reading candidate: ${candidateId}`);
    reading.onSelect(candidate, reading.candidates);
}

function mountLatestDetailReading(openPageletDetailView: unknown): () => void {
    return latestDetailReading(openPageletDetailView).subscribe(() => undefined);
}

function closeLatestDetailReading(openPageletDetailView: unknown): void {
    (openPageletDetailView as unknown as { unsubscribe?: () => void }).unsubscribe?.();
}

function makeTFile(path: string, stat: { size?: number; mtime?: number; ctime?: number } = {}): TFile {
    const FileCtor = TFile as unknown as {
        new(path: string, stat?: { size?: number; mtime?: number; ctime?: number }): TFile;
    };
    return new FileCtor(path, stat);
}

async function flushAsyncWork(): Promise<void> {
    for (let index = 0; index < 8; index += 1) {
        await Promise.resolve();
    }
}

function persistPageletSettingUpdates(host: PageletHost) {
    const update = jest.fn((key: keyof PageletHost["settings"]["pagelet"], value: unknown) => {
        const settings = host.settings.pagelet as unknown as Record<string, unknown>;
        settings[key] = value;
    });
    host.updatePageletSetting = update as PageletHost["updatePageletSetting"];
    return update;
}

function makeHost(overrides: Partial<PageletHost> = {}): PageletHost {
    const activeFile = makeTFile("notes/current.md", { size: 100, mtime: Date.now() });
    const openPageletDetailView = jest.fn<NonNullable<PageletHost["openPageletDetailView"]>>(payload => {
        const unsubscribe = payload.reading?.subscribe(() => undefined);
        (openPageletDetailView as unknown as { unsubscribe?: () => void }).unsubscribe = unsubscribe;
    });
    const host: PageletHost = {
        app: {
            workspace: {
                getActiveFile: jest.fn(() => activeFile),
                getActiveViewOfType: jest.fn(() => null),
                getMostRecentLeaf: jest.fn(() => null),
            },
            vault: {
                getMarkdownFiles: jest.fn(() => [activeFile]),
                cachedRead: jest.fn(async () => "Current note body"),
                getAbstractFileByPath: jest.fn((path: string) => (
                    path === activeFile.path ? activeFile : null
                )),
            },
            metadataCache: {
                getFileCache: jest.fn(() => null),
            },
        } as unknown as PageletHost["app"],
        pageletFeatureScope: {},
        isFeatureScopeCurrent: () => true,
        settings: {
            pagelet: {
                enabled: true,
                petVisible: true,
                petCorner: "bottom-right",
                proactiveHints: false,
                proactiveHintsCooldown: 30,
                proactiveHintsQuietHours: { enabled: false, start: "22:00", end: "08:00" },
                backgroundDiscoveryEnabled: true,
                outputLanguage: "auto",
                temperature: 0.2,
                foregroundPerHourCap: 999,
                foregroundPerDayCap: 999,
                maxInputTokens: 8000,
                maxOutputTokens: 2000,
                reviewsFolder: ".pagelet",
                excludedFolders: [],
                excludedTags: [],
                excludedPatterns: [],
                onboardingShown: true,
                maintenanceScanSuggested: false,
                quickCaptureExplained: false,
                pageletProviderFirstUseNotified: false,
            },
            contextPager: {
                enabled: true,
            },
            focusMode: false,
            confirmedMemoryCount: 0,
        },
        log: jest.fn(),
        registerEvent: jest.fn(),
        writeReviewNote: async () => ({ success: true, filePath: ".pagelet/test.md" }),
        saveSettings: () => undefined,
        prepareMemoryForPagelet: () => undefined,
        getMemoryPreparationStatus: () => null,
        isPathAllowedForPagelet: () => true,
        openPageletSettings: () => undefined,
        openQuickCapture: () => undefined,
        updatePageletSetting: jest.fn(),
        openPageletDetailView,
        isMemoryReadyForPageletDiscovery: async () => true,
        listReviewQueueItems: () => [],
        listSavedInsights: () => [],
        listConfirmedMemories: () => [],
        runMaintenanceReview: async () => ({
            generatedAt: "2026-06-28T12:00:00.000Z",
            previewOnly: true,
            weeklyScanEnabled: false,
            totalCount: 0,
            categories: [
                { category: "inbox_cleanup", label: "inbox_cleanup", count: 0 },
                { category: "better_titles", label: "better_titles", count: 0 },
                { category: "weak_links", label: "weak_links", count: 0 },
            ],
            proposals: [],
        }),
        runGraphDiscovery: async () => ({
            generatedAt: "2026-06-29T12:00:00.000Z",
            totalCount: 0,
            items: [],
            skippedSourceCount: 0,
        }),
        detectCrossNotePatterns: async () => null,
        getDeepDiscoverActivity: () => ({ phase: "idle", requestId: null }),
        getDeepDiscoverPolicyIdentity: () => "policy:v1",
        getDeepDiscoverReadingBoundary: () => "boundary:v1",
        validateDeepDiscoverInsight: async () => true,
        isDeepDiscoverCommitSealCurrent: (seal) => (
            seal.schemaVersion === 1
            && seal.controllerEpoch === 1
            && seal.evidenceEpoch === "evidence-1"
            && seal.policyIdentityKey === "policy:v1"
        ),
        createReviewQueueItem: async () => ({ ok: false, reason: "not_configured" }),
        dismissReviewQueueItem: async () => ({ ok: false, reason: "not_configured" }),
        ...overrides,
    };
    return host;
}

function makeVerifiedDeepDiscoverResult(
    triggerReason: PageletDeepDiscoverTriggerReason = "explicit",
    anchorPath = "notes/current.md",
): Extract<PageletDeepDiscoverControllerResult, { status: "verified" }> {
    const anchor = {
        path: anchorPath,
        mtime: 100,
        size: 100,
        contentHash: "a".repeat(64),
    };
    const related = {
        path: "notes/related.md",
        mtime: 101,
        size: 120,
        contentHash: "b".repeat(64),
    };
    const insightId = `deep-${anchorPath}`;
    const collectionId = `collection-${anchorPath}`;
    const insight = {
        insightId,
        collectionId,
        body: [
            "## Release assumptions conflict",
            `\`${anchorPath}\` requires feedback before release, while`,
            "`notes/related.md` shows that direct release amplifies risk.",
        ].join("\n"),
        normalizedBody: "release assumptions conflict",
        normalizedClaim: "release assumptions conflict",
        bodyHash: "body-hash",
        claimHash: "claim-hash",
        anchor,
        sources: [anchor, related],
        sourceRefs: [{ path: anchorPath }, { path: related.path }],
        cacheIdentity: {
            pipelineVersion: PAGELET_DEEP_DISCOVER_PIPELINE_VERSION,
            anchor,
            sources: [anchor, related],
            dataBoundaryIdentity: "boundary-test",
            providerPolicyIdentity: "provider-test",
            modelIdentity: "test:model",
            locale: "en",
        },
        cacheIdentityHash: `deep-${anchorPath}`,
        triggerReason,
        preparedAt: Date.parse("2026-07-31T00:00:00.000Z"),
        metrics: {
            modelTurns: 3,
            toolCalls: 9,
            wallTimeMs: 1_200,
        },
        webObservations: [],
    };
    return {
        status: "verified",
        commitSeal: {
            schemaVersion: 1,
            controllerEpoch: 1,
            evidenceEpoch: "evidence-1",
            policyIdentityKey: "policy:v1",
        },
        insight,
        insights: [insight],
        collection: {
            collectionId,
            anchor,
            insights: [insight],
            preparedAt: insight.preparedAt,
        },
    };
}

function makePetWorkProbe() {
    return {
        rootEl: {} as HTMLElement,
        stateMachine: {
            state: "idle",
            proactiveHintsEnabled: true,
            transition: jest.fn(),
            forceState: jest.fn(),
        },
        setDiscoveryState: jest.fn(),
        playNudgeCue: jest.fn<(key: string, onStart: () => void) => void>(),
        cancelStaleNudgeCue: jest.fn(),
        destroy: jest.fn(),
    };
}

function makeReviewQueueItem(overrides: Partial<ReviewQueueItem> = {}): ReviewQueueItem {
    return {
        id: overrides.id ?? "rq-current",
        type: overrides.type ?? "evidence_insight",
        title: overrides.title ?? "Current note insight",
        claim: overrides.claim ?? "This note has a saved suggestion.",
        scope: overrides.scope ?? { kind: "current_note", paths: ["notes/current.md"] },
        sourceRefs: overrides.sourceRefs ?? [{
            path: "notes/current.md",
            excerptHash: "abc123",
            whyShown: ["Saved from Pagelet review"],
            evidenceStrength: "medium",
        }],
        originSurface: overrides.originSurface ?? "pagelet",
        priority: overrides.priority ?? "normal",
        status: overrides.status ?? "suggested",
        createdAt: overrides.createdAt ?? "2026-06-28T12:00:00.000Z",
        updatedAt: overrides.updatedAt ?? "2026-06-28T12:00:00.000Z",
        whyShown: overrides.whyShown ?? ["Saved from Pagelet review"],
        dataBoundarySnapshotId: overrides.dataBoundarySnapshotId ?? "boundary-test",
        admissionReason: overrides.admissionReason ?? "user_kept_for_later",
        replayRef: overrides.replayRef,
        metadata: overrides.metadata,
        snoozedUntil: overrides.snoozedUntil,
    };
}

function makeSavedInsight(overrides: Partial<SavedInsight> = {}): SavedInsight {
    return {
        id: overrides.id ?? "ins-1",
        type: overrides.type ?? "theme",
        text: overrides.text ?? "Pricing notes keep coming back.",
        origin: overrides.origin ?? "pa-generated",
        sourceRefs: overrides.sourceRefs ?? [{
            path: "notes/current.md",
            excerptHash: "abc123",
            whyShown: ["Recurring theme"],
            evidenceStrength: "medium",
        }],
        whyShown: overrides.whyShown ?? ["Recurring theme"],
        scope: overrides.scope ?? { kind: "current_note", paths: ["notes/current.md"] },
        status: overrides.status ?? "active",
        influencePolicy: "weak-only",
        createdAt: overrides.createdAt ?? "2026-06-28T12:00:00.000Z",
        updatedAt: overrides.updatedAt ?? "2026-06-28T12:00:00.000Z",
        dataBoundarySnapshotId: overrides.dataBoundarySnapshotId,
        replayRef: overrides.replayRef,
        promotedTo: overrides.promotedTo,
    };
}

function makeMemoryRecord(overrides: Partial<ConfirmedMemoryRecord> = {}): ConfirmedMemoryRecord {
    return {
        id: overrides.id ?? "mem-1",
        type: overrides.type ?? "preference",
        lifecycle: overrides.lifecycle ?? "active",
        sensitivity: overrides.sensitivity ?? "low",
        summary: overrides.summary ?? "Prefers concise weekly planning.",
        sourceRefs: overrides.sourceRefs ?? [{
            path: "notes/current.md",
            excerptHash: "def456",
            whyShown: ["Confirmed by user"],
            evidenceStrength: "strong",
        }],
        scope: overrides.scope ?? { kind: "current_note", paths: ["notes/current.md"], label: "Current note" },
        createdAt: overrides.createdAt ?? "2026-06-28T12:00:00.000Z",
        updatedAt: overrides.updatedAt ?? "2026-06-28T12:00:00.000Z",
        confirmedAt: overrides.confirmedAt,
        archivedAt: overrides.archivedAt,
        forgottenAt: overrides.forgottenAt,
        validFrom: overrides.validFrom,
        validUntil: overrides.validUntil,
        lastVerified: overrides.lastVerified,
        updatePolicy: overrides.updatePolicy,
        confirmationStrength: overrides.confirmationStrength,
        confirmationSource: overrides.confirmationSource,
        tombstoneReason: overrides.tombstoneReason,
    };
}

describe("PageletOrchestrator Deep Discover migration", () => {
    it("keeps a pending reader selection through an unrelated source recheck", async () => {
        const result = makeVerifiedDeepDiscoverResult();
        const second = { ...result.insight, insightId: "second-reading", body: "The complete second reading." };
        result.collection.insights = [result.insight, second];
        let selecting = false;
        let finishSelection!: (valid: boolean) => void;
        const validateDeepDiscoverInsight = jest.fn<NonNullable<PageletHost["validateDeepDiscoverInsight"]>>(identity =>
            selecting && identity.insightId === second.insightId
                ? new Promise(resolve => { finishSelection = resolve; }) : Promise.resolve(true));
        const host = makeHost({
            readDeepDiscover: async () => ({ ...result, status: "cache-hit" }),
            validateDeepDiscoverInsight,
        });
        const orchestrator = new PageletOrchestrator(host);
        const internals = orchestrator as unknown as {
            invalidateAgentInsightForPaths(paths: readonly string[]): void;
        };
        await orchestrator.getCommandCallbacks().onOpenDetail();
        const openCount = jest.mocked(host.openPageletDetailView).mock.calls.length;
        const reading = latestDetailReading(host.openPageletDetailView);
        const secondCandidate = reading.candidates.find(candidate => candidate.id === second.insightId);
        if (!secondCandidate) throw new Error("expected second Detail reading candidate");
        selecting = true;
        const pendingValidation = reading.validate(secondCandidate, new AbortController().signal);
        expect(finishSelection).toBeDefined();
        internals.invalidateAgentInsightForPaths(["notes/unrelated.md"]);
        await flushAsyncWork();
        finishSelection(true);
        expect(await pendingValidation).toBe(true);
        reading.onSelect(secondCandidate, reading.candidates);
        expect(reading.selectedId).toBe(second.insightId);
        expect(selectedReadingBody(host.openPageletDetailView)).toBe(second.body);
        expect(jest.mocked(host.openPageletDetailView)).toHaveBeenCalledTimes(openCount);
    });

    it("B-176 ignores a late pure read for A after reading B without running or cancelling analysis", async () => {
        let activePath = 'notes/a.md';
        let finishA!: (result: Awaited<ReturnType<NonNullable<PageletHost['readDeepDiscover']>>>) => void;
        const runDeepDiscover = jest.fn<NonNullable<PageletHost['runDeepDiscover']>>();
        const cancelDeepDiscover = jest.fn();
        const ready = (path: string) => ({ ...makeVerifiedDeepDiscoverResult('explicit', path), status: 'cache-hit' as const });
        const readDeepDiscover = jest.fn<NonNullable<PageletHost['readDeepDiscover']>>(input => input.path === 'notes/a.md'
            ? new Promise(resolve => { finishA = resolve; }) : Promise.resolve(ready(input.path)));
        const host = makeHost({ runDeepDiscover, cancelDeepDiscover, readDeepDiscover });
        jest.mocked(host.app.workspace.getActiveFile).mockImplementation(() => makeTFile(activePath));
        const orchestrator = new PageletOrchestrator(host);
        const pendingA = orchestrator.getCommandCallbacks().onOpenDetail();
        await flushAsyncWork();
        activePath = 'notes/b.md';
        await orchestrator.getCommandCallbacks().onOpenDetail();
        const bodyB = selectedReadingBody(host.openPageletDetailView);
        expect(bodyB).toContain('notes/b.md');
        finishA(ready('notes/a.md'));
        await pendingA;
        expect(selectedReadingBody(host.openPageletDetailView)).toBe(bodyB);
        expect(runDeepDiscover).not.toHaveBeenCalled();
        expect(cancelDeepDiscover).not.toHaveBeenCalled();
    });

    it("B-176 retains A's selected reading when only B's last reminder source becomes invalid", async () => {
        const pathA = 'notes/a.md';
        const oldA = makeVerifiedDeepDiscoverResult('explicit', pathA);
        const newA = makeVerifiedDeepDiscoverResult('edit-idle', pathA);
        if (oldA.status !== 'verified' || newA.status !== 'verified') throw new Error('fixture');
        oldA.insights = [oldA.insight, {
            ...oldA.insight, insightId: 'a-reading-second', body: '## Original A second text\nKeep this complete text.',
        }];
        oldA.collection.insights = oldA.insights;
        newA.insight = { ...newA.insight, insightId: 'a-newer-collection', body: '## Newer A\nDo not replace the recent reading.' };
        newA.insights = [newA.insight];
        newA.collection.insights = newA.insights;
        let cachedA = oldA;
        const readDeepDiscover = jest.fn<NonNullable<PageletHost['readDeepDiscover']>>(async () => ({
            ...cachedA, status: 'cache-hit',
        }));
        const host = makeHost({ readDeepDiscover });
        jest.mocked(host.app.workspace.getActiveFile).mockImplementation(() => makeTFile(pathA));
        const orchestrator = new PageletOrchestrator(host);
        const internals = orchestrator as unknown as {
            unreadCandidateIds(path: string): string[];
            acceptDeepDiscoverResult(result: PageletDeepDiscoverControllerResult, options: { path: string; proactive: boolean }): unknown;
            invalidateAgentInsightForPaths(paths: readonly string[]): void;
        };
        await orchestrator.getCommandCallbacks().onOpenDetail();
        selectReadingCandidate(host.openPageletDetailView, 'a-reading-second');
        latestDetailReading(host.openPageletDetailView).onPositionChange('a-reading-second', {
            scrollTop: 93,
            sourcesExpanded: [true],
        });
        closeLatestDetailReading(host.openPageletDetailView);

        cachedA = newA;
        internals.acceptDeepDiscoverResult(newA, { path: pathA, proactive: true });
        internals.acceptDeepDiscoverResult(makeVerifiedDeepDiscoverResult('edit-idle', 'notes/b.md'), {
            path: 'notes/b.md', proactive: true,
        });
        expect(internals.unreadCandidateIds('notes/b.md')).toHaveLength(1);
        internals.invalidateAgentInsightForPaths(['notes/b.md']);
        expect(internals.unreadCandidateIds('notes/b.md')).toEqual([]);
        expect(internals.unreadCandidateIds(pathA)).toEqual([newA.insight.insightId]);

        await orchestrator.getCommandCallbacks().onOpenDetail();
        const restoredReading = latestDetailReading(host.openPageletDetailView);
        expect(restoredReading.selectedId).toBe('a-reading-second');
        expect(selectedReadingBody(host.openPageletDetailView)).toBe(oldA.insights[1].body);
        expect(restoredReading.positions['a-reading-second']).toEqual({ scrollTop: 93, sourcesExpanded: [true] });
        expect(readDeepDiscover).toHaveBeenCalledTimes(1);
    });

    it("B-176 restores seen reading and position by anchor after a newer collection arrives", async () => {
        let activePath = 'notes/a.md';
        const resultA = makeVerifiedDeepDiscoverResult('explicit', activePath);
        if (resultA.status !== 'verified') throw new Error('fixture');
        resultA.insights = [resultA.insight, { ...resultA.insight, insightId: 'a-second', body: '## Second full text\nThe complete second body.' }];
        resultA.collection.insights = resultA.insights;
        const resultB = makeVerifiedDeepDiscoverResult('explicit', 'notes/b.md');
        const readDeepDiscover = jest.fn<NonNullable<PageletHost['readDeepDiscover']>>(async input => ({
            ...(input.path === 'notes/a.md' ? resultA : resultB), status: 'cache-hit',
        }));
        let activityListener: ((path: string) => void) | undefined;
        let phase: 'idle' | 'running' = 'idle';
        const invalid = new Set<string>();
        const host = makeHost({
            readDeepDiscover,
            validateDeepDiscoverInsight: async identity => !invalid.has(identity.insightId),
            getDeepDiscoverActivity: () => ({ phase, requestId: 'request-a' }),
            subscribeDeepDiscoverActivity: listener => { activityListener = listener; return () => undefined; },
        });
        jest.mocked(host.app.workspace.getActiveFile).mockImplementation(() => makeTFile(activePath));
        const orchestrator = new PageletOrchestrator(host);
        const internals = orchestrator as unknown as {
            acceptDeepDiscoverResult(result: PageletDeepDiscoverControllerResult, options: { path: string; proactive: boolean }): unknown;
            attentionStore: { isSeen(receipt: DeliveryReceipt): boolean };
        };
        await orchestrator.getCommandCallbacks().onOpenDetail();
        const initialReading = latestDetailReading(host.openPageletDetailView);
        const originalCandidates = [...initialReading.candidates];
        initialReading.onSelect(originalCandidates[0]);
        expect(internals.attentionStore.isSeen(originalCandidates[0].deliveryReceipt!)).toBe(true);
        expect(internals.attentionStore.isSeen(originalCandidates[1].deliveryReceipt!)).toBe(false);
        initialReading.onSelect(originalCandidates[1]);
        initialReading.onPositionChange(originalCandidates[1].id, { scrollTop: 87, sourcesExpanded: [true] });
        const openCount = jest.mocked(host.openPageletDetailView).mock.calls.length;
        phase = 'running';
        activityListener?.('notes/a.md');
        expect(jest.mocked(host.openPageletDetailView)).toHaveBeenCalledTimes(openCount);
        expect(initialReading.getReadingControls().label).toContain('Analyzing this note…');
        expect(initialReading.positions[originalCandidates[1].id]).toEqual({ scrollTop: 87, sourcesExpanded: [true] });
        closeLatestDetailReading(host.openPageletDetailView);
        activePath = 'notes/b.md';
        await orchestrator.getCommandCallbacks().onOpenDetail();
        closeLatestDetailReading(host.openPageletDetailView);
        const newer = makeVerifiedDeepDiscoverResult('edit-idle', 'notes/a.md');
        if (newer.status !== 'verified') throw new Error('fixture');
        newer.insight = { ...newer.insight, insightId: 'a-new', body: '## New collection\nNew full body.' };
        newer.insights = [newer.insight]; newer.collection.insights = newer.insights;
        internals.acceptDeepDiscoverResult(newer, { path: 'notes/a.md', proactive: false });
        invalid.add(originalCandidates[0].id);
        activePath = 'notes/a.md';
        await orchestrator.getCommandCallbacks().onOpenDetail();
        const restoredReading = latestDetailReading(host.openPageletDetailView);
        expect(selectedReadingBody(host.openPageletDetailView)).toBe('## Second full text\nThe complete second body.');
        expect(restoredReading.positions[originalCandidates[1].id]).toEqual({ scrollTop: 87, sourcesExpanded: [true] });
        expect(readDeepDiscover).toHaveBeenCalledTimes(2);
        expect(restoredReading.candidates.map(candidate => [candidate.id, candidate.staleStatus])).toEqual([
            ['deep-notes/a.md', 'stale'], ['a-second', 'fresh'],
        ]);
        expect(restoredReading.getLatestCandidates().some(candidate => candidate.id === 'a-new')).toBe(true);
        expect(restoredReading.selectedId).toBe('a-second');
    });

    it("B-176 does not fill waiting R2 with an earlier R1 result or its cache", async () => {
        const first = makeVerifiedDeepDiscoverResult('edit-idle');
        const second = makeVerifiedDeepDiscoverResult('open-changed-note');
        if (first.status !== 'verified' || second.status !== 'verified') throw new Error('fixture');
        first.requestId = 'request-r1';
        second.requestId = 'request-r2';
        second.insight = { ...second.insight, insightId: 'r2-completed-text', body: '## R2 completed text\nOnly this request may fill its waiting reader.' };
        second.insights = [second.insight];
        second.collection.insights = second.insights;
        second.runtimeCompletion = {
            loopStatus: 'incomplete', endReason: 'max-turns', diagnosticTypes: [],
            lastTurnStatus: null, providerStopReason: null, finalTextState: 'empty',
            citationCoverage: 'not-applicable', turnCount: 3, toolCallCount: 4,
            insightDraftCount: 1, emptyFinalAnswerRetryCount: 0,
        };
        let activity: ReturnType<NonNullable<PageletHost['getDeepDiscoverActivity']>> = {
            phase: 'queued', requestId: 'request-r2',
        };
        let activityListener: ((path: string) => void) | undefined;
        const readDeepDiscover = jest.fn<NonNullable<PageletHost['readDeepDiscover']>>()
            .mockResolvedValueOnce({ status: 'empty' })
            .mockResolvedValue({ ...first, status: 'cache-hit' });
        const host = makeHost({
            readDeepDiscover,
            getDeepDiscoverActivity: () => activity,
            subscribeDeepDiscoverActivity: listener => { activityListener = listener; return () => undefined; },
        });
        const orchestrator = new PageletOrchestrator(host);
        const internals = orchestrator as unknown as {
            acceptDeepDiscoverResult(result: PageletDeepDiscoverControllerResult, options: { path: string; proactive: boolean }): unknown;
        };
        await orchestrator.getCommandCallbacks().onOpenDetail();
        // Both requests use the same note snapshot; R2 is queued while R1 completes.
        internals.acceptDeepDiscoverResult(first, { path: 'notes/current.md', proactive: true });
        expect(latestDetailReading(host.openPageletDetailView).candidates).toHaveLength(0);

        // R2 can retain staged results without replacing R1 in the cache.
        activity = { phase: 'idle', requestId: 'request-r2', terminal: {
            status: 'verified', runtimeCompletion: second.runtimeCompletion,
        } };
        activityListener?.('notes/current.md');
        await flushAsyncWork();
        expect(latestDetailReading(host.openPageletDetailView).candidates).toHaveLength(0);
        expect(readDeepDiscover).toHaveBeenCalledTimes(1);

        internals.acceptDeepDiscoverResult(second, { path: 'notes/current.md', proactive: true });
        expect(selectedReadingBody(host.openPageletDetailView)).toBe(second.insight.body);
    });

    it.each([true, false])("B-176 fills an empty reading only for the awaited request identity: %s", async sameRequest => {
        let phase: 'idle' | 'running' = 'running';
        let requestId = 'request-1';
        const host = makeHost({
            readDeepDiscover: async () => ({ status: 'empty' }),
            getDeepDiscoverActivity: () => ({ phase, requestId }),
        });
        const orchestrator = new PageletOrchestrator(host);
        const internals = orchestrator as unknown as {
            acceptDeepDiscoverResult(result: PageletDeepDiscoverControllerResult, options: { path: string; proactive: boolean }): unknown;
        };
        await orchestrator.getCommandCallbacks().onOpenDetail();
        phase = 'idle';
        if (!sameRequest) requestId = 'request-2';
        const result = makeVerifiedDeepDiscoverResult();
        result.requestId = 'request-1';
        internals.acceptDeepDiscoverResult(result, { path: 'notes/current.md', proactive: true });
        await flushAsyncWork();
        expect(latestDetailReading(host.openPageletDetailView).candidates.length > 0).toBe(sameRequest);
    });

    it("opens a fresh Detail when the previous leaf closed during its cold read", async () => {
        let finish!: (result: { status: "empty" }) => void;
        const readDeepDiscover = jest.fn<NonNullable<PageletHost["readDeepDiscover"]>>()
            .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
            .mockResolvedValueOnce({ status: "empty" });
        const host = makeHost({ readDeepDiscover });
        const orchestrator = new PageletOrchestrator(host);
        const open = orchestrator.getCommandCallbacks().onOpenDetail;
        const first = open();
        await flushAsyncWork();
        const closed = latestDetailReading(host.openPageletDetailView);
        closeLatestDetailReading(host.openPageletDetailView);
        orchestrator.handlePageletDetailClosed(closed.anchorPath);
        const second = open();
        await flushAsyncWork();
        finish({ status: "empty" });
        await Promise.all([first, second]);
        expect(readDeepDiscover.mock.calls[0][0].signal?.aborted).toBe(true);
        expect(host.openPageletDetailView).toHaveBeenCalledTimes(2);
        expect(latestDetailReading(host.openPageletDetailView)).not.toBe(closed);
        expect(readDeepDiscover).toHaveBeenCalledTimes(2);
    });

    it("delivers an explicit discovery to the empty reading restored from native history", async () => {
        const result = makeVerifiedDeepDiscoverResult();
        result.requestId = "restored-request";
        let running = false;
        const host = makeHost({
            readDeepDiscover: async () => ({ status: "empty" }),
            getDeepDiscoverActivity: () => running
                ? { phase: "running", requestId: "restored-request" }
                : { phase: "idle", requestId: null },
            runDeepDiscover: async () => {
                running = true;
                return result;
            },
        });
        const orchestrator = new PageletOrchestrator(host);
        await orchestrator.getCommandCallbacks().onOpenDetail();
        const reading = latestDetailReading(host.openPageletDetailView);
        closeLatestDetailReading(host.openPageletDetailView);
        orchestrator.handlePageletDetailClosed(reading.anchorPath);
        const unsubscribe = reading.subscribe(() => undefined);
        reading.getReadingControls().actions?.find(action => action.label === "Start discovery")?.callback();
        await flushAsyncWork();
        expect(reading.selectedId).toBe(result.insight.insightId);
        expect(host.openPageletDetailView).toHaveBeenCalledTimes(1);
        unsubscribe();
    });

    it("B-176 keeps a closed reading intent closed when explicit analysis finishes", async () => {
        let finish!: (result: PageletDeepDiscoverControllerResult) => void;
        const runDeepDiscover = jest.fn<NonNullable<PageletHost['runDeepDiscover']>>(() => new Promise(resolve => { finish = resolve; }));
        const host = makeHost({ runDeepDiscover });
        const orchestrator = new PageletOrchestrator(host);
        const pending = Promise.resolve(orchestrator.getCommandCallbacks().onDiscover());
        await flushAsyncWork();
        const openCount = jest.mocked(host.openPageletDetailView).mock.calls.length;
        closeLatestDetailReading(host.openPageletDetailView);
        finish(makeVerifiedDeepDiscoverResult());
        await pending;
        expect(jest.mocked(host.openPageletDetailView)).toHaveBeenCalledTimes(openCount);
        expect(runDeepDiscover).toHaveBeenCalledTimes(1);
        await orchestrator.getCommandCallbacks().onOpenDetail();
        expect(selectedReadingBody(host.openPageletDetailView)).toContain('Release assumptions conflict');
        expect(runDeepDiscover).toHaveBeenCalledTimes(1);
    });

    it("runs explicit discovery again with an existing result and keeps viewing provider-free", async () => {
        const runDeepDiscover = jest.fn<NonNullable<PageletHost["runDeepDiscover"]>>()
            .mockResolvedValueOnce(makeVerifiedDeepDiscoverResult())
            .mockResolvedValueOnce({ status: "error", reason: "provider-failed" });
        const host = makeHost({ runDeepDiscover });
        const orchestrator = new PageletOrchestrator(host);

        await Promise.resolve(orchestrator.getCommandCallbacks().onDiscover());
        await orchestrator.getCommandCallbacks().onOpenDetail();
        const originalBody = selectedReadingBody(host.openPageletDetailView);
        expect(runDeepDiscover).toHaveBeenCalledTimes(1);
        await Promise.resolve(orchestrator.getCommandCallbacks().onDiscover());
        expect(runDeepDiscover).toHaveBeenCalledTimes(2);
        await orchestrator.getCommandCallbacks().onOpenDetail();
        expect(runDeepDiscover).toHaveBeenCalledTimes(2);
        expect(selectedReadingBody(host.openPageletDetailView)).toBe(originalBody);
    });

    it("opens the Detail reading without a deep-discover reader or provider run", async () => {
        const runDeepDiscover = jest.fn<NonNullable<PageletHost["runDeepDiscover"]>>();
        const host = makeHost({
            runDeepDiscover,
            readDeepDiscover: undefined,
            getDeepDiscoverPolicyIdentity: undefined,
        });
        const orchestrator = new PageletOrchestrator(host);

        try {
            await orchestrator.getCommandCallbacks().onOpenDetail();

            expect(runDeepDiscover).not.toHaveBeenCalled();
            const payload = latestDetailPayload(host.openPageletDetailView);
            expect(payload.layoutType).toBe("discover");
            expect(payload.content).toEqual([]);
            expect(payload.sourcePath).toBe("notes/current.md");
            expect(payload.reading?.getReadingControls().label).toContain("No content is available for this note yet.");
        } finally {
            orchestrator.destroy();
        }
    });

    it("B-177 routes the registered open command to the same provider-free Detail reading", async () => {
        const openPageletDetailView = jest.fn<NonNullable<PageletHost["openPageletDetailView"]>>();
        const runDeepDiscover = jest.fn<NonNullable<PageletHost["runDeepDiscover"]>>();
        const orchestrator = new PageletOrchestrator(makeHost({
            openPageletDetailView,
            runDeepDiscover,
            readDeepDiscover: undefined,
            getDeepDiscoverPolicyIdentity: undefined,
        }));
        const commands: Array<{ id: string; name: string; callback: () => void }> = [];
        registerPageletCommands(
            { addCommand: definition => { commands.push(definition); return {}; } },
            orchestrator.getCommandCallbacks(),
        );
        const openCommand = commands.find(command => /open/i.test(command.name));

        expect(openCommand).toBeDefined();
        openCommand?.callback();
        await flushAsyncWork();

        expect(openPageletDetailView).toHaveBeenCalledWith(
            expect.objectContaining({
                sourcePath: "notes/current.md",
                reading: expect.objectContaining({ anchorPath: "notes/current.md" }),
                extra: expect.objectContaining({
                    actions: expect.objectContaining({
                        onSaveAsReviewNote: expect.any(Function),
                        onShareAsCard: expect.any(Function),
                        onToggleHints: expect.any(Function),
                    }),
                }),
            }),
            expect.objectContaining({ noteReading: true }),
        );
        expect(runDeepDiscover).not.toHaveBeenCalled();
        await orchestrator.destroy();
    });

    it("binds reading save and share actions to the selected validated candidate", async () => {
        const result = makeVerifiedDeepDiscoverResult();
        const writeReviewNote = jest.fn<PageletHost["writeReviewNote"]>(async () => ({
            success: true as const,
            filePath: ".pagelet/current-review.md",
        }));
        const host = makeHost({
            readDeepDiscover: async () => ({ ...result, status: "cache-hit" }),
            writeReviewNote,
        });
        jest.mocked(host.app.vault.getAbstractFileByPath).mockImplementation(path => makeTFile(path));
        const orchestrator = new PageletOrchestrator(host);
        await orchestrator.getCommandCallbacks().onOpenDetail();
        const payload = latestDetailPayload(host.openPageletDetailView);
        const reading = payload.reading;
        const candidate = reading?.candidates.find(item => item.id === reading?.selectedId);
        if (!reading || !candidate) throw new Error("expected a selected Detail reading candidate");
        const actions = payload.extra?.actions;
        if (!actions?.onSaveAsReviewNote || !actions.onShareAsCard) {
            throw new Error("expected reading Detail actions");
        }

        await actions.onSaveAsReviewNote([{
            title: "Wrong candidate",
            description: "Not the selected validated reading.",
            sourceFile: reading.anchorPath,
        }]);
        expect(writeReviewNote).not.toHaveBeenCalled();

        jest.mocked(ShareCardModal).mockClear();
        actions.onShareAsCard({ findings: [{
            title: "Wrong candidate",
            description: "Not the selected validated reading.",
            sourceFile: reading.anchorPath,
        }] });
        await flushAsyncWork();
        expect(ShareCardModal).not.toHaveBeenCalled();

        const selectedFinding: PageletFinding = {
            title: candidate.title,
            description: candidate.body,
            sourceFile: reading.anchorPath,
        };
        await actions.onSaveAsReviewNote([selectedFinding]);
        expect(writeReviewNote).toHaveBeenCalledTimes(1);

        actions.onShareAsCard({ findings: [selectedFinding] });
        await flushAsyncWork();
        expect(ShareCardModal).toHaveBeenCalledTimes(1);
        expect(ShareCardModal).toHaveBeenLastCalledWith(
            expect.anything(),
            expect.objectContaining({
                source: "pagelet",
                resourceContext: { basePath: reading.anchorPath },
            }),
        );

        const guard = writeReviewNote.mock.calls[0][1];
        if (!guard) throw new Error("expected the selected reading to be guarded during save");
        expect(guard.signal.aborted).toBe(false);
        expect(await guard.validateReading()).toBe(true);
        host.isPathAllowedForPagelet = path => path !== "notes/related.md";
        expect(await guard.validateReading()).toBe(false);
    });

    it("makes every completed text reachable after a partial run without another provider call", async () => {
        const result = makeVerifiedDeepDiscoverResult();
        if (result.status !== "verified") throw new Error("expected verified fixture");
        result.insights = Array.from({ length: 3 }, (_, index) => ({
            ...result.insight,
            insightId: `complete-text-${index}`,
            body: `## Completed text ${index}\n\nFull body ${index}.\n\n### Another finding\nKept intact.`,
        }));
        result.insight = result.insights[0];
        result.collection.insights = result.insights;
        result.runtimeCompletion = {
            loopStatus: "incomplete", endReason: "max-turns", diagnosticTypes: [],
            lastTurnStatus: null, providerStopReason: null, finalTextState: "empty",
            citationCoverage: "not-applicable", turnCount: 3, toolCallCount: 4,
            insightDraftCount: 3, emptyFinalAnswerRetryCount: 0,
        };
        const runDeepDiscover = jest.fn<NonNullable<PageletHost["runDeepDiscover"]>>(async () => result);
        const host = makeHost({ runDeepDiscover });
        const orchestrator = new PageletOrchestrator(host);

        await Promise.resolve(orchestrator.getCommandCallbacks().onDiscover());
        await orchestrator.getCommandCallbacks().onOpenDetail();
        const reading = latestDetailReading(host.openPageletDetailView);
        for (const insight of result.insights) {
            const candidate = reading.candidates.find(item => item.id === insight.insightId);
            if (!candidate) throw new Error(`missing completed Detail candidate: ${insight.insightId}`);
            expect(candidate.body).toBe(insight.body);
            expect(candidate.pageletAgent.runIncomplete).toBe(true);
            reading.onSelect(candidate);
        }
        expect(runDeepDiscover).toHaveBeenCalledTimes(1);
        expect(reading.candidates).toHaveLength(result.insights.length);
    });

    it.each([
        [{ status: "quiet", reason: "no-insight" }, "No findings in this analysis."],
        [{ status: "quiet", reason: "empty" }, "The analysis could not finish."],
        [{ status: "quiet", reason: "duplicate" }, "This analysis has no new results to show."],
        [{ status: "quiet", reason: "aborted" }, "Analysis cancelled."],
        [{ status: "stale", reason: "source-changed" }, "The sources or permissions changed. Run the analysis again."],
    ] as const)("reports the actual explicit terminal outcome: %o", async (result, message) => {
        const orchestrator = new PageletOrchestrator(makeHost({ runDeepDiscover: async () => result }));
        await Promise.resolve(orchestrator.getCommandCallbacks().onDiscover());
        expect(Notice).toHaveBeenCalledWith(message, 5000);
    });

    it("acknowledges the exact candidates accepted on the current foreground route", async () => {
        const result = makeVerifiedDeepDiscoverResult();
        const acknowledgeDeepDiscoverResult = jest.fn<NonNullable<
            PageletHost["acknowledgeDeepDiscoverResult"]
        >>();
        const host = makeHost({
            runDeepDiscover: async () => result,
            acknowledgeDeepDiscoverResult,
        });
        const orchestrator = new PageletOrchestrator(host);

        await Promise.resolve(orchestrator.getCommandCallbacks().onDiscover());

        expect(acknowledgeDeepDiscoverResult).toHaveBeenCalledTimes(1);
        const [acknowledgedResult, candidates] = acknowledgeDeepDiscoverResult.mock.calls[0]!;
        expect(acknowledgedResult).toBe(result);
        expect(candidates).toHaveLength(1);
        expect(candidates[0]).toMatchObject({
            id: result.status === "verified" ? result.insight.insightId : "unreachable",
            deliveryReceipt: { kind: "review" },
        });
    });

    it.each([
        [{ status: "quiet", reason: "no-insight" } as const],
        [{ status: "stale", reason: "evidence-epoch-changed" } as const],
        [{ status: "denied", reason: "data-boundary" } as const],
        [{ status: "limit", reason: "limit" } as const],
    ])("acknowledges a current-route terminal outcome without candidates: %o", async (result) => {
        const acknowledgeDeepDiscoverResult = jest.fn<NonNullable<
            PageletHost["acknowledgeDeepDiscoverResult"]
        >>();
        const host = makeHost({
            runDeepDiscover: async () => result,
            acknowledgeDeepDiscoverResult,
        });
        const orchestrator = new PageletOrchestrator(host);

        await Promise.resolve(orchestrator.getCommandCallbacks().onDiscover());

        expect(acknowledgeDeepDiscoverResult).toHaveBeenCalledWith(result, []);
    });

    it("discards a controller result superseded before foreground acceptance", async () => {
        let finishRun: ((result: PageletDeepDiscoverControllerResult) => void) | undefined;
        const result = makeVerifiedDeepDiscoverResult();
        const runDeepDiscover = jest.fn<NonNullable<PageletHost["runDeepDiscover"]>>(() => (
            new Promise((resolve) => { finishRun = resolve; })
        ));
        const acknowledgeDeepDiscoverResult = jest.fn<NonNullable<
            PageletHost["acknowledgeDeepDiscoverResult"]
        >>();
        const discardDeepDiscoverResult = jest.fn<NonNullable<
            PageletHost["discardDeepDiscoverResult"]
        >>();
        const host = makeHost({
            runDeepDiscover,
            acknowledgeDeepDiscoverResult,
            discardDeepDiscoverResult,
        });
        const orchestrator = new PageletOrchestrator(host);

        const pending = Promise.resolve(orchestrator.getCommandCallbacks().onDiscover());
        await flushAsyncWork();
        (orchestrator as unknown as { foregroundRouteToken: number }).foregroundRouteToken += 1;
        finishRun?.(result);
        await pending;

        expect(discardDeepDiscoverResult).toHaveBeenCalledWith(result);
        expect(acknowledgeDeepDiscoverResult).not.toHaveBeenCalled();
    });

    it("routes the unified discovery command to its controller without retired command callbacks", async () => {
        const runDeepDiscover = jest.fn<NonNullable<PageletHost["runDeepDiscover"]>>(async () => ({
            status: "quiet",
            reason: "no-insight",
        } as const));
        const host = makeHost({ runDeepDiscover });
        const orchestrator = new PageletOrchestrator(host);
        const callbacks = orchestrator.getCommandCallbacks();

        await Promise.resolve(callbacks.onDiscover());

        for (const retired of [
            "onOpenPreparedReview", "onReviewCurrent", "onDiscoverConnections", "onQuickReview",
            "onQuietRecall", "onScopeRecap", "onClearScopeRecapCache",
        ]) {
            expect(callbacks).not.toHaveProperty(retired);
        }
        expect(runDeepDiscover).toHaveBeenCalledTimes(1);
        for (const [request] of runDeepDiscover.mock.calls) {
            expect(request).toEqual({
                path: "notes/current.md",
                triggerReason: "explicit",
                force: true,
                onDelivery: expect.any(Function),
            });
        }
        expect(Notice).toHaveBeenCalledTimes(1);
        expect(Notice).toHaveBeenCalledWith("No findings in this analysis.", 5000);
    });

    it("uses the exact leave, changed-open, and edited paths for automatic triggers", async () => {
        jest.useFakeTimers();
        try {
            const runDeepDiscover = jest.fn<NonNullable<PageletHost["runDeepDiscover"]>>(async () => ({
                status: "quiet",
                reason: "no-insight",
            } as const));
            const host = makeHost({ runDeepDiscover });
            host.settings.pagelet.petVisible = false;
            const orchestrator = new PageletOrchestrator(host);
            const internals = orchestrator as unknown as {
                handleLeafChange(leaf: unknown): void;
                handleNoteActivity(path: string): void;
            };
            const leaf = (path: string) => ({
                view: {
                    getViewType: () => "markdown",
                    file: makeTFile(path),
                    contentEl: {} as HTMLElement,
                },
            });

            internals.handleLeafChange(leaf("notes/a.md"));
            internals.handleLeafChange(leaf("notes/b.md"));
            internals.handleNoteActivity("notes/edited.md");
            internals.handleNoteActivity("notes/another-edited.md");
            jest.advanceTimersByTime(5_000);
            await flushAsyncWork();

            expect(runDeepDiscover.mock.calls.map(([request]) => request)).toEqual([
                {
                    path: "notes/a.md",
                    triggerReason: "open-changed-note",
                    onDelivery: expect.any(Function),
                },
                {
                    path: "notes/a.md",
                    triggerReason: "leave-note",
                    onDelivery: expect.any(Function),
                },
                {
                    path: "notes/b.md",
                    triggerReason: "open-changed-note",
                    onDelivery: expect.any(Function),
                },
                {
                    path: "notes/edited.md",
                    triggerReason: "edit-idle",
                    onDelivery: expect.any(Function),
                },
                {
                    path: "notes/another-edited.md",
                    triggerReason: "edit-idle",
                    onDelivery: expect.any(Function),
                },
            ]);
        } finally {
            jest.useRealTimers();
        }
    });

    it("keeps the selected Detail reading stale when an uncited input changes and leaves its sibling usable", async () => {
        let changed = false;
        const host = makeHost({ validateDeepDiscoverInsight: async identity => !changed || identity.insightId === "independent-sibling" });
        const orchestrator = new PageletOrchestrator(host);
        const internals = orchestrator as unknown as {
            acceptDeepDiscoverResult(
                result: PageletDeepDiscoverControllerResult,
                options: { path: string; proactive: boolean },
            ): PageletAgentDeliveryCandidate | null;
            invalidateAgentInsightForPaths(paths: readonly string[]): void;
        };
        const result = makeVerifiedDeepDiscoverResult();
        const hidden = { ...result.insight.anchor, path: "notes/uncited.md" };
        result.insight = {
            ...result.insight,
            inputEvidence: {
                lineage: { schemaVersion: 1, completeness: "complete", dependencies: [
                    { kind: "vault", via: "pagelet", path: result.insight.anchor.path },
                    { kind: "vault", via: "note", path: hidden.path },
                ] },
                sourceRecords: [], sourceSnapshots: [result.insight.anchor, hidden], vaultObservations: [],
            },
        };
        const sibling = { ...makeVerifiedDeepDiscoverResult().insight, insightId: "independent-sibling", body: "An independent result." };
        result.insights = [result.insight, sibling];
        result.collection.insights = result.insights;
        const candidate = internals.acceptDeepDiscoverResult(
            result,
            { path: "notes/current.md", proactive: false },
        );
        expect(candidate).not.toBeNull();
        await orchestrator.getCommandCallbacks().onOpenDetail();
        const reading = latestDetailReading(host.openPageletDetailView);
        const staleCandidate = reading.candidates.find(item => item.id === result.insight.insightId);
        const siblingCandidate = reading.candidates.find(item => item.id === sibling.insightId);
        if (!staleCandidate || !siblingCandidate) throw new Error("expected Detail reading candidates");

        changed = true;
        internals.invalidateAgentInsightForPaths([hidden.path]);
        await flushAsyncWork();
        expect(staleCandidate.body).toBe(result.insight.body);
        expect(staleCandidate.staleStatus).toBe("stale");
        expect(reading.candidates).toHaveLength(2);
        const signal = new AbortController().signal;
        expect(await reading.validate(staleCandidate, signal)).toBe(false);
        expect(await reading.validate(siblingCandidate, signal)).toBe(true);
    });

    it("displays a cache-hit without revalidating every candidate", async () => {
        const cached = makeVerifiedDeepDiscoverResult();
        const validateDeepDiscoverInsight = jest.fn<NonNullable<PageletHost["validateDeepDiscoverInsight"]>>()
            .mockResolvedValue(false);
        const host = makeHost({
            readDeepDiscover: async () => ({ ...cached, status: "cache-hit" }),
            validateDeepDiscoverInsight,
        });
        const orchestrator = new PageletOrchestrator(host);
        await orchestrator.getCommandCallbacks().onOpenDetail();
        expect(validateDeepDiscoverInsight).not.toHaveBeenCalled();
        expect(latestDetailReading(host.openPageletDetailView).candidates[0]?.body).toBe(cached.insight.body);
    });

    it("invalidates a candidate and its live Detail session only when the data boundary changes", async () => {
        let boundary = "boundary:v1";
        let policyIdentity = "policy:v1";
        const host = makeHost({
            getDeepDiscoverReadingBoundary: () => boundary,
            getDeepDiscoverPolicyIdentity: () => policyIdentity,
        });
        const orchestrator = new PageletOrchestrator(host);
        const internals = orchestrator as unknown as {
            acceptDeepDiscoverResult(
                result: PageletDeepDiscoverControllerResult,
                options: { path: string; proactive: boolean },
            ): PageletAgentDeliveryCandidate | null;
            availableAgentInsights: Map<string, PageletAgentDeliveryCandidate[]>;
            recentReadings: Map<string, unknown>;
        };
        const candidate = internals.acceptDeepDiscoverResult(
            makeVerifiedDeepDiscoverResult(),
            { path: "notes/current.md", proactive: false },
        );
        await orchestrator.getCommandCallbacks().onOpenDetail();
        expect(candidate).not.toBeNull();
        const openCount = jest.mocked(host.openPageletDetailView).mock.calls.length;

        policyIdentity = "policy:v2";
        orchestrator.syncSettings();
        expect(internals.availableAgentInsights.size).toBe(1);
        expect(internals.recentReadings.size).toBe(1);
        expect(jest.mocked(host.openPageletDetailView)).toHaveBeenCalledTimes(openCount);

        boundary = "boundary:v2";
        orchestrator.syncSettings();
        expect(internals.availableAgentInsights.size).toBe(0);
        expect(internals.recentReadings.size).toBe(0);
        expect(jest.mocked(host.openPageletDetailView)).toHaveBeenCalledTimes(openCount);
    });

    it.each([
        ["verified", { evidenceEpoch: "evidence-2" }],
        ["cache-hit", { controllerEpoch: 2 }],
        ["verified", { policyIdentityKey: "policy:v2" }],
    ] as const)(
        "rejects a %s result whose commit seal is no longer current",
        (status, staleSeal) => {
            const discardDeepDiscoverResult = jest.fn<NonNullable<
                PageletHost["discardDeepDiscoverResult"]
            >>();
            const host = makeHost({ discardDeepDiscoverResult });
            host.settings.pagelet.proactiveHints = true;
            const orchestrator = new PageletOrchestrator(host);
            const internals = orchestrator as unknown as {
                acceptDeepDiscoverResult(
                    result: PageletDeepDiscoverControllerResult,
                    options: { path: string; proactive: boolean },
                ): PageletAgentDeliveryCandidate | null;
                unreadCandidateIds(path: string): string[];
                currentMarkdownAnchorPath: string | null;
            };
            internals.currentMarkdownAnchorPath = "notes/current.md";
            const current = makeVerifiedDeepDiscoverResult("edit-idle");
            const admitted = internals.acceptDeepDiscoverResult(current, {
                path: "notes/current.md",
                proactive: true,
            });
            expect(admitted).not.toBeNull();
            const staleBase = makeVerifiedDeepDiscoverResult("edit-idle");
            if (staleBase.status !== "verified") throw new Error("expected verified fixture");
            staleBase.insight.insightId = "deep-stale-result";
            staleBase.insights = [staleBase.insight];
            staleBase.collection.insights = staleBase.insights;
            const stale = {
                ...staleBase,
                status,
                commitSeal: { ...staleBase.commitSeal, ...staleSeal },
            } as PageletDeepDiscoverControllerResult;

            expect(internals.acceptDeepDiscoverResult(stale, {
                path: "notes/current.md",
                proactive: true,
            })).toBeNull();
            expect(internals.unreadCandidateIds("notes/current.md")).toEqual([admitted?.id]);
            expect(discardDeepDiscoverResult).toHaveBeenCalledTimes(1);
            expect(discardDeepDiscoverResult).toHaveBeenCalledWith(stale);
        },
    );

    it("discards a stale sealed foreground result without acknowledging smoke evidence", async () => {
        const result = makeVerifiedDeepDiscoverResult();
        const acknowledgeDeepDiscoverResult = jest.fn<NonNullable<
            PageletHost["acknowledgeDeepDiscoverResult"]
        >>();
        const discardDeepDiscoverResult = jest.fn<NonNullable<
            PageletHost["discardDeepDiscoverResult"]
        >>();
        const host = makeHost({
            runDeepDiscover: async () => result,
            isDeepDiscoverCommitSealCurrent: () => false,
            acknowledgeDeepDiscoverResult,
            discardDeepDiscoverResult,
        });
        const orchestrator = new PageletOrchestrator(host);
        const internals = orchestrator as unknown as {
            runExplicitDeepDiscover(): Promise<void>;
        };

        await internals.runExplicitDeepDiscover();

        expect(discardDeepDiscoverResult).toHaveBeenCalledTimes(1);
        expect(discardDeepDiscoverResult).toHaveBeenCalledWith(result);
        expect(acknowledgeDeepDiscoverResult).not.toHaveBeenCalled();
    });

    it("makes a verified automatic insight available as unread on its own note", async () => {
        const runDeepDiscover = jest.fn<NonNullable<PageletHost["runDeepDiscover"]>>(async () => (
            makeVerifiedDeepDiscoverResult("edit-idle")
        ));
        const acknowledgeDeepDiscoverResult = jest.fn<NonNullable<
            PageletHost["acknowledgeDeepDiscoverResult"]
        >>();
        const discardDeepDiscoverResult = jest.fn<NonNullable<
            PageletHost["discardDeepDiscoverResult"]
        >>();
        const host = makeHost({
            runDeepDiscover,
            acknowledgeDeepDiscoverResult,
            discardDeepDiscoverResult,
        });
        host.settings.pagelet.proactiveHints = true;
        const orchestrator = new PageletOrchestrator(host);
        const internals = orchestrator as unknown as {
            runAutomaticDeepDiscover(path: string, reason: "edit-idle"): Promise<void>;
            availableAgentInsights: Map<string, PageletAgentDeliveryCandidate[]>;
            unreadCandidateIds(path: string): string[];
            currentMarkdownAnchorPath: string | null;
        };
        internals.currentMarkdownAnchorPath = "notes/current.md";

        await internals.runAutomaticDeepDiscover("notes/current.md", "edit-idle");

        expect(internals.availableAgentInsights.get("notes/current.md")?.[0]).toEqual(expect.objectContaining({
            kind: "review",
            sourceRefs: [
                expect.objectContaining({ path: "notes/current.md" }),
                expect.objectContaining({ path: "notes/related.md" }),
            ],
        }));
        expect(internals.unreadCandidateIds("notes/current.md")).toEqual(["deep-notes/current.md"]);
        expect(acknowledgeDeepDiscoverResult).not.toHaveBeenCalled();
        expect(discardDeepDiscoverResult).not.toHaveBeenCalled();
        expect(Notice).not.toHaveBeenCalled();
    });

    it("keeps manual discovery available while automatic discovery is paused", async () => {
        const runDeepDiscover = jest.fn<NonNullable<PageletHost["runDeepDiscover"]>>(async () => ({
            status: "quiet",
            reason: "no-insight",
        }));
        const cancelDeepDiscover = jest.fn();
        const host = makeHost({ runDeepDiscover, cancelDeepDiscover });
        const orchestrator = new PageletOrchestrator(host);
        const internals = orchestrator as unknown as {
            runAutomaticDeepDiscover(path: string, reason: "edit-idle"): Promise<void>;
            runExplicitDeepDiscover(): Promise<void>;
        };
        host.settings.pagelet.backgroundDiscoveryEnabled = false;
        orchestrator.syncSettings();
        await internals.runAutomaticDeepDiscover("notes/current.md", "edit-idle");
        await internals.runExplicitDeepDiscover();
        expect(cancelDeepDiscover).not.toHaveBeenCalled();
        expect(runDeepDiscover).toHaveBeenCalledTimes(1);
        expect(runDeepDiscover).toHaveBeenCalledWith({
            path: "notes/current.md",
            triggerReason: "explicit",
            force: true,
            onDelivery: expect.any(Function),
        });
        expect(Notice).toHaveBeenCalledWith("No findings in this analysis.", 5000);
    });

    it("keeps local Maintenance and Graph available beyond old foreground caps while mutually exclusive", async () => {
        const runMaintenanceReview = jest.fn<NonNullable<PageletHost["runMaintenanceReview"]>>(
            () => new Promise((resolve) => {
                finishMaintenance = resolve;
            }),
        );
        const runGraphDiscovery = jest.fn<NonNullable<PageletHost["runGraphDiscovery"]>>(
            async () => ({
                generatedAt: "2026-06-29T12:00:00.000Z",
                totalCount: 0,
                items: [],
                skippedSourceCount: 0,
            }),
        );
        let finishMaintenance!: (value: Awaited<ReturnType<NonNullable<PageletHost["runMaintenanceReview"]>>>) => void;
        const host = makeHost({ runMaintenanceReview, runGraphDiscovery });
        host.settings.pagelet.foregroundPerHourCap = 0;
        host.settings.pagelet.foregroundPerDayCap = 0;
        const orchestrator = new PageletOrchestrator(host);

        const maintenance = orchestrator.runMaintenanceReview();
        await Promise.resolve();
        await orchestrator.runGraphDiscovery();

        expect(runMaintenanceReview).toHaveBeenCalledTimes(1);
        expect(runGraphDiscovery).not.toHaveBeenCalled();
        expect(Notice).toHaveBeenCalledWith("Pagelet is already discovering. Please wait for it to finish.", 4000);
        expect(Notice).not.toHaveBeenCalledWith("Foreground review limit reached. Try again later.", 5000);

        finishMaintenance({
            generatedAt: "2026-06-28T12:00:00.000Z",
            previewOnly: true,
            weeklyScanEnabled: false,
            totalCount: 0,
            categories: [],
            proposals: [],
        });
        await maintenance;
        await orchestrator.runGraphDiscovery();
        expect(runGraphDiscovery).toHaveBeenCalledTimes(1);
    });

    it.each([false, true])("discards a late automatic result after pause, resumed=%s", async (resume) => {
        const result = makeVerifiedDeepDiscoverResult("edit-idle");
        let finish: ((value: PageletDeepDiscoverControllerResult) => void) | undefined;
        const discardDeepDiscoverResult = jest.fn();
        const host = makeHost({
            runDeepDiscover: () => new Promise((resolve) => { finish = resolve; }),
            discardDeepDiscoverResult,
        });
        const orchestrator = new PageletOrchestrator(host);
        const internals = orchestrator as unknown as {
            runAutomaticDeepDiscover(path: string, reason: "edit-idle"): Promise<void>;
            availableAgentInsights: Map<string, PageletAgentDeliveryCandidate[]>;
        };
        const pending = internals.runAutomaticDeepDiscover("notes/current.md", "edit-idle");
        host.settings.pagelet.backgroundDiscoveryEnabled = false;
        orchestrator.syncSettings();
        if (resume) {
            host.settings.pagelet.backgroundDiscoveryEnabled = true;
            orchestrator.syncSettings();
        }
        finish?.(result);
        await pending;
        expect(discardDeepDiscoverResult).toHaveBeenCalledWith(result);
        expect(internals.availableAgentInsights.size).toBe(0);
    });

    it("keeps two collection insights on independent candidate and seen state", async () => {
        const host = makeHost();
        host.settings.pagelet.proactiveHints = true;
        const orchestrator = new PageletOrchestrator(host);
        const result = makeVerifiedDeepDiscoverResult("edit-idle");
        if (result.status !== "verified") throw new Error("expected verified fixture");
        const collectionId = "collection-two-independent";
        result.insight.collectionId = collectionId;
        const second = {
            ...result.insight,
            insightId: "deep-notes/current.md-second",
            collectionId,
            body: "## Rollback gap\n`notes/current.md` and `notes/related.md` reveal a distinct rollback risk.",
            normalizedBody: "rollback gap distinct rollback risk",
            normalizedClaim: "rollback gap distinct rollback risk",
            bodyHash: "second-body",
            claimHash: "second-claim",
        };
        result.insights = [result.insight, second];
        result.collection = {
            collectionId,
            anchor: result.insight.anchor,
            insights: result.insights,
            preparedAt: result.insight.preparedAt,
        };
        const internals = orchestrator as unknown as {
            acceptDeepDiscoverResult(
                result: PageletDeepDiscoverControllerResult,
                options: { path: string; proactive: boolean },
            ): PageletAgentDeliveryCandidate | null;
            unreadCandidateIds(path: string): string[];
            currentMarkdownAnchorPath: string | null;
        };
        internals.currentMarkdownAnchorPath = "notes/current.md";

        const first = internals.acceptDeepDiscoverResult(result, {
            path: "notes/current.md",
            proactive: true,
        });
        expect(first?.id).toBe(result.insight.insightId);
        expect(internals.unreadCandidateIds("notes/current.md")).toEqual([first?.id, second.insightId]);
        await orchestrator.getCommandCallbacks().onOpenDetail();
        const reading = latestDetailReading(host.openPageletDetailView);
        expect(reading.candidates[0].deliveryReceipt).not.toEqual(reading.candidates[1].deliveryReceipt);
        reading.onSelect(reading.candidates[0]);
        expect(internals.unreadCandidateIds("notes/current.md")).toEqual([second.insightId]);
        reading.onSelect(reading.candidates[1]);
        expect(internals.unreadCandidateIds("notes/current.md")).toEqual([]);
    });

    it("keeps the first admitted insight when only the second delivery becomes stale", () => {
        const host = makeHost();
        const orchestrator = new PageletOrchestrator(host);
        const result = makeVerifiedDeepDiscoverResult("edit-idle");
        if (result.status !== "verified") throw new Error("expected verified fixture");
        const collectionId = "collection-independent-stale-second";
        result.insight.collectionId = collectionId;
        const third = {
            path: "notes/third.md",
            mtime: 102,
            size: 130,
            contentHash: "c".repeat(64),
        };
        const second = {
            ...result.insight,
            insightId: "deep-notes/current.md-second-stale",
            collectionId,
            body: "## Rollback gap\n`notes/current.md` and `notes/third.md` reveal a distinct rollback risk.",
            normalizedBody: "rollback gap distinct rollback risk",
            normalizedClaim: "rollback gap distinct rollback risk",
            bodyHash: "second-stale-body",
            claimHash: "second-stale-claim",
            sources: [result.insight.anchor, third],
            sourceRefs: [{ path: result.insight.anchor.path }, { path: third.path }],
            cacheIdentity: {
                ...result.insight.cacheIdentity,
                sources: [result.insight.anchor, third],
            },
        };
        result.insights = [result.insight, second];
        result.collection = {
            collectionId,
            anchor: result.insight.anchor,
            insights: result.insights,
            preparedAt: result.insight.preparedAt,
        };
        const internals = orchestrator as unknown as {
            acceptDeepDiscoverResult(
                result: PageletDeepDiscoverControllerResult,
                options: { path: string; proactive: boolean },
            ): PageletAgentDeliveryCandidate | null;
            invalidateAgentInsightForPaths(paths: readonly string[]): void;
            availableAgentInsights: Map<string, PageletAgentDeliveryCandidate[]>;
        };

        const first = internals.acceptDeepDiscoverResult(result, {
            path: "notes/current.md",
            proactive: true,
        });
        internals.invalidateAgentInsightForPaths([third.path]);

        expect(internals.availableAgentInsights.get("notes/current.md")).toEqual([first]);
    });

    it("opens verified explicit free-form output in a read-only Detail with every source", async () => {
        const runDeepDiscover = jest.fn<NonNullable<PageletHost["runDeepDiscover"]>>(
            async () => makeVerifiedDeepDiscoverResult(),
        );
        const host = makeHost({ runDeepDiscover });
        const orchestrator = new PageletOrchestrator(host);

        await Promise.resolve(orchestrator.getCommandCallbacks().onDiscover());
        await orchestrator.getCommandCallbacks().onOpenDetail();

        const payload = latestDetailPayload(host.openPageletDetailView);
        expect(payload.sourcePath).toBe("notes/current.md");
        expect(selectedReadingCandidate(host.openPageletDetailView)?.sourceRefs).toEqual(expect.arrayContaining([
            expect.objectContaining({ path: "notes/current.md" }),
            expect.objectContaining({ path: "notes/related.md" }),
        ]));
    });

    it("opens a validated full Pagelet handoff without sending from the Detail", async () => {
        const openPageletChatHandoff = jest.fn<NonNullable<PageletHost["openPageletChatHandoff"]>>(
            async () => ({ status: "prepared" as const }),
        );
        const validateDeepDiscoverInsight = jest.fn<NonNullable<PageletHost["validateDeepDiscoverInsight"]>>(
            async () => true,
        );
        const host = makeHost({
            validateDeepDiscoverInsight,
            openPageletChatHandoff,
        });
        const orchestrator = new PageletOrchestrator(host);
        const internals = orchestrator as unknown as {
            acceptDeepDiscoverResult(
                result: PageletDeepDiscoverControllerResult,
                options: { path: string; proactive: boolean },
            ): PageletAgentDeliveryCandidate;
        };
        const candidate = internals.acceptDeepDiscoverResult(
            makeVerifiedDeepDiscoverResult(),
            { path: "notes/current.md", proactive: false },
        );
        await orchestrator.getCommandCallbacks().onOpenDetail();
        const reading = latestDetailReading(host.openPageletDetailView);
        const openCount = jest.mocked(host.openPageletDetailView).mock.calls.length;

        const result = await reading.discuss(candidate, new AbortController().signal);
        await flushAsyncWork();

        expect(result.status).toBe("prepared");
        expect(validateDeepDiscoverInsight).toHaveBeenCalledTimes(2);
        expect(openPageletChatHandoff).toHaveBeenCalledTimes(1);
        const [handoff, signal] = openPageletChatHandoff.mock.calls[0];
        expect(handoff).toEqual(expect.objectContaining({
            version: 1,
            id: "deep-notes/current.md",
            body: expect.stringContaining("Release assumptions conflict"),
            anchor: expect.objectContaining({ path: "notes/current.md" }),
            sources: expect.arrayContaining([
                expect.objectContaining({ path: "notes/current.md" }),
                expect.objectContaining({ path: "notes/related.md" }),
            ]),
        }));
        expect(signal?.aborted).toBe(false);
        expect(jest.mocked(host.openPageletDetailView)).toHaveBeenCalledTimes(openCount);
    });

    it.each([
        ["busy", "Chat is busy. Finish the current response, then try again."],
        ["draft-conflict", "Chat already has a draft. Send or clear it before opening this insight."],
    ] as const)("keeps the Detail reading and permits retry after a %s Chat handoff", async (status, message) => {
        const openPageletChatHandoff = jest.fn<NonNullable<PageletHost["openPageletChatHandoff"]>>()
            .mockResolvedValueOnce({ status })
            .mockResolvedValue({ status: "prepared" });
        const host = makeHost({
            validateDeepDiscoverInsight: async () => true,
            openPageletChatHandoff,
        });
        const orchestrator = new PageletOrchestrator(host);
        const internals = orchestrator as unknown as {
            acceptDeepDiscoverResult(
                result: PageletDeepDiscoverControllerResult,
                options: { path: string; proactive: boolean },
            ): PageletAgentDeliveryCandidate;
        };
        const candidate = internals.acceptDeepDiscoverResult(
            makeVerifiedDeepDiscoverResult(),
            { path: "notes/current.md", proactive: false },
        );
        await orchestrator.getCommandCallbacks().onOpenDetail();
        const reading = latestDetailReading(host.openPageletDetailView);
        const openCount = jest.mocked(host.openPageletDetailView).mock.calls.length;

        const firstResult = await reading.discuss(candidate, new AbortController().signal);
        await flushAsyncWork();

        expect(firstResult.status).toBe(status);
        expect(message.length).toBeGreaterThan(0);
        expect(jest.mocked(host.openPageletDetailView)).toHaveBeenCalledTimes(openCount);
        const retryResult = await reading.discuss(candidate, new AbortController().signal);
        await flushAsyncWork();

        expect(retryResult.status).toBe("prepared");
        expect(openPageletChatHandoff).toHaveBeenCalledTimes(2);
        expect(jest.mocked(host.openPageletDetailView)).toHaveBeenCalledTimes(openCount);
    });

    it("aborts a late Pagelet Chat handoff when its Detail closes", async () => {
        let releaseHandoff: ((result: PageletChatHandoffPreparationResult) => void) | undefined;
        let observedSignal: AbortSignal | undefined;
        const handoffGate = new Promise<PageletChatHandoffPreparationResult>((resolve) => {
            releaseHandoff = resolve;
        });
        const openPageletChatHandoff = jest.fn<NonNullable<PageletHost["openPageletChatHandoff"]>>(
            async (_context, signal) => {
                observedSignal = signal;
                return await handoffGate;
            },
        );
        const validateDeepDiscoverInsight = jest.fn(async () => true);
        const host = makeHost({
            validateDeepDiscoverInsight,
            openPageletChatHandoff,
        });
        const orchestrator = new PageletOrchestrator(host);
        const internals = orchestrator as unknown as {
            acceptDeepDiscoverResult(
                result: PageletDeepDiscoverControllerResult,
                options: { path: string; proactive: boolean },
            ): PageletAgentDeliveryCandidate;
        };
        try {
            const candidate = internals.acceptDeepDiscoverResult(
                makeVerifiedDeepDiscoverResult(),
                { path: "notes/current.md", proactive: false },
            );
            await orchestrator.getCommandCallbacks().onOpenDetail();
            const reading = latestDetailReading(host.openPageletDetailView);
            const controller = new AbortController();
            const openCount = jest.mocked(host.openPageletDetailView).mock.calls.length;

            const pendingDiscuss = reading.discuss(candidate, controller.signal);
            await flushAsyncWork();
            expect(validateDeepDiscoverInsight).toHaveBeenCalledTimes(2);
            expect(openPageletChatHandoff).toHaveBeenCalledTimes(1);
            expect(observedSignal?.aborted).toBe(false);

            controller.abort();
            expect(observedSignal?.aborted).toBe(true);
            releaseHandoff?.({ status: "prepared" });
            await pendingDiscuss;
            await flushAsyncWork();

            expect(jest.mocked(host.openPageletDetailView)).toHaveBeenCalledTimes(openCount);
        } finally {
            orchestrator.destroy();
        }
    });

    it.each([
        ["unavailable", "Deep Discover is unavailable. Check the Chat provider and model in Settings."],
        ["limit", "Automatic background discovery has reached its usage limit. You can still start discovery manually."],
    ] as const)("distinguishes service availability from the automatic limit on the public command: %s", async (reason, message) => {
        jest.mocked(Notice).mockClear();
        const host = makeHost({
            runDeepDiscover: async () => ({ status: "limit", reason }),
        });
        const orchestrator = new PageletOrchestrator(host);

        await Promise.resolve(orchestrator.getCommandCallbacks().onDiscover());

        expect(Notice).toHaveBeenCalledWith(message, 5000);
    });

    it.each([
        [{ phase: "queued", requestId: "request-queued" }, "Discovery is queued."],
        [{ phase: "preparing", requestId: "request-preparing" }, "Preparing discovery…"],
        [{ phase: "running", requestId: "request-running" }, "Analyzing this note…"],
        [{ phase: "idle", requestId: "request-unavailable", terminal: { status: "limit", reason: "unavailable" } }, "Deep Discover is unavailable. Check the Chat provider and model in Settings."],
        [{ phase: "idle", requestId: "request-limit", terminal: { status: "limit", reason: "limit" } }, "Automatic background discovery has reached its usage limit. You can still start discovery manually."],
        [{ phase: "idle", requestId: "request-error", terminal: { status: "error", reason: "provider" } }, "Discovery failed. Please try again."],
    ] as const)("renders Detail reading state distinctly for %s", async (activity, expectedLabel) => {
        const runDeepDiscover = jest.fn<NonNullable<PageletHost["runDeepDiscover"]>>();
        const host = makeHost({
            readDeepDiscover: async () => ({ status: "empty" }),
            getDeepDiscoverActivity: () => activity,
            runDeepDiscover,
        });
        const orchestrator = new PageletOrchestrator(host);

        await orchestrator.getCommandCallbacks().onOpenDetail();

        const controls = latestDetailReading(host.openPageletDetailView).getReadingControls();
        expect(controls.label).toBe(expectedLabel);
        expect(controls.label).not.toContain("36-run");
        expect(controls.actions?.map(action => action.label)).toEqual(["Start discovery", "Overview"]);
        expect(runDeepDiscover).not.toHaveBeenCalled();
    });

    it("disables Start discovery only for the current note while its own request is active and re-enables it after a terminal state", async () => {
        const runDeepDiscover = jest.fn<NonNullable<PageletHost["runDeepDiscover"]>>()
            .mockResolvedValue({ status: "quiet", reason: "no-insight" });
        const activities = new Map<string, PageletDeepDiscoverActivity>([
            ["notes/current.md", { phase: "running", requestId: "request-current" }],
            ["notes/other.md", { phase: "idle", requestId: null }],
        ]);
        let activityListener: ((path: string) => void) | undefined;
        const host = makeHost({
            runDeepDiscover,
            readDeepDiscover: async () => ({ status: "empty" }),
            getDeepDiscoverActivity: path => activities.get(path) ?? { phase: "idle", requestId: null },
            subscribeDeepDiscoverActivity: listener => {
                activityListener = listener;
                return () => undefined;
            },
        });
        const orchestrator = new PageletOrchestrator(host);

        await orchestrator.getCommandCallbacks().onOpenDetail();
        const currentReading = latestDetailReading(host.openPageletDetailView);
        const activityUpdates: Array<"progress" | "controls" | undefined> = [];
        currentReading.subscribe(event => activityUpdates.push(event));
        const controls = currentReading.getReadingControls();
        const discover = controls.actions?.find(action => action.label === "Start discovery");
        const overview = controls.actions?.find(action => action.label === "Overview");
        expect(overview).toBeDefined();
        expect(overview?.disabled).not.toBe(true);
        expect(discover === undefined || discover.disabled === true).toBe(true);

        activities.set("notes/current.md", {
            phase: "running",
            requestId: "request-current",
            progress: { stage: "reading-notes", completedSteps: 1 },
        });
        activityListener?.("notes/current.md");
        expect(activityUpdates).toEqual(["progress"]);
        activityListener?.("notes/other.md");
        expect(activityUpdates).toEqual(["progress"]);

        // The more-menu callback path must not start a second run for the same active note.
        discover?.callback();
        discover?.callback();
        await flushAsyncWork();
        expect(runDeepDiscover).not.toHaveBeenCalled();

        overview?.callback();
        await flushAsyncWork();
        expect(latestDetailPayload(host.openPageletDetailView).layoutType).toBe("review");

        jest.mocked(host.app.workspace.getActiveFile).mockReturnValue(makeTFile("notes/other.md"));
        await orchestrator.getCommandCallbacks().onOpenDetail();
        const otherDiscover = latestDetailReading(host.openPageletDetailView)
            .getReadingControls().actions?.find(action => action.label === "Start discovery");
        expect(otherDiscover).toBeDefined();
        expect(otherDiscover?.disabled).not.toBe(true);
        otherDiscover?.callback();
        await flushAsyncWork();
        expect(runDeepDiscover).toHaveBeenCalledTimes(1);
        expect(runDeepDiscover.mock.calls[0][0]).toMatchObject({ path: "notes/other.md" });

        activities.set("notes/current.md", {
            phase: "idle",
            requestId: "request-current",
            terminal: { status: "quiet", reason: "no-insight" },
        });
        activityUpdates.length = 0;
        activityListener?.("notes/current.md");
        expect(activityUpdates).toEqual(["controls"]);
        const retry = currentReading.getReadingControls().actions?.find(action => action.label === "Start discovery");
        expect(retry).toBeDefined();
        expect(retry?.disabled).not.toBe(true);
        retry?.callback();
        await flushAsyncWork();
        expect(runDeepDiscover).toHaveBeenCalledTimes(2);
        expect(runDeepDiscover.mock.calls[1][0]).toMatchObject({ path: "notes/current.md" });
        await orchestrator.destroy();
    });

    it("shows real runtime progress stages and completed steps in the reading label", async () => {
        let progress: PageletAgentRunProgress = { stage: "reading-notes", completedSteps: 0 };
        const host = makeHost({
            readDeepDiscover: async () => ({ status: "empty" }),
            getDeepDiscoverActivity: () => ({
                phase: "running", requestId: "request-progress", kind: "explicit", progress,
            }),
        });
        const orchestrator = new PageletOrchestrator(host);
        await orchestrator.getCommandCallbacks().onOpenDetail();
        const reading = latestDetailReading(host.openPageletDetailView);

        expect(reading.getReadingControls().label).toBe("Looking through notes…");
        expect(reading.getReadingControls().busy).toBe(true);
        progress = { stage: "organizing", completedSteps: 3 };
        expect(reading.getReadingControls().label).toBe("Organizing findings… Step 3 complete");
        progress = { stage: "verifying-sources", completedSteps: 3 };
        expect(reading.getReadingControls().label).toBe("Checking sources… Step 3 complete");

        const discover = reading.getReadingControls().actions
            ?.find(action => action.label === "Start discovery");
        expect(discover?.busy).toBe(true);
        expect(discover?.disabled).toBe(true);
        await orchestrator.destroy();
    });

    it("keeps explicit discovery available over automatic work for the same note", async () => {
        const runDeepDiscover = jest.fn<NonNullable<PageletHost["runDeepDiscover"]>>()
            .mockResolvedValue({ status: "quiet", reason: "no-insight" });
        const host = makeHost({
            runDeepDiscover,
            readDeepDiscover: async () => ({ status: "empty" }),
            getDeepDiscoverActivity: () => ({
                phase: "running", requestId: "request-automatic", kind: "automatic",
            }),
        });
        const orchestrator = new PageletOrchestrator(host);
        await orchestrator.getCommandCallbacks().onOpenDetail();
        const controls = latestDetailReading(host.openPageletDetailView).getReadingControls();
        expect(controls.busy).toBe(true);
        const discover = controls.actions?.find(action => action.label === "Start discovery");
        expect(discover?.disabled).not.toBe(true);

        discover?.callback();
        await flushAsyncWork();
        expect(runDeepDiscover).toHaveBeenCalledTimes(1);
        await orchestrator.destroy();
    });

    it("explains a provider-confirmed Function Calling rejection on explicit Review", async () => {
        jest.mocked(Notice).mockClear();
        const orchestrator = new PageletOrchestrator(makeHost({
            runDeepDiscover: async () => ({ status: "error", reason: "function-calling-unsupported" }),
        }));

        await Promise.resolve(orchestrator.getCommandCallbacks().onDiscover());

        expect(Notice).toHaveBeenCalledWith(
            "The current model does not support Function Calling, so Deep Discover could not finish. Choose a model that supports it.",
            5000,
        );
    });

    it("warns about missing tool use only after an incomplete explicit run", async () => {
        jest.mocked(Notice).mockClear();
        const orchestrator = new PageletOrchestrator(makeHost({
            runDeepDiscover: async () => ({
                status: "quiet", reason: "runtime-incomplete",
                metrics: { modelTurns: 2, toolCalls: 0, wallTimeMs: 100 },
            }),
        }));

        await Promise.resolve(orchestrator.getCommandCallbacks().onDiscover());

        expect(Notice).toHaveBeenCalledWith(
            "The model did not use any tools in this attempt, so Deep Discover could not finish. A model that follows tool calls may work better.",
            5000,
        );
    });

    it("uses catalog evidence only after an incomplete run with no tool calls", async () => {
        jest.mocked(Notice).mockClear();
        const getDeepDiscoverFunctionCallingCapability = jest.fn(async () => "unsupported" as const);
        const orchestrator = new PageletOrchestrator(makeHost({
            runDeepDiscover: async () => ({
                status: "quiet", reason: "runtime-incomplete",
                metrics: { modelTurns: 2, toolCalls: 0, wallTimeMs: 100 },
            }),
            getDeepDiscoverFunctionCallingCapability,
        }));

        await Promise.resolve(orchestrator.getCommandCallbacks().onDiscover());

        expect(getDeepDiscoverFunctionCallingCapability).toHaveBeenCalledTimes(1);
        expect(Notice).toHaveBeenCalledWith(
            "The current model does not support Function Calling, so Deep Discover could not finish. Choose a model that supports it.",
            5000,
        );
    });
});

describe("PageletOrchestrator review save concurrency", () => {
    it("coalesces repeated save-as-review-note clicks while a write is in flight", async () => {
        let releaseFirst!: () => void;
        const firstGate = new Promise<void>((resolve) => {
            releaseFirst = resolve;
        });
        const writeReviewNote = jest.fn(async () => {
            await firstGate;
            return { success: true, filePath: ".pagelet/test.md" };
        });
        const host = makeHost({ writeReviewNote });
        const orchestrator = new PageletOrchestrator(host);
        const save = (orchestrator as unknown as {
            saveFindingsAsReviewNote(
                findings: Array<{ title: string; description: string }>,
                layout: "review",
            ): Promise<void>;
        }).saveFindingsAsReviewNote.bind(orchestrator);

        const findings = [{ title: "Review finding", description: "Use this finding to improve the note." }];
        const first = save(findings, "review");
        const second = save(findings, "review");

        await second;
        expect(writeReviewNote).toHaveBeenCalledTimes(1);

        releaseFirst();
        await first;
    });
});

describe("Pagelet Share Card action", () => {
    type ShareEditor = {
        getSelection: jest.Mock<() => string>;
        getValue: jest.Mock<() => string>;
        focus: jest.Mock<() => void>;
    };

    function makeShareView(input: {
        selection?: string;
        note?: string;
        path?: string;
    } = {}): { editor: ShareEditor; file: TFile | null } {
        return {
            editor: {
                getSelection: jest.fn(() => input.selection ?? ""),
                getValue: jest.fn(() => input.note ?? ""),
                focus: jest.fn(),
            },
            file: makeTFile(input.path ?? "notes/current.md"),
        };
    }

    function shareInternals(host: PageletHost, view: unknown) {
        const workspace = host.app.workspace as unknown as {
            getActiveViewOfType: jest.Mock<() => unknown>;
        };
        workspace.getActiveViewOfType = jest.fn(() => view);
        return new PageletOrchestrator(host) as unknown as {
            petView: { rootEl: { focus(): void } | null } | null;
            shareActiveNoteOrSelectionAsCard(): void;
        };
    }

    it("preserves a non-empty raw editor selection and hides note identity", () => {
        jest.clearAllMocks();
        const rawSelection = "\n  selected **text**  \n";
        const host = makeHost();
        const view = makeShareView({
            selection: rawSelection,
            note: "unsaved whole note",
            path: "drafts/Private title.md",
        });
        const internals = shareInternals(host, view);

        internals.shareActiveNoteOrSelectionAsCard();

        const modalCalls = (ShareCardModal as unknown as jest.Mock).mock.calls;
        expect(modalCalls).toHaveLength(1);
        expect(modalCalls[0]?.[1]).toEqual({
            content: rawSelection,
            source: "selection",
            resourceContext: { basePath: "drafts/Private title.md" },
        });
        expect(modalCalls[0]?.[1]).not.toHaveProperty("sourceLabel");
    });

    it("shares the unsaved note body after valid YAML and shows only its basename", () => {
        jest.clearAllMocks();
        const host = makeHost();
        const view = makeShareView({
            note: "---\ntags: [private]\n---\n\n# Unsaved draft\nBody\n",
            path: "drafts/Today.md",
        });
        const internals = shareInternals(host, view);

        internals.shareActiveNoteOrSelectionAsCard();

        const data = (ShareCardModal as unknown as jest.Mock).mock.calls[0]?.[1];
        expect(data).toEqual({
            content: "\n# Unsaved draft\nBody\n",
            source: "note",
            sourceLabel: "Today",
            resourceContext: { basePath: "drafts/Today.md" },
        });
    });

    it("keeps malformed frontmatter-like text because Obsidian does not recognize it as YAML", () => {
        jest.clearAllMocks();
        const host = makeHost();
        const malformed = "---\ntags: [unfinished\n# Draft\n";
        const internals = shareInternals(host, makeShareView({ note: malformed }));

        internals.shareActiveNoteOrSelectionAsCard();

        expect((ShareCardModal as unknown as jest.Mock).mock.calls[0]?.[1]).toEqual(
            expect.objectContaining({ content: malformed, source: "note" }),
        );
    });

    it("keeps a closed frontmatter block when its YAML is invalid", () => {
        jest.clearAllMocks();
        const host = makeHost();
        const malformed = "---\ntags: [unfinished\n---\n# Draft\n";
        const internals = shareInternals(host, makeShareView({ note: malformed }));

        internals.shareActiveNoteOrSelectionAsCard();

        expect((ShareCardModal as unknown as jest.Mock).mock.calls[0]?.[1]).toEqual(
            expect.objectContaining({ content: malformed, source: "note" }),
        );
    });

    it("reports an empty or YAML-only note and restores editor focus", () => {
        jest.clearAllMocks();
        const host = makeHost();
        const view = makeShareView({ note: "---\ntags: [private]\n---\n \n\t" });
        const internals = shareInternals(host, view);

        internals.shareActiveNoteOrSelectionAsCard();

        expect(ShareCardModal).not.toHaveBeenCalled();
        expect(Notice).toHaveBeenCalledWith(
            "Add note text or select text before sharing it as a card.",
            4000,
        );
        expect(view.editor.focus).toHaveBeenCalledTimes(1);
    });

    it("reports a missing Markdown view and returns focus to the Pet", () => {
        jest.clearAllMocks();
        const host = makeHost();
        const internals = shareInternals(host, null);
        const focus = jest.fn();
        internals.petView = { rootEl: { focus } };

        internals.shareActiveNoteOrSelectionAsCard();

        expect(ShareCardModal).not.toHaveBeenCalled();
        expect(Notice).toHaveBeenCalledWith(
            "Open a Markdown note before sharing it as a card.",
            4000,
        );
        expect(focus).toHaveBeenCalledTimes(1);
    });

    it("treats a Markdown view without an active file as no Markdown note", () => {
        jest.clearAllMocks();
        const host = makeHost();
        const view = makeShareView({ note: "stale editor text" });
        view.file = null;
        const internals = shareInternals(host, view);
        const focus = jest.fn();
        internals.petView = { rootEl: { focus } };

        internals.shareActiveNoteOrSelectionAsCard();

        expect(ShareCardModal).not.toHaveBeenCalled();
        expect(Notice).toHaveBeenCalledWith(
            "Open a Markdown note before sharing it as a card.",
            4000,
        );
        expect(focus).toHaveBeenCalledTimes(1);
        expect(view.editor.focus).not.toHaveBeenCalled();
    });
});

describe("PageletOrchestrator pet task visuals", () => {
    it("sets the task kind when a working transition starts", () => {
        const host = makeHost();
        const orchestrator = new PageletOrchestrator(host);
        const setTaskKind = jest.fn();
        const transition = jest.fn();
        const internals = orchestrator as unknown as {
            petView: {
                setTaskKind: typeof setTaskKind;
                stateMachine: { transition: typeof transition };
            };
            transitionPet(event: "analysis-start" | "analysis-done" | "insights-ready", taskKind?: "review" | "discovery" | "summary" | "background"): void;
        };
        internals.petView = {
            setTaskKind,
            stateMachine: { transition },
        };

        internals.transitionPet("analysis-start", "summary");

        expect(setTaskKind).toHaveBeenCalledWith("summary");
        expect(transition).toHaveBeenCalledWith("analysis-start");
    });

    it("mounts the Pet when a markdown file opens in the current leaf", () => {
        const contentEl = {} as HTMLElement;
        const leaf = {
            view: {
                getViewType: () => "markdown",
                file: makeTFile("notes/current.md"),
                contentEl,
            },
        };
        const host = makeHost();
        (host.app.workspace as unknown as { getMostRecentLeaf: jest.Mock }).getMostRecentLeaf = jest.fn(() => leaf);
        const orchestrator = new PageletOrchestrator(host);
        const petView = {
            unmount: jest.fn(),
            mount: jest.fn(),
            destroy: jest.fn(),
            stateMachine: {
                proactiveHintsEnabled: false,
                transition: jest.fn(),
            },
            setTaskKind: jest.fn(),
        };
        const internals = orchestrator as unknown as {
            petView: typeof petView;
            handleFileOpen(): void;
        };
        internals.petView = petView;

        internals.handleFileOpen();

        expect(petView.unmount).toHaveBeenCalledTimes(1);
        expect(petView.mount).toHaveBeenCalledWith(contentEl);
        orchestrator.destroy();
    });

    it("reuses the mounted Pet for settings sync only on the same connected note", () => {
        const contentEl = {} as HTMLElement;
        const leaf = (path: string) => ({
            view: {
                getViewType: () => "markdown",
                file: makeTFile(path),
                contentEl,
            },
        });
        let scopeCurrent = true;
        const host = makeHost({ isFeatureScopeCurrent: () => scopeCurrent });
        host.settings.pagelet.backgroundDiscoveryEnabled = false;
        (host.app.workspace as unknown as { getMostRecentLeaf: jest.Mock })
            .getMostRecentLeaf.mockReturnValue(leaf("notes/current.md"));
        const orchestrator = new PageletOrchestrator(host);
        const petView = {
            isMountedIn: jest.fn<(containerEl: HTMLElement) => boolean>(() => true),
            actionRingOpen: true,
            closeActionRing: jest.fn(),
            unmount: jest.fn(),
            mount: jest.fn(),
            destroy: jest.fn(),
            stateMachine: {
                proactiveHintsEnabled: false,
                transition: jest.fn(),
            },
            setTaskKind: jest.fn(),
            setCorner: jest.fn(),
        };
        const internals = orchestrator as unknown as {
            petView: typeof petView;
            currentMarkdownAnchorPath: string | null;
        };
        internals.petView = petView;
        internals.currentMarkdownAnchorPath = "notes/current.md";

        orchestrator.syncSettings();
        expect(petView.isMountedIn.mock.calls[0]?.[0] === contentEl).toBe(true);
        expect(petView.closeActionRing).toHaveBeenCalledWith(false, "passive");
        expect(petView.unmount).not.toHaveBeenCalled();
        expect(petView.mount).not.toHaveBeenCalled();

        (host.app.workspace as unknown as { getMostRecentLeaf: jest.Mock })
            .getMostRecentLeaf.mockReturnValue(leaf("notes/changed.md"));
        orchestrator.syncSettings();
        expect(petView.unmount).toHaveBeenCalledTimes(1);
        expect(petView.mount).toHaveBeenCalledTimes(1);
        expect(internals.currentMarkdownAnchorPath).toBe("notes/changed.md");

        petView.isMountedIn.mockReturnValue(false);
        orchestrator.syncSettings();
        expect(petView.unmount).toHaveBeenCalledTimes(2);
        expect(petView.mount).toHaveBeenCalledTimes(2);

        scopeCurrent = false;
        orchestrator.releasePet();
        orchestrator.syncSettings();
        expect(internals.petView).toBeNull();
        expect(petView.mount).toHaveBeenCalledTimes(2);
        orchestrator.destroy();
    });

    it("keeps a Canvas file out of automatic discovery and leaves the Pet unmounted", () => {
        const file = makeTFile("boards/ideas.canvas");
        const runDeepDiscover = jest.fn<NonNullable<PageletHost["runDeepDiscover"]>>(
            async () => ({ status: "quiet", reason: "no-insight" }),
        );
        const host = makeHost({ runDeepDiscover });
        const view = {
            getViewType: () => "canvas",
            file,
            contentEl: {},
            leaf: {} as { view: unknown },
        };
        view.leaf.view = view;
        Object.assign(host.app.workspace, {
            getActiveFile: () => file,
            getActiveViewOfType: jest.fn(() => view),
        });
        const orchestrator = new PageletOrchestrator(host);
        const pet = { mount: jest.fn(), unmount: jest.fn(), destroy: jest.fn() };
        const internals = orchestrator as unknown as {
            petView: typeof pet;
            currentMarkdownAnchorPath: string | null;
            handleFileOpen(): void;
        };
        internals.petView = pet;
        internals.handleFileOpen();

        expect(pet.unmount).toHaveBeenCalledTimes(1);
        expect(pet.mount).not.toHaveBeenCalled();
        expect(internals.currentMarkdownAnchorPath).toBeNull();
        expect(runDeepDiscover).not.toHaveBeenCalled();
        orchestrator.destroy();
    });

    it("prefers the focused markdown leaf when the most-recent leaf is stale Pagelet detail", () => {
        const contentEl = {} as HTMLElement;
        const focusedLeaf: { view: unknown } = { view: undefined };
        const focusedView = {
            getViewType: () => "markdown",
            file: makeTFile("notes/current.md"),
            contentEl,
            leaf: focusedLeaf,
        };
        focusedLeaf.view = focusedView;
        const staleDetailLeaf = {
            view: {
                getViewType: () => "pa-pagelet-detail-view",
            },
        };
        const host = makeHost();
        const workspace = host.app.workspace as unknown as {
            getActiveViewOfType: jest.Mock;
            getMostRecentLeaf: jest.Mock;
        };
        workspace.getActiveViewOfType = jest.fn(() => focusedView);
        workspace.getMostRecentLeaf = jest.fn(() => staleDetailLeaf);
        const orchestrator = new PageletOrchestrator(host);
        const petView = {
            unmount: jest.fn(),
            mount: jest.fn(),
            destroy: jest.fn(),
            stateMachine: {
                proactiveHintsEnabled: false,
                transition: jest.fn(),
            },
            setTaskKind: jest.fn(),
        };
        const internals = orchestrator as unknown as {
            petView: typeof petView;
            handleFileOpen(): void;
        };
        internals.petView = petView;

        internals.handleFileOpen();

        expect(petView.mount).toHaveBeenCalledWith(contentEl);
        expect(workspace.getMostRecentLeaf).not.toHaveBeenCalled();
        orchestrator.destroy();
    });
});

describe("PageletOrchestrator detail expansion", () => {
    it("B-177 routes Pet reading to per-note Details and only reveals an existing live note", async () => {
        let activePath = "notes/a.md";
        const detailStates = new Map<string, "live" | "restored-placeholder">();
        const openedPayloads: PageletDetailPayload[] = [];
        const revealedPaths: string[] = [];
        const readDeepDiscover = jest.fn<NonNullable<PageletHost["readDeepDiscover"]>>(async input => ({
            ...makeVerifiedDeepDiscoverResult("explicit", input.path),
            status: "cache-hit",
        }));
        const runDeepDiscover = jest.fn<NonNullable<PageletHost["runDeepDiscover"]>>();
        const host = makeHost({
            readDeepDiscover,
            runDeepDiscover,
            openPageletDetailView: payload => {
                openedPayloads.push(payload);
                const path = payload.reading?.anchorPath ?? payload.sourcePath;
                if (path) detailStates.set(path, "live");
            },
        });
        Object.assign(host, {
            getPageletDetailPathState: (path: string) => detailStates.get(path) ?? "none",
            revealPageletDetailViewForPath: async (path: string) => {
                revealedPaths.push(path);
                return detailStates.get(path) === "live";
            },
        });
        jest.mocked(host.app.workspace.getActiveFile).mockImplementation(() => makeTFile(activePath));
        const orchestrator = new PageletOrchestrator(host);
        const internals = orchestrator as unknown as { handlePetClick(): void };

        internals.handlePetClick();
        await flushAsyncWork();
        activePath = "notes/b.md";
        internals.handlePetClick();
        await flushAsyncWork();
        expect(openedPayloads.map(payload => payload.reading?.anchorPath)).toEqual(["notes/a.md", "notes/b.md"]);
        expect(runDeepDiscover).not.toHaveBeenCalled();

        activePath = "notes/a.md";
        internals.handlePetClick();
        await flushAsyncWork();
        expect(revealedPaths).toEqual(["notes/a.md"]);
        expect(openedPayloads).toHaveLength(2);
        expect(readDeepDiscover).toHaveBeenCalledTimes(2);
        orchestrator.destroy();
    });

    it("B-177 suppresses artificial discovery between a note and its own anchored Detail", () => {
        const markdownA = {
            view: {
                getViewType: () => "markdown",
                file: makeTFile("notes/a.md"),
                contentEl: {},
            },
        };
        const markdownB = {
            view: {
                getViewType: () => "markdown",
                file: makeTFile("notes/b.md"),
                contentEl: {},
            },
        };
        const detailA = { view: { getViewType: () => "pa-pagelet-detail-view" } };
        const runDeepDiscover = jest.fn<NonNullable<PageletHost["runDeepDiscover"]>>(
            async () => ({ status: "quiet", reason: "no-insight" }),
        );
        const host = makeHost({ runDeepDiscover });
        Object.assign(host, {
            getPageletDetailLeafAnchorPath: (leaf: unknown) => leaf === detailA ? "notes/a.md" : null,
        });
        host.settings.pagelet.petVisible = false;
        const orchestrator = new PageletOrchestrator(host);
        const internals = orchestrator as unknown as {
            currentMarkdownAnchorPath: string | null;
            handleLeafChange(leaf: unknown): void;
        };
        internals.currentMarkdownAnchorPath = "notes/a.md";

        internals.handleLeafChange(detailA);
        expect(internals.currentMarkdownAnchorPath).toBe("notes/a.md");
        internals.handleLeafChange(markdownA);
        expect(internals.currentMarkdownAnchorPath).toBe("notes/a.md");
        expect(runDeepDiscover).not.toHaveBeenCalled();

        internals.handleLeafChange(markdownB);
        expect(runDeepDiscover.mock.calls.map(([input]) => [input.path, input.triggerReason])).toEqual([
            ["notes/a.md", "leave-note"],
            ["notes/b.md", "open-changed-note"],
        ]);
        orchestrator.destroy();
    });

    it("B-177 leaves an accepted waiting Detail intact when its superseded pure read finishes", async () => {
        let finishOldRead!: (result: Awaited<ReturnType<NonNullable<PageletHost["readDeepDiscover"]>>>) => void;
        let activityRequestId = "request-r";
        const detailStates = new Map<string, "live" | "restored-placeholder">();
        let openedReading: PageletDetailPayload["reading"] | undefined;
        const readDeepDiscover = jest.fn<NonNullable<PageletHost["readDeepDiscover"]>>(
            () => new Promise(resolve => { finishOldRead = resolve; }),
        );
        const host = makeHost({
            readDeepDiscover,
            getDeepDiscoverActivity: () => ({ phase: "running", requestId: activityRequestId }),
            runDeepDiscover: jest.fn<NonNullable<PageletHost["runDeepDiscover"]>>(),
            openPageletDetailView: payload => {
                openedReading = payload.reading;
                detailStates.set(payload.reading?.anchorPath ?? "", "live");
            },
        });
        Object.assign(host, {
            getPageletDetailPathState: (path: string) => detailStates.get(path) ?? "none",
        });
        const orchestrator = new PageletOrchestrator(host);
        const internals = orchestrator as unknown as {
            handlePetClick(): void;
            acceptDeepDiscoverResult(result: PageletDeepDiscoverControllerResult, options: { path: string; proactive: boolean }): unknown;
        };

        internals.handlePetClick();
        await flushAsyncWork();
        expect(readDeepDiscover).toHaveBeenCalledTimes(1);
        expect(openedReading?.candidates).toEqual([]);

        const verified = makeVerifiedDeepDiscoverResult("explicit", "notes/current.md");
        verified.requestId = "request-r";
        internals.acceptDeepDiscoverResult(verified, { path: "notes/current.md", proactive: false });
        await flushAsyncWork();
        expect(openedReading?.candidates.map(candidate => candidate.id)).toEqual([verified.insight.insightId]);
        expect(openedReading?.selectedId).toBe(verified.insight.insightId);

        finishOldRead({ status: "empty" });
        await flushAsyncWork();
        expect(openedReading?.candidates.map(candidate => candidate.id)).toEqual([verified.insight.insightId]);
        expect(openedReading?.selectedId).toBe(verified.insight.insightId);
        expect(openedReading?.getReadingControls().label).not.toContain("No content is available for this note yet");
        orchestrator.destroy();
    });

    it("B-177 fills only its waiting Detail and keeps new-result cues attributed to that note", async () => {
        let activePath = "notes/a.md";
        let activityRequestId = "request-a";
        const detailStates = new Map<string, "live" | "restored-placeholder">();
        let openedReading: PageletDetailPayload["reading"] | undefined;
        const markedNewResults: Array<[string, boolean]> = [];
        const host = makeHost({
            readDeepDiscover: async () => ({ status: "empty" }),
            getDeepDiscoverActivity: () => ({ phase: "running", requestId: activityRequestId }),
            runDeepDiscover: jest.fn<NonNullable<PageletHost["runDeepDiscover"]>>(),
            openPageletDetailView: payload => {
                openedReading = payload.reading;
                const path = payload.reading?.anchorPath ?? payload.sourcePath;
                if (path) detailStates.set(path, "live");
            },
        });
        Object.assign(host, {
            getPageletDetailPathState: (path: string) => detailStates.get(path) ?? "none",
            markPageletDetailNewResults: (path: string, hasNewResults: boolean) => {
                markedNewResults.push([path, hasNewResults]);
            },
        });
        host.settings.pagelet.proactiveHints = true;
        jest.mocked(host.app.workspace.getActiveFile).mockImplementation(() => makeTFile(activePath));
        const orchestrator = new PageletOrchestrator(host);
        const internals = orchestrator as unknown as {
            currentMarkdownAnchorPath: string | null;
            handlePetClick(): void;
            acceptDeepDiscoverResult(result: PageletDeepDiscoverControllerResult, options: { path: string; proactive: boolean }): unknown;
            unreadCandidateIds(path: string): string[];
        };
        internals.handlePetClick();
        await flushAsyncWork();
        expect(openedReading?.candidates).toEqual([]);
        expect(openedReading?.anchorPath).toBe("notes/a.md");
        openedReading?.subscribe(() => undefined);

        internals.currentMarkdownAnchorPath = "notes/b.md";
        const result = makeVerifiedDeepDiscoverResult("edit-idle", "notes/a.md");
        result.requestId = "request-a";
        internals.acceptDeepDiscoverResult(result, { path: "notes/a.md", proactive: true });
        await flushAsyncWork();
        expect(openedReading?.candidates.map(candidate => candidate.id)).toEqual([result.insight.insightId]);
        expect(markedNewResults).toEqual([["notes/a.md", true]]);
        expect(internals.unreadCandidateIds("notes/b.md")).toEqual([]);
        expect(openedReading?.getReadingControls().unreadIds).toEqual([result.insight.insightId]);

        internals.acceptDeepDiscoverResult(result, { path: "notes/a.md", proactive: true });
        await flushAsyncWork();
        expect(markedNewResults).toEqual([["notes/a.md", true]]);

        activityRequestId = "request-b";
        const changedResult = makeVerifiedDeepDiscoverResult("edit-idle", "notes/a.md");
        changedResult.insight = {
            ...changedResult.insight,
            insightId: "a-changed-result",
            body: "## Changed A result\nThis is a genuinely different collection.",
        };
        changedResult.insights = [changedResult.insight];
        changedResult.collection.insights = changedResult.insights;
        changedResult.requestId = "request-b";
        internals.acceptDeepDiscoverResult(changedResult, { path: "notes/a.md", proactive: true });
        await flushAsyncWork();
        expect(markedNewResults).toEqual([
            ["notes/a.md", true],
            ["notes/a.md", true],
        ]);
        internals.acceptDeepDiscoverResult(changedResult, { path: "notes/a.md", proactive: true });
        await flushAsyncWork();
        expect(markedNewResults).toEqual([
            ["notes/a.md", true],
            ["notes/a.md", true],
        ]);

        const bResult = makeVerifiedDeepDiscoverResult("edit-idle", "notes/b.md");
        bResult.requestId = "request-b";
        internals.acceptDeepDiscoverResult(bResult, { path: "notes/b.md", proactive: true });
        await flushAsyncWork();

        detailStates.delete("notes/a.md");
        internals.currentMarkdownAnchorPath = "notes/a.md";
        expect(openedReading?.getReadingControls().unreadIds).toEqual([changedResult.insight.insightId]);
        orchestrator.handlePageletDetailClosed("notes/a.md");
        expect(internals.unreadCandidateIds("notes/a.md")).toEqual([changedResult.insight.insightId]);
        expect(internals.unreadCandidateIds("notes/b.md")).toEqual([bResult.insight.insightId]);
        orchestrator.destroy();
    });

    it("B-177 accepts the full Show-new collection while an old member remains a local selection", async () => {
        let activityRequestId = "request-a";
        const detailStates = new Map<string, "live" | "restored-placeholder">();
        let openedReading: PageletDetailPayload["reading"] | undefined;
        const markedNewResults: Array<[string, boolean]> = [];
        const host = makeHost({
            readDeepDiscover: async () => ({ status: "empty" }),
            getDeepDiscoverActivity: () => ({ phase: "running", requestId: activityRequestId }),
            openPageletDetailView: payload => {
                openedReading = payload.reading;
                detailStates.set(payload.reading?.anchorPath ?? "", "live");
            },
        });
        Object.assign(host, {
            getPageletDetailPathState: (path: string) => detailStates.get(path) ?? "none",
            markPageletDetailNewResults: (path: string, hasNewResults: boolean) => {
                markedNewResults.push([path, hasNewResults]);
            },
        });
        const orchestrator = new PageletOrchestrator(host);
        const internals = orchestrator as unknown as {
            recentReadings: Map<string, { candidates: PageletAgentDeliveryCandidate[] }>;
            handlePetClick(): void;
            acceptDeepDiscoverResult(result: PageletDeepDiscoverControllerResult, options: { path: string; proactive: boolean }): unknown;
        };
        internals.handlePetClick();
        await flushAsyncWork();
        const first = makeVerifiedDeepDiscoverResult("edit-idle", "notes/current.md");
        first.requestId = "request-a";
        internals.acceptDeepDiscoverResult(first, { path: "notes/current.md", proactive: false });

        activityRequestId = "request-b";
        const newer = makeVerifiedDeepDiscoverResult("edit-idle", "notes/current.md");
        const second = {
            ...newer.insight,
            insightId: "current-second",
            body: "## Second current result\nOnly the full Show-new set accepts this collection.",
        };
        newer.insights = [newer.insight, second];
        newer.collection.insights = newer.insights;
        newer.requestId = "request-b";
        internals.acceptDeepDiscoverResult(newer, { path: "notes/current.md", proactive: false });
        const oldMember = openedReading?.candidates[0];
        const latest = openedReading?.getLatestCandidates();
        if (!oldMember || !latest || latest.length !== 2) throw new Error("Expected an old member and full latest set");

        openedReading?.onSelect(oldMember);
        expect(markedNewResults).toEqual([
            ["notes/current.md", true],
            ["notes/current.md", true],
        ]);
        expect(internals.recentReadings.get("notes/current.md")?.candidates).toEqual([oldMember]);

        openedReading?.onSelect(oldMember, latest);
        // Accepting the full collection reads only the selected old member;
        // the later member stays unread instead of being marked read early.
        expect(markedNewResults[markedNewResults.length - 1]).toEqual(["notes/current.md", true]);
        expect(openedReading?.getReadingControls().unreadIds).toEqual([second.insightId]);
        expect(internals.recentReadings.get("notes/current.md")?.candidates).toEqual(latest);
        expect(openedReading?.candidates).toEqual(latest);
        orchestrator.destroy();
    });

    it("B-209 advances sequential new-result delivery to the earliest unread insight while preserving the read position", async () => {
        const activityRequestId = "request-same-discovery";
        const detailStates = new Map<string, "live" | "restored-placeholder">();
        let openedReading: PageletDetailPayload["reading"] | undefined;
        const host = makeHost({
            readDeepDiscover: async () => ({ status: "empty" }),
            getDeepDiscoverActivity: () => ({ phase: "running", requestId: activityRequestId }),
            openPageletDetailView: payload => {
                openedReading = payload.reading;
                detailStates.set(payload.reading?.anchorPath ?? "", "live");
            },
        });
        Object.assign(host, {
            getPageletDetailPathState: (path: string) => detailStates.get(path) ?? "none",
        });
        const orchestrator = new PageletOrchestrator(host);
        const internals = orchestrator as unknown as {
            acceptDeepDiscoverResult(
                result: PageletDeepDiscoverControllerResult,
                options: { path: string; proactive: boolean },
            ): unknown;
        };
        await orchestrator.getCommandCallbacks().onOpenDetail();
        const reading = openedReading;
        if (!reading) throw new Error("Expected a Detail reading payload");

        const first = makeVerifiedDeepDiscoverResult("explicit", "notes/current.md");
        first.requestId = activityRequestId;
        internals.acceptDeepDiscoverResult(first, { path: "notes/current.md", proactive: false });
        expect(reading.candidates.map(candidate => candidate.id)).toEqual([first.insight.insightId]);
        expect(reading.selectedId).toBe(first.insight.insightId);
        const readCandidate = reading.candidates[0]!;
        reading.onSelect(readCandidate);
        reading.onPositionChange(readCandidate.id, { scrollTop: 93, sourcesExpanded: [true] });

        const second = makeVerifiedDeepDiscoverResult("explicit", "notes/current.md");
        second.requestId = activityRequestId;
        const next = {
            ...second.insight,
            insightId: "current-next-unread",
            body: "## Next unread result\nThe earliest unread insight.",
        };
        second.insights = [second.insight, next];
        second.collection.insights = second.insights;
        internals.acceptDeepDiscoverResult(second, { path: "notes/current.md", proactive: false });

        // The later delivery leaves the read selection, position and delivered text intact.
        expect(reading.candidates.map(candidate => candidate.id)).toEqual([first.insight.insightId]);
        expect(reading.selectedId).toBe(first.insight.insightId);
        expect(reading.positions[readCandidate.id]).toEqual({ scrollTop: 93, sourcesExpanded: [true] });
        expect(reading.getLatestCandidates().map(candidate => candidate.id))
            .toEqual([first.insight.insightId, next.insightId]);
        expect(reading.getReadingControls().unreadIds).toEqual([next.insightId]);

        // Show-new acceptance must land on the earliest unread B, not reselect read A.
        const latest = reading.getLatestCandidates();
        const earliestUnreadId = reading.getReadingControls().unreadIds?.[0];
        const earliestUnread = latest.find(candidate => candidate.id === earliestUnreadId);
        if (!earliestUnread) throw new Error("Expected the earliest unread candidate");
        reading.onSelect(earliestUnread, latest);
        expect(reading.selectedId).toBe(next.insightId);
        expect(reading.candidates.find(candidate => candidate.id === next.insightId)?.body).toContain(next.body);
        expect(reading.positions[readCandidate.id]).toEqual({ scrollTop: 93, sourcesExpanded: [true] });
        expect(reading.getReadingControls().unreadIds).toEqual([]);
        orchestrator.destroy();
    });

    it("B-209 delivers verified batches incrementally into the same wait without replacing a read snapshot", async () => {
        const activity: PageletDeepDiscoverActivity = {
            phase: "running",
            requestId: "request-live",
            kind: "automatic",
        };
        let deliver: ((result: PageletDeepDiscoverControllerResult) => void) | undefined;
        let finishRun!: (result: PageletDeepDiscoverControllerResult) => void;
        const runDeepDiscover = jest.fn<NonNullable<PageletHost["runDeepDiscover"]>>(input => {
            deliver = input.onDelivery;
            return new Promise(resolve => { finishRun = resolve; });
        });
        const acknowledgeDeepDiscoverResult = jest.fn<NonNullable<
            PageletHost["acknowledgeDeepDiscoverResult"]
        >>();
        const host = makeHost({
            runDeepDiscover,
            readDeepDiscover: async () => ({ status: "empty" }),
            getDeepDiscoverActivity: () => activity,
            acknowledgeDeepDiscoverResult,
        });
        Object.assign(host, { getPageletDetailPathState: () => "none" });
        const orchestrator = new PageletOrchestrator(host);
        const internals = orchestrator as unknown as {
            currentMarkdownAnchorPath: string | null;
            runExplicitDeepDiscover(path: string): Promise<void>;
        };
        internals.currentMarkdownAnchorPath = "notes/current.md";
        await orchestrator.getCommandCallbacks().onOpenDetail();
        const reading = latestDetailReading(host.openPageletDetailView);
        expect(reading.candidates).toEqual([]);

        const run = internals.runExplicitDeepDiscover("notes/current.md");
        await flushAsyncWork();
        if (!deliver) throw new Error("Expected the incremental delivery callback");
        const first = makeVerifiedDeepDiscoverResult("explicit", "notes/current.md");
        first.requestId = "request-live";
        deliver(first);
        await flushAsyncWork();
        expect(reading.candidates.map(candidate => candidate.id)).toEqual([first.insight.insightId]);
        expect(reading.selectedId).toBe(first.insight.insightId);
        const readCandidate = reading.candidates[0]!;
        reading.onSelect(readCandidate);
        reading.onPositionChange(readCandidate.id, { scrollTop: 41, sourcesExpanded: [true] });

        const second = makeVerifiedDeepDiscoverResult("explicit", "notes/current.md");
        second.requestId = "request-live";
        const next = {
            ...second.insight,
            insightId: "incremental-next",
            body: "## Incremental next result\nDelivered while the first item stays open.",
        };
        second.insights = [second.insight, next];
        second.collection.insights = second.insights;
        const openCount = jest.mocked(host.openPageletDetailView).mock.calls.length;
        deliver(second);
        await flushAsyncWork();

        expect(host.openPageletDetailView).toHaveBeenCalledTimes(openCount);
        expect(reading.candidates.map(candidate => candidate.id)).toEqual([first.insight.insightId]);
        expect(reading.selectedId).toBe(first.insight.insightId);
        expect(reading.positions[readCandidate.id]).toEqual({ scrollTop: 41, sourcesExpanded: [true] });
        expect(reading.getLatestCandidates().map(candidate => candidate.id))
            .toEqual([first.insight.insightId, next.insightId]);
        expect(reading.getReadingControls().unreadIds).toEqual([next.insightId]);
        expect(acknowledgeDeepDiscoverResult).not.toHaveBeenCalled();

        finishRun(second);
        await run;
        expect(acknowledgeDeepDiscoverResult).toHaveBeenCalledTimes(1);
        expect(acknowledgeDeepDiscoverResult).toHaveBeenCalledWith(second, expect.any(Array));
        orchestrator.destroy();
    });

    it("B-209 stops the identified request, retains delivered items and rejects a late delivery", async () => {
        let activity: PageletDeepDiscoverActivity = {
            phase: "running",
            requestId: "request-stop",
            kind: "automatic",
        };
        let deliver: ((result: PageletDeepDiscoverControllerResult) => void) | undefined;
        let finishRun!: (result: PageletDeepDiscoverControllerResult) => void;
        const runDeepDiscover = jest.fn<NonNullable<PageletHost["runDeepDiscover"]>>(input => {
            deliver = input.onDelivery;
            return new Promise(resolve => { finishRun = resolve; });
        });
        const stopDeepDiscover = jest.fn<NonNullable<PageletHost["stopDeepDiscover"]>>(() => {
            activity = {
                phase: "idle",
                requestId: "request-stop",
                terminal: { status: "quiet", reason: "stopped" },
            };
            return true;
        });
        const host = makeHost({
            runDeepDiscover,
            readDeepDiscover: async () => ({ status: "empty" }),
            getDeepDiscoverActivity: () => activity,
            stopDeepDiscover,
        });
        Object.assign(host, { getPageletDetailPathState: () => "none" });
        const orchestrator = new PageletOrchestrator(host);
        const internals = orchestrator as unknown as {
            currentMarkdownAnchorPath: string | null;
            runExplicitDeepDiscover(path: string): Promise<void>;
        };
        internals.currentMarkdownAnchorPath = "notes/current.md";
        await orchestrator.getCommandCallbacks().onOpenDetail();
        const reading = latestDetailReading(host.openPageletDetailView);
        const run = internals.runExplicitDeepDiscover("notes/current.md");
        await flushAsyncWork();
        if (!deliver) throw new Error("Expected the incremental delivery callback");
        const first = makeVerifiedDeepDiscoverResult("explicit", "notes/current.md");
        first.requestId = "request-stop";
        deliver(first);
        await flushAsyncWork();
        expect(reading.getLatestCandidates().map(candidate => candidate.id))
            .toEqual([first.insight.insightId]);

        const controls = reading.getReadingControls();
        if (!controls.stop) throw new Error("Expected an active stop control");
        controls.stop();
        expect(stopDeepDiscover).toHaveBeenCalledWith("notes/current.md", "request-stop");
        expect(reading.getReadingControls().stopped).toBe(true);
        expect(reading.getReadingControls().retainedCount).toBe(1);
        expect(reading.getReadingControls().stop).toBeUndefined();

        const late = makeVerifiedDeepDiscoverResult("explicit", "notes/current.md");
        late.requestId = "request-stop";
        late.insight = { ...late.insight, insightId: "late-after-stop", body: "## Late result\nMust not pass the stop gate." };
        late.insights = [late.insight];
        late.collection.insights = late.insights;
        deliver(late);
        await flushAsyncWork();
        expect(reading.getLatestCandidates().map(candidate => candidate.id))
            .not.toContain("late-after-stop");
        expect(Notice).not.toHaveBeenCalledWith("Analysis cancelled.", 5000);

        finishRun({ status: "quiet", reason: "stopped" });
        await run;
        expect(Notice).not.toHaveBeenCalledWith("Analysis cancelled.", 5000);
        orchestrator.destroy();
    });

    it("B-209 rejects incremental deliveries from another request, path or revoked permission", async () => {
        const activity: PageletDeepDiscoverActivity = {
            phase: "running",
            requestId: "request-guard",
            kind: "automatic",
        };
        let deliver: ((result: PageletDeepDiscoverControllerResult) => void) | undefined;
        let finishRun!: (result: PageletDeepDiscoverControllerResult) => void;
        const runDeepDiscover = jest.fn<NonNullable<PageletHost["runDeepDiscover"]>>(input => {
            deliver = input.onDelivery;
            return new Promise(resolve => { finishRun = resolve; });
        });
        const host = makeHost({
            runDeepDiscover,
            readDeepDiscover: async () => ({ status: "empty" }),
            getDeepDiscoverActivity: () => activity,
        });
        Object.assign(host, { getPageletDetailPathState: () => "none" });
        const orchestrator = new PageletOrchestrator(host);
        const internals = orchestrator as unknown as {
            currentMarkdownAnchorPath: string | null;
            runExplicitDeepDiscover(path: string): Promise<void>;
        };
        internals.currentMarkdownAnchorPath = "notes/current.md";
        await orchestrator.getCommandCallbacks().onOpenDetail();
        const reading = latestDetailReading(host.openPageletDetailView);
        const run = internals.runExplicitDeepDiscover("notes/current.md");
        await flushAsyncWork();
        if (!deliver) throw new Error("Expected the incremental delivery callback");

        const otherRequest = makeVerifiedDeepDiscoverResult("explicit", "notes/current.md");
        otherRequest.requestId = "another-request";
        deliver(otherRequest);
        await flushAsyncWork();
        expect(reading.candidates).toEqual([]);

        const wrongPath = makeVerifiedDeepDiscoverResult("explicit", "notes/other.md");
        wrongPath.requestId = "request-guard";
        deliver(wrongPath);
        await flushAsyncWork();
        expect(reading.candidates).toEqual([]);

        const allowed = host.isPathAllowedForPagelet;
        host.isPathAllowedForPagelet = () => false;
        const denied = makeVerifiedDeepDiscoverResult("explicit", "notes/current.md");
        denied.requestId = "request-guard";
        deliver(denied);
        await flushAsyncWork();
        expect(reading.candidates).toEqual([]);

        host.isPathAllowedForPagelet = allowed;
        const accepted = makeVerifiedDeepDiscoverResult("explicit", "notes/current.md");
        accepted.requestId = "request-guard";
        deliver(accepted);
        await flushAsyncWork();
        expect(reading.candidates.map(candidate => candidate.id))
            .toEqual([accepted.insight.insightId]);
        finishRun(accepted);
        await run;
        orchestrator.destroy();
    });

    it("B-209 delivers A's first final answer to A's own waiting Detail after B starts", async () => {
        const activities = new Map<string, PageletDeepDiscoverActivity>();
        const finishRun = new Map<string, (result: PageletDeepDiscoverControllerResult) => void>();
        const deliver = new Map<string, (result: PageletDeepDiscoverControllerResult) => void>();
        const runDeepDiscover = jest.fn<NonNullable<PageletHost["runDeepDiscover"]>>(input => {
            if (input.onDelivery) deliver.set(input.path, input.onDelivery);
            return new Promise(resolve => { finishRun.set(input.path, resolve); });
        });
        const discardDeepDiscoverResult = jest.fn<NonNullable<PageletHost["discardDeepDiscoverResult"]>>();
        const host = makeHost({
            runDeepDiscover,
            readDeepDiscover: async () => ({ status: "empty" }),
            getDeepDiscoverActivity: path => activities.get(path) ?? { phase: "idle", requestId: null },
            discardDeepDiscoverResult,
        });
        Object.assign(host, { getPageletDetailPathState: () => "none" });
        const orchestrator = new PageletOrchestrator(host);
        const internals = orchestrator as unknown as {
            runExplicitDeepDiscover(path: string): Promise<void>;
        };
        const getActiveFile = jest.mocked(host.app.workspace.getActiveFile);

        const runA = internals.runExplicitDeepDiscover("notes/a.md");
        await flushAsyncWork();
        activities.set("notes/a.md", { phase: "running", requestId: "request-a", kind: "explicit" });
        getActiveFile.mockReturnValue(makeTFile("notes/a.md"));
        await orchestrator.getCommandCallbacks().onOpenDetail();
        const readingA = latestDetailReading(host.openPageletDetailView);
        expect(readingA.candidates).toEqual([]);

        const runB = internals.runExplicitDeepDiscover("notes/b.md");
        await flushAsyncWork();
        activities.set("notes/b.md", { phase: "queued", requestId: "request-b", kind: "explicit" });
        getActiveFile.mockReturnValue(makeTFile("notes/b.md"));
        await orchestrator.getCommandCallbacks().onOpenDetail();
        const readingB = latestDetailReading(host.openPageletDetailView);
        expect(readingB.candidates).toEqual([]);

        const resultA = makeVerifiedDeepDiscoverResult("explicit", "notes/a.md");
        resultA.requestId = "request-a";
        finishRun.get("notes/a.md")!(resultA);
        await runA;

        expect(readingA.candidates.map(candidate => candidate.id)).toEqual([resultA.insight.insightId]);
        expect(readingA.selectedId).toBe(resultA.insight.insightId);
        expect(readingB.candidates).toEqual([]);
        expect(discardDeepDiscoverResult).not.toHaveBeenCalledWith(resultA);

        const late = makeVerifiedDeepDiscoverResult("explicit", "notes/a.md");
        late.requestId = "request-old";
        late.insight = { ...late.insight, insightId: "late-a" };
        late.insights = [late.insight];
        late.collection.insights = late.insights;
        const deliverA = deliver.get("notes/a.md");
        if (!deliverA) throw new Error("Expected A's incremental delivery callback");
        deliverA(late);
        await flushAsyncWork();
        expect(readingA.candidates.map(candidate => candidate.id)).toEqual([resultA.insight.insightId]);
        expect(readingA.getLatestCandidates().map(candidate => candidate.id))
            .toEqual([resultA.insight.insightId]);

        orchestrator.destroy();
        const resultB = makeVerifiedDeepDiscoverResult("explicit", "notes/b.md");
        resultB.requestId = "request-b";
        finishRun.get("notes/b.md")!(resultB);
        await runB;
        expect(readingB.candidates).toEqual([]);
        expect(readingB.getLatestCandidates()).toEqual([]);
        expect(discardDeepDiscoverResult).toHaveBeenCalledWith(resultB);
    });

    it.each(["cold-read", "background"] as const)(
        "B-209 restores cold readingState and remembers user selection and position: %s",
        async source => {
            const first = makeVerifiedDeepDiscoverResult("edit-idle", "notes/current.md");
            const second = {
                ...first.insight,
                insightId: "cold-second",
                body: "## Cold second result\nRestored from the persisted reading state.",
            };
            first.insights = [first.insight, second];
            first.collection.insights = first.insights;
            const cached = Object.assign({ ...first, status: "cache-hit" as const }, {
                readingState: {
                    selectedId: second.insightId,
                    positions: {
                        [second.insightId]: { scrollTop: 77, sourcesExpanded: [false, true] },
                    },
                    stopped: true,
                },
            });
            const readResult = cached as Awaited<ReturnType<NonNullable<PageletHost["readDeepDiscover"]>>>;
            const rememberDeepDiscoverReading = jest.fn<NonNullable<
                PageletHost["rememberDeepDiscoverReading"]
            >>();
            const readDeepDiscover = jest.fn<NonNullable<PageletHost["readDeepDiscover"]>>(
                async () => (source === "cold-read" ? readResult : { status: "empty" as const }),
            );
            const host = makeHost({
                readDeepDiscover,
                runDeepDiscover: async () => cached,
                rememberDeepDiscoverReading,
            });
            Object.assign(host, { getPageletDetailPathState: () => "none" });
            const orchestrator = new PageletOrchestrator(host);
            const internals = orchestrator as unknown as {
                runAutomaticDeepDiscover(path: string, reason: "edit-idle"): Promise<void>;
                handlePetClick(): void;
            };
            if (source === "background") {
                await internals.runAutomaticDeepDiscover("notes/current.md", "edit-idle");
                internals.handlePetClick();
            } else {
                await orchestrator.getCommandCallbacks().onOpenDetail();
            }
            await flushAsyncWork();
            const reading = latestDetailReading(host.openPageletDetailView);
            expect(reading.selectedId).toBe(second.insightId);
            expect(reading.positions[second.insightId]).toEqual({ scrollTop: 77, sourcesExpanded: [false, true] });
            expect(reading.getReadingControls().stopped).toBe(true);
            expect(reading.getReadingControls().retainedCount).toBe(2);

            const selected = reading.candidates.find(candidate => candidate.id === second.insightId);
            if (!selected) throw new Error("Expected the restored cold-read candidate");
            reading.onSelect(selected);
            expect(rememberDeepDiscoverReading).toHaveBeenCalledWith(
                "notes/current.md",
                second.insightId,
                expect.objectContaining({ [second.insightId]: expect.any(Object) }),
            );
            reading.onPositionChange(second.insightId, { scrollTop: 91, sourcesExpanded: [true] });
            expect(rememberDeepDiscoverReading).toHaveBeenLastCalledWith(
                "notes/current.md",
                second.insightId,
                { [second.insightId]: { scrollTop: 91, sourcesExpanded: [true] } },
            );
            orchestrator.destroy();
        });

    it("B-209 resumes a pending reminder only outside the Action Ring, focus mode and a visible Detail", () => {
        const detailLeaf = {};
        const detailStates = new Map<string, "live" | "restored-placeholder">();
        const host = makeHost({ getDeepDiscoverActivity: () => ({ phase: "idle", requestId: null }) });
        Object.assign(host, {
            getPageletDetailPathState: (path: string) => detailStates.get(path) ?? "none",
            getPageletDetailLeafAnchorPath: (leaf: unknown) => leaf === detailLeaf ? "notes/current.md" : null,
        });
        (host.app.workspace as unknown as { activeLeaf?: unknown }).activeLeaf = undefined;
        host.settings.pagelet.proactiveHints = true;
        const orchestrator = new PageletOrchestrator(host);
        orchestrator.syncSettings();
        const internals = orchestrator as unknown as {
            currentMarkdownAnchorPath: string | null;
            acceptDeepDiscoverResult(
                result: PageletDeepDiscoverControllerResult,
                options: { path: string; proactive: boolean },
            ): unknown;
            petView: unknown;
            handleActionRingClosed(): void;
            reconcilePetNudge(): void;
        };
        internals.currentMarkdownAnchorPath = "notes/current.md";
        const pet = { ...makePetWorkProbe(), actionRingOpen: true };
        internals.petView = pet;
        detailStates.set("notes/current.md", "live");
        internals.acceptDeepDiscoverResult(
            makeVerifiedDeepDiscoverResult("edit-idle", "notes/current.md"),
            { path: "notes/current.md", proactive: true },
        );
        expect(pet.playNudgeCue).not.toHaveBeenCalled();
        pet.actionRingOpen = false;
        host.settings.focusMode = true;
        internals.handleActionRingClosed();
        expect(pet.playNudgeCue).not.toHaveBeenCalled();
        host.settings.focusMode = false;
        (host.app.workspace as unknown as { activeLeaf?: unknown }).activeLeaf = detailLeaf;
        internals.reconcilePetNudge();
        expect(pet.playNudgeCue).not.toHaveBeenCalled();

        (host.app.workspace as unknown as { activeLeaf?: unknown }).activeLeaf = undefined;
        internals.handleActionRingClosed();
        expect(pet.playNudgeCue).toHaveBeenCalledTimes(1);
        orchestrator.destroy();
        internals.reconcilePetNudge();
        expect(pet.playNudgeCue).toHaveBeenCalledTimes(1);
    });

    it("B-209 starts the proactive-hint cooldown only when the Pet icon cue actually begins", () => {
        const host = makeHost({ getDeepDiscoverActivity: () => ({ phase: "idle", requestId: null }) });
        Object.assign(host, { getPageletDetailPathState: () => "none" });
        host.settings.pagelet.proactiveHints = true;
        const orchestrator = new PageletOrchestrator(host);
        orchestrator.syncSettings();
        const internals = orchestrator as unknown as {
            currentMarkdownAnchorPath: string | null;
            petView: unknown;
            acceptDeepDiscoverResult(
                result: PageletDeepDiscoverControllerResult,
                options: { path: string; proactive: boolean },
            ): PageletAgentDeliveryCandidate | null;
            reconcilePetNudge(): void;
            proactiveHints: { onInsightsReady(): boolean };
            attentionStore: { isSeen(receipt: DeliveryReceipt): boolean };
        };
        const pet = makePetWorkProbe();
        internals.petView = pet;
        const { playNudgeCue } = pet;
        internals.currentMarkdownAnchorPath = "notes/a.md";
        const candidateA = internals.acceptDeepDiscoverResult(
            makeVerifiedDeepDiscoverResult("edit-idle", "notes/a.md"),
            { path: "notes/a.md", proactive: true },
        );
        if (!candidateA?.deliveryReceipt) throw new Error("Expected an A delivery receipt");
        expect(playNudgeCue).toHaveBeenCalledTimes(1);
        // Registering the cue is not presenting it: the shared cooldown stays open.
        expect(internals.proactiveHints.onInsightsReady()).toBe(true);

        const startCueA = playNudgeCue.mock.calls[0]?.[1];
        if (!startCueA) throw new Error("Expected the A Pet icon animation start callback");
        internals.currentMarkdownAnchorPath = "notes/b.md";
        startCueA();
        expect(internals.proactiveHints.onInsightsReady()).toBe(true);
        internals.currentMarkdownAnchorPath = "notes/a.md";
        internals.reconcilePetNudge();
        playNudgeCue.mock.calls.at(-1)?.[1]();
        expect(internals.proactiveHints.onInsightsReady()).toBe(false);
        expect(internals.attentionStore.isSeen(candidateA.deliveryReceipt)).toBe(false);

        internals.currentMarkdownAnchorPath = "notes/b.md";
        const candidateB = internals.acceptDeepDiscoverResult(
            makeVerifiedDeepDiscoverResult("edit-idle", "notes/b.md"),
            { path: "notes/b.md", proactive: true },
        );
        expect(candidateB?.deliveryReceipt).toBeTruthy();
        internals.currentMarkdownAnchorPath = "notes/a.md";
        internals.reconcilePetNudge();
        expect(playNudgeCue).toHaveBeenCalledTimes(2);
        orchestrator.destroy();
    });

    it("B-209 projects working and unread state to the Pet icon", async () => {
        let activity: PageletDeepDiscoverActivity = { phase: "running", requestId: "request-pet" };
        const host = makeHost({
            readDeepDiscover: async () => ({ status: "empty" }),
            getDeepDiscoverActivity: () => activity,
        });
        Object.assign(host, { getPageletDetailPathState: () => "none" });
        const orchestrator = new PageletOrchestrator(host);
        const internals = orchestrator as unknown as {
            currentMarkdownAnchorPath: string | null;
            petView: unknown;
            acceptDeepDiscoverResult(
                result: PageletDeepDiscoverControllerResult,
                options: { path: string; proactive: boolean },
            ): PageletAgentDeliveryCandidate | null;
            syncPetDiscoveryState(): void;
            handlePetClick(): void;
        };
        internals.currentMarkdownAnchorPath = "notes/current.md";
        const pet = makePetWorkProbe();
        const { setDiscoveryState } = pet;
        internals.petView = pet;
        internals.syncPetDiscoveryState();
        expect(setDiscoveryState).toHaveBeenLastCalledWith(true, false);
        internals.acceptDeepDiscoverResult(
            makeVerifiedDeepDiscoverResult("edit-idle", "notes/current.md"),
            { path: "notes/current.md", proactive: false },
        );
        expect(setDiscoveryState).toHaveBeenLastCalledWith(true, true);

        internals.handlePetClick();
        await flushAsyncWork();
        const reading = latestDetailReading(host.openPageletDetailView);
        expect(reading.getReadingControls().unreadIds).toEqual([reading.candidates[0].id]);
        reading.onSelect(reading.candidates[0]!);
        expect(setDiscoveryState).toHaveBeenLastCalledWith(true, false);
        activity = {
            phase: "idle",
            requestId: "request-pet",
            terminal: { status: "quiet", reason: "stopped" },
        };
        internals.syncPetDiscoveryState();
        expect(setDiscoveryState).toHaveBeenLastCalledWith(false, false);
        orchestrator.destroy();
    });

    it("makes an in-flight cache read available after opening an empty Detail", async () => {
        let finishRead!: (result: Awaited<ReturnType<NonNullable<PageletHost["readDeepDiscover"]>>>) => void;
        const readDeepDiscover = jest.fn<NonNullable<PageletHost["readDeepDiscover"]>>(
            () => new Promise(resolve => { finishRead = resolve; }),
        );
        const openPageletDetailView = jest.fn<NonNullable<PageletHost["openPageletDetailView"]>>();
        const runDeepDiscover = jest.fn<NonNullable<PageletHost["runDeepDiscover"]>>();
        const host = makeHost({ readDeepDiscover, openPageletDetailView, runDeepDiscover });
        const orchestrator = new PageletOrchestrator(host);
        const internals = orchestrator as unknown as {
            acceptDeepDiscoverResult(result: PageletDeepDiscoverControllerResult, options: { path: string; proactive: boolean }): unknown;
        };
        const loading = orchestrator.getCommandCallbacks().onOpenDetail();
        await flushAsyncWork();
        expect(readDeepDiscover).toHaveBeenCalledTimes(1);
        const reading = openPageletDetailView.mock.calls[0]?.[0].reading;
        if (!reading) throw new Error("Expected a Detail reading payload");
        expect(reading.candidates).toEqual([]);
        const changed = jest.fn();
        const unsubscribe = reading.subscribe(changed);
        const result = makeVerifiedDeepDiscoverResult();
        finishRead({ ...result, status: "cache-hit" });
        await loading;
        expect(reading.getLatestCandidates().map(candidate => candidate.id)).toEqual([result.insight.insightId]);
        expect(reading.getReadingControls().label).toBe("");
        expect(reading.getReadingControls().label).not.toContain("Checking available content");
        expect(changed).toHaveBeenCalled();
        expect(runDeepDiscover).not.toHaveBeenCalled();
        unsubscribe();

        // A late cache read must not replace a newer collection accepted while it
        // was still in flight.
        const path = "notes/racing.md";
        jest.mocked(host.app.workspace.getActiveFile).mockReturnValue(makeTFile(path));
        const older = makeVerifiedDeepDiscoverResult("explicit", path);
        const racingRead = orchestrator.getCommandCallbacks().onOpenDetail();
        await flushAsyncWork();
        const racingDetail = openPageletDetailView.mock.calls.at(-1)?.[0].reading;
        if (!racingDetail) throw new Error("Expected the second Detail reading payload");
        const newer = makeVerifiedDeepDiscoverResult("explicit", path);
        newer.insight = { ...newer.insight, insightId: "newer-than-cache", body: "The newly discovered reading." };
        newer.insights = [newer.insight];
        newer.collection.insights = newer.insights;
        internals.acceptDeepDiscoverResult(newer, { path, proactive: false });
        const accepted = racingDetail.getLatestCandidates()[0];
        expect(accepted?.id).toBe(newer.insight.insightId);
        finishRead({ ...older, status: "cache-hit" });
        await racingRead;
        expect(racingDetail.getLatestCandidates()).toEqual([accepted]);
        expect(racingDetail.getReadingControls().label).not.toContain("Checking available content");
    });

    it("keeps a result completed during a pending Detail open reachable from that payload", async () => {
        let finishOpen!: () => void;
        const openPageletDetailView = jest.fn<NonNullable<PageletHost["openPageletDetailView"]>>(
            () => new Promise<void>(resolve => { finishOpen = resolve; }),
        );
        const runDeepDiscover = jest.fn<NonNullable<PageletHost["runDeepDiscover"]>>();
        const host = makeHost({
            openPageletDetailView, runDeepDiscover,
            readDeepDiscover: async () => ({ status: "empty" }),
            getDeepDiscoverActivity: () => ({ phase: "running", requestId: "waiting-request" }),
        });
        const orchestrator = new PageletOrchestrator(host);
        const internals = orchestrator as unknown as {
            acceptDeepDiscoverResult(result: PageletDeepDiscoverControllerResult, options: { path: string; proactive: boolean }): unknown;
        };
        const pending = orchestrator.getCommandCallbacks().onOpenDetail();
        const payload = openPageletDetailView.mock.calls[0]?.[0];
        expect(payload?.reading?.candidates).toEqual([]);
        const result = makeVerifiedDeepDiscoverResult();
        result.requestId = "waiting-request";
        internals.acceptDeepDiscoverResult(result, { path: "notes/current.md", proactive: false });
        finishOpen();
        await pending;
        expect(payload?.reading?.getLatestCandidates().map(candidate => candidate.id)).toEqual([result.insight.insightId]);
        expect(runDeepDiscover).not.toHaveBeenCalled();
    });

    it("attaches global Saved Insight and Memory ledgers when opening a native Detail", async () => {
        const openPageletDetailView = jest.fn<(_payload: PageletDetailPayload) => void>();
        const listSavedInsights = jest.fn(() => [makeSavedInsight()]);
        const listConfirmedMemories = jest.fn(() => [makeMemoryRecord()]);
        const host = makeHost({
            openPageletDetailView,
            listSavedInsights,
            listConfirmedMemories,
        });
        const orchestrator = new PageletOrchestrator(host);
        const internals = orchestrator as unknown as {
            openOverviewDetail(anchorPath: string): Promise<void>;
        };

        await internals.openOverviewDetail(host.app.workspace.getActiveFile()!.path);

        expect(listSavedInsights).toHaveBeenCalledTimes(1);
        expect(listConfirmedMemories).toHaveBeenCalledTimes(1);
        expect(openPageletDetailView).toHaveBeenCalledWith(expect.objectContaining({
            extra: expect.objectContaining({
                savedInsights: expect.objectContaining({
                    totalCount: 1,
                    items: [expect.objectContaining({ id: "ins-1" })],
                }),
                memoryGovernance: expect.objectContaining({
                    totalCount: 1,
                    records: [expect.objectContaining({ id: "mem-1" })],
                }),
            }),
        }));
    });

    it("strips governed records, Recent changes, and the legacy count before opening effect-based Pagelet", async () => {
        const candidate = makeReviewQueueItem({
            id: "rq-effect-review",
            type: "memory_candidate",
            title: "Review preference",
            claim: "Prefer concise planning notes.",
            metadata: { memoryType: "preference", sensitivity: "low" },
        });
        const listReviewQueueItems: PageletHost["listReviewQueueItems"] = (filter) => (
            filter?.types?.includes("memory_candidate") ? [candidate] : []
        );
        const host = makeHost({
            listReviewQueueItems,
            getPageletMemoryGovernanceState: () => ({
                governanceMode: "effect_based",
                records: [makeMemoryRecord({ summary: "DURABLE RECORD MUST STAY IN SETTINGS" })],
                recentChanges: [{
                    id: "event-private",
                    claimId: "mem-1",
                    kind: "correct",
                    occurredAt: "2026-07-10T12:00:00.000Z",
                    summary: "RECENT CHANGE MUST STAY IN SETTINGS",
                    undoAvailable: true,
                }],
                totalCount: 31,
                confirmedMemoryCount: 30,
            }),
        });
        const orchestrator = new PageletOrchestrator(host);
        const internals = orchestrator as unknown as {
            openOverviewDetail(anchorPath: string): Promise<void>;
        };

        await internals.openOverviewDetail(host.app.workspace.getActiveFile()!.path);
        const memory = latestDetailPayload(host.openPageletDetailView).extra?.memoryGovernance;
        expect(memory).toMatchObject({
            governanceMode: "effect_based",
            records: [],
            candidates: [expect.objectContaining({ id: "rq-effect-review" })],
            totalCount: 1,
        });
        expect(memory?.recentChanges).toBeUndefined();
        expect(memory?.confirmedMemoryCount).toBeUndefined();
        expect(JSON.stringify(memory)).not.toContain("DURABLE RECORD MUST STAY IN SETTINGS");
        expect(JSON.stringify(memory)).not.toContain("RECENT CHANGE MUST STAY IN SETTINGS");
    });

    it("routes only exact governed claims that participated in the Pagelet result", () => {
        const candidate = makeReviewQueueItem({
            id: "rq-contextual-review",
            type: "memory_candidate",
        });
        const listReviewQueueItems: PageletHost["listReviewQueueItems"] = (filter) => (
            filter?.types?.includes("memory_candidate") ? [candidate] : []
        );
        const gateAwareRecord = (id: string) => ({
            ...makeMemoryRecord({ id, summary: `Contextual ${id}` }),
            effect: "future_answers" as const,
            useStatus: "active" as const,
            durableUseStatus: "active" as const,
            actionPolicy: {
                correct: true,
                pause: true,
                resume: true,
                forget: true,
            },
        });
        const host = makeHost({
            listReviewQueueItems,
            getPageletMemoryGovernanceState: () => ({
                governanceMode: "effect_based",
                records: [gateAwareRecord("mem-1"), gateAwareRecord("mem-2")],
                recentChanges: [{
                    id: "recent-global-only",
                    claimId: "mem-1",
                    kind: "correct",
                    occurredAt: "2026-07-10T12:00:00.000Z",
                    summary: "Must remain in Settings",
                    undoAvailable: true,
                }],
                totalCount: 2,
            }),
        });
        const orchestrator = new PageletOrchestrator(host);
        const internals = orchestrator as unknown as {
            withGlobalLedgerExtra(extra?: PageletOpenExtra): PageletOpenExtra | undefined;
            detailExtraForTab(extra?: PageletOpenExtra): PageletDetailPayload["extra"];
        };

        const memory = internals.detailExtraForTab(internals.withGlobalLedgerExtra({
            usedGovernedMemoryClaimIds: ["mem-1"],
        }))?.memoryGovernance;
        expect(memory).toMatchObject({
            governanceMode: "effect_based",
            contextual: true,
            records: [expect.objectContaining({
                id: "mem-1",
                summary: "Contextual mem-1",
                actionPolicy: {
                    correct: true,
                    pause: false,
                    resume: false,
                    forget: false,
                },
            })],
            candidates: [expect.objectContaining({ id: "rq-contextual-review" })],
            totalCount: 2,
        });
        expect(memory?.records.some((record) => record.id === "mem-2")).toBe(false);
        expect(memory?.recentChanges).toBeUndefined();
        expect(JSON.stringify(memory)).not.toContain("Must remain in Settings");
    });

    it.each([
        ["empty", []],
        ["unknown", ["mem-missing"]],
        ["duplicate", ["mem-1", "mem-1"]],
        ["non-exact", [" mem-1"]],
    ])("fails %s contextual governed claim IDs closed", (_label, usedGovernedMemoryClaimIds) => {
        const candidate = makeReviewQueueItem({
            id: "rq-fail-closed-review",
            type: "memory_candidate",
        });
        const host = makeHost({
            listReviewQueueItems: (filter) => (
                filter?.types?.includes("memory_candidate") ? [candidate] : []
            ),
            getPageletMemoryGovernanceState: () => ({
                governanceMode: "effect_based",
                records: [{
                    ...makeMemoryRecord({ id: "mem-1" }),
                    effect: "future_answers",
                    useStatus: "active",
                    durableUseStatus: "active",
                    actionPolicy: {
                        correct: true,
                        pause: true,
                        resume: true,
                        forget: true,
                    },
                }],
                totalCount: 1,
            }),
        });
        const orchestrator = new PageletOrchestrator(host);
        const internals = orchestrator as unknown as {
            withGlobalLedgerExtra(extra?: PageletOpenExtra): PageletOpenExtra | undefined;
            detailExtraForTab(extra?: PageletOpenExtra): PageletDetailPayload["extra"];
        };

        expect(internals.detailExtraForTab(
            internals.withGlobalLedgerExtra({ usedGovernedMemoryClaimIds }),
        )?.memoryGovernance).toMatchObject({
            governanceMode: "effect_based",
            contextual: true,
            records: [],
            candidates: [expect.objectContaining({ id: "rq-fail-closed-review" })],
            totalCount: 1,
        });
    });

    it("runs manual Maintenance Review and opens preview results in the native detail tab", async () => {
        const maintenanceReview: MaintenanceReviewRunResult = {
            generatedAt: "2026-06-28T12:00:00.000Z",
            previewOnly: true,
            weeklyScanEnabled: false,
            totalCount: 1,
            categories: [
                { category: "inbox_cleanup", label: "inbox_cleanup", count: 1 },
                { category: "better_titles", label: "better_titles", count: 0 },
                { category: "weak_links", label: "weak_links", count: 0 },
            ],
            proposals: [{
                id: "maint-1",
                category: "inbox_cleanup",
                actionType: "move",
                title: "Review inbox note destination",
                claim: "Inbox/Untitled.md appears to be in an inbox.",
                confidence: "medium",
                scope: { kind: "current_note", paths: ["Inbox/Untitled.md"] },
                sourceRefs: [{ path: "Inbox/Untitled.md", evidenceStrength: "medium" }],
                preview: {
                    summary: "Preview move.",
                    sourcePath: "Inbox/Untitled.md",
                    affectedPaths: ["Inbox/Untitled.md", "Notes/Untitled.md"],
                    oldPath: "Inbox/Untitled.md",
                    newPath: "Notes/Untitled.md",
                },
                undoMetadata: {
                    strategy: "move_back",
                    affectedPaths: ["Inbox/Untitled.md", "Notes/Untitled.md"],
                    oldPath: "Inbox/Untitled.md",
                    newPath: "Notes/Untitled.md",
                    reversible: true,
                },
                actionPlan: {
                    actionType: "move",
                    previewOnly: true,
                    applyBoundary: "blocked_until_user_approval",
                },
                whyShown: ["Inbox note"],
                dataBoundarySnapshotId: "boundary",
                generatedAt: "2026-06-28T12:00:00.000Z",
            }],
        };
        const runMaintenanceReview = jest.fn(async (_options?: { enqueueProposals?: boolean }) => maintenanceReview);
        const openPageletDetailView = jest.fn<(_payload: PageletDetailPayload) => void>();
        const createReviewQueueItem = jest.fn(async (_input: Parameters<PageletHost["createReviewQueueItem"]>[0]) => ({
            ok: true as const,
            value: makeReviewQueueItem({ id: "rq-maintenance" }),
        }));
        const host = makeHost({
            runMaintenanceReview,
            openPageletDetailView,
            createReviewQueueItem,
            listReviewQueueItems: (filter?: Parameters<PageletHost["listReviewQueueItems"]>[0]) => {
                // Return empty for memory-candidate/memory-conflict filter
                // (withGlobalLedgerExtra queries these separately)
                if (filter?.types?.includes("memory_candidate")) return [];
                return [
                    makeReviewQueueItem({
                        id: "rq-maintenance",
                        type: "maintenance_proposal",
                        title: "Review inbox note destination",
                        claim: "Preview only.",
                        originSurface: "maintenance",
                    }),
                ];
            },
        });
        const orchestrator = new PageletOrchestrator(host);
        const internals = orchestrator as unknown as {
            runMaintenanceReview(): Promise<void>;
        };

        await internals.runMaintenanceReview();

        expect(runMaintenanceReview).toHaveBeenCalledTimes(1);
        expect(runMaintenanceReview).toHaveBeenCalledWith({ enqueueProposals: false });
        expect(createReviewQueueItem).not.toHaveBeenCalled();
        expect(openPageletDetailView).toHaveBeenCalledWith(expect.objectContaining({
            title: "Maintenance Review",
            content: [],
            layoutType: "review",
            extra: expect.objectContaining({
                maintenanceReview: expect.objectContaining({
                    totalCount: 1,
                    previewOnly: true,
                    weeklyScanEnabled: false,
                    routedItems: [expect.objectContaining({ id: "rq-maintenance", type: "maintenance_proposal" })],
                }),
            }),
        }));
    });

    it("runs local Graph Discovery and opens preview suggestions in the native detail tab without queue growth", async () => {
        const runGraphDiscovery = jest.fn(async (_options?: { enqueueItems?: boolean }) => ({
            generatedAt: "2026-06-29T12:00:00.000Z",
            totalCount: 1,
            skippedSourceCount: 0,
            items: [{
                id: "graph-theme",
                type: "theme_chain" as const,
                title: "Theme chain: #pa",
                claim: "Review before turning this into durable structure.",
                scope: { kind: "selected_notes" as const, paths: ["notes/a.md", "notes/b.md"] },
                sourceRefs: [{ path: "notes/a.md", evidenceStrength: "medium" as const }],
                whyShown: ["#pa appears across several source notes."],
                edgeState: "suggested" as const,
                outcomeStatus: "reviewable" as const,
                generatedAt: "2026-06-29T12:00:00.000Z",
                metadata: {
                    graphDiscoveryType: "theme_chain",
                    edgeState: "suggested",
                    outcomeStatus: "reviewable",
                },
            }],
        }));
        const openPageletDetailView = jest.fn<(_payload: PageletDetailPayload) => void>();
        const host = makeHost({
            runGraphDiscovery,
            openPageletDetailView,
        });
        const orchestrator = new PageletOrchestrator(host);
        const internals = orchestrator as unknown as {
            runGraphDiscovery(): Promise<void>;
        };

        await internals.runGraphDiscovery();

        expect(runGraphDiscovery).toHaveBeenCalledTimes(1);
        expect(runGraphDiscovery).toHaveBeenCalledWith({ enqueueItems: false });
        expect(openPageletDetailView).toHaveBeenCalledWith(expect.objectContaining({
            title: "Graph Suggestions",
            content: [],
            layoutType: "review",
            extra: expect.objectContaining({
                graphDiscovery: expect.objectContaining({
                    totalCount: 1,
                    items: [expect.objectContaining({ id: "graph-theme", type: "theme_chain" })],
                }),
            }),
        }));
    });

    it.each([
        ["maintenance_scan", "maintenanceScanSuggested", "PA can scan your vault"],
        ["quick_capture", "quickCaptureExplained", "Your thought is saved"],
    ] as const)("consumes %s onboarding only when acknowledged in Detail", async (kind, settingKey, message) => {
        const host = makeHost();
        host.settings.pagelet.proactiveHints = true;
        const update = persistPageletSettingUpdates(host);
        const orchestrator = new PageletOrchestrator(host);
        orchestrator.setOnboardingNudge(kind);
        await orchestrator.getCommandCallbacks().onOpenDetail();
        const reading = latestDetailReading(host.openPageletDetailView);
        expect(reading.getReadingControls().label).toContain(message);
        expect(update).not.toHaveBeenCalledWith(settingKey, true);

        reading.getReadingControls().actions?.find(action => action.label === "Got it")?.callback();
        expect(update).toHaveBeenCalledWith(settingKey, true);
        expect(orchestrator.hasActiveOnboardingNudge).toBe(false);
        expect(reading.getReadingControls().label).not.toContain(message);
        orchestrator.destroy();
    });

    it("keeps a pattern available in Detail without replaying a disabled cue", async () => {
        const host = makeHost();
        host.settings.pagelet.proactiveHints = true;
        const update = persistPageletSettingUpdates(host);
        const orchestrator = new PageletOrchestrator(host);
        const pet = makePetWorkProbe();
        (orchestrator as unknown as { petView: typeof pet }).petView = pet;
        const pattern: PatternDetectionResult = {
            generatedAt: "2026-07-05T12:01:00.000Z",
            totalCount: 1,
            patterns: [],
        };
        orchestrator.setPatternDetectionNudge(pattern);
        expect(pet.playNudgeCue).toHaveBeenCalledTimes(1);
        const commands = orchestrator.getCommandCallbacks();
        commands.onToggleProactiveHints();
        expect(pet.stateMachine.proactiveHintsEnabled).toBe(false);
        expect(update).toHaveBeenCalledWith("proactiveHints", false);
        expect(pet.cancelStaleNudgeCue).toHaveBeenLastCalledWith("");
        commands.onToggleProactiveHints();
        orchestrator.setPatternDetectionNudge(pattern);
        expect(pet.playNudgeCue).toHaveBeenCalledTimes(1);

        await commands.onOpenDetail();
        const reading = latestDetailReading(host.openPageletDetailView);
        const patternAction = () => reading.getReadingControls().actions?.find(action => action.label === "Cross-note patterns");
        patternAction()?.callback();
        expect(latestDetailPayload(host.openPageletDetailView).extra?.patternDetection).toEqual(pattern);
        expect(patternAction()).toBeUndefined();
        orchestrator.destroy();
    });
});

describe("PageletOrchestrator review Detail context flow", () => {

    it("opens the overview from reading controls without replacing the anchor or swallowing queue failures", async () => {
        const listReviewQueueItems = jest.fn((filter: { scopePaths?: readonly string[] } = {}) => {
            return filter.scopePaths?.includes("notes/current.md")
                ? [
                    makeReviewQueueItem(),
                    makeReviewQueueItem({ id: "rq-maintenance", type: "maintenance_proposal" }),
                    makeReviewQueueItem({ id: "rq-memory", type: "memory_candidate" }),
                ]
                : [];
        });
        const runDeepDiscover = jest.fn<NonNullable<PageletHost["runDeepDiscover"]>>();
        const host = makeHost({ listReviewQueueItems, runDeepDiscover });
        const orchestrator = new PageletOrchestrator(host);
        await orchestrator.getCommandCallbacks().onOpenDetail();
        const reading = latestDetailReading(host.openPageletDetailView);
        jest.mocked(host.app.workspace.getActiveFile).mockReturnValue(makeTFile("notes/other.md"));
        reading.getReadingControls().actions?.find(action => action.label === "Overview")?.callback();
        await flushAsyncWork();
        const overview = latestDetailPayload(host.openPageletDetailView);
        expect(overview.layoutType).toBe("review");
        expect(overview.sourcePath).toBeUndefined();
        expect(overview.reading).toBeUndefined();
        expect(runDeepDiscover).not.toHaveBeenCalled();

        expect(listReviewQueueItems).toHaveBeenCalledWith(expect.objectContaining({
            statuses: expect.arrayContaining(["suggested", "accepted", "edited", "snoozed", "failed"]),
            scopePaths: expect.arrayContaining(["notes/current.md"]),
        }));
        const extra = overview.extra;
        expect(extra?.contextPager).toMatchObject({
            summary: expect.objectContaining({ usedSourceCount: 1 }),
            usedSources: [expect.objectContaining({ path: "notes/current.md" })],
        });
        expect(extra).not.toHaveProperty("reviewQueue");
        expect(extra?.memoryGovernance?.routedItems?.map(item => item.id)).toEqual(["rq-current"]);
        expect(extra?.maintenanceReview?.routedItems?.map(item => item.id)).toEqual(["rq-maintenance"]);
        await expect(extra?.actions?.onReviewQueueItemDismiss?.("rq-current")).rejects.toThrow("not_configured");
    });

    it("binds the Detail discovery action to the overview anchor instead of the active file", async () => {
        const runDeepDiscover = jest.fn<NonNullable<PageletHost["runDeepDiscover"]>>(async () => ({
            status: "quiet",
            reason: "no-insight",
        } as const));
        const host = makeHost({ runDeepDiscover });
        const orchestrator = new PageletOrchestrator(host);
        await orchestrator.getCommandCallbacks().onOpenDetail();
        const reading = latestDetailReading(host.openPageletDetailView);
        reading.getReadingControls().actions?.find(action => action.label === "Overview")?.callback();
        await flushAsyncWork();
        const overview = latestDetailPayload(host.openPageletDetailView);
        jest.mocked(host.app.workspace.getActiveFile).mockReturnValue(makeTFile("notes/other.md"));

        await overview.extra?.actions?.onRunDiscovery?.();

        expect(runDeepDiscover).toHaveBeenCalledTimes(1);
        expect(runDeepDiscover).toHaveBeenCalledWith({
            path: "notes/current.md",
            triggerReason: "explicit",
            force: true,
            onDelivery: expect.any(Function),
        });
    });

    it("does not attach Context Pager state when the setting is disabled", async () => {
        const host = makeHost({
            settings: {
                ...makeHost().settings,
                contextPager: { enabled: false },
            },
        });
        const orchestrator = new PageletOrchestrator(host);
        const internals = orchestrator as unknown as {
            openOverviewDetail(anchorPath: string): Promise<void>;
        };

        await internals.openOverviewDetail(host.app.workspace.getActiveFile()!.path);

        expect(latestDetailPayload(host.openPageletDetailView).extra?.contextPager).toBeUndefined();
    });

    it("reports an excluded active Markdown note as a privacy boundary without using it", async () => {
        const activeFile = makeTFile("private/secret.md");
        const baseHost = makeHost();
        const workspace = {
            getActiveFile: jest.fn(() => activeFile),
        } as unknown as PageletHost["app"]["workspace"];
        const host = makeHost({
            app: {
                ...baseHost.app,
                workspace,
            } as unknown as PageletHost["app"],
            isPathAllowedForPagelet: jest.fn(() => false),
        });
        const orchestrator = new PageletOrchestrator(host);
        const internals = orchestrator as unknown as {
            openOverviewDetail(anchorPath: string): Promise<void>;
        };

        await internals.openOverviewDetail(host.app.workspace.getActiveFile()!.path);

        expect(latestDetailPayload(host.openPageletDetailView).extra?.contextPager).toMatchObject({
            summary: expect.objectContaining({
                usedSourceCount: 0,
                skippedSourceCount: 1,
            }),
            usedSources: [],
            skippedSources: [expect.objectContaining({
                path: "private/secret.md",
                reason: "privacy excluded",
            })],
        });
    });

    it("does not create a Context Pager outcome for an active non-Markdown file", async () => {
        const activeFile = makeTFile("assets/diagram.png");
        const baseHost = makeHost();
        const workspace = {
            getActiveFile: jest.fn(() => activeFile),
        } as unknown as PageletHost["app"]["workspace"];
        const host = makeHost({
            app: {
                ...baseHost.app,
                workspace,
            } as unknown as PageletHost["app"],
        });
        const orchestrator = new PageletOrchestrator(host);
        const internals = orchestrator as unknown as {
            openOverviewDetail(anchorPath: string): Promise<void>;
        };

        await internals.openOverviewDetail(host.app.workspace.getActiveFile()!.path);

        expect(latestDetailPayload(host.openPageletDetailView).extra?.contextPager).toBeUndefined();
    });

    it("saves Pagelet review notes without creating Review Queue work", async () => {
        const createReviewQueueItem = jest.fn(async (_input: unknown) => ({
            ok: true as const,
            value: makeReviewQueueItem(),
        }));
        const writeReviewNote = jest.fn(async () => ({ success: true as const, filePath: ".pagelet/current-review.md" }));
        const host = makeHost({
            createReviewQueueItem,
            writeReviewNote,
        });
        const orchestrator = new PageletOrchestrator(host);
        const save = (orchestrator as unknown as {
            saveFindingsAsReviewNote(findings: Array<{
                title: string;
                description: string;
                sourceFile?: string;
                sourceTitle?: string;
                suggestion?: {
                    source_id: string;
                    kind: string;
                    rationale: string;
                    proposed_action: string;
                    related_notes: string[];
                };
            }>, layout: "review"): Promise<void>;
        }).saveFindingsAsReviewNote.bind(orchestrator);

        await save([{
            title: "Clarify evidence",
            description: "Add evidence to the claim.",
            sourceFile: "notes/current.md",
            sourceTitle: "current",
            suggestion: {
                source_id: "seg-1",
                kind: "evidence",
                rationale: "The claim needs a citation.",
                proposed_action: "Add a citation after the claim.",
                related_notes: [],
            },
        }], "review");

        expect(writeReviewNote).toHaveBeenCalledTimes(1);
        expect(createReviewQueueItem).not.toHaveBeenCalled();
    });

});

describe("PageletOrchestrator Share Card gate", () => {
    type ShareCardFinding = Pick<PageletFinding, "title" | "description" | "sourceFile">;

    it("requires the overview anchor and keeps allowed related findings for both save and share", async () => {
        jest.mocked(ShareCardModal).mockClear();
        const writeReviewNote = jest.fn<PageletHost["writeReviewNote"]>().mockResolvedValue({ success: true });
        const host = makeHost({ writeReviewNote, isPathAllowedForPagelet: path => path !== "notes/private.md" });
        const orchestrator = new PageletOrchestrator(host);
        await orchestrator.getCommandCallbacks().onOpenDetail();
        const reading = latestDetailReading(host.openPageletDetailView);
        reading.getReadingControls().actions?.find(action => action.label === "Overview")?.callback();
        await flushAsyncWork();
        const actions = latestDetailPayload(host.openPageletDetailView).extra?.actions;
        const related = { title: "Related note", description: "Related details", sourceFile: "notes/other.md" };
        await actions?.onSaveAsReviewNote?.([related]);
        expect(writeReviewNote).not.toHaveBeenCalled();
        const findings = [
            { title: "The anchor", description: "Anchor details", sourceFile: reading.anchorPath },
            related,
            { title: "Excluded", description: "Private details", sourceFile: "notes/private.md" },
        ];
        await actions?.onSaveAsReviewNote?.(findings);
        actions?.onShareAsCard?.({ findings });
        expect(writeReviewNote).toHaveBeenCalledWith(expect.objectContaining({
            sources: ["[[notes/current.md]]", "[[notes/other.md]]"],
        }));
        expect(ShareCardModal).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
            content: "## The anchor\n\nAnchor details\n\n---\n\n## Related note\n\nRelated details",
        }));
    });

    it("rejects a stale request when the Detail has no shareable findings for its source", async () => {
        jest.mocked(ShareCardModal).mockClear();
        const orchestrator = new PageletOrchestrator(makeHost());
        const findings: ShareCardFinding[] = [{
            title: "Earlier result",
            description: "No longer visible while the review is pending or failed.",
            sourceFile: "notes/other.md",
        }];
        const internals = orchestrator as unknown as {
            shareDetailAsCard(findings: readonly ShareCardFinding[], sourcePath: string): Promise<void>;
        };

        await internals.shareDetailAsCard(findings, "notes/current.md");

        expect(ShareCardModal).not.toHaveBeenCalled();

        await internals.shareDetailAsCard([{
            ...findings[0],
            sourceFile: "notes/current.md",
        }], "notes/current.md");

        expect(ShareCardModal).toHaveBeenCalledTimes(1);
        expect(ShareCardModal).toHaveBeenLastCalledWith(
            expect.anything(),
            {
                content: "## Earlier result\n\nNo longer visible while the review is pending or failed.",
                source: "pagelet",
                sourceLabel: "PA Pagelet",
                resourceContext: { basePath: "notes/current.md" },
            },
        );
    });
});

describe("PageletOrchestrator LC-01 feature event lifecycle", () => {
    interface RecordedEventRef {
        id: string;
        source: "workspace" | "vault" | "metadata";
        event: string;
        callback: (...args: unknown[]) => void;
    }

    const originalDocument = (globalThis as { document?: unknown }).document;
    const originalHTMLElement = (globalThis as { HTMLElement?: unknown }).HTMLElement;
    beforeAll(() => {
        Object.defineProperty(globalThis, "HTMLElement", {
            configurable: true,
            value: class MockHTMLElement {},
        });
        Object.defineProperty(globalThis, "document", {
            configurable: true,
            value: {
                body: {},
                documentElement: {},
                querySelector: jest.fn(() => null),
                addEventListener: jest.fn(),
                removeEventListener: jest.fn(),
            },
        });
    });

    afterAll(() => {
        Object.defineProperty(globalThis, "document", {
            configurable: true,
            value: originalDocument,
        });
        Object.defineProperty(globalThis, "HTMLElement", {
            configurable: true,
            value: originalHTMLElement,
        });
    });

    function createLifecycleHarness() {
        const refs: RecordedEventRef[] = [];
        const featureScope = {};
        let featureScopeReleased = false;
        const registerEvent = jest.fn((ref: RecordedEventRef) => ref);
        const host = makeHost({
            registerEvent: registerEvent as never,
            runDeepDiscover: jest.fn(async () => undefined as never),
        });
        host.settings.pagelet.petVisible = false;
        host.settings.pagelet.backgroundDiscoveryEnabled = true;
        const mutableHost = host as unknown as {
            pageletFeatureScope: object;
            isFeatureScopeCurrent(scope: object): boolean;
        };
        mutableHost.pageletFeatureScope = featureScope;
        mutableHost.isFeatureScopeCurrent = (scope) => scope === featureScope && !featureScopeReleased;
        const record = (
            source: "workspace" | "vault" | "metadata",
            event: string,
            callback: (...args: unknown[]) => void,
        ) => {
            const ref: RecordedEventRef = {
                id: `${source}:${event}:${refs.length}`,
                source,
                event,
                callback,
            };
            refs.push(ref);
            return ref;
        };
        const activeFile = makeTFile("notes/current.md");
        const leafFor = (path: string) => ({
            view: {
                getViewType: () => "markdown",
                file: { path },
            },
        });
        const workspace = {
            containerEl: {},
            getActiveFile: jest.fn(() => activeFile),
            getActiveViewOfType: jest.fn(() => null),
            getMostRecentLeaf: jest.fn(() => null),
            on: jest.fn((event: string, callback: (...args: unknown[]) => void) => (
                record("workspace", event, callback)
            )),
        };
        const vault = {
            getMarkdownFiles: jest.fn(() => [activeFile]),
            cachedRead: jest.fn(async () => "Current note"),
            getAbstractFileByPath: jest.fn(() => activeFile),
            on: jest.fn((event: string, callback: (...args: unknown[]) => void) => (
                record("vault", event, callback)
            )),
        };
        (host as unknown as { app: PageletHost["app"] }).app = {
            workspace,
            vault,
            metadataCache: {
                getFileCache: jest.fn(() => null),
                on: jest.fn((event: string, callback: (...args: unknown[]) => void) => (
                    record("metadata", event, callback)
                )),
            },
        } as unknown as PageletHost["app"];

        return {
            host,
            refs,
            registerEvent,
            releaseFeatureScope: () => {
                featureScopeReleased = true;
            },
            workspace,
            vault,
            leafFor,
            createOrchestrator: () => new PageletOrchestrator(host),
        };
    }

    it("registers every feature event ref including create with its lifecycle owner", () => {
        const harness = createLifecycleHarness();
        const orchestrator = harness.createOrchestrator();
        orchestrator.initialize();
        expect(harness.refs.map(ref => ref.event)).toContain("create");
        expect(harness.registerEvent.mock.calls).toEqual(harness.refs.map(ref => [ref]));

        orchestrator.destroy();
    });

    it("lets only the current generation receive an event after off/on", () => {
        const first = createLifecycleHarness();
        const second = createLifecycleHarness();
        const firstOrchestrator = first.createOrchestrator();
        firstOrchestrator.initialize();
        firstOrchestrator.destroy();
        first.releaseFeatureScope();
        const secondOrchestrator = second.createOrchestrator();
        secondOrchestrator.initialize();

        const firstLeaf = first.refs.find(({ event }) => event === "active-leaf-change");
        const secondLeaf = second.refs.find(({ event }) => event === "active-leaf-change");
        expect(firstLeaf).toBeDefined();
        expect(secondLeaf).toBeDefined();

        firstLeaf?.callback(first.leafFor("notes/old-generation.md"));
        secondLeaf?.callback(second.leafFor("notes/new-generation.md"));

        expect((firstOrchestrator as unknown as { currentMarkdownAnchorPath: string | null })
            .currentMarkdownAnchorPath).toBeNull();
        expect((secondOrchestrator as unknown as { currentMarkdownAnchorPath: string | null })
            .currentMarkdownAnchorPath).toBe("notes/new-generation.md");
        secondOrchestrator.destroy();
    });

    it("rejects a queued modify callback on a destroyed old instance", async () => {
        jest.useFakeTimers();
        try {
            const harness = createLifecycleHarness();
            const orchestrator = harness.createOrchestrator();
        orchestrator.initialize();
        orchestrator.destroy();
        harness.releaseFeatureScope();

            const modify = harness.refs.find(({ event }) => event === "modify");
            modify?.callback(makeTFile("notes/queued.md"));

            await jest.advanceTimersByTimeAsync(10_000);
            expect(harness.host.runDeepDiscover).not.toHaveBeenCalled();
        } finally {
            jest.useRealTimers();
        }
    });

    it("keeps normal current-instance modify and insight invalidation events active", async () => {
        jest.useFakeTimers();
        try {
            const harness = createLifecycleHarness();
            const orchestrator = harness.createOrchestrator();
            orchestrator.initialize();
            const state = orchestrator as unknown as {
                acceptDeepDiscoverResult(result: PageletDeepDiscoverControllerResult, options: { path: string; proactive: boolean }): PageletAgentDeliveryCandidate;
            };
            const candidate = state.acceptDeepDiscoverResult(makeVerifiedDeepDiscoverResult("explicit", "notes/open.md"), {
                path: "notes/open.md", proactive: false,
            });
            jest.mocked(harness.host.app.workspace.getActiveFile).mockReturnValueOnce(makeTFile("notes/open.md"));
            await orchestrator.getCommandCallbacks().onOpenDetail();
            const openCount = jest.mocked(harness.host.openPageletDetailView).mock.calls.length;

            const modify = harness.refs.find(({ event }) => event === "modify");
            modify?.callback(makeTFile("notes/current.md"));
            await jest.advanceTimersByTimeAsync(5_000);
            expect(harness.host.runDeepDiscover).toHaveBeenCalledWith({
                path: "notes/current.md",
                triggerReason: "edit-idle",
                onDelivery: expect.any(Function),
            });

            const deleted = harness.refs.find(({ event }) => event === "delete");
            deleted?.callback(makeTFile("notes/open.md"));
            expect(candidate.staleStatus).toBe("stale");
            expect(jest.mocked(harness.host.openPageletDetailView)).toHaveBeenCalledTimes(openCount);
            orchestrator.destroy();
        } finally {
            jest.useRealTimers();
        }
    });

    it("clears retained reading when delayed metadata reveals a revoked source", async () => {
        const harness = createLifecycleHarness();
        const orchestrator = harness.createOrchestrator();
        orchestrator.initialize();
        try {
            const state = orchestrator as unknown as {
                acceptDeepDiscoverResult(result: PageletDeepDiscoverControllerResult, options: { path: string; proactive: boolean }): PageletAgentDeliveryCandidate;
                recentReadings: Map<string, { candidates: PageletAgentDeliveryCandidate[] }>;
            };
            const candidate = state.acceptDeepDiscoverResult(makeVerifiedDeepDiscoverResult("explicit", "notes/open.md"), {
                path: "notes/open.md", proactive: false,
            });
            jest.mocked(harness.host.app.workspace.getActiveFile).mockReturnValueOnce(makeTFile("notes/open.md"));
            await orchestrator.getCommandCallbacks().onOpenDetail();
            const openCount = jest.mocked(harness.host.openPageletDetailView).mock.calls.length;
            harness.host.validateDeepDiscoverInsight = jest.fn(async () => false);

            harness.refs.find(({ event }) => event === "modify")?.callback(makeTFile("notes/open.md"));
            await flushAsyncWork();
            expect(candidate.staleStatus).toBe("stale");
            expect(jest.mocked(harness.host.openPageletDetailView)).toHaveBeenCalledTimes(openCount);

            harness.host.isPathAllowedForPagelet = path => path !== "notes/open.md";
            harness.refs.find(({ source, event }) => source === "metadata" && event === "changed")
                ?.callback(makeTFile("notes/open.md"));
            expect(candidate.staleStatus).toBe("boundary-changed");
            expect(state.recentReadings.get("notes/open.md")?.candidates).toEqual([]);
            expect(jest.mocked(harness.host.openPageletDetailView)).toHaveBeenCalledTimes(openCount);
        } finally {
            orchestrator.destroy();
        }
    });

    it("rejects queued callbacks for every event entry on an old generation", async () => {
        jest.useFakeTimers();
        try {
            const harness = createLifecycleHarness();
            const orchestrator = harness.createOrchestrator();
            orchestrator.initialize();
            const state = orchestrator as unknown as {
                currentMarkdownAnchorPath: string | null;
            };
            harness.releaseFeatureScope();

            const eventFor = (name: string) => harness.refs.find(({ event }) => event === name);
            const callbacks = [
                eventFor("active-leaf-change"),
                eventFor("file-open"),
                eventFor("modify"),
                eventFor("delete"),
                eventFor("rename"),
            ];
            expect(callbacks.every(Boolean)).toBe(true);
            callbacks[0]?.callback(harness.leafFor("notes/old-leaf.md"));
            callbacks[1]?.callback();
            callbacks[2]?.callback(makeTFile("notes/old-modify.md"));
            callbacks[3]?.callback(makeTFile("notes/open.md"));
            callbacks[4]?.callback(makeTFile("notes/open-renamed.md"), "notes/open.md");
            await jest.advanceTimersByTimeAsync(10_000);

            expect(state.currentMarkdownAnchorPath).toBeNull();
            expect(harness.host.runDeepDiscover).not.toHaveBeenCalled();
            orchestrator.destroy();
        } finally {
            jest.useRealTimers();
        }
    });
});
