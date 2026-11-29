import { afterEach, describe, expect, it } from "@jest/globals";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const temporaryRoots: string[] = [];

afterEach(() => {
    for (const root of temporaryRoots.splice(0)) {
        rmSync(root, { recursive: true, force: true });
    }
});

describe("scripts/check-module-dependencies.mjs", () => {
    it("detects an isolated static cycle and ignores type-only or dynamic edges", () => {
        const root = createFixture();

        const failure = runScript(root);
        const failureReport = JSON.parse(failure.stdout) as ScriptReport;
        const failureCycle = failureReport.cycle ?? [];
        expect(failure.status).toBe(1);
        expect([
            ["src/cycle-a.ts", "src/cycle-b.ts", "src/cycle-a.ts"],
            ["src/cycle-b.ts", "src/cycle-a.ts", "src/cycle-b.ts"],
        ]).toContainEqual(failureCycle);

        writeFileSync(
            join(root, "src", "cycle-a.ts"),
            `import type { Shared } from "./shared";

export const getA = (): Shared => "a";

export const loadTarget = async () => import("./dynamic-target");
`,
            "utf8",
        );

        const success = runScript(root);
        const successReport = JSON.parse(success.stdout) as ScriptReport;
        expect(success.status).toBe(0);
        expect(Object.keys(successReport.modules)).toHaveLength(5);
        expect(successReport.cycle).toBeNull();

        const cycleAImports = successReport.modules["src/cycle-a.ts"] ?? [];
        const delayedEdge = cycleAImports.find((edge) => edge.kind === "dynamic-import");
        expect(delayedEdge).toMatchObject({
            path: "src/dynamic-target.ts",
            original: "./dynamic-target",
        });
        expect(delayedEdge?.external).not.toBe(true);
        expect(cycleAImports.some((edge) => edge.path === "src/shared.ts")).toBe(false);
    });

    it("detects a top-level CommonJS require cycle", () => {
        const root = createCommonJsCycleFixture();

        const result = runScript(root);
        const report = JSON.parse(result.stdout) as ScriptReport;

        expect(result.status).toBe(1);
        expect([
            ["src/cjs-a.cjs", "src/cjs-b.cjs", "src/cjs-a.cjs"],
            ["src/cjs-b.cjs", "src/cjs-a.cjs", "src/cjs-b.cjs"],
        ]).toContainEqual(report.cycle);
    });
});

type ModuleImport = {
    path: string;
    kind: string;
    original?: string;
    external?: boolean;
};

type ScriptReport = {
    modules: Record<string, ModuleImport[]>;
    cycle: string[] | null;
};

function createFixture() {
    const root = mkdtempSync(join(tmpdir(), "pa-module-dependencies-"));
    const sourceDir = join(root, "src");
    mkdirSync(sourceDir);
    temporaryRoots.push(root);

    const files = {
        "cycle-a.ts": `import { getB } from "./cycle-b";

export const getA = (): string => \`a:\${getB()}\`;
`,
        "cycle-b.ts": `import { getA } from "./cycle-a";

export const getB = (): string => \`b:\${getA()}\`;
`,
        "dynamic-target.ts": `import { getB } from "./cycle-b";

export const target = \`target:\${getB()}\`;
`,
        "shared.ts": "export type Shared = string;\n",
        "main.ts": 'export const main = "main";\n',
    };
    for (const [name, source] of Object.entries(files)) {
        writeFileSync(join(sourceDir, name), source, "utf8");
    }

    return root;
}

function createCommonJsCycleFixture() {
    const root = mkdtempSync(join(tmpdir(), "pa-module-dependencies-"));
    const sourceDir = join(root, "src");
    mkdirSync(sourceDir);
    temporaryRoots.push(root);

    const files = {
        "cjs-a.cjs": `const { getB } = require("./cjs-b.cjs");

exports.getA = () => \`a:\${getB()}\`;
`,
        "cjs-b.cjs": `const { getA } = require("./cjs-a.cjs");

exports.getB = () => \`b:\${getA()}\`;
`,
    };
    for (const [name, source] of Object.entries(files)) {
        writeFileSync(join(sourceDir, name), source, "utf8");
    }

    return root;
}

function runScript(cwd: string) {
    const script = join(process.cwd(), "scripts", "check-module-dependencies.mjs");
    const result = spawnSync(
        process.execPath,
        [script, "--json"],
        { cwd, encoding: "utf8" },
    );

    expect(result.error).toBeUndefined();
    return result;
}
