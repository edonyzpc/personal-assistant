/* Copyright 2023 edonyzpc */

import type { App } from "obsidian";

import type { GraphBoundarySnapshotSource } from "../graph/graph-boundary-snapshot";
import type { MemorySearchPort } from "../memory/MemorySearchPort";
import type { AgentRunCoordinatorPort } from "./agent-run-coordinator";
import type { AgentCapabilityTier } from "./capability-types";
import type { MemoryManagementReadPort } from "./memory-management-types";
import type { MemoryActionPort } from "./memory-action-types";
import type { ConversationHistorySearchPort } from "./conversation-history-tool";
import type { AgentInsightStagePort } from "./agent-insight-tool";
import type { InsightReadPort } from "../pa/insight-read-port";
import type { InsightActionPort } from "../pa/insight-action-port";
import type { AIConnectionsSettings } from './ai-connection-types';
import type { ResolvedChatContextWindow } from './chat-model-context-window';

export type { MemoryManagementReadPort };
import type {
    VaultObservationEvidence,
    VaultObservationRevalidation,
    VaultObservationRevalidationOptions,
} from "./vault-observation-evidence";
import type {
    RetrievalDiagnosticEventInput,
    RetrievalDiagnosticRecorder,
    RetrievalDiagnosticSurface,
} from "./retrieval-diagnostics";

export interface RetrievalOptimizationFlags {
    lexicalProfile?: boolean;
    strictReranker?: boolean;
    graphPpr?: boolean;
    relaxedRecovery?: boolean;
}

export interface LatestMemorySourceMaterial {
    path: string;
    markdown: string;
    mtime: number;
    size: number;
}

export interface TaskSourceConfigurationSnapshot {
    epoch: string;
    isPathAllowed: (path: string) => boolean;
    memoryAllowed: boolean;
    webAllowed: boolean;
}

/**
 * Narrow host interface for AI services.
 *
 * Keeps PaAgentRuntime and ChatService behind the plugin boundary while
 * exposing only the settings, Memory search port, and vault metadata they use.
 */
export interface AiServiceHost {
    readonly agentDebug?: import("./agent-debug-port").AgentDebugPort;
    readonly app: App;
    readonly settings: {
        debug: boolean;
        aiProvider: string;
        baseURL: string;
        chatModelName: string;
        policyModelName: string;
        embeddingModelName: string;
        qwenThinkingEnabled: boolean;
        webSearchEnabled: boolean;
        licenseTier: AgentCapabilityTier;
        memoryEnabled: boolean;
        retrievalOptimizationFlags?: RetrievalOptimizationFlags;
        operationsProactiveSaveSuggestionsEnabled: boolean;
        statisticsVaultId: string;
        aiConnections?: AIConnectionsSettings;
    };

    /** Structured debug log (no-op when debug is false). */
    log(message: string, ...args: unknown[]): void;

    /**
     * Local, content-free calibration sink. The surface is a separate trusted
     * argument so event producers cannot relabel an event through its payload.
     * It is a no-op unless explicitly activated.
     */
    recordRetrievalDiagnostic?(
        surface: RetrievalDiagnosticSurface,
        event: RetrievalDiagnosticEventInput,
    ): void;

    /** Invocation-scoped, surface-bound sink; late completions cannot enter a later session. */
    createRetrievalDiagnosticRecorder?(
        surface: RetrievalDiagnosticSurface,
    ): RetrievalDiagnosticRecorder | undefined;

    /** Chat-only, diagnostics-session-bound cancellation probe for a dispatched graph Worker. */
    scheduleArmedGraphWorkerCancellation?(
        surface: RetrievalDiagnosticSurface,
        cancel: () => void,
    ): boolean;

    /** Live retrieval gate for runtimes whose settings object is an invocation snapshot. */
    isGraphPprEnabled?(): boolean;

    /** Live retrieval flags; never infer enabled from a stale runtime settings snapshot. */
    getRetrievalOptimizationFlags?(): Readonly<RetrievalOptimizationFlags>;

    /** Stable identity for the current retrieval-flag policy. */
    getRetrievalOptimizationEpoch?(): string;

    /** Observe persisted settings changes; the returned function must detach the listener. */
    onSettingsChanged?(listener: () => void | Promise<void>): () => void;

    /** Resolve the configured provider API token. */
    getAPIToken(): Promise<string>;
    getAIConnectionToken?(connectionId: string): Promise<string>;
    getAIConnectionCredentialRevision?(connectionId: string): number;
    getAIConnectionChatContextWindow?(connectionId: string, thinking?: boolean): ResolvedChatContextWindow;

    /** Whether the operations agent is enabled after runtime gates. */
    readonly isOperationsAgentEnabled: boolean;

    /** Build optional Memory extraction prompt context for PA Agent turns. */
    getMemoryExtractionPromptContext(): Record<string, unknown> | undefined;
    /** Live governed Personal claim/revision admission for historical input ancestry. */
    isPersonalSourceCurrent?(source: Extract<import('./generation-input-snapshot').GenerationInputPersonalSource,
        { state: 'identified' }>): boolean;
    /** Capture governed style revisions before admitting historical Writing material. */
    captureWritingStyleSourceValidity?(revisionIds: readonly string[]): Promise<{ isCurrent(this: void): boolean }>;

    /** Search/read Memory through a narrow port. */
    readonly memorySearch: MemorySearchPort;

    /** Read-only Memory Control Center/governance/history projections; absent means unavailable. */
    readonly memoryManagement?: MemoryManagementReadPort;

    /** Existing Type-C and Saved Insight read models; no refresh or write capability. */
    readonly insightRead?: InsightReadPort;

    /** Explicit Saved Insight and Review actions through existing durable stores. */
    readonly insightActions?: InsightActionPort;

    /** Narrow governed Memory action port; absent disables the fixed action tool. */
    readonly memoryActions?: MemoryActionPort;
    /** On-demand retained-conversation search; absent disables the fixed read tool. */
    readonly conversationHistory?: ConversationHistorySearchPort;
    /** Structured insight proposal/revision staging port. */
    readonly agentInsightActions?: AgentInsightStagePort;
    /** Request-relevant governed insight projection; ordinary background excludes it. */
    getAgentInsightPromptContext?(prompt: string, allowsDependency: (dependency: import("./input-lineage").InputDependency) => boolean): {
        context: import("./context/PaAgentContextProjector").PaAgentInjectedContext["agentInsightContext"];
        selections: NonNullable<import("./context/PaAgentContextProjector").PaAgentInjectedContext["agentInsightSelections"]>;
        dependencies: NonNullable<import("./context/PaAgentContextProjector").PaAgentInjectedContext["agentInsightDependencies"]>;
    };

    /**
     * Return one invocation-local, epoch-checked graph source. The classifier
     * is Host-owned so excluded Markdown can remain opaque without exposing it
     * as provider evidence, while generated/non-Markdown paths stay blocked.
     */
    getGraphBoundarySnapshotSource?(): GraphBoundarySnapshotSource | undefined;

    /**
     * Content/privacy epoch for one consumer. It changes on vault mutations and
     * Data Boundary policy changes, allowing a bounded group of latest-source
     * reads to be sealed before provider use.
     */
    getMemoryEvidenceEpoch?(): string;
    /** Original Pagelet owner epoch, for first Chat intake of its finite read observations. */
    getPageletEvidenceEpoch?(): string;
    /** Current Pagelet/Memory source permission domain, without reading note bodies. */
    getPageletHistorySourcePolicyPaths?(): readonly string[];
    /** Original Pagelet source owner predicate; Chat additionally enforces its own boundary. */
    isPageletSourcePathAllowed?(path: string): boolean;

    /** Live authority/identity fence for sealing cooperatively validated input ancestry. */
    getTaskSourceAuthorityEpoch?(): string;

    /** Low-frequency source configuration changes, consumed at the next Agent loop boundary. */
    getTaskSourceConfigurationEpoch?(): string;

    /** Capture the policy used by one loop; later settings changes belong to the next loop. */
    captureTaskSourceConfiguration?(): TaskSourceConfigurationSnapshot;

    /** Whether a vault path may be used as Memory evidence under current privacy settings. */
    isDataBoundaryAllowedPath?(this: void, path: string): boolean;

    /** Stable latest Markdown read after the current consumer's full Data Boundary policy. */
    readLatestMemorySource?(path: string, signal?: AbortSignal): Promise<LatestMemorySourceMaterial | null>;

    /** Revalidate a trusted, body-free vault observation without executing a tool. */
    revalidateVaultObservation?(
        evidence: VaultObservationEvidence,
        options?: VaultObservationRevalidationOptions,
    ): Promise<VaultObservationRevalidation>;

    /** Optional capacity-one coordinator shared by Chat and Pagelet Agent runs. */
    readonly agentRunCoordinator?: AgentRunCoordinatorPort;
}
