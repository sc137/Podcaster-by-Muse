import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isPrivateFeedUrl } from '../util.js';

// Private/member feed URLs are credentials. They must never be sent
// to Podcast Robot, Podcast Index, or Apple. isPrivateFeedUrl is the
// detector; app.js guards are source-checked (browser module, same
// precedent as tests/loadshow-order.test.js).

test('isPrivateFeedUrl flags known private-feed hosts', () => {
  assert.equal(isPrivateFeedUrl('https://twit.memberfulcontent.com/abc123?auth=xyz'), true);
  assert.equal(isPrivateFeedUrl('https://memberfulcontent.com/feed'), true);
  assert.equal(isPrivateFeedUrl('https://feeds.supercast.com/abc'), true);
  assert.equal(isPrivateFeedUrl('https://feeds.supportingcast.fm/abc'), true);
  assert.equal(isPrivateFeedUrl('https://glow.fm/feed/abc'), true);
  assert.equal(isPrivateFeedUrl('https://www.patreon.com/rss/creator?auth=abc'), true);
});

test('isPrivateFeedUrl flags credential query params and userinfo', () => {
  for (const url of [
    'https://example.com/feed?token=abc',
    'https://example.com/feed?feed_token=abc',
    'https://example.com/feed?access-token=abc',
    'https://example.com/feed?api_key=abc',
    'https://example.com/feed?auth=abc',
    'https://example.com/feed?key=abc',
    'https://example.com/feed?member=abc',
    'https://example.com/feed?x-amz-signature=abc',
    'https://user:pass@example.com/feed.xml',
    'https://example.com/private/feed.xml',
  ]) {
    assert.equal(isPrivateFeedUrl(url), true, url);
  }
});

test('isPrivateFeedUrl does not flag public feeds or tracking params', () => {
  for (const url of [
    'https://feeds.twit.tv/sn.xml',
    'https://feeds.megaphone.fm/ABC123?utm_source=overcast&utm_medium=podcast',
    'https://example.com/feed.xml?format=mp3&limit=50',
    'https://example.com/feed?monkey=see&keyboard=1',
    'https://www.patreon.com/creator',
    'https://example.com/feed?token=',
    '',
    'not a url',
  ]) {
    assert.equal(isPrivateFeedUrl(url), false, url);
  }
  assert.equal(isPrivateFeedUrl(null), false);
  assert.equal(isPrivateFeedUrl(undefined), false);
});

const app = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
const sw = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');

test('loadShow skips directory fallbacks for private feeds', () => {
  const loadShow = app.slice(app.indexOf('async function loadShow'), app.indexOf('// -------------------------------------------------------------- downloads'));
  assert.match(loadShow, /const privateFeed = isPrivateFeedUrl\(feedUrl\)/);
  // Private error throws before the Robot fallback section.
  const priv = loadShow.indexOf("kind: 'private-feed'");
  const robot = loadShow.indexOf('await robot.episodes(');
  assert.ok(priv >= 0 && robot > priv, 'private-feed throw precedes Robot fallback');
  // Background enrichment is also gated.
  assert.match(loadShow, /if \(!privateFeed && showHasGaps\(merged\)/);
  assert.match(loadShow, /was not sent to/);
});

test('prefs follows never include private feed URLs', () => {
  const prefs = app.slice(app.indexOf('function prefs()'), app.indexOf('const robot ='));
  assert.match(prefs, /isPrivateFeedUrl\(s\.feedUrl\) \? null : s\.feedUrl/);
});

test('enrichment and Apple resolution skip private feeds', () => {
  assert.match(app, /if \(isPrivateFeedUrl\(show\?\.feedUrl\)\) return null;/);
  const enrich = app.slice(app.indexOf('async function runEnrichment'), app.indexOf('let refreshing'));
  assert.match(enrich, /const privateFeed = isPrivateFeedUrl\(feedUrl\)/);
  assert.match(enrich, /if \(!privateFeed\) \{\s*\n\s*try \{\s*\n\s*enriched = await robot\.podcast\(feedUrl\)/);
  assert.match(enrich, /if \(!privateFeed && !enriched\?\.image && piConfigured\(\)\)/);
  assert.match(enrich, /if \(!privateFeed && !sub\.itunesId/);
});

test('OPML import and add-by-RSS warn about private feeds', () => {
  assert.match(app, /privateCount = addedEntries\.filter\(\(e\) => isPrivateFeedUrl/);
  assert.match(app, /private feed\$\{privateCount === 1 \? '' : 's'\} detected/);
  assert.match(app, /Private feed detected: its address stays on this device/);
});

test('service worker never substitutes Apple episodes for private feeds', () => {
  assert.match(sw, /function isPrivateFeedUrl\(feedUrl\)/);
  assert.match(sw, /if \(!sub\.itunesId \|\| isPrivateFeedUrl\(sub\.feedUrl\)\) return null;/);
});
