import { throwIfAborted } from "./chat-utils";
import type { ChatToolContext, ChatToolDefinition, ChatToolResult } from "./chat-tool-types";
import type { InputLineage } from "./input-lineage";
import type { MemoryActionHostBinding } from "./memory-action-types";

export const AGENT_INSIGHT_TOOL_NAME = "manage_agent_insight" as const;

export interface AgentInsightEvidenceInput {
    conversationId: string;
    messageId: string;
    quote?: string;
    /** Host-resolved selector for the current user message; raw ids stay host-owned. */
    current?: boolean;
}

export interface AgentInsightToolInput {
    action: "propose" | "revise";
    subject: string;
    applicability: string;
    conclusion: string;
    evidence: AgentInsightEvidenceInput[];
    targetClaimId?: string;
    expectedRevisionId?: string;
    assessment?: "low" | "medium" | "high" | "prohibited" | "unknown";
    conflict?: "present" | "absent" | "unknown";
    userExpression?: string;
}

export interface AgentInsightToolResult {
    kind: "agent-insight-action";
    action: "propose" | "revise";
    status: "staged" | "applied" | "needs_confirmation" | "failed";
    finalization?: "host_verifies_after_completed_turn";
    reason?: string;
    proposalId?: string;
    claimId?: string;
    revisionId?: string;
    queueItemId?: string;
}

export interface AgentInsightStagePort {
    stage(input: {
        proposal: AgentInsightToolInput;
        binding: MemoryActionHostBinding;
        toolCallId: string;
        inputLineage?: InputLineage;
    }): Promise<AgentInsightToolResult>;
}

const TEXT_MAX_CHARS = 480;
const QUOTE_MAX_CHARS = 240;
const ID_MAX_CHARS = 256;
const USER_EXPRESSION_MAX_CHARS = 2000;
const MAX_EVIDENCE = 8;

export function createAgentInsightTool(): ChatToolDefinition<AgentInsightToolInput, AgentInsightToolResult> {
    return {
        name: AGENT_INSIGHT_TOOL_NAME,
        description: "Propose a reusable project observation while handling the current task, or revise it after a user correction. The host verifies retained evidence before saving.",
        plannerGuidance: [
            "When the available, retained evidence supports a reusable project observation with a concrete applicability condition, you can propose it while handling the task. Evidence from Chat can suffice on its own.",
            "State the subject, condition, and conclusion separately. Do not infer personality, identity, health, values, causation, standing user policy, or action authority.",
            "Every evidence item must name a message identity actually visible in this request. The host ignores citations it cannot verify.",
            "Cite the current user message with {\"current\":true} and an exact quote. Cite retained history only with the exact conversationId/messageId identities returned by search_conversations.",
            "For a proposal, assess the sensitivity and impact of storing and later using the observation within its stated scope. Report material contradictions in the evidence separately.",
            "When new independent evidence refines your own observation, propose its targetClaimId and expectedRevisionId together. Cite the evidence for the updated judgment.",
            "Use revise only for the user's factual correction. Identify the exact target claim and expected revision, and quote the correction from the current user prompt as userExpression. A one-off choice changes only the current answer.",
            "A staged result completes your part of the proposal or correction. Finish the user's task normally and apply their correction in your answer. The host checks and saves eligible changes after the completed turn is persisted. There is no same-turn save receipt to request or promise.",
            "This is context learning, not a tool, note, setting, or external-action permission. A failed or unavailable result must not change the answer.",
        ],
        inputSchema: {
            type: "object",
            properties: {
                action: { type: "string", enum: ["propose", "revise"] },
                subject: { type: "string", minLength: 1, maxLength: TEXT_MAX_CHARS },
                applicability: { type: "string", minLength: 1, maxLength: TEXT_MAX_CHARS },
                conclusion: { type: "string", minLength: 1, maxLength: TEXT_MAX_CHARS },
                evidence: {
                    type: "array",
                    items: {
                        type: "object",
                        properties: {
                            conversationId: { type: "string", maxLength: ID_MAX_CHARS },
                            messageId: { type: "string", maxLength: ID_MAX_CHARS },
                            quote: { type: "string", maxLength: QUOTE_MAX_CHARS },
                            current: { type: "boolean" },
                        },
                        required: [],
                        additionalProperties: false,
                    },
                },
                targetClaimId: { type: "string", maxLength: ID_MAX_CHARS },
                expectedRevisionId: { type: "string", maxLength: ID_MAX_CHARS },
                assessment: {
                    type: "string", enum: ["low", "medium", "high", "prohibited", "unknown"],
                    description: "For proposals, rate sensitivity and impact of saving and reusing the observation. Low covers ordinary, reversible project context within its scope. Medium affects task choice or behavior across scopes, or could materially mislead if stale. High covers sensitive matters such as personal identity, health, finances, relationships, or legal matters. Prohibited includes inferring a personal profile, psychological traits, or values. Use unknown if the sensitivity cannot be assessed. Confidence in a conclusion is a separate question.",
                },
                conflict: {
                    type: "string", enum: ["present", "absent", "unknown"],
                    description: "For proposals, use present when the available evidence materially contradicts the observation within its stated scope, absent when it is consistent, and unknown when a conflict cannot be assessed.",
                },
                userExpression: { type: "string", minLength: 1, maxLength: USER_EXPRESSION_MAX_CHARS },
            },
            required: ["action", "subject", "applicability", "conclusion", "evidence"],
            additionalProperties: false,
        },
        permission: "memory-management",
        cost: "free",
        outputBudgetChars: 3000,
        requiresConfirmation: false,
        failureBehavior: "recoverable",
        statusMessageText: "Reviewing an insight",
        sourceBoundary: "memory",
        statusMessage: input => `Reviewing an insight: ${input.action}`,
        validateInput: validateAgentInsightInput,
        execute: async (input, context) => executeAgentInsight(input, context),
    };
}

function validateAgentInsightInput(input: unknown): AgentInsightToolInput {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
        throw new Error("manage_agent_insight input must be an object.");
    }
    const record = input as Record<string, unknown>;
    rejectUnknown(record, ["action", "subject", "applicability", "conclusion", "evidence",
        "targetClaimId", "expectedRevisionId", "assessment", "conflict", "userExpression"]);
    const action = record.action;
    if (action !== "propose" && action !== "revise") {
        throw new Error("manage_agent_insight action must be propose or revise.");
    }
    const subject = boundedText(record.subject);
    const applicability = boundedText(record.applicability);
    const conclusion = boundedText(record.conclusion);
    if (!subject || !applicability || !conclusion) {
        throw new Error("manage_agent_insight text fields are invalid.");
    }
    if (!Array.isArray(record.evidence) || record.evidence.length === 0 || record.evidence.length > MAX_EVIDENCE) {
        throw new Error("manage_agent_insight evidence is invalid.");
    }
    const evidence = record.evidence.map(entry => {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
            throw new Error("manage_agent_insight evidence item is invalid.");
        }
        const item = entry as Record<string, unknown>;
        rejectUnknown(item, ["conversationId", "messageId", "quote", "current"]);
        const conversationId = boundedId(item.conversationId, "conversationId");
        const messageId = boundedId(item.messageId, "messageId");
        const quote = item.quote === undefined ? undefined : boundedQuote(item.quote);
        const current = item.current === undefined ? undefined : Boolean(item.current);
        if (quote === null || (current && (conversationId || messageId))) {
            throw new Error("manage_agent_insight evidence item is invalid.");
        }
        if (!current && (!conversationId || !messageId)) {
            throw new Error("manage_agent_insight evidence item is invalid.");
        }
        return {
            conversationId: current ? "current" : conversationId!,
            messageId: current ? "current-user" : messageId!,
            ...(quote ? { quote } : {}),
            ...(current ? { current } : {}),
        };
    });
    const targetClaimId = boundedId(record.targetClaimId, "targetClaimId");
    const expectedRevisionId = boundedId(record.expectedRevisionId, "expectedRevisionId");
    const userExpression = typeof record.userExpression === "string" && record.userExpression.length <= USER_EXPRESSION_MAX_CHARS
        ? record.userExpression.trim() : undefined;
    if (action === "revise" && (!targetClaimId || !expectedRevisionId || !userExpression)) {
        throw new Error("manage_agent_insight revise requires target and expected revision.");
    }
    if (Boolean(targetClaimId) !== Boolean(expectedRevisionId)) {
        throw new Error("An observation update needs the target claim and its expected revision.");
    }
    const { assessment, conflict } = record;
    if (assessment !== undefined && assessment !== "low" && assessment !== "medium" && assessment !== "high"
        && assessment !== "prohibited" && assessment !== "unknown") throw new Error("Invalid insight sensitivity assessment.");
    if (conflict !== undefined && conflict !== "present" && conflict !== "absent" && conflict !== "unknown") {
        throw new Error("Invalid insight evidence conflict.");
    }
    return {
        action, subject, applicability, conclusion, evidence,
        ...(targetClaimId ? { targetClaimId } : {}),
        ...(expectedRevisionId ? { expectedRevisionId } : {}),
        ...(assessment ? { assessment } : {}),
        ...(conflict ? { conflict } : {}),
        ...(userExpression ? { userExpression } : {}),
    };
}

async function executeAgentInsight(
    input: AgentInsightToolInput,
    context: ChatToolContext,
): Promise<ChatToolResult<AgentInsightToolResult>> {
    throwIfAborted(context.signal);
    const port = context.host.agentInsightActions;
    const binding = context.memoryActionRequest;
    if (!port || !binding || !context.toolCallId) {
        return failed(input, "insight_port_unavailable");
    }
    if (!binding.isCurrent()) return failed(input, "action_request_not_current");
    if (input.action === "revise" && !binding.userPrompt.includes(input.userExpression ?? "")) {
        return failed(input, "user_expression_not_from_current_prompt");
    }
    let result: AgentInsightToolResult;
    try {
        result = await port.stage({
            proposal: input,
            binding,
            toolCallId: context.toolCallId,
            inputLineage: context.childInputLineage,
        });
    } catch {
        return failed(input, "insight_action_failed");
    }
    throwIfAborted(context.signal);
    return {
        ok: true,
        tool: AGENT_INSIGHT_TOOL_NAME,
        inputSummary: `${input.action}:${input.subject}`,
        content: result.status === "staged"
            ? { ...result, finalization: "host_verifies_after_completed_turn" }
            : result,
        sources: [],
        sourceRecords: [],
        // The staged receipt describes this call and carries no new source text.
        // Retain its actual call lineage so the next model turn can see it.
        ...(result.status === "staged" ? { inputLineage: context.childInputLineage } : {}),
    };
}

function failed(input: AgentInsightToolInput, reason: string): ChatToolResult<AgentInsightToolResult> {
    return {
        ok: true,
        tool: AGENT_INSIGHT_TOOL_NAME,
        inputSummary: `${input.action}:${input.subject}`,
        content: { kind: "agent-insight-action", action: input.action, status: "failed", reason },
        sources: [],
        sourceRecords: [],
    };
}

function boundedText(value: unknown): string | null {
    if (typeof value !== "string" || !value.trim() || value.length > TEXT_MAX_CHARS) return null;
    const normalized = value.trim().replace(/\s+/g, " ");
    // eslint-disable-next-line no-control-regex -- Persisted summaries must contain visible text.
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(normalized)) return null;
    return normalized;
}

function boundedQuote(value: unknown): string | null {
    if (typeof value !== "string" || !value.trim() || value.length > QUOTE_MAX_CHARS) return null;
    return value.trim();
}

function boundedId(value: unknown, _field: string): string | null {
    return typeof value === "string" && value.trim() && value.length <= ID_MAX_CHARS
        ? value.trim() : null;
}

function rejectUnknown(record: Record<string, unknown>, allowed: readonly string[]): void {
    const allowedSet = new Set(allowed);
    for (const key of Object.keys(record)) {
        if (!allowedSet.has(key)) throw new Error(`manage_agent_insight input has unknown field ${key}.`);
    }
}
