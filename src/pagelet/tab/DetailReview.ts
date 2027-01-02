/* Copyright 2023 edonyzpc */

import type { PageletFinding } from "./detail-types";
import {
    type PageletLayoutRenderOptions,
    renderCurrentNoteAnalysis,
    renderReviewTimeline,
} from "./DetailLayouts";
import { pageletT, type PageletLocale } from "../../locales/pagelet";
import { clearChildren, el } from "../dom-utils";
import type { SuggestionCardRenderer } from "../ui";
import type { PageletDetailExtra, PageletDetailLayoutType } from "./types";

interface MountDetailReviewOptions {
    layoutType?: PageletDetailLayoutType;
    sourcePath?: string;
    extra?: PageletDetailExtra;
    onSourcePathClick?: (path: string) => void;
    onConnectionNodeClick?: (name: string, path?: string) => void;
}

interface DraftItem {
    id: string;
    title: string;
    text: string;
    sourceFile?: string;
    sourceTitle?: string;
    suggestion?: PageletFinding["suggestion"];
}

let detailReviewDraftSequence = 0;

function suggestionKey(finding: PageletFinding): string | null {
    const suggestion = finding.suggestion;
    if (suggestion) {
        return [
            suggestion.source_id,
            suggestion.kind,
            suggestion.rationale,
            suggestion.proposed_action,
            ...(suggestion.related_notes ?? []),
        ].join("\u001f");
    }
    return finding.sourceId
        ?? (finding.sourceFile ? `${finding.sourceFile}:${finding.title}` : null);
}

function makeDraftText(finding: PageletFinding): string {
    const suggestion = finding.suggestion;
    if (suggestion) return suggestion.proposed_action.trim();
    return (finding.description || finding.insightText || finding.title).trim();
}

function hasShareableFindingContent(finding: PageletFinding): boolean {
    return [finding.title, finding.description, finding.insightText]
        .some((value) => typeof value === "string" && value.trim().length > 0);
}

function setButtonBusy(
    button: HTMLButtonElement,
    busy: boolean,
    label: string,
): void {
    button.disabled = busy;
    if (busy) button.setAttribute("aria-busy", "true");
    else button.removeAttribute("aria-busy");
    button.textContent = label;
}

/**
 * Mount the ordinary review/current suggestion interaction section.
 *
 * Queue items belong to the Memory and Maintenance sections.
 */
export function mountDetailReview(
    host: HTMLElement,
    findings: PageletFinding[],
    locale: PageletLocale,
    options: MountDetailReviewOptions = {},
): () => void {
    const actions = options.extra?.actions;
    const sourcePath = options.sourcePath;
    const layoutType = options.layoutType ?? "review";
    const root = el("section", "pa-pagelet-tab-section pa-pagelet-detail-review");
    root.setAttribute("aria-label", pageletT("pagelet.tab.findings", locale));

    const dismissedSuggestionIds = new Set<string>();
    let draftItems: DraftItem[] = [];
    const suggestionRenderers: SuggestionCardRenderer[] = [];
    let disposed = false;

    const visibleFindings = (): PageletFinding[] => findings.filter((finding) => {
        const key = suggestionKey(finding);
        return !key || !dismissedSuggestionIds.has(key);
    });

    const canSave = (visible: PageletFinding[]): boolean => {
        if (draftItems.length > 0) {
            return draftItems.some((item) => item.text.trim().length > 0);
        }
        return visible.length > 0;
    };

    const savedFindings = (visible: PageletFinding[]): PageletFinding[] => {
        if (draftItems.length === 0) return [...visible];
        return draftItems
            .filter((item) => item.text.trim().length > 0)
            .map((item, index) => ({
                title: item.title || pageletT("pagelet.detail.draft.title", locale),
                description: item.text.trim(),
                sourceFile: item.sourceFile,
                sourceTitle: item.sourceTitle,
                timestamp: undefined,
                sourceId: item.id || `draft-${index + 1}`,
                suggestion: item.suggestion
                    ? { ...item.suggestion, proposed_action: item.text.trim() }
                    : undefined,
            }));
    };

    const shareableFindings = (visible: PageletFinding[]): PageletFinding[] =>
        visible.filter(hasShareableFindingContent);

    const addDraft = (finding: PageletFinding): void => {
        const key = suggestionKey(finding);
        if (key && draftItems.some((item) => item.id === key)) return;
        draftItems.push({
            id: key ?? `detail-draft-${++detailReviewDraftSequence}`,
            title: finding.title || finding.sourceTitle || finding.sourceFile || "",
            text: makeDraftText(finding),
            sourceFile: finding.sourceFile,
            sourceTitle: finding.sourceTitle,
            suggestion: finding.suggestion,
        });
        render();
    };

    const dismissSuggestion = (finding: PageletFinding): void => {
        const key = suggestionKey(finding);
        if (!key) return;
        dismissedSuggestionIds.add(key);
        draftItems = draftItems.filter((item) => item.id !== key);
        render();
    };

    function render(): void {
        if (disposed) return;
        for (const renderer of suggestionRenderers.splice(0)) renderer.destroy();
        clearChildren(root);

        const visible = visibleFindings();
        const content = el("div", "pa-pagelet-detail-content-region");
        const renderOptions: PageletLayoutRenderOptions = {
            sourcePath,
            onSuggestionRenderer: (renderer) => {
                suggestionRenderers.push(renderer);
            },
            onSuggestionSourceClick: (finding, sourceId) => {
                options.onSourcePathClick?.(finding.sourceFile || sourceId);
            },
            onSuggestionAccept: addDraft,
            onSuggestionDismiss: dismissSuggestion,
            onRelatedNoteClick: (noteName, finding) => {
                options.onConnectionNodeClick?.(
                    noteName,
                    finding.sourceFile ?? sourcePath,
                );
            },
            onConnectionNodeClick: options.onConnectionNodeClick,
            onResearchFinding: actions?.onResearchFinding
                ? (finding) => {
                    void actions.onResearchFinding?.(finding);
                }
                : undefined,
        };

        if (layoutType === "current") {
            renderCurrentNoteAnalysis(content, visible, locale, renderOptions);
        } else {
            renderReviewTimeline(content, visible, locale, renderOptions);
        }
        root.appendChild(el("h2", undefined, pageletT("pagelet.tab.findings", locale)));
        root.appendChild(content);

        if (findings.some((finding) => Boolean(finding.suggestion))) {
            root.appendChild(renderDraftSection());
        }
        root.appendChild(renderActionSection(visible));
    }

    function renderDraftSection(): HTMLElement {
        const section = el("div", "pa-pagelet-detail-draft");
        section.setAttribute("aria-label", pageletT("pagelet.detail.draft.title", locale));
        section.appendChild(el("div", "pa-pagelet-detail-draft-title", pageletT("pagelet.detail.draft.title", locale)));

        if (draftItems.length === 0) {
            section.appendChild(el(
                "div",
                "pa-pagelet-detail-draft-empty",
                pageletT("pagelet.detail.draft.empty", locale),
            ));
            return section;
        }

        for (const item of draftItems) {
            const block = el("div", "pa-pagelet-detail-draft-block");
            const textarea = el("textarea", "pa-pagelet-detail-draft-textarea");
            textarea.setAttribute("aria-label", pageletT("pagelet.a11y.draftBlockLabel", locale));
            textarea.setAttribute("placeholder", pageletT("pagelet.detail.draft.placeholder", locale));
            textarea.value = item.text;
            textarea.addEventListener("input", () => {
                item.text = textarea.value;
                updateSaveButton();
            });
            block.appendChild(textarea);

            const remove = el("button", "pa-pagelet-detail-draft-remove", pageletT("pagelet.detail.draft.remove", locale));
            remove.setAttribute("type", "button");
            remove.addEventListener("click", (event) => {
                event.stopPropagation();
                draftItems = draftItems.filter((candidate) => candidate.id !== item.id);
                render();
            });
            block.appendChild(remove);
            section.appendChild(block);
        }
        return section;
    }

    function renderActionSection(visible: PageletFinding[]): HTMLElement {
        const actionsRow = el("div", "pa-pagelet-detail-review-queue-card-actions");
        const saveEnabled = canSave(visible);

        if (actions?.onRunDiscovery && !saveEnabled && layoutType === "review") {
            const runButton = el("button", "pa-pagelet-detail-save-btn", pageletT("pagelet.reading.discover", locale));
            runButton.setAttribute("type", "button");
            runButton.addEventListener("click", (event) => {
                event.stopPropagation();
                const run = actions.onRunDiscovery;
                if (!run || runButton.disabled) return;
                const previousLabel = pageletT("pagelet.reading.discover", locale);
                setButtonBusy(runButton, true, pageletT("pagelet.detail.status.reviewingCurrent", locale));
                void Promise.resolve(run()).catch((error: unknown) => {
                    console.error("Pagelet detail discovery failed", error);
                }).finally(() => {
                    if (!disposed && root.isConnected) {
                        setButtonBusy(runButton, false, previousLabel);
                    }
                });
            });
            actionsRow.appendChild(runButton);
        }

        if (actions?.onSaveAsReviewNote) {
            const saveButton = el(
                "button",
                "pa-pagelet-detail-save-btn pa-pagelet-detail-review-save",
                pageletT("pagelet.detail.save", locale),
            );
            saveButton.setAttribute("type", "button");
            saveButton.disabled = !saveEnabled;
            saveButton.setAttribute("aria-disabled", String(!saveEnabled));
            saveButton.addEventListener("click", (event) => {
                event.stopPropagation();
                const save = actions.onSaveAsReviewNote;
                if (!save || saveButton.disabled) return;
                const previousLabel = pageletT("pagelet.detail.save", locale);
                setButtonBusy(saveButton, true, pageletT("pagelet.detail.status.saving", locale));
                void Promise.resolve(save(savedFindings(visible))).catch((error: unknown) => {
                    console.error("Pagelet detail review save failed", error);
                }).finally(() => {
                    if (!disposed && root.isConnected) {
                        setButtonBusy(saveButton, false, previousLabel);
                    }
                });
            });
            actionsRow.appendChild(saveButton);
        }

        if (actions?.onShareAsCard) {
            const shareButton = el("button", "pa-pagelet-detail-share-btn", pageletT("pagelet.detail.action.shareCard", locale));
            shareButton.setAttribute("type", "button");
            const shareable = shareableFindings(visible);
            shareButton.disabled = shareable.length === 0;
            shareButton.setAttribute("aria-disabled", String(shareable.length === 0));
            if (shareable.length === 0) shareButton.setAttribute("hidden", "");
            shareButton.addEventListener("click", (event) => {
                event.stopPropagation();
                const share = actions.onShareAsCard;
                if (!share || shareButton.disabled) return;
                share({ findings: [...shareableFindings(visible)] });
            });
            actionsRow.appendChild(shareButton);
        }

        if (actions?.onToggleHints) {
            const hintsButton = el("button", "pa-pagelet-detail-review-queue-action", pageletT("pagelet.command.toggleHints", locale));
            hintsButton.setAttribute("type", "button");
            hintsButton.addEventListener("click", (event) => {
                event.stopPropagation();
                actions.onToggleHints?.();
            });
            actionsRow.appendChild(hintsButton);
        }

        return actionsRow;
    }

    function updateSaveButton(): void {
        const saveButton = root.querySelector<HTMLButtonElement>(".pa-pagelet-detail-review-save");
        if (!saveButton) return;
        const enabled = canSave(visibleFindings());
        saveButton.disabled = !enabled;
        saveButton.setAttribute("aria-disabled", String(!enabled));
    }

    render();
    host.appendChild(root);

    return () => {
        if (disposed) return;
        disposed = true;
        for (const renderer of suggestionRenderers.splice(0)) renderer.destroy();
        root.remove();
    };
}
