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
  assert.match(readme, /any public HTTPS feed host/);
  assert.match(readme, /narrow `ALLOWED_HOSTS`/);
  assert.match(readme, /re-paste the current/);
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

test('worker defaults to any public HTTPS host, secret still required', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('<rss/>', { status: 200 });
  try {
    // Arbitrary public hosts (not just Memberful/test) are allowed.
    for (const target of [
      'https://feeds.example.com/feed.xml',
      'https://twit.memberfulcontent.com/feed.xml',
      'https://sc137.github.io/feed.xml',
    ]) {
      const res = await worker.fetch(proxyRequest(target), ENV);
      assert.equal(res.status, 200, target);
    }
    // ...but only with the secret.
    const noSecret = await worker.fetch(
      proxyRequest('https://feeds.example.com/feed.xml', { secret: 'nope12' }), ENV,
    );
    assert.equal(noSecret.status, 401);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('worker still refuses non-HTTPS and private/local hosts by default', async () => {
  for (const target of [
    'http://feeds.example.com/feed.xml',
    'https://127.0.0.1/feed.xml',
    'https://10.0.0.5/feed.xml',
    'https://172.16.0.5/feed.xml',
    'https://192.168.1.10/feed.xml',
    'https://169.254.1.1/feed.xml',
    'https://localhost/feed.xml',
    'https://nas.local/feed.xml',
    'https://[::1]/feed.xml',
    'not a url',
  ]) {
    const res = await worker.fetch(proxyRequest(target), ENV);
    assert.equal(res.status, 400, target);
  }
});

test('worker ALLOWED_HOSTS narrowing restricts hosts when filled in', async () => {
  // Load a copy of the sample with a narrowed allowlist, as a user
  // who edited it would deploy.
  const source = readFileSync(new URL('../examples/cloudflare-worker.js', import.meta.url), 'utf8');
  assert.match(source, /const ALLOWED_HOSTS = \[\];/);
  const narrowed = source.replace(
    'const ALLOWED_HOSTS = [];',
    "const ALLOWED_HOSTS = ['.memberfulcontent.com', 'sc137.github.io'];",
  );
  const mod = await import(`data:text/javascript;base64,${Buffer.from(narrowed).toString('base64')}`);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('<rss/>', { status: 200 });
  try {
    assert.equal((await mod.default.fetch(proxyRequest('https://twit.memberfulcontent.com/x'), ENV)).status, 200);
    assert.equal((await mod.default.fetch(proxyRequest('https://sc137.github.io/feed.xml'), ENV)).status, 200);
    const refused = await mod.default.fetch(proxyRequest('https://feeds.example.com/feed.xml'), ENV);
    assert.equal(refused.status, 400);
    // Private hosts stay refused even if listed would not help: the
    // private check runs before the allowlist.
    assert.equal((await mod.default.fetch(proxyRequest('https://127.0.0.1/feed.xml'), ENV)).status, 400);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('worker redirect targets re-checked: public ok, private refused', async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (url) => (String(url).includes('feeds.example.com')
      ? new Response(null, { status: 302, headers: { Location: 'https://cdn.example.net/feed.xml' } })
      : new Response('<rss/>', { status: 200 }));
    const ok = await worker.fetch(proxyRequest('https://feeds.example.com/feed.xml'), ENV);
    assert.equal(ok.status, 200);
    globalThis.fetch = async () => new Response(null, {
      status: 302, headers: { Location: 'https://127.0.0.1/feed.xml' },
    });
    const refused = await worker.fetch(proxyRequest('https://feeds.example.com/feed.xml'), ENV);
    assert.equal(refused.status, 400);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('proxy-refused fallback notices say the proxy was tried', () => {
  // Helper keyed on fetchFeedText's kind 'proxy', surfacing the
  // worker error detail and pointing at allowlist/logs.
  assert.match(app, /function proxyTriedNote\(rssError\)/);
  assert.match(app, /rssError\?\.kind !== 'proxy'/);
  assert.match(app, /Your feed proxy was tried but could not fetch it either/);
  assert.match(app, /Check your worker's host allowlist and logs/);
  // Used on the show page and in both episode-notes branches.
  assert.equal((app.match(/proxyTriedNote\(/g) || []).length, 4); // def + 3 uses
  // No CORS jargon in the new copy.
  const helper = app.slice(app.indexOf('function proxyTriedNote'), app.indexOf('const episodeCache'));
  assert.doesNotMatch(helper, /CORS/);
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
