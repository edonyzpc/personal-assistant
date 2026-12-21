import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { installObsidianDocumentHelpers } from './helpers/obsidian-dom';
import {
    MEMORY_APPROVAL_SECTIONS,
    MEMORY_USER_FORBIDDEN_TERMS,
    MemoryManager,
    MemoryApprovalModal,
    getMemoryApprovalCopy,
    type MemoryMaintenancePlan,
} from '../src/memory-manager';
import type {
    VSSLexicalRebuildSummary,
    VSSMemoryStatusSnapshot,
    VSSPreparedRebuildHandle,
    VSSProgressEvent,
} from '../src/vss';
import type { AIConnectionsSettings } from '../src/ai-services/ai-connection-types';
import { createConnectionDefaults } from '../src/ai-services/provider-definitions';
import type { ChatMemoryCard } from '../src/memory/MemoryStatusPort';

const mockNoticeMessages: string[] = [];
const mockProgressSteps: string[] = [];
const mockProgressButtons: Array<{ disabled: boolean }> = [];
const mockSettingGroups: Array<Array<{ text?: string; click?: () => void; cta?: boolean }>> = [];
const mockProgressNotices: Array<{
    hide: () => void;
    click: (event?: { target?: unknown }) => void;
    connected: boolean;
}> = [];

const mockCreateDomElement = (): any => { // eslint-disable-line @typescript-eslint/no-explicit-any
    const element = {
        children: [] as any[], // eslint-disable-line @typescript-eslint/no-explicit-any
        textContent: '',
        addClass: jest.fn(),
        addEventListener: jest.fn(),
        empty: jest.fn(() => {
            element.children.length = 0;
            element.textContent = '';
        }),
        createEl: jest.fn((_tag: string, options?: { text?: string }) => {
            const child = mockCreateDomElement();
            if (options?.text) child.textContent = options.text;
            if (_tag === 'button') {
                child.disabled = false;
                mockProgressButtons.push(child);
            }
            element.children.push(child);
            return child;
        }),
        createDiv: jest.fn((options?: { text?: string }) => {
            const child = mockCreateDomElement();
            if (options?.text) child.textContent = options.text;
            element.children.push(child);
            return child;
        }),
        createSpan: jest.fn((options?: { text?: string }) => {
            const child = mockCreateDomElement();
            if (options?.text) child.textContent = options.text;
            element.children.push(child);
            return child;
        }),
    };
    return element;
};

jest.mock('obsidian', () => ({
    Notice: class {
        private readonly noticeHandle: { hide(): void };
        private readonly clickListeners: Array<(event?: { target?: unknown }) => void> = [];

        constructor(message?: unknown) {
            mockNoticeMessages.push(String(message));
            const noticeEl = this.noticeEl;
            const clickListeners = this.clickListeners;
            const notice = {
                hide: () => {
                    noticeEl.isConnected = false;
                },
                click: (event?: { target?: unknown }) => {
                    for (const listener of clickListeners) listener(event ?? { target: undefined });
                },
                get connected() { return noticeEl.isConnected; },
            };
            mockProgressNotices.push(notice);
            this.noticeHandle = notice;
        }
        hide() {
            this.noticeHandle.hide();
        }
        progressBody = {
            empty: jest.fn(),
            createDiv: jest.fn((options?: { text?: string }) => {
                if (options?.text) mockProgressSteps.push(options.text);
                return {};
            }),
        };
        noticeEl = {
            addClass: jest.fn(),
            parentElement: { addClass: jest.fn() },
            setCssStyles: jest.fn(),
            querySelector: jest.fn((selector: string) => selector === '.pa-notice__body' ? this.progressBody : null),
            addEventListener: jest.fn((type: string, listener: (event?: { target?: unknown }) => void) => {
                if (type === 'click') this.clickListeners.push(listener);
            }),
            removeEventListener: jest.fn(),
            isConnected: true,
        };
        messageEl = this.noticeEl;
        containerEl = this.noticeEl;
    },
    Platform: {
        isMobile: false,
        isWin: false,
        isAndroidApp: false,
        isMacOS: true,
        isLinux: false,
        isIosApp: false,
    },
    Modal: class {
        contentEl = mockCreateDomElement();
        constructor(_app: unknown) { }
        open() { this.onOpen(); }
        close() { this.onClose(); }
        onOpen() { }
        onClose() { }
    },
    Setting: class {
        private readonly buttons: Array<{ text?: string; click?: () => void; cta?: boolean }> = [];
        constructor(_containerEl: unknown) {
            mockSettingGroups.push(this.buttons);
        }
        addButton(callback: (button: {
            setCta: () => unknown;
            setButtonText: (text: string) => unknown;
            onClick: (callback: () => void) => unknown;
        }) => void) {
            const record: { text?: string; click?: () => void; cta?: boolean } = {};
            this.buttons.push(record);
            const button = {
                setCta: () => {
                    record.cta = true;
                    return button;
                },
                setButtonText: (text: string) => {
                    record.text = text;
                    return button;
                },
                onClick: (onClick: () => void) => {
                    record.click = onClick;
                    return button;
                },
            };
            callback(button);
            return this;
        }
    },
}));

const createPlan = (overrides: Partial<MemoryMaintenancePlan> = {}): MemoryMaintenancePlan => ({
    reason: 'ready',
    action: 'none',
    notesToCheck: 3,
    requiresApproval: false,
    canAnswerNow: true,
    ...overrides,
});

const DEFAULT_PREPARED_REBUILD_HANDLE = 'prepared-rebuild' as VSSPreparedRebuildHandle;

const createOperationSummary = (overrides: Record<string, unknown> = {}) => ({
    aborted: false,
    updated: 0,
    unchanged: 0,
    removed: 0,
    skipped: 0,
    failed: 0,
    metadataSynced: 0,
    verificationQueued: 0,
    verificationChecked: 0,
    dirtyConfirmed: 0,
    preparedRebuildHandle: DEFAULT_PREPARED_REBUILD_HANDLE,
    ...overrides,
});

const createDeferred = <T,>() => {
    let resolve!: (value: T | PromiseLike<T>) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((resolvePromise, rejectPromise) => {
        resolve = resolvePromise;
        reject = rejectPromise;
    });
    return { promise, resolve, reject };
};

const waitForCondition = async (condition: () => boolean): Promise<void> => {
    for (let attempt = 0; attempt < 20; attempt += 1) {
        if (condition()) return;
        await Promise.resolve();
    }
    throw new Error('Condition was not reached');
};

const installMockDocument = () => {
    const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
    Object.defineProperty(globalThis, 'document', {
        configurable: true,
        value: installObsidianDocumentHelpers({
            createDocumentFragment: jest.fn(() => createMockDomElement()),
        }),
    });
    return () => {
        if (originalDocument) {
            Object.defineProperty(globalThis, 'document', originalDocument);
        } else {
            delete (globalThis as { document?: Document }).document;
        }
    };
};

const createPlugin = (plan: MemoryMaintenancePlan, settings: Record<string, unknown> = {}) => {
    const plugin = {
        app: {},
        pluginId: 'personal-assistant',
        settings: {
            memoryEnabled: true,
            memoryApprovalPolicy: 'always',
            vssCacheExcludePath: [],
            debug: false,
            aiProvider: 'openai',
            chatModelName: 'gpt-4o-mini',
            embeddingModelName: 'text-embedding-3-small',
            baseURL: 'https://api.openai.com/v1',
            statisticsVaultId: 'test-vault',
            ...settings,
        },
        vss: {
            getEmbeddingConfigurationIdentity: jest.fn(() => 'connection-a'),
            synchronizeEmbeddingConfiguration: jest.fn<() => Promise<void>>(async () => undefined),
            consumeFirstUseEligibility: jest.fn(async () => true),
            recordPreparationAttempt: jest.fn(async () => undefined),
            getMemoryReadiness: jest.fn(async () => plan),
            getMemoryStatusSnapshot: jest.fn<() => VSSMemoryStatusSnapshot>(() => ({
                status: 'unknown' as const,
                dirtyCount: 0,
                verificationPending: 0,
            })),
            canAutoMaintain: jest.fn(async () => true),
            hasDirtyChanges: jest.fn(() => false),
            hasPendingVerification: jest.fn(() => false),
            verifyPendingChanges: jest.fn(async (_options?: unknown) => ({
                ...createOperationSummary(),
                markedDirty: 0,
                hasMore: false,
                bytesReadEstimate: 0,
            })),
            flush: jest.fn(async (_options?: unknown) => createOperationSummary()),
            reconcileLocalFiles: jest.fn(async (_options?: unknown) => ({
                ...createOperationSummary(),
                scanned: 0,
                markedDirty: 0,
                verified: 0,
                hasMore: false,
            })),
            refreshLocalIndex: jest.fn(async (_options?: {
                silent?: boolean;
                abortSignal?: AbortSignal;
                onProgress?: (event: VSSProgressEvent) => void;
            }) => createOperationSummary()),
            rebuildLocalIndex: jest.fn(async (_options?: {
                silent?: boolean;
                abortSignal?: AbortSignal;
                deferAdmission?: boolean;
                onProgress?: (event: VSSProgressEvent) => void;
            }) => createOperationSummary()),
            admitPreparedRebuild: jest.fn(async (
                _handle?: VSSPreparedRebuildHandle,
                _options?: { abortSignal?: AbortSignal },
            ) => true),
            rollbackPreparedRebuild: jest.fn(async (
                _handle?: VSSPreparedRebuildHandle,
                _reason?: string,
            ) => true),
            rebuildLexicalIndex: jest.fn(async (_options?: {
                signal?: AbortSignal;
                onProgress?: (event: VSSProgressEvent) => void;
            }): Promise<VSSLexicalRebuildSummary> => ({
                aborted: false,
                rowsProcessed: 2,
                rowsTotal: 2,
                generation: 1,
            })),
        },
        saveSettings: jest.fn(async () => undefined),
        persistMemoryAdmissionSettings: jest.fn(async () => plugin.saveSettings()),
        notifyStatusChanged: jest.fn(),
        log: jest.fn(),
        registerEvent: jest.fn(),
        getVSSFiles: jest.fn(() => []),
        getAPIToken: jest.fn(async () => 'test-token'),
        updateMemorySetting: jest.fn((key: string, value: unknown) => {
            (plugin.settings as Record<string, unknown>)[key] = value;
        }),
    };
    return plugin;
};

const createManager = (plugin: ReturnType<typeof createPlugin>) => new MemoryManager(
    plugin as unknown as ConstructorParameters<typeof MemoryManager>[0],
    plugin.vss as unknown as ConstructorParameters<typeof MemoryManager>[1],
);

beforeEach(() => {
    mockSettingGroups.length = 0;
    mockProgressButtons.length = 0;
});

const createMockDomElement = mockCreateDomElement;

describe('MemoryManager status snapshot', () => {
    it('does not publish a late profile activation after Memory shutdown', async () => {
        const plugin = createPlugin(createPlan(), { aiConnections: {} });
        const manager = createManager(plugin);
        const pending = createDeferred<void>();
        plugin.vss.synchronizeEmbeddingConfiguration.mockImplementation(async () => pending.promise);
        plugin.vss.getEmbeddingConfigurationIdentity.mockReturnValue('connection-b');
        await manager.onEmbeddingConfigurationChanged();
        await waitForCondition(() => plugin.vss.synchronizeEmbeddingConfiguration.mock.calls.length > 0);
        manager.stopAutoMaintenance();
        const notifications = plugin.notifyStatusChanged.mock.calls.length;
        pending.resolve();
        await waitForCondition(() => !(manager as any).embeddingActivationPromise); // eslint-disable-line @typescript-eslint/no-explicit-any
        expect(plugin.notifyStatusChanged).toHaveBeenCalledTimes(notifications);
    });

    it('does not wait for an admission persistence notification that reenters the connection watcher', async () => {
        const plugin = createPlugin(createPlan(), { aiConnections: {} });
        const manager = createManager(plugin);
        const notify = createDeferred<void>();
        const admissionPersistence = (async () => {
            await notify.promise;
            // settings-persistence awaits its listeners before the old prepare can finish.
            await manager.onEmbeddingConfigurationChanged();
        })();
        (manager as any).trackActiveOperation(admissionPersistence); // eslint-disable-line @typescript-eslint/no-explicit-any
        plugin.vss.getEmbeddingConfigurationIdentity.mockReturnValue('connection-b');
        const configurationNotification = manager.onEmbeddingConfigurationChanged();
        notify.resolve();
        await configurationNotification;
        await manager.getMaintenancePlan();
        expect(plugin.vss.synchronizeEmbeddingConfiguration).toHaveBeenCalledTimes(1);
        await admissionPersistence;
    }, 1000);

    it('projects cached VSS state without running readiness work', () => {
        const plugin = createPlugin(createPlan());
        plugin.vss.getMemoryStatusSnapshot.mockReturnValue({
            status: 'ready',
            indexedDocumentCount: 4,
            dirtyCount: 1,
            verificationPending: 2,
            lastErrorCode: 'cached-warning',
        });
        const manager = createManager(plugin);

        const snapshot = manager.getStatusSnapshot();

        expect(snapshot).toEqual({
            enabled: true,
            status: 'ready',
            indexedDocumentCount: 4,
            dirtyCount: 1,
            verificationPending: 2,
            lastErrorCode: 'cached-warning',
        });
        expect(plugin.vss.getMemoryReadiness).not.toHaveBeenCalled();

        snapshot.dirtyCount = 99;
        expect(manager.getStatusSnapshot().dirtyCount).toBe(1);
    });

    it('lets the disabled setting override cached VSS readiness', () => {
        const plugin = createPlugin(createPlan(), { memoryEnabled: false });
        plugin.vss.getMemoryStatusSnapshot.mockReturnValue({
            status: 'ready',
            indexedDocumentCount: 4,
            dirtyCount: 0,
            verificationPending: 0,
        });
        const manager = createManager(plugin);

        expect(manager.getStatusSnapshot()).toEqual({
            enabled: false,
            status: 'disabled',
            indexedDocumentCount: 4,
            dirtyCount: 0,
            verificationPending: 0,
        });
    });
});

describe('MemoryManager chat decisions', () => {
    beforeEach(() => {
        mockNoticeMessages.length = 0;
        mockProgressSteps.length = 0;
    });

    it('uses memory immediately when memory is ready', async () => {
        const plugin = createPlugin(createPlan());
        const manager = createManager(plugin);

        const decision = await manager.ensureReadyForChat('question');

        expect(decision).toEqual({ decision: 'use-memory' });
        expect(plugin.vss.getMemoryReadiness).toHaveBeenCalledTimes(1);
        expect(mockNoticeMessages).toEqual([]);
    });

    it.each(['ready', 'unprepared', 'unknown', 'stale', 'error'] as const)(
        'restricted retrieval only uses existing %s state without whole-vault maintenance', async status => {
            const plugin = createPlugin(createPlan({ reason: 'first-use', action: 'rebuild' }));
            plugin.vss.getMemoryStatusSnapshot.mockReturnValue({ status, dirtyCount: 2, verificationPending: 3 });
            const manager = createManager(plugin);
            const result = await manager.ensureReadyForChat('Only current note', undefined, undefined, { existingOnly: true });
            expect(result.decision).toBe(status === 'ready' ? 'use-memory' : 'answer-now');
            expect(plugin.vss.getMemoryReadiness).not.toHaveBeenCalled();
            expect(plugin.vss.verifyPendingChanges).not.toHaveBeenCalled();
            expect(plugin.vss.reconcileLocalFiles).not.toHaveBeenCalled();
            expect(plugin.vss.flush).not.toHaveBeenCalled();
            expect(mockNoticeMessages).toEqual([]);
        },
    );

    it('runs a small desktop verification pass before chat when readiness is otherwise ready', async () => {
        const plugin = createPlugin(createPlan({ verificationPending: 1 }));
        plugin.vss.verifyPendingChanges.mockResolvedValue({
            ...createOperationSummary({
                metadataSynced: 1,
                verificationChecked: 1,
            }),
            markedDirty: 0,
            hasMore: false,
            bytesReadEstimate: 128,
        });
        const manager = createManager(plugin);

        const decision = await manager.ensureReadyForChat('question');

        expect(decision).toEqual({ decision: 'use-memory' });
        expect(plugin.vss.verifyPendingChanges).toHaveBeenCalledWith(expect.objectContaining({
            reason: 'chat',
            fastPath: true,
        }));
        expect(plugin.vss.flush).not.toHaveBeenCalled();
        expect(plugin.notifyStatusChanged).toHaveBeenCalled();
    });

    it('runs a bounded verification pass before chat on mobile too', async () => {
        const obsidianMock = jest.requireMock('obsidian') as { Platform: { isMobile: boolean } };
        obsidianMock.Platform.isMobile = true;
        try {
            const plugin = createPlugin(createPlan({ verificationPending: 1 }));
            const manager = createManager(plugin);

            const decision = await manager.ensureReadyForChat('question');

            expect(decision).toEqual({ decision: 'use-memory' });
            expect(plugin.vss.verifyPendingChanges).toHaveBeenCalledWith(expect.objectContaining({
                reason: 'chat',
                fastPath: true,
            }));
        } finally {
            obsidianMock.Platform.isMobile = false;
        }
    });

    it('rechecks readiness after chat verification confirms dirty work', async () => {
        const readyPlan = createPlan({ verificationPending: 1 });
        const changedPlan = createPlan({
            reason: 'changed-notes',
            action: 'refresh',
            notesLikelyToUpdate: 1,
            requiresApproval: true,
        });
        const plugin = createPlugin(readyPlan);
        plugin.vss.getMemoryReadiness
            .mockResolvedValueOnce(readyPlan)
            .mockResolvedValueOnce(changedPlan);
        plugin.vss.verifyPendingChanges.mockResolvedValue({
            ...createOperationSummary({
                dirtyConfirmed: 1,
                verificationChecked: 1,
            }),
            markedDirty: 1,
            hasMore: false,
            bytesReadEstimate: 128,
        });
        const manager = createManager(plugin);
        (manager as any).requestApproval = jest.fn(async () => 'answer-now'); // eslint-disable-line @typescript-eslint/no-explicit-any

        const decision = await manager.ensureReadyForChat('question');

        expect((manager as any).requestApproval).toHaveBeenCalledWith(expect.objectContaining({ // eslint-disable-line @typescript-eslint/no-explicit-any
            reason: 'changed-notes',
            action: 'refresh',
        }));
        expect(decision).toEqual({
            decision: 'answer-now',
            message: 'Memory was not used for this answer.',
        });
    });

    it('answers normally when memory is disabled', async () => {
        const plugin = createPlugin(createPlan(), { memoryEnabled: false });
        const manager = createManager(plugin);

        const decision = await manager.ensureReadyForChat('question');

        expect(decision).toEqual({ decision: 'answer-now' });
        expect(plugin.vss.getMemoryReadiness).not.toHaveBeenCalled();
    });

    it('answers normally when memory is unavailable', async () => {
        const plugin = createPlugin(createPlan({
            reason: 'unavailable',
            action: 'none',
            requiresApproval: false,
        }));
        const manager = createManager(plugin);

        const decision = await manager.ensureReadyForChat('question');

        expect(decision).toEqual({
            decision: 'answer-now',
            message: 'I could not prepare memory this time, so I answered normally.',
        });
        expect(mockNoticeMessages).toEqual([
            'Memory is unavailable. I will answer normally for now.',
        ]);
    });

    it('does not start preparation when Memory is disabled while approval is pending', async () => {
        const plan = createPlan({
            reason: 'settings-changed',
            action: 'rebuild',
            requiresApproval: true,
        });
        const plugin = createPlugin(plan);
        const manager = createManager(plugin);
        const approval = createDeferred<'use-memory'>();
        (manager as any).requestApproval = jest.fn(() => approval.promise); // eslint-disable-line @typescript-eslint/no-explicit-any

        const deciding = manager.ensureReadyForChat('question');
        await Promise.resolve();
        plugin.settings.memoryEnabled = false;
        manager.cancelActivePreparation();
        approval.resolve('use-memory');

        await expect(deciding).resolves.toEqual({ decision: 'answer-now' });
        expect(plugin.vss.rebuildLocalIndex).not.toHaveBeenCalled();
        expect(plugin.vss.refreshLocalIndex).not.toHaveBeenCalled();
    });

    it('cancels a pre-aborted chat before readiness or approval starts', async () => {
        const plan = createPlan({
            reason: 'lexical-profile-stale',
            action: 'rebuild-lexical',
            requiresApproval: true,
        });
        const plugin = createPlugin(plan);
        const manager = createManager(plugin);
        const controller = new AbortController();
        controller.abort();

        await expect(manager.ensureReadyForChat('question', controller.signal))
            .resolves.toEqual({ decision: 'cancel' });
        expect(plugin.vss.getMemoryReadiness).not.toHaveBeenCalled();
        expect(mockSettingGroups).toHaveLength(0);
        expect(plugin.vss.rebuildLexicalIndex).not.toHaveBeenCalled();
    });

    it('detaches immediately from pending readiness without opening late approval', async () => {
        const readiness = createDeferred<MemoryMaintenancePlan>();
        const stalePlan = createPlan({
            reason: 'settings-changed',
            action: 'rebuild',
            requiresApproval: true,
        });
        const plugin = createPlugin(stalePlan);
        plugin.vss.getMemoryReadiness.mockImplementation(() => readiness.promise);
        const manager = createManager(plugin);
        const controller = new AbortController();

        const deciding = manager.ensureReadyForChat('question', controller.signal);
        await waitForCondition(() => plugin.vss.getMemoryReadiness.mock.calls.length === 1);
        controller.abort();

        await expect(deciding).resolves.toEqual({ decision: 'cancel' });
        readiness.resolve(stalePlan);
        await Promise.resolve();
        await Promise.resolve();
        expect(mockSettingGroups).toHaveLength(0);
        expect(plugin.vss.rebuildLocalIndex).not.toHaveBeenCalled();
    });

    it('detaches from a pending local-maintenance check without starting verification later', async () => {
        const plan = createPlan({ verificationPending: 1 });
        const localMaintenance = createDeferred<boolean>();
        const plugin = createPlugin(plan);
        plugin.vss.canAutoMaintain.mockImplementation(() => localMaintenance.promise);
        const manager = createManager(plugin);
        const controller = new AbortController();

        const deciding = manager.ensureReadyForChat('question', controller.signal);
        await waitForCondition(() => plugin.vss.canAutoMaintain.mock.calls.length === 1);
        controller.abort();

        await expect(deciding).resolves.toEqual({ decision: 'cancel' });
        localMaintenance.resolve(true);
        await Promise.resolve();
        await Promise.resolve();
        expect(plugin.vss.verifyPendingChanges).not.toHaveBeenCalled();
        expect(plugin.notifyStatusChanged).not.toHaveBeenCalled();
    });

    it('detaches from verification and suppresses late notifications or flush scheduling', async () => {
        const plan = createPlan({ verificationPending: 1 });
        const verification = createDeferred<ReturnType<typeof createOperationSummary> & {
            markedDirty: number;
            hasMore: boolean;
            bytesReadEstimate: number;
        }>();
        const plugin = createPlugin(plan);
        plugin.vss.verifyPendingChanges.mockImplementation(() => verification.promise);
        const manager = createManager(plugin);
        const scheduleAutoFlush = jest.spyOn(manager, 'scheduleAutoFlush');
        const controller = new AbortController();

        const deciding = manager.ensureReadyForChat('question', controller.signal);
        await waitForCondition(() => plugin.vss.verifyPendingChanges.mock.calls.length === 1);
        const verificationSignal = (
            plugin.vss.verifyPendingChanges.mock.calls[0]?.[0] as { abortSignal?: AbortSignal } | undefined
        )?.abortSignal;
        controller.abort();

        await expect(deciding).resolves.toEqual({ decision: 'cancel' });
        expect(verificationSignal?.aborted).toBe(true);
        verification.resolve({
            ...createOperationSummary({ dirtyConfirmed: 1 }),
            markedDirty: 1,
            hasMore: false,
            bytesReadEstimate: 128,
        });
        await manager.waitForIdle();
        expect(plugin.notifyStatusChanged).not.toHaveBeenCalled();
        expect(scheduleAutoFlush).not.toHaveBeenCalled();
    });

    it('closes a pending approval on abort and ignores a late approval click', async () => {
        const plan = createPlan({
            reason: 'lexical-profile-stale',
            action: 'rebuild-lexical',
            requiresApproval: true,
        });
        const plugin = createPlugin(plan);
        const manager = createManager(plugin);
        const controller = new AbortController();
        const removeAbortListener = jest.spyOn(controller.signal, 'removeEventListener');

        const deciding = manager.ensureReadyForChat('question', controller.signal);
        await waitForCondition(() => mockSettingGroups.length > 0);
        const approve = mockSettingGroups[0][0].click;

        controller.abort();

        await expect(deciding).resolves.toEqual({ decision: 'cancel' });
        expect(removeAbortListener).toHaveBeenCalledWith('abort', expect.any(Function));
        approve?.();
        await Promise.resolve();
        expect(plugin.vss.rebuildLexicalIndex).not.toHaveBeenCalled();
        expect(plugin.vss.rebuildLocalIndex).not.toHaveBeenCalled();
    });

    it('lets abort win an approval race before any preparation starts', async () => {
        const plan = createPlan({
            reason: 'settings-changed',
            action: 'rebuild',
            requiresApproval: true,
        });
        const plugin = createPlugin(plan);
        const manager = createManager(plugin);
        const controller = new AbortController();

        const deciding = manager.ensureReadyForChat('question', controller.signal);
        await waitForCondition(() => mockSettingGroups.length > 0);
        mockSettingGroups[0][0].click?.();
        controller.abort();

        await expect(deciding).resolves.toEqual({ decision: 'cancel' });
        expect(plugin.vss.rebuildLocalIndex).not.toHaveBeenCalled();
        expect(plugin.vss.rebuildLexicalIndex).not.toHaveBeenCalled();
    });

    it('aborts only the full preparation started by the approved chat', async () => {
        const restoreDocument = installMockDocument();
        const plan = createPlan({
            reason: 'settings-changed',
            action: 'rebuild',
            requiresApproval: true,
        });
        const plugin = createPlugin(plan);
        const rebuildStarted = createDeferred<AbortSignal>();
        plugin.vss.rebuildLocalIndex.mockImplementation(async (options?: { abortSignal?: AbortSignal }) => {
            const signal = options?.abortSignal;
            if (!signal) throw new Error('Missing preparation signal');
            rebuildStarted.resolve(signal);
            return await new Promise((resolve) => {
                const finish = () => resolve(createOperationSummary({ aborted: true, preparedRebuildHandle: undefined }));
                if (signal.aborted) finish();
                else signal.addEventListener('abort', finish, { once: true });
            });
        });
        const manager = createManager(plugin);
        const controller = new AbortController();
        const removeAbortListener = jest.spyOn(controller.signal, 'removeEventListener');

        try {
            const deciding = manager.ensureReadyForChat('question', controller.signal);
            await waitForCondition(() => mockSettingGroups.length > 0);
            mockSettingGroups[0][0].click?.();
            const preparationSignal = await rebuildStarted.promise;

            controller.abort();

            await expect(deciding).resolves.toEqual({ decision: 'cancel' });
            expect(preparationSignal.aborted).toBe(true);
            expect(removeAbortListener).toHaveBeenCalledTimes(3);
            expect(plugin.vss.admitPreparedRebuild).not.toHaveBeenCalled();
            await manager.waitForIdle();
        } finally {
            restoreDocument();
        }
    });

    it('keeps an approved settings-changed preparation on its stable owner signal', async () => {
        const restoreDocument = installMockDocument();
        const plan = createPlan({
            reason: 'settings-changed',
            action: 'rebuild',
            requiresApproval: true,
        });
        const plugin = createPlugin(plan);
        const rebuildStarted = createDeferred<AbortSignal>();
        const rebuildFinished = createDeferred<ReturnType<typeof createOperationSummary>>();
        plugin.vss.rebuildLocalIndex.mockImplementation(async (options?: { abortSignal?: AbortSignal }) => {
            const signal = options?.abortSignal;
            if (!signal) throw new Error('Missing preparation signal');
            rebuildStarted.resolve(signal);
            return rebuildFinished.promise;
        });
        const manager = createManager(plugin);
        const attemptController = new AbortController();
        const ownerController = new AbortController();
        let deciding: Promise<unknown> | undefined;
        let rebuildSettled = false;
        const settleRebuild = () => {
            if (rebuildSettled) return;
            rebuildSettled = true;
            rebuildFinished.resolve(createOperationSummary({
                aborted: true,
                preparedRebuildHandle: undefined,
            }));
        };

        try {
            deciding = manager.ensureReadyForChat(
                'question',
                attemptController.signal,
                ownerController.signal,
                { backgroundPreparation: true },
            );
            await waitForCondition(() => mockSettingGroups.length > 0);
            mockSettingGroups[0][0].click?.();
            const preparationSignal = await rebuildStarted.promise;

            await expect(deciding).resolves.toEqual({
                decision: 'answer-now',
                message: 'Memory is being prepared in the background. It will be used automatically once ready.',
                preparationState: 'running',
            });

            attemptController.abort();
            expect(attemptController.signal.aborted).toBe(true);
            expect(ownerController.signal.aborted).toBe(false);
            expect(preparationSignal.aborted).toBe(false);

            ownerController.abort();
            expect(preparationSignal.aborted).toBe(true);
            settleRebuild();
            await manager.waitForIdle();
            expect(plugin.vss.admitPreparedRebuild).not.toHaveBeenCalled();
            expect(mockNoticeMessages).not.toContain('Memory is ready. Your notes were not changed.');
            expect(mockNoticeMessages.filter(message => message === 'Memory preparation was cancelled.')).toHaveLength(1);
        } finally {
            attemptController.abort();
            ownerController.abort();
            settleRebuild();
            if (deciding) await deciding.catch(() => undefined);
            await manager.waitForIdle();
            restoreDocument();
        }
    });

    it('keeps an approved background preparation alive until every Chat consumer stops', async () => {
        const restoreDocument = installMockDocument();
        const plan = createPlan({
            reason: 'settings-changed',
            action: 'rebuild',
            requiresApproval: true,
        });
        const plugin = createPlugin(plan);
        const rebuildFinished = createDeferred<ReturnType<typeof createOperationSummary>>();
        let preparationSignal: AbortSignal | undefined;
        plugin.vss.rebuildLocalIndex.mockImplementation(async (options?: { abortSignal?: AbortSignal }) => {
            preparationSignal = options?.abortSignal;
            return rebuildFinished.promise;
        });
        const manager = createManager(plugin);
        const firstOwner = new AbortController();
        const secondOwner = new AbortController();
        const passiveCards: Array<ChatMemoryCard | null> = [];
        const passiveTarget = {
            notify: jest.fn((message: string, duration?: number) => true),
            showMemory: (card: ChatMemoryCard | null) => passiveCards.push(card),
        };

        try {
            const firstDecision = manager.ensureReadyForChat(
                'first question',
                new AbortController().signal,
                firstOwner.signal,
                { backgroundPreparation: true },
            );
            await waitForCondition(() => mockSettingGroups.length > 0);
            mockSettingGroups[0][0].click?.();
            await expect(firstDecision).resolves.toMatchObject({
                decision: 'answer-now',
                message: 'Memory is being prepared in the background. It will be used automatically once ready.',
            });
            const secondDecision = await manager.ensureReadyForChat(
                'second question',
                new AbortController().signal,
                secondOwner.signal,
                { backgroundPreparation: true },
            );
            expect(secondDecision).toMatchObject({
                decision: 'answer-now',
                message: 'Memory is being prepared in the background. It will be used automatically once ready.',
            });
            await waitForCondition(() => Boolean(preparationSignal));
            manager.showPreparationDisplay(
                passiveTarget,
                'status',
                state => ({
                    title: 'Memory diagnostics',
                    summary: state.active
                        ? 'Memory action in progress'
                        : state.lastPreparation?.message ?? 'Memory status',
                    details: [],
                    notes: [],
                }),
            );
            expect(passiveCards.at(-1)?.progress).toBeDefined();

            firstOwner.abort();
            expect(preparationSignal?.aborted).toBe(false);

            secondOwner.abort();
            expect(preparationSignal?.aborted).toBe(true);
            rebuildFinished.resolve(createOperationSummary({
                aborted: true,
                preparedRebuildHandle: undefined,
            }));
            await manager.waitForIdle();
            expect(plugin.vss.rebuildLocalIndex).toHaveBeenCalledTimes(1);
            expect(plugin.vss.admitPreparedRebuild).not.toHaveBeenCalled();
            expect(passiveCards.at(-1)?.progress).toBeUndefined();
            expect(passiveTarget.notify).not.toHaveBeenCalled();
        } finally {
            firstOwner.abort();
            secondOwner.abort();
            rebuildFinished.resolve(createOperationSummary({
                aborted: true,
                preparedRebuildHandle: undefined,
            }));
            await manager.waitForIdle().catch(() => undefined);
            restoreDocument();
        }
    });

    it.each([
        {
            action: 'refresh' as const,
            reason: 'changed-notes' as const,
            expectedDecision: 'use-memory' as const,
        },
        {
            action: 'rebuild-lexical' as const,
            reason: 'lexical-profile-stale' as const,
            expectedDecision: 'use-memory' as const,
        },
        {
            action: 'rebuild' as const,
            reason: 'settings-changed' as const,
            expectedDecision: 'answer-now' as const,
        },
    ])('uses existing ready Memory during background %s work only when it remains admissible', async ({
        action,
        reason,
        expectedDecision,
    }) => {
        const restoreDocument = installMockDocument();
        const plan = createPlan({
            reason,
            action,
            requiresApproval: true,
        });
        const plugin = createPlugin(plan);
        plugin.vss.getMemoryStatusSnapshot.mockReturnValue({
            status: 'ready',
            dirtyCount: 0,
            verificationPending: 0,
        });
        const operationStarted = createDeferred<void>();
        const operationFinished = createDeferred<ReturnType<typeof createOperationSummary>>();
        const lexicalOperationFinished = createDeferred<VSSLexicalRebuildSummary>();
        if (action === 'refresh') {
            plugin.vss.refreshLocalIndex.mockImplementation(async () => {
                operationStarted.resolve();
                return operationFinished.promise;
            });
        } else if (action === 'rebuild-lexical') {
            plugin.vss.rebuildLexicalIndex.mockImplementation(async () => {
                operationStarted.resolve();
                return lexicalOperationFinished.promise;
            });
        } else {
            plugin.vss.rebuildLocalIndex.mockImplementation(async () => {
                operationStarted.resolve();
                return operationFinished.promise;
            });
        }
        const manager = createManager(plugin);
        (manager as any).requestApproval = jest.fn(async () => 'use-memory'); // eslint-disable-line @typescript-eslint/no-explicit-any
        const owner = new AbortController();

        try {
            const decision = await manager.ensureReadyForChat(
                'question',
                new AbortController().signal,
                owner.signal,
                { backgroundPreparation: true },
            );
            await operationStarted.promise;

            expect(decision.decision).toBe(expectedDecision);
            if (expectedDecision === 'use-memory') {
                expect(decision.message).toBe('Memory is using the last prepared copy while updates continue in the background.');
            } else {
                expect(decision.message).toBe('Memory is being prepared in the background. It will be used automatically once ready.');
            }
            expect(manager.getStatusSnapshot().status).toBe('preparing');

            const existingOnly = await manager.ensureReadyForChat(
                'existing question',
                undefined,
                new AbortController().signal,
                { existingOnly: true, backgroundPreparation: true },
            );
            expect(existingOnly.decision).toBe(expectedDecision);

            const joining = await manager.ensureReadyForChat(
                'joining question',
                new AbortController().signal,
                new AbortController().signal,
                { backgroundPreparation: true },
            );
            expect(joining.decision).toBe(expectedDecision);
            expect(plugin.vss.getMemoryStatusSnapshot().status).toBe('ready');
        } finally {
            owner.abort();
            if (action === 'rebuild-lexical') {
                lexicalOperationFinished.resolve({ aborted: true, rowsProcessed: 0, rowsTotal: 2, reason: 'aborted' });
            } else {
                operationFinished.resolve(createOperationSummary({ aborted: true, preparedRebuildHandle: undefined }));
            }
            await manager.waitForIdle().catch(() => undefined);
            restoreDocument();
        }
    });

    it('does not transfer a first-use plan across an embedding switch during durable admission', async () => {
        const restoreDocument = installMockDocument();
        const plugin = createPlugin(createPlan({ reason: 'first-use', action: 'rebuild', requiresApproval: true }),
            { aiConnections: {} });
        const admission = createDeferred<boolean>();
        plugin.vss.consumeFirstUseEligibility.mockImplementation(() => admission.promise);
        const manager = createManager(plugin);

        try {
            const deciding = manager.ensureReadyForChat('question');
            await waitForCondition(() => plugin.vss.consumeFirstUseEligibility.mock.calls.length === 1);
            plugin.vss.getEmbeddingConfigurationIdentity.mockReturnValue('connection-b');
            await manager.onEmbeddingConfigurationChanged();
            await manager.getMaintenancePlan();
            admission.resolve(true);

            await expect(deciding).resolves.toMatchObject({ decision: 'answer-now' });
            await manager.waitForIdle();
            expect(plugin.vss.rebuildLocalIndex).not.toHaveBeenCalled();
            expect(plugin.vss.refreshLocalIndex).not.toHaveBeenCalled();
            expect(plugin.vss.recordPreparationAttempt).not.toHaveBeenCalled();
            expect(manager.getActivePreparationStatus()).toBeNull();
        } finally {
            restoreDocument();
        }
    });

    it('aborts a legacy first-use preparation from the caller signal', async () => {
        const restoreDocument = installMockDocument();
        const plan = createPlan({
            reason: 'first-use',
            action: 'rebuild',
            requiresApproval: true,
        });
        const plugin = createPlugin(plan, { aiConnections: {} });
        const rebuildStarted = createDeferred<AbortSignal>();
        plugin.vss.rebuildLocalIndex.mockImplementation(async (options?: { abortSignal?: AbortSignal }) => {
            const signal = options?.abortSignal;
            if (!signal) throw new Error('Missing preparation signal');
            rebuildStarted.resolve(signal);
            return await new Promise((resolve) => {
                const finish = () => resolve(createOperationSummary({ aborted: true, preparedRebuildHandle: undefined }));
                if (signal.aborted) finish();
                else signal.addEventListener('abort', finish, { once: true });
            });
        });
        const manager = createManager(plugin);
        const controller = new AbortController();

        try {
            await expect(manager.ensureReadyForChat('question', controller.signal)).resolves.toEqual({
                decision: 'answer-now',
                message: 'Memory is being prepared in the background. It will be used automatically once ready.',
                preparationState: 'running',
            });
            const preparationSignal = await rebuildStarted.promise;

            controller.abort();

            expect(preparationSignal.aborted).toBe(true);
            await manager.waitForIdle();
            expect(plugin.vss.admitPreparedRebuild).not.toHaveBeenCalled();
            expect(mockNoticeMessages).not.toContain('I could not prepare memory this time, so I answered normally.');
        } finally {
            restoreDocument();
        }
    });

    it('keeps first-use preparation owned by the run after the attempt completes', async () => {
        const restoreDocument = installMockDocument();
        const plan = createPlan({
            reason: 'first-use',
            action: 'rebuild',
            requiresApproval: true,
        });
        const plugin = createPlugin(plan, { aiConnections: {} });
        const rebuildStarted = createDeferred<AbortSignal>();
        plugin.vss.rebuildLocalIndex.mockImplementation(async (options?: { abortSignal?: AbortSignal }) => {
            const signal = options?.abortSignal;
            if (!signal) throw new Error('Missing preparation signal');
            rebuildStarted.resolve(signal);
            return await new Promise((resolve) => {
                const finish = () => resolve(createOperationSummary({ aborted: true, preparedRebuildHandle: undefined }));
                if (signal.aborted) finish();
                else signal.addEventListener('abort', finish, { once: true });
            });
        });
        const manager = createManager(plugin);
        const attemptController = new AbortController();
        const ownerController = new AbortController();

        try {
            await expect(manager.ensureReadyForChat(
                'question',
                attemptController.signal,
                ownerController.signal,
            )).resolves.toEqual({
                decision: 'answer-now',
                message: 'Memory is being prepared in the background. It will be used automatically once ready.',
                preparationState: 'running',
            });
            const preparationSignal = await rebuildStarted.promise;

            expect(plugin.vss.consumeFirstUseEligibility).toHaveBeenCalledTimes(1);

            attemptController.abort();
            expect(preparationSignal.aborted).toBe(false);
            ownerController.abort();

            expect(preparationSignal.aborted).toBe(true);
            await manager.waitForIdle();
            expect(plugin.vss.admitPreparedRebuild).not.toHaveBeenCalled();
            expect(mockNoticeMessages).not.toContain('I could not prepare memory this time, so I answered normally.');
        } finally {
            restoreDocument();
        }
    });

    it('aborts only the lexical preparation started by the approved chat', async () => {
        const restoreDocument = installMockDocument();
        const plan = createPlan({
            reason: 'lexical-profile-stale',
            action: 'rebuild-lexical',
            requiresApproval: true,
        });
        const plugin = createPlugin(plan);
        const lexicalStarted = createDeferred<AbortSignal>();
        plugin.vss.rebuildLexicalIndex.mockImplementation(async (options) => {
            const signal = options?.signal;
            if (!signal) throw new Error('Missing preparation signal');
            lexicalStarted.resolve(signal);
            return await new Promise((resolve) => {
                const finish = () => resolve({
                    aborted: true,
                    rowsProcessed: 0,
                    rowsTotal: 2,
                    reason: 'aborted',
                });
                if (signal.aborted) finish();
                else signal.addEventListener('abort', finish, { once: true });
            });
        });
        const manager = createManager(plugin);
        const controller = new AbortController();
        const ownerController = new AbortController();

        try {
            const deciding = manager.ensureReadyForChat(
                'question',
                controller.signal,
                ownerController.signal,
            );
            await waitForCondition(() => mockSettingGroups.length > 0);
            mockSettingGroups[0][0].click?.();
            const preparationSignal = await lexicalStarted.promise;

            controller.abort();

            await expect(deciding).resolves.toEqual({ decision: 'cancel' });
            expect(preparationSignal.aborted).toBe(true);
            expect(ownerController.signal.aborted).toBe(false);
            expect(plugin.vss.rebuildLocalIndex).not.toHaveBeenCalled();
            await manager.waitForIdle();
        } finally {
            restoreDocument();
        }
    });

    it('does not abort a chat-started preparation after a shared caller joins it', async () => {
        const restoreDocument = installMockDocument();
        const plan = createPlan({
            reason: 'settings-changed',
            action: 'rebuild',
            requiresApproval: true,
        });
        const plugin = createPlugin(plan);
        const rebuildStarted = createDeferred<AbortSignal>();
        const rebuildFinished = createDeferred<ReturnType<typeof createOperationSummary>>();
        plugin.vss.rebuildLocalIndex.mockImplementation(async (options?: { abortSignal?: AbortSignal }) => {
            const signal = options?.abortSignal;
            if (!signal) throw new Error('Missing preparation signal');
            rebuildStarted.resolve(signal);
            return rebuildFinished.promise;
        });
        const manager = createManager(plugin);
        const controller = new AbortController();

        try {
            const deciding = manager.ensureReadyForChat('question', controller.signal);
            await waitForCondition(() => mockSettingGroups.length > 0);
            mockSettingGroups[0][0].click?.();
            const preparationSignal = await rebuildStarted.promise;
            const sharedPreparation = manager.prepareMemory(plan);

            controller.abort();

            await expect(deciding).resolves.toEqual({ decision: 'cancel' });
            expect(preparationSignal.aborted).toBe(false);
            rebuildFinished.resolve(createOperationSummary({ updated: 1 }));
            await expect(sharedPreparation).resolves.toMatchObject({ ok: true });
        } finally {
            restoreDocument();
        }
    });

    it('keeps a second chat quiet while first-use preparation is still active', async () => {
        const restoreDocument = installMockDocument();
        const firstUsePlan = createPlan({
            reason: 'first-use',
            action: 'rebuild',
            requiresApproval: true,
        });
        const unavailablePlan = createPlan({
            reason: 'unavailable',
            action: 'none',
            requiresApproval: false,
        });
        const plugin = createPlugin(firstUsePlan);
        plugin.vss.getMemoryReadiness
            .mockResolvedValueOnce(firstUsePlan)
            .mockResolvedValueOnce(firstUsePlan)
            .mockResolvedValueOnce(unavailablePlan);
        const rebuildStarted = createDeferred<void>();
        const rebuildResult = createDeferred<ReturnType<typeof createOperationSummary>>();
        plugin.vss.rebuildLocalIndex.mockImplementation(async () => {
            rebuildStarted.resolve();
            return rebuildResult.promise;
        });
        const manager = createManager(plugin);
        try {
            const firstDecision = await manager.ensureReadyForChat('first question');
            await rebuildStarted.promise;
            const backgroundRun = (manager as any).activePreparationRun.promise as Promise<unknown>; // eslint-disable-line @typescript-eslint/no-explicit-any
            const secondDecision = await manager.ensureReadyForChat('second question');
            const thirdDecision = await manager.ensureReadyForChat('third question');

            expect(firstDecision).toEqual({
                decision: 'answer-now',
                message: 'Memory is being prepared in the background. It will be used automatically once ready.',
                preparationState: 'running',
            });
            expect(secondDecision).toEqual(firstDecision);
            expect(thirdDecision).toEqual(firstDecision);
            expect(plugin.vss.rebuildLocalIndex).toHaveBeenCalledTimes(1);
            expect(mockNoticeMessages).not.toContain('Memory is unavailable. I will answer normally for now.');

            rebuildResult.resolve(createOperationSummary({ updated: 1 }));
            await backgroundRun;
        } finally {
            restoreDocument();
        }
    });

    it('does not report a detached first-use failure after unload cancels it', async () => {
        const restoreDocument = installMockDocument();
        const plan = createPlan({
            reason: 'first-use',
            action: 'rebuild',
            requiresApproval: true,
        });
        const plugin = createPlugin(plan);
        const rebuildStarted = createDeferred<void>();
        const rebuildFinished = createDeferred<void>();
        plugin.vss.rebuildLocalIndex.mockImplementation(async (options?: { silent?: boolean; abortSignal?: AbortSignal }) => {
            rebuildStarted.resolve();
            await new Promise<void>((resolve) => {
                options?.abortSignal?.addEventListener('abort', () => resolve(), { once: true });
            });
            rebuildFinished.resolve();
            return createOperationSummary({ aborted: true });
        });
        const manager = createManager(plugin);
        try {
            await manager.ensureReadyForChat('question');
            await rebuildStarted.promise;
            const backgroundRun = (manager as any).activePreparationRun.promise as Promise<unknown>; // eslint-disable-line @typescript-eslint/no-explicit-any
            manager.stopAutoMaintenance();
            await rebuildFinished.promise;
            await backgroundRun;
            await Promise.resolve();

            expect(plugin.log).not.toHaveBeenCalledWith(
                'Background memory prepare did not succeed',
                expect.anything(),
            );
            expect(mockNoticeMessages).not.toContain('I could not prepare memory this time, so I answered normally.');
            expect(plugin.settings.memoryApprovalPolicy).toBe('always');
        } finally {
            restoreDocument();
        }
    });

    it('shows a Notice when first-use background prepare fails', async () => {
        const restoreDocument = installMockDocument();
        const plan = createPlan({
            reason: 'first-use',
            action: 'rebuild',
            requiresApproval: true,
        });
        const plugin = createPlugin(plan);
        plugin.vss.rebuildLocalIndex.mockRejectedValueOnce(new TypeError('null is not an object'));
        const manager = createManager(plugin);
        try {
            await manager.ensureReadyForChat('question');
            await manager.waitForIdle();

            expect(mockNoticeMessages).toContain('I could not prepare memory this time, so I answered normally.');
            expect(plugin.settings.memoryApprovalPolicy).toBe('always');
        } finally {
            restoreDocument();
        }
    });

    it('does not show rejection Notice after lifecycle is stopped', async () => {
        const restoreDocument = installMockDocument();
        const plan = createPlan({
            reason: 'first-use',
            action: 'rebuild',
            requiresApproval: true,
        });
        const plugin = createPlugin(plan);
        const rebuildStarted = createDeferred<void>();
        const rebuildFailure = createDeferred<void>();
        plugin.vss.rebuildLocalIndex.mockImplementation(async () => {
            rebuildStarted.resolve();
            await rebuildFailure.promise;
            throw new Error('delayed crash');
        });
        const manager = createManager(plugin);
        try {
            mockNoticeMessages.length = 0;
            await manager.ensureReadyForChat('question');
            await rebuildStarted.promise;
            manager.stopAutoMaintenance();
            rebuildFailure.resolve();
            await manager.waitForIdle();

            expect(mockNoticeMessages).not.toContain('I could not prepare memory this time, so I answered normally.');
        } finally {
            rebuildFailure.resolve();
            await manager.waitForIdle();
            restoreDocument();
        }
    });

    it('checks real readiness even when the retired pre-chat setting is false', async () => {
        const plugin = createPlugin(createPlan({
            reason: 'unavailable',
            action: 'none',
            requiresApproval: false,
        }), { memoryAutoCheckBeforeChat: false });
        const manager = createManager(plugin);

        const decision = await manager.ensureReadyForChat('question');

        expect(decision.decision).toBe('answer-now');
        expect(plugin.vss.getMemoryReadiness).toHaveBeenCalledTimes(1);
        expect(plugin.vss.rebuildLocalIndex).not.toHaveBeenCalled();
    });

    it('still requires approval for costly recovery when the retired pre-chat setting is false', async () => {
        const plan = createPlan({ reason: 'local-memory-missing', action: 'rebuild', requiresApproval: true });
        const plugin = createPlugin(plan, { memoryAutoCheckBeforeChat: false });
        const manager = createManager(plugin);
        const requestApproval = jest.fn(async (_plan: MemoryMaintenancePlan) => 'answer-now');
        (manager as any).requestApproval = requestApproval; // eslint-disable-line @typescript-eslint/no-explicit-any

        const decision = await manager.ensureReadyForChat('question');

        expect(decision.decision).toBe('answer-now');
        expect(plugin.vss.getMemoryReadiness).toHaveBeenCalled();
        expect(requestApproval).toHaveBeenCalledWith(plan);
        expect(plugin.vss.rebuildLocalIndex).not.toHaveBeenCalled();
    });

    it('does not block chat on changed notes after memory has been approved once', async () => {
        jest.useFakeTimers();
        const plugin = createPlugin(createPlan({
            reason: 'changed-notes',
            action: 'refresh',
            notesLikelyToUpdate: 2,
            requiresApproval: true,
        }), { memoryApprovalPolicy: 'auto-refresh-after-prepare' });
        const manager = createManager(plugin);
        (manager as any).requestApproval = jest.fn(); // eslint-disable-line @typescript-eslint/no-explicit-any
        manager.startAutoMaintenance();

        try {
            const decision = await manager.ensureReadyForChat('question');
            jest.advanceTimersByTime(0);
            await (manager as any).maintenanceQueue; // eslint-disable-line @typescript-eslint/no-explicit-any

            expect(decision).toEqual({
                decision: 'use-memory',
                message: 'Memory is using the last prepared copy while updates continue in the background.',
            });
            expect((manager as any).requestApproval).not.toHaveBeenCalled(); // eslint-disable-line @typescript-eslint/no-explicit-any
            expect(plugin.vss.refreshLocalIndex).not.toHaveBeenCalled();
            expect(plugin.vss.flush).toHaveBeenCalledWith(expect.objectContaining({
                silent: true,
                reason: 'auto-refresh',
            }));
            expect(plugin.vss.reconcileLocalFiles).toHaveBeenCalled();
            expect(plugin.notifyStatusChanged).toHaveBeenCalled();
        } finally {
            manager.stopAutoMaintenance();
            jest.useRealTimers();
        }
    });

    it('keeps fallback memory read-only during automatic chat maintenance', async () => {
        jest.useFakeTimers();
        const plugin = createPlugin(createPlan({
            reason: 'changed-notes',
            action: 'refresh',
            notesLikelyToUpdate: 2,
            requiresApproval: true,
        }), { memoryApprovalPolicy: 'auto-refresh-after-prepare' });
        plugin.vss.canAutoMaintain.mockResolvedValue(false);
        const manager = createManager(plugin);
        manager.startAutoMaintenance();

        try {
            const decision = await manager.ensureReadyForChat('question');
            jest.advanceTimersByTime(0);
            await (manager as any).maintenanceQueue; // eslint-disable-line @typescript-eslint/no-explicit-any

            expect(decision).toEqual({
                decision: 'use-memory',
                message: 'Memory is using the last prepared copy. Background updates are unavailable until memory is prepared again on this device.',
            });
            expect(plugin.vss.flush).not.toHaveBeenCalled();
            expect(plugin.vss.reconcileLocalFiles).not.toHaveBeenCalled();
        } finally {
            manager.stopAutoMaintenance();
            jest.useRealTimers();
        }
    });

    it('schedules confirmed dirty flush before retrying partial verify failures', async () => {
        jest.useFakeTimers();
        const plugin = createPlugin(createPlan(), { memoryApprovalPolicy: 'auto-refresh-after-prepare' });
        plugin.vss.verifyPendingChanges.mockResolvedValue({
            ...createOperationSummary({
                failed: 1,
                dirtyConfirmed: 1,
                verificationChecked: 2,
            }),
            markedDirty: 1,
            hasMore: true,
            bytesReadEstimate: 256,
        });
        plugin.vss.hasDirtyChanges.mockReturnValue(true);
        plugin.vss.hasPendingVerification.mockReturnValue(true);
        const manager = createManager(plugin);
        manager.startAutoMaintenance();
        const flushSpy = jest.spyOn(manager, 'scheduleAutoFlush');
        const verifySpy = jest.spyOn(manager, 'scheduleVerify');

        try {
            await (manager as any).runBackgroundTask('verify', 'unit'); // eslint-disable-line @typescript-eslint/no-explicit-any

            expect(plugin.notifyStatusChanged).toHaveBeenCalled();
            expect(flushSpy).toHaveBeenCalledWith('verify', 0);
            expect(verifySpy).toHaveBeenCalledWith('retry:unit', expect.any(Number));
        } finally {
            manager.stopAutoMaintenance();
            jest.useRealTimers();
        }
    });

    it('runs local verification under the default approval policy without auto flushing', async () => {
        const plugin = createPlugin(createPlan());
        plugin.vss.verifyPendingChanges.mockResolvedValue({
            ...createOperationSummary({
                dirtyConfirmed: 1,
                verificationChecked: 1,
            }),
            markedDirty: 1,
            hasMore: false,
            bytesReadEstimate: 128,
        });
        plugin.vss.hasDirtyChanges.mockReturnValue(true);
        const manager = createManager(plugin);
        manager.startAutoMaintenance();
        const flushSpy = jest.spyOn(manager, 'scheduleAutoFlush');

        try {
            await (manager as any).runBackgroundTask('verify', 'unit'); // eslint-disable-line @typescript-eslint/no-explicit-any

            expect(plugin.vss.verifyPendingChanges).toHaveBeenCalledWith({
                reason: 'unit',
                abortSignal: expect.any(AbortSignal),
            });
            expect(plugin.notifyStatusChanged).toHaveBeenCalled();
            expect(flushSpy).toHaveBeenCalledWith('verify', 0);
            expect(plugin.vss.flush).not.toHaveBeenCalled();
        } finally {
            manager.stopAutoMaintenance();
        }
    });
});

describe('MemoryManager command decisions', () => {
    beforeEach(() => {
        mockNoticeMessages.length = 0;
        mockProgressSteps.length = 0;
    });

    const createIndependentMemory = () => {
        const settings: AIConnectionsSettings = {
            schemaVersion: 1,
            connections: [
                { ...createConnectionDefaults('openai'), id: 'default', name: 'Default OpenAI', secretRef: 'default-key', revision: 0 },
                { ...createConnectionDefaults('dashscope-cn'), id: 'memory', name: 'Memory DashScope', secretRef: 'memory-key', revision: 0 },
            ],
            defaultConnectionId: 'default',
            bindings: { chat: { mode: 'inherit' }, embedding: { mode: 'connection', connectionId: 'memory' }, image: { mode: 'inherit' } },
            memorySelection: { revision: 'saved', cause: 'configuration-change' }, migrationVersion: 1,
        };
        return { settings, plugin: createPlugin(createPlan({ reason: 'settings-changed', action: 'rebuild', requiresApproval: true }),
            { aiConnections: settings }) };
    };

    it('does not prepare a new connection using a command confirmation opened for the previous Memory selection', async () => {
        const restoreDocument = installMockDocument();
        const { plugin, settings } = createIndependentMemory();
        const manager = createManager(plugin);
        const prepare = jest.spyOn(manager, 'prepareMemory');
        try {
            const pending = manager.prepareFromCommand();
            await waitForCondition(() => mockSettingGroups.length > 0);
            settings.bindings.embedding = { mode: 'inherit' };
            plugin.vss.getEmbeddingConfigurationIdentity.mockReturnValue('default-with-new-credential');
            await manager.onEmbeddingConfigurationChanged();
            mockSettingGroups[0][0].click?.();
            await pending;
            await manager.waitForIdle();
            expect(prepare).not.toHaveBeenCalled();
            expect(plugin.vss.rebuildLocalIndex).not.toHaveBeenCalled();
            expect(plugin.vss.refreshLocalIndex).not.toHaveBeenCalled();
            expect(plugin.vss.recordPreparationAttempt).not.toHaveBeenCalled();
        } finally {
            prepare.mockRestore();
            restoreDocument();
        }
    });

    it('names the independently selected Memory connection in its confirmation and preserves data and cost disclosure', async () => {
        const { plugin } = createIndependentMemory();
        const manager = createManager(plugin);
        const opened = jest.spyOn(MemoryApprovalModal.prototype, 'onOpen');
        const textFrom = (element: Element): string => [element.textContent ?? '',
            ...Array.from(element.children).map(textFrom)].join(' ');
        try {
            const pending = manager.prepareFromCommand();
            await waitForCondition(() => opened.mock.calls.length > 0);
            const modal = opened.mock.contexts[0] as MemoryApprovalModal;
            const text = textFrom(modal.contentEl);
            mockSettingGroups[0][1].click?.();
            await pending;
            expect(text).toContain('Memory DashScope');
            expect(text).not.toContain('Default OpenAI');
            expect(text).toContain('Your notes will not be changed or deleted.');
            expect(text).toContain('AI credits or API calls');
        } finally {
            opened.mockRestore();
        }
    });

    it('keeps manual update on an approval-gated refresh path', async () => {
        const plugin = createPlugin(createPlan({ notesToCheck: 3 }));
        const manager = createManager(plugin);
        let approvalPlan: MemoryMaintenancePlan | undefined;
        let approvalContext: string | undefined;
        let preparedPlan: MemoryMaintenancePlan | undefined;
        (manager as any).requestApproval = jest.fn(async (plan: MemoryMaintenancePlan, context: string) => { // eslint-disable-line @typescript-eslint/no-explicit-any
            approvalPlan = plan;
            approvalContext = context;
            return 'use-memory';
        });
        (manager as any).prepareMemory = jest.fn(async (plan: MemoryMaintenancePlan) => { // eslint-disable-line @typescript-eslint/no-explicit-any
            preparedPlan = plan;
            return { ok: true, partial: false };
        });

        await manager.updateFromCommand();

        expect(approvalContext).toBe('command');
        expect(approvalPlan).toMatchObject({
            reason: 'changed-notes',
            action: 'refresh',
            notesToCheck: 3,
            notesLikelyToUpdate: 3,
            requiresApproval: true,
        });
        expect(preparedPlan).toMatchObject({
            reason: 'changed-notes',
            action: 'refresh',
        });
    });

    it('shows the prepare failure message for manual commands', async () => {
        const plugin = createPlugin(createPlan({
            reason: 'first-use',
            action: 'rebuild',
            requiresApproval: true,
        }));
        const restoreDocument = installMockDocument();
        const manager = createManager(plugin);
        (manager as any).requestApproval = jest.fn(async () => 'use-memory'); // eslint-disable-line @typescript-eslint/no-explicit-any
        plugin.vss.rebuildLocalIndex.mockRejectedValueOnce(Object.assign(
            new Error('Local memory storage is busy'),
            { code: 'opfs-sahpool-locked' },
        ));

        try {
            await manager.prepareFromCommand();

            const failure = 'Could not prepare memory because local storage is busy. Close other Obsidian windows for this vault, then try again.';
            expect(mockNoticeMessages).toContain(failure);
            expect(mockNoticeMessages.filter(message => message === failure)).toHaveLength(1);
        } finally {
            restoreDocument();
        }
    });

    it('does not publish success or upgrade policy after an all-failed rebuild', async () => {
        const restoreDocument = installMockDocument();
        const plugin = createPlugin(createPlan({
            reason: 'first-use',
            action: 'rebuild',
            requiresApproval: true,
        }));
        const summary = createOperationSummary({ failed: 1 });
        plugin.vss.rebuildLocalIndex.mockResolvedValue(summary);
        const manager = createManager(plugin);
        try {
            const result = await manager.prepareMemory(createPlan({ reason: 'first-use', action: 'rebuild' }));

            expect(result).toMatchObject({ ok: false, partial: false, summary });
            expect(plugin.settings.memoryApprovalPolicy).toBe('always');
            expect(plugin.saveSettings).not.toHaveBeenCalled();
            expect(manager.getStatusSnapshot().lastPreparation).toMatchObject({
                outcome: 'failed',
            });
            expect(mockNoticeMessages).not.toContain('Memory is ready. Your notes were not changed.');
        } finally {
            restoreDocument();
        }
    });

    it('does not expose a completed result after the legacy Memory profile identity changes', async () => {
        const restoreDocument = installMockDocument();
        const plugin = createPlugin(createPlan({
            reason: 'lexical-profile-stale',
            action: 'rebuild-lexical',
            requiresApproval: true,
        }));
        plugin.vss.rebuildLexicalIndex.mockResolvedValue({
            aborted: false,
            rowsProcessed: 1,
            rowsTotal: 1,
            generation: 1,
        });
        const manager = createManager(plugin);

        try {
            await manager.prepareMemory(createPlan({
                reason: 'lexical-profile-stale',
                action: 'rebuild-lexical',
                requiresApproval: true,
            }));
            expect(manager.getStatusSnapshot().lastPreparation?.outcome).toBe('completed');

            plugin.vss.getEmbeddingConfigurationIdentity.mockReturnValue('legacy-identity-next');
            expect(manager.getStatusSnapshot()).not.toHaveProperty('lastPreparation');
        } finally {
            restoreDocument();
        }
    });

    it('accepts an empty-vault rebuild when persistent storage is not granted', async () => {
        const restoreDocument = installMockDocument();
        const plugin = createPlugin(createPlan({
            reason: 'first-use',
            action: 'rebuild',
            requiresApproval: true,
        }));
        const summary = createOperationSummary({ storagePersisted: false });
        plugin.vss.rebuildLocalIndex.mockResolvedValue(summary);
        const manager = createManager(plugin);
        try {
            const result = await manager.prepareMemory(createPlan({ reason: 'first-use', action: 'rebuild' }));

            expect(result).toMatchObject({ ok: true, partial: false, summary });
            expect(plugin.settings.memoryApprovalPolicy).toBe('auto-refresh-after-prepare');
            expect(plugin.saveSettings).toHaveBeenCalledTimes(1);
            expect(plugin.notifyStatusChanged).toHaveBeenCalled();
        } finally {
            restoreDocument();
        }
    });

    it('restores approval policy when cancellation races settings persistence', async () => {
        const restoreDocument = installMockDocument();
        const plugin = createPlugin(createPlan({
            reason: 'first-use',
            action: 'rebuild',
            requiresApproval: true,
        }));
        plugin.vss.rebuildLocalIndex.mockResolvedValue(createOperationSummary({ updated: 1 }));
        const saveStarted = createDeferred<void>();
        const releaseSave = createDeferred<void>();
        plugin.saveSettings.mockImplementationOnce(async () => {
            saveStarted.resolve();
            await releaseSave.promise;
        });
        const manager = createManager(plugin);
        try {
            const preparing = manager.prepareMemory(createPlan({ reason: 'first-use', action: 'rebuild' }));
            await saveStarted.promise;
            manager.cancelActivePreparation();
            releaseSave.resolve();
            const result = await preparing;

            expect(result.ok).toBe(false);
            expect(plugin.settings.memoryApprovalPolicy).toBe('always');
            expect(plugin.saveSettings).toHaveBeenCalledTimes(2);
            expect(mockNoticeMessages).not.toContain('Memory is ready. Your notes were not changed.');
        } finally {
            restoreDocument();
        }
    });

    it('does not let a cancelled rebuild roll back a newer prepared run', async () => {
        const restoreDocument = installMockDocument();
        const plugin = createPlugin(createPlan({
            reason: 'first-use',
            action: 'rebuild',
            requiresApproval: true,
        }));
        const oldHandle = 'old-prepared-rebuild' as VSSPreparedRebuildHandle;
        const newHandle = 'new-prepared-rebuild' as VSSPreparedRebuildHandle;
        plugin.vss.rebuildLocalIndex
            .mockResolvedValueOnce(createOperationSummary({ updated: 1, preparedRebuildHandle: oldHandle }))
            .mockResolvedValueOnce(createOperationSummary({ updated: 1, preparedRebuildHandle: newHandle }));
        const oldSaveStarted = createDeferred<void>();
        const releaseOldSave = createDeferred<void>();
        plugin.saveSettings.mockImplementationOnce(async () => {
            oldSaveStarted.resolve();
            await releaseOldSave.promise;
        });
        const manager = createManager(plugin);
        try {
            const oldPreparation = manager.prepareMemory(createPlan({ reason: 'first-use', action: 'rebuild' }));
            await oldSaveStarted.promise;
            manager.cancelActivePreparation();

            const newPreparation = manager.prepareMemory(createPlan({ reason: 'first-use', action: 'rebuild' }));
            await expect(newPreparation).resolves.toMatchObject({ ok: true, partial: false });
            expect(plugin.vss.admitPreparedRebuild).toHaveBeenCalledWith(
                newHandle,
                expect.objectContaining({ abortSignal: expect.any(AbortSignal) }),
            );

            releaseOldSave.resolve();
            await expect(oldPreparation).resolves.toMatchObject({ ok: false, partial: false });

            expect(plugin.vss.rollbackPreparedRebuild).toHaveBeenCalledWith(oldHandle, 'first-use');
            expect(plugin.settings.memoryApprovalPolicy).toBe('auto-refresh-after-prepare');
            expect(plugin.saveSettings).toHaveBeenCalledTimes(2);
        } finally {
            restoreDocument();
        }
    });

    it('persists a taken-over auto policy when the cancelled save rejects', async () => {
        const restoreDocument = installMockDocument();
        const plugin = createPlugin(createPlan({
            reason: 'first-use',
            action: 'rebuild',
            requiresApproval: true,
        }));
        const oldHandle = 'rejected-old-rebuild' as VSSPreparedRebuildHandle;
        const newHandle = 'persisted-new-rebuild' as VSSPreparedRebuildHandle;
        plugin.vss.rebuildLocalIndex
            .mockResolvedValueOnce(createOperationSummary({ updated: 1, preparedRebuildHandle: oldHandle }))
            .mockResolvedValueOnce(createOperationSummary({ updated: 1, preparedRebuildHandle: newHandle }));
        const oldSaveStarted = createDeferred<void>();
        const rejectOldSave = createDeferred<void>();
        let saveAttempt = 0;
        let persistedPolicy = 'always';
        plugin.saveSettings.mockImplementation(async () => {
            saveAttempt++;
            if (saveAttempt === 1) {
                oldSaveStarted.resolve();
                await rejectOldSave.promise;
                throw new Error('cancelled save failed');
            }
            persistedPolicy = plugin.settings.memoryApprovalPolicy;
        });
        const manager = createManager(plugin);
        try {
            const oldPreparation = manager.prepareMemory(createPlan({ reason: 'first-use', action: 'rebuild' }));
            await oldSaveStarted.promise;
            manager.cancelActivePreparation();

            const newPreparation = manager.prepareMemory(createPlan({ reason: 'first-use', action: 'rebuild' }));
            await expect(newPreparation).resolves.toMatchObject({ ok: true, partial: false });
            expect(plugin.vss.admitPreparedRebuild).toHaveBeenCalledWith(
                newHandle,
                expect.objectContaining({ abortSignal: expect.any(AbortSignal) }),
            );
            expect(persistedPolicy).toBe('auto-refresh-after-prepare');

            rejectOldSave.resolve();
            await expect(oldPreparation).resolves.toMatchObject({ ok: false, partial: false });

            expect(plugin.vss.rollbackPreparedRebuild).toHaveBeenCalledWith(oldHandle, 'first-use');
            expect(plugin.settings.memoryApprovalPolicy).toBe('auto-refresh-after-prepare');
            expect(persistedPolicy).toBe('auto-refresh-after-prepare');
            expect(plugin.saveSettings).toHaveBeenCalledTimes(2);
            const reloadedPlugin = createPlugin(createPlan(), { memoryApprovalPolicy: persistedPolicy });
            expect(reloadedPlugin.settings.memoryApprovalPolicy).toBe('auto-refresh-after-prepare');
        } finally {
            restoreDocument();
        }
    });

    it('keeps a second chat out of Memory while policy admission is still pending', async () => {
        const restoreDocument = installMockDocument();
        const plan = createPlan({ reason: 'first-use', action: 'rebuild', requiresApproval: true });
        const plugin = createPlugin(plan);
        plugin.vss.rebuildLocalIndex.mockResolvedValue(createOperationSummary({ updated: 1 }));
        const saveStarted = createDeferred<void>();
        const releaseSave = createDeferred<void>();
        plugin.saveSettings.mockImplementationOnce(async () => {
            saveStarted.resolve();
            await releaseSave.promise;
        });
        const manager = createManager(plugin);
        try {
            const preparing = manager.prepareMemory(plan);
            await saveStarted.promise;

            const secondChat = await manager.ensureReadyForChat('second question');

            expect(secondChat).toEqual({
                decision: 'answer-now',
                message: 'Memory is being prepared in the background. It will be used automatically once ready.',
                preparationState: 'running',
            });
            expect(plugin.vss.admitPreparedRebuild).not.toHaveBeenCalled();

            releaseSave.resolve();
            await expect(preparing).resolves.toMatchObject({ ok: true, partial: false });
            expect(plugin.vss.admitPreparedRebuild).toHaveBeenCalledTimes(1);
        } finally {
            restoreDocument();
        }
    });

    it('compensates a policy save that writes auto approval before throwing', async () => {
        const restoreDocument = installMockDocument();
        const plugin = createPlugin(createPlan({
            reason: 'settings-changed',
            action: 'rebuild',
            requiresApproval: true,
        }));
        plugin.vss.rebuildLocalIndex.mockResolvedValue(createOperationSummary({ updated: 1 }));
        let persistedPolicy = 'always';
        let saveAttempt = 0;
        plugin.saveSettings.mockImplementation(async () => {
            saveAttempt++;
            persistedPolicy = plugin.settings.memoryApprovalPolicy;
            if (saveAttempt === 1) throw new Error('disk reported failure after write');
        });
        const manager = createManager(plugin);
        try {
            const result = await manager.prepareMemory(createPlan({
                reason: 'settings-changed',
                action: 'rebuild',
            }));

            expect(result.ok).toBe(false);
            expect(plugin.settings.memoryApprovalPolicy).toBe('always');
            expect(persistedPolicy).toBe('always');
            expect(plugin.saveSettings).toHaveBeenCalledTimes(2);
            expect(plugin.vss.rollbackPreparedRebuild).toHaveBeenCalledWith(
                DEFAULT_PREPARED_REBUILD_HANDLE,
                'settings-changed',
            );
            expect(plugin.vss.admitPreparedRebuild).not.toHaveBeenCalled();
        } finally {
            restoreDocument();
        }
    });

    it('cancels an in-flight background flush without retrying or notifying', async () => {
        const plugin = createPlugin(createPlan(), {
            memoryApprovalPolicy: 'auto-refresh-after-prepare',
        });
        const flushStarted = createDeferred<void>();
        plugin.vss.flush.mockImplementation(async (rawOptions?: unknown) => {
            const options = rawOptions as { abortSignal?: AbortSignal } | undefined;
            flushStarted.resolve();
            await new Promise<void>((resolve) => {
                options?.abortSignal?.addEventListener('abort', () => resolve(), { once: true });
            });
            return createOperationSummary({ aborted: true });
        });
        const manager = createManager(plugin);
        manager.startAutoMaintenance();
        const retrySpy = jest.spyOn(manager, 'scheduleAutoFlush');
        try {
            const running = (manager as any).runBackgroundTask('flush', 'scope-test') as Promise<void>; // eslint-disable-line @typescript-eslint/no-explicit-any
            await flushStarted.promise;
            const signal = (plugin.vss.flush.mock.calls[0][0] as { abortSignal?: AbortSignal } | undefined)?.abortSignal;

            manager.cancelActivePreparation();
            await running;

            expect(signal?.aborted).toBe(true);
            expect(plugin.notifyStatusChanged).not.toHaveBeenCalled();
            expect(retrySpy).not.toHaveBeenCalledWith(expect.stringContaining('retry:'), expect.any(Number));
        } finally {
            manager.stopAutoMaintenance();
        }
    });

    it('ignores repeated manual prepare clicks while a command is already in flight', async () => {
        let releasePlan!: () => void;
        const planGate = new Promise<void>((resolve) => {
            releasePlan = resolve;
        });
        const plugin = createPlugin(createPlan({
            reason: 'first-use',
            action: 'rebuild',
            requiresApproval: true,
        }));
        plugin.vss.getMemoryReadiness.mockImplementation(async () => {
            await planGate;
            return createPlan({
                reason: 'first-use',
                action: 'rebuild',
                requiresApproval: true,
            });
        });
        const manager = createManager(plugin);
        (manager as any).requestApproval = jest.fn(async () => 'answer-now'); // eslint-disable-line @typescript-eslint/no-explicit-any

        const first = manager.prepareFromCommand();
        await Promise.resolve();
        await manager.prepareFromCommand();

        expect(mockNoticeMessages).toEqual(['A Memory action is already running.']);
        expect(plugin.vss.getMemoryReadiness).toHaveBeenCalledTimes(1);

        releasePlan();
        await first;
    });

    it('resets the manual command guard when the wrapped command throws', async () => {
        const plugin = createPlugin(createPlan({
            reason: 'first-use',
            action: 'rebuild',
            requiresApproval: true,
        }));
        plugin.vss.getMemoryReadiness.mockRejectedValueOnce(new Error('boom'));
        const manager = createManager(plugin);

        await expect(manager.prepareFromCommand()).rejects.toThrow('boom');
        mockNoticeMessages.length = 0;

        plugin.vss.getMemoryReadiness.mockResolvedValueOnce(createPlan({
            reason: 'ready',
            action: 'none',
            requiresApproval: false,
            canAnswerNow: true,
        }));
        await manager.prepareFromCommand();

        expect(mockNoticeMessages).not.toContain('A Memory action is already running.');
    });

    it('reuses an active preparation for explicit Prepare and Update without re-reading readiness', async () => {
        const restoreDocument = installMockDocument();
        const plugin = createPlugin(createPlan({
            reason: 'unavailable',
            action: 'none',
            requiresApproval: false,
            canAnswerNow: true,
        }));
        let resolveRebuild: (summary: ReturnType<typeof createOperationSummary>) => void = () => undefined;
        plugin.vss.rebuildLocalIndex.mockImplementation(async () => new Promise((resolve) => {
            resolveRebuild = resolve;
        }));
        const manager = createManager(plugin);

        try {
            const firstShared = manager.prepareMemory(createPlan({
                reason: 'first-use',
                action: 'rebuild',
                requiresApproval: true,
            }));
            await Promise.resolve();
            const explicitPrepare = manager.prepareFromCommand();
            await Promise.resolve();
            resolveRebuild(createOperationSummary({ updated: 1 }));
            await Promise.all([firstShared, explicitPrepare]);

            const secondShared = manager.prepareMemory(createPlan({
                reason: 'first-use',
                action: 'rebuild',
                requiresApproval: true,
            }));
            await Promise.resolve();
            expect(manager.getStatusSnapshot()).not.toHaveProperty('lastPreparation');
            const explicitUpdate = manager.updateFromCommand();
            await Promise.resolve();
            resolveRebuild(createOperationSummary({ updated: 1 }));
            await Promise.all([secondShared, explicitUpdate]);

            expect(plugin.vss.getMemoryReadiness).not.toHaveBeenCalled();
            expect(plugin.vss.rebuildLocalIndex).toHaveBeenCalledTimes(2);
        } finally {
            restoreDocument();
        }
    });

    it('updates one progress notice from rebuild progress events', async () => {
        let now = 0;
        const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => {
            now += 400;
            return now;
        });
        const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
        Object.defineProperty(globalThis, 'document', {
            configurable: true,
            value: installObsidianDocumentHelpers({
                createDocumentFragment: jest.fn(() => createMockDomElement()),
            }),
        });
        const plugin = createPlugin(createPlan({
            reason: 'first-use',
            action: 'rebuild',
            requiresApproval: true,
        }));
        plugin.vss.rebuildLocalIndex.mockImplementation(async (options?: {
            silent?: boolean;
            onProgress?: (event: {
                phase: 'scanning' | 'embedding' | 'writing' | 'retrying' | 'ready';
                filesDone?: number;
                filesTotal?: number;
                chunksEmbedded?: number;
                chunksTotal?: number;
                currentFile?: string;
                retryDelayMs?: number;
            }) => void;
        }) => {
            options?.onProgress?.({ phase: 'scanning', filesDone: 1, filesTotal: 3, currentFile: 'one.md' });
            options?.onProgress?.({
                phase: 'embedding',
                filesDone: 1,
                filesTotal: 3,
                chunksEmbedded: 2,
                chunksTotal: 10,
            });
            options?.onProgress?.({ phase: 'retrying', retryDelayMs: 5000 });
            options?.onProgress?.({ phase: 'writing', filesDone: 2, filesTotal: 3 });
            options?.onProgress?.({ phase: 'ready' });
            return createOperationSummary({
                updated: 3,
            });
        });
        const manager = createManager(plugin);

        try {
            await manager.prepareMemory(createPlan({ reason: 'first-use', action: 'rebuild' }));

            expect(plugin.vss.rebuildLocalIndex).toHaveBeenCalledWith(expect.objectContaining({
                silent: true,
                onProgress: expect.any(Function),
            }));
            expect(mockProgressSteps).toEqual(expect.arrayContaining([
                'Checking notes',
                'Checking notes 1/3: one.md',
                'Preparing notes 1/3',
                'Retrying in 5s',
                'Saving memory 2/3',
                'Ready',
            ]));
        } finally {
            nowSpy.mockRestore();
            if (originalDocument) {
                Object.defineProperty(globalThis, 'document', originalDocument);
            } else {
                delete (globalThis as { document?: Document }).document;
            }
        }
    });

    it('keeps Memory progress bound to its target and does not cancel on card close', async () => {
        const noticeCount = mockNoticeMessages.length;
        const plugin = createPlugin(createPlan({
            reason: 'first-use',
            action: 'rebuild',
            requiresApproval: true,
        }));
        let onProgress: ((event: {
            phase: 'writing' | 'retrying';
            filesDone?: number;
            filesTotal?: number;
            retryDelayMs?: number;
        }) => void) | undefined;
        let resolveRebuild: (summary: ReturnType<typeof createOperationSummary>) => void = () => undefined;
        let abortSignal: AbortSignal | undefined;
        plugin.vss.rebuildLocalIndex.mockImplementation(async (options?: {
            abortSignal?: AbortSignal;
            onProgress?: (event: {
                phase: 'writing' | 'retrying';
                filesDone?: number;
                filesTotal?: number;
                retryDelayMs?: number;
            }) => void;
        }) => {
            abortSignal = options?.abortSignal;
            onProgress = options?.onProgress;
            return new Promise(resolve => {
                resolveRebuild = resolve;
            });
        });
        const manager = createManager(plugin);
        const buildStatusCard: Parameters<typeof manager.showPreparationDisplay>[2] = state => ({
            title: 'Memory diagnostics',
            summary: state.active
                ? 'Memory action in progress'
                : state.lastPreparation?.message ?? 'Memory status',
            details: [],
            notes: [],
        });
        const originCards: Array<ChatMemoryCard | null> = [];
        const statusCards: Array<ChatMemoryCard | null> = [];
        const originTarget = {
            notify: jest.fn((message: string, duration?: number) => true),
            showMemory: (card: ChatMemoryCard | null) => originCards.push(card),
        };
        const statusTarget = {
            notify: jest.fn((message: string, duration?: number) => true),
            showMemory: (card: ChatMemoryCard | null) => statusCards.push(card),
        };
        manager.showPreparationDisplay(
            statusTarget,
            'status',
            buildStatusCard,
        );

        const preparing = manager.prepareMemory(createPlan({
            reason: 'first-use',
            action: 'rebuild',
            requiresApproval: true,
        }), originTarget);
        await waitForCondition(() => onProgress !== undefined);
        onProgress?.({ phase: 'writing', filesDone: 1, filesTotal: 3 });

        expect(originCards.at(-1)?.progress).toMatchObject({
            message: 'Saving memory',
            done: 1,
            total: 3,
        });
        expect(statusCards.at(-1)?.progress).toMatchObject({ done: 1, total: 3 });
        const originCardCount = originCards.length;
        onProgress?.({ phase: 'writing', filesDone: 2, filesTotal: 3 });
        expect(originCards).toHaveLength(originCardCount);
        expect(originCards.at(-1)?.progress).toMatchObject({ done: 1, total: 3 });
        originCards.at(-1)?.onClose?.();
        expect(abortSignal?.aborted).toBe(false);
        expect(manager.showPreparationProgress(originTarget)).toBe(true);
        expect(originCards.at(-1)?.progress).toMatchObject({
            message: 'Saving memory',
            done: 2,
            total: 3,
        });
        originCards.at(-1)?.onClose?.();
        expect(abortSignal?.aborted).toBe(false);

        resolveRebuild(createOperationSummary({ updated: 3 }));
        await preparing;

        expect(originTarget.notify).toHaveBeenCalledTimes(1);
        expect(originTarget.notify).toHaveBeenCalledWith(
            'Memory is ready. Your notes were not changed.',
            3000,
        );
        expect(statusCards.at(-1)?.progress).toBeUndefined();
        expect(statusCards.at(-1)?.summary).toBe('Memory is ready. Your notes were not changed.');
        expect(statusTarget.notify).not.toHaveBeenCalled();
        expect(mockNoticeMessages).toHaveLength(noticeCount);

        const laterStatusCards: Array<ChatMemoryCard | null> = [];
        const laterStatusTarget = {
            notify: jest.fn((message: string, duration?: number) => true),
            showMemory: (card: ChatMemoryCard | null) => laterStatusCards.push(card),
        };
        manager.showPreparationDisplay(laterStatusTarget, 'status', buildStatusCard);
        expect(laterStatusCards.at(-1)?.summary).toBe('Memory is ready. Your notes were not changed.');

        const firstSignal = abortSignal;
        const secondCards: Array<ChatMemoryCard | null> = [];
        const secondTarget = {
            notify: jest.fn((message: string, duration?: number) => true),
            showMemory: (card: ChatMemoryCard | null) => secondCards.push(card),
        };
        const secondPreparation = manager.prepareMemory(createPlan({
            reason: 'first-use',
            action: 'rebuild',
            requiresApproval: true,
        }), secondTarget);
        await waitForCondition(() => abortSignal !== firstSignal);
        const settledStatusCardCount = statusCards.length;
        onProgress?.({ phase: 'retrying', retryDelayMs: 5000 });
        expect(statusCards).toHaveLength(settledStatusCardCount);
        expect(secondCards.at(-1)?.progress).toMatchObject({ message: 'Retrying in 5s' });
        expect(laterStatusCards.at(-1)).toMatchObject({
            summary: 'Memory action in progress',
            progress: { message: 'Retrying in 5s' },
        });
        resolveRebuild(createOperationSummary({ updated: 3 }));
        await secondPreparation;
        expect(laterStatusCards.at(-1)?.progress).toBeUndefined();
        expect(laterStatusCards.at(-1)?.summary).toBe('Memory is ready. Your notes were not changed.');
    });

    it('binds lexical progress cancellation to its original run', async () => {
        const plan = createPlan({
            reason: 'lexical-profile-stale',
            action: 'rebuild-lexical',
            requiresApproval: true,
        });
        const plugin = createPlugin(plan);
        let onProgress: ((event: VSSProgressEvent) => void) | undefined;
        let preparationSignal: AbortSignal | undefined;
        let releaseRebuild: ((summary: VSSLexicalRebuildSummary) => void) | undefined;
        plugin.vss.rebuildLexicalIndex.mockImplementation(async (options?: {
            signal?: AbortSignal;
            onProgress?: (event: VSSProgressEvent) => void;
        }) => new Promise(resolve => {
            preparationSignal = options?.signal;
            onProgress = options?.onProgress;
            releaseRebuild = resolve;
        }));
        const manager = createManager(plugin);
        const firstCards: Array<ChatMemoryCard | null> = [];
        const lateCards: Array<ChatMemoryCard | null> = [];
        const secondCards: Array<ChatMemoryCard | null> = [];
        const firstTarget = {
            notify: jest.fn((message: string, duration?: number) => true),
            showMemory: (card: ChatMemoryCard | null) => firstCards.push(card),
        };
        const lateTarget = {
            notify: jest.fn((message: string, duration?: number) => true),
            showMemory: (card: ChatMemoryCard | null) => lateCards.push(card),
        };
        const secondTarget = {
            notify: jest.fn((message: string, duration?: number) => true),
            showMemory: (card: ChatMemoryCard | null) => secondCards.push(card),
        };

        const firstPreparation = manager.prepareMemory(plan, firstTarget);
        await waitForCondition(() => onProgress !== undefined);
        const firstSignal = preparationSignal;
        onProgress?.({ phase: 'lexical-rebuilding', lexicalRowsDone: 1, lexicalRowsTotal: 2 });
        const staleCancel = firstCards.at(-1)?.progress?.onCancel;
        onProgress?.({ phase: 'finalizing', lexicalRowsDone: 2, lexicalRowsTotal: 2 });

        expect(manager.showPreparationProgress(lateTarget)).toBe(true);
        expect(lateCards.at(-1)?.progress).toMatchObject({
            message: 'Finishing local search setup',
            cancelDisabled: true,
        });
        expect(lateCards.at(-1)?.progress?.done).toBeUndefined();
        lateCards.at(-1)?.progress?.onCancel?.();
        expect(firstSignal?.aborted).toBe(false);

        manager.cancelActivePreparation();
        expect(firstSignal?.aborted).toBe(true);
        expect(firstCards.at(-1)).toBeNull();
        releaseRebuild?.({ aborted: true, rowsProcessed: 1, rowsTotal: 2, reason: 'aborted' });
        await firstPreparation;
        const clearedCardCount = firstCards.length;

        const secondPreparation = manager.prepareMemory(plan, secondTarget);
        await waitForCondition(() => preparationSignal !== firstSignal);
        onProgress?.({ phase: 'lexical-rebuilding', lexicalRowsDone: 1, lexicalRowsTotal: 2 });
        expect(firstCards).toHaveLength(clearedCardCount);
        expect(secondCards.at(-1)?.progress).toMatchObject({ done: 1, total: 2 });
        staleCancel?.();
        expect(preparationSignal?.aborted).toBe(false);
        releaseRebuild?.({ aborted: false, rowsProcessed: 2, rowsTotal: 2, generation: 2 });
        await secondPreparation;
    });

    it('runs a lexical-only rebuild without provider auto-refresh authorization', async () => {
        const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
        Object.defineProperty(globalThis, 'document', {
            configurable: true,
            value: installObsidianDocumentHelpers({
                createDocumentFragment: jest.fn(() => createMockDomElement()),
            }),
        });
        const plan = createPlan({
            reason: 'lexical-profile-stale',
            action: 'rebuild-lexical',
            requiresApproval: true,
        });
        const plugin = createPlugin(plan);
        plugin.vss.rebuildLexicalIndex.mockImplementation(async (options) => {
            options?.onProgress?.({ phase: 'lexical-rebuilding', lexicalRowsDone: 1, lexicalRowsTotal: 2 });
            options?.onProgress?.({ phase: 'finalizing', lexicalRowsDone: 2, lexicalRowsTotal: 2 });
            options?.onProgress?.({ phase: 'ready', lexicalRowsDone: 2, lexicalRowsTotal: 2 });
            return { aborted: false, rowsProcessed: 2, rowsTotal: 2, generation: 1 };
        });
        const manager = createManager(plugin);

        try {
            await expect(manager.prepareMemory(plan)).resolves.toEqual({ ok: true, partial: false });
            expect(plugin.vss.rebuildLexicalIndex).toHaveBeenCalledWith(expect.objectContaining({
                silent: true,
                signal: expect.any(AbortSignal),
                onProgress: expect.any(Function),
            }));
            expect(plugin.vss.rebuildLocalIndex).not.toHaveBeenCalled();
            expect(plugin.vss.refreshLocalIndex).not.toHaveBeenCalled();
            expect(plugin.updateMemorySetting).not.toHaveBeenCalled();
            expect(plugin.saveSettings).not.toHaveBeenCalled();
            expect(mockProgressSteps).toEqual(expect.arrayContaining([
                'Updating Memory search 1/2',
                'Finishing local search setup',
                'Ready',
            ]));
            expect(mockProgressButtons.at(-1)?.disabled).toBe(true);
            expect(manager.getStatusSnapshot().lastPreparation).toMatchObject({
                action: 'rebuild-lexical',
                outcome: 'completed',
                message: 'Memory search is ready. Your notes were not changed.',
                lexicalRowsDone: 2,
                lexicalRowsTotal: 2,
            });
            expect(mockNoticeMessages.filter(message => message === 'Memory search is ready. Your notes were not changed.'))
                .toHaveLength(1);
        } finally {
            if (originalDocument) {
                Object.defineProperty(globalThis, 'document', originalDocument);
            } else {
                delete (globalThis as { document?: Document }).document;
            }
        }
    });

    it('reports lexical interruption separately from a later partial rebuild', async () => {
        const restoreDocument = installMockDocument();
        const plugin = createPlugin(createPlan({
            reason: 'lexical-profile-stale',
            action: 'rebuild-lexical',
            requiresApproval: true,
        }));
        plugin.vss.rebuildLexicalIndex.mockImplementation(async options => {
            options?.onProgress?.({ phase: 'lexical-rebuilding', lexicalRowsDone: 1, lexicalRowsTotal: 2 });
            return {
                aborted: true,
                rowsProcessed: 1,
                rowsTotal: 2,
                reason: 'feature_disabled',
            };
        });
        const manager = createManager(plugin);

        try {
            await expect(manager.prepareMemory(createPlan({
                reason: 'lexical-profile-stale',
                action: 'rebuild-lexical',
            }))).resolves.toMatchObject({
                ok: false,
                partial: false,
                aborted: true,
            });
            expect(manager.getStatusSnapshot().lastPreparation).toMatchObject({
                action: 'rebuild-lexical',
                outcome: 'interrupted',
                lexicalRowsDone: 1,
                lexicalRowsTotal: 2,
            });

            plugin.vss.rebuildLocalIndex.mockResolvedValue(createOperationSummary({
                updated: 2,
                failed: 1,
            }));
            await expect(manager.prepareMemory(createPlan({
                reason: 'settings-changed',
                action: 'rebuild',
            }))).resolves.toMatchObject({
                ok: true,
                partial: true,
            });
            expect(manager.getStatusSnapshot().lastPreparation).toMatchObject({
                action: 'rebuild',
                outcome: 'partial',
                failed: 1,
            });
        } finally {
            restoreDocument();
        }
    });

    it('restores the current progress Notice on explicit viewing without passive resurrection', async () => {
        const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
        Object.defineProperty(globalThis, 'document', {
            configurable: true,
            value: installObsidianDocumentHelpers({
                createDocumentFragment: jest.fn(() => createMockDomElement()),
            }),
        });
        const plugin = createPlugin(createPlan({
            reason: 'lexical-profile-stale',
            action: 'rebuild-lexical',
            requiresApproval: true,
        }));
        let onProgress: ((event: {
            phase: 'lexical-rebuilding' | 'finalizing' | 'ready';
            lexicalRowsDone?: number;
            lexicalRowsTotal?: number;
        }) => void) | undefined;
        let resolveRebuild: (summary: Awaited<ReturnType<typeof plugin.vss.rebuildLexicalIndex>>) => void = () => undefined;
        plugin.vss.rebuildLexicalIndex.mockImplementation(async (options) => {
            onProgress = options?.onProgress;
            return new Promise((resolve) => {
                resolveRebuild = resolve;
            });
        });
        const manager = createManager(plugin);

        try {
            const preparing = manager.prepareMemory(createPlan({
                reason: 'lexical-profile-stale',
                action: 'rebuild-lexical',
                requiresApproval: true,
            }));
            await Promise.resolve();
            const noticeCount = mockProgressNotices.length;
            const activeNotice = mockProgressNotices.at(-1)!;

            onProgress?.({ phase: 'lexical-rebuilding', lexicalRowsDone: 1, lexicalRowsTotal: 2 });
            onProgress?.({ phase: 'finalizing', lexicalRowsDone: 2, lexicalRowsTotal: 2 });
            expect(mockProgressButtons.at(-1)?.disabled).toBe(true);
            mockProgressButtons.at(-1)!.disabled = false;
            expect(manager.showPreparationProgress()).toBe(true);
            expect(mockProgressNotices).toHaveLength(noticeCount);
            expect(mockProgressButtons.at(-1)?.disabled).toBe(true);

            activeNotice.hide();
            onProgress?.({ phase: 'finalizing', lexicalRowsDone: 2, lexicalRowsTotal: 2 });
            expect(mockProgressNotices).toHaveLength(noticeCount);

            expect(manager.showPreparationProgress()).toBe(true);
            expect(mockProgressNotices).toHaveLength(noticeCount + 1);
            expect(mockProgressButtons.at(-1)?.disabled).toBe(true);

            resolveRebuild({ aborted: false, rowsProcessed: 2, rowsTotal: 2, generation: 1 });
            await preparing;
            expect(manager.showPreparationProgress()).toBe(false);
        } finally {
            if (originalDocument) {
                Object.defineProperty(globalThis, 'document', originalDocument);
            } else {
                delete (globalThis as { document?: Document }).document;
            }
        }
    });

    it('aborts an in-flight lexical rebuild when Memory maintenance stops', async () => {
        const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
        Object.defineProperty(globalThis, 'document', {
            configurable: true,
            value: installObsidianDocumentHelpers({
                createDocumentFragment: jest.fn(() => createMockDomElement()),
            }),
        });
        const plan = createPlan({
            reason: 'lexical-profile-stale',
            action: 'rebuild-lexical',
            requiresApproval: true,
        });
        const plugin = createPlugin(plan);
        let observedSignal: AbortSignal | undefined;
        plugin.vss.rebuildLexicalIndex.mockImplementation(async (options) => {
            observedSignal = options?.signal;
            return await new Promise((resolve) => {
                options?.signal?.addEventListener('abort', () => resolve({
                    aborted: true,
                    rowsProcessed: 1,
                    rowsTotal: 2,
                    reason: 'aborted',
                }), { once: true });
            });
        });
        const manager = createManager(plugin);

        try {
            const preparing = manager.prepareMemory(plan);
            await Promise.resolve();
            await Promise.resolve();
            manager.stopAutoMaintenance();

            expect(observedSignal?.aborted).toBe(true);
            await expect(preparing).resolves.toMatchObject({ ok: false, partial: false });
            expect(plugin.updateMemorySetting).not.toHaveBeenCalled();
        } finally {
            manager.stopAutoMaintenance();
            if (originalDocument) {
                Object.defineProperty(globalThis, 'document', originalDocument);
            } else {
                delete (globalThis as { document?: Document }).document;
            }
        }
    });

    it('exposes active preparation progress while rebuild is running', async () => {
        const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
        Object.defineProperty(globalThis, 'document', {
            configurable: true,
            value: installObsidianDocumentHelpers({
                createDocumentFragment: jest.fn(() => createMockDomElement()),
            }),
        });
        const plugin = createPlugin(createPlan({
            reason: 'first-use',
            action: 'rebuild',
            requiresApproval: true,
        }));
        let onProgress: ((event: {
            phase: 'scanning' | 'embedding' | 'writing' | 'retrying' | 'ready';
            filesDone?: number;
            filesTotal?: number;
            chunksEmbedded?: number;
            chunksTotal?: number;
            failed?: number;
        }) => void) | undefined;
        let resolveRebuild: (summary: Awaited<ReturnType<typeof plugin.vss.rebuildLocalIndex>>) => void = () => undefined;
        plugin.vss.rebuildLocalIndex.mockImplementation(async (options?: {
            silent?: boolean;
            onProgress?: typeof onProgress;
        }) => {
            onProgress = options?.onProgress;
            return new Promise((resolve) => {
                resolveRebuild = resolve;
            });
        });
        const manager = createManager(plugin);

        try {
            const preparing = manager.prepareMemory(createPlan({ reason: 'first-use', action: 'rebuild' }));
            await Promise.resolve();

            expect(manager.getActivePreparationStatus()).toMatchObject({
                action: 'rebuild',
                message: 'Checking notes',
            });
            expect(manager.getStatusSnapshot()).toMatchObject({
                enabled: true,
                status: 'preparing',
                preparation: {
                    action: 'rebuild',
                    message: 'Checking notes',
                },
            });

            onProgress?.({ phase: 'writing', filesDone: 25, filesTotal: 1846, failed: 0 });

            expect(manager.getActivePreparationStatus()).toMatchObject({
                action: 'rebuild',
                phase: 'writing',
                message: 'Saving memory 25/1846',
                filesDone: 25,
                filesTotal: 1846,
                failed: 0,
            });

            resolveRebuild(createOperationSummary({ updated: 25 }));
            await preparing;

            expect(manager.getActivePreparationStatus()).toBeNull();
            expect(manager.getStatusSnapshot()).toMatchObject({
                enabled: true,
                status: 'unknown',
            });
            expect(manager.getStatusSnapshot()).not.toHaveProperty('preparation');

            onProgress?.({ phase: 'writing', filesDone: 26, filesTotal: 1846, failed: 0 });
            expect(manager.getActivePreparationStatus()).toBeNull();
        } finally {
            if (originalDocument) {
                Object.defineProperty(globalThis, 'document', originalDocument);
            } else {
                delete (globalThis as { document?: Document }).document;
            }
        }
    });

    it('reuses the active preparation run instead of starting overlapping work', async () => {
        const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
        Object.defineProperty(globalThis, 'document', {
            configurable: true,
            value: installObsidianDocumentHelpers({
                createDocumentFragment: jest.fn(() => createMockDomElement()),
            }),
        });
        const plugin = createPlugin(createPlan({
            reason: 'first-use',
            action: 'rebuild',
            requiresApproval: true,
        }));
        let onProgress: ((event: {
            phase: 'scanning' | 'embedding' | 'writing' | 'retrying' | 'ready';
            filesDone?: number;
            filesTotal?: number;
        }) => void) | undefined;
        let resolveRebuild: (summary: Awaited<ReturnType<typeof plugin.vss.rebuildLocalIndex>>) => void = () => undefined;
        const summary = createOperationSummary({ updated: 2 });
        plugin.vss.rebuildLocalIndex.mockImplementation(async (options?: {
            silent?: boolean;
            onProgress?: typeof onProgress;
        }) => {
            onProgress = options?.onProgress;
            return new Promise((resolve) => {
                resolveRebuild = resolve;
            });
        });
        const manager = createManager(plugin);

        try {
            const first = manager.prepareMemory(createPlan({ reason: 'first-use', action: 'rebuild' }));
            await Promise.resolve();

            const second = manager.prepareMemory(createPlan({ reason: 'changed-notes', action: 'refresh' }));
            await Promise.resolve();

            expect(plugin.vss.rebuildLocalIndex).toHaveBeenCalledTimes(1);
            expect(plugin.vss.refreshLocalIndex).not.toHaveBeenCalled();
            expect(manager.getActivePreparationStatus()).toMatchObject({
                action: 'rebuild',
                message: 'Checking notes',
            });

            onProgress?.({ phase: 'writing', filesDone: 1, filesTotal: 2 });

            expect(manager.getActivePreparationStatus()).toMatchObject({
                action: 'rebuild',
                phase: 'writing',
                message: 'Saving memory 1/2',
            });

            resolveRebuild(summary);
            await expect(first).resolves.toMatchObject({ ok: true, partial: false, summary });
            await expect(second).resolves.toMatchObject({ ok: true, partial: false, summary });
            expect(manager.getActivePreparationStatus()).toBeNull();
        } finally {
            if (originalDocument) {
                Object.defineProperty(globalThis, 'document', originalDocument);
            } else {
                delete (globalThis as { document?: Document }).document;
            }
        }
    });

    it('does not reuse an active refresh run for a rebuild request', async () => {
        const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
        Object.defineProperty(globalThis, 'document', {
            configurable: true,
            value: installObsidianDocumentHelpers({
                createDocumentFragment: jest.fn(() => createMockDomElement()),
            }),
        });
        const plugin = createPlugin(createPlan({
            reason: 'changed-notes',
            action: 'refresh',
            requiresApproval: true,
        }));
        let resolveRefresh: (summary: Awaited<ReturnType<typeof plugin.vss.refreshLocalIndex>>) => void = () => undefined;
        const refreshSummary = createOperationSummary({ updated: 1 });
        plugin.vss.refreshLocalIndex.mockImplementation(async () => new Promise((resolve) => {
            resolveRefresh = resolve;
        }));
        const manager = createManager(plugin);

        try {
            const refresh = manager.prepareMemory(createPlan({ reason: 'changed-notes', action: 'refresh' }));
            await Promise.resolve();

            const rebuild = manager.prepareMemory(createPlan({ reason: 'settings-changed', action: 'rebuild' }));

            await expect(rebuild).resolves.toMatchObject({
                ok: false,
                partial: false,
                message: 'A Memory action is already running.',
            });
            expect(plugin.vss.refreshLocalIndex).toHaveBeenCalledTimes(1);
            expect(plugin.vss.rebuildLocalIndex).not.toHaveBeenCalled();

            resolveRefresh(refreshSummary);
            await expect(refresh).resolves.toMatchObject({ ok: true, partial: false, summary: refreshSummary });
            expect(manager.getActivePreparationStatus()).toBeNull();
        } finally {
            if (originalDocument) {
                Object.defineProperty(globalThis, 'document', originalDocument);
            } else {
                delete (globalThis as { document?: Document }).document;
            }
        }
    });

    it('does not reuse a stopped lifecycle preparation after auto maintenance restarts', async () => {
        const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
        const documentMock = {
            createDocumentFragment: jest.fn(() => createMockDomElement()),
            addEventListener: jest.fn(),
            removeEventListener: jest.fn(),
        };
        Object.defineProperty(globalThis, 'document', {
            configurable: true,
            value: installObsidianDocumentHelpers(documentMock),
        });
        const plugin = createPlugin(createPlan({
            reason: 'changed-notes',
            action: 'refresh',
            requiresApproval: true,
        }));
        let resolveFirstRefresh: (summary: Awaited<ReturnType<typeof plugin.vss.refreshLocalIndex>>) => void = () => undefined;
        let resolveSecondRefresh: (summary: Awaited<ReturnType<typeof plugin.vss.refreshLocalIndex>>) => void = () => undefined;
        const secondSummary = createOperationSummary({ updated: 2 });
        plugin.vss.refreshLocalIndex
            .mockImplementationOnce(async () => new Promise((resolve) => {
                resolveFirstRefresh = resolve;
            }))
            .mockImplementationOnce(async () => new Promise((resolve) => {
                resolveSecondRefresh = resolve;
            }));
        const manager = createManager(plugin);

        try {
            manager.startAutoMaintenance();
            const first = manager.prepareMemory(createPlan({ reason: 'changed-notes', action: 'refresh' }));
            await Promise.resolve();

            expect(manager.getActivePreparationStatus()).toMatchObject({
                action: 'refresh',
                message: 'Checking notes',
            });

            manager.stopAutoMaintenance();
            expect(manager.getActivePreparationStatus()).toBeNull();

            manager.startAutoMaintenance();
            const second = manager.prepareMemory(createPlan({ reason: 'changed-notes', action: 'refresh' }));
            await Promise.resolve();

            expect(plugin.vss.refreshLocalIndex).toHaveBeenCalledTimes(2);
            expect(manager.getActivePreparationStatus()).toMatchObject({
                action: 'refresh',
                message: 'Checking notes',
            });

            resolveFirstRefresh(createOperationSummary({ updated: 1 }));
            await expect(first).resolves.toMatchObject({ ok: false, partial: false });
            expect(manager.getActivePreparationStatus()).toMatchObject({
                action: 'refresh',
                message: 'Checking notes',
            });

            resolveSecondRefresh(secondSummary);
            await expect(second).resolves.toMatchObject({ ok: true, partial: false, summary: secondSummary });
            expect(manager.getActivePreparationStatus()).toBeNull();
        } finally {
            manager.stopAutoMaintenance();
            if (originalDocument) {
                Object.defineProperty(globalThis, 'document', originalDocument);
            } else {
                delete (globalThis as { document?: Document }).document;
            }
        }
    });

    it('does not show completion UI or schedule follow-up work after stop during prepare', async () => {
        const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
        Object.defineProperty(globalThis, 'document', {
            configurable: true,
            value: installObsidianDocumentHelpers({
                createDocumentFragment: jest.fn(() => createMockDomElement()),
            }),
        });
        const plugin = createPlugin(createPlan({
            reason: 'first-use',
            action: 'rebuild',
            requiresApproval: true,
        }));
        let resolveRebuild: (summary: Awaited<ReturnType<typeof plugin.vss.rebuildLocalIndex>>) => void = () => undefined;
        plugin.vss.rebuildLocalIndex.mockImplementation(async () => new Promise((resolve) => {
            resolveRebuild = resolve;
        }));
        const manager = createManager(plugin);

        try {
            const preparing = manager.prepareMemory(createPlan({ reason: 'first-use', action: 'rebuild' }));
            await Promise.resolve();
            manager.stopAutoMaintenance();
            expect(manager.getActivePreparationStatus()).toBeNull();
            resolveRebuild(createOperationSummary({
                updated: 1,
            }));
            const result = await preparing;

            expect(result.ok).toBe(false);
            expect(mockNoticeMessages).not.toContain('Memory is ready. Your notes were not changed.');
        } finally {
            if (originalDocument) {
                Object.defineProperty(globalThis, 'document', originalDocument);
            } else {
                delete (globalThis as { document?: Document }).document;
            }
        }
    });

    it('allows a new preparation after a previous one threw an error', async () => {
        const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
        Object.defineProperty(globalThis, 'document', {
            configurable: true,
            value: installObsidianDocumentHelpers({
                createDocumentFragment: jest.fn(() => createMockDomElement()),
            }),
        });
        const plugin = createPlugin(createPlan({
            reason: 'first-use',
            action: 'rebuild',
            requiresApproval: true,
        }));
        let callCount = 0;
        plugin.vss.rebuildLocalIndex.mockImplementation(async () => {
            callCount += 1;
            if (callCount === 1) throw new Error('transient embedding failure');
            return createOperationSummary({ updated: 5 });
        });
        const manager = createManager(plugin);

        try {
            const firstResult = await manager.prepareMemory(createPlan({ reason: 'first-use', action: 'rebuild' }));
            expect(firstResult.ok).toBe(false);
            expect(manager.getActivePreparationStatus()).toBeNull();

            const secondResult = await manager.prepareMemory(createPlan({ reason: 'changed-notes', action: 'rebuild' }));
            expect(secondResult.ok).toBe(true);
            expect(plugin.vss.rebuildLocalIndex).toHaveBeenCalledTimes(2);
            expect(manager.getActivePreparationStatus()).toBeNull();
        } finally {
            if (originalDocument) {
                Object.defineProperty(globalThis, 'document', originalDocument);
            } else {
                delete (globalThis as { document?: Document }).document;
            }
        }
    });
});

describe('MemoryApprovalModal', () => {
    it('shows chat approval buttons and resolves the primary action', () => {
        const decisions: string[] = [];
        const modal = new MemoryApprovalModal(
            createPlugin(createPlan()) as unknown as ConstructorParameters<typeof MemoryApprovalModal>[0],
            createPlan({ reason: 'first-use', action: 'rebuild', requiresApproval: true }),
            (decision) => decisions.push(decision),
        );

        modal.onOpen();

        const buttonLabels = mockSettingGroups.flatMap((group) => group.map((button) => button.text));
        expect(buttonLabels).toEqual(['Prepare memory', 'Answer now', 'Cancel']);
        mockSettingGroups[0][0].click?.();
        expect(decisions).toEqual(['use-memory']);
    });

    it('omits Answer now for command approval and resolves close as cancel', () => {
        const decisions: string[] = [];
        const modal = new MemoryApprovalModal(
            createPlugin(createPlan()) as unknown as ConstructorParameters<typeof MemoryApprovalModal>[0],
            createPlan({ reason: 'changed-notes', action: 'refresh', requiresApproval: true }),
            (decision) => decisions.push(decision),
            'command',
        );

        modal.onOpen();

        const buttonLabels = mockSettingGroups.flatMap((group) => group.map((button) => button.text));
        expect(buttonLabels).toEqual(['Update memory', 'Cancel']);
        modal.onClose();
        expect(decisions).toEqual(['cancel']);
    });
});

describe('Memory product language', () => {
    it('keeps approval copy focused on user-facing memory language', () => {
        const plan = createPlan({ reason: 'first-use', action: 'rebuild', requiresApproval: true });
        const chatCopy = getMemoryApprovalCopy(plan);
        const commandCopy = getMemoryApprovalCopy(plan, 'command');
        const visibleCopy = [
            chatCopy.title,
            chatCopy.primaryAction,
            chatCopy.secondaryAction,
            chatCopy.cancelAction,
            commandCopy.primaryAction,
            ...MEMORY_APPROVAL_SECTIONS.flatMap((section) => [section.title, section.body]),
        ].join(' ');

        for (const term of MEMORY_USER_FORBIDDEN_TERMS) {
            expect(visibleCopy.toLowerCase()).not.toContain(term.toLowerCase());
        }
        expect(visibleCopy).toContain('Your notes will not be changed or deleted.');
        expect(visibleCopy).toContain('your question may be sent to your configured AI provider to search Memory');
        expect(visibleCopy).toContain('This does not send all note text.');
        expect(visibleCopy).toContain('AI credits or API calls');
        expect(chatCopy.primaryAction).toBe('Prepare memory');
        expect(chatCopy.secondaryAction).toBe('Answer now');
        expect(commandCopy.primaryAction).toBe('Prepare memory');
        expect(commandCopy.secondaryAction).toBe('Not now');
    });

    it('uses Update memory for refresh approval paths', () => {
        const copy = getMemoryApprovalCopy(createPlan({
            reason: 'changed-notes',
            action: 'refresh',
            requiresApproval: true,
        }));

        expect(copy.title).toBe('Update memory before answering?');
        expect(copy.primaryAction).toBe('Update memory');
        expect(copy.secondaryAction).toBe('Answer now');
    });
});
