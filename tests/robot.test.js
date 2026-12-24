// Tests for robot.js. Fixtures are trimmed from real Podcast Robot
// responses captured 2026-12-23 with Origin https://sc137.github.io
// (search_podcasts, get_podcast, get_episodes shapes).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mapRobotFeed, mapRobotEpisode, mapRobotLiveItem, dedupeLiveItems,
  isAutomatedTestStream, parseMcpBody, unwrapToolResult,
  createRobotClient, ROBOT_ENDPOINT,
} from '../robot.js';

const FEED = {
  feedId: 738797,
  podcastGuid: '74488637-5251-5e8b-9959-8e20347b1dba',
  title: 'Security Now (Audio)',
  author: 'TWiT',
  feedUrl: 'https://feeds.twit.tv/sn.xml',
  link: 'https://twit.tv/shows/security-now',
  description: 'Cybersecurity guru Steve Gibson joins Leo Laporte every Tuesday.',
  image: 'https://example.com/sn.jpg',
  language: 'en-US',
  medium: 'podcast',
  categories: ['Technology'],
  episodeCount: 20,
  lastUpdate: '2026-12-24T01:52:08Z',
  itunesId: 79016499,
  explicit: false,
  funding: { url: 'https://twit.tv/clubtwit', message: 'Become a Club TWiT member!' },
  hints: ['whats_new(feeds=[\'738797\'], since=\'7d\')'],
  open: { universal: 'https://podcastindexrobot.com/open/738797' },
};

const EPISODE = {
  episodeId: 65051126427,
  guid: 'TWiT-1636-1110-864124',
  title: 'Gemini Titanium - When Malware Warns You',
  feedId: 738797,
  podcastGuid: '74488637-5251-5e8b-9959-8e20347b1dba',
  feedUrl: 'https://feeds.twit.tv/sn.xml',
  feedItunesId: 79016499,
  published: '2026-12-23T01:28:46Z',
  durationSec: 9534,
  description: 'Google crashes back into the AI frontlines…',
  audioUrl: 'https://example.com/sn_1110.mp3',
  audioType: 'audio/mpeg',
  link: 'https://twit.tv/shows/security-now/episodes/1110',
  image: 'https://example.com/sn1110.jpg',
  episodeNumber: 1110,
  persons: [{ name: 'Steve Gibson', role: 'host', href: 'https://twit.tv/people/steve-gibson', img: '' }],
  open: { universal: 'https://podcastindexrobot.com/open/738797/65051126427' },
};

function jsonResponse(body, { status = 200, headers = {} } = {}) {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: (name) => headers[name] ?? headers[name.toLowerCase()] ?? null },
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  };
}

function toolResponse(payload) {
  return jsonResponse({
    jsonrpc: '2.0', id: 1,
    result: {
      content: [{ type: 'text', text: JSON.stringify(payload) }],
      isError: false,
      structuredContent: payload,
    },
  });
}

test('mapRobotFeed maps the captured get_podcast shape', () => {
  const show = mapRobotFeed(FEED);
  assert.equal(show.feedId, 738797);
  assert.equal(show.title, 'Security Now (Audio)');
  assert.equal(show.feedUrl, 'https://feeds.twit.tv/sn.xml');
  assert.equal(show.itunesId, 79016499);
  assert.deepEqual(show.categories, ['Technology']);
  assert.deepEqual(show.funding, { url: 'https://twit.tv/clubtwit', message: 'Become a Club TWiT member!' });
  assert.equal(show.explicit, false);
  assert.equal(mapRobotFeed(null), null);
  assert.equal(mapRobotFeed({ title: 'x' }).funding, null);
});

test('mapRobotEpisode maps the captured get_episodes shape', () => {
  const ep = mapRobotEpisode(EPISODE, { feedUrl: FEED.feedUrl, image: 'fallback.jpg' });
  assert.equal(ep.episodeId, 65051126427);
  assert.equal(ep.guid, 'TWiT-1636-1110-864124');
  assert.equal(ep.durationSec, 9534);
  assert.equal(ep.episodeNumber, 1110);
  assert.equal(ep.source, 'robot');
  assert.equal(ep.persons[0].name, 'Steve Gibson');
  assert.equal(mapRobotEpisode({ title: 'no audio' }, null), null);
  assert.equal(mapRobotEpisode(null, null), null);
});

test('parseMcpBody handles plain JSON and SSE framing', () => {
  assert.deepEqual(parseMcpBody('{"jsonrpc":"2.0","id":1,"result":{}}').id, 1);
  const sse = 'event: message\ndata: {"jsonrpc":"2.0","id":2,"result":{"ok":true}}\n\n';
  assert.equal(parseMcpBody(sse).result.ok, true);
  assert.throws(() => parseMcpBody(''), /Empty/);
  assert.throws(() => parseMcpBody('not json'), /Unparseable/);
});

test('unwrapToolResult prefers structuredContent and surfaces tool errors', () => {
  assert.deepEqual(
    unwrapToolResult({ result: { structuredContent: { count: 1 }, content: [{ text: '{"count":9}' }] } }),
    { count: 1 },
  );
  assert.deepEqual(
    unwrapToolResult({ result: { content: [{ text: '{"count":2}' }] } }),
    { count: 2 },
  );
  assert.throws(
    () => unwrapToolResult({ result: { structuredContent: { error: 'not in index', kind: 'input' } } }),
    (e) => e.kind === 'input' && /not in index/.test(e.message),
  );
  assert.throws(
    () => unwrapToolResult({ error: { code: -32000, message: 'does not accept browser requests from this origin' } }),
    (e) => e.kind === 'origin',
  );
});

test('client sends stateless tools/call with MCP headers and prefs', async () => {
  const calls = [];
  const client = createRobotClient({
    throttleMs: 0,
    prefs: () => ({ topics: ['technology'], follows: ['738797'] }),
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return toolResponse({ count: 1, feeds: [FEED] });
    },
  });
  const shows = await client.search('Security Now', 5);
  assert.equal(shows[0].title, 'Security Now (Audio)');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, ROBOT_ENDPOINT);
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers.Accept, 'application/json, text/event-stream');
  assert.equal(calls[0].init.headers['MCP-Protocol-Version'], '2025-03-26');
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.method, 'tools/call');
  assert.equal(body.params.name, 'search_podcasts');
  assert.deepEqual(body.params.arguments, {
    query: 'Security Now', mode: 'term', max_results: 5,
    prefs: { topics: ['technology'], follows: ['738797'] },
  });
});

test('client coerces numeric prefs follows to strings (Robot empties otherwise)', async () => {
  let sent;
  const client = createRobotClient({
    throttleMs: 0,
    prefs: () => ({ topics: ['technology'], follows: [738797, 'https://feeds.twit.tv/sn.xml', null] }),
    fetchImpl: async (url, init) => {
      sent = JSON.parse(init.body);
      return toolResponse({ count: 0, live: [] });
    },
  });
  await client.liveNow(20);
  assert.deepEqual(sent.params.arguments.prefs.follows, ['738797', 'https://feeds.twit.tv/sn.xml']);
});

test('client episodes uses full_text and maps episodes', async () => {
  let sent;
  const client = createRobotClient({
    throttleMs: 0,
    fetchImpl: async (url, init) => {
      sent = JSON.parse(init.body);
      return toolResponse({ count: 1, episodes: [EPISODE] });
    },
  });
  const eps = await client.episodes(738797, { feedUrl: FEED.feedUrl }, 100);
  assert.equal(sent.params.name, 'get_episodes');
  assert.deepEqual(sent.params.arguments, { feed: '738797', max_results: 100, full_text: true });
  assert.equal(eps[0].audioUrl, 'https://example.com/sn_1110.mp3');
});

test('client echoes Mcp-Session-Id if the server ever issues one', async () => {
  const seen = [];
  const client = createRobotClient({
    throttleMs: 0,
    fetchImpl: async (url, init) => {
      seen.push(init.headers['Mcp-Session-Id'] || null);
      return jsonResponse(
        { jsonrpc: '2.0', id: 1, result: { structuredContent: { count: 0, feeds: [] } } },
        { headers: { 'Mcp-Session-Id': 'sess-123' } },
      );
    },
  });
  await client.trending(3);
  await client.trending(3);
  assert.deepEqual(seen, [null, 'sess-123']);
});

test('client initializes and retries once when a session is demanded', async () => {
  const methods = [];
  let first = true;
  const client = createRobotClient({
    throttleMs: 0,
    fetchImpl: async (url, init) => {
      const body = JSON.parse(init.body);
      methods.push(body.method);
      if (body.method === 'tools/call' && first) {
        first = false;
        return jsonResponse('session not initialized', { status: 400 });
      }
      if (body.method === 'initialize') {
        return jsonResponse({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-03-26' } });
      }
      if (body.method === 'notifications/initialized') return jsonResponse('', { status: 202 });
      return toolResponse({ count: 0, feeds: [] });
    },
  });
  await client.trending(3);
  assert.deepEqual(methods, ['tools/call', 'initialize', 'notifications/initialized', 'tools/call']);
});

test('403 origin rejection latches blocked and fails fast afterwards', async () => {
  let fetches = 0;
  const client = createRobotClient({
    throttleMs: 0,
    fetchImpl: async () => {
      fetches += 1;
      return jsonResponse({
        jsonrpc: '2.0', id: null,
        error: { code: -32000, message: 'Podcast Robot does not accept browser requests from https://example.com. Web apps must be on its allowed-origins list.' },
      }, { status: 403 });
    },
  });
  await assert.rejects(client.search('x'), (e) => e.kind === 'origin');
  assert.equal(client.blocked, true);
  await assert.rejects(client.trending(3), (e) => e.kind === 'origin');
  assert.equal(fetches, 1);
});

test('client parses SSE-framed tool responses', async () => {
  const payload = { count: 1, feeds: [FEED] };
  const sse = `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: 1, result: { structuredContent: payload } })}\n\n`;
  const client = createRobotClient({
    throttleMs: 0,
    fetchImpl: async () => jsonResponse(sse),
  });
  const shows = await client.trending(3);
  assert.equal(shows[0].feedId, 738797);
});

test('client times out via AbortController', async () => {
  const client = createRobotClient({
    throttleMs: 0,
    timeoutMs: 10,
    fetchImpl: (url, init) => new Promise((resolve, reject) => {
      init.signal.addEventListener('abort', () => {
        const e = new Error('aborted');
        e.name = 'AbortError';
        reject(e);
      });
    }),
  });
  await assert.rejects(client.search('x'), (e) => e.kind === 'timeout');
});

// Trimmed from a real live_now response captured 2026-12-24 with
// Origin https://sc137.github.io: { count, live: [...], hints }.
const LIVE_HLS = {
  episodeId: 1676801,
  guid: 'live-BlhnbLMndcn3NDvc',
  title: 'CANDLELIGHT SERVICE',
  feedId: 1107427,
  feedTitle: 'Weekend Message',
  feedItunesId: 1115309200,
  published: '2026-12-24T08:35:45Z',
  audioUrl: 'https://live.example.com/live/abc/index.m3u8',
  audioType: 'application/x-mpegURL',
  image: 'https://example.com/live.jpg',
  open: {
    universal: 'https://podcastindexrobot.com/open/1107427/1676801',
    podcastindex: 'https://podcastindex.org/podcast/1107427',
  },
};
const LIVE_MP3 = {
  episodeId: 1676572,
  guid: 'homegrownhits-165',
  title: 'Homegrown Hits Episode 165',
  feedId: 6611624,
  feedTitle: 'Homegrown Hits',
  published: '2026-12-24T05:49:46Z',
  audioUrl: 'https://stream.example.com/listen/stream.mp3',
  audioType: 'audio/mpeg',
  image: 'https://example.com/hgh.jpg',
  open: { universal: 'https://podcastindexrobot.com/open/6611624/1676572' },
};

test('mapRobotLiveItem maps the captured live_now shape', () => {
  const item = mapRobotLiveItem(LIVE_HLS);
  assert.equal(item.live, true);
  assert.equal(item.title, 'CANDLELIGHT SERVICE');
  assert.equal(item.feedTitle, 'Weekend Message');
  assert.equal(item.feedId, 1107427);
  assert.equal(item.itunesId, 1115309200);
  assert.equal(item.audioType, 'application/x-mpegURL');
  assert.equal(item.start, '2026-12-24T08:35:45Z');
  assert.equal(item.durationSec, null);
  assert.equal(item.openUrl, 'https://podcastindexrobot.com/open/1107427/1676801');
  assert.equal(mapRobotLiveItem(LIVE_MP3).itunesId, null);
  assert.equal(mapRobotLiveItem({ title: 'no stream' }), null);
  assert.equal(mapRobotLiveItem(null), null);
});

test('client liveNow calls live_now with max_results and maps items', async () => {
  let sent;
  const client = createRobotClient({
    throttleMs: 0,
    fetchImpl: async (url, init) => {
      sent = JSON.parse(init.body);
      return toolResponse({ count: 2, live: [LIVE_HLS, LIVE_MP3, { title: 'no stream' }], hints: [] });
    },
  });
  const items = await client.liveNow(20);
  assert.equal(sent.params.name, 'live_now');
  assert.deepEqual(sent.params.arguments, { max_results: 20 });
  assert.equal(items.length, 2);
  assert.equal(items[0].audioType, 'application/x-mpegURL');
  assert.equal(items[1].audioType, 'audio/mpeg');
});

test('dedupeLiveItems collapses repeats, keeps first and order', () => {
  const base = { episodeId: 1, guid: 'g1', feedId: 10, title: 'Show A Live', feedTitle: 'Show A', audioUrl: 'https://x/a.mp3' };
  const items = [
    base,
    { ...base }, // exact dupe
    { ...base, episodeId: 2, guid: 'g2' }, // same feedId/title/audio (probed pattern)
    { episodeId: 3, guid: 'g3', feedId: 11, title: 'Show A Live', feedTitle: 'Show A', audioUrl: 'https://x/other.mp3' }, // same title+feed, different feedId
    { episodeId: 4, guid: 'g4', feedId: 12, title: 'Different', feedTitle: 'Show B', audioUrl: 'https://x/a.mp3' }, // same stream URL
    { episodeId: 5, guid: 'g5', feedId: 13, title: 'Show C Live', feedTitle: 'Show C', audioUrl: 'https://x/c.mp3' },
    { episodeId: 6, guid: 'g6', feedId: 14, title: '  show c   live ', feedTitle: 'SHOW C', audioUrl: 'https://x/c2.mp3' }, // normalized title+feed
  ];
  const out = dedupeLiveItems(items);
  assert.deepEqual(out.map((i) => i.episodeId), [1, 5]);
  assert.deepEqual(dedupeLiveItems([]), []);
  assert.deepEqual(dedupeLiveItems(null), []);
});

test('isAutomatedTestStream filters narrow test patterns only', () => {
  // Probed 2026-12-24 automated test stream.
  assert.equal(isAutomatedTestStream({
    title: 'Automatic test: live garden show',
    feedTitle: 'Testing the Podhome App',
    audioUrl: 'http://stream.podhome.fm/linux-prerecorded-test',
  }), true);
  assert.equal(isAutomatedTestStream({ title: 'Automatic test: anything', feedTitle: 'Other', audioUrl: 'https://x/s' }), true);
  assert.equal(isAutomatedTestStream({ title: 'Hello', feedTitle: 'Testing the Podhome App', audioUrl: 'https://x/s' }), true);
  // Legit shows/episodes mentioning testing are kept.
  assert.equal(isAutomatedTestStream({ title: 'Testing the new iPhone camera', feedTitle: 'Tech Show', audioUrl: 'https://x/s' }), false);
  assert.equal(isAutomatedTestStream({ title: 'The Test Kitchen Live', feedTitle: 'Cooking', audioUrl: 'https://x/s' }), false);
  assert.equal(isAutomatedTestStream({ title: 'Latest test results', feedTitle: 'Science Weekly', audioUrl: 'https://x/s' }), false);
  assert.equal(isAutomatedTestStream(null), false);
});
