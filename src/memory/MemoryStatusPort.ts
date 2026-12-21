/* Copyright 2023 edonyzpc */

import type { MemoryMaintenancePlan, MemoryStatusSnapshot } from "../memory-manager";

/**
 * Narrow Memory status/control port consumed by chat UI.
 */
export interface MemoryStatusPort {
    getMaintenancePlan(): Promise<MemoryMaintenancePlan>;
    prepareFromCommand(target?: ChatNotificationTarget): Promise<void>;
    updateFromCommand(target?: ChatNotificationTarget): Promise<void>;
    getStatusSnapshot(): MemoryStatusSnapshot;
    showPreparationProgress(target?: ChatNotificationTarget): boolean;
    showTechnicalStatus(target?: ChatNotificationTarget, mode?: MemoryStatusDisplayMode): void;
    onStatusChanged(listener: () => void | Promise<void>): () => void;
}

export type MemoryStatusDisplayMode = "status" | "progress";

export interface ChatNotificationTarget {
    notify(message: string, duration?: number): boolean;
    showMemory(card: ChatMemoryCard | null): void;
    readonly disposed?: boolean;
}

export interface ChatMemoryCard {
    title: string;
    summary: string;
    summaryTone?: "warning" | "danger";
    details: { label: string; value: string; tone?: "warning" | "danger" }[];
    notes: string[];
    progress?: {
        message: string;
        done?: number;
        total?: number;
        onCancel?: () => void;
        cancelDisabled?: boolean;
    };
    onClose?: () => void;
}
