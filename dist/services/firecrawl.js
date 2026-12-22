const FIRECRAWL_BASE_URL = 'https://api.firecrawl.dev/v2';
const MAX_MARKDOWN_CHARS = 9000;
function getApiKey() {
    const key = process.env.FIRECRAWL_API_KEY?.trim();
    if (!key) {
        throw new Error('FIRECRAWL_API_KEY is missing');
    }
    return key;
}
function clipText(value, maxChars) {
    if (value.length <= maxChars)
        return value;
    return `${value.slice(0, maxChars)}\n\n[Truncated for Telegram context]`;
}
export async function scrapeUrlWithFirecrawl(url) {
    const apiKey = getApiKey();
    const res = await fetch(`${FIRECRAWL_BASE_URL}/scrape`, {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({
            url,
            formats: ['markdown'],
            onlyMainContent: true,
        }),
    });
    if (!res.ok) {
        const body = await res.text();
        throw new Error(`Firecrawl scrape ${res.status}: ${body}`);
    }
    const json = (await res.json());
    if (json.success === false) {
        throw new Error(`Firecrawl scrape failed: ${json.error ?? 'unknown error'}`);
    }
    const markdown = clipText((json.data?.markdown ?? '').trim(), MAX_MARKDOWN_CHARS);
    return {
        url: json.data?.metadata?.sourceURL ?? url,
        title: json.data?.metadata?.title,
        markdown: markdown || 'No readable content extracted.',
    };
}
export async function searchWebWithFirecrawl(query, limit = 4) {
    const apiKey = getApiKey();
    const safeLimit = Math.min(Math.max(limit, 1), 6);
    const res = await fetch(`${FIRECRAWL_BASE_URL}/search`, {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({
            query,
            limit: safeLimit,
            sources: ['web'],
        }),
    });
    if (!res.ok) {
        const body = await res.text();
        throw new Error(`Firecrawl search ${res.status}: ${body}`);
    }
    const json = (await res.json());
    if (json.success === false) {
        throw new Error(`Firecrawl search failed: ${json.error ?? 'unknown error'}`);
    }
    const items = json.data?.web ?? [];
    return items
        .filter((item) => typeof item.url === 'string' && item.url.length > 0)
        .map((item) => ({
        url: item.url,
        title: item.title,
        description: item.description,
        markdown: item.markdown ? clipText(item.markdown, 2500) : undefined,
    }));
}
