import { htmlToText, htmlTitle } from './html_to_text.ts';
import { readPositiveNumberEnv } from './env.ts';
import type { ToolDefinition } from './types.ts';

const DEFAULT_MAX_CHARS = 50 * 1024;
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_REDIRECTS = 5;
const CACHE_TTL_MS = 15 * 60 * 1000;

const USER_AGENT = 'pi-vibing-tools/0.1 (+https://github.com/shabaraba/pi-vibing-tools)';

interface CacheEntry {
  at: number;
  text: string;
}

const cache = new Map<string, CacheEntry>();

export function webFetchMaxChars(): number {
  return readPositiveNumberEnv(
    'PI_VIBING_WEB_FETCH_MAX_CHARS',
    'VIBING_PI_WEB_FETCH_MAX_CHARS',
    DEFAULT_MAX_CHARS
  );
}

export function webFetchTimeoutMs(): number {
  return readPositiveNumberEnv(
    'PI_VIBING_WEB_FETCH_TIMEOUT_MS',
    'VIBING_PI_WEB_FETCH_TIMEOUT_MS',
    DEFAULT_TIMEOUT_MS
  );
}

function cachedText(url: string): string | undefined {
  const now = Date.now();
  for (const [key, entry] of cache) {
    if (now - entry.at > CACHE_TTL_MS) cache.delete(key);
  }
  return cache.get(url)?.text;
}

async function fetchFollowingSameHost(
  url: URL,
  signal: AbortSignal | undefined
): Promise<{ response: Response; finalUrl: URL } | { redirectedTo: string }> {
  let current = url;
  const deadline = AbortSignal.timeout(webFetchTimeoutMs());
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const response = await fetch(current, {
      redirect: 'manual',
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'text/html,text/plain,application/json,*/*',
      },
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    });
    const location =
      response.status >= 300 && response.status < 400 && response.headers.get('location');
    if (!location) return { response, finalUrl: current };

    const next = new URL(location, current);
    if (next.host !== current.host) return { redirectedTo: next.toString() };
    current = next;
  }
  throw new Error(`Too many redirects (more than ${MAX_REDIRECTS}) starting at ${url.toString()}`);
}

function isLoopback(host: string): boolean {
  return host === 'localhost' || host === '[::1]' || /^127(\.\d{1,3}){3}$/.test(host);
}

async function fetchAsText(rawUrl: string, signal: AbortSignal | undefined): Promise<string> {
  const url = new URL(rawUrl);
  if (url.protocol === 'http:' && !isLoopback(url.hostname)) url.protocol = 'https:';
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error(`Unsupported URL scheme "${url.protocol}" — web_fetch handles http and https.`);
  }

  const outcome = await fetchFollowingSameHost(url, signal);
  if ('redirectedTo' in outcome) {
    return `${url.toString()} redirects to a different host: ${outcome.redirectedTo}\n\nCall web_fetch again with that URL if you want its contents.`;
  }

  const { response, finalUrl } = outcome;
  if (!response.ok) {
    throw new Error(
      `${finalUrl.toString()} returned HTTP ${response.status} ${response.statusText}`
    );
  }

  const body = await response.text();
  const isHtml =
    (response.headers.get('content-type') ?? '').includes('html') ||
    /^\s*<(!doctype|html)/i.test(body);
  const text = isHtml ? htmlToText(body) : body;
  const title = isHtml ? htmlTitle(body) : undefined;

  const header = [`# ${title ?? finalUrl.toString()}`, `Source: ${finalUrl.toString()}`].join('\n');
  const limit = webFetchMaxChars();
  const truncated =
    text.length > limit
      ? `${text.slice(0, limit)}\n\n[truncated: ${text.length - limit} more characters]`
      : text;
  return `${header}\n\n${truncated}`;
}

interface WebFetchParams {
  url: string;
  prompt: string;
}

interface WebFetchDetails {
  url: string;
  cached: boolean;
}

export const webFetchTool: ToolDefinition<WebFetchParams, WebFetchDetails> = {
  name: 'web_fetch',
  label: 'web_fetch',
  description:
    'Fetch a URL and return its contents as text. HTML is converted to readable text; other ' +
    'content types are returned as-is. Use it to read documentation, an issue, a changelog or an ' +
    'API reference. The `prompt` is what you want out of the page — it is restated at the top of ' +
    'the result and you extract the answer yourself; this tool runs no model of its own. http ' +
    'URLs are upgraded to https except on localhost, and a redirect to a different host is ' +
    'reported rather than followed, so call the tool again with the reported URL to read it. ' +
    'Results are cached for 15 minutes.',
  promptSnippet: 'Fetch a URL and read its contents as text',
  parameters: {
    type: 'object',
    properties: {
      url: { type: 'string', description: 'The absolute URL to fetch' },
      prompt: { type: 'string', description: 'What to extract from the page' },
    },
    required: ['url', 'prompt'],
  },
  async execute(_toolCallId, params, signal) {
    const hit = cachedText(params.url);
    const text = hit ?? (await fetchAsText(params.url, signal));
    if (!hit) cache.set(params.url, { at: Date.now(), text });

    return {
      content: [
        { type: 'text', text: `Extract from this page: ${params.prompt}\n\n---\n\n${text}` },
      ],
      details: { url: params.url, cached: hit !== undefined },
    };
  },
};

export function _clearCache(): void {
  cache.clear();
}
