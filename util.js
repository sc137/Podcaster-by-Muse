// util.js — pure helpers shared by the PWA and Node tests. No DOM access.

// Feed/directory URLs are untrusted: only http(s) may become a link
// href (blocks javascript:/data: URLs from a malicious feed).
export function safeHttpUrl(value) {
  try {
    const url = new URL(String(value ?? '').trim());
    return (url.protocol === 'https:' || url.protocol === 'http:') ? url.href : '';
  } catch { return ''; }
}

export function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Seconds -> "1:02:03" or "2:03". */
export function formatTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const total = Math.floor(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** Seconds -> "1h 5m" / "42m" / "30s" for episode rows. */
export function formatDuration(sec) {
  if (!Number.isFinite(sec) || sec <= 0) return '';
  const total = Math.round(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  if (h > 0) return m > 0 ? `${h}h ${m}m` : `${h}h`;
  if (m > 0) return `${m}m`;
  return `${total}s`;
}

/** Parse "1:02:03", "02:03" or plain seconds into seconds. NaN if invalid. */
export function parseTimecode(text) {
  const t = String(text || '').trim();
  const m = t.match(/^(?:(\d+):)?([0-5]?\d):([0-5]\d)$/);
  if (m) return (Number(m[1] || 0) * 3600) + (Number(m[2]) * 60) + Number(m[3]);
  if (/^\d+(?:\.\d+)?$/.test(t)) return Number(t);
  return NaN;
}

// Matches H:MM:SS or M:SS / MM:SS timecodes that stand alone in text.
// The lookarounds avoid matching inside longer digit/colon runs (e.g. dates
// like 2026-12-23, ratios, or 1:2:3:4). Minutes may exceed 59 only in the
// M:SS form when there is no hours part (e.g. "90:00").
const TIMECODE_RE = /(?<![\d:])(?:(\d{1,2}):([0-5]\d):([0-5]\d)|(\d{1,3}):([0-5]\d))(?![\d:])/g;

/**
 * Split text into segments: { text } for plain runs and
 * { text, seconds } for timecodes. Used to render tappable seek links
 * in show notes without touching markup.
 */
export function splitTimecodes(text) {
  const input = String(text ?? '');
  const segments = [];
  let last = 0;
  TIMECODE_RE.lastIndex = 0;
  let m;
  while ((m = TIMECODE_RE.exec(input)) !== null) {
    const seconds = m[1] !== undefined
      ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])
      : Number(m[4]) * 60 + Number(m[5]);
    if (m.index > last) segments.push({ text: input.slice(last, m.index) });
    segments.push({ text: m[0], seconds });
    last = m.index + m[0].length;
  }
  if (last < input.length) segments.push({ text: input.slice(last) });
  return segments;
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) { value /= 1024; i += 1; }
  const rounded = value >= 100 ? String(Math.round(value)) : value.toFixed(1).replace(/\.0$/, '');
  return `${rounded} ${units[i]}`;
}

export function formatDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

/**
 * Bound a timestamped cache object ({ key: { at, ... } }) by age and
 * entry count, keeping the newest entries. Entries without a usable
 * timestamp are dropped: they cannot be aged, and these caches are
 * disposable directory data, never user data. Returns a new object.
 */
export function pruneTimestampedCache(cache, { now = Date.now(), maxEntries = 30, maxAgeMs = Infinity } = {}) {
  if (!cache || typeof cache !== 'object' || Array.isArray(cache)) return {};
  const limit = Math.max(0, Math.floor(Number(maxEntries) || 0));
  const cutoff = Number.isFinite(maxAgeMs) ? now - maxAgeMs : -Infinity;
  return Object.fromEntries(
    Object.entries(cache)
      .filter(([, entry]) => Number.isFinite(Number(entry?.at)) && Number(entry.at) >= cutoff)
      .sort((a, b) => Number(b[1].at) - Number(a[1].at))
      .slice(0, limit),
  );
}

/**
 * Prune stale playback-progress snapshots without touching anything a
 * listener could still resume. Only entries older than maxAgeMs are
 * removed, and only when the episode is marked played or the saved
 * position is effectively at the end. Recent entries, old unfinished
 * entries, and entries with an unusable timestamp are kept.
 */
export function pruneOldProgress(progress, playedKeys, { now = Date.now(), maxAgeMs = 180 * 24 * 60 * 60 * 1000 } = {}) {
  if (!progress || typeof progress !== 'object' || Array.isArray(progress)) return {};
  const played = playedKeys instanceof Set ? playedKeys : new Set(playedKeys || []);
  const cutoff = now - maxAgeMs;
  return Object.fromEntries(Object.entries(progress).filter(([key, entry]) => {
    const updatedAt = Date.parse(entry?.updatedAt || '');
    if (!Number.isFinite(updatedAt) || updatedAt >= cutoff) return true;
    if (played.has(key)) return false;
    const pos = Number(entry?.pos);
    const dur = Number(entry?.dur);
    const effectivelyFinished = Number.isFinite(pos) && Number.isFinite(dur) && dur > 0
      && (pos >= dur - 10 || pos / dur >= 0.98);
    return !effectivelyFinished;
  }));
}

/**
 * Normalize dismissed-Latest data into an episodeKey -> ISO timestamp
 * map. Accepts the current map form and a plain key array (treated as
 * dismissed now) so backups/imports stay forgiving. Invalid entries
 * are dropped.
 */
export function normalizeDismissedLatest(input, now = Date.now()) {
  const out = {};
  if (Array.isArray(input)) {
    for (const key of input) {
      if (typeof key === 'string' && key) out[key] = new Date(now).toISOString();
    }
    return out;
  }
  if (!input || typeof input !== 'object') return out;
  for (const [key, value] of Object.entries(input)) {
    if (!key) continue;
    const at = typeof value === 'number' ? value : Date.parse(value || '');
    if (Number.isFinite(at)) out[key] = new Date(at).toISOString();
  }
  return out;
}

/** Drop dismissed-Latest entries older than maxAgeMs (default 180 days). */
export function pruneDismissedLatest(dismissed, { now = Date.now(), maxAgeMs = 180 * 24 * 60 * 60 * 1000 } = {}) {
  const normalized = normalizeDismissedLatest(dismissed, now);
  const cutoff = now - maxAgeMs;
  return Object.fromEntries(
    Object.entries(normalized).filter(([, at]) => Date.parse(at) >= cutoff),
  );
}

/**
 * Filter Latest-episode entries ({ ep, ... }) against the dismissed
 * map. Dismissal is per episode key, so a newer episode from the same
 * feed (a different key) appears normally.
 */
export function filterDismissedLatest(entries, dismissed) {
  const map = normalizeDismissedLatest(dismissed);
  return (Array.isArray(entries) ? entries : [])
    .filter((entry) => entry?.ep && !Object.hasOwn(map, episodeKey(entry.ep)));
}

/**
 * Plain-language storage lines for Settings. Estimate values are the
 * browser's origin-wide usage/quota, so the copy says "available to
 * this app" rather than implying total device capacity. Downloads are
 * reported separately because their IndexedDB size is known exactly.
 */
export function formatStorageStatus({
  usage = null,
  quota = null,
  persisted = null,
  downloadsCount = null,
  downloadsBytes = null,
} = {}) {
  const lines = [];
  if (Number.isFinite(usage) && Number.isFinite(quota) && quota > 0) {
    lines.push(`Storage used: ${formatBytes(usage)} of ${formatBytes(quota)} available to this app.`);
  } else if (Number.isFinite(usage)) {
    lines.push(`Storage used: ${formatBytes(usage)}.`);
  } else {
    lines.push('Storage usage is not available in this browser.');
  }
  if (Number.isFinite(downloadsCount) && Number.isFinite(downloadsBytes)) {
    lines.push(`Downloads: ${downloadsCount} episode${downloadsCount === 1 ? '' : 's'} · ${formatBytes(downloadsBytes)} in IndexedDB.`);
  }
  if (persisted === true) {
    lines.push('Storage is protected from automatic cleanup.');
  } else if (persisted === false) {
    lines.push('Browser may clear unused app data; export a backup.');
  } else {
    lines.push('Browser storage protection status is unavailable; export a backup.');
  }
  return lines;
}

/** Stable key for an episode across sources: guid, else audio URL, else id. */
export function episodeKey(ep) {
  if (!ep) return '';
  return String(ep.guid || ep.audioUrl || ep.episodeId || ep.title || '');
}

export function clamp(n, min, max) {
  return Math.min(max, Math.max(min, n));
}

// ----------------------------------------------------- download retention
// Global policy (Settings) with a per-show override (Show Settings).
// Effective values: 'off' (keep everything), 'after-finishing' (delete
// an episode's download once it is marked played), 'keep-latest' (one
// download per show, the newest by published date). The per-show map
// additionally allows 'global' (no override, the default, stored as
// absence) and 'keep-all' (exempt from both automatic deletions).
export const DOWNLOAD_RETENTION_VALUES = ['off', 'after-finishing', 'keep-latest'];
export const SHOW_DOWNLOAD_RETENTION_VALUES = ['global', 'keep-all', 'after-finishing', 'keep-latest'];

/** Validate a global retention value; anything unknown means Off. */
export function normalizeDownloadRetention(value) {
  return DOWNLOAD_RETENTION_VALUES.includes(value) ? value : 'off';
}

/** Validate a per-show retention value; anything unknown means Use global. */
export function normalizeShowDownloadRetention(value) {
  return SHOW_DOWNLOAD_RETENTION_VALUES.includes(value) ? value : 'global';
}

/**
 * Validate a feedUrl -> per-show retention map (local storage / backup
 * import). 'global' entries are dropped (absence is the default), as
 * are invalid values and empty keys. Keys are kept as given; callers
 * normalize feed URLs before storing.
 */
export function normalizeShowDownloadRetentionMap(input) {
  const out = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) return out;
  for (const [feedUrl, value] of Object.entries(input)) {
    const key = String(feedUrl || '').trim();
    const normalized = normalizeShowDownloadRetention(value);
    if (key && normalized !== 'global') out[key] = normalized;
  }
  return out;
}

/** Effective policy for a show: per-show override wins over global. */
export function effectiveDownloadRetention(globalValue, showValue) {
  const show = normalizeShowDownloadRetention(showValue);
  return show === 'global' ? normalizeDownloadRetention(globalValue) : show;
}

/**
 * Should marking this episode played delete its download?
 * 'delete' now (after the caller's grace period), 'defer' when it is
 * the currently loaded episode (never delete what is playing/paused),
 * or 'keep' when the policy does not call for deletion.
 */
export function afterFinishingDecision({ globalValue, showValue, key, currentKey = '' } = {}) {
  if (!key) return 'keep';
  if (effectiveDownloadRetention(globalValue, showValue) !== 'after-finishing') return 'keep';
  return key === currentKey ? 'defer' : 'delete';
}

function retentionTime(value) {
  const at = typeof value === 'number' ? value : Date.parse(value || '');
  return Number.isFinite(at) ? at : -Infinity;
}

/**
 * Pick downloads to delete under keep-only-latest. Entries are
 * { key, feedKey, published, downloadedAt } with feedKey pre-normalized
 * by the caller. `retentionForFeed(feedKey)` returns the effective
 * policy for that show; only 'keep-latest' shows are pruned, so
 * 'keep-all' (and 'after-finishing' / 'off') shows are exempt. The
 * newest download per show survives (published date, then download
 * time, then key for determinism); the currently loaded episode is
 * never deleted, even when it is not the newest. Returns entry keys.
 */
export function selectKeepLatestPrune(downloads, { currentKey = '', retentionForFeed = () => 'off' } = {}) {
  const byFeed = new Map();
  for (const entry of Array.isArray(downloads) ? downloads : []) {
    if (!entry?.key || !entry?.feedKey) continue;
    if (!byFeed.has(entry.feedKey)) byFeed.set(entry.feedKey, []);
    byFeed.get(entry.feedKey).push(entry);
  }
  const doomed = [];
  for (const [feedKey, entries] of byFeed) {
    if (effectiveDownloadRetention(retentionForFeed(feedKey), 'global') !== 'keep-latest') continue;
    const sorted = entries.toSorted((a, b) =>
      (retentionTime(b.published) - retentionTime(a.published))
      || (retentionTime(b.downloadedAt) - retentionTime(a.downloadedAt))
      || String(b.key).localeCompare(String(a.key)));
    for (const entry of sorted.slice(1)) {
      if (entry.key !== currentKey) doomed.push(entry.key);
    }
  }
  return doomed;
}

// Per-show volume trim, in decibels. There is deliberately no WebAudio
// gain stage (routing non-CORS audio through an AudioContext silences
// it), so boost is created by reserving headroom on the media element:
// the full +6 dB of boost is held back, meaning a 0 dB trim plays at
// 10^(-6/20) ≈ 0.50 element volume and +6 dB reaches full volume.
// Range is ±6 dB (Sable's call) to keep the reserved-headroom loudness
// cost for untrimmed shows small; every step of the slider still does
// exactly what it says, with no saturation at the top.
// See applyVolume() in app.js.
export const TRIM_MIN_DB = -6;
export const TRIM_MAX_DB = 6;
export const TRIM_RESERVE_DB = 6;

/** Clamp a trim value to the supported ±6 dB range; NaN becomes 0. */
export function clampTrimDb(trimDb) {
  const n = Number(trimDb);
  if (!Number.isFinite(n)) return 0;
  return clamp(n, TRIM_MIN_DB, TRIM_MAX_DB);
}

/** Element volume (0..1) for a per-show trim in dB. */
export function trimToVolume(trimDb) {
  return Math.min(1, 10 ** ((clampTrimDb(trimDb) - TRIM_RESERVE_DB) / 20));
}

/** "+3 dB" / "0 dB" / "-5 dB" label for a trim value. */
export function formatTrimDb(trimDb) {
  const db = Math.round(clampTrimDb(trimDb));
  return `${db > 0 ? '+' : ''}${db} dB`;
}

/**
 * True when a stream URL/type is HLS (m3u8). Safari/iOS play HLS
 * natively; Chromium/Firefox need hls.js (vendored, lazy-loaded).
 * Query strings are ignored; the type wins when present.
 */
export function isHlsStream(audioUrl, audioType) {
  const type = String(audioType || '').toLowerCase();
  if (type.includes('mpegurl') || type.includes('x-mpegurl')) return true;
  if (type && type !== 'application/octet-stream') return false;
  const path = String(audioUrl || '').split(/[?#]/)[0].toLowerCase();
  return path.endsWith('.m3u8');
}

/**
 * Signature of a live-items list (identity + order), used to skip
 * re-rendering Discover when an auto-refresh returns the same shows.
 * Only identity fields count; started-time text drifting does not
 * force a rebuild (which would reset carousel scroll).
 */
export function liveItemsSignature(items) {
  if (!Array.isArray(items)) return '';
  return items
    .map((item) => [item?.episodeId ?? '', item?.feedId ?? '', item?.title ?? ''].join('|'))
    .join('\n');
}

/**
 * True when an automatic live refresh should wait because the user
 * interacted with a carousel recently (mid-swipe refreshes reset
 * scroll and feel jumpy). Manual refresh bypasses this.
 */
export function shouldDeferLiveRefresh(lastInteractionAt, now, quietMs = 30 * 1000) {
  if (!Number.isFinite(lastInteractionAt) || lastInteractionAt <= 0) return false;
  return now - lastInteractionAt < quietMs;
}

/**
 * Outcome of a multi-feed refresh from real counts: every feed failed
 * is an error, some failed is partial, none failed is success. A
 * refresh with no targets is an error (nothing was checked).
 */
export function refreshOutcome(total, failures) {
  const t = Number(total) || 0;
  const f = Number(failures) || 0;
  if (t <= 0 || f >= t) return 'error';
  return f > 0 ? 'partial' : 'success';
}

/**
 * Normalize Podcasting 2.0 chapter entries (raw JSON chapters use
 * startTime; the episode view stores start) into a sorted list of
 * { start, title, url, img }. Invalid/negative starts are dropped and
 * duplicate starts keep the first entry, so navigation never lands on
 * two chapters at the same instant.
 */
export function normalizeChapters(chapters) {
  if (!Array.isArray(chapters)) return [];
  const seen = new Set();
  return chapters
    .map((chapter) => {
      const start = Number(chapter?.startTime ?? chapter?.start);
      if (!Number.isFinite(start) || start < 0) return null;
      return {
        start,
        title: String(chapter?.title || '').trim() || formatTime(start),
        url: String(chapter?.url || ''),
        img: String(chapter?.img || ''),
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.start - b.start)
    .filter((chapter) => {
      if (seen.has(chapter.start)) return false;
      seen.add(chapter.start);
      return true;
    });
}

/**
 * Previous-chapter target for a playback position. More than 3 seconds
 * into a chapter restarts that chapter; within the first 3 seconds it
 * goes to the previous chapter. Before/at the first chapter it returns
 * the episode start (with the first chapter's title when that chapter
 * starts at 0). Returns null when there are no usable chapters.
 */
export function previousChapterTarget(chapters, position) {
  const list = normalizeChapters(chapters);
  if (!list.length) return null;
  const pos = Number.isFinite(Number(position)) ? Math.max(0, Number(position)) : 0;
  let currentIndex = -1;
  for (let i = 0; i < list.length; i += 1) {
    if (list[i].start <= pos + 0.01) currentIndex = i;
    else break;
  }
  if (currentIndex < 0) return { start: 0, title: '', url: '', img: '' };
  if (pos - list[currentIndex].start > 3) return list[currentIndex];
  if (currentIndex > 0) return list[currentIndex - 1];
  return list[0].start === 0 ? list[0] : { start: 0, title: '', url: '', img: '' };
}

/**
 * Next-chapter target for a playback position: the first chapter that
 * starts after the position. Returns null in the last chapter (or when
 * there are no usable chapters), letting callers fall through to the
 * queue / a "Last chapter" message.
 */
export function nextChapterTarget(chapters, position) {
  const list = normalizeChapters(chapters);
  if (!list.length) return null;
  const pos = Number.isFinite(Number(position)) ? Math.max(0, Number(position)) : 0;
  return list.find((chapter) => chapter.start > pos + 0.01) || null;
}

/**
 * True when a feed URL looks like a private/member feed whose URL
 * itself is a credential (token in the query, userinfo, or a known
 * private-feed host). Such URLs must NEVER be sent to third-party
 * directories (Podcast Robot, Podcast Index, Apple): whoever holds
 * the URL can read the paid feed. The app therefore only ever
 * fetches a private feed directly from its own host.
 *
 * Heuristic, deliberately conservative on the privacy side:
 * - URL userinfo (https://user:pass@host/feed) is always private.
 * - Known private-feed hosts: Memberful, Supercast, Supporting
 *   Cast, Glow; Patreon/Substack only on their RSS/private paths
 *   (their public pages/feeds are not flagged by host alone).
 * - A "private" path segment.
 * - Query parameter names suggesting a credential: token, auth,
 *   key, secret, password, member, private, signature, session,
 *   credential, etc., including compound names (feed_token,
 *   access-token, x-amz-signature). Tracking/format params
 *   (utm_*, format, ...) do not flag.
 * A false positive only costs directory fallbacks for that show;
 * a false negative leaks a paid-feed credential, so ties go to
 * "private". Invalid/empty URLs are not private (nothing to leak).
 */
const PRIVATE_FEED_HOSTS = [
  'memberfulcontent.com',
  'supercast.com',
  'supportingcast.fm',
  'glow.fm',
];
const PRIVATE_PARAM_WORDS = new Set([
  'token', 'auth', 'key', 'secret', 'password', 'passwd', 'pwd',
  'member', 'private', 'signature', 'sig', 'session', 'credential',
  'credentials', 'access', 'apikey', 'authtoken', 'accesstoken',
  'feedtoken',
]);

/**
 * Bring-your-own feed proxy templates look like:
 *   https://my-proxy.example.workers.dev/<secret>/?url={url}
 * The {url} placeholder is replaced with the URI-encoded feed URL.
 * A template may therefore contain a secret path/query value and
 * must be treated as a credential by callers (device-only storage,
 * excluded from backups, never logged or toasted).
 */
export function buildProxyUrl(template, feedUrl) {
  return String(template || '').split('{url}').join(encodeURIComponent(String(feedUrl || '')));
}

function isLocalHostname(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}

/**
 * Validate a proxy template without contacting it. HTTPS is required
 * because private feed addresses are credentials; plain HTTP is only
 * accepted for a local development proxy. Returns { ok, template }
 * or { ok: false, error } with copy safe to show the user (it never
 * echoes the template back).
 */
export function validateProxyTemplate(template) {
  const value = String(template || '').trim();
  if (!value) return { ok: false, error: 'Enter a feed proxy URL template, or use Clear to remove it.' };
  if (!value.includes('{url}')) {
    return { ok: false, error: 'The feed proxy URL must contain the {url} placeholder, for example https://my-proxy.example.workers.dev/?url={url}.' };
  }
  let parsed;
  try {
    parsed = new URL(buildProxyUrl(value, 'https://example.com/feed.xml?probe=1'));
  } catch {
    return { ok: false, error: 'That feed proxy URL template is not a valid URL once {url} is replaced.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Do not put a username or password in the feed proxy URL. Use a secret path segment instead.' };
  }
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLocalHostname(parsed.hostname))) {
    return { ok: false, error: 'The feed proxy URL must use HTTPS (plain HTTP is only allowed for localhost during development).' };
  }
  return { ok: true, template: value };
}

export function isProxyConfigured(template) {
  return validateProxyTemplate(template).ok;
}

const FEED_ACCEPT = 'application/rss+xml, application/xml, text/xml, */*';

async function fetchFeedAttempt(url, { viaProxy, fetchImpl, timeoutMs }) {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const res = await fetchImpl(url, {
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      headers: { Accept: FEED_ACCEPT },
      ...(controller ? { signal: controller.signal } : {}),
    });
    if (!res.ok) {
      // Surface the proxy's scrubbed diagnostic detail when present
      // (sample Worker returns {error, detail} JSON; detail never
      // contains the target URL or secret).
      let detail = '';
      if (viaProxy) {
        try {
          const body = JSON.parse(await res.text());
          if (body?.detail) detail = ` ${String(body.detail).slice(0, 200)}`;
          else if (body?.error) detail = ` ${String(body.error).slice(0, 200)}`;
        } catch { /* non-JSON error body: status alone is enough */ }
      }
      throw Object.assign(
        new Error(`${viaProxy ? 'Your feed proxy' : 'Feed'} returned HTTP ${res.status}.${detail}`),
        { kind: 'http', status: res.status, viaProxy },
      );
    }
    return await res.text();
  } catch (e) {
    if (e?.kind === 'http') throw e;
    if (e?.name === 'AbortError') {
      throw Object.assign(
        new Error(viaProxy ? 'Your feed proxy timed out.' : 'Feed fetch timed out.', { cause: e }),
        { kind: 'timeout', viaProxy },
      );
    }
    throw Object.assign(
      new Error(
        viaProxy
          ? 'Your feed proxy could not be reached from the browser (check its URL and secret, or whether you are offline).'
          : 'Feed could not be read directly from the browser (the feed host may not allow browsers to read it, or you may be offline).',
        { cause: e },
      ),
      { kind: 'cors', viaProxy },
    );
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Fetch feed XML text, direct first. Only a network/CORS/timeout
 * failure falls back to the user's own proxy (when configured): an
 * HTTP response from the feed host is authoritative, and a readable
 * public feed never transits the proxy at all. That ordering is the
 * data-minimization rule — a private feed address goes to the user's
 * proxy only when the browser cannot read the feed directly, and it
 * still never goes to Podcast Robot / Podcast Index / Apple.
 *
 * Returns { text, viaProxy }. A proxy failure after a direct failure
 * throws kind 'proxy' with directError/proxyError attached and a
 * message distinguishing the two attempts. `proxyOnly` exists for
 * Settings' Test button, which must prove the proxy path itself.
 */
export async function fetchFeedText(feedUrl, {
  proxyTemplate = '',
  proxyOnly = false,
  fetchImpl = globalThis.fetch,
  timeoutMs = 12000,
} = {}) {
  const proxy = validateProxyTemplate(proxyTemplate);
  if (proxyOnly) {
    if (!proxy.ok) throw Object.assign(new Error(proxy.error), { kind: 'proxy-config', viaProxy: true });
    const text = await fetchFeedAttempt(buildProxyUrl(proxy.template, feedUrl), {
      viaProxy: true, fetchImpl, timeoutMs,
    });
    return { text, viaProxy: true };
  }

  try {
    const text = await fetchFeedAttempt(feedUrl, { viaProxy: false, fetchImpl, timeoutMs });
    return { text, viaProxy: false };
  } catch (directError) {
    if (!proxy.ok || directError?.kind === 'http') throw directError;
    try {
      const text = await fetchFeedAttempt(buildProxyUrl(proxy.template, feedUrl), {
        viaProxy: true, fetchImpl, timeoutMs,
      });
      return { text, viaProxy: true };
    } catch (proxyError) {
      throw Object.assign(
        new Error(
          `Direct feed fetch failed (${directError.message}) `
          + `Your feed proxy also failed (${proxyError.message})`,
          { cause: proxyError },
        ),
        { kind: 'proxy', directError, proxyError, viaProxy: true },
      );
    }
  }
}

export function isPrivateFeedUrl(feedUrl) {
  let url;
  try {
    url = new URL(String(feedUrl || ''));
  } catch {
    return false;
  }
  if (url.username || url.password) return true;
  const host = url.hostname.toLowerCase();
  const path = url.pathname.toLowerCase();
  if (PRIVATE_FEED_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) return true;
  if ((host === 'patreon.com' || host.endsWith('.patreon.com')) && path.includes('/rss')) return true;
  if ((host === 'substack.com' || host.endsWith('.substack.com')) && path.includes('private')) return true;
  if (path.split('/').includes('private')) return true;
  for (const [name, value] of url.searchParams) {
    if (!value) continue;
    const words = name.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    const joined = words.join('');
    if (PRIVATE_PARAM_WORDS.has(joined)) return true;
    if (words.some((w) => PRIVATE_PARAM_WORDS.has(w))) return true;
  }
  return false;
}

// Artwork URLs from feeds/directories are often http:// (e.g. TWiT's
// cachefly cover art). The CSP img-src allows https: only, so an http
// artwork URL renders as a blank tile. Upgrade to https — artwork
// hosts virtually all serve the same file over TLS, and the broken-
// image fallback covers the rare host that does not.
export function upgradeArtworkUrl(url) {
  const s = String(url || '').trim();
  if (/^http:\/\//i.test(s)) return `https://${s.slice(7)}`;
  return s;
}

// First usable artwork candidate, upgraded for CSP. Empty -> ''.
export function pickArtwork(...candidates) {
  for (const c of candidates) {
    const upgraded = upgradeArtworkUrl(c);
    if (upgraded) return upgraded;
  }
  return '';
}

// ------------------------------------------------------- latest-only RSS
// Bulk Library refresh only needs channel artwork/metadata and the
// newest episode. DOMParser-ing a whole feed (often hundreds of items
// with full show notes) for every subscription is the refresh hot
// path, especially in Safari's installed-app process. This scanner
// works on the XML string: it reads channel fields from the head of
// the channel, finds item boundaries, compares only pubDates to pick
// the newest item, and extracts fields from that one item. It is not
// a general XML parser — loadShow/parseRss remain the full-fidelity
// path for show/episode pages. CDATA and XML entities are decoded;
// nested markup inside description/content is preserved as text for
// the same fields parseRss would return (notesHtml is omitted: the
// latest snapshot strips it anyway, and episode pages refetch RSS).
function decodeXmlText(value) {
  let text = String(value ?? '');
  text = text.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  return text
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .trim();
}

function xmlTagPattern(name) {
  return name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// First <name ...>...</name> or <name .../> in xml. Returns
// { attrs, text } with entity-decoded attribute values and text.
function firstXmlTag(xml, names) {
  for (const name of names) {
    const tag = xmlTagPattern(name);
    const re = new RegExp(`<${tag}(\\s[^>]*)?(?:/>|>([\\s\\S]*?)</${tag}\\s*>)`, 'i');
    const match = re.exec(xml);
    if (match) return { attrs: match[1] || '', text: decodeXmlText(match[2] || '') };
  }
  return null;
}

function xmlAttr(attrs, name) {
  const re = new RegExp(`(?:^|\\s)${xmlTagPattern(name)}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
  const match = re.exec(String(attrs || ''));
  return match ? decodeXmlText(match[1] ?? match[2] ?? '') : '';
}

function xmlText(xml, names) {
  return firstXmlTag(xml, names)?.text || '';
}

function stripXmlHtml(html) {
  return decodeXmlText(String(html || '').replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function parseLatestDuration(text) {
  const t = String(text || '').trim();
  if (!t) return null;
  if (/^\d+$/.test(t)) return Number(t);
  const parts = t.split(':').map(Number);
  if (parts.some(Number.isNaN)) return null;
  return parts.reduce((acc, n) => acc * 60 + n, 0);
}

export function parseLatestRss(feedXml, feedUrl) {
  const xml = String(feedXml || '');
  if (!/<(?:rss|feed|channel)[\s>]/i.test(xml)) {
    throw new Error('Feed is not valid XML.');
  }
  const channelStart = xml.search(/<channel[\s>]/i);
  const headStart = channelStart >= 0 ? channelStart : 0;
  const firstItemAt = xml.search(/<item[\s>]/i);
  const head = xml.slice(headStart, firstItemAt >= 0 ? firstItemAt : xml.length);

  const channelImage = xmlAttr(firstXmlTag(head, ['itunes:image'])?.attrs, 'href')
    || xmlText(head, ['url']);
  const fundingTag = firstXmlTag(head, ['podcast:funding']);
  const funding = fundingTag && xmlAttr(fundingTag.attrs, 'url')
    ? { url: xmlAttr(fundingTag.attrs, 'url'), message: fundingTag.text }
    : null;
  const categories = [...head.matchAll(/<itunes:category(\s[^>]*)?\/?>/gi)]
    .map((m) => xmlAttr(m[1], 'text')).filter(Boolean);
  const show = {
    feedId: null,
    podcastGuid: xmlText(head, ['podcast:guid']),
    title: xmlText(head, ['title']) || feedUrl,
    author: xmlText(head, ['itunes:author', 'managingEditor', 'author']),
    feedUrl,
    link: xmlText(head, ['link']),
    description: stripXmlHtml(xmlText(head, ['description', 'itunes:summary'])),
    image: channelImage,
    language: xmlText(head, ['language']),
    categories,
    episodeCount: null,
    newestEpisode: '',
    itunesId: null,
    explicit: /^(yes|true|explicit)$/i.test(xmlText(head, ['itunes:explicit'])),
    funding,
    liveItem: null,
  };

  // Pick the newest item by pubDate without extracting every field
  // from every item. Items without a usable date keep feed order
  // (feeds are conventionally newest-first).
  let best = null;
  let bestTime = -Infinity;
  let itemCount = 0;
  for (const match of xml.matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item\s*>/gi)) {
    itemCount += 1;
    const itemXml = match[1];
    const pub = xmlText(itemXml, ['pubDate', 'dc:date']);
    const time = pub ? Date.parse(pub) : NaN;
    const score = Number.isFinite(time) ? time : -Infinity;
    if (!best || score > bestTime) {
      best = { xml: itemXml, pub, time };
      bestTime = score;
    }
  }
  if (!best) return { show, episode: null, itemCount: 0 };

  const item = best.xml;
  const enclosure = firstXmlTag(item, ['enclosure']);
  const chaptersTag = firstXmlTag(item, ['podcast:chapters']);
  const transcripts = [...item.matchAll(/<podcast:transcript(\s[^>]*)?\/?>/gi)]
    .map((m) => ({
      url: xmlAttr(m[1], 'url'),
      type: xmlAttr(m[1], 'type'),
      language: xmlAttr(m[1], 'language'),
    }))
    .filter((t) => t.url);
  const soundbites = [...item.matchAll(/<podcast:soundbite(\s[^>]*)?(?:\/>|>([\s\S]*?)<\/podcast:soundbite\s*>)/gi)]
    .map((m) => ({
      start: Number(xmlAttr(m[1], 'startTime')),
      duration: Number(xmlAttr(m[1], 'duration')),
      title: decodeXmlText(m[2] || ''),
    }))
    .filter((s) => Number.isFinite(s.start));
  const persons = [...item.matchAll(/<podcast:person(\s[^>]*)?(?:\/>|>([\s\S]*?)<\/podcast:person\s*>)/gi)]
    .map((m) => ({
      name: decodeXmlText(m[2] || ''),
      role: xmlAttr(m[1], 'role'),
      href: xmlAttr(m[1], 'href'),
      img: xmlAttr(m[1], 'img'),
    }))
    .filter((p) => p.name);
  const episode = {
    episodeId: null,
    guid: xmlText(item, ['guid']),
    title: xmlText(item, ['title']) || 'Untitled episode',
    feedUrl,
    published: Number.isFinite(best.time) ? new Date(best.time).toISOString() : '',
    durationSec: parseLatestDuration(xmlText(item, ['itunes:duration'])),
    description: xmlText(item, ['description', 'itunes:summary']),
    audioUrl: xmlAttr(enclosure?.attrs, 'url'),
    audioType: xmlAttr(enclosure?.attrs, 'type'),
    link: xmlText(item, ['link']),
    image: xmlAttr(firstXmlTag(item, ['itunes:image'])?.attrs, 'href') || channelImage,
    episodeNumber: Number(xmlText(item, ['itunes:episode'])) || null,
    persons,
    chaptersUrl: xmlAttr(chaptersTag?.attrs, 'url'),
    transcripts,
    soundbites,
  };
  show.episodeCount = itemCount;
  show.newestEpisode = episode.published;
  return { show, episode, itemCount };
}

// Show-page episode list pagination. The full feed is still fetched
// and parsed on demand; only DOM rendering is capped, so a show with
// hundreds of episodes does not create hundreds of rows up front.
export const EPISODE_PAGE_SIZE = 25;

export function episodePage(total, visibleCount, pageSize = EPISODE_PAGE_SIZE) {
  const count = Math.max(0, Math.floor(Number(total) || 0));
  const size = Math.max(1, Math.floor(Number(pageSize) || EPISODE_PAGE_SIZE));
  const requested = Math.floor(Number(visibleCount) || size);
  const visible = Math.min(count, Math.max(Math.min(size, count), requested));
  return {
    visible,
    remaining: count - visible,
    nextVisible: Math.min(count, visible + size),
  };
}
