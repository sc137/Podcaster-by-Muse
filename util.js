// util.js — pure helpers shared by the PWA and Node tests. No DOM access.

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

/** Stable key for an episode across sources: guid, else audio URL, else id. */
export function episodeKey(ep) {
  if (!ep) return '';
  return String(ep.guid || ep.audioUrl || ep.episodeId || ep.title || '');
}

export function clamp(n, min, max) {
  return Math.min(max, Math.max(min, n));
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
