import { describe, expect, it, jest } from "@jest/globals";

import {
    DeepDiscoverPluginIntegration,
    type DeepDiscoverPluginIntegrationDependencies,
} from "../src/pagelet/plugin-deep-discover";
import { PageletDeepDiscoverScheduler } from "../src/pagelet/agent/pagelet-deep-discover-scheduler";
import type {
    PageletDeepDiscoverControllerRequest,
    PageletDeepDiscoverControllerResult,
} from "../src/pagelet/agent";

jest.mock("../src/pagelet/agent", () => {
    const actual = jest.requireActual<typeof import("../src/pagelet/agent")>("../src/pagelet/agent");
    return {
        ...actual,
        createPageletAgentRuntime: jest.fn(() => ({ runtime: "synthetic" })),
        PageletDeepDiscoverController: jest.fn(() => ({ controller: "synthetic" })),
    };
});

import {
    capturePageletAnchorSnapshot,
    createPageletAgentCacheIdentity,
    createPageletAgentRuntime,
    createPageletInsightId,
    hashPageletAgentCacheIdentity,
    normalizePageletInsightBody,
    normalizePageletInsightClaim,
    PageletDeepDiscoverController,
    type PageletAgentValidationIdentity,
    type PageletDiscoveryTimingSnapshot,
} from "../src/pagelet/agent";
import { completeInputLineage } from "../src/ai-services/input-lineage";
import { getMemorySearchInvocation } from "../src/ai-services/memory-search-tool";
import type { AiServiceHost } from "../src/ai-services/AiServiceHost";

type OwnerState = {
    rateLimiter: unknown;
    smokeEvidence: { clear: jest.Mock };
    scheduler: PageletDeepDiscoverScheduler | null;
    controllerPolicyIdentitySnapshot: string | null;
    initialization: Promise<PageletDeepDiscoverScheduler | null> | null;
    initializationIdentity: string | null;
    controllerEpoch: number;
};

const settleMicrotasks = async (): Promise<void> => {
    for (let index = 0; index < 8; index += 1) await Promise.resolve();
};

const createDependencies = () => {
    const dependencies: DeepDiscoverPluginIntegrationDependencies = {
        app: {
            vault: { getAbstractFileByPath: jest.fn(() => null) },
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
        getDataBoundaryFingerprint: () => "data_boundary:test",
        createLiveHost: jest.fn(() => ({}) as never),
        isRuntimeCurrent: () => true,
        isPageletEnabled: () => true,
        getBackgroundDiscoveryState: () => ({ enabled: true, epoch: 1 }),
        ensureAIConfigured: jest.fn(() => true),
        getAISetupIssue: () => null,
        getAPIToken: jest.fn(async () => "token"),
        getProviderCallAdmission: jest.fn(() => ({} as never)),
        getCostTracker: jest.fn(() => ({ record: jest.fn() }) as never),
        acquirePageletTurnLease: jest.fn((() => ({})) as never),
        createRateLimitStorage: jest.fn((_vaultStorageScope: string | null) => ({
            load: () => null,
            save: () => undefined,
        })),
        getVaultStorageScope: () => "test-vault",
        getRateLimitStorageKey: jest.fn((scope: string | null) => `deep-discover:${scope}`),
        log: jest.fn(),
    };
    return dependencies;
};

describe("DeepDiscoverPluginIntegration ownership", () => {
    it("validates uncited authoring sources without AI setup and rejects missing proof or a reset owner", async () => {
        const dependencies = createDependencies();
        const contents = new Map([
            ['notes/a.md', '# A\nCurrent anchor'],
            ['notes/b.md', '# B\nRead during discovery but not cited'],
        ]);
        const files = new Map([...contents].map(([path, content]) => [path, {
            path, stat: { mtime: 1, size: content.length },
        }]));
        const host = {
            app: { vault: {
                getAbstractFileByPath: (path: string) => files.get(path),
                cachedRead: async (file: { path: string }) => contents.get(file.path)!,
            } },
            isDataBoundaryAllowedPath: () => true,
            getMemoryEvidenceEpoch: () => 'chat-evidence-epoch',
        } as unknown as AiServiceHost;
        dependencies.createLiveHost = jest.fn(() => host);
        dependencies.getAISetupIssue = jest.fn(() => 'not configured');
        const owner = new DeepDiscoverPluginIntegration(dependencies);
        const state = owner as unknown as OwnerState;
        const validateInsight = jest.fn<PageletDeepDiscoverScheduler['validateInsight']>(async () => true);
        state.scheduler = { validateInsight, dispose: jest.fn() } as unknown as PageletDeepDiscoverScheduler;
        state.controllerPolicyIdentitySnapshot = owner.getPolicyIdentityKey();
        const anchor = await capturePageletAnchorSnapshot({ host, path: 'notes/a.md' });
        const other = await capturePageletAnchorSnapshot({ host, path: 'notes/b.md' });
        if (!anchor || !other) throw new Error('Expected real source snapshots');
        const cacheIdentity = createPageletAgentCacheIdentity({ anchor, sources: [anchor], policyIdentity: owner.getPolicyIdentity() });
        const body = '`notes/a.md` has a completed finding.';
        const normalizedBody = normalizePageletInsightBody(body);
        const normalizedClaim = normalizePageletInsightClaim(body);
        const identity: PageletAgentValidationIdentity = {
            cacheIdentity,
            cacheIdentityHash: hashPageletAgentCacheIdentity(cacheIdentity),
            insightId: createPageletInsightId({ anchor, sources: [anchor], normalizedBody, normalizedClaim }),
            normalizedBody,
            normalizedClaim,
            preparedAt: 1,
            webObservations: [],
            inputEvidence: {
                lineage: completeInputLineage([
                    { kind: 'vault', path: anchor.path, via: 'pagelet' },
                    { kind: 'vault', path: other.path, via: 'note' },
                    { kind: 'run-notes-observation', runId: 'pagelet-run', owner: 'vault', sourceEpoch: 'graph-epoch' },
                ]),
                sourceSnapshots: [anchor, other],
                sourceRecords: [],
                vaultObservations: [],
            },
        };

        await expect(owner.validateInsight(identity)).resolves.toBe(true);
        await expect(owner.validateInsight({ ...identity, inputEvidence: undefined })).resolves.toBe(false);
        contents.set(other.path, '# B\nChanged after authoring');
        files.get(other.path)!.stat.mtime += 1;
        await expect(owner.validateInsight(identity)).resolves.toBe(false);
        validateInsight.mockImplementationOnce(async () => { owner.resetController(); return true; });
        await expect(owner.validateInsight(identity)).resolves.toBe(false);
        expect(dependencies.ensureAIConfigured).not.toHaveBeenCalled();
        expect(dependencies.getAISetupIssue).not.toHaveBeenCalled();
        expect(dependencies.getAPIToken).not.toHaveBeenCalled();
        expect(dependencies.getProviderCallAdmission).not.toHaveBeenCalled();
    });

    it("keeps cold reading provider-free even when AI is unavailable", async () => {
        const dependencies = createDependencies();
        dependencies.getAISetupIssue = jest.fn(() => 'not configured');
        const owner = new DeepDiscoverPluginIntegration(dependencies);
        await expect(owner.readDeepDiscover({ path: 'notes/a.md' }))
            .resolves.toEqual({ status: 'empty', reason: 'not-initialized' });
        expect(owner.getDeepDiscoverActivity('notes/a.md')).toEqual({ phase: 'idle', requestId: null });
        expect(dependencies.ensureAIConfigured).not.toHaveBeenCalled();
        expect(dependencies.getAISetupIssue).not.toHaveBeenCalled();
        expect(dependencies.createLiveHost).not.toHaveBeenCalled();
        expect(dependencies.getProviderCallAdmission).not.toHaveBeenCalled();
        expect(dependencies.createRateLimitStorage).not.toHaveBeenCalled();
    });

    it("returns unavailable when a cold read path is rejected", async () => {
        const dependencies = createDependencies();
        dependencies.source.isMemoryProviderPathAllowed = jest.fn(() => false);
        const owner = new DeepDiscoverPluginIntegration(dependencies);

        await expect(owner.readDeepDiscover({ path: 'notes/a.md' }))
            .resolves.toEqual({ status: 'unavailable', reason: 'not-initialized' });
        expect(dependencies.ensureAIConfigured).not.toHaveBeenCalled();
        expect(dependencies.createLiveHost).not.toHaveBeenCalled();
    });

    it("preserves an existing scheduler's real cache-read failure", async () => {
        const dependencies = createDependencies();
        const owner = new DeepDiscoverPluginIntegration(dependencies);
        const state = owner as unknown as OwnerState;
        const readCachedCollection = jest.fn<PageletDeepDiscoverScheduler['readCachedCollection']>(
            async () => ({ status: 'unavailable', reason: 'cache-unavailable' }),
        );
        state.scheduler = { readCachedCollection, dispose: jest.fn() } as unknown as PageletDeepDiscoverScheduler;
        state.controllerPolicyIdentitySnapshot = owner.getPolicyIdentityKey();

        await expect(owner.readDeepDiscover({ path: 'notes/a.md' }))
            .resolves.toEqual({ status: 'unavailable', reason: 'cache-unavailable' });
        expect(readCachedCollection).toHaveBeenCalledWith('notes/a.md', undefined);
    });

    it("does not publish an existing-scheduler read after its controller was reset", async () => {
        const dependencies = createDependencies();
        const owner = new DeepDiscoverPluginIntegration(dependencies);
        const state = owner as unknown as OwnerState;
        let finish!: (value: { status: 'empty' }) => void;
        const readCachedCollection = jest.fn<PageletDeepDiscoverScheduler['readCachedCollection']>(
            () => new Promise<{ status: 'empty' }>(resolve => { finish = resolve; }),
        );
        const dispose = jest.fn();
        state.scheduler = { readCachedCollection, dispose } as unknown as PageletDeepDiscoverScheduler;
        state.controllerPolicyIdentitySnapshot = owner.getPolicyIdentityKey();
        const read = owner.readDeepDiscover({ path: 'notes/a.md' });
        await settleMicrotasks();
        expect(readCachedCollection).toHaveBeenCalledWith('notes/a.md', undefined);
        owner.resetController();
        finish({ status: 'empty' });
        await expect(read).resolves.toEqual({ status: 'stale', reason: 'reading-context-changed' });
        expect(dispose).toHaveBeenCalledTimes(1);
        expect(dependencies.ensureAIConfigured).not.toHaveBeenCalled();
        expect(dependencies.createLiveHost).not.toHaveBeenCalled();
    });

    it("constructs without initializing a scheduler, model host, limiter, or provider call", () => {
        const dependencies = createDependencies();
        const owner = new DeepDiscoverPluginIntegration(dependencies);
        const state = owner as unknown as OwnerState;

        expect(state.scheduler).toBeNull();
        expect(state.rateLimiter).toBeNull();
        expect(state.controllerPolicyIdentitySnapshot).toBeNull();
        expect(dependencies.createLiveHost).not.toHaveBeenCalled();
        expect(dependencies.getProviderCallAdmission).not.toHaveBeenCalled();
        expect(dependencies.getCostTracker).not.toHaveBeenCalled();
    });

    it("passes structured Memory temporal input through its production callback to the Memory boundary", async () => {
        const dependencies = createDependencies();
        let runtimeDependencies: Parameters<typeof createPageletAgentRuntime>[0] | undefined;
        (createPageletAgentRuntime as jest.Mock).mockImplementationOnce((...args: unknown[]) => {
            runtimeDependencies = args[0] as Parameters<typeof createPageletAgentRuntime>[0];
            return { runtime: "synthetic" };
        });
        const boundaryInvocations: unknown[] = [];
        const searchHybrid = jest.fn(async (...args: unknown[]) => {
            const signal = (args[1] as { signal?: AbortSignal } | undefined)?.signal;
            boundaryInvocations.push(getMemorySearchInvocation(signal));
            return [];
        });
        const liveHost = {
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
                vault: { getAbstractFileByPath: () => null, getMarkdownFiles: () => [] },
                metadataCache: { getFileCache: () => null },
            },
            memorySearch: {
                ensureReadyForChat: jest.fn(async () => ({ decision: "use-memory" as const })),
                searchHybrid,
            },
            getMemoryEvidenceEpoch: () => "pagelet-test-epoch",
            log: jest.fn(),
        } as unknown as AiServiceHost;
        dependencies.createLiveHost = jest.fn(() => liveHost);
        const owner = new DeepDiscoverPluginIntegration(dependencies);

        await owner.createScheduler(owner.getPolicyIdentityKey(), 0);
        expect(runtimeDependencies).toBeDefined();
        const explicit = new AbortController();
        const omitted = new AbortController();
        await runtimeDependencies!.executeMemorySearch(
            { query: "不要限定最近30天的项目记录", temporal: "none" },
            { host: liveHost, signal: explicit.signal },
        );
        await runtimeDependencies!.executeMemorySearch(
            { query: "project records" },
            { host: liveHost, signal: omitted.signal },
        );

        expect(searchHybrid).toHaveBeenCalledTimes(2);
        expect(liveHost.memorySearch.ensureReadyForChat).toHaveBeenCalledWith(
            "project records", omitted.signal, omitted.signal, { existingOnly: true },
        );
        expect(boundaryInvocations[0]).toMatchObject({
            mode: "standard",
            temporalIntent: "none",
        });
        expect(boundaryInvocations[1]).toMatchObject({ mode: "standard" });
        expect(boundaryInvocations[1]).not.toHaveProperty("temporalIntent");
    });

    it("deduplicates initialization by the current policy identity", async () => {
        const owner = new DeepDiscoverPluginIntegration(createDependencies());
        let resolveFirst!: (scheduler: PageletDeepDiscoverScheduler | null) => void;
        const firstScheduler = { setAutomaticEnabled: jest.fn() } as unknown as PageletDeepDiscoverScheduler;
        owner.createScheduler = jest.fn(() => new Promise<PageletDeepDiscoverScheduler | null>((resolve) => {
            resolveFirst = resolve;
        }));

        const first = owner.getOrCreateScheduler();
        const second = owner.getOrCreateScheduler();
        resolveFirst(firstScheduler);
        await expect(first).resolves.toBe(firstScheduler);
        await expect(second).resolves.toBe(firstScheduler);
        expect(owner.createScheduler).toHaveBeenCalledTimes(1);
    });

    it("invalidates and disposes a late initializer after reset without replacing a newer scheduler", async () => {
        const owner = new DeepDiscoverPluginIntegration(createDependencies());
        let resolveOld!: (scheduler: PageletDeepDiscoverScheduler | null) => void;
        const oldScheduler = { dispose: jest.fn() } as unknown as PageletDeepDiscoverScheduler;
        owner.createScheduler = jest.fn(() => new Promise<PageletDeepDiscoverScheduler | null>((resolve) => {
            resolveOld = resolve;
        }));
        const oldInitialization = owner.getOrCreateScheduler();

        owner.resetForFeatureDisable();
        resolveOld(oldScheduler);
        await expect(oldInitialization).resolves.toBeNull();
        expect(oldScheduler.dispose).toHaveBeenCalledTimes(1);
        expect((owner as unknown as OwnerState).scheduler).toBeNull();

        const newScheduler = { setAutomaticEnabled: jest.fn() } as unknown as PageletDeepDiscoverScheduler;
        owner.createScheduler = jest.fn(async () => newScheduler);
        await expect(owner.getOrCreateScheduler()).resolves.toBe(newScheduler);
        expect((owner as unknown as OwnerState).scheduler).toBe(newScheduler);
    });

    it("reset synchronously closes the current scheduler and smoke evidence but keeps quota", () => {
        const owner = new DeepDiscoverPluginIntegration(createDependencies());
        const state = owner as unknown as OwnerState;
        const scheduler = { dispose: jest.fn() } as unknown as PageletDeepDiscoverScheduler;
        const clear = jest.fn();
        state.scheduler = scheduler;
        state.smokeEvidence = { clear };
        state.controllerEpoch = 3;
        state.controllerPolicyIdentitySnapshot = owner.getPolicyIdentityKey();
        const limiter = owner.getRateLimiter();

        owner.resetForFeatureDisable();

        expect(scheduler.dispose).toHaveBeenCalledTimes(1);
        expect(clear).toHaveBeenCalledTimes(1);
        expect(state.scheduler).toBeNull();
        expect(state.controllerPolicyIdentitySnapshot).toBeNull();
        expect(state.controllerEpoch).toBe(4);
        expect(state.rateLimiter).toBe(limiter);
    });

    it("routes explicit runs to forced runNow and automatic runs to schedule after currentness checks", async () => {
        const owner = new DeepDiscoverPluginIntegration(createDependencies());
        const runNow = jest.fn(async (_input: unknown) => ({ status: "quiet" as const }));
        const schedule = jest.fn(async (_input: unknown) => ({ status: "quiet" as const }));
        const scheduler = { runNow, schedule } as unknown as PageletDeepDiscoverScheduler;
        const anchor = { path: "notes/current.md" };
        owner.captureAnchorSnapshot = jest.fn(async () => anchor as never);
        owner.getOrCreateScheduler = jest.fn(async () => scheduler);

        await owner.runPageletDeepDiscover({
            path: "notes/current.md",
            triggerReason: "explicit",
            force: true,
        });
        await owner.runPageletDeepDiscover({
            path: "notes/current.md",
            triggerReason: "leave-note",
        });

        expect(runNow).toHaveBeenCalledWith(expect.objectContaining({
            path: "notes/current.md",
            anchorSnapshot: anchor,
            force: true,
        }));
        expect(schedule).toHaveBeenCalledWith(expect.objectContaining({
            path: "notes/current.md",
            anchorSnapshot: anchor,
            isAutomaticRequestCurrent: expect.any(Function),
        }));
    });

    it("keeps an in-flight explicit activity when same-path automatic work prepares and queues", async () => {
        const owner = new DeepDiscoverPluginIntegration(createDependencies());
        const state = owner as unknown as OwnerState;
        let finishExplicit!: (result: PageletDeepDiscoverControllerResult) => void;
        let explicitRequest: PageletDeepDiscoverControllerRequest | undefined;
        const scheduler = new PageletDeepDiscoverScheduler({
            controller: {
                run: jest.fn((request: PageletDeepDiscoverControllerRequest) => {
                    explicitRequest = request;
                    request.onRuntimeStart?.();
                    request.onProgress?.({ stage: "reading-notes", completedSteps: 2 });
                    return new Promise<PageletDeepDiscoverControllerResult>((resolve) => {
                        finishExplicit = resolve;
                    });
                }),
                dispose: jest.fn(),
            } as unknown as PageletDeepDiscoverController,
            setTimer: () => 1 as unknown as ReturnType<typeof setTimeout>,
            clearTimer: jest.fn(),
        });
        state.scheduler = scheduler;
        state.controllerPolicyIdentitySnapshot = owner.getPolicyIdentityKey();
        let version = 0;
        owner.captureAnchorSnapshot = jest.fn(async () => ({
            path: "notes/current.md", content: "A", size: 1, capturedAt: 1,
            mtime: ++version, contentHash: `snapshot-${version}`,
        }));
        owner.getOrCreateScheduler = jest.fn(async () => scheduler);

        const explicitRun = owner.runPageletDeepDiscover({
            path: "notes/current.md",
            triggerReason: "explicit",
            force: true,
        });
        await settleMicrotasks();
        const explicitId = explicitRequest?.requestId;
        expect(explicitId).toEqual(expect.any(String));
        const explicitActivity = {
            phase: "running" as const,
            requestId: explicitId,
            kind: "explicit" as const,
            progress: { stage: "reading-notes" as const, completedSteps: 2 },
        };
        expect(owner.getDeepDiscoverActivity("notes/current.md")).toEqual(explicitActivity);

        const schedule = jest.spyOn(scheduler, "schedule");
        const automaticRun = owner.runPageletDeepDiscover({
            path: "notes/current.md",
            triggerReason: "leave-note",
        });
        expect(owner.getDeepDiscoverActivity("notes/current.md")).toEqual(explicitActivity);
        await settleMicrotasks();
        expect(schedule).toHaveBeenCalledTimes(1);
        expect(schedule.mock.calls[0][0].requestId).not.toBe(explicitId);
        expect(owner.getDeepDiscoverActivity("notes/current.md")).toEqual(explicitActivity);
        expect(scheduler.getActivity("notes/current.md")).toEqual(explicitActivity);

        finishExplicit({ status: "quiet", reason: "no-insight" });
        await explicitRun;
        expect(owner.getDeepDiscoverActivity("notes/current.md")).toEqual({
            phase: "idle",
            requestId: explicitId,
            kind: "explicit",
            terminal: { status: "quiet", reason: "no-insight" },
        });
        scheduler.dispose();
        await automaticRun;
    });

    it("still lets a later explicit request take over a same-path automatic activity", async () => {
        const owner = new DeepDiscoverPluginIntegration(createDependencies());
        const state = owner as unknown as OwnerState;
        const automaticRequests: PageletDeepDiscoverControllerRequest[] = [];
        let explicitRequest: PageletDeepDiscoverControllerRequest | undefined;
        let finishAutomatic!: (result: PageletDeepDiscoverControllerResult) => void;
        let finishExplicit!: (result: PageletDeepDiscoverControllerResult) => void;
        const scheduler = new PageletDeepDiscoverScheduler({
            controller: {
                run: jest.fn((request: PageletDeepDiscoverControllerRequest) => {
                    if (request.triggerReason === "explicit") {
                        explicitRequest = request;
                        request.onRuntimeStart?.();
                        request.onProgress?.({ stage: "reading-notes", completedSteps: 1 });
                        return new Promise<PageletDeepDiscoverControllerResult>((resolve) => {
                            finishExplicit = resolve;
                        });
                    }
                    automaticRequests.push(request);
                    request.onRuntimeStart?.();
                    return new Promise<PageletDeepDiscoverControllerResult>((resolve) => {
                        finishAutomatic = resolve;
                    });
                }),
                cancel: jest.fn(),
                dispose: jest.fn(),
            } as unknown as PageletDeepDiscoverController,
            setTimer: () => 1 as unknown as ReturnType<typeof setTimeout>,
            clearTimer: jest.fn(),
        });
        state.scheduler = scheduler;
        state.controllerPolicyIdentitySnapshot = owner.getPolicyIdentityKey();
        let version = 0;
        owner.captureAnchorSnapshot = jest.fn(async () => ({
            path: "notes/current.md", content: "A", size: 1, capturedAt: 1,
            mtime: ++version, contentHash: `snapshot-${version}`,
        }));
        owner.getOrCreateScheduler = jest.fn(async () => scheduler);

        const automaticRun = owner.runPageletDeepDiscover({
            path: "notes/current.md",
            triggerReason: "leave-note",
        });
        await settleMicrotasks();
        const automaticId = scheduler.getActivity("notes/current.md").requestId;
        expect(automaticId).toEqual(expect.any(String));
        const automaticFlush = scheduler.flush("notes/current.md");
        await settleMicrotasks();
        expect(automaticRequests[0]?.requestId).toBe(automaticId);
        expect(owner.getDeepDiscoverActivity("notes/current.md")).toEqual({
            phase: "running",
            requestId: automaticId,
            kind: "automatic",
        });

        const explicitRun = owner.runPageletDeepDiscover({
            path: "notes/current.md",
            triggerReason: "explicit",
            force: true,
        });
        await settleMicrotasks();
        const queuedExplicit = owner.getDeepDiscoverActivity("notes/current.md");
        expect(queuedExplicit).toMatchObject({ phase: "queued", kind: "explicit" });
        expect(queuedExplicit.requestId).toEqual(expect.any(String));
        expect(scheduler.getActivity("notes/current.md")).toMatchObject({
            phase: "queued",
            requestId: queuedExplicit.requestId,
            kind: "explicit",
        });

        finishAutomatic({ status: "quiet", reason: "aborted" });
        await settleMicrotasks();
        expect(explicitRequest?.requestId).toBe(queuedExplicit.requestId);
        expect(owner.getDeepDiscoverActivity("notes/current.md")).toEqual({
            phase: "running",
            requestId: queuedExplicit.requestId,
            kind: "explicit",
            progress: { stage: "reading-notes", completedSteps: 1 },
        });

        finishExplicit({ status: "quiet", reason: "no-insight" });
        await Promise.all([automaticRun, automaticFlush, explicitRun]);
        expect(owner.getDeepDiscoverActivity("notes/current.md")).toMatchObject({
            phase: "idle",
            requestId: queuedExplicit.requestId,
            kind: "explicit",
            terminal: { status: "quiet", reason: "no-insight" },
        });
        scheduler.dispose();
    });

    it("uses one limiter and reports the existing 12/36 usage shape", async () => {
        const owner = new DeepDiscoverPluginIntegration(createDependencies());
        const first = owner.getRateLimiter();
        expect(owner.getRateLimiter()).toBe(first);
        owner.readUsageMetrics = jest.fn(() => ({ modelTurns: 2, toolCalls: 5 }));
        first.getStateSnapshot = jest.fn(async () => ({
            hourlyTimestamps: [1],
            dailyCount: 3,
            dailyResetAt: 99,
        })) as never;

        await expect(owner.getDeepDiscoverUsage()).resolves.toEqual({
            runs: 3,
            dailyCap: 36,
            modelTurns: 2,
            toolCalls: 5,
        });
    });

    it("keeps explicit runs available when automatic storage fails closed", async () => {
        const dependencies = createDependencies();
        dependencies.createRateLimitStorage = jest.fn(() => ({
            load: () => {
                throw new Error("storage unavailable");
            },
            save: () => undefined,
        }));
        const admitStandardCall = jest.fn(async () => undefined);
        dependencies.getProviderCallAdmission = () => ({ admitStandardCall } as never);
        const owner = new DeepDiscoverPluginIntegration(dependencies);
        const input = {
            path: "notes/current.md",
            triggerReason: "explicit" as const,
            force: true,
        };

        await expect(owner.admitRun(owner.getPolicyIdentityKey(), input))
            .resolves.toEqual({ ok: true });
        await expect(owner.admitRun(owner.getPolicyIdentityKey(), {
            ...input,
            triggerReason: "edit-idle",
            force: false,
        })).resolves.toEqual({ ok: false, reason: "unavailable" });

        expect(dependencies.createRateLimitStorage).toHaveBeenCalledTimes(1);
        expect(admitStandardCall).toHaveBeenCalledTimes(1);
    });

    it("does not let an explicit force flag bypass the source boundary", async () => {
        const dependencies = createDependencies();
        dependencies.source.isPageletProviderPathAllowed = jest.fn(() => false);
        const admitStandardCall = jest.fn(async () => undefined);
        dependencies.getProviderCallAdmission = () => ({ admitStandardCall } as never);
        const owner = new DeepDiscoverPluginIntegration(dependencies);

        await expect(owner.admitRun(owner.getPolicyIdentityKey(), {
            path: "notes/private.md",
            triggerReason: "explicit",
            force: true,
        })).resolves.toEqual({ ok: false, reason: "unavailable" });

        expect(dependencies.source.isPageletProviderPathAllowed).toHaveBeenCalledWith("notes/private.md");
        expect(dependencies.createRateLimitStorage).not.toHaveBeenCalled();
        expect(admitStandardCall).not.toHaveBeenCalled();
    });

    it("persists explicit completion diagnostics without reading the automatic quota pool", async () => {
        const dependencies = createDependencies();
        dependencies.createRateLimitStorage = jest.fn(() => ({
            load: () => {
                throw new Error("automatic pool unavailable");
            },
            save: () => undefined,
        }));
        const owner = new DeepDiscoverPluginIntegration(dependencies);
        const values = new Map<string, string>();
        const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
        Object.defineProperty(globalThis, "localStorage", {
            configurable: true,
            value: {
                getItem: (storageKey: string) => values.get(storageKey) ?? null,
                setItem: (storageKey: string, value: string) => { values.set(storageKey, value); },
                removeItem: (storageKey: string) => { values.delete(storageKey); },
            },
        });
        jest.useFakeTimers();
        jest.setSystemTime(new Date("2026-10-05T18:30:00"));
        const now = Date.now();
        const expectedMidnight = new Date(now);
        expectedMidnight.setHours(24, 0, 0, 0);

        try {
            const handler = owner.createResultHandler({
                provider: "openai",
                model: "gpt-4o-mini",
                endpoint: "https://api.openai.com/v1",
            });
            handler(
                {
                    status: "quiet",
                    reason: "no-insight",
                    metrics: {
                        modelTurns: 3,
                        toolCalls: 5,
                        wallTimeMs: 1_200,
                    },
                } as never,
                {
                    path: "notes/current.md",
                    triggerReason: "explicit",
                    force: true,
                } as never,
            );
            for (let index = 0; index < 4; index += 1) await Promise.resolve();

            expect(dependencies.createRateLimitStorage).not.toHaveBeenCalled();
            expect(JSON.parse(values.get("pa-pagelet-deep-discover-usage:v1:test-vault") ?? "{}")).toEqual({
                dailyResetAt: expectedMidnight.getTime(),
                modelTurns: 3,
                toolCalls: 5,
            });
            expect(dependencies.log).not.toHaveBeenCalledWith(
                "Pagelet Deep Discover metrics persistence failed",
                expect.anything(),
            );
        } finally {
            jest.useRealTimers();
            if (previous) Object.defineProperty(globalThis, "localStorage", previous);
            else delete (globalThis as { localStorage?: unknown }).localStorage;
        }
    });

    it("counts automatic started runs at 12/36 while explicit runs leave the pool untouched", async () => {
        const dependencies = createDependencies();
        const values = new Map<string, string>();
        dependencies.createRateLimitStorage = jest.fn(() => ({
            load: () => (values.has("state") ? JSON.parse(values.get("state")!) : null),
            save: (state: unknown) => {
                values.set("state", JSON.stringify(state));
            },
        }));
        const admitStandardCall = jest.fn(async () => undefined);
        dependencies.getProviderCallAdmission = () => ({ admitStandardCall } as never);
        const owner = new DeepDiscoverPluginIntegration(dependencies);
        const policy = owner.getPolicyIdentityKey();
        const automaticInput = {
            path: "notes/current.md",
            triggerReason: "edit-idle" as const,
            force: false,
        };

        for (let index = 0; index < 12; index += 1) {
            await expect(owner.admitRun(policy, automaticInput)).resolves.toEqual({ ok: true });
        }
        await expect(owner.admitRun(policy, automaticInput)).resolves.toEqual({
            ok: false,
            reason: "limit",
        });
        await expect(owner.admitRun(policy, {
            ...automaticInput,
            triggerReason: "explicit",
            force: true,
        })).resolves.toEqual({ ok: true });

        const afterHourly = await owner.getRateLimiter().getStateSnapshot();
        expect(afterHourly.hourlyTimestamps).toHaveLength(12);
        expect(afterHourly.dailyCount).toBe(12);
        expect(admitStandardCall).toHaveBeenCalledTimes(13);

        const reloadedOwner = new DeepDiscoverPluginIntegration(dependencies);
        await expect(reloadedOwner.admitRun(policy, automaticInput)).resolves.toEqual({
            ok: false,
            reason: "limit",
        });
    });

    it("preserves mixed legacy counters and rolls back an unstarted automatic lease", async () => {
        const dependencies = createDependencies();
        const now = Date.now();
        const values = new Map<string, string>( [[
            "state",
            JSON.stringify({
                hourlyTimestamps: [now - 7_200_000],
                dailyCount: 8,
                dailyResetAt: now + 3_600_000,
            }),
        ]]);
        dependencies.createRateLimitStorage = jest.fn(() => ({
            load: () => JSON.parse(values.get("state")!),
            save: (state: unknown) => {
                values.set("state", JSON.stringify(state));
            },
        }));
        const admitStandardCall = jest.fn(async () => {
            if (admitStandardCall.mock.calls.length === 2) throw new Error("provider admission failed");
            return undefined;
        });
        dependencies.getProviderCallAdmission = () => ({ admitStandardCall } as never);
        const owner = new DeepDiscoverPluginIntegration(dependencies);
        const policy = owner.getPolicyIdentityKey();
        const before = await owner.getRateLimiter().getStateSnapshot();

        await expect(owner.admitRun(policy, {
            path: "notes/current.md",
            triggerReason: "explicit",
            force: true,
        })).resolves.toEqual({ ok: true });
        await expect(owner.getRateLimiter().getStateSnapshot()).resolves.toEqual(before);

        await expect(owner.admitRun(policy, {
            path: "notes/current.md",
            triggerReason: "edit-idle",
            force: false,
        })).resolves.toEqual({ ok: false, reason: "unavailable" });
        await expect(owner.getRateLimiter().getStateSnapshot()).resolves.toEqual(before);

        await expect(owner.admitRun(policy, {
            path: "notes/current.md",
            triggerReason: "edit-idle",
            force: false,
        })).resolves.toEqual({ ok: true });
        await expect(owner.getRateLimiter().getStateSnapshot()).resolves.toEqual(
            expect.objectContaining({ dailyCount: 9 }),
        );
    });

    it.each([
        ["hourly", Array.from({ length: 12 }, () => Date.now()), 12],
        ["daily", [Date.now() - 3_600_001], 36],
        ["hourly-and-daily", Array.from({ length: 12 }, () => Date.now()), 36],
    ] as const)("keeps the automatic %s pool full while explicit work remains available", async (_kind, hourlyTimestamps, dailyCount) => {
        const dependencies = createDependencies();
        const now = Date.now();
        const values = new Map<string, string>( [[
            "state",
            JSON.stringify({
                hourlyTimestamps,
                dailyCount,
                dailyResetAt: now + 3_600_000,
            }),
        ]]);
        dependencies.createRateLimitStorage = jest.fn(() => ({
            load: () => JSON.parse(values.get("state")!),
            save: (state: unknown) => {
                values.set("state", JSON.stringify(state));
            },
        }));
        const admitStandardCall = jest.fn(async () => undefined);
        dependencies.getProviderCallAdmission = () => ({ admitStandardCall } as never);
        const owner = new DeepDiscoverPluginIntegration(dependencies);
        const policy = owner.getPolicyIdentityKey();
        const before = await owner.getRateLimiter().getStateSnapshot();

        await expect(owner.admitRun(policy, {
            path: "notes/current.md",
            triggerReason: "edit-idle",
            force: false,
        })).resolves.toEqual({ ok: false, reason: "limit" });
        await expect(owner.admitRun(policy, {
            path: "notes/current.md",
            triggerReason: "explicit",
            force: true,
        })).resolves.toEqual({ ok: true });
        await expect(owner.getRateLimiter().getStateSnapshot()).resolves.toEqual(before);
        expect(admitStandardCall).toHaveBeenCalledTimes(1);
    });

    it("uses one captured vault scope for limiter storage and coordination key", () => {
        const dependencies = createDependencies();
        const owner = new DeepDiscoverPluginIntegration(dependencies);
        let scope = "first-vault";
        dependencies.getVaultStorageScope = () => scope;

        owner.getRateLimiter();
        scope = "second-vault";

        expect(dependencies.createRateLimitStorage).toHaveBeenCalledWith("first-vault");
        expect(dependencies.getRateLimitStorageKey).toHaveBeenCalledWith("first-vault");
    });

    it("computes the legacy usage key directly and keeps safe-integer count semantics", async () => {
        const owner = new DeepDiscoverPluginIntegration(createDependencies());
        const key = "pa-pagelet-deep-discover-usage:v1:test-vault";
        expect(owner.usageStorageKey()).toBe(key);

        const values = new Map<string, string>();
        const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
        Object.defineProperty(globalThis, "localStorage", {
            configurable: true,
            value: {
                getItem: (storageKey: string) => values.get(storageKey) ?? null,
                setItem: (storageKey: string, value: string) => { values.set(storageKey, value); },
                removeItem: (storageKey: string) => { values.delete(storageKey); },
            },
        });
        try {
            values.set(key, JSON.stringify({
                dailyResetAt: 99,
                modelTurns: 1.5,
                toolCalls: -2.5,
            }));
            expect(owner.readUsageMetrics(99)).toEqual({ modelTurns: 0, toolCalls: 0 });

            values.set(key, JSON.stringify({
                dailyResetAt: 99,
                modelTurns: 2,
                toolCalls: 3,
            }));
            owner.getRateLimiter().getStateSnapshot = jest.fn(async () => ({
                hourlyTimestamps: [],
                dailyCount: 0,
                dailyResetAt: 99,
            })) as never;
            await owner.recordUsageMetrics({
                modelTurns: Number.MAX_SAFE_INTEGER + 1,
                toolCalls: 2.5,
            });
            expect(JSON.parse(values.get(key) ?? "{}")).toEqual({
                dailyResetAt: 99,
                modelTurns: 2,
                toolCalls: 3,
            });
        } finally {
            if (previous) Object.defineProperty(globalThis, "localStorage", previous);
            else delete (globalThis as { localStorage?: unknown }).localStorage;
        }
    });

    it.each(["stale", "error", "denied", "quiet"] as const)(
        "accounts for consumed calls on a %s terminal result",
        (status) => {
            const dependencies = createDependencies();
            const record = jest.fn();
            dependencies.getCostTracker = () => ({ record }) as never;
            const owner = new DeepDiscoverPluginIntegration(dependencies);
            const metrics = {
                modelTurns: 2, toolCalls: 3, wallTimeMs: 200,
                tokenUsage: { inputTokens: 11, outputTokens: 7 },
            };
            const result = status === "quiet"
                ? { status, reason: "aborted" as const, metrics }
                : { status, reason: "source-or-runtime-failed", metrics };
            owner.handleResult(result, { path: "notes/current.md", triggerReason: "explicit" });

            expect(record).toHaveBeenCalledWith(expect.objectContaining({ inputTokens: 11, outputTokens: 7 }));
            expect(dependencies.log).toHaveBeenCalledWith(
                "Pagelet Deep Discover run completed",
                expect.objectContaining({ status, modelTurns: 2, toolCalls: 3 }),
            );
        },
    );

    it("captures provider identity at runtime assembly and keeps it for a late result", () => {
        const dependencies = createDependencies();
        const owner = new DeepDiscoverPluginIntegration(dependencies);
        const runtimeHost: { settings: { aiProvider: string; chatModelName: string; baseURL: string } } = {
            settings: {
                aiProvider: "openai",
                chatModelName: "old-model",
                baseURL: "https://old.example/v1",
            },
        };
        const handler = owner.createRuntimeResultHandler(runtimeHost as never);
        runtimeHost.settings.chatModelName = "new-model";
        runtimeHost.settings.aiProvider = "qwen";
        const record = jest.fn();
        dependencies.getCostTracker = () => ({ record }) as never;

        handler(
            {
                status: "quiet",
                metrics: {
                    modelTurns: 1,
                    toolCalls: 0,
                    wallTimeMs: 1,
                    tokenUsage: { inputTokens: 1, outputTokens: 1 },
                },
            } as never,
            { triggerReason: "explicit" } as never,
        );

        expect(record).toHaveBeenCalledWith(expect.objectContaining({
            provider: "openai",
            model: "old-model",
        }));
    });

    it("captures the production result handler once before controller/runtime construction", async () => {
        const dependencies = createDependencies();
        const owner = new DeepDiscoverPluginIntegration(dependencies);
        const runtimeHost = {
            settings: {
                aiProvider: "openai",
                chatModelName: "assembly-model",
                baseURL: "https://api.openai.com/v1",
                qwenThinkingEnabled: false,
            },
        };
        dependencies.createLiveHost = jest.fn(() => runtimeHost as never);
        owner.loadWebCapabilities = jest.fn(async () => []);
        const handlerSpy = jest.spyOn(owner, "createRuntimeResultHandler");

        await owner.createScheduler(owner.getPolicyIdentityKey(), 0);

        const handler = handlerSpy.mock.results[0]?.value;
        const controllerOptions = jest.mocked(PageletDeepDiscoverController)
            .mock.calls[0]?.[0] as { onResult: unknown };
        expect(handlerSpy).toHaveBeenCalledTimes(1);
        expect(handlerSpy.mock.invocationCallOrder[0])
            .toBeLessThan(jest.mocked(createPageletAgentRuntime).mock.invocationCallOrder[0]!);
        expect(handlerSpy.mock.invocationCallOrder[0])
            .toBeLessThan(jest.mocked(PageletDeepDiscoverController).mock.invocationCallOrder[0]!);
        expect(controllerOptions.onResult).toBe(handler);
    });

    it("retains the latest content-free discovery timing from the active runtime", async () => {
        const dependencies = createDependencies();
        const owner = new DeepDiscoverPluginIntegration(dependencies);
        const runtimeHost = {
            settings: {
                aiProvider: "openai",
                chatModelName: "assembly-model",
                baseURL: "https://api.openai.com/v1",
                qwenThinkingEnabled: false,
            },
        };
        dependencies.createLiveHost = jest.fn(() => runtimeHost as never);
        owner.loadWebCapabilities = jest.fn(async () => []);
        const snapshot = { responseDelivery: "buffered", runtimeEnded: true } as PageletDiscoveryTimingSnapshot;
        (createPageletAgentRuntime as jest.Mock).mockImplementationOnce(() => ({
            run: jest.fn(),
            getLastDiscoveryTiming: jest.fn(() => snapshot),
        }));

        await owner.createScheduler(owner.getPolicyIdentityKey(), 0);
        expect(owner.getLastDiscoveryTiming()).toBe(snapshot);

        (owner as unknown as { lastDiscoveryTiming?: PageletDiscoveryTimingSnapshot })
            .lastDiscoveryTiming = snapshot;
        owner.resetController();
        expect(owner.getLastDiscoveryTiming()).toBe(snapshot);
    });

    it("drops a half-sealed timing snapshot on controller reset", () => {
        const owner = new DeepDiscoverPluginIntegration(createDependencies());
        const snapshot = {
            responseDelivery: "incremental",
            runtimeEnded: false,
        } as PageletDiscoveryTimingSnapshot;
        (owner as unknown as { lastDiscoveryTiming?: PageletDiscoveryTimingSnapshot })
            .lastDiscoveryTiming = snapshot;

        owner.resetController();

        expect(owner.getLastDiscoveryTiming()).toBeUndefined();
    });

    it("feature disposal clears only the Deep Discover limiter", async () => {
        const owner = new DeepDiscoverPluginIntegration(createDependencies());
        const state = owner as unknown as OwnerState;
        const scheduler = { dispose: jest.fn() } as unknown as PageletDeepDiscoverScheduler;
        state.scheduler = scheduler;
        const limiter = owner.getRateLimiter();

        owner.disposeFeature();

        expect(state.rateLimiter).toBeNull();
        expect(owner.getRateLimiter()).not.toBe(limiter);
        expect(state.scheduler).toBe(scheduler);
        expect(scheduler.dispose).not.toHaveBeenCalled();
    });
});
