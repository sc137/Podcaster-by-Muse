<img src="icon-192.png" alt="Podcast Player by Muse fox icon" width="96" align="left">

# Podcast Player by Muse

A friendly podcast player that runs in your browser — no account, no
app store, and your subscriptions, progress, and downloads stay on
your device.

**▶ [Open the player](https://sc137.github.io/Podcaster-by-Muse/)** —
it works right away in the browser, and you can install it like a
regular app (see [Quick start](#quick-start)).

<br clear="left">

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

| First-run setup | Discover | Library | Player |
| --- | --- | --- | --- |
| ![First-run setup](docs/screenshots/onboarding.png) | ![Discover](docs/screenshots/discover.png) | ![Library](docs/screenshots/library.png) | ![Player](docs/screenshots/player.png) |

## Features

- **Discover** — search for shows, browse trending podcasts, and explore
  topic rows you choose during setup (technology, artificial intelligence,
  cyber security, macOS, and TWiT by default; editable in Settings).
- **Library** — your subscriptions with the latest episode per show, NEW
  badges for fresh episodes, and continue-listening with saved positions.
- **Player** — a mini-player keeps playing while you browse; the full
  player has a seek bar, configurable skip back/forward (15s / 30s by
  default), playback speed, a sleep timer (including end-of-episode),
  an up-next queue, resume positions, and lock-screen / media controls.
- **Show pages** — artwork, subscribe/unsubscribe, play the latest episode
  without subscribing, and a funding/donate button when the show provides
  one.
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
- **New-episode checks** — the app checks for new episodes when it opens,
  returns to the foreground, or reconnects, plus a manual refresh button.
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
   Discover, then optionally add a free Podcast Index key (next section).
   You can also skip setup by importing an OPML file instead, and re-run
   setup any time from Settings → About → Run setup again.

## Podcast Index: a free key makes search better

[Podcast Index](https://api.podcastindex.org/) is the open directory
behind this player's search, trending list, and episode data. Because
the player has no server, it can't hold a shared API key — instead, you
can add your own free one:

1. Create a free account at <https://api.podcastindex.org/>.
2. Copy your **API Key** and **API Secret** (two different values).
3. Paste both during first-run setup, or later in
   Settings → Podcast Index, and tap Save. The setup screen has a
   Test button so you can confirm it works.

Your key and secret are stored only on your device, are sent only to
Podcast Index, and are excluded from JSON backups.

No key? No problem — search falls back to the Apple Podcasts directory,
and subscribing, playing, and downloading all work as usual. Trending
is the main feature that needs the key.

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
  local data (subscriptions, progress, settings; downloaded audio and
  your Podcast Index key are not included) — handy for moving between
  devices, since there is no account sync.

## Privacy

- No account, no server, no analytics, no tracking.
- Subscriptions, progress, played marks, queue, and settings live in
  your browser's local storage; downloaded episodes live in the
  browser's IndexedDB.
- The only network requests are the ones needed to work: Podcast Index
  (or the Apple Podcasts directory) for search, and each show's own RSS
  feed and audio host for episodes and playback.
- Your Podcast Index key and secret never leave the device except in
  requests to Podcast Index itself.

One honest caveat: because data lives in the browser, clearing site
data (or a browser evicting storage under pressure) can remove it.
Installing the app and keeping an OPML or JSON backup are the simple
safeguards.

## Good to know

- Some feed hosts don't allow browsers to read their RSS directly. When
  that happens, episode lists fall back to the Apple Podcasts directory
  and the app says so; full show notes, chapters, and transcripts may be
  unavailable for those shows, and downloads from some audio hosts may
  be blocked (streaming usually still works).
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
HTTPS host.

Run the tests (OPML round-trip, Apple fallback helpers, Podcast Index
client with a stubbed fetch, onboarding logic, version sync):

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

The app checks for updates on launch and foreground, so installed
copies pick up new versions on their own; Settings → About shows the
current version and has a Check for updates button.

### File map

| File | Purpose |
| --- | --- |
| `index.html` | App shell markup (tabs, mini-player, player sheet) |
| `styles.css` | Light-only, mobile-first styles |
| `app.js` | App logic: data sources, RSS parsing, player, views, OPML UI |
| `onboarding.js` | First-run setup logic: show/skip decision, platform detection, install instructions |
| `podcastindex.js` | Podcast Index API client, bring-your-own-key (browser + Node) |
| `apple.js` | Pure Apple lookup mapping/feed-URL matching (browser + Node) |
| `opml.js` | Pure OPML parse/generate/merge (browser + Node) |
| `util.js` | Pure formatting/timecode helpers (browser + Node) |
| `sw.js` | Service worker: shell cache + background new-episode checks |
| `manifest.webmanifest`, `icon-192.png`, `icon-512.png`, `icon-maskable-512.png`, `apple-touch-icon.png`, `icon.svg`, `icon-maskable.svg` | Installability and icons |
| `examples/sample.opml` | Sample import file (four tech shows) |
| `tests/` | `node --test` suites |
| `.github/workflows/pages.yml` | GitHub Pages deployment |

## License

[MIT](LICENSE)
