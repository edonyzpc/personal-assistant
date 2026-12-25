import sqliteWorkerSource from "./sqlite-worker.ts?worker-source";
import getSqliteWasmBinary from "@sqlite.org/sqlite-wasm/sqlite3.wasm";

export function createInlineSqliteWorker(): Worker {
    const objectUrl = URL.createObjectURL(new Blob([sqliteWorkerSource], { type: "text/javascript" }));
    try {
        const worker = new Worker(objectUrl, {
            type: "module",
            name: "personal-assistant-vss",
        });
        const terminate = worker.terminate.bind(worker);
        worker.terminate = () => {
            terminate();
            URL.revokeObjectURL(objectUrl);
        };
        return worker;
    } catch (error) {
        URL.revokeObjectURL(objectUrl);
        throw error;
    }
}

let cachedSqliteWasmUrl: string | null = null;

/**
 * Returns a blob URL pointing at the inlined SQLite wasm payload. The blob is built lazily on
 * first call: URL.createObjectURL would throw at module-load time in non-DOM contexts (Jest's
 * default environment), and we want to skip the work entirely when the VSS subsystem is never
 * exercised. The URL is cached across callers because the wasm bytes are identical for every
 * SqliteVectorIndex instance — SqliteVectorIndex.prepareWasmUrl treats blob: URLs as same-origin
 * and returns them as-is, so caching here avoids rebuilding the Blob on every reconnect (the
 * old dataurl path was paying that cost per instance).
 *
 * On first use the production loader inflates the embedded SQLite bytes, releases the
 * Base64 string and caches the Uint8Array for subsequent calls.
 */
export function getInlineSqliteWasmUrl(): string {
    if (cachedSqliteWasmUrl === null) {
        const blob = new Blob([getSqliteWasmBinary()], { type: "application/wasm" });
        cachedSqliteWasmUrl = URL.createObjectURL(blob);
    }
    return cachedSqliteWasmUrl;
}

