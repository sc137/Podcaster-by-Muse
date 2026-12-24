<img src="icon-192.png" alt="Podcaster fox icon" width="96" align="left">

# Podcaster

A friendly podcast player that runs in your browser — no account, no
app store, and your subscriptions, progress, and downloads stay on
your device.

**▶ [Open the player](https://sc137.github.io/Podcaster-by-Muse/)** —
it works right away in the browser, and you can install it like a
regular app (see [Quick start](#quick-start)).

Made by [Sable Cantus](https://cantus.us/projects) ·
[Source on GitHub](https://github.com/sc137/Podcaster-by-Muse)

<br clear="left">

## What is a podcast?

A podcast is simply an [RSS](https://en.wikipedia.org/wiki/RSS) feed
with an audio file, like an MP3, attached to each episode. There is no
central podcast authority or required hosting service. You can record
your own audio, publish your own feed, and share it directly with your
audience.

Many thanks to
[Adam Curry](https://archive.org/details/the-history-of-podcasting-adam-curry)
and Dave Winer for making audio broadcasting free and accessible to
everyone.

## Why use it?

- **Free, with no account.** Nothing to sign up for and nothing to pay.
- **Nothing server-side.** The player is a static web page. There is no
  backend collecting your listening history, and no analytics or tracking.
- **Your data stays on your device.** Subscriptions, playback progress,
  settings, and downloaded episodes are stored locally in your browser.
- **Works everywhere.** iPhone, iPad, Android, Windows, and Mac — install
  it from the browser and it opens like a native app, with a clean light
  theme.
- **Bring your shows with you.** Import subscriptions from another podcast
  app with OPML, and export them again any time. No lock-in.

## Screenshots

| Live now | Discover | Library |
| --- | --- | --- |
| ![Live now](docs/screenshots/live.png?v=2) | ![Discover](docs/screenshots/discover.png?v=2) | ![Library](docs/screenshots/library.png?v=2) |

| First-run setup | Player |
| --- | --- |
| ![First-run setup](docs/screenshots/onboarding.png?v=2) | ![Player](docs/screenshots/player.png?v=2) |

## Features

- **Discover** — search for shows, browse trending podcasts, and explore
  topic rows you choose during setup (technology, artificial intelligence,
  cyber security, macOS, and TWiT by default; editable in Settings).
- **Live shows** — a "Live now" row in Discover lists podcast streams
  that are on the air right now (Podcasting 2.0 live items, via Podcast
  Robot); tap a show to open its page, or the play button to listen in
  the regular player. Duplicate entries and automated test streams are
  filtered out, and the row refreshes itself every few minutes without
  losing your place while you swipe through it (there is also a manual
  Refresh button). Subscribed shows that are
  live get a LIVE badge in your Library and a listen-live button on
  their show page. Both MP3 streams and HLS streams play (HLS uses your
  browser's built-in support on Safari/iOS, and a bundled copy of
  [hls.js](https://github.com/video-dev/hls.js) on Chromium/Firefox).
- **Library** — your subscriptions with the latest episode per show, NEW
  badges for fresh episodes, and continue-listening with saved positions.
  Swipe a Latest episode either way (or tap its ✕) to dismiss it: it is
  marked played, leaves Latest and Continue listening, and stays on the
  show page. The next episode from that show appears normally.
- **Player** — a mini-player keeps playing while you browse; the full
  player has a seek bar, configurable skip back/forward (15s / 30s by
  default), playback speed, a sleep timer (including end-of-episode),
  an up-next queue, resume positions, and lock-screen / media controls.
  When an episode has chapters, the ⏮/⏭ buttons jump between chapters
  (previous restarts the current chapter if you are more than 3 seconds
  into it); without chapters they restart the episode / play the next
  queued episode. Car and headset next/previous buttons skip within the
  episode by your skip amounts (Settings → Playback → "Car / headset
  buttons skip", on by default; turn it off to make them match the
  ⏮/⏭ chapter/queue behavior instead).
- **Show pages** — artwork, subscribe/unsubscribe, play the latest episode
  without subscribing, and a funding/donate button when the show provides
  one. Long episode lists show the latest 25 first, with a "Show more
  episodes" button for the rest. A per-show volume trim (−6 to +6 dB, under "Show Settings" on
  the show page and in the player) evens
  out quiet and loud shows; it is remembered per show and included in
  JSON backups. Boost works by reserving a little headroom, so untrimmed
  shows play slightly below full volume — turn the device volume up to
  compensate. Note: iPhone Safari ignores web-page volume control, so
  the trim has no effect there; it works on Android, desktop, and
  car/headset playback from those.
- **Episode pages** — show notes read directly from the show's RSS feed,
  with timestamps as tappable links that jump the player to that moment.
  Chapters, transcripts, soundbites, and people appear when the feed
  provides them.
- **Offline downloads** — download episodes inside the app for flights,
  commutes, and no-signal listening. Downloads live in the app (not as
  MP3 files), show their size, and can be deleted per episode. The
  installed app itself also launches offline.
- **Your subscriptions, your way** — OPML import/export, add a show by
  pasting its RSS feed URL, and a JSON backup of your local data.
- **Readable on phones** — large type and generous touch targets
  (at least 44px on touch screens), and the layout follows your
  device's text-size setting where the browser supports it.
- **New-episode checks** — the app checks for new episodes when it opens,
  returns to the foreground, or reconnects, plus a manual refresh button.
  Refresh buttons spin while a check is running and briefly show a
  check mark (or a warning if some feeds could not be read) when it
  finishes, with a message saying what was found.
  On Chromium browsers (Chrome/Edge) with the app installed, it can also
  check in the background roughly every 12 hours. iOS and Firefox don't
  offer background checks for web apps, so there the check happens when
  you open the app.

## Quick start

1. **Open [the player](https://sc137.github.io/Podcaster-by-Muse/)** in
   your browser.
2. **Install it (optional, recommended)** so it opens like a normal app:
   - **Windows (Edge):** click the install icon in the address bar, or
     ⋯ → Apps → Install this site as an app.
   - **Windows (Chrome):** ⋮ → Save and share → Install page as app.
   - **Android (Chrome):** ⋮ → Install app (or Add to Home screen).
   - **iPhone / iPad (Safari):** Share → Add to Home Screen.
   - **Mac (Safari):** File → Add to Dock. **Mac (Chrome):** ⋮ → Save and
     share → Install page as app.
3. **Run the short first-run setup.** Pick the topics you want in
   Discover and you're done — search and trending work right away, with
   no account and no API key. You can also skip setup by importing an
   OPML file instead, and re-run setup any time from
   Settings → About → Run setup again.

## How search works (no key needed)

Search, trending, and live shows are powered by
[Podcast Robot](https://podcastindexrobot.com/) over the open
[Podcast Index](https://podcastindex.org/) directory — keyless, with
nothing to sign up for and nothing to paste.

Episode lists come straight from each show's own RSS feed first, so a
new episode shows up as soon as the feed publishes it — directories
crawl feeds on their own schedule and can lag behind. When a feed host
blocks browsers from reading the RSS directly, Podcast Robot serves
the episode list instead.

If Podcast Robot is ever unavailable, the player falls back in order:

1. **Your own Podcast Index API key (optional).** In Settings, the
   Advanced disclosure below Your Data has a place for a free key and secret from
   <https://api.podcastindex.org/> (create an account; the key and
   secret are two different values). It is only a backup — most people
   never need it. Your key and secret are stored only on your device,
   are sent only to Podcast Index, and are excluded from JSON backups.
2. **The Apple Podcasts directory**, for search and episode lists.

Subscribing, playing, and downloading work the same either way.

## Bring your subscriptions

Moving from another podcast app? Most apps can export an **OPML** file
of your subscriptions.

- **Import:** Settings → Import OPML, or drag-and-drop the file onto the
  player. Folders are flattened, duplicates are skipped, and the player
  reports how many shows were added.
- **Export:** Settings → Export OPML saves `subscriptions.opml`, ready
  for any other podcast app.
- **Try it out:** [`examples/sample.opml`](examples/sample.opml) contains
  four real tech shows you can import to see the player in action. The
  player itself starts with no subscriptions — your library is yours.
- **One show at a time:** Settings → Add by RSS feed URL accepts any
  podcast feed address.
- **Full backup:** Settings can also export/import a JSON backup of your
  local data (subscriptions, progress, settings; downloaded audio,
  your Podcast Index key, and your feed proxy template are not
  included) — handy for moving between devices, since there is no
  account sync.

## Private (member) feeds

Paid/member feeds — Club TWiT via Memberful, Patreon, Supercast, and
similar — put a secret token in the feed address itself. Podcaster
detects these (known private-feed hosts, credential-like query
parameters, or a username/password in the URL) and treats the address
as a credential:

- **It is never sent to Podcast Robot, Podcast Index, or Apple
  Podcasts** — not for episode lists, metadata, search ranking hints,
  or background checks. Whoever holds that address can read your paid
  feed, so it only ever goes directly to the feed host itself, plus
  your own feed proxy if you configure one (below) — and otherwise
  stays in your subscriptions, OPML export, and JSON backup on your
  device.
- The trade-off: if the private feed's host does not allow browsers to
  read it directly (CORS — Memberful, for example, does not), episodes
  cannot load in Podcaster, and there is no directory fallback to
  rescue them, by design. The app says so plainly instead of leaking
  the address to find out.
- Importing an OPML file or adding a feed by URL warns you when
  private feeds are detected.

### Your own feed proxy (Advanced, optional)

If you want private (or other CORS-blocked) feeds to load on your
phone, you can run a tiny proxy that you control — for example a
free [Cloudflare Worker](https://workers.cloudflare.com/). A secure
sample is in [`examples/cloudflare-worker.js`](examples/cloudflare-worker.js).
Setup takes a few minutes:

1. **Cloudflare dashboard → Workers & Pages → Create → Worker.**
   Paste in `examples/cloudflare-worker.js` and deploy. (The free
   plan's daily request allowance is far more than a personal podcast
   player needs; check current limits in your dashboard.)
2. **Worker → Settings → Variables and Secrets:** add a secret named
   `PROXY_SECRET` with a long random value. Optionally add
   `ALLOWED_ORIGIN` if you self-host Podcaster somewhere other than
   `https://sc137.github.io`.
3. **Optional: narrow `ALLOWED_HOSTS`** in the Worker. By default it
   is empty and the Worker may fetch any public HTTPS feed host —
   the secret is the gate, and local/private addresses are always
   refused. Fill the list in only if you want to restrict it to
   specific hosts (the sample comments show Memberful private feeds
   plus the public test feed host as examples); if you do, include
   every host you need, or those feeds will be refused.
4. **In Podcaster:** Settings → Advanced → **Feed proxy URL**, paste
   a template with `{url}` where the feed address belongs, using
   your secret as a path segment:

   ```
   https://YOUR-WORKER.YOUR-SUBDOMAIN.workers.dev/PROXY_SECRET/?url={url}
   ```

   Tap **Test feed proxy** (it fetches one public feed through the
   proxy only), then **Save feed proxy**.

How it behaves, and the security notes that matter:

- **Direct first, always.** Feeds load straight from the host when
  the browser is allowed to read them. Your proxy is tried only
  after a direct CORS/network failure, so a private feed address
  transits your Worker only when needed — and it still never goes
  to Podcast Robot, Podcast Index, or Apple Podcasts.
- **The template is a credential.** Anyone who holds the full proxy
  URL, secret included, can fetch public HTTPS feeds through your
  Worker (or only your `ALLOWED_HOSTS`, if you narrowed it). The
  sample Worker requires the secret, only proxies GET requests to
  public HTTPS hosts, forwards no cookies or auth headers, and
  marks responses `no-store`. Podcaster stores the template only on
  your device, masks it in Settings, and excludes it from JSON
  backups. Rotate `PROXY_SECRET` if it ever leaks, and narrow
  `ALLOWED_HOSTS` if you want a tighter bound.
- **Your token transits your Worker.** That is the point — it is
  your infrastructure instead of a third-party proxy — but be aware
  Cloudflare processes the request, and the Worker code deliberately
  never logs the target URL.
- Background new-episode checks (Chromium) use the same
  direct-then-proxy rule.

Troubleshooting proxy errors:

- **HTTP 500 "missing PROXY_SECRET"** — the secret variable is not
  set on the Worker (step 2 above).
- **HTTP 401** — the secret in your Podcaster template does not match
  the Worker's `PROXY_SECRET`.
- **HTTP 400 "Missing or disallowed url parameter"** — the template
  is missing `?url={url}`, the feed is not HTTPS, its host is a
  local/private address, or (if you narrowed it) the feed host is
  not in the Worker's `ALLOWED_HOSTS`. Workers deployed from an
  older sample allowed only Memberful + the test feed host, so
  public feeds were refused this way — re-paste the current
  `examples/cloudflare-worker.js` and redeploy to pick up the
  any-public-host default (your secret and template stay the same).
  When this happens Podcaster says your proxy was tried and shows
  the Worker's error, instead of silently falling back.
- **HTTP 502 "Upstream feed could not be fetched"** — the Worker
  accepted your request but its own fetch to the feed host failed.
  The JSON response includes a `detail` field with the error class
  (target URL scrubbed). First re-paste the current
  `examples/cloudflare-worker.js` and redeploy — an earlier sample
  passed fetch options the Workers runtime rejected, which caused
  exactly this 502. If it persists, open the Worker in the
  Cloudflare dashboard → **Observability / Logs** and look at the
  failed request for the upstream error.

## How data flows

- **Search, trending, and live shows** come from Podcast Robot
  (keyless Podcast Index data). If it is unavailable, the app falls
  back to your own Podcast Index API key (optional, in Settings →
  Advanced), then to the Apple Podcasts directory.
- **Episodes** come directly from each show's RSS feed when the feed
  host allows browser access — or through your own feed proxy, when
  configured, after a direct fetch fails — then from Podcast Robot,
  then Podcast Index (when configured), then Apple Podcasts lookup.
- **Show notes, chapters, transcripts, people, and soundbites** come
  only from the RSS feed, so they are unavailable for shows whose feed
  host blocks browser access (CORS) when no proxy is configured.
  Those public shows can still list and stream episodes via Apple
  when the show is in Apple's directory under the same feed URL.
- **Downloads** of CORS-blocked audio remain unavailable; streaming
  usually still works.

## Privacy

- No account, no server, no analytics, no tracking.
- Subscriptions, progress, played marks, queue, and settings live in
  your browser's local storage; downloaded episodes live in the
  browser's IndexedDB.
- The only network requests are the ones needed to work: Podcast Robot
  for search, trending, and live shows (with your topics and followed
  shows sent as ranking hints — private feed addresses are never
  included; it stores nothing), each show's own RSS feed and audio
  host for episodes and playback, and Podcast Index or the Apple
  Podcasts directory as fallbacks for public feeds only. If you
  configure your own feed proxy, a feed address goes there only after
  a direct fetch fails.
- Your Podcast Index key and secret never leave the device except in
  requests to Podcast Index itself. Your feed proxy template never
  leaves the device except in requests to your own proxy.

## Security and accessibility notes

Audited against Google's Modern Web Guidance (accessibility,
performance, security, privacy, form-factor, OS text scaling) at
v1.12.2, then feature-frozen:

- A Content-Security-Policy ships as a `<meta>` tag (GitHub Pages
  cannot set response headers): scripts only from this origin plus a
  hash of the inline boot watchdog, no objects/frames, feeds/audio/
  artwork over HTTPS (localhost HTTP allowed for the dev feed-proxy
  option). Inline `style` attributes remain allowed — slider and
  progress values are set that way. Header-only protections
  (`frame-ancestors`, CSP reporting, COOP/COEP) are not available on
  GitHub Pages and are deferred unless hosting moves.
- Feed HTML is sanitized to an allow-list before display; active and
  foreign content (script, iframe, SVG, forms, …) is removed with its
  contents, links/images must be http(s), and feed-supplied link URLs
  (funding, website, episode page, people) are scheme-checked before
  they become hrefs. Outbound links use `noopener noreferrer`; the
  referrer policy is `strict-origin-when-cross-origin`.
- Keyboard/screen-reader: skip link, landmarks, per-route document
  titles, `aria-current` on tabs, labeled form controls, visible
  focus everywhere, and the player sheet is a dialog (Esc closes,
  focus is trapped inside and returned to the opener). Touch targets
  are at least 44px, text uses relative units and honors OS text
  scaling, and reduced-motion/forced-colors preferences are respected.
- Deferred deliberately: dark theme (light-only by design), manifest
  shortcuts and richer install prompts (the install guide covers
  volatile, single-engine APIs), and minification/bundling (no build
  step is a feature; the shell is small and service-worker cached).

## Storage

Everything is local to this browser on this device: subscriptions,
progress, played marks, dismissed Latest episodes, queue, and settings
in local storage; downloaded episodes in IndexedDB. Settings → Your
Data shows how much storage the app is using, how much is available to
it, your download count/size, and whether the browser has granted
persistent storage. Podcaster asks the browser for persistent storage
when you first subscribe, when you install the app, and when the
installed app launches — granted storage is protected from automatic
cleanup, but no web app can promise more than that.

Downloads are the one thing that grows without bound, so there is an
optional retention policy: Settings → Your Data → **Delete downloads**
is Off by default, or **After finishing** (an episode's download is
deleted shortly after it is marked played — Undo or marking unplayed
cancels, and the episode loaded in the player is never deleted), or
**Keep only latest per show** (the newest download of each show is
kept; older ones are deleted when a download completes, and existing
downloads are pruned right away when you choose it). Each show can
override the global choice in its **Show Settings** — including
**Keep all**, which exempts that show from automatic deletion.

One honest caveat: because data lives in the browser, clearing site
data, deleting the installed app / Home Screen icon (on iOS this can
discard the app's local data), or a browser evicting storage under
pressure can still remove it. Installing the app and keeping an OPML
export (subscriptions) or JSON backup (subscriptions, progress,
settings, queue, dismissals; downloaded audio is not included) are
the simple safeguards.

## Good to know

- Some feed hosts don't allow browsers to read their RSS directly. When
  that happens, episode lists come from Podcast Robot (or the fallbacks
  above) and the app says so; full show notes, chapters, and transcripts
  may be unavailable for those shows unless you configure your own
  feed proxy (Advanced), and downloads from some audio hosts may be
  blocked (streaming usually still works).
- Data is per browser and per device. Use OPML or JSON export/import to
  move between devices.

## For developers

Static files only — no build step, no dependencies. Host it anywhere
static files are served; all paths are relative, so it works from a
subpath like GitHub Pages project sites.

Run locally:

```sh
python3 -m http.server 8000
# open http://localhost:8000/
```

Service workers need a secure context; `localhost` counts, as does any
HTTPS host. Note: Podcast Robot browser access is per-origin
allow-listed (this site's origin was added 2026-12-23), so on
`localhost` or a new domain Robot calls return 403 and the app falls
back to an optional Podcast Index key, then Apple. To get a new origin
allow-listed, email info@podcastindex.org with the origin and a line
about the app.

Run the tests (OPML round-trip, Apple fallback helpers, Podcast Robot
and Podcast Index clients with stubbed fetch, onboarding logic,
version sync):

```sh
node --test
```

### Deploying to GitHub Pages

Push to `main` with **Settings → Pages → Build and deployment → Source:
GitHub Actions**; the included `.github/workflows/pages.yml` publishes
the repo root as-is. Note: this repository uses SHA-256 git object IDs,
so the workflow pins `actions/checkout@v7` (earlier versions initialize
a SHA-1 workspace and fail). Local clones likewise need
`git init --object-format=sha256`.

### Releasing a new version

Bump all three together, then push:

1. `APP_VERSION` in `app.js`
2. `version` in `package.json` (a test enforces that these match)
3. The cache name in `sw.js` (e.g. `podcast-player-shell-v9`)

The app checks for updates on launch, foreground, focus, reconnect,
and hourly while open, so installed copies pick up new versions on
their own; Settings → About shows the current version and has a Check
for updates button. Shell code files are fetched bypassing the HTTP
cache (`cache: 'no-store'` in `sw.js`, `updateViaCache: 'none'` on
registration) so a deploy is not masked by GitHub Pages' 10-minute
HTTP caching, and an inline boot watchdog in `index.html` self-heals
once per session (unregister worker, drop shell caches, reload; user
data untouched) if a mixed old/new shell ever fails to boot.

### File map

| File | Purpose |
| --- | --- |
| `index.html` | App shell markup (tabs, mini-player, player sheet) |
| `styles.css` | Light-only, mobile-first styles |
| `app.js` | App logic: data sources, RSS parsing, player, views, OPML UI |
| `onboarding.js` | First-run setup logic: show/skip decision, platform detection, install instructions |
| `robot.js` | Podcast Robot MCP client — keyless search/trending/live; episode fallback for CORS-blocked feeds (browser + Node) |
| `vendor/hls.min.js` | hls.js v1.7.5 (Apache-2.0, license beside it), lazy-loaded only for HLS live streams on Chromium/Firefox |
| `podcastindex.js` | Podcast Index API client, optional own key fallback (browser + Node) |
| `apple.js` | Pure Apple lookup mapping/feed-URL matching (browser + Node) |
| `opml.js` | Pure OPML parse/generate/merge (browser + Node) |
| `util.js` | Pure formatting/timecode helpers (browser + Node) |
| `sw.js` | Service worker: shell cache + background new-episode checks |
| `manifest.webmanifest`, `icon-192.png`, `icon-512.png`, `icon-maskable-512.png`, `apple-touch-icon.png`, `icon.svg`, `icon-maskable.svg` | Installability and icons |
| `examples/sample.opml` | Sample import file (four tech shows) |
| `examples/cloudflare-worker.js` | Sample bring-your-own feed proxy (Cloudflare Worker) for CORS-blocked/private feeds |
| `tests/` | `node --test` suites |
| `.github/workflows/pages.yml` | GitHub Pages deployment |

## License

[MIT](LICENSE)
