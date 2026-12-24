// robot.js — Podcast Robot MCP client (keyless default data source).
// Pure mappers + a small client factory; shared by the PWA (browser) and
// Node tests. No DOM.
//
// Podcast Robot (https://podcastindexrobot.com/mcp) is an MCP server over
// Podcast Index data. It needs no account and no API key, which is why it
// is this app's default source for search, trending, show metadata and
// episode lists. The user's own Podcast Index key (podcastindex.js) and
// the Apple Podcasts directory (apple.js) are fallbacks behind it.
//
// Browser access is per-origin: the server validates the Origin header
// (MCP spec) against an allow-list. https://sc137.github.io was added to
// that list on 2026-12-23 (verified live: initialize / tools/list /
// tools/call return 200 with CORS headers from that Origin; other origins
// get HTTP 403). Caveats that follow from that:
//   - Moving this app to a different domain breaks Robot calls (403)
//     until the new origin is allow-listed; ask via info@podcastindex.org
//     with the origin and a line about the app (per the server's own 403
//     message). Localhost development origins are likewise not listed,
//     so local runs fall through to the PI-key / Apple fallbacks.
//   - Availability and rate limits are the operator's call. The service
//     advertises a fair-use limit of ~60 calls/minute; this client
//     serializes calls and throttles to about one per second.
//
// Protocol details verified live 2026-12-23:
//   - Stateless: tools/call works without a prior initialize, and the
//     server issues no Mcp-Session-Id. This client therefore calls tools
//     directly, but captures and echoes a session id if one is ever
//     issued, and performs initialize + notifications/initialized and
//     retries once if the server ever demands a session.
//   - Responses are plain JSON (Content-Type: application/json) with the
//     parsed payload in result.structuredContent (mirrored as JSON text
//     in result.content[0].text). SSE-framed responses are also parsed
//     defensively, since streamable-HTTP servers may switch framing.
//   - Tool-level errors arrive as structuredContent.error (with a `kind`
//     such as "input" for unknown feeds), not as JSON-RPC errors.
//   - Feed/episode objects already use app-like field names (feedId,
//     feedUrl, published, durationSec, audioUrl, ...). Descriptions are
//     truncated by the server (episodes: ~240 chars, or ~1200 with
//     full_text), so RSS remains the source for full show notes.

export const ROBOT_ENDPOINT = 'https://podcastindexrobot.com/mcp';
export const ROBOT_PROTOCOL_VERSION = '2025-03-26';

function stripTags(html) {
  return String(html || '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function mapFunding(funding) {
  if (funding && typeof funding === 'object' && funding.url) {
    return { url: String(funding.url), message: funding.message ? String(funding.message) : '' };
  }
  return null;
}

function mapPersons(persons) {
  if (!Array.isArray(persons)) return [];
  return persons
    .map((p) => {
      if (!p || typeof p !== 'object' || !p.name) return null;
      return {
        name: String(p.name),
        role: p.role ? String(p.role) : '',
        href: p.href ? String(p.href) : '',
        img: p.img ? String(p.img) : '',
      };
    })
    .filter(Boolean);
}

/** Map one Podcast Robot feed object into the app's show shape. */
export function mapRobotFeed(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const itunesId = Number(raw.itunesId);
  const episodeCount = Number(raw.episodeCount);
  return {
    feedId: raw.feedId ?? null,
    podcastGuid: raw.podcastGuid || '',
    title: raw.title || 'Untitled show',
    author: raw.author || '',
    feedUrl: raw.feedUrl || '',
    link: raw.link || '',
    description: stripTags(raw.description || ''),
    image: raw.image || '',
    language: raw.language || '',
    categories: Array.isArray(raw.categories) ? raw.categories.map(String).filter(Boolean) : [],
    episodeCount: Number.isFinite(episodeCount) && raw.episodeCount != null ? episodeCount : null,
    newestEpisode: raw.newestEpisode || '',
    itunesId: Number.isFinite(itunesId) && itunesId > 0 ? itunesId : null,
    explicit: raw.explicit === true,
    funding: mapFunding(raw.funding),
  };
}

/**
 * Map one Podcast Robot episode object into the app's episode shape.
 * Returns null when there is no playable audio URL.
 */
export function mapRobotEpisode(raw, show) {
  if (!raw || typeof raw !== 'object') return null;
  const audioUrl = raw.audioUrl || '';
  if (!audioUrl) return null;
  const duration = Number(raw.durationSec);
  const episodeNumber = Number(raw.episodeNumber);
  return {
    episodeId: raw.episodeId ?? null,
    guid: raw.guid || '',
    title: raw.title || 'Untitled episode',
    feedUrl: raw.feedUrl || show?.feedUrl || '',
    published: raw.published || '',
    durationSec: Number.isFinite(duration) && duration > 0 ? Math.round(duration) : null,
    description: stripTags(raw.description || ''),
    audioUrl,
    audioType: raw.audioType || '',
    link: raw.link || '',
    image: raw.image || show?.image || '',
    episodeNumber: Number.isFinite(episodeNumber) && episodeNumber > 0 ? episodeNumber : null,
    persons: mapPersons(raw.persons),
    source: 'robot',
  };
}

/**
 * Map one Podcast Robot live_now item into the app's live-episode shape
 * (episode-like, so the existing player can play it; `live: true` marks
 * it as a stream: no duration, no resume position, no download).
 * Shape verified live 2026-12-24: { episodeId, guid, title, feedId,
 * feedTitle, feedItunesId?, published, audioUrl, audioType, image,
 * open: { universal, podcastindex } } inside { count, live: [...] }.
 * audioType is a mix of audio/mpeg and application/x-mpegURL (HLS).
 * Returns null when there is no playable stream URL.
 */
export function mapRobotLiveItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const audioUrl = raw.audioUrl || '';
  if (!audioUrl) return null;
  const itunesId = Number(raw.feedItunesId ?? raw.itunesId);
  return {
    episodeId: raw.episodeId ?? null,
    guid: raw.guid || '',
    title: raw.title || 'Live show',
    feedId: raw.feedId ?? null,
    feedTitle: raw.feedTitle || '',
    feedUrl: raw.feedUrl || '',
    published: raw.published || raw.start || '',
    start: raw.start || raw.published || '',
    durationSec: null,
    description: stripTags(raw.description || ''),
    audioUrl,
    audioType: raw.audioType || '',
    link: raw.link || '',
    image: raw.image || '',
    itunesId: Number.isFinite(itunesId) && itunesId > 0 ? itunesId : null,
    openUrl: raw.open?.universal || '',
    podcastIndexUrl: raw.open?.podcastindex || '',
    persons: [],
    live: true,
    source: 'robot-live',
  };
}

/**
 * Dedupe mapped live items, keeping the first occurrence and order.
 * Verified live 2026-12-24: live_now repeats a show with distinct
 * episodeId/guid per entry but the same feedId, title and stream URL
 * (e.g. one test feed appeared 4x). An item is a duplicate when ANY
 * identity key repeats: episodeId, guid, feedId, normalized
 * title+feedTitle, or audioUrl. A show live once appears once.
 */
/**
 * Narrow automated-test-stream filter. Patterns from live_now probed
 * 2026-12-24: feed "Testing the Podhome App" repeatedly streaming
 * "Automatic test: live garden show" from a prerecorded-test URL.
 * Deliberately NOT a broad "test" match: legit shows/episodes about
 * testing are kept.
 */
export function isAutomatedTestStream(item) {
  if (!item) return false;
  return /^\s*automatic test\b/i.test(item.title || '')
    || /^testing the podhome\b/i.test((item.feedTitle || '').trim())
    || /linux-prerecorded-test/i.test(item.audioUrl || '');
}

export function dedupeLiveItems(items) {
  const seen = new Set();
  const out = [];
  const norm = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
  for (const item of items || []) {
    if (!item) continue;
    const keys = [];
    if (item.episodeId != null && item.episodeId !== '') keys.push(`ep:${item.episodeId}`);
    if (item.guid) keys.push(`guid:${item.guid}`);
    if (item.feedId != null && item.feedId !== '') keys.push(`feed:${item.feedId}`);
    if (norm(item.title) && norm(item.feedTitle)) keys.push(`title:${norm(item.title)}|${norm(item.feedTitle)}`);
    if (item.audioUrl) keys.push(`audio:${item.audioUrl}`);
    if (keys.some((k) => seen.has(k))) continue;
    for (const k of keys) seen.add(k);
    out.push(item);
  }
  return out;
}

/**
 * Parse an MCP streamable-HTTP response body. Handles plain JSON and
 * SSE framing (`data: {...}` lines); returns the last JSON-RPC message
 * carrying a result or error. Throws on unparseable bodies.
 */
export function parseMcpBody(text) {
  const body = String(text || '').trim();
  if (!body) throw new Error('Empty response from Podcast Robot.');
  let parseError = null;
  try {
    return JSON.parse(body);
  } catch (e) { parseError = e; /* fall through to SSE framing */ }
  let message = null;
  for (const line of body.split(/\r?\n/)) {
    const match = line.match(/^data:\s*(.*)$/);
    if (!match || !match[1] || match[1] === '[DONE]') continue;
    try {
      const parsed = JSON.parse(match[1]);
      if (parsed && (parsed.result !== undefined || parsed.error !== undefined)) message = parsed;
    } catch { /* ignore non-JSON data lines */ }
  }
  if (!message) throw new Error('Unparseable response from Podcast Robot.', { cause: parseError });
  return message;
}

/** Extract the tool payload from a JSON-RPC message, or throw its error. */
export function unwrapToolResult(message) {
  if (message?.error) {
    const detail = message.error.message || 'Podcast Robot error.';
    const kind = /origin|allowed-origins/i.test(detail) ? 'origin' : 'rpc';
    throw Object.assign(new Error(detail), { kind });
  }
  const result = message?.result || {};
  let payload = result.structuredContent;
  if (!payload) {
    const text = result.content?.find?.((c) => c && typeof c.text === 'string')?.text
      || result.content?.[0]?.text;
    if (text) {
      try { payload = JSON.parse(text); } catch { /* handled below */ }
    }
  }
  if (!payload || typeof payload !== 'object') {
    throw new Error('Empty response from Podcast Robot.');
  }
  if (payload.error) {
    throw Object.assign(new Error(String(payload.error)), { kind: payload.kind || 'tool' });
  }
  return payload;
}

/**
 * Create a Podcast Robot client. Options:
 *   fetchImpl   injectable fetch (tests); defaults to global fetch.
 *   endpoint    MCP endpoint URL.
 *   prefs       object, or function returning one, passed as `prefs`
 *               on every tool call (topics/follows the server may use
 *               for ranking; the server stores nothing).
 *   timeoutMs   per-request timeout via AbortController.
 *   throttleMs  minimum spacing between calls (fair-use limit).
 *   appVersion  reported in clientInfo if initialize is ever needed.
 * Calls are serialized. Once the server rejects this origin (403), the
 * client latches `blocked` and later calls fail immediately with
 * kind 'origin' so the app falls through without retrying all session.
 */
export function createRobotClient({
  fetchImpl,
  endpoint = ROBOT_ENDPOINT,
  prefs = null,
  timeoutMs = 12000,
  throttleMs = 1050,
  appVersion = '1.5.0',
} = {}) {
  const doFetch = fetchImpl || ((...args) => fetch(...args));
  let sessionId = null;
  let blocked = false;
  let lastCallAt = 0;
  let chain = Promise.resolve();
  let nextId = 1;

  async function post(payload) {
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': ROBOT_PROTOCOL_VERSION,
    };
    if (sessionId) headers['Mcp-Session-Id'] = sessionId;
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller && timeoutMs > 0
      ? setTimeout(() => controller.abort(), timeoutMs)
      : null;
    let res;
    try {
      res = await doFetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        ...(controller ? { signal: controller.signal } : {}),
      });
    } catch (e) {
      if (e?.name === 'AbortError') {
        throw Object.assign(new Error('Podcast Robot request timed out.'), { kind: 'timeout' });
      }
      throw Object.assign(
        new Error(`Podcast Robot request failed (${e.message || 'network error'}).`),
        { kind: 'network' },
      );
    } finally {
      if (timer) clearTimeout(timer);
    }
    const issued = res.headers?.get?.('Mcp-Session-Id') || res.headers?.get?.('mcp-session-id');
    if (issued) sessionId = issued;
    const text = await res.text();
    if (res.status === 403) {
      let detail = '';
      try { detail = parseMcpBody(text)?.error?.message || ''; } catch { /* keep generic */ }
      if (/origin|allowed-origins/i.test(detail) || /origin/i.test(text)) {
        blocked = true;
        throw Object.assign(
          new Error('Podcast Robot does not accept browser requests from this origin (403).'),
          { kind: 'origin' },
        );
      }
      throw Object.assign(new Error('Podcast Robot returned 403.'), { kind: 'http' });
    }
    if (!res.ok) {
      // A 404/400 mentioning a session means the server now wants the
      // initialize handshake; surface it so call() can init and retry.
      if (/session|initialize/i.test(text)) {
        throw Object.assign(new Error('Podcast Robot session required.'), { kind: 'session' });
      }
      throw Object.assign(new Error(`Podcast Robot returned HTTP ${res.status}.`), { kind: 'http' });
    }
    return parseMcpBody(text);
  }

  async function initialize() {
    const message = await post({
      jsonrpc: '2.0',
      id: nextId++,
      method: 'initialize',
      params: {
        protocolVersion: ROBOT_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'podcaster', version: appVersion },
      },
    });
    if (message?.error) throw new Error(message.error.message || 'Podcast Robot initialize failed.');
    // Best-effort per MCP spec; a stateless server may 202/ignore it.
    try {
      await post({ jsonrpc: '2.0', method: 'notifications/initialized' });
    } catch { /* notification is fire-and-forget */ }
  }

  async function callNow(tool, args) {
    const wait = Math.max(0, lastCallAt + throttleMs - Date.now());
    if (wait) await new Promise((r) => setTimeout(r, wait));
    lastCallAt = Date.now();
    const rawPrefs = typeof prefs === 'function' ? prefs() : prefs;
    // Robot returns an empty response when prefs.follows contains
    // numbers (verified 2026-12-24); coerce follow refs to strings.
    const prefsValue = rawPrefs && Array.isArray(rawPrefs.follows)
      ? { ...rawPrefs, follows: rawPrefs.follows.filter(Boolean).map(String) }
      : rawPrefs;
    const payload = {
      jsonrpc: '2.0',
      id: nextId++,
      method: 'tools/call',
      params: {
        name: tool,
        arguments: prefsValue ? { ...args, prefs: prefsValue } : { ...args },
      },
    };
    try {
      return unwrapToolResult(await post(payload));
    } catch (e) {
      if (e.kind !== 'session' && !/session|not initialized|initialize/i.test(e.message || '')) throw e;
      if (e.kind === 'origin') throw e;
      await initialize();
      return unwrapToolResult(await post({ ...payload, id: nextId++ }));
    }
  }

  function call(tool, args = {}) {
    const run = async () => {
      if (blocked) {
        throw Object.assign(
          new Error('Podcast Robot does not accept browser requests from this origin (403).'),
          { kind: 'origin' },
        );
      }
      return callNow(tool, args);
    };
    chain = chain.then(run, run);
    return chain;
  }

  return {
    /** Raw tool call escape hatch (returns structuredContent payload). */
    call,
    get blocked() { return blocked; },

    /** Search shows by term. Returns mapped shows with a feed URL. */
    async search(query, limit = 25) {
      const data = await call('search_podcasts', { query, mode: 'term', max_results: limit });
      return (data.feeds || []).map(mapRobotFeed).filter((s) => s && s.feedUrl);
    },

    /** Trending shows. Returns mapped shows with a feed URL. */
    async trending(limit = 20) {
      const data = await call('trending', { language: 'en', since: '3d', max_results: limit });
      return (data.feeds || []).map(mapRobotFeed).filter((s) => s && s.feedUrl);
    },

    /** One show by feedId / podcastGuid / feed URL. Returns mapped show. */
    async podcast(feedRef) {
      const data = await call('get_podcast', { feed: String(feedRef) });
      return mapRobotFeed(data.feed || data);
    },

    /** Episodes for a feed. Returns mapped episodes with audio. */
    async episodes(feedRef, show, max = 100) {
      const data = await call('get_episodes', {
        feed: String(feedRef), max_results: max, full_text: true,
      });
      return (data.episodes || []).map((ep) => mapRobotEpisode(ep, show)).filter(Boolean);
    },

    /**
     * Shows streaming live right now (Podcasting 2.0 liveItem), via the
     * live_now tool. Returns mapped live items with a stream URL.
     * Callers should refresh every few minutes while the list is on
     * screen, not faster (fair-use limit; the app uses 5 minutes).
     */
    async liveNow(limit = 20) {
      const data = await call('live_now', { max_results: limit });
      const mapped = (data.live || []).map(mapRobotLiveItem).filter(Boolean)
        .filter((item) => !isAutomatedTestStream(item));
      return dedupeLiveItems(mapped);
    },

    /** Recently published episodes across the index. */
    async recent(limit = 20) {
      const data = await call('recent', { what: 'episodes', language: 'en', max_results: limit });
      return (data.episodes || []).map((ep) => mapRobotEpisode(ep, null)).filter(Boolean);
    },
  };
}
