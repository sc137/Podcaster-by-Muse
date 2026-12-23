import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  sha1Hex,
  podcastIndexAuthHeaders,
  mapPodcastIndexFeed,
  mapPodcastIndexEpisode,
  createPodcastIndexClient,
} from '../podcastindex.js';

test('auth headers: Authorization is sha1(apiKey + apiSecret + unixTime) hex', async () => {
  const headers = await podcastIndexAuthHeaders('KEY123', 'SECRET456', 1700000000);
  const expected = createHash('sha1').update('KEY123SECRET4561700000000').digest('hex');
  assert.equal(headers.Authorization, expected);
  assert.equal(headers['X-Auth-Key'], 'KEY123');
  assert.equal(headers['X-Auth-Date'], '1700000000');
  // No User-Agent: forbidden header in browser fetch.
  assert.equal(headers['User-Agent'], undefined);
});

test('sha1Hex matches node crypto', async () => {
  assert.equal(
    await sha1Hex('podcast'),
    createHash('sha1').update('podcast').digest('hex'),
  );
});

test('mapPodcastIndexFeed maps fields, categories object, funding object', () => {
  const show = mapPodcastIndexFeed({
    id: 738797,
    title: 'Security Now (Audio)',
    url: 'https://feeds.twit.tv/sn.xml',
    link: 'https://twit.tv/sn',
    description: '<p>Weekly <b>security</b> talk.</p>',
    author: 'Steve Gibson',
    image: 'https://example.com/sn.jpg',
    artwork: 'https://example.com/sn-art.jpg',
    itunesId: 79016499,
    language: 'en',
    categories: { 55: 'Technology', 59: 'News' },
    episodeCount: 1000,
    newestItemPublishTime: 1700000000,
    podcastGuid: 'guid-1',
    funding: { url: 'https://example.com/donate', message: 'Support us' },
    explicit: 0,
  });
  assert.equal(show.feedId, 738797);
  assert.equal(show.feedUrl, 'https://feeds.twit.tv/sn.xml');
  assert.equal(show.description, 'Weekly security talk.');
  assert.equal(show.image, 'https://example.com/sn.jpg');
  assert.equal(show.itunesId, 79016499);
  assert.deepEqual(show.categories, ['Technology', 'News']);
  assert.equal(show.episodeCount, 1000);
  assert.equal(show.newestEpisode, new Date(1700000000 * 1000).toISOString());
  assert.deepEqual(show.funding, { url: 'https://example.com/donate', message: 'Support us' });
  assert.equal(show.explicit, false);
});

test('mapPodcastIndexFeed is defensive: funding array, missing fields, explicit variants', () => {
  const show = mapPodcastIndexFeed({
    title: 'X',
    url: 'https://example.com/feed.xml',
    funding: [{}, { url: 'https://example.com/give' }],
    explicit: 'true',
  });
  assert.deepEqual(show.funding, { url: 'https://example.com/give', message: '' });
  assert.equal(show.explicit, true);
  assert.equal(show.itunesId, null);
  assert.deepEqual(show.categories, []);
  assert.equal(mapPodcastIndexFeed(null), null);
  assert.equal(mapPodcastIndexFeed({ title: 'Y' }).funding, null);
});

test('mapPodcastIndexEpisode maps fields and requires audio', () => {
  const show = { feedUrl: 'https://feeds.twit.tv/sn.xml', image: 'https://example.com/show.jpg' };
  const ep = mapPodcastIndexEpisode({
    id: 42,
    title: 'Episode 1',
    link: 'https://example.com/ep1',
    description: '<p>Notes</p>',
    datePublished: 1700000000,
    datePublishedPretty: 'November 14, 2023',
    duration: 3600,
    enclosureUrl: 'https://example.com/ep1.mp3',
    enclosureType: 'audio/mpeg',
    image: '',
    feedImage: 'https://example.com/feed.jpg',
    feedId: 738797,
    guid: 'ep-guid',
    episode: 1,
    persons: [{ name: 'Steve Gibson', role: 'host' }, { role: 'guest' }, 'junk'],
  }, show);
  assert.equal(ep.episodeId, 42);
  assert.equal(ep.feedUrl, show.feedUrl);
  assert.equal(ep.published, new Date(1700000000 * 1000).toISOString());
  assert.equal(ep.durationSec, 3600);
  assert.equal(ep.audioUrl, 'https://example.com/ep1.mp3');
  assert.equal(ep.audioType, 'audio/mpeg');
  assert.equal(ep.image, 'https://example.com/feed.jpg');
  assert.equal(ep.episodeNumber, 1);
  assert.deepEqual(ep.persons, [{ name: 'Steve Gibson', role: 'host', href: '', img: '' }]);
  assert.equal(mapPodcastIndexEpisode({ title: 'No audio' }, show), null);
});

function stubFetch(response, capture) {
  return async (url, options) => {
    capture.url = url;
    capture.options = options;
    return response;
  };
}

test('client search sends auth headers and correct URL, maps feeds', async () => {
  const capture = {};
  const client = createPodcastIndexClient({
    apiKey: 'KEY123',
    apiSecret: 'SECRET456',
    fetchImpl: stubFetch({
      ok: true,
      status: 200,
      json: async () => ({
        feeds: [
          { id: 1, title: 'A', url: 'https://example.com/a.xml' },
          { id: 2, title: 'No feed URL' },
        ],
      }),
    }, capture),
  });
  const shows = await client.searchByTerm('security now', 10);
  const url = new URL(capture.url);
  assert.equal(url.origin + url.pathname, 'https://api.podcastindex.org/api/1.0/search/byterm');
  assert.equal(url.searchParams.get('q'), 'security now');
  assert.equal(url.searchParams.get('max'), '10');
  assert.ok(url.searchParams.has('fulltext'));
  assert.equal(capture.options.headers['X-Auth-Key'], 'KEY123');
  assert.match(capture.options.headers['X-Auth-Date'], /^\d+$/);
  assert.match(capture.options.headers.Authorization, /^[0-9a-f]{40}$/);
  assert.equal(shows.length, 1);
  assert.equal(shows[0].feedUrl, 'https://example.com/a.xml');
});

test('client trending / byfeedurl / episodes hit the documented endpoints', async () => {
  const urls = [];
  const client = createPodcastIndexClient({
    apiKey: 'K',
    apiSecret: 'S',
    fetchImpl: async (url) => {
      urls.push(new URL(url));
      if (url.includes('/podcasts/trending')) return { ok: true, status: 200, json: async () => ({ feeds: [] }) };
      if (url.includes('/podcasts/byfeedurl')) {
        return { ok: true, status: 200, json: async () => ({ feed: { id: 9, title: 'T', url: 'https://example.com/f.xml' } }) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ items: [{ id: 5, title: 'E', enclosureUrl: 'https://example.com/e.mp3' }] }),
      };
    },
  });
  await client.trending(20);
  const show = await client.podcastByFeedUrl('https://example.com/f.xml');
  const episodes = await client.episodesByFeedUrl('https://example.com/f.xml', show);
  assert.equal(urls[0].pathname, '/api/1.0/podcasts/trending');
  assert.equal(urls[0].searchParams.get('lang'), 'en');
  assert.ok(Number(urls[0].searchParams.get('since')) > 0);
  assert.equal(urls[1].pathname, '/api/1.0/podcasts/byfeedurl');
  assert.equal(urls[1].searchParams.get('url'), 'https://example.com/f.xml');
  assert.equal(urls[2].pathname, '/api/1.0/episodes/byfeedurl');
  assert.equal(urls[2].searchParams.get('max'), '100');
  assert.equal(show.feedId, 9);
  assert.equal(episodes.length, 1);
  assert.equal(episodes[0].audioUrl, 'https://example.com/e.mp3');
});

test('client 401 error tells the user to check key/secret and device clock', async () => {
  const client = createPodcastIndexClient({
    apiKey: 'bad',
    apiSecret: 'bad',
    fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({}) }),
  });
  await assert.rejects(
    () => client.searchByTerm('x'),
    /HTTP 401.*Check the API key and secret.*clock/s,
  );
});
