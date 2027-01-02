import { describe, expect, it } from '@jest/globals';
import type { PaAgentMessage } from '../src/ai-services/chat-types';
import { CapabilityRegistry } from '../src/ai-services/capability-registry';
import { createProviderRequestScope } from '../src/ai-services/obsidian-fetch';
import {
    createPageletNativeModel,
    type PageletNativePrompt,
} from '../src/pagelet/agent/pagelet-native-model';

type ToolResultMessage = Extract<PaAgentMessage, { role: 'toolResult' }>;

function sourceRecords(path: string) {
    return [{ kind: 'context-used' as const, dedupKey: path, path }];
}

function toolResult(
    id: string,
    toolName: string,
    promptText: string,
    sourcePath: string,
    metadata: Record<string, unknown>,
    includeInNextPrompt = true,
): ToolResultMessage {
    return {
        role: 'toolResult',
        id,
        toolCallId: `call-${id}`,
        toolName,
        isError: false,
        timestamp: 1,
        content: {
            promptText,
            includeInNextPrompt,
            sourceRecords: sourceRecords(sourcePath),
            metadata,
        },
    };
}

function occurrences(haystack: string, needle: string): number {
    return haystack.split(needle).length - 1;
}

function withResultFact(
    message: ToolResultMessage,
    resultFact: NonNullable<ToolResultMessage['content']['resultFact']>,
): ToolResultMessage {
    return { ...message, content: { ...message.content, resultFact } };
}

const identicalBody = 'notes/shared.md records IDENTICAL_EVIDENCE_BODY for the current finding.';
const otherSourceBody = 'notes/other-source.md records OTHER_SOURCE_BODY for the current finding.';
const otherBody = 'notes/shared.md records OTHER_BODY for the current finding.';
const filteredReuseBody = 'notes/filtered.md records FILTERED_REUSE_BODY for the current finding.';
const sameTextOtherSourceBody = 'notes/shared.md records SAME_TEXT_OTHER_SOURCE_BODY for the current finding.';
const sameTextDifferentEvidenceBody = 'notes/shared.md records SAME_TEXT_DIFFERENT_EVIDENCE_BODY for the current finding.';
const sameTextTwoSuccessBody = 'notes/shared.md records SAME_TEXT_TWO_SUCCESS_BODY for the current finding.';
const nonExplicitReuseBody = 'notes/shared.md records NON_EXPLICIT_REUSE_BODY for the current finding.';
const latestVisibleBody = 'notes/shared.md records LATEST_VISIBLE_BODY for the current finding.';
const latestVisibleFilteredBody = 'notes/shared.md records LATEST_VISIBLE_FILTERED_BODY for the current finding.';

function makeTranscript(): PaAgentMessage[] {
    return [
        // Same tool, same non-empty text, same evidence/source: the successful
        // result and its later reused_result are one observation for the model.
        toolResult('success-shared', 'read_note', identicalBody, 'notes/shared.md', {
            outcome: 'success',
        }),
        toolResult('reused-shared', 'read_note', identicalBody, 'notes/shared.md', {
            outcome: 'reused_result',
            reason: 'successful_result_reused',
            reused: true,
            toolName: 'read_note',
        }),
        // Different source and different body must survive any deduplication.
        toolResult('other-source', 'read_note', otherSourceBody, 'notes/other-source.md', {
            outcome: 'success',
        }),
        toolResult('other-body', 'read_note', otherBody, 'notes/shared.md', {
            outcome: 'success',
        }),
        // Different sources with identical text must remain separate observations.
        toolResult('same-text-source-a', 'read_note', sameTextOtherSourceBody, 'notes/same-text-a.md', {
            outcome: 'success',
        }),
        toolResult('same-text-source-b', 'read_note', sameTextOtherSourceBody, 'notes/same-text-b.md', {
            outcome: 'reused_result',
            reason: 'successful_result_reused',
            reused: true,
            toolName: 'read_note',
        }),
        // Different evidence with the same tool, source and text must remain separate.
        withResultFact(
            toolResult('different-evidence-a', 'read_note', sameTextDifferentEvidenceBody, 'notes/shared.md', {
                outcome: 'success',
            }),
            { kind: 'evidence', sourceRefs: ['notes/shared.md'] },
        ),
        withResultFact(
            toolResult('different-evidence-b', 'read_note', sameTextDifferentEvidenceBody, 'notes/shared.md', {
                outcome: 'reused_result',
                reason: 'successful_result_reused',
                reused: true,
                toolName: 'read_note',
            }),
            { kind: 'no_match', search: 'snippet' },
        ),
        // Two successful results without an explicit reuse are not folded.
        toolResult('two-success-a', 'read_note', sameTextTwoSuccessBody, 'notes/shared.md', {
            outcome: 'success',
        }),
        toolResult('two-success-b', 'read_note', sameTextTwoSuccessBody, 'notes/shared.md', {
            outcome: 'success',
        }),
        // A reused_result without the explicit successful-result marker is not folded.
        toolResult('non-explicit-a', 'read_note', nonExplicitReuseBody, 'notes/shared.md', {
            outcome: 'success',
        }),
        toolResult('non-explicit-b', 'read_note', nonExplicitReuseBody, 'notes/shared.md', {
            outcome: 'reused_result',
            reason: 'other_reuse',
            reused: true,
            toolName: 'read_note',
        }),
        // Folding keeps the latest visible complete item.
        toolResult('latest-visible-a', 'read_note', latestVisibleBody, 'notes/shared.md', {
            outcome: 'success',
        }),
        toolResult('latest-visible-b', 'read_note', latestVisibleBody, 'notes/shared.md', {
            outcome: 'reused_result',
            reason: 'successful_result_reused',
            reused: true,
            toolName: 'read_note',
        }),
        toolResult('latest-visible-c', 'read_note', latestVisibleBody, 'notes/shared.md', {
            outcome: 'success',
        }),
        // A filtered later duplicate does not remove the visible earlier one.
        toolResult('latest-visible-filtered-a', 'read_note', latestVisibleFilteredBody, 'notes/shared.md', {
            outcome: 'success',
        }),
        toolResult('latest-visible-filtered-b', 'read_note', latestVisibleFilteredBody, 'notes/shared.md', {
            outcome: 'reused_result',
            reason: 'successful_result_reused',
            reused: true,
            toolName: 'read_note',
        }, false),
        // The original is filtered out of the prompt, but its reused_result is
        // still eligible and must not be dropped by content-based deduplication.
        toolResult('filtered-original', 'read_note', filteredReuseBody, 'notes/filtered.md', {
            outcome: 'success',
        }, false),
        toolResult('reused-filtered', 'read_note', filteredReuseBody, 'notes/filtered.md', {
            outcome: 'reused_result',
            reason: 'successful_result_reused',
            reused: true,
            toolName: 'read_note',
        }),
    ];
}

async function collectToolObservations(): Promise<{
    observations: string;
    projected: PaAgentMessage[];
    transcriptBefore: PaAgentMessage[];
    transcriptAfter: PaAgentMessage[];
}> {
    const history = makeTranscript();
    const transcriptBefore = JSON.parse(JSON.stringify(history)) as PaAgentMessage[];
    const inputs: Array<Record<string, unknown>> = [];
    const model = createPageletNativeModel({
        registry: new CapabilityRegistry(),
        allowedToolNames: new Set(['read_note']),
        providerRequestScope: createProviderRequestScope(),
        createPrompt: () => ({ pipe: runnable => runnable }) as PageletNativePrompt,
        buildPromptInput: (input, context) => ({
            tool_observations: context.toolObservations,
            projected: input.transcript,
        }),
        createChatModel: async () => ({
            stream: async function* (input: unknown) {
                inputs.push(input as Record<string, unknown>);
                yield { content: 'observed' };
            },
            invoke: async () => ({ content: 'unused' }),
        }),
    });

    for await (const chunk of model.stream({
        runId: 'pagelet-prompt-reuse',
        turnId: 'turn-2',
        turnIndex: 2,
        userInput: 'discover',
        transcript: history,
    })) {
        void chunk;
    }

    expect(inputs).toHaveLength(1);
    return {
        observations: String(inputs[0]?.tool_observations ?? ''),
        projected: inputs[0]?.projected as PaAgentMessage[],
        transcriptBefore,
        transcriptAfter: history,
    };
}

describe('B-209 P1 Pagelet prompt reuse', () => {
    it('folds only exact explicit reuses and keeps the latest visible item', async () => {
        const {
            observations,
            projected,
            transcriptBefore,
            transcriptAfter,
        } = await collectToolObservations();
        const visibleIds = (text: string): string[] => projected
            .filter((message): message is ToolResultMessage => (
                message.role === 'toolResult' && message.content.promptText === text
            ))
            .map(message => message.id);

        // A success and its explicit reused_result are one observation, and the
        // latest item is the one actually left in the prompt.
        expect(occurrences(observations, identicalBody)).toBe(1);
        expect(visibleIds(identicalBody)).toEqual(['reused-shared']);

        // Different source, body or evidence must survive deduplication.
        expect(occurrences(observations, otherSourceBody)).toBe(1);
        expect(occurrences(observations, otherBody)).toBe(1);
        expect(occurrences(observations, sameTextOtherSourceBody)).toBe(2);
        expect(occurrences(observations, sameTextDifferentEvidenceBody)).toBe(2);

        // Without the explicit successful-result marker nothing is folded.
        expect(occurrences(observations, sameTextTwoSuccessBody)).toBe(2);
        expect(occurrences(observations, nonExplicitReuseBody)).toBe(2);

        // A filtered later duplicate neither replaces the visible item nor
        // loses its eligible reuse.
        expect(visibleIds(latestVisibleBody)).toEqual(['latest-visible-c']);
        expect(visibleIds(latestVisibleFilteredBody)).toEqual(['latest-visible-filtered-a']);
        expect(visibleIds(filteredReuseBody)).toEqual(['reused-filtered']);

        expect(transcriptAfter).toEqual(transcriptBefore);
    });
});
