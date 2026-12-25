declare module "*.wasm" {
    // The main bundle decodes SQLite on demand. Both getters share the same Uint8Array.
    // The async getter defers decoding to a microtask on the calling thread.
    // QuickJS has a separate Worker export in quickjs-wasi.d.ts.
    const getBinary: () => Uint8Array;
    export default getBinary;
    export function getSqliteWasmBinaryAsync(): Promise<Uint8Array>;
}

declare module "*.woff2" {
    export function getShareCardFontDataUrlAsync(): Promise<string>;
}

declare module "*.md" {
    const source: string;
    export default source;
}

declare module "*.txt" {
    const source: string;
    export default source;
}

declare module "*?worker-source" {
    const source: string;
    export default source;
}

declare module "*?guest-source" {
    const source: string;
    export default source;
}
