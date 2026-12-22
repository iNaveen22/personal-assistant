import { scrapeUrlWithFirecrawl, searchWebWithFirecrawl } from './firecrawl.js';
export const GEMINI_WEB_TOOLS = [
    {
        functionDeclarations: [
            {
                name: 'web_search',
                description: 'Search the live web for current facts, news, pricing, docs, or recent updates when up-to-date information is needed.',
                parameters: {
                    type: 'OBJECT',
                    properties: {
                        query: {
                            type: 'STRING',
                            description: 'Search query string',
                        },
                        limit: {
                            type: 'INTEGER',
                            description: 'Number of results to return (1 to 6)',
                        },
                    },
                    required: ['query'],
                },
            },
            {
                name: 'scrape_url',
                description: 'Fetch and extract clean Markdown content from a specific public URL.',
                parameters: {
                    type: 'OBJECT',
                    properties: {
                        url: {
                            type: 'STRING',
                            description: 'Full http/https URL to scrape',
                        },
                    },
                    required: ['url'],
                },
            },
        ],
    },
];
export async function executeGeminiToolCall(name, args) {
    if (name === 'web_search') {
        const query = typeof args.query === 'string' ? args.query.trim() : '';
        if (!query)
            return { error: 'Missing query' };
        const limit = typeof args.limit === 'number' ? args.limit : 4;
        const results = await searchWebWithFirecrawl(query, limit);
        return { results };
    }
    if (name === 'scrape_url') {
        const url = typeof args.url === 'string' ? args.url.trim() : '';
        if (!url)
            return { error: 'Missing url' };
        const page = await scrapeUrlWithFirecrawl(url);
        return { page };
    }
    return { error: `Unknown tool: ${name}` };
}
