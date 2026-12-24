import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// app.js is a browser module (DOM at import time), so loadShow ordering
// is guarded at source level, following tests/update.test.js precedent.
// RSS must be tried before Podcast Robot for episode lists: directories
// crawl feeds on their own schedule and can lag days behind a new
// episode (observed 2026-12-24), while the feed is fresh immediately.
const app = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
const loadShow = app.slice(app.indexOf('async function loadShow'));

test('loadShow tries RSS before Robot, PI, then Apple', () => {
  const rss = loadShow.indexOf('await fetchRss(feedUrl)');
  const robot = loadShow.indexOf('await robot.episodes(');
  const pi = loadShow.indexOf('await client.episodesByFeedUrl(');
  const apple = loadShow.indexOf('await appleEpisodes(');
  assert.ok(rss >= 0 && robot > rss, 'RSS attempted before Podcast Robot');
  assert.ok(pi > robot, 'Podcast Index after Podcast Robot');
  assert.ok(apple > pi, 'Apple last');
});

test('fetchRss delegates to fetchFeedText (no-store + timeout in util)', () => {
  const fetchRss = app.slice(app.indexOf('async function fetchRss'), app.indexOf('const episodeCache'));
  assert.match(fetchRss, /fetchFeedText\(feedUrl/);
  assert.match(fetchRss, /proxyTemplate: settings\.feedProxyUrl/);
  const util = readFileSync(new URL('../util.js', import.meta.url), 'utf8');
  assert.match(util, /cache: 'no-store'/);
  assert.match(util, /AbortController/); // hanging hosts fail fast to fallbacks
});

test('fallback results carry rssError so the UI can explain missing extras', () => {
  assert.match(loadShow, /source: 'Podcast Robot', rssError \}/);
  assert.match(loadShow, /source: viaProxy \? 'RSS feed \(via your proxy\)' : 'RSS feed', rssError: null/);
});
