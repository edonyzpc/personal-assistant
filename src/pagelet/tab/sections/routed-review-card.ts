/* Copyright 2023 edonyzpc */

import type { ReviewQueueItem } from "../../../pa";
import type { PageletLocale } from "../../../locales/pagelet";
import { pageletT } from "../../../locales/pagelet";
import { el } from "../../dom-utils";

export function renderRoutedReviewCard(item: ReviewQueueItem, locale: PageletLocale): HTMLElement {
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
    return cardEl;
}
