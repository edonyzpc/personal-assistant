import { getPageletProviderInfo } from "../src/pagelet/provider-context";

const settings = {
    provider: "openai",
    model: "configured-model",
    embeddingModel: "configured-embedding",
    providerPreset: null,
    endpoint: "https://user:secret@example.test/v1?key=private#fragment",
};

describe("current Pagelet provider context", () => {
    it("keeps credentials and query values out of the first-use disclosure", () => {
        expect(getPageletProviderInfo(settings)).toEqual({
            provider: "openai", model: "configured-model", endpoint: "https://example.test/v1",
        });
        expect(getPageletProviderInfo({ ...settings, endpoint: "invalid endpoint" }).endpoint)
            .toBe("Custom endpoint");
    });
});
