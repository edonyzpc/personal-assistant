import { beforeAll, describe, expect, it } from "@jest/globals";
import { execFileSync } from "node:child_process";

type RuleMessage = { ruleId: string | null; severity: number; message: string };
type Report = { errorCount: number; warningCount: number; exitCode: number; output: string };
let results: RuleMessage[][];
let report: Report;

beforeAll(() => {
    // Use the real flat config in a native ESM process, with type information
    // from an existing source path. lintText keeps the counterexample off disk.
    // Route the raw results through the shared handler to verify full-mode
    // filtering keeps named source errors and still exits nonzero.
    const script = `
        import { ESLint } from "eslint";
        import { resolve } from "node:path";
        import { pathToFileURL } from "node:url";
        const { processResults } = await import(pathToFileURL(resolve("scripts/lint-directives.mjs")).href);
        const eslint = new ESLint();
        const examples = [
            'import "obsidian"; export function build(doc: Document, parent: HTMLElement) { return [doc.win.createDiv(), doc.win.createEl("canvas"), doc.win.createSvg("svg"), doc.win.createFragment(), parent.createDiv(), parent.createSpan()]; }',
            'import "obsidian"; export function build(doc: Document, parent: HTMLElement) { return [doc.createElement("canvas"), doc.createElementNS("http://www.w3.org/2000/svg", "svg"), doc.createDocumentFragment(), parent.createEl("div"), parent.createEl("span")]; }',
        ];
        const results = [];
        for (const code of examples) {
            results.push(...await eslint.lintText(code, { filePath: "src/platform-dom.ts" }));
        }
        const report = await processResults(results, { mode: "full", formatter: await eslint.loadFormatter() });
        process.stdout.write(JSON.stringify({
            results: results.map((result) => result.messages.map(({ ruleId, severity, message }) => ({ ruleId, severity, message }))),
            report: { errorCount: report.errorCount, warningCount: report.warningCount, exitCode: report.exitCode, output: report.output },
        }));
    `;
    const output = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", script], {
        cwd: process.cwd(),
        // Both virtual inputs share a path. Keep full type information when
        // CI would otherwise use an isolated program for the second input.
        env: { ...process.env, TSESTREE_SINGLE_RUN: "false" },
        encoding: "utf8",
        timeout: 30_000,
        maxBuffer: 1024 * 1024,
    }));
    results = output.results;
    report = output.report;
}, 35_000);

describe("Obsidian DOM lint contract", () => {
    it("accepts detached helpers from the owner window and parent shorthands", () => {
        expect(results[0]).toEqual([]);
    });

    it("rejects native HTML, SVG, fragments and generic div/span helpers", () => {
        expect(results[1]).toHaveLength(5);
        for (const message of results[1]) {
            expect(message.ruleId).toBe("obsidianmd/prefer-create-el");
            expect(message.severity).toBe(2);
        }
    });

    it("keeps named source errors in the final full-mode report and exits nonzero", () => {
        expect(report.errorCount).toBe(5);
        expect(report.warningCount).toBe(0);
        expect(report.exitCode).toBe(1);
        expect(report.output.match(/obsidianmd\/prefer-create-el/g)).toHaveLength(5);
        expect(report.output).toContain("src/platform-dom.ts");
    });
});
