import { readEnv } from './env.ts';
import type { ToolDefinition } from './types.ts';

const MODE_VAR = 'PI_VIBING_WEB_SEARCH';
const LEGACY_MODE_VAR = 'VIBING_PI_WEB_SEARCH';
const DEFAULT_RESULTS = 10;
const TIMEOUT_MS = 20_000;

export type ProviderId = 'brave' | 'tavily' | 'searxng';

interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

const CREDENTIAL: Record<ProviderId, string> = {
  brave: 'BRAVE_SEARCH_API_KEY',
  tavily: 'TAVILY_API_KEY',
  searxng: 'SEARXNG_URL',
};

const AUTO_ORDER: ProviderId[] = ['brave', 'tavily', 'searxng'];

function toResults(items: any[], snippetKey: 'description' | 'content'): SearchResult[] {
  return items.map((item) => ({
    title: String(item.title ?? ''),
    url: String(item.url ?? ''),
    snippet: String(item[snippetKey] ?? ''),
  }));
}

function credentialFor(provider: ProviderId): string | undefined {
  return process.env[CREDENTIAL[provider]] || undefined;
}

export function resolveProvider(): ProviderId | undefined {
  const mode = readEnv(MODE_VAR, LEGACY_MODE_VAR) ?? 'auto';
  const candidates = mode === 'auto' ? AUTO_ORDER : AUTO_ORDER.filter((id) => id === mode);
  return candidates.find((id) => credentialFor(id) !== undefined);
}

async function getJson(url: string, init: RequestInit, signal?: AbortSignal): Promise<any> {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const response = await fetch(url, {
    ...init,
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!response.ok) {
    throw new Error(`Search provider returned HTTP ${response.status} ${response.statusText}`);
  }
  return response.json();
}

const PROVIDERS: Record<
  ProviderId,
  (query: string, key: string, signal?: AbortSignal) => Promise<SearchResult[]>
> = {
  async brave(query, key, signal) {
    const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${DEFAULT_RESULTS}`;
    const body = await getJson(
      url,
      { headers: { Accept: 'application/json', 'X-Subscription-Token': key } },
      signal
    );
    return toResults(body?.web?.results ?? [], 'description');
  },

  async tavily(query, key, signal) {
    const body = await getJson(
      'https://api.tavily.com/search',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({ query, max_results: DEFAULT_RESULTS }),
      },
      signal
    );
    return toResults(body?.results ?? [], 'content');
  },

  async searxng(query, base, signal) {
    const url = new URL('/search', base.endsWith('/') ? base : `${base}/`);
    url.searchParams.set('q', query);
    url.searchParams.set('format', 'json');
    const body = await getJson(url.toString(), { headers: { Accept: 'application/json' } }, signal);
    return toResults((body?.results ?? []).slice(0, DEFAULT_RESULTS), 'content');
  },
};

function hostOf(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, '');
  } catch {
    return '';
  }
}

function matchesDomain(host: string, domain: string): boolean {
  const wanted = domain.replace(/^www\./, '').toLowerCase();
  return host === wanted || host.endsWith(`.${wanted}`);
}

function applyDomainFilters(
  results: SearchResult[],
  allowed?: string[],
  blocked?: string[]
): SearchResult[] {
  return results.filter((result) => {
    const host = hostOf(result.url);
    if (allowed?.length && !allowed.some((domain) => matchesDomain(host, domain))) return false;
    if (blocked?.length && blocked.some((domain) => matchesDomain(host, domain))) return false;
    return true;
  });
}

interface WebSearchParams {
  query: string;
  allowed_domains?: string[];
  blocked_domains?: string[];
}

interface WebSearchDetails {
  provider: ProviderId;
  count: number;
}

export function createWebSearchTool(
  provider: ProviderId
): ToolDefinition<WebSearchParams, WebSearchDetails> {
  return {
    name: 'web_search',
    label: 'web_search',
    description:
      `Search the web (via ${provider}) and return ranked results with titles, URLs and snippets. ` +
      'Use it to find current information, then call web_fetch on a result to read it. Restrict ' +
      'the results with allowed_domains or blocked_domains when you already know where the answer ' +
      'should come from.',
    promptSnippet: 'Search the web for current information',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'The search query', minLength: 2 },
        allowed_domains: {
          type: 'array',
          items: { type: 'string' },
          description: 'Only return results from these domains',
        },
        blocked_domains: {
          type: 'array',
          items: { type: 'string' },
          description: 'Never return results from these domains',
        },
      },
      required: ['query'],
    },
    async execute(_toolCallId, params, signal) {
      const key = credentialFor(provider);
      if (!key) {
        throw new Error(`${CREDENTIAL[provider]} is no longer set, so web_search cannot run.`);
      }

      const found = await PROVIDERS[provider](params.query, key, signal);
      const results = applyDomainFilters(found, params.allowed_domains, params.blocked_domains);

      const text = results.length
        ? results
            .map((result, index) => `${index + 1}. ${result.title}\n   ${result.url}\n   ${result.snippet}`)
            .join('\n\n')
        : `No results for "${params.query}".`;

      return {
        content: [{ type: 'text', text }],
        details: { provider, count: results.length },
      };
    },
  };
}
