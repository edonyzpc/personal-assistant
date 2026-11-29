import { readdirSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { build } from "esbuild";

const sourceRoot = "src";
const jsonMode = process.argv.includes("--json");
const staticImportKinds = new Set(["import-statement", "require-call"]);

const sourceFiles = readdirSync(sourceRoot, {
    recursive: true,
    withFileTypes: true,
})
    .filter((entry) => entry.isFile() && isSourceFile(entry.name))
    .map((entry) => normalizeSourcePath(join(entry.parentPath, entry.name)))
    .sort();

const { metafile } = await build({
    entryPoints: sourceFiles,
    bundle: true,
    metafile: true,
    write: false,
    platform: "browser",
    format: "esm",
    splitting: true,
    packages: "external",
    outdir: ".esbuild/check-module-dependencies",
    external: [
        "*?worker-source",
        "*?guest-source",
        "*.md",
        "*.txt",
        "*.woff2",
        "*.wasm",
    ],
});

const modules = new Map(sourceFiles.map((file) => {
    const imports = metafile.inputs[file]?.imports;
    if (!imports) {
        throw new Error(`esbuild metafile is missing imports for ${file}`);
    }
    return [file, imports];
}));
const cycle = findCycle(modules);

if (jsonMode) {
    process.stdout.write(
        `${JSON.stringify({ modules: Object.fromEntries(modules), cycle }, null, 2)}\n`,
    );
} else if (cycle) {
    process.stderr.write(`${cycle.join(" -> ")}\n`);
} else {
    process.stdout.write(`${modules.size}\n`);
}

if (cycle) {
    process.exitCode = 1;
}

function isSourceFile(name) {
    return (
        !/\.d\.(?:ts|mts|cts)$/.test(name) &&
        [".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx", ".mts", ".cts"].includes(
            name.slice(name.lastIndexOf(".")),
        )
    );
}

function normalizeSourcePath(sourcePath) {
    return relative(process.cwd(), resolve(sourcePath)).split(sep).join("/");
}

function findCycle(graph) {
    const active = [];
    const activeModules = new Set();
    const done = new Set();

    function visit(modulePath) {
        active.push(modulePath);
        activeModules.add(modulePath);

        for (const imported of graph.get(modulePath) ?? []) {
            if (
                imported.external ||
                !staticImportKinds.has(imported.kind) ||
                !graph.has(imported.path)
            ) {
                continue;
            }

            if (activeModules.has(imported.path)) {
                return [...active.slice(active.indexOf(imported.path)), imported.path];
            }

            if (!done.has(imported.path)) {
                const nestedCycle = visit(imported.path);
                if (nestedCycle) {
                    return nestedCycle;
                }
            }
        }

        active.pop();
        activeModules.delete(modulePath);
        done.add(modulePath);
        return null;
    }

    for (const modulePath of graph.keys()) {
        if (!done.has(modulePath)) {
            const cycle = visit(modulePath);
            if (cycle) {
                return cycle;
            }
        }
    }

    return null;
}
