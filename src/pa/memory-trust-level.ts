/* Copyright 2023 edonyzpc */

export const MEMORY_TRUST_THRESHOLDS = { level1: 10, level2: 30 } as const;
export const DEFAULT_CONFIRMED_MEMORY_COUNT = 0;

export type MemoryTrustLevel = 0 | 1 | 2;

export function normalizeConfirmedMemoryCount(value: unknown): number {
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
        ? value
        : DEFAULT_CONFIRMED_MEMORY_COUNT;
}

export function getMemoryTrustLevel(confirmedCount: number): MemoryTrustLevel {
    if (confirmedCount >= MEMORY_TRUST_THRESHOLDS.level2) return 2;
    if (confirmedCount >= MEMORY_TRUST_THRESHOLDS.level1) return 1;
    return 0;
}
