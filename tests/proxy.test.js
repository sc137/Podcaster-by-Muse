import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  validateProxyTemplate, buildProxyUrl, isProxyConfigured, fetchFeedText,
} from '../util.js';
import worker from '../examples/cloudflare-worker.js';

// Bring-your-own CORS proxy: direct fetch first, user's proxy only on
// network/CORS/timeout failure. The template may contain a secret, so
// it is device-only and excluded from backups.

const TEMPLATE = 'https://my-proxy.example.workers.dev/s3cret/?url={url}';
const FEED = 'https://twit.memberfulcontent.com/abc?auth=tok en';

test('validateProxyTemplate accepts https templates with {url}', () => {
  assert.deepEqual(validateProxyTemplate(TEMPLATE), { ok: true, template: TEMPLATE });
  assert.deepEqual(validateProxyTemplate(`  ${TEMPLATE}  `), { ok: true, template: TEMPLATE });
  assert.equal(isProxyConfigured(TEMPLATE), true);
  assert.equal(isProxyConfigured(''), false);
});

test('validateProxyTemplate rejects missing placeholder, http, userinfo', () => {
  for (const bad of [
    '',
    '   ',
    'https://my-proxy.example.workers.dev/?url=',
    'http://my-proxy.example.workers.dev/?url={url}',
    'https://user:pass@my-proxy.example.workers.dev/?url={url}',
    'not a url {url}',
    '{url}',
  ]) {
    const result = validateProxyTemplate(bad);
    assert.equal(result.ok, false, bad);
    assert.ok(result.error.length > 0);
    // Error copy must never echo the (possibly secret-bearing) input.
    if (bad.trim()) assert.ok(!result.error.includes('s3cret'));
  }
  // Plain HTTP is fine for a local development proxy only.
  assert.equal(validateProxyTemplate('http://localhost:8787/?url={url}').ok, true);
  assert.equal(validateProxyTemplate('http://127.0.0.1:8787/?url={url}').ok, true);
  assert.equal(validateProxyTemplate('http://192.168.1.10:8787/?url={url}').ok, false);
});

test('buildProxyUrl URI-encodes the feed URL into every placeholder', () => {
  assert.equal(
    buildProxyUrl(TEMPLATE, FEED),
    `https://my-proxy.example.workers.dev/s3cret/?url=${encodeURIComponent(FEED)}`,
  );
  assert.equal(buildProxyUrl('{url}|{url}', 'a b'), 'a%20b|a%20b');
});

function stubFetch(handlers) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url: String(url), options });
    const handler = handlers[calls.length - 1];
    if (!handler) throw new Error(`unexpected fetch #${calls.length}: ${url}`);
    return handler(url, options);
  };
  return { calls, fetchImpl };
}
const okText = (text) => async () => ({ ok: true, status: 200, text: async () => text });
const httpError = (status) => async () => ({ ok: false, status, text: async () => '' });
const networkError = () => async () => { throw new TypeError('Failed to fetch'); };

test('fetchFeedText returns direct result without touching the proxy', async () => {
  const { calls, fetchImpl } = stubFetch([okText('<rss/>')]);
  const result = await fetchFeedText(FEED, { proxyTemplate: TEMPLATE, fetchImpl });
  assert.deepEqual(result, { text: '<rss/>', viaProxy: false });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, FEED);
  assert.equal(calls[0].options.cache, 'no-store');
  assert.equal(calls[0].options.credentials, 'omit');
});

test('fetchFeedText falls back to proxy only on network/CORS failure', async () => {
  const { calls, fetchImpl } = stubFetch([networkError(), okText('<rss>proxied</rss>')]);
  const result = await fetchFeedText(FEED, { proxyTemplate: TEMPLATE, fetchImpl });
  assert.deepEqual(result, { text: '<rss>proxied</rss>', viaProxy: true });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].url, buildProxyUrl(TEMPLATE, FEED));
});

test('fetchFeedText does not proxy after an HTTP response from the host', async () => {
  const { calls, fetchImpl } = stubFetch([httpError(404)]);
  await assert.rejects(
    fetchFeedText(FEED, { proxyTemplate: TEMPLATE, fetchImpl }),
    (e) => e.kind === 'http' && e.status === 404 && e.viaProxy === false,
  );
  assert.equal(calls.length, 1);
});

test('fetchFeedText without a proxy rethrows the direct failure', async () => {
  const { calls, fetchImpl } = stubFetch([networkError()]);
  await assert.rejects(
    fetchFeedText(FEED, { fetchImpl }),
    (e) => e.kind === 'cors' && /could not be read directly/.test(e.message),
  );
  assert.equal(calls.length, 1);
});

test('fetchFeedText distinguishes direct vs proxy failure', async () => {
  const { fetchImpl } = stubFetch([networkError(), httpError(401)]);
  await assert.rejects(
    fetchFeedText(FEED, { proxyTemplate: TEMPLATE, fetchImpl }),
    (e) => e.kind === 'proxy'
      && e.directError?.kind === 'cors'
      && e.proxyError?.status === 401
      && /Direct feed fetch failed/.test(e.message)
      && /Your feed proxy also failed/.test(e.message),
  );
});

test('fetchFeedText proxyOnly proves the proxy path (Settings Test)', async () => {
  const { calls, fetchImpl } = stubFetch([okText('<rss/>')]);
  const result = await fetchFeedText('https://example.com/feed.xml', {
    proxyTemplate: TEMPLATE, proxyOnly: true, fetchImpl,
  });
  assert.equal(result.viaProxy, true);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].url.startsWith('https://my-proxy.example.workers.dev/'));
  await assert.rejects(
    fetchFeedText('https://example.com/feed.xml', { proxyTemplate: 'bad', proxyOnly: true, fetchImpl }),
    (e) => e.kind === 'proxy-config',
  );
});

const app = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
const sw = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');

test('proxy template is excluded from JSON backup export and import', () => {
  assert.match(app, /const \{ piApiKey, piApiSecret, feedProxyUrl, \.\.\.safeSettings \} = settings;/);
  assert.match(app, /const \{ piApiKey, piApiSecret, feedProxyUrl, \.\.\.restoredSettings \} = backup\.settings;/);
  assert.match(app, /feedProxyUrl: '', onboarded: false/); // clear-data reset
});

test('Settings Advanced has masked proxy field with save/test/clear', () => {
  const settings = app.slice(app.indexOf('function settingsView()'));
  assert.match(settings, /Feed proxy · <span class="muted">\$\{proxyConfigured\(\) \? 'configured' : 'not set'\}/);
  assert.match(settings, /<label for="feedProxyUrlInput">Feed proxy URL \(optional\)<\/label>/);
  assert.match(settings, /<input type="password" id="feedProxyUrlInput"/);
  assert.match(settings, /data-action="toggle-proxy-visibility"/);
  assert.match(settings, /data-action="save-proxy"/);
  assert.match(settings, /data-action="test-proxy"/);
  assert.match(settings, /data-action="clear-proxy"/);
  assert.match(app, /case 'save-proxy':/);
  assert.match(app, /case 'test-proxy':/);
  assert.match(app, /proxyOnly: true/);
  assert.match(app, /case 'clear-proxy':/);
});

test('private-feed error points at the Advanced proxy option', () => {
  assert.match(app, /add your own feed proxy in Settings → Advanced/);
  assert.match(app, /Your feed proxy was tried after the direct fetch failed/);
  assert.doesNotMatch(app, /future browser-extension\/proxy option/);
});

test('service worker mirrors proxy template and uses direct-then-proxy', () => {
  assert.match(app, /store\.put\(settings\.feedProxyUrl \|\| '', 'feedProxyUrl'\)/);
  assert.match(sw, /kvGet\('feedProxyUrl'\)/);
  assert.match(sw, /fetchFeedText\(sub\.feedUrl, feedProxyUrl\)/);
  assert.match(sw, /function validProxyTemplate\(template\)/);
  // Private feeds still never get an Apple substitution.
  assert.match(sw, /if \(!sub\.itunesId \|\| isPrivateFeedUrl\(sub\.feedUrl\)\) return null;/);
});

test('README documents proxy setup and security without the featured show', () => {
  assert.match(readme, /### Your own feed proxy \(Advanced, optional\)/);
  assert.match(readme, /PROXY_SECRET/);
  assert.match(readme, /Direct first, always/);
  assert.match(readme, /examples\/cloudflare-worker\.js/);
  assert.doesNotMatch(readme, /Beyond the Headlines/);
});

// ---- sample Cloudflare Worker -------------------------------------------

const ENV = { PROXY_SECRET: 's3cret' };
const proxyRequest = (target, { secret = 's3cret', headers = {}, method = 'GET' } = {}) => new Request(
  `https://proxy.example.workers.dev/${secret}/?url=${encodeURIComponent(target)}`,
  { method, headers: { Origin: 'https://sc137.github.io', ...headers } },
);

test('worker requires the shared secret and only proxies GET', async () => {
  const noSecret = await worker.fetch(
    new Request(`https://proxy.example.workers.dev/?url=${encodeURIComponent('https://twit.memberfulcontent.com/x')}`),
    ENV,
  );
  assert.equal(noSecret.status, 401);
  const wrong = await worker.fetch(proxyRequest('https://twit.memberfulcontent.com/x', { secret: 'nope12' }), ENV);
  assert.equal(wrong.status, 401);
  const post = await worker.fetch(proxyRequest('https://twit.memberfulcontent.com/x', { method: 'POST' }), ENV);
  assert.equal(post.status, 405);
  const unconfigured = await worker.fetch(proxyRequest('https://twit.memberfulcontent.com/x'), {});
  assert.equal(unconfigured.status, 500);
});

test('worker enforces the host allowlist and HTTPS upstream', async () => {
  for (const target of [
    'https://evil.example.com/feed.xml',
    'http://twit.memberfulcontent.com/feed.xml',
    'https://127.0.0.1/feed.xml',
    'not a url',
  ]) {
    const res = await worker.fetch(proxyRequest(target), ENV);
    assert.equal(res.status, 400, target);
  }
});

test('worker forwards no cookies/auth and adds CORS + no-store', async () => {
  const originalFetch = globalThis.fetch;
  let seen = null;
  globalThis.fetch = async (url, options) => {
    seen = { url: String(url), options };
    return new Response('<rss><channel/></rss>', {
      status: 200,
      headers: { 'Content-Type': 'application/rss+xml', 'Set-Cookie': 'session=abc' },
    });
  };
  try {
    const res = await worker.fetch(proxyRequest('https://twit.memberfulcontent.com/abc?auth=tok', {
      headers: { Cookie: 'session=xyz', Authorization: 'Bearer nope', Referer: 'https://sc137.github.io/' },
    }), ENV);
    assert.equal(res.status, 200);
    assert.equal(await res.text(), '<rss><channel/></rss>');
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), 'https://sc137.github.io');
    assert.equal(res.headers.get('Cache-Control'), 'no-store');
    assert.equal(res.headers.get('Set-Cookie'), null);
    assert.equal(seen.url, 'https://twit.memberfulcontent.com/abc?auth=tok');
    assert.equal(seen.options.headers.Cookie, undefined);
    assert.equal(seen.options.headers.Authorization, undefined);
    assert.equal(seen.options.headers.Referer, undefined);
    assert.equal(seen.options.redirect, 'manual');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('worker accepts X-Proxy-Key header as an alternative to secret path', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('<rss/>', { status: 200 });
  try {
    const res = await worker.fetch(new Request(
      `https://proxy.example.workers.dev/?url=${encodeURIComponent('https://twit.memberfulcontent.com/abc')}`,
      { headers: { 'X-Proxy-Key': 's3cret', Origin: 'https://sc137.github.io' } },
    ), ENV);
    assert.equal(res.status, 200);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('worker upstream fetch uses maximally compatible options', async () => {
  const originalFetch = globalThis.fetch;
  let seen = null;
  globalThis.fetch = async (url, options) => {
    seen = { url, options };
    return new Response('<rss/>', { status: 200 });
  };
  try {
    const res = await worker.fetch(proxyRequest('https://sc137.github.io/feed.xml'), ENV);
    assert.equal(res.status, 200);
    assert.equal(typeof seen.url, 'string');
    assert.equal(seen.options.cache, undefined);
    assert.equal(seen.options.cf, undefined);
    assert.equal(seen.options.headers['User-Agent'], undefined);
    assert.equal(seen.options.redirect, 'manual');
    assert.ok(seen.options.signal instanceof AbortSignal);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('worker 502 carries scrubbed diagnostic detail, no URL or secret', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new TypeError('fetch failed for https://twit.memberfulcontent.com/abc?auth=tok123');
  };
  try {
    const res = await worker.fetch(proxyRequest('https://twit.memberfulcontent.com/abc?auth=tok123'), ENV);
    assert.equal(res.status, 502);
    const body = await res.json();
    assert.match(body.error, /Upstream feed could not be fetched/);
    assert.match(body.detail, /TypeError/);
    assert.doesNotMatch(body.detail, /memberfulcontent|tok123|s3cret|https?:/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
