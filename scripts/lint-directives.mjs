#!/usr/bin/env node
import { readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const BAN = "@typescript-eslint/ban-ts-comment";
const CANDIDATE = /eslint|@ts-/i;
const TS_FILE = /\.tsx?$/;
const SOURCE_GLOBS = ["src/**/*.{ts,tsx}", "__mocks__/**/*.ts"];
const UNKNOWN_RULE = /^Definition for rule '([^']+)' was not found\.$/;
const INCOMPLETE = /^(?:Parsing error|File ignored)/;
const INLINE_CONFIG = /\/\*\s*eslint\s/;
const UNUSED_DIRECTIVE = /^Unused eslint-(?:disable|enable) directive /;
const UNUSED_HINT = " Suggestion: remove only the ineffective rule and its matching restore directive, keeping valid entries and their rationale.";

const pathOf = (file) => relative(process.cwd(), resolve(file)).replaceAll("\\", "/");
const isTest = (file) => pathOf(file).startsWith("__tests__/");
const isDirective = (message) =>
    message.ruleId === null || message.ruleId === BAN || UNKNOWN_RULE.test(message.message);
const messageKey = (message) => `${message.line}:${message.column}:${message.ruleId}`;
const withUnusedHint = (message) => UNUSED_DIRECTIVE.test(message.message)
    ? { ...message, message: `${message.message}${UNUSED_HINT}` }
    : message;

function normalize(result, messages) {
    const errors = messages.filter((message) => message.severity === 2);
    const warnings = messages.filter((message) => message.severity === 1);
    const fixable = (list) => list.filter((message) => message.fix).length;
    return {
        ...result, filePath: pathOf(result.filePath), messages,
        errorCount: errors.length, warningCount: warnings.length,
        fatalErrorCount: messages.filter((message) => message.fatal).length,
        fixableErrorCount: fixable(errors), fixableWarningCount: fixable(warnings),
    };
}

async function loadFormatter() {
    const { ESLint } = await import("eslint");
    return new ESLint().loadFormatter();
}

/** Shared result handler: full mode filters only __tests__, local filters all paths. */
export async function processResults(results, { mode = "local", formatter } = {}) {
    const fmt = formatter ?? await loadFormatter();
    const normalized = results.map((result) => {
        const messages = (mode === "local" || isTest(result.filePath)
            ? result.messages.filter(isDirective) : [...result.messages]).map(withUnusedHint);
        messages.push(...(result.suppressedMessages ?? []).filter((message) => message.ruleId === BAN)
            .map((message) => ({ ...message, suppressed: true })));
        return normalize(result, messages);
    });
    const errorCount = normalized.reduce((sum, result) => sum + result.errorCount, 0);
    const warningCount = normalized.reduce((sum, result) => sum + result.warningCount, 0);
    const incomplete = normalized.some((result) =>
        result.messages.some((message) => message.fatal || INCOMPLETE.test(message.message)));
    return { output: fmt.format(normalized), errorCount, warningCount,
        exitCode: incomplete ? 2 : errorCount > 0 ? 1 : 0 };
}

function addMessage(result, message) {
    const key = messageKey(message);
    const existing = [...result.messages, ...(result.suppressedMessages ?? [])]
        .find((candidate) => messageKey(candidate) === key);
    if (!existing) {
        result.messages.push(message);
        return;
    }
    existing.severity = Math.max(existing.severity, message.severity);
}

/** Fill the two ban-ts-comment gaps ESLint cannot report itself. */
async function supplement(results, texts) {
    const { ESLint } = await import("eslint");
    let inlineOff, ts;
    for (const result of results) {
        const text = texts.get(result.filePath) ?? readFileSync(result.filePath, "utf8");
        if (INLINE_CONFIG.test(text) && text.includes(BAN) && /@ts-/i.test(text)) {
            inlineOff ??= new ESLint({ allowInlineConfig: false });
            const [off] = await inlineOff.lintText(text, { filePath: result.filePath });
            off.messages.filter((message) => message.ruleId === BAN).forEach((message) => addMessage(result, message));
        }
        if (!/@ts-nocheck/i.test(text)) continue;
        ts ??= await import("typescript");
        const kind = extname(result.filePath).toLowerCase() === ".tsx" ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
        const source = ts.createSourceFile(result.filePath, text, ts.ScriptTarget.Latest, true, kind);
        const directive = source.checkJsDirective;
        if (directive?.enabled !== false) continue;
        const { line, character } = source.getLineAndCharacterOfPosition(directive.pos);
        const reported = (message) => message.ruleId === BAN && message.line === line + 1;
        if (result.messages.some(reported) || (result.suppressedMessages ?? []).some(reported)) continue;
        addMessage(result, { ruleId: BAN, severity: 2, line: line + 1, column: character + 1,
            message: 'Do not use "@ts-nocheck" because it alters compilation errors.' });
    }
}

async function lintCandidates(eslint, candidates) {
    const results = [];
    for (const { filePath, text } of candidates) {
        results.push(...await eslint.lintText(text, { filePath }));
    }
    return results;
}

async function report(eslint, results, mode, texts) {
    await supplement(results, texts);
    const { output, exitCode } = await processResults(results, {
        mode, formatter: await eslint.loadFormatter() });
    if (output.trim()) process.stdout.write(output);
    return exitCode;
}

const localFiles = (inputs) => [...new Set(inputs.map((input) => {
    const file = resolve(input);
    if (!statSync(file).isFile()) throw new Error(`${input} is not a regular file`);
    if (!TS_FILE.test(file)) throw new Error(`${input} is not a TypeScript file`);
    return file;
}))];

function testFiles() {
    const files = [];
    for (const entry of readdirSync("__tests__", { recursive: true, withFileTypes: true })) {
        if (entry.isFile() && TS_FILE.test(entry.name)) {
            files.push(resolve(join(entry.parentPath, entry.name)));
        }
    }
    return files;
}

function candidatesFrom(files) {
    const candidates = [];
    for (const filePath of files) {
        const text = readFileSync(filePath, "utf8");
        if (CANDIDATE.test(text)) candidates.push({ filePath, text });
    }
    return candidates;
}

const textsOf = (candidates) => new Map(candidates.map(({ filePath, text }) => [filePath, text]));

async function runLocal(inputs) {
    const files = localFiles(inputs);
    const candidates = candidatesFrom(files);
    if (candidates.length === 0) {
        console.log(`lint-directives: no candidates in ${files.length} file(s); ESLint was not loaded.`);
        return 0;
    }
    const { ESLint } = await import("eslint");
    const eslint = new ESLint();
    return report(eslint, await lintCandidates(eslint, candidates), "local", textsOf(candidates));
}

async function runFull() {
    const { ESLint } = await import("eslint");
    const eslint = new ESLint();
    const results = await eslint.lintFiles(SOURCE_GLOBS);
    const tests = candidatesFrom(testFiles());
    results.push(...await lintCandidates(eslint, tests));
    return report(eslint, results, "full", textsOf(tests));
}

async function main(argv) {
    if (argv.includes("--full")) {
        if (argv.length > 1) throw new Error("--full does not accept file arguments");
        return runFull();
    }
    if (argv.length === 0) {
        console.error("Usage: npm run lint:directives -- <file...>");
        return 2;
    }
    return runLocal(argv);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    main(process.argv.slice(2)).then(
        (code) => { process.exitCode = code; },
        (error) => {
            console.error(error?.stack ?? String(error));
            process.exitCode = 2;
        },
    );
}
