import {
    MemoryAdmissionCoordinator,
    readTypeATargetGeneration,
    type GovernedMemoryAdmissionInput,
} from "../src/pa/memory-admission-coordinator";
import { MemoryGovernanceCoordinator } from "../src/pa/memory-governance-coordinator";
import { MemoryProfileProjectionWorker } from "../src/pa/memory-profile-projection-worker";
import {
    InMemoryMemoryGovernanceBackend,
    InMemoryMemoryGovernanceRepository,
    createEmptyDeviceMemoryGovernanceStateV1,
    type MemoryGovernanceRepository,
    type MemoryGovernanceTransaction,
    type MemoryGovernanceCommitGuard,
    type GovernedMemoryClaim,
    type MemoryClaimRevision,
} from "../src/pa/memory-governance-persistence";
import { checksumLegacyRollbackValue } from "../src/pa/memory-governance-rollback-checksum";
import { buildLegacyMemoryRollbackProjection } from "../src/pa/memory-governance-rollback";
import { collectChatMemorySemanticSources } from "../src/pa/chat-memory-admission";
import { CHAT_MEMORY_SEMANTIC_RULE, chatMemorySemanticSourceFingerprint, createChatMemorySemanticReceipt } from "../src/pa/chat-memory-semantic-receipt";
import {
    createTypeATargetSuppressionFingerprint,
    LEGACY_TYPE_A_ADOPTION_RULE_FINGERPRINT,
    TYPE_A_TARGET_SUPPRESSION_RULE_FINGERPRINT,
} from "../src/pa/memory-governance-migration-coordinator";
import {
    agentInsightAdmissionKey,
    agentInsightSourceFingerprint,
    agentInsightSummary,
    selectAgentInsights,
    AGENT_INSIGHT_REVISION_RULE,
    type AgentInsightRevision,
} from "../src/pa/agent-insight-memory";
import { selectGovernedMemoryUse } from "../src/pa/memory-use-projection";
import { stableHash } from "../src/pa/helpers";

const NOW = new Date("2026-07-11T08:00:00.000Z");
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60_000;
const VAULT_A_PARTITION = { kind: "vault" as const, key: "vault-a" };

describe("MemoryAdmissionCoordinator", () => {
    function semanticInput(review = false): GovernedMemoryAdmissionInput {
        const input = typeAInput();
        if (review) input.policy.conflict = 'present';
        const [source] = collectChatMemorySemanticSources('conversation-a', [{ conversationId: 'conversation-a', turnIndex: 0,
            user: { role: 'user', content: 'I prefer concise answers. This draft should be long.',
                hostProvenance: { version: 1, messageId: 'user-a', kind: 'writing_request' } },
            assistant: { role: 'assistant', content: '' } }]);
        const projections = [{ source, presentedText: source.text }];
        const candidate = { text: input.summary, meaning: 'independent_personal_statement', kind: 'user_explicit', confidence: 'high',
            quotes: [{ messageId: source.messageId, quote: 'I prefer concise answers.' }] };
        input.chatSemanticReceipt = createChatMemorySemanticReceipt(candidate, 'conversation-a', projections)!;
        input.chatSemanticEvidence = { conversationId: 'conversation-a', candidate, projections };
        input.ruleFingerprint = CHAT_MEMORY_SEMANTIC_RULE;
        input.sourceFingerprintId = chatMemorySemanticSourceFingerprint(input.chatSemanticReceipt);
        input.profileKey = 'semantic-1234abcd';
        return input;
    }

    it.each([false, true])('atomically leaves compatibility while preserving legacy material for semantic admission (review=%s)', async (review) => {
        const repository = repositoryForCompatibilityState();
        const before = await repository.initialize();
        const input = semanticInput(review);
        await expect(createCoordinator(repository).admit(input, { isCurrent: () => true })).resolves.toMatchObject({ ok: true });
        const after = await repository.initialize();
        expect(after.migrationStates['vault-a']).toEqual({ ...before.migrationStates['vault-a'], phase: 'governed_preserving_legacy' });
        expect(after.rollbackPayloadEntries).toEqual(before.rollbackPayloadEntries);
        expect(after.migrationDeltas).toEqual(before.migrationDeltas);
        expect(after.memoryQueueItems.length + after.revisions.length).toBeGreaterThan(0);
        input.expectedTargetState = readTypeATargetGeneration(after, input.profileRecordId!, VAULT_A_PARTITION);
        await expect(createCoordinator(repository).admit(input, { isCurrent: () => true })).resolves.toMatchObject({ ok: true });
    });

    it('preserves legacy material when an explicit profile action needs the governed reader', async () => {
        const repository = repositoryForCompatibilityState();
        const before = await repository.initialize();
        await expect(createCoordinator(repository).admit(explicitInstructionInput(), { isCurrent: () => true }))
            .resolves.toMatchObject({ ok: true, value: { decision: 'silent_durable' } });
        const after = await repository.initialize();
        expect(after.migrationStates['vault-a']).toEqual({
            ...before.migrationStates['vault-a'], phase: 'governed_preserving_legacy',
        });
        expect(after.rollbackPayloadEntries).toEqual(before.rollbackPayloadEntries);
        expect(after.migrationDeltas).toEqual(before.migrationDeltas);
        expect(after.revisions).toHaveLength(1);
    });

    it('rolls back the compatibility phase transition when final source admission fails', async () => {
        const repository = repositoryForCompatibilityState();
        const before = await repository.initialize();
        const input = semanticInput();
        const original = repository.transact.bind(repository);
        repository.transact = async function<T>(operation: MemoryGovernanceTransaction<T>, guard?: MemoryGovernanceCommitGuard): Promise<T> {
            return original(async (draft) => {
                const result = await operation(draft);
                input.chatSemanticEvidence!.projections[0].source.text = 'Changed before commit';
                return result;
            }, guard);
        };
        await expect(createCoordinator(repository).admit(input, { isCurrent: () => true })).resolves.toMatchObject({ ok: false, reason: 'chat_semantic_source_invalid' });
        expect(await repository.initialize()).toEqual(before);
    });

    it.each(['reject', 'ephemeral_only'] as const)('does not end legacy compatibility for a %s semantic decision', async (decision) => {
        const repository = repositoryForCompatibilityState();
        const before = await repository.initialize();
        const input = semanticInput();
        if (decision === 'reject') input.policy.dataBoundary = 'denied';
        else { input.policy.persistenceIntent = 'ephemeral'; input.policy.effect = 'none'; input.effect = 'none'; }
        await expect(createCoordinator(repository).admit(input, { isCurrent: () => true }))
            .resolves.toMatchObject({ ok: true, value: { decision } });
        const after = await repository.initialize();
        expect(after.migrationStates).toEqual(before.migrationStates);
        expect(after.rollbackPayloadEntries).toEqual(before.rollbackPayloadEntries);
        expect(after.revisions).toEqual(before.revisions);
        expect(after.memoryQueueItems).toEqual(before.memoryQueueItems);
    });

    it('retains semantic receipts in exact revisions and outbox-linked claims without fabricating legacy evidence', async () => {
        const repository = repositoryForReadyState();
        const input = semanticInput();
        await expect(createCoordinator(repository).admit(input, { isCurrent: () => true })).resolves.toMatchObject({ ok: true });
        const state = await repository.initialize();
        expect(state.revisions[0].chatSemanticReceipt).toEqual(input.chatSemanticReceipt);
        expect(state.pendingOperations).toEqual(expect.arrayContaining([expect.objectContaining({
            kind: 'profile_projection', claimId: state.revisions[0].claimId,
            profileStore: 'governed', profileKey: input.profileKey,
        })]));
        expect(state.projectionLinks).toEqual(expect.arrayContaining([expect.objectContaining({
            target: { kind: 'type_a_profile', profileRecordId: input.profileRecordId, store: 'governed', profileKey: input.profileKey },
        })]));
        expect(state.revisions[0]).not.toHaveProperty('chatEvidence');
    });

    it('preserves the legacy copy and stable governed identity through replay, Undo and correction', async () => {
        const repository = repositoryForReadyState();
        const admission = createCoordinator(repository);
        await expect(admission.admit(typeAInput())).resolves.toMatchObject({ ok: true });
        const applyProjection = jest.fn(async () => undefined);
        const worker = new MemoryProfileProjectionWorker({ repository, opaqueVaultKey: 'vault-a', now: () => NOW, applyProjection });
        await worker.resumePending();
        const original = await repository.initialize();
        const oldLink = original.projectionLinks.find((link) => link.target.kind === 'type_a_profile')!;
        const input = semanticInput();
        input.expectedTargetState = readTypeATargetGeneration(original, input.profileRecordId!, VAULT_A_PARTITION);
        await expect(admission.admit(input, { isCurrent: () => true })).resolves.toMatchObject({ ok: true });
        const semantic = await repository.initialize();
        expect(semantic.projectionLinks.find((link) => link.id === oldLink.id)).toEqual(oldLink);
        expect(semantic.projectionLinks.filter((link) => link.target.kind === 'type_a_profile' && link.state === 'active')).toHaveLength(2);
        applyProjection.mockClear();
        await worker.resumePending();
        expect(applyProjection).toHaveBeenCalledTimes(1);
        expect(applyProjection).toHaveBeenCalledWith(expect.objectContaining({ profileRecordId: input.profileRecordId,
            profileStore: 'governed', profileKey: input.profileKey }));
        const beforeReplay = await repository.initialize();
        input.expectedTargetState = readTypeATargetGeneration(beforeReplay, input.profileRecordId!, VAULT_A_PARTITION);
        await expect(admission.admit(input, { isCurrent: () => true })).resolves.toMatchObject({ ok: true });
        expect((await repository.initialize()).revisions).toEqual(beforeReplay.revisions);

        let id = 0;
        const governance = new MemoryGovernanceCoordinator({ repository, opaqueVaultKey: 'vault-a', now: () => NOW,
            idFactory: () => `governed-store-${++id}` });
        const replacement = semantic.changeEvents.find((event) => event.kind === 'replace')!;
        await expect(governance.undoRecentChange({ eventId: replacement.id })).resolves.toMatchObject({ ok: true });
        applyProjection.mockClear();
        await worker.resumePending();
        expect(applyProjection).toHaveBeenCalledTimes(1);
        expect(applyProjection).toHaveBeenCalledWith(expect.objectContaining({ profileStore: 'governed', profileKey: input.profileKey }));
        const restored = await repository.initialize();
        expect(restored.projectionLinks.filter((link) => link.target.kind === 'type_a_profile' && link.state === 'active')).toHaveLength(2);
        await expect(governance.correct({ claimId: restored.claims[0].id, summary: 'A user correction without a semantic receipt.',
            scopeAllowed: true, dataBoundaryAllowed: true })).resolves.toMatchObject({ ok: true });
        applyProjection.mockClear();
        await worker.resumePending();
        expect(applyProjection).toHaveBeenCalledTimes(1);
        expect(applyProjection).toHaveBeenCalledWith(expect.objectContaining({ profileStore: 'governed', profileKey: input.profileKey }));
    });

    it.each(['missing-receipt', 'invalid-receipt', 'missing-evidence', 'missing-lifetime', 'changed-meaning', 'missing-key', 'raw-key'] as const)(
        'rejects semantic admission with %s and never falls back to the legacy path', async (failure) => {
            const repository = repositoryForReadyState();
            const before = await repository.initialize();
            const input = semanticInput();
            if (failure === 'missing-receipt') delete input.chatSemanticReceipt;
            if (failure === 'invalid-receipt') Object.assign(input.chatSemanticReceipt!, { version: 999 });
            if (failure === 'missing-evidence') delete input.chatSemanticEvidence;
            if (failure === 'changed-meaning') input.chatSemanticEvidence!.candidate.meaning = 'task_instruction';
            if (failure === 'missing-key') delete input.profileKey;
            if (failure === 'raw-key') input.profileKey = input.summary;
            await expect(createCoordinator(repository).admit(input, failure === 'missing-lifetime' ? undefined : { isCurrent: () => true }))
                .resolves.toMatchObject({ ok: false });
            expect(await repository.initialize()).toEqual(before);
        },
    );

    it('rechecks the host source immediately before committing a semantic admission', async () => {
        const repository = repositoryForReadyState();
        const before = await repository.initialize();
        const input = semanticInput();
        const original = repository.transact.bind(repository);
        repository.transact = async function<T>(operation: MemoryGovernanceTransaction<T>, guard?: MemoryGovernanceCommitGuard): Promise<T> {
            return original(async (draft) => {
                const result = await operation(draft);
                input.chatSemanticEvidence!.projections[0].source.text = 'Source changed after preparation';
                return result;
            }, guard);
        };
        await expect(createCoordinator(repository).admit(input, { isCurrent: () => true }))
            .resolves.toEqual({ ok: false, reason: 'chat_semantic_source_invalid' });
        expect(await repository.initialize()).toEqual(before);
    });

    it.each(['type_a', 'memory_candidate'] as const)('rejects extra conversation or note provenance for %s semantic evidence', async (origin) => {
        for (const extra of ['conversation', 'note']) {
            const repository = repositoryForReadyState();
            const before = await repository.initialize();
            const input = semanticInput();
            input.policy.origin = origin;
            if (origin === 'memory_candidate') { delete input.profileRecordId; delete input.profileKey; delete input.expectedTargetState; }
            if (extra === 'conversation') input.provenance = [{ kind: 'conversation',
                conversationIds: ['unproven-conversation', 'conversation-a'], observedAt: NOW.toISOString() }];
            else input.provenance.push({ kind: 'note', sourceRef: { path: 'unproven.md' } });
            await expect(createCoordinator(repository).admit(input, { isCurrent: () => true }))
                .resolves.toEqual({ ok: false, reason: 'invalid_admission_envelope' });
            expect(await repository.initialize()).toEqual(before);
        }
    });

    it.each(['type_a', 'memory_candidate'] as const)('requires current host evidence at %s Queue confirmation and preserves the receipt in the resulting revision', async (origin) => {
        const repository = repositoryForReadyState();
        const coordinator = createCoordinator(repository);
        const input = semanticInput(true);
        input.policy.origin = origin;
        if (origin === 'memory_candidate') { delete input.profileRecordId; delete input.profileKey; delete input.expectedTargetState; }
        const queued = await coordinator.admit(input, { isCurrent: () => true });
        if (!queued.ok || !queued.value.queueItem) throw new Error('semantic queue setup failed');
        const before = await repository.initialize();
        expect(before.memoryQueueItems[0].governanceAdmission?.chatSemanticReceipt).toEqual(input.chatSemanticReceipt);
        const confirm = { queueItemId: queued.value.queueItem.id, dataBoundaryAllowed: true };
        await expect(coordinator.confirmQueueItem(confirm)).resolves.toEqual({ ok: false, reason: 'chat_semantic_source_invalid' });
        expect(await repository.initialize()).toEqual(before);
        await expect(coordinator.confirmQueueItem({ ...confirm, chatSemanticEvidence: input.chatSemanticEvidence,
            lifetime: { isCurrent: () => true } })).resolves.toMatchObject({ ok: true });
        const after = await repository.initialize();
        expect(after.memoryQueueItems[0].status).toBe('applied');
        expect(after.revisions[0].chatSemanticReceipt).toEqual(input.chatSemanticReceipt);
    });

    it('rejects a source changed during semantic confirmation without applying the queue or creating a revision', async () => {
        const repository = repositoryForReadyState();
        const coordinator = createCoordinator(repository);
        const input = semanticInput(true);
        const queued = await coordinator.admit(input, { isCurrent: () => true });
        if (!queued.ok || !queued.value.queueItem) throw new Error('semantic queue setup failed');
        const before = await repository.initialize();
        const original = repository.transact.bind(repository);
        repository.transact = async function<T>(operation: MemoryGovernanceTransaction<T>, guard?: MemoryGovernanceCommitGuard): Promise<T> {
            return original(async (draft) => {
                const result = await operation(draft);
                input.chatSemanticEvidence!.candidate.meaning = 'task_instruction';
                return result;
            }, guard);
        };
        await expect(coordinator.confirmQueueItem({ queueItemId: queued.value.queueItem.id, dataBoundaryAllowed: true,
            chatSemanticEvidence: input.chatSemanticEvidence, lifetime: { isCurrent: () => true } }))
            .resolves.toEqual({ ok: false, reason: 'chat_semantic_source_invalid' });
        expect(await repository.initialize()).toEqual(before);
    });

    it.each(["before_operation", "before_commit"])("rejects expired producers at %s without a durable change", async (stage) => {
        const repository = repositoryForReadyState();
        const baseline = await repository.initialize();
        let release!: () => void;
        let reached!: () => void;
        const waiting = new Promise<void>((resolve) => { release = resolve; });
        const entered = new Promise<void>((resolve) => { reached = resolve; });
        const original = repository.transact.bind(repository);
        repository.transact = async function<T>(operation: MemoryGovernanceTransaction<T>, guard?: MemoryGovernanceCommitGuard): Promise<T> {
            return original(async (draft) => {
                if (stage === "before_operation") { reached(); await waiting; }
                const result = await operation(draft);
                if (stage === "before_commit") { reached(); await waiting; }
                return result;
            }, guard);
        };
        let current = true;
        const result = createCoordinator(repository).admit(typeAInput(), { isCurrent: () => current });
        await entered;
        current = false;
        release();
        await expect(result).resolves.toEqual({ ok: false, reason: "producer_not_current" });
        expect(await repository.initialize()).toEqual(baseline);
    });

    it("atomically admits a safe Type-A effect with event, exact links, and durable Profile outbox", async () => {
        const repository = repositoryForReadyState();
        const coordinator = createCoordinator(repository);

        await expect(coordinator.admit(typeAInput())).resolves.toMatchObject({
            ok: true,
            value: { decision: "silent_durable", claimId: expect.any(String) },
        });
        const state = await repository.initialize();
        expect(state.claims).toHaveLength(1);
        expect(state.claims[0]).toMatchObject({
            effect: "future_answers",
            lifecycle: "active",
            partition: { kind: "vault", key: "vault-a" },
        });
        expect(state.changeEvents).toEqual([
            expect.objectContaining({
                kind: "add",
                claimId: state.claims[0].id,
                undoSnapshotId: expect.any(String),
            }),
        ]);
        expect(state.undoSnapshots).toEqual([
            expect.objectContaining({
                restoreMode: "remove_added_claim",
                claimId: state.claims[0].id,
                revisions: [],
                projectionLinks: expect.arrayContaining([
                    expect.objectContaining({ target: expect.objectContaining({ kind: "prompt_projection" }) }),
                    expect.objectContaining({ target: expect.objectContaining({ kind: "type_a_profile" }) }),
                ]),
            }),
        ]);
        expect(state.projectionLinks).toEqual(expect.arrayContaining([
            expect.objectContaining({
                target: { kind: "prompt_projection", projectionId: `prompt:${state.claims[0].id}` },
                sourceFingerprintId: "source-type-a",
                ruleFingerprint: "type-a-admission-v1",
            }),
            expect.objectContaining({
                target: { kind: "type_a_profile", profileRecordId: "profile-a" },
            }),
        ]));
        expect(state.pendingOperations).toEqual([
            expect.objectContaining({
                kind: "profile_projection",
                claimId: state.claims[0].id,
                profileRecordId: "profile-a",
                state: "pending",
            }),
        ]);
        expect(state.memoryQueueItems).toHaveLength(0);
    });

    it("treats an exact Type-A source/rule replay as already committed despite a new extraction timestamp", async () => {
        const repository = repositoryForReadyState();
        const coordinator = createCoordinator(repository);
        const first = await coordinator.admit(typeAInput());
        expect(first).toMatchObject({ ok: true, value: { decision: "silent_durable" } });
        await markProfileProjectionApplied(repository);
        const beforeReplay = await repository.initialize();
        const replay = typeAInput();
        replay.summary = "Nondeterministic alternate wording from the same turn.";
        replay.provenance = [{
            kind: "conversation",
            conversationIds: ["conversation-a"],
            observedAt: "2026-07-11T09:00:00.000Z",
        }];
        replay.expectedTargetState = readTypeATargetGeneration(
            beforeReplay,
            "profile-a",
            VAULT_A_PARTITION,
        );

        await expect(coordinator.admit(replay)).resolves.toEqual(first);
        const afterReplay = await repository.initialize();
        expect(afterReplay.revisions).toEqual(beforeReplay.revisions);
        expect(afterReplay.changeEvents).toEqual(beforeReplay.changeEvents);
        expect(afterReplay.undoSnapshots).toEqual(beforeReplay.undoSnapshots);
        expect(afterReplay.pendingOperations).toEqual(beforeReplay.pendingOperations);
    });

    it("routes an unsafe silent candidate to prior review, then confirms queue and claim in one transaction", async () => {
        const repository = repositoryForReadyState();
        const coordinator = createCoordinator(repository);
        const input = memoryCandidateInput({ conflict: "present" });

        const queued = await coordinator.admit(input);
        expect(queued).toMatchObject({
            ok: true,
            value: {
                decision: "require_prior_review",
                queueItem: expect.objectContaining({ status: "suggested" }),
            },
        });
        let state = await repository.initialize();
        expect(state.claims).toHaveLength(0);
        expect(state.memoryQueueItems).toHaveLength(1);

        const queueItemId = state.memoryQueueItems[0].id;
        const confirmation = await coordinator.confirmQueueItem({
            queueItemId,
            dataBoundaryAllowed: true,
        });
        expect(confirmation).toMatchObject({
            ok: true,
            value: {
                claimId: expect.any(String),
                queueItem: expect.objectContaining({ id: queueItemId, status: "applied" }),
            },
        });
        await expect(coordinator.confirmQueueItem({
            queueItemId,
            dataBoundaryAllowed: true,
        })).resolves.toEqual(confirmation);
        state = await repository.initialize();
        expect(state.memoryQueueItems[0].status).toBe("applied");
        expect(state.claims).toHaveLength(1);
        expect(state.revisions[0].authority).toBe("explicit_user");
        expect(state.changeEvents[0].kind).toBe("add");
        expect(state.changeEvents[0].undoSnapshotId).toEqual(state.undoSnapshots[0].id);
        expect(state.undoSnapshots).toHaveLength(1);
        expect(state.projectionLinks).toEqual(expect.arrayContaining([
            expect.objectContaining({ target: { kind: "review_queue", itemId: queueItemId } }),
            expect.objectContaining({ target: expect.objectContaining({ kind: "prompt_projection" }) }),
        ]));
    });

    it("persists a text-free rejection marker and blocks only unchanged source/rule admission", async () => {
        const repository = repositoryForReadyState();
        const coordinator = createCoordinator(repository);
        const input = memoryCandidateInput({ conflict: "present" });
        const queued = await coordinator.admit(input);
        if (!queued.ok || !queued.value.queueItem) throw new Error("queue setup failed");

        const dismissal = await coordinator.dismissQueueItem({
            queueItemId: queued.value.queueItem.id,
        });
        expect(dismissal).toMatchObject({
            ok: true,
            value: { queueItem: expect.objectContaining({ status: "dismissed" }) },
        });
        await expect(coordinator.dismissQueueItem({
            queueItemId: queued.value.queueItem.id,
        })).resolves.toEqual(dismissal);
        let state = await repository.initialize();
        expect(state.suppressionMarkers).toEqual([
            expect.objectContaining({
                sourceFingerprintId: input.sourceFingerprintId,
                ruleFingerprint: input.ruleFingerprint,
                reason: "rejected",
            }),
        ]);
        expect(JSON.stringify(state.suppressionMarkers)).not.toContain(input.summary);
        await expect(coordinator.admit(input)).resolves.toEqual({
            ok: true,
            value: { decision: "reject" },
        });

        const changed = memoryCandidateInput({ conflict: "present" });
        changed.sourceFingerprintId = "source-note-b";
        changed.admissionKey = "memory-candidate-source-b";
        changed.provenance = [{ kind: "note", sourceRef: { path: "notes/source.md", sourceId: "source-b" } }];
        await expect(coordinator.admit(changed)).resolves.toMatchObject({
            ok: true,
            value: { decision: "require_prior_review" },
        });
        state = await repository.initialize();
        expect(state.memoryQueueItems.filter((item) => item.status === "suggested")).toHaveLength(1);
    });

    it("rechecks suppression inside the transaction and persists nothing", async () => {
        const initial = readyState();
        initial.suppressionMarkers.push({
            id: "marker-a",
            partition: { kind: "vault", key: "vault-a" },
            sourceFingerprintId: "source-type-a",
            ruleFingerprint: "type-a-admission-v1",
            reason: "forgotten",
            createdAt: NOW.toISOString(),
            updatedAt: NOW.toISOString(),
        });
        const repository = new InMemoryMemoryGovernanceRepository(
            new InMemoryMemoryGovernanceBackend(initial),
        );
        const coordinator = createCoordinator(repository);

        await expect(coordinator.admit(typeAInput())).resolves.toEqual({
            ok: true,
            value: { decision: "reject" },
        });
        const state = await repository.initialize();
        expect(state.claims).toHaveLength(0);
        expect(state.memoryQueueItems).toHaveLength(0);
        expect(state.changeEvents).toHaveLength(0);
    });

    it("is idempotent across restart and a later timestamp for the same exact admission", async () => {
        const repository = repositoryForReadyState();
        const first = createCoordinator(repository);
        await first.admit(typeAInput());
        const second = new MemoryAdmissionCoordinator({
            repository,
            opaqueVaultKey: "vault-a",
            now: () => new Date("2026-07-11T09:00:00.000Z"),
            idFactory: () => "restart-id-that-must-not-be-used",
        });

        await expect(second.admit(await typeAInputForCurrentState(repository))).resolves.toMatchObject({
            ok: true,
            value: { decision: "silent_durable", claimId: expect.any(String) },
        });
        const state = await repository.initialize();
        expect(state.claims).toHaveLength(1);
        expect(state.revisions).toHaveLength(1);
        expect(state.changeEvents).toHaveLength(1);
        expect(state.pendingOperations).toHaveLength(1);
    });

    it("returns the same prior-review queue row when the producer retries later", async () => {
        const repository = repositoryForReadyState();
        await createCoordinator(repository).admit(memoryCandidateInput({ conflict: "present" }));
        const restarted = new MemoryAdmissionCoordinator({
            repository,
            opaqueVaultKey: "vault-a",
            now: () => new Date("2026-07-11T10:00:00.000Z"),
        });

        await expect(restarted.admit(memoryCandidateInput({ conflict: "present" }))).resolves.toMatchObject({
            ok: true,
            value: {
                decision: "require_prior_review",
                queueItem: expect.objectContaining({ status: "suggested" }),
            },
        });
        expect((await repository.initialize()).memoryQueueItems).toHaveLength(1);
    });

    it("replaces the same exact Type-A projection without resuming a paused claim", async () => {
        const repository = repositoryForReadyState();
        const coordinator = createCoordinator(repository);
        await coordinator.admit(typeAInput());
        await repository.transact((draft) => {
            draft.claims[0].lifecycle = "paused";
            for (const operation of draft.pendingOperations) {
                if (operation.kind === "profile_projection") operation.state = "applied";
            }
        });

        const next = typeAInput();
        next.expectedTargetState = readTypeATargetGeneration(
            await repository.initialize(),
            "profile-a",
            VAULT_A_PARTITION,
        );
        next.summary = "Prefers concise answers with a short evidence list.";
        next.sourceFingerprintId = "source-type-a-updated";
        next.admissionKey = "type-a-profile-a-updated";
        next.provenance = [{
            kind: "conversation",
            conversationIds: ["conversation-a", "conversation-b"],
            observedAt: NOW.toISOString(),
        }];
        await expect(coordinator.admit(next)).resolves.toMatchObject({
            ok: true,
            value: { decision: "silent_durable" },
        });

        const state = await repository.initialize();
        expect(state.claims).toHaveLength(1);
        expect(state.claims[0].lifecycle).toBe("paused");
        expect(state.revisions).toHaveLength(2);
        expect(state.changeEvents.map((event) => event.kind)).toEqual(["add", "replace"]);
        expect(state.undoSnapshots).toHaveLength(1);
        expect(state.pendingOperations.filter((operation) => (
            operation.kind === "profile_projection" && operation.state === "pending"
        ))).toHaveLength(1);
    });

    it("preserves an existing user-authoritative revision from inferred replacement", async () => {
        const repository = repositoryForReadyState();
        const coordinator = createCoordinator(repository);
        await coordinator.admit(typeAInput());

        const inferred = typeAInput();
        inferred.expectedTargetState = readTypeATargetGeneration(
            await repository.initialize(),
            "profile-a",
            VAULT_A_PARTITION,
        );
        inferred.authority = "pa_inference";
        inferred.policy = {
            ...inferred.policy,
            authority: "pa_inference",
        };
        inferred.summary = "Inferred replacement";
        await expect(coordinator.admit(inferred)).resolves.toEqual({
            ok: false,
            reason: "user_authority_preserved",
        });
        const state = await repository.initialize();
        expect(state.revisions).toHaveLength(1);
        expect(state.revisions[0].summary).toBe("Prefers concise answers.");
    });

    it("rejects a stale Type-A target generation after a newer user correction", async () => {
        const repository = repositoryForReadyState();
        const admission = createCoordinator(repository);
        await admission.admit(typeAInput());
        await repository.transact((draft) => {
            for (const operation of draft.pendingOperations) {
                if (operation.kind === "profile_projection") operation.state = "applied";
            }
        });
        const staleTarget = readTypeATargetGeneration(
            await repository.initialize(),
            "profile-a",
            VAULT_A_PARTITION,
        );
        const lifecycle = new MemoryGovernanceCoordinator({
            repository,
            opaqueVaultKey: "vault-a",
            now: () => NOW,
            idFactory: (() => {
                let id = 0;
                return () => `correction-id-${++id}`;
            })(),
        });
        const claimId = (await repository.initialize()).claims[0].id;
        await expect(lifecycle.correct({
            claimId,
            summary: "Always keep the final answer concise.",
            scopeAllowed: true,
            dataBoundaryAllowed: true,
        })).resolves.toMatchObject({ ok: true });
        const afterCorrection = await repository.initialize();
        const stale = typeAInput();
        stale.summary = "Old extraction result";
        stale.sourceFingerprintId = "source-stale";
        stale.expectedTargetState = staleTarget;

        await expect(admission.admit(stale)).resolves.toEqual({
            ok: false,
            reason: "stale_type_a_batch",
        });
        const afterStale = await repository.initialize();
        expect(afterStale.revisions).toEqual(afterCorrection.revisions);
        expect(afterStale.changeEvents).toEqual(afterCorrection.changeEvents);
        expect(afterStale.pendingOperations).toEqual(afterCorrection.pendingOperations);

        await repository.transact((draft) => {
            for (const operation of draft.pendingOperations) {
                if (operation.kind === "profile_projection") operation.state = "applied";
            }
        });

        const laterExplicit = typeAInput();
        laterExplicit.summary = "Use concise answers with a one-line conclusion.";
        laterExplicit.sourceFingerprintId = "source-later-explicit";
        laterExplicit.expectedTargetState = readTypeATargetGeneration(
            await repository.initialize(),
            "profile-a",
            VAULT_A_PARTITION,
        );
        await expect(admission.admit(laterExplicit)).resolves.toMatchObject({
            ok: true,
            value: { decision: "silent_durable", claimId },
        });
        expect((await repository.initialize()).revisions.at(-1)?.summary)
            .toBe("Use concise answers with a one-line conclusion.");
    });

    it("does not relearn a forgotten migrated Type-A target from unchanged legacy evidence", async () => {
        const repository = repositoryForReadyState();
        await repository.transact((draft) => {
            draft.claims.push({
                id: "migrated-type-a-claim",
                partition: VAULT_A_PARTITION,
                memoryType: "preference",
                sensitivity: "low",
                applicability: { kind: "whole_vault" },
                activeRevisionId: "migrated-type-a-revision",
                effect: "future_answers",
                lifecycle: "active",
                createdAt: NOW.toISOString(),
                updatedAt: NOW.toISOString(),
            });
            draft.revisions.push({
                id: "migrated-type-a-revision",
                claimId: "migrated-type-a-claim",
                summary: "Prefers concise answers.",
                provenance: [{
                    kind: "conversation",
                    conversationIds: ["conversation-a"],
                    observedAt: NOW.toISOString(),
                }],
                authority: "explicit_user",
                createdAt: NOW.toISOString(),
            });
            for (const [id, target, relation] of [
                ["migrated-profile-link", { kind: "type_a_profile", profileRecordId: "profile-a" }, "origin"],
                ["migrated-prompt-link", { kind: "prompt_projection", projectionId: "prompt:migrated-type-a-claim" }, "derived_copy"],
            ] as const) {
                draft.projectionLinks.push({
                    id,
                    claimId: "migrated-type-a-claim",
                    target,
                    relation,
                    state: "active",
                    sourceFingerprintId: "migrated-type-a-claim",
                    ruleFingerprint: LEGACY_TYPE_A_ADOPTION_RULE_FINGERPRINT,
                    createdAt: NOW.toISOString(),
                });
            }
        });
        const lifecycle = new MemoryGovernanceCoordinator({
            repository,
            opaqueVaultKey: "vault-a",
            projectionCleanupPort: { cleanupExactProjection: async () => undefined },
            now: () => NOW,
            idFactory: (() => {
                let id = 0;
                return () => `legacy-forget-${++id}`;
            })(),
        });
        await expect(lifecycle.forget({ claimId: "migrated-type-a-claim" }))
            .resolves.toMatchObject({ ok: true });
        const forgotten = await repository.initialize();
        expect(forgotten.suppressionMarkers).toEqual(expect.arrayContaining([
            expect.objectContaining({
                reason: "forgotten",
                sourceFingerprintId: createTypeATargetSuppressionFingerprint("vault-a", "profile-a"),
                ruleFingerprint: TYPE_A_TARGET_SUPPRESSION_RULE_FINGERPRINT,
            }),
        ]));

        const replay = typeAInput();
        replay.sourceFingerprintId = "new-governed-evidence-fingerprint";
        replay.ruleFingerprint = "type-a-effect-admission-v1";
        replay.expectedTargetState = readTypeATargetGeneration(
            forgotten,
            "profile-a",
            VAULT_A_PARTITION,
        );
        await expect(createCoordinator(repository).admit(replay)).resolves.toEqual({
            ok: true,
            value: { decision: "reject" },
        });
        const afterReplay = await repository.initialize();
        expect(afterReplay.claims).toHaveLength(1);
        expect(afterReplay.revisions).toEqual([]);
        expect(afterReplay.changeEvents.filter((event) => event.kind === "add")).toEqual([]);
    });

    it("does not reject a Type-A baseline when only unrelated state changed", async () => {
        const repository = repositoryForReadyState();
        const baseline = typeAInput();
        await repository.transact((draft) => {
            draft.policyStates["vault-a"].typeAProcessedTurns = { unrelated: 7 };
        });

        await expect(createCoordinator(repository).admit(baseline)).resolves.toMatchObject({
            ok: true,
            value: { decision: "silent_durable" },
        });
    });

    it.each([
        ["vault-a", "vault-b"],
        ["vault-b", "vault-a"],
    ])("isolates the same vault-local Profile ID when links were inserted as %s then %s", async (
        firstVault,
        secondVault,
    ) => {
        const initial = readyState();
        initial.policyStates["vault-b"] = {
            version: 1,
            mode: "effect_based",
            contextProjectionMode: "governed",
        };
        const backend = new InMemoryMemoryGovernanceBackend(initial);
        const repositoryA = new InMemoryMemoryGovernanceRepository(backend);
        const repositoryB = new InMemoryMemoryGovernanceRepository(backend);
        const coordinatorByVault: Record<string, MemoryAdmissionCoordinator> = {
            "vault-a": new MemoryAdmissionCoordinator({
                repository: repositoryA,
                opaqueVaultKey: "vault-a",
                now: () => NOW,
                idFactory: (() => {
                    let id = 0;
                    return () => `vault-a-id-${++id}`;
                })(),
            }),
            "vault-b": new MemoryAdmissionCoordinator({
                repository: repositoryB,
                opaqueVaultKey: "vault-b",
                now: () => NOW,
                idFactory: (() => {
                    let id = 0;
                    return () => `vault-b-id-${++id}`;
                })(),
            }),
        };
        for (const vaultKey of [firstVault, secondVault]) {
            const input = typeAInput();
            input.summary = `Initial ${vaultKey}`;
            input.sourceFingerprintId = `source-${vaultKey}`;
            await expect(coordinatorByVault[vaultKey].admit(input)).resolves.toMatchObject({
                ok: true,
                value: { decision: "silent_durable" },
            });
        }
        await repositoryA.transact((draft) => {
            for (const operation of draft.pendingOperations) {
                if (operation.kind === "profile_projection") operation.state = "applied";
            }
        });

        const beforeUpdate = await repositoryA.initialize();
        const updateA = typeAInput();
        updateA.summary = "Updated only in vault-a";
        updateA.sourceFingerprintId = "source-vault-a-updated";
        updateA.expectedTargetState = readTypeATargetGeneration(
            beforeUpdate,
            "profile-a",
            VAULT_A_PARTITION,
        );
        await expect(coordinatorByVault["vault-a"].admit(updateA)).resolves.toMatchObject({
            ok: true,
            value: { decision: "silent_durable" },
        });

        const state = await repositoryA.initialize();
        const summariesByVault = Object.fromEntries(state.claims.map((claim) => {
            const revision = state.revisions.find((candidate) => candidate.id === claim.activeRevisionId);
            return [claim.partition.key, revision?.summary];
        }));
        expect(summariesByVault).toEqual({
            "vault-a": "Updated only in vault-a",
            "vault-b": "Initial vault-b",
        });
    });

    it("blocks a newer Profile revision while an older cross-connection projection write is in flight", async () => {
        const backend = new InMemoryMemoryGovernanceBackend(readyState());
        const repositoryA = new InMemoryMemoryGovernanceRepository(backend);
        const repositoryB = new InMemoryMemoryGovernanceRepository(backend);
        let idA = 0;
        let idB = 0;
        const admissionA = new MemoryAdmissionCoordinator({
            repository: repositoryA,
            opaqueVaultKey: "vault-a",
            now: () => NOW,
            idFactory: () => `connection-a-${++idA}`,
        });
        const admissionB = new MemoryAdmissionCoordinator({
            repository: repositoryB,
            opaqueVaultKey: "vault-a",
            now: () => NOW,
            idFactory: () => `connection-b-${++idB}`,
        });
        await expect(admissionA.admit(typeAInput())).resolves.toMatchObject({ ok: true });

        const started = createDeferred();
        const release = createDeferred();
        const profile = new Map<string, string>();
        const workerA = new MemoryProfileProjectionWorker({
            repository: repositoryA,
            opaqueVaultKey: "vault-a",
            now: () => NOW,
            applyProjection: async (input) => {
                started.resolve();
                await release.promise;
                profile.set(input.profileRecordId, input.summary);
            },
        });
        const oldProjection = workerA.resumePending();
        await started.promise;

        const replacement = typeAInput();
        replacement.summary = "Newest preference";
        replacement.sourceFingerprintId = "source-newest";
        replacement.expectedTargetState = readTypeATargetGeneration(
            await repositoryB.initialize(),
            "profile-a",
            VAULT_A_PARTITION,
        );
        await expect(admissionB.admit(replacement)).resolves.toEqual({
            ok: false,
            reason: "claim_operation_pending",
        });

        release.resolve();
        await expect(oldProjection).resolves.toMatchObject({ pending: [] });
        expect(profile.get("profile-a")).toBe("Prefers concise answers.");

        await expect(admissionB.admit(replacement)).resolves.toMatchObject({
            ok: true,
            value: { decision: "silent_durable" },
        });
        const workerB = new MemoryProfileProjectionWorker({
            repository: repositoryB,
            opaqueVaultKey: "vault-a",
            now: () => NOW,
            applyProjection: async (input) => {
                profile.set(input.profileRecordId, input.summary);
            },
        });
        await expect(workerB.resumePending()).resolves.toMatchObject({ pending: [] });
        expect(profile.get("profile-a")).toBe("Newest preference");
    });

    it("derives runtime guarantees internally instead of trusting producer capability claims", async () => {
        const repository = repositoryForReadyState();
        const coordinator = createCoordinator(repository);
        const input = typeAInput();
        (input.policy as unknown as Record<string, unknown>).recoverySupport = "unavailable";

        await expect(coordinator.admit(input)).resolves.toMatchObject({
            ok: true,
            value: { decision: "silent_durable" },
        });
        const state = await repository.initialize();
        expect(state.claims).toHaveLength(1);
    });

    it("undoes an automatic addition to a text-free tombstone with exact cleanup and suppression", async () => {
        const repository = repositoryForReadyState();
        const admission = createCoordinator(repository);
        const admitted = await admission.admit(typeAInput());
        if (!admitted.ok || !admitted.value.claimId) throw new Error("admission failed");
        await markProfileProjectionApplied(repository);
        const stateBefore = await repository.initialize();
        const addEvent = stateBefore.changeEvents[0];
        const lifecycle = new MemoryGovernanceCoordinator({
            repository,
            opaqueVaultKey: "vault-a",
            now: () => NOW,
            idFactory: (() => {
                let id = 0;
                return () => `undo-id-${++id}`;
            })(),
        });

        const firstUndo = await lifecycle.undoRecentChange({ eventId: addEvent.id });
        expect(firstUndo).toMatchObject({ ok: true, value: { claimId: admitted.value.claimId } });
        const restartedLifecycle = new MemoryGovernanceCoordinator({
            repository,
            opaqueVaultKey: "vault-a",
            now: () => new Date(NOW.getTime() + 60_000),
            idFactory: () => "response-loss-retry-id",
        });
        await expect(restartedLifecycle.undoRecentChange({ eventId: addEvent.id })).resolves.toEqual(firstUndo);
        const state = await repository.initialize();
        expect(state.claims[0]).toMatchObject({
            id: admitted.value.claimId,
            lifecycle: "undone_add_tombstone",
            effect: "none",
        });
        expect(state.claims[0].activeRevisionId).toBeUndefined();
        expect(state.revisions).toHaveLength(0);
        expect(state.projectionLinks.every((link) => link.state === "redacted")).toBe(true);
        expect(state.undoSnapshots).toHaveLength(0);
        expect(state.changeEvents.map((event) => event.kind)).toEqual(["add", "undo"]);
        expect(state.changeEvents.filter((event) => event.kind === "undo")).toHaveLength(1);
        expect(state.suppressionMarkers).toEqual([
            expect.objectContaining({
                sourceFingerprintId: "source-type-a",
                ruleFingerprint: "type-a-admission-v1",
                reason: "rejected",
            }),
        ]);
        expect(JSON.stringify(state.suppressionMarkers)).not.toContain("Prefers concise answers");
        expect(state.pendingOperations).toEqual([
            expect.objectContaining({
                kind: "profile_projection",
                action: "remove",
                claimId: admitted.value.claimId,
                profileRecordId: "profile-a",
                projectionLinkId: expect.any(String),
                state: "pending",
            }),
        ]);
        await expect(admission.admit(await typeAInputForCurrentState(repository))).resolves.toEqual({
            ok: true,
            value: { decision: "reject" },
        });

        const removeProjection = jest.fn(async () => undefined);
        const removalWorker = new MemoryProfileProjectionWorker({
            repository,
            opaqueVaultKey: "vault-a",
            now: () => NOW,
            applyProjection: async () => undefined,
            removeProjection,
        });
        await expect(removalWorker.resumePending()).resolves.toEqual({
            completed: [admitted.value.claimId],
            pending: [],
        });
        expect(removeProjection).toHaveBeenCalledWith(expect.objectContaining({
            claimId: admitted.value.claimId,
            profileRecordId: "profile-a",
        }));
        const changed = typeAInput();
        changed.expectedTargetState = readTypeATargetGeneration(
            await repository.initialize(),
            "profile-a",
            VAULT_A_PARTITION,
        );
        changed.summary = "Prefers concise answers with evidence.";
        changed.sourceFingerprintId = "source-type-a-new-turn";
        changed.provenance = [{
            kind: "conversation",
            conversationIds: ["conversation-a", "conversation-b"],
            observedAt: NOW.toISOString(),
        }];
        await expect(admission.admit(changed)).resolves.toMatchObject({
            ok: true,
            value: { decision: "silent_durable", claimId: admitted.value.claimId },
        });
        const readmitted = await repository.initialize();
        expect(readmitted.claims[0]).toMatchObject({
            id: admitted.value.claimId,
            lifecycle: "active",
            effect: "future_answers",
        });
        expect(readmitted.revisions).toEqual([
            expect.objectContaining({ summary: "Prefers concise answers with evidence." }),
        ]);
        expect(readmitted.changeEvents.map((event) => event.kind)).toEqual(["add", "undo", "add"]);
        expect(readmitted.undoSnapshots).toEqual([
            expect.objectContaining({ restoreMode: "remove_added_claim" }),
        ]);
    });

    it("journals Type-A Add Undo as a text-free removal and rollback does not revive the claim", async () => {
        const repository = repositoryForCompatibilityState();
        const admission = createCoordinator(repository);
        const admitted = await admission.admit(typeAInput());
        if (!admitted.ok || !admitted.value.claimId) throw new Error("admission failed");
        await markProfileProjectionApplied(repository);
        const addEvent = (await repository.initialize()).changeEvents[0];
        const lifecycle = createLifecycleCoordinator(repository, NOW);

        await expect(lifecycle.undoRecentChange({ eventId: addEvent.id })).resolves.toMatchObject({ ok: true });
        const state = await repository.initialize();
        expect(state.migrationDeltas.map((delta) => delta.sequence)).toEqual([1, 2]);
        expect(state.migrationDeltas.map((delta) => delta.kind)).toEqual([
            "claim_added",
            "claim_removed",
        ]);
        const removals = state.migrationDeltas.filter((delta) => delta.kind === "claim_removed");
        expect(removals).toEqual([
            expect.objectContaining({
                entityId: admitted.value.claimId,
            }),
        ]);
        expect(removals.every((delta) => (
            delta.payloadEntryId === undefined && delta.payloadChecksum === undefined
        ))).toBe(true);
        expect(JSON.stringify(removals)).not.toContain("Prefers concise answers");

        const rollback = buildLegacyMemoryRollbackProjection(state, "vault-a", NOW);
        expect(rollback).toMatchObject({
            ok: true,
            projection: { records: [], memoryQueueItems: [] },
            lastDeltaSequence: 2,
        });
    });

    it("journals Memory Candidate Add Undo with queue/claim removals and rollback revives neither", async () => {
        const repository = repositoryForCompatibilityState();
        const admission = createCoordinator(repository);
        const admitted = await admission.admit(memoryCandidateInput());
        if (!admitted.ok || !admitted.value.claimId || !admitted.value.queueItem) {
            throw new Error("admission failed");
        }
        const addEvent = (await repository.initialize()).changeEvents[0];
        const lifecycle = createLifecycleCoordinator(repository, NOW);

        await expect(lifecycle.undoRecentChange({ eventId: addEvent.id })).resolves.toMatchObject({ ok: true });
        const state = await repository.initialize();
        expect(state.migrationDeltas.map((delta) => delta.sequence)).toEqual([1, 2, 3, 4]);
        expect(state.migrationDeltas.map((delta) => delta.kind)).toEqual([
            "queue_changed",
            "claim_added",
            "queue_removed",
            "claim_removed",
        ]);
        const removals = state.migrationDeltas.filter((delta) => (
            delta.kind === "claim_removed" || delta.kind === "queue_removed"
        ));
        expect(removals).toEqual([
            expect.objectContaining({
                kind: "queue_removed",
                entityId: admitted.value.queueItem.id,
            }),
            expect.objectContaining({
                kind: "claim_removed",
                entityId: admitted.value.claimId,
            }),
        ]);
        expect(removals.every((delta) => (
            delta.payloadEntryId === undefined && delta.payloadChecksum === undefined
        ))).toBe(true);
        expect(JSON.stringify(removals)).not.toContain("Prefers concise release notes");

        const rollback = buildLegacyMemoryRollbackProjection(state, "vault-a", NOW);
        expect(rollback).toMatchObject({
            ok: true,
            projection: { records: [], memoryQueueItems: [] },
            lastDeltaSequence: 4,
        });
    });

    it("keeps automatic Add Undo available through the inclusive seven-day boundary only", async () => {
        const inclusiveRepository = repositoryForCompatibilityState();
        await createCoordinator(inclusiveRepository).admit(typeAInput());
        await markProfileProjectionApplied(inclusiveRepository);
        const inclusiveEvent = (await inclusiveRepository.initialize()).changeEvents[0];
        await expect(createLifecycleCoordinator(
            inclusiveRepository,
            new Date(NOW.getTime() + SEVEN_DAYS_MS),
        ).undoRecentChange({ eventId: inclusiveEvent.id })).resolves.toMatchObject({ ok: true });

        const expiredRepository = repositoryForCompatibilityState();
        await createCoordinator(expiredRepository).admit(typeAInput());
        await markProfileProjectionApplied(expiredRepository);
        const expiredEvent = (await expiredRepository.initialize()).changeEvents[0];
        await expect(createLifecycleCoordinator(
            expiredRepository,
            new Date(NOW.getTime() + SEVEN_DAYS_MS + 1),
        ).undoRecentChange({ eventId: expiredEvent.id })).resolves.toEqual({
            ok: false,
            reason: "undo_expired",
        });
        const expiredState = await expiredRepository.initialize();
        expect(expiredState.claims[0].lifecycle).toBe("active");
        expect(expiredState.changeEvents.map((event) => event.kind)).toEqual(["add"]);
    });

    it("commits one Add Undo after the transaction callback is replayed by a CAS conflict", async () => {
        const repository = repositoryForCompatibilityState();
        const admitted = await createCoordinator(repository).admit(typeAInput());
        if (!admitted.ok || !admitted.value.claimId) throw new Error("admission failed");
        await markProfileProjectionApplied(repository);
        const addEvent = (await repository.initialize()).changeEvents[0];
        const replayingRepository = replayFirstTransactionAfterUnrelatedCommit(repository);
        const lifecycle = createLifecycleCoordinator(replayingRepository, NOW);

        await expect(lifecycle.undoRecentChange({ eventId: addEvent.id })).resolves.toMatchObject({ ok: true });
        const state = await repository.initialize();
        expect(state.policyStates["vault-a"].typeAProcessedTurns).toEqual({ unrelated: 7 });
        expect(state.changeEvents.map((event) => event.kind)).toEqual(["add", "undo"]);
        expect(state.suppressionMarkers).toHaveLength(1);
        expect(state.pendingOperations.filter((operation) => (
            operation.kind === "profile_projection" && operation.action === "remove"
        ))).toHaveLength(1);
        expect(state.migrationDeltas.map((delta) => delta.kind)).toEqual([
            "claim_added",
            "claim_removed",
        ]);
        expect(buildLegacyMemoryRollbackProjection(state, "vault-a", NOW)).toMatchObject({
            ok: true,
            projection: { records: [], memoryQueueItems: [] },
        });
    });

    it("binds explicit user instructions to one live action identity with stable replay and explicit Undo", async () => {
        const repository = repositoryForReadyState();
        const admission = createCoordinator(repository);
        const input = explicitInstructionInput();

        await expect(admission.admit(input, { isCurrent: () => true }))
            .resolves.toMatchObject({ ok: true, value: { decision: "silent_durable" } });
        const first = await repository.initialize();
        expect(first.revisions).toHaveLength(1);
        expect(first.changeEvents).toHaveLength(1);
        expect(first.undoSnapshots).toHaveLength(1);

        input.expectedTargetState = readTypeATargetGeneration(
            first,
            input.profileRecordId!,
            VAULT_A_PARTITION,
        );
        await expect(admission.admit(input, { isCurrent: () => true })).resolves.toMatchObject({
            ok: true,
            value: {
                decision: "silent_durable",
                claimId: first.claims[0].id,
                revisionId: first.revisions[0].id,
                eventId: first.changeEvents[0].id,
            },
        });
        const replayState = await repository.initialize();
        expect(replayState.claims).toEqual(first.claims);
        expect(replayState.revisions).toEqual(first.revisions);
        expect(replayState.changeEvents).toEqual(first.changeEvents);
        expect(replayState.undoSnapshots).toEqual(first.undoSnapshots);

        const changed = explicitInstructionInput("I prefer very detailed replies.");
        changed.expectedTargetState = readTypeATargetGeneration(
            await repository.initialize(),
            changed.profileRecordId!,
            VAULT_A_PARTITION,
        );
        await expect(admission.admit(changed, { isCurrent: () => true })).resolves.toMatchObject({
            ok: false,
            reason: "explicit_action_conflict",
        });
        expect((await repository.initialize()).revisions).toHaveLength(1);
    });

    it("requires a live lifetime for explicit instructions and never replays a superseded action", async () => {
        const repository = repositoryForReadyState();
        const admission = createCoordinator(repository);
        const input = explicitInstructionInput();

        await expect(admission.admit(input)).resolves.toMatchObject({
            ok: false,
            reason: "explicit_lifetime_required",
        });

        await expect(admission.admit(input, { isCurrent: () => true })).resolves.toMatchObject({ ok: true });
        const created = await repository.initialize();
        await markProfileProjectionApplied(repository);
        await expect(createLifecycleCoordinator(repository, new Date(NOW.getTime() + 1)).correct({
            claimId: created.claims[0].id,
            summary: "Prefer detailed replies.",
            scopeAllowed: true,
            dataBoundaryAllowed: true,
            expectedRevisionId: created.revisions[0].id,
        })).resolves.toMatchObject({ ok: true });

        const replay = explicitInstructionInput();
        replay.expectedTargetState = readTypeATargetGeneration(
            await repository.initialize(),
            replay.profileRecordId!,
            VAULT_A_PARTITION,
        );
        await expect(admission.admit(replay, { isCurrent: () => true })).resolves.toMatchObject({
            ok: false,
            reason: "explicit_action_superseded",
        });
    });

    it("removes only the exact automatic Memory Candidate queue row on Add Undo", async () => {
        const repository = repositoryForReadyState();
        const admission = createCoordinator(repository);
        const admitted = await admission.admit(memoryCandidateInput());
        expect(admitted).toMatchObject({ ok: true, value: { decision: "silent_durable" } });
        await repository.transact((draft) => {
            draft.memoryQueueItems.push({
                ...draft.memoryQueueItems[0],
                id: "unrelated-queue",
                claim: "Unrelated candidate",
                governanceAdmission: {
                    ...draft.memoryQueueItems[0].governanceAdmission!,
                    admissionKey: "unrelated",
                },
            });
        });
        const addEvent = (await repository.initialize()).changeEvents[0];
        const lifecycle = new MemoryGovernanceCoordinator({
            repository,
            opaqueVaultKey: "vault-a",
            now: () => NOW,
            idFactory: (() => {
                let id = 0;
                return () => `queue-undo-id-${++id}`;
            })(),
        });

        await expect(lifecycle.undoRecentChange({ eventId: addEvent.id })).resolves.toMatchObject({ ok: true });
        const state = await repository.initialize();
        expect(state.memoryQueueItems.map((item) => item.id)).toEqual(["unrelated-queue"]);
        expect(state.projectionLinks.filter((link) => link.target.kind === "review_queue"))
            .toEqual([expect.objectContaining({ state: "redacted" })]);
    });
});

function createCoordinator(repository: InMemoryMemoryGovernanceRepository): MemoryAdmissionCoordinator {
    let id = 0;
    return new MemoryAdmissionCoordinator({
        repository,
        opaqueVaultKey: "vault-a",
        now: () => NOW,
        idFactory: () => `admission-id-${++id}`,
    });
}

function repositoryForReadyState(): InMemoryMemoryGovernanceRepository {
    return new InMemoryMemoryGovernanceRepository(
        new InMemoryMemoryGovernanceBackend(readyState()),
    );
}

function repositoryForCompatibilityState(): InMemoryMemoryGovernanceRepository {
    return new InMemoryMemoryGovernanceRepository(
        new InMemoryMemoryGovernanceBackend(compatibilityState()),
    );
}

function readyState() {
    const state = createEmptyDeviceMemoryGovernanceStateV1();
    state.policyStates["vault-a"] = {
        version: 1,
        mode: "effect_based",
        contextProjectionMode: "governed",
    };
    return state;
}

function compatibilityState() {
    const state = readyState();
    const rollbackExpiresAt = new Date(NOW.getTime() + SEVEN_DAYS_MS).toISOString();
    const policyValue = {
        kind: "policy" as const,
        confirmedMemoryCount: 0,
        memoryAutoAcceptPaused: false,
    };
    state.migrationStates["vault-a"] = {
        migrationRunId: "migration-vault-a",
        phase: "compatibility",
        sourceHash: "legacy-source-vault-a",
        cutoverSequence: 0,
        rollbackExpiresAt,
    };
    state.rollbackPayloadEntries.push({
        id: "rollback-policy-vault-a",
        migrationRunId: "migration-vault-a",
        partition: { kind: "vault", key: "vault-a" },
        entityId: "policy-vault-a",
        value: policyValue,
        checksum: checksumLegacyRollbackValue(policyValue),
        expiresAt: rollbackExpiresAt,
    });
    return state;
}

function createLifecycleCoordinator(
    repository: MemoryGovernanceRepository,
    now: Date,
): MemoryGovernanceCoordinator {
    let id = 0;
    return new MemoryGovernanceCoordinator({
        repository,
        opaqueVaultKey: "vault-a",
        now: () => now,
        idFactory: () => `lifecycle-id-${++id}`,
    });
}

function replayFirstTransactionAfterUnrelatedCommit(
    repository: InMemoryMemoryGovernanceRepository,
): MemoryGovernanceRepository {
    let replayed = false;
    return {
        initialize: () => repository.initialize(),
        async transact<T>(operation: MemoryGovernanceTransaction<T>): Promise<T> {
            if (!replayed) {
                replayed = true;
                const discardedDraft = await repository.initialize();
                await operation(discardedDraft);
                await repository.transact((draft) => {
                    draft.policyStates["vault-a"].typeAProcessedTurns = { unrelated: 7 };
                });
            }
            return repository.transact(operation);
        },
        subscribe: (listener) => repository.subscribe(listener),
        dispose: () => Promise.resolve(),
    };
}

async function markProfileProjectionApplied(
    repository: InMemoryMemoryGovernanceRepository,
): Promise<void> {
    await repository.transact((draft) => {
        for (const operation of draft.pendingOperations) {
            if (operation.kind === "profile_projection" && operation.state === "pending") {
                operation.state = "applied";
            }
        }
    });
}

async function typeAInputForCurrentState(
    repository: InMemoryMemoryGovernanceRepository,
): Promise<GovernedMemoryAdmissionInput> {
    const input = typeAInput();
    input.expectedTargetState = readTypeATargetGeneration(
        await repository.initialize(),
        "profile-a",
        VAULT_A_PARTITION,
    );
    return input;
}

function typeAInput(): GovernedMemoryAdmissionInput {
    return {
        policy: silentPolicy("type_a"),
        summary: "Prefers concise answers.",
        memoryType: "preference",
        sensitivity: "low",
        authority: "explicit_user",
        effect: "future_answers",
        applicability: { kind: "whole_vault" },
        provenance: [{
            kind: "conversation",
            conversationIds: ["conversation-a"],
            observedAt: NOW.toISOString(),
        }],
        sourceFingerprintId: "source-type-a",
        ruleFingerprint: "type-a-admission-v1",
        admissionKey: "type-a-profile-a",
        profileRecordId: "profile-a",
        expectedTargetState: { state: "absent", profileRecordId: "profile-a" },
        queueInput: {
            type: "memory_candidate",
            title: "Review learned preference",
            claim: "Prefers concise answers.",
            scope: { kind: "whole_vault" },
            sourceRefs: [],
            originSurface: "memory",
            admissionReason: "memory_confirmation_required",
            dataBoundarySnapshotId: "boundary-a",
        },
    };
}

function memoryCandidateInput(
    policyOverrides: Partial<GovernedMemoryAdmissionInput["policy"]> = {},
): GovernedMemoryAdmissionInput {
    return {
        policy: silentPolicy("memory_candidate", policyOverrides),
        summary: "Prefers concise release notes.",
        memoryType: "preference",
        sensitivity: "low",
        authority: "pa_inference",
        effect: "future_answers",
        applicability: { kind: "current_note", paths: ["notes/source.md"] },
        provenance: [{ kind: "note", sourceRef: { path: "notes/source.md", sourceId: "source-a" } }],
        sourceFingerprintId: "source-note-a",
        ruleFingerprint: "memory-candidate-admission-v1",
        admissionKey: "memory-candidate-source-a",
        queueInput: {
            type: "memory_candidate",
            title: "Remember release-note preference",
            claim: "Prefers concise release notes.",
            scope: { kind: "current_note", paths: ["notes/source.md"] },
            sourceRefs: [{ path: "notes/source.md", sourceId: "source-a" }],
            originSurface: "pagelet",
            admissionReason: "memory_confirmation_required",
            dataBoundarySnapshotId: "boundary-a",
            metadata: { memoryType: "preference", sensitivity: "low" },
        },
    };
}

function explicitInstructionInput(summary = "I prefer concise replies."): GovernedMemoryAdmissionInput {
    return {
        policy: silentPolicy("explicit_user_instruction", { authority: "explicit_user" }),
        summary,
        memoryType: "preference",
        sensitivity: "low",
        authority: "explicit_user",
        effect: "future_answers",
        applicability: { kind: "whole_vault" },
        provenance: [{
            kind: "conversation",
            conversationIds: ["conversation-a"],
            observedAt: NOW.toISOString(),
        }],
        sourceFingerprintId: "explicit-source-a",
        ruleFingerprint: "explicit-user-instruction-v1",
        admissionKey: "explicit-action-a",
        actionIdentity: "explicit-identity-a",
        actionFingerprint: `explicit-fingerprint:${summary}`,
        profileRecordId: "profile-a",
        profileKey: "semantic-1234abcd",
        expectedTargetState: { state: "absent", profileRecordId: "profile-a" },
        queueInput: {
            type: "memory_candidate",
            title: "Explicit Memory action",
            claim: summary,
            scope: { kind: "whole_vault" },
            sourceRefs: [],
            originSurface: "chat",
            admissionReason: "memory_confirmation_required",
            dataBoundarySnapshotId: "boundary-a",
        },
    };
}

function silentPolicy(
    origin: "type_a" | "memory_candidate" | "explicit_user_instruction",
    overrides: Partial<GovernedMemoryAdmissionInput["policy"]> = {},
): GovernedMemoryAdmissionInput["policy"] {
    return {
        origin,
        memoryType: "preference",
        authority: origin === "type_a" ? "explicit_user" : "pa_inference",
        persistenceIntent: "durable",
        effect: "future_answers",
        provenanceValidity: "valid",
        sourceBacking: "source_backed",
        sensitivity: "low",
        scope: "current_vault",
        conflict: "absent",
        durableTaskConstraint: "absent",
        dataBoundary: "allowed",
        writeAuthority: "none",
        networkAuthority: "none",
        externalActionAuthority: "none",
        policyCompliance: "allowed",
        ephemeralContextEligibility: "eligible",
        ...overrides,
    };
}

function createDeferred(): { promise: Promise<void>; resolve: () => void } {
    let resolve!: () => void;
    const promise = new Promise<void>((next) => {
        resolve = () => next();
    });
    return { promise, resolve };
}

describe("B-199 agent insight memory", () => {
    it("silently admits a low-risk typed insight, excludes it from ordinary background, and selects it per request", async () => {
        const repository = repositoryForReadyState();
        const insight = agentInsight();
        const summary = agentInsightSummary(insight);
        const input = agentInsightInput(insight, summary, { conflict: "absent" });
        await expect(createCoordinator(repository).admit(input, { isCurrent: () => true }))
            .resolves.toMatchObject({ ok: true, value: { decision: "silent_durable" } });
        const state = await repository.initialize();
        const claim = state.claims.find(candidate => candidate.memoryType === "project_context")!;
        const revision = state.revisions.find(candidate => candidate.id === claim.activeRevisionId)!;
        expect(claim.applicability).toEqual({ kind: "custom", label: "cross-team handoff scheduling" });
        expect(revision.agentInsight).toEqual(insight);
        expect(revision.authority).toBe("pa_inference");

        expect(selectGovernedMemoryUse({
            vaultScopeKey: "vault-a",
            currentScope: { tags: [] },
            claims: state.claims,
            revisions: state.revisions,
            suppressionMarkers: state.suppressionMarkers,
            pendingOperations: state.pendingOperations,
            claimSuppressionFingerprints: {},
            includeVaultInsights: false,
            vaultInsights: null,
            currentDataBoundaryFingerprint: "boundary-a",
            dataBoundaryAllowed: () => true,
        }).usedClaimIds).toEqual([]);

        const selected = selectAgentInsights({
            prompt: "Schedule the cross-team handoff for the next release",
            vaultScopeKey: "vault-a",
            claims: state.claims,
            revisions: state.revisions,
            suppressionMarkers: state.suppressionMarkers,
            pendingOperations: state.pendingOperations,
            isDependencyAllowed: () => true,
        });
        expect(selected.selected).toEqual([{
            claimId: claim.id,
            revisionId: revision.id,
            mentionId: `PA-insight:${revision.id}`,
        }]);
        expect(selected.context).toContain("cross-team handoff");
        expect(selected.context).toContain(`PA-insight:${revision.id}`);
    });

    it("keeps PA authorship when a user confirms a conflicting typed insight", async () => {
        const repository = repositoryForCompatibilityState();
        const insight = agentInsight();
        const summary = agentInsightSummary(insight);
        const input = agentInsightInput(insight, summary, { conflict: "present" });
        const queued = await createCoordinator(repository).admit(input, { isCurrent: () => true });
        if (!queued.ok || !queued.value.queueItem) throw new Error("typed insight review queue was not created");
        const queueItemId = queued.value.queueItem.id;
        const pending = await repository.initialize();
        expect(pending.schemaVersion).toBe(4);
        expect(pending.migrationStates["vault-a"].phase).toBe("governed_preserving_legacy");

        await expect(createCoordinator(repository).confirmQueueItem({
            queueItemId,
            dataBoundaryAllowed: true,
        })).resolves.toMatchObject({ ok: false, reason: "insight_source_unavailable" });
        await expect(createCoordinator(repository).confirmQueueItem({
            queueItemId,
            dataBoundaryAllowed: true,
            lifetime: { isCurrent: () => true },
        })).resolves.toMatchObject({ ok: true });
        const state = await repository.initialize();
        const claim = state.claims.find(candidate => candidate.memoryType === "project_context")!;
        const revision = state.revisions.find(candidate => candidate.id === claim.activeRevisionId)!;
        expect(revision.authority).toBe("pa_inference");
        expect(revision.agentInsight?.authorityOrigin).toBe("pa_inference");
        expect(state.memoryQueueItems.find(item => item.id === queueItemId)?.status).toBe("applied");
    });

    it("refines PA's observation under its original claim and forgets every revision's queue copy", async () => {
        const repository = repositoryForReadyState();
        const coordinator = createCoordinator(repository);
        const lifetime = { isCurrent: () => true };
        const original = agentInsight();
        await coordinator.admit(agentInsightInput(original, agentInsightSummary(original), {}), lifetime);
        const [claim] = (await repository.initialize()).claims;
        const extra = { ...original.evidence[0], conversationId: "handoff-b", messageId: "second-user",
            contentHash: stableHash("The buyer confirmed the procurement wait in this handoff.") };
        const refined = agentInsight({ runId: "next-run", callId: "next-call",
            evidence: [...original.evidence, extra],
            dependencies: [...original.dependencies, { kind: "conversation", conversationId: extra.conversationId,
                messageId: extra.messageId, role: extra.role, contentHash: extra.contentHash }],
            conclusion: "Check procurement lead time when a handoff needs a purchase." });
        const update = agentInsightInput(refined, agentInsightSummary(refined), {});
        update.insightTarget = { claimId: claim.id, revisionId: claim.activeRevisionId! };
        await expect(coordinator.admit(update, lifetime)).resolves.toMatchObject({
            ok: true, value: { decision: "silent_durable", claimId: claim.id },
        });
        const after = await repository.initialize();
        expect(after.claims).toHaveLength(1);
        expect(after.revisions.find(revision => revision.id === after.claims[0].activeRevisionId))
            .toMatchObject({ claimId: claim.id, supersedesRevisionId: claim.activeRevisionId,
                authority: "pa_inference", agentInsight: refined });
        const queueCopies = after.memoryQueueItems.map(item => item.claim);
        expect(queueCopies).toEqual(expect.arrayContaining([original.conclusion, refined.conclusion]));
        const contested = agentInsight({
            ...refined, runId: "review-run", callId: "review-call", conclusion: "A different cause is possible.",
            evidence: [...refined.evidence, { ...extra, messageId: "third-user" }],
        });
        const review = agentInsightInput(contested, contested.conclusion, { conflict: "present" });
        review.insightTarget = { claimId: claim.id, revisionId: after.claims[0].activeRevisionId! };
        await expect(coordinator.admit(review, lifetime)).resolves.toMatchObject({
            ok: true, value: { decision: "require_prior_review", queueItem: { claim: contested.conclusion } },
        });
        const governance = new MemoryGovernanceCoordinator({
            repository, opaqueVaultKey: "vault-a", now: () => NOW,
            projectionCleanupPort: { cleanupExactProjection: async () => {} },
        });
        await expect(governance.forget({ claimId: claim.id })).resolves.toMatchObject({ ok: true });
        expect((await repository.initialize()).memoryQueueItems).toHaveLength(0);
    });

    it("corrects the active insight while retaining the old revision and body-free dependencies", async () => {
        const repository = repositoryForReadyState();
        const insight = agentInsight();
        const summary = agentInsightSummary(insight);
        const admitted = await createCoordinator(repository).admit(
            agentInsightInput(insight, summary, { conflict: "absent" }),
            { isCurrent: () => true },
        );
        if (!admitted.ok || !admitted.value.claimId) throw new Error("typed insight setup failed");
        const before = await repository.initialize();
        const oldRevision = before.revisions.find(candidate => candidate.id === before.claims
            .find(claim => claim.id === admitted.value.claimId)!.activeRevisionId)!;
        const corrected: AgentInsightRevision = {
            ...insight,
            conclusion: "Wait primarily for procurement approval during cross-team scheduling.",
            authorityOrigin: "user_correction",
            correction: {
                origin: "chat_user_message",
                observedAt: NOW.toISOString(),
                runId: "run-b",
                userMessageId: "user-b",
                userPromptHash: stableHash("The waits were procurement approvals."),
            },
        };
        const governance = new MemoryGovernanceCoordinator({
            repository,
            opaqueVaultKey: "vault-a",
            now: () => NOW,
            idFactory: () => `correction-${Math.random().toString(36).slice(2, 8)}`,
        });
        const correction = await governance.correct({
            claimId: admitted.value.claimId,
            summary: agentInsightSummary(corrected),
            scopeAllowed: true,
            dataBoundaryAllowed: true,
            expectedRevisionId: oldRevision.id,
            agentInsight: corrected,
        });
        expect(correction).toMatchObject({ ok: true });
        const after = await repository.initialize();
        const claim = after.claims.find(candidate => candidate.id === admitted.value.claimId)!;
        const newRevision = after.revisions.find(candidate => candidate.id === claim.activeRevisionId)!;
        expect(newRevision.authority).toBe("user_correction");
        expect(newRevision.agentInsight?.correction?.origin).toBe("chat_user_message");
        expect(newRevision.agentInsight?.dependencies).toEqual(insight.dependencies);
        expect(after.revisions).toContainEqual(oldRevision);
    });

    it("keeps one stable evidence identity across runs and blocks revival after real governance Forget", async () => {
        const repository = repositoryForReadyState();
        const first = agentInsight();
        const admitted = await createCoordinator(repository).admit(
            agentInsightInput(first, agentInsightSummary(first), { conflict: "absent" }),
            { isCurrent: () => true },
        );
        if (!admitted.ok || !admitted.value.claimId) throw new Error("typed insight setup failed");
        const governance = new MemoryGovernanceCoordinator({
            repository,
            opaqueVaultKey: "vault-a",
            now: () => NOW,
            idFactory: () => `forget-${Math.random().toString(36).slice(2, 8)}`,
            projectionCleanupPort: { cleanupExactProjection: async () => {} },
        });
        const forgotten = await governance.forget({ claimId: admitted.value.claimId });
        if (!forgotten.ok) throw new Error(forgotten.reason);

        const second = agentInsight({ runId: "run-b", callId: "call-b" });
        expect(agentInsightSourceFingerprint(second)).toBe(agentInsightSourceFingerprint(first));
        expect(agentInsightAdmissionKey(second, agentInsightSummary(second)))
            .not.toBe(agentInsightAdmissionKey(first, agentInsightSummary(first)));
        await expect(createCoordinator(repository).admit(
            agentInsightInput(second, agentInsightSummary(second), { conflict: "absent" }),
            { isCurrent: () => true },
        )).resolves.toMatchObject({ ok: true, value: { decision: "reject" } });

        const state = await repository.initialize();
        const relearned = agentInsight({ runId: "run-c", callId: "call-c" });
        expect(selectAgentInsights({
            prompt: "Schedule the cross-team handoff",
            vaultScopeKey: "vault-a",
            claims: state.claims.map(claim => claim.id === admitted.value.claimId
                ? { ...claim, lifecycle: "active" as const, activeRevisionId: "revision-relearned" } : claim),
            revisions: [{ ...state.revisions[0], id: "revision-relearned", agentInsight: relearned }],
            suppressionMarkers: state.suppressionMarkers,
            pendingOperations: state.pendingOperations,
            isDependencyAllowed: () => true,
        }).selected).toEqual([]);
    });

    it("does not let a corrected marker hide the effective user correction that preserved evidence", async () => {
        const repository = repositoryForReadyState();
        const insight = agentInsight();
        const admitted = await createCoordinator(repository).admit(
            agentInsightInput(insight, agentInsightSummary(insight), { conflict: "absent" }),
            { isCurrent: () => true },
        );
        if (!admitted.ok || !admitted.value.claimId) throw new Error("typed insight setup failed");
        const before = await repository.initialize();
        const oldRevision = before.revisions.find(candidate => candidate.id === before.claims
            .find(claim => claim.id === admitted.value.claimId)!.activeRevisionId)!;
        const corrected: AgentInsightRevision = {
            ...insight,
            conclusion: "Wait primarily for procurement approval during cross-team scheduling.",
            authorityOrigin: "user_correction",
            correction: { origin: "panel_user_edit", observedAt: NOW.toISOString() },
        };
        const governance = new MemoryGovernanceCoordinator({
            repository,
            opaqueVaultKey: "vault-a",
            now: () => NOW,
            idFactory: () => `correction-${Math.random().toString(36).slice(2, 8)}`,
        });
        await expect(governance.correct({
            claimId: admitted.value.claimId,
            summary: agentInsightSummary(corrected),
            scopeAllowed: true,
            dataBoundaryAllowed: true,
            expectedRevisionId: oldRevision.id,
            agentInsight: corrected,
        })).resolves.toMatchObject({ ok: true });

        const after = await repository.initialize();
        expect(selectAgentInsights({
            prompt: "Schedule the cross-team handoff",
            vaultScopeKey: "vault-a",
            claims: after.claims,
            revisions: after.revisions,
            suppressionMarkers: after.suppressionMarkers,
            pendingOperations: after.pendingOperations,
            isDependencyAllowed: () => true,
        }).selected).toEqual([expect.objectContaining({ revisionId: after.claims[0].activeRevisionId })]);
    });

    it("matches naturally worded Chinese prompts without treating them as one whole term", () => {
        const insight = agentInsight({
            subject: "跨团队交接排期",
            applicability: "跨团队交接排期",
            conclusion: "承诺日期前应先核对等待原因。",
        });
        const input = {
            prompt: "帮我安排另一个跨团队交接的发布排期",
            vaultScopeKey: "vault-a",
            claims: [agentInsightClaim("claim-cjk", "revision-cjk")],
            revisions: [agentInsightRevision("claim-cjk", "revision-cjk", insight)],
            suppressionMarkers: [],
            pendingOperations: [],
            isDependencyAllowed: () => true,
            isEvidenceSourceAvailable: () => true,
        };
        const selected = selectAgentInsights(input);
        expect(selected.selected).toHaveLength(1);
        expect(selected.context).toContain("跨团队交接排期");
        expect(selected.context).toContain("\"sourceAvailable\":true");

        expect(selectAgentInsights({ ...input, prompt: "帮我把这段中文翻译成英文" }).selected).toEqual([]);
    });

    it("keeps selected revision ids aligned with whole included context entries under the budget", () => {
        const long = `${"insight ".repeat(52)}detail`;
        const first = agentInsight({
            subject: "cross-team handoff scheduling",
            applicability: long,
            conclusion: long,
            evidence: Array.from({ length: 8 }, (_, index) => ({
                ...agentInsight().evidence[0],
                conversationId: `handoff-conversation-${index}`,
                messageId: `handoff-message-${index}`,
            })),
        });
        const second = agentInsight({
            subject: "cross-team handoff scheduling",
            applicability: long,
            conclusion: long,
            evidence: [{
                conversationId: "conversation-b",
                messageId: "user-b",
                role: "user" as const,
                contentHash: stableHash("Another handoff waited for confirmation."),
                turnIndex: 0,
                observedAt: NOW.toISOString(),
                hostKind: "ordinary_user_statement",
            }],
            dependencies: [{
                kind: "conversation" as const,
                conversationId: "conversation-b",
                messageId: "user-b",
                contentHash: stableHash("Another handoff waited for confirmation."),
                role: "user" as const,
            }],
        });
        const selection = selectAgentInsights({
            prompt: "Schedule the cross-team handoff",
            vaultScopeKey: "vault-a",
            claims: [agentInsightClaim("claim-one", "revision-one"),
                agentInsightClaim("claim-two", "revision-two")],
            revisions: [agentInsightRevision("claim-one", "revision-one", first),
                agentInsightRevision("claim-two", "revision-two", second)],
            suppressionMarkers: [],
            pendingOperations: [],
            isDependencyAllowed: () => true,
        });
        expect(selection.selected).toHaveLength(1);
        expect(selection.selected[0].revisionId).toBe("revision-one");
        expect(selection.context.length).toBeLessThanOrEqual(2000);
        expect(selection.context).toContain("PA-insight:revision-one");
        expect(selection.context).toContain('"evidenceCount":8');
        expect(selection.context).toContain("handoff-message-0");
        expect(selection.context).not.toContain("PA-insight:revision-two");
        expect(selection.context.trim().endsWith("</agent_insight_context>")).toBe(true);
    });

    function agentInsightClaim(id: string, activeRevisionId: string): GovernedMemoryClaim {
        return { id, activeRevisionId, partition: VAULT_A_PARTITION, memoryType: "project_context",
            lifecycle: "active", sensitivity: "low", effect: "future_answers", applicability: { kind: "whole_vault" },
            createdAt: NOW.toISOString(), updatedAt: NOW.toISOString() };
    }

    function agentInsightRevision(claimId: string, id: string, insight: AgentInsightRevision): MemoryClaimRevision {
        return { id, claimId, summary: agentInsightSummary(insight), authority: insight.authorityOrigin,
            provenance: [{ kind: "conversation", conversationIds: insight.evidence.map(item => item.conversationId),
                observedAt: NOW.toISOString() }], agentInsight: insight, createdAt: NOW.toISOString() };
    }

    function agentInsight(overrides: Partial<AgentInsightRevision> = {}): AgentInsightRevision {
        const evidence = {
            conversationId: "conversation-a",
            messageId: "user-a",
            role: "user" as const,
            contentHash: stableHash("The interface handoff waited on another team."),
            turnIndex: 0,
            observedAt: NOW.toISOString(),
            hostKind: "ordinary_user_statement",
        };
        return {
            version: 1,
            subject: "cross-team handoff scheduling",
            conclusion: "Handoff windows are worth checking before committing dates.",
            applicability: "cross-team handoff scheduling",
            evidence: [evidence],
            dependencies: [{
                kind: "conversation",
                conversationId: evidence.conversationId,
                messageId: evidence.messageId,
                contentHash: evidence.contentHash,
                role: evidence.role,
            }],
            runId: "run-a",
            callId: "call-a",
            proposedAt: NOW.toISOString(),
            authorityOrigin: "pa_inference",
            ...overrides,
        };
    }

    function agentInsightInput(
        insight: AgentInsightRevision,
        summary: string,
        policyOverrides: Partial<GovernedMemoryAdmissionInput["policy"]>,
    ): GovernedMemoryAdmissionInput {
        return {
            policy: silentPolicy("memory_candidate", {
                memoryType: "project_context",
                ...policyOverrides,
            }),
            summary,
            memoryType: "project_context",
            sensitivity: "low",
            authority: insight.authorityOrigin,
            effect: "future_answers",
            applicability: { kind: "custom", label: insight.applicability },
            provenance: insight.evidence.map(entry => ({
                kind: "conversation" as const,
                conversationIds: [entry.conversationId],
                observedAt: entry.observedAt,
            })),
            sourceFingerprintId: agentInsightSourceFingerprint(insight),
            ruleFingerprint: AGENT_INSIGHT_REVISION_RULE,
            admissionKey: agentInsightAdmissionKey(insight, summary),
            agentInsight: insight,
            queueInput: {
                type: "memory_candidate",
                title: "Agent insight",
                claim: summary,
                scope: { kind: "custom", label: insight.applicability },
                sourceRefs: [],
                originSurface: "chat",
                admissionReason: "memory_confirmation_required",
                dataBoundarySnapshotId: "boundary-a",
            },
        };
    }
});
