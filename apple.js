// apple.js — pure helpers for the Apple Podcasts (iTunes Search/Lookup API)
// fallback. No DOM, no fetch: shared by the PWA (browser) and Node tests.
//
// Why this exists: this is the last-resort fallback. Podcast Robot is
// the keyless default source and the user's own Podcast Index key sits
// behind it, but Robot access is per-origin allow-listed and some RSS
// hosts send no CORS headers, so a directory that always answers from a
// web page is still needed for those shows. Apple's search and lookup
// endpoints send `Access-Control-Allow-Origin: *` (verified 2026-12-23),
// and lookup with entity=podcastEpisode returns playable episode audio
// URLs. Apple-sourced episodes lack RSS-only extras (full show notes,
// podcast:chapters / transcript / person / soundbite) — the app states
// that in the UI whenever this fallback is what served the list.

/**
 * Normalize a feed URL for identity matching: scheme (http vs https) and
 * trailing slashes are ignored, host is lower-cased, default ports dropped.
 * Path and query are kept as-is (case-sensitive) so distinct feeds on the
 * same host never collapse into one another. Returns '' for unparseable
 * or empty input.
 */
export function normalizeFeedUrlForMatch(url) {
  const raw = String(url || '').trim();
  if (!raw) return '';
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return '';
  }
  if (!/^https?:$/.test(parsed.protocol)) return '';
  const host = parsed.hostname.toLowerCase();
  const port = parsed.port && parsed.port !== '80' && parsed.port !== '443'
    ? `:${parsed.port}` : '';
  const path = parsed.pathname.replace(/\/+$/, '');
  return `${host}${port}${path}${parsed.search}`;
}

export function feedUrlsMatch(a, b) {
  const na = normalizeFeedUrlForMatch(a);
  return na !== '' && na === normalizeFeedUrlForMatch(b);
}

/**
 * Find the one Apple search result that is confidently this feed: an exact
 * feedUrl match after normalization. Title similarity alone is never
 * enough — returns null when no result's feedUrl matches, so the caller
 * leaves the show unresolved rather than guessing.
 * Accepts raw Apple results or already-normalized shows (both carry
 * feedUrl; id is collectionId on raw results, itunesId on normalized).
 */
export function findAppleMatch(results, feedUrl) {
  if (!feedUrl || !Array.isArray(results)) return null;
  for (const result of results) {
    if (result && feedUrlsMatch(result.feedUrl, feedUrl)) return result;
  }
  return null;
}

export function appleIdOf(result) {
  if (!result) return null;
  const id = result.itunesId ?? result.collectionId ?? null;
  const num = Number(id);
  return Number.isFinite(num) && num > 0 ? num : null;
}

/**
 * Map one Apple podcastEpisode lookup result into the app's episode model.
 * Returns null for non-episode rows (e.g. the podcast track itself) and
 * for episodes without a playable audio URL.
 */
export function mapAppleEpisode(raw, show) {
  if (!raw || raw.wrapperType !== 'podcastEpisode') return null;
  const audioUrl = raw.episodeUrl || '';
  if (!audioUrl) return null;
  return {
    episodeId: raw.trackId ?? null,
    guid: raw.episodeGuid || '',
    title: raw.trackName || 'Untitled episode',
    feedUrl: show?.feedUrl || '',
    published: raw.releaseDate || '',
    durationSec: Number.isFinite(raw.trackTimeMillis) && raw.trackTimeMillis > 0
      ? Math.round(raw.trackTimeMillis / 1000)
      : null,
    description: raw.description || raw.shortDescription || '',
    audioUrl,
    audioType: '',
    link: raw.trackViewUrl || '',
    image: raw.artworkUrl600 || raw.artworkUrl160 || raw.artworkUrl60 || show?.image || '',
    episodeNumber: null,
    persons: [],
    source: 'apple',
  };
}

/**
 * Split an Apple lookup response (results array) into the podcast track
 * (metadata enrichment) and mapped episodes, newest first as returned.
 */
export function mapAppleLookup(results, show) {
  const list = Array.isArray(results) ? results : [];
  const track = list.find((r) => r && r.wrapperType !== 'podcastEpisode') || null;
  const episodes = list.map((r) => mapAppleEpisode(r, show)).filter(Boolean);
  return { track, episodes };
}

/** Is a { at } cache entry still within ttlMs of now? */
export function isCacheFresh(entry, now, ttlMs) {
  return Boolean(entry && Number.isFinite(entry.at) && now - entry.at < ttlMs);
}
