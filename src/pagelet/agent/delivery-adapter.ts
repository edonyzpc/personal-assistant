import { pageletT, type PageletLocale } from "../../locales/pagelet";
import {
    createPageletChatHandoffContext,
    clonePageletInputEvidence,
    type PageletChatHandoffContext,
} from "../../ai-services/pagelet-handoff";
import { noteTitleFromPath } from "../../pa/helpers";
import { buildReviewDeliveryReceipt } from "../attention/fingerprint";
import type { DeliveryReceipt } from "../attention/types";
import type {
    PageletAgentValidationIdentity,
    PageletAgentVerifiedInsight,
    PageletAgentVerifiedInsightCollection,
} from "./types";

export interface DeliveryCandidateSourceRef {
    path: string;
    title?: string;
    excerpt?: string;
}

export interface DeliveryCandidateRoute {
    surface: "tab";
    payloadType: string;
}

export interface PageletAgentDeliveryCandidate {
    id: string;
    kind: "review";
    readonly pageletAgent: PageletAgentDeliveryIntegration;
    title: string;
    body: string;
    sourceRefs: DeliveryCandidateSourceRef[];
    whyNow: string[];
    preparedAt: string;
    staleStatus?: "fresh" | "stale" | "boundary-changed";
    route: DeliveryCandidateRoute;
    /** Transient proof that this delivery may be marked seen once visible. */
    deliveryReceipt?: DeliveryReceipt;
}

export interface PageletAgentDeliveryIntegration {
    readonly validationIdentity: PageletAgentValidationIdentity;
    readonly handoff: PageletChatHandoffContext;
    readonly runIncomplete?: boolean;
}

/** Only paths returned to the model belong to the reading, excluding hidden scan candidates. */
export function pageletReadingSourcePaths({ cacheIdentity, inputEvidence }: PageletAgentValidationIdentity): string[] {
    return [...new Set([
        cacheIdentity.anchor.path,
        ...cacheIdentity.sources.map(source => source.path),
        ...(inputEvidence?.sourceSnapshots.map(source => source.path) ?? []),
        ...(inputEvidence?.vaultObservations.flatMap(observation => observation.items.map(item => item.path)) ?? []),
    ])];
}

export function pageletAgentInsightToDeliveryCandidate(
    insight: PageletAgentVerifiedInsight,
    locale: PageletLocale,
): PageletAgentDeliveryCandidate {
    const title = extractPageletInsightTitle(insight.body);
    const whyNow = [localizedWhyNow(insight.triggerReason, locale)];
    const validationIdentity = freezeValidationIdentity(insight);
    const handoff = createPageletChatHandoffContext({
        version: 1,
        id: insight.insightId,
        body: insight.body,
        anchor: insight.anchor,
        sources: insight.sources,
        sourceRefs: insight.sourceRefs.map((source) => ({
            path: source.path,
            title: noteTitleFromPath(source.path),
        })),
        webUrls: [...new Set(insight.webObservations.map((observation) => observation.url))],
        whyNow,
        triggerReason: insight.triggerReason,
        preparedAt: insight.preparedAt,
        pipelineVersion: insight.cacheIdentity.pipelineVersion,
        bodyHash: insight.bodyContentHash,
        ...(insight.inputEvidence ? { inputEvidence: insight.inputEvidence } : {}),
    });
    return {
        id: insight.insightId,
        kind: "review",
        title,
        body: insight.body,
        sourceRefs: insight.sourceRefs.map((source) => ({
            path: source.path,
            title: noteTitleFromPath(source.path),
        })),
        whyNow,
        preparedAt: new Date(insight.preparedAt).toISOString(),
        staleStatus: "fresh",
        route: {
            surface: "tab",
            payloadType: "pagelet-agent-insight-v1",
        },
        deliveryReceipt: buildReviewDeliveryReceipt({
            insightId: insight.insightId,
            locale,
            title,
            body: insight.body,
            anchorSourceIdentity: insight.anchor.path,
            sourceIdentities: insight.sources.map((source) => source.path),
        }),
        pageletAgent: Object.freeze({
            validationIdentity,
            handoff,
        }),
    };
}

export function pageletAgentCollectionToDeliveryCandidates(
    collection: PageletAgentVerifiedInsightCollection,
    locale: PageletLocale,
): PageletAgentDeliveryCandidate[] {
    return collection.insights.map((insight) => (
        pageletAgentInsightToDeliveryCandidate(insight, locale)
    ));
}

function freezeValidationIdentity(
    insight: PageletAgentVerifiedInsight,
): PageletAgentValidationIdentity {
    return Object.freeze({
        cacheIdentity: Object.freeze({
            ...insight.cacheIdentity,
            anchor: Object.freeze({ ...insight.cacheIdentity.anchor }),
            sources: Object.freeze(insight.cacheIdentity.sources.map((source) => (
                Object.freeze({ ...source })
            ))),
        }),
        cacheIdentityHash: insight.cacheIdentityHash,
        preparedAt: insight.preparedAt,
        webObservations: Object.freeze(insight.webObservations.map((observation) => (
            Object.freeze({ ...observation })
        ))),
        insightId: insight.insightId,
        normalizedBody: insight.normalizedBody,
        normalizedClaim: insight.normalizedClaim,
        ...(insight.inputEvidence ? { inputEvidence: clonePageletInputEvidence(insight.inputEvidence) } : {}),
    });
}


function localizedWhyNow(
    triggerReason: PageletAgentVerifiedInsight["triggerReason"],
    locale: PageletLocale,
): string {
    switch (triggerReason) {
        case "explicit":
            return pageletT("pagelet.detail.whyNow.explicit", locale);
        case "leave-note":
            return pageletT("pagelet.detail.whyNow.leaveNote", locale);
        case "edit-idle":
            return pageletT("pagelet.detail.whyNow.editIdle", locale);
        case "open-changed-note":
            return pageletT("pagelet.detail.whyNow.openChangedNote", locale);
        default:
            return pageletT("pagelet.detail.whyNow.generic", locale);
    }
}

export function extractPageletInsightTitle(body: string): string {
    for (const line of body.split(/\r?\n/)) {
        const heading = line.match(/^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/);
        if (heading?.[1]?.trim()) return truncateTitle(heading[1].trim());
    }
    const plain = body
        .replace(/^\s*[-*>#]+\s*/gm, "")
        .replace(/\s+/g, " ")
        .trim();
    const firstSentence = plain.match(/^(.+?[。！？.!?])(?:\s|$)/u)?.[1] ?? plain;
    return truncateTitle(firstSentence || "Deep Discover");
}

function truncateTitle(value: string): string {
    return value.length > 96 ? `${value.slice(0, 95).trimEnd()}…` : value;
}
