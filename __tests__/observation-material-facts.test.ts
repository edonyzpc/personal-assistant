import { describe, expect, it } from '@jest/globals';
import type { PaAgentMessage } from '../src/ai-services/chat-types';
import { latestObservationMaterialOverlap } from '../src/ai-services/observation-material-facts';

type ToolResultMessage = Extract<PaAgentMessage, { role: 'toolResult' }>;

const HASH_A = 'a'.repeat(40);
const HASH_B = 'b'.repeat(40);

function assistant(id: string): PaAgentMessage {
    return { role: 'assistant', id, content: [], timestamp: 1 };
}

function readResult(
    id: string,
    path: string,
    contentHash: string,
    startOffset: number,
    endOffset: number,
    options: { isError?: boolean; includeInNextPrompt?: boolean; hidden?: boolean; contract?: boolean } = {},
): ToolResultMessage {
    return {
        role: 'toolResult',
        id,
        toolCallId: `call-${id}`,
        toolName: 'read_note',
        isError: options.isError ?? false,
        timestamp: 1,
        content: {
            promptText: JSON.stringify({ tool: 'read_note', status: 'ok', observation: { path, text: 'SECRET_NOTE_TEXT' } }),
            includeInNextPrompt: options.includeInNextPrompt ?? !options.hidden,
            metadata: options.contract === false ? {} : {
                ...(options.hidden ? { pageletPromptProjectionHidden: true } : {}),
                vaultObservationContractVersion: 1,
                vaultObservationEvidence: {
                    schemaVersion: 1,
                    observationId: `obs-${id}`,
                    tool: 'read_note',
                    fingerprint: { algorithm: 'sha1', canonicalizationVersion: 1 },
                    scope: { allowedPaths: [path], excludedPaths: [] },
                    coverage: { complete: true, truncated: false, endOfPart: true },
                    items: [{
                        kind: 'read-result',
                        outputDigest: HASH_B,
                        path,
                        contentHash,
                        part: 'body',
                        range: { startLine: 1, endLine: 1, startOffset, endOffset, partialLine: false },
                    }],
                },
            },
        },
    };
}

function snippetResult(
    id: string,
    items: ReadonlyArray<{ path: string; contentHash: string; startOffset: number; endOffset: number }>,
    mode: 'quotes' | 'locations' = 'quotes',
): ToolResultMessage {
    return {
        role: 'toolResult',
        id,
        toolCallId: `call-${id}`,
        toolName: 'search_vault_snippets',
        isError: false,
        timestamp: 1,
        content: {
            promptText: JSON.stringify({ tool: 'search_vault_snippets', status: 'ok', observation: {
                mode: mode === 'quotes' ? mode : undefined,
                matches: items.map(({ path, contentHash, startOffset, endOffset }) => ({
                    path, sourceVersion: contentHash, part: 'body', range: { startOffset, endOffset: startOffset + 1 },
                    quotes: mode === 'quotes' ? [{ text: 'quoted sentence', part: 'body', range: { startOffset, endOffset } }] : undefined,
                })),
            } }),
            includeInNextPrompt: true,
            metadata: {
                vaultObservationContractVersion: 1,
                vaultObservationEvidence: {
                    schemaVersion: 1,
                    observationId: `obs-${id}`,
                    tool: 'search_vault_snippets',
                    fingerprint: { algorithm: 'sha1', canonicalizationVersion: 1 },
                    scope: { allowedPaths: items.map(item => item.path), excludedPaths: [] },
                    items: items.map((item, index) => ({
                        kind: 'snippet-match',
                        index,
                        outputDigest: HASH_B,
                        path: item.path,
                        contentHash: item.contentHash,
                        part: 'body',
                        range: {
                            startOffset: item.startOffset,
                            endOffset: item.startOffset + 1,
                            startLine: 1,
                            endLine: 1,
                            startColumn: 1,
                            endColumn: 2,
                        },
                    })),
                },
            },
        },
    };
}

describe('latest observation material overlap', () => {
    it('counts an identical latest-batch range as repeated', () => {
        const overlap = latestObservationMaterialOverlap([
            assistant('a1'),
            readResult('r1', 'notes/a.md', HASH_A, 0, 100),
            assistant('a2'),
            readResult('r2', 'notes/a.md', HASH_A, 0, 100),
        ]);
        expect(overlap).toEqual({ repeated: 1, firstSeen: 0 });
    });

    it('keeps a mixed batch and a new range or version first-seen', () => {
        const overlap = latestObservationMaterialOverlap([
            assistant('a1'),
            readResult('r1', 'notes/a.md', HASH_A, 0, 100),
            assistant('a2'),
            snippetResult('s1', [
                { path: 'notes/a.md', contentHash: HASH_A, startOffset: 0, endOffset: 100 },
                { path: 'notes/a.md', contentHash: HASH_A, startOffset: 200, endOffset: 300 },
                { path: 'notes/a.md', contentHash: HASH_B, startOffset: 0, endOffset: 100 },
            ]),
        ]);
        expect(overlap).toEqual({ repeated: 1, firstSeen: 2 });
    });

    it('uses the exact range identity across read and snippet tools', () => {
        const repeated = latestObservationMaterialOverlap([
            assistant('a1'),
            readResult('r1', 'notes/a.md', HASH_A, 0, 100),
            assistant('a2'),
            snippetResult('s1', [{ path: 'notes/a.md', contentHash: HASH_A, startOffset: 0, endOffset: 100 }]),
        ]);
        expect(repeated).toEqual({ repeated: 1, firstSeen: 0 });

        const partial = latestObservationMaterialOverlap([
            assistant('a1'),
            readResult('r1', 'notes/a.md', HASH_A, 0, 100),
            assistant('a2'),
            snippetResult('s1', [{ path: 'notes/a.md', contentHash: HASH_A, startOffset: 50, endOffset: 100 }]),
        ]);
        expect(partial).toBeUndefined();
    });

    it('does not count a first-match location as a previously seen quote', () => {
        const match = { path: 'notes/a.md', contentHash: HASH_A, startOffset: 0, endOffset: 1 };
        expect(latestObservationMaterialOverlap([
            assistant('a1'), snippetResult('s1', [match], 'locations'),
            assistant('a2'), snippetResult('s2', [match]),
        ])).toBeUndefined();
    });

    it('counts duplicate identities inside one latest batch as repeated', () => {
        const overlap = latestObservationMaterialOverlap([
            assistant('a1'),
            snippetResult('s1', [
                { path: 'notes/a.md', contentHash: HASH_A, startOffset: 0, endOffset: 10 },
                { path: 'notes/a.md', contentHash: HASH_A, startOffset: 0, endOffset: 10 },
            ]),
        ]);
        expect(overlap).toEqual({ repeated: 1, firstSeen: 1 });
    });

    it('ignores failures, hidden, non-contract and unreliable identities', () => {
        const overlap = latestObservationMaterialOverlap([
            assistant('a1'),
            readResult('r1', 'notes/a.md', HASH_A, 0, 100),
            assistant('a2'),
            readResult('e1', 'notes/a.md', HASH_A, 0, 100, { isError: true }),
            readResult('e2', 'notes/a.md', HASH_A, 0, 100, { includeInNextPrompt: false }),
            readResult('e3', 'notes/a.md', HASH_A, 0, 100, { hidden: true }),
            readResult('e4', 'notes/a.md', HASH_A, 0, 100, { contract: false }),
        ]);
        expect(overlap).toBeUndefined();
    });

    it('returns no overlap when the latest turn has no tool batch', () => {
        const overlap = latestObservationMaterialOverlap([
            assistant('a1'),
            readResult('r1', 'notes/a.md', HASH_A, 0, 100),
            assistant('a2'),
        ]);
        expect(overlap).toBeUndefined();
    });
});
