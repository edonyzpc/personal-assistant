/* Copyright 2023 edonyzpc */

import { afterEach, describe, expect, it } from "@jest/globals";

import {
    PLUGIN_LOCALE_RESOURCES,
    PLUGIN_SUPPORTED_LOCALES,
    diffPluginLocaleAgainstEn,
    getPluginUiLanguage,
    makePluginTranslator,
    pluginT,
} from "../src/locales/plugin";
import { formatThinkingDuration, getChatThinkingProcessLocale } from "../src/chat/formatters";

describe("pluginT lookup", () => {
    it("returns locale-specific strings with EN as the default fallback", () => {
        expect(pluginT("plugin.chat.action.ask")).toBe("Ask");
        expect(pluginT("plugin.chat.action.ask", "zh")).toBe("提问");
    });

    it("falls back to EN, then explicit fallback, then key", () => {
        expect(pluginT("plugin.chat.action.ask", "unknown" as "en")).toBe("Ask");
        expect(pluginT("plugin.missing", "en", undefined, "fallback")).toBe("fallback");
        expect(pluginT("plugin.missing")).toBe("plugin.missing");
    });

    it("interpolates placeholders", () => {
        expect(pluginT("plugin.chat.notice.openNoteFailed", "en", { note: "Daily.md" }))
            .toBe("Could not open note: Daily.md");
    });
});

describe("plugin locale resources", () => {
    it("ships the same key set in EN and ZH", () => {
        expect([...PLUGIN_SUPPORTED_LOCALES]).toEqual(["en", "zh"]);
        expect(diffPluginLocaleAgainstEn("zh")).toEqual({ missing: [], orphan: [] });
    });

    it("keeps resource tables frozen", () => {
        expect(Object.isFrozen(PLUGIN_LOCALE_RESOURCES)).toBe(true);
        expect(Object.isFrozen(PLUGIN_LOCALE_RESOURCES.en)).toBe(true);
        expect(Object.isFrozen(PLUGIN_LOCALE_RESOURCES.zh)).toBe(true);
    });

    it("binds a translator to one locale", () => {
        const t = makePluginTranslator("zh");
        expect(t("plugin.chat.history.minAgo", { count: 3 })).toBe("3 分钟前");
    });

    it("keeps the generated-image edit action concise in EN and ZH", () => {
        expect(pluginT("plugin.chat.createImage.editThis", "en")).toBe("Edit");
        expect(pluginT("plugin.chat.createImage.editThis", "zh")).toBe("编辑");
    });

    it("localizes provider-save failure feedback in EN and ZH", () => {
        expect(pluginT("plugin.settings.ai.provider.saveFailed", "en"))
            .toBe("Could not save the AI provider settings. Review the current configuration and try again.");
        expect(pluginT("plugin.settings.ai.provider.saveFailed", "zh"))
            .toBe("无法保存 AI 服务商设置，请检查当前配置后重试。");
    });

    it.each(["en", "zh"] as const)(
        "discloses silent first-use Memory boundaries in %s",
        (locale) => {
            const enabled = pluginT("plugin.settings.memory.enabled.desc", locale);
            const approvalData = pluginT("plugin.memory.approval.section.data.body", locale);
            const laterChecks = pluginT("plugin.settings.memory.askCredits.desc", locale);
            const boundary = pluginT("plugin.settings.dataBoundary.providerDisclosure.desc", locale);

            if (locale === "en") {
                expect(enabled).toContain("first chat starts setup");
                expect(enabled).toContain("Your AI provider may receive note text");
                expect(enabled).toContain("charge API fees");
                expect(approvalData).toContain("notes will not be changed or deleted");
                expect(laterChecks).toContain("First-use preparation runs quietly");
                expect(boundary).toContain("PA still asks");
                expect(boundary).toContain("quiet exception");
                expect(boundary).toContain("manual rebuilds");
            } else {
                expect(enabled).toContain("首次聊天");
                expect(enabled).toContain("笔记正文可能发给 AI 服务商");
                expect(enabled).toContain("产生费用");
                expect(approvalData).toContain("不会被修改或删除");
                expect(laterChecks).toContain("首次准备会安静地在后台运行");
                expect(boundary).toContain("仍会先询问");
                expect(boundary).toContain("安静例外");
                expect(boundary).toContain("手动重建");
            }
        },
    );
});

describe("getPluginUiLanguage", () => {
    afterEach(() => {
        const g = globalThis as unknown as {
            window?: unknown;
            moment?: unknown;
            i18next?: unknown;
        };
        delete g.window;
        delete g.moment;
        delete g.i18next;
    });

    it("follows Obsidian's i18next language hook", () => {
        (globalThis as unknown as { window: unknown }).window = {
            i18next: { language: "zh-CN" },
        };
        expect(getPluginUiLanguage()).toBe("zh");
    });

    it("falls back to EN for unsupported UI locales", () => {
        (globalThis as unknown as { window: unknown }).window = {
            i18next: { language: "fr" },
        };
        expect(getPluginUiLanguage()).toBe("en");
    });
});

describe("Chat THINKING process locale and timing", () => {
    afterEach(() => {
        delete (globalThis as unknown as { window?: unknown }).window;
    });

    it.each([
        { obsidian: "en-US", navigator: ["zh-CN", "en-US"], expected: "en" },
        { obsidian: "zh-CN", navigator: ["en-US", "zh-CN"], expected: "zh" },
    ])("follows Obsidian UI language $obsidian when navigator is $navigator", ({ obsidian, navigator, expected }) => {
        (globalThis as unknown as { window: unknown }).window = {
            i18next: { language: obsidian },
            navigator: { languages: navigator },
        };
        expect(getChatThinkingProcessLocale()).toBe(expected);
    });

    it("keeps the reliable EN fallback when both locales are unsupported", () => {
        (globalThis as unknown as { window: unknown }).window = {
            i18next: { language: "fr" },
            navigator: { languages: ["ja-JP"] },
        };
        expect(getChatThinkingProcessLocale()).toBe("en");
    });

    it("pads the seconds part after the first minute", () => {
        expect(formatThinkingDuration(65_000, "en")).toBe("1m 05s");
        expect(formatThinkingDuration(65_000, "zh")).toBe("1 分 05 秒");
    });
});
