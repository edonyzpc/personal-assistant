import { createHash } from "node:crypto";
import { authorizeWritingStyle, type WritingStylePayload } from "../src/pa/writing-style";
import {
    IndexedDbMemoryGovernanceRepository,
    InMemoryMemoryGovernanceBackend,
    InMemoryMemoryGovernanceRepository,
    createEmptyDeviceMemoryGovernanceStateV1,
    normalizeDeviceMemoryGovernanceStateV1,
    validateDeviceMemoryGovernanceStateV1,
    MEMORY_GOVERNANCE_SCHEMA_VERSION,
    MEMORY_GOVERNANCE_BASE_SCHEMA_VERSION,
    MEMORY_GOVERNANCE_INDEXED_DB_VERSION,
} from "../src/pa/memory-governance-persistence";
import { MemoryGovernanceCoordinator } from "../src/pa/memory-governance-coordinator";
import { MAX_GOVERNED_MEMORY_CONTEXT_CHARS, selectGovernedMemoryUse, selectGovernedWritingStyles } from "../src/pa/memory-use-projection";
import { MemoryExtractionScheduler, type TypeAAdmissionBatch } from "../src/ai-services/memory-extraction/extraction-scheduler";
import { MemoryUserProfileStore } from "../src/ai-services/memory-extraction/profile-store";
import type { ChatHistoryManager } from "../src/chat/chat-history-manager";
import type { App } from "obsidian";

const NOW = "2026-09-06T03:00:00.000Z";
const EXACT_TEXT = "  海边的风吹走了赶路的疲惫。\n把这份快乐发送给朋友 🌊\n";
const writingStyle: WritingStylePayload = {
    version: 1, exactText: EXACT_TEXT, textHash: createHash("sha256").update(EXACT_TEXT).digest("hex"),
    writingVersionId: "writing-v1", source: { conversationId: "conversation", messageId: "message" },
    explicitActionId: "host-action",
    scene: { writingTask: "copywriting", purpose: "social_share", audience: "friends", domain: "travel" },
};

function legacyState() {
    const state = { ...createEmptyDeviceMemoryGovernanceStateV1(), schemaVersion: 1 };
    state.policyStates.vault = { version: 1, mode: "effect_based", contextProjectionMode: "governed" };
    state.claims.push({
        id: "claim", partition: { kind: "vault", key: "vault" }, memoryType: "preference",
        sensitivity: "low", applicability: { kind: "custom", label: "旅行分享文案" },
        activeRevisionId: "revision", effect: "future_answers", lifecycle: "active",
        createdAt: NOW, updatedAt: NOW,
    });
    state.revisions.push({
        id: "revision", claimId: "claim", summary: "旅行文案样例",
        authority: "explicit_user", createdAt: NOW,
        provenance: [{ kind: "conversation", conversationIds: ["conversation"], observedAt: NOW }],
    });
    return state;
}

describe("writing-style compatibility in governed Memory persistence", () => {
    it("rejects legacy additive style payload instead of silently stripping it", () => {
        const state = legacyState();
        state.revisions[0].writingStyle = writingStyle;
        expect(validateDeviceMemoryGovernanceStateV1(state).ok).toBe(false);
        expect(normalizeDeviceMemoryGovernanceStateV1(state)).toBeNull();
        expect(() => new InMemoryMemoryGovernanceBackend(state)).toThrow('invalid_state');
    });

    it("rejects a future schema without modifying it", () => {
        const next = { ...createEmptyDeviceMemoryGovernanceStateV1(),
            schemaVersion: MEMORY_GOVERNANCE_SCHEMA_VERSION + 1 };
        const before = JSON.parse(JSON.stringify(next));
        expect(validateDeviceMemoryGovernanceStateV1(next)).toEqual({ ok: false, reason: "unsupported_schema_version" });
        expect(() => new InMemoryMemoryGovernanceBackend(next)).toThrow("invalid_state");
        expect(next).toEqual(before);
    });

    it("keeps the current IDB repository fail closed on VersionError without deletion", async () => {
        // Inject only the browser's version rejection. This verifies repository
        // error handling, not a real browser upgrade or concurrent writer test.
        const open = jest.fn(() => {
            const request = { error: new DOMException("Newer database exists", "VersionError") } as IDBOpenDBRequest;
            queueMicrotask(() => request.onerror?.call(request, {} as Event));
            return request;
        });
        const deleteDatabase = jest.fn();
        const repository = new IndexedDbMemoryGovernanceRepository("synthetic-b129", {
            open, deleteDatabase,
        } as unknown as IDBFactory, { broadcastChannelFactory: null });
        await expect(repository.initialize()).rejects.toMatchObject({ code: "database_open_failed" });
        await expect(repository.transact(() => { throw new Error("must not run"); }))
            .rejects.toMatchObject({ code: "database_open_failed" });
        expect(open).toHaveBeenCalledWith("synthetic-b129", MEMORY_GOVERNANCE_INDEXED_DB_VERSION);
        expect(deleteDatabase).not.toHaveBeenCalled();
        await repository.dispose();
    });

    it("rejects ungovernable custom claims and restores the ordinary claim from its undo snapshot", async () => {
        const state = legacyState();
        const repository = new InMemoryMemoryGovernanceRepository(new InMemoryMemoryGovernanceBackend(state));
        const coordinator = new MemoryGovernanceCoordinator({ repository, opaqueVaultKey: "vault",
            now: () => new Date(NOW) });
        expect(await coordinator.pauseUse({ claimId: "claim" })).toEqual({ ok: false, reason: "no_effect" });
        expect(await coordinator.correct({ claimId: "claim", summary: "短一点", scopeAllowed: true,
            dataBoundaryAllowed: true })).toEqual({ ok: false, reason: "claim_not_governable" });
        await repository.transact((draft) => { draft.claims[0].applicability = { kind: "whole_vault" }; });
        const paused = await coordinator.pauseUse({ claimId: "claim" });
        expect(paused.ok).toBe(true);
        if (!paused.ok) throw new Error(paused.reason);
        const pausedState = await repository.initialize();
        const restored = normalizeDeviceMemoryGovernanceStateV1(pausedState);
        expect(restored?.undoSnapshots[0].revisions).toEqual(state.revisions);
        expect(restored?.undoSnapshots[0].revisions[0]).not.toHaveProperty("writingStyle");
        const undone = await coordinator.undoRecentChange({ eventId: paused.value.eventId });
        expect(undone.ok).toBe(true);
        expect((await repository.initialize()).claims[0].lifecycle).toBe("active");
        expect((await repository.initialize()).revisions[0]).not.toHaveProperty("writingStyle");
        await repository.dispose();
    });

    it("upgrades ordinary V1 revisions in order and rejects the whole state if one row is invalid", () => {
        const state = legacyState();
        const active = state.revisions[0];
        const earlier = { ...active, id: "revision-z", summary: "Earlier preference" };
        state.revisions.unshift(earlier);

        const upgraded = normalizeDeviceMemoryGovernanceStateV1(state);
        expect(upgraded?.schemaVersion).toBe(MEMORY_GOVERNANCE_BASE_SCHEMA_VERSION);
        expect(upgraded?.revisions).toEqual([earlier, active]);
        expect(upgraded?.revisions[0]).not.toHaveProperty("writingStyle");
        expect(upgraded?.revisions[1]).not.toHaveProperty("writingStyle");
        expect(normalizeDeviceMemoryGovernanceStateV1({
            ...state, revisions: [{ ...earlier, authority: "invalid" }, active],
        })).toBeNull();
    });
});

describe("governed Memory and writing-style projection", () => {
    it("keeps style samples out of ordinary Memory and fits approved samples in its remaining space", () => {
        const state = legacyState();
        const baseClaim = state.claims[0];
        const baseRevision = state.revisions[0];
        const ordinaryClaims = Array.from({ length: 8 }, (_, index) => ({
            ...baseClaim, id: `ordinary-${index}`, activeRevisionId: `ordinary-revision-${index}`,
            applicability: { kind: "whole_vault" as const },
        }));
        const ordinaryRevisions = ordinaryClaims.map(claim => ({
            ...baseRevision, id: claim.activeRevisionId, claimId: claim.id,
            summary: "An ordinary preference. ".repeat(20),
        }));
        const styleClaims = Array.from({ length: 5 }, (_, index) => ({
            ...baseClaim, id: `style-${index}`, activeRevisionId: `style-revision-${index}`,
        }));
        const styleRevisions = styleClaims.map(claim => {
            const sample = {
                ...writingStyle,
                explicitActionId: `action-${claim.id}`,
                writingVersionId: `version-${claim.id}`,
            };
            return {
                ...baseRevision, id: claim.activeRevisionId, claimId: claim.id, writingStyle: sample,
                writingStyleAuthorization: authorizeWritingStyle(sample, claim.id, claim.activeRevisionId, "vault"),
            };
        });
        const claims = [...ordinaryClaims, ...styleClaims];
        const input = {
            vaultScopeKey: "vault", currentScope: { tags: [] }, claims,
            revisions: [...ordinaryRevisions, ...styleRevisions],
            suppressionMarkers: [], pendingOperations: [],
            claimSuppressionFingerprints: Object.fromEntries(claims.map(claim => [claim.id, {
                sourceFingerprintId: `source-${claim.id}`, ruleFingerprint: `rule-${claim.id}`,
            }])),
            includeVaultInsights: false, vaultInsights: null, currentDataBoundaryFingerprint: "boundary",
            dataBoundaryAllowed: () => true,
        };
        const withoutFingerprints = selectGovernedMemoryUse({ ...input, claimSuppressionFingerprints: {} });
        expect(withoutFingerprints.usedClaimIds).toEqual([]);
        expect(withoutFingerprints.boundedContext).toBe("");

        const ordinary = selectGovernedMemoryUse(input);
        expect(ordinary.usedClaimIds).toHaveLength(ordinaryClaims.length);
        expect(ordinary.usedClaimIds).toEqual(expect.arrayContaining(ordinaryClaims.map(claim => claim.id)));
        expect(ordinary.boundedContext).not.toContain(baseRevision.summary);
        expect(ordinary.boundedContext).not.toContain("海边的风吹走了赶路的疲惫");

        const remainingMemoryChars = MAX_GOVERNED_MEMORY_CONTEXT_CHARS - ordinary.boundedContext.length - 1;
        const styles = selectGovernedWritingStyles({
            ...input, scene: writingStyle.scene, sourceAllowed: () => true,
            remainingMemoryChars, remainingTextChars: 120_000,
        });
        expect(styles.revisionIds.length).toBeGreaterThan(0);
        expect(styles.skipped.length).toBeGreaterThan(0);
        expect(styles.skipped.every(skip => skip.reason === "budget")).toBe(true);
        expect(ordinary.boundedContext.length + 1 + styles.context.length).toBeLessThanOrEqual(MAX_GOVERNED_MEMORY_CONTEXT_CHARS);
    });
});

describe("Type A extraction from legacy Writing conversations", () => {
    it.each(["governed", "legacy"] as const)("excludes legacy writing-only turns before model invocation on the actual scheduler %s route", async (route) => {
        const store = new MemoryUserProfileStore();
        const admission = jest.fn(async (_batch: TypeAAdmissionBatch) => ({ status: "processed" as const }));
        const invoke = jest.fn(async () => { throw new Error("Writing-only turns must not reach the model"); });
        const scheduler = new MemoryExtractionScheduler({
            app: {} as App,
            userProfileStore: store,
            chatHistoryManager: {
                findConversation: async () => ({ id: "conversation", title: "fixture", createdAt: NOW,
                    updatedAt: NOW, turnCount: 1, preview: "" }),
                getTurns: async () => [{ conversationId: "conversation", turnIndex: 0,
                    user: { role: "user", content: "这次图片文案短一点" },
                    assistant: { role: "assistant", content: "海边的风很轻。" } }],
            } as unknown as ChatHistoryManager,
            now: () => new Date(NOW),
            createModelForExtraction: async () => ({ invoke }),
            ...(route === "governed" ? { admitTypeACandidates: admission } : {}),
        });
        try {
            await scheduler.runTypeAExtraction("conversation");
            expect(invoke).not.toHaveBeenCalled();
            if (route === "governed") {
                expect(admission).toHaveBeenCalledTimes(1);
                const batch = admission.mock.calls[0][0];
                expect(batch.candidates).toEqual([]);
                expect(batch.evidence).toEqual({ conversationId: "conversation", throughTurnIndex: 0, chatMessages: [] });
                expect(await store.getProfile()).toBeNull();
            } else {
                expect((await store.getProfile())?.records).toEqual([]);
            }
        } finally {
            scheduler.dispose();
        }
    });
});
