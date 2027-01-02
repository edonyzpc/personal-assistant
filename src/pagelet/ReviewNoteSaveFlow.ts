/* Copyright 2023 edonyzpc */

/**
 * ReviewNoteSaveFlow -- owns the "save findings as review note" lifecycle.
 *
 * Extracted from {@link PageletOrchestrator} so note-persistence logic
 * does not pollute the main coordination layer.
 */

import { Notice } from "obsidian";
import type { App } from "obsidian";

import { getPageletUiLanguage, pageletT } from "../locales/pagelet";

import type { PageletAgentDeliveryCandidate } from "./agent/delivery-adapter";
import type { PageletFinding, PageletLayoutType } from "./tab/detail-types";
import type { PageletHost } from "./PageletHost";
import {
    assembleReviewNote,
    sanitizeSourceBaseName,
    serializeFrontmatter,
    buildReviewMetadata,
    formatPageletDate,
    formatPageletIsoTimestamp,
} from "./pa-review-file-io";
import { PAGELET_SCHEMA_VERSION, type PageletReviewResult } from "./pa-review-schemas";

// ---------------------------------------------------------------------------
// Host interface
// ---------------------------------------------------------------------------

/**
 * Narrow callback surface for the save flow.
 * The orchestrator (or any future caller) implements this.
 */
export interface ReviewNoteSaveHost extends Pick<PageletHost, "writeReviewNote"> {
    readonly app: App;

    readonly settings: {
        pagelet: {
            reviewsFolder: string;
        };
    };

    log(message: string, ...args: unknown[]): void;
}

// ---------------------------------------------------------------------------
// Callbacks the save flow fires back at the orchestrator
// ---------------------------------------------------------------------------

/** Subset of PetEvent that the save flow uses. */
type SaveFlowPetEvent = "analysis-start" | "analysis-done";

export interface ReviewNoteSaveCallbacks {
    /** Transition the Pet state machine (e.g. "analysis-start"). */
    petTransition(event: SaveFlowPetEvent): void;
    /** Flash an error indicator on the Pet. */
    petFlashError(): void;
}

// ---------------------------------------------------------------------------
// Flow
// ---------------------------------------------------------------------------

export class ReviewNoteSaveFlow {
    private activeSave?: { candidate?: PageletAgentDeliveryCandidate; controller: AbortController };

    constructor(
        private readonly host: ReviewNoteSaveHost,
        private readonly callbacks: ReviewNoteSaveCallbacks,
    ) {}

    // ======================================================================
    // Public accessors
    // ======================================================================

    get isSaveInProgress(): boolean {
        return Boolean(this.activeSave);
    }

    cancelReadingSave(touches?: (candidate: PageletAgentDeliveryCandidate) => boolean): void {
        const save = this.activeSave;
        if (save?.candidate && (!touches || touches(save.candidate))) save.controller.abort();
    }

    // ======================================================================
    // Main save entry point
    // ======================================================================

    async saveFindingsAsReviewNote(
        findings: PageletFinding[],
        currentDetailLayout: PageletLayoutType | null,
        reading?: {
            candidate: PageletAgentDeliveryCandidate;
            validate: (signal: AbortSignal) => Promise<boolean>;
        },
    ): Promise<void> {
        if (this.activeSave) {
            new Notice(this.t("pagelet.detail.status.saving"), 3000);
            return;
        }

        // Build the layout-specific review note from current findings.
        if (findings.length === 0) {
            new Notice(this.t("pagelet.notice.noFindingsToSave"), 3000);
            return;
        }

        const controller = new AbortController();
        this.activeSave = { candidate: reading?.candidate, controller };
        this.callbacks.petTransition("analysis-start");

        try {
            const s = this.host.settings.pagelet;
            const now = new Date();
            const layout = currentDetailLayout ?? "review";
            const sourcePath = findings.find(finding => finding.sourceFile)?.sourceFile
                ?? this.host.app.workspace.getActiveFile?.()?.path ?? "pagelet";
            const name = sanitizeSourceBaseName(sourcePath);
            const date = formatPageletDate(now);
            const fileName = layout === "discover" ? `pagelet-discovery-${name}-${date}.md`
                : layout === "current" ? `pagelet-analysis-${name}-${date}.md`
                    : `pagelet-review-${date}.md`;
            const sources = reading
                ? [...new Set(reading.candidate.sourceRefs.map(ref => ref.path))].map(path => `[[${path}]]`)
                : findings.filter(f => f.sourceFile).map(f => `[[${f.sourceTitle || f.sourceFile}]]`);
            const markdown = reading
                ? this.buildReadingMarkdown(sourcePath, reading.candidate.body, sources, now)
                : this.buildCanonicalReviewMarkdown(sourcePath, this.buildReviewResultFromFindings(findings), now);

            // Write the note
            const targetFolder = s.reviewsFolder;
            const targetPath = `${targetFolder}/${fileName}`;
            const note = {
                markdown,
                fileName,
                targetFolder,
                targetPath,
                sources,
                tokenCost: { input: 0, output: 0 },
            };
            const result = reading
                ? await this.host.writeReviewNote(note, {
                    signal: controller.signal,
                    validateReading: () => reading.validate(controller.signal),
                })
                : await this.host.writeReviewNote(note);

            this.callbacks.petTransition("analysis-done");
            if (result.success) {
                new Notice(this.t("pagelet.reviewNote.created", { path: result.filePath ?? "" }), 5000);
            } else if (reading && (controller.signal.aborted || reading.candidate.staleStatus !== "fresh")) {
                new Notice(this.t("pagelet.reading.stale"), 4000);
            } else {
                new Notice(this.t("pagelet.reviewNote.failed", { error: result.error ?? "" }), 5000);
                this.callbacks.petFlashError();
            }
        } catch (error) {
            this.callbacks.petTransition("analysis-done");
            this.callbacks.petFlashError();
            this.host.log("Save findings failed", error);
        } finally {
            this.activeSave = undefined;
        }
    }

    // ======================================================================
    // Markdown builders
    // ======================================================================

    private buildCanonicalReviewMarkdown(
        sourcePath: string,
        reviewResult: PageletReviewResult,
        date: Date,
    ): string {
        const metadata = buildReviewMetadata({
            sourcePath,
            mode: "basic",
            detectedLanguage: reviewResult.detected_language,
            createdAtIso: formatPageletIsoTimestamp(date),
        });
        return assembleReviewNote(metadata, reviewResult);
    }

    private buildReviewResultFromFindings(findings: PageletFinding[]): PageletReviewResult {
        const detectedLanguage = getPageletUiLanguage();
        return {
            schema_version: PAGELET_SCHEMA_VERSION,
            detected_language: detectedLanguage,
            suggestions: findings.slice(0, 8).map((finding, index) => {
                if (finding.suggestion) {
                    return finding.suggestion;
                }
                return {
                    source_id: finding.sourceId || `finding-${index + 1}`,
                    kind: "expand",
                    rationale: this.normalizeReviewField(
                        finding.title || finding.sourceTitle || finding.sourceFile,
                        detectedLanguage === "zh" ? "拾页发现了一个可改进点。" : "Pagelet found a review point.",
                        280,
                    ),
                    proposed_action: this.normalizeReviewField(
                        finding.description || finding.insightText || finding.title,
                        detectedLanguage === "zh" ? "请根据这条发现继续完善笔记。" : "Use this finding to improve the note.",
                        500,
                    ),
                    related_notes: finding.sourceTitle ? [finding.sourceTitle] : [],
                };
            }),
        };
    }

    private buildReadingMarkdown(sourcePath: string, body: string, sources: string[], date: Date): string {
        const metadata = buildReviewMetadata({
            sourcePath,
            mode: "basic",
            detectedLanguage: getPageletUiLanguage(),
            createdAtIso: formatPageletIsoTimestamp(date),
        });
        const footer = sources.length ? `\n\n## ${this.t("pagelet.recap.detail.sources")}\n\n${sources.join(" · ")}` : "";
        return `${serializeFrontmatter(metadata)}\n\n${body}${footer}\n`;
    }

    private normalizeReviewField(
        value: string | undefined,
        fallback: string,
        maxLength: number,
    ): string {
        const normalized = (value ?? "").trim() || fallback;
        const minLength = 8;
        const padded = normalized.length >= minLength ? normalized : fallback;
        return padded.length > maxLength ? padded.slice(0, maxLength) : padded;
    }

    // ======================================================================
    // Private helpers
    // ======================================================================

    private t(key: string, params?: Readonly<Record<string, string | number>>): string {
        return pageletT(key, getPageletUiLanguage(), params);
    }
}
