import { runAssertion } from "./assertions";
import type { EvalCase, EvalCaseResult, EvalRunResult, EvalRunnerOptions } from "./types";

export function runEvalCase(evalCase: EvalCase, options: EvalRunnerOptions): EvalCaseResult {
    const failures = evalCase.expected.assertions
        .map((assertion) => runAssertion(evalCase, assertion, options))
        .filter((failure): failure is NonNullable<typeof failure> => failure !== null);
    return {
        caseId: evalCase.id,
        ok: failures.length === 0,
        failures,
    };
}

export function runEvalCases(evalCases: EvalCase[], options: EvalRunnerOptions): EvalRunResult {
    const results = evalCases.map((evalCase) => runEvalCase(evalCase, options));
    return {
        ok: results.every((result) => result.ok),
        results,
    };
}
