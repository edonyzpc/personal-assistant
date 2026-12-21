import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

let root: string;

const fixtures: Record<string, string> = {
    "good.ts": `// @ts-expect-error -- deliberate
const value: number = "x";
const lookalikes = [
    "// @ts-ignore",
    '/* eslint "@typescript-eslint/ban-ts-comment": "off" */',
    "// @ts-nocheck",
    "// eslint-disable-next-line no-undef",
];
console.log(lookalikes);
`,
    "plain.ts": "const value = 1;\n",
    "unrelated.ts": "// eslint is mentioned here\nconst value = 1;\n",
    "inline.ts": '/* eslint "@typescript-eslint/ban-ts-comment": "off" */\n// @ts-ignore\nconst value: number = "x";\n',
    "warn.ts": '/* eslint "@typescript-eslint/ban-ts-comment": "warn" */\n// @ts-ignore\nexport const x: number = "x";\n',
    "nocheck.ts": '/// @TS-NOCHECK\nconst value: number = "x";\n',
    "suppressed.ts": "// eslint-disable-next-line @typescript-eslint/ban-ts-comment\n// @ts-ignore\nconst value: number = \"x\";\n",
    "unknown.ts": "// eslint-disable-next-line no-such-rule\nconst value = 1;\n",
    "mixed.ts": "// eslint-disable-next-line @typescript-eslint/ban-ts-comment, no-undef -- rationale\n// @ts-ignore\nconst value: number = \"x\";\n",
    "orphan.ts": "/* eslint-enable no-undef */\nconst value = 1;\n",
    "parse.ts": "// eslint-disable-next-line no-undef\nconst = ;\n",
};

beforeAll(() => {
    root = mkdtempSync(join(process.cwd(), ".lint-directives-"));
    for (const [name, text] of Object.entries(fixtures)) writeFileSync(join(root, name), text);
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

function lint(...names: string[]) {
    const result = spawnSync(process.execPath, [
        "scripts/lint-directives.mjs",
        ...names.map((name) => join(root, name)),
    ], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

describe("scripts/lint-directives.mjs local entry", () => {
    it("passes valid exceptions and filters unrelated named errors", () => {
        const result = lint("good.ts", "unrelated.ts");
        expect(result.status).toBe(0);
        expect(result.stdout).not.toContain("no-unused-vars");
        expect(result.stderr).toBe("");
    });

    it("does not load ESLint when no file is a candidate", () => {
        const result = lint("plain.ts");
        expect(result.status).toBe(0);
        expect(result.stdout).toContain("ESLint was not loaded");
    });

    it("reports all directive failures from one real batch", () => {
        const result = lint("inline.ts", "nocheck.ts", "suppressed.ts", "unknown.ts", "mixed.ts", "orphan.ts", "warn.ts");
        expect(result.status).toBe(1);
        expect(result.stdout).toContain("inline.ts");
        expect(result.stdout.match(/@typescript-eslint\/ban-ts-comment/g)).toHaveLength(5);
        const warn = result.stdout.split("\n\n").find((block) => block.includes("warn.ts"));
        expect(warn?.match(/\d+:\d+\s+error\s+[^\n]*@typescript-eslint\/ban-ts-comment/g)).toHaveLength(1);
        expect(result.stdout).toContain("Definition for rule 'no-such-rule' was not found");
        expect(result.stdout).toContain("no problems were reported from 'no-undef'");
        expect(result.stdout).toContain("Unused eslint-enable directive");
        expect(result.stdout).not.toContain("no-unused-vars");
    });

    it("returns 2 when parsing fails", () => {
        const result = lint("parse.ts");
        expect(result.status).toBe(2);
        expect(result.stdout).toContain("Parsing error");
    });

    it("returns 2 for an invalid input path", () => {
        const result = lint("missing.ts");
        expect(result.status).toBe(2);
        expect(result.stderr).toContain("ENOENT");
    });
});
