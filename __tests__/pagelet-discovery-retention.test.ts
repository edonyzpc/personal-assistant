import { describe, expect, it, jest } from "@jest/globals";
import { TFile } from "obsidian";

import {
    DeepDiscoverPluginIntegration,
    type DeepDiscoverPluginIntegrationDependencies,
} from "../src/pagelet/plugin-deep-discover";
import {
    PageletDeepDiscoverController,
    PageletDeepDiscoverScheduler,
    normalizePageletInsightBody,
    capturePageletAnchorSnapshot,
    capturePageletSourceMaterial,
    createPageletNativeModel,
    pageletAgentCollectionToDeliveryCandidates,
    sourceSnapshotIdentity,
} from "../src/pagelet/agent";
import type { AiServiceHost } from "../src/ai-services/AiServiceHost";
import { completeInputLineage } from "../src/ai-services/input-lineage";
import type {
    PageletAgentRunResult,
    PageletAgentRuntimeRunRequest,
    PageletAgentSourceMaterial,
    PageletAgentSourceSnapshot,
    PageletAnchorSnapshot,
} from "../src/pagelet/agent/types";

jest.mock("../src/pagelet/agent", () => {
    const actual = jest.requireActual<typeof import("../src/pagelet/agent")>(
        "../src/pagelet/agent",
    );
    return {
        ...actual,
        createPageletNativeModel: jest.fn(),
    };
});
const anchorPath = "notes/anchor.md";
const relatedPath = "notes/related.md";
const anchorContent = "# Anchor\n验证反馈后再发布";
const relatedContent = "# Related\n直接发布会放大风险";
const body = `\`${anchorPath}\` 与 \`${relatedPath}\` 的发布策略存在风险冲突。`;

function createHost() {
    const records = new Map<string, unknown>();
    const contents = new Map([
        [anchorPath, anchorContent],
        [relatedPath, relatedContent],
    ]);
    const files = new Map([...contents].map(([path, content]) => [path, Object.assign(new TFile(), {
        path, extension: "md", stat: { ctime: 10, mtime: 10, size: content.length },
    })]));
    const host = {
        settings: {
            aiProvider: "openai",
            providerPreset: "openai",
            baseURL: "https://api.openai.com/v1",
            chatModelName: "gpt-4o-mini",
            embeddingModelName: "text-embedding-3-small",
            policyModelName: "",
            webSearchEnabled: false,
            retrievalOptimizationFlags: { relaxedRecovery: false },
        },
        app: {
            workspace: { getActiveViewOfType: () => null, getMostRecentLeaf: () => null },
            vault: {
                getAbstractFileByPath: (path: string) => files.get(path),
                getMarkdownFiles: () => [...files.values()],
                cachedRead: async (file: { path: string }) => contents.get(file.path)!,
            },
            metadataCache: { getFileCache: () => null },
        },
        memorySearch: {
            ensureReadyForChat: async () => ({ decision: "use-memory" as const }),
            searchHybrid: async () => [],
        },
        getMemoryEvidenceEpoch: () => "reading-epoch",
        isDataBoundaryAllowedPath: () => true,
        log: jest.fn(),
    } as unknown as AiServiceHost;
    const dependencies: DeepDiscoverPluginIntegrationDependencies = {
        app: {
            vault: {
                getAbstractFileByPath: (path: string) => files.get(path),
            },
        },
        source: {
            isPageletProviderPathAllowed: jest.fn(() => true),
            isMemoryProviderPathAllowed: jest.fn(() => true),
            isPageletProviderSourceAllowedFile: jest.fn(() => true),
            captureLatestMemorySource: jest.fn(async () => null),
        },
        graph: {
            getMemoryGraphTopologyEpoch: jest.fn(() => "graph-epoch"),
            createMemoryGraphBoundarySnapshotSource: jest.fn(() => undefined),
            getResolvedOutgoingLinks: jest.fn(() => []),
            buildGraphDiscoveryBacklinkMap: jest.fn(() => new Map()),
        },
        getPolicySnapshot: () => ({
            pagelet: {
                excludedFolders: [],
                excludedTags: [],
                excludedPatterns: [],
                reviewsFolder: ".pagelet",
            },
            provider: "openai",
            providerPreset: "openai",
            endpoint: "https://api.openai.com/v1",
            webSearchEnabled: false,
            licenseTier: "free",
            platform: "desktop" as const,
            retrievalOptimizationFlags: {
                lexicalProfile: false,
                strictReranker: false,
                graphPpr: false,
                relaxedRecovery: false,
            },
            chatModel: "gpt-4o-mini",
            policyModel: "gpt-4o-mini",
            embeddingModel: "text-embedding-3-small",
            qwenThinkingEnabled: false,
            locale: "en" as const,
        }),
        getDataBoundaryFingerprint: () => "data_boundary:retention",
        createLiveHost: jest.fn(() => host),
        isRuntimeCurrent: () => true,
        isPageletEnabled: () => true,
        getBackgroundDiscoveryState: () => ({ enabled: true, epoch: 1 }),
        ensureAIConfigured: jest.fn(() => true),
        getAISetupIssue: jest.fn(() => null),
        getAPIToken: jest.fn(async () => "token"),
        getProviderCallAdmission: jest.fn(() => ({ admitStandardCall: jest.fn() } as never)),
        getCostTracker: jest.fn(() => ({ record: jest.fn() }) as never),
        acquirePageletTurnLease: jest.fn((() => ({})) as never),
        createRateLimitStorage: jest.fn(() => ({
            load: () => null,
            save: () => undefined,
        })),
        getVaultStorageScope: () => "retention-vault",
        getRateLimitStorageKey: jest.fn((scope: string | null) => `deep-discover:${scope}`),
        discoveryStorage: {
            read: async key => records.get(key),
            write: async (key, value) => { records.set(key, value); },
        },
        log: jest.fn(),
    };
    return { host, dependencies, records, contents };
}

function makeRun(
    anchor: PageletAnchorSnapshot,
    related: PageletAgentSourceMaterial,
): PageletAgentRunResult {
    const snapshots: PageletAgentSourceSnapshot[] = [
        sourceSnapshotIdentity(anchor),
        sourceSnapshotIdentity(related),
    ];
    return {
        loopResult: {
            status: "completed",
            transcript: [],
            committedFinalText: body,
            turns: [],
        },
        finalText: body,
        insightDrafts: [{
            body, origin: "terminal", declaredSourceIds: [anchor.path, related.path],
            inputEvidence: {
                lineage: completeInputLineage([
                    { kind: "vault", path: anchor.path, via: "pagelet" },
                    { kind: "vault", path: related.path, via: "note" },
                ]),
                sourceSnapshots: snapshots, sourceRecords: [], vaultObservations: [],
            },
        }],
        anchor,
        sourceSnapshots: snapshots,
        sourceTools: new Map([
            [anchor.path, new Set(["get_current_note_context"])],
            [related.path, new Set(["inspect_obsidian_note"])],
        ]),
        toolProvenance: [
            {
                toolName: "get_current_note_context",
                sourceRecords: [{
                    kind: "context-used",
                    dedupKey: anchor.path,
                    path: anchor.path,
                }],
                isError: false,
                promptText: anchor.content,
            },
            {
                toolName: "inspect_obsidian_note",
                sourceRecords: [{
                    kind: "context-used",
                    dedupKey: related.path,
                    path: related.path,
                }],
                isError: false,
                promptText: related.content,
            },
        ],
        webObservations: [],
        metrics: { modelTurns: 2, toolCalls: 2, wallTimeMs: 100 },
        runtimeCompletion: {
            loopStatus: "completed",
            endReason: "final_text_ready",
            diagnosticTypes: [],
            lastTurnStatus: null,
            providerStopReason: null,
            finalTextState: "candidate",
            citationCoverage: "complete",
            turnCount: 0,
            toolCallCount: 0,
            insightDraftCount: 1,
            emptyFinalAnswerRetryCount: 0,
        },
    };
}

async function setup() {
    const fixture = createHost();
    const { host, dependencies } = fixture;
    const owner = new DeepDiscoverPluginIntegration(dependencies);
    const anchor = await capturePageletAnchorSnapshot({ host, path: anchorPath });
    const related = await capturePageletSourceMaterial({ host, path: relatedPath });
    if (!anchor || !related) throw new Error("Expected real source snapshots");
    const run = jest.fn(async (_request: PageletAgentRuntimeRunRequest) => makeRun(anchor, related));
    owner.createScheduler = async (_identity, controllerEpoch) => new PageletDeepDiscoverScheduler({
        controller: new PageletDeepDiscoverController({
            runtime: { run },
            captureSnapshot: async () => anchor,
            captureSourceMaterial: async path => path === anchor.path ? anchor : path === related.path ? related : null,
            getPolicyIdentity: () => owner.getPolicyIdentity(),
            getEvidenceEpoch: () => dependencies.graph.getMemoryGraphTopologyEpoch(),
            controllerEpoch,
            isPathAllowed: () => true,
        }),
    });
    const start = () => owner.runPageletDeepDiscover({ path: anchorPath, triggerReason: "explicit", force: true });
    return { ...fixture, anchor, related, owner, run, start };
}

describe("Pagelet discovery retention", () => {
    it("restores a verified delivery and its reading state without starting AI after reload", async () => {
        const { owner, dependencies, start, contents, records } = await setup();
        const result = await start();
        if (result.status !== "verified") throw new Error(`Expected verified, received ${result.status}`);
        const selectedId = result.insight.insightId;
        const positions = { [selectedId]: { scrollTop: 90, sourcesExpanded: [true] } };
        owner.rememberDeepDiscoverReading(anchorPath, selectedId, positions);
        await new Promise<void>(resolve => { setImmediate(resolve); });
        owner.resetController();
        const saved = JSON.stringify([...records.values()]);
        expect(saved).not.toContain("验证反馈后再发布");
        expect(saved).not.toContain("直接发布会放大风险");
        expect(saved).not.toContain("promptText");
        expect(saved).not.toContain("toolProvenance");
        jest.clearAllMocks();

        const rebuilt = new DeepDiscoverPluginIntegration(dependencies);
        const read = await rebuilt.readDeepDiscover({ path: anchorPath });
        expect(read).toMatchObject({
            status: "cache-hit", readingState: { selectedId, positions },
            insight: { body, sources: expect.arrayContaining([
                expect.objectContaining({ path: anchorPath }), expect.objectContaining({ path: relatedPath }),
            ]) },
            insights: [expect.objectContaining({ body })],
        });
        if (read.status !== "cache-hit") throw new Error("Missing restored insight");
        expect(rebuilt.isCommitSealCurrent(read.commitSeal, read.collection)).toBe(true);
        const identity = pageletAgentCollectionToDeliveryCandidates(read.collection, "en")[0].pageletAgent.validationIdentity;
        await expect(rebuilt.validateInsight(identity)).resolves.toBe(true);
        const policySnapshot = dependencies.getPolicySnapshot();
        dependencies.getPolicySnapshot = () => ({ ...policySnapshot, chatModel: "gpt-4o" });
        await expect(rebuilt.readDeepDiscover({ path: anchorPath })).resolves.toMatchObject({
            status: "cache-hit", insight: { body },
            insights: [expect.objectContaining({ body })],
            readingState: { selectedId, positions },
        });
        await expect(rebuilt.validateInsight(identity, undefined, "reading")).resolves.toBe(true);
        await expect(rebuilt.validateInsight(identity)).resolves.toBe(false);
        dependencies.getPolicySnapshot = () => policySnapshot;
        expect(createPageletNativeModel).not.toHaveBeenCalled();
        expect(dependencies.getAPIToken).not.toHaveBeenCalled();
        expect(dependencies.ensureAIConfigured).not.toHaveBeenCalled();
        expect(dependencies.getAISetupIssue).not.toHaveBeenCalled();
        expect(dependencies.getProviderCallAdmission).not.toHaveBeenCalled();
        expect(dependencies.acquirePageletTurnLease).not.toHaveBeenCalled();
        expect(dependencies.getCostTracker).not.toHaveBeenCalled();
        expect(dependencies.createRateLimitStorage).not.toHaveBeenCalled();

        dependencies.getVaultStorageScope = () => "other-vault";
        await expect(rebuilt.readDeepDiscover({ path: anchorPath })).resolves.toMatchObject({ status: "empty" });
        dependencies.getVaultStorageScope = () => "retention-vault";
        dependencies.source.isMemoryProviderPathAllowed = path => path !== relatedPath;
        await expect(rebuilt.readDeepDiscover({ path: anchorPath })).resolves.toMatchObject({ status: "stale" });
        dependencies.source.isMemoryProviderPathAllowed = () => true;
        contents.set(relatedPath, "Changed without changing timestamps");
        await expect(rebuilt.validateInsight(identity)).resolves.toBe(false);
        await expect(rebuilt.readDeepDiscover({ path: anchorPath })).resolves.toMatchObject({ status: "stale" });
        contents.set(relatedPath, relatedContent);
        const stored = [...records.values()][0] as { insights: Array<{ body: string }> };
        stored.insights[0].body += " ";
        await expect(new DeepDiscoverPluginIntegration(dependencies).readDeepDiscover({ path: anchorPath }))
            .resolves.toMatchObject({ status: "stale" });
    });

    it("joins a running automatic owner without another runtime pass or terminal identity", async () => {
        const { owner, run, anchor, related, start } = await setup();
        const scheduler = (await owner.getOrCreateScheduler())!;
        let release!: () => void;
        const wait = new Promise<void>(resolve => { release = resolve; });
        let enter!: () => void;
        const entered = new Promise<void>(resolve => { enter = resolve; });
        run.mockImplementationOnce(async () => { enter(); await wait; return makeRun(anchor, related); });
        const queued = new Promise<void>(resolve => {
            scheduler.subscribeActivity(path => { if (scheduler.getActivity(path).phase === "queued") resolve(); });
        });
        const automatic = owner.runPageletDeepDiscover({ path: anchorPath, triggerReason: "open-changed-note" });
        await queued;
        const flush = scheduler.flush(anchorPath);
        await entered;
        const activity = owner.getDeepDiscoverActivity(anchorPath);
        const manual = start();
        try {
            await new Promise<void>(resolve => { setImmediate(resolve); });
            expect(owner.getDeepDiscoverActivity(anchorPath)).toEqual(activity);
        } finally {
            release();
        }
        const [first, joined] = await Promise.all([automatic, manual, flush]);
        expect(first).toMatchObject({ status: "verified", requestId: activity.requestId });
        expect(joined).toBe(first);
        expect(owner.getDeepDiscoverActivity(anchorPath)).toMatchObject({
            phase: "idle", requestId: activity.requestId, terminal: { status: "verified" },
        });
        expect(run).toHaveBeenCalledTimes(1);
        owner.resetController();
    });

    it("does not queue another paid run behind a manual snapshot that is still preparing", async () => {
        const { owner, anchor, start, run } = await setup();
        const scheduler = (await owner.getOrCreateScheduler())!;
        let resume!: () => void;
        const paused = new Promise<void>(resolve => { resume = resolve; });
        jest.spyOn(owner, "captureAnchorSnapshot").mockResolvedValue(anchor)
            .mockImplementationOnce(async () => { await paused; return anchor; });
        const manual = start();
        const id = owner.getDeepDiscoverActivity(anchorPath).requestId!;
        const background = owner.runPageletDeepDiscover({ path: anchorPath, triggerReason: "leave-note" });
        await new Promise<void>(resolve => { setImmediate(resolve); });
        expect(owner.stopDeepDiscover(anchorPath, id)).toBe(true);
        resume();
        await manual;
        await scheduler.flush(anchorPath);
        await background;
        expect(run).not.toHaveBeenCalled();
        owner.resetController();
    });

    it("honors a stop while a manual click is still matching the running background snapshot", async () => {
        const { owner, anchor, related, run, start } = await setup();
        const scheduler = (await owner.getOrCreateScheduler())!;
        let release!: () => void;
        const wait = new Promise<void>(resolve => { release = resolve; });
        let enter!: () => void;
        const entered = new Promise<void>(resolve => { enter = resolve; });
        run.mockImplementationOnce(async () => { enter(); await wait; return makeRun(anchor, related); });
        scheduler.subscribeActivity(path => {
            if (scheduler.getActivity(path).phase === "queued") void scheduler.flush(path);
        });
        const automatic = owner.runPageletDeepDiscover({ path: anchorPath, triggerReason: "open-changed-note" });
        await entered;
        jest.spyOn(owner, "captureAnchorSnapshot").mockImplementationOnce(async () => { await wait; return anchor; });
        const manual = start();
        expect(owner.stopDeepDiscover(anchorPath, owner.getDeepDiscoverActivity(anchorPath).requestId!)).toBe(true);
        release();
        await automatic;
        await expect(manual).resolves.toMatchObject({ status: "quiet", reason: "stopped" });
        expect(run).toHaveBeenCalledTimes(1);
        owner.resetController();
    });

    it("keeps every coalesced background waiter behind the owner's evidence check", async () => {
        const { owner, run, anchor, related, records } = await setup();
        const scheduler = (await owner.getOrCreateScheduler())!;
        run.mockImplementationOnce(async () => {
            const result = makeRun(anchor, related);
            result.insightDrafts = result.insightDrafts!.map(item => ({ ...item, inputEvidence: undefined }));
            return result;
        });
        const queued = new Promise<void>(resolve => {
            let count = 0;
            scheduler.subscribeActivity(path => {
                if (scheduler.getActivity(path).phase === "queued" && ++count === 2) resolve();
            });
        });
        const first = owner.runPageletDeepDiscover({ path: anchorPath, triggerReason: "leave-note" });
        const second = owner.runPageletDeepDiscover({ path: anchorPath, triggerReason: "edit-idle" });
        await queued;
        await scheduler.flush(anchorPath);
        await expect(Promise.all([first, second])).resolves.toMatchObject([
            { status: "stale", reason: "source-changed" },
            { status: "stale", reason: "source-changed" },
        ]);
        expect(run).toHaveBeenCalledTimes(1);
        expect(records.size).toBe(0);
        owner.resetController();
    });

    it("reuses only a complete and fully revalidated delivery for automatic work after reload", async () => {
        const { owner, start, dependencies, run } = await setup();
        await start();
        await expect(owner.runPageletDeepDiscover({ path: anchorPath, triggerReason: "open-changed-note" }))
            .resolves.toMatchObject({ status: "cache-hit", insight: { body } });
        const rebuilt = new DeepDiscoverPluginIntegration(dependencies);
        await expect(rebuilt.runPageletDeepDiscover({ path: anchorPath, triggerReason: "open-changed-note" }))
            .resolves.toMatchObject({ status: "cache-hit", insight: { body } });
        expect(dependencies.getProviderCallAdmission).not.toHaveBeenCalled();
        await expect(start()).resolves.toMatchObject({ status: "verified" });
        expect(run).toHaveBeenCalledTimes(2);
        owner.resetController();
    });

    it("retains a run-notes metadata zero-hit dependency across reload and epoch changes", async () => {
        const { owner, start, run, anchor, related, dependencies } = await setup();
        run.mockImplementationOnce(async () => {
            const result = makeRun(anchor, related);
            const first = result.insightDrafts![0];
            const proof = first.inputEvidence!;
            result.insightDrafts = [first, {
                ...first, body: body + " 另一份洞察。",
                inputEvidence: {
                    ...proof,
                    lineage: completeInputLineage([...proof.lineage.dependencies,
                        { kind: "run-notes-observation", owner: "vault", sourceEpoch: "graph-epoch", runId: "test" }]),
                },
            }];
            return result;
        });
        const result = await start();
        if (result.status !== "verified") throw new Error("Expected two verified discoveries");
        expect(result.insights).toHaveLength(2);
        const selected = result.insights[1];
        const positions = { [selected.insightId]: { scrollTop: 120, sourcesExpanded: [true] } };
        owner.rememberDeepDiscoverReading(anchorPath, selected.insightId, positions);
        await new Promise<void>(resolve => { setImmediate(resolve); });
        const current = await owner.readDeepDiscover({ path: anchorPath });
        expect(current.status === "cache-hit" && current.insights).toHaveLength(2);
        const rebuilt = new DeepDiscoverPluginIntegration(dependencies);
        const read = await rebuilt.readDeepDiscover({ path: anchorPath });
        expect(read).toMatchObject({
            status: "cache-hit", insights: [{ body }, { body: selected.body }],
            readingState: { selectedId: selected.insightId, positions },
        });
        if (read.status !== "cache-hit") throw new Error("Expected both insights after reload");
        expect(read.collection.collectionId).toBe(result.collection.collectionId);
        expect(rebuilt.isCommitSealCurrent(read.commitSeal, read.collection)).toBe(true);
        dependencies.graph.getMemoryGraphTopologyEpoch = () => "other-epoch";
        await expect(owner.readDeepDiscover({ path: anchorPath })).resolves.toMatchObject({
            status: "cache-hit", insights: [{ body }, { body: selected.body }],
            readingState: { selectedId: selected.insightId, positions },
        });
        const candidate = pageletAgentCollectionToDeliveryCandidates(read.collection, "en")[1];
        await expect(rebuilt.validateInsight(
            candidate.pageletAgent.validationIdentity, undefined, "reading",
        )).resolves.toBe(true);
        await expect(rebuilt.validateInsight(candidate.pageletAgent.validationIdentity)).resolves.toBe(false);
        const scheduler = (await owner.getOrCreateScheduler())!;
        scheduler.subscribeActivity(path => {
            if (scheduler.getActivity(path).phase === "queued") void scheduler.flush(path);
        });
        await expect(owner.runPageletDeepDiscover({ path: anchorPath, triggerReason: "leave-note" }))
            .resolves.toMatchObject({ status: "verified", insights: [{ body }] });
        expect(run).toHaveBeenCalledTimes(2);
        owner.resetController();
    });

    it("retries a failed cold read without replacing an existing delivery with an empty stop marker", async () => {
        const { owner, start, dependencies, records } = await setup();
        await start();
        const original = [...records.values()][0];
        const storage = dependencies.discoveryStorage!;
        const read = storage.read;
        storage.read = async () => { throw new Error("temporarily unavailable"); };
        const rebuilt = new DeepDiscoverPluginIntegration(dependencies);
        const pending = rebuilt.runPageletDeepDiscover({ path: anchorPath, triggerReason: "explicit", force: true });
        const { requestId } = rebuilt.getDeepDiscoverActivity(anchorPath);
        expect(rebuilt.stopDeepDiscover(anchorPath, requestId!)).toBe(true);
        await expect(pending).resolves.toMatchObject({ status: "quiet", reason: "stopped" });
        expect([...records.values()][0]).toBe(original);
        storage.read = read;
        await expect(rebuilt.readDeepDiscover({ path: anchorPath })).resolves.toMatchObject({
            status: "cache-hit", insight: { body }, readingState: { stopped: true },
        });
        owner.resetController();
    });

    it("retains a staged delivery on stop, blocks the unchanged automatic retry and allows an explicit run", async () => {
        const { owner, dependencies, anchor, related, run, start } = await setup();
        const received = jest.fn();
        let selected = "";
        const remember = (scrollTop: number) => owner.rememberDeepDiscoverReading(anchorPath, selected, {
            [selected]: { scrollTop, sourcesExpanded: [true] },
        });
        run.mockImplementationOnce(async request => {
            const result = makeRun(anchor, related);
            const stage = result.insightDrafts![0];
            const finish = request.beginStageValidation?.();
            await request.onStage?.({
                ...stage, origin: "staged", webObservations: [], metrics: result.metrics,
                quality: {
                    accepted: true, body, normalizedBody: normalizePageletInsightBody(body),
                    sources: result.sourceSnapshots, sourceRefs: result.sourceSnapshots.map(({ path }) => ({ path })),
                },
            });
            finish?.();
            return result;
        });
        const result = await owner.runPageletDeepDiscover({
            path: anchorPath, triggerReason: "explicit", force: true,
            onDelivery: delivered => {
                received(delivered.status);
                if (delivered.status !== "verified") return;
                selected = delivered.insight.insightId;
                remember(10);
                remember(20);
                expect(owner.stopDeepDiscover(anchorPath, "other-request")).toBe(false);
                expect(owner.stopDeepDiscover(anchorPath, delivered.requestId!)).toBe(true);
            },
        });
        expect(received).toHaveBeenCalledWith("verified");
        expect(result).toMatchObject({ status: "quiet", reason: "stopped" });
        remember(90);
        owner.resetController();
        await new Promise<void>(resolve => { setImmediate(resolve); });
        const rebuilt = new DeepDiscoverPluginIntegration(dependencies);
        await expect(rebuilt.readDeepDiscover({ path: anchorPath })).resolves.toMatchObject({
            status: "cache-hit", insight: { body },
            readingState: { stopped: true, positions: { [selected]: { scrollTop: 90 } } },
        });
        await expect(rebuilt.runPageletDeepDiscover({ path: anchorPath, triggerReason: "leave-note" }))
            .resolves.toMatchObject({ status: "quiet", reason: "stopped" });
        await expect(start()).resolves.toMatchObject({ status: "verified" });
        expect(run).toHaveBeenCalledTimes(2);
        owner.resetController();
    });

    it("does not clobber a previous delivery when stopped during preparation, or deliver across a reset", async () => {
        const { owner, start, run, dependencies } = await setup();
        await start();
        const pending = start();
        const { requestId } = owner.getDeepDiscoverActivity(anchorPath);
        expect(owner.stopDeepDiscover(anchorPath, requestId!)).toBe(true);
        await expect(pending).resolves.toMatchObject({ status: "quiet", reason: "stopped" });
        expect(run).toHaveBeenCalledTimes(1);
        const rebuilt = new DeepDiscoverPluginIntegration(dependencies);
        await expect(rebuilt.readDeepDiscover({ path: anchorPath })).resolves.toMatchObject({
            status: "cache-hit", insight: { body },
        });
        const stale = rebuilt.readDeepDiscover({ path: anchorPath });
        rebuilt.resetController();
        await expect(stale).resolves.toMatchObject({ status: "stale" });
        owner.resetController();
    });

    it("keeps live reading available and signals when a write could not be persisted", async () => {
        const { owner, start, dependencies } = await setup();
        dependencies.discoveryStorage!.write = async () => { throw new Error("storage full"); };
        await expect(start()).resolves.toMatchObject({ status: "verified" });
        expect(owner.getDeepDiscoverActivity(anchorPath)).toMatchObject({ retentionFailed: true });
        await expect(owner.readDeepDiscover({ path: anchorPath })).resolves.toMatchObject({ status: "cache-hit" });
        owner.resetController();
    });
});
