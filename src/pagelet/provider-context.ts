interface PageletProviderSettings {
    provider: string;
    model: string;
    embeddingModel: string;
    providerPreset: string | null;
    endpoint: string;
}

function endpointIdentity(settings: PageletProviderSettings): string {
    return (settings.endpoint ?? "").trim().replace(/\/+$/, "");
}

export function getPageletProviderInfo(settings: PageletProviderSettings): {
    provider: string;
    model: string;
    endpoint: string;
} {
    const raw = endpointIdentity(settings);
    let endpoint = "Not configured";
    if (raw) {
        try {
            const url = new URL(raw);
            url.username = "";
            url.password = "";
            url.search = "";
            url.hash = "";
            endpoint = url.toString().replace(/\/+$/, "");
        } catch {
            endpoint = "Custom endpoint";
        }
    }
    return {
        provider: settings.provider || "Not configured",
        model: settings.model || "Default model",
        endpoint,
    };
}
