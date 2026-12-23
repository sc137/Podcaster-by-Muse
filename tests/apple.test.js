import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeFeedUrlForMatch,
  feedUrlsMatch,
  findAppleMatch,
  appleIdOf,
  mapAppleEpisode,
  mapAppleLookup,
  isCacheFresh,
} from '../apple.js';

test('normalizeFeedUrlForMatch ignores scheme, trailing slash, host case, default ports', () => {
  assert.equal(
    normalizeFeedUrlForMatch('https://Feeds.TWiT.tv/sn.xml/'),
    normalizeFeedUrlForMatch('http://feeds.twit.tv/sn.xml'),
  );
  assert.equal(
    normalizeFeedUrlForMatch('https://example.com:443/feed.xml'),
    normalizeFeedUrlForMatch('http://example.com:80/feed.xml'),
  );
  assert.equal(normalizeFeedUrlForMatch('  https://example.com/feed.xml  '), 'example.com/feed.xml');
});

test('feedUrlsMatch keeps distinct feeds distinct', () => {
  assert.ok(feedUrlsMatch('https://feeds.twit.tv/sn.xml', 'http://feeds.twit.tv/sn.xml/'));
  assert.ok(!feedUrlsMatch('https://feeds.twit.tv/sn.xml', 'https://feeds.twit.tv/twit.xml'));
  assert.ok(!feedUrlsMatch('https://example.com/Feed.xml', 'https://example.com/feed.xml'));
  assert.ok(!feedUrlsMatch('https://example.com/feed.xml?a=1', 'https://example.com/feed.xml?a=2'));
  assert.ok(!feedUrlsMatch('', 'https://example.com/feed.xml'));
  assert.ok(!feedUrlsMatch('not a url', 'not a url'));
});

test('findAppleMatch requires an exact feedUrl match, never title similarity', () => {
  const results = [
    { collectionId: 111, collectionName: 'Security Now (Audio)', feedUrl: 'https://feeds.example.com/other.xml' },
    { collectionId: 79016499, collectionName: 'Security Now (Audio)', feedUrl: 'http://feeds.twit.tv/sn.xml/' },
  ];
  const match = findAppleMatch(results, 'https://feeds.twit.tv/sn.xml');
  assert.equal(match.collectionId, 79016499);
  assert.equal(findAppleMatch(results, 'https://feeds.twit.tv/mbw.xml'), null);
  assert.equal(findAppleMatch([], 'https://feeds.twit.tv/sn.xml'), null);
  assert.equal(findAppleMatch(null, 'https://feeds.twit.tv/sn.xml'), null);
});

test('appleIdOf reads collectionId or itunesId', () => {
  assert.equal(appleIdOf({ collectionId: 79016499 }), 79016499);
  assert.equal(appleIdOf({ itunesId: '12345' }), 12345);
  assert.equal(appleIdOf({}), null);
  assert.equal(appleIdOf(null), null);
});

const show = { feedUrl: 'https://feeds.twit.tv/sn.xml', image: 'show.jpg' };

test('mapAppleEpisode maps lookup fields into the episode model', () => {
  const ep = mapAppleEpisode({
    wrapperType: 'podcastEpisode',
    trackId: 1000000001,
    trackName: 'SN 1110: Example',
    episodeUrl: 'https://cdn.example.com/sn1110.mp3',
    releaseDate: '2026-12-23T01:28:46Z',
    trackTimeMillis: 9534000,
    description: 'Episode description.',
    artworkUrl600: 'ep.jpg',
    episodeGuid: 'guid-1',
    trackViewUrl: 'https://podcasts.apple.com/example',
  }, show);
  assert.deepEqual(ep, {
    episodeId: 1000000001,
    guid: 'guid-1',
    title: 'SN 1110: Example',
    feedUrl: 'https://feeds.twit.tv/sn.xml',
    published: '2026-12-23T01:28:46Z',
    durationSec: 9534,
    description: 'Episode description.',
    audioUrl: 'https://cdn.example.com/sn1110.mp3',
    audioType: '',
    link: 'https://podcasts.apple.com/example',
    image: 'ep.jpg',
    episodeNumber: null,
    persons: [],
    source: 'apple',
  });
});

test('mapAppleEpisode rejects the podcast track and audio-less rows, falls back to show art', () => {
  assert.equal(mapAppleEpisode({ wrapperType: 'track', collectionId: 1 }, show), null);
  assert.equal(mapAppleEpisode({ wrapperType: 'podcastEpisode', trackName: 'No audio' }, show), null);
  const ep = mapAppleEpisode({
    wrapperType: 'podcastEpisode',
    trackName: 'No art, no duration',
    episodeUrl: 'https://cdn.example.com/x.mp3',
  }, show);
  assert.equal(ep.image, 'show.jpg');
  assert.equal(ep.durationSec, null);
  assert.equal(ep.guid, '');
});

test('mapAppleLookup splits track metadata from episodes', () => {
  const { track, episodes } = mapAppleLookup([
    { wrapperType: 'track', collectionId: 79016499, feedUrl: 'https://feeds.twit.tv/sn.xml' },
    { wrapperType: 'podcastEpisode', trackName: 'Newest', episodeUrl: 'https://cdn.example.com/2.mp3' },
    { wrapperType: 'podcastEpisode', trackName: 'Older', episodeUrl: 'https://cdn.example.com/1.mp3' },
  ], show);
  assert.equal(track.collectionId, 79016499);
  assert.deepEqual(episodes.map((e) => e.title), ['Newest', 'Older']);
  assert.deepEqual(mapAppleLookup(null, show), { track: null, episodes: [] });
});

test('isCacheFresh respects the TTL', () => {
  assert.ok(isCacheFresh({ at: 1000 }, 1000 + 29 * 60 * 1000, 30 * 60 * 1000));
  assert.ok(!isCacheFresh({ at: 1000 }, 1000 + 31 * 60 * 1000, 30 * 60 * 1000));
  assert.ok(!isCacheFresh(null, 1000, 1000));
  assert.ok(!isCacheFresh({}, 1000, 1000));
});
