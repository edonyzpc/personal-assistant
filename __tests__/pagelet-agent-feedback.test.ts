import { describe, expect, it } from '@jest/globals';
import { CapabilityRegistry } from '../src/ai-services/capability-registry';
import type { PaAgentMessage } from '../src/ai-services/chat-types';
import { createProviderRequestScope } from '../src/ai-services/obsidian-fetch';
import {
    createDefaultPageletPrompt,
    createPageletNativeModel,
} from '../src/pagelet/agent/pagelet-native-model';

type ToolResultMessage = Extract<PaAgentMessage, { role: 'toolResult' }>;

const HASH_A = 'a'.repeat(40);

function assistant(id: string): PaAgentMessage {
    return { role: 'assistant', id, content: [], timestamp: 1 };
}

function readResult(
    id: string,
    startOffset: number,
    endOffset: number,
    text = 'SECRET_NOTE_TEXT',
): ToolResultMessage {
    const path = 'notes/a.md';
    return {
        role: 'toolResult',
        id,
        toolCallId: `call-${id}`,
        toolName: 'read_note',
        isError: false,
        timestamp: 1,
        content: {
            promptText: JSON.stringify({ tool: 'read_note', status: 'ok', observation: { path, text } }),
            includeInNextPrompt: true,
            metadata: {
                outcome: 'success',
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
                        outputDigest: HASH_A,
                        path,
                        contentHash: HASH_A,
                        part: 'body',
                        range: { startLine: 1, endLine: 1, startOffset, endOffset, partialLine: false },
                    }],
                },
            },
        },
    };
}

function providerPromptText(input: unknown): string {
    const promptValue = input as { toChatMessages?: () => Array<{ content?: unknown }> };
    return typeof promptValue?.toChatMessages === 'function'
        ? promptValue.toChatMessages().map(message => (
            typeof message.content === 'string' ? message.content : JSON.stringify(message.content)
        )).join('\n')
        : JSON.stringify(input);
}

async function promptFor(transcript: PaAgentMessage[]): Promise<string> {
    const captured: unknown[] = [];
    const model = createPageletNativeModel({
        registry: new CapabilityRegistry(),
        allowedToolNames: new Set(),
        providerRequestScope: createProviderRequestScope(),
        createPrompt: createDefaultPageletPrompt,
        bindVaultObservationProjection: () => ({
            prepare: async () => undefined,
            assertCurrent: () => undefined,
        }),
        createChatModel: async () => ({
            stream: async function* (input: unknown) {
                captured.push(input);
                yield { content: 'NO_INSIGHT' };
            },
            invoke: async () => ({ content: 'NO_INSIGHT' }),
        }),
    });
    for await (const chunk of model.stream({
        runId: 'pagelet-material-feedback',
        turnId: 'turn-2',
        turnIndex: 2,
        userInput: 'discover',
        transcript,
    })) {
        void chunk;
    }
    expect(captured).toHaveLength(1);
    return providerPromptText(captured[0]);
}

describe('Pagelet material feedback', () => {
    it('adds a short numeric overlap note without paths or note text', async () => {
        const prompt = await promptFor([
            assistant('a1'),
            readResult('r1', 0, 100),
            assistant('a2'),
            readResult('r2', 0, 100),
            readResult('r3', 200, 300),
        ]);
        const note = prompt.split('\n').find(line => line.includes('Read/snippet ranges')) ?? '';
        expect(note).toBe('Read/snippet ranges in the latest batch: 1 repeated or reused, 1 first-seen in this trace.');
        expect(note).not.toContain('notes/a.md');
        expect(note).not.toContain('SECRET_NOTE_TEXT');
    });

    it('adds no overlap note when the latest batch has no repeated material', async () => {
        const prompt = await promptFor([
            assistant('a1'),
            readResult('r1', 0, 100),
            assistant('a2'),
            readResult('r2', 200, 300),
        ]);
        expect(prompt).not.toContain('Read/snippet ranges');
    });

    it('counts a latest-batch explicit reuse whose original success was already folded', async () => {
        const original = readResult('folded', 0, 100);
        const reused: ToolResultMessage = {
            ...original,
            id: 'reused-folded',
            toolCallId: 'call-reused-folded',
            content: {
                ...original.content,
                metadata: {
                    ...original.content.metadata,
                    outcome: 'reused_result',
                    reason: 'successful_result_reused',
                    reused: true,
                    toolName: 'read_note',
                },
            },
        };
        const prompt = await promptFor([
            assistant('a1'),
            original,
            assistant('a2'),
            reused,
            readResult('new-range', 200, 300, 'NEW_RANGE_TEXT'),
        ]);
        const note = prompt.split('\n').find(line => line.includes('Read/snippet ranges')) ?? '';
        expect(note).toMatch(/1 repeated or reused/);
        expect(note).toMatch(/1 first-seen in this trace/);
        // Folding leaves exactly one copy of the original note text in the prompt.
        expect(prompt.split('SECRET_NOTE_TEXT').length - 1).toBe(1);
    });
});
