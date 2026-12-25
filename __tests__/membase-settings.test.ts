import { describe, expect, it } from "@jest/globals";
import {
    MEMBASE_INFORMED_VERSION,
    MembaseSettings,
    MembaseSettingsError,
    type MembaseCredentialSnapshot,
    type MembaseStoredSettings,
} from "../src/membase/settings";
import type { MembaseCapabilities, MembaseRequestGate } from "../src/membase/client";

const API_KEY = "test-full-developer-key";
const NEXT_API_KEY = "test-next-full-developer-key";
const MEMORY_NAME = "Personal";
const CAPABILITIES: MembaseCapabilities = {
    memory: { name: MEMORY_NAME, kind: "text" },
    actions: ["documents.list", "documents.get", "documents.add", "documents.delete"],
};

function assertSecretReference(reference: string): void {
    expect(reference).toMatch(/^pa-membase-[a-f0-9]{32}$/);
}

function setup(options: { initial?: unknown; failSave?: boolean; partialSave?: boolean } = {}) {
    let stored: unknown = options.initial ?? null;
    let failSave = options.failSave ?? false;
    let partialSave = options.partialSave ?? false;
    let failOldSecretClear = false;
    const secrets = new Map<string, string>();
    const saved: MembaseStoredSettings[] = [];
    const generated: string[] = [];
    let referenceCount = 0;
    const beforeRequest = jest.fn(async () => {});
    const gate: MembaseRequestGate = { beforeRequest };
    const verifyCredentials = jest.fn(async (_apiKey: string, passedGate?: MembaseRequestGate) => {
        expect(passedGate).toBe(gate);
        return CAPABILITIES;
    });
    const settings = new MembaseSettings({
        storage: {
            load: () => stored,
            save: value => {
                if (failSave) {
                    failSave = false;
                    throw new Error("synthetic storage failure");
                }
                if (partialSave) {
                    partialSave = false;
                    stored = value;
                    saved.push(value);
                    throw new Error("synthetic partial persistence failure");
                }
                stored = value;
                saved.push(value);
            },
            clear: () => { stored = null; },
        },
        secrets: {
            getSecret: reference => secrets.get(reference) ?? null,
            setSecret: (reference, value) => {
                assertSecretReference(reference);
                if (failOldSecretClear && value === "" && reference === generated[0]) {
                    throw new Error("synthetic old-secret cleanup failure");
                }
                secrets.set(reference, value);
            },
        },
        verifyCredentials,
        createSecretReference: () => {
            referenceCount += 1;
            const reference = `pa-membase-${referenceCount.toString(16).padStart(32, "0")}`;
            generated.push(reference);
            return reference;
        },
    });

    async function connect(apiKey = API_KEY): Promise<void> {
        await settings.save({
            apiKey,
            memoryName: MEMORY_NAME,
            informedVersion: MEMBASE_INFORMED_VERSION,
            directories: [],
        }, gate);
    }

    return {
        settings, connect, gate, beforeRequest, generated, saved, secrets, verifyCredentials,
        get stored() { return stored; },
        failNextSave: () => { failSave = true; },
        failNextSavePartially: () => { partialSave = true; },
        failOldSecretClear: () => { failOldSecretClear = true; },
    };
}

async function failure(promise: Promise<unknown>): Promise<MembaseSettingsError> {
    try {
        await promise;
        throw new Error("Expected a Membase settings failure");
    } catch (error) {
        expect(error).toBeInstanceOf(MembaseSettingsError);
        return error as MembaseSettingsError;
    }
}

async function snapshot(settings: MembaseSettings): Promise<MembaseCredentialSnapshot> {
    return settings.getCredentialSnapshot();
}

describe("Membase device settings", () => {
    it("confirms the target before persisting a non-secret record", async () => {
        const app = setup();

        await app.connect();

        expect(app.verifyCredentials).toHaveBeenCalledWith(API_KEY, app.gate);
        expect(app.stored).toEqual({
            version: 1,
            secretReference: app.generated[0],
            memory: { name: MEMORY_NAME, kind: "text" },
            informedVersion: MEMBASE_INFORMED_VERSION,
            directories: [],
        });
        expect(app.secrets.get(app.generated[0])).toBe(API_KEY);
        expect(JSON.stringify(app.stored)).not.toContain(API_KEY);
        expect(await app.settings.getCredentialStatus()).toBe("configured");
        expect((await snapshot(app.settings)).apiKey).toBe(API_KEY);
    });

    it("stores and returns explicit multi-memory follow mode", async () => {
        const app = setup();
        app.verifyCredentials.mockImplementationOnce(async (): Promise<MembaseCapabilities> => ({
            ...CAPABILITIES,
            memory: null,
        }));

        await app.settings.save({
            apiKey: API_KEY,
            memoryName: null,
            informedVersion: MEMBASE_INFORMED_VERSION,
            directories: [],
        }, app.gate);

        expect(app.stored).toMatchObject({ memory: null, directories: [] });
        expect((await snapshot(app.settings)).settings.memory).toBeNull();
    });

    it("clears directory authorization when connecting a new target", async () => {
        const app = setup();

        await app.settings.save({
            apiKey: API_KEY,
            memoryName: MEMORY_NAME,
            informedVersion: MEMBASE_INFORMED_VERSION,
            directories: ["Notes"],
        }, app.gate);

        expect(app.stored).toMatchObject({ directories: [] });
    });

    it("rejects an unknown informed version before verification", async () => {
        const app = setup();

        await expect(app.settings.save({
            apiKey: API_KEY,
            memoryName: MEMORY_NAME,
            informedVersion: "2026-12-22",
            directories: [],
        }, app.gate)).rejects.toThrow("invalid-input");
        expect(app.verifyCredentials).not.toHaveBeenCalled();
    });

    it.each([
        ["a different target", { ...CAPABILITIES, memory: { name: "Other", kind: "text" } }],
    ] as [string, MembaseCapabilities][])("does not persist credentials after verification returns %s", async (_name, capabilities) => {
        const app = setup();
        app.verifyCredentials.mockImplementationOnce(async (): Promise<MembaseCapabilities> => capabilities);

        const error = await failure(app.settings.save({
            apiKey: API_KEY,
            memoryName: MEMORY_NAME,
            informedVersion: MEMBASE_INFORMED_VERSION,
            directories: [],
        }, app.gate));

        expect(error.code).toBe("target-mismatch");
        expect(app.stored).toBeNull();
        expect(app.secrets.size).toBe(0);
        expect(await app.settings.getCredentialStatus()).toBe("not-configured");
    });

    it("replaces the secret reference, clears the old secret, and invalidates old revisions", async () => {
        const app = setup();
        await app.connect();
        const oldSnapshot = await snapshot(app.settings);

        await app.connect(NEXT_API_KEY);

        expect(app.stored).toMatchObject({ secretReference: app.generated[1] });
        expect(app.secrets.get(app.generated[0])).toBe("");
        expect(app.secrets.get(app.generated[1])).toBe(NEXT_API_KEY);
        await expect(app.settings.getCredentialSnapshot(oldSnapshot.revision)).rejects.toThrow("changing");
        const nextSnapshot = await snapshot(app.settings);
        expect(nextSnapshot).toMatchObject({ revision: 2, apiKey: NEXT_API_KEY });
    });

    it("updates directories locally, invalidates the old revision, and does not rewrite the secret", async () => {
        const app = setup();
        await app.connect();
        const oldSnapshot = await snapshot(app.settings);

        app.settings.setDirectories(["Team", "/"], oldSnapshot.revision);

        expect(app.stored).toMatchObject({ directories: ["Team", "/"] });
        expect(app.settings.getRevision()).toBe(oldSnapshot.revision + 1);
        expect(app.secrets.get(app.generated[0])).toBe(API_KEY);
        await expect(app.settings.getCredentialSnapshot(oldSnapshot.revision)).rejects.toThrow("changing");
        expect(app.verifyCredentials).toHaveBeenCalledTimes(1);
    });

    it.each([
        { name: "a non-root absolute path", directories: ["/Team"] },
        { name: "an empty path", directories: [""] },
        { name: "a whitespace-only path", directories: [" "] },
    ])("rejects invalid directory authorization for $name", async ({ directories }) => {
        const app = setup();
        await app.connect();

        expect(() => app.settings.setDirectories(directories, 1)).toThrow(MembaseSettingsError);
        expect(app.stored).toMatchObject({ directories: [] });
        expect(app.settings.getRevision()).toBe(1);
    });

    it("rejects directory updates for an unknown informed version", async () => {
        const app = setup();
        await app.connect();
        app.saved[0].informedVersion = "2026-12-22";

        expect(() => app.settings.setDirectories(["Team"], 1)).toThrow(MembaseSettingsError);
        expect(await app.settings.getCredentialStatus()).toBe("invalid-record");
        await expect(snapshot(app.settings)).rejects.toThrow(MembaseSettingsError);
        expect(app.secrets.get(app.generated[0])).toBe(API_KEY);
        expect(app.verifyCredentials).toHaveBeenCalledTimes(1);
        expect(app.stored).toMatchObject({ informedVersion: "2026-12-22", directories: [] });
        expect(app.settings.getRevision()).toBe(1);

        await app.settings.disconnect();

        expect(app.stored).toBeNull();
        expect(app.secrets.get(app.generated[0])).toBe("");
        expect(app.settings.getRevision()).toBe(2);
    });

    it("compensates when persistence fails by clearing the unused secret and retaining the old key", async () => {
        const app = setup();
        await app.connect();
        app.failNextSave();

        const error = await failure(app.connect(NEXT_API_KEY));

        expect(error.code).toBe("save-failed");
        expect(app.saved.at(-1)).toEqual(app.saved[0]);
        expect(app.secrets.get(app.generated[0])).toBe(API_KEY);
        expect(app.secrets.get(app.generated[1])).toBe("");
        expect((await snapshot(app.settings)).apiKey).toBe(API_KEY);
    });

    it("restores the previous record and clears the unused secret when persistence partially fails", async () => {
        const app = setup();
        await app.connect();
        app.failNextSavePartially();

        const error = await failure(app.connect(NEXT_API_KEY));

        expect(error.code).toBe("save-failed");
        expect(app.stored).toEqual(app.saved[0]);
        expect(app.secrets.get(app.generated[0])).toBe(API_KEY);
        expect(app.secrets.get(app.generated[1])).toBe("");
    });

    it("reports old-secret cleanup failure while keeping the verified replacement usable", async () => {
        const app = setup();
        await app.connect();
        app.failOldSecretClear();

        const error = await failure(app.connect(NEXT_API_KEY));

        expect(error.code).toBe("cleanup-failed");
        expect(app.secrets.get(app.generated[0])).toBe(API_KEY);
        expect(app.secrets.get(app.generated[1])).toBe(NEXT_API_KEY);
        expect((await snapshot(app.settings)).apiKey).toBe(NEXT_API_KEY);
    });

    it.each([
        { name: "corrupt record", stored: { version: 1, secretReference: 7 } },
        { name: "missing memory", stored: {
            version: 1,
            secretReference: "pa-membase-00000000000000000000000000000001",
            informedVersion: MEMBASE_INFORMED_VERSION,
            directories: [],
        } },
        { name: "missing secret", stored: {
            version: 1,
            secretReference: "pa-membase-00000000000000000000000000000001",
            memory: { name: MEMORY_NAME, kind: "text" },
            informedVersion: MEMBASE_INFORMED_VERSION,
            directories: [],
        } },
    ])("does not fall back to an unusable authorization for $name", async ({ stored }) => {
        const app = setup({ initial: stored });
        const missingMemory = stored.memory === undefined;
        if (missingMemory) {
            app.secrets.set("pa-membase-00000000000000000000000000000001", API_KEY);
        }

        expect(await app.settings.getCredentialStatus()).toBe(stored.secretReference === 7 || missingMemory
            ? "invalid-record"
            : "missing-secret");
        await expect(app.settings.getCredentialSnapshot()).rejects.toThrow(MembaseSettingsError);
        if (!missingMemory) expect(app.secrets.size).toBe(0);
    });

    it("disconnect invalidates first, removes local authorization and its own secret, and makes no request", async () => {
        const app = setup();
        await app.connect();
        const oldSnapshot = await snapshot(app.settings);

        await app.settings.disconnect();

        expect(app.settings.getRevision()).toBe(oldSnapshot.revision + 1);
        await expect(app.settings.getCredentialSnapshot(oldSnapshot.revision)).rejects.toThrow("changing");
        expect(app.stored).toBeNull();
        expect(app.secrets.get(app.generated[0])).toBe("");
        expect(await app.settings.getCredentialStatus()).toBe("not-configured");
        expect(app.verifyCredentials).toHaveBeenCalledTimes(1);
    });

    it("rechecks the lifecycle gate after credential verification before replacing secrets", async () => {
        const app = setup();
        await app.connect();
        app.beforeRequest.mockImplementationOnce(async () => {
            throw new Error("operation withdrawn");
        });

        const error = await failure(app.connect(NEXT_API_KEY));

        expect(error.code).toBe("changing");
        expect(app.stored).toEqual(app.saved[0]);
        expect(app.secrets.get(app.generated[0])).toBe(API_KEY);
        expect(app.secrets.has(app.generated[1])).toBe(false);
    });

    it("disconnect invalidates an in-flight connection before it can write a new secret", async () => {
        const app = setup();
        await app.connect();
        let resolveVerification!: (capabilities: MembaseCapabilities) => void;
        app.verifyCredentials.mockImplementationOnce(() => new Promise(resolve => {
            resolveVerification = resolve;
        }));
        const saving = app.connect(NEXT_API_KEY);
        await Promise.resolve();
        const disconnecting = app.settings.disconnect();
        resolveVerification(CAPABILITIES);

        const error = await failure(saving);
        await disconnecting;

        expect(error.code).toBe("changing");
        expect(app.stored).toBeNull();
        expect(app.secrets.get(app.generated[0])).toBe("");
        expect(app.secrets.has(app.generated[1])).toBe(false);
        expect(app.verifyCredentials).toHaveBeenCalledTimes(2);
    });
});
