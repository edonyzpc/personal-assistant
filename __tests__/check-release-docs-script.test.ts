import { afterEach, describe, expect, it } from "@jest/globals";
import { execFileSync } from "node:child_process";
import {
    appendFileSync,
    mkdirSync,
    mkdtempSync,
    rmSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const requiredFiles = [
    "README.md",
    "README-CN.md",
    "CHANGELOG.md",
    "LICENSE",
    "NOTICE",
    "THIRD_PARTY_NOTICES.md",
    "TRADEMARKS.md",
    "docs/operations/release-process.md",
    "docs/operations/brat-beta-testing.md",
];
const temporaryRoots: string[] = [];

afterEach(() => {
    for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("scripts/check-release-docs.mjs", () => {
    it("accepts the baseline release documentation set", () => {
        expect(runCheck(createFixture())).toContain("Release documentation check passed");
    });

    it("checks only release documents and follows only their local, visible links", () => {
        const repo = createFixture();
        write(repo, syntheticPath("development", "active", "planning", "tracker.md"), [
            "# Planning tracker",
            "Delivery status: Definitely not a lifecycle status",
            "Authority: missing",
        ].join("\n"));

        write(repo, syntheticPath("development", "active", "planning", "README.md"), "[Missing](./missing.md)\n");
        write(repo, syntheticPath("operations", "details.md"), "# Details\n");
        append(repo, "docs/operations/brat-beta-testing.md", [
            "",
            "[Web](https://example.com/docs)",
            "[Wrapped web](<https://example.com/docs with spaces>)",
            "[Mail](mailto:test@example.com)",
            "[Section](#manual-test)",
            "[Query only](?download=1)",
            "[Local query and fragment](./details.md?mode=beta#steps)",
            "<a href=\"#html-anchor\">Anchor</a>",
        ].join("\n"));

        append(repo, "README-CN.md", [
            "",
            "`[inline](./missing-inline.md)`",
            "```md",
            "[fenced](./missing-fenced.md)",
            "<img src=\"./missing-fenced.png\">",
            "```",
        ].join("\n"));

        expect(runCheck(repo, { DOCS_CHECK_BASE: "not-a-real-ref" }))
            .toMatch(/Release documentation check passed: .*\b1 local links?\b/u);
    });

    it("lists each missing or empty required file", () => {
        const repo = createFixture();
        rmSync(join(repo, "README.md"));
        rmSync(join(repo, "NOTICE"));
        write(repo, "README-CN.md", " \n\t\n");
        write(repo, "LICENSE", " \n\t\n");

        const errors = expectCheckFailure(repo);
        expect(errors).toContain("Missing required release file: README.md");
        expect(errors).toContain("Missing required release file: NOTICE");
        expect(errors).toContain("Required release file is empty: README-CN.md");
        expect(errors).toContain("Required release file is empty: LICENSE");
    });

    it("reports every missing or out-of-repository Markdown and HTML target", () => {
        const repo = createFixture();
        append(repo, "README.md", "\n[Missing guide](./docs/missing.md)\n[Outside](../outside.md)\n");
        append(repo, "docs/operations/release-process.md", "\n<img src=\"../assets/missing.png\">\n");
        append(repo, "TRADEMARKS.md", "\n<a href=./missing-trademark-policy.md>Policy</a>\n");

        const errors = expectCheckFailure(repo);
        expect(errors).toContain("README.md -> missing local target: ./docs/missing.md");
        expect(errors).toContain("README.md -> target escapes repository: ../outside.md");
        expect(errors).toContain("docs/operations/release-process.md -> missing local target: ../assets/missing.png");
        expect(errors).toContain("TRADEMARKS.md -> missing local target: ./missing-trademark-policy.md");
    });
});

function createFixture(): string {
    const repo = createTempDir("pa-release-docs-");
    for (const file of requiredFiles) write(repo, file, `# ${file}\n`);
    return repo;
}

function syntheticPath(...parts: string[]): string {
    return ["docs", ...parts].join("/");
}

function write(repo: string, file: string, content: string): void {
    const target = join(repo, file);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content, "utf8");
}

function append(repo: string, file: string, content: string): void {
    appendFileSync(join(repo, file), content, "utf8");
}

function runCheck(repo: string, env: NodeJS.ProcessEnv = {}): string {
    return execFileSync("node", [
        join(process.cwd(), "scripts/check-release-docs.mjs"),
    ], {
        cwd: repo,
        encoding: "utf8",
        env: { ...process.env, ...env },
    });
}

function expectCheckFailure(repo: string): string {
    try {
        runCheck(repo);
    } catch (error) {
        const commandError = error as { message: string; stdout?: string; stderr?: string };
        return [
            commandError.stdout ?? "",
            commandError.stderr ?? "",
            commandError.message,
        ].join("\n");
    }
    throw new Error("Expected release documentation check to fail.");
}

function createTempDir(prefix: string): string {
    const root = mkdtempSync(join(tmpdir(), prefix));
    temporaryRoots.push(root);
    return root;
}
