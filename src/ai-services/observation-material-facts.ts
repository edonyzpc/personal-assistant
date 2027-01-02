import type { PaAgentMessage } from "./chat-types";
import type { VaultSnippetSearchOutput } from "./chat-tool-types";

type ToolResultMessage = Extract<PaAgentMessage, { role: "toolResult" }>;

export interface ObservationMaterialOverlap {
    /** Latest-batch material identities already seen earlier in this trace or explicitly reused. */
    readonly repeated: number;
    /** Latest-batch material identities seen for the first time in this trace. */
    readonly firstSeen: number;
}

/**
 * Content-free overlap counts for the latest tool batch of a projected trace.
 *
 * Only read_note and search_vault_snippets results with a real vault observation
 * contract contribute. A material identity is the exact path, content version,
 * part and start/end offset pair; a different range or version on the same note
 * is a different identity. An explicit reused_result counts as repeated even
 * when its original success was folded out of the prompt. No note text, path,
 * title or output digest leaves this function.
 */
export function latestObservationMaterialOverlap(
    transcript: readonly PaAgentMessage[],
): ObservationMaterialOverlap | undefined {
    let lastAssistantIndex = transcript.length - 1;
    while (lastAssistantIndex >= 0 && transcript[lastAssistantIndex]?.role !== "assistant") {
        lastAssistantIndex -= 1;
    }
    if (lastAssistantIndex < 0) return undefined;

    const seen = new Set<string>();
    for (let index = 0; index <= lastAssistantIndex; index += 1) {
        const message = transcript[index];
        if (message?.role !== "toolResult") continue;
        for (const identity of materialIdentities(message) ?? []) seen.add(identity);
    }

    let repeated = 0;
    let firstSeen = 0;
    for (let index = lastAssistantIndex + 1; index < transcript.length; index += 1) {
        const message = transcript[index];
        if (message?.role !== "toolResult") continue;
        const identities = materialIdentities(message);
        if (!identities) continue;
        const reused = isExplicitToolResultReuse(message);
        for (const identity of identities) {
            if (reused || seen.has(identity)) {
                repeated += 1;
            } else {
                firstSeen += 1;
            }
            seen.add(identity);
        }
    }
    return repeated > 0 ? { repeated, firstSeen } : undefined;
}

/** True for the three-field marker of a reused successful tool result. */
export function isExplicitToolResultReuse(message: ToolResultMessage): boolean {
    const metadata = message.content.metadata;
    return metadata?.outcome === "reused_result"
        && metadata.reason === "successful_result_reused"
        && metadata.reused === true;
}

/** The match range is only a locator. Each visible quote has its own part and range. */
export function visibleSnippetQuotes(promptText: string) {
    try {
        const { status, observation } = JSON.parse(promptText) as { status: string; observation: VaultSnippetSearchOutput };
        if (status !== "ok" || observation.mode !== "quotes") return [];
        return observation.matches.flatMap(({ path, sourceVersion, quotes }) =>
            (quotes ?? []).filter(quote => typeof quote.text === "string" && quote.text.length > 0)
                .map(({ part, range }) => ({ path, contentHash: sourceVersion, part, range })));
    } catch {
        return [];
    }
}

function materialIdentities(message: ToolResultMessage): string[] | undefined {
    const metadata = message.content.metadata;
    if (
        metadata?.vaultObservationContractVersion !== 1
        || message.isError
        || !message.content.includeInNextPrompt
        || message.content.promptText.length === 0
        || (message.toolName !== "read_note" && message.toolName !== "search_vault_snippets")
    ) return undefined;
    const evidence = metadata.vaultObservationEvidence;
    if (
        metadata.vaultObservationEvidenceInvalid === true
        || !isRecord(evidence)
        || evidence.schemaVersion !== 1
        || evidence.tool !== message.toolName
        || !Array.isArray(evidence.items)
    ) return undefined;
    const identities: string[] = [];
    const items = message.toolName === "search_vault_snippets"
        ? visibleSnippetQuotes(message.content.promptText) : evidence.items;
    for (const item of items) {
        if (!isRecord(item)) continue;
        const identity = rangeIdentity(item);
        if (identity) identities.push(identity);
    }
    return identities.length > 0 ? identities : undefined;
}

function rangeIdentity(item: Record<string, unknown>): string | undefined {
    const path = item.path;
    const contentHash = item.contentHash;
    const part = item.part;
    const range = item.range;
    if (
        typeof path !== "string" || path.length === 0
        || typeof contentHash !== "string" || contentHash.length === 0
        || typeof part !== "string" || part.length === 0
        || !isRecord(range)
    ) return undefined;
    const startOffset = range.startOffset;
    const endOffset = range.endOffset;
    if (
        !isOffset(startOffset)
        || !isOffset(endOffset)
        || endOffset <= startOffset
    ) return undefined;
    return `${path}\u0000${contentHash}\u0000${part}\u0000${startOffset}\u0000${endOffset}`;
}

function isOffset(value: unknown): value is number {
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
