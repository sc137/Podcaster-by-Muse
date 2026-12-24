import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseLatestRss } from '../util.js';

const FEED = `<?xml version="1.0"?>
<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"
  xmlns:podcast="https://podcastindex.org/namespace/1.0">
<channel>
  <title>Example &amp; Show</title>
  <link>https://example.com/show</link>
  <description><![CDATA[<p>Channel <b>notes</b></p>]]></description>
  <itunes:author>Example Author</itunes:author>
  <itunes:image href="http://example.com/cover.jpg"/>
  <podcast:guid>guid-123</podcast:guid>
  <podcast:funding url="https://example.com/support">Support us</podcast:funding>
  <itunes:category text="Technology"/>
  <item>
    <title>Older episode</title>
    <guid>ep-old</guid>
    <pubDate>Mon, 22 Dec 2026 10:00:00 GMT</pubDate>
    <enclosure url="https://example.com/old.mp3" type="audio/mpeg"/>
  </item>
  <item>
    <title><![CDATA[Newest &amp; best]]></title>
    <guid isPermaLink="false">ep-new</guid>
    <pubDate>Wed, 24 Dec 2026 10:00:00 GMT</pubDate>
    <description>Newest description</description>
    <itunes:duration>1:02:03</itunes:duration>
    <itunes:episode>42</itunes:episode>
    <itunes:image href="https://example.com/ep42.jpg"/>
    <enclosure url="https://example.com/new.mp3" type="audio/mpeg"/>
    <link>https://example.com/ep42</link>
    <podcast:chapters url="https://example.com/chapters.json" type="application/json+chapters"/>
    <podcast:transcript url="https://example.com/t.srt" type="application/srt" language="en"/>
    <podcast:soundbite startTime="12.5" duration="30">Clip title</podcast:soundbite>
    <podcast:person role="host" href="https://example.com/host" img="https://example.com/host.jpg">Host Name</podcast:person>
  </item>
  <item>
    <title>Middle episode</title>
    <guid>ep-mid</guid>
    <pubDate>Tue, 23 Dec 2026 10:00:00 GMT</pubDate>
    <enclosure url="https://example.com/mid.mp3" type="audio/mpeg"/>
  </item>
</channel>
</rss>`;

test('parseLatestRss picks newest item and channel metadata', () => {
  const { show, episode, itemCount } = parseLatestRss(FEED, 'https://example.com/feed.xml');
  assert.equal(itemCount, 3);
  assert.equal(show.title, 'Example & Show');
  assert.equal(show.author, 'Example Author');
  assert.equal(show.image, 'http://example.com/cover.jpg');
  assert.equal(show.podcastGuid, 'guid-123');
  assert.deepEqual(show.funding, { url: 'https://example.com/support', message: 'Support us' });
  assert.deepEqual(show.categories, ['Technology']);
  assert.equal(show.description, 'Channel notes');
  assert.equal(episode.guid, 'ep-new');
  assert.equal(episode.title, 'Newest & best');
  assert.equal(episode.published, '2026-12-24T10:00:00.000Z');
  assert.equal(episode.durationSec, 3723);
  assert.equal(episode.episodeNumber, 42);
  assert.equal(episode.audioUrl, 'https://example.com/new.mp3');
  assert.equal(episode.image, 'https://example.com/ep42.jpg');
  assert.equal(episode.chaptersUrl, 'https://example.com/chapters.json');
  assert.equal(episode.transcripts[0].url, 'https://example.com/t.srt');
  assert.deepEqual(episode.soundbites, [{ start: 12.5, duration: 30, title: 'Clip title' }]);
  assert.deepEqual(episode.persons, [{
    name: 'Host Name', role: 'host',
    href: 'https://example.com/host', img: 'https://example.com/host.jpg',
  }]);
  assert.equal('notesHtml' in episode, false);
});

test('parseLatestRss handles empty and invalid feeds', () => {
  const empty = parseLatestRss('<rss><channel><title>Empty</title></channel></rss>', 'https://e.example/feed');
  assert.equal(empty.episode, null);
  assert.equal(empty.itemCount, 0);
  assert.throws(() => parseLatestRss('<html>nope</html>', 'https://e.example/feed'), /not valid XML/);
});

test('bulk refresh uses latest-only path, not loadShow enrichment', () => {
  const app = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
  const refresh = app.slice(app.indexOf('async function refreshLatest'), app.indexOf('// -------------------------------------------------------------- OPML / data'));
  assert.match(refresh, /loadLatestEpisode\(sub\)/);
  assert.doesNotMatch(refresh, /loadShow\(/);
  assert.match(refresh, /Promise\.all\(\[worker\(\), worker\(\)\]\)/);
  assert.match(refresh, /yieldToMainThread\(\)/);
  assert.match(refresh, /AUTO_CHECK_MIN_INTERVAL_MS/);
  const latest = app.slice(app.indexOf('async function loadLatestEpisode'), app.indexOf('let refreshing = false;'));
  assert.match(latest, /parseLatestRss\(text, feedUrl\)/);
  assert.match(latest, /robot\.episodes\([^)]*, 1\)/);
  assert.match(latest, /episodesByFeedUrl\(feedUrl, sub, 1\)/);
  assert.doesNotMatch(latest, /robot\.podcast\(|podcastByFeedUrl\(/);
  assert.ok(latest.indexOf('if (privateFeed)') < latest.indexOf('robot.episodes'),
    'private feeds throw before any directory fallback');
});

test('timeupdate player UI is throttled', () => {
  const app = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
  assert.match(app, /audio\.addEventListener\('timeupdate', \(\) => \{\n  updatePlayerUiThrottled\(\);/);
  assert.match(app, /audio\.addEventListener\('progress', updatePlayerUiThrottled\)/);
  assert.match(app, /playerStaticSignature/);
});
