import assert from 'node:assert/strict';
import test, { after, before, beforeEach } from 'node:test';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { URL } from 'node:url';
import { webFetchTool, _clearCache, webFetchMaxChars, webFetchTimeoutMs } from '../src/web_fetch.ts';
import { htmlToText } from '../src/html_to_text.ts';
import { createWebSearchTool, resolveProvider } from '../src/web_search.ts';

const PAGE = `<!doctype html><html><head><title>Example &amp; Co</title>
<style>body{color:red}</style><script>var leak = "SHOULD NOT APPEAR";</script></head>
<body><h1>Heading</h1><p>First&nbsp;paragraph.</p><p>Second paragraph &mdash; done.</p></body></html>`;

const ENV_VARS = [
  'PI_VIBING_WEB_SEARCH',
  'VIBING_PI_WEB_SEARCH',
  'PI_VIBING_WEB_FETCH_MAX_CHARS',
  'VIBING_PI_WEB_FETCH_MAX_CHARS',
  'PI_VIBING_WEB_FETCH_TIMEOUT_MS',
  'VIBING_PI_WEB_FETCH_TIMEOUT_MS',
  'BRAVE_SEARCH_API_KEY',
  'TAVILY_API_KEY',
  'SEARXNG_URL',
];

let server: Server;
let origin: string;
const redirectTarget = 'https://elsewhere.example/page';

function clearEnv(): void {
  for (const name of ENV_VARS) delete process.env[name];
}

before(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host}`);
    if (url.pathname === '/page') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(PAGE);
    } else if (url.pathname === '/plain') {
      res.writeHead(200, { 'content-type': 'text/plain' }).end('just text');
    } else if (url.pathname === '/long') {
      res.writeHead(200, { 'content-type': 'text/plain' }).end('x'.repeat(5000));
    } else if (url.pathname === '/gone') {
      res.writeHead(404, { 'content-type': 'text/plain' }).end('nope');
    } else if (url.pathname === '/redirect-same') {
      res.writeHead(302, { location: '/page' }).end();
    } else if (url.pathname === '/redirect-away') {
      res.writeHead(302, { location: redirectTarget }).end();
    } else if (url.pathname === '/search') {
      res.writeHead(200, { 'content-type': 'application/json' }).end(
        JSON.stringify({
          results: [
            { title: 'Neovim', url: 'https://neovim.io/doc', content: 'docs' },
            { title: 'Spam', url: 'https://spam.example/x', content: 'spam' },
            { title: 'Sub', url: 'https://www.docs.neovim.io/api', content: 'api' },
          ],
        })
      );
    } else {
      res.writeHead(500).end();
    }
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('no server port');
  origin = `http://127.0.0.1:${address.port}`;
});

after(() => server?.close());
beforeEach(() => {
  clearEnv();
  _clearCache();
});

function fetchPage(path: string, prompt = 'what is this') {
  return webFetchTool.execute('tc-1', { url: `${origin}${path}`, prompt });
}

test('web_fetch returns the page as readable text', async () => {
  const text = (await fetchPage('/page')).content[0].text;
  assert.match(text, /Heading/);
  assert.match(text, /First paragraph\./);
  assert.match(text, /Second paragraph — done\./);
});

test('web_fetch drops script and style bodies before stripping tags', async () => {
  const text = (await fetchPage('/page')).content[0].text;
  assert.doesNotMatch(text, /SHOULD NOT APPEAR/);
  assert.doesNotMatch(text, /color:red/);
});

test('web_fetch keeps the title, so a truncated page still says what it was', async () => {
  const text = (await fetchPage('/page')).content[0].text;
  assert.match(text, /# Example & Co/);
});

test('web_fetch puts the title in the header and not also in the body', async () => {
  const body = (await fetchPage('/page')).content[0].text.split(/^Source: .*$/m)[1];
  assert.doesNotMatch(body, /Example & Co/);
  assert.match(body, /Heading/);
});

test('web_fetch restates the prompt as the extraction task', async () => {
  const text = (await fetchPage('/page', 'find the heading')).content[0].text;
  assert.match(text, /^Extract from this page: find the heading/);
});

test('web_fetch does not upgrade a loopback URL to https', async () => {
  assert.equal((await fetchPage('/plain')).content[0].text.endsWith('just text'), true);
});

test('web_fetch follows a same-host redirect', async () => {
  const text = (await fetchPage('/redirect-same')).content[0].text;
  assert.match(text, /Heading/);
});

test('web_fetch reports a cross-host redirect instead of following it', async () => {
  const text = (await fetchPage('/redirect-away')).content[0].text;
  assert.match(text, /redirects to a different host/);
  assert.match(text, /elsewhere\.example/);
});

test('web_fetch truncates a long page and says it did', async () => {
  process.env.PI_VIBING_WEB_FETCH_MAX_CHARS = '100';
  const text = (await fetchPage('/long')).content[0].text;
  assert.match(text, /\[truncated: \d+ more characters\]/);
});

test('web_fetch surfaces an HTTP error as a failed tool result', async () => {
  await assert.rejects(() => fetchPage('/gone'), /HTTP 404/);
});

test('web_fetch serves a repeated URL from its cache', async () => {
  assert.equal((await fetchPage('/page')).details.cached, false);
  assert.equal((await fetchPage('/page')).details.cached, true);
});

test('html_to_text leaves an out-of-range numeric entity alone instead of throwing', () => {
  assert.doesNotThrow(() => htmlToText('<p>&#1114112;</p>'));
  assert.match(htmlToText('<p>&#1114112;</p>'), /&#1114112;/);
});

test('web fetch limits fall back to the vibing.nvim names', () => {
  process.env.VIBING_PI_WEB_FETCH_MAX_CHARS = '1234';
  process.env.VIBING_PI_WEB_FETCH_TIMEOUT_MS = '4321';
  assert.equal(webFetchMaxChars(), 1234);
  assert.equal(webFetchTimeoutMs(), 4321);
});

test('package-owned web fetch limits win over the legacy names', () => {
  process.env.VIBING_PI_WEB_FETCH_MAX_CHARS = '1234';
  process.env.VIBING_PI_WEB_FETCH_TIMEOUT_MS = '4321';
  process.env.PI_VIBING_WEB_FETCH_MAX_CHARS = '50';
  process.env.PI_VIBING_WEB_FETCH_TIMEOUT_MS = '60';
  assert.equal(webFetchMaxChars(), 50);
  assert.equal(webFetchTimeoutMs(), 60);
});

test('web fetch limits ignore invalid values', () => {
  process.env.PI_VIBING_WEB_FETCH_MAX_CHARS = 'nope';
  process.env.PI_VIBING_WEB_FETCH_TIMEOUT_MS = '-1';
  assert.equal(webFetchMaxChars(), 50 * 1024);
  assert.equal(webFetchTimeoutMs(), 30_000);
});

test('web_search is not registered when no provider is configured', () => {
  assert.equal(resolveProvider(), undefined);
});

test('web_search picks up whichever credential is present', () => {
  process.env.SEARXNG_URL = origin;
  assert.equal(resolveProvider(), 'searxng');
});

test('web_search prefers Brave in auto mode', () => {
  process.env.BRAVE_SEARCH_API_KEY = 'key';
  process.env.TAVILY_API_KEY = 'key';
  process.env.SEARXNG_URL = origin;
  assert.equal(resolveProvider(), 'brave');
});

test('web_search stays unregistered when the named provider has no credential', () => {
  process.env.PI_VIBING_WEB_SEARCH = 'brave';
  assert.equal(resolveProvider(), undefined);
});

test('web_search honours off even with a credential set', () => {
  process.env.PI_VIBING_WEB_SEARCH = 'off';
  process.env.SEARXNG_URL = origin;
  assert.equal(resolveProvider(), undefined);
});

test('web_search mode falls back to VIBING_PI_WEB_SEARCH', () => {
  process.env.VIBING_PI_WEB_SEARCH = 'searxng';
  process.env.SEARXNG_URL = origin;
  assert.equal(resolveProvider(), 'searxng');
});

test('package-owned web_search mode wins over the legacy name', () => {
  process.env.VIBING_PI_WEB_SEARCH = 'auto';
  process.env.PI_VIBING_WEB_SEARCH = 'off';
  process.env.SEARXNG_URL = origin;
  assert.equal(resolveProvider(), undefined);
});

test('web_search returns ranked results with title, URL and snippet', async () => {
  process.env.SEARXNG_URL = origin;
  const tool = createWebSearchTool('searxng');
  const result = await tool.execute('tc-1', { query: 'neovim' });
  assert.equal(result.details.count, 3);
  assert.match(result.content[0].text, /1\. Neovim\n {3}https:\/\/neovim\.io\/doc\n {3}docs/);
});

test('web_search applies allowed_domains to subdomains and ignores a www prefix', async () => {
  process.env.SEARXNG_URL = origin;
  const tool = createWebSearchTool('searxng');
  const result = await tool.execute('tc-1', { query: 'neovim', allowed_domains: ['neovim.io'] });
  assert.equal(result.details.count, 2);
  assert.doesNotMatch(result.content[0].text, /spam\.example/);
});

test('web_search applies blocked_domains', async () => {
  process.env.SEARXNG_URL = origin;
  const tool = createWebSearchTool('searxng');
  const result = await tool.execute('tc-1', {
    query: 'neovim',
    blocked_domains: ['spam.example'],
  });
  assert.equal(result.details.count, 2);
  assert.doesNotMatch(result.content[0].text, /spam\.example/);
});

test('web_search says so rather than returning nothing when everything is filtered out', async () => {
  process.env.SEARXNG_URL = origin;
  const tool = createWebSearchTool('searxng');
  const result = await tool.execute('tc-1', {
    query: 'neovim',
    allowed_domains: ['nowhere.test'],
  });
  assert.match(result.content[0].text, /No results for "neovim"/);
});
