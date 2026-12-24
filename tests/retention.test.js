import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  normalizeDownloadRetention,
  normalizeShowDownloadRetention,
  normalizeShowDownloadRetentionMap,
  effectiveDownloadRetention,
  afterFinishingDecision,
  selectKeepLatestPrune,
} from '../util.js';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

test('retention values validate, unknown falls back to off / use-global', () => {
  assert.equal(normalizeDownloadRetention('off'), 'off');
  assert.equal(normalizeDownloadRetention('after-finishing'), 'after-finishing');
  assert.equal(normalizeDownloadRetention('keep-latest'), 'keep-latest');
  assert.equal(normalizeDownloadRetention('keep-all'), 'off'); // per-show only
  assert.equal(normalizeDownloadRetention('nonsense'), 'off');
  assert.equal(normalizeDownloadRetention(undefined), 'off');
  assert.equal(normalizeShowDownloadRetention('global'), 'global');
  assert.equal(normalizeShowDownloadRetention('keep-all'), 'keep-all');
  assert.equal(normalizeShowDownloadRetention('off'), 'global'); // not a per-show value
  assert.equal(normalizeShowDownloadRetention(null), 'global');
});

test('per-show retention map drops global/invalid/empty entries', () => {
  assert.deepEqual(normalizeShowDownloadRetentionMap({
    'https://a.example/feed': 'keep-all',
    'https://b.example/feed': 'global',
    'https://c.example/feed': 'bogus',
    '': 'keep-latest',
    ' https://d.example/feed ': 'after-finishing',
  }), {
    'https://a.example/feed': 'keep-all',
    'https://d.example/feed': 'after-finishing',
  });
  assert.deepEqual(normalizeShowDownloadRetentionMap(null), {});
  assert.deepEqual(normalizeShowDownloadRetentionMap(['keep-all']), {});
});

test('effective retention: per-show override wins over global', () => {
  const globals = ['off', 'after-finishing', 'keep-latest'];
  for (const globalValue of globals) {
    assert.equal(effectiveDownloadRetention(globalValue, 'global'), globalValue);
    assert.equal(effectiveDownloadRetention(globalValue, undefined), globalValue);
    assert.equal(effectiveDownloadRetention(globalValue, 'keep-all'), 'keep-all');
    assert.equal(effectiveDownloadRetention(globalValue, 'after-finishing'), 'after-finishing');
    assert.equal(effectiveDownloadRetention(globalValue, 'keep-latest'), 'keep-latest');
  }
  assert.equal(effectiveDownloadRetention('bogus', 'bogus'), 'off');
});

test('after-finishing decision: delete, defer while loaded, keep otherwise', () => {
  const base = { key: 'ep1', currentKey: 'other' };
  assert.equal(afterFinishingDecision({ ...base, globalValue: 'after-finishing', showValue: 'global' }), 'delete');
  assert.equal(afterFinishingDecision({ ...base, globalValue: 'off', showValue: 'after-finishing' }), 'delete');
  assert.equal(afterFinishingDecision({ ...base, globalValue: 'after-finishing', showValue: 'keep-all' }), 'keep');
  assert.equal(afterFinishingDecision({ ...base, globalValue: 'keep-latest', showValue: 'global' }), 'keep');
  assert.equal(afterFinishingDecision({ ...base, globalValue: 'off', showValue: 'global' }), 'keep');
  // Currently loaded episode is never deleted, only deferred.
  assert.equal(afterFinishingDecision({
    globalValue: 'after-finishing', showValue: 'global', key: 'ep1', currentKey: 'ep1',
  }), 'defer');
  assert.equal(afterFinishingDecision({ globalValue: 'after-finishing', key: '' }), 'keep');
});

const dl = (key, feedKey, published, downloadedAt = published) =>
  ({ key, feedKey, published, downloadedAt });

test('keep-latest keeps newest by published date per show', () => {
  const downloads = [
    dl('a1', 'feed-a', '2026-12-01T00:00:00Z'),
    dl('a3', 'feed-a', '2026-12-20T00:00:00Z'),
    dl('a2', 'feed-a', '2026-12-10T00:00:00Z'),
    dl('b1', 'feed-b', '2026-12-05T00:00:00Z'),
  ];
  assert.deepEqual(
    selectKeepLatestPrune(downloads, { retentionForFeed: () => 'keep-latest' }).sort(),
    ['a1', 'a2'],
  );
});

test('keep-latest exempts keep-all / after-finishing / off shows', () => {
  const downloads = [
    dl('a1', 'feed-a', '2026-12-01T00:00:00Z'),
    dl('a2', 'feed-a', '2026-12-20T00:00:00Z'),
    dl('b1', 'feed-b', '2026-12-01T00:00:00Z'),
    dl('b2', 'feed-b', '2026-12-20T00:00:00Z'),
    dl('c1', 'feed-c', '2026-12-01T00:00:00Z'),
    dl('c2', 'feed-c', '2026-12-20T00:00:00Z'),
  ];
  const policies = { 'feed-a': 'keep-all', 'feed-b': 'after-finishing', 'feed-c': 'keep-latest' };
  assert.deepEqual(
    selectKeepLatestPrune(downloads, { retentionForFeed: (f) => policies[f] }),
    ['c1'],
  );
  assert.deepEqual(selectKeepLatestPrune(downloads, { retentionForFeed: () => 'off' }), []);
});

test('keep-latest never deletes the currently loaded episode', () => {
  const downloads = [
    dl('old-current', 'feed-a', '2026-12-01T00:00:00Z'),
    dl('mid', 'feed-a', '2026-12-10T00:00:00Z'),
    dl('newest', 'feed-a', '2026-12-20T00:00:00Z'),
  ];
  // Newest survives as latest, loaded older episode is protected,
  // only the unprotected middle download is pruned.
  assert.deepEqual(
    selectKeepLatestPrune(downloads, {
      currentKey: 'old-current',
      retentionForFeed: () => 'keep-latest',
    }),
    ['mid'],
  );
});

test('keep-latest tie-breaks by download time and tolerates bad dates', () => {
  const downloads = [
    dl('x1', 'feed-a', 'not-a-date', '2026-12-01T00:00:00Z'),
    dl('x2', 'feed-a', '', '2026-12-20T00:00:00Z'),
    { key: 'orphan', published: '2026-12-20T00:00:00Z' }, // no feedKey: ignored
  ];
  assert.deepEqual(
    selectKeepLatestPrune(downloads, { retentionForFeed: () => 'keep-latest' }),
    ['x1'],
  );
  assert.deepEqual(selectKeepLatestPrune(null, { retentionForFeed: () => 'keep-latest' }), []);
});

test('retention UI, persistence, backup, and erase wiring', () => {
  const app = read('app.js');
  const html = read('index.html');
  // Global setting in Settings, default off.
  assert.match(app, /downloadRetention: 'off'/);
  assert.match(app, /id="downloadRetentionInput"/);
  assert.match(app, /Delete downloads/);
  assert.match(app, /Keep only latest per show/);
  // Per-show override in both Show Settings disclosures.
  assert.match(app, /data-retention-select/);
  assert.match(app, /Downloads for this show/);
  assert.match(html, /id="sheetRetention"/);
  assert.match(html, /<summary>Show Settings<\/summary>/);
  // Persisted per feed, in JSON backup, cleared by erase-all.
  assert.match(app, /LS\.get\('showDownloadRetention'/);
  assert.match(app, /showDownloadRetention,/); // backup export
  assert.match(app, /backup\.showDownloadRetention/);
  assert.match(app, /showDownloadRetention = \{\}/); // erase all
  // Grace period, undo/unplayed cancellation, deferred loaded episode.
  assert.match(app, /RETENTION_GRACE_MS = 10 \* 1000/);
  assert.match(app, /scheduleRetentionDelete\(key\)/);
  assert.match(app, /cancelRetentionDelete\(key\)/);
  assert.match(app, /processDeferredRetentionDeletes\(\)/);
  // Keep-latest prunes on download completion and on selection.
  assert.match(app, /pruneKeepLatestDownloads\(show\?\.feedUrl/);
  assert.match(app, /setGlobalDownloadRetention/);
  assert.match(app, /setShowDownloadRetention/);
});
