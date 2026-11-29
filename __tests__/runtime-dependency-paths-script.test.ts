import { execFileSync } from "node:child_process";
import { join } from "node:path";

type LockPackage = {
  dependencies?: Record<string, string>;
};

const packages = {
  "": {
    dependencies: {
      alpha: "1.0.0",
      beta: "2.0.0",
      shared: "3.0.0",
      absent: "4.0.0",
    },
  },
  "node_modules/alpha": {
    dependencies: {
      nested: "5.0.0",
      shared: "3.0.0",
      beta: "2.0.0",
      absent: "4.0.0",
    },
  },
  "node_modules/alpha/node_modules/nested": {
    dependencies: { beta: "2.0.0", leaf: "6.0.0" },
  },
  "node_modules/alpha/node_modules/shared": {},
  "node_modules/alpha/node_modules/leaf": {},
  "node_modules/beta": {
    dependencies: { shared: "3.0.0", alpha: "1.0.0" },
  },
  "node_modules/shared": {},
} satisfies Record<string, LockPackage>;

const repoRoot = join(__dirname, "..");

describe("runtime dependency path collection", () => {
  it("resolves nested packages first, falls back to hoisted packages, and records cycles and missing dependencies", () => {
    const result = collectRuntimeDependencyPathsThroughNode();

    expect(result).toEqual({
      dependencyPaths: [
        "node_modules/alpha",
        "node_modules/beta",
        "node_modules/shared",
        "node_modules/alpha/node_modules/nested",
        "node_modules/alpha/node_modules/shared",
        "node_modules/alpha/node_modules/leaf",
      ],
      missingDependencies: [
        { dependencyName: "absent", requestedBy: "root package" },
        { dependencyName: "absent", requestedBy: "node_modules/alpha" },
      ],
    });
  });
});

function collectRuntimeDependencyPathsThroughNode(): unknown {
  const script = `
import { collectRuntimeDependencyPaths } from "./scripts/lib/runtime-dependency-paths.mjs";

let input = "";
for await (const chunk of process.stdin) {
  input += chunk;
}

const result = collectRuntimeDependencyPaths(JSON.parse(input));
process.stdout.write(JSON.stringify(result));
`;
  const output = execFileSync("node", ["--input-type=module", "--eval", script], {
    cwd: repoRoot,
    input: JSON.stringify({
      packages,
      rootDependencies: packages[""].dependencies,
    }),
    encoding: "utf8",
  });

  return JSON.parse(output);
}
