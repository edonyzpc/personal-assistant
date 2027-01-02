/* Copyright 2023 edonyzpc */

import type { ReviewQueueItem } from "../../../pa";
import type { PageletLocale } from "../../../locales/pagelet";
import { pageletT } from "../../../locales/pagelet";
import { el } from "../../dom-utils";
import type { TabSectionCallbacks } from "./types";

export function visibleRoutedItems(
    items: readonly ReviewQueueItem[] | undefined,
    section: TabSectionCallbacks,
): readonly ReviewQueueItem[] {
    return items?.filter(item => section.routedReviewDismissState?.get(item.id) !== "dismissed") ?? [];
}

const DISMISSABLE_STATUSES = new Set<ReviewQueueItem["status"]>([
    "suggested",
    "accepted",
    "edited",
    "snoozed",
    "failed",
    "undone",
]);

export function renderRoutedReviewCard(
    item: ReviewQueueItem,
    locale: PageletLocale,
    section: TabSectionCallbacks,
): HTMLElement {
    const isAiCallout = item.metadata?.renderStyle === "ai_callout";
    const cardEl = el(
        "div",
        isAiCallout
            ? "pa-pagelet-tab-insight-card pa-pagelet-tab-review-queue-card pa-pagelet-tab-review-queue-card--ai-callout"
            : "pa-pagelet-tab-insight-card pa-pagelet-tab-review-queue-card",
    );
    cardEl.appendChild(el("h4", undefined, item.title));
    const bodyP = el("p");
    if (isAiCallout) {
        bodyP.appendChild(el(
            "span",
            "pa-pagelet-tab-review-queue-callout-label",
            pageletT("pagelet.tab.reviewQueue.aiGenerated", locale),
        ));
        bodyP.appendChild(el("span", undefined, item.claim));
    } else {
        bodyP.textContent = item.claim;
    }
    cardEl.appendChild(bodyP);

    const tagRow = el("div", "pa-pagelet-tab-tag-row");
    tagRow.appendChild(el("span", "pa-pagelet-tab-tag-chip",
        pageletT(`pagelet.tab.reviewQueue.type.${item.type}`, locale)));
    tagRow.appendChild(el("span", "pa-pagelet-tab-tag-chip",
        pageletT(`pagelet.tab.reviewQueue.status.${item.status}`, locale)));
    const source = item.sourceRefs[0]?.path;
    if (source) tagRow.appendChild(el("span", "pa-pagelet-tab-tag-chip", source));
    cardEl.appendChild(tagRow);

    if (item.whyShown.length > 0) {
        cardEl.appendChild(el("p", "pa-pagelet-tab-review-queue-why",
            pageletT("pagelet.tab.common.whyNow", locale, { reason: item.whyShown.slice(0, 2).join("; ") })));
    }

    const dismiss = section.onReviewQueueItemDismiss;
    const state = section.routedReviewDismissState;
    const actionRow = el("div", "pa-pagelet-detail-review-queue-card-actions");
    if (source && section.onOpenSource) {
        const sourceButton = el("button", "pa-pagelet-detail-review-queue-action",
            pageletT("pagelet.detail.reviewQueue.openSource", locale));
        sourceButton.type = "button";
        sourceButton.addEventListener("click", event => {
            event.stopPropagation();
            section.onOpenSource?.(source);
        });
        actionRow.appendChild(sourceButton);
    }

    if (dismiss && state && DISMISSABLE_STATUSES.has(item.status)) {
        const button = el("button", "pa-pagelet-detail-review-queue-action",
            pageletT("pagelet.detail.reviewQueue.dismiss", locale));
        button.type = "button";
        if (state.get(item.id) === "dismissing") {
            button.disabled = true;
            button.setAttribute("aria-busy", "true");
        }
        button.addEventListener("click", async event => {
            event.stopPropagation();
            if (state.has(item.id) || section.canCommitActionState?.() === false) return;
            state.set(item.id, "dismissing");
            button.disabled = true;
            button.setAttribute("aria-busy", "true");
            try {
                await dismiss(item.id);
            } catch {
                if (section.canCommitActionState?.() === false) return;
                state.delete(item.id);
                if (button.isConnected) {
                    button.disabled = false;
                    button.removeAttribute("aria-busy");
                } else {
                    section.requestRerender();
                }
                return;
            }
            if (section.canCommitActionState?.() === false) return;
            state.set(item.id, "dismissed");
            section.requestRerender();
        });
        actionRow.appendChild(button);
    }
    if (actionRow.childElementCount) cardEl.appendChild(actionRow);
    return cardEl;
}
