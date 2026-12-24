// podcastindex.js — direct Podcast Index API client (optional own key).
// Podcast Robot (robot.js) is the keyless default source; this client is
// the fallback for users who paste their own free key+secret in Settings.
// Pure helpers + a small client factory; shared by the PWA (browser) and
// Node tests. No DOM.
//
// Why bring-your-own-key: this app is a public static site, so a shared
// API secret cannot be embedded in it. The user may paste a free
// key+secret from
// https://api.podcastindex.org/ into Settings; both are stored only in
// localStorage on the device and sent only to api.podcastindex.org.
// api.podcastindex.org sends `Access-Control-Allow-Origin: *` and allows
// the Authorization / X-Auth-Date / X-Auth-Key headers (verified
// 2026-12-23), so direct browser calls work. User-Agent is a forbidden
// header in browser fetch and is deliberately not set; the browser's own
// User-Agent goes out instead.
//
// Auth (per https://api.podcastindex.org/developer_docs):
//   X-Auth-Key: <api key>
//   X-Auth-Date: <unix time in seconds>
//   Authorization: sha1(apiKey + apiSecret + unixTime) as lowercase hex

export const PODCAST_INDEX_BASE = 'https://api.podcastindex.org';

/** SHA-1 hex digest of a string, via WebCrypto (browser + Node >= 19). */
export async function sha1Hex(text) {
  const bytes = new TextEncoder().encode(String(text));
  const digest = await crypto.subtle.digest('SHA-1', bytes);
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Build the Podcast Index auth headers. `nowSeconds` is injectable for
 * tests; defaults to the current unix time in seconds.
 */
export async function podcastIndexAuthHeaders(apiKey, apiSecret, nowSeconds = Math.floor(Date.now() / 1000)) {
  const authDate = String(Math.floor(nowSeconds));
  const authorization = await sha1Hex(`${apiKey}${apiSecret}${authDate}`);
  return {
    'X-Auth-Key': apiKey,
    'X-Auth-Date': authDate,
    Authorization: authorization,
  };
}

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

function isoFromUnix(seconds) {
  const n = Number(seconds);
  return Number.isFinite(n) && n > 0 ? new Date(n * 1000).toISOString() : '';
}

function mapFunding(funding) {
  // Defensive: PI funding may be an object, an array of them, or absent.
  const candidates = Array.isArray(funding) ? funding : [funding];
  for (const entry of candidates) {
    if (entry && typeof entry === 'object' && entry.url) {
      return { url: String(entry.url), message: entry.message ? String(entry.message) : '' };
    }
    if (typeof entry === 'string' && /^https?:\/\//.test(entry)) {
      return { url: entry, message: '' };
    }
  }
  return null;
}

function mapCategories(categories) {
  if (Array.isArray(categories)) return categories.map(String).filter(Boolean);
  if (categories && typeof categories === 'object') {
    return Object.values(categories).map(String).filter(Boolean);
  }
  return [];
}

/** Map one Podcast Index feed object into the app's show shape. */
export function mapPodcastIndexFeed(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const itunesId = Number(raw.itunesId);
  return {
    feedId: raw.id ?? null,
    podcastGuid: raw.podcastGuid || '',
    title: raw.title || 'Untitled show',
    author: raw.author || '',
    feedUrl: raw.url || '',
    link: raw.link || '',
    description: stripTags(raw.description || ''),
    image: raw.image || raw.artwork || '',
    language: raw.language || '',
    categories: mapCategories(raw.categories),
    episodeCount: Number.isFinite(Number(raw.episodeCount)) && raw.episodeCount != null
      ? Number(raw.episodeCount)
      : null,
    newestEpisode: isoFromUnix(raw.newestItemPublishTime),
    itunesId: Number.isFinite(itunesId) && itunesId > 0 ? itunesId : null,
    explicit: raw.explicit === true || raw.explicit === 1 || raw.explicit === '1'
      || String(raw.explicit).toLowerCase() === 'true',
    funding: mapFunding(raw.funding),
  };
}

function mapPersons(persons) {
  if (!Array.isArray(persons)) return [];
  return persons
    .map((p) => {
      if (!p || typeof p !== 'object') return null;
      const name = p.name || '';
      if (!name) return null;
      return {
        name: String(name),
        role: p.role ? String(p.role) : '',
        href: p.href ? String(p.href) : '',
        img: p.img ? String(p.img) : '',
      };
    })
    .filter(Boolean);
}

/**
 * Map one Podcast Index episode object into the app's episode shape.
 * Returns null when there is no playable audio URL.
 */
export function mapPodcastIndexEpisode(raw, show) {
  if (!raw || typeof raw !== 'object') return null;
  const audioUrl = raw.enclosureUrl || '';
  if (!audioUrl) return null;
  const duration = Number(raw.duration);
  const episodeNumber = Number(raw.episode);
  return {
    episodeId: raw.id ?? null,
    guid: raw.guid || '',
    title: raw.title || 'Untitled episode',
    feedUrl: show?.feedUrl || '',
    published: isoFromUnix(raw.datePublished) || raw.datePublishedPretty || '',
    durationSec: Number.isFinite(duration) && duration > 0 ? Math.round(duration) : null,
    description: stripTags(raw.description || ''),
    audioUrl,
    audioType: raw.enclosureType || '',
    link: raw.link || '',
    image: raw.image || raw.feedImage || show?.image || '',
    episodeNumber: Number.isFinite(episodeNumber) && episodeNumber > 0 ? episodeNumber : null,
    persons: mapPersons(raw.persons),
    source: 'podcastindex',
  };
}

/**
 * Create a Podcast Index client. `fetchImpl` is injectable for tests and
 * defaults to the global fetch. All methods return mapped app shapes and
 * throw Errors with user-readable messages.
 */
export function createPodcastIndexClient({ apiKey, apiSecret, fetchImpl } = {}) {
  const doFetch = fetchImpl || ((...args) => fetch(...args));

  async function get(path, params) {
    const url = new URL(`${PODCAST_INDEX_BASE}${path}`);
    for (const [key, value] of Object.entries(params || {})) {
      if (value !== undefined && value !== null) {
        url.searchParams.set(key, String(value));
      }
    }
    const headers = await podcastIndexAuthHeaders(apiKey, apiSecret);
    let res;
    try {
      res = await doFetch(url.toString(), { headers });
    } catch (e) {
      throw new Error(`Podcast Index request failed (${e.message || 'network error'}).`, { cause: e });
    }
    if (res.status === 401 || res.status === 403) {
      throw new Error(
        `Podcast Index rejected the request (HTTP ${res.status}). `
        + 'Check the API key and secret in Settings, and that this device\'s clock is correct '
        + '(the auth signature includes the current time).',
      );
    }
    if (!res.ok) throw new Error(`Podcast Index returned HTTP ${res.status}.`);
    return res.json();
  }

  return {
    /** Search shows by term. Returns mapped shows with a feed URL. */
    async searchByTerm(query, max = 25) {
      const data = await get('/api/1.0/search/byterm', { q: query, max, fulltext: '' });
      return (data.feeds || []).map(mapPodcastIndexFeed).filter((s) => s && s.feedUrl);
    },

    /** Trending shows from the last 3 days. Returns mapped shows. */
    async trending(max = 20) {
      const since = Math.floor(Date.now() / 1000) - 3 * 24 * 60 * 60;
      const data = await get('/api/1.0/podcasts/trending', { max, lang: 'en', since });
      return (data.feeds || []).map(mapPodcastIndexFeed).filter((s) => s && s.feedUrl);
    },

    /** One show by feed URL. Returns the mapped show, or null. */
    async podcastByFeedUrl(feedUrl) {
      const data = await get('/api/1.0/podcasts/byfeedurl', { url: feedUrl, fulltext: '' });
      return data.feed ? mapPodcastIndexFeed(data.feed) : null;
    },

    /** Episodes for a feed URL. Returns mapped episodes with audio. */
    async episodesByFeedUrl(feedUrl, show, max = 100) {
      const data = await get('/api/1.0/episodes/byfeedurl', { url: feedUrl, max, fulltext: '' });
      return (data.items || []).map((item) => mapPodcastIndexEpisode(item, show)).filter(Boolean);
    },
  };
}
