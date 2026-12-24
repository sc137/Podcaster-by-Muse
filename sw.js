// Service worker: app-shell cache for offline launch + Periodic Background
// Sync new-episode checks (Chromium installed PWAs only; Safari/iOS and
// Firefox do not implement Periodic Background Sync).
//
// All paths are relative so the app works under a GitHub Pages subpath
// (https://sc137.github.io/Podcaster-by-Muse/).
//
// vendor/hls.min.js (HLS playback on Chromium/Firefox) is deliberately
// NOT precached: it is ~625 KB and lazy-loaded only for HLS live
// streams. The fetch handler below runtime-caches it after first use,
// so repeat HLS playback still works offline-shell permitting.
//
// The worker cannot read localStorage, so the app mirrors subscriptions and
// latest-episode state into IndexedDB ('kv' store). Background check results
// are written to kv/inbox for the app to pick up on next open.

const CACHE = 'podcast-player-shell-v26';
const SHELL = [
  './',
  'index.html',
  'styles.css',
  'app.js',
  'opml.js',
  'util.js',
  'apple.js',
  'podcastindex.js',
  'robot.js',
  'onboarding.js',
  'manifest.webmanifest',
  'icon.svg', 'apple-touch-icon.png', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png',
];

// Code/markup shell files must never come from the HTTP cache: GitHub
// Pages serves max-age=600, so a plain fetch() can return a previous
// deploy for up to 10 minutes and mix old/new shell files (new
// index.html + old app.js, or vice versa), which can blank-screen an
// installed PWA. 'no-store' neither reads nor writes the HTTP cache;
// the Cache Storage copy below is the offline store, so the HTTP cache
// is redundant for these files. ('reload' would also bypass on read
// but would re-populate the HTTP cache we are trying to distrust.)
// Icons are excluded: they change rarely and are the largest files.
const FRESH_SHELL = new Set(SHELL.filter((f) => /\.(?:html|js|css|webmanifest)$/.test(f) || f === './'));
const CORE_SHELL = ['./', 'index.html', 'app.js'];

function shellPath(url) {
  const scope = new URL(self.registration.scope).pathname;
  return url.pathname.startsWith(scope) ? url.pathname.slice(scope.length) : null;
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // Precache with cache:'reload' so install cannot bake HTTP-cached
    // files from a previous deploy into the new shell cache. Tolerate
    // individual failures (one 404 must not brick install), but if a
    // core file fails, abort install so the previous worker keeps
    // serving its intact shell instead of activating a broken one.
    const results = await Promise.allSettled(SHELL.map(async (file) => {
      const response = await fetch(new Request(file, { cache: 'reload' }));
      if (!response.ok) throw new Error(`${file}: HTTP ${response.status}`);
      await cache.put(file, response);
    }));
    const failedCore = CORE_SHELL.filter((f) => results[SHELL.indexOf(f)].status === 'rejected');
    if (failedCore.length) throw new Error(`core shell precache failed: ${failedCore.join(', ')}`);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  // Only the app shell (same origin) is cached. Feeds, audio, artwork and
  // directory calls always go to the network; downloaded episodes are
  // stored separately in IndexedDB by the app.
  if (url.origin !== self.location.origin) return;
  event.respondWith(
    caches.match(request, { ignoreSearch: true }).then((cached) => {
      const path = shellPath(url);
      const fresh = path !== null && (FRESH_SHELL.has(path) || path === '');
      const network = fetch(request.url, fresh ? { cache: 'no-store' } : undefined)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => cached || caches.match('index.html'));
      // Network-first for the whole shell so a new deploy is what runs
      // on the next load; cache is the offline fallback only. Code
      // files additionally bypass the HTTP cache (see FRESH_SHELL), so
      // "network-first" cannot quietly mean "HTTP-cache-first" for up
      // to 10 minutes after a deploy. (The old stale-while-revalidate
      // served the previous app.js for one extra launch, which made
      // installed PWAs look stuck on old versions.)
      return network;
    }),
  );
});

// ------------------------------------------------- background episode check
function idbOpen() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('podcast-robot-player', 2);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('downloads')) db.createObjectStore('downloads', { keyPath: 'key' });
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function kvGet(key) {
  const db = await idbOpen();
  return new Promise((resolve, reject) => {
    const req = db.transaction('kv', 'readonly').objectStore('kv').get(key);
    req.onsuccess = () => { resolve(req.result); db.close(); };
    req.onerror = () => { reject(req.error); db.close(); };
  });
}

async function kvPut(key, value) {
  const db = await idbOpen();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('kv', 'readwrite');
    tx.objectStore('kv').put(value, key);
    tx.oncomplete = () => { resolve(); db.close(); };
    tx.onerror = () => { reject(tx.error); db.close(); };
  });
}

function decodeXmlText(s) {
  return String(s || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, '&')
    .trim();
}

// Minimal first-<item> extraction. Service workers have no DOMParser, and a
// background check only needs the newest episode's identity. The app does
// full feed parsing when it is open.
function firstEpisode(xml, feedUrl, showImage) {
  const itemMatch = xml.match(/<item[\s>][\s\S]*?<\/item>/i);
  if (!itemMatch) return null;
  const item = itemMatch[0];
  const tag = (name) => {
    const m = item.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i'));
    return m ? decodeXmlText(m[1]) : '';
  };
  const enclosure = item.match(/<enclosure[^>]*\burl="([^"]+)"/i)
    || item.match(/<enclosure[^>]*\burl='([^']+)'/i);
  const image = item.match(/<itunes:image[^>]*\bhref="([^"]+)"/i);
  const pub = tag('pubDate');
  return {
    guid: tag('guid'),
    title: tag('title') || 'Untitled episode',
    feedUrl,
    published: pub ? new Date(pub).toISOString() : '',
    durationSec: null,
    description: tag('description'),
    audioUrl: enclosure ? decodeXmlText(enclosure[1]) : '',
    audioType: '',
    link: tag('link'),
    image: image ? decodeXmlText(image[1]) : (showImage || ''),
    episodeNumber: null,
    persons: [],
  };
}

function episodeKeyOf(ep) {
  return ep ? String(ep.guid || ep.audioUrl || ep.title || '') : '';
}

// Apple Podcasts lookup fallback for CORS-blocked feeds. The app mirrors
// each subscription's Apple collectionId (itunesId) into IndexedDB; the
// lookup endpoint is CORS-enabled, so the worker can use it even though
// it cannot import app.js/apple.js logic beyond this small mapping.
// Shows without a resolved itunesId are covered by the app-side check on
// open, which resolves the id and then uses the same lookup.
// Private/member feeds (credential in the URL) must never be
// substituted with a public directory listing, and their address
// must never leave the device except to the feed host itself
// (the direct fetch in checkForNewEpisodes). Compact copy of
// isPrivateFeedUrl in util.js — keep the two in sync.
function isPrivateFeedUrl(feedUrl) {
  let url;
  try { url = new URL(String(feedUrl || '')); } catch { return false; }
  if (url.username || url.password) return true;
  const host = url.hostname.toLowerCase();
  const path = url.pathname.toLowerCase();
  const hosts = ['memberfulcontent.com', 'supercast.com', 'supportingcast.fm', 'glow.fm'];
  if (hosts.some((h) => host === h || host.endsWith(`.${h}`))) return true;
  if (path.split('/').includes('private')) return true;
  const words = new Set(['token', 'auth', 'key', 'secret', 'password', 'passwd', 'pwd',
    'member', 'private', 'signature', 'sig', 'session', 'credential', 'credentials', 'access']);
  for (const [name, value] of url.searchParams) {
    if (!value) continue;
    const parts = name.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    if (words.has(parts.join('')) || parts.some((w) => words.has(w))) return true;
  }
  return false;
}

async function appleLatestEpisode(sub) {
  if (!sub.itunesId || isPrivateFeedUrl(sub.feedUrl)) return null;
  const res = await fetch(
    `https://itunes.apple.com/lookup?id=${sub.itunesId}&entity=podcastEpisode&limit=2`,
  );
  if (!res.ok) return null;
  const data = await res.json();
  const raw = (data.results || []).find((r) => r.wrapperType === 'podcastEpisode' && r.episodeUrl);
  if (!raw) return null;
  return {
    guid: raw.episodeGuid || '',
    title: raw.trackName || 'Untitled episode',
    feedUrl: sub.feedUrl,
    published: raw.releaseDate || '',
    durationSec: raw.trackTimeMillis ? Math.round(raw.trackTimeMillis / 1000) : null,
    description: raw.description || '',
    audioUrl: raw.episodeUrl,
    audioType: '',
    link: raw.trackViewUrl || '',
    image: raw.artworkUrl600 || sub.image || '',
    episodeNumber: null,
    persons: [],
    source: 'apple',
  };
}

async function checkForNewEpisodes() {
  const subscriptions = (await kvGet('subscriptions').catch(() => null)) || [];
  if (!subscriptions.length) return { checked: 0, newEpisodes: [] };
  const latest = (await kvGet('latest').catch(() => null)) || {};
  const newEpisodes = [];
  let checked = 0;
  for (const sub of subscriptions) {
    let ep = null;
    try {
      const res = await fetch(sub.feedUrl, {
        headers: { Accept: 'application/rss+xml, application/xml, text/xml, */*' },
      });
      if (res.ok) {
        ep = firstEpisode(await res.text(), sub.feedUrl, sub.image);
        if (ep && !ep.audioUrl) ep = null;
      }
    } catch {
      // CORS-blocked or offline feed: fall through to Apple lookup.
    }
    if (!ep) {
      try {
        ep = await appleLatestEpisode(sub);
      } catch {
        // No Apple id resolved yet or lookup failed: the app-side check
        // on open covers this show (and resolves the id for next time).
      }
    }
    if (!ep) continue;
    checked += 1;
    const previous = latest[sub.feedUrl];
    if (previous && episodeKeyOf(previous) !== episodeKeyOf(ep)) {
      newEpisodes.push({ feedUrl: sub.feedUrl, showTitle: sub.title, ep });
    }
    latest[sub.feedUrl] = ep;
  }
  await kvPut('latest', latest).catch(() => {});
  if (newEpisodes.length) {
    await kvPut('inbox', { checkedAt: new Date().toISOString(), newEpisodes }).catch(() => {});
    // Notify only if permission was already granted; never prompt from here.
    if (self.Notification && Notification.permission === 'granted') {
      const first = newEpisodes[0];
      await self.registration.showNotification(
        newEpisodes.length === 1 ? `New episode: ${first.showTitle}` : `${newEpisodes.length} new episodes`,
        {
          body: newEpisodes.length === 1 ? first.ep.title : newEpisodes.map((n) => n.showTitle).join(', '),
          icon: 'icon-192.png',
          tag: 'new-episodes',
        },
      ).catch(() => {});
    }
    if (navigator.setAppBadge) {
      navigator.setAppBadge(newEpisodes.length).catch(() => {});
    }
  }
  return { checked, newEpisodes };
}

self.addEventListener('periodicsync', (event) => {
  if (event.tag === 'check-new-episodes') {
    event.waitUntil(checkForNewEpisodes());
  }
});

// One-off Background Sync (also Chromium-only) as a bonus path: the app can
// register 'check-new-episodes-once' when connectivity returns.
self.addEventListener('sync', (event) => {
  if (event.tag === 'check-new-episodes-once') {
    event.waitUntil(checkForNewEpisodes());
  }
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const client of list) {
        if ('focus' in client) return client.focus();
      }
      return clients.openWindow('./');
    }),
  );
});
