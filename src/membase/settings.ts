import {
    type MembaseCapabilities,
    type MembaseRequestGate,
} from "./client";
import { getPlatformCrypto } from "../platform-dom";

export const MEMBASE_SETTINGS_STORAGE_KEY = "personal-assistant:membase:v1";
export const MEMBASE_INFORMED_VERSION = "2026-12-23";

export interface MembaseStoredSettings {
    version: 1;
    secretReference: string;
    /** Null means writes follow the service-selected target across multiple text Memories. */
    memory: { name: string; kind: "text" } | null;
    informedVersion: string;
    directories: string[];
}

export interface MembaseCredentialSnapshot {
    revision: number;
    apiKey: string;
    settings: MembaseStoredSettings;
}

export type MembaseCredentialStatus =
    | "configured" | "not-configured" | "invalid-record"
    | "missing-secret" | "secret-unavailable";

export type MembaseSettingsErrorCode =
    | "invalid-input" | "changing" | "target-mismatch"
    | "save-failed" | "cleanup-failed" | "not-configured" | "invalid-record"
    | "missing-secret" | "secret-unavailable" | "disconnect-failed";

export class MembaseSettingsError extends Error {
    constructor(readonly code: MembaseSettingsErrorCode) {
        super(`Membase settings: ${code}.`);
        this.name = "MembaseSettingsError";
    }
}

export interface MembaseSettingsInput {
    apiKey: string;
    memoryName: string | null;
    informedVersion: string;
    directories: readonly string[];
}

export interface MembaseSettingsDependencies {
    storage: {
        load(): unknown;
        save(settings: MembaseStoredSettings): void;
        clear(): void;
    };
    secrets: {
        getSecret(reference: string): string | null;
        setSecret(reference: string, secret: string): void;
    };
    verifyCredentials(apiKey: string, gate: MembaseRequestGate): Promise<MembaseCapabilities>;
    createSecretReference?(): string;
}

const SECRET_REFERENCE_PATTERN = /^pa-membase-[a-f0-9]{32}$/;

function object(value: unknown): Record<string, unknown> | null {
    return value !== null && typeof value === "object" && !Array.isArray(value)
        ? value as Record<string, unknown> : null;
}

function parseSettings(value: unknown): MembaseStoredSettings | null {
    const record = object(value);
    if (!record || record.version !== 1 || typeof record.secretReference !== "string"
        || !SECRET_REFERENCE_PATTERN.test(record.secretReference)) return null;

    let memory: MembaseStoredSettings["memory"] = null;
    if (record.memory !== null) {
        const raw = object(record.memory);
        if (!raw || typeof raw.name !== "string" || !raw.name || raw.kind !== "text") {
            return null;
        }
        memory = { name: raw.name, kind: "text" };
    }
    if (typeof record.informedVersion !== "string" || !record.informedVersion) return null;
    const directories = parseDirectories(record.directories);
    if (!directories) return null;

    return {
        version: 1,
        secretReference: record.secretReference,
        memory,
        informedVersion: record.informedVersion,
        directories,
    };
}

function isValidDirectory(directory: string): boolean {
    if (directory === "/") return true;
    return directory.trim().length > 0 && !directory.startsWith("/") && !directory.endsWith("/")
        && !directory.includes("//")
        && directory.split("/").every(segment => segment !== "." && segment !== "..");
}

function parseDirectories(value: unknown): string[] | null {
    if (!Array.isArray(value)) return null;
    const directories: string[] = [];
    for (const directory of value) {
        if (typeof directory !== "string" || !isValidDirectory(directory)) return null;
        if (directories.includes(directory)) return null;
        directories.push(directory);
    }
    return directories;
}

export function createMembaseSecretReference(): string {
    const bytes = new Uint8Array(16);
    const crypto = getPlatformCrypto();
    if (!crypto) throw new MembaseSettingsError("save-failed");
    crypto.getRandomValues(bytes);
    return `pa-membase-${Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("")}`;
}

/** Vault/device-local connection state. Secret values never enter the persisted settings record. */
export class MembaseSettings {
    private revision = 0;
    private changing = 0;

    constructor(private readonly dependencies: MembaseSettingsDependencies) {}

    getRevision(): number {
        return this.revision;
    }

    async save(input: MembaseSettingsInput, gate: MembaseRequestGate): Promise<void> {
        if (this.changing > 0) throw new MembaseSettingsError("changing");
        if (typeof input.apiKey !== "string" || !input.apiKey
            || (input.memoryName !== null
                && (typeof input.memoryName !== "string" || !input.memoryName))
            || input.informedVersion !== MEMBASE_INFORMED_VERSION) {
            throw new MembaseSettingsError("invalid-input");
        }

        const revision = this.revision + 1;
        this.revision = revision;
        this.changing += 1;
        try {
            const capabilities = await this.dependencies.verifyCredentials(input.apiKey, gate);
            const targetMatches = input.memoryName === null
                ? capabilities.memory === null
                : capabilities.memory?.name === input.memoryName
                    && capabilities.memory.kind === "text";
            if (!targetMatches) {
                throw new MembaseSettingsError("target-mismatch");
            }
            try {
                await gate.beforeRequest();
            } catch {
                throw new MembaseSettingsError("changing");
            }
            if (this.revision !== revision) throw new MembaseSettingsError("changing");

            const current = parseSettings(this.dependencies.storage.load());
            const secretReference = this.dependencies.createSecretReference?.() ?? createMembaseSecretReference();
            if (!SECRET_REFERENCE_PATTERN.test(secretReference)) {
                throw new MembaseSettingsError("invalid-input");
            }
            const settings: MembaseStoredSettings = {
                version: 1,
                secretReference,
                memory: input.memoryName === null
                    ? null
                    : { name: input.memoryName, kind: "text" },
                informedVersion: input.informedVersion,
                // A new target cannot inherit directory authorization.
                directories: [],
            };

            try {
                this.dependencies.secrets.setSecret(secretReference, input.apiKey);
            } catch {
                try {
                    this.dependencies.secrets.setSecret(secretReference, "");
                } catch {
                    throw new MembaseSettingsError("cleanup-failed");
                }
                throw new MembaseSettingsError("save-failed");
            }

            try {
                this.dependencies.storage.save(settings);
            } catch {
                let cleanupFailed = false;
                try {
                    this.dependencies.secrets.setSecret(secretReference, "");
                } catch {
                    cleanupFailed = true;
                }
                try {
                    if (current) this.dependencies.storage.save(current);
                    else this.dependencies.storage.clear();
                } catch {
                    cleanupFailed = true;
                }
                if (cleanupFailed) throw new MembaseSettingsError("cleanup-failed");
                throw new MembaseSettingsError("save-failed");
            }

            if (current && current.secretReference !== secretReference) {
                try {
                    this.dependencies.secrets.setSecret(current.secretReference, "");
                } catch {
                    throw new MembaseSettingsError("cleanup-failed");
                }
            }
        } finally {
            this.changing -= 1;
        }
    }

    setDirectories(directories: readonly string[], expectedRevision: number): void {
        const nextDirectories = parseDirectories(directories);
        if (!nextDirectories) throw new MembaseSettingsError("invalid-input");

        const raw = this.dependencies.storage.load();
        const current = parseSettings(raw);
        if (!current) throw new MembaseSettingsError(raw === null ? "not-configured" : "invalid-record");
        if (current.informedVersion !== MEMBASE_INFORMED_VERSION) {
            throw new MembaseSettingsError("invalid-input");
        }
        if (expectedRevision !== this.revision) throw new MembaseSettingsError("changing");

        const settings: MembaseStoredSettings = { ...current, directories: nextDirectories };
        this.revision += 1;
        try {
            this.dependencies.storage.save(settings);
        } catch {
            try {
                this.dependencies.storage.save(current);
            } catch {
                this.revision -= 1;
                throw new MembaseSettingsError("cleanup-failed");
            }
            this.revision -= 1;
            throw new MembaseSettingsError("save-failed");
        }
    }

    async getCredentialSnapshot(expectedRevision?: number): Promise<MembaseCredentialSnapshot> {
        if (this.changing > 0) throw new MembaseSettingsError("changing");
        if (expectedRevision !== undefined && expectedRevision !== this.revision) {
            throw new MembaseSettingsError("changing");
        }

        const raw = this.dependencies.storage.load();
        const settings = parseSettings(raw);
        if (!settings) throw new MembaseSettingsError(raw === null ? "not-configured" : "invalid-record");
        if (settings.informedVersion !== MEMBASE_INFORMED_VERSION) {
            throw new MembaseSettingsError("invalid-record");
        }

        let apiKey: string | null;
        try {
            apiKey = this.dependencies.secrets.getSecret(settings.secretReference);
        } catch {
            throw new MembaseSettingsError("secret-unavailable");
        }
        if (!apiKey) throw new MembaseSettingsError("missing-secret");
        return {
            revision: this.revision,
            apiKey,
            settings,
        };
    }

    async getCredentialStatus(): Promise<MembaseCredentialStatus> {
        if (this.changing > 0) return "secret-unavailable";
        const raw = this.dependencies.storage.load();
        const settings = parseSettings(raw);
        if (!settings) return raw === null ? "not-configured" : "invalid-record";
        if (settings.informedVersion !== MEMBASE_INFORMED_VERSION) return "invalid-record";
        try {
            const apiKey = this.dependencies.secrets.getSecret(settings.secretReference);
            return apiKey ? "configured" : "missing-secret";
        } catch {
            return "secret-unavailable";
        }
    }

    async disconnect(): Promise<void> {
        this.revision += 1;
        this.changing += 1;
        try {
            const current = parseSettings(this.dependencies.storage.load());
            let failed = false;
            try {
                this.dependencies.storage.clear();
            } catch {
                failed = true;
            }
            if (current) {
                try {
                    this.dependencies.secrets.setSecret(current.secretReference, "");
                } catch {
                    failed = true;
                }
            }
            if (failed) throw new MembaseSettingsError("disconnect-failed");
        } finally {
            this.changing -= 1;
        }
    }
}
