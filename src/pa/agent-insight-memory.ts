import { parseInputLineage, type InputDependency } from "../ai-services/input-lineage";
import { splitCharPhraseRuns } from "../vss/lexical-normalizer";
import type { MemoryControlCenterAuthority } from "./memory-control-center";
import type {
    GovernedMemoryClaim,
    MemoryClaimRevision,
    MemoryPendingOperation,
    MemorySuppressionMarker,
} from "./memory-governance-persistence";
import { isRecord, stableHash } from "./helpers";

export const AGENT_INSIGHT_REVISION_RULE = "pa-agent-insight-v1";
export const AGENT_INSIGHT_CONTEXT_MAX_CHARS = 2_000;
export const AGENT_INSIGHT_MAX_CANDIDATES = 3;
const MAX_TEXT_CHARS = 480;
const MAX_DEPENDENCIES = 128;
const MENTION_TOKEN_PATTERN = /PA-insight:([A-Za-z0-9_-]+)/g;
const PARENTHESIZED_MENTION_PATTERN = /（\s*(PA-insight:[\w-]+)\s*）|\(\s*(PA-insight:[\w-]+)\s*\)/g;

export interface AgentInsightEvidenceIdentity {
    conversationId: string;
    messageId: string;
    role: "user" | "assistant" | "unclassified";
    contentHash: string;
    turnIndex: number;
    observedAt: string;
    hostKind: string;
}

export interface AgentInsightRevision {
    version: 1;
    subject: string;
    conclusion: string;
    applicability: string;
    evidence: AgentInsightEvidenceIdentity[];
    dependencies: InputDependency[];
    sourceRevisions?: Array<{
        kind: "vault";
        path: string;
        mtime: number;
        size: number;
        contentHash: string;
    }>;
    runId: string;
    callId: string;
    proposedAt: string;
    authorityOrigin: "pa_inference" | "explicit_user" | "user_correction";
    correction?: {
        origin: "chat_user_message" | "panel_user_edit";
        observedAt: string;
        runId?: string;
        userMessageId?: string;
        userPromptHash?: string;
    };
}

export interface AgentInsightSelectionInput {
    prompt: string;
    vaultScopeKey: string;
    claims: readonly GovernedMemoryClaim[];
    revisions: readonly MemoryClaimRevision[];
    suppressionMarkers: readonly MemorySuppressionMarker[];
    pendingOperations: readonly MemoryPendingOperation[];
    isDependencyAllowed: (dependency: InputDependency) => boolean;
    /** Retained local history lookup; undefined means availability is unknown. */
    isEvidenceSourceAvailable?(conversationId: string): boolean | undefined;
}

export interface AgentInsightSelection {
    context: string;
    selected: Array<{ claimId: string; revisionId: string; mentionId: string }>;
}

export interface AgentInsightMentionBinding {
    text: string;
    mentions: Array<{ claimId: string; revisionId: string }>;
}

function boundedText(value: unknown): string | null {
    if (typeof value !== "string") return null;
    const trimmed = value.trim().replace(/\s+/g, " ");
    if (!trimmed || trimmed.length > MAX_TEXT_CHARS) return null;
    return trimmed;
}

function boundedId(value: unknown): string | null {
    return typeof value === "string" && value.trim() && value.length <= 256
        ? value.trim() : null;
}

function parseEvidence(value: unknown): AgentInsightEvidenceIdentity | null {
    if (!isRecord(value)) return null;
    const conversationId = boundedId(value.conversationId);
    const messageId = boundedId(value.messageId);
    const contentHash = typeof value.contentHash === "string"
        && /^[a-f0-9]{8,64}$/.test(value.contentHash)
        ? value.contentHash : null;
    const role = value.role === "user" || value.role === "assistant" || value.role === "unclassified"
        ? value.role : null;
    const observedAt = boundedId(value.observedAt);
    if (!conversationId || !messageId || !contentHash || !role || !observedAt
        || !Number.isSafeInteger(value.turnIndex) || (value.turnIndex as number) < 0
        || typeof value.hostKind !== "string" || !value.hostKind.trim()) return null;
    return {
        conversationId, messageId, role, contentHash,
        turnIndex: value.turnIndex as number, observedAt, hostKind: value.hostKind,
    };
}

function parseDependency(value: unknown): InputDependency | null {
    const parsed = parseInputLineage({ schemaVersion: 1, completeness: "complete", dependencies: [value] });
    return parsed?.dependencies[0] ?? null;
}

export function parseAgentInsightRevision(value: unknown): AgentInsightRevision | null {
    if (!isRecord(value) || value.version !== 1) return null;
    const subject = boundedText(value.subject);
    const conclusion = boundedText(value.conclusion);
    const applicability = boundedText(value.applicability);
    const runId = boundedId(value.runId);
    const callId = boundedId(value.callId);
    const proposedAt = boundedId(value.proposedAt);
    if (!subject || !conclusion || !applicability || !runId || !callId || !proposedAt) return null;
    if (!Array.isArray(value.evidence) || value.evidence.length === 0) return null;
    const evidence = value.evidence.map(parseEvidence);
    if (evidence.some(entry => entry === null)) return null;
    if (!Array.isArray(value.dependencies) || value.dependencies.length === 0
        || value.dependencies.length > MAX_DEPENDENCIES) return null;
    const dependencies = value.dependencies.map(parseDependency);
    if (dependencies.some(entry => entry === null)) return null;
    let sourceRevisions: AgentInsightRevision["sourceRevisions"];
    if (value.sourceRevisions !== undefined) {
        if (!Array.isArray(value.sourceRevisions)) return null;
        const parsedRevisions = value.sourceRevisions.map(entry => {
            if (!isRecord(entry) || entry.kind !== "vault") return null;
            const path = boundedId(entry.path);
            if (!path || !Number.isFinite(entry.mtime) || !Number.isFinite(entry.size)
                || (entry.size as number) < 0 || typeof entry.contentHash !== "string"
                || !/^[a-f0-9]{8,128}$/.test(entry.contentHash)) return null;
            return {
                kind: "vault" as const, path,
                mtime: entry.mtime as number,
                size: entry.size as number,
                contentHash: entry.contentHash,
            };
        });
        if (parsedRevisions.some(entry => entry === null)) return null;
        sourceRevisions = parsedRevisions as NonNullable<AgentInsightRevision["sourceRevisions"]>;
    }
    if (value.authorityOrigin !== "pa_inference" && value.authorityOrigin !== "explicit_user"
        && value.authorityOrigin !== "user_correction") return null;
    let correction: AgentInsightRevision["correction"];
    if (value.correction !== undefined) {
        if (!isRecord(value.correction)) return null;
        const correctionRecord = value.correction as Record<string, unknown>;
        if (correctionRecord.origin !== "chat_user_message"
            && correctionRecord.origin !== "panel_user_edit") return null;
        const observedAt = boundedId(correctionRecord.observedAt);
        const correctionRunId = correctionRecord.runId === undefined
            ? undefined : boundedId(correctionRecord.runId);
        const userMessageId = correctionRecord.userMessageId === undefined
            ? undefined : boundedId(correctionRecord.userMessageId);
        const userPromptHash = correctionRecord.userPromptHash === undefined
            ? undefined : boundedId(correctionRecord.userPromptHash);
        if (!observedAt || (correctionRecord.runId !== undefined && !correctionRunId)
            || (correctionRecord.userMessageId !== undefined && !userMessageId)
            || (correctionRecord.userPromptHash !== undefined && !userPromptHash)) return null;
        correction = {
            origin: correctionRecord.origin, observedAt,
            ...(correctionRunId ? { runId: correctionRunId } : {}),
            ...(userMessageId ? { userMessageId } : {}),
            ...(userPromptHash ? { userPromptHash } : {}),
        };
    }
    return {
        version: 1, subject, conclusion, applicability,
        evidence: evidence as AgentInsightEvidenceIdentity[],
        dependencies: dependencies as InputDependency[],
        ...(sourceRevisions ? { sourceRevisions } : {}),
        runId, callId, proposedAt,
        authorityOrigin: value.authorityOrigin,
        ...(correction ? { correction } : {}),
    };
}

export function cloneAgentInsightRevision(value: AgentInsightRevision): AgentInsightRevision {
    return JSON.parse(JSON.stringify(value)) as AgentInsightRevision;
}

export function agentInsightSummary(value: AgentInsightRevision): string {
    return value.conclusion;
}

export function agentInsightSourceFingerprint(value: AgentInsightRevision): string {
    return agentInsightEvidenceSetFingerprint(value.evidence);
}

/**
 * Stable identity of the retained evidence messages/versions consumed by an
 * insight. Invocation ids (run/call) and the aggregate request lineage stay out
 * so the same original evidence keeps one Forget/admission identity across runs.
 */
export function agentInsightEvidenceSetFingerprint(
    evidence: ReadonlyArray<Pick<AgentInsightEvidenceIdentity,
        "conversationId" | "messageId" | "role" | "contentHash">>,
): string {
    return stableHash(JSON.stringify([
        AGENT_INSIGHT_REVISION_RULE,
        ...evidence
            .map(entry => [entry.conversationId, entry.messageId, entry.role, entry.contentHash])
            .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right))),
    ]));
}

/** True when a marker suppresses the effective revision for request use. */
export function agentInsightUseSuppressed(
    value: AgentInsightRevision,
    suppressionMarkers: readonly MemorySuppressionMarker[],
    vaultScopeKey: string,
): boolean {
    const fingerprint = agentInsightSourceFingerprint(value);
    return suppressionMarkers.some(marker => marker.partition.kind === "vault"
        && marker.partition.key === vaultScopeKey
        && marker.sourceFingerprintId === fingerprint
        && marker.ruleFingerprint === AGENT_INSIGHT_REVISION_RULE
        // A correction marker retires the superseded inference; it must not hide
        // the effective user correction that preserved the same evidence.
        && marker.reason !== "corrected");
}

export function agentInsightAdmissionKey(value: AgentInsightRevision, summary: string): string {
    return `agent-insight:${stableHash(JSON.stringify([
        value.runId, value.callId, summary, agentInsightSourceFingerprint(value),
    ]))}`;
}

export function agentInsightDependencyAllowed(
    value: AgentInsightRevision,
    isAllowed: (dependency: InputDependency) => boolean,
): boolean {
    return value.dependencies.every(dependency => {
        if (dependency.kind === "conversation" || dependency.kind === "user-text") return true;
        try { return isAllowed(dependency) === true; }
        catch { return false; }
    });
}

export function selectAgentInsights(input: AgentInsightSelectionInput): AgentInsightSelection {
    const revisions = new Map(input.revisions.map(revision => [revision.id, revision]));
    const counts = new Map<string, number>();
    for (const claim of input.claims) counts.set(claim.id, (counts.get(claim.id) ?? 0) + 1);
    const candidates = input.claims.flatMap(claim => {
        if (counts.get(claim.id) !== 1 || claim.lifecycle !== "active"
            || claim.memoryType !== "project_context" || claim.sensitivity !== "low"
            || claim.effect !== "future_answers" || !claim.activeRevisionId
            || claim.partition.kind !== "vault" || claim.partition.key !== input.vaultScopeKey) return [];
        const revision = revisions.get(claim.activeRevisionId);
        const insight = revision?.agentInsight;
        if (!revision || revision.claimId !== claim.id || !insight) return [];
        if (input.pendingOperations.some(operation => operation.claimId === claim.id
            && (operation.kind === "forget" || operation.state === "pending"))) return [];
        if (!agentInsightDependencyAllowed(insight, input.isDependencyAllowed)) return [];
        if (agentInsightUseSuppressed(insight, input.suppressionMarkers, input.vaultScopeKey)) return [];
        const score = agentInsightRelevance(insight, input.prompt);
        return score > 0 ? [{ claim, revision, insight, score }] : [];
    }).sort((left, right) => right.score - left.score
        || left.claim.id.localeCompare(right.claim.id))
        .slice(0, AGENT_INSIGHT_MAX_CANDIDATES);

    if (candidates.length === 0) return { context: "", selected: [] };
    const header = '<agent_insight_context context_only="true">\n'
        + "Use an observation only if it helps a concrete decision. If mentioned, add its exact mentionId once. Original messages with sourceAvailable=false are unavailable.\n";
    const footer = "\n</agent_insight_context>";
    const included: typeof candidates = [];
    let body = "";
    for (const candidate of candidates) {
        const record = {
            kind: "agent_insight",
            claimId: candidate.claim.id,
            revisionId: candidate.revision.id,
            mentionId: `PA-insight:${candidate.revision.id}`,
            authority: candidate.revision.authority satisfies MemoryControlCenterAuthority,
            subject: candidate.insight.subject,
            applicability: candidate.insight.applicability,
            conclusion: candidate.insight.conclusion,
            evidenceCount: candidate.insight.evidence.length,
            evidence: candidate.insight.evidence.map(entry => {
                const sourceAvailable = input.isEvidenceSourceAvailable?.(entry.conversationId);
                return {
                    conversationId: entry.conversationId,
                    messageId: entry.messageId,
                    role: entry.role,
                    observedAt: entry.observedAt,
                    ...(typeof sourceAvailable === "boolean" ? { sourceAvailable } : {}),
                };
            }),
        };
        const separator = body ? "\n" : "";
        const remaining = AGENT_INSIGHT_CONTEXT_MAX_CHARS - header.length - body.length - separator.length - footer.length;
        let line = JSON.stringify(record);
        // The linked Memory record retains every source. Fit a sample of
        // references before deciding whether the observation itself fits.
        while (line.length > remaining && record.evidence.length) {
            record.evidence.pop();
            line = JSON.stringify(record);
        }
        if (line.length > remaining) continue;
        body += separator + line;
        included.push(candidate);
    }
    const selected = included.map(candidate => ({
        claimId: candidate.claim.id,
        revisionId: candidate.revision.id,
        mentionId: `PA-insight:${candidate.revision.id}`,
    }));
    return { context: included.length > 0 ? `${header}${body}${footer}` : "", selected };
}

function agentInsightRelevance(insight: AgentInsightRevision, prompt: string): number {
    const query = normalizeText(prompt);
    if (!query) return 0;
    const fields = [insight.subject, insight.applicability, insight.conclusion]
        .map(normalizeText).filter(Boolean);
    const queryTerms = agentInsightQueryTerms(query);
    let score = 0;
    for (const field of fields) {
        if (field.includes(query)) score += 4;
        for (const term of queryTerms) {
            if (field.includes(term)) score += 1;
        }
    }
    return score;
}

/**
 * Space-free CJK prompts are not one whole-string term. Reuse the existing
 * char-phrase lexical support: Latin/other scripts contribute words, CJK runs
 * contribute grapheme bigrams (a single grapheme stays a term).
 */
export function agentInsightQueryTerms(value: string): string[] {
    const terms = new Set<string>();
    for (const run of lexicalQueryRuns(value)) {
        const normalized = run.value.normalize("NFC");
        if (run.isCjk) {
            const graphemes = [...normalized];
            if (graphemes.length === 1) {
                terms.add(graphemes[0]);
                continue;
            }
            for (let index = 0; index + 1 < graphemes.length; index += 1) {
                terms.add(graphemes[index] + graphemes[index + 1]);
            }
            continue;
        }
        for (const token of normalized.toLowerCase().split(LEXICAL_WORD_SPLIT)) {
            if (token.length >= 2) terms.add(token);
        }
    }
    return [...terms];
}

/** Score an explicit history lookup; later-event details may be absent from an earlier event. */
export function createConversationHistoryScorer(query: string): (text: string) => number {
    const normalizedQuery = normalizeText(query);
    const terms = agentInsightQueryTerms(normalizedQuery);
    const clues = [...new Set(normalizedQuery.split(/\s+/).filter(clue => clue.length >= 2))];
    return text => {
        const content = normalizeText(text);
        if (content.includes(normalizedQuery)) return Infinity;
        const matched = terms.filter(term => content.includes(term)).length;
        if (!matched) return 0;
        if (matched >= Math.ceil(terms.length / 2)) return matched;
        // Explicit, space-separated clues can identify the same project and activity
        // across events without matching most of the current event's CJK bigrams.
        return clues.filter(clue => content.includes(clue)).length >= 2 ? matched : 0;
    };
}

function lexicalQueryRuns(value: string): Array<{ isCjk: boolean; value: string }> {
    try {
        return splitCharPhraseRuns(value);
    } catch {
        return [{ isCjk: false, value }];
    }
}

const LEXICAL_WORD_SPLIT = /[\s,.;:!?()[\]{}'"“”‘’…\-—/\\|，。、；：！？（）【】《》]+/u;

function normalizeText(value: string): string {
    return value.trim().toLowerCase().replace(/\s+/g, " ");
}

export function bindAgentInsightMentions(
    deliveredText: string,
    allowed: ReadonlyArray<{ claimId: string; revisionId: string }>,
): AgentInsightMentionBinding {
    if (allowed.length === 0 || !deliveredText.includes("PA-insight:")) {
        return { text: deliveredText, mentions: [] };
    }
    const mentions = new Map<string, { claimId: string; revisionId: string }>();
    const text = deliveredText.split("\n").map(line => {
        if (!line.includes("PA-insight:")) return line;
        const unwrapped = line.replace(PARENTHESIZED_MENTION_PATTERN, "$1$2");
        return unwrapped.replace(MENTION_TOKEN_PATTERN, (_token, revisionId: string) => {
            const candidate = allowed.find(entry => entry.revisionId === revisionId);
            if (candidate) mentions.set(revisionId, { claimId: candidate.claimId, revisionId });
            return "";
        }).trimEnd();
    }).join("\n");
    return { text, mentions: [...mentions.values()] };
}
