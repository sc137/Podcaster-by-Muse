// Podcast Robot Player — a local-first podcast PWA.
// No build step, no accounts, no analytics. All user data stays in
// localStorage / IndexedDB on this device.
//
// Data sources:
//   - Podcast Robot MCP (https://podcastindexrobot.com/mcp) — keyless
//     Podcast Index data: search, trending, show metadata, and live
//     shows (live_now), tried first for those. Browser access is
//     per-origin allow-listed; https://sc137.github.io was added
//     2026-12-23 (verified live). See robot.js for protocol details
//     and the domain-move caveat.
//   - Each show's RSS feed directly — tried FIRST for episode lists
//     (freshest: directories crawl feeds on their own schedule and can
//     lag days behind a new episode; richest: full show notes,
//     chapters, transcripts, persons) when the feed host allows CORS.
//     Robot covers CORS-blocked feeds and fills metadata gaps.
//   3. Podcast Index API directly (https://api.podcastindex.org) when
//      the user has pasted their own free API key+secret into Settings
//      (optional fallback; stored only in localStorage, excluded from
//      JSON backups). The API sends CORS headers allowing browser
//      calls (verified 2026-12-23).
//   4. Apple Podcasts search/lookup API (CORS-enabled) for search and,
//      when RSS is CORS-blocked, episode lists. Apple episodes lack the
//      RSS-only extras; the UI says so when this fallback serves a list.
// This app is static files only: no server of its own and no push
// backend. Advanced settings optionally accept the user's OWN feed
// proxy (e.g. a personal Cloudflare Worker) as a CORS fallback; see
// fetchFeedText in util.js for the direct-first privacy ordering.

import { parseOPML, generateOPML, mergeSubscriptions, normalizeFeedUrl } from './opml.js';
import { findAppleMatch, appleIdOf, mapAppleLookup, isCacheFresh } from './apple.js';
import { createPodcastIndexClient } from './podcastindex.js';
import { createRobotClient } from './robot.js';
import {
  DEFAULT_ONBOARDING_TOPICS, PRESET_TOPICS, shouldShowOnboarding,
  detectPlatform, installInstructions, normalizeTopics, parseTopicInput,
} from './onboarding.js';
import { escapeHtml as esc, formatTime, formatDuration, formatBytes, formatDate, splitTimecodes, episodeKey, clamp, isHlsStream, clampTrimDb, trimToVolume, formatTrimDb, TRIM_MIN_DB, TRIM_MAX_DB, liveItemsSignature, shouldDeferLiveRefresh, refreshOutcome, normalizeChapters, previousChapterTarget, nextChapterTarget, pruneTimestampedCache, pruneOldProgress, formatStorageStatus, normalizeDismissedLatest, pruneDismissedLatest, filterDismissedLatest, normalizeDownloadRetention, normalizeShowDownloadRetention, normalizeShowDownloadRetentionMap, effectiveDownloadRetention, afterFinishingDecision, selectKeepLatestPrune, isPrivateFeedUrl, safeHttpUrl, upgradeArtworkUrl, pickArtwork, validateProxyTemplate, isProxyConfigured, fetchFeedText, parseLatestRss, EPISODE_PAGE_SIZE, episodePage } from './util.js';

const $ = (sel, root = document) => root.querySelector(sel);
const viewEl = $('#view');
const audio = $('#audio');

const APP_VERSION = '1.12.6';
// Featured in Settings -> About, under the version line.
const FEATURED_SHOW = {
  title: 'Beyond the Headlines',
  feedUrl: 'https://sc137.github.io/beyond-the-headlines/feed.xml',
};
const DEFAULT_TOPICS = DEFAULT_ONBOARDING_TOPICS;

// ---------------------------------------------------------------- storage
// Disposable Apple directory caches are the first thing sacrificed if
// localStorage fills up; the callback is registered once those caches
// exist (below). User data itself is never pruned to make room.
let pruneDisposableCaches = null;
let storageQuotaWarned = false;
function warnStorageQuota() {
  if (storageQuotaWarned) return;
  storageQuotaWarned = true;
  toast('Browser storage is full or unavailable, so the latest change may not be saved. Export a JSON backup from Settings → Your Data.', 9000, { error: true });
}
const LS = {
  get(key, fallback) {
    try {
      const raw = localStorage.getItem(`prp.${key}`);
      return raw === null ? fallback : JSON.parse(raw);
    } catch { return fallback; }
  },
  set(key, value) {
    const serialized = JSON.stringify(value);
    try {
      localStorage.setItem(`prp.${key}`, serialized);
      return true;
    } catch {
      // Prune lookup/resolve caches first, then retry this write once.
      // If the failing write is itself a cache, the pruned in-memory
      // cache is what gets retried by the caller on its next write;
      // do not resurrect the oversized value here.
      let pruned = false;
      try { pruned = Boolean(pruneDisposableCaches?.()); } catch { /* keep running */ }
      if (pruned && key !== 'appleLookupCache' && key !== 'appleResolveCache') {
        try {
          localStorage.setItem(`prp.${key}`, serialized);
          return true;
        } catch { /* still full: warn below */ }
      }
      warnStorageQuota();
      return false;
    }
  },
  remove(key) {
    try { localStorage.removeItem(`prp.${key}`); } catch { /* unavailable */ }
  },
};

let subscriptions = LS.get('subscriptions', []);
let settings = Object.assign({
  topics: DEFAULT_TOPICS,
  skipBack: 15,
  skipForward: 30,
  speed: 1,
  autoCheck: true,
  backgroundCheck: true,
  // Car/headset next/previous-track buttons skip within the episode
  // instead of changing episode (AVRCP head units send track buttons).
  carSkip: true,
  // Download retention: 'off' | 'after-finishing' | 'keep-latest'.
  // Per-show overrides live in showDownloadRetention (Show Settings).
  downloadRetention: 'off',
  piApiKey: '',
  piApiSecret: '',
  // Optional bring-your-own CORS proxy URL template ({url} placeholder).
  // May contain a secret path segment: device-only, excluded from
  // JSON backups, never logged/toasted. See Settings -> Advanced.
  feedProxyUrl: '',
  onboarded: false,
}, LS.get('settings', {}));
let progress = LS.get('progress', {});       // episodeKey -> {pos, dur, updatedAt, ep, show}
let played = new Set(LS.get('played', []));  // episodeKeys
let queue = LS.get('queue', []);             // [{ep, show}]
let latestByFeed = LS.get('latest', {});     // feedUrl -> episode snapshot
let ackedLatest = LS.get('ackedLatest', {}); // feedUrl -> episodeKey last seen in Library
let dismissedLatest = normalizeDismissedLatest(LS.get('dismissedLatest', {})); // episodeKey -> dismissed-at ISO
let lastCheckAt = LS.get('lastCheckAt', null);
let feedCheckAt = LS.get('feedCheckAt', {}); // normalized feedUrl -> epoch ms of last latest check
let volumeTrims = LS.get('volumeTrims', {}); // normalized feedUrl -> trim dB (-6..+6)
settings.downloadRetention = normalizeDownloadRetention(settings.downloadRetention);
// normalized feedUrl -> 'keep-all' | 'after-finishing' | 'keep-latest'
// (absence = use the global setting)
let showDownloadRetention = normalizeShowDownloadRetentionMap(
  Object.fromEntries(Object.entries(LS.get('showDownloadRetention', {}) || {})
    .map(([feedUrl, value]) => [normalizeFeedUrl(feedUrl), value])));

const saveSubs = () => { LS.set('subscriptions', subscriptions); mirrorToIdb(); };
const saveSettings = () => { LS.set('settings', settings); mirrorToIdb(); };
const saveProgress = () => LS.set('progress', progress);
const savePlayed = () => LS.set('played', [...played]);
const saveQueue = () => LS.set('queue', queue);
const saveLatest = () => { LS.set('latest', latestByFeed); mirrorToIdb(); };
const saveDismissedLatest = () => LS.set('dismissedLatest', dismissedLatest);
const saveVolumeTrims = () => LS.set('volumeTrims', volumeTrims);
const saveShowDownloadRetention = () => LS.set('showDownloadRetention', showDownloadRetention);

function toast(msg, ms = 3600, { error = false, actionLabel = '', onAction = null } = {}) {
  const el = $('#toast');
  el.replaceChildren(document.createTextNode(msg));
  if (actionLabel && typeof onAction === 'function') {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'toast-action';
    button.textContent = actionLabel;
    button.addEventListener('click', () => {
      clearTimeout(toast._t);
      el.classList.add('hidden');
      onAction();
    }, { once: true });
    el.appendChild(button);
  }
  el.classList.toggle('error', error);
  el.setAttribute('role', error ? 'alert' : 'status');
  el.classList.remove('hidden');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.add('hidden'), ms);
}

// Persistent storage is a request, not a guarantee: browsers may deny
// it, and clearing site data / deleting an installed app can still
// remove local data. Ask silently at moments that show real use
// (first subscription, install acceptance, installed launch), at most
// once per such milestone, and record the outcome for Settings.
let storagePersistRecord = LS.get('storagePersist', null);
let storagePersistRequest = null;
const storagePersistReasonsTried = new Set();
let storageStatus = {
  usage: null,
  quota: null,
  persisted: storagePersistRecord?.status === 'granted' ? true
    : storagePersistRecord?.status === 'denied' ? false : null,
  downloadsCount: null,
  downloadsBytes: null,
  checkedAt: 0,
  loading: false,
};

function recordStoragePersist(status, reason) {
  storagePersistRecord = { status, reason, at: new Date().toISOString() };
  storageStatus.persisted = status === 'granted' ? true : status === 'denied' ? false : null;
  LS.set('storagePersist', storagePersistRecord);
}

async function refreshStorageStatus({ force = false } = {}) {
  if (storageStatus.loading) return storageStatus;
  if (!force && storageStatus.checkedAt && Date.now() - storageStatus.checkedAt < 30 * 1000) {
    return storageStatus;
  }
  storageStatus.loading = true;
  try {
    const storage = navigator.storage;
    const [estimate, persisted] = await Promise.all([
      typeof storage?.estimate === 'function'
        ? storage.estimate().catch(() => null) : Promise.resolve(null),
      typeof storage?.persisted === 'function'
        ? storage.persisted().catch(() => null) : Promise.resolve(null),
    ]);
    storageStatus.usage = Number.isFinite(estimate?.usage) ? estimate.usage : null;
    storageStatus.quota = Number.isFinite(estimate?.quota) ? estimate.quota : null;
    if (typeof persisted === 'boolean') storageStatus.persisted = persisted;
    storageStatus.downloadsCount = downloadedKeys.size;
    storageStatus.downloadsBytes = [...downloadedKeys.values()]
      .reduce((sum, size) => sum + (Number.isFinite(size) ? size : 0), 0);
  } catch {
    // Unsupported/failed estimate: Settings shows the graceful
    // unavailable line plus the exact download count/size if known.
    storageStatus.downloadsCount = downloadedKeys.size;
    storageStatus.downloadsBytes = [...downloadedKeys.values()]
      .reduce((sum, size) => sum + (Number.isFinite(size) ? size : 0), 0);
  } finally {
    storageStatus.checkedAt = Date.now();
    storageStatus.loading = false;
  }
  if (route.name === 'settings') render();
  return storageStatus;
}

async function requestPersistentStorage(reason) {
  if (storagePersistRequest) return storagePersistRequest;
  if (storagePersistReasonsTried.has(reason)) return storageStatus.persisted;
  // A denied request is not retried on every installed launch. A new
  // milestone (first subscription / install acceptance) may ask again,
  // because browser engagement/install state has materially changed.
  if (storagePersistRecord?.status === 'denied'
    && storagePersistRecord.reason === reason) return false;
  if (storagePersistRecord?.status === 'unsupported') return null;
  storagePersistReasonsTried.add(reason);
  storagePersistRequest = (async () => {
    const storage = navigator.storage;
    try {
      if (typeof storage?.persisted === 'function'
        && await storage.persisted().catch(() => false)) {
        recordStoragePersist('granted', reason);
        return true;
      }
      if (typeof storage?.persist !== 'function') {
        recordStoragePersist('unsupported', reason);
        return null;
      }
      const granted = await storage.persist();
      recordStoragePersist(granted ? 'granted' : 'denied', reason);
      return granted;
    } catch {
      recordStoragePersist('error', reason);
      return null;
    } finally {
      storagePersistRequest = null;
      refreshStorageStatus({ force: true }).catch(() => {});
    }
  })();
  return storagePersistRequest;
}

function requestPersistentStorageAfterFirstSubscription(previousCount, addedCount = 1) {
  if (previousCount === 0 && addedCount > 0) {
    requestPersistentStorage('first-subscription').catch(() => {});
  }
}

// ------------------------------------------------------- refresh feedback
// One state machine for every refresh affordance (app-bar icon, Library
// "Check now", Live now Refresh, show-page Refresh, Settings update
// check) so a tap always shows something: spinning while in flight,
// a brief check / warning / error state when it lands, then back to
// idle. State lives here, not in the DOM, so background re-renders
// (which rebuild #view) cannot lose it or leave a stuck spinner.
const REFRESH_FEEDBACK_MS = 1400;
const REFRESH_LABELS = {
  latest: { idle: 'Check now', busy: 'Checking…', success: 'Checked', partial: 'Checked with errors', error: 'Check failed' },
  live: { idle: 'Refresh', busy: 'Refreshing…', success: 'Refreshed', partial: 'Refreshed', error: 'Refresh failed' },
  show: { idle: 'Refresh', busy: 'Refreshing…', success: 'Refreshed', partial: 'Refreshed', error: 'Refresh failed' },
  update: { idle: 'Check for updates', busy: 'Checking…', success: 'Reloading…', partial: 'Reloading…', error: 'Check failed' },
};
const refreshFeedback = {
  latest: { status: 'idle', timer: null, seq: 0, restoreFocus: false },
  live: { status: 'idle', timer: null, seq: 0, restoreFocus: false },
  show: { status: 'idle', timer: null, seq: 0, restoreFocus: false, feedUrl: '' },
  update: { status: 'idle', timer: null, seq: 0, restoreFocus: false },
};
function refreshStatusFor(kind, feedUrl = '') {
  const state = refreshFeedback[kind];
  if (!state) return 'idle';
  // A show refresh in flight for a different show must not mark this
  // show's button busy/successful.
  if (kind === 'show' && feedUrl && state.feedUrl !== feedUrl) return 'idle';
  return state.status;
}
function refreshIconFor(status) {
  if (status === 'success') return '✓';
  if (status === 'partial' || status === 'error') return '!';
  return '↻';
}
function paintRefreshButton(el, kind, status) {
  const labels = REFRESH_LABELS[kind];
  if (!el || !labels) return;
  el.classList.toggle('is-busy', status === 'busy');
  el.classList.toggle('is-success', status === 'success');
  el.classList.toggle('is-partial', status === 'partial');
  el.classList.toggle('is-error', status === 'error');
  el.disabled = status !== 'idle';
  el.setAttribute('aria-busy', status === 'busy' ? 'true' : 'false');
  el.dataset.refreshStatus = status;
  if (el.id === 'refreshBtn') {
    const icon = el.querySelector('.refresh-icon');
    if (icon) icon.textContent = refreshIconFor(status);
    const label = status === 'busy' ? 'Checking for new episodes…'
      : status === 'success' ? 'Checked for new episodes'
      : status === 'partial' ? 'Checked for new episodes, some feeds failed'
      : status === 'error' ? 'Checking for new episodes failed'
      : 'Check for new episodes';
    el.setAttribute('aria-label', label);
    el.title = label;
  } else {
    el.innerHTML = `<span class="refresh-icon" aria-hidden="true">${refreshIconFor(status)}</span><span>${labels[status] || labels.idle}</span>`;
  }
}
function syncRefreshUi() {
  paintRefreshButton($('#refreshBtn'), 'latest', refreshStatusFor('latest'));
  document.querySelectorAll('[data-refresh-kind]').forEach((el) => {
    paintRefreshButton(el, el.dataset.refreshKind,
      refreshStatusFor(el.dataset.refreshKind, el.dataset.feed || ''));
  });
  // The "last checked / updated" line flashes once when a refresh
  // lands, then the class comes off with the button state.
  const latestDone = ['success', 'partial'].includes(refreshStatusFor('latest'));
  document.querySelectorAll('.last-checked').forEach((el) => el.classList.toggle('just-updated', latestDone));
  const liveDone = refreshStatusFor('live') === 'success';
  document.querySelectorAll('.live-updated').forEach((el) => el.classList.toggle('just-updated', liveDone));
}
function refreshButtonHtml(kind, action, { feedUrl = '', className = 'btn small refresh-btn' } = {}) {
  const status = refreshStatusFor(kind, feedUrl);
  const labels = REFRESH_LABELS[kind];
  return `<button class="${className}" data-action="${action}" data-refresh-kind="${kind}"${feedUrl ? ` data-feed="${esc(feedUrl)}"` : ''}
    ${status !== 'idle' ? 'disabled' : ''} aria-busy="${status === 'busy' ? 'true' : 'false'}">
    <span class="refresh-icon" aria-hidden="true">${refreshIconFor(status)}</span><span>${labels[status] || labels.idle}</span></button>`;
}
function setRefreshState(kind, status, { feedUrl, announce = '', restoreFocus = false } = {}) {
  const state = refreshFeedback[kind];
  if (!state) return;
  clearTimeout(state.timer);
  state.timer = null;
  state.seq += 1;
  const seq = state.seq;
  state.status = status;
  if (feedUrl !== undefined) state.feedUrl = feedUrl;
  if (status === 'busy' || restoreFocus) state.restoreFocus = restoreFocus;
  if (announce) {
    const live = $('#refreshStatus');
    if (live) live.textContent = announce;
  }
  syncRefreshUi();
  if (['success', 'partial', 'error'].includes(status)) {
    state.timer = setTimeout(() => {
      if (state.seq !== seq) return; // a newer refresh superseded this one
      state.status = 'idle';
      state.timer = null;
      syncRefreshUi();
      // Disabling the tapped button drops focus to <body>; give it
      // back when the button re-enables, unless the user moved on.
      if (state.restoreFocus && document.activeElement === document.body) {
        const el = kind === 'latest'
          ? ($('#refreshBtn')?.dataset.refreshStatus === 'idle' ? document.querySelector('[data-refresh-kind="latest"]') || $('#refreshBtn') : null)
          : document.querySelector(`[data-refresh-kind="${kind}"]`);
        el?.focus?.();
      }
      state.restoreFocus = false;
    }, REFRESH_FEEDBACK_MS);
  }
}

// ------------------------------------------------------------- API layer
function prefs() {
  return {
    topics: settings.topics,
    // Feed IDs must be strings: Robot returns an empty response for
    // every tool when follows contains numbers (verified 2026-12-24 —
    // this silently killed Live now, which has no fallback source).
    // Private/member feed URLs are credentials: never send them to
    // Robot as ranking hints. Public feed URLs and feed IDs are fine.
    follows: subscriptions
      .map((s) => s.feedId || (isPrivateFeedUrl(s.feedUrl) ? null : s.feedUrl))
      .filter(Boolean).map(String),
  };
}

// Keyless default source. The client serializes + throttles calls and
// latches shut for the session if this origin is ever rejected (403),
// so every caller can simply fall through to the next source.
const robot = createRobotClient({ prefs: () => prefs(), appVersion: APP_VERSION });

// --------------------------- feed proxy (optional, user's own)
function proxyConfigured() {
  return isProxyConfigured(settings.feedProxyUrl);
}

// --------------------------------- Podcast Index (optional own key)
function piConfigured() {
  return Boolean(settings.piApiKey?.trim() && settings.piApiSecret?.trim());
}
function piClient() {
  return createPodcastIndexClient({
    apiKey: settings.piApiKey.trim(),
    apiSecret: settings.piApiSecret.trim(),
  });
}

function normalizeShow(raw) {
  if (!raw) return null;
  return {
    feedId: raw.feedId ?? null,
    podcastGuid: raw.podcastGuid || '',
    title: raw.title || raw.collectionName || 'Untitled show',
    author: raw.author || raw.artistName || '',
    feedUrl: raw.feedUrl || '',
    link: raw.link || raw.collectionViewUrl || '',
    description: stripHtml(raw.description || ''),
    image: raw.image || raw.artworkUrl600 || raw.artworkUrl100 || '',
    language: raw.language || '',
    categories: raw.categories || (raw.genres ? raw.genres : []),
    episodeCount: raw.episodeCount ?? raw.trackCount ?? null,
    newestEpisode: raw.newestEpisode || raw.releaseDate || '',
    itunesId: raw.itunesId ?? raw.collectionId ?? null,
    explicit: Boolean(raw.explicit),
    funding: raw.funding && raw.funding.url ? { url: raw.funding.url, message: raw.funding.message || '' } : null,
  };
}

function normalizeEpisode(raw, show) {
  return {
    episodeId: raw.episodeId ?? null,
    guid: raw.guid || '',
    title: raw.title || 'Untitled episode',
    feedUrl: raw.feedUrl || show?.feedUrl || '',
    published: raw.published || raw.pubDate || '',
    durationSec: raw.durationSec ?? null,
    description: raw.description || '',
    audioUrl: raw.audioUrl || '',
    audioType: raw.audioType || '',
    link: raw.link || '',
    image: raw.image || show?.image || '',
    episodeNumber: raw.episodeNumber ?? null,
    persons: raw.persons || [],
  };
}

async function itunesSearch(term, limit = 25) {
  const url = `https://itunes.apple.com/search?media=podcast&entity=podcast&limit=${limit}&term=${encodeURIComponent(term)}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Apple Podcasts search returned HTTP ${res.status}.`);
  const data = await res.json();
  return (data.results || []).map(normalizeShow).filter((s) => s.feedUrl);
}

// ------------------------------------------- Apple lookup episode fallback
// Lookup results are cached in localStorage (30 min) and in-flight requests
// deduped, to stay friendly to Apple's rate limits. Resolution of a feed
// URL to an Apple collectionId is cached too (including "no confident
// match", for a day) so OPML libraries do not re-search on every check.
const APPLE_LOOKUP_TTL = 30 * 60 * 1000;
const APPLE_RESOLVE_TTL = 24 * 60 * 60 * 1000;
// Hard bounds so disposable directory data cannot crowd out user data
// in localStorage's small quota. Lookup entries are only fresh for
// 30 minutes; keep a day for stale-while-revalidate-style reuse.
// Resolve entries are fresh for a day; a week bounds growth while
// avoiding repeat searches for a stable library.
const APPLE_LOOKUP_CACHE_MAX = 30;
const APPLE_LOOKUP_CACHE_MAX_AGE = 24 * 60 * 60 * 1000;
const APPLE_RESOLVE_CACHE_MAX = 200;
const APPLE_RESOLVE_CACHE_MAX_AGE = 7 * 24 * 60 * 60 * 1000;
let appleLookupCache = LS.get('appleLookupCache', {});   // itunesId -> {at, track, episodes}
let appleResolveCache = LS.get('appleResolveCache', {}); // feedUrl -> {at, itunesId|null}
const appleInFlight = new Map(); // cache key -> promise

function pruneAppleCache({ onlyIfChanged = false } = {}) {
  const before = Object.keys(appleLookupCache).length;
  appleLookupCache = pruneTimestampedCache(appleLookupCache, {
    maxEntries: APPLE_LOOKUP_CACHE_MAX,
    maxAgeMs: APPLE_LOOKUP_CACHE_MAX_AGE,
  });
  if (!onlyIfChanged || Object.keys(appleLookupCache).length !== before) {
    LS.set('appleLookupCache', appleLookupCache);
  }
}
function pruneAppleResolveCache({ onlyIfChanged = false } = {}) {
  const before = Object.keys(appleResolveCache).length;
  appleResolveCache = pruneTimestampedCache(appleResolveCache, {
    maxEntries: APPLE_RESOLVE_CACHE_MAX,
    maxAgeMs: APPLE_RESOLVE_CACHE_MAX_AGE,
  });
  if (!onlyIfChanged || Object.keys(appleResolveCache).length !== before) {
    LS.set('appleResolveCache', appleResolveCache);
  }
}
// Quota recovery: drop both disposable caches entirely (in memory and
// on disk) so LS.set can retry the user-data write that failed.
pruneDisposableCaches = () => {
  const hadEntries = Object.keys(appleLookupCache).length > 0
    || Object.keys(appleResolveCache).length > 0;
  appleLookupCache = {};
  appleResolveCache = {};
  LS.remove('appleLookupCache');
  LS.remove('appleResolveCache');
  return hadEntries;
};

/** Persist a resolved itunesId (and any Apple metadata) on the subscription. */
function persistItunesId(feedUrl, itunesId, appleShow = null) {
  if (!itunesId) return;
  const idx = subscriptions.findIndex((s) => normalizeFeedUrl(s.feedUrl) === normalizeFeedUrl(feedUrl));
  if (idx >= 0 && subscriptions[idx].itunesId !== itunesId) {
    subscriptions[idx] = { ...subscriptions[idx], itunesId };
    // Fill gaps only; never overwrite metadata the user/feed already gave.
    if (appleShow) {
      for (const field of ['author', 'image', 'description', 'link']) {
        if (!subscriptions[idx][field] && appleShow[field]) subscriptions[idx][field] = appleShow[field];
      }
    }
    saveSubs();
  }
  const registered = showRegistry.get(feedUrl);
  if (registered) registered.itunesId = itunesId;
}

/**
 * Resolve a show's Apple collectionId. Known id wins; otherwise search
 * Apple by title and accept only an exact feedUrl match (scheme/trailing
 * slash normalized). No confident match -> null, never a guess.
 */
async function resolveItunesId(show) {
  // Private feeds are never matched against directories: the lookup
  // would need the credential-bearing URL, and public episodes are
  // not a substitute for the member feed anyway.
  if (isPrivateFeedUrl(show?.feedUrl)) return null;
  if (show?.itunesId) return show.itunesId;
  const feedUrl = show?.feedUrl;
  if (!feedUrl) return null;
  const sub = subscriptions.find((s) => normalizeFeedUrl(s.feedUrl) === normalizeFeedUrl(feedUrl));
  if (sub?.itunesId) return sub.itunesId;
  const cached = appleResolveCache[feedUrl];
  if (isCacheFresh(cached, Date.now(), APPLE_RESOLVE_TTL)) return cached.itunesId;
  const title = (show.title || sub?.title || '').trim();
  if (!title || title === feedUrl) return null;
  const key = `resolve:${feedUrl}`;
  if (!appleInFlight.has(key)) {
    appleInFlight.set(key, (async () => {
      const results = await itunesSearch(title, 25);
      const match = findAppleMatch(results, feedUrl);
      const itunesId = appleIdOf(match);
      appleResolveCache[feedUrl] = { at: Date.now(), itunesId };
      pruneAppleResolveCache();
      if (itunesId) persistItunesId(feedUrl, itunesId, match);
      return itunesId;
    })().finally(() => appleInFlight.delete(key)));
  }
  return appleInFlight.get(key);
}

/**
 * Episodes + show metadata from Apple lookup. Throws when the show cannot
 * be resolved to an Apple id or Apple returns no episodes.
 */
async function appleEpisodes(showHint, { force = false } = {}) {
  const itunesId = await resolveItunesId(showHint);
  if (!itunesId) {
    throw new Error('Show not matched in the Apple Podcasts directory (no result with this exact feed URL).');
  }
  const cached = appleLookupCache[itunesId];
  // A manual refresh may bypass a stale-ish cache, but not hammer Apple
  // more than once per 5 minutes per show.
  const ttl = force ? 5 * 60 * 1000 : APPLE_LOOKUP_TTL;
  if (isCacheFresh(cached, Date.now(), ttl) && cached.episodes?.length) {
    return {
      track: cached.track,
      episodes: cached.episodes.map((ep) => ({ ...ep, feedUrl: showHint.feedUrl })),
      itunesId,
    };
  }
  const key = `lookup:${itunesId}`;
  if (!appleInFlight.has(key)) {
    appleInFlight.set(key, (async () => {
      const url = `https://itunes.apple.com/lookup?id=${itunesId}&entity=podcastEpisode&limit=100`;
      const res = await fetch(url);
      if (!res.ok) throw new Error(`Apple Podcasts lookup returned HTTP ${res.status}.`);
      const data = await res.json();
      const { track, episodes } = mapAppleLookup(data.results, showHint);
      if (!episodes.length) throw new Error('Apple Podcasts returned no episodes for this show.');
      const entry = { at: Date.now(), track, episodes };
      appleLookupCache[itunesId] = entry;
      pruneAppleCache();
      return { track, episodes, itunesId };
    })().finally(() => appleInFlight.delete(key)));
  }
  return appleInFlight.get(key);
}

/**
 * Search shows: Podcast Robot (keyless) -> Podcast Index (own key, if
 * configured) -> Apple Podcasts directory. Returns { shows, source, note };
 * note is set only when a fallback served the results.
 */
async function searchShows(query, limit = 25) {
  try {
    const shows = await robot.search(query, limit);
    return { shows, source: 'Podcast Robot', note: '' };
  } catch (robotErr) {
    if (piConfigured()) {
      try {
        const shows = await piClient().searchByTerm(query, limit);
        return {
          shows,
          source: 'Podcast Index',
          note: 'Podcast Robot is unavailable right now, so search is using your Podcast Index key.',
        };
      } catch { /* fall through to Apple */ }
    }
    const shows = await itunesSearch(query, limit);
    return {
      shows,
      source: 'Apple Podcasts',
      note: robotErr.kind === 'origin'
        ? 'Podcast Robot does not accept browser requests from this site, so search is using the Apple Podcasts directory.'
        : 'Podcast Robot is unavailable right now, so search is using the Apple Podcasts directory.',
    };
  }
}

/**
 * Trending shows: Podcast Robot (keyless) -> Podcast Index (own key, if
 * configured). Throws only when both are unavailable.
 */
async function trendingShows(limit = 20) {
  try {
    return await robot.trending(limit);
  } catch (robotErr) {
    if (piConfigured()) return piClient().trending(limit);
    throw robotErr;
  }
}

// ------------------------------------------------------------------- RSS
function stripHtml(html) {
  if (!html) return '';
  const doc = new DOMParser().parseFromString(String(html), 'text/html');
  return (doc.body.textContent || '').replace(/\s+/g, ' ').trim();
}

function childText(el, names) {
  for (const name of names) {
    const nodes = el.getElementsByTagName(name);
    // Only direct-ish matches matter here; feeds are flat enough in practice,
    // but prefer a direct child when one exists.
    for (const node of nodes) {
      if (node.parentNode === el) return (node.textContent || '').trim();
    }
    if (nodes.length && name.includes(':')) return (nodes[0].textContent || '').trim();
  }
  return '';
}

function parseDuration(text) {
  if (!text) return null;
  const t = text.trim();
  if (/^\d+$/.test(t)) return Number(t);
  const parts = t.split(':').map(Number);
  if (parts.some(Number.isNaN)) return null;
  return parts.reduce((acc, n) => acc * 60 + n, 0);
}

function parseRss(xmlText, feedUrl) {
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('Feed is not valid XML.');
  const channel = doc.querySelector('channel') || doc.documentElement;
  const imageEl = channel.getElementsByTagName('itunes:image')[0];
  const channelImage = imageEl?.getAttribute('href')
    || channel.querySelector(':scope > image > url')?.textContent?.trim() || '';
  let funding = null;
  const fundingEl = channel.getElementsByTagName('podcast:funding')[0];
  if (fundingEl?.getAttribute('url')) {
    funding = { url: fundingEl.getAttribute('url'), message: (fundingEl.textContent || '').trim() };
  }
  const show = {
    feedId: null,
    podcastGuid: childText(channel, ['podcast:guid']),
    title: childText(channel, ['title']) || feedUrl,
    author: childText(channel, ['itunes:author', 'managingEditor', 'author']),
    feedUrl,
    link: childText(channel, ['link']),
    description: stripHtml(childText(channel, ['description', 'itunes:summary'])),
    image: channelImage,
    language: childText(channel, ['language']),
    categories: [...channel.getElementsByTagName('itunes:category')].map((c) => c.getAttribute('text')).filter(Boolean),
    episodeCount: null,
    newestEpisode: '',
    itunesId: null,
    explicit: /^(yes|true|explicit)$/i.test(childText(channel, ['itunes:explicit'])),
    funding,
  };
  // Podcasting 2.0 live streams: <podcast:liveItem status="live"
  // start="..." end="..."> with title/enclosure/link children, a direct
  // child of <channel> (not an <item>, so it never enters the episode
  // list). Only a currently-live item is surfaced; scheduled/ended
  // items are parsed but not shown as live.
  const liveItems = [...channel.getElementsByTagName('podcast:liveItem')]
    .filter((el) => el.parentNode === channel)
    .map((el) => {
      const enclosure = el.getElementsByTagName('enclosure')[0];
      const start = el.getAttribute('start') || '';
      const end = el.getAttribute('end') || '';
      return {
        status: (el.getAttribute('status') || '').toLowerCase(),
        start,
        end,
        title: childText(el, ['title']) || 'Live show',
        guid: childText(el, ['guid']),
        description: stripHtml(childText(el, ['description'])),
        audioUrl: enclosure?.getAttribute('url') || '',
        audioType: enclosure?.getAttribute('type') || '',
        link: childText(el, ['link']),
        image: el.getElementsByTagName('itunes:image')[0]?.getAttribute('href') || channelImage,
        feedUrl,
        published: start,
        durationSec: null,
        persons: [],
        live: true,
        source: 'rss-live',
      };
    })
    .filter((item) => item.audioUrl);
  const nowMs = Date.now();
  show.liveItem = liveItems.find((item) => item.status === 'live'
    && (!item.end || Number.isNaN(Date.parse(item.end)) || Date.parse(item.end) > nowMs)) || null;
  const episodes = [...channel.getElementsByTagName('item')].map((item) => {
    const enclosure = item.getElementsByTagName('enclosure')[0];
    const epImage = item.getElementsByTagName('itunes:image')[0]?.getAttribute('href') || channelImage;
    const chaptersEl = item.getElementsByTagName('podcast:chapters')[0];
    const transcripts = [...item.getElementsByTagName('podcast:transcript')]
      .map((t) => ({ url: t.getAttribute('url'), type: t.getAttribute('type') || '', language: t.getAttribute('language') || '' }))
      .filter((t) => t.url);
    const soundbites = [...item.getElementsByTagName('podcast:soundbite')]
      .map((s) => ({ start: Number(s.getAttribute('startTime')), duration: Number(s.getAttribute('duration')), title: (s.textContent || '').trim() }))
      .filter((s) => Number.isFinite(s.start));
    const persons = [...item.getElementsByTagName('podcast:person')]
      .map((p) => ({ name: (p.textContent || '').trim(), role: p.getAttribute('role') || '', href: p.getAttribute('href') || '', img: p.getAttribute('img') || '' }))
      .filter((p) => p.name);
    const pub = childText(item, ['pubDate', 'dc:date']);
    return {
      episodeId: null,
      guid: childText(item, ['guid']),
      title: childText(item, ['title']) || 'Untitled episode',
      feedUrl,
      published: pub ? new Date(pub).toISOString() : '',
      durationSec: parseDuration(childText(item, ['itunes:duration'])),
      description: childText(item, ['description', 'itunes:summary']),
      notesHtml: childText(item, ['content:encoded']) || childText(item, ['description']),
      audioUrl: enclosure?.getAttribute('url') || '',
      audioType: enclosure?.getAttribute('type') || '',
      link: childText(item, ['link']),
      image: epImage,
      episodeNumber: Number(childText(item, ['itunes:episode'])) || null,
      persons,
      chaptersUrl: chaptersEl?.getAttribute('url') || '',
      transcripts,
      soundbites,
    };
  }).filter((ep) => ep.audioUrl || ep.title);
  if (episodes.length) {
    show.episodeCount = episodes.length;
    show.newestEpisode = episodes[0].published;
  }
  return { show, episodes };
}

/**
 * Fetch + parse a feed. Direct first, always: a readable public feed
 * never transits the user's proxy, and a private feed address reaches
 * that proxy only when the browser cannot read the feed directly
 * (CORS/network/timeout) and the user configured one in Advanced.
 * cache: 'no-store' — feed hosts like GitHub Pages send max-age=600,
 * and the HTTP cache must not serve a stale feed (hiding a
 * just-published episode) for up to 10 minutes. Each attempt has its
 * own timeout so a hanging host/proxy cannot delay fallbacks forever.
 * Returns parseRss output plus viaProxy for accurate source labels.
 */
async function fetchRss(feedUrl) {
  const { text, viaProxy } = await fetchFeedText(feedUrl, {
    proxyTemplate: settings.feedProxyUrl,
  });
  return { ...parseRss(text, feedUrl), viaProxy };
}

// When a configured proxy was tried and also failed (fetchFeedText
// kind 'proxy'), notices must say so — otherwise a directory fallback
// looks like the proxy was never attempted. Includes the worker's
// scrubbed error detail when present; plain language, no jargon.
function proxyTriedNote(rssError) {
  if (rssError?.kind !== 'proxy') return '';
  const detail = rssError.proxyError?.message || rssError.message || '';
  return ` Your feed proxy was tried but could not fetch it either${detail ? ` (${detail})` : ''}.`
    + " Check your worker's host allowlist and logs, and re-paste the current sample worker if it is older"
    + ' (Settings → Advanced has the proxy setup).';
}

const episodeCache = new Map(); // feedUrl -> {show, episodes, source, rssError}

// Fill empty metadata fields on `merged` from a directory show record
// (Robot / Podcast Index). Existing values always win.
function fillShowGaps(merged, record, feedUrl) {
  if (!record) return merged;
  for (const field of ['feedId', 'podcastGuid', 'funding', 'itunesId', 'image', 'author', 'description', 'link', 'categories', 'episodeCount']) {
    if ((!merged[field] || (Array.isArray(merged[field]) && !merged[field].length)) && record[field]) {
      merged[field] = record[field];
    }
  }
  if (!merged.title || merged.title === feedUrl) merged.title = record.title;
  return merged;
}


// Persist show metadata learned from RSS/directories back into the
// subscription record. OPML imports carry only title+feedUrl, so
// without this the Library has no artwork/author for imported shows
// (episode rows then fall back to the fox icon). Existing non-empty
// subscription fields win except image/author/description/link,
// which refresh from the feed. Private feeds reach here only via
// their own RSS (loadShow never sends them to directories).
function persistShowMetadata(merged, feedUrl, { deferSave = false } = {}) {
  const idx = subscriptions.findIndex((sub) => normalizeFeedUrl(sub.feedUrl) === normalizeFeedUrl(feedUrl));
  if (idx < 0 || !merged) return false;
  const sub = subscriptions[idx];
  const snap = snapshotShow(merged);
  const next = { ...sub };
  let changed = false;
  for (const field of ['feedId', 'podcastGuid', 'itunesId', 'funding']) {
    if (!next[field] && snap[field]) { next[field] = snap[field]; changed = true; }
  }
  for (const field of ['image', 'author', 'description', 'link']) {
    if (snap[field] && snap[field] !== next[field]) { next[field] = snap[field]; changed = true; }
  }
  if ((!next.title || next.title === feedUrl) && snap.title && snap.title !== feedUrl) {
    next.title = snap.title; changed = true;
  }
  if (changed) {
    next.feedUrl = sub.feedUrl; // keep the URL the user imported
    next.category = sub.category || '';
    subscriptions[idx] = next;
    if (!deferSave) saveSubs();
  }
  return changed;
}

// Artwork for an episode row: episode image, then the show object,
// then the subscription record for that feed (OPML-imported shows
// may have artwork only there after enrichment), then the fox icon.
function episodeArtwork(ep, show) {
  const feedUrl = show?.feedUrl || ep?.feedUrl || '';
  const sub = feedUrl
    ? subscriptions.find((s2) => normalizeFeedUrl(s2.feedUrl) === normalizeFeedUrl(feedUrl))
    : null;
  return pickArtwork(ep?.image, show?.image, sub?.image) || 'icon.svg';
}

const showHasGaps = (show) => !show.feedId || !show.funding || !show.itunesId || !show.image || !show.author;

// Feeds whose Robot metadata enrichment was already attempted this
// session, so a show that genuinely has no funding/feedId on record
// does not re-trigger a background call on every library check.
const robotEnrichAttempted = new Set();

/**
 * Episodes for a show, in fallback order:
 *   1. RSS, direct first (freshest — a just-published episode is in
 *      the feed before any directory crawls it — and richest: full
 *      notes, chapters, transcripts, persons). On a CORS/network
 *      failure only, fetchRss retries through the user's own proxy
 *      when one is configured in Advanced.
 *   2. Podcast Robot (keyless; covers CORS-blocked feeds. Skipped
 *      instantly once an Origin rejection is seen for this session)
 *   3. Podcast Index API episodes (only when the user configured a key)
 *   4. Apple Podcasts lookup (CORS-enabled; no RSS-only extras)
 * Private/member feeds (isPrivateFeedUrl) skip every directory
 * fallback: their URL is a credential and only ever goes to the
 * feed host itself, plus the user's own proxy when direct fetching
 * fails and they configured one.
 * Search/trending/live remain Robot-first; only episode lists are
 * RSS-first, because directories lag the feed (observed 2026-12-24:
 * Robot's latest episode was 4 days behind the feed).
 * Returns { show, episodes, source, rssError }. rssError is set whenever
 * the RSS feed itself could not be read, so the UI can explain why
 * notes/chapters/transcripts are missing even when a fallback served
 * the episode list. When a fallback serves the list, the episode page
 * still tries RSS directly for notes/extras (see loadEpisodeNotes).
 */
async function loadShow(showHint, { force = false } = {}) {
  const feedUrl = showHint.feedUrl;
  if (!force && episodeCache.has(feedUrl)) return episodeCache.get(feedUrl);
  // Private/member feed: the URL is a credential. Only the feed host
  // itself (and the user's own proxy, as a direct-fetch fallback) may
  // ever see it — no Robot/PI/Apple fallback, no directory enrichment.
  const privateFeed = isPrivateFeedUrl(feedUrl);
  const errors = [];

  // 1. RSS, direct first (own proxy only on CORS/network failure).
  let rssError = null;
  try {
    const { show, episodes, viaProxy } = await fetchRss(feedUrl);
    if (episodes.length) {
      const merged = { ...showHint, ...Object.fromEntries(Object.entries(show).filter(([, v]) => v !== '' && v !== null && !(Array.isArray(v) && !v.length))) };
      if (showHint.funding && !merged.funding) merged.funding = showHint.funding;
      if (showHint.feedId) merged.feedId = showHint.feedId;
      if (showHint.itunesId) merged.itunesId = showHint.itunesId;
      persistShowMetadata(merged, feedUrl);
      const result = { show: merged, episodes, source: viaProxy ? 'RSS feed (via your proxy)' : 'RSS feed', rssError: null };
      episodeCache.set(feedUrl, result);
      // Fill directory-only gaps (feedId, funding, itunesId, ...) from
      // Robot in the background — never delay the episode list for
      // metadata. Updates the cached result in place when it lands.
      if (!privateFeed && showHasGaps(merged) && !robot.blocked && !robotEnrichAttempted.has(feedUrl)) {
        robotEnrichAttempted.add(feedUrl);
        robot.podcast(merged.feedId || merged.podcastGuid || feedUrl)
          .then((robotShow) => {
            if (!robotShow) return;
            fillShowGaps(merged, robotShow, feedUrl);
            registerShows([merged]);
            const idx = subscriptions.findIndex((sub) => normalizeFeedUrl(sub.feedUrl) === normalizeFeedUrl(feedUrl));
            if (idx >= 0) {
              subscriptions[idx] = { ...subscriptions[idx], ...snapshotShow(merged), category: subscriptions[idx].category || '' };
              saveSubs();
            }
            if (route.name === 'show' && route.feedUrl === feedUrl) render();
          })
          .catch(() => { /* enrichment is best-effort */ });
      }
      return result;
    }
    rssError = new Error('Feed contained no episodes.');
    errors.push(`RSS: ${rssError.message}`);
  } catch (e) {
    rssError = e;
    errors.push(`RSS: ${e.message}`);
  }

  if (privateFeed) {
    const proxyNote = proxyConfigured()
      ? 'Your feed proxy was tried after the direct fetch failed; check its URL template, secret, and host allowlist in Settings → Advanced. '
        + 'The private address went only to your proxy — it was not sent to Podcast Robot, Podcast Index, or Apple Podcasts.'
      : 'For your privacy, the private feed address was not sent to Podcast Robot, Podcast Index, or Apple Podcasts — '
        + 'whoever holds that address can read the paid feed. Options: add your own feed proxy in Settings → Advanced '
        + '(for example a free Cloudflare Worker you control), subscribe to the public version of this show instead, '
        + 'or keep this feed in an app that can fetch it server-side.';
    throw Object.assign(
      new Error(
        'This is a private (member) feed, and its host does not allow browsers to read it directly, '
        + `so episodes cannot load here. ${proxyNote} `
        + `(${rssError ? rssError.message : 'Feed contained no episodes.'})`,
        { cause: rssError || undefined },
      ),
      { kind: 'private-feed', rssError },
    );
  }
  // 2. Podcast Robot (keyless). Covers CORS-blocked feeds; its episode
  // descriptions are truncated, so the episode page still prefers RSS
  // notes/extras whenever the feed itself loads (see loadEpisodeNotes).
  if (!robot.blocked) {
    try {
      const feedRef = showHint.feedId || showHint.podcastGuid || feedUrl;
      const episodes = await robot.episodes(feedRef, showHint, 100);
      if (episodes.length) {
        const merged = { ...showHint };
        // Fill metadata gaps (funding, feedId, itunesId, image, author)
        // from the Robot show record; best-effort, never blocks episodes.
        if (showHasGaps(merged)) {
          try {
            fillShowGaps(merged, await robot.podcast(feedRef), feedUrl);
          } catch { /* enrichment is best-effort */ }
        }
        persistShowMetadata(merged, feedUrl);
        const result = { show: merged, episodes, source: 'Podcast Robot', rssError };
        episodeCache.set(feedUrl, result);
        return result;
      }
      errors.push('Podcast Robot: no episodes returned');
    } catch (e) {
      errors.push(`Podcast Robot: ${e.message}`);
    }
  }

  // 3. Podcast Index API, when the user configured a key.
  if (piConfigured()) {
    try {
      const client = piClient();
      const episodes = await client.episodesByFeedUrl(feedUrl, showHint, 100);
      if (episodes.length) {
        const merged = { ...showHint };
        // Enrich gaps (funding, feedId, itunesId, image, author, ...) from
        // the Podcast Index record; best-effort, never blocks episodes.
        if (!merged.feedId || !merged.funding || !merged.image || !merged.author) {
          try {
            const piShow = await client.podcastByFeedUrl(feedUrl);
            if (piShow) {
              for (const field of ['feedId', 'podcastGuid', 'funding', 'itunesId', 'image', 'author', 'description', 'link', 'categories', 'episodeCount']) {
                if ((!merged[field] || (Array.isArray(merged[field]) && !merged[field].length)) && piShow[field]) {
                  merged[field] = piShow[field];
                }
              }
              if (!merged.title || merged.title === feedUrl) merged.title = piShow.title;
            }
          } catch { /* enrichment is best-effort */ }
        }
        persistShowMetadata(merged, feedUrl);
        const result = { show: merged, episodes, source: 'Podcast Index', rssError };
        episodeCache.set(feedUrl, result);
        return result;
      }
      errors.push('Podcast Index: no episodes returned');
    } catch (e) {
      errors.push(`Podcast Index: ${e.message}`);
    }
  }

  // 4. Apple Podcasts lookup.
  try {
    const { track, episodes, itunesId } = await appleEpisodes(showHint, { force });
    const appleShow = track ? normalizeShow(track) : null;
    persistItunesId(feedUrl, itunesId, appleShow);
    const merged = { ...showHint, itunesId };
    if (appleShow) {
      for (const field of ['author', 'image', 'description', 'link', 'categories']) {
        if ((!merged[field] || (Array.isArray(merged[field]) && !merged[field].length)) && appleShow[field]) {
          merged[field] = appleShow[field];
        }
      }
      if (!merged.title || merged.title === feedUrl) merged.title = appleShow.title;
    }
    persistShowMetadata(merged, feedUrl);
    const result = { show: merged, episodes, source: 'Apple Podcasts', rssError };
    episodeCache.set(feedUrl, result);
    return result;
  } catch (appleErr) {
    errors.push(`Apple Podcasts: ${appleErr.message}`);
    throw Object.assign(
      new Error(`Episodes unavailable. ${errors.join(' ')}`, { cause: appleErr }),
      { kind: 'unavailable', rssError },
    );
  }
}

// -------------------------------------------------------------- downloads
const IDB_NAME = 'podcast-robot-player';
function idb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 2);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('downloads')) db.createObjectStore('downloads', { keyPath: 'key' });
      // 'kv' mirrors subscriptions/latest for the service worker, which
      // cannot read localStorage. Used by Periodic Background Sync checks.
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function idbOp(mode, fn, store = 'downloads') {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const req = fn(tx.objectStore(store));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    tx.oncomplete = () => db.close();
  });
}
const downloadsAll = () => idbOp('readonly', (s) => s.getAll()).catch(() => []);
const downloadGet = (key) => idbOp('readonly', (s) => s.get(key)).catch(() => null);
const downloadPut = (rec) => idbOp('readwrite', (s) => s.put(rec));
const downloadDelete = (key) => idbOp('readwrite', (s) => s.delete(key));

let downloadedKeys = new Map(); // episodeKey -> size
async function refreshDownloadIndex() {
  const all = await downloadsAll();
  downloadedKeys = new Map(all.map((d) => [d.key, d.size]));
  return all;
}

const downloading = new Set();
async function downloadEpisode(ep, show) {
  if (ep.live) { toast('Live shows cannot be downloaded — they are only on now.'); return; }
  const key = episodeKey(ep);
  if (downloading.has(key) || downloadedKeys.has(key)) return;
  downloading.add(key);
  render();
  try {
    let res;
    try {
      res = await fetch(ep.audioUrl);
    } catch (e) {
      throw new Error('Download blocked: the audio host does not allow browsers to download this file. Streaming still works.', { cause: e });
    }
    if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}.`);
    const blob = await res.blob();
    await downloadPut({
      key,
      ep: snapshotEpisode(ep),
      show: snapshotShow(show),
      blob,
      size: blob.size,
      type: blob.type || ep.audioType || 'audio/mpeg',
      downloadedAt: new Date().toISOString(),
    });
    downloadedKeys.set(key, blob.size);
    // Keep-only-latest: a completed download prunes older downloads
    // of the same show (never the currently loaded episode).
    const pruned = await pruneKeepLatestDownloads(show?.feedUrl || ep.feedUrl);
    // Downloading an already-played episode under after-finishing
    // schedules its deletion after the same grace period.
    if (played.has(key)) scheduleRetentionDelete(key).catch(() => {});
    refreshStorageStatus({ force: true }).catch(() => {});
    toast(pruned.length
      ? `Downloaded (${formatBytes(blob.size)}). Deleted ${pruned.length} older download${pruned.length === 1 ? '' : 's'} of this show (keep only latest).`
      : `Downloaded (${formatBytes(blob.size)}).`, pruned.length ? 6000 : 3600);
  } catch (e) {
    toast(e.message, 6000);
  } finally {
    downloading.delete(key);
    render();
  }
}

function snapshotShow(show) {
  if (!show) return null;
  const { feedId, podcastGuid, title, author, feedUrl, link, description, image, itunesId, funding } = show;
  return { feedId, podcastGuid, title, author, feedUrl, link, description, image: upgradeArtworkUrl(image), itunesId, funding };
}
function snapshotEpisode(ep) {
  const { notesHtml, ...rest } = ep;
  return rest;
}

// --------------------------------------------------- download retention
// Global policy in Settings -> Your Data, per-show override in Show
// Settings. 'after-finishing' deletes an episode's download a short
// grace period after it is marked played (finished, dismissed, or
// manual), so Undo / mark-unplayed can cancel it; the currently
// loaded episode is never deleted — deletion defers until another
// episode loads. 'keep-latest' keeps one download per show (newest
// by published date), pruned when a download completes and
// immediately when the user selects it. 'keep-all' per show exempts
// that show from both. Decision logic lives in util.js.
const RETENTION_GRACE_MS = 10 * 1000;
const pendingRetentionDeletes = new Map(); // episodeKey -> {timer, feedUrl, title}
const deferredRetentionDeletes = new Map(); // episodeKey -> {feedUrl, title}

function showRetentionForFeed(feedUrl) {
  if (!feedUrl) return 'global';
  return normalizeShowDownloadRetention(showDownloadRetention[normalizeFeedUrl(feedUrl)]);
}

function effectiveRetentionForFeed(feedUrl) {
  return effectiveDownloadRetention(settings.downloadRetention, showRetentionForFeed(feedUrl));
}

function retentionLabel(value) {
  return {
    off: 'Off',
    'keep-all': 'Keep all',
    'after-finishing': 'Delete after finishing',
    'keep-latest': 'Keep only latest',
  }[value] || 'Off';
}

/** Delete downloads by key, protecting the loaded episode. Returns deleted keys. */
async function deleteDownloadsByKey(keys) {
  const currentKey = current ? episodeKey(current.ep) : '';
  const deleted = [];
  for (const key of keys) {
    if (!key || key === currentKey || !downloadedKeys.has(key)) continue;
    cancelRetentionDelete(key);
    await downloadDelete(key).catch(() => {});
    downloadedKeys.delete(key);
    deleted.push(key);
  }
  if (deleted.length) {
    downloadsList = await refreshDownloadIndex();
    refreshStorageStatus({ force: true }).catch(() => {});
    updatePlayerUi();
    render();
  }
  return deleted;
}

/**
 * Keep-only-latest prune. With a feedUrl, only that show is
 * considered (download completed / per-show setting chosen); without
 * one, every show whose effective policy is keep-latest (global
 * setting chosen). Shows set to keep-all / after-finishing are exempt
 * via the effective-policy check in selectKeepLatestPrune.
 */
async function pruneKeepLatestDownloads(feedUrl = '') {
  const all = await downloadsAll();
  const wantedFeed = feedUrl ? normalizeFeedUrl(feedUrl) : '';
  const entries = all
    .map((d) => ({
      key: d.key,
      feedKey: normalizeFeedUrl(d.show?.feedUrl || d.ep?.feedUrl || ''),
      published: d.ep?.published,
      downloadedAt: d.downloadedAt,
    }))
    .filter((entry) => entry.feedKey && (!wantedFeed || entry.feedKey === wantedFeed));
  const doomed = selectKeepLatestPrune(entries, {
    currentKey: current ? episodeKey(current.ep) : '',
    retentionForFeed: (feedKey) => effectiveRetentionForFeed(feedKey),
  });
  return deleteDownloadsByKey(doomed);
}

function cancelRetentionDelete(key) {
  const pending = pendingRetentionDeletes.get(key);
  if (pending) {
    clearTimeout(pending.timer);
    pendingRetentionDeletes.delete(key);
  }
  deferredRetentionDeletes.delete(key);
}

function cancelAllRetentionDeletes() {
  for (const pending of pendingRetentionDeletes.values()) clearTimeout(pending.timer);
  pendingRetentionDeletes.clear();
  deferredRetentionDeletes.clear();
}

async function runRetentionDelete(key, { feedUrl = '', title = '' } = {}) {
  pendingRetentionDeletes.delete(key);
  // Recheck everything at fire time: policy may have changed, the
  // episode may have been marked unplayed, or it may be loaded now.
  if (!played.has(key) || !downloadedKeys.has(key)) return;
  const decision = afterFinishingDecision({
    globalValue: settings.downloadRetention,
    showValue: showRetentionForFeed(feedUrl),
    key,
    currentKey: current ? episodeKey(current.ep) : '',
  });
  if (decision === 'keep') return;
  if (decision === 'defer') {
    deferredRetentionDeletes.set(key, { feedUrl, title });
    return;
  }
  const deleted = await deleteDownloadsByKey([key]);
  if (deleted.length) {
    toast(title ? `Deleted download: ${title}.` : 'Deleted download of finished episode.', 5000);
  }
}

/** Called when an episode is marked played; schedules after-finishing deletion. */
async function scheduleRetentionDelete(key) {
  if (!key || !downloadedKeys.has(key) || pendingRetentionDeletes.has(key)) return;
  const rec = await downloadGet(key);
  if (!rec || !played.has(key)) return;
  const feedUrl = rec.show?.feedUrl || rec.ep?.feedUrl || '';
  const decision = afterFinishingDecision({
    globalValue: settings.downloadRetention,
    showValue: showRetentionForFeed(feedUrl),
    key,
    currentKey: '', // grace runs first; loaded-episode check happens at fire time
  });
  if (decision !== 'delete') return;
  const title = rec.ep?.title || '';
  const timer = setTimeout(() => {
    runRetentionDelete(key, { feedUrl, title }).catch(() => {});
  }, RETENTION_GRACE_MS);
  pendingRetentionDeletes.set(key, { timer, feedUrl, title });
}

/** A different episode just loaded: run deletions deferred while loaded. */
function processDeferredRetentionDeletes() {
  const currentKey = current ? episodeKey(current.ep) : '';
  for (const [key, info] of [...deferredRetentionDeletes]) {
    if (key === currentKey) continue;
    deferredRetentionDeletes.delete(key);
    runRetentionDelete(key, info).catch(() => {});
  }
}

/**
 * Apply a global retention choice. Selecting keep-only-latest prunes
 * existing downloads immediately (explicit user action) and reports
 * the count; after-finishing applies to episodes marked played from
 * now on, never retroactively.
 */
async function setGlobalDownloadRetention(value) {
  settings.downloadRetention = normalizeDownloadRetention(value);
  saveSettings();
  syncTrimUi(); // refresh "Use global (...)" labels
  if (settings.downloadRetention === 'keep-latest') {
    const pruned = await pruneKeepLatestDownloads();
    toast(pruned.length
      ? `Keep only latest per show: deleted ${pruned.length} older download${pruned.length === 1 ? '' : 's'}. Shows set to Keep all were not touched.`
      : 'Keep only latest per show: no older downloads to delete.', 6000);
  } else if (settings.downloadRetention === 'after-finishing') {
    toast('Downloads will be deleted after episodes are marked played.', 5000);
  } else {
    toast('Automatic download deletion is off.');
  }
  render();
}

/** Apply a per-show retention override; keep-only-latest prunes that show now. */
async function setShowDownloadRetention(feedUrl, value) {
  if (!feedUrl) return;
  const key = normalizeFeedUrl(feedUrl);
  const normalized = normalizeShowDownloadRetention(value);
  if (normalized === 'global') delete showDownloadRetention[key];
  else showDownloadRetention[key] = normalized;
  saveShowDownloadRetention();
  syncTrimUi();
  if (normalized === 'keep-latest') {
    const pruned = await pruneKeepLatestDownloads(feedUrl);
    toast(pruned.length
      ? `Keep only latest for this show: deleted ${pruned.length} older download${pruned.length === 1 ? '' : 's'}.`
      : 'Keep only latest for this show: no older downloads to delete.', 6000);
  } else {
    toast(normalized === 'global'
      ? `Downloads for this show follow the global setting (${retentionLabel(settings.downloadRetention)}).`
      : `Downloads for this show: ${retentionLabel(normalized)}.`, 5000);
  }
  render();
}

// ----------------------------------------------------------------- player
let current = null; // {ep, show}
let currentObjectUrl = null;
let sleepTimerId = null;
let sleepAtEpisodeEnd = false;
let lastProgressSave = 0;
// Manual volume slider (player sheet, hidden on iOS). Kept separate so
// it multiplies with the per-show trim instead of overwriting it.
let userVolume = 1;
// Chapters for the playing episode, loaded in the background from the
// feed-provided chaptersUrl (or reused from the episode page). When a
// non-empty list is present, the ⏮/⏭ transport buttons navigate
// chapters; otherwise they keep restart-episode / next-in-queue.
const chapterCache = new Map(); // episodeKey -> normalized chapters (may be [])
const chapterLoads = new Map(); // episodeKey -> in-flight Promise
let currentChaptersKey = '';
let currentChapters = [];

function cacheChapters(ep, chapters) {
  const key = episodeKey(ep);
  const normalized = normalizeChapters(chapters);
  if (key) chapterCache.set(key, normalized);
  if (current && key && episodeKey(current.ep) === key && !current.ep.live) {
    currentChaptersKey = key;
    currentChapters = normalized;
    updatePlayerUi();
  }
  return normalized;
}

function chaptersForCurrent() {
  if (!current || current.ep.live) return [];
  return currentChaptersKey === episodeKey(current.ep) ? currentChapters : [];
}

/**
 * Load chapters for an episode without blocking playback. The
 * chaptersUrl comes from the episode's own RSS item (for a private
 * feed, that item arrived via the user's proxy); the chapters file
 * itself is fetched directly — the private feed URL is never sent
 * anywhere. Any failure is silent and leaves the fallback
 * restart/queue behavior in place.
 */
function loadChaptersForEpisode(ep) {
  if (!ep || ep.live) return Promise.resolve([]);
  const key = episodeKey(ep);
  if (!key) return Promise.resolve([]);
  // Reuse chapters the episode page already loaded for this episode.
  if (episodeState?.ep && episodeKey(episodeState.ep) === key && episodeState.chapters?.length) {
    return Promise.resolve(cacheChapters(ep, episodeState.chapters));
  }
  if (chapterCache.has(key)) {
    const cached = chapterCache.get(key);
    if (current && episodeKey(current.ep) === key && !current.ep.live) {
      currentChaptersKey = key;
      currentChapters = cached;
      updatePlayerUi();
    }
    return Promise.resolve(cached);
  }
  if (chapterLoads.has(key)) return chapterLoads.get(key);
  if (current && episodeKey(current.ep) === key) {
    currentChaptersKey = key;
    currentChapters = [];
  }
  if (!ep.chaptersUrl) {
    chapterCache.set(key, []);
    return Promise.resolve([]);
  }
  const load = (async () => {
    try {
      const url = new URL(ep.chaptersUrl, ep.feedUrl || window.location.href);
      if (!/^https?:$/.test(url.protocol)) throw new Error('unsupported chapters URL');
      const response = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer' });
      if (!response.ok) throw new Error(`chapters HTTP ${response.status}`);
      const json = await response.json();
      return cacheChapters(ep, json?.chapters);
    } catch {
      return cacheChapters(ep, []);
    } finally {
      chapterLoads.delete(key);
    }
  })();
  chapterLoads.set(key, load);
  return load;
}

function seekToChapter(chapter) {
  if (!current || current.ep.live || !chapter) return;
  audio.currentTime = chapter.start;
  toast(chapter.title || 'Start of episode');
  updatePlayerUi();
}

/** ⏮ button: previous chapter when chapters exist, else restart. */
function playPrevious() {
  if (!current || current.ep.live) return;
  const target = previousChapterTarget(chaptersForCurrent(), audio.currentTime || 0);
  if (target) {
    seekToChapter(target);
  } else {
    audio.currentTime = 0;
    updatePlayerUi();
  }
}

/**
 * ⏭ button: next chapter when chapters exist; in the last chapter it
 * advances the queue when something is queued, else says so. Without
 * chapters it is next-in-queue, as before.
 */
async function playNext() {
  if (!current || current.ep.live) return;
  const chapters = chaptersForCurrent();
  if (!chapters.length) {
    await playNextInQueue();
    return;
  }
  const target = nextChapterTarget(chapters, audio.currentTime || 0);
  if (target) {
    seekToChapter(target);
  } else if (queue.length) {
    await playNextInQueue();
  } else {
    toast('Last chapter');
  }
}

/**
 * Sync a native range input's filled-track position for WebKit/Blink,
 * which have no ::-moz-range-progress equivalent. The value itself and
 * keyboard/pointer behavior remain entirely native.
 */
function syncSliderProgress(slider) {
  if (!slider) return;
  const min = Number(slider.min || 0);
  const max = Number(slider.max || 100);
  const value = Number(slider.value || 0);
  const pct = max > min ? clamp(((value - min) / (max - min)) * 100, 0, 100) : 0;
  slider.style.setProperty('--slider-progress', `${pct}%`);
  slider.style.setProperty('--control-value', String(value));
  slider.style.setProperty('--attr-min', String(min));
  slider.style.setProperty('--attr-max', String(max));
}

function syncVolumeUi() {
  const slider = $('#volume');
  if (!slider) return;
  const pct = Math.round(clamp(Number(slider.value) || 0, 0, 1) * 100);
  syncSliderProgress(slider);
  slider.setAttribute('aria-valuetext', `${pct} percent`);
  const output = $('#volumeValue');
  if (output) output.textContent = `${pct}%`;
}

// ------------------------------------------------------- per-show volume
// Trim is keyed by normalized feed URL. Live items from Podcast Robot
// carry no feed URL, so fall back to a subscription with the same
// feedId when the show itself cannot be identified by URL.
function trimFeedUrlFor(show, ep) {
  const feedUrl = show?.feedUrl || ep?.feedUrl || '';
  if (feedUrl) return feedUrl;
  const feedId = show?.feedId ?? ep?.feedId;
  if (feedId != null) {
    const sub = subscriptions.find((s) => String(s.feedId) === String(feedId));
    if (sub) return sub.feedUrl;
  }
  return '';
}

function trimDbForFeed(feedUrl) {
  if (!feedUrl) return 0;
  return clampTrimDb(volumeTrims[normalizeFeedUrl(feedUrl)] ?? 0);
}

function setTrimDbForFeed(feedUrl, trimDb) {
  if (!feedUrl) return;
  const key = normalizeFeedUrl(feedUrl);
  const db = Math.round(clampTrimDb(trimDb));
  if (db === 0) delete volumeTrims[key];
  else volumeTrims[key] = db;
  saveVolumeTrims();
  // Applies immediately when the trimmed show is the one playing
  // (including paused: the element volume is set now, heard on resume).
  if (current && normalizeFeedUrl(trimFeedUrlFor(current.show, current.ep)) === key) {
    applyVolume();
  }
  syncTrimUi();
}

/**
 * Set the element volume from the manual slider × the current show's
 * trim. Trim reserves 6 dB of headroom (see trimToVolume in util.js):
 * 0 dB trim ≈ 0.50 element volume, +6 dB = full volume. No WebAudio
 * gain stage — that would silence non-CORS audio. Note iOS Safari
 * ignores scripted volume on iPhone, so trim has no effect there.
 */
function applyVolume() {
  const trimDb = current ? trimDbForFeed(trimFeedUrlFor(current.show, current.ep)) : 0;
  audio.volume = clamp(userVolume * trimToVolume(trimDb), 0, 1);
}

/** Keep every trim slider/label on screen in step with stored values. */
function syncTrimUi() {
  document.querySelectorAll('[data-trim-slider]').forEach((slider) => {
    const db = trimDbForFeed(slider.dataset.feed);
    if (Number(slider.value) !== db) slider.value = String(db);
    syncSliderProgress(slider);
    slider.setAttribute('aria-valuetext', formatTrimDb(db));
    const label = slider.closest('.trimrow')?.querySelector('[data-trim-value]');
    if (label) label.textContent = formatTrimDb(db);
    const reset = slider.closest('.trimrow')?.querySelector('[data-action="reset-trim"]');
    if (reset) reset.disabled = db === 0;
  });
  const sheetSlider = $('#sheetTrim');
  if (sheetSlider && current) {
    const feedUrl = trimFeedUrlFor(current.show, current.ep);
    const db = trimDbForFeed(feedUrl);
    sheetSlider.disabled = !feedUrl;
    if (Number(sheetSlider.value) !== db) sheetSlider.value = String(db);
    syncSliderProgress(sheetSlider);
    sheetSlider.setAttribute('aria-valuetext', feedUrl ? formatTrimDb(db) : 'Unavailable');
    $('#sheetTrimValue').textContent = feedUrl ? formatTrimDb(db) : '—';
    $('#sheetTrimReset').disabled = !feedUrl || db === 0;
  }
  // Download-retention selects (show page + player sheet) follow the
  // stored per-show override; "Use global" names the global policy.
  document.querySelectorAll('[data-retention-select]').forEach((select) => {
    const value = showRetentionForFeed(select.dataset.feed);
    if (select.value !== value) select.value = value;
    const globalOption = select.querySelector('option[value="global"]');
    if (globalOption) {
      globalOption.textContent = `Use global (${retentionLabel(settings.downloadRetention)})`;
    }
  });
  const sheetRetention = $('#sheetRetention');
  if (sheetRetention && current) {
    const feedUrl = trimFeedUrlFor(current.show, current.ep);
    sheetRetention.disabled = !feedUrl;
    sheetRetention.value = feedUrl ? showRetentionForFeed(feedUrl) : 'global';
    const globalOption = sheetRetention.querySelector('option[value="global"]');
    if (globalOption) {
      globalOption.textContent = `Use global (${retentionLabel(settings.downloadRetention)})`;
    }
  }
}

function retentionOptionsHtml(selected) {
  const options = [
    ['global', `Use global (${retentionLabel(settings.downloadRetention)})`],
    ['keep-all', 'Keep all'],
    ['after-finishing', 'Delete after finishing'],
    ['keep-latest', 'Keep only latest'],
  ];
  return options.map(([value, label]) =>
    `<option value="${value}" ${value === selected ? 'selected' : ''}>${esc(label)}</option>`).join('');
}

// Show-page trim lives in a collapsed disclosure at the bottom of the
// episode list: useful, but not the first thing on a show's homepage.
// The summary is intentionally just "Show Settings"; the trim
// value appears only inside the expanded disclosure.
function trimDisclosureHtml(feedUrl) {
  const db = trimDbForFeed(feedUrl);
  return `<details class="trim-disclosure" data-disclosure-key="show-settings">
      <summary>Show Settings</summary>
      <div class="trimrow">
        <label for="showTrim">Volume for this show</label>
        <input id="showTrim" class="fader-slider trim-slider" type="range" min="${TRIM_MIN_DB}" max="${TRIM_MAX_DB}" step="1"
          value="${db}" data-trim-slider data-feed="${esc(feedUrl)}"
          aria-label="Volume trim for this show, in decibels" aria-valuetext="${esc(formatTrimDb(db))}"
          style="--slider-progress: ${((db - TRIM_MIN_DB) / (TRIM_MAX_DB - TRIM_MIN_DB)) * 100}%">
        <span class="trimvalue" data-trim-value>${esc(formatTrimDb(db))}</span>
        <button class="btn small" data-action="reset-trim" data-feed="${esc(feedUrl)}"
          ${db === 0 ? 'disabled' : ''}>Reset</button>
        <p class="hint">Per-show volume trim, −6 to +6 dB. To make room for
          boost, overall level is lowered a little: 0 dB plays below full
          volume and +6 dB reaches it. Turn the device volume up to compensate.</p>
      </div>
      <div class="field retention-field">
        <label for="showRetention">Downloads for this show</label>
        <select id="showRetention" data-retention-select data-feed="${esc(feedUrl)}">
          ${retentionOptionsHtml(showRetentionForFeed(feedUrl))}
        </select>
        <p class="hint">Overrides the global Delete downloads setting
          (Settings → Your Data) for this show only. Keep all exempts
          this show from automatic deletion.</p>
      </div>
    </details>`;
}

// Live streams: audio/mpeg plays directly. HLS (application/x-mpegURL,
// .m3u8) plays natively in Safari/iOS; Chromium/Firefox need hls.js,
// vendored pinned at vendor/hls.min.js (v1.7.5, Apache-2.0, license in
// vendor/hls.js-LICENSE.txt) and lazy-loaded only when an HLS stream is
// actually played, so the ~625 KB library costs nothing otherwise. It
// is deliberately not in the service-worker precache; the worker's
// runtime cache keeps a copy after first use.
let hlsInstance = null;
let hlsScriptPromise = null;
function destroyHls() {
  if (hlsInstance) {
    try { hlsInstance.destroy(); } catch { /* already gone */ }
    hlsInstance = null;
  }
}
function loadHlsScript() {
  if (window.Hls) return Promise.resolve(window.Hls);
  if (!hlsScriptPromise) {
    hlsScriptPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'vendor/hls.min.js';
      script.onload = () => (window.Hls ? resolve(window.Hls) : reject(new Error('HLS library did not load.')));
      script.onerror = () => { hlsScriptPromise = null; reject(new Error('HLS library could not be loaded.')); };
      document.head.appendChild(script);
    });
  }
  return hlsScriptPromise;
}
const nativeHls = () => Boolean(
  audio.canPlayType('application/vnd.apple.mpegurl')
  || audio.canPlayType('application/x-mpegURL'),
);

/**
 * Point the audio element at a stream/episode URL, attaching hls.js
 * when needed. Throws with a user-readable message when this browser
 * cannot play the stream at all.
 */
async function attachAudioSource(ep) {
  destroyHls();
  if (!isHlsStream(ep.audioUrl, ep.audioType) || nativeHls()) {
    audio.src = ep.audioUrl;
    return;
  }
  const Hls = await loadHlsScript().catch(() => null);
  if (!Hls || !Hls.isSupported()) {
    throw new Error('This live stream uses HLS, which this browser cannot play.');
  }
  audio.removeAttribute('src');
  hlsInstance = new Hls({ enableWorker: true });
  hlsInstance.on(Hls.Events.ERROR, (event, data) => {
    if (!data?.fatal) return;
    if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
      // Transient network trouble is common on live streams; retry the
      // manifest/segments before giving up.
      try { hlsInstance?.startLoad(); return; } catch { /* fall through */ }
    }
    if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
      try { hlsInstance?.recoverMediaError(); return; } catch { /* fall through */ }
    }
    toast('Live stream interrupted. It may have ended, or the connection dropped.', 5000);
    updatePlayerUi();
  });
  hlsInstance.loadSource(ep.audioUrl);
  hlsInstance.attachMedia(audio);
  // Wait briefly for the manifest so audio.play() has something to
  // play; on timeout/error, fall through and let play() surface it.
  const instance = hlsInstance;
  await new Promise((resolve) => {
    const timer = setTimeout(resolve, 10000);
    instance.once(Hls.Events.MANIFEST_PARSED, () => { clearTimeout(timer); resolve(); });
    instance.once(Hls.Events.ERROR, (event, data) => {
      if (data?.fatal) { clearTimeout(timer); resolve(); }
    });
  });
}

function isSubscribed(feedUrl) {
  const key = normalizeFeedUrl(feedUrl);
  return subscriptions.some((s) => normalizeFeedUrl(s.feedUrl) === key);
}

async function playEpisode(ep, show, { startAt = null } = {}) {
  if (!ep?.audioUrl && !downloadedKeys.has(episodeKey(ep))) {
    toast('This episode has no audio URL.');
    return;
  }
  const key = episodeKey(ep);
  if (current && episodeKey(current.ep) === key) {
    if (startAt !== null) { audio.currentTime = startAt; }
    // Pick up chapters if this copy of the episode carries a
    // chaptersUrl the playing snapshot lacked (e.g. RSS vs directory).
    if (!current.ep.chaptersUrl && ep.chaptersUrl) current.ep.chaptersUrl = ep.chaptersUrl;
    loadChaptersForEpisode(current.ep);
    applyVolume();
    await audio.play().catch(() => {});
    updatePlayerUi();
    return;
  }
  saveCurrentProgress();
  current = { ep: snapshotEpisode(ep), show: snapshotShow(show) };
  // The previously loaded episode is unloaded now, so any
  // after-finishing deletion deferred while it was loaded can run.
  processDeferredRetentionDeletes();
  currentChaptersKey = key;
  currentChapters = chapterCache.get(key) || [];
  loadChaptersForEpisode(current.ep);
  if (currentObjectUrl) { URL.revokeObjectURL(currentObjectUrl); currentObjectUrl = null; }
  destroyHls();
  const downloaded = ep.live ? null : await downloadGet(key);
  try {
    if (downloaded?.blob) {
      currentObjectUrl = URL.createObjectURL(downloaded.blob);
      audio.src = currentObjectUrl;
    } else {
      await attachAudioSource(ep);
    }
  } catch (e) {
    toast(e.message || 'This stream cannot be played in this browser.', 5000);
    updatePlayerUi();
    render();
    return;
  }
  // Live streams have no position to resume or save; clear any stale
  // progress entry so Continue listening never shows a bogus position.
  if (ep.live && progress[key]) { delete progress[key]; saveProgress(); }
  audio.playbackRate = ep.live ? 1 : (settings.speed || 1);
  applyVolume(); // per-show trim for the new show (stream, download, or live)
  const resumeAt = ep.live ? 0 : (startAt ?? progress[key]?.pos ?? 0);
  const onMeta = () => {
    audio.removeEventListener('loadedmetadata', onMeta);
    if (resumeAt > 5 && (!audio.duration || resumeAt < audio.duration - 10)) {
      audio.currentTime = resumeAt;
    }
    updatePlayerUi();
  };
  audio.addEventListener('loadedmetadata', onMeta);
  try {
    await audio.play();
  } catch (e) {
    toast(ep.live
      ? 'Live stream could not start. It may have ended, or the stream host is unreachable.'
      : `Playback failed: ${e.message || 'the audio host may be unreachable.'}`, 5000);
  }
  setMediaSession();
  updatePlayerUi();
  render();
}

function saveCurrentProgress() {
  if (!current || current.ep.live || !Number.isFinite(audio.currentTime)) return;
  const key = episodeKey(current.ep);
  if (audio.currentTime > 3) {
    progress[key] = {
      pos: audio.currentTime,
      dur: Number.isFinite(audio.duration) ? audio.duration : (current.ep.durationSec || null),
      updatedAt: new Date().toISOString(),
      ep: current.ep,
      show: current.show,
    };
    saveProgress();
  }
}

async function togglePlay() {
  if (!current) return;
  if (audio.paused) {
    applyVolume(); // pick up any trim change made while paused
    if (current.ep.live) {
      // Rejoin at the live edge instead of resuming a stale buffer.
      try { await attachAudioSource(current.ep); } catch (e) { toast(e.message, 5000); return; }
    }
    audio.play().catch(() => {});
  } else {
    audio.pause();
  }
  updatePlayerUi();
}

function seekBy(delta) {
  if (!current || current.ep.live) return;
  audio.currentTime = clamp(audio.currentTime + delta, 0, audio.duration || Infinity);
  updatePlayerUi();
}

function markPlayed(key, value = true) {
  if (value) {
    played.add(key);
    delete progress[key];
  } else {
    played.delete(key);
    // Marking unplayed within the grace period cancels the
    // after-finishing download deletion.
    cancelRetentionDelete(key);
  }
  savePlayed();
  saveProgress();
  if (value) scheduleRetentionDelete(key).catch(() => {});
}

/**
 * Dismiss an episode from Latest episodes. Dismissal also marks it
 * played, so a partially heard / skipped episode leaves Continue
 * listening too; the episode remains on its show page with a played
 * badge. Undo restores the exact prior dismissed/played/progress
 * state. Dismissal is per episode key: the next episode from the
 * same feed appears in Latest normally.
 */
function dismissLatestEpisode(key, title = '') {
  if (!key) return;
  const wasDismissedAt = dismissedLatest[key] || null;
  const wasPlayed = played.has(key);
  const previousProgress = progress[key] ? { ...progress[key] } : null;
  // Focus management: if focus is inside the row being removed, move
  // it to the next row's dismiss button (or previous, or the Latest
  // heading) after the re-render instead of dropping it to <body>.
  let focusKey = null;
  let focusHeading = false;
  const row = document.querySelector(`.swipe-row[data-dismiss-key="${CSS.escape(key)}"]`);
  if (row?.contains(document.activeElement)) {
    const rows = [...document.querySelectorAll('.swipe-row[data-dismiss-key]')];
    const index = rows.indexOf(row);
    const target = rows[index + 1] || rows[index - 1];
    focusKey = target?.dataset.dismissKey || null;
    focusHeading = !target;
  }
  dismissedLatest = {
    ...dismissedLatest,
    [key]: new Date().toISOString(),
  };
  saveDismissedLatest();
  markPlayed(key, true);
  render();
  if (focusKey) {
    document.querySelector(`[data-action="dismiss-latest"][data-key="${CSS.escape(focusKey)}"]`)?.focus();
  } else if (focusHeading) {
    document.querySelector('#latestHeading')?.focus();
  }
  const status = $('#dismissStatus');
  if (status) {
    status.textContent = title
      ? `${title} dismissed from Latest episodes and marked played.`
      : 'Episode dismissed from Latest episodes and marked played.';
  }
  toast('Dismissed and marked played.', 7000, {
    actionLabel: 'Undo',
    onAction: () => {
      // Undo within the grace period cancels download deletion too.
      cancelRetentionDelete(key);
      if (wasDismissedAt) dismissedLatest[key] = wasDismissedAt;
      else delete dismissedLatest[key];
      saveDismissedLatest();
      if (wasPlayed) played.add(key);
      else played.delete(key);
      if (previousProgress) progress[key] = previousProgress;
      else delete progress[key];
      savePlayed();
      saveProgress();
      render();
    },
  });
}

function setSleepTimer(value) {
  clearTimeout(sleepTimerId);
  sleepTimerId = null;
  sleepAtEpisodeEnd = value === 'episode';
  const status = $('#sleepStatus');
  if (value === 'episode') {
    status.textContent = 'Sleep timer: stops at the end of this episode.';
  } else if (Number(value) > 0) {
    const mins = Number(value);
    const until = new Date(Date.now() + mins * 60000);
    status.textContent = `Sleep timer: stops at ${until.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}.`;
    sleepTimerId = setTimeout(() => {
      audio.pause();
      status.textContent = '';
      $('#sleepSel').value = '0';
      toast('Sleep timer stopped playback.');
      updatePlayerUi();
    }, mins * 60000);
  } else {
    status.textContent = '';
  }
}

function setMediaSession() {
  if (!('mediaSession' in navigator) || !current) return;
  const art = pickArtwork(current.ep.image, current.show?.image);
  navigator.mediaSession.metadata = new MediaMetadata({
    title: current.ep.title,
    artist: current.show?.title || '',
    album: current.show?.author || '',
    artwork: art ? [{ src: art, sizes: '512x512' }] : [],
  });
  const handlers = {
    play: () => audio.play().catch(() => {}),
    pause: () => audio.pause(),
    seekbackward: (d) => seekBy(-(d.seekOffset || settings.skipBack)),
    seekforward: (d) => seekBy(d.seekOffset || settings.skipForward),
    seekto: (d) => { if (!current.ep.live && Number.isFinite(d.seekTime)) audio.currentTime = d.seekTime; },
    // Car head units and many headsets send next/previous-track
    // (AVRCP) rather than seek. With carSkip on (default) both buttons
    // skip by the configured amounts within the episode. With it off
    // they mirror the on-screen ⏮/⏭ buttons: previous/next chapter
    // when the episode has chapters, otherwise restart / next in
    // queue. seekBy and the chapter actions no-op on live streams.
    previoustrack: () => (settings.carSkip ? seekBy(-settings.skipBack) : playPrevious()),
    nexttrack: () => (settings.carSkip ? seekBy(settings.skipForward) : playNext()),
  };
  for (const [action, handler] of Object.entries(handlers)) {
    try { navigator.mediaSession.setActionHandler(action, handler); } catch { /* unsupported action */ }
  }
}

async function playNextInQueue() {
  const next = queue.shift();
  saveQueue();
  if (next) {
    await playEpisode(next.ep, next.show);
  } else {
    updatePlayerUi();
    renderQueue();
  }
}

function addToQueue(ep, show) {
  if (ep.live) { toast('Live shows cannot be queued — they are only on now.'); return; }
  queue.push({ ep: snapshotEpisode(ep), show: snapshotShow(show) });
  saveQueue();
  toast(`Queued. ${queue.length} up next.`);
  renderQueue();
}

// timeupdate fires ~4x/sec; full player UI writes (artwork lookup,
// labels, trim sync, slider styles) at that rate compete with feed
// parsing/rendering on Safari's main thread. Refresh the dynamic UI
// at most once a second — the seek/time readout granularity is 1s
// anyway. Play/pause/seek handlers still update immediately.
let lastPlayerUiAt = 0;
let lastMediaSessionAt = 0;
function updatePlayerUiThrottled() {
  const now = Date.now();
  if (now - lastPlayerUiAt < 1000) return;
  lastPlayerUiAt = now;
  updatePlayerUi();
}
audio.addEventListener('timeupdate', () => {
  updatePlayerUiThrottled();
  if (Date.now() - lastProgressSave > 5000) {
    lastProgressSave = Date.now();
    saveCurrentProgress();
  }
  if (Date.now() - lastMediaSessionAt < 1000) return;
  lastMediaSessionAt = Date.now();
  if ('mediaSession' in navigator && !current?.ep.live && Number.isFinite(audio.duration) && audio.duration > 0) {
    try {
      navigator.mediaSession.setPositionState({
        duration: audio.duration,
        playbackRate: audio.playbackRate,
        position: clamp(audio.currentTime, 0, audio.duration),
      });
    } catch { /* not supported everywhere */ }
  }
});
audio.addEventListener('play', updatePlayerUi);
audio.addEventListener('pause', () => { saveCurrentProgress(); updatePlayerUi(); });
audio.addEventListener('loadedmetadata', updatePlayerUi);
audio.addEventListener('progress', updatePlayerUiThrottled);
audio.addEventListener('error', () => {
  if (current?.ep.live && !audio.paused) {
    toast('Live stream interrupted. It may have ended, or the connection dropped.', 5000);
  }
  updatePlayerUi();
});
audio.addEventListener('ended', async () => {
  if (current?.ep.live) {
    // A live stream ending is not an episode finishing: no played mark,
    // no queue advance, no progress.
    toast('Live stream ended.');
    updatePlayerUi();
    render();
    return;
  }
  if (current) markPlayed(episodeKey(current.ep), true);
  if (sleepAtEpisodeEnd) {
    sleepAtEpisodeEnd = false;
    $('#sleepSel').value = '0';
    $('#sleepStatus').textContent = '';
    toast('Sleep timer stopped playback.');
    updatePlayerUi();
    render();
    return;
  }
  await playNextInQueue();
  render();
});
window.addEventListener('beforeunload', saveCurrentProgress);
document.addEventListener('visibilitychange', () => { if (document.hidden) saveCurrentProgress(); });

function skipLabels() {
  $('#miniBack').textContent = `↺${settings.skipBack}`;
  $('#miniFwd').textContent = `${settings.skipForward}↻`;
  $('#backBtn2').textContent = `↺ ${settings.skipBack}s`;
  $('#fwdBtn2').textContent = `${settings.skipForward}s ↻`;
  $('#miniBack').setAttribute('aria-label', `Skip back ${settings.skipBack} seconds`);
  $('#miniFwd').setAttribute('aria-label', `Skip forward ${settings.skipForward} seconds`);
}


// Inline SVG transport icons: ⏮/⏭/▶ glyphs render as emoji tiles on
// iOS, so play/pause/prev/next are drawn, not typed.
const PLAY_ICON = '<svg class="play-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M8 5v14l11-7z" fill="currentColor"/></svg>';
const PAUSE_ICON = '<svg class="play-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M7 5h3.6v14H7zM13.4 5H17v14h-3.6z" fill="currentColor"/></svg>';
let playButtonsPainted = null;
function paintPlayButtons(playing) {
  if (playButtonsPainted === playing) return;
  playButtonsPainted = playing;
  const icon = playing ? PAUSE_ICON : PLAY_ICON;
  $('#miniPlay').innerHTML = icon;
  $('#playBtn').innerHTML = icon;
}

let seekScrubbing = false;
let playerStaticSignature = '';
function updatePlayerUi() {
  const mini = $('#miniPlayer');
  if (!current) {
    mini.classList.add('hidden');
    document.body.classList.remove('has-mini');
    playerStaticSignature = '';
    return;
  }
  const live = Boolean(current.ep.live);
  const playing = !audio.paused && !audio.ended;
  const dur = live ? 0 : (Number.isFinite(audio.duration) ? audio.duration : (current.ep.durationSec || 0));
  const pos = audio.currentTime || 0;
  const key = episodeKey(current.ep);
  const hasChapters = chaptersForCurrent().length > 0;
  const trimFeed = trimFeedUrlFor(current.show, current.ep);
  // Static player chrome (artwork, titles, labels, buttons, trim)
  // only rewrites when something it displays actually changes.
  // timeupdate/progress then touch only progress/seek/time below.
  const signature = [
    key, live, playing, hasChapters, route.name,
    current.ep.title, current.show?.title || '', current.ep.image || '', current.show?.image || '',
    Math.round(dur), downloadedKeys.get(key) || '', downloading.has(key), played.has(key),
    settings.skipBack, settings.skipForward, trimFeed, trimDbForFeed(trimFeed),
    showRetentionForFeed(trimFeed), settings.downloadRetention,
  ].join('|');
  if (signature !== playerStaticSignature) {
    playerStaticSignature = signature;
    mini.classList.remove('hidden');
    document.body.classList.add('has-mini');
    const art = episodeArtwork(current.ep, current.show);
    document.body.classList.toggle('live-playing', live);
    $('#miniArt').src = art;
    $('#miniTitle').textContent = current.ep.title;
    $('#miniShow').textContent = live
      ? `● LIVE · ${current.show?.title || ''}`
      : (current.show?.title || '');
    paintPlayButtons(playing);
    $('#sheetArt').src = art;
    $('#sheetTitle').textContent = current.ep.title;
    $('#sheetShow').textContent = current.show?.title || '';
    $('#sheetLive').classList.toggle('hidden', !live);
    const started = current.ep.start || current.ep.published;
    $('#sheetMeta').textContent = live
      ? ['Live now', started ? `started ${new Date(started).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}` : '']
        .filter(Boolean).join(' · ')
      : [formatDate(current.ep.published), dur ? formatDuration(dur) : '']
        .filter(Boolean).join(' · ');
    // Live: no seek bar, no skip, no speed, no download/played/notes.
    $('#seekWrap').classList.toggle('hidden', live);
    for (const id of ['#miniBack', '#miniFwd', '#backBtn2', '#fwdBtn2', '#prevBtn']) {
      $(id).disabled = live;
      $(id).classList.toggle('dimmed', live);
    }
    // ⏮/⏭ navigate chapters when the episode has them; otherwise they
    // restart the episode / play the next queued episode. Labels say
    // which behavior is active.
    const prevLabel = hasChapters ? 'Previous chapter' : 'Restart episode';
    const nextLabel = hasChapters ? 'Next chapter' : 'Next in queue';
    $('#prevBtn').setAttribute('aria-label', prevLabel);
    $('#prevBtn').title = prevLabel;
    $('#nextBtn').setAttribute('aria-label', nextLabel);
    $('#nextBtn').title = nextLabel;
    $('#speedSel').disabled = live;
    $('#sheetDownloadBtn').classList.toggle('hidden', live);
    $('#sheetPlayedBtn').classList.toggle('hidden', live);
    $('#sheetNotesBtn').classList.toggle('hidden', live);
    $('#sheetDownloadBtn').textContent = downloadedKeys.has(key)
      ? `Downloaded (${formatBytes(downloadedKeys.get(key))})`
      : (downloading.has(key) ? 'Downloading…' : 'Download');
    $('#sheetPlayedBtn').textContent = played.has(key) ? 'Mark unplayed' : 'Mark played';
    syncTrimUi();
    skipLabels();
  }
  $('#miniProgressBar').style.width = live ? '100%' : (dur ? `${(pos / dur) * 100}%` : '0%');
  if (!seekScrubbing) {
    const seek = $('#seek');
    seek.value = dur ? String(Math.round((pos / dur) * 1000)) : '0';
    // Buffered indicator as a background gradient on the range track.
    let bufferedEnd = 0;
    try {
      if (audio.buffered.length) bufferedEnd = audio.buffered.end(audio.buffered.length - 1);
    } catch { /* ignore */ }
    const playedPct = dur ? (pos / dur) * 100 : 0;
    const bufferedPct = dur ? Math.min(100, (bufferedEnd / dur) * 100) : 0;
    syncSliderProgress(seek);
    seek.style.setProperty('--seek-played', `${playedPct}%`);
    seek.style.setProperty('--seek-buffered', `${bufferedPct}%`);
    seek.setAttribute('aria-valuetext', dur ? `${formatTime(pos)} of ${formatTime(dur)}` : formatTime(pos));
  }
  $('#timeNow').textContent = formatTime(pos);
  $('#timeLeft').textContent = dur ? `-${formatTime(Math.max(0, dur - pos))}` : '';
}

function renderQueue() {
  const box = $('#queueBox');
  const list = $('#queueList');
  if (!queue.length) {
    list.innerHTML = '<p class="muted">Queue is empty. Use “+ Queue” on any episode.</p>';
    return;
  }
  list.innerHTML = queue.map((item, i) => `
    <div class="row" style="cursor:default">
      <img src="${esc(episodeArtwork(item.ep, item.show))}" alt="" loading="lazy" decoding="async">
      <span class="grow">
        <span class="title">${esc(item.ep.title)}</span>
        <span class="sub">${esc(item.show?.title || '')}</span>
      </span>
      <button class="ep-icon" data-action="queue-play" data-index="${i}" aria-label="Play now">▶</button>
      <button class="ep-icon" data-action="queue-remove" data-index="${i}" aria-label="Remove from queue">✕</button>
    </div>`).join('');
  box.classList.remove('hidden');
}

// ------------------------------------------------------------------ views
let route = { name: 'library' };
const routeStack = [];
let discoverState = { query: '', results: null, note: '', topics: new Map(), trending: null, trendingError: '', live: null, liveAt: 0, liveError: '', liveUpdatedAt: 0 };
let showState = { show: null, data: null, error: '', loading: false };
// Rendered episode rows on the show page, capped in pages of
// EPISODE_PAGE_SIZE. Reset when a different show is opened; kept
// across refresh/re-render of the same show.
let showEpisodePage = { feedUrl: '', visibleCount: EPISODE_PAGE_SIZE };
let episodeState = { ep: null, show: null, notes: null, notesError: '', chapters: null, transcript: null, loadingNotes: false };

function navigate(next, { replace = false } = {}) {
  if (!replace && route.name !== next.name) routeStack.push(route);
  route = next;
  render();
  window.scrollTo(0, 0);
}

function goBack() {
  route = routeStack.pop() || { name: 'library' };
  render();
}

function isNewEpisode(feedUrl) {
  const latest = latestByFeed[feedUrl];
  return Boolean(latest
    && !Object.hasOwn(dismissedLatest, episodeKey(latest))
    && ackedLatest[feedUrl] !== episodeKey(latest));
}

function showCard(show) {
  return `
  <button class="showcard" data-action="open-show" data-feed="${esc(show.feedUrl)}">
    <img src="${esc(pickArtwork(show.image) || 'icon.svg')}" alt="" loading="lazy" decoding="async">
    <span class="title">${esc(show.title)}${liveForFeedId(show.feedId) ? '<span class="badge live-badge">● LIVE</span>' : ''}${isNewEpisode(show.feedUrl) ? '<span class="badge">NEW</span>' : ''}</span>
    <span class="sub">${esc(show.author || '')}</span>
  </button>`;
}

// Episode rows lead with the show/episode artwork (rounded square)
// with a play/pause badge overlaid bottom-right; tapping the artwork
// plays/pauses, same action as the old pink circle button.
function episodeArtButton(ep, show, key, isPlaying) {
  const art = episodeArtwork(ep, show);
  return `
    <button class="ep-play ${isPlaying ? 'playing' : ''}" data-action="play-episode"
      data-feed="${esc(show?.feedUrl || ep.feedUrl)}" data-key="${esc(key)}"
      aria-label="${isPlaying ? 'Pause' : 'Play'} ${esc(ep.title)}">
      <img class="ep-art" src="${esc(art)}" alt="" loading="lazy" decoding="async">
      <span class="ep-art-badge" aria-hidden="true">${isPlaying ? PAUSE_ICON : PLAY_ICON}</span>
    </button>`;
}

function episodeRow(ep, show, { showName = false, dismissible = false } = {}) {
  const key = episodeKey(ep);
  const prog = progress[key];
  const pct = prog?.dur ? Math.min(100, (prog.pos / prog.dur) * 100) : 0;
  const isCurrent = current && episodeKey(current.ep) === key;
  const isPlaying = isCurrent && !audio.paused;
  const meta = [
    showName ? show?.title : '',
    formatDate(ep.published),
    ep.durationSec ? formatDuration(ep.durationSec) : '',
    prog && !played.has(key) ? `${formatTime(prog.pos)} in` : '',
    downloadedKeys.has(key) ? `↓ ${formatBytes(downloadedKeys.get(key))}` : '',
  ].filter(Boolean).join(' · ');
  const rowHtml = `
  <div class="row ${dismissible ? 'swipe-content' : ''} ${played.has(key) ? 'played' : ''}" data-ep-row="${esc(key)}">
    ${episodeArtButton(ep, show, key, isPlaying)}
    <button class="grow" style="border:0;background:transparent;text-align:left;cursor:pointer;font:inherit;color:inherit;padding:0"
      data-action="open-episode" data-feed="${esc(show?.feedUrl || ep.feedUrl)}" data-key="${esc(key)}">
      <span class="title">${esc(ep.title)}${played.has(key) ? ' <span class="badge soft">played</span>' : ''}</span>
      <span class="sub">${esc(meta)}</span>
      ${pct ? `<span class="progressline"><span style="width:${pct}%"></span></span>` : ''}
    </button>
    <span class="ep-actions">
      <button class="ep-icon" data-action="queue-episode" data-feed="${esc(show?.feedUrl || ep.feedUrl)}" data-key="${esc(key)}" aria-label="Add to queue" title="Add to queue">＋</button>
      <button class="ep-icon ${downloadedKeys.has(key) ? 'on' : ''}" data-action="download-episode"
        data-feed="${esc(show?.feedUrl || ep.feedUrl)}" data-key="${esc(key)}"
        aria-label="${downloadedKeys.has(key) ? 'Downloaded' : 'Download for offline'}" title="Download for offline">${downloading.has(key) ? '…' : '↓'}</button>
      ${dismissible ? `<button class="ep-icon" data-action="dismiss-latest" data-key="${esc(key)}"
        aria-label="Dismiss from Latest episodes" title="Dismiss from Latest episodes">✕</button>` : ''}
    </span>
  </div>`;
  // Latest rows get the MWG scroll-snap swipe track; other episode
  // rows (show page, Continue listening) render exactly as before.
  return dismissible
    ? `<div class="swipe-row" data-dismiss-key="${esc(key)}" data-dismiss-title="${esc(ep.title)}"><div class="swipe-track">${rowHtml}</div></div>`
    : rowHtml;
}

// Registry so row buttons can find full episode/show objects by key.
const episodeRegistry = new Map(); // key -> {ep, show}
function registerEpisodes(episodes, show) {
  for (const ep of episodes) episodeRegistry.set(episodeKey(ep), { ep, show });
}
const showRegistry = new Map(); // feedUrl -> show
function registerShows(shows) {
  for (const s of shows) if (s?.feedUrl) showRegistry.set(s.feedUrl, s);
}

// ------------------------------------------------------------ live shows
// Podcast Robot live_now (keyless). Items are episode-like with
// live: true; the show snapshot is built from feedTitle/feedId/image
// because live_now does not carry a feed URL.
const liveRegistry = new Map(); // episodeKey -> {ep, show}
const liveFeedUrlCache = new Map(); // feedId (string) -> feedUrl, session only
const liveOpening = new Set(); // episodeKeys currently resolving a show page
function registerLive(items) {
  for (const ep of items) {
    liveRegistry.set(episodeKey(ep), {
      ep,
      show: {
        feedId: ep.feedId ?? null,
        title: ep.feedTitle || ep.title,
        author: '',
        feedUrl: ep.feedUrl || '',
        image: ep.image || '',
        itunesId: ep.itunesId ?? null,
      },
    });
  }
}
function liveForFeedId(feedId) {
  if (!feedId || !discoverState.live?.length) return null;
  return discoverState.live.find((item) => String(item.feedId) === String(feedId)) || null;
}
// Auto-refresh cadence: a 60s cycle rebuilt Discover mid-swipe and
// reset the carousel (user report 2026-12-24). Five minutes is plenty
// for "who is live"; the Refresh button forces an immediate check.
const LIVE_TTL = 5 * 60 * 1000;
// After the user touches a carousel, automatic refresh waits this
// long past the last interaction instead of landing mid-swipe.
const LIVE_QUIET_MS = 30 * 1000;
let liveLoading = false;
let liveLastInteractionAt = 0;
let liveRetryTimer = null;
function markCarouselInteraction(event) {
  if (event.target?.closest?.('.hscroll')) liveLastInteractionAt = Date.now();
}
// Delegated once on the view container; survives render() rebuilds
// because #view itself is never replaced. pointerup/touchend stamp
// the release, so the quiet window runs from the end of the swipe
// (momentum included), not just its start.
for (const type of ['pointerdown', 'pointerup', 'touchstart', 'touchend', 'wheel']) {
  viewEl.addEventListener(type, markCarouselInteraction, { passive: true });
}
function scheduleLiveRetry() {
  if (liveRetryTimer) return;
  const wait = Math.max(250, liveLastInteractionAt + LIVE_QUIET_MS - Date.now() + 250);
  liveRetryTimer = setTimeout(() => {
    liveRetryTimer = null;
    if (!document.hidden && ['discover', 'library'].includes(route.name)) loadLive();
  }, wait);
}
async function loadLive({ force = false, manual = false } = {}) {
  if (liveLoading) {
    if (manual) toast('Already refreshing live shows…');
    return false;
  }
  if (force && liveRetryTimer) { clearTimeout(liveRetryTimer); liveRetryTimer = null; }
  if (!force && discoverState.live !== null && Date.now() - discoverState.liveAt < LIVE_TTL) return false;
  // Defer automatic refresh while the user is swiping a carousel.
  // First load (live === null) and manual Refresh are never deferred.
  if (!force && discoverState.live !== null
      && shouldDeferLiveRefresh(liveLastInteractionAt, Date.now(), LIVE_QUIET_MS)) {
    scheduleLiveRetry();
    return false;
  }
  liveLoading = true;
  setRefreshState('live', 'busy', {
    announce: manual ? 'Refreshing live shows…' : '',
    restoreFocus: manual,
  });
  const wasUnloaded = discoverState.live === null;
  let changed = true;
  let ok = false;
  try {
    const items = await robot.liveNow(50); // fetch extra; dedupe may drop repeats, UI shows 20
    // Same shows in the same order: stamp the check and skip the
    // re-render entirely, so nothing on screen moves. First load and
    // manual Refresh always render (spinner -> result, tap feedback).
    changed = force || wasUnloaded
      || liveItemsSignature(items) !== liveItemsSignature(discoverState.live)
      || Boolean(discoverState.liveError && !items.length);
    discoverState.live = items;
    discoverState.liveError = '';
    discoverState.liveAt = Date.now();
    discoverState.liveUpdatedAt = discoverState.liveAt;
    registerLive(items);
    ok = true;
    setRefreshState('live', 'success');
    if (manual) {
      toast(items.length
        ? `Live shows refreshed — ${items.length} live now.`
        : 'Live shows refreshed — none live right now.');
    }
  } catch (e) {
    // Keep any previously loaded items; otherwise show an honest
    // unavailable notice with Refresh instead of hiding the section.
    // liveAt is stamped so the auto-refresh retries after the TTL.
    changed = force || wasUnloaded || !discoverState.live?.length;
    if (discoverState.live === null) discoverState.live = [];
    discoverState.liveError = e?.message || 'Live shows unavailable right now.';
    discoverState.liveAt = Date.now();
    setRefreshState('live', 'error');
    if (manual) {
      toast(discoverState.live.length
        ? 'Could not refresh live shows. Showing the last loaded list.'
        : 'Could not refresh live shows right now. Tap Refresh to try again.', 5000, { error: true });
    }
  } finally {
    liveLoading = false;
  }
  if (changed && ['discover', 'library', 'show'].includes(route.name)) render();
  else syncRefreshUi();
  return ok;
}
// Open the show page for a live card. live_now carries no feed URL,
// so resolve it via Robot get_podcast(feedId), cached per session.
// The show page's listen-live banner matches by feedId, so playback
// stays one tap away there. Failure: toast and stay in Discover.
async function openLiveShow(key) {
  const entry = liveRegistry.get(key);
  if (!entry || liveOpening.has(key)) return;
  const ep = entry.ep;
  if (ep.feedUrl) { openShow(ep.feedUrl); return; }
  if (ep.feedId == null || ep.feedId === '') {
    toast('That live show cannot be opened. Tap ▶ to listen.');
    return;
  }
  const cacheKey = String(ep.feedId);
  const cached = liveFeedUrlCache.get(cacheKey);
  if (cached) { openShow(cached); return; }
  liveOpening.add(key);
  render();
  try {
    const show = await robot.podcast(ep.feedId);
    if (!show?.feedUrl) throw new Error('No feed URL for live show.');
    liveFeedUrlCache.set(cacheKey, show.feedUrl);
    registerShows([show]);
    entry.show = { ...entry.show, ...show };
    openShow(show.feedUrl);
  } catch {
    toast('Could not open that show right now. Tap ▶ to listen live.');
  } finally {
    liveOpening.delete(key);
    if (route.name === 'discover') render();
  }
}
function liveCard(ep) {
  const key = episodeKey(ep);
  const isCurrent = current && episodeKey(current.ep) === key;
  const isPlaying = isCurrent && !audio.paused;
  const started = ep.start || ep.published;
  const startedText = started
    ? `started ${new Date(started).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`
    : '';
  const opening = liveOpening.has(key);
  return `
  <div class="showcard livecard">
    <button class="live-open" data-action="open-live-show" data-key="${esc(key)}"
      ${opening ? 'disabled aria-busy="true"' : ''}
      aria-label="Open ${esc(ep.feedTitle || ep.title)}">
      <span class="liveart">
        <img src="${esc(episodeArtwork(ep, null))}" alt="" loading="lazy" decoding="async">
        <span class="badge live-badge">● LIVE</span>
      </span>
      <span class="title">${esc(ep.title)}</span>
      <span class="sub">${opening ? 'Opening…' : `${esc(ep.feedTitle || '')}${startedText ? ` · ${esc(startedText)}` : ''}`}</span>
    </button>
    <button class="liveplay" data-action="play-live" data-key="${esc(key)}"
      aria-label="${isPlaying ? 'Pause' : 'Play'} live ${esc(ep.title)}">${isPlaying ? '❚❚' : '▶'}</button>
  </div>`;
}
function liveSectionHtml() {
  const live = discoverState.live;
  const head = `<h2>Live now${live?.length ? ' <span class="badge live-badge">● LIVE</span>' : ''}
      <span style="float:right">${refreshButtonHtml('live', 'refresh-live')}</span></h2>`;
  const updated = discoverState.liveUpdatedAt
    ? `<p class="muted small live-updated">Live list updated ${esc(new Date(discoverState.liveUpdatedAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' }))}.</p>`
    : '';
  if (live === null) return `${head}<p class="spinner">Checking who is live…</p>`;
  if (!live.length) {
    return head + (discoverState.liveError
      ? '<p class="muted">Live shows unavailable right now. Tap Refresh to try again.</p>'
      : '<p class="muted">No live shows right now.</p>') + updated;
  }
  return `${head}
    ${discoverState.liveError ? '<p class="muted small">Could not refresh live shows just now; showing the last loaded list.</p>' : ''}
    <div class="hscroll" data-scroll-key="live">${live.slice(0, 20).map(liveCard).join('')}</div>
    <p class="muted small">Live podcast streams, via Podcast Robot. Tap a show to open it, or ▶ to listen now.</p>
    ${updated}`;
}

function libraryView() {
  registerShows(subscriptions);
  const continueList = Object.values(progress)
    .filter((p) => p.ep && p.pos > 10 && !played.has(episodeKey(p.ep)))
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
    .slice(0, 10);
  for (const p of continueList) episodeRegistry.set(episodeKey(p.ep), { ep: p.ep, show: p.show });

  const allLatest = subscriptions
    .map((sub) => ({ sub, ep: latestByFeed[sub.feedUrl] }))
    .filter((x) => x.ep);
  const latestList = filterDismissedLatest(allLatest, dismissedLatest)
    .sort((a, b) => String(b.ep.published).localeCompare(String(a.ep.published)))
    .slice(0, 30);
  for (const { sub, ep } of latestList) episodeRegistry.set(episodeKey(ep), { ep, show: sub });

  if (!subscriptions.length) {
    return `
    <div class="empty">
      <h3>No subscriptions yet</h3>
      <p>Import an OPML file from another podcast app, search in Discover, or add a show by its RSS feed URL. Everything is stored only on this device.</p>
      <div class="actions">
        <button class="btn primary" data-action="import-opml">Import OPML</button>
        <button class="btn" data-action="goto" data-tab="discover">Discover shows</button>
        <button class="btn" data-action="goto" data-tab="settings">Add by RSS URL</button>
      </div>
      <p class="muted small">Tip: you can also drag and drop an .opml file anywhere on this page.</p>
    </div>`;
  }

  const newCount = subscriptions.filter((s) => isNewEpisode(s.feedUrl)).length;
  return `
    ${continueList.length ? `<h2>Continue listening</h2>${continueList.map((p) => episodeRow(p.ep, p.show, { showName: true })).join('')}` : ''}
    <h2 id="latestHeading" tabindex="-1">Latest episodes ${newCount ? `<span class="badge">${newCount} new</span>` : ''}
      <span style="float:right">${refreshButtonHtml('latest', 'refresh-latest')}</span></h2>
    ${lastCheckAt ? `<p class="muted small last-checked">Last checked ${esc(new Date(lastCheckAt).toLocaleString())}. A static web app can only check while it is open.</p>` : ''}
    ${latestList.length
      ? latestList.map(({ sub, ep }) => episodeRow(ep, sub, { showName: true, dismissible: true })).join('')
      : allLatest.length
        ? '<p class="muted">No latest episodes to show. Dismissed episodes remain on each show page.</p>'
        : '<p class="muted">No episode data yet. Tap “Check now” to fetch the latest episode from each subscribed feed.</p>'}
    <h2>Subscriptions (${subscriptions.length})</h2>
    <div class="hscroll" data-scroll-key="subscriptions">${subscriptions
      .toSorted((a, b) => a.title.localeCompare(b.title))
      .map(showCard).join('')}</div>
    ${subscriptions.map((sub) => `
      <button class="row" data-action="open-show" data-feed="${esc(sub.feedUrl)}">
        <img src="${esc(pickArtwork(sub.image) || 'icon.svg')}" alt="" loading="lazy" decoding="async">
        <span class="grow">
          <span class="title">${esc(sub.title)}${liveForFeedId(sub.feedId) ? '<span class="badge live-badge">● LIVE</span>' : ''}${isNewEpisode(sub.feedUrl) ? '<span class="badge">NEW</span>' : ''}</span>
          <span class="sub">${esc(sub.author || sub.feedUrl)}</span>
        </span>
        <span aria-hidden="true">›</span>
      </button>`).join('')}`;
}

function discoverView() {
  const { query, results, note, topics, trending, trendingError } = discoverState;
  let html = `
    <form id="searchForm" class="searchbar">
      <label class="sr-only" for="searchInput">Search podcasts</label>
      <input type="search" id="searchInput" placeholder="Search podcasts…" value="${esc(query)}" autocomplete="off" enterkeyhint="search">
      <button class="btn primary" type="submit">Search</button>
    </form>`;
  if (results !== null) {
    if (note) html += `<div class="notice"><p style="margin:0">${esc(note)}</p></div>`;
    html += results.length
      ? results.map((show) => `
        <div class="row" style="cursor:default">
          <img src="${esc(pickArtwork(show.image) || 'icon.svg')}" alt="" loading="lazy" decoding="async">
          <button class="grow" style="border:0;background:transparent;text-align:left;cursor:pointer;font:inherit;color:inherit;padding:0"
            data-action="open-show" data-feed="${esc(show.feedUrl)}">
            <span class="title">${esc(show.title)}</span>
            <span class="sub">${esc(show.author || '')}${show.episodeCount ? ` · ${show.episodeCount} episodes` : ''}</span>
            ${show.description ? `<span class="desc">${esc(show.description)}</span>` : ''}
          </button>
          <button class="btn small ${isSubscribed(show.feedUrl) ? '' : 'primary'}" data-action="toggle-subscribe" data-feed="${esc(show.feedUrl)}">
            ${isSubscribed(show.feedUrl) ? 'Subscribed' : 'Subscribe'}</button>
        </div>`).join('')
      : '<p class="muted">No shows found for that search.</p>';
    return html;
  }
  html += liveSectionHtml();
  html += '<h2>Trending</h2>';
  if (trending?.length) {
    html += `<div class="hscroll" data-scroll-key="trending">${trending.map(showCard).join('')}</div>`;
  } else if (trendingError) {
    html += `<p class="muted">${esc(trendingError)}</p>`;
  } else {
    html += '<p class="spinner">Loading trending…</p>';
  }
  for (const topic of settings.topics) {
    const shows = topics.get(topic);
    html += `<h2>${esc(topic)}</h2>`;
    if (shows?.length) html += `<div class="hscroll" data-scroll-key="topic:${esc(topic)}">${shows.map(showCard).join('')}</div>`;
    else if (shows) html += '<p class="muted">Nothing found.</p>';
    else html += '<p class="spinner">Loading…</p>';
  }
  html += '<p class="muted small">Topics are editable in Settings.</p>';
  return html;
}

async function loadDiscover() {
  loadLive();
  if (discoverState.results !== null) return;
  if (!discoverState.trending && !discoverState.trendingError) {
    trendingShows(20)
      .then((shows) => { discoverState.trending = shows; registerShows(shows); if (route.name === 'discover') render(); })
      .catch((e) => {
        discoverState.trendingError = e.kind === 'origin'
          ? 'Trending is unavailable: Podcast Robot does not accept browser requests from this site. Topic rows below still work. (Optional: your own Podcast Index API key in Settings also enables trending.)'
          : `Trending unavailable right now (${e.message}). Topic rows below still work.`;
        if (route.name === 'discover') render();
      });
  }
  for (const topic of settings.topics) {
    if (discoverState.topics.has(topic)) continue;
    try {
      const { shows } = await searchShows(topic, 12);
      discoverState.topics.set(topic, shows);
      registerShows(shows);
    } catch {
      discoverState.topics.set(topic, []);
    }
    if (route.name === 'discover') render();
  }
}

function liveBannerHtml(show) {
  const fromRss = show.liveItem?.audioUrl ? show.liveItem : null;
  const fromRobot = liveForFeedId(show.feedId);
  const ep = fromRss || fromRobot;
  if (!ep) return '';
  if (fromRss) {
    liveRegistry.set(episodeKey(ep), { ep, show });
  }
  const key = episodeKey(ep);
  const isPlaying = current && episodeKey(current.ep) === key && !audio.paused;
  return `<div class="notice livebanner">
    <p style="margin:0"><span class="badge live-badge">● LIVE</span>
      <strong>${esc(ep.title)}</strong> is streaming now.</p>
    <div class="actions">
      <button class="btn primary" data-action="play-live" data-key="${esc(key)}">${isPlaying ? '❚❚ Pause live' : '▶ Listen live'}</button>
    </div>
  </div>`;
}

// Best-effort: read the feed directly for a podcast:liveItem the Robot
// episode list does not carry. Silent on CORS/network failure; the
// live_now feedId match above still badges known-live shows.
async function checkShowLiveItem(show) {
  if (!show?.feedUrl || show.liveItem) return;
  try {
    const { show: rssShow } = await fetchRss(show.feedUrl);
    if (rssShow.liveItem && showState.show?.feedUrl === show.feedUrl) {
      showState.show = { ...showState.show, liveItem: rssShow.liveItem };
      if (route.name === 'show' && route.feedUrl === show.feedUrl) render();
    }
  } catch { /* feed blocked or offline: no badge from RSS */ }
}

function showView() {
  const { show, data, error, loading } = showState;
  if (!show) return '<p class="spinner">Loading show…</p>';
  const subscribed = isSubscribed(show.feedUrl);
  const episodes = data?.episodes || [];
  const page = episodePage(episodes.length,
    showEpisodePage.feedUrl === show.feedUrl ? showEpisodePage.visibleCount : EPISODE_PAGE_SIZE);
  const visibleEpisodes = episodes.slice(0, page.visible);
  if (visibleEpisodes.length) registerEpisodes(visibleEpisodes, data.show);
  return `
    <div class="showhead">
      <div class="artwrap">
        <img src="${esc(pickArtwork(show.image) || 'icon.svg')}" alt="Artwork for ${esc(show.title)}" decoding="async" fetchpriority="high">
        ${safeHttpUrl(show.funding?.url) ? `<a class="fundingbtn" href="${esc(safeHttpUrl(show.funding.url))}" target="_blank" rel="noopener noreferrer">♥︎ ${esc(show.funding.message || 'Donate')}</a>` : ''}
      </div>
      <div class="meta">
        <h2>${esc(show.title)}</h2>
        <p class="muted" style="margin:0">${esc(show.author || '')}</p>
        ${show.categories?.length ? `<p class="muted small">${esc(show.categories.join(' · '))}</p>` : ''}
        <div class="actions">
          <button class="btn ${subscribed ? '' : 'primary'}" data-action="toggle-subscribe" data-feed="${esc(show.feedUrl)}">
            ${subscribed ? 'Unsubscribe' : 'Subscribe'}</button>
          ${episodes.length ? `<button class="btn" data-action="play-latest" data-feed="${esc(show.feedUrl)}">▶ Latest episode</button>` : ''}
          ${safeHttpUrl(show.link) ? `<a class="btn" style="text-decoration:none" href="${esc(safeHttpUrl(show.link))}" target="_blank" rel="noopener noreferrer">Website</a>` : ''}
        </div>
      </div>
    </div>
    ${liveBannerHtml(show)}
    ${show.description ? `<p>${esc(show.description)}</p>` : ''}
    <h2>Episodes${data ? ` <span class="muted small">via ${esc(data.source)}</span>` : ''}
      <span style="float:right">${refreshButtonHtml('show', 'refresh-show', { feedUrl: show.feedUrl })}</span></h2>
    ${loading ? '<p class="spinner">Loading episodes…</p>' : ''}
    ${error ? `<div class="notice warn"><h3>Episodes unavailable</h3><p style="margin:0">${esc(error)}</p>
      <p class="small" style="margin-bottom:0">${isPrivateFeedUrl(show.feedUrl)
        ? (proxyConfigured()
          ? 'Private feed addresses are fetched directly first and, only if that fails, through your own feed proxy. They are never sent to Podcast Robot, Podcast Index, or Apple Podcasts.'
          : 'Private feed addresses stay on this device: they are only ever fetched directly from the feed host, never sent to Podcast Robot, Podcast Index, or Apple Podcasts. Settings → Advanced can add your own feed proxy for hosts that do not allow browsers to read feeds directly.')
        : 'Some feed hosts do not allow browsers to read their feeds directly, and not every show is in the Apple Podcasts directory under this exact feed URL.'}</p></div>` : ''}
    ${data?.rssError && episodes.length ? `<div class="notice"><p style="margin:0">This show's RSS feed could not be read directly from the browser, so episodes come from ${esc(data.source)}.${esc(proxyTriedNote(data.rssError))} Full show notes, chapters, transcripts, people and soundbites need the feed itself and are unavailable for this show here.</p></div>` : ''}
    ${visibleEpisodes.map((ep) => episodeRow(ep, data.show)).join('')}
    ${page.remaining ? `
      <p class="muted small show-episode-count" role="status">Showing ${page.visible} of ${episodes.length} episodes</p>
      <div class="actions show-more-episodes">
        <button class="btn" data-action="show-more-episodes">Show more episodes (${page.remaining} remaining)</button>
      </div>` : ''}
    ${show.feedUrl ? trimDisclosureHtml(show.feedUrl) : ''}`;
}

async function openShow(feedUrl) {
  if (showEpisodePage.feedUrl !== feedUrl) {
    showEpisodePage = { feedUrl, visibleCount: EPISODE_PAGE_SIZE };
  }
  const hint = showRegistry.get(feedUrl)
    || subscriptions.find((s) => s.feedUrl === feedUrl)
    || { feedUrl, title: feedUrl };
  showState = { show: hint, data: episodeCache.get(feedUrl) || null, error: '', loading: !episodeCache.has(feedUrl) };
  navigate({ name: 'show', feedUrl });
  try {
    const data = await loadShow(hint);
    showState = { show: data.show, data, error: '', loading: false };
    registerShows([data.show]);
    // Keep the stored subscription metadata fresh.
    const idx = subscriptions.findIndex((s) => normalizeFeedUrl(s.feedUrl) === normalizeFeedUrl(feedUrl));
    if (idx >= 0) {
      subscriptions[idx] = { ...subscriptions[idx], ...snapshotShow(data.show), category: subscriptions[idx].category || '' };
      saveSubs();
    }
    if (data.episodes.length) {
      latestByFeed[feedUrl] = snapshotEpisode(data.episodes[0]);
      saveLatest();
    }
    loadLive();
    if (!data.source.startsWith('RSS feed')) checkShowLiveItem(data.show);
  } catch (e) {
    showState = { show: hint, data: null, error: e.message, loading: false };
  }
  if (route.name === 'show' && route.feedUrl === feedUrl) render();
}

// Manual show-page refresh: force a fresh episode list for this feed,
// keeping the old list on screen if the refresh fails.
async function refreshShow() {
  const show = showState.show;
  if (!show?.feedUrl) return;
  if (refreshStatusFor('show') === 'busy') {
    toast('Already refreshing this show…');
    return;
  }
  if (showState.loading) {
    toast('This show is still loading…');
    return;
  }
  const feedUrl = show.feedUrl;
  setRefreshState('show', 'busy', { feedUrl, announce: `Refreshing ${show.title}…`, restoreFocus: true });
  try {
    const data = await loadShow(show, { force: true });
    registerShows([data.show]);
    const idx = subscriptions.findIndex((sub) => normalizeFeedUrl(sub.feedUrl) === normalizeFeedUrl(feedUrl));
    if (idx >= 0) {
      subscriptions[idx] = { ...subscriptions[idx], ...snapshotShow(data.show), category: subscriptions[idx].category || '' };
      saveSubs();
    }
    if (data.episodes.length) {
      latestByFeed[feedUrl] = snapshotEpisode(data.episodes[0]);
      saveLatest();
    }
    if (showState.show?.feedUrl === feedUrl) {
      const liveItem = showState.show.liveItem;
      showState = { show: liveItem ? { ...data.show, liveItem } : data.show, data, error: '', loading: false };
    }
    setRefreshState('show', 'success', { feedUrl });
    toast(`Refreshed ${data.show.title} — ${data.episodes.length} episode${data.episodes.length === 1 ? '' : 's'} via ${data.source}.`, 5000);
    if (!data.source.startsWith('RSS feed')) checkShowLiveItem(data.show);
  } catch (e) {
    if (showState.show?.feedUrl === feedUrl && !showState.data) {
      showState = { show, data: null, error: e.message, loading: false };
    }
    setRefreshState('show', 'error', { feedUrl });
    toast(`Could not refresh ${show.title}. ${showState.data ? 'Showing the last loaded episodes.' : 'Episodes are unavailable right now.'}`, 6000, { error: true });
  }
  if (route.name === 'show' && route.feedUrl === feedUrl) render();
  else syncRefreshUi();
}

// --------------------------------------------------------- episode / notes
const ALLOWED_TAGS = new Set(['P', 'BR', 'A', 'UL', 'OL', 'LI', 'STRONG', 'B', 'EM', 'I', 'U',
  'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'IMG', 'FIGURE', 'FIGCAPTION', 'HR', 'CODE', 'PRE', 'SPAN', 'DIV']);
// Removed with their contents (never unwrapped): active/foreign content
// from an untrusted feed must not survive sanitization in any form.
const DROP_TAGS = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'FORM',
  'INPUT', 'BUTTON', 'SVG', 'MATH', 'TEMPLATE', 'NOSCRIPT', 'LINK', 'META', 'TITLE', 'TEXTAREA', 'SELECT']);

/** Sanitize feed HTML, then turn timestamps into tappable seek buttons. */
function renderNotesHtml(html) {
  const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
  const walk = (node) => {
    for (const child of [...node.childNodes]) {
      if (child.nodeType === Node.ELEMENT_NODE) {
        if (DROP_TAGS.has(child.tagName)) { child.remove(); continue; }
        // Feed H1/H2 would break the page heading outline; demote to H3.
        if (child.tagName === 'H1' || child.tagName === 'H2') {
          const h3 = doc.createElement('h3');
          h3.append(...child.childNodes);
          child.replaceWith(h3);
          walk(h3);
          continue;
        }
        if (!ALLOWED_TAGS.has(child.tagName)) {
          child.replaceWith(...child.childNodes);
          continue;
        }
        for (const attr of [...child.attributes]) {
          const keep = (child.tagName === 'A' && attr.name === 'href' && /^https?:/i.test(attr.value))
            || (child.tagName === 'IMG' && (attr.name === 'src' || attr.name === 'alt') && (attr.name !== 'src' || /^https?:/i.test(attr.value)));
          if (!keep) child.removeAttribute(attr.name);
        }
        if (child.tagName === 'A') { child.target = '_blank'; child.rel = 'noopener noreferrer'; }
        if (child.tagName === 'IMG') { child.loading = 'lazy'; child.decoding = 'async'; child.referrerPolicy = 'no-referrer'; }
        walk(child);
      }
    }
  };
  walk(doc.body);
  // Linkify timestamps in text nodes (not inside links).
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  const textNodes = [];
  while (walker.nextNode()) {
    if (!walker.currentNode.parentElement?.closest('a')) textNodes.push(walker.currentNode);
  }
  for (const node of textNodes) {
    const segments = splitTimecodes(node.textContent);
    if (!segments.some((s) => s.seconds !== undefined)) continue;
    const frag = doc.createDocumentFragment();
    for (const seg of segments) {
      if (seg.seconds === undefined) {
        frag.appendChild(doc.createTextNode(seg.text));
      } else {
        const btn = doc.createElement('button');
        btn.className = 'seeklink';
        btn.dataset.action = 'seek-to';
        btn.dataset.seconds = String(seg.seconds);
        btn.textContent = seg.text;
        frag.appendChild(btn);
      }
    }
    node.replaceWith(frag);
  }
  return doc.body.innerHTML;
}

async function loadEpisodeNotes(ep, show) {
  episodeState.loadingNotes = true;
  episodeState.notesError = '';
  try {
    const data = await loadShow(show);
    const key = episodeKey(ep);
    const findEp = (episodes) => episodes.find((e) => episodeKey(e) === key)
      || episodes.find((e) => e.audioUrl && e.audioUrl === ep.audioUrl)
      || episodes.find((e) => e.title && ep.title && e.title.trim() === ep.title.trim());
    let fromFeed = findEp(data.episodes);
    let rssError = data.rssError;
    // Lists from Podcast Robot / Apple lack RSS-only extras. Try the feed
    // directly for notes/chapters/transcript/persons before settling.
    if (!data.source.startsWith('RSS feed') && show?.feedUrl) {
      try {
        const rss = await fetchRss(show.feedUrl);
        const rssEp = findEp(rss.episodes);
        if (rssEp) { fromFeed = rssEp; rssError = null; }
      } catch (e) {
        rssError = rssError || e;
      }
    }
    if (fromFeed) {
      episodeState.ep = { ...ep, ...fromFeed, audioUrl: ep.audioUrl || fromFeed.audioUrl };
      episodeState.notes = fromFeed.notesHtml || fromFeed.description || '';
      if (rssError) {
        episodeState.notesError = `Full show notes, chapters, transcript and people come from the RSS feed, which this browser could not read directly.${proxyTriedNote(rssError)} This episode list came from ${data.source}, so showing its description instead.`;
      }
    } else {
      episodeState.notes = ep.description || '';
      episodeState.notesError = rssError
        ? `The RSS feed could not be read directly from this browser, so full show notes, chapters and transcript are unavailable here.${proxyTriedNote(rssError)} Showing the description from the directory instead.`
        : 'This episode was not found in the current feed listing. Showing the stored description.';
    }
  } catch (e) {
    episodeState.notes = ep.description || '';
    episodeState.notesError = `Show notes could not be loaded (${e.message}). Showing the stored description.`;
  }
  episodeState.loadingNotes = false;
  if (route.name === 'episode') render();
  // Chapters + transcript, best effort, straight from the feed's links.
  const full = episodeState.ep;
  // If this episode is playing from a copy without a chaptersUrl
  // (directory fallback), hand the player the feed's link so its
  // ⏮/⏭ buttons can navigate chapters too.
  if (full?.chaptersUrl && current && episodeKey(current.ep) === episodeKey(full)
    && !current.ep.chaptersUrl) {
    current.ep.chaptersUrl = full.chaptersUrl;
    loadChaptersForEpisode(current.ep);
  }
  if (full?.chaptersUrl) {
    fetch(full.chaptersUrl, { credentials: 'omit', referrerPolicy: 'no-referrer' })
      .then((r) => (r.ok ? r.json() : null)).then((json) => {
        const chapters = normalizeChapters(json?.chapters);
        if (chapters.length) {
          // Share with the player cache (updates ⏮/⏭ if playing).
          cacheChapters(full, chapters);
          if (episodeState.ep && episodeKey(episodeState.ep) === episodeKey(full)) {
            episodeState.chapters = chapters;
            if (route.name === 'episode') render();
          }
        }
      }).catch(() => {});
  }
  if (full?.transcripts?.length) {
    const pick = full.transcripts.find((t) => /plain/.test(t.type))
      || full.transcripts.find((t) => /vtt|srt/.test(t.type))
      || full.transcripts.find((t) => /json/.test(t.type))
      || full.transcripts[0];
    fetch(pick.url).then((r) => (r.ok ? r.text() : null)).then((text) => {
      if (!text) return;
      let cleaned = text;
      if (/json/.test(pick.type)) {
        try {
          const parsed = JSON.parse(text);
          const segments = parsed.segments || parsed.transcript || [];
          cleaned = segments.map((s) => s.body || s.text || '').filter(Boolean).join('\n');
        } catch { /* keep raw */ }
      } else if (/vtt|srt/.test(pick.type)) {
        cleaned = text.split('\n')
          .filter((line) => line.trim() && !/^\d+$/.test(line.trim()) && !line.includes('-->') && !/^WEBVTT/.test(line))
          .join('\n');
      }
      episodeState.transcript = cleaned.slice(0, 200000);
      if (route.name === 'episode') render();
    }).catch(() => {});
  }
}

function openEpisode(ep, show) {
  episodeState = { ep, show, notes: null, notesError: '', chapters: null, transcript: null, loadingNotes: false };
  episodeRegistry.set(episodeKey(ep), { ep, show });
  navigate({ name: 'episode', key: episodeKey(ep) });
  loadEpisodeNotes(ep, show);
}

function episodeView() {
  const { ep, show, notes, notesError, chapters, transcript, loadingNotes } = episodeState;
  if (!ep) return '<p class="spinner">Loading episode…</p>';
  const key = episodeKey(ep);
  const prog = progress[key];
  const persons = ep.persons || [];
  return `
    <div class="showhead">
      <div class="artwrap">
        <img src="${esc(episodeArtwork(ep, show))}" alt="" decoding="async" fetchpriority="high">
        ${safeHttpUrl(show?.funding?.url) ? `<a class="fundingbtn" href="${esc(safeHttpUrl(show.funding.url))}" target="_blank" rel="noopener noreferrer">♥︎ ${esc(show.funding.message || 'Donate')}</a>` : ''}
      </div>
      <div class="meta">
        <h2>${esc(ep.title)}</h2>
        <p class="muted" style="margin:0">
          <button data-action="open-show" data-feed="${esc(show?.feedUrl || ep.feedUrl)}"
            style="border:0;background:transparent;color:var(--accent);font:inherit;font-weight:600;cursor:pointer;padding:0">${esc(show?.title || '')}</button>
        </p>
        <p class="muted small">${esc([formatDate(ep.published), ep.durationSec ? formatDuration(ep.durationSec) : '',
          prog && !played.has(key) ? `${formatTime(prog.pos)} in` : ''].filter(Boolean).join(' · '))}</p>
        <div class="actions">
          <button class="btn primary" data-action="play-episode" data-feed="${esc(show?.feedUrl || ep.feedUrl)}" data-key="${esc(key)}">
            ${current && episodeKey(current.ep) === key && !audio.paused ? '❚❚ Pause' : (prog && !played.has(key) ? '▶ Resume' : '▶ Play')}</button>
          <button class="btn" data-action="queue-episode" data-feed="${esc(show?.feedUrl || ep.feedUrl)}" data-key="${esc(key)}">+ Queue</button>
          <button class="btn" data-action="download-episode" data-feed="${esc(show?.feedUrl || ep.feedUrl)}" data-key="${esc(key)}">
            ${downloadedKeys.has(key) ? `Downloaded (${formatBytes(downloadedKeys.get(key))})` : (downloading.has(key) ? 'Downloading…' : '↓ Download')}</button>
          <button class="btn" data-action="toggle-played" data-key="${esc(key)}">${played.has(key) ? 'Mark unplayed' : 'Mark played'}</button>
          ${safeHttpUrl(ep.link) ? `<a class="btn" style="text-decoration:none" href="${esc(safeHttpUrl(ep.link))}" target="_blank" rel="noopener noreferrer">Episode page</a>` : ''}
        </div>
      </div>
    </div>
    ${persons.length ? `<h2>People</h2><div class="persons">${persons.map((p) => `
      <span class="person">${p.img ? `<img src="${esc(pickArtwork(p.img))}" alt="" loading="lazy" decoding="async">` : ''}
      ${safeHttpUrl(p.href) ? `<a href="${esc(safeHttpUrl(p.href))}" target="_blank" rel="noopener noreferrer">${esc(p.name)}</a>` : esc(p.name)}
      ${p.role ? `<span class="muted small">${esc(p.role)}</span>` : ''}</span>`).join('')}</div>` : ''}
    ${ep.soundbites?.length ? `<h2>Soundbites</h2><div class="actions">${ep.soundbites.map((s) => `
      <button class="btn small" data-action="seek-to" data-seconds="${s.start}">▶ ${esc(s.title || formatTime(s.start))} (${formatTime(s.start)})</button>`).join('')}</div>` : ''}
    ${chapters?.length ? `<h2>Chapters</h2><ul class="chapters">${chapters.map((c) => `
      <li><button data-action="seek-to" data-seconds="${c.start}">
        <span class="tc">${formatTime(c.start)}</span><span>${esc(c.title)}</span></button></li>`).join('')}</ul>` : ''}
    <h2>Show notes</h2>
    ${loadingNotes ? '<p class="spinner">Loading notes from the feed…</p>' : ''}
    ${notesError ? `<div class="notice"><p style="margin:0">${esc(notesError)}</p></div>` : ''}
    ${notes ? `<div class="notes">${renderNotesHtml(notes)}</div>` : (loadingNotes ? '' : '<p class="muted">No show notes in the feed for this episode.</p>')}
    ${transcript ? `<h2>Transcript</h2><div class="transcript">${esc(transcript)}</div>` : ''}`;
}

// --------------------------------------------------------------- downloads
let downloadsList = [];
function downloadsView() {
  const total = downloadsList.reduce((sum, d) => sum + (d.size || 0), 0);
  if (!downloadsList.length) {
    return `<div class="empty"><h3>No downloads</h3>
      <p>Download episodes for offline listening inside the app — on a plane, in the mountains, anywhere without signal. Use the ↓ button on any episode.</p></div>`;
  }
  for (const d of downloadsList) episodeRegistry.set(d.key, { ep: d.ep, show: d.show });
  return `
    <p class="muted">${downloadsList.length} episode${downloadsList.length === 1 ? '' : 's'} · ${formatBytes(total)} stored on this device.</p>
    ${downloadsList.map((d) => `
      <div class="row" style="cursor:default">
        ${episodeArtButton(d.ep, d.show, d.key, Boolean(current && episodeKey(current.ep) === d.key && !audio.paused))}
        <span class="grow">
          <span class="title">${esc(d.ep.title)}</span>
          <span class="sub">${esc(d.show?.title || '')} · ${formatBytes(d.size)} · ${formatDate(d.downloadedAt)}</span>
        </span>
        <button class="btn small danger" data-action="delete-download" data-key="${esc(d.key)}">Delete</button>
      </div>`).join('')}`;
}

// ------------------------------------------- background checks / IDB mirror
let mirrorTimer = null;
function mirrorToIdb() {
  // Service workers cannot read localStorage, so mirror what a background
  // check needs into IndexedDB: subscriptions and latest-episode state.
  clearTimeout(mirrorTimer);
  mirrorTimer = setTimeout(() => {
    const subs = subscriptions.map((s) => ({
      feedUrl: s.feedUrl, title: s.title, image: s.image || '', itunesId: s.itunesId || null,
    }));
    idbOp('readwrite', (store) => store.put(subs, 'subscriptions'), 'kv').catch(() => {});
    idbOp('readwrite', (store) => store.put(latestByFeed, 'latest'), 'kv').catch(() => {});
    // The proxy template may contain a secret; it mirrors only into
    // this device's IndexedDB so background checks can use it, and is
    // excluded from JSON backups like the Podcast Index key.
    idbOp('readwrite', (store) => store.put(settings.feedProxyUrl || '', 'feedProxyUrl'), 'kv').catch(() => {});
  }, 250);
}

async function readSwInbox() {
  try {
    const inbox = await idbOp('readonly', (store) => store.get('inbox'), 'kv');
    if (!inbox?.newEpisodes?.length) return;
    let added = 0;
    for (const { feedUrl, ep } of inbox.newEpisodes) {
      if (ep && episodeKey(latestByFeed[feedUrl] || {}) !== episodeKey(ep)) {
        latestByFeed[feedUrl] = ep;
        added += 1;
      }
    }
    await idbOp('readwrite', (store) => store.delete('inbox'), 'kv').catch(() => {});
    if (added) {
      saveLatest();
      toast(`${added} new episode${added === 1 ? '' : 's'} found by a background check.`);
      render();
    }
  } catch { /* no inbox */ }
}

let periodicSyncStatus = 'unknown';
async function setupPeriodicSync() {
  // Periodic Background Sync: Chromium installed PWAs only. Safari/iOS and
  // Firefox do not implement it; there, checks run on open / foreground /
  // reconnect instead. The browser decides actual timing (12h minimum).
  try {
    if (!('serviceWorker' in navigator)) { periodicSyncStatus = 'unsupported'; return; }
    const registration = await navigator.serviceWorker.ready;
    if (!('periodicSync' in registration)) { periodicSyncStatus = 'unsupported'; return; }
    if (!settings.backgroundCheck) {
      await registration.periodicSync.unregister('check-new-episodes').catch(() => {});
      periodicSyncStatus = 'off';
      return;
    }
    const permission = await navigator.permissions.query({ name: 'periodic-background-sync' }).catch(() => null);
    if (permission && permission.state !== 'granted') {
      periodicSyncStatus = `permission ${permission.state} (install the app and use it regularly; Chromium grants this based on engagement)`;
      return;
    }
    await registration.periodicSync.register('check-new-episodes', { minInterval: 12 * 60 * 60 * 1000 });
    periodicSyncStatus = 'registered (browser runs it roughly every 12 hours or less often)';
  } catch (e) {
    periodicSyncStatus = `unavailable (${e.message})`;
  }
  if (route.name === 'settings') render();
}

// ------------------------------------------------------------ subscriptions
function subscribe(show) {
  if (isSubscribed(show.feedUrl)) return;
  const previousCount = subscriptions.length;
  subscriptions.push({ ...snapshotShow(show), category: show.category || '', addedAt: new Date().toISOString() });
  saveSubs();
  requestPersistentStorageAfterFirstSubscription(previousCount);
  toast(`Subscribed to ${show.title}.`);
  refreshLatest({ onlyFeed: show.feedUrl }).catch(() => {});
}

function unsubscribe(feedUrl) {
  const sub = subscriptions.find((s) => normalizeFeedUrl(s.feedUrl) === normalizeFeedUrl(feedUrl));
  subscriptions = subscriptions.filter((s) => normalizeFeedUrl(s.feedUrl) !== normalizeFeedUrl(feedUrl));
  saveSubs();
  toast(`Unsubscribed from ${sub?.title || 'show'}. Downloads and progress are kept.`);
}

let enrichQueue = [];
let enrichRunning = false;
function queueEnrichment(subs) {
  enrichQueue.push(...subs.map((s) => s.feedUrl));
  if (!enrichRunning) runEnrichment();
}
async function runEnrichment() {
  enrichRunning = true;
  let enrichedAny = false;
  while (enrichQueue.length) {
    const feedUrl = enrichQueue.shift();
    const idx = subscriptions.findIndex((s) => s.feedUrl === feedUrl);
    if (idx < 0) continue;
    const sub = subscriptions[idx];
    // Complete metadata is not enough: an Apple collectionId is what lets
    // the episode fallback work when RSS is CORS-blocked, so resolve and
    // persist it for OPML-imported / add-by-URL shows too.
    if (sub.image && sub.author && sub.description
      && (sub.itunesId || isPrivateFeedUrl(feedUrl))) continue;
    // Private feeds: enrich only from the feed itself, never send the
    // credential-bearing URL to Robot/PI/Apple.
    const privateFeed = isPrivateFeedUrl(feedUrl);
    try {
      let enriched = null;
      if (!(sub.image && sub.author && sub.description)) {
        // Podcast Robot first (keyless), then the user's own Podcast
        // Index key, then the RSS feed itself.
        if (!privateFeed) {
          try {
            enriched = await robot.podcast(feedUrl);
          } catch { /* fall through to Podcast Index / RSS / Apple */ }
        }
        if (!privateFeed && !enriched?.image && piConfigured()) {
          try {
            const piShow = await piClient().podcastByFeedUrl(feedUrl);
            if (piShow) enriched = { ...(enriched || {}), ...Object.fromEntries(Object.entries(piShow).filter(([, v]) => v)) };
          } catch { /* fall through to RSS / Apple */ }
        }
        if (!enriched?.image) {
          try {
            // Channel metadata only: latest-only scan, not a full
            // DOMParser pass over every episode in the feed.
            const { text } = await fetchFeedText(feedUrl, {
              proxyTemplate: settings.feedProxyUrl,
            });
            const { show } = parseLatestRss(text, feedUrl);
            enriched = { ...(enriched || {}), ...show, itunesId: enriched?.itunesId || null };
          } catch { /* RSS blocked */ }
        }
      }
      if (!privateFeed && !sub.itunesId && !enriched?.itunesId) {
        // Exact feedUrl match only (see resolveItunesId); also fills
        // author/image/description/link gaps from the Apple record.
        const itunesId = await resolveItunesId({
          feedUrl,
          title: enriched?.title && enriched.title !== feedUrl ? enriched.title : sub.title,
        }).catch(() => null);
        if (itunesId) enriched = { ...(enriched || {}), itunesId };
      }
      if (enriched) {
        const currentIdx = subscriptions.findIndex((s) => s.feedUrl === feedUrl);
        if (currentIdx >= 0) {
          const patch = Object.fromEntries(Object.entries(snapshotShow(enriched)).filter(([, v]) => v));
          if (patch.title === feedUrl && subscriptions[currentIdx].title !== feedUrl) delete patch.title;
          subscriptions[currentIdx] = {
            ...subscriptions[currentIdx],
            ...patch,
            feedUrl, // keep the URL the user imported
            category: subscriptions[currentIdx].category || '',
          };
          saveSubs();
          enrichedAny = true;
        }
      }
    } catch { /* enrichment is best-effort */ }
    await new Promise((r) => setTimeout(r, 400)); // stay well under rate limits
    await yieldToMainThread();
  }
  enrichRunning = false;
  // One render for the whole enrichment batch, not one per show.
  if (enrichedAny && route.name === 'library') render();
}


// Yield so feed parsing/rendering never monopolizes Safari's main
// thread during a bulk check. scheduler.yield is Chromium-only today;
// setTimeout is the Safari-safe fallback.
async function yieldToMainThread() {
  try {
    if (typeof scheduler !== 'undefined' && typeof scheduler.yield === 'function') {
      await scheduler.yield();
      return;
    }
  } catch { /* fall through */ }
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * Latest episode only, for bulk Library refresh. This deliberately
 * does NOT call loadShow: that force-parses every episode (full notes,
 * persons, transcripts) and kicks off directory enrichment per show,
 * which can lock up Safari's installed-app process with a 15-show
 * library. Here RSS is fetched direct-first / own-proxy-on-failure
 * (same privacy ordering as fetchRss) and scanned for channel
 * metadata + newest item only. Directory fallbacks run only when RSS
 * fails, request one episode, and never enrich metadata. Private
 * feeds skip directories entirely, exactly as in loadShow.
 * Returns { show, episode, source, metadataChanged }.
 */
async function loadLatestEpisode(sub) {
  const feedUrl = sub.feedUrl;
  const privateFeed = isPrivateFeedUrl(feedUrl);
  const errors = [];
  let rssError = null;
  try {
    const { text, viaProxy } = await fetchFeedText(feedUrl, {
      proxyTemplate: settings.feedProxyUrl,
    });
    const { show, episode } = parseLatestRss(text, feedUrl);
    if (episode) {
      const merged = { ...sub, ...Object.fromEntries(Object.entries(show).filter(([, v]) => v !== '' && v !== null && !(Array.isArray(v) && !v.length))) };
      if (sub.funding && !merged.funding) merged.funding = sub.funding;
      if (sub.feedId) merged.feedId = sub.feedId;
      if (sub.itunesId) merged.itunesId = sub.itunesId;
      const metadataChanged = persistShowMetadata(merged, feedUrl, { deferSave: true });
      // The full episode list may now be stale; show pages refetch it
      // on demand instead of serving the pre-refresh cache.
      episodeCache.delete(feedUrl);
      return {
        show: merged,
        episode,
        source: viaProxy ? 'RSS feed (via your proxy)' : 'RSS feed',
        metadataChanged,
      };
    }
    rssError = new Error('Feed contained no episodes.');
    errors.push(`RSS: ${rssError.message}`);
  } catch (e) {
    rssError = e;
    errors.push(`RSS: ${e.message}`);
  }

  if (privateFeed) {
    throw Object.assign(
      new Error(`Private feed could not be read. (${rssError ? rssError.message : 'Feed contained no episodes.'})`,
        { cause: rssError || undefined }),
      { kind: 'private-feed', rssError },
    );
  }
  if (!robot.blocked) {
    try {
      const episodes = await robot.episodes(sub.feedId || sub.podcastGuid || feedUrl, sub, 1);
      if (episodes.length) {
        return { show: sub, episode: episodes[0], source: 'Podcast Robot', metadataChanged: false };
      }
      errors.push('Podcast Robot: no episodes returned');
    } catch (e) {
      errors.push(`Podcast Robot: ${e.message}`);
    }
  }
  if (piConfigured()) {
    try {
      const episodes = await piClient().episodesByFeedUrl(feedUrl, sub, 1);
      if (episodes.length) {
        return { show: sub, episode: episodes[0], source: 'Podcast Index', metadataChanged: false };
      }
      errors.push('Podcast Index: no episodes returned');
    } catch (e) {
      errors.push(`Podcast Index: ${e.message}`);
    }
  }
  try {
    const { track, episodes, itunesId } = await appleEpisodes(sub);
    const appleShow = track ? normalizeShow(track) : null;
    const merged = { ...sub, itunesId };
    if (appleShow) {
      for (const field of ['author', 'image', 'description', 'link', 'categories']) {
        if (!merged[field] && appleShow[field]) merged[field] = appleShow[field];
      }
      if (!merged.title || merged.title === feedUrl) merged.title = appleShow.title;
    }
    const metadataChanged = persistShowMetadata(merged, feedUrl, { deferSave: true });
    return { show: merged, episode: episodes[0], source: 'Apple Podcasts', metadataChanged };
  } catch (appleErr) {
    errors.push(`Apple Podcasts: ${appleErr.message}`);
    throw Object.assign(
      new Error(`Episodes unavailable. ${errors.join(' ')}`, { cause: appleErr }),
      { kind: 'unavailable', rssError },
    );
  }
}

let refreshing = false;
async function refreshLatest({ manual = false, onlyFeed = null } = {}) {
  if (refreshing) {
    if (manual) toast('Already checking for new episodes…');
    return false;
  }
  if (!subscriptions.length) {
    if (manual) {
      setRefreshState('latest', 'error', { restoreFocus: true });
      toast('No subscriptions to check yet. Add a show first.', 5000, { error: true });
    }
    return false;
  }
  const allTargets = onlyFeed
    ? subscriptions.filter((s) => s.feedUrl === onlyFeed)
    : [...subscriptions];
  if (!allTargets.length) return false;
  // Automatic checks skip feeds checked in the last 15 minutes (the
  // foreground/reconnect cadence); manual checks and single-feed
  // checks (subscribe, show refresh) always run. This keeps an app
  // relaunch or focus change from re-parsing the whole library.
  const AUTO_CHECK_MIN_INTERVAL_MS = 15 * 60 * 1000;
  const targets = (manual || onlyFeed)
    ? allTargets
    : allTargets.filter((sub) => {
      const checkedAt = Number(feedCheckAt[normalizeFeedUrl(sub.feedUrl)] || 0);
      return !checkedAt || Date.now() - checkedAt >= AUTO_CHECK_MIN_INTERVAL_MS;
    });
  if (!targets.length) return false;
  refreshing = true;
  setRefreshState('latest', 'busy', {
    announce: manual ? 'Checking for new episodes…' : '',
    restoreFocus: manual,
  });
  let newCount = 0;
  let failures = 0;
  let privateFailures = 0;
  let unexpected = null;
  try {
    // Latest-only checks, two at a time, yielding between feeds so
    // Safari can paint/respond during a bulk refresh. No per-feed
    // render or localStorage write: metadata/latest/check-times are
    // persisted once at the end, then one render below.
    let metadataChanged = false;
    const pool = [...targets];
    const worker = async () => {
      while (pool.length) {
        const sub = pool.shift();
        try {
          const data = await loadLatestEpisode(sub);
          if (data.metadataChanged) metadataChanged = true;
          const latest = data.episode;
          if (latest) {
            if (!latest.image && data.show?.image) latest.image = data.show.image;
            latest.image = upgradeArtworkUrl(latest.image);
            const previous = latestByFeed[sub.feedUrl];
            if (!previous || episodeKey(previous) !== episodeKey(latest)) {
              if (previous) newCount += 1;
              latestByFeed[sub.feedUrl] = snapshotEpisode(latest);
            } else if (!previous.image && latest.image) {
              latestByFeed[sub.feedUrl] = snapshotEpisode(latest);
            }
          }
        } catch (e) {
          failures += 1;
          if (e?.kind === 'private-feed') privateFailures += 1;
        } finally {
          feedCheckAt[normalizeFeedUrl(sub.feedUrl)] = Date.now();
        }
        await yieldToMainThread();
      }
    };
    await Promise.all([worker(), worker()]);
    lastCheckAt = new Date().toISOString();
    LS.set('lastCheckAt', lastCheckAt);
    LS.set('feedCheckAt', feedCheckAt);
    if (metadataChanged) saveSubs();
    saveLatest();
  } catch (e) {
    unexpected = e;
  } finally {
    refreshing = false;
  }
  const outcome = unexpected ? 'error' : refreshOutcome(targets.length, failures);
  setRefreshState('latest', outcome);
  const newText = `${newCount} new episode${newCount === 1 ? '' : 's'}`;
  if (manual) {
    if (outcome === 'error') {
      toast(privateFailures && privateFailures === targets.length
        ? (proxyConfigured()
          ? 'Could not check: private feed(s) could not be read directly or through your feed proxy, and their addresses were not sent to any directory.'
          : 'Could not check: private feed(s) could not be read directly by the browser, and their addresses were not sent to any directory. Settings → Advanced can add your own feed proxy.')
        : targets.length === 1
          ? 'Could not check that show. Its feed could not be read from the browser.'
          : `Could not check ${targets.length} shows. No feeds could be read from the browser.`,
      7000, { error: true });
    } else if (outcome === 'partial') {
      toast(`Checked ${targets.length} shows. ${newText}; ${failures} feed${failures === 1 ? '' : 's'} could not be read from the browser.${privateFailures ? ` ${privateFailures} private feed${privateFailures === 1 ? '' : 's'} could not be read ${proxyConfigured() ? 'directly or through your feed proxy' : 'directly by the browser; Settings → Advanced can add your own feed proxy'} and ${privateFailures === 1 ? 'was' : 'were'} not sent to any directory.` : ''}`, 7000, { error: true });
    } else {
      toast(`Checked ${targets.length} show${targets.length === 1 ? '' : 's'}. ${newText}.`, 5000);
    }
  } else if (newCount) {
    toast(failures
      ? `${newText} since last check; ${failures} feed${failures === 1 ? '' : 's'} could not be read.`
      : `${newText} since last check.`);
  }
  // Background checks still move the app-bar / Check now button through
  // busy -> result, but never rebuild onboarding out from under the user.
  if (route.name !== 'onboarding') render();
  else syncRefreshUi();
  return outcome !== 'error';
}

// -------------------------------------------------------------- OPML / data
async function importOpmlText(text, sourceName = 'OPML file') {
  let entries;
  try {
    entries = parseOPML(text);
  } catch (e) {
    toast(`Import failed: ${e.message}`, 6000);
    return;
  }
  if (!entries.length) {
    toast(`No feeds found in ${sourceName}.`, 5000);
    return;
  }
  const previousCount = subscriptions.length;
  const { merged, added, skipped, addedEntries } = mergeSubscriptions(subscriptions, entries);
  subscriptions = merged;
  saveSubs();
  requestPersistentStorageAfterFirstSubscription(previousCount, added);
  const privateCount = addedEntries.filter((e) => isPrivateFeedUrl(e.feedUrl || e.xmlUrl)).length;
  toast(`Imported ${added} subscription${added === 1 ? '' : 's'} (${skipped} skipped as duplicates). Fetching show details in the background…`
    + (privateCount
      ? ` ${privateCount} private feed${privateCount === 1 ? '' : 's'} detected: private addresses are never sent to directories. ${proxyConfigured() ? 'If a host does not allow browsers to read its feed directly, your feed proxy will be tried after the direct fetch.' : 'Hosts that do not allow browsers to read feeds directly will not load episodes here unless you add your own feed proxy in Settings → Advanced.'}`
      : ''), privateCount ? 9000 : 6000);
  queueEnrichment(addedEntries);
  refreshLatest().catch(() => {});
  navigate({ name: 'library' }, { replace: true });
  routeStack.length = 0;
  render();
}

function downloadTextFile(filename, text, type = 'text/plain') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function exportOpml() {
  if (!subscriptions.length) { toast('No subscriptions to export yet.'); return; }
  downloadTextFile('subscriptions.opml', generateOPML(subscriptions), 'text/x-opml');
  toast(`Exported ${subscriptions.length} subscriptions to subscriptions.opml.`);
}

function exportBackup() {
  // Podcast Index credentials and the feed proxy template (which may
  // contain a secret path) never leave the device in a backup file.
  const { piApiKey, piApiSecret, feedProxyUrl, ...safeSettings } = settings;
  const backup = {
    app: 'podcaster',
    version: 1,
    exportedAt: new Date().toISOString(),
    subscriptions,
    settings: safeSettings,
    progress,
    played: [...played],
    queue,
    latest: latestByFeed,
    dismissedLatest,
    volumeTrims,
    showDownloadRetention,
  };
  downloadTextFile('podcast-backup.json', JSON.stringify(backup, null, 2), 'application/json');
  toast('Backup exported. Downloaded audio files are not included.');
}

async function importBackupText(text) {
  let backup;
  try { backup = JSON.parse(text); } catch { toast('Backup import failed: not valid JSON.', 5000); return; }
  // Accept backups from before the Podcaster rename too.
  if (!['podcaster', 'podcast-player-by-Muse'].includes(backup.app) || !Array.isArray(backup.subscriptions)) {
    toast('Backup import failed: this does not look like a backup from this app.', 5000);
    return;
  }
  const previousCount = subscriptions.length;
  const { merged, added, skipped } = mergeSubscriptions(subscriptions, backup.subscriptions.map((s) => ({
    title: s.title, xmlUrl: s.feedUrl, htmlUrl: s.link, category: s.category,
  })));
  // Restore full metadata for the merged-in shows.
  const byUrl = new Map(backup.subscriptions.map((s) => [normalizeFeedUrl(s.feedUrl), s]));
  subscriptions = merged.map((s) => ({ ...s, ...(byUrl.get(normalizeFeedUrl(s.feedUrl)) || {}) }));
  if (backup.settings) {
    // Never restore Podcast Index credentials or a feed proxy
    // template from a file.
    const { piApiKey, piApiSecret, feedProxyUrl, ...restoredSettings } = backup.settings;
    settings = { ...settings, ...restoredSettings };
    settings.downloadRetention = normalizeDownloadRetention(settings.downloadRetention);
  }
  if (backup.progress) progress = { ...backup.progress, ...progress };
  if (Array.isArray(backup.played)) played = new Set([...played, ...backup.played]);
  if (Array.isArray(backup.queue) && !queue.length) queue = backup.queue;
  if (backup.latest) latestByFeed = { ...backup.latest, ...latestByFeed };
  if (backup.dismissedLatest) {
    // Merge by episode key, keeping the newest dismissal timestamp.
    const restored = normalizeDismissedLatest(backup.dismissedLatest);
    for (const [key, at] of Object.entries(restored)) {
      if (!dismissedLatest[key] || Date.parse(at) > Date.parse(dismissedLatest[key])) {
        dismissedLatest[key] = at;
      }
    }
    dismissedLatest = pruneDismissedLatest(dismissedLatest);
  }
  if (backup.volumeTrims && typeof backup.volumeTrims === 'object') {
    // Validate/clamp imported trims; local values win on conflict,
    // matching progress/latest merge behavior above.
    const restored = {};
    for (const [feedUrl, db] of Object.entries(backup.volumeTrims)) {
      const clamped = Math.round(clampTrimDb(db));
      if (clamped !== 0) restored[normalizeFeedUrl(feedUrl)] = clamped;
    }
    volumeTrims = { ...restored, ...volumeTrims };
    applyVolume();
  }
  if (backup.showDownloadRetention && typeof backup.showDownloadRetention === 'object') {
    // Validate imported overrides; local values win on conflict.
    const restored = normalizeShowDownloadRetentionMap(
      Object.fromEntries(Object.entries(backup.showDownloadRetention)
        .map(([feedUrl, value]) => [normalizeFeedUrl(feedUrl), value])));
    showDownloadRetention = { ...restored, ...showDownloadRetention };
  }
  saveSubs(); saveSettings(); saveProgress(); savePlayed(); saveQueue(); saveLatest(); saveDismissedLatest(); saveVolumeTrims(); saveShowDownloadRetention();
  requestPersistentStorageAfterFirstSubscription(previousCount, added);
  toast(`Backup imported: ${added} subscriptions added, ${skipped} already present.`, 6000);
  navigate({ name: 'library' }, { replace: true });
  routeStack.length = 0;
  render();
}

// ---------------------------------------------------------------- settings
let installPromptEvent = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installPromptEvent = e;
  if (route.name === 'settings') render();
});
window.addEventListener('appinstalled', () => {
  requestPersistentStorage('install-accepted').catch(() => {});
});

function isStandalone() {
  return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
}
function isIos() {
  return /iPhone|iPad|iPod/.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}


// -------------------------------------------------------------- onboarding
// First-run setup for fresh installs: Welcome (+ platform install steps),
// Topics, You're ready. Search/trending work keyless via Podcast Robot,
// so no API-key step; an optional own Podcast Index key lives in
// Settings. Existing users are never forced through it
// (see shouldShowOnboarding); Settings -> About can re-run it.
let onboardingState = null; // {step, topics:Set, customTopic, topicError}

function currentPlatform() {
  return detectPlatform(navigator.userAgent, navigator.platform, navigator.maxTouchPoints || 0);
}

function installStepsHtml() {
  const info = installInstructions(currentPlatform());
  return `
    <div class="notice installsteps">
      <h3>${esc(info.title)}</h3>
      <p class="small" style="margin:0 0 6px">${esc(info.intro)}</p>
      <ol>${info.steps.map((step) => `<li>${esc(step)}</li>`).join('')}</ol>
    </div>`;
}

function startOnboarding() {
  onboardingState = {
    step: 1,
    topics: new Set(normalizeTopics(settings.topics?.length ? settings.topics : DEFAULT_TOPICS)),
    customTopic: '',
    topicError: '',
  };
  routeStack.length = 0;
  navigate({ name: 'onboarding' }, { replace: true });
}

function finishOnboarding(destination) {
  settings.onboarded = true;
  saveSettings();
  onboardingState = null;
  routeStack.length = 0;
  navigate({ name: destination }, { replace: true });
  if (destination === 'discover') loadDiscover();
}

function onboardingView() {
  const st = onboardingState;
  if (!st) return '<p class="spinner">Loading…</p>';
  const progress = `
    <p class="onboard-progress" aria-label="Step ${st.step} of 3">Step ${st.step} of 3</p>
    <div class="onboard-bar" aria-hidden="true"><span style="width:${(st.step / 3) * 100}%"></span></div>`;

  if (st.step === 1) {
    return `
    <div class="onboard">
      ${progress}
      <img class="onboard-icon" src="apple-touch-icon.png" alt="" width="112" height="112">
      <h2>Welcome to Podcaster</h2>
      <p>A podcast player that runs entirely in your browser. No account,
      no tracking: your subscriptions, progress and downloads stay on this
      device. Bring your shows with OPML import, take them anywhere with
      OPML export.</p>
      <p class="muted">Setup takes about a minute: pick your topics and
      start listening. Search and trending work out of the box — no
      account and no API key needed.</p>
      ${isStandalone() ? '<p class="muted">You are already running the installed app. Nice.</p>' : installStepsHtml()}
      <div class="actions onboard-actions">
        <button class="btn primary big" data-action="onboard-next">Get started</button>
        <button class="btn big" data-action="onboard-import">Import OPML instead</button>
      </div>
      <p class="hint">Already use another podcast app? Import OPML instead
      brings your subscriptions over and skips this setup.</p>
    </div>`;
  }

  if (st.step === 2) {
    const allTopics = normalizeTopics([...PRESET_TOPICS, ...st.topics]);
    return `
    <div class="onboard">
      ${progress}
      <h2>What do you want to discover?</h2>
      <p class="muted">Tap topics to turn them on or off. Each one becomes a
      row of shows on the Discover tab. You can change these any time in
      Settings.</p>
      <div class="chips" role="group" aria-label="Topics">
        ${allTopics.map((topic) => `
          <button type="button" class="chip ${st.topics.has(topic) ? 'on' : ''}"
            data-action="onboard-topic" data-topic="${esc(topic)}"
            aria-pressed="${st.topics.has(topic)}">${esc(topic)}</button>`).join('')}
      </div>
      <form id="onboardTopicForm" class="field">
        <label for="onboardCustomTopic">Add your own topic</label>
        <div class="searchbar">
          <input type="text" id="onboardCustomTopic" placeholder="e.g. jazz, gardening, space"
            value="${esc(st.customTopic)}" autocomplete="off" enterkeyhint="done">
          <button class="btn" type="submit">Add</button>
        </div>
        <p class="hint">Separate several with commas, then tap Add (or press Enter).</p>
      </form>
      ${st.topicError ? `<p class="onboard-error" role="alert">${esc(st.topicError)}</p>` : ''}
      <div class="actions onboard-actions">
        <button class="btn big" data-action="onboard-back">Back</button>
        <button class="btn primary big" data-action="onboard-topics-continue">Continue</button>
        <button class="btn big" data-action="onboard-topics-skip">Skip</button>
      </div>
      <p class="hint">Skip keeps the starter topics: ${esc(DEFAULT_TOPICS.join(', '))}.</p>
    </div>`;
  }

  return `
    <div class="onboard">
      ${progress}
      <h2>You're ready</h2>
      <p>Search, trending and episode lists work right away, powered by
      <strong>Podcast Robot</strong> over the open Podcast Index directory.
      No account, no API key, nothing to paste.</p>
      <p class="muted">Your topics are saved. Head to Discover to browse
      trending shows and your topic rows, or import your subscriptions
      from another app with OPML in Settings.</p>
      <div class="actions onboard-actions">
        <button class="btn big" data-action="onboard-back">Back</button>
        <button class="btn primary big" data-action="onboard-finish">Start discovering</button>
      </div>
      <p class="hint">Optional, for later: Settings has an Advanced
      disclosure below Your Data for your own free Podcast Index API key
      and your own feed proxy. Most people never need either.</p>
      <div class="actions onboard-actions">
        <button class="btn big" data-action="onboard-finish-settings">Open Settings</button>
      </div>
    </div>`;
}

/** Read in-progress inputs back into onboardingState (survives Back/re-render). */
function captureOnboardingInputs() {
  if (!onboardingState) return;
  const custom = $('#onboardCustomTopic');
  if (custom) onboardingState.customTopic = custom.value;
}

function settingsView() {
  const featuredSub = subscriptions.find(
    (s) => normalizeFeedUrl(s.feedUrl) === normalizeFeedUrl(FEATURED_SHOW.feedUrl));
  return `
    <h2>Subscriptions</h2>
    <div class="actions">
      <button class="btn primary" data-action="import-opml">Import OPML</button>
      <button class="btn" data-action="export-opml">Export OPML</button>
    </div>
    <p class="muted small">Import merges into your existing subscriptions and skips duplicates. You can also drag and drop an .opml file onto the page.</p>
    <form id="addFeedForm" class="field">
      <label for="addFeedUrl">Add by RSS feed URL</label>
      <div class="searchbar">
        <input type="url" id="addFeedUrl" placeholder="https://example.com/feed.xml" required inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false">
        <button class="btn" type="submit">Add</button>
      </div>
    </form>

    <h2>Discover</h2>
    <div class="field">
      <label for="topicsInput">Topic rows (one per line)</label>
      <textarea id="topicsInput" spellcheck="false">${esc(settings.topics.join('\n'))}</textarea>
      <div class="actions"><button class="btn" data-action="save-topics">Save topics</button></div>
    </div>

    <h2>Playback</h2>
    <div class="field">
      <label for="skipBackInput">Skip back (seconds)</label>
      <input type="number" id="skipBackInput" min="5" max="120" step="5" inputmode="numeric" value="${settings.skipBack}">
      <label for="skipForwardInput">Skip forward (seconds)</label>
      <input type="number" id="skipForwardInput" min="5" max="120" step="5" inputmode="numeric" value="${settings.skipForward}">
      <div class="actions"><button class="btn" data-action="save-skips">Save skip amounts</button></div>
    </div>
    <div class="field">
      <label><input type="checkbox" id="carSkipInput" ${settings.carSkip ? 'checked' : ''}>
        Car / headset buttons skip</label>
      <p class="hint">Next/previous buttons on a car or headset skip forward/back
        by your skip amounts instead of changing episode. Turn off to make
        them match the player's ⏮/⏭ buttons: previous/next chapter when
        the episode has chapters, otherwise restart / next queued episode.</p>
    </div>
    <div class="field">
      <label><input type="checkbox" id="autoCheckInput" ${settings.autoCheck ? 'checked' : ''}>
        Check subscribed shows for new episodes when the app opens, returns to the foreground, or reconnects</label>
    </div>
    <div class="field">
      <label><input type="checkbox" id="backgroundCheckInput" ${settings.backgroundCheck ? 'checked' : ''}>
        Background checks where the browser supports them (Periodic Background Sync)</label>
      <p class="hint">Status: ${esc(periodicSyncStatus)}. Chromium installed PWAs only, roughly every 12 hours at most, timing controlled by the browser. iOS Safari and Firefox do not implement Periodic Background Sync, so on those browsers checks happen when the app is opened or foregrounded. There is no server and no push in this app.</p>
    </div>

    <h2>Install</h2>
    ${isStandalone()
      ? '<p class="muted">Running as an installed app.</p>'
      : `${installPromptEvent ? '<div class="actions"><button class="btn primary" data-action="install-app">Install app</button></div>' : ''}
         ${installStepsHtml()}
         <p class="hint">Installed, the app launches offline and keeps downloads on the device.</p>`}

    <h2>Your Data</h2>
    <p class="muted">Subscriptions, progress, queue and settings live in this browser's local storage. Downloaded episodes live in IndexedDB on this device. Nothing is sent anywhere except the requests needed to search directories and fetch feeds/audio. No accounts, no analytics, no tracking.</p>
    ${formatStorageStatus(storageStatus).map((line) => `<p class="muted small">${esc(line)}</p>`).join('')}
    <div class="field">
      <label for="downloadRetentionInput">Delete downloads</label>
      <select id="downloadRetentionInput">
        <option value="off" ${settings.downloadRetention === 'off' ? 'selected' : ''}>Off</option>
        <option value="after-finishing" ${settings.downloadRetention === 'after-finishing' ? 'selected' : ''}>After finishing</option>
        <option value="keep-latest" ${settings.downloadRetention === 'keep-latest' ? 'selected' : ''}>Keep only latest per show</option>
      </select>
      <p class="hint">After finishing deletes an episode's download shortly
        after it is marked played (Undo or marking unplayed cancels; the
        episode loaded in the player is never deleted). Keep only latest
        keeps the newest download of each show and deletes older ones —
        choosing it prunes existing downloads right away. Any show can
        override this in its Show Settings, including Keep all.</p>
    </div>
    <div class="actions">
      <button class="btn" data-action="export-backup">Export JSON backup</button>
      <button class="btn" data-action="import-backup">Import JSON backup</button>
      <button class="btn danger" data-action="clear-data">Erase all local data</button>
    </div>

    <details class="trim-disclosure settings-disclosure" data-disclosure-key="podcast-index-key">
      <summary>Advanced · Podcast Index API key · <span class="muted">${piConfigured() ? 'configured' : 'not set'}</span> · Feed proxy · <span class="muted">${proxyConfigured() ? 'configured' : 'not set'}</span></summary>
      <p class="muted small"><strong>Optional: your own Podcast Index API key.</strong>
        Search, trending, and episode lists already work with no key, via
        Podcast Robot. A personal key is only a backup: if Podcast Robot is
        unavailable, the app falls back to your key, then to the Apple
        Podcasts directory. Free key and secret from
        <a href="https://api.podcastindex.org/" target="_blank" rel="noopener noreferrer">api.podcastindex.org</a>
        (create an account; the key and secret are two different values).
        They are stored only on this device (local storage), are sent only
        to Podcast Index, and are excluded from JSON backups.
        Status: ${piConfigured() ? 'configured' : 'not configured (not needed)'}.</p>
      <div class="field">
        <label for="piApiKeyInput">Podcast Index API key</label>
        <input type="password" id="piApiKeyInput" autocomplete="off" autocapitalize="off" spellcheck="false" value="${esc(settings.piApiKey || '')}">
      </div>
      <div class="field">
        <label for="piApiSecretInput">Podcast Index API secret</label>
        <input type="password" id="piApiSecretInput" autocomplete="off" autocapitalize="off" spellcheck="false" value="${esc(settings.piApiSecret || '')}">
      </div>
      <div class="actions">
        <button class="btn primary" data-action="save-pi">Save Podcast Index key</button>
        <button class="btn" data-action="clear-pi">Clear</button>
      </div>
      <hr>
      <p class="muted small"><strong>Optional: your own feed proxy.</strong>
        Some feed hosts — especially private/member feeds — don't
        allow browsers to read their feeds directly (a browser
        restriction called CORS). Your own proxy fetches those feeds
        for you. If you run one (for example a free Cloudflare
        Worker; a secure sample is
        in <a href="https://github.com/sc137/Podcaster-by-Muse/blob/main/examples/cloudflare-worker.js" target="_blank" rel="noopener noreferrer">examples/cloudflare-worker.js</a>),
        paste its URL template here with <code>{url}</code> where the
        feed address belongs, for example
        <code>https://my-proxy.example.workers.dev/SECRET/?url={url}</code>.
        Feeds are always fetched directly first; your proxy is tried
        only when the direct fetch fails, so a private feed address
        goes to your proxy only when needed — and still never to
        Podcast Robot, Podcast Index, or Apple Podcasts. Treat this
        template as a credential if it contains a secret: it is stored
        only on this device, masked below, and excluded from JSON
        backups. Status: ${proxyConfigured() ? 'configured' : 'not configured (not needed for most shows)'}.</p>
      <div class="field">
        <label for="feedProxyUrlInput">Feed proxy URL (optional)</label>
        <div class="searchbar">
          <input type="password" id="feedProxyUrlInput" autocomplete="off" autocapitalize="off" spellcheck="false"
            placeholder="https://my-proxy.example.workers.dev/SECRET/?url={url}"
            value="${esc(settings.feedProxyUrl || '')}">
          <button class="btn" type="button" data-action="toggle-proxy-visibility" aria-pressed="false">Show</button>
        </div>
        <p class="hint">Must contain {url} and use HTTPS (localhost HTTP is allowed for development). Test fetches one public feed through the proxy only; it does not save the template.</p>
      </div>
      <div class="actions">
        <button class="btn primary" data-action="save-proxy">Save feed proxy</button>
        <button class="btn" data-action="test-proxy">Test feed proxy</button>
        <button class="btn" data-action="clear-proxy">Clear</button>
      </div>
    </details>

    <h2>About</h2>
    <p class="muted"><strong>Podcaster — version ${APP_VERSION}</strong></p>
    <p class="muted">Made by <a href="https://cantus.us/projects" target="_blank" rel="noopener noreferrer">Sable Cantus</a></p>
    ${featuredSub
      ? `<div class="actions">
           <button class="btn" disabled>✓ Subscribed to ${esc(FEATURED_SHOW.title)}</button>
           <button class="btn" data-action="open-show" data-feed="${esc(featuredSub.feedUrl)}">Open</button>
         </div>`
      : `<div class="actions">
           <button class="btn primary" data-action="subscribe-featured">Subscribe to ${esc(FEATURED_SHOW.title)}</button>
         </div>`}
    <p class="hint">${esc(FEATURED_SHOW.title)} is Sable's podcast. Subscribing adds it to your Library.</p>
    <div class="actions">
      ${refreshButtonHtml('update', 'check-update', { className: 'btn refresh-btn' })}
      <button class="btn" data-action="run-setup">Run setup again</button>
    </div>
    <p class="hint">Run setup again reopens the welcome setup (your current topics are prefilled).</p>
    <p class="hint">Checks for a newer version and reloads if one is found. Your subscriptions, progress, downloads, Podcast Index key and feed proxy are kept.</p>
    <p class="muted">No account and no server of its own — your subscriptions, progress and downloads stay on this device. Search and discovery use Podcast Robot (Podcast Index data); episodes and show notes come from each show's RSS feed, through your feed proxy when configured, with directory fallbacks for public feeds. <a href="https://github.com/sc137/Podcaster-by-Muse#readme" target="_blank" rel="noopener noreferrer">Full details in the project README</a>.</p>
    <h3>What is a podcast?</h3>
    <p class="muted">A podcast is simply an <a href="https://en.wikipedia.org/wiki/RSS" target="_blank" rel="noopener noreferrer">RSS</a> feed with an audio file, like an MP3, attached to each episode. There is no central podcast authority or required hosting service. You can record your own audio, publish your own feed, and share it directly with your audience.</p>
    <p class="muted">Many thanks to <a href="https://archive.org/details/the-history-of-podcasting-adam-curry" target="_blank" rel="noopener noreferrer">Adam Curry</a> and Dave Winer for making audio broadcasting free and accessible to everyone.</p>`;
}

// ------------------------------------------------------- swipe to dismiss
// Modern Web Guidance swipe-to-remove, adapted to Latest rows: each
// row is a scroll-snap track (spacer | content | spacer); an
// IntersectionObserver rooted at the track commits the same dismiss
// action as the ✕ button when the content is mostly swiped away, in
// either direction. Rows are rebuilt on every render, so observers
// are torn down and re-created with the DOM. Without
// IntersectionObserver the rows simply render normally and the ✕
// button remains available.
let swipeObservers = [];
let swipeResizeObserver = null;
function teardownSwipeRows() {
  for (const observer of swipeObservers) observer.disconnect();
  swipeObservers = [];
  swipeResizeObserver?.disconnect();
  swipeResizeObserver = null;
}
function initSwipeRows() {
  teardownSwipeRows();
  if (!('IntersectionObserver' in window)) return;
  const needsScrollWorkaround = !window.CSS?.supports?.('scroll-initial-target', 'nearest');
  if (needsScrollWorkaround && 'ResizeObserver' in window) {
    // Safari can reset snap-container scroll on resize; re-center
    // rows that are at rest (not mid-swipe or being removed).
    swipeResizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const track = entry.target;
        const item = track.closest('.swipe-row');
        if (item && !item.classList.contains('is-activating')
          && !item.classList.contains('is-removing')) {
          track.scrollLeft = track.clientWidth;
        }
      }
    });
  }
  viewEl.querySelectorAll('.swipe-row[data-dismiss-key]').forEach((item) => {
    const track = item.querySelector('.swipe-track');
    const content = item.querySelector('.swipe-content');
    if (!track || !content) return;
    item.classList.add('is-initialized');
    // Center on the content column BEFORE observing, so the initial
    // scroll is not mistaken for a swipe commit.
    track.scrollLeft = track.clientWidth;
    swipeResizeObserver?.observe(track);
    let committed = false;
    const observer = new IntersectionObserver((entries) => {
      const entry = entries.at(-1);
      if (!entry || committed) return;
      const ratio = entry.intersectionRatio;
      const offset = entry.boundingClientRect.x - entry.rootBounds.x;
      if (offset !== 0) item.dataset.swipeDirection = offset > 0 ? 'left' : 'right';
      if (ratio < 0.2) {
        committed = true;
        observer.disconnect();
        swipeResizeObserver?.unobserve(track);
        item.classList.add('is-removing');
        item.inert = true;
        const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        const height = item.getBoundingClientRect().height;
        const collapse = item.animate(
          [{ height: `${height}px` }, { height: '0px' }],
          { duration: reduce ? 150 : 220, easing: 'ease', fill: 'forwards' },
        );
        collapse.finished.catch(() => {}).then(() => {
          dismissLatestEpisode(item.dataset.dismissKey, item.dataset.dismissTitle || '');
        });
        return;
      }
      item.classList.toggle('is-activating', ratio < 0.8);
    }, { root: track, threshold: [0.2, 0.8] });
    observer.observe(content);
    swipeObservers.push(observer);
  });
}

// ------------------------------------------------------------------ render
const TITLES = { library: 'Podcasts', discover: 'Discover', downloads: 'Downloads', settings: 'Settings', show: 'Show', episode: 'Episode', onboarding: 'Welcome' };

function render() {
  const tabForRoute = ['library', 'discover', 'downloads', 'settings'].includes(route.name) ? route.name : null;
  document.querySelectorAll('.tab').forEach((tab) => {
    const active = tab.dataset.tab === tabForRoute;
    tab.classList.toggle('active', active);
    if (active) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  });
  $('#backBtn').classList.toggle('hidden', routeStack.length === 0);
  $('#appTitle').textContent = route.name === 'show' && showState.show
    ? showState.show.title
    : route.name === 'episode' && episodeState.show
      ? episodeState.show.title
      : TITLES[route.name] || 'Podcasts';
  document.title = route.name === 'library' || route.name === 'onboarding'
    ? 'Podcaster'
    : `${$('#appTitle').textContent} · Podcaster`;

  // Preserve horizontal carousel scroll across re-renders (live /
  // trending / topic / subscription rows), keyed by data-scroll-key,
  // so a background refresh does not snap a swiped row back to 0.
  const hscrollLeft = new Map();
  viewEl.querySelectorAll('.hscroll[data-scroll-key]').forEach((el) => {
    if (el.scrollLeft) hscrollLeft.set(el.dataset.scrollKey, el.scrollLeft);
  });

  // Preserve expanded disclosures (e.g. show-page volume) across
  // re-renders, keyed by data-disclosure-key, so a background refresh
  // does not collapse a control the user is adjusting.
  const openDisclosures = new Set();
  viewEl.querySelectorAll('details[data-disclosure-key][open]').forEach((el) => {
    openDisclosures.add(el.dataset.disclosureKey);
  });

  // Preserve in-progress typing in search/settings across re-renders.
  const activeId = document.activeElement?.id;
  const activeValue = activeId ? document.activeElement.value : null;
  const activeStart = activeId ? document.activeElement.selectionStart : null;

  document.body.classList.toggle('onboarding-active', route.name === 'onboarding');
  viewEl.innerHTML = route.name === 'onboarding' ? onboardingView()
    : route.name === 'library' ? libraryView()
    : route.name === 'discover' ? discoverView()
    : route.name === 'downloads' ? downloadsView()
    : route.name === 'settings' ? settingsView()
    : route.name === 'show' ? showView()
    : route.name === 'episode' ? episodeView()
    : '';

  if (hscrollLeft.size) {
    viewEl.querySelectorAll('.hscroll[data-scroll-key]').forEach((el) => {
      const left = hscrollLeft.get(el.dataset.scrollKey);
      if (left) el.scrollLeft = left;
    });
  }

  if (openDisclosures.size) {
    viewEl.querySelectorAll('details[data-disclosure-key]').forEach((el) => {
      if (openDisclosures.has(el.dataset.disclosureKey)) el.open = true;
    });
  }

  if (activeId && activeValue !== null) {
    const el = document.getElementById(activeId);
    if (el && el.value !== activeValue) {
      el.value = activeValue;
      el.focus();
      try { el.setSelectionRange(activeStart, activeStart); } catch { /* non-text input */ }
    }
  }
  initSwipeRows();
  if (route.name === 'settings') refreshStorageStatus().catch(() => {});
  updatePlayerUi();
  syncRefreshUi();
  // Boot signal for the index.html watchdog: first render completed.
  window.__appBooted = true;
  document.documentElement.dataset.appBooted = '1';
}

// ----------------------------------------------------------------- actions
async function handleAction(action, el) {
  const feed = el.dataset.feed;
  const key = el.dataset.key;
  switch (action) {
    case 'goto': {
      routeStack.length = 0;
      navigate({ name: el.dataset.tab }, { replace: true });
      if (el.dataset.tab === 'discover') loadDiscover();
      if (el.dataset.tab === 'library') loadLive();
      if (el.dataset.tab === 'downloads') { downloadsList = await refreshDownloadIndex(); render(); }
      break;
    }
    case 'open-show': openShow(feed); break;
    case 'open-episode': {
      const entry = episodeRegistry.get(key);
      if (entry) openEpisode(entry.ep, entry.show);
      break;
    }
    case 'play-episode': {
      const entry = episodeRegistry.get(key);
      if (!entry) break;
      if (current && episodeKey(current.ep) === key) togglePlay();
      else await playEpisode(entry.ep, entry.show);
      render();
      break;
    }
    case 'play-live': {
      const entry = liveRegistry.get(key);
      if (!entry) break;
      if (current && episodeKey(current.ep) === key) togglePlay();
      else await playEpisode(entry.ep, entry.show);
      render();
      break;
    }
    case 'open-live-show': await openLiveShow(key); break;
    case 'refresh-live': loadLive({ force: true, manual: true }); break;
    case 'play-latest': {
      const eps = showState.data?.episodes;
      if (eps?.length) await playEpisode(eps[0], showState.data.show);
      break;
    }
    case 'queue-episode': {
      const entry = episodeRegistry.get(key);
      if (entry) addToQueue(entry.ep, entry.show);
      break;
    }
    case 'download-episode': {
      const entry = episodeRegistry.get(key);
      if (!entry) break;
      if (downloadedKeys.has(key)) {
        toast(`Already downloaded (${formatBytes(downloadedKeys.get(key))}). Delete it from Downloads to free space.`);
      } else {
        downloadEpisode(entry.ep, entry.show);
      }
      break;
    }
    case 'delete-download': {
      cancelRetentionDelete(key);
      await downloadDelete(key);
      downloadedKeys.delete(key);
      downloadsList = await refreshDownloadIndex();
      refreshStorageStatus({ force: true }).catch(() => {});
      toast('Download deleted.');
      render();
      break;
    }
    case 'toggle-subscribe': {
      if (isSubscribed(feed)) unsubscribe(feed);
      else {
        const show = showRegistry.get(feed) || (showState.show?.feedUrl === feed ? showState.show : null);
        if (show) subscribe(show);
      }
      render();
      break;
    }
    case 'toggle-played': {
      markPlayed(key, !played.has(key));
      render();
      break;
    }
    case 'dismiss-latest': {
      dismissLatestEpisode(key, el.closest('.swipe-row')?.dataset.dismissTitle || '');
      break;
    }
    case 'seek-to': {
      const seconds = Number(el.dataset.seconds);
      const ep = episodeState.ep;
      const show = episodeState.show;
      if (current && ep && episodeKey(current.ep) === episodeKey(ep)) {
        audio.currentTime = seconds;
        audio.play().catch(() => {});
        updatePlayerUi();
      } else if (ep && show) {
        await playEpisode(ep, show, { startAt: seconds });
      }
      break;
    }
    case 'show-more-episodes': {
      const feedUrl = showState.show?.feedUrl;
      const episodes = showState.data?.episodes || [];
      if (!feedUrl || !episodes.length) break;
      const page = episodePage(episodes.length,
        showEpisodePage.feedUrl === feedUrl ? showEpisodePage.visibleCount : EPISODE_PAGE_SIZE);
      if (page.nextVisible <= page.visible) break;
      const firstNew = episodes[page.visible];
      showEpisodePage = { feedUrl, visibleCount: page.nextVisible };
      render();
      // Focus the first newly revealed episode so keyboard and
      // screen-reader users land where the new rows begin instead
      // of losing focus when the button is replaced.
      const firstNewKey = firstNew ? episodeKey(firstNew) : '';
      const target = firstNewKey
        ? document.querySelector(`[data-action="open-episode"][data-key="${CSS.escape(firstNewKey)}"]`)
        : null;
      (target || document.querySelector('[data-action="show-more-episodes"]'))?.focus();
      break;
    }
    case 'refresh-latest': refreshLatest({ manual: true }); break;
    case 'refresh-show': refreshShow(); break;
    case 'import-opml': $('#opmlFile').click(); break;
    case 'export-opml': exportOpml(); break;
    case 'export-backup': exportBackup(); break;
    case 'import-backup': $('#backupFile').click(); break;
    case 'save-topics': {
      const topics = $('#topicsInput').value.split('\n').map((t) => t.trim()).filter(Boolean);
      settings.topics = topics.length ? topics : DEFAULT_TOPICS;
      saveSettings();
      discoverState.topics.clear();
      toast('Topics saved.');
      render();
      break;
    }
    case 'save-skips': {
      settings.skipBack = clamp(Number($('#skipBackInput').value) || 15, 5, 120);
      settings.skipForward = clamp(Number($('#skipForwardInput').value) || 30, 5, 120);
      saveSettings();
      skipLabels();
      toast(`Skip back ${settings.skipBack}s, forward ${settings.skipForward}s.`);
      break;
    }
    case 'check-update': {
      if (refreshStatusFor('update') === 'busy') {
        toast('Already checking for updates…');
        break;
      }
      setRefreshState('update', 'busy', { announce: 'Checking for updates…', restoreFocus: true });
      toast('Checking for updates…');
      let failed = false;
      try {
        if ('serviceWorker' in navigator) {
          const registration = await navigator.serviceWorker.getRegistration();
          if (registration) await registration.update();
        }
        // Drop cached app-shell files so the reload fetches fresh copies.
        // localStorage / IndexedDB (subscriptions, progress, downloads,
        // Podcast Index key) are untouched.
        if ('caches' in window) {
          const keys = await caches.keys();
          await Promise.all(keys.filter((k) => k.startsWith('podcast-player-shell')).map((k) => caches.delete(k)));
        }
      } catch { failed = true; }
      if (failed) {
        setRefreshState('update', 'error');
        toast('Update check hit a problem; reloading anyway to fetch a fresh copy…', 5000, { error: true });
        // Let the error state be seen before the reload wipes it.
        setTimeout(() => location.reload(), REFRESH_FEEDBACK_MS);
      } else {
        setRefreshState('update', 'success');
        location.reload();
      }
      break;
    }
    case 'run-setup': startOnboarding(); break;
    case 'subscribe-featured': {
      if (isSubscribed(FEATURED_SHOW.feedUrl)) { render(); break; }
      // Same flow as Add by RSS feed URL, but stay in Settings so the
      // button flips to its subscribed state.
      registerShows([FEATURED_SHOW]);
      toast('Fetching feed…');
      try {
        const data = await loadShow(FEATURED_SHOW, { force: true });
        registerShows([data.show]);
        subscribe(data.show);
      } catch {
        // Feed unreadable right now: subscribe with the known title/URL and
        // let enrichment fill in metadata later.
        subscribe(FEATURED_SHOW);
        queueEnrichment([FEATURED_SHOW]);
      }
      render();
      break;
    }
    case 'onboard-next': {
      captureOnboardingInputs();
      onboardingState.step = Math.min(3, onboardingState.step + 1);
      render(); window.scrollTo(0, 0);
      break;
    }
    case 'onboard-back': {
      captureOnboardingInputs();
      onboardingState.step = Math.max(1, onboardingState.step - 1);
      onboardingState.topicError = '';
      render(); window.scrollTo(0, 0);
      break;
    }
    case 'onboard-import': {
      // Existing OPML flow; importing counts as set up.
      settings.onboarded = true;
      saveSettings();
      onboardingState = null;
      routeStack.length = 0;
      navigate({ name: 'library' }, { replace: true });
      $('#opmlFile').click();
      break;
    }
    case 'onboard-topic': {
      captureOnboardingInputs();
      const topic = el.dataset.topic;
      if (onboardingState.topics.has(topic)) onboardingState.topics.delete(topic);
      else onboardingState.topics.add(topic);
      onboardingState.topicError = '';
      render();
      break;
    }
    case 'onboard-topics-continue': {
      captureOnboardingInputs();
      const topics = normalizeTopics([...onboardingState.topics]);
      if (!topics.length) {
        onboardingState.topicError = 'Pick at least one topic, or tap Skip to keep the starter topics.';
        render();
        break;
      }
      settings.topics = topics;
      saveSettings();
      discoverState.topics.clear();
      onboardingState.step = 3;
      render(); window.scrollTo(0, 0);
      break;
    }
    case 'onboard-topics-skip': {
      captureOnboardingInputs();
      settings.topics = [...DEFAULT_TOPICS];
      saveSettings();
      discoverState.topics.clear();
      onboardingState.topics = new Set(DEFAULT_TOPICS);
      onboardingState.step = 3;
      render(); window.scrollTo(0, 0);
      break;
    }
    case 'onboard-finish': {
      captureOnboardingInputs();
      discoverState.trending = null;
      discoverState.trendingError = '';
      finishOnboarding('discover');
      break;
    }
    case 'onboard-finish-settings': {
      captureOnboardingInputs();
      finishOnboarding('settings');
      break;
    }
    case 'save-pi': {
      settings.piApiKey = $('#piApiKeyInput').value.trim();
      settings.piApiSecret = $('#piApiSecretInput').value.trim();
      saveSettings();
      discoverState.trending = null;
      discoverState.trendingError = '';
      episodeCache.clear();
      toast(piConfigured()
        ? 'Podcast Index key saved on this device as a backup source.'
        : 'Podcast Index key cleared (both key and secret are needed).');
      render();
      break;
    }
    case 'clear-pi': {
      settings.piApiKey = '';
      settings.piApiSecret = '';
      saveSettings();
      discoverState.trending = null;
      discoverState.trendingError = '';
      episodeCache.clear();
      toast('Podcast Index key and secret cleared from this device.');
      render();
      break;
    }
    case 'toggle-proxy-visibility': {
      const input = $('#feedProxyUrlInput');
      if (input) {
        const reveal = input.type === 'password';
        input.type = reveal ? 'text' : 'password';
        el.textContent = reveal ? 'Hide' : 'Show';
        el.setAttribute('aria-pressed', String(reveal));
        input.focus();
      }
      break;
    }
    case 'save-proxy': {
      const input = $('#feedProxyUrlInput');
      const validation = validateProxyTemplate(input?.value);
      if (!validation.ok) {
        toast(validation.error, 7000, { error: true });
        input?.focus();
        break;
      }
      settings.feedProxyUrl = validation.template;
      saveSettings(); // also mirrors to IndexedDB for background checks
      episodeCache.clear();
      toast('Feed proxy saved on this device. Feeds still load directly first; the proxy is only a fallback.');
      render();
      break;
    }
    case 'test-proxy': {
      const input = $('#feedProxyUrlInput');
      const validation = validateProxyTemplate(input?.value);
      if (!validation.ok) {
        toast(validation.error, 7000, { error: true });
        input?.focus();
        break;
      }
      el.disabled = true;
      const originalLabel = el.textContent;
      el.textContent = 'Testing…';
      toast('Testing your feed proxy with one public feed…');
      try {
        const { text } = await fetchFeedText(FEATURED_SHOW.feedUrl, {
          proxyTemplate: validation.template,
          proxyOnly: true,
        });
        if (!/<(?:rss|feed)[\s>]/i.test(text)) {
          throw new Error('the proxy responded, but not with a podcast feed');
        }
        toast('Feed proxy test succeeded. Save it to use it as a fallback.', 6000);
      } catch (e) {
        toast(`Feed proxy test failed: ${e.message}`, 8000, { error: true });
      } finally {
        if (el.isConnected) {
          el.disabled = false;
          el.textContent = originalLabel;
        }
      }
      break;
    }
    case 'clear-proxy': {
      settings.feedProxyUrl = '';
      saveSettings(); // also clears the IndexedDB mirror
      episodeCache.clear();
      toast('Feed proxy cleared from this device.');
      render();
      break;
    }
    case 'install-app': {
      if (installPromptEvent) {
        installPromptEvent.prompt();
        const choice = await installPromptEvent.userChoice.catch(() => null);
        installPromptEvent = null;
        if (choice?.outcome === 'accepted') {
          requestPersistentStorage('install-accepted').catch(() => {});
        }
        render();
      }
      break;
    }
    case 'clear-data': {
      if (!confirm('Erase all subscriptions, progress, queue, settings and downloads stored on this device? Export an OPML or JSON backup first if you want to keep them.')) break;
      cancelAllRetentionDeletes();
      localStorage.clear();
      const all = await downloadsAll();
      for (const d of all) await downloadDelete(d.key);
      subscriptions = []; progress = {}; played = new Set(); queue = [];
      latestByFeed = {}; ackedLatest = {}; dismissedLatest = {}; lastCheckAt = null; feedCheckAt = {}; volumeTrims = {};
      showDownloadRetention = {};
      appleLookupCache = {}; appleResolveCache = {};
      storagePersistRecord = null;
      storagePersistReasonsTried.clear();
      storageStatus = {
        usage: null, quota: null, persisted: null,
        downloadsCount: 0, downloadsBytes: 0, checkedAt: 0, loading: false,
      };
      downloadedKeys.clear(); downloadsList = [];
      settings = {
        topics: [...DEFAULT_TOPICS], skipBack: 15, skipForward: 30, speed: 1,
        autoCheck: true, backgroundCheck: true, carSkip: true,
        downloadRetention: 'off',
        piApiKey: '', piApiSecret: '', feedProxyUrl: '', onboarded: false,
      };
      applyVolume();
      discoverState = { query: '', results: null, note: '', topics: new Map(), trending: null, trendingError: '', live: null, liveAt: 0, liveError: '', liveUpdatedAt: 0 };
      episodeCache.clear();
      mirrorToIdb();
      toast('All local data erased.');
      startOnboarding();
      break;
    }
    case 'reset-trim': {
      setTrimDbForFeed(feed, 0);
      break;
    }
    case 'queue-play': {
      const [item] = queue.splice(Number(el.dataset.index), 1);
      saveQueue();
      if (item) await playEpisode(item.ep, item.show);
      renderQueue();
      break;
    }
    case 'queue-remove': {
      queue.splice(Number(el.dataset.index), 1);
      saveQueue();
      renderQueue();
      break;
    }
    default: break;
  }
}

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (el) handleAction(el.dataset.action, el);
});
document.querySelectorAll('.tab').forEach((tab) => {
  tab.addEventListener('click', () => handleAction('goto', tab));
});
$('#backBtn').addEventListener('click', goBack);
$('#refreshBtn').addEventListener('click', () => refreshLatest({ manual: true }));

document.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (e.target.id === 'searchForm') {
    const query = $('#searchInput').value.trim();
    if (!query) {
      discoverState.results = null;
      discoverState.query = '';
      render();
      loadDiscover();
      return;
    }
    discoverState.query = query;
    viewEl.innerHTML = '<p class="spinner">Searching…</p>';
    try {
      const { shows, note } = await searchShows(query, 30);
      discoverState.results = shows;
      discoverState.note = note;
      registerShows(shows);
    } catch (err) {
      discoverState.results = [];
      discoverState.note = `Search failed: ${err.message}`;
    }
    render();
  }
  if (e.target.id === 'onboardTopicForm') {
    captureOnboardingInputs();
    for (const topic of parseTopicInput($('#onboardCustomTopic').value)) {
      onboardingState.topics.add(topic);
    }
    onboardingState.customTopic = '';
    onboardingState.topicError = '';
    render();
    $('#onboardCustomTopic')?.focus();
    return;
  }
  if (e.target.id === 'addFeedForm') {
    const feedUrl = $('#addFeedUrl').value.trim();
    if (!feedUrl) return;
    const hint = { feedUrl, title: feedUrl };
    registerShows([hint]);
    toast(isPrivateFeedUrl(feedUrl)
      ? (proxyConfigured()
        ? 'Private feed detected: its address will not be sent to any directory. Fetching directly first, then through your feed proxy if needed…'
        : 'Private feed detected: its address stays on this device and will not be sent to any directory. Fetching it directly…')
      : 'Fetching feed…', isPrivateFeedUrl(feedUrl) ? 7000 : undefined);
    try {
      const data = await loadShow(hint, { force: true });
      registerShows([data.show]);
      subscribe(data.show);
      openShow(feedUrl);
    } catch (err) {
      // Still allow subscribing to a feed the browser cannot read right now;
      // enrichment / future checks may succeed, and OPML export keeps it.
      if (confirm(`This feed could not be read from the browser (${err.message}). Subscribe anyway with just the URL?`)) {
        subscribe(hint);
        queueEnrichment([hint]);
        render();
      }
    }
  }
});

document.addEventListener('input', (e) => {
  const slider = e.target.closest?.('[data-trim-slider]');
  if (slider) setTrimDbForFeed(slider.dataset.feed, Number(slider.value));
});

document.addEventListener('change', (e) => {
  if (e.target.id === 'carSkipInput') {
    settings.carSkip = e.target.checked;
    saveSettings();
    setMediaSession(); // re-register handlers with the new behavior
  }
  if (e.target.id === 'autoCheckInput') {
    settings.autoCheck = e.target.checked;
    saveSettings();
  }
  if (e.target.id === 'backgroundCheckInput') {
    settings.backgroundCheck = e.target.checked;
    saveSettings();
    setupPeriodicSync();
  }
  if (e.target.id === 'downloadRetentionInput') {
    setGlobalDownloadRetention(e.target.value).catch(() => {});
  }
  const retentionSelect = e.target.closest?.('[data-retention-select]');
  if (retentionSelect) {
    setShowDownloadRetention(retentionSelect.dataset.feed, retentionSelect.value).catch(() => {});
  }
});

// OPML import: file picker + drag and drop.
$('#opmlFile').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (file) importOpmlText(await file.text(), file.name);
});
$('#backupFile').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (file) importBackupText(await file.text());
});
window.addEventListener('dragover', (e) => {
  e.preventDefault();
  document.body.classList.add('drop-active');
});
window.addEventListener('dragleave', (e) => {
  if (!e.relatedTarget) document.body.classList.remove('drop-active');
});
window.addEventListener('drop', async (e) => {
  e.preventDefault();
  document.body.classList.remove('drop-active');
  const file = e.dataTransfer?.files?.[0];
  if (!file) return;
  const text = await file.text();
  if (/\.json$/i.test(file.name)) importBackupText(text);
  else importOpmlText(text, file.name);
});

// Artwork fallback without inline handlers (CSP script-src 'self'):
// broken episode-row artwork swaps to the app icon, once.
document.addEventListener('error', (e) => {
  const img = e.target;
  if (img instanceof HTMLImageElement && img.classList.contains('ep-art')
      && !img.src.endsWith('/icon.svg')) img.src = 'icon.svg';
}, true);

// Player chrome wiring.
$('#miniPlay').addEventListener('click', togglePlay);
$('#playBtn').addEventListener('click', togglePlay);
$('#miniBack').addEventListener('click', () => seekBy(-settings.skipBack));
$('#miniFwd').addEventListener('click', () => seekBy(settings.skipForward));
$('#backBtn2').addEventListener('click', () => seekBy(-settings.skipBack));
$('#fwdBtn2').addEventListener('click', () => seekBy(settings.skipForward));
$('#nextBtn').addEventListener('click', playNext);
$('#prevBtn').addEventListener('click', playPrevious);
let sheetReturnFocus = null;
function setSheetOpen(open) {
  const sheet = $('#playerSheet');
  const wasOpen = !sheet.classList.contains('hidden');
  sheet.classList.toggle('hidden', !open);
  // Lock page scroll while the sheet is open so Safari shows only the
  // sheet's scrollbar, not the background page's as well.
  document.documentElement.classList.toggle('sheet-open', open);
  document.body.classList.toggle('sheet-open', open);
  if (open && !wasOpen) {
    // Dialog behavior: remember the opener, move focus into the sheet.
    sheetReturnFocus = document.activeElement;
    $('#sheetClose').focus();
  } else if (!open && wasOpen && sheetReturnFocus?.isConnected) {
    sheetReturnFocus.focus();
    sheetReturnFocus = null;
  }
}
// Esc closes the player sheet; Tab stays inside it while open.
document.addEventListener('keydown', (e) => {
  const sheet = $('#playerSheet');
  if (sheet.classList.contains('hidden')) return;
  if (e.key === 'Escape') { e.preventDefault(); setSheetOpen(false); return; }
  if (e.key !== 'Tab') return;
  const focusables = [...sheet.querySelectorAll(
    'button:not([disabled]), input:not([disabled]), select:not([disabled]), summary, a[href]')]
    .filter((el) => el.offsetParent !== null);
  if (!focusables.length) return;
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
});
$('#miniInfo').addEventListener('click', () => {
  setSheetOpen(true);
  renderQueue();
  updatePlayerUi();
});
$('#sheetClose').addEventListener('click', () => setSheetOpen(false));
$('#sheetQueueBtn').addEventListener('click', () => {
  $('#queueBox').classList.toggle('hidden');
  renderQueue();
});
$('#sheetNotesBtn').addEventListener('click', () => {
  if (!current || current.ep.live) return;
  setSheetOpen(false);
  openEpisode(current.ep, current.show);
});
$('#sheetDownloadBtn').addEventListener('click', () => {
  if (current && !current.ep.live && !downloadedKeys.has(episodeKey(current.ep))) downloadEpisode(current.ep, current.show);
});
$('#sheetPlayedBtn').addEventListener('click', () => {
  if (!current || current.ep.live) return;
  const key = episodeKey(current.ep);
  markPlayed(key, !played.has(key));
  updatePlayerUi();
  render();
});
const seekEl = $('#seek');
seekEl.addEventListener('pointerdown', () => { seekScrubbing = true; });
seekEl.addEventListener('input', () => {
  const dur = Number.isFinite(audio.duration) ? audio.duration : (current?.ep.durationSec || 0);
  const pos = dur ? (Number(seekEl.value) / 1000) * dur : 0;
  syncSliderProgress(seekEl);
  seekEl.style.setProperty('--seek-played', `${Number(seekEl.value) / 10}%`);
  seekEl.setAttribute('aria-valuetext', dur ? `${formatTime(pos)} of ${formatTime(dur)}` : formatTime(pos));
  if (dur) $('#timeNow').textContent = formatTime(pos);
});
seekEl.addEventListener('change', () => {
  if (current?.ep.live) { seekScrubbing = false; return; }
  const dur = Number.isFinite(audio.duration) ? audio.duration : (current?.ep.durationSec || 0);
  if (dur) audio.currentTime = (Number(seekEl.value) / 1000) * dur;
  seekScrubbing = false;
  updatePlayerUi();
});
$('#speedSel').addEventListener('change', (e) => {
  settings.speed = Number(e.target.value) || 1;
  if (!current?.ep.live) audio.playbackRate = settings.speed;
  saveSettings();
});
$('#sleepSel').addEventListener('change', (e) => setSleepTimer(e.target.value));
$('#volume').addEventListener('input', (e) => {
  userVolume = clamp(Number(e.target.value) || 0, 0, 1);
  syncVolumeUi();
  applyVolume();
});
syncVolumeUi();
syncSliderProgress(seekEl);
syncTrimUi();
if (isIos()) $('#volumeWrap').classList.add('hidden'); // iOS ignores web volume control
$('#sheetTrim').addEventListener('input', (e) => {
  if (!current) return;
  setTrimDbForFeed(trimFeedUrlFor(current.show, current.ep), Number(e.target.value));
});
$('#sheetTrimReset').addEventListener('click', () => {
  if (!current) return;
  setTrimDbForFeed(trimFeedUrlFor(current.show, current.ep), 0);
});
$('#sheetRetention').addEventListener('change', (e) => {
  if (!current) return;
  setShowDownloadRetention(trimFeedUrlFor(current.show, current.ep), e.target.value).catch(() => {});
});

// -------------------------------------------------------------------- init
async function init() {
  // First-run onboarding: only truly fresh installs see it. Anyone with
  // subscriptions, progress, played episodes, or a saved Podcast Index key is
  // an existing user and is marked onboarded silently.
  if (shouldShowOnboarding(settings, { subscriptions, progress, played })) {
    onboardingState = {
      step: 1,
      topics: new Set(normalizeTopics(settings.topics?.length ? settings.topics : DEFAULT_TOPICS)),
      customTopic: '',
      topicError: '',
    };
    route = { name: 'onboarding' };
  } else if (!settings.onboarded) {
    settings.onboarded = true;
    saveSettings();
  }
  // Bound local growth on launch: drop progress snapshots for played /
  // effectively finished episodes older than 180 days (recent and
  // unfinished resume points are kept), dismissed-Latest entries
  // older than 180 days, and expired disposable directory caches.
  // Subscriptions, settings, and queue are never pruned.
  const prunedProgress = pruneOldProgress(progress, played);
  if (Object.keys(prunedProgress).length !== Object.keys(progress).length) {
    progress = prunedProgress;
    saveProgress();
  }
  const prunedDismissed = pruneDismissedLatest(dismissedLatest);
  if (Object.keys(prunedDismissed).length !== Object.keys(dismissedLatest).length) {
    dismissedLatest = prunedDismissed;
    saveDismissedLatest();
  }
  pruneAppleCache({ onlyIfChanged: true });
  pruneAppleResolveCache({ onlyIfChanged: true });
  if (isStandalone()) requestPersistentStorage('installed-launch').catch(() => {});
  $('#speedSel').value = String(settings.speed || 1);
  audio.playbackRate = settings.speed || 1;
  applyVolume();
  skipLabels();
  registerShows(subscriptions);
  await refreshDownloadIndex();
  render();
  loadLive();
  // Tick every 30s; loadLive itself enforces the 5-minute TTL and
  // the post-swipe quiet window, so ticks are cheap no-ops until a
  // refresh is actually due.
  setInterval(() => {
    if (!document.hidden && ['discover', 'library'].includes(route.name)) loadLive();
  }, 30 * 1000);
  mirrorToIdb();
  // Resolve Apple ids / missing metadata for existing subscriptions in the
  // background (throttled, cached) so the Apple episode fallback is ready
  // for CORS-blocked feeds.
  const needsEnrichment = subscriptions.filter((s) => !s.itunesId || !s.image || !s.author);
  if (needsEnrichment.length) queueEnrichment(needsEnrichment);
  await readSwInbox();
  // Acknowledge latest episodes once the library has been seen.
  for (const sub of subscriptions) {
    if (latestByFeed[sub.feedUrl]) ackedLatest[sub.feedUrl] = episodeKey(latestByFeed[sub.feedUrl]);
  }
  LS.set('ackedLatest', ackedLatest);
  if (settings.autoCheck && subscriptions.length) {
    refreshLatest().catch(() => {});
  }
  // Foreground / reconnect checks, throttled to every 15 minutes.
  let lastForegroundCheck = Date.now();
  const maybeCheck = () => {
    if (!settings.autoCheck || !subscriptions.length) return;
    if (Date.now() - lastForegroundCheck < 15 * 60 * 1000) return;
    lastForegroundCheck = Date.now();
    readSwInbox();
    refreshLatest().catch(() => {});
  };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') maybeCheck();
  });
  window.addEventListener('online', maybeCheck);

  if ('serviceWorker' in navigator) {
    try {
      const registration = await navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' });
      // Installed PWAs (especially iOS) may resume for days without a
      // navigation, which is when browsers normally check for a new
      // service worker. Check explicitly on launch, on return to the
      // foreground, on reconnect, on focus, and hourly; reload once
      // when a new worker takes control so the new shell is what
      // actually runs. updateViaCache:'none' keeps sw.js itself out
      // of the HTTP cache, so update checks always see the latest
      // worker script.
      let reloadingForUpdate = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (reloadingForUpdate) return;
        // Do not interrupt playback for an update; it applies next launch.
        if (current && !audio.paused) {
          toast('An update is ready and will apply next time the app opens.', 6000);
          return;
        }
        reloadingForUpdate = true;
        location.reload();
      });
      const checkForUpdate = () => registration.update().catch(() => {});
      checkForUpdate();
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') checkForUpdate();
      });
      window.addEventListener('online', checkForUpdate);
      window.addEventListener('focus', checkForUpdate);
      // Long-lived desktop PWA windows may stay open for days; poll
      // hourly so a deploy lands without a relaunch.
      setInterval(checkForUpdate, 60 * 60 * 1000);
      setupPeriodicSync();
    } catch { /* offline shell unavailable; app still works online */ }
  }
}

init();
