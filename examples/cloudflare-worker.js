// Podcaster feed proxy — sample Cloudflare Worker.
//
// Purpose: let Podcaster (a browser PWA) read RSS feeds whose hosts
// do not send CORS headers, especially private/member feeds. You run
// this on your own Cloudflare account; Podcaster tries the feed
// directly first and uses this proxy only when the direct fetch
// fails, so private feed addresses transit your Worker only when
// needed.
//
// Setup (free tier is plenty for personal use):
//   1. Cloudflare dashboard -> Workers & Pages -> Create -> Worker.
//   2. Paste this file as the Worker code and deploy.
//   3. Worker -> Settings -> Variables and Secrets: add a secret
//      named PROXY_SECRET with a long random value. Optionally add
//      ALLOWED_ORIGIN (defaults to https://sc137.github.io; set it
//      to your Podcaster origin if you self-host).
//   4. Optional: narrow ALLOWED_HOSTS below to specific feed hosts.
//      By default it is empty, which allows any public HTTPS host —
//      the secret is the gate. Narrow it if you only use a few hosts.
//   5. In Podcaster: Settings -> Advanced -> Feed proxy URL, paste
//        https://YOUR-WORKER.YOUR-SUBDOMAIN.workers.dev/PROXY_SECRET/?url={url}
//      replacing PROXY_SECRET with the secret value, then Test + Save.
//
// Security model:
//   - A shared secret is REQUIRED (secret path segment, as above, or
//     an X-Proxy-Key header for other clients). Without it the Worker
//     refuses every request, so it cannot become an open proxy.
//   - Only GET is proxied, only over HTTPS, and only to public hosts:
//     local/private addresses are always refused. By default any
//     public HTTPS host is allowed (the secret is the gate); fill in
//     ALLOWED_HOSTS to narrow that to specific hosts. Redirects are
//     followed manually and re-checked against the same rules.
//   - Cookies, Authorization, Referer, and Origin from the client are
//     never forwarded. Responses forward only status, body, and
//     Content-Type, with Cache-Control: no-store (private feeds must
//     not be cached by intermediaries).
//   - The target URL is never logged by this code. Note Cloudflare
//     itself processes the request; whoever holds your proxy URL
//     (including its secret) can fetch public HTTPS feeds through it
//     (or only ALLOWED_HOSTS, if you narrowed it), so treat the
//     template you paste into Podcaster as a credential and rotate
//     PROXY_SECRET if it leaks.
//
// Free-tier note: Cloudflare Workers' free plan includes a generous
// daily request allowance; a personal podcast player uses a tiny
// fraction of it. Check current limits in your Cloudflare dashboard.

// Optional narrowing of the feed hosts this proxy may fetch.
// Empty (the default) allows any public HTTPS host — the shared
// secret is the gate, and local/private addresses are always
// refused. To restrict it, list exact hosts, or ".example.com" to
// allow a domain and its subdomains, for example:
//   '.memberfulcontent.com', // Club TWiT / Memberful private feeds
//   'sc137.github.io', // Podcaster proxy test feed
// If you narrow it, include every host you need (including the test
// feed host above, or "Test feed proxy" will fail) — a public feed
// whose host is not listed will be refused with HTTP 400 and
// Podcaster will fall back to a directory listing without full
// show notes.
const ALLOWED_HOSTS = [];

const MAX_REDIRECTS = 3;
const MAX_CONTENT_LENGTH = 20_000_000; // refuse absurdly large "feeds"
const UPSTREAM_TIMEOUT_MS = 15_000;

function corsHeaders(env, request) {
  const allowedOrigin = env.ALLOWED_ORIGIN || 'https://sc137.github.io';
  const origin = request.headers.get('Origin') || '';
  // Reflect only the configured origin (or '*' if you deliberately
  // set ALLOWED_ORIGIN="*" — not recommended; the secret is then the
  // only thing between the internet and your proxy).
  const acao = allowedOrigin === '*' ? '*' : (origin === allowedOrigin ? origin : allowedOrigin);
  return {
    'Access-Control-Allow-Origin': acao,
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Accept, X-Proxy-Key',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

function jsonError(env, request, status, message, detail) {
  const body = detail ? { error: message, detail } : { error: message };
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders(env, request),
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

// Safe diagnostic for upstream failures: error class + message with
// any URL (which may carry a private-feed token) scrubbed out.
function safeErrorDetail(err) {
  const name = (err && err.name) || 'Error';
  const raw = String((err && err.message) || err || '');
  const scrubbed = raw
    .replace(/https?:\/\/\S+/gi, '[url]')
    .replace(/\b[\w-]+\.[\w.-]+\.[a-z]{2,}\b/gi, '[host]')
    .slice(0, 160);
  return scrubbed ? `${name}: ${scrubbed}` : name;
}

// Length-aware constant-time-ish comparison for the shared secret.
function secretMatches(candidate, secret) {
  if (!candidate || !secret || candidate.length !== secret.length) return false;
  let diff = 0;
  for (let i = 0; i < secret.length; i += 1) {
    diff |= candidate.charCodeAt(i) ^ secret.charCodeAt(i);
  }
  return diff === 0;
}

function isPrivateHostname(hostname) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return true;
  if (host === '::1' || host.startsWith('fe80:') || /^f[cd][0-9a-f]{2}:/.test(host)) return true;
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!v4) return false;
  const [a, b] = [Number(v4[1]), Number(v4[2])];
  return a === 10 || a === 127 || a === 0
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 169 && b === 254);
}

function hostAllowed(hostname) {
  const host = hostname.toLowerCase();
  if (isPrivateHostname(host)) return false;
  // Empty allowlist = any public HTTPS host (secret is the gate).
  if (!ALLOWED_HOSTS.length) return true;
  return ALLOWED_HOSTS.some((entry) => {
    const rule = entry.toLowerCase();
    return rule.startsWith('.')
      ? host === rule.slice(1) || host.endsWith(rule)
      : host === rule;
  });
}

function parseTarget(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  if (!hostAllowed(url.hostname)) return null;
  return url;
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(env, request) });
    }
    if (request.method !== 'GET') {
      return jsonError(env, request, 405, 'Only GET is supported.');
    }
    if (!env.PROXY_SECRET) {
      return jsonError(env, request, 500, 'Proxy is not configured (missing PROXY_SECRET).');
    }

    const requestUrl = new URL(request.url);
    const segments = requestUrl.pathname.split('/').filter(Boolean).map((segment) => {
      try { return decodeURIComponent(segment); } catch { return segment; }
    });
    const headerKey = request.headers.get('X-Proxy-Key') || '';
    const pathKey = segments[0] || '';
    if (!secretMatches(headerKey, env.PROXY_SECRET) && !secretMatches(pathKey, env.PROXY_SECRET)) {
      return jsonError(env, request, 401, 'Unauthorized.');
    }

    let target = parseTarget(requestUrl.searchParams.get('url') || '');
    if (!target) {
      return jsonError(env, request, 400, 'Missing or disallowed url parameter.');
    }

    // Forward only Accept. Never forward Cookie/Authorization/
    // Referer/Origin: the feed URL itself carries any credential it
    // needs, and nothing else about the client should leak upstream.
    const upstreamHeaders = {
      Accept: request.headers.get('Accept') || 'application/rss+xml, application/xml, text/xml, */*',
    };

    let upstream = null;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      try {
        // Maximally compatible fetch: plain string URL, no cache/cf
        // options, no custom User-Agent. (An earlier version passed
        // a URL object plus cache/cf options and a custom UA, and
        // upstream fetches failed with 502 in the Workers runtime.)
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
        try {
          upstream = await fetch(target.toString(), {
            method: 'GET',
            headers: upstreamHeaders,
            redirect: 'manual',
            signal: controller.signal,
          });
        } finally {
          clearTimeout(timer);
        }
      } catch (err) {
        return jsonError(env, request, 502, 'Upstream feed could not be fetched.', safeErrorDetail(err));
      }
      if (![301, 302, 303, 307, 308].includes(upstream.status)) break;
      const location = upstream.headers.get('Location');
      if (!location || hop === MAX_REDIRECTS) break;
      // Redirect targets must pass the same rules (public HTTPS, plus
      // ALLOWED_HOSTS when narrowed); add CDN hosts to ALLOWED_HOSTS
      // if you narrowed it and your feed legitimately redirects there.
      const next = parseTarget(new URL(location, target).toString());
      if (!next) return jsonError(env, request, 400, 'Upstream redirect to a disallowed host.');
      target = next;
    }

    const contentLength = Number(upstream.headers.get('Content-Length') || 0);
    if (contentLength > MAX_CONTENT_LENGTH) {
      return jsonError(env, request, 502, 'Upstream response is too large for a feed.', `Content-Length ${contentLength} exceeds ${MAX_CONTENT_LENGTH}.`);
    }

    const headers = {
      ...corsHeaders(env, request),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Podcaster-Proxy': '1',
    };
    const contentType = upstream.headers.get('Content-Type');
    if (contentType) headers['Content-Type'] = contentType;

    return new Response(upstream.body, { status: upstream.status, headers });
  },
};
