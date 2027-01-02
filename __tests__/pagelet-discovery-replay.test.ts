import { expect, it } from "@jest/globals";
import { PaAgentLoop } from "../src/ai-services/pa-agent-loop";
import { PageletLeadDrivenPolicy } from "../src/pagelet/agent/lead-driven-policy";

it("continues a mixed discovery batch and stops only consecutive identical replay-only batches", async () => {
    const batches = [["a"], ["a"], ["a", "b"], ["a"], ["a"]];
    const policy = new PageletLeadDrivenPolicy({ validateTerminalSourceSupport: () => null });
    const executed: unknown[] = [];
    let turn = 0;
    const result = await new PaAgentLoop({
        runId: "discovery",
        userInput: "Find supporting passages",
        maxTurns: 8,
        hostPolicy: policy,
        model: { stream: async function* () {
            const batch = batches[turn++] ?? ["a"];
            for (const [index, query] of batch.entries()) {
                yield { type: "toolcall_delta", name: "search_notes", input: { query },
                    id: `search-${turn}-${index}`, index } as const;
            }
            yield { type: "provider_completion", completion: "tool_calls" } as const;
        } },
        toolExecutor: { execute: async ({ toolCall }) => {
            executed.push(toolCall.input);
            return { outcome: "success", promptText: "Found", executionState: "succeeded" };
        } },
    }).run();
    expect(executed).toEqual([{ query: "a" }, { query: "b" }]);
    expect(result.endPayload).toMatchObject({ reason: "identical_batch_replayed" });
    expect(turn).toBe(5);
});

it("counts consecutive replay-only turns in the runtime instruction and resets after new results", async () => {
    const batches = [["a"], ["b"], ["b", "a"], ["a", "b"], ["a"], ["c"], ["c", "b"], ["b", "c"]];
    const policy = new PageletLeadDrivenPolicy({ validateTerminalSourceSupport: () => null });
    const executed: unknown[] = [];
    const instructions: Array<string | undefined> = [];
    let turn = 0;
    const result = await new PaAgentLoop({
        runId: "replay-evidence-count",
        userInput: "Find supporting passages",
        maxTurns: 12,
        hostPolicy: policy,
        model: { stream: async function* (input) {
            instructions.push(input.runtimeInstruction);
            const batch = batches[turn++];
            if (!batch) {
                yield { type: "text_delta", text: "A grounded finding from the evidence already gathered." } as const;
                yield { type: "provider_completion", completion: "stop" } as const;
                return;
            }
            for (const [index, query] of batch.entries()) {
                yield { type: "toolcall_delta", name: "search_notes", input: { query },
                    id: `search-${turn}-${index}`, index } as const;
            }
            yield { type: "provider_completion", completion: "tool_calls" } as const;
        } },
        toolExecutor: { execute: async ({ toolCall }) => {
            executed.push(toolCall.input);
            return { outcome: "success", promptText: "Found", executionState: "succeeded" };
        } },
    }).run();
    expect(executed).toEqual([{ query: "a" }, { query: "b" }, { query: "c" }]);
    expect(result.status).toBe("completed");
    expect(result.committedFinalText).toContain("grounded finding");
    expect(instructions).toEqual([
        undefined, undefined, undefined,
        expect.stringMatching(/\b1 consecutive turn\b/),
        expect.stringMatching(/\b2 consecutive turns\b/),
        expect.stringMatching(/\b3 consecutive turns\b/),
        undefined,
        expect.stringMatching(/\b1 consecutive turn\b/),
        expect.stringMatching(/\b2 consecutive turns\b/),
    ]);
});
