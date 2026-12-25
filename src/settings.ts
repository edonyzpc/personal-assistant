/* Copyright 2023 edonyzpc */

import { App, Modal, Notice, Platform, Plugin, PluginSettingTab, Setting, debounce, setIcon } from "obsidian";
import type { ToggleComponent } from "obsidian";
import { createSourceScopeSettingState, renderSourceScopeSetting } from "./settings/source-scope-setting";
import {
    deriveDisplayPreset,
    PROVIDER_PRESETS,
} from "./ai-services/legacy-provider-presets";
import {
    mountFeaturedImageOptionsEditor,
    type FeaturedImageDefaultsPatch,
    type FeaturedImageOptionsModalHost,
} from "./settings/featured-image-options-modal";
import { mountGraphOptionsEditor, type GraphOptionsPatch } from "./settings/graph-options-modal";

import type {
    AIProviderConfigurationPatch,
    ImageGenerationConnectionPatch,
} from "./ai-services/plugin-configuration";
import type { APITokenCacheState } from "./ai-services/ai-utils";
import {
    type AIConnection,
    type AIPurpose,
    type AIConnectionsSettings,
} from "./ai-services/ai-connection-types";
import { resolveAIConnection } from "./ai-services/ai-connection-resolver";
import type { PluginAIConfiguration } from "./ai-services/plugin-configuration";
import {
    AIConnectionsSettingsView,
    type PendingAIPreview,
    type PendingAISelection,
} from "./components/ai-connections-settings";
import { getVaultApiTokenId, KEYCHAIN_API_TOKEN_ID } from "./utils";
import type { ImageGenerationConnection } from "./ai-services/image-generation-connection";
import { DEFAULT_GHOST_SETTINGS, normalizeGhostSettings, type GhostPublishingConfiguration, type GhostPublishingSettings } from "./ghost-publishing/configuration";
import { renderGhostPublishingSettings, type GhostSettingsDisposer } from "./ghost-publishing/settings-ui";
import { renderMembaseSettings, type MembaseSettingsDisposer } from "./membase/settings-ui";
import type { MembasePluginIntegration } from "./plugin/membase-integration";
import type { AISetupResult } from "./chat/ChatHost";
import type { ImageAssetService } from "./chat/image-assets";
import type { ImageGenerationService } from "./chat/image-generation-service";
import { mountImageManagementContent } from "./chat/image-management-modal";
import { getWritingSceneDisplayValues, normalizeWritingScene } from './chat/writing-style-service';
import type { WritingStyleScene } from './pa/writing-style';
import { DEFAULT_NOTE_TEMPLATE } from "./note-template";
import { isRecord } from "./pa/helpers";
import { getDashScopeImageGenerationEndpoint, isDashScopeCompatibleBaseURL } from "./ai-services/ai-utils";
import { confirmUserAction } from "./confirm";
import {
    PAGELET_DEFAULTS,
    mergePageletSettings,
    renderPageletSourceExclusions,
    renderPageletPreferences,
    type PageletSettings,
} from "./settings/pagelet";
import { getPageletUiLanguage } from "./locales/pagelet";
import { getPluginUiLanguage, pluginT, type PluginMessageKey, type PluginLookupKey } from "./locales/plugin";
import { LEGACY_CONFIG_DIR } from "./obsidian-paths";
import { getPlatformDocument } from "./platform-dom";
import { MOCK_LICENSE_TIER, type AgentCapabilityTier } from "./ai-services/capability-types";
import {
    QUICK_CAPTURE_DEFAULTS,
    mergeQuickCaptureSettings,
    normalizeQuickCaptureDestination,
    normalizeQuickCaptureInboxPath,
    type QuickCaptureSettings,
} from "./quick-capture";
import { normalizeReviewQueueState, type ReviewQueueItem } from "./pa/review-queue-store";
import {
    normalizeMemoryGovernanceState,
    type ConfirmedMemoryRecord,
} from "./pa/memory-governance-store";
import {
    DEFAULT_CONFIRMED_MEMORY_COUNT,
    getMemoryTrustLevel,
    normalizeConfirmedMemoryCount,
} from "./pa/memory-trust-level";
import type {
    MemoryControlCenterEffect,
    MemoryControlCenterItem,
    MemoryControlCenterLifecycle,
    MemoryControlCenterOrigin,
    MemoryControlCenterSnapshot,
    MemoryInsightSourceMessage,
} from "./pa/memory-control-center";
import type { MemoryRecordActionResult } from "./memory/plugin-governance-actions";
import type { SettingsPermissionPatch } from "./plugin/settings-persistence";
import type { MemoryManager, MemoryStatusSnapshot } from "./memory-manager";
import type { VSS } from "./vss";
import {
    normalizeMaintenanceMoveActionLog,
    type MaintenanceMoveActionLogEntry,
} from "./pa/maintenance-review-apply";
import {
    normalizeSavedInsightState,
    type SavedInsight,
} from "./pa/saved-insight-store";
import {
    normalizeRetrievalHabitProfileSettings,
    RETRIEVAL_HABIT_PROFILE_DEFAULTS,
    type RetrievalHabitProfileSettings,
} from "./pa/retrieval-habit-profile";
import {
    DATA_CLEANUP_GROUPS,
    DEFAULT_DATA_BOUNDARY_POLICY,
    PROVIDER_DISCLOSURE_REASONS,
    type DataCleanupGroup,
    type GeneratedNotePolicy,
    type ProviderDisclosureReason,
} from "./pa/contracts";
import SOURCE_HAN_SERIF_OFL_TEXT from "../licenses/source-han-serif-OFL-1.1.txt";

export const BUNDLED_SHARE_CARD_FONT_LICENSE_TEXT = SOURCE_HAN_SERIF_OFL_TEXT;

class BundledFontLicenseModal extends Modal {
    constructor(
        app: App,
        private readonly title: string,
    ) {
        super(app);
    }

    onOpen(): void {
        this.modalEl.addClass("pa-bundled-font-license-modal-shell");
        this.titleEl.setText(this.title);
        const licenseEl = this.contentEl.createEl("pre", {
            cls: "pa-bundled-font-license-text",
        });
        licenseEl.textContent = BUNDLED_SHARE_CARD_FONT_LICENSE_TEXT;
    }

    onClose(): void {
        this.contentEl.empty();
    }
}

export type FeaturedImageModel = "wan2.7-image" | "wan2.7-image-pro";

const FEATURED_IMAGE_MODELS: readonly FeaturedImageModel[] = [
    "wan2.7-image",
    "wan2.7-image-pro",
];
const FEATURED_IMAGE_COUNT_MAX = 4;

export interface DataBoundarySettings {
    /** Content-free permission epoch; narrowing then widening cannot revive revoked copies. */
    sourceRevocationEpoch?: string;
    excludedFolders: string[];
    excludedTags: string[];
    generatedNotePolicy: GeneratedNotePolicy;
    providerDisclosureReasons: ProviderDisclosureReason[];
    cleanupGroups: DataCleanupGroup[];
}

export interface ReviewQueueSettings {
    enabled: boolean;
    items: ReviewQueueItem[];
}

export const REVIEW_QUEUE_DEFAULTS: Readonly<ReviewQueueSettings> = Object.freeze({
    enabled: true,
    items: [],
});

export interface ContextPagerSettings {
    enabled: boolean;
}

export const CONTEXT_PAGER_DEFAULTS: Readonly<ContextPagerSettings> = Object.freeze({
    enabled: true,
});

export interface SavedInsightSettings {
    items: SavedInsight[];
}

export const SAVED_INSIGHT_DEFAULTS: Readonly<SavedInsightSettings> = Object.freeze({
    items: [],
});

export interface MemoryGovernanceSettings {
    records: ConfirmedMemoryRecord[];
}

export const MEMORY_GOVERNANCE_DEFAULTS: Readonly<MemoryGovernanceSettings> = Object.freeze({
    records: [],
});

export interface MaintenanceReviewSettings {
    actionLog: MaintenanceMoveActionLogEntry[];
}

export const DATA_BOUNDARY_DEFAULTS: Readonly<DataBoundarySettings> = Object.freeze({
    excludedFolders: [...DEFAULT_DATA_BOUNDARY_POLICY.excludedFolders],
    excludedTags: [...DEFAULT_DATA_BOUNDARY_POLICY.excludedTags],
    generatedNotePolicy: DEFAULT_DATA_BOUNDARY_POLICY.generatedNotePolicy,
    providerDisclosureReasons: [...PROVIDER_DISCLOSURE_REASONS],
    cleanupGroups: [...DATA_CLEANUP_GROUPS],
});

export interface MemoryExtractionConsentSettings {
    state: "unconfirmed" | "confirmed" | "paused";
    version: 1;
    confirmedAt?: string;
}

export const MEMORY_EXTRACTION_CONSENT_VERSION = 1;
/** Product defaults migration, not evidence of a user confirmation. */
export const LEARNING_DEFAULTS_VERSION = 1;
export interface LearningPreferences {
    version: 1;
    memoryExtraction: "default" | "enabled" | "disabled";
    habitLearning: "default" | "enabled" | "disabled";
}

export const MEMORY_EXTRACTION_CONSENT_DEFAULTS: Readonly<MemoryExtractionConsentSettings> = Object.freeze({
    state: "unconfirmed",
    version: MEMORY_EXTRACTION_CONSENT_VERSION,
});

export function normalizeFeaturedImageModel(value: unknown): FeaturedImageModel {
    return FEATURED_IMAGE_MODELS.includes(value as FeaturedImageModel)
        ? value as FeaturedImageModel
        : "wan2.7-image";
}

export function normalizeFeaturedImageCount(value: unknown, maximum = FEATURED_IMAGE_COUNT_MAX): number {
    const numericValue = typeof value === "number"
        ? value
        : typeof value === "string" && value.trim() !== ""
            ? Number(value)
            : Number.NaN;

    if (!Number.isFinite(numericValue)) {
        return 1;
    }

    return Math.min(Math.max(Math.floor(numericValue), 1), maximum);
}

export interface PluginManagerSettings {
    debug: boolean;
    tagStyleEnabled: boolean;
    targetPath: string;
    fileFormat: string;
    author: string;
    noteTemplate: string;
    recordIndexPath: string;
    previewLimits: number;
    previewTags: string[];
    localGraph: {
        notice: string,
        type: string,
        depth: number,
        showTags: boolean,
        showAttach: boolean,
        showNeighbor: boolean,
        collapse: boolean,
        autoColors: boolean,
    };
    enableGraphColors: boolean;
    colorGroups: {
        query: string,
        color: {
            a: number,
            rgb: number,
        }
    }[];
    statisticsType: string;
    statsPath: string;
    statisticsVaultId: string;
    statisticsSyncEnabled: boolean;
    displaySectionCounts: boolean;
    countComments: boolean;
    animation: boolean;
    // AI模型配置
    aiProvider: string; // 'qwen' | 'openai'
    aiProviderPreset?: string;
    /** Saved connections are opt-in until the explicit legacy migration succeeds. */
    aiConnections?: AIConnectionsSettings;
    baseURL: string;
    chatModelName: string;
    policyModelName: string;
    embeddingModelName: string;
    embeddingV4MigrationNoticeDismissed: boolean;
    memoryEnabled: boolean;
    confirmedMemoryCount: number;
    /** User-controlled pause for Level 2 automatic Memory; trust count remains monotonic. */
    memoryAutoAcceptPaused: boolean;
    memoryApprovalPolicy: "always" | "auto-refresh-after-prepare";
    showAdvancedMemoryControls: boolean;
    qwenThinkingEnabled: boolean;
    webSearchEnabled: boolean;
    licenseTier: AgentCapabilityTier;
    featuredImagePath: string;
    featuredImageModel: FeaturedImageModel;
    numFeaturedImages: number;
    /** Shared by Chat image creation and Featured Image. Legacy settings inherit Chat. */
    imageGenerationConnectionMode: "inherit-chat" | "dedicated-wan";
    imageGenerationBaseURL: string;
    imageGenerationConnectionRevision: number;
    imageGenerationFirstUseNoticeShown: boolean;
    /** Non-secret publishing preferences; each desktop keeps its own Integration key. */
    ghostPublishing: GhostPublishingSettings;
    /** Separate first-use disclosure for the note-to-image text preparation call. */
    featuredImageTextPreparationNoticeShown: boolean;
    memoryExtractionEnabled: boolean;
    learningPreferences?: LearningPreferences;
    memoryExtractionNoticeDismissed: boolean;
    memoryExtractionIncludeVaultInsights: boolean;
    memoryExtractionConsent: MemoryExtractionConsentSettings;
    vssCacheExcludePath: string[];
    /** Internal rollback controls for B-125. Absent values use build defaults. */
    retrievalOptimizationFlags?: {
        lexicalProfile?: boolean;
        strictReranker?: boolean;
        graphPpr?: boolean;
        relaxedRecovery?: boolean;
    };
    /** Offer at most one quiet save suggestion in a qualifying conversation. */
    operationsProactiveSaveSuggestionsEnabled: boolean;
    /** Low-friction raw note capture. AI post-processing stays disabled until its slice is complete. */
    quickCapture: QuickCaptureSettings;
    /** Shared Data Boundary policy for source selection and provider disclosure. */
    dataBoundary: DataBoundarySettings;
    /** Local shared Review Queue state. Stored in plugin data, never Markdown. */
    reviewQueue: ReviewQueueSettings;
    /** User-readable read-only trace of sources and memories used for a run. */
    contextPager: ContextPagerSettings;
    /** Local Saved Insight ledger state. */
    savedInsights: SavedInsightSettings;
    /** Local Confirmed Memory governance shell state. */
    memoryGovernance: MemoryGovernanceSettings;
    /** Historical actions from manual Pagelet Maintenance Review. */
    maintenanceReview: MaintenanceReviewSettings;
    /** Last structure-based cross-note pattern detection run timestamp. */
    lastPatternDetectionAt?: string;
    /** Global Focus Mode: suppress all PA-initiated proactive behavior. */
    focusMode: boolean;
    /** Opt-in local aggregate recall feedback profile. */
    retrievalHabitProfile: RetrievalHabitProfileSettings;
    /**
     * Pagelet (Review Assistant) namespace. Owned by `src/settings/pagelet/`;
     * merged + rendered through the helpers exported from that module so
     * future Pagelet fields stay localized to one file.
     */
    pagelet: PageletSettings;
}

export const DEFAULT_SETTINGS: PluginManagerSettings = {
    debug: false,
    tagStyleEnabled: false,
    targetPath: ".",
    fileFormat: "YYYY-MM-DD",
    author: "",
    noteTemplate: "",
    recordIndexPath: "",
    previewLimits: 5,
    previewTags: [],
    localGraph: {
        notice: "Opened local graph for current note.",
        type: "popover",
        depth: 2,
        showTags: true,
        showAttach: true,
        showNeighbor: true,
        collapse: false,
        autoColors: false,
    },
    enableGraphColors: false,
    colorGroups: [
        {
            query: "path:/",
            color: {
                a: 1,
                rgb: 6617700,
            }
        }
    ],
    statisticsType: "overview",
    statsPath: "",
    statisticsVaultId: "",
    statisticsSyncEnabled: false,
    displaySectionCounts: false,
    countComments: false,
    animation: false,
    // AI模型配置
    aiProvider: "qwen",
    baseURL: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    chatModelName: "qwen3.6-plus",
    policyModelName: "",
    embeddingModelName: "text-embedding-v4",
    embeddingV4MigrationNoticeDismissed: false,
    memoryEnabled: true,
    confirmedMemoryCount: DEFAULT_CONFIRMED_MEMORY_COUNT,
    memoryAutoAcceptPaused: false,
    memoryApprovalPolicy: "always",
    showAdvancedMemoryControls: false,
    qwenThinkingEnabled: false,
    webSearchEnabled: false,
    licenseTier: MOCK_LICENSE_TIER,
    featuredImagePath: "",
    featuredImageModel: "wan2.7-image",
    numFeaturedImages: 1,
    imageGenerationConnectionMode: "inherit-chat",
    imageGenerationBaseURL: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    imageGenerationConnectionRevision: 0,
    imageGenerationFirstUseNoticeShown: false,
    ghostPublishing: DEFAULT_GHOST_SETTINGS,
    featuredImageTextPreparationNoticeShown: false,
    memoryExtractionEnabled: true,
    learningPreferences: { version: LEARNING_DEFAULTS_VERSION, memoryExtraction: "default", habitLearning: "default" },
    memoryExtractionNoticeDismissed: false,
    memoryExtractionIncludeVaultInsights: false,
    memoryExtractionConsent: { ...MEMORY_EXTRACTION_CONSENT_DEFAULTS },
    // Generic default — the prior list ("8.template", "9.src", "a.subjects",
    // "b.notion") was the original developer's vault layout and made no sense
    // as a fresh-install default. mergeLoadedSettings preserves any persisted
    // value, so existing users keep their configured exclusions.
    vssCacheExcludePath: [LEGACY_CONFIG_DIR],
    operationsProactiveSaveSuggestionsEnabled: true,
    quickCapture: { ...QUICK_CAPTURE_DEFAULTS },
    dataBoundary: {
        excludedFolders: [...DATA_BOUNDARY_DEFAULTS.excludedFolders],
        excludedTags: [...DATA_BOUNDARY_DEFAULTS.excludedTags],
        generatedNotePolicy: DATA_BOUNDARY_DEFAULTS.generatedNotePolicy,
        providerDisclosureReasons: [...DATA_BOUNDARY_DEFAULTS.providerDisclosureReasons],
        cleanupGroups: [...DATA_BOUNDARY_DEFAULTS.cleanupGroups],
    },
    reviewQueue: {
        enabled: REVIEW_QUEUE_DEFAULTS.enabled,
        items: [],
    },
    contextPager: {
        enabled: CONTEXT_PAGER_DEFAULTS.enabled,
    },
    savedInsights: {
        items: [],
    },
    memoryGovernance: {
        records: [],
    },
    maintenanceReview: {
        actionLog: [],
    },
    lastPatternDetectionAt: undefined,
    focusMode: false,
    retrievalHabitProfile: {
        enabled: RETRIEVAL_HABIT_PROFILE_DEFAULTS.enabled,
        state: { aggregates: [] },
    },
    // Pagelet defaults live next to the Pagelet settings module so adding a
    // field there does not require a parallel edit here.
    pagelet: { ...PAGELET_DEFAULTS },
}

interface GraphColor {
    query: string;
    color: {
        a: number,
        rgb: number,
    }
}

const QWEN_RESPONSE_OPTIONS_DASHSCOPE_DESC =
    "Qwen thinking and builtin WebSearch require Alibaba Cloud DashScope. They do not change Memory from your notes.";
const QWEN_RESPONSE_OPTIONS_NON_DASHSCOPE_DESC =
    "Qwen thinking and builtin WebSearch are available only with the DashScope OpenAI-compatible base URL.";
export const STATISTICS_SYNC_SETTING_DESC =
    "Creates Statistics history files inside this plugin's vault folder so writing history can sync across devices. Leave off to avoid ongoing Git changes from synced history.";
const PREVIEW_LIMITS_MAX = 100;
const PA_LEGAL_REPO_URL = "https://github.com/edonyzpc/personal-assistant";

export function buildPaLegalLinks(releaseTag: string) {
    const tag = releaseTag.trim() || "master";
    return Object.freeze({
        source: `${PA_LEGAL_REPO_URL}/tree/${tag}`,
        sourceArchive: `${PA_LEGAL_REPO_URL}/archive/refs/tags/${tag}.zip`,
        license: `${PA_LEGAL_REPO_URL}/blob/${tag}/LICENSE`,
        notice: `${PA_LEGAL_REPO_URL}/blob/${tag}/NOTICE`,
        thirdPartyNotices: `${PA_LEGAL_REPO_URL}/blob/${tag}/THIRD_PARTY_NOTICES.md`,
        networkPrivacyEn: `${PA_LEGAL_REPO_URL}/blob/${tag}/README.md#network-and-privacy-note`,
        networkPrivacyZh: `${PA_LEGAL_REPO_URL}/blob/${tag}/README-CN.md#网络与隐私说明`,
    });
}

/**
 * Parse an integer from user input, falling back to a known-valid value when
 * the input is empty, non-numeric, or below `min`. Prevents NaN / 0 / negative
 * values from being persisted to data.json, which downstream consumers (Local
 * Graph dimensions, preview limits, featured image counts) cannot tolerate.
 */
export function safeParseInt(value: string, fallback: number, min = 0, max?: number): number {
    const parsed = parseInt(value, 10);
    if (!Number.isFinite(parsed) || parsed < min) return fallback;
    return typeof max === "number" ? Math.min(parsed, max) : parsed;
}

export { normalizeConfirmedMemoryCount };

const DEPRECATED_SIMPLE_SETTINGS_KEYS = [
    "memoryAutoCheckBeforeChat", "skillContextEnabled", "enabledSkillIds", "operationsAgentEnabled",
    "shareAnonymousCapabilityUsage", "quietRecall", "enableMetadataUpdating", "metadatas",
    "metadataExcludePath",
] as const;
const RETIRED_OPERATIONS_AUDIT_SETTINGS_KEYS = [
    "operationsAuditIncludeContent",
    "operationsAuditRetentionDays",
] as const;
const DEPRECATED_PAGELET_SETTINGS_KEYS = [
    "preloadEnabled", "deepDiscoverEnabled", "ribbonPosition", "preloadInterval",
    "preloadPerHourCap", "preloadPerDayCap", "preloadTokenBudget",
    "scopeRecapPreparationEnabled", "scopeRecapBackgroundAuthorization",
    "scopeRecapAuthorizationContextId", "scopeRecapHighValueHints",
    "quietRecallMode", "quietRecallExplained", "quietAcknowledged",
] as const;
const DEPRECATED_WEEKLY_REVIEW_SETTINGS_KEYS = ["enabled", "preparedReviewEnabled"] as const;

export function hasDeprecatedSimpleSettingsFields(value: unknown): boolean {
    if (!isRecord(value)) return false;
    return DEPRECATED_SIMPLE_SETTINGS_KEYS.some((key) => Object.prototype.hasOwnProperty.call(value, key))
        || (isRecord(value.pagelet)
            && DEPRECATED_PAGELET_SETTINGS_KEYS.some((key) => Object.prototype.hasOwnProperty.call(value.pagelet, key)))
        || (isRecord(value.weeklyReview)
            && DEPRECATED_WEEKLY_REVIEW_SETTINGS_KEYS.some((key) => Object.prototype.hasOwnProperty.call(value.weeklyReview, key)))
        || (isRecord(value.maintenanceReview)
            && Object.prototype.hasOwnProperty.call(value.maintenanceReview, "weeklyScanEnabled"));
}

/** Exact, idempotent save projection. Never normalize consent or unrelated data here. */
export function omitDeprecatedSimpleSettingsFields<T extends object>(settings: T): T {
    const canonical = { ...settings } as T & Record<string, unknown>;
    for (const key of DEPRECATED_SIMPLE_SETTINGS_KEYS) delete canonical[key];
    if (isRecord(canonical.pagelet)) {
        const pagelet = { ...canonical.pagelet };
        for (const key of DEPRECATED_PAGELET_SETTINGS_KEYS) delete pagelet[key];
        Object.assign(canonical, { pagelet });
    }
    if (isRecord(canonical.weeklyReview)) {
        const weeklyReview = { ...canonical.weeklyReview };
        for (const key of DEPRECATED_WEEKLY_REVIEW_SETTINGS_KEYS) delete weeklyReview[key];
        if (Object.keys(weeklyReview).length > 0) Object.assign(canonical, { weeklyReview });
        else delete canonical.weeklyReview;
    }
    if (isRecord(canonical.maintenanceReview)) {
        const maintenanceReview = { ...canonical.maintenanceReview };
        delete maintenanceReview.weeklyScanEnabled;
        Object.assign(canonical, { maintenanceReview });
    }
    if (isRecord(canonical.localGraph)) {
        const localGraph = { ...canonical.localGraph };
        delete localGraph.resizeStyle;
        Object.assign(canonical, { localGraph });
    }
    return canonical;
}

/**
 * Merge data.json contents with DEFAULT_SETTINGS, preserving default values
 * for nested object fields whose siblings the user never customized.
 *
 * Object.assign is shallow, so `localGraph: { depth: 3 }` in data.json would
 * otherwise replace the entire DEFAULT_SETTINGS.localGraph object and lose
 * defaults for showTags / showAttach / autoColors. Arrays are
 * shallow-normalized so malformed data.json values cannot crash settings render.
 */
export function mergeLoadedSettings(loaded: unknown): PluginManagerSettings {
    const loadedWithoutRetiredAudit = omitRetiredOperationsAuditSettingsFields(isRecord(loaded) ? loaded : {});
    const loadedObject = omitDeprecatedSimpleSettingsFields(loadedWithoutRetiredAudit);
    const loadedPagelet = isRecord(loadedObject.pagelet) ? loadedObject.pagelet : {};
    const merged = Object.assign({}, DEFAULT_SETTINGS, loadedObject) as PluginManagerSettings;
    merged.tagStyleEnabled = loadedObject.tagStyleEnabled === true;
    const loadedLocalGraph = isRecord(loadedObject.localGraph)
        ? loadedObject.localGraph as Partial<typeof DEFAULT_SETTINGS.localGraph>
        : undefined;
    merged.localGraph = {
        ...DEFAULT_SETTINGS.localGraph,
        ...(loadedLocalGraph ?? {}),
    };
    merged.previewTags = normalizeStringArray(loadedObject.previewTags, DEFAULT_SETTINGS.previewTags);
    merged.vssCacheExcludePath = normalizeStringArray(loadedObject.vssCacheExcludePath, DEFAULT_SETTINGS.vssCacheExcludePath);
    const loadedRetrievalFlags = isRecord(loadedObject.retrievalOptimizationFlags)
        ? loadedObject.retrievalOptimizationFlags
        : undefined;
    merged.retrievalOptimizationFlags = loadedRetrievalFlags
        ? {
            lexicalProfile: typeof loadedRetrievalFlags.lexicalProfile === "boolean"
                ? loadedRetrievalFlags.lexicalProfile
                : undefined,
            strictReranker: typeof loadedRetrievalFlags.strictReranker === "boolean"
                ? loadedRetrievalFlags.strictReranker
                : undefined,
            graphPpr: typeof loadedRetrievalFlags.graphPpr === "boolean"
                ? loadedRetrievalFlags.graphPpr
                : undefined,
            relaxedRecovery: typeof loadedRetrievalFlags.relaxedRecovery === "boolean"
                ? loadedRetrievalFlags.relaxedRecovery
                : undefined,
        }
        : undefined;
    merged.colorGroups = normalizeGraphColorArray(loadedObject.colorGroups, DEFAULT_SETTINGS.colorGroups);
    merged.confirmedMemoryCount = normalizeConfirmedMemoryCount(loadedObject.confirmedMemoryCount);
    merged.memoryAutoAcceptPaused = typeof loadedObject.memoryAutoAcceptPaused === "boolean"
        ? loadedObject.memoryAutoAcceptPaused
        : DEFAULT_SETTINGS.memoryAutoAcceptPaused;
    merged.featuredImageModel = normalizeFeaturedImageModel(loadedObject.featuredImageModel);
    merged.numFeaturedImages = normalizeFeaturedImageCount(loadedObject.numFeaturedImages,
        loadedObject.aiConnections !== undefined ? Number.MAX_SAFE_INTEGER : FEATURED_IMAGE_COUNT_MAX);
    merged.imageGenerationConnectionMode = loadedObject.imageGenerationConnectionMode === "dedicated-wan"
        ? "dedicated-wan" : "inherit-chat";
    merged.imageGenerationBaseURL = typeof loadedObject.imageGenerationBaseURL === "string"
        ? loadedObject.imageGenerationBaseURL.trim().slice(0, 512) : DEFAULT_SETTINGS.imageGenerationBaseURL;
    merged.imageGenerationConnectionRevision = Number.isSafeInteger(loadedObject.imageGenerationConnectionRevision)
        && Number(loadedObject.imageGenerationConnectionRevision) >= 0
        ? Number(loadedObject.imageGenerationConnectionRevision) : 0;
    merged.imageGenerationFirstUseNoticeShown = loadedObject.imageGenerationFirstUseNoticeShown === true;
    merged.ghostPublishing = normalizeGhostSettings(loadedObject.ghostPublishing);
    merged.featuredImageTextPreparationNoticeShown = loadedObject.featuredImageTextPreparationNoticeShown === true;
    // Current builds use a mock paid entitlement so all paid-capability
    // architecture stays enabled until a real authorization source is wired in.
    // Do not trust persisted data.json for this field.
    merged.licenseTier = MOCK_LICENSE_TIER;
    merged.operationsProactiveSaveSuggestionsEnabled =
        typeof loadedObject.operationsProactiveSaveSuggestionsEnabled === "boolean"
            ? loadedObject.operationsProactiveSaveSuggestionsEnabled
            : DEFAULT_SETTINGS.operationsProactiveSaveSuggestionsEnabled;
    // Pagelet has its own per-field normalizer (8 fields, mixed types).
    // Delegating keeps the legacy merge focused on settings that predate
    // Pagelet and avoids polluting this file with Pagelet-specific bounds.
    merged.pagelet = mergePageletSettings(loadedPagelet);
    merged.quickCapture = mergeQuickCaptureSettings(loadedObject.quickCapture);
    merged.dataBoundary = mergeDataBoundarySettings(loadedObject.dataBoundary);
    merged.reviewQueue = mergeReviewQueueSettings(loadedObject.reviewQueue);
    merged.contextPager = mergeContextPagerSettings(loadedObject.contextPager);
    merged.savedInsights = mergeSavedInsightSettings(loadedObject.savedInsights);
    merged.memoryGovernance = mergeMemoryGovernanceSettings(loadedObject.memoryGovernance);
    merged.maintenanceReview = mergeMaintenanceReviewSettings(loadedObject.maintenanceReview);
    merged.lastPatternDetectionAt = typeof loadedObject.lastPatternDetectionAt === "string"
        && loadedObject.lastPatternDetectionAt.trim()
        ? loadedObject.lastPatternDetectionAt.trim()
        : undefined;
    merged.focusMode = typeof loadedObject.focusMode === "boolean" ? loadedObject.focusMode : false;
    merged.author = typeof loadedObject.author === "string" ? loadedObject.author.trim() : "";
    merged.noteTemplate = typeof loadedObject.noteTemplate === "string" ? loadedObject.noteTemplate.trim() : "";
    merged.recordIndexPath = typeof loadedObject.recordIndexPath === "string" ? loadedObject.recordIndexPath.trim() : "";
    merged.retrievalHabitProfile = mergeRetrievalHabitProfileSettings(loadedObject.retrievalHabitProfile);
    merged.memoryExtractionConsent = mergeMemoryExtractionConsentSettings(loadedObject.memoryExtractionConsent);
    merged.learningPreferences = mergeLearningPreferences(loadedObject.learningPreferences);
    // A legacy pause is an action record. A false mirror alone is not: older
    // readers force unconfirmed extraction off during ordinary saves.
    if (merged.memoryExtractionConsent.state === "paused") {
        merged.learningPreferences.memoryExtraction = "disabled";
    }
    merged.memoryExtractionEnabled = merged.learningPreferences.memoryExtraction !== "disabled";
    merged.retrievalHabitProfile.enabled = merged.learningPreferences.habitLearning !== "disabled";
    merged.memoryExtractionIncludeVaultInsights = isMemoryExtractionConsentConfirmed(merged.memoryExtractionConsent)
        && merged.memoryExtractionEnabled
        && loadedObject.memoryExtractionIncludeVaultInsights === true;
    return merged;
}

function omitRetiredOperationsAuditSettingsFields<T extends object>(settings: T): T {
    const canonical = { ...settings } as T & Record<string, unknown>;
    for (const key of RETIRED_OPERATIONS_AUDIT_SETTINGS_KEYS) delete canonical[key];
    return canonical;
}

export function mergeLearningPreferences(value: unknown): LearningPreferences {
    const raw = value && typeof value === "object" ? value as Record<string, unknown> : {};
    const choice = (input: unknown): LearningPreferences["memoryExtraction"] =>
        raw.version === LEARNING_DEFAULTS_VERSION && (input === "enabled" || input === "disabled")
            ? input : "default";
    return { version: LEARNING_DEFAULTS_VERSION,
        memoryExtraction: choice(raw.memoryExtraction), habitLearning: choice(raw.habitLearning) };
}

export {
    deriveDisplayPreset,
    PROVIDER_PRESETS,
    type ProviderPreset,
} from "./ai-services/legacy-provider-presets";

/**
 * True when the persisted data blob is missing or empty — the user has
 * never opened settings in this vault. Used to force an explicit provider
 * choice instead of silently defaulting to qwen on fresh installs.
 *
 * Arrays are not considered fresh installs even when empty: a persisted `[]`
 * would be a malformed blob, not an absence of data, and treating it as
 * fresh would silently wipe whatever migration logic the loader runs.
 */
export function isFreshInstall(loaded: unknown): boolean {
    if (loaded == null) return true;
    if (typeof loaded !== "object") return false;
    if (Array.isArray(loaded)) return false;
    return Object.keys(loaded).length === 0;
}

/**
 * True when the persisted data blob is a legacy v1.x candidate — it has data
 * but is missing the `aiProvider` field that Provider-aware versions always
 * write. The caller must still classify provider provenance from the raw blob;
 * this shape alone does not prove an earlier Qwen choice.
 */
export function isLegacyV1Install(loaded: unknown): boolean {
    if (loaded == null) return false;
    if (typeof loaded !== "object") return false;
    if (Array.isArray(loaded)) return false;
    const obj = loaded as Record<string, unknown>;
    if (Object.keys(obj).length === 0) return false;
    return obj.aiProvider === undefined;
}

function normalizeTrimmedStringArray(value: unknown, fallback: string[]): string[] {
    if (!Array.isArray(value)) return [...fallback];
    return [...new Set(value
        .filter((entry): entry is string => typeof entry === "string")
        .map((entry) => entry.trim())
        .filter(Boolean))];
}

function addsExclusions(previous: readonly string[], next: readonly string[]): boolean {
    const previousSet = new Set(previous);
    return next.some((value) => !previousSet.has(value));
}

function normalizeStringArray(value: unknown, fallback: string[]): string[] {
    if (!Array.isArray(value)) return [...fallback];
    return value.filter((entry): entry is string => typeof entry === "string");
}

function normalizeDataBoundaryGeneratedNotePolicy(value: unknown): GeneratedNotePolicy {
    return value === "exclude-generated" || value === "include-generated"
        ? value
        : DATA_BOUNDARY_DEFAULTS.generatedNotePolicy;
}

function normalizeEnumStringArray<T extends readonly string[]>(
    value: unknown,
    allowed: T,
    fallback: readonly T[number][],
): T[number][] {
    if (!Array.isArray(value)) return [...fallback];
    const allowedSet = new Set<string>(allowed);
    const normalized = value
        .filter((entry): entry is string => typeof entry === "string" && allowedSet.has(entry));
    return [...new Set(normalized)] as T[number][];
}

export function mergeDataBoundarySettings(loaded: unknown): DataBoundarySettings {
    const loadedObject = isRecord(loaded) ? loaded : {};
    return {
        ...(typeof loadedObject.sourceRevocationEpoch === "string"
            && /^[a-zA-Z0-9:_-]{1,128}$/.test(loadedObject.sourceRevocationEpoch)
            ? { sourceRevocationEpoch: loadedObject.sourceRevocationEpoch } : {}),
        excludedFolders: normalizeTrimmedStringArray(loadedObject.excludedFolders, DATA_BOUNDARY_DEFAULTS.excludedFolders),
        excludedTags: normalizeTrimmedStringArray(loadedObject.excludedTags, DATA_BOUNDARY_DEFAULTS.excludedTags),
        generatedNotePolicy: normalizeDataBoundaryGeneratedNotePolicy(loadedObject.generatedNotePolicy),
        providerDisclosureReasons: normalizeEnumStringArray(
            loadedObject.providerDisclosureReasons,
            PROVIDER_DISCLOSURE_REASONS,
            DATA_BOUNDARY_DEFAULTS.providerDisclosureReasons,
        ),
        cleanupGroups: normalizeEnumStringArray(
            loadedObject.cleanupGroups,
            DATA_CLEANUP_GROUPS,
            DATA_BOUNDARY_DEFAULTS.cleanupGroups,
        ),
    };
}

export function mergeReviewQueueSettings(loaded: unknown): ReviewQueueSettings {
    const loadedObject = isRecord(loaded) ? loaded : {};
    return {
        enabled: typeof loadedObject.enabled === "boolean"
            ? loadedObject.enabled
            : REVIEW_QUEUE_DEFAULTS.enabled,
        items: normalizeReviewQueueState(loadedObject).items,
    };
}

export function mergeContextPagerSettings(loaded: unknown): ContextPagerSettings {
    const loadedObject = isRecord(loaded) ? loaded : {};
    return {
        enabled: typeof loadedObject.enabled === "boolean"
            ? loadedObject.enabled
            : CONTEXT_PAGER_DEFAULTS.enabled,
    };
}

export function mergeSavedInsightSettings(loaded: unknown): SavedInsightSettings {
    return {
        items: normalizeSavedInsightState(loaded).items,
    };
}

export function mergeMemoryGovernanceSettings(loaded: unknown): MemoryGovernanceSettings {
    return {
        records: normalizeMemoryGovernanceState(loaded).records,
    };
}

export function mergeMaintenanceReviewSettings(loaded: unknown): MaintenanceReviewSettings {
    const loadedObject = isRecord(loaded) ? loaded : {};
    return {
        actionLog: normalizeMaintenanceMoveActionLog(loadedObject.actionLog),
    };
}

export function mergeRetrievalHabitProfileSettings(loaded: unknown): RetrievalHabitProfileSettings {
    return normalizeRetrievalHabitProfileSettings(loaded);
}

export function mergeMemoryExtractionConsentSettings(loaded: unknown): MemoryExtractionConsentSettings {
    const loadedObject = isRecord(loaded) ? loaded : {};
    const state = loadedObject.state === "confirmed" || loadedObject.state === "paused"
        ? loadedObject.state
        : "unconfirmed";
    const consent: MemoryExtractionConsentSettings = {
        state,
        version: MEMORY_EXTRACTION_CONSENT_VERSION,
    };
    if ((state === "confirmed" || state === "paused") && typeof loadedObject.confirmedAt === "string" && loadedObject.confirmedAt.trim()) {
        consent.confirmedAt = loadedObject.confirmedAt.trim();
    }
    return consent;
}

export function isMemoryExtractionConsentConfirmed(consent: unknown): consent is MemoryExtractionConsentSettings & { state: "confirmed" } {
    return isRecord(consent)
        && consent.state === "confirmed"
        && consent.version === MEMORY_EXTRACTION_CONSENT_VERSION;
}

function normalizeGraphColorArray(value: unknown, fallback: PluginManagerSettings["colorGroups"]): PluginManagerSettings["colorGroups"] {
    if (!Array.isArray(value)) return JSON.parse(JSON.stringify(fallback));
    return value
        .filter((entry): entry is GraphColor => {
            if (!isRecord(entry) || typeof entry.query !== "string" || !isRecord(entry.color)) return false;
            return typeof entry.color.a === "number" && typeof entry.color.rgb === "number";
        })
        .map((entry) => ({
            query: entry.query,
            color: {
                a: entry.color.a,
                rgb: entry.color.rgb,
            },
        }));
}

interface QwenResponseOptionToggle {
    setDisabled(disabled: boolean): unknown;
}

interface QwenResponseOptionsDescription {
    setText(text: string): unknown;
}

interface QwenResponseOptionsCopy {
    dashScopeDescription: string;
    nonDashScopeDescription: string;
}

export function updateQwenResponseOptionAvailability(
    baseURL: unknown,
    descriptionEl: QwenResponseOptionsDescription,
    toggles: QwenResponseOptionToggle[],
    copy: QwenResponseOptionsCopy = {
        dashScopeDescription: QWEN_RESPONSE_OPTIONS_DASHSCOPE_DESC,
        nonDashScopeDescription: QWEN_RESPONSE_OPTIONS_NON_DASHSCOPE_DESC,
    },
): boolean {
    const isDashScopeCompatible = isDashScopeCompatibleBaseURL(baseURL);
    descriptionEl.setText(
        isDashScopeCompatible
            ? copy.dashScopeDescription
            : copy.nonDashScopeDescription
    );
    toggles.forEach((toggle) => toggle.setDisabled(!isDashScopeCompatible));
    return isDashScopeCompatible;
}


type MemoryControlCenterAction = "correct" | "pause_use" | "resume_use" | "apply_device_wide"
    | "limit_to_current_vault" | "forget" | "retry_forget" | "undo_recent_change";

interface SettingsPersistenceHost {
    settings: PluginManagerSettings;
    log(...args: unknown[]): void;
    saveSettings(): Promise<void>;
    saveSettingsPermissions(patch: SettingsPermissionPatch): Promise<void>;
    setStatisticsSyncEnabled(enabled: boolean): Promise<void>;
    setBackgroundDiscoveryEnabled(enabled: boolean): Promise<void>;
    setTagStyleEnabled(enabled: boolean): Promise<void>;
}

interface SettingsPageletHost {
    getDeepDiscoverUsage(): Promise<{
        runs: number;
        dailyCap: number;
        modelTurns: number;
        toolCalls: number;
    }>;
    isBackgroundDiscoveryEnabled(): boolean;
}

interface SettingsAIConfigurationHost {
    getAIConnectionsController?(): PluginAIConfiguration;
    beginAIProviderConfigurationMutation(): number;
    updateAIProviderConfiguration(patch: AIProviderConfigurationPatch, invocationEpoch: number): Promise<AISetupResult>;
    getAPITokenSecretId(): string;
    getImageAPITokenSecretId(): string;
    getConfiguredAPITokenSecret(): string | null;
    getConfiguredImageAPITokenSecret(): string | null;
    setAPITokenSecret(value: string, origin?: "settings" | "inline-setup"): void;
    setImageAPITokenSecret(value: string): Promise<void>;
    clearTokenCache(): void;
    notifyAIReadinessChanged(): Promise<void>;
    getAPITokenCacheState(): APITokenCacheState;
    refreshAPITokenPresence(): APITokenCacheState;
    getImageGenerationConnection(): ImageGenerationConnection | null;
    saveImageGenerationConnectionSettings(patch: ImageGenerationConnectionPatch): Promise<void>;
    cancelActiveMemoryPreparation(): void;
}

interface SettingsFeatureHost {
    readonly imageGenerationService?: ImageGenerationService;
    readonly ghostPublishingConfiguration?: GhostPublishingConfiguration;
    readonly membaseIntegration?: MembasePluginIntegration;
    readonly imageAssetService: ImageAssetService | undefined;
    openFeaturedImageOptions(): Modal | null;
    openGraphOptions(): Modal;
    saveGraphOptions(options: GraphOptionsPatch): Promise<void>;
    applyGraphOptionsToOpenGraphs(): Promise<void>;
    saveFeaturedImageDefaults(options: FeaturedImageDefaultsPatch): Promise<void>;
}

interface SettingsMemoryHost {
    readonly memoryManager: MemoryManager | null;
    readonly vss: VSS | null;
    onSettingsChanged?(listener: () => void | Promise<void>): () => void;
    onMemoryStatusChanged?(listener: () => void | Promise<void>): () => void;
    setMemoryAutoAcceptPaused(paused: boolean): Promise<void>;
    updateMemoryStatusBar(): Promise<void>;
    showTechnicalMemoryStatus(): Promise<void>;
    runManualMemoryAction(action: () => Promise<void>): Promise<void>;
    canShowAiInsights(): boolean;
    showAiInsights(): void;
    getMemoryGovernanceUiMode(): "effect_based" | "legacy_threshold" | "unavailable";
    getMemoryControlCenterSnapshot(): Promise<MemoryControlCenterSnapshot>;
    readMemoryInsightSources(claimId: string, revisionId: string): Promise<MemoryInsightSourceMessage[]>;
    runMemoryControlCenterAction(
        action: MemoryControlCenterAction,
        targetId: string,
        summary?: string,
        options?: { expectedRevisionId?: string; eventId?: string },
    ): Promise<MemoryRecordActionResult>;
    correctWritingStyleMemory(
        claimId: string,
        exactText: string,
        scene: WritingStyleScene,
    ): Promise<MemoryRecordActionResult>;
    getMemorySuppressionMarkerCount(): number;
    clearMemorySuppressionMarkers(): Promise<{ ok: boolean; message: string; clearedCount: number }>;
    getMemoryRollbackStatusMessage(reason?: string): string;
    rollbackMemoryGovernance(): Promise<{ ok: boolean; message: string }>;
    getMemoryFinalizationStatusMessage(reason?: string): string;
    checkAndUpgradeMemoryGovernance(): Promise<{ ok: boolean; message: string }>;
    finalizeMemoryGovernance(confirmationToken: string): Promise<{ ok: boolean; message: string }>;
}

export type SettingsPluginHost = Plugin
    & SettingsPersistenceHost
    & SettingsPageletHost
    & SettingsAIConfigurationHost
    & SettingsFeatureHost
    & SettingsMemoryHost;

type SettingsDetailId =
    | "memory"
    | "pagelet"
    | "capture"
    | "graph-options"
    | "image-defaults"
    | "statistics"
    | "memory-management"
    | "source-scope"
    | "chat-images"
    | "memory-maintenance"
    | "ai-connections"
    | "about-legal"
    | "ghost"
    | "membase";

export class SettingTab extends PluginSettingTab {
    plugin: SettingsPluginHost;
    private log: (...args: unknown[]) => void;

    // Sub-containers for incremental rebuilds (avoids full display() re-render).
    private providerConfigContainer: HTMLDivElement | null = null;
    private qwenOptionsContainer: HTMLDivElement | null = null;
    private memorySubContainer: HTMLDivElement | null = null;
    private memoryAdvancedContainer: HTMLDivElement | null = null;
    private memoryPreferenceStatus: HTMLElement | null = null;
    private featuredImageContainer: HTMLDivElement | null = null;
    private memoryModelTextControl: { inputEl: HTMLInputElement; setValue(value: string): unknown } | null = null;
    private apiTokenSecretModal: (Modal & { closeSafely(): void }) | null = null;
    private memoryControlCenterGeneration = 0;
    // Replayed deep links may resolve absence only after the current snapshot renders.
    private memoryControlCenterSnapshotReady = false;
    private memoryControlCenterRefresh: (() => void) | null = null;
    private memoryRecoveryContainer: HTMLElement | null = null;
    private pageletPreferencesContainer: HTMLElement | null = null;
    private pageletPreferencesRefresh: (() => void) | null = null;
    private pendingSettingsGroup: { id: string; targetId?: string; external?: boolean } | null = null;
    private pendingSettingsAIDetail: {
        target: AIPurpose | "default";
        containerEl: HTMLElement;
    } | null = null;
    private pendingMemoryControlCenterTargetId: string | null = null;
    private pendingMemoryControlCenterNavigationLifetime = 0;
    private memoryControlCenterNavigationLifetime = 0;
    private readonly settingsNavSummaries = new Map<string, HTMLElement>();
    private settingsScrollRoot: HTMLElement | null = null;
    private settingsLayout: HTMLElement | null = null;
    private settingsDetailPage: HTMLElement | null = null;
    private activeDetailId: SettingsDetailId | null = null;
    private detailHeading: HTMLElement | null = null;
    private readonly settingsNavStack: Array<{
        id: SettingsDetailId | null;
        trigger: HTMLElement | null;
        scrollTop: number;
    }> = [];
    private settingsDetailKeydownHandler: ((event: KeyboardEvent) => void) | null = null;
    private readonly settingsDetailContainers = new Map<string, HTMLElement>();
    private readonly disposeSettingsDetails = new Map<string, () => void>();
    private readonly settingsDetailTriggers = new Map<SettingsDetailId, HTMLElement>();
    private aiProviderPresetDropdown: { setValue(value: string): unknown } | null = null;
    private aiConnectionSummarySetting: { setDesc(value: string): unknown } | null = null;
    private aiConnectionsView: AIConnectionsSettingsView | null = null;
    private settingsDetailBack: HTMLButtonElement | null = null;
    private pendingAISelection: PendingAISelection | null = null;
    private readonly pendingAIAssetCreations = new Map<string, PendingAISelection>();
    private settingsDetailTitleOverride: string | null = null;
    private disposeGhostSettings: GhostSettingsDisposer | null = null;
    private disposeMembaseSettings: MembaseSettingsDisposer | null = null;
    private retrievalDescription: HTMLElement | null = null;
    private imageDescription: HTMLElement | null = null;
    private refreshImageOptions: (() => void) | null = null;
    private memoryDetailStatusContainer: HTMLElement | null = null;
    private settingsStatusUnsubscribe: (() => void) | null = null;

    // Set by rebuildQwenOptions(); invoked by Base URL onChange.
    private refreshQwenResponseOptionAvailability: ((baseURL?: string) => void) | null = null;

    // Provider tuple fields use their own draft so typing stays responsive
    // without exposing an unpersisted tuple to Chat. The external mutation
    // epoch is claimed on every edit; the merged tuple enters the shared AI
    // configuration transaction queue after the normal 400ms debounce.
    private pendingAIProviderConfigurationPatch: AIProviderConfigurationPatch | null = null;
    private pendingAIProviderConfigurationEpoch: number | null = null;
    private latestAIProviderConfigurationDraft: AIProviderConfigurationPatch | null = null;
    private latestAIProviderConfigurationEpoch: number | null = null;
    private debouncedAIProviderSaveRunner = debounce(() => {
        this.flushPendingAIProviderConfiguration();
    }, 400, true);

    // Coalesces saveSettings() across keystrokes in non-provider text inputs.
    // Each onChange mutates plugin.settings.* synchronously, then calls
    // debouncedSave(); the actual disk write is deferred 400ms past the last
    // keystroke. hide() cancels the timer and forces one final save so a user
    // who closes the tab mid-edit doesn't lose their input.
    //
    // Toggle / Dropdown / Button onChange handlers still save immediately —
    // those are discrete user actions where each value flip is meaningful and
    // some of them rebuild dependent UI (e.g. enableGraphColors, aiProvider).
    private hasPendingSettingsSave = false;
    private settingsEditRevision = 0;
    private settingsSaveError = false;
    private providerSaveError = false;
    private settingsVisible = false;
    private settingsSaveFeedback: HTMLElement | null = null;
    private sourceScopeStates = {
        folders: createSourceScopeSettingState(),
        tags: createSourceScopeSettingState(),
        generatedNotePolicy: createSourceScopeSettingState(),
        memory: createSourceScopeSettingState(),
        pagelet: {
            excludedFolders: createSourceScopeSettingState(),
            excludedTags: createSourceScopeSettingState(),
            excludedPatterns: createSourceScopeSettingState(),
        },
    };
    // A pending permission belongs to this tab, not to one rendered control.
    // Reopening Settings must reflect the same transaction until it settles.
    private permissionControls = new Map<string, {
        saving: boolean;
        sync: (() => void) | null;
        refresh: (() => void) | null;
    }>();
    private debouncedSaveRunner = debounce(() => {
        void this.savePendingSettings();
    }, 400, true);

    constructor(app: App, plugin: SettingsPluginHost) {
        super(app, plugin);
        this.plugin = plugin;
        this.log = (...args: unknown[]) => plugin.log(...args);
    }

    openGroup(groupId: string, memoryTargetId?: string, options: { external?: boolean } = {}): void {
        this.pendingSettingsAIDetail = null;
        const id = groupId.trim();
        const targetId = memoryTargetId?.trim();
        if (!this.settingsVisible || !this.settingsLayout) {
            this.pendingSettingsGroup = { id, targetId, external: options.external };
            return;
        }
        this.pendingSettingsGroup = null;
        switch (id) {
            case "memory-personalization":
                this.openSettingsDetail(targetId === "memory-data-recovery" ? "memory-maintenance" : "memory-management",
                    undefined, { ...options, targetId });
                break;
            case "memory":
                this.openSettingsDetail("memory", undefined, options);
                break;
            case "features":
                this.openSettingsDetail("pagelet", undefined, options);
                break;
            case "appearance":
                this.openSettingsDetail("capture", undefined, { ...options, targetId: "record-format" });
                break;
            case "data-privacy":
            case "pagelet-scope":
                this.openSettingsDetail("source-scope", undefined,
                    { ...options, targetId: id === "pagelet-scope" ? "pagelet" : "global" });
                break;
            case "system":
            case "ai-provider": {
                this.settingsNavStack.length = 0;
                this.showSettingsPage(null);
                const target = id === "system"
                    ? this.containerEl.querySelector<HTMLElement>("#pa-settings-group-advanced")
                    : this.settingsDetailTriggers.get("ai-connections");
                this.focusSettingsTarget(target);
                break;
            }
        }
    }

    openAIDetail(target: AIPurpose | "default" = "default"): void {
        this.pendingSettingsGroup = null;
        if (!this.settingsVisible || !this.settingsLayout) {
            this.pendingSettingsAIDetail = { target, containerEl: this.containerEl };
            return;
        }
        this.pendingSettingsAIDetail = null;
        this.openSettingsDetail("ai-connections", undefined, { external: true, aiPurpose: target });
    }

    private openSettingsDetail(
        id: SettingsDetailId,
        trigger?: HTMLElement,
        options: { external?: boolean; targetId?: string; aiPurpose?: AIPurpose | "default" } = {},
    ): void {
        const source = this.activeDetailId;
        const stack = this.settingsNavStack;
        if (options.external) {
            const home = id === "memory-management" || id === "memory-maintenance" ? "memory" : id;
            stack.length = 0;
            stack.push({ id: null, trigger: this.settingsDetailTriggers.get(home) ?? null, scrollTop: 0 });
        } else if (source !== id) {
            const earlier = stack.findIndex(item => item.id === id);
            if (earlier >= 0) {
                stack.splice(earlier);
            } else {
                stack.push({
                    id: source,
                    trigger: trigger ?? this.settingsDetailTriggers.get(id) ?? null,
                    scrollTop: this.settingsScrollRoot?.scrollTop ?? 0,
                });
            }
        }
        if (source !== id) this.showSettingsPage(id);
        const target = options.targetId;
        if (id === "memory-management" || id === "memory-maintenance") {
            this.pendingMemoryControlCenterTargetId = target || null;
            this.pendingMemoryControlCenterNavigationLifetime = this.memoryControlCenterNavigationLifetime;
            if (target) this.focusPendingMemoryControlCenterTarget(this.memoryControlCenterSnapshotReady);
        } else if (id === "ai-connections" && options.aiPurpose) {
            this.aiConnectionsView?.focusSelectionTarget(options.aiPurpose);
        } else if (id === "source-scope" && target) {
            this.focusSettingsTarget(this.settingsDetailContainers.get(id)
                ?.querySelector<HTMLElement>(`[data-pa-scope-section="${target}"]`), "start");
        } else if (id === "capture" && target === "record-format") {
            this.focusSettingsTarget(this.containerEl.querySelector<HTMLElement>("#pa-settings-save-format"), "start");
        }
        if (source === id) this.updateSettingsDetailBack();
    }

    private focusSettingsTarget(target: HTMLElement | null | undefined, block: ScrollLogicalPosition = "center"): void {
        target?.focus?.({ preventScroll: true });
        target?.scrollIntoView?.({ behavior: this.settingsScrollBehavior(), block });
    }

    private showSettingsPage(id: SettingsDetailId | null, scrollTop = 0, trigger?: HTMLElement | null): void {
        const page = this.settingsDetailPage;
        const layout = this.settingsLayout;
        if (!page || !layout) return;
        const previous = this.activeDetailId;
        this.advanceMemoryNavigationLifetime();
        if (previous === "membase") this.disposeMembaseSettingsDetail(true);
        if (previous === "ghost") this.disposeGhostSettings?.clearSensitiveDraft();
        if (previous === "ai-connections") this.aiConnectionsView?.deactivate();
        this.settingsDetailTitleOverride = null;
        this.activeDetailId = id;
        layout.hidden = id !== null;
        page.hidden = id === null;
        if (id && !this.settingsDetailContainers.has(id)) {
            const panel = page.findAll(".pa-settings-detail-page__body")[0].createDiv({
                cls: "pa-settings-detail-page__panel",
                attr: { "data-settings-detail": id },
            });
            this.settingsDetailContainers.set(id, panel);
            this.mountSettingsDetail(id, panel);
        }
        for (const [key, panel] of this.settingsDetailContainers) panel.hidden = key !== id;
        if (id === "ai-connections") this.aiConnectionsView?.activate();
        if (id === "pagelet") this.pageletPreferencesRefresh?.();
        if (id === "image-defaults") this.refreshImageOptions?.();
        if (id === null || id === "memory") this.refreshSettingsGroupSummaries();
        this.updateSettingsDetailBack();
        this.settingsScrollRoot?.scrollTo?.({ top: scrollTop, behavior: "auto" });
        const fallback = id ? this.settingsDetailBack : layout.querySelector<HTMLElement>(".pa-settings-home-title");
        if (id && trigger?.isConnected === false && trigger.dataset.paDetail) {
            trigger = this.settingsDetailContainers.get(id)
                ?.querySelector<HTMLElement>(`[data-pa-detail="${trigger.dataset.paDetail}"]`);
        }
        const focus = trigger && trigger.isConnected !== false && !trigger.closest?.("[hidden]") ? trigger : fallback;
        focus?.focus?.({ preventScroll: true });
        if (focus === trigger) focus?.scrollIntoView?.({ block: "nearest" });
    }

    private premountSettingsDetails(): void {
        const body = this.settingsDetailPage?.findAll(".pa-settings-detail-page__body")[0];
        if (!body) return;
        const initial: SettingsDetailId[] = [
            "memory-management",
            "source-scope",
            "statistics",
            "memory-maintenance",
            "memory",
            "pagelet",
            "capture",
            "about-legal",
        ];
        if (!this.plugin.getAIConnectionsController?.()) initial.push("ai-connections");
        for (const id of initial) {
            if (this.settingsDetailContainers.has(id)) continue;
            const container = body.createDiv({
                cls: "pa-settings-detail-page__panel",
                attr: { "data-settings-detail": id },
            });
            container.hidden = true;
            this.settingsDetailContainers.set(id, container);
            this.mountSettingsDetail(id, container);
        }
    }

    private attachSettingsDetailKeydown(): void {
        this.detachSettingsDetailKeydown();
        this.settingsDetailKeydownHandler = (event: KeyboardEvent) => {
            if (event.key !== "Escape" || !this.activeDetailId) return;
            const target = event.target as HTMLElement | null;
            const tagName = target?.tagName?.toLowerCase() ?? "";
            if (["input", "select", "textarea"].includes(tagName) || target?.isContentEditable) return;
            const doc = this.containerEl.ownerDocument ?? getPlatformDocument();
            if (doc.querySelector?.(".modal.mod-active")) return;
            event.preventDefault();
            this.requestSettingsDetailBack();
        };
        this.containerEl.addEventListener("keydown", this.settingsDetailKeydownHandler);
    }

    private detachSettingsDetailKeydown(): void {
        if (this.settingsDetailKeydownHandler) {
            this.containerEl.removeEventListener("keydown", this.settingsDetailKeydownHandler);
        }
        this.settingsDetailKeydownHandler = null;
    }

    private closeSettingsDetail(): void {
        const source = this.settingsNavStack.pop();
        this.showSettingsPage(source?.id ?? null, source?.scrollTop, source?.trigger);
    }

    closeMembaseSettings(): void {
        this.disposeMembaseSettingsDetail(false);
    }

    private disposeMembaseSettingsDetail(removeContainer: boolean): void {
        this.disposeMembaseSettings?.();
        this.disposeMembaseSettings = null;
        if (!removeContainer) return;
        const container = this.settingsDetailContainers.get("membase");
        container?.remove();
        this.settingsDetailContainers.delete("membase");
        this.disposeSettingsDetails.delete("membase");
    }

    private updateSettingsDetailBack(): void {
        if (!this.settingsDetailBack || !this.activeDetailId) return;
        const parent = this.activeDetailId === "ai-connections" && this.aiConnectionsView?.hasSubpage()
            ? "ai-connections" : this.settingsNavStack.at(-1)?.id;
        const source = parent ? this.settingsDetailTitle(parent) : this.t("plugin.settings.home.title");
        this.settingsDetailBack.setAttr("aria-label", this.t("plugin.settings.detail.backTo", { source }));
        if (this.detailHeading) {
            this.detailHeading.textContent = this.settingsDetailTitleOverride ?? this.settingsDetailTitle(this.activeDetailId);
        }
    }

    private requestSettingsDetailBack(): void {
        if (this.activeDetailId === "ai-connections" && this.aiConnectionsView?.back()) {
            this.updateSettingsDetailBack();
            return;
        }
        this.closeSettingsDetail();
    }

    private advanceMemoryNavigationLifetime(): void {
        this.memoryControlCenterNavigationLifetime += 1;
        if (this.pendingMemoryControlCenterNavigationLifetime
            !== this.memoryControlCenterNavigationLifetime) {
            this.pendingMemoryControlCenterTargetId = null;
        }
    }

    private mountSettingsDetail(
        id: SettingsDetailId,
        container: HTMLElement,
    ): void {
        const install = () => {
            const previous = this.disposeSettingsDetails.get(id);
            previous?.();
            container.empty();
            const dispose = this.renderSettingsDetail(id, container, {
                close: () => {
                    if (this.activeDetailId === id) this.closeSettingsDetail();
                },
                cancel: () => {
                    if (this.activeDetailId === id) install();
                },
            });
            this.disposeSettingsDetails.set(id, dispose);
        };
        install();
    }

    private renderSettingsDetail(
        id: SettingsDetailId,
        container: HTMLElement,
        callbacks: { close(): void; cancel(): void },
    ): () => void {
        const plugin = this.plugin;
        const editor = container.createDiv();
        if (id === "ai-connections") {
            if (!plugin.getAIConnectionsController?.()) {
                this.renderAISection(editor);
                return () => editor.empty();
            }
            const root = editor.createDiv({ cls: "pa-ai-connections" });
            const view = new AIConnectionsSettingsView(root, {
                app: this.app,
                configuration: plugin.getAIConnectionsController!(),
                translate: this.t.bind(this),
                isInitialSetup: !plugin.settings.aiProvider && plugin.settings.aiConnections === undefined,
                legacyCredentials: () => {
                    const names = new Set(this.app.secretStorage.listSecrets());
                    const candidates = [
                        [plugin.getAPITokenSecretId(), "legacyVault"],
                        [getVaultApiTokenId("default-vault"), "legacyDefault"],
                        [KEYCHAIN_API_TOKEN_ID, "legacyShared"],
                    ];
                    return candidates.filter(([id], index) => names.has(id)
                        && candidates.findIndex(item => item[0] === id) === index)
                        .map(([id, label]) => ({ id, label: this.t(`plugin.settings.connections.${label}`) }));
                },
                getMemoryPlan: plugin.memoryManager
                    ? () => plugin.memoryManager!.getMaintenancePlan() : undefined,
                isMemoryEnabled: () => plugin.settings.memoryEnabled,
                previewMemory: connection => plugin.vss?.previewEmbeddingConnection(connection) ?? Promise.resolve("unknown"),
                getConnectionTaskCount: id => plugin.imageGenerationService?.getUnfinishedTaskCount(id) ?? Promise.resolve(undefined),
                onCommitted: () => {
                    this.refreshSettingsGroupSummaries();
                },
                isMemoryActive: () => Boolean(plugin.memoryManager?.getActivePreparationStatus()),
                openMemoryDetails: trigger => this.openSettingsDetail("memory", trigger),
                renderSetupLinks: (parent) => {
                    this.renderSettingsNav(
                        parent,
                        "source-scope",
                        this.t("plugin.settings.home.scope.title"),
                        this.t("plugin.settings.home.scope.desc"),
                    );
                    this.renderSettingsNav(
                        parent,
                        "memory",
                        this.t("plugin.settings.home.memory.title"),
                        this.t("plugin.settings.home.memory.detailDesc"),
                    );
                },
                memoryAction: async action => {
                    if (action === "details") {
                        this.openSettingsDetail("memory");
                        return;
                    }
                    await plugin.runManualMemoryAction(async () => {
                        if (action === "prepare") await plugin.memoryManager?.prepareFromCommand();
                        else await plugin.memoryManager?.updateFromCommand();
                    });
                    await plugin.updateMemoryStatusBar();
                },
                onSubpageChange: (open, title) => {
                    this.settingsDetailTitleOverride = open && title !== undefined ? title : null;
                    this.updateSettingsDetailBack();
                },
                getScrollRoot: () => this.settingsScrollRoot,
                getPendingAISelection: () => this.pendingAISelection,
                beginAISelection: request => this.beginAISelectionOperation(request),
                getAIAssetCreation: key => this.pendingAIAssetCreations.get(key) ?? null,
                beginAIAssetCreation: request => this.beginAIAssetCreationOperation(request),
            });
            this.aiConnectionsView = view;
            return () => {
                view.deactivate();
                if (this.aiConnectionsView === view) this.aiConnectionsView = null;
            };
        }
        if (id === "statistics") {
            this.renderStatisticsSection(this.createRows(editor));
            return () => editor.empty();
        }
        if (id === "memory-management") {
            this.renderMemoryControlCenterOverview(editor);
            return () => editor.empty();
        }
        if (id === "memory") {
            this.renderMemorySettingsDetail(editor);
            return () => {
                if (this.memoryDetailStatusContainer?.isConnected === false) {
                    this.memoryDetailStatusContainer = null;
                }
                editor.empty();
            };
        }
        if (id === "pagelet") {
            this.renderPageletSettingsDetail(editor);
            return () => {
                this.pageletPreferencesRefresh = null;
                editor.empty();
            };
        }
        if (id === "capture") {
            this.renderCaptureSettingsDetail(editor);
            return () => editor.empty();
        }
        if (id === "source-scope") {
            const globalSection = this.createSettingsRowsSection(
                editor,
                "global",
                "plugin.settings.home.scope.global",
            );
            this.renderDataBoundarySection(globalSection);
            const pageletSection = this.createSettingsRowsSection(
                editor,
                "pagelet",
                "plugin.settings.home.scope.pagelet",
            );
            renderPageletSourceExclusions(
                pageletSection,
                plugin,
                { create: (containerEl) => new Setting(containerEl) },
                getPageletUiLanguage(),
                {
                    sourceScopeStates: this.sourceScopeStates.pagelet,
                    isCurrent: () => this.settingsVisible,
                },
            );
            const memorySection = this.createSettingsRowsSection(
                editor,
                "memory",
                "plugin.settings.home.scope.memory",
            );
            this.renderMemoryExclusions(memorySection);
            return () => editor.empty();
        }
        if (id === "chat-images") {
            const images = plugin.imageAssetService;
            if (!images) {
                new Notice(this.t("plugin.chat.images.operationFailed"));
                editor.createEl("p", { text: this.t("plugin.chat.images.operationFailed") });
                return () => editor.empty();
            }
            return mountImageManagementContent(editor, this.app, images);
        }
        if (id === "memory-maintenance") {
            this.memoryRecoveryContainer = editor.createDiv();
            this.memoryAdvancedContainer = editor.createDiv();
            this.rebuildMemoryAdvanced();
            return () => editor.empty();
        }
        if (id === "about-legal") {
            this.renderHeader(editor);
            this.renderLegalSection(this.createRows(editor));
            return () => editor.empty();
        }
        if (id === "graph-options") {
            return mountGraphOptionsEditor(editor, {
                readOptions: () => ({
                    localGraph: { ...plugin.settings.localGraph },
                    enableGraphColors: plugin.settings.enableGraphColors,
                    colorGroups: plugin.settings.colorGroups.map((group) => ({
                        ...group,
                        color: { ...group.color },
                    })),
                }),
                saveOptions: (options) => plugin.saveGraphOptions(options),
                applyOptions: () => plugin.applyGraphOptionsToOpenGraphs(),
            }, callbacks, { showOpening: Platform.isDesktop });
        }
        if (id === "membase") {
            const integration = plugin.membaseIntegration;
            if (!integration) {
                editor.createEl("p", { text: this.t("plugin.membase.settings.unavailable") });
                return () => editor.empty();
            }
            const dispose = renderMembaseSettings(editor, {
                app: this.app,
                settings: integration.settings,
                verifyDraftConnection: (apiKey, gate) => integration.verifyDraftConnection(apiKey, gate),
                isCurrent: () => this.settingsVisible && integration.isActive(),
                getDirectories: () => integration.getDirectories(),
                countMarkdownFiles: directory => integration.countMarkdownFiles(directory),
                refreshScheduler: () => integration.refreshScheduler(),
                syncNow: () => integration.syncNow(),
                stopScheduler: () => integration.stopScheduler(),
                subscribeProgress: listener => integration.subscribeProgress(listener),
                t: (key, params) => this.t(key, params),
            }, () => this.markFormControlSettings(editor));
            this.disposeMembaseSettings = dispose;
            return dispose;
        }
        if (id === "ghost") {
            const dispose = renderGhostPublishingSettings(editor, {
                isDesktop: () => Platform.isDesktop,
                getSettings: () => plugin.settings.ghostPublishing,
                configuration: plugin.ghostPublishingConfiguration,
                t: (key, params) => this.t(key, params),
            });
            this.disposeGhostSettings = dispose;
            return dispose;
        }
        if (id !== "image-defaults") return () => editor.empty();
        this.imageDescription = this.renderSettingsNav(this.createRows(editor), "ai-connections",
            this.t("plugin.settings.home.image.aiTitle"), this.connectionSummary("image"),
            { aiPurpose: "image" }).findAll(".pa-settings-nav__desc")[0];
        const legacy = this.createRows(editor);
        if (!plugin.settings.aiConnections) this.renderFeaturedImageSection(legacy);
        const options = mountFeaturedImageOptionsEditor(editor.createDiv(), this.imageOptionsHost(), callbacks);
        this.refreshImageOptions = () => {
            legacy.hidden = Boolean(plugin.settings.aiConnections);
            options.refresh(this.imageOptionsHost());
        };
        this.renderSettingsNav(
            this.createRows(editor),
            "chat-images",
            this.t("plugin.settings.chat.images.name"),
            this.t("plugin.settings.chat.images.description"),
        );
        return () => {
            this.refreshImageOptions = null;
            options.dispose();
        };
    }

    private imageOptionsHost(): FeaturedImageOptionsModalHost {
        const plugin = this.plugin;
        const connection = plugin.getImageGenerationConnection();
        const connectionId = connection?.connectionId;
        return {
            mode: "edit",
            connection,
            defaults: {
                featuredImageModel: connection?.connectionId
                    ? connection.sourceImageModel || connection.model || plugin.settings.featuredImageModel
                    : plugin.settings.featuredImageModel,
                numFeaturedImages: plugin.settings.numFeaturedImages,
                featuredImagePath: plugin.settings.featuredImagePath,
            },
            saveSourceImageModel: connectionId ? async model => {
                await plugin.getAIConnectionsController!().updateAIConnection(connectionId, { models: { sourceImage: model } });
            } : undefined,
            saveDefaults: options => plugin.saveFeaturedImageDefaults(options),
        };
    }

    private createRows(parent: HTMLElement, heading?: PluginMessageKey): HTMLElement {
        if (heading) parent.createEl("h2", { text: this.t(heading) });
        return parent.createDiv({ cls: "pa-settings-rows" });
    }

    private createSettingsRowsSection(
        parent: HTMLElement,
        section: string,
        headingKey: PluginMessageKey,
    ): HTMLElement {
        const wrapper = parent.createDiv({
            cls: "pa-settings-rows-section",
            attr: { "data-pa-scope-section": section, tabindex: "-1" },
        });
        return this.createRows(wrapper, headingKey);
    }

    private renderSettingsNav(
        parent: HTMLElement,
        id: SettingsDetailId,
        name: string,
        description: string,
        options: {
            targetId?: string;
            aiPurpose?: AIPurpose | "default";
        } = {},
    ): HTMLButtonElement {
        const button = parent.createEl("button", {
            cls: "pa-settings-nav",
            attr: { type: "button", "data-pa-detail": id },
        });
        const info = button.createSpan({ cls: "pa-settings-nav__info" });
        info.createSpan({ cls: "pa-settings-nav__name", text: name });
        const descriptionEl = info.createSpan({
            cls: "pa-settings-nav__desc",
            text: description,
        });
        const icon = button.createSpan({
            cls: "pa-settings-open-icon",
            attr: { "aria-hidden": "true" },
        });
        setIcon(icon, "chevron-right");
        button.onclick = () => this.openSettingsDetail(id, button, options);
        if (!this.settingsDetailPage?.contains?.(button) && !this.settingsDetailTriggers.has(id)) {
            this.settingsDetailTriggers.set(id, button);
            this.settingsNavSummaries.set(id, descriptionEl);
        }
        return button;
    }

    private renderMemorySettingsDetail(editor: HTMLElement): void {
        const plugin = this.plugin;
        const main = this.createRows(editor);
        new Setting(main)
            .setName(this.t("plugin.settings.memory.enabled.name"))
            .setDesc(this.t("plugin.settings.memory.enabled.desc"))
            .addToggle(toggle => this.configurePermissionToggle("memoryEnabled", toggle,
                () => plugin.settings.memoryEnabled,
                async value => {
                    if (!value) plugin.cancelActiveMemoryPreparation();
                    await plugin.saveSettingsPermissions({ memoryEnabled: value });
                }, undefined, () => {
                    this.rebuildMemorySubSettings();
                    this.aiConnectionsView?.refreshOverview();
                }));
        this.memoryDetailStatusContainer = main.createDiv({ attr: { role: "status", "aria-live": "polite" } });

        const notes = this.createRows(editor, "plugin.settings.home.memory.notes");
        this.renderSettingsNav(notes, "source-scope", this.t("plugin.settings.home.scope.available"),
            this.t("plugin.settings.home.memory.scopeDesc"), { targetId: "memory" });
        this.renderMemoryUpdatePreference(notes);
        const retrieval = this.renderSettingsNav(notes, "ai-connections", this.t("plugin.settings.home.memory.aiTitle"),
            this.connectionSummary("embedding"), { aiPurpose: "embedding" });
        this.retrievalDescription = retrieval.findAll(".pa-settings-nav__desc")[0];

        const personal = this.createRows(editor, "plugin.settings.home.memory.personal");
        this.memoryPreferenceStatus = personal.createEl("p", {
            cls: "pa-sr-only pa-settings-memory-preference-status",
            attr: { role: "status" },
        });
        this.memorySubContainer = personal.createDiv({ cls: "pa-settings-learning" });
        this.rebuildMemorySubSettings();
        this.renderSettingsNav(personal, "memory-management", this.settingsDetailTitle("memory-management"),
            this.t("plugin.settings.home.memory.manageDesc"));

        const maintenance = this.createRows(editor, "plugin.settings.home.memory.maintenance");
        this.renderSettingsNav(maintenance, "memory-maintenance", this.settingsDetailTitle("memory-maintenance"),
            this.t("plugin.settings.home.memory.recoveryDesc"));
    }

    private updateMemoryDetailStatus(): void {
        const container = this.memoryDetailStatusContainer;
        if (!container) return;
        const plugin = this.plugin;
        const snapshot = this.memoryStatusSnapshot();
        container.empty();
        const row = new Setting(container).setName(this.memoryStatusSummary(snapshot, false));
        if (!plugin.settings.memoryEnabled) {
            row.setDesc(this.memoryPreferenceStatus?.textContent ?? "");
            return;
        }
        const progress = snapshot.preparation;
        if (progress) {
            if (progress.filesTotal && progress.filesDone !== undefined) {
                row.setDesc(this.t("plugin.settings.home.memory.progress", { done: progress.filesDone, total: progress.filesTotal }));
            }
            row.addButton(button => button.setButtonText(this.t("plugin.settings.home.memory.progressButton"))
                .onClick(() => { plugin.memoryManager?.showPreparationProgress(); }));
            return;
        }
        const connections = plugin.settings.aiConnections;
        if (connections !== undefined && !resolveAIConnection(connections, "embedding").ok) {
            row.setDesc(this.t("plugin.settings.connections.memory.configureRetrieval"));
            row.addButton(button => {
                button.buttonEl.dataset.paDetail = "ai-connections";
                button.setButtonText(this.t("plugin.settings.home.memory.aiTitle"))
                    .onClick(() => this.openSettingsDetail("ai-connections", button.buttonEl, { aiPurpose: "embedding" }));
            });
        } else if (snapshot.status === "unprepared" || snapshot.status === "ready" || snapshot.status === "stale") {
            const prepare = snapshot.status === "unprepared";
            row.addButton(button => {
                if (prepare) button.setCta();
                button.setButtonText(this.t(prepare ? "plugin.settings.connections.memory.prepare"
                    : "plugin.settings.memory.update.button")).onClick(async () => {
                    await plugin.runManualMemoryAction(async () => {
                        if (prepare) await plugin.memoryManager?.prepareFromCommand();
                        else await plugin.memoryManager?.updateFromCommand();
                        await plugin.updateMemoryStatusBar();
                    });
                });
            });
        } else if (snapshot.status === "error") {
            row.addButton(button => button.setButtonText(this.settingsDetailTitle("memory-maintenance"))
                .onClick(() => this.openSettingsDetail("memory-maintenance", button.buttonEl)));
        }
    }

    private renderPageletSettingsDetail(editor: HTMLElement): void {
        this.pageletPreferencesContainer = editor;
        this.pageletPreferencesRefresh = renderPageletPreferences(
            editor, this.plugin, { create: el => new Setting(el) }, getPageletUiLanguage(), {
                renderScopeLink: parent => {
                    this.renderSettingsNav(parent, "source-scope", this.t("plugin.settings.home.scope.available"),
                        this.t("plugin.settings.home.pagelet.scopeDesc"), { targetId: "pagelet" });
                },
                isToolbarPet: () => !!editor.ownerDocument?.querySelector?.(".pa-pagelet-pet--mobile-toolbar"),
                onChanged: () => this.refreshSettingsGroupSummaries(),
            });
    }

    private renderCaptureSettingsDetail(editor: HTMLElement): void {
        this.renderQuickCaptureSection(this.createRows(editor));
        const format = this.createRows(editor, "plugin.settings.simple.saveFormat");
        format.setAttr("id", "pa-settings-save-format");
        format.setAttr("tabindex", "-1");
        this.renderRecordDestination(format);
        this.renderRecordFormattingDetails(format);
    }

    private beginAISelectionOperation(request: {
        kind: "selection" | "creation";
        preview: PendingAIPreview;
        operation: () => Promise<unknown>;
    }): PendingAISelection {
        if (this.pendingAISelection?.status === "saving") return this.pendingAISelection;
        const state: PendingAISelection = {
            kind: request.kind,
            preview: request.preview,
            status: "saving",
            promise: Promise.resolve(),
            markResultRead: () => {
                if (this.pendingAISelection === state && state.status !== "saving") {
                    this.pendingAISelection = null;
                }
            },
        };
        state.promise = request.operation().then(result => {
            if (this.pendingAISelection === state) {
                state.status = (result as { status?: string } | null | undefined)?.status === "preview-changed"
                    ? "preview-changed" : "applied";
                if (state.status === "applied") {
                    this.refreshSettingsGroupSummaries();
                }
            }
            this.aiConnectionsView?.syncPendingSelection();
            return result;
        }).catch(error => {
            if (this.pendingAISelection === state) state.status = "failed";
            this.aiConnectionsView?.syncPendingSelection();
            throw error;
        });
        this.pendingAISelection = state;
        return state;
    }

    private beginAIAssetCreationOperation(request: {
        key: string;
        input: Parameters<PluginAIConfiguration["createAIConnection"]>[0];
        operation: () => Promise<AIConnection>;
    }): PendingAISelection {
        const existing = this.pendingAIAssetCreations.get(request.key);
        if (existing?.status === "saving") return existing;

        const state: PendingAISelection = {
            kind: "creation",
            preview: {
                input: JSON.parse(JSON.stringify(request.input)) as Parameters<
                    PluginAIConfiguration["createAIConnection"]
                >[0],
                usage: "asset",
            },
            status: "saving",
            promise: Promise.resolve(),
            markResultRead: () => {
                if (this.pendingAIAssetCreations.get(request.key) === state && state.status !== "saving") {
                    this.pendingAIAssetCreations.delete(request.key);
                }
            },
        };
        state.promise = request.operation().then(result => {
            if (this.pendingAIAssetCreations.get(request.key) === state) state.status = "applied";
            this.refreshSettingsGroupSummaries();
            return result;
        }).catch(error => {
            if (this.pendingAIAssetCreations.get(request.key) === state) state.status = "failed";
            throw error;
        });
        this.pendingAIAssetCreations.set(request.key, state);
        return state;
    }

    private settingsDetailTitle(id: SettingsDetailId): string {
        if (id === "graph-options") return this.t("plugin.settings.graph.options.title");
        if (id === "image-defaults") return this.t("plugin.settings.home.image.title");
        if (id === "capture") return this.t("plugin.settings.home.capture.title");
        if (id === "pagelet") return this.t("plugin.settings.home.pagelet.title");
        if (id === "memory") return this.t("plugin.settings.home.memory.title");
        if (id === "statistics") return this.t("plugin.settings.statistics.title");
        if (id === "ai-connections") return this.t("plugin.settings.home.ai.title");
        if (id === "memory-management") return this.t("plugin.settings.home.memory.manage");
        if (id === "source-scope") return this.t("plugin.settings.home.scope.title");
        if (id === "chat-images") return this.t("plugin.settings.chat.images.name");
        if (id === "memory-maintenance") return this.t("plugin.settings.home.memory.recovery");
        if (id === "about-legal") return this.t("plugin.settings.home.about.title");
        if (id === "membase") return this.t("plugin.membase.settings.title");
        return this.t("plugin.ghost.settings.title");
    }

    refreshPageletSettingsIfVisible(): boolean {
        const ownerDocument = this.containerEl.ownerDocument;
        if (!ownerDocument?.body?.classList.contains("pa-settings-tab-open")) return false;
        if (!this.pageletPreferencesContainer?.isConnected) return false;
        this.pageletPreferencesRefresh?.();
        this.refreshSettingsGroupSummaries();
        return true;
    }

    private refreshMemoryControlCenter(): void {
        this.memoryControlCenterRefresh?.();
    }

    private createSettingsDetail(
        parent: HTMLElement,
        labelKey: PluginMessageKey,
        id?: string,
    ): HTMLDivElement {
        const details = parent.createEl("details", {
            cls: "pa-settings-detail",
            attr: id ? { id } : {},
        });
        const summary = details.createEl("summary");
        this.decorateSettingsSummary(summary);
        summary.createSpan({ text: this.t(labelKey), cls: "pa-settings-disclosure-label" });
        return details.createDiv({ cls: "pa-settings-detail__body" });
    }

    private expandSettingsTarget(target: Element | null): void {
        if (!target) return;
        let ancestor: Element | null = target;
        while (ancestor && ancestor !== this.containerEl) {
            if (ancestor.tagName.toLowerCase() === "details") {
                (ancestor as HTMLDetailsElement).open = true;
            }
            ancestor = ancestor.parentElement;
        }
        const focus = target.tagName.toLowerCase() === "details"
            ? target.querySelector("summary") : target;
        (focus as HTMLElement | null)?.focus?.({ preventScroll: true });
        (focus as HTMLElement | null)?.scrollIntoView?.({ behavior: this.settingsScrollBehavior(), block: "center" });
    }

    private decorateSettingsSummary(summary: HTMLElement): void {
        const icon = summary.createSpan({
            cls: "pa-settings-disclosure-icon",
            attr: { "aria-hidden": "true" },
        });
        setIcon(icon, "chevron-right");
    }

    private decorateExistingSettingDetails(containerEl: HTMLElement): void {
        const summaries = containerEl.findAll("details.pa-settings-detail > summary");
        for (const summary of summaries) {
            if (summary.querySelector(".pa-settings-disclosure-icon")) continue;
            const icon = summary.createSpan({
                cls: "pa-settings-disclosure-icon",
                attr: { "aria-hidden": "true" },
            });
            if (typeof summary.insertBefore === "function" && summary.firstChild) {
                summary.insertBefore(icon, summary.firstChild);
            } else {
                summary.appendChild(icon);
            }
            setIcon(icon, "chevron-right");
        }
    }

    private t(key: PluginLookupKey, params?: Readonly<Record<string, string | number>>, fallback?: string): string {
        return pluginT(key, getPluginUiLanguage(), params, fallback);
    }

    display(): void {
        this.detachSettingsDetailKeydown();
        this.disposeMembaseSettingsDetail(false);
        this.disposeGhostSettings?.();
        this.disposeGhostSettings = null;
        this.settingsVisible = true;
        const { containerEl } = this;
        const doc = containerEl.ownerDocument ?? getPlatformDocument();
        this.memoryControlCenterGeneration += 1;
        this.memoryControlCenterSnapshotReady = false;
        this.clearPermissionControlBindings();
        this.clearSourceScopeBindings();
        this.memoryControlCenterRefresh = null;
        this.memoryRecoveryContainer = null;
        this.memoryDetailStatusContainer = null;
        this.retrievalDescription = null;
        this.imageDescription = null;
        this.pageletPreferencesContainer = null;
        this.pageletPreferencesRefresh = null;
        this.settingsLayout = null;
        this.settingsDetailPage = null;
        this.settingsDetailBack = null;
        this.settingsDetailTitleOverride = null;
        this.activeDetailId = null;
        this.settingsNavStack.length = 0;
        this.settingsNavSummaries.clear();
        this.disposeSettingsDetails.forEach((dispose) => dispose());
        this.disposeSettingsDetails.clear();
        this.settingsDetailContainers.clear();
        this.settingsDetailTriggers.clear();
        this.clearSettingsStatusSubscriptions();

        this.stopSettingsNavigation();
        containerEl.empty();
        (containerEl as HTMLElement & { addClass?: (cls: string) => void }).addClass?.("pa-settings-tab");
        (containerEl as HTMLElement & { classList?: DOMTokenList }).classList?.add("pa-settings-tab");
        doc.body?.classList.add("pa-settings-tab-open");

        // Sub-container refs were children of containerEl; empty() detached them.
        this.providerConfigContainer = null;
        this.qwenOptionsContainer = null;
        this.memorySubContainer = null;
        this.memoryAdvancedContainer = null;
        this.featuredImageContainer = null;
        this.aiConnectionsView = null;
        this.memoryModelTextControl = null;
        this.aiProviderPresetDropdown = null;
        this.refreshQwenResponseOptionAvailability = null;

        const shell = containerEl.createDiv({ cls: "pa-settings-shell" });
        this.settingsSaveFeedback = shell.createDiv({
            cls: "pa-settings-save-feedback",
            attr: { role: "status", "aria-live": "polite", "aria-atomic": "true" },
        });
        this.updateSettingsSaveFeedback();

        const layout = shell.createDiv({ cls: "pa-settings-layout" });
        this.settingsLayout = layout;
        layout.createEl("h1", {
            text: "Personal Assistant",
            cls: "pa-settings-home-title",
            attr: { tabindex: "-1" },
        });
        const detailPage = shell.createDiv({ cls: "pa-settings-detail-page" });
        detailPage.hidden = true;
        this.settingsDetailPage = detailPage;
        const header = detailPage.createDiv({ cls: "pa-settings-detail-page__header" });
        const detailBack = header.createEl("button", {
            cls: "pa-settings-detail-page__back",
            attr: { type: "button" },
        });
        this.detailHeading = header.createEl("h2", { attr: { tabindex: "-1" } });
        const detailBackIcon = detailBack.createSpan({
            cls: "pa-settings-detail-page__back-icon",
            attr: { "aria-hidden": "true" },
        });
        setIcon(detailBackIcon, "chevron-left");
        this.settingsDetailBack = detailBack;
        detailBack.onclick = () => this.requestSettingsDetailBack();
        detailPage.createDiv({ cls: "pa-settings-detail-page__body" });
        this.updateSettingsDetailBack();
        this.attachSettingsDetailKeydown();
        const content = layout.createDiv({ cls: "pa-settings-content" });

        this.renderHomeGroup(content, "ai-memory", "plugin.settings.home.group.aiMemory", (body) => {
            this.renderSettingsNav(
                body,
                "ai-connections",
                this.t("plugin.settings.home.ai.title"),
                this.aiConfigurationSummary(),
            );
            this.renderSettingsNav(
                body,
                "memory",
                this.t("plugin.settings.home.memory.title"),
                this.memoryStatusSummary(),
            );
            this.renderSettingsNav(
                body,
                "pagelet",
                this.t("plugin.settings.home.pagelet.title"),
                this.pageletSummary(),
            );
            this.renderSettingsNav(
                body,
                "source-scope",
                this.t("plugin.settings.home.scope.title"),
                this.t("plugin.settings.home.scope.desc"),
            );
        });

        this.renderHomeGroup(content, "capture-content", "plugin.settings.home.group.captureContent", (body) => {
            this.renderSettingsNav(
                body,
                "capture",
                this.t("plugin.settings.home.capture.title"),
                this.captureSummary(),
            );
            this.renderSettingsNav(
                body,
                "image-defaults",
                this.t("plugin.settings.home.image.title"),
                this.t("plugin.settings.home.image.desc"),
            );
            this.renderSaveSuggestionPreference(body);
        });

        this.renderHomeGroup(content, "appearance-tools", "plugin.settings.home.group.appearanceTools", (body) => {
            this.renderTagAppearanceSection(body);
            this.renderSettingsNav(
                body,
                "graph-options",
                this.t("plugin.settings.graph.options.title"),
                this.t("plugin.settings.home.graphDesc"),
            );
            this.renderSettingsNav(
                body,
                "statistics",
                this.t("plugin.settings.statistics.title"),
                this.t("plugin.settings.home.statisticsDesc"),
            );
        });

        this.renderHomeGroup(content, "sync-publishing", "plugin.settings.home.group.syncPublishing", (body) => {
            this.renderSettingsNav(
                body,
                "membase",
                this.t("plugin.membase.settings.title"),
                this.t("plugin.settings.home.membaseDesc"),
            );
            if (Platform.isDesktop) {
                this.renderSettingsNav(
                    body,
                    "ghost",
                    this.t("plugin.ghost.settings.title"),
                    this.t("plugin.settings.home.ghostDesc"),
                );
            }
        });

        this.renderHomeGroup(content, "advanced", "plugin.settings.home.group.advanced", (body) => {
            this.renderAdvancedSection(body);
            this.renderSettingsNav(
                body,
                "about-legal",
                this.t("plugin.settings.home.about.title"),
                this.t("plugin.settings.home.about.desc", { version: this.plugin.manifest.version }),
            );
        });

        this.decorateExistingSettingDetails(containerEl);
        this.premountSettingsDetails();
        this.settingsScrollRoot = this.findSettingsScrollRoot();
        this.markFormControlSettings(containerEl);
        this.subscribeSettingsStatus();
        const pendingAIDetail = this.pendingSettingsAIDetail;
        this.pendingSettingsAIDetail = null;
        if (pendingAIDetail) {
            if (pendingAIDetail.containerEl === containerEl) {
                this.openAIDetail(pendingAIDetail.target);
            }
            return;
        }
        if (this.pendingSettingsGroup) {
            this.openGroup(
                this.pendingSettingsGroup.id,
                this.pendingSettingsGroup.targetId,
                { external: this.pendingSettingsGroup.external },
            );
        }
    }

    private renderHomeGroup(
        content: HTMLElement,
        id: string,
        labelKey: PluginMessageKey,
        renderRows: (body: HTMLElement) => void,
    ): void {
        const section = content.createEl("section", {
            cls: "pa-settings-group",
            attr: { id: `pa-settings-group-${id}`, tabindex: "-1" },
        });
        if (Platform.isMobile && id === "ai-memory") {
            const header = section.createDiv({ cls: "pa-settings-mobile-heading" });
            header.createEl("h2", { text: this.t(labelKey) });
            const about = header.createEl("button", {
                cls: "clickable-icon",
                attr: { type: "button", "aria-label": this.settingsDetailTitle("about-legal") },
            });
            setIcon(about, "info");
            about.onclick = () => this.openSettingsDetail("about-legal", about);
        } else {
            section.createEl("h2", { text: this.t(labelKey) });
        }
        const body = section.createDiv({ cls: "pa-settings-group__body" });
        renderRows(body);
    }

    private clearSettingsStatusSubscriptions(): void {
        this.settingsStatusUnsubscribe?.();
        this.settingsStatusUnsubscribe = null;
    }

    private subscribeSettingsStatus(): void {
        this.clearSettingsStatusSubscriptions();
        const plugin = this.plugin;
        const unsubscribers: Array<() => void> = [];
        if (typeof plugin.onSettingsChanged === "function") {
            unsubscribers.push(plugin.onSettingsChanged(() => {
                if (!this.settingsVisible) return;
                if (this.activeDetailId === "pagelet") this.pageletPreferencesRefresh?.();
                this.refreshSettingsGroupSummaries();
            }));
        }
        if (typeof plugin.onMemoryStatusChanged === "function") {
            unsubscribers.push(plugin.onMemoryStatusChanged(() => {
                if (!this.settingsVisible) return;
                const row = this.settingsNavSummaries.get("memory");
                if (row) row.textContent = this.memoryStatusSummary();
                if (this.activeDetailId === "memory") this.updateMemoryDetailStatus();
            }));
        }
        this.settingsStatusUnsubscribe = () => {
            for (const unsubscribe of unsubscribers) unsubscribe();
        };
    }

    hide(): void {
        this.detachSettingsDetailKeydown();
        if (this.activeDetailId) this.advanceMemoryNavigationLifetime();
        this.pendingSettingsAIDetail = null;
        this.pendingSettingsGroup = null;
        this.settingsNavStack.length = 0;
        this.closeMembaseSettings();
        this.disposeGhostSettings?.();
        this.disposeGhostSettings = null;
        this.disposeSettingsDetails.forEach((dispose) => dispose());
        this.disposeSettingsDetails.clear();
        this.settingsDetailContainers.clear();
        this.settingsDetailTriggers.clear();
        this.settingsDetailTitleOverride = null;
        this.activeDetailId = null;
        this.memoryDetailStatusContainer = null;
        this.retrievalDescription = null;
        this.imageDescription = null;
        this.settingsVisible = false;
        this.clearSettingsStatusSubscriptions();
        // Obsidian invokes hide() when the user closes the settings tab.
        this.stopSettingsNavigation();
        const apiTokenSecretModal = this.apiTokenSecretModal;
        try {
            apiTokenSecretModal?.closeSafely();
        } catch {
            this.log("Failed to close API token editor with Settings");
        } finally {
            if (this.apiTokenSecretModal === apiTokenSecretModal) {
                this.apiTokenSecretModal = null;
            }
        }
        this.memoryControlCenterGeneration += 1;
        this.memoryControlCenterSnapshotReady = false;
        this.clearPermissionControlBindings();
        this.clearSourceScopeBindings();
        this.memoryControlCenterRefresh = null;
        const doc = this.containerEl.ownerDocument ?? getPlatformDocument();
        doc.body?.classList.remove("pa-settings-tab-open");
        this.debouncedSaveRunner.cancel();
        this.debouncedAIProviderSaveRunner.cancel();
        void this.savePendingSettings();
        this.flushPendingAIProviderConfiguration();
    }

    private debouncedSave(): void {
        this.settingsEditRevision += 1;
        this.hasPendingSettingsSave = true;
        this.settingsSaveError = false;
        this.updateSettingsSaveFeedback();
        this.debouncedSaveRunner();
    }

    private async savePendingSettings(): Promise<boolean> {
        if (!this.hasPendingSettingsSave) return true;
        const revision = this.settingsEditRevision;
        let saved = false;
        try {
            await this.plugin.saveSettings();
            saved = true;
            if (revision === this.settingsEditRevision) {
                this.hasPendingSettingsSave = false;
                this.settingsSaveError = false;
            }
        } catch (error) {
            if (revision === this.settingsEditRevision) this.settingsSaveError = true;
            this.log("Failed to persist Settings changes", error);
        }
        this.updateSettingsSaveFeedback();
        return saved;
    }

    private async saveImmediateSettings(): Promise<boolean> {
        this.settingsEditRevision += 1;
        this.hasPendingSettingsSave = true;
        this.settingsSaveError = false;
        this.updateSettingsSaveFeedback();
        return this.savePendingSettings();
    }

    private updateSettingsSaveFeedback(): void {
        const container = this.settingsSaveFeedback;
        if (!this.settingsVisible || !container || container.isConnected === false) return;
        container.empty();
        const failed = this.settingsSaveError || this.providerSaveError;
        const pending = this.hasPendingSettingsSave || this.latestAIProviderConfigurationDraft !== null;
        container.hidden = !failed && !pending;
        if (!failed && !pending) return;
        container.createSpan({ text: this.t(failed
            ? "plugin.settings.simple.saveFailed" : "plugin.settings.simple.saving") });
        if (!failed) return;
        const retry = container.createEl("button", {
            text: this.t("plugin.settings.memoryControlCenter.retry"), attr: { type: "button" },
        });
        retry.addEventListener("click", () => {
            retry.disabled = true;
            if (this.providerSaveError && this.latestAIProviderConfigurationDraft) {
                const pendingProvider = this.beginAIProviderConfigurationDraft(this.latestAIProviderConfigurationDraft);
                this.providerSaveError = false;
                void this.submitAIProviderConfiguration(pendingProvider.draft, pendingProvider.invocationEpoch);
            }
            if (this.settingsSaveError) {
                this.settingsSaveError = false;
                void this.savePendingSettings();
            }
            this.updateSettingsSaveFeedback();
        });
    }

    private configurePermissionToggle(
        key: string,
        toggle: ToggleComponent,
        read: () => boolean,
        save: (value: boolean) => Promise<void>,
        confirm?: (value: boolean) => Promise<boolean>,
        refresh?: () => void,
        disabled?: () => boolean,
    ): void {
        this.configurePermissionControl(key, toggle, read, save, confirm, refresh, disabled);
    }

    private clearPermissionControlBindings(): void {
        for (const state of this.permissionControls.values()) {
            state.sync = null;
            state.refresh = null;
        }
    }

    private clearSourceScopeBindings(): void {
        const { folders, tags, generatedNotePolicy, memory, pagelet } = this.sourceScopeStates;
        for (const state of [folders, tags, generatedNotePolicy, memory, ...Object.values(pagelet)]) {
            state.refresh = undefined;
        }
    }

    private configurePermissionControl<T extends boolean | string>(
        key: string,
        control: {
            setValue(value: T): unknown;
            setDisabled(disabled: boolean): unknown;
            onChange(callback: (value: T) => Promise<void>): unknown;
        },
        read: () => T,
        save: (value: T) => Promise<void>,
        confirm?: (value: T) => Promise<boolean>,
        refresh?: () => void,
        disabled?: () => boolean,
    ): void {
        const state = this.permissionControls.get(key) ?? { saving: false, sync: null, refresh: null };
        this.permissionControls.set(key, state);
        const generation = this.memoryControlCenterGeneration;
        let syncing = false;
        const sync = () => {
            if (generation !== this.memoryControlCenterGeneration) return;
            syncing = true;
            try {
                control.setValue(read());
                control.setDisabled(state.saving || Boolean(disabled?.()));
            } finally {
                syncing = false;
            }
        };
        state.sync = sync;
        state.refresh = refresh ?? null;
        sync();
        control.onChange(async (value) => {
            if (syncing || state.saving || disabled?.() || value === read()) return;
            state.saving = true;
            const syncDependent = () => {
                if (key === "memoryExtractionEnabled") {
                    this.permissionControls.get("memoryExtractionIncludeVaultInsights")?.sync?.();
                }
            };
            sync();
            syncDependent();
            try {
                if (confirm && !await confirm(value)) return;
                if (generation !== this.memoryControlCenterGeneration || disabled?.()) return;
                await save(value);
                state.refresh?.();
            } catch (error) {
                this.log("Failed to save Settings permission", error);
                new Notice(this.t("plugin.settings.simple.permissionSaveFailed"), 5000);
            } finally {
                state.saving = false;
                state.sync?.();
                syncDependent();
            }
        });
    }

    private getEffectiveAIProviderConfiguration(): {
        aiProvider: string;
        aiProviderPreset?: string;
        baseURL: string;
        chatModelName: string;
        embeddingModelName: string;
    } {
        const draft = this.latestAIProviderConfigurationDraft;
        return {
            aiProvider: draft?.aiProvider ?? this.plugin.settings.aiProvider,
            aiProviderPreset: draft?.aiProviderPreset ?? this.plugin.settings.aiProviderPreset,
            baseURL: draft?.baseURL ?? this.plugin.settings.baseURL,
            chatModelName: draft?.chatModelName ?? this.plugin.settings.chatModelName,
            embeddingModelName: draft?.embeddingModelName ?? this.plugin.settings.embeddingModelName,
        };
    }

    private beginAIProviderConfigurationDraft(patch: AIProviderConfigurationPatch): {
        draft: AIProviderConfigurationPatch;
        invocationEpoch: number;
    } {
        const invocationEpoch = this.plugin.beginAIProviderConfigurationMutation();
        const draft = {
            ...this.getEffectiveAIProviderConfiguration(),
            ...patch,
        };
        this.latestAIProviderConfigurationDraft = draft;
        this.latestAIProviderConfigurationEpoch = invocationEpoch;
        this.providerSaveError = false;
        this.updateSettingsSaveFeedback();
        return { draft, invocationEpoch };
    }

    private queueAIProviderConfigurationPatch(patch: AIProviderConfigurationPatch): void {
        const pending = this.beginAIProviderConfigurationDraft(patch);
        this.pendingAIProviderConfigurationPatch = pending.draft;
        this.pendingAIProviderConfigurationEpoch = pending.invocationEpoch;
        this.debouncedAIProviderSaveRunner();
    }

    private flushPendingAIProviderConfiguration(): void {
        const patch = this.pendingAIProviderConfigurationPatch;
        const invocationEpoch = this.pendingAIProviderConfigurationEpoch;
        if (!patch || invocationEpoch === null) return;
        this.pendingAIProviderConfigurationPatch = null;
        this.pendingAIProviderConfigurationEpoch = null;
        void this.submitAIProviderConfiguration(patch, invocationEpoch, false);
    }

    private async submitAIProviderConfiguration(
        patch: AIProviderConfigurationPatch,
        invocationEpoch: number,
        rebuildProviderFields = true,
    ): Promise<AISetupResult> {
        let result: AISetupResult;
        try {
            result = await this.plugin.updateAIProviderConfiguration(patch, invocationEpoch);
        } catch (error) {
            this.log("Failed to persist AI provider changes", error);
            result = { ok: false, code: "settings_save_failed" };
        }
        this.settleAIProviderConfiguration(invocationEpoch, result, rebuildProviderFields);
        return result;
    }

    private settleAIProviderConfiguration(
        invocationEpoch: number,
        result: AISetupResult,
        rebuildProviderFields: boolean,
    ): void {
        if (this.latestAIProviderConfigurationEpoch !== invocationEpoch) return;
        if (result.ok) {
            this.latestAIProviderConfigurationDraft = null;
            this.latestAIProviderConfigurationEpoch = null;
            if (this.settingsVisible) this.refreshAIProviderConfigurationControls(rebuildProviderFields);
            this.updateSettingsSaveFeedback();
            return;
        }
        this.providerSaveError = true;
        this.updateSettingsSaveFeedback();

        this.log("Failed to persist AI provider changes", result.code);
        new Notice(this.t("plugin.settings.ai.provider.saveFailed"), 5000);
    }

    private refreshAIProviderConfigurationControls(rebuildProviderFields: boolean): void {
        const settings = this.getEffectiveAIProviderConfiguration();
        this.aiProviderPresetDropdown?.setValue(
            settings.aiProvider ? deriveDisplayPreset(settings) : "",
        );
        // Text saves only change values within the existing controls. Rebuilding
        // here detaches the active input after the debounce and drops focus.
        if (rebuildProviderFields) this.rebuildProviderConfig();
        this.rebuildQwenOptions();
        // The embedding model is the only provider-dependent value inside the
        // Advanced Memory section. Preserve the rest of that section so an
        // in-flight confirmation keeps its live control and callback.
        if (this.memoryModelTextControl?.inputEl.value !== settings.embeddingModelName) {
            this.memoryModelTextControl?.setValue(settings.embeddingModelName);
        }
        this.rebuildFeaturedImage();
        this.refreshAIConnectionSummary();
        this.refreshSettingsGroupSummaries();
    }

    private committedAIProviderConfiguration(): {
        aiProvider: string;
        aiProviderPreset?: string;
        baseURL: string;
        chatModelName: string;
        embeddingModelName: string;
    } {
        return {
            aiProvider: this.plugin.settings.aiProvider,
            aiProviderPreset: this.plugin.settings.aiProviderPreset,
            baseURL: this.plugin.settings.baseURL,
            chatModelName: this.plugin.settings.chatModelName,
            embeddingModelName: this.plugin.settings.embeddingModelName,
        };
    }

    private aiConnectionSummary(): string {
        const configuration = this.committedAIProviderConfiguration();
        return this.t("plugin.settings.ai.currentModel", {
            model: configuration.chatModelName || this.t("plugin.settings.summary.provider.unconfigured"),
        });
    }

    private refreshAIConnectionSummary(): void {
        this.aiConnectionSummarySetting?.setDesc(this.aiConnectionSummary());
    }

    private aiConfigurationSummary(): string {
        const saved = this.plugin.settings.aiConnections;
        if (saved === undefined) {
            return this.plugin.settings.aiProvider
                ? this.t("plugin.settings.connections.summary.migration")
                : this.t("plugin.settings.connections.summary.firstSetup");
        }
        if (!isRecord(saved) || saved.schemaVersion !== 1
            || !Array.isArray(saved.connections) || !isRecord(saved.bindings)) {
            return this.t("plugin.settings.connections.invalid");
        }
        const chat = resolveAIConnection(saved, "chat");
        if (!chat.ok && chat.issue === "connection_unconfigured" && saved.defaultConnectionId === null) {
            return this.t("plugin.settings.connections.summary.noDefault");
        }
        return this.connectionSummary("chat", chat);
    }

    private connectionSummary(purpose: AIPurpose, result = resolveAIConnection(this.plugin.settings.aiConnections, purpose)): string {
        if (!result.ok) return this.t(`plugin.settings.connections.issue.${result.issue}`);
        const { name, model, connectionId } = result.connection;
        let state;
        try {
            state = this.plugin.getAIConnectionsController?.()?.getAIConnectionTokenState?.(connectionId);
        } catch {
            return this.t("plugin.settings.connections.invalid");
        }
        const key = state === "missing" ? this.t("plugin.settings.summary.token.missing")
            : state === "unknown" ? this.t("plugin.settings.summary.token.unknown") : "";
        return [name, model, key].filter(Boolean).join(" · ");
    }

    private memoryStatusSnapshot(): MemoryStatusSnapshot {
        const plugin = this.plugin;
        return plugin.memoryManager?.getStatusSnapshot() ?? {
            enabled: plugin.settings.memoryEnabled,
            status: plugin.settings.memoryEnabled ? "unknown" : "disabled",
            dirtyCount: 0,
            verificationPending: 0,
        };
    }

    private memoryStatusSummary(snapshot = this.memoryStatusSnapshot(), includeLearning = true): string {
        const plugin = this.plugin;
        const learning = plugin.settings.memoryExtractionEnabled
            ? this.t("plugin.settings.home.memory.learningOn")
            : this.t("plugin.settings.home.memory.learningOff");
        if (!plugin.settings.memoryEnabled) {
            return includeLearning && plugin.settings.memoryExtractionEnabled
                ? `${this.t("plugin.settings.home.memory.off")} · ${this.t("plugin.settings.home.memory.learningPaused")}`
                : this.t("plugin.settings.home.memory.off");
        }
        let status: string;
        switch (snapshot.status) {
            case "preparing":
                status = this.t(snapshot.preparation?.action === "refresh"
                    ? "plugin.settings.home.memory.updating" : "plugin.settings.home.memory.preparing");
                break;
            case "unprepared":
                status = this.t("plugin.settings.home.memory.unprepared");
                break;
            case "ready":
                status = snapshot.dirtyCount > 0
                    ? this.t("plugin.settings.home.memory.needsUpdate")
                    : this.t("plugin.settings.home.memory.ready");
                break;
            case "stale":
                status = this.t("plugin.settings.home.memory.needsUpdate");
                break;
            case "error":
                status = this.t("plugin.settings.home.memory.unavailable");
                break;
            default:
                status = this.t("plugin.settings.home.memory.unknown");
        }
        if ((snapshot.status === "ready" || snapshot.status === "stale")
            && typeof snapshot.indexedDocumentCount === "number") {
            status += ` · ${this.t("plugin.settings.home.memory.count", {
                count: snapshot.indexedDocumentCount,
            })}`;
        }
        return includeLearning ? `${status} · ${learning}` : status;
    }

    private pageletSummary(): string {
        const plugin = this.plugin;
        if (!plugin.settings.pagelet.enabled) {
            return this.t("plugin.settings.home.pagelet.disabled");
        }
        const backgroundAllowed = typeof plugin.isBackgroundDiscoveryEnabled === "function"
            ? plugin.isBackgroundDiscoveryEnabled()
            : plugin.settings.pagelet.backgroundDiscoveryEnabled;
        const background = backgroundAllowed
            ? this.t("plugin.settings.home.pagelet.backgroundOn")
            : this.t(plugin.settings.pagelet.backgroundDiscoveryEnabled
                ? "plugin.settings.home.pagelet.backgroundPaused" : "plugin.settings.home.pagelet.backgroundOff");
        const hints = !plugin.settings.pagelet.proactiveHints
            ? this.t("plugin.settings.home.pagelet.hintsOff")
            : plugin.settings.pagelet.petVisible
                ? this.t("plugin.settings.home.pagelet.hintsOn")
                : this.t("plugin.settings.home.pagelet.hintsPaused");
        return `${background} · ${hints}`;
    }

    private captureSummary(): string {
        const plugin = this.plugin;
        const quickCapture = plugin.settings.quickCapture;
        if (!quickCapture.enabled) return this.t("plugin.settings.home.capture.disabled");
        if (quickCapture.destination === "inbox") {
            return `${this.t("plugin.settings.quickCapture.destination.inbox")} · ${quickCapture.inboxPath}`;
        }
        if (quickCapture.destination === "current-file") {
            return this.t("plugin.settings.quickCapture.destination.currentFile");
        }
        const path = typeof plugin.settings.targetPath === "string" ? plugin.settings.targetPath.trim() : "";
        const target = path && path !== "." ? path : this.t("plugin.settings.home.capture.root");
        return `${this.t("plugin.settings.quickCapture.destination.daily")} · ${target}`;
    }

    private refreshSettingsGroupSummaries(): void {
        const update = (id: SettingsDetailId, text: string) => {
            const el = this.settingsNavSummaries.get(id);
            if (el && el.textContent !== text) el.textContent = text;
        };
        update("ai-connections", this.aiConfigurationSummary());
        update("memory", this.memoryStatusSummary());
        update("pagelet", this.pageletSummary());
        update("capture", this.captureSummary());
        if (this.retrievalDescription) this.retrievalDescription.textContent = this.connectionSummary("embedding");
        if (this.imageDescription) this.imageDescription.textContent = this.connectionSummary("image");
        if (this.activeDetailId === "image-defaults") this.refreshImageOptions?.();
        if (this.activeDetailId === "memory") this.updateMemoryDetailStatus();
    }

    private settingsScrollBehavior(): ScrollBehavior {
        try {
            const win = (this.containerEl.ownerDocument ?? getPlatformDocument()).defaultView;
            return win?.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
        } catch {
            return "smooth";
        }
    }

    private findSettingsScrollRoot(): HTMLElement {
        const { containerEl } = this;
        const verticalTabContent = typeof containerEl.closest === "function"
            ? containerEl.closest<HTMLElement>(".vertical-tab-content")
            : null;
        const verticalTabContainer = typeof containerEl.closest === "function"
            ? containerEl.closest<HTMLElement>(".vertical-tab-content-container")
            : null;
        const candidates = [...new Set([
            verticalTabContent,
            verticalTabContainer,
            containerEl,
        ].filter((candidate): candidate is HTMLElement => Boolean(candidate)))];
        const scrollable = candidates.find((candidate) => {
            if (candidate.scrollHeight > candidate.clientHeight + 1) return true;
            try {
                const overflowY = candidate.ownerDocument.defaultView
                    ?.getComputedStyle(candidate).overflowY;
                return overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay";
            } catch {
                return false;
            }
        });
        return scrollable ?? verticalTabContent ?? containerEl;
    }

    private stopSettingsNavigation(): void {
        this.settingsScrollRoot = null;
        this.settingsNavSummaries.clear();
    }

    private markFormControlSettings(containerEl: HTMLElement): void {
        const settings = containerEl.findAll(".setting-item");
        settings.forEach((settingEl) => {
            const controlEl = settingEl.querySelector<HTMLElement>(".setting-item-control");
            if (!controlEl) {
                return;
            }
            const controls = controlEl.findAll("input, select, textarea, button")
                .filter((control) => (
                    !control.classList.contains("is-measuring")
                    && control.getAttribute("aria-hidden") !== "true"
                ));
            const customControls = controlEl.findAll(
                ".clickable-icon, .checkbox-container, .pa-settings-skill-picker",
            );
            const skillPicker = controlEl.querySelector<HTMLElement>(".pa-settings-skill-picker");
            if (!controls.length && !customControls.length) {
                return;
            }
            const modifierClasses = [
                "pa-setting-layout--field",
                "pa-setting-layout--compact",
                "pa-setting-layout--cluster",
                "pa-setting-layout--stacked",
            ];
            settingEl.classList.remove("pa-setting-has-form-control", ...modifierClasses);
            settingEl.classList.add("pa-setting-layout");
            settingEl.querySelector<HTMLElement>(".setting-item-info")?.classList.add("pa-setting-form-info");
            controlEl.classList.add("pa-setting-form-control");
            const primaryFields = controls.filter((control) => (
                control.matches(
                    "select, textarea, input:not([type]), input[type='text'], input[type='number'], "
                    + "input[type='password'], input[type='url'], input[type='email'], input[type='search']",
                )
            ));
            primaryFields.forEach((control) => control.classList.add("pa-setting-form-input"));
            for (const control of controls) {
                if (!control.matches("button")) continue;
                control.classList.toggle("pa-setting-text-button", !control.querySelector("svg"));
            }
            let layoutClass = "pa-setting-layout--compact";
            if (skillPicker || controls.some((control) => control.matches("textarea"))) {
                layoutClass = "pa-setting-layout--stacked";
            } else if (controls.length > 1 || primaryFields.length > 1) {
                layoutClass = "pa-setting-layout--cluster";
            } else if (primaryFields.length === 1) {
                layoutClass = "pa-setting-layout--field";
            }
            settingEl.classList.add(layoutClass);
        });
    }

    private openApiTokenSecretEditor(kind: 'chat' | 'image' = 'chat'): void {
        if (this.plugin.settings.aiConnections !== undefined) return;
        if (this.apiTokenSecretModal) {
            return;
        }
        const plugin = this.plugin;
        const app = this.app;
        const secretId = kind === 'image' ? plugin.getImageAPITokenSecretId() : plugin.getAPITokenSecretId();
        let existing = "";
        try {
            existing = (kind === 'image'
                ? plugin.getConfiguredImageAPITokenSecret() : plugin.getConfiguredAPITokenSecret()) ?? "";
        } catch {
            plugin.clearTokenCache();
            plugin.log("Failed to read API token");
            new Notice(this.t("plugin.settings.apiToken.modal.loadFailed"), 4000);
            return;
        }
        const translate = this.t.bind(this);
        const rebuildProviderConfig = () => kind === 'image' ? this.rebuildFeaturedImage() : this.rebuildProviderConfig();
        const releaseModal = (modal: Modal) => {
            if (this.apiTokenSecretModal === modal) {
                this.apiTokenSecretModal = null;
            }
        };

        class ApiTokenSecretModal extends Modal {
            private disposed = false;

            onOpen(): void {
                const { contentEl } = this;
                contentEl.empty();
                contentEl.addClass("pa-api-token-secret-modal");
                new Setting(contentEl)
                    .setName(existing
                        ? translate("plugin.settings.apiToken.modal.editTitle")
                        : translate("plugin.settings.apiToken.modal.addTitle"))
                    .setHeading();

                new Setting(contentEl)
                    .setName(translate("plugin.settings.apiToken.modal.id.name"))
                    .setDesc(translate("plugin.settings.apiToken.modal.id.desc"))
                    .addText((text) => {
                        text.setValue(secretId);
                        text.inputEl.readOnly = true;
                        text.inputEl.addClass("pa-secret-edit-id-input");
                    });

                let secretValue = existing;
                let secretInput: HTMLInputElement | null = null;
                let revealed = false;
                const secretSetting = new Setting(contentEl)
                    .setName(translate("plugin.settings.apiToken.modal.secret.name"))
                    .setDesc(translate("plugin.settings.apiToken.modal.secret.desc"))
                    .addText((text) => {
                        secretInput = text.inputEl;
                        text.inputEl.type = "password";
                        text.inputEl.autocomplete = "off";
                        text.inputEl.autocapitalize = "none";
                        text.inputEl.spellcheck = false;
                        text.inputEl.setAttribute("autocorrect", "off");
                        text.setPlaceholder("sk-...");
                        text.setValue(existing);
                        text.onChange((value) => {
                            secretValue = value;
                        });
                    });
                secretSetting.addExtraButton((button) => {
                    button
                        .setIcon("eye-off")
                        .setTooltip(translate("plugin.settings.apiToken.modal.showSecret"))
                        .onClick(() => {
                            if (!secretInput) {
                                return;
                            }
                            revealed = !revealed;
                            secretInput.type = revealed ? "text" : "password";
                            button.setIcon(revealed ? "eye" : "eye-off");
                            button.setTooltip(
                                revealed
                                    ? translate("plugin.settings.apiToken.modal.hideSecret")
                                    : translate("plugin.settings.apiToken.modal.showSecret")
                            );
                        });
                });

                new Setting(contentEl)
                    .addButton((button) => {
                        let saving = false;
                        let completed = false;
                        button
                            .setButtonText(translate("plugin.settings.apiToken.modal.save"))
                            .setCta()
                            .onClick(async () => {
                                if (saving || completed) {
                                    return;
                                }
                                if (plugin.settings.aiConnections !== undefined) {
                                    this.closeSafely();
                                    return;
                                }
                                saving = true;
                                button.setDisabled(true);
                                try {
                                    const value = secretValue.trim();
                                    if (value === "") {
                                        if (!existing) {
                                            this.closeSafely();
                                            return;
                                        }
                                        let confirmed = false;
                                        try {
                                            confirmed = await confirmUserAction(app, {
                                                title: translate("plugin.settings.ai.apiToken.remove.title"),
                                                message: translate("plugin.settings.ai.apiToken.remove.message"),
                                                confirmText: translate("plugin.settings.ai.apiToken.remove.confirm"),
                                                cancelText: translate("plugin.settings.ai.apiToken.remove.cancel"),
                                            });
                                        } catch {
                                            plugin.log("Failed to confirm API token removal");
                                            new Notice(translate("plugin.settings.apiToken.modal.saveFailed"), 4000);
                                            return;
                                        }
                                        if (!confirmed || this.disposed) {
                                            return;
                                        }
                                    }

                                    if (plugin.settings.aiConnections !== undefined) {
                                        this.closeSafely();
                                        return;
                                    }
                                    try {
                                        if (kind === 'image') await plugin.setImageAPITokenSecret(value);
                                        else plugin.setAPITokenSecret(value);
                                    } catch {
                                        plugin.log("Failed to save API token");
                                        try {
                                            rebuildProviderConfig();
                                        } catch {
                                            plugin.log("Failed to refresh API token setting");
                                        }
                                        try {
                                            await plugin.notifyAIReadinessChanged();
                                        } catch {
                                            plugin.log("Failed to notify AI readiness after API token change");
                                        }
                                        new Notice(translate("plugin.settings.apiToken.modal.saveFailed"), 4000);
                                        return;
                                    }
                                    completed = true;
                                    try {
                                        rebuildProviderConfig();
                                    } catch {
                                        plugin.log("Failed to refresh API token setting");
                                    }
                                    try {
                                        await plugin.notifyAIReadinessChanged();
                                    } catch {
                                        plugin.log("Failed to notify AI readiness after API token change");
                                    }
                                    this.closeSafely();
                                    if (value !== "") {
                                        new Notice(translate("plugin.settings.apiToken.modal.saved"), 3000);
                                    }
                                } finally {
                                    saving = false;
                                    button.setDisabled(false);
                                }
                            });
                    })
                    .addButton((button) => {
                        button
                            .setButtonText(translate("plugin.settings.apiToken.modal.cancel"))
                            .onClick(() => this.closeSafely());
                    });
            }

            onClose(): void {
                this.disposed = true;
                this.contentEl.empty();
                releaseModal(this);
            }

            closeSafely(): void {
                this.disposed = true;
                try {
                    this.close();
                } catch {
                    this.contentEl.empty();
                    this.modalEl.remove();
                    this.containerEl.remove();
                    plugin.log("Failed to close API token editor");
                } finally {
                    releaseModal(this);
                }
            }
        }

        const modal = new ApiTokenSecretModal(this.app);
        this.apiTokenSecretModal = modal;
        try {
            modal.open();
        } catch {
            modal.closeSafely();
            releaseModal(modal);
            plugin.log("Failed to open API token editor");
            new Notice(translate("plugin.settings.apiToken.modal.openFailed"), 4000);
        }
    }

    private renderHeader(parentEl: HTMLElement): void {
        parentEl.createEl("h2", { text: `Personal Assistant · ${this.plugin.manifest.version}` });
        const byline = parentEl.createEl("p", { text: this.t("plugin.settings.header.byline") });
        const link = byline.createEl("a", {
            cls: "pa-settings-header-link",
            text: this.t("plugin.settings.header.repo"),
        });
        link.href = "https://github.com/edonyzpc/personal-assistant";
    }

    private renderRecordDestination(parentEl: HTMLElement): void {
        const plugin = this.plugin;
        new Setting(parentEl).setName(this.t("plugin.settings.record.targetPath.name"))
            .setDesc(this.t("plugin.settings.record.targetPath.desc"))
            .addText(text => text
                .setPlaceholder('.')
                .setValue(plugin.settings.targetPath)
                .onChange((value) => {
                    this.log('target path: ' + value);
                    plugin.settings.targetPath = value;
                    this.debouncedSave();
                }));
    }

    private renderRecordFormattingDetails(parentEl: HTMLElement): void {
        const plugin = this.plugin;
        const details = parentEl.createEl("details", { cls: "pa-settings-detail" });
        details.createEl("summary", { text: this.t("plugin.settings.record.formatDetails") });
        const formattingBody = details.createDiv({ cls: "pa-settings-detail__body" });
        const fileFormatSetting = new Setting(formattingBody).setName(this.t("plugin.settings.record.fileFormat.name"))
            .addText(text => text.setPlaceholder('YYYY-MM-DD')
                .setValue(plugin.settings.fileFormat)
                .onChange((value) => {
                    this.log('format setting: ' + value);
                    plugin.settings.fileFormat = value;
                    this.debouncedSave();
                }));
        fileFormatSetting.descEl.createEl('p', undefined, (p) => {
            p.innerText = this.t("plugin.settings.record.fileFormat.descPrefix");
            p.createEl('a', undefined, (link) => {
                link.innerText = this.t("plugin.settings.record.fileFormat.link");
                link.href = 'https://momentjs.com/docs/#/displaying/format/';
            });
        });
        new Setting(formattingBody).setName(this.t("plugin.settings.record.author.name"))
            .setDesc(this.t("plugin.settings.record.author.desc"))
            .addText(text => text
                .setPlaceholder('')
                .setValue(plugin.settings.author)
                .onChange((value) => {
                    plugin.settings.author = value.trim();
                    this.debouncedSave();
                }));
        new Setting(formattingBody).setName(this.t("plugin.settings.record.noteTemplate.name"))
            .setDesc(this.t("plugin.settings.record.noteTemplate.desc"))
            .addTextArea(text => {
                text.setPlaceholder(DEFAULT_NOTE_TEMPLATE)
                    .setValue(plugin.settings.noteTemplate)
                    .onChange((value) => {
                        plugin.settings.noteTemplate = value;
                        this.debouncedSave();
                    });
                text.inputEl.rows = 12;
            });
        new Setting(formattingBody).setName(this.t("plugin.settings.record.indexPath.name"))
            .setDesc(this.t("plugin.settings.record.indexPath.desc"))
            .addText(text => text
                .setPlaceholder("Index/Thoughts.md")
                .setValue(plugin.settings.recordIndexPath)
                .onChange((value) => {
                    plugin.settings.recordIndexPath = value.trim();
                    this.debouncedSave();
                }));
        new Setting(formattingBody).setName(this.t("plugin.settings.record.previewNumber.name"))
            .setDesc(this.t("plugin.settings.record.previewNumber.desc"))
            .addText(text => {
                text.setPlaceholder('5')
                    .setValue(plugin.settings.previewLimits.toString())
                    .onChange((value) => {
                        plugin.settings.previewLimits = safeParseInt(value, plugin.settings.previewLimits, 1, PREVIEW_LIMITS_MAX);
                        this.debouncedSave();
                    })
            });
    }

    private renderQuickCaptureSection(parentEl: HTMLElement): void {
        const plugin = this.plugin;
        parentEl.createEl("p", {
            text: this.t("plugin.settings.quickCapture.desc"),
            cls: "pa-settings-section-desc-sm",
        });

        const enabledSetting = new Setting(parentEl).setName(this.t("plugin.settings.quickCapture.enabled.name"))
            .setDesc(this.t("plugin.settings.quickCapture.enabled.desc"));
        const children = parentEl.createDiv({ cls: "pa-settings-nested" });
        children.hidden = !plugin.settings.quickCapture.enabled;
        enabledSetting
            .addToggle(toggle => toggle
                .setValue(plugin.settings.quickCapture.enabled)
                .onChange((value) => {
                    plugin.settings.quickCapture.enabled = value;
                    children.hidden = !value;
                    this.debouncedSave();
                }));

        const destinationSetting = new Setting(children).setName(this.t("plugin.settings.quickCapture.destination.name"))
            .setDesc(this.t("plugin.settings.quickCapture.destination.desc"));
        const inbox = children.createDiv();
        inbox.hidden = plugin.settings.quickCapture.destination !== "inbox";
        destinationSetting
            .addDropdown(dropdown => dropdown
                .addOption("daily", this.t("plugin.settings.quickCapture.destination.daily"))
                .addOption("inbox", this.t("plugin.settings.quickCapture.destination.inbox"))
                .addOption("current-file", this.t("plugin.settings.quickCapture.destination.currentFile"))
                .setValue(plugin.settings.quickCapture.destination)
                .onChange((value) => {
                    plugin.settings.quickCapture.destination = normalizeQuickCaptureDestination(value);
                    inbox.hidden = plugin.settings.quickCapture.destination !== "inbox";
                    this.debouncedSave();
                }));

        new Setting(inbox).setName(this.t("plugin.settings.quickCapture.inboxPath.name"))
            .setDesc(this.t("plugin.settings.quickCapture.inboxPath.desc"))
            .addText(text => text
                .setPlaceholder(QUICK_CAPTURE_DEFAULTS.inboxPath)
                .setValue(plugin.settings.quickCapture.inboxPath)
                .onChange((value) => {
                    plugin.settings.quickCapture.inboxPath = normalizeQuickCaptureInboxPath(value);
                    this.debouncedSave();
                }));

        new Setting(children).setName(this.t("plugin.settings.quickCapture.postProcessing.name"))
            .setDesc(this.t("plugin.settings.quickCapture.postProcessing.desc"))
            .addToggle(toggle => this.configurePermissionToggle("quickCapture.postProcessingEnabled", toggle,
                () => plugin.settings.quickCapture.postProcessingEnabled,
                (value) => plugin.saveSettingsPermissions({ quickCapture: { postProcessingEnabled: value } })));
    }

    private renderDataBoundarySection(parentEl: HTMLElement): void {
        const plugin = this.plugin;
        parentEl.createEl("p", {
            text: this.t("plugin.settings.dataBoundary.desc"),
            cls: "pa-settings-section-desc-sm",
        });

        this.renderSourceExclusion(parentEl, new Setting(parentEl)
            .setName(this.t("plugin.settings.dataBoundary.excludedFolders.name"))
            .setDesc(this.t("plugin.settings.dataBoundary.excludedFolders.desc")),
        this.sourceScopeStates.folders, "private, archive/sensitive",
        () => plugin.settings.dataBoundary.excludedFolders,
        (next) => plugin.saveSettingsPermissions({ dataBoundary: { excludedFolders: next } }));

        this.renderSourceExclusion(parentEl, new Setting(parentEl)
            .setName(this.t("plugin.settings.dataBoundary.excludedTags.name"))
            .setDesc(this.t("plugin.settings.dataBoundary.excludedTags.desc")),
        this.sourceScopeStates.tags, "private, sensitive",
        () => plugin.settings.dataBoundary.excludedTags,
        (next) => plugin.saveSettingsPermissions({ dataBoundary: { excludedTags: next } }),
        (value) => normalizeTrimmedStringArray(value.split(","), [])
            .map((tag) => tag.replace(/^#/, "")).filter(Boolean));

        this.renderGeneratedNotePolicy(parentEl);

        new Setting(parentEl)
            .setName(this.t("plugin.settings.dataBoundary.providerDisclosure.name"))
            .setDesc(this.t("plugin.settings.dataBoundary.providerDisclosure.desc"));

    }

    private renderRetrievalHabitSection(parentEl: HTMLElement): void {
        const plugin = this.plugin;
        new Setting(parentEl)
            .setName(this.t("plugin.settings.retrievalHabit.enabled.name"))
            .setDesc(this.t("plugin.settings.retrievalHabit.enabled.desc"))
            .addToggle(toggle => this.configurePermissionToggle("retrievalHabitProfile.enabled", toggle,
                () => plugin.settings.retrievalHabitProfile.enabled,
                (value) => plugin.saveSettingsPermissions({ retrievalHabitProfile: { enabled: value } }),
                async (value) => !value || confirmUserAction(this.app, {
                            title: this.t("plugin.settings.retrievalHabit.enableConfirm.title"),
                            message: this.t("plugin.settings.retrievalHabit.enableConfirm.message"),
                            confirmText: this.t("plugin.settings.retrievalHabit.enableConfirm.confirm"),
                })));

        new Setting(parentEl)
            .setName(this.t("plugin.settings.retrievalHabit.clear.name"))
            .setDesc(this.t("plugin.settings.retrievalHabit.clear.desc"))
            .addButton(button => button
                .setButtonText(this.t("plugin.settings.retrievalHabit.clear.button"))
                .setDisabled(plugin.settings.retrievalHabitProfile.state.aggregates.length === 0)
                .onClick(async () => {
                    const generation = this.memoryControlCenterGeneration;
                    const confirmed = await confirmUserAction(this.app, {
                        title: this.t("plugin.settings.retrievalHabit.clearConfirm.title"),
                        message: this.t("plugin.settings.retrievalHabit.clearConfirm.message"),
                        confirmText: this.t("plugin.settings.retrievalHabit.clearConfirm.confirm"),
                    });
                    if (!confirmed || generation !== this.memoryControlCenterGeneration) return;
                    button.setDisabled(true);
                    try {
                        await plugin.saveSettingsPermissions({ retrievalHabitProfile: {
                            state: { aggregates: [], clearedAt: new Date().toISOString() },
                        } });
                        new Notice(this.t("plugin.settings.retrievalHabit.clear.done"), 4000);
                        this.refreshMemoryControlCenter();
                    } catch (error) {
                        plugin.log("Failed to clear local learning", error);
                        new Notice(this.t("plugin.settings.simple.permissionSaveFailed"), 5000);
                        if (generation === this.memoryControlCenterGeneration) button.setDisabled(false);
                    }
                }));

    }

    private renderStatisticsSection(parentEl: HTMLElement): void {
        const plugin = this.plugin;
        // setting for show statistics
        new Setting(parentEl).setName(this.t("plugin.settings.statistics.animation.name")).addToggle((cb) =>
            cb.setValue(plugin.settings.animation)
                .onChange((value) => {
                    plugin.settings.animation = value;
                    void this.saveImmediateSettings();
                })
        );

        new Setting(parentEl)
            .setName(this.t("plugin.settings.statistics.sectionCounts.name"))
            .setDesc(this.t("plugin.settings.statistics.sectionCounts.desc"))
            .addToggle((toggle) => {
                toggle
                    .setValue(plugin.settings.displaySectionCounts)
                    .onChange(async (value) => {
                        plugin.settings.displaySectionCounts = value;
                        await this.saveImmediateSettings();
                    });
            });

        new Setting(parentEl)
            .setName(this.t("plugin.settings.statistics.countComments.name"))
            .setDesc(this.t("plugin.settings.statistics.countComments.desc"))
            .addToggle((toggle) => {
                toggle
                    .setValue(plugin.settings.countComments)
                    .onChange(async (value) => {
                        plugin.settings.countComments = value;
                        await this.saveImmediateSettings();
                    });
            });
        new Setting(parentEl)
            .setName(this.t("plugin.settings.statistics.sync.name"))
            .setDesc(this.t("plugin.settings.statistics.sync.desc"))
            .addToggle((toggle) => this.configurePermissionToggle("statisticsSyncEnabled", toggle,
                () => Boolean(plugin.settings.statisticsSyncEnabled),
                (value) => plugin.setStatisticsSyncEnabled(value)));
    }

    private renderAISection(parentEl: HTMLElement): void {
        const plugin = this.plugin;
        parentEl.createEl('h2', { text: this.t("plugin.settings.ai.title") });
        parentEl.createEl("p", {
            text: this.t("plugin.settings.ai.desc"),
            cls: "pa-settings-section-desc",
        });

        const providerSetting = new Setting(parentEl).setName(this.t("plugin.settings.ai.provider.name"))
            .setDesc(this.t("plugin.settings.ai.provider.desc"))
            .addDropdown(dropDown => {
                this.aiProviderPresetDropdown = dropDown;
                const initialConfiguration = this.getEffectiveAIProviderConfiguration();
                if (!initialConfiguration.aiProvider) {
                    dropDown.addOption('', this.t("plugin.settings.ai.provider.choose"));
                }
                for (const [key, preset] of Object.entries(PROVIDER_PRESETS)) {
                    dropDown.addOption(key, preset.label);
                }

                const initialPreset = initialConfiguration.aiProvider
                    ? deriveDisplayPreset(initialConfiguration)
                    : '';
                dropDown.setValue(initialPreset);

                dropDown.onChange(async (value) => {
                    plugin.log("changing AI provider preset", value);
                    if (!value) {
                        return;
                    }
                    const preset = PROVIDER_PRESETS[value];
                    if (!preset) {
                        return;
                    }

                    const currentConfiguration = this.getEffectiveAIProviderConfiguration();
                    if (currentConfiguration.aiProvider) {
                        const prevKey = deriveDisplayPreset(currentConfiguration);
                        if (value !== prevKey) {
                            const prev = PROVIDER_PRESETS[prevKey];
                            const hasCustomURL = prevKey === "custom"
                                ? currentConfiguration.baseURL !== ""
                                : Boolean(prev) && currentConfiguration.baseURL !== prev.baseURL;
                            const hasCustomModel = prevKey === "custom"
                                ? currentConfiguration.chatModelName !== ""
                                : Boolean(prev) && currentConfiguration.chatModelName !== prev.chatModelName;
                            const hasCustomMemoryModel = prevKey === "custom"
                                ? currentConfiguration.embeddingModelName !== ""
                                : Boolean(prev) && currentConfiguration.embeddingModelName !== prev.embeddingModelName;
                            const confirmed = await confirmUserAction(this.app, {
                                title: this.t("plugin.settings.ai.provider.switch.title"),
                                message: value === "custom"
                                    ? this.t("plugin.settings.ai.provider.switch.customMessage")
                                    : this.t("plugin.settings.ai.provider.switch.presetMessage"),
                                confirmText: this.t("plugin.settings.ai.provider.switch.confirm"),
                            });
                            if (!confirmed) {
                                dropDown.setValue(prevKey);
                                return;
                            }
                            if (!hasCustomURL && !hasCustomModel && !hasCustomMemoryModel) {
                                plugin.log("Switching provider from unmodified preset", { from: prevKey, to: value });
    }

                    }

                    }

                    if (plugin.getAPITokenCacheState() === "unknown") {
                        plugin.refreshAPITokenPresence();
                    }
                    plugin.cancelActiveMemoryPreparation();
                    this.debouncedAIProviderSaveRunner.cancel();
                    this.pendingAIProviderConfigurationPatch = null;
                    this.pendingAIProviderConfigurationEpoch = null;
                    const submission = this.beginAIProviderConfigurationDraft({
                        aiProvider: preset.runtimeProvider,
                        aiProviderPreset: value,
                        ...(value === "custom" ? {} : {
                            baseURL: preset.baseURL,
                            chatModelName: preset.chatModelName,
                            embeddingModelName: preset.embeddingModelName,
                        }),
                    });
                    await this.submitAIProviderConfiguration(
                        submission.draft,
                        submission.invocationEpoch,
                    );
                });
            });
        this.aiConnectionSummarySetting = providerSetting;
        providerSetting.setDesc(this.aiConnectionSummary());

        this.providerConfigContainer = parentEl.createDiv();
        this.rebuildProviderConfig();

        this.qwenOptionsContainer = parentEl.createDiv();
        this.rebuildQwenOptions();
    }

    private rebuildProviderConfig(): void {
        if (!this.providerConfigContainer) return;
        this.providerConfigContainer.empty();
        const plugin = this.plugin;
        const root = this.providerConfigContainer;
        let container = root;
        const providerConfiguration = this.getEffectiveAIProviderConfiguration();

        if (!providerConfiguration.aiProvider) {
            // Fresh install: hide Token / URL / Model fields until the user
            // chooses a provider above. Without this guard the user is faced
            // with empty Token + Base URL + Model fields and no clue which
            // values belong with which provider.
            container.createEl("p", {
                text: this.t("plugin.settings.ai.provider.prompt"),
                cls: "pa-settings-provider-prompt",
            });
            return;
        }

        new Setting(container)
            .setName(this.t("plugin.settings.ai.apiToken.name"))
            .setDesc(this.t("plugin.settings.ai.apiToken.desc"))
            .addButton((button) => {
                const tokenState = plugin.getAPITokenCacheState();
                const buttonKey = tokenState === "present"
                    ? "plugin.settings.apiToken.modal.editTitle"
                    : tokenState === "missing"
                        ? "plugin.settings.apiToken.modal.addTitle"
                        : "plugin.settings.apiToken.modal.manageTitle";
                button
                    .setButtonText(this.t(buttonKey))
                    .onClick(() => this.openApiTokenSecretEditor());
            });

        container = this.createSettingsDetail(root, "plugin.settings.simple.advancedConnection");
        const connectionDetails = container.parentElement as HTMLDetailsElement;
        connectionDetails.open = deriveDisplayPreset(providerConfiguration) === "custom";
        new Setting(container)
            .setName(this.t("plugin.settings.ai.baseUrl.name"))
            .setDesc(this.t("plugin.settings.ai.baseUrl.desc"))
            .addText((text) => {
                text.setPlaceholder("https://api.openai.com/v1");
                text.setValue(providerConfiguration.baseURL);
                text.onChange((value: string) => {
                    const current = this.getEffectiveAIProviderConfiguration();
                    const currentBaseURL = current.baseURL;
                    const currentPreset = current.aiProviderPreset;
                    if (value === currentBaseURL && currentPreset === "custom") return;
                    if (value !== currentBaseURL) {
                        plugin.cancelActiveMemoryPreparation();
                    }
                    this.queueAIProviderConfigurationPatch({
                        baseURL: value,
                        aiProviderPreset: "custom",
                    });
                    // Visual sync (enabling/disabling DashScope-only toggles)
                    // remains synchronous while the durable tuple is debounced.
                    this.refreshQwenResponseOptionAvailability?.(value);
                    this.rebuildFeaturedImage(value);
                });
            });

        new Setting(container)
            .setName(this.t("plugin.settings.ai.chatModel.name"))
            .setDesc(this.t("plugin.settings.ai.chatModel.desc"))
            .addText((text) => {
                text.setPlaceholder("gpt-6.1-terra");
                text.setValue(providerConfiguration.chatModelName);
                text.onChange((value: string) => {
                    const current = this.getEffectiveAIProviderConfiguration();
                    const currentModel = current.chatModelName;
                    const currentPreset = current.aiProviderPreset;
                    if (value === currentModel && currentPreset === "custom") return;
                    this.queueAIProviderConfigurationPatch({
                        chatModelName: value,
                        aiProviderPreset: "custom",
                    });
                });
            });

        {
            const policyModelSetting = new Setting(container);
            (policyModelSetting as Setting & { settingEl?: HTMLElement }).settingEl?.addClass("pa-policy-model-setting");
            policyModelSetting
                .setName(this.t("plugin.settings.ai.policyModel.name"))
                .setDesc(this.t("plugin.settings.ai.policyModel.desc"))
                .addText((text) => {
                    text.setPlaceholder(providerConfiguration.chatModelName || "optional");
                    text.setValue(plugin.settings.policyModelName);
                    text.onChange((value: string) => {
                        plugin.settings.policyModelName = value.trim();
                        this.debouncedSave();
                    });
                });
        }
        this.renderMemoryModelField(container);
        this.markFormControlSettings(container);
        this.refreshSettingsGroupSummaries();
    }

    private rebuildQwenOptions(): void {
        if (!this.qwenOptionsContainer) return;
        this.qwenOptionsContainer.empty();
        this.refreshQwenResponseOptionAvailability = null;

        const plugin = this.plugin;
        const providerConfiguration = this.getEffectiveAIProviderConfiguration();
        if (providerConfiguration.aiProvider !== 'qwen') return;

        const container = this.createSettingsDetail(this.qwenOptionsContainer, "plugin.settings.qwen.title");
        const qwenOptionToggles: QwenResponseOptionToggle[] = [];
        container.createEl('h3', { text: this.t("plugin.settings.qwen.title") });
        const qwenOptionsDescriptionEl = container.createEl("p", { cls: "pa-settings-section-desc-sm" });
        this.refreshQwenResponseOptionAvailability = (baseURL = providerConfiguration.baseURL) => {
            updateQwenResponseOptionAvailability(
                baseURL,
                qwenOptionsDescriptionEl,
                qwenOptionToggles,
                {
                    dashScopeDescription: this.t("plugin.qwen.desc.dashScope"),
                    nonDashScopeDescription: this.t("plugin.qwen.desc.nonDashScope"),
                },
            );
            this.permissionControls.get("webSearchEnabled")?.sync?.();
        };

        new Setting(container)
            .setName(this.t("plugin.settings.qwen.thinking.name"))
            .setDesc(this.t("plugin.settings.qwen.thinking.desc"))
            .addToggle((toggle) => {
                qwenOptionToggles.push(toggle);
                toggle
                    .setValue(plugin.settings.qwenThinkingEnabled)
                    .onChange(async (value) => {
                        plugin.settings.qwenThinkingEnabled = value;
                        await this.saveImmediateSettings();
                    });
            });

        new Setting(container)
            .setName(this.t("plugin.settings.qwen.webSearch.name"))
            .setDesc(this.t("plugin.settings.qwen.webSearch.desc"))
            .addToggle((toggle) => {
                qwenOptionToggles.push(toggle);
                this.configurePermissionToggle("webSearchEnabled", toggle,
                    () => plugin.settings.webSearchEnabled,
                    (value) => plugin.saveSettingsPermissions({ webSearchEnabled: value }),
                    undefined, undefined,
                    () => !isDashScopeCompatibleBaseURL(this.getEffectiveAIProviderConfiguration().baseURL));
            });

        this.refreshQwenResponseOptionAvailability();
        this.markFormControlSettings(container);
    }

    private renderTagAppearanceSection(parentEl: HTMLElement): void {
        new Setting(parentEl)
            .setName(this.t("plugin.settings.tagAppearance.name"))
            .setDesc(this.t("plugin.settings.tagAppearance.desc"))
            .addToggle(toggle => this.configurePermissionToggle("tagStyleEnabled", toggle,
                () => this.plugin.settings.tagStyleEnabled,
                value => this.plugin.setTagStyleEnabled(value)));
    }

    private renderAdvancedSection(parentEl: HTMLElement): void {
        const plugin = this.plugin;
        new Setting(parentEl).setName(this.t("plugin.settings.advanced.debug.name"))
            .setDesc(this.t("plugin.settings.advanced.debug.desc"))
            .addToggle((cb) =>
                cb.setValue(plugin.settings.debug)
                    .onChange((value) => {
                        plugin.settings.debug = value;
                        this.refreshSettingsGroupSummaries();
                        void this.saveImmediateSettings();
                    }));

    }

    private renderLegalSection(parentEl: HTMLElement): void {
        const releaseTag = this.plugin.manifest.version;
        const legalLinks = buildPaLegalLinks(releaseTag);
        parentEl.createEl("p", {
            text: this.t("plugin.settings.legal.desc", { version: releaseTag }),
            cls: "pa-settings-section-desc",
        });

        const locale = getPluginUiLanguage();
        const networkPrivacyUrl = locale === "zh"
            ? legalLinks.networkPrivacyZh
            : legalLinks.networkPrivacyEn;

        this.addLegalLink(
            parentEl,
            "plugin.settings.legal.source.name",
            "plugin.settings.legal.source.desc",
            legalLinks.source,
        );
        this.addLegalLink(
            parentEl,
            "plugin.settings.legal.sourceArchive.name",
            "plugin.settings.legal.sourceArchive.desc",
            legalLinks.sourceArchive,
        );
        this.addLegalLink(
            parentEl,
            "plugin.settings.legal.license.name",
            "plugin.settings.legal.license.desc",
            legalLinks.license,
        );
        this.addLegalLink(
            parentEl,
            "plugin.settings.legal.notice.name",
            "plugin.settings.legal.notice.desc",
            legalLinks.notice,
        );
        this.addLegalLink(
            parentEl,
            "plugin.settings.legal.thirdPartyNotices.name",
            "plugin.settings.legal.thirdPartyNotices.desc",
            legalLinks.thirdPartyNotices,
        );
        new Setting(parentEl)
            .setName(this.t("plugin.settings.legal.fontLicense.name"))
            .setDesc(this.t("plugin.settings.legal.fontLicense.desc"))
            .addButton((button) => {
                button
                    .setButtonText(this.t("plugin.settings.legal.fontLicense.view"))
                    .onClick(() => {
                        new BundledFontLicenseModal(
                            this.app,
                            this.t("plugin.settings.legal.fontLicense.title"),
                        ).open();
                    });
            });
        this.addLegalLink(
            parentEl,
            "plugin.settings.legal.networkPrivacy.name",
            "plugin.settings.legal.networkPrivacy.desc",
            networkPrivacyUrl,
        );
    }

    private addLegalLink(
        parentEl: HTMLElement,
        nameKey: PluginMessageKey,
        descKey: PluginMessageKey,
        url: string,
    ): void {
        new Setting(parentEl)
            .setName(this.t(nameKey))
            .setDesc(this.t(descKey))
            .addButton((button) => {
                button
                    .setButtonText(this.t("plugin.settings.legal.open"))
                    .onClick(() => {
                        window.open(url, "_blank", "noopener,noreferrer");
                    });
            });
    }

    private updateMemoryPreferenceStatus(): void {
        if (!this.memoryPreferenceStatus) return;
        const { memoryEnabled, memoryExtractionEnabled } = this.plugin.settings;
        this.memoryPreferenceStatus.textContent = !memoryEnabled
            ? memoryExtractionEnabled
                ? this.t("plugin.settings.memory.status.pausedLearning")
                : this.t("plugin.settings.memory.status.off")
            : memoryExtractionEnabled
                ? this.t("plugin.settings.memory.status.learning")
                : this.t("plugin.settings.memory.status.learningStopped");
    }

    private renderMemoryControlCenterOverview(parentEl: HTMLElement): void {
        const generation = this.memoryControlCenterGeneration;
        const section = parentEl.createDiv({ cls: "pa-memory-control-center" });
        section.createEl("p", {
            text: this.t("plugin.settings.memoryControlCenter.desc"),
            cls: "pa-settings-section-desc-md",
        });
        const liveStatus = section.createEl("p", {
            cls: ["pa-sr-only", "pa-memory-control-center__live-status"],
            attr: {
                role: "status",
                "aria-live": "polite",
                "aria-atomic": "true",
                tabindex: "-1",
            },
        });
        const body = section.createDiv({
            cls: "pa-memory-control-center__body",
            attr: { "aria-busy": "true" },
        });

        let requestSequence = 0;
        const loadSnapshot = (focusStatus = false): void => {
            const request = ++requestSequence;
            this.memoryControlCenterSnapshotReady = false;
            const recovery = this.memoryRecoveryContainer;
            if (recovery) {
                recovery.empty();
                recovery.createEl("p", { text: this.t("plugin.settings.memoryControlCenter.loading"),
                    attr: { role: "status" } });
            }
            body.empty();
            body.setAttr("aria-busy", "true");
            liveStatus.setText(this.t("plugin.settings.memoryControlCenter.loading"));
            body.createEl("p", {
                text: this.t("plugin.settings.memoryControlCenter.loading"),
                cls: "pa-memory-control-center__loading",
            });
            if (focusStatus && liveStatus.isConnected !== false) {
                liveStatus.focus({ preventScroll: true });
            }

            void this.plugin.getMemoryControlCenterSnapshot()
                .then((snapshot) => {
                    if (generation !== this.memoryControlCenterGeneration || request !== requestSequence || body.isConnected === false) return;
                    body.empty();
                    body.setAttr("aria-busy", "false");
                    this.renderMemoryControlCenterSnapshot(body, snapshot);
                    const recovery = this.memoryRecoveryContainer;
                    if (recovery?.isConnected !== false && recovery) {
                        recovery.empty();
                        this.renderMemoryControlCenterUpgrade(recovery, snapshot);
                        this.renderMemoryControlCenterFinalization(recovery, snapshot);
                        this.renderMemoryControlCenterDataRecovery(recovery, snapshot);
                        this.markFormControlSettings(recovery);
                    }
                    this.memoryControlCenterSnapshotReady = true;
                    this.focusPendingMemoryControlCenterTarget(true);
                    this.markFormControlSettings(body);
                    liveStatus.setText(this.t("plugin.settings.memoryControlCenter.loaded", {
                        count: snapshot.items.length,
                    }));
                })
                .catch((error) => {
                    if (generation !== this.memoryControlCenterGeneration || request !== requestSequence || body.isConnected === false) return;
                    this.log("Failed to render Memory control center overview", error);
                    body.empty();
                    body.setAttr("aria-busy", "false");
                    const message = this.t("plugin.settings.memoryControlCenter.loadError");
                    liveStatus.setText(message);
                    body.createEl("p", {
                        text: message,
                        cls: "pa-memory-control-center__error",
                    });
                    const actions = body.createDiv({ cls: "pa-memory-control-center__actions" });
                    const retry = actions.createEl("button", {
                        text: this.t("plugin.settings.memoryControlCenter.retry"),
                        attr: { type: "button" },
                    });
                    retry.addEventListener("click", () => loadSnapshot(true));
                    const recovery = this.memoryRecoveryContainer;
                    if (recovery) {
                        recovery.empty();
                        recovery.createEl("p", { text: message, attr: { role: "status" } });
                        recovery.createEl("button", {
                            text: this.t("plugin.settings.memoryControlCenter.retry"), attr: { type: "button" },
                        }).addEventListener("click", () => loadSnapshot(true));
                    }
                });
        };

        this.memoryControlCenterRefresh = () => loadSnapshot();
        loadSnapshot();
    }

    private renderMemoryControlCenterSnapshot(
        parentEl: HTMLElement,
        snapshot: MemoryControlCenterSnapshot,
    ): void {
        const cards = parentEl.createDiv({ cls: "pa-memory-control-center__cards" });
        this.renderMemoryControlCenterCard(
            cards,
            this.t("plugin.settings.memoryControlCenter.noteMemory.title"),
            this.formatMemoryControlCenterStatus(snapshot.noteMemory.status),
            snapshot.noteMemory.indexedDocumentCount !== undefined
                ? this.t("plugin.settings.memoryControlCenter.indexedCount", {
                    count: snapshot.noteMemory.indexedDocumentCount,
                })
                : undefined,
        );
        this.renderMemoryControlCenterCard(
            cards,
            this.t("plugin.settings.memoryControlCenter.vaultInsights.title"),
            this.formatMemoryControlCenterStatus(snapshot.vaultInsights.status),
            snapshot.vaultInsights.fileCount !== undefined
                ? this.t("plugin.settings.memoryControlCenter.count", { count: snapshot.vaultInsights.fileCount })
                : undefined,
        );
        this.renderMemoryControlCenterCard(
            cards,
            this.t("plugin.settings.memoryControlCenter.profile.title"),
            this.formatMemoryControlCenterStatus(snapshot.profile.status),
            this.t("plugin.settings.memoryControlCenter.count", { count: snapshot.profile.itemCount }),
        );
        this.renderMemoryControlCenterCard(
            cards,
            this.t("plugin.settings.memoryControlCenter.durable.title"),
            this.t("plugin.settings.memoryControlCenter.durable.activeCount", {
                count: snapshot.durable.activeCount,
            }),
            this.t("plugin.settings.memoryControlCenter.durable.detail", {
                paused: snapshot.durable.pausedCount,
                stale: snapshot.durable.staleCount,
            }),
        );

        const boundary = parentEl.createDiv({ cls: "pa-memory-control-center__boundary" });
        boundary.createEl("h3", { text: this.t("plugin.settings.memoryControlCenter.boundary.title") });
        boundary.createEl("p", {
            text: snapshot.boundary.deviceLocalProven
                ? this.t(snapshot.boundary.explanationKey as PluginMessageKey, undefined, snapshot.boundary.explanationKey)
                : this.t("plugin.settings.memoryControlCenter.boundary.compatibility"),
        });

        if (snapshot.governanceMode === "unavailable") {
            parentEl.createEl("p", {
                text: this.t("plugin.settings.memoryControlCenter.governanceUnavailable"),
                cls: "pa-memory-control-center__warning",
                attr: { role: "status" },
            });
        }

        if (snapshot.degradedSources.length > 0) {
            parentEl.createEl("p", {
                text: this.t("plugin.settings.memoryControlCenter.partialUnavailable"),
                cls: "pa-memory-control-center__warning",
                attr: { role: "status" },
            });
        }

        if (snapshot.items.length === 0) {
            parentEl.createEl("p", {
                text: this.t("plugin.settings.memoryControlCenter.empty"),
                cls: "pa-memory-control-center__empty",
            });
        } else {
            const details = parentEl.createEl("details", { cls: "pa-memory-control-center__details" });
            details.createEl("summary", {
                text: this.t("plugin.settings.memoryControlCenter.details", { count: snapshot.items.length }),
            });
            const list = details.createDiv({ cls: "pa-memory-control-center__items" });
            for (const item of snapshot.items) {
                this.renderMemoryControlCenterItem(list, item);
            }
        }
        this.renderMemoryControlCenterRecentChanges(parentEl, snapshot);
    }

    private renderMemoryControlCenterDataRecovery(
        parentEl: HTMLElement,
        snapshot: MemoryControlCenterSnapshot,
    ): void {
        const section = parentEl.createEl("details", {
            cls: ["pa-memory-control-center__item", "pa-memory-control-center__recovery"],
        });
        section.dataset.paMemoryTargetId = "memory-data-recovery";
        section.open = snapshot.compatibilityRollback?.phase === "rolling_back"
            || this.pendingMemoryControlCenterTargetId === "memory-data-recovery";
        section.createEl("summary", {
            text: this.t("plugin.settings.memoryControlCenter.dataRecovery.title"),
        });
        const content = section.createDiv({ cls: "pa-memory-control-center__recovery-body" });
        content.createEl("p", {
            text: this.t("plugin.settings.memoryControlCenter.dataRecovery.desc"),
            cls: "pa-settings-section-desc-md",
        });
        const rollback = snapshot.compatibilityRollback;
        if (rollback) {
            const rollbackDescription = rollback.eligible
                ? this.t("plugin.settings.memoryControlCenter.dataRecovery.rollback.desc", {
                    records: rollback.legacyRecordCount,
                    queue: rollback.legacyMemoryQueueCount,
                })
                : this.plugin.getMemoryRollbackStatusMessage(rollback.blockedReason);
            new Setting(content)
                .setName(this.t("plugin.settings.memoryControlCenter.dataRecovery.rollback.name"))
                .setDesc(rollbackDescription)
                .addButton((button) => button
                    .setButtonText(this.t(
                        rollback.phase === "rolling_back"
                            ? "plugin.settings.memoryControlCenter.dataRecovery.rollback.retry"
                            : "plugin.settings.memoryControlCenter.dataRecovery.rollback.action",
                    ))
                    .setDisabled(!rollback.eligible)
                    .setWarning()
                    .onClick(async () => {
                        const generation = this.memoryControlCenterGeneration;
                        const navigationLifetime = this.memoryControlCenterNavigationLifetime;
                        const confirmed = await confirmUserAction(this.app, {
                            title: this.t(
                                "plugin.settings.memoryControlCenter.dataRecovery.rollback.confirmTitle",
                            ),
                            message: this.t(
                                "plugin.settings.memoryControlCenter.dataRecovery.rollback.confirmMessage",
                            ),
                            confirmText: this.t(
                                "plugin.settings.memoryControlCenter.dataRecovery.rollback.action",
                            ),
                        });
                        if (!confirmed || generation !== this.memoryControlCenterGeneration) return;
                        try {
                            const result = await this.plugin.rollbackMemoryGovernance();
                            new Notice(result.message, result.ok ? 5000 : 7000);
                        } catch (error) {
                            this.log("Memory compatibility restore failed", error);
                            new Notice(
                                this.t(
                                    "plugin.settings.memoryControlCenter.dataRecovery.rollback.failed",
                                ),
                                7000,
                            );
                        }
                        if (generation !== this.memoryControlCenterGeneration) return;
                        this.rebuildMemorySubSettings();
                        this.refreshMemoryControlCenter();
                        if (navigationLifetime === this.memoryControlCenterNavigationLifetime) {
                            this.openGroup("memory-personalization", "memory-data-recovery");
                        }
                    }));
        }
        const markerCount = this.plugin.getMemorySuppressionMarkerCount();
        new Setting(content)
            .setName(this.t("plugin.settings.memoryControlCenter.dataRecovery.prevention.name"))
            .setDesc(this.t("plugin.settings.memoryControlCenter.dataRecovery.prevention.desc", {
                count: markerCount,
            }))
            .addButton((button) => button
                .setButtonText(this.t("plugin.settings.memoryControlCenter.dataRecovery.prevention.clear"))
                .setDisabled(markerCount === 0)
                .onClick(async () => {
                    const generation = this.memoryControlCenterGeneration;
                    const navigationLifetime = this.memoryControlCenterNavigationLifetime;
                    const confirmed = await confirmUserAction(this.app, {
                        title: this.t("plugin.settings.memoryControlCenter.dataRecovery.prevention.confirmTitle"),
                        message: this.t("plugin.settings.memoryControlCenter.dataRecovery.prevention.confirmMessage"),
                        confirmText: this.t("plugin.settings.memoryControlCenter.dataRecovery.prevention.clear"),
                    });
                    if (!confirmed || generation !== this.memoryControlCenterGeneration) return;
                    try {
                        const result = await this.plugin.clearMemorySuppressionMarkers();
                        new Notice(result.message, result.ok ? 4000 : 6000);
                    } catch (error) {
                        this.log("Memory prevention-marker cleanup failed", error);
                        new Notice(
                            this.t("plugin.settings.memoryControlCenter.dataRecovery.prevention.unavailable"),
                            6000,
                        );
                    }
                    if (generation !== this.memoryControlCenterGeneration) return;
                    this.refreshMemoryControlCenter();
                    if (navigationLifetime === this.memoryControlCenterNavigationLifetime) {
                        this.openGroup("memory-personalization", "memory-data-recovery");
                    }
                }));
    }

    private renderMemoryControlCenterCard(
        parentEl: HTMLElement,
        title: string,
        status: string,
        detail?: string,
    ): void {
        const card = parentEl.createDiv({ cls: "pa-memory-control-center__card" });
        card.createEl("h3", { text: title });
        card.createEl("p", { text: status, cls: "pa-memory-control-center__card-status" });
        if (detail) card.createEl("p", { text: detail, cls: "pa-memory-control-center__card-detail" });
    }

    private renderMemoryControlCenterUpgrade(parentEl: HTMLElement, snapshot: MemoryControlCenterSnapshot): void {
        if (snapshot.governanceMode !== "legacy_threshold") return;
        const section = parentEl.createDiv({ cls: "pa-memory-control-center__card" });
        section.createEl("h3", { text: this.t("plugin.settings.memoryControlCenter.upgrade.title") });
        section.createEl("p", { text: this.t("plugin.settings.memoryControlCenter.upgrade.desc") });
        const status = section.createEl("p", { attr: { role: "status", "aria-live": "polite" } });
        const button = section.createEl("button", { text: this.t("plugin.settings.memoryControlCenter.upgrade.action"), attr: { type: "button" } });
        button.addEventListener("click", () => {
            if (button.disabled) return;
            const generation = this.memoryControlCenterGeneration;
            const navigationLifetime = this.memoryControlCenterNavigationLifetime;
            button.disabled = true;
            status.textContent = this.t("plugin.settings.memoryControlCenter.upgrade.checking");
            void this.plugin.checkAndUpgradeMemoryGovernance().then((result) => {
                if (generation !== this.memoryControlCenterGeneration) return;
                status.textContent = result.message;
                if (result.ok) {
                    new Notice(result.message, 5000);
                    this.rebuildMemorySubSettings();
                    this.refreshMemoryControlCenter();
                    if (navigationLifetime === this.memoryControlCenterNavigationLifetime) {
                        this.openGroup("memory-personalization");
                    }
                } else button.disabled = false;
            }).catch((error) => {
                this.log("Memory compatibility upgrade unavailable", error);
                if (generation !== this.memoryControlCenterGeneration) return;
                status.textContent = this.t("plugin.settings.memoryControlCenter.upgrade.unavailable");
                button.disabled = false;
            });
        });
    }

    private renderMemoryControlCenterFinalization(
        parentEl: HTMLElement,
        snapshot: MemoryControlCenterSnapshot,
    ): void {
        const finalization = snapshot.compatibilityFinalization;
        if (!finalization) return;
        const section = parentEl.createEl("details", {
            cls: "pa-memory-control-center__finalization",
        });
        const hasLegacyData = finalization.legacyRecordCount > 0
            || finalization.legacyMemoryQueueCount > 0;
        const needsAttention = finalization.phase === "finalizing"
            || hasLegacyData
            || this.isMemoryFinalizationAttentionReason(finalization.blockedReason);
        if (needsAttention) {
            section.open = true;
        }
        section.createEl("summary", {
            text: this.t("plugin.settings.memoryControlCenter.finalization.title"),
        });
        section.createEl("p", {
            text: this.t("plugin.settings.memoryControlCenter.finalization.desc"),
            cls: "pa-settings-section-desc-md",
        });
        if (finalization.requiresFreshRestoreProof) {
            section.createEl("p", {
                text: this.t("plugin.settings.memoryControlCenter.finalization.freshProof"),
                cls: "pa-settings-section-desc-md",
            });
        }
        if (finalization.legacyRecordCount > 0 || finalization.legacyMemoryQueueCount > 0) {
            section.createEl("p", {
                text: this.t("plugin.settings.memoryControlCenter.finalization.warning", {
                    records: finalization.legacyRecordCount,
                    queue: finalization.legacyMemoryQueueCount,
                }),
                cls: "pa-memory-control-center__warning",
            });
        }
        if (!finalization.eligible || !finalization.confirmationToken) {
            if (needsAttention) {
                section.createEl("p", {
                    text: this.plugin.getMemoryFinalizationStatusMessage(finalization.blockedReason),
                    cls: "pa-memory-control-center__warning",
                    attr: { role: "status" },
                });
            }
            return;
        }
        const button = section.createEl("button", {
            text: this.t(finalization.phase === "finalizing"
                ? "plugin.settings.memoryControlCenter.finalization.retry"
                : "plugin.settings.memoryControlCenter.finalization.action"),
            attr: { type: "button" },
        });
        button.addEventListener("click", () => {
            const generation = this.memoryControlCenterGeneration;
            const navigationLifetime = this.memoryControlCenterNavigationLifetime;
            void (async () => {
                const confirmed = await confirmUserAction(this.app, {
                    title: this.t("plugin.settings.memoryControlCenter.finalization.confirmTitle"),
                    message: this.t("plugin.settings.memoryControlCenter.finalization.confirmMessage"),
                    confirmText: this.t("plugin.settings.memoryControlCenter.finalization.action"),
                });
                if (!confirmed || generation !== this.memoryControlCenterGeneration) return;
                button.disabled = true;
                const result = await this.plugin.finalizeMemoryGovernance(finalization.confirmationToken!);
                new Notice(result.message, result.ok ? 4000 : 6000);
                if (generation !== this.memoryControlCenterGeneration) return;
                this.refreshMemoryControlCenter();
                if (navigationLifetime === this.memoryControlCenterNavigationLifetime) {
                    this.openGroup("memory-personalization");
                }
            })().catch((error) => {
                this.log("Memory finalization action failed", error);
                if (generation === this.memoryControlCenterGeneration) button.disabled = false;
                new Notice(this.t("plugin.settings.memoryControlCenter.finalization.unavailable"), 5000);
            });
        });
    }

    private isMemoryFinalizationAttentionReason(reason: string | undefined): boolean {
        if (!reason) return false;
        return reason !== "finalization_not_available"
            && reason !== "governed_cutover_incomplete"
            && reason !== "finalization_confirmation_stale"
            && reason !== "finalization_state_changed";
    }

    private renderMemoryControlCenterItem(parentEl: HTMLElement, item: MemoryControlCenterItem): void {
        const article = parentEl.createEl("article", { cls: "pa-memory-control-center__item" });
        article.dataset.paMemoryTargetId = item.claimId ?? item.id;
        article.createEl("h4", {
            text: item.lifecycle === "forget_pending"
                ? this.t("plugin.settings.memoryControlCenter.pendingForget.title")
                : item.origin === "vault_insights"
                ? this.t("plugin.settings.memoryControlCenter.vaultInsights.title")
                : item.lifecycle === "forgotten_marker"
                    ? this.t("plugin.settings.memoryControlCenter.status.forgotten")
                    : item.label,
        });
        const metadata = article.createEl("dl", { cls: "pa-memory-control-center__metadata" });
        if (item.writingStyle) {
            const details = article.createEl('details');
            details.createEl('summary', { text: getPluginUiLanguage() === 'zh' ? '风格样例' : 'Style example' });
            details.createEl('textarea', { text: item.writingStyle.exactText,
                cls: 'pa-memory-control-center__style-example', attr: { rows: '6', readonly: '', 'aria-label': getPluginUiLanguage() === 'zh' ? '完整风格样例' : 'Complete style example' } });
        }
        if (item.lifecycle === "forget_pending") {
            article.createEl("p", {
                text: this.t("plugin.settings.memoryControlCenter.pendingForget.desc"),
                cls: "pa-memory-control-center__warning",
            });
            this.renderMemoryControlCenterMetadataRow(
                metadata,
                this.t("plugin.settings.memoryControlCenter.field.status"),
                this.t("plugin.settings.memoryControlCenter.status.forgetPending"),
            );
            if (item.updatedAt) {
                this.renderMemoryControlCenterMetadataRow(
                    metadata,
                    this.t("plugin.settings.memoryControlCenter.field.updated"),
                    this.formatMemoryControlCenterTimestamp(item.updatedAt),
                );
            }
            this.renderMemoryControlCenterItemActions(article, item);
            return;
        }
        if (item.lifecycle === "forgotten_marker") {
            const timestamp = item.updatedAt ?? item.observedAt;
            if (timestamp) {
                this.renderMemoryControlCenterMetadataRow(
                    metadata,
                    this.t("plugin.settings.memoryControlCenter.field.updated"),
                    this.formatMemoryControlCenterTimestamp(timestamp),
                );
            }
            return;
        }
        this.renderMemoryControlCenterMetadataRow(
            metadata,
            this.t("plugin.settings.memoryControlCenter.field.source"),
            this.formatMemoryControlCenterSource(item.origin),
        );
        this.renderMemoryControlCenterMetadataRow(
            metadata,
            this.t("plugin.settings.memoryControlCenter.field.authority"),
            this.formatMemoryControlCenterAuthority(item.authority),
        );
        this.renderMemoryControlCenterMetadataRow(
            metadata,
            this.t("plugin.settings.memoryControlCenter.field.scope"),
            item.scopeLabel,
        );
        this.renderMemoryControlCenterMetadataRow(
            metadata,
            this.t("plugin.settings.memoryControlCenter.field.effect"),
            this.formatMemoryControlCenterEffect(item.effect),
        );
        this.renderMemoryControlCenterMetadataRow(
            metadata,
            this.t("plugin.settings.memoryControlCenter.field.status"),
            this.formatMemoryControlCenterLifecycle(item.lifecycle),
        );
        const timestamp = item.updatedAt ?? item.observedAt;
        if (timestamp) {
            this.renderMemoryControlCenterMetadataRow(
                metadata,
                this.t("plugin.settings.memoryControlCenter.field.updated"),
                this.formatMemoryControlCenterTimestamp(timestamp),
            );
        }

        for (const provenance of item.provenance) {
            if (provenance.kind !== "vault_aggregate") continue;
            this.renderMemoryControlCenterMetadataRow(
                metadata,
                this.t("plugin.settings.memoryControlCenter.field.includedNotes"),
                this.t("plugin.settings.memoryControlCenter.includedCount", {
                    count: provenance.includedFileCount,
                }),
            );
            this.renderMemoryControlCenterMetadataRow(
                metadata,
                this.t("plugin.settings.memoryControlCenter.field.coverage"),
                this.formatMemoryControlCenterCoverage(provenance.coverage),
            );
        }

        const sourceLabels = this.collectMemoryControlCenterSourceLabels(item);
        if (sourceLabels.length > 0) {
            const sources = article.createEl("ul", { cls: "pa-memory-control-center__sources" });
            for (const label of sourceLabels) sources.createEl("li", { text: label });
        }
        if (item.hasInsightSources && item.claimId && item.revisionId) {
            this.renderMemoryInsightSources(article, item.claimId, item.revisionId);
        }
        this.renderMemoryControlCenterItemActions(article, item);
    }

    private renderMemoryInsightSources(article: HTMLElement, claimId: string, revisionId: string): void {
        const details = article.createEl("details");
        details.createEl("summary", { text: this.t("plugin.settings.memoryControlCenter.source.originalMessages") });
        const body = details.createDiv();
        const unavailable = this.t("plugin.settings.memoryControlCenter.source.originalUnavailable");
        details.addEventListener("toggle", () => {
            body.empty();
            if (!details.open) return;
            const result = body.createDiv();
            result.setText(this.t("plugin.settings.memoryControlCenter.status.loading"));
            void this.plugin.readMemoryInsightSources(claimId, revisionId).then(messages => {
                if (!result.isConnected) return;
                if (!messages.length) { result.setText(unavailable); return; }
                result.empty();
                for (const message of messages) {
                    const speaker = message.role === "user" ? this.t("plugin.chat.role.you")
                        : message.role === "assistant" ? this.t("plugin.chat.role.assistant") : undefined;
                    result.createEl("p", { text: [
                        message.conversationTitle, speaker, this.formatMemoryControlCenterTimestamp(message.observedAt),
                    ].filter(Boolean).join(" · ") });
                    result.createEl(message.text ? "blockquote" : "p", { text: message.text ?? unavailable });
                }
            }).catch(error => {
                this.log("Failed to read original conversation messages for a Memory insight", error);
                result.setText(unavailable);
            });
        });
    }

    private renderMemoryControlCenterItemActions(
        article: HTMLElement,
        item: MemoryControlCenterItem,
    ): void {
        if (!item.claimId || item.supportedActions.length === 0) return;
        const actions = article.createDiv({ cls: "pa-memory-control-center__actions" });
        for (const action of item.supportedActions) {
            if (action === "undo_recent_change") continue;
            const button = actions.createEl("button", {
                text: this.t(`plugin.settings.memoryControlCenter.action.${action}` as PluginMessageKey),
                attr: { type: "button" },
            });
            button.addEventListener("click", () => {
                if (action === "correct") {
                    this.renderMemoryControlCenterCorrectionEditor(article, actions, item);
                    return;
                }
                void this.runMemoryControlCenterAction(button, action, item.claimId!);
            });
        }
    }

    private renderMemoryControlCenterCorrectionEditor(
        article: HTMLElement,
        actions: HTMLElement,
        item: MemoryControlCenterItem,
    ): void {
        if (article.querySelector(".pa-memory-control-center__correction")) return;
        const editor = article.createDiv({ cls: "pa-memory-control-center__correction" });
        const input = editor.createEl("textarea", {
            text: item.writingStyle?.exactText ?? item.label,
            attr: {
                rows: "3",
                "aria-label": this.t("plugin.settings.memoryControlCenter.action.correct"),
            },
        });
        const sceneInputs = {} as Record<keyof WritingStyleScene, HTMLInputElement>;
        if (item.writingStyle) {
            const displayScene = getWritingSceneDisplayValues(item.writingStyle.scene, getPluginUiLanguage());
            const labels = getPluginUiLanguage() === 'zh'
                ? { writingTask: '写作类型', purpose: '用途', audience: '读者', domain: '主题' }
                : { writingTask: 'Writing task', purpose: 'Purpose', audience: 'Audience', domain: 'Domain' };
            for (const key of Object.keys(labels) as Array<keyof WritingStyleScene>) {
                const label = editor.createEl('label', { text: labels[key] });
                sceneInputs[key] = label.createEl('input', { attr: { type: 'text', value: displayScene[key], maxlength: '64' } });
            }
        }
        const readScene = (): WritingStyleScene | null => item.writingStyle
            ? normalizeWritingScene(Object.fromEntries(Object.entries(sceneInputs).map(([key, value]) => [key, value.value]))) : null;
        const styleFeedback = item.writingStyle ? editor.createEl('p', { attr: { role: 'status' } }) : null;
        const buttons = editor.createDiv({ cls: "pa-memory-control-center__actions" });
        const save = buttons.createEl("button", {
            text: this.t("plugin.settings.memoryControlCenter.action.saveCorrection"),
            attr: { type: "button" },
        });
        const cancel = buttons.createEl("button", {
            text: this.t("plugin.settings.memoryControlCenter.action.cancel"),
            attr: { type: "button" },
        });
        const updateSaveAvailability = (): void => {
            if (item.writingStyle) {
                const scene = readScene();
                const tooLong = new TextEncoder().encode(input.value).length > 8192;
                if (styleFeedback) styleFeedback.textContent = tooLong
                    ? getPluginUiLanguage() === 'zh' ? '风格样例过长，请缩短后保存。' : 'This style example is too long. Shorten it before saving.' : '';
                save.disabled = !input.value.trim() || tooLong || !scene
                    || (input.value === item.writingStyle.exactText && JSON.stringify(scene) === JSON.stringify(item.writingStyle.scene));
                return;
            }
            const summary = input.value.trim();
            save.disabled = !summary || summary === item.label.trim();
        };
        input.addEventListener("input", updateSaveAvailability);
        Object.values(sceneInputs).forEach((field) => field.addEventListener('input', updateSaveAvailability));
        updateSaveAvailability();
        save.addEventListener("click", () => {
            if (item.writingStyle) {
                const scene = readScene();
                if (!scene || save.disabled) return;
                void this.runMemoryControlCenterAction(save, 'correct', item.claimId!, input.value, input, scene);
                return;
            }
            const summary = input.value.trim();
            if (!summary || summary === item.label.trim()) return;
            void this.runMemoryControlCenterAction(
                save,
                "correct",
                item.claimId!,
                summary,
                input,
                undefined,
                { expectedRevisionId: item.revisionId },
            );
        });
        cancel.addEventListener("click", () => editor.remove());
        actions.querySelectorAll("button").forEach((button) => { button.disabled = true; });
        cancel.addEventListener("click", () => {
            actions.querySelectorAll("button").forEach((button) => { button.disabled = false; });
        }, { once: true });
        input.focus();
    }

    private renderMemoryControlCenterRecentChanges(
        parentEl: HTMLElement,
        snapshot: MemoryControlCenterSnapshot,
    ): void {
        const section = parentEl.createDiv({ cls: "pa-memory-control-center__recent" });
        section.createEl("h3", { text: this.t("plugin.settings.memoryControlCenter.recent.title") });
        section.createEl("p", {
            text: this.t("plugin.settings.memoryControlCenter.recent.desc"),
            cls: "pa-settings-section-desc-md",
        });
        const changes = snapshot.recentChanges ?? [];
        if (changes.length === 0) {
            section.createEl("p", {
                text: this.t("plugin.settings.memoryControlCenter.recent.empty"),
                cls: "pa-memory-control-center__empty",
            });
            return;
        }
        const list = section.createDiv({ cls: "pa-memory-control-center__items" });
        for (const change of changes) {
            const article = list.createEl("article", { cls: "pa-memory-control-center__item" });
            article.dataset.paMemoryTargetId = change.id;
            article.createEl("h4", {
                text: this.t(
                    `plugin.settings.memoryControlCenter.recent.kind.${change.kind}` as PluginMessageKey,
                ),
            });
            if (!change.redacted && change.label) {
                article.createEl("p", {
                    text: change.label,
                    cls: "pa-memory-control-center__change-label",
                });
            }
            const metadata = article.createEl("dl", { cls: "pa-memory-control-center__metadata" });
            this.renderMemoryControlCenterMetadataRow(
                metadata,
                this.t("plugin.settings.memoryControlCenter.field.updated"),
                this.formatMemoryControlCenterTimestamp(change.occurredAt),
            );
            if (!change.redacted && change.scopeLabel) {
                this.renderMemoryControlCenterMetadataRow(
                    metadata,
                    this.t("plugin.settings.memoryControlCenter.field.scope"),
                    change.scopeLabel,
                );
            }
            if (!change.redacted && change.sourcePath) {
                this.renderMemoryControlCenterMetadataRow(
                    metadata,
                    this.t("plugin.settings.memoryControlCenter.field.source"),
                    this.t("plugin.settings.memoryControlCenter.source.note", { path: change.sourcePath }),
                );
            }
            if (!change.redacted && change.effect) {
                this.renderMemoryControlCenterMetadataRow(
                    metadata,
                    this.t("plugin.settings.memoryControlCenter.field.effect"),
                    this.formatMemoryControlCenterEffect(change.effect),
                );
            }
            if (!change.redacted && change.status) {
                this.renderMemoryControlCenterMetadataRow(
                    metadata,
                    this.t("plugin.settings.memoryControlCenter.field.status"),
                    change.status === "restored"
                        ? this.t("plugin.settings.memoryControlCenter.status.restored")
                        : this.formatMemoryControlCenterLifecycle(
                            change.status === "forgotten" ? "forgotten_marker" : change.status,
                        ),
                );
            }
            if (change.supportedActions.includes("undo_recent_change")) {
                const actions = article.createDiv({ cls: "pa-memory-control-center__actions" });
                const undo = actions.createEl("button", {
                    text: this.t("plugin.settings.memoryControlCenter.action.undo_recent_change"),
                    attr: { type: "button" },
                });
                undo.addEventListener("click", () => {
                    void this.runMemoryControlCenterAction(undo, "undo_recent_change", change.id);
                });
            }
        }
    }

    private async runMemoryControlCenterAction(
        button: HTMLButtonElement,
        action: "correct" | "pause_use" | "resume_use" | "apply_device_wide"
            | "limit_to_current_vault" | "forget" | "retry_forget" | "undo_recent_change",
        targetId: string,
        summary?: string,
        failureFocusEl?: HTMLElement,
        writingStyleScene?: WritingStyleScene,
        options?: { expectedRevisionId?: string },
    ): Promise<void> {
        const generation = this.memoryControlCenterGeneration;
        const navigationLifetime = this.memoryControlCenterNavigationLifetime;
        button.disabled = true;
        try {
            const runAction = async () => {
                if (writingStyleScene && action === 'correct') {
                    return this.plugin.correctWritingStyleMemory(
                        targetId,
                        summary ?? '',
                        writingStyleScene,
                    );
                }
                if (action === "correct") {
                    return this.plugin.runMemoryControlCenterAction(
                        action,
                        targetId,
                        summary,
                        options,
                    );
                }
                return this.plugin.runMemoryControlCenterAction(action, targetId, summary);
            };
            const result = await runAction();
            new Notice(result.message, result.ok ? 3000 : 5000);
            if (!result.ok) {
                if (generation === this.memoryControlCenterGeneration) {
                    button.disabled = false;
                    if (navigationLifetime === this.memoryControlCenterNavigationLifetime) {
                        (failureFocusEl ?? button).focus?.({ preventScroll: true });
                    }
                }
                return;
            }
            if (generation !== this.memoryControlCenterGeneration) return;
            this.refreshMemoryControlCenter();
            if (navigationLifetime === this.memoryControlCenterNavigationLifetime) {
                this.openGroup("memory-personalization", targetId);
            }
        } catch (error) {
            this.log("Memory control-center action failed", error);
            new Notice(this.t("plugin.settings.memoryControlCenter.action.failed"), 5000);
            if (generation === this.memoryControlCenterGeneration) {
                button.disabled = false;
                if (navigationLifetime === this.memoryControlCenterNavigationLifetime) {
                    (failureFocusEl ?? button).focus?.({ preventScroll: true });
                }
            }
        }
    }

    private renderMemoryControlCenterMetadataRow(parentEl: HTMLElement, label: string, value: string): void {
        const row = parentEl.createDiv({ cls: "pa-memory-control-center__metadata-row" });
        row.createEl("dt", { text: label });
        row.createEl("dd", { text: value });
    }

    private focusPendingMemoryControlCenterTarget(consumeIfMissing: boolean): void {
        const targetId = this.pendingMemoryControlCenterTargetId;
        if (!targetId) return;
        if (this.pendingMemoryControlCenterNavigationLifetime
            !== this.memoryControlCenterNavigationLifetime) {
            this.pendingMemoryControlCenterTargetId = null;
            return;
        }
        const target = Array.from(this.containerEl.querySelectorAll<HTMLElement>(".pa-memory-control-center__item"))
            .find((element) => element.dataset.paMemoryTargetId === targetId);
        if (!target) {
            if (consumeIfMissing) {
                this.pendingMemoryControlCenterTargetId = null;
                if (this.activeDetailId !== "memory-management") this.openSettingsDetail("memory-management");
                this.focusSettingsTarget(this.detailHeading);
            }
            return;
        }
        this.expandSettingsTarget(target);
        target.setAttr("tabindex", "-1");
        (target as HTMLElement & { addClass?: (cls: string) => void })
            .addClass?.("pa-memory-control-center__item--targeted");
        target.classList?.add?.("pa-memory-control-center__item--targeted");
        target.scrollIntoView?.({ behavior: this.settingsScrollBehavior(), block: "center" });
        target.focus?.({ preventScroll: true });
        this.pendingMemoryControlCenterTargetId = null;
    }

    private collectMemoryControlCenterSourceLabels(item: MemoryControlCenterItem): string[] {
        const labels: string[] = [];
        let hasConversationEvidence = false;
        for (const provenance of item.provenance) {
            if (provenance.kind === "note") {
                labels.push(this.t("plugin.settings.memoryControlCenter.source.note", {
                    path: provenance.sourceRef.path,
                }));
            } else if (provenance.kind === "conversation") {
                hasConversationEvidence = true;
            } else if (provenance.kind === "vault_aggregate") {
                for (const sourceRef of provenance.representativeSourceRefs.slice(0, 3)) {
                    labels.push(this.t("plugin.settings.memoryControlCenter.source.representativeNote", {
                        path: sourceRef.path,
                    }));
                }
            }
        }
        if (hasConversationEvidence && !item.hasInsightSources) {
            labels.push(this.t("plugin.settings.memoryControlCenter.source.conversation"));
        }
        return [...new Set(labels)];
    }

    private formatMemoryControlCenterSource(origin: MemoryControlCenterOrigin): string {
        switch (origin) {
            case "vault_insights":
            case "note_memory":
                return this.t("plugin.settings.memoryControlCenter.source.vaultInsights");
            case "user_profile":
            case "collaboration_preference":
            case "recent_context":
                return this.t("plugin.settings.memoryControlCenter.source.userProfile");
            case "confirmed_memory":
                return this.t("plugin.settings.memoryControlCenter.source.confirmedMemory");
        }
    }

    private formatMemoryControlCenterEffect(effect: MemoryControlCenterEffect): string {
        switch (effect) {
            case "none":
                return this.t("plugin.settings.memoryControlCenter.effect.none");
            case "stored_not_in_use":
                return this.t("plugin.settings.memoryControlCenter.effect.storedNotInUse");
            case "retrieval_only":
                return this.t("plugin.settings.memoryControlCenter.effect.retrievalOnly");
            case "future_answers":
                return this.t("plugin.settings.memoryControlCenter.effect.futureAnswers");
            case "collaboration_default":
                return this.t("plugin.settings.memoryControlCenter.effect.collaborationDefault");
        }
    }

    private formatMemoryControlCenterAuthority(
        authority: MemoryControlCenterItem["authority"],
    ): string {
        switch (authority) {
            case "source_observation":
                return this.t("plugin.settings.memoryControlCenter.authority.sourceObservation");
            case "pa_inference":
                return this.t("plugin.settings.memoryControlCenter.authority.paInference");
            case "explicit_user":
                return this.t("plugin.settings.memoryControlCenter.authority.explicitUser");
            case "user_correction":
                return this.t("plugin.settings.memoryControlCenter.authority.userCorrection");
        }
    }

    private formatMemoryControlCenterCoverage(
        coverage: "exact" | "representative" | "aggregate_only",
    ): string {
        switch (coverage) {
            case "exact":
                return this.t("plugin.settings.memoryControlCenter.coverage.exact");
            case "representative":
                return this.t("plugin.settings.memoryControlCenter.coverage.representative");
            case "aggregate_only":
                return this.t("plugin.settings.memoryControlCenter.coverage.aggregateOnly");
        }
    }

    private formatMemoryControlCenterLifecycle(lifecycle: MemoryControlCenterLifecycle): string {
        switch (lifecycle) {
            case "derived": return this.t("plugin.settings.memoryControlCenter.status.derived");
            case "active": return this.t("plugin.settings.memoryControlCenter.status.active");
            case "archived": return this.t("plugin.settings.memoryControlCenter.status.archived");
            case "paused": return this.t("plugin.settings.memoryControlCenter.status.paused");
            case "forget_pending": return this.t("plugin.settings.memoryControlCenter.status.forgetPending");
            case "stale": return this.t("plugin.settings.memoryControlCenter.status.stale");
            case "exported": return this.t("plugin.settings.memoryControlCenter.status.exported");
            case "forgotten_marker": return this.t("plugin.settings.memoryControlCenter.status.forgotten");
        }
    }

    private formatMemoryControlCenterStatus(status: string): string {
        switch (status) {
            case "disabled": return this.t("plugin.settings.memoryControlCenter.status.disabled");
            case "unknown": return this.t("plugin.settings.memoryControlCenter.status.unknown");
            case "unprepared": return this.t("plugin.settings.memoryControlCenter.status.unprepared");
            case "preparing": return this.t("plugin.settings.memoryControlCenter.status.preparing");
            case "ready": return this.t("plugin.settings.memoryControlCenter.status.ready");
            case "stale": return this.t("plugin.settings.memoryControlCenter.status.stale");
            case "error": return this.t("plugin.settings.memoryControlCenter.status.error");
            case "not_loaded": return this.t("plugin.settings.memoryControlCenter.status.notLoaded");
            case "stale_boundary": return this.t("plugin.settings.memoryControlCenter.status.staleBoundary");
            case "loading": return this.t("plugin.settings.memoryControlCenter.status.loading");
            case "blocked": return this.t("plugin.settings.memoryControlCenter.status.blocked");
            case "unavailable": return this.t("plugin.settings.memoryControlCenter.status.unavailable");
            case "empty": return this.t("plugin.settings.memoryControlCenter.status.empty");
            default: return this.t("plugin.settings.memoryControlCenter.status.error");
        }
    }

    private formatMemoryControlCenterTimestamp(value: string): string {
        const date = new Date(value);
        if (!Number.isFinite(date.getTime())) return value;
        return new Intl.DateTimeFormat(getPluginUiLanguage() === "zh" ? "zh-CN" : "en", {
            dateStyle: "medium",
            timeStyle: "short",
        }).format(date);
    }

    private rebuildMemorySubSettings(): void {
        if (!this.memorySubContainer) return;
        this.updateMemoryPreferenceStatus();
        this.refreshSettingsGroupSummaries();
        this.memorySubContainer.empty();
        const plugin = this.plugin;

        const container = this.memorySubContainer;


        if (plugin.settings.memoryEnabled
            && (plugin.getMemoryGovernanceUiMode?.() ?? "legacy_threshold") === "legacy_threshold"
            && getMemoryTrustLevel(normalizeConfirmedMemoryCount(plugin.settings.confirmedMemoryCount)) >= 2) {
            new Setting(container)
                .setName(this.t("plugin.settings.memory.autoAccept.name"))
                .setDesc(this.t("plugin.settings.memory.autoAccept.desc"))
                .addToggle((toggle) => this.configurePermissionToggle("memoryAutoAcceptPaused", toggle,
                    () => !plugin.settings.memoryAutoAcceptPaused,
                    (value) => plugin.setMemoryAutoAcceptPaused(!value)));
        }

        new Setting(container)
            .setName(this.t("plugin.memoryExtraction.settings.enabled.name"))
            .setDesc(this.t("plugin.memoryExtraction.settings.enabled.desc")
                + (plugin.settings.memoryEnabled ? "" : ` ${this.t("plugin.settings.simple.learningPaused")}`))
            .addToggle((toggle) => this.configurePermissionToggle("memoryExtractionEnabled", toggle,
                () => plugin.settings.memoryExtractionEnabled,
                (value) => plugin.saveSettingsPermissions({
                    memoryExtractionEnabled: value,
                    memoryExtractionConsent: {
                        state: value ? "confirmed" : "paused",
                        version: MEMORY_EXTRACTION_CONSENT_VERSION,
                        confirmedAt: value ? new Date().toISOString() : plugin.settings.memoryExtractionConsent.confirmedAt,
                    },
                    ...(!value ? { memoryExtractionIncludeVaultInsights: false } : {}),
                }),
                async (value) => !value || confirmUserAction(this.app, {
                                title: this.t("plugin.memoryExtraction.settings.enableConfirm.title"),
                                message: this.t("plugin.memoryExtraction.settings.enableConfirm.message"),
                                confirmText: this.t("plugin.memoryExtraction.settings.enableConfirm.confirm"),
                }), () => this.rebuildMemorySubSettings()));

        if (plugin.settings.memoryExtractionEnabled) {
            new Setting(container)
                .setName(this.t("plugin.memoryExtraction.settings.viewInsights.name"))
                .setDesc(this.t("plugin.memoryExtraction.settings.viewInsights.desc"))
                .addButton((button) => {
                    button
                        .setButtonText(this.t("plugin.memoryExtraction.settings.viewInsights.button"))
                        .setCta()
                        .setDisabled(!plugin.canShowAiInsights())
                        .onClick(() => {
                            if (!plugin.canShowAiInsights()) return;
                            plugin.showAiInsights();
                        });
                });

            new Setting(container)
                .setName(this.t("plugin.memoryExtraction.settings.includeVaultInsights.name"))
                .setDesc(this.t("plugin.memoryExtraction.settings.includeVaultInsights.desc"))
                .addToggle((toggle) => this.configurePermissionToggle("memoryExtractionIncludeVaultInsights", toggle,
                    () => plugin.settings.memoryExtractionIncludeVaultInsights,
                    (value) => plugin.saveSettingsPermissions({ memoryExtractionIncludeVaultInsights: value,
                        ...(value ? { memoryExtractionConsent: { state: "confirmed" as const,
                            version: MEMORY_EXTRACTION_CONSENT_VERSION,
                            confirmedAt: plugin.settings.memoryExtractionConsent.confirmedAt ?? new Date().toISOString() } } : {}),
                    }),
                    async (value) => !value || plugin.settings.memoryExtractionConsent.state === "confirmed"
                        || confirmUserAction(this.app, {
                            title: this.t("plugin.memoryExtraction.settings.includeVaultInsights.name"),
                            message: this.t("plugin.memoryExtraction.settings.includeVaultInsights.confirmMessage"),
                            confirmText: this.t("plugin.memoryExtraction.settings.includeVaultInsights.confirm"),
                        }), undefined, () => !plugin.settings.memoryExtractionEnabled
                            || Boolean(this.permissionControls.get("memoryExtractionEnabled")?.saving)));
        }

        this.renderRetrievalHabitSection(container);

        this.markFormControlSettings(container);
    }

    private rebuildMemoryAdvanced(): void {
        if (!this.memoryAdvancedContainer) return;
        this.memoryAdvancedContainer.empty();
        const plugin = this.plugin;

        const container = this.memoryAdvancedContainer;
        const showMemoryNotReadyNotice = () => {
            new Notice(this.t("plugin.memory.diagnostics.notInitializedSummary"), 5000);
        };
        const getMemoryManager = () => {
            if (plugin.memoryManager) return plugin.memoryManager;
            showMemoryNotReadyNotice();
            return null;
        };
        const getVss = () => {
            if (plugin.vss) return plugin.vss;
            showMemoryNotReadyNotice();
            return null;
        };

        this.renderMemoryMaintenanceActions(container, getMemoryManager, getVss);
        this.markFormControlSettings(container);
    }

    private renderMemoryUpdatePreference(container: HTMLElement): void {
        const plugin = this.plugin;
        new Setting(container)
            .setName(this.t("plugin.settings.memory.background.name"))
            .setDesc(this.t("plugin.settings.memory.background.desc"))
            .addToggle((toggle) => this.configurePermissionToggle("memoryApprovalPolicy", toggle,
                () => plugin.settings.memoryApprovalPolicy === "auto-refresh-after-prepare",
                async (value) => {
                    await plugin.saveSettingsPermissions({ memoryApprovalPolicy: value ? "auto-refresh-after-prepare" : "always" });
                    if (value) {
                        plugin.memoryManager?.scheduleReconcile("settings");
                        plugin.memoryManager?.scheduleAutoFlush("settings");
                    }
                },
                async (value) => !value || confirmUserAction(this.app, {
                                title: this.t("plugin.settings.memory.background.title"),
                                message: this.t("plugin.settings.memory.background.message"),
                                confirmText: this.t("plugin.settings.memory.background.confirm"),
                })));
    }

    private renderMemoryModelField(container: HTMLElement): void {
        const plugin = this.plugin;
        if (plugin.settings.aiConnections !== undefined) return;
        const providerConfiguration = this.getEffectiveAIProviderConfiguration();
        new Setting(container)
            .setName(this.t("plugin.settings.memory.model.name"))
            .setDesc(this.t("plugin.settings.memory.model.desc"))
            .addText((text) => {
                this.memoryModelTextControl = text;
                text.setPlaceholder("model name");
                text.setValue(providerConfiguration.embeddingModelName);
                text.onChange((value: string) => {
                    const current = this.getEffectiveAIProviderConfiguration();
                    const currentModel = current.embeddingModelName;
                    const currentPreset = current.aiProviderPreset;
                    if (value === currentModel && currentPreset === "custom") return;
                    if (value !== currentModel) {
                        plugin.cancelActiveMemoryPreparation();
                    }
                    this.queueAIProviderConfigurationPatch({
                        embeddingModelName: value,
                        aiProviderPreset: "custom",
                    });
                });
            });
    }

    private renderMemoryMaintenanceActions(
        container: HTMLElement,
        getMemoryManager: () => MemoryManager | null,
        getVss: () => VSS | null,
    ): void {
        const plugin = this.plugin;
        new Setting(container)
            .setName(this.t("plugin.settings.memory.update.name"))
            .setDesc(this.t("plugin.settings.memory.update.desc"))
            .addButton((button) => {
                button.setButtonText(this.t("plugin.settings.memory.update.button")).onClick(async () => {
                    await plugin.runManualMemoryAction(async () => {
                        const memoryManager = getMemoryManager();
                        if (!memoryManager) return;
                        await memoryManager.updateFromCommand();
                        await plugin.updateMemoryStatusBar();
                    });
                });
            });

        new Setting(container)
            .setName(this.t("plugin.settings.memory.rebuild.name"))
            .setDesc(this.t("plugin.settings.memory.rebuild.desc"))
            .addButton((button) => {
                button.setButtonText(this.t("plugin.settings.memory.rebuild.button")).onClick(async () => {
                    await plugin.runManualMemoryAction(async () => {
                        const memoryManager = getMemoryManager();
                        if (!memoryManager) return;
                        await memoryManager.prepareFromCommand();
                    });
                });
            });

        new Setting(container)
            .setName(this.t("plugin.settings.memory.reset.name"))
            .setDesc(this.t("plugin.settings.memory.reset.desc"))
            .addButton((button) => {
                button.setButtonText(this.t("plugin.settings.memory.reset.button")).onClick(async () => {
                    await plugin.runManualMemoryAction(async () => {
                        const confirmed = await confirmUserAction(this.app, {
                            title: this.t("plugin.memory.confirm.reset.title"),
                            message: this.t("plugin.memory.confirm.reset.message"),
                            confirmText: this.t("plugin.memory.confirm.reset.confirm"),
                        });
                        if (!confirmed) return;
                        const vss = getVss();
                        if (!vss) return;
                        await vss.resetLocalIndex();
                        await plugin.updateMemoryStatusBar();
                    });
                });
            });

        new Setting(container)
            .setName(this.t("plugin.settings.memory.deleteCache.name"))
            .setDesc(this.t("plugin.settings.memory.deleteCache.desc"))
            .addButton((button) => {
                button.setButtonText(this.t("plugin.settings.memory.deleteCache.button")).onClick(async () => {
                    await plugin.runManualMemoryAction(async () => {
                        const vss = getVss();
                        if (!vss) return;
                        await vss.cleanLegacyJsonCache();
                        await plugin.updateMemoryStatusBar();
                    });
                });
            });

        new Setting(container)
            .setName(this.t("plugin.settings.memory.technicalStatus.name"))
            .setDesc(this.t("plugin.settings.memory.technicalStatus.desc"))
            .addButton((button) => {
                button.setButtonText(this.t("plugin.settings.memory.technicalStatus.button")).onClick(async () => {
                    await plugin.showTechnicalMemoryStatus();
                });
            });

    }

    private renderMemoryExclusions(container: HTMLElement): void {
        const plugin = this.plugin;
        this.renderSourceExclusion(container, new Setting(container)
            .setName(this.t("plugin.settings.memory.excludePath.name"))
            .setDesc(this.t("plugin.settings.memory.excludePath.desc")),
        this.sourceScopeStates.memory, "tmp/,notes/templates",
        () => plugin.settings.vssCacheExcludePath,
        (next) => plugin.saveSettingsPermissions({ vssCacheExcludePath: next }));
        this.markFormControlSettings(container);
    }

    private renderGeneratedNotePolicy(parentEl: HTMLElement): void {
        const plugin = this.plugin;
        const state = this.sourceScopeStates.generatedNotePolicy;
        const read = () => plugin.settings.dataBoundary.generatedNotePolicy;
        if (state.draft === undefined || (!state.dirty && !state.pending && !state.failed)) {
            state.draft = read();
        }
        const generation = this.memoryControlCenterGeneration;
        const isCurrent = () => this.settingsVisible && generation === this.memoryControlCenterGeneration;
        const setting = new Setting(parentEl)
            .setName(this.t("plugin.settings.dataBoundary.generatedNotes.name"))
            .setDesc(this.t("plugin.settings.dataBoundary.generatedNotes.desc"));
        const actions = parentEl.createDiv({ cls: "pa-settings-source-scope-actions" });
        const button = actions.createEl("button", {
            text: this.t("plugin.settings.sourceScope.save"),
            attr: { type: "button" },
        });
        const status = actions.createSpan({ attr: { role: "status", "aria-live": "polite" } });
        let control: {
            setValue(value: string): unknown;
            setDisabled(disabled: boolean): unknown;
            onChange(callback: (value: string) => void): unknown;
        } | null = null;
        let updating = false;
        const refresh = () => {
            if (!isCurrent()) return;
            updating = true;
            try {
                control?.setValue(state.draft ?? read());
                control?.setDisabled(state.pending);
                button.disabled = state.pending || !state.dirty;
                button.textContent = state.pending
                    ? this.t("plugin.settings.sourceScope.saving")
                    : state.failed
                        ? this.t("plugin.settings.sourceScope.retry")
                        : this.t("plugin.settings.sourceScope.save");
                status.textContent = state.failed
                    ? this.t("plugin.settings.sourceScope.failed")
                    : state.pending
                        ? this.t("plugin.settings.sourceScope.saving")
                        : "";
            } finally {
                updating = false;
            }
        };
        state.refresh = refresh;
        setting.addDropdown(dropdown => {
            control = dropdown;
            dropdown.addOption("exclude-generated", this.t("plugin.settings.dataBoundary.generatedNotes.exclude"))
                .addOption("include-generated", this.t("plugin.settings.dataBoundary.generatedNotes.include"))
                .setValue(state.draft ?? read())
                .onChange(value => {
                    if (updating || !isCurrent() || state.pending) return;
                    const next = normalizeDataBoundaryGeneratedNotePolicy(value);
                    state.draft = next;
                    state.editRevision += 1;
                    state.dirty = next !== read();
                    state.failed = false;
                    refresh();
                });
        });
        const save = async () => {
            if (!isCurrent() || state.pending || !state.dirty) return;
            const revision = state.editRevision;
            const requested = normalizeDataBoundaryGeneratedNotePolicy(state.draft ?? read());
            state.pending = true;
            state.failed = false;
            refresh();
            try {
                if (read() === "include-generated" && requested === "exclude-generated") {
                    plugin.cancelActiveMemoryPreparation();
                }
                await plugin.saveSettingsPermissions({ dataBoundary: { generatedNotePolicy: requested } });
                if (revision === state.editRevision) state.draft = read();
            } catch (error) {
                state.failed = true;
                this.log("Failed to save generated-note policy", error);
            } finally {
                state.pending = false;
                state.dirty = normalizeDataBoundaryGeneratedNotePolicy(state.draft ?? read()) !== read();
                state.refresh?.();
            }
        };
        button.addEventListener("click", () => { void save(); });
        refresh();
    }

    private renderSourceExclusion(
        parent: HTMLElement,
        setting: Setting,
        state: ReturnType<typeof createSourceScopeSettingState>,
        placeholder: string,
        read: () => string[],
        save: (next: string[]) => Promise<void>,
        parse = (value: string) => normalizeTrimmedStringArray(value.split(","), []),
        cancelMemoryPreparation = true,
    ): void {
        const generation = this.memoryControlCenterGeneration;
        renderSourceScopeSetting(parent, setting, {
            state, read, parse, placeholder,
            save: async (next) => {
                if (cancelMemoryPreparation && addsExclusions(read(), next)) this.plugin.cancelActiveMemoryPreparation();
                await save(next);
            },
            copy: {
                save: this.t("plugin.settings.sourceScope.save"),
                saving: this.t("plugin.settings.sourceScope.saving"),
                failed: this.t("plugin.settings.sourceScope.failed"),
                retry: this.t("plugin.settings.sourceScope.retry"),
            },
            isCurrent: () => this.settingsVisible && generation === this.memoryControlCenterGeneration,
            log: (error) => this.log("Failed to save source scope", error),
        });
    }

    private renderSaveSuggestionPreference(parentEl: HTMLElement): void {
        const plugin = this.plugin;
        new Setting(parentEl)
            .setName(this.t("plugin.settings.operationsAgent.proactiveSave.name"))
            .setDesc(this.t("plugin.settings.operationsAgent.proactiveSave.desc"))
            .addToggle((toggle) => {
                toggle
                    .setValue(plugin.settings.operationsProactiveSaveSuggestionsEnabled)
                    .onChange((value) => {
                        plugin.settings.operationsProactiveSaveSuggestionsEnabled = value;
                        this.debouncedSave();
                    });
            });
    }

    private renderFeaturedImageSection(parentEl: HTMLElement): void {
        this.featuredImageContainer = parentEl.createDiv();
        this.rebuildFeaturedImage();
    }

    private rebuildFeaturedImage(baseURL = this.getEffectiveAIProviderConfiguration().baseURL): void {
        const container = this.featuredImageContainer;
        if (!container) return;
        container.empty();
        const plugin = this.plugin;
        if (plugin.settings.aiConnections !== undefined) return;
        new Setting(container)
            .setName(this.t('plugin.settings.imageGeneration.connection.name'))
            .setDesc(this.t('plugin.settings.imageGeneration.connection.desc'))
            .addDropdown((dropdown) => dropdown
                .addOption('inherit-chat', this.t('plugin.settings.imageGeneration.connection.inherit'))
                .addOption('dedicated-wan', this.t('plugin.settings.imageGeneration.connection.dedicated'))
                .setValue(plugin.settings.imageGenerationConnectionMode)
                .onChange(async (value) => {
                    try {
                        await plugin.saveImageGenerationConnectionSettings({
                            imageGenerationConnectionMode: value as 'inherit-chat' | 'dedicated-wan',
                        });
                    } catch {
                        new Notice(this.t('plugin.settings.imageGeneration.connection.saveFailed'), 5000);
                    }
                    this.rebuildFeaturedImage();
                }));
        if (plugin.settings.imageGenerationConnectionMode === 'dedicated-wan') {
            let pendingBaseURL = plugin.settings.imageGenerationBaseURL;
            new Setting(container)
                .setName(this.t('plugin.settings.imageGeneration.baseUrl.name'))
                .setDesc(this.t('plugin.settings.imageGeneration.baseUrl.desc'))
                .addText((input) => input
                    .setValue(pendingBaseURL)
                    .onChange((value) => { pendingBaseURL = value; }))
                .addButton((button) => button
                    .setButtonText(this.t('plugin.settings.imageGeneration.baseUrl.save'))
                    .onClick(async () => {
                        try {
                            await plugin.saveImageGenerationConnectionSettings({ imageGenerationBaseURL: pendingBaseURL });
                            this.rebuildFeaturedImage();
                        } catch {
                            new Notice(this.t('plugin.settings.imageGeneration.connection.saveFailed'), 5000);
                        }
                    }));
            new Setting(container)
                .setName(this.t('plugin.settings.imageGeneration.token.name'))
                .setDesc(this.t('plugin.settings.imageGeneration.token.desc'))
                .addButton((button) => button
                    .setButtonText(this.t('plugin.settings.legal.open'))
                    .onClick(() => this.openApiTokenSecretEditor('image')));
        }
        const imageConnectionAvailable = plugin.settings.imageGenerationConnectionMode === 'dedicated-wan'
            ? plugin.getImageGenerationConnection() !== null
            : this.getEffectiveAIProviderConfiguration().aiProvider === 'qwen'
                && Boolean(getDashScopeImageGenerationEndpoint(baseURL));
        if (!imageConnectionAvailable) {
            container.createEl('p', { text: this.t('plugin.settings.imageGeneration.connection.unavailable') });
            this.markFormControlSettings(container);
            return;
        }
        this.markFormControlSettings(container);
    }

}
