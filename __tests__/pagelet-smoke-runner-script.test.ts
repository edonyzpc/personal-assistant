import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from '@jest/globals';

const runner = readFileSync(resolve(__dirname, '../scripts/pagelet-smoke-runner.js'), 'utf8');

async function settingsPreflight(settings: Record<string, unknown>, extraCommands: Record<string, unknown> = {}) {
    let report: { checks: Array<{ name: string; status: string }> } | undefined;
    const context = {
        app: {
            plugins: { plugins: { 'personal-assistant': { settings } } },
            vault: {
                getMarkdownFiles: () => [],
                adapter: { write: async (_path: string, content: string) => { report = JSON.parse(content); } },
            },
            commands: {
                commands: {
                    'personal-assistant:pa-pagelet:open-detail': {},
                    'personal-assistant:pa-pagelet:discover-connections': {},
                    ...extraCommands,
                },
                // This test covers the executable settings preflight. Real
                // Detail and Memory behavior are covered by the App smoke gate.
                executeCommandById: () => { throw new Error('End of settings preflight fixture.'); },
            },
        },
        console: { log: () => undefined, warn: () => undefined },
    };
    await runInNewContext(runner, context);
    return report!.checks;
}

describe('Pagelet smoke settings preflight', () => {
    it.each([true, false])('accepts the valid background choice %s and checks the explicit discovery command', async (enabled) => {
        const checks = await settingsPreflight({ pagelet: { enabled: true, backgroundDiscoveryEnabled: enabled } });
        expect(checks).toContainEqual(expect.objectContaining({
            name: 'Pagelet background preparation setting is readable', status: 'PASS',
        }));
        expect(checks).toContainEqual(expect.objectContaining({
            name: 'Command registered: pa-pagelet:discover-connections', status: 'PASS',
        }));
        expect(checks).toContainEqual(expect.objectContaining({
            name: 'Command registered: pa-pagelet:open-detail', status: 'PASS',
        }));
        expect(checks).toContainEqual(expect.objectContaining({
            name: 'Retired command absent: pa-pagelet:open-panel', status: 'PASS',
        }));
        expect(checks.filter((check) => check.name.startsWith('Retired setting absent:')
            || check.name.startsWith('Retired Pagelet setting absent:'))).toHaveLength(6);
        expect(checks.filter((check) => check.name.includes('setting absent:')).every((check) => check.status === 'PASS')).toBe(true);
    });

    it.each(['preloadEnabled', 'deepDiscoverEnabled', 'memoryAutoCheckBeforeChat', 'skillContextEnabled', 'enabledSkillIds', 'operationsAgentEnabled'])(
        'reports a resurrected %s setting even when its value is false', async (key) => {
            const pagelet = { enabled: true, backgroundDiscoveryEnabled: true };
            const settings = { pagelet };
            Object.assign(['preloadEnabled', 'deepDiscoverEnabled'].includes(key) ? pagelet : settings, { [key]: false });
            const checks = await settingsPreflight(settings);
            expect(checks).toContainEqual(expect.objectContaining({
                name: `${['preloadEnabled', 'deepDiscoverEnabled'].includes(key) ? 'Retired Pagelet' : 'Retired'} setting absent: ${key}`,
                status: 'FAIL',
            }));
        },
    );

    it.each([
        ['pa-pagelet:open-panel', false],
        ['pa-pagelet:open-panel', true],
        ['pa-pagelet:review-current', false],
        ['pa-pagelet:review-current', true],
        ['pa-pagelet:background-preparation-status', false],
        ['pa-pagelet:background-preparation-status', true],
    ] as const)('detects whether retired command %s remains registered: %s', async (id, registered) => {
        const checks = await settingsPreflight({ pagelet: { enabled: true, backgroundDiscoveryEnabled: true } },
            registered ? { [`personal-assistant:${id}`]: {} } : {});
        expect(checks).toContainEqual(expect.objectContaining({
            name: `Retired command absent: ${id}`,
            status: registered ? 'FAIL' : 'PASS',
        }));
    });
});

type D6Capability = unknown | (() => unknown);

async function runD6Fixture(options: {
    capability?: D6Capability;
    candidateError?: Error;
    saveError?: Error;
    detail?: 'reuse' | 'background' | 'wrong-note' | 'hidden' | 'blank' | 'empty' | 'checking';
} = {}) {
    let report: { checks: Array<{ name: string; status: string; detail?: string }> } | undefined;
    const originalSettings = {
        pagelet: { enabled: true, backgroundDiscoveryEnabled: true, petVisible: false },
        reviewQueue: { enabled: true, items: [{ id: 'existing', type: 'link_suggestion' }] },
        memoryGovernance: { records: [{ id: 'existing-memory', summary: 'Existing' }] },
        confirmedMemoryCount: 7,
        memoryAutoAcceptPaused: true,
    };
    const settings = JSON.parse(JSON.stringify(originalSettings));
    const createReviewQueueItem = jest.fn(async (input: { claim: string; metadata?: { memoryType?: string } }) => {
        if (options.candidateError) throw options.candidateError;
        if (input.metadata?.memoryType === 'preference') {
            settings.memoryGovernance.records.push({
                id: 'auto-memory',
                summary: input.claim,
                confirmationStrength: 'auto',
            });
            settings.confirmedMemoryCount += 1;
            return { ok: true, value: { status: 'applied' } };
        }
        return { ok: true, value: { status: 'suggested' } };
    });
    const saveSettings = jest.fn(async () => {
        if (options.saveError) throw options.saveError;
    });
    const plugin: Record<string, unknown> = { settings, createReviewQueueItem, saveSettings };
    if (options.capability !== undefined) {
        plugin.getMemoryGovernanceSmokeCapability = typeof options.capability === 'function'
            ? options.capability
            : () => options.capability;
    }
    const file = { path: 'notes/source.md', basename: 'source' };
    const sourceLeaf = { view: { getViewType: () => 'markdown', file }, detach: jest.fn() };
    const reused = options.detail === 'reuse' || options.detail === 'background';
    let readingReady = reused;
    let commandOpenedDetail = false;
    const readingBody = {
        innerText: options.detail === 'checking' ? '正在检查已有内容…'
            : options.detail === 'blank' ? '  ' : options.detail === 'empty' ? 'No discoveries' : 'Reading body',
        isConnected: true,
        getClientRects: () => options.detail === 'hidden' ? [] : [{}],
    };
    const selectorForState = options.detail === 'empty' || options.detail === 'checking'
        ? '.pa-pagelet-reading-empty-actions:not([hidden]) .pa-pagelet-reading-status'
        : '.pa-pagelet-reading-main .pa-pagelet-reading-content';
    const readingTab = {
        querySelector: (selector: string) => selector === selectorForState ? readingBody : null,
    };
    const openedDetailContent = {
        querySelector: (selector: string) => {
            if (!readingReady) return null;
            if (selector === '.pa-pagelet-tab--reading') return readingTab;
            return null;
        },
    };
    const openedDetailLeaf = {
        view: {
            getViewType: () => 'pa-pagelet-detail-view',
            getNoteAnchorPath: () => file.path,
            contentEl: openedDetailContent,
        },
        detach: jest.fn(),
    };
    const otherLeaf = {
        view: { ...openedDetailLeaf.view, getNoteAnchorPath: () => 'notes/other.md' },
        detach: jest.fn(),
    };
    const detailLeaves = reused ? [otherLeaf, openedDetailLeaf] : [otherLeaf];
    type Leaf = typeof sourceLeaf | typeof openedDetailLeaf;
    const workspace = {
        activeLeaf: sourceLeaf as Leaf,
        setActiveLeaf: (leaf: Leaf) => { workspace.activeLeaf = leaf; },
        getLeavesOfType: (type: string) => type === 'pa-pagelet-detail-view' ? detailLeaves.slice() : [],
    };
    const retiredCommandIds = new Set([
        'personal-assistant:pa-pagelet:open-panel',
        'personal-assistant:pa-pagelet:open-prepared-review',
        'personal-assistant:pa-pagelet:review-current',
        'personal-assistant:pa-pagelet:quick-review',
        'personal-assistant:pa-pagelet:quiet-recall',
        'personal-assistant:pa-pagelet:scope-recap',
        'personal-assistant:pa-pagelet:preload-status',
        'personal-assistant:pa-pagelet:background-preparation-status',
        'personal-assistant:pa-pagelet:clear-scope-recap-cache',
        'personal-assistant:pa-pagelet:weekly-review',
        'personal-assistant:pa-pagelet:periodic-summary',
    ]);
    const commands = new Proxy<Record<string, unknown>>({}, {
        get: (_target, key) => (retiredCommandIds.has(String(key)) ? undefined : {}),
    });
    const executeCommandById = jest.fn(async (commandId: string) => {
        if (commandId === 'personal-assistant:pa-pagelet:open-detail') {
            commandOpenedDetail = true;
            if (!reused) detailLeaves.push(openedDetailLeaf);
            if (options.detail === 'background') return;
            workspace.activeLeaf = options.detail === 'wrong-note' ? otherLeaf : openedDetailLeaf;
        }
    });
    let now = 0;
    const context = {
        app: {
            plugins: { plugins: { 'personal-assistant': plugin } },
            vault: {
                getMarkdownFiles: () => [file],
                adapter: { write: async (_path: string, content: string) => { report = JSON.parse(content); } },
            },
            workspace,
            commands: {
                commands,
                executeCommandById,
            },
        },
        document: { querySelector: () => null },
        Date: class extends Date { static now() { return now; } },
        setTimeout: (callback: () => void, ms: number) => {
            now += ms;
            if (commandOpenedDetail && !readingReady) readingReady = true;
            callback();
            return 0;
        },
        clearTimeout: () => undefined,
        console: { log: () => undefined, warn: () => undefined },
    };
    await runInNewContext(runner, context);
    return {
        report: report!,
        settings,
        originalSettings,
        createReviewQueueItem,
        saveSettings,
        executeCommandById,
        sourceLeaf,
        otherLeaf,
        openedDetailLeaf,
        workspace,
    };
}

describe('Pagelet smoke native Detail command', () => {
    it.each([undefined, 'empty', 'reuse'] as const)('checks the active note and preserves existing leaves (%s)', async (detail) => {
        const result = await runD6Fixture({ detail });
        expect(result.report.checks).toEqual(expect.arrayContaining([
            expect.objectContaining({
                name: "Open Detail activates the source note's native Detail", status: 'PASS',
                detail: detail === 'reuse' ? 'reused' : 'new',
            }),
            expect.objectContaining({
                name: 'Active Detail shows reading content or an empty state', status: 'PASS',
            }),
        ]));
        expect(result.report.checks.filter(check => check.status === 'FAIL')).toEqual([]);
        expect(result.openedDetailLeaf.detach).toHaveBeenCalledTimes(detail === 'reuse' ? 0 : 1);
        expect(result.sourceLeaf.detach).not.toHaveBeenCalled();
        expect(result.otherLeaf.detach).not.toHaveBeenCalled();
        expect(result.workspace.activeLeaf).toBe(result.sourceLeaf);
        expect(result.executeCommandById).toHaveBeenCalledTimes(1);
        expect(result.executeCommandById).toHaveBeenCalledWith('personal-assistant:pa-pagelet:open-detail');
        expect(result.createReviewQueueItem).not.toHaveBeenCalled();
        expect(result.saveSettings).not.toHaveBeenCalled();
    });

    it.each(['background', 'wrong-note', 'hidden', 'blank', 'checking'] as const)('rejects %s Detail evidence', async (detail) => {
        const result = await runD6Fixture({ detail });
        const name = detail === 'background' || detail === 'wrong-note'
            ? "Open Detail activates the source note's native Detail"
            : 'Active Detail shows reading content or an empty state';
        expect(result.report.checks).toContainEqual(expect.objectContaining({ name, status: 'FAIL' }));
        expect(result.otherLeaf.detach).not.toHaveBeenCalled();
        if (detail === 'background') expect(result.openedDetailLeaf.detach).not.toHaveBeenCalled();
    });
});

describe('Pagelet smoke D6 Memory safety capability', () => {
    it.each([
        ['missing', undefined],
        ['malformed', { schemaVersion: 1, mode: 'isolated_legacy_fixture' }],
        ['unknown version', { schemaVersion: 2, mode: 'isolated_legacy_fixture', reason: 'fixture' }],
        ['durable', { schemaVersion: 1, mode: 'blocked', reason: 'durable_governance' }],
        ['unknown', { schemaVersion: 1, mode: 'blocked', reason: 'bootstrap_unknown' }],
        ['failed', { schemaVersion: 1, mode: 'blocked', reason: 'bootstrap_failed' }],
    ])('blocks %s capability without mutating Memory', async (_label, capability) => {
        const result = await runD6Fixture({ capability });
        expect(result.report.checks).toContainEqual(expect.objectContaining({
            name: 'D6 Memory runtime probe', status: 'BLOCKED',
        }));
        expect(result.createReviewQueueItem).not.toHaveBeenCalled();
        expect(result.saveSettings).not.toHaveBeenCalled();
        expect(result.settings).toEqual(result.originalSettings);
    });

    it('blocks a throwing capability probe without mutating Memory', async () => {
        const result = await runD6Fixture({
            capability: () => { throw new Error('probe unavailable'); },
        });
        expect(result.report.checks).toContainEqual(expect.objectContaining({
            name: 'D6 Memory runtime probe', status: 'BLOCKED',
        }));
        expect(result.createReviewQueueItem).not.toHaveBeenCalled();
        expect(result.settings).toEqual(result.originalSettings);
    });

    it('runs only for an explicit isolated fixture and restores all changed settings', async () => {
        const result = await runD6Fixture({
            capability: { schemaVersion: 1, mode: 'isolated_legacy_fixture', reason: 'test_fixture' },
        });
        expect(result.report.checks).toEqual(expect.arrayContaining([
            expect.objectContaining({ name: 'D6 Level 2 auto-confirms eligible Memory candidates', status: 'PASS' }),
            expect.objectContaining({ name: 'D6 Level 2 keeps task constraints manual', status: 'PASS' }),
            expect.objectContaining({ name: 'D6 Memory runtime probe restored settings', status: 'PASS' }),
        ]));
        expect(result.createReviewQueueItem).toHaveBeenCalledTimes(2);
        expect(result.saveSettings).toHaveBeenCalledTimes(1);
        expect(result.settings).toEqual(result.originalSettings);
    });

    it('restores settings when candidate creation throws', async () => {
        const result = await runD6Fixture({
            capability: { schemaVersion: 1, mode: 'isolated_legacy_fixture', reason: 'test_fixture' },
            candidateError: new Error('candidate failed'),
        });
        expect(result.report.checks).toEqual(expect.arrayContaining([
            expect.objectContaining({ name: 'D6 Memory runtime probe', status: 'FAIL' }),
            expect.objectContaining({ name: 'D6 Memory runtime probe restored settings', status: 'PASS' }),
        ]));
        expect(result.settings).toEqual(result.originalSettings);
    });

    it('keeps in-memory settings restored when the final save fails', async () => {
        const result = await runD6Fixture({
            capability: { schemaVersion: 1, mode: 'isolated_legacy_fixture', reason: 'test_fixture' },
            saveError: new Error('save failed'),
        });
        expect(result.report.checks).toContainEqual(expect.objectContaining({
            name: 'D6 Memory runtime probe restored settings', status: 'FAIL',
        }));
        expect(result.settings).toEqual(result.originalSettings);
    });
});
