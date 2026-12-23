# Podcast Player by Muse

A local-first podcast player that runs entirely in the browser as an
installable PWA. **Static files only** — no server, no accounts,
no analytics, no tracking, no build step. An optional Podcast Index API
key (your own, see below) can be pasted into Settings; nothing requires one. Host it anywhere static files are
served; it is designed for GitHub Pages at
<https://sc137.github.io/Podcaster-by-Muse/> (all paths are relative, so
the subpath works).

## First-run setup

New installs get a short onboarding: welcome with install instructions
for the detected platform (Windows, Android, iOS, macOS), topic picks
for Discover, and a step-by-step walkthrough for getting a free
Podcast Index API key + secret (with a Test button; skipping is fine —
search then uses the Apple Podcasts directory until a key is added in
Settings). Existing users are never forced through it; Settings →
About → "Run setup again" reopens it any time. Importing an OPML file
from the welcome step also skips setup.

## Features

- **Library** — subscriptions, latest episode per show with NEW badges,
  continue-listening with saved positions.
- **Discover** — podcast search, trending, and topic rows (technology,
  artificial intelligence, cyber security, macOS, TWiT by default; editable
  in Settings).
- **Show pages** — artwork with a prominent funding/donate button overlaid
  when the feed provides one (`podcast:funding`), subscribe/unsubscribe,
  play the latest episode without subscribing.
- **Episode pages** — show notes read directly from the show's RSS feed
  (`content:encoded` preferred), timestamps in notes rendered as tappable
  seek links, plus `podcast:chapters`, `podcast:transcript`,
  `podcast:soundbite`, and `podcast:person` when the feed provides them.
  If the feed cannot be read from the browser (CORS), episodes fall back
  to Apple Podcasts lookup and the app says so plainly, showing the
  directory description instead of full notes — no fabricated data.
- **Player** — mini-player that keeps playing while you browse, full player
  sheet with seek bar + buffered indicator, configurable skip back/forward
  (default 15s / 30s), playback speed, sleep timer (including end of
  episode), queue/up-next, resume positions, Media Session API (lock-screen
  controls and metadata), volume where the platform supports it.
- **Offline downloads** — episodes download into IndexedDB for in-app
  offline playback (not MP3 files), with size shown and per-episode delete.
  The app shell is cached by a service worker, so the installed app launches
  offline.
- **OPML import/export** — import via file picker or drag-and-drop; nested
  folder outlines are flattened with categories kept, duplicates are skipped
  by feed URL, and the result reports added/skipped counts. Export writes
  `subscriptions.opml`. Add-by-RSS-URL is also supported, as is a JSON backup
  export/import of all local data (downloaded audio excluded).
- **Light theme only**, mobile-first, works on desktop.
- Settings → About, under the version, has a one-tap subscribe button for
  Beyond the Headlines (Sable's podcast); it shows a subscribed state with
  an Open link once added.

## Where the data comes from

There is no backend. The browser talks directly to:

1. **Podcast Index API** (<https://api.podcastindex.org>) — search,
   trending, episode lists, funding info, when you paste a free API key
   and secret into Settings (bring-your-own-key). The API sends CORS
   headers that allow direct browser calls (verified 2026-12-23). A shared
   secret cannot be embedded in a public static site, which is why the key
   is yours: it is stored only in this browser's `localStorage`, sent only
   to Podcast Index, and excluded from JSON backup exports (and never
   restored from one). Auth is the documented
   `Authorization: sha1(apiKey + apiSecret + unixTime)` header scheme;
   browsers forbid setting a custom `User-Agent`, so the browser's own is
   sent. This path has not yet been verified against the live API with a
   real key.
2. **Podcast Robot** (<https://podcastindexrobot.com/mcp>, part of Podcast
   Index) — search, trending, episode lists, funding info. No auth, no key.
   Calls are throttled to stay under its ~60 requests/minute limit.
3. **Each show's RSS feed and audio host** — episodes, notes, chapters,
   transcripts, downloads, streaming.
4. **Apple Podcasts search/lookup API** — search fallback, and episode-list
   fallback when a feed cannot be read from the browser (see below).
   Lookup results are cached locally for 30 minutes.

Search uses Podcast Index first when a key is configured, then Podcast
Robot, then Apple. Episode lists are tried in this order: Podcast Robot,
then direct RSS (richest data), then Podcast Index episodes (when
configured), then Apple lookup
(`lookup?id=<collectionId>&entity=podcastEpisode`).
Apple collection IDs are stored on subscriptions when known from Apple
search; for OPML-imported or add-by-URL shows the app resolves the ID by
searching Apple by title and accepting only an exact feed-URL match
(http/https and trailing slash normalized) — no title-only guessing, and
unresolved shows stay unresolved. Apple-sourced episodes carry title,
audio URL, date, duration, description and artwork, but **not** RSS-only
extras (full show notes, `podcast:chapters` / `transcript` / `person` /
`soundbite`, funding); the app says so on the show/episode page whenever
Apple served the list, and still tries the RSS feed directly for notes.

Your subscriptions, settings, progress, played marks, and queue live in
`localStorage`; downloaded episodes and a mirror of the subscription list
(for the service worker) live in IndexedDB. Nothing leaves the device except
the requests above.

## New-episode checks and background sync

- The app checks subscribed shows **when it opens, when it returns to the
  foreground, and when connectivity returns** (throttled), plus a manual
  "Check now" / refresh button.
- **Periodic Background Sync** is registered where the browser supports it
  (Settings toggle, on by default): the service worker wakes roughly every
  12 hours at most, checks feeds (with Apple lookup fallback for
  CORS-blocked feeds whose Apple ID is resolved), stores results in
  IndexedDB, and the app picks them up on next open. It notifies/badges
  only if notification permission was already granted; the app never
  prompts for it unprompted.
- Platform reality: Periodic Background Sync exists only in Chromium
  browsers with the PWA installed, the browser controls actual timing
  (12-hour minimum, engagement-throttled), and **iOS Safari and Firefox do
  not implement it** (no background fetch either). On those browsers, checks
  happen on open/foreground/reconnect only.
- True push notifications would require a server holding VAPID keys and
  stored push subscriptions, polling feeds around the clock. Static GitHub
  Pages hosting cannot provide that, and this implementation deliberately
  has no server-side component.

## Known limits

- **Podcast Robot browser access (verified 2026-12-23):** the MCP server
  currently rejects requests carrying a browser `Origin` header
  (`403 Invalid Origin header` — typical MCP DNS-rebinding protection), so
  direct calls from a web page fail today. The app detects this, explains
  it in the UI, and falls back: search/topic rows use the Apple Podcasts
  directory, episodes come from RSS or Apple lookup. Trending needs either
  Podcast Robot browser access or a Podcast Index API key in Settings;
  with a key, search/trending/episodes come from Podcast Index directly.
  If/when Podcast Robot allows browser origins, the app uses it
  automatically with no code change.
- **CORS:** some feed and audio hosts do not send
  `Access-Control-Allow-Origin` (e.g. `feeds.twit.tv`), so the browser
  cannot read those feeds directly. Episode lists for such shows now come
  from Apple Podcasts lookup when the show is in Apple's directory under
  the same feed URL; what remains unavailable is everything RSS-only
  (full notes, chapters, transcripts, people, soundbites, funding) and
  offline downloads from CORS-blocked audio hosts (streaming usually
  still works, since `<audio>` playback is not CORS-gated the same way).
  Shows Apple cannot match by exact feed URL still cannot list episodes
  here. With no proxy/server by design, there is no further workaround
  inside the app. Background (service-worker) checks use the same Apple
  lookup for subscriptions whose Apple ID has been resolved; unresolved
  shows are covered by the app-side check on open, which also resolves
  the ID for future background checks.
- **No sync:** data is per-browser/per-device. Use OPML or JSON backup
  export/import to move between devices.
- **iOS install:** Safari does not fire `beforeinstallprompt`; use Share →
  Add to Home Screen (the app shows this hint). The icon is SVG (keeps the
  repo text-only); iOS may render a generic icon for the home screen until
  a PNG `apple-touch-icon` is added.
- **Storage eviction:** browsers can evict site data under storage pressure,
  especially if the app is not installed/used. Installing the PWA and
  keeping an OPML/JSON backup are the mitigations.

## Run locally

```sh
python3 -m http.server 8000
# open http://localhost:8000/
```

Service workers require a secure context: `localhost` counts, as does any
HTTPS host.

## Tests

```sh
node --test
```

Covers OPML parse/generate round-trip (nested outlines, XML escaping,
dedupe/merge), timecode/format helpers, the Apple fallback helpers
(feed-URL matching, lookup-episode mapping, cache freshness), and the
Podcast Index client (auth hash, feed/episode mapping, request
headers/URLs, 401 handling — with a stubbed fetch, not a live key).
`opml.js`, `util.js`, `apple.js` and `podcastindex.js` are pure modules
shared by the browser app and the Node tests.

## Deploy to GitHub Pages

1. Push this repository to GitHub (`sc137/Podcaster-by-Muse`).
2. In the repo: **Settings → Pages → Build and deployment → Source:
   GitHub Actions**.
3. Push to `main` (or run the workflow manually). The included
   `.github/workflows/pages.yml` uses the official
   `actions/configure-pages` / `upload-pages-artifact` / `deploy-pages`
   flow and publishes the repo root as-is — there is no build step. (The
   workflow only deploys static files; it is not an app server and runs no
   scheduled/backend jobs.)
4. The app will be live at
   <https://sc137.github.io/Podcaster-by-Muse/>. All asset paths are
   relative, so the project subpath works.

Alternatively, Settings → Pages → "Deploy from a branch" (`main`, `/ (root)`)
also works; the Actions workflow is preferred because it avoids a Jekyll
pass over the files.

## Try it with sample subscriptions

`examples/sample.opml` contains four real public feeds (This Week in Tech,
Security Now, MacBreak Weekly, Accidental Tech Podcast — verified
2026-12-23). Import it via Settings → Import OPML. The app itself ships with
no seeded subscriptions.

## File map

| File | Purpose |
| --- | --- |
| `index.html` | App shell markup (tabs, mini-player, player sheet) |
| `styles.css` | Light-only, mobile-first styles |
| `app.js` | App logic: data sources, RSS parsing, player, views, OPML UI |
| `opml.js` | Pure OPML parse/generate/merge (browser + Node) |
| `util.js` | Pure formatting/timecode helpers (browser + Node) |
| `apple.js` | Pure Apple lookup mapping/feed-URL matching (browser + Node) |
| `podcastindex.js` | Podcast Index API client, bring-your-own-key (browser + Node) |
| `onboarding.js` | First-run setup logic: show/skip decision, platform detection, install instructions |
| `sw.js` | Service worker: shell cache + Periodic Background Sync checks |
| `manifest.webmanifest`, `icon.svg`, `icon-maskable.svg` | Installability |
| `tests/` | `node --test` suites |
| `examples/sample.opml` | Sample import file |
| `.github/workflows/pages.yml` | GitHub Pages deployment |
