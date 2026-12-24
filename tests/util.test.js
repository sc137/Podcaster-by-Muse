import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatTime, formatDuration, parseTimecode, splitTimecodes, formatBytes, isHlsStream, clampTrimDb, trimToVolume, formatTrimDb, liveItemsSignature, shouldDeferLiveRefresh, refreshOutcome, normalizeChapters, previousChapterTarget, nextChapterTarget } from '../util.js';

test('formatTime / formatDuration', () => {
  assert.equal(formatTime(0), '0:00');
  assert.equal(formatTime(65), '1:05');
  assert.equal(formatTime(3723), '1:02:03');
  assert.equal(formatDuration(3723), '1h 2m');
  assert.equal(formatDuration(2700), '45m');
  assert.equal(formatDuration(0), '');
});

test('parseTimecode', () => {
  assert.equal(parseTimecode('1:02:03'), 3723);
  assert.equal(parseTimecode('02:03'), 123);
  assert.equal(parseTimecode('90'), 90);
  assert.ok(Number.isNaN(parseTimecode('nope')));
});

test('splitTimecodes finds seek points and leaves other text alone', () => {
  const segs = splitTimecodes('Intro 00:00 then topic at 12:34 and deep dive 1:02:03. Recorded 2026-12-23.');
  const codes = segs.filter((s) => s.seconds !== undefined);
  assert.deepEqual(codes.map((c) => [c.text, c.seconds]), [
    ['00:00', 0],
    ['12:34', 754],
    ['1:02:03', 3723],
  ]);
  assert.equal(segs.map((s) => s.text).join(''), 'Intro 00:00 then topic at 12:34 and deep dive 1:02:03. Recorded 2026-12-23.');
});

test('splitTimecodes does not match inside longer colon runs', () => {
  const segs = splitTimecodes('ratio 1:2:3:4 end');
  assert.equal(segs.filter((s) => s.seconds !== undefined).length, 0);
});

test('formatBytes', () => {
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(1536), '1.5 KB');
  assert.equal(formatBytes(50 * 1024 * 1024), '50 MB');
});

test('isHlsStream detects HLS by type and by .m3u8 path', () => {
  assert.equal(isHlsStream('https://example.com/live/index.m3u8', 'application/x-mpegURL'), true);
  assert.equal(isHlsStream('https://example.com/stream', 'application/vnd.apple.mpegurl'), true);
  assert.equal(isHlsStream('https://example.com/live.m3u8?token=abc', ''), true);
  assert.equal(isHlsStream('https://example.com/live.m3u8', 'application/octet-stream'), true);
  assert.equal(isHlsStream('https://example.com/stream.mp3', 'audio/mpeg'), false);
  assert.equal(isHlsStream('https://example.com/stream', 'audio/mpeg'), false);
  assert.equal(isHlsStream('', ''), false);
  assert.equal(isHlsStream(null, null), false);
});

test('trimToVolume reserves 6 dB of headroom for boost', () => {
  const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);
  close(trimToVolume(0), 10 ** (-6 / 20)); // ≈ 0.501 baseline at 0 dB
  close(trimToVolume(6), 1); // full boost reaches full element volume
  close(trimToVolume(-6), 10 ** (-12 / 20)); // ≈ 0.251
  close(trimToVolume(3), 10 ** (-3 / 20));
  // Each +1 dB step is a constant ratio (no saturation inside the range).
  close(trimToVolume(4) / trimToVolume(3), 10 ** (1 / 20));
});

test('trim clamps beyond ±6 dB and tolerates junk', () => {
  assert.equal(clampTrimDb(20), 6);
  assert.equal(clampTrimDb(-20), -6);
  assert.equal(clampTrimDb('nope'), 0);
  assert.equal(clampTrimDb(undefined), 0);
  assert.equal(trimToVolume(99), 1);
  assert.equal(trimToVolume(-99), trimToVolume(-6));
  assert.equal(trimToVolume(Number.NaN), trimToVolume(0));
});

test('formatTrimDb labels', () => {
  assert.equal(formatTrimDb(3), '+3 dB');
  assert.equal(formatTrimDb(0), '0 dB');
  assert.equal(formatTrimDb(-5), '-5 dB');
  assert.equal(formatTrimDb(99), '+6 dB');
});

test('liveItemsSignature tracks identity and order, ignores other fields', () => {
  const a = [
    { episodeId: 1, feedId: 10, title: 'One', published: '2026-12-24T00:00:00Z' },
    { episodeId: 2, feedId: 20, title: 'Two' },
  ];
  const same = [
    { episodeId: 1, feedId: 10, title: 'One', published: '2026-12-24T01:00:00Z' },
    { episodeId: 2, feedId: 20, title: 'Two' },
  ];
  assert.equal(liveItemsSignature(a), liveItemsSignature(same));
  assert.notEqual(liveItemsSignature(a), liveItemsSignature([...a].reverse()));
  assert.notEqual(liveItemsSignature(a), liveItemsSignature(a.slice(1)));
  assert.notEqual(liveItemsSignature(a),
    liveItemsSignature([{ episodeId: 1, feedId: 10, title: 'Renamed' }, a[1]]));
  assert.equal(liveItemsSignature([]), '');
  assert.equal(liveItemsSignature(null), '');
  assert.equal(liveItemsSignature(undefined), '');
});

test('shouldDeferLiveRefresh waits out the quiet window after interaction', () => {
  const now = 1_000_000;
  assert.equal(shouldDeferLiveRefresh(now - 5_000, now), true);
  assert.equal(shouldDeferLiveRefresh(now - 29_999, now), true);
  assert.equal(shouldDeferLiveRefresh(now - 30_000, now), false);
  assert.equal(shouldDeferLiveRefresh(now - 120_000, now), false);
  assert.equal(shouldDeferLiveRefresh(0, now), false);
  assert.equal(shouldDeferLiveRefresh(Number.NaN, now), false);
  assert.equal(shouldDeferLiveRefresh(now - 5_000, now, 1_000), false);
});

test('refreshOutcome classifies success, partial, and total failure', () => {
  assert.equal(refreshOutcome(4, 0), 'success');
  assert.equal(refreshOutcome(4, 1), 'partial');
  assert.equal(refreshOutcome(4, 4), 'error');
  assert.equal(refreshOutcome(1, 1), 'error');
  assert.equal(refreshOutcome(0, 0), 'error');
  assert.equal(refreshOutcome(undefined, undefined), 'error');
});

test('normalizeChapters sorts, dedupes, and drops invalid entries', () => {
  const chapters = normalizeChapters([
    { startTime: 120, title: 'Second' },
    { start: 0, title: 'Intro' },
    { startTime: 120, title: 'Duplicate' },
    { startTime: -5, title: 'Negative' },
    { startTime: 'nope', title: 'Invalid' },
    null,
    { startTime: 60 },
  ]);
  assert.deepEqual(chapters.map((c) => [c.start, c.title]), [
    [0, 'Intro'],
    [60, '1:00'],
    [120, 'Second'],
  ]);
  assert.deepEqual(normalizeChapters(null), []);
  assert.deepEqual(normalizeChapters('nope'), []);
});

test('previousChapterTarget restarts current chapter after 3 seconds, else goes back', () => {
  const chapters = [
    { startTime: 300, title: 'Third' },
    { startTime: 0, title: 'Intro' },
    { startTime: 120, title: 'Second' },
  ];
  assert.equal(previousChapterTarget(chapters, 200).title, 'Second');
  assert.equal(previousChapterTarget(chapters, 123.1).title, 'Second');
  assert.equal(previousChapterTarget(chapters, 123).title, 'Intro');
  assert.equal(previousChapterTarget(chapters, 120).title, 'Intro');
  assert.equal(previousChapterTarget(chapters, 2).title, 'Intro');
  assert.equal(previousChapterTarget(chapters, 0).start, 0);
  assert.equal(previousChapterTarget([], 10), null);
  assert.equal(previousChapterTarget(null, 10), null);
});

test('previousChapterTarget before a late first chapter goes to episode start', () => {
  const chapters = [{ startTime: 60, title: 'Intro' }, { startTime: 120, title: 'Main' }];
  assert.deepEqual(previousChapterTarget(chapters, 30), { start: 0, title: '', url: '', img: '' });
  assert.equal(previousChapterTarget(chapters, 61).start, 0);
  assert.equal(previousChapterTarget(chapters, 90).title, 'Intro');
});

test('nextChapterTarget finds the following chapter and stops at the last', () => {
  const chapters = [
    { startTime: 0, title: 'Intro' },
    { startTime: 120, title: 'Second' },
    { startTime: 300, title: 'Third' },
  ];
  assert.equal(nextChapterTarget(chapters, 0).title, 'Second');
  assert.equal(nextChapterTarget(chapters, 119).title, 'Second');
  assert.equal(nextChapterTarget(chapters, 120).title, 'Third');
  assert.equal(nextChapterTarget(chapters, 300), null);
  assert.equal(nextChapterTarget(chapters, 9999), null);
  assert.equal(nextChapterTarget([], 0), null);
  assert.equal(nextChapterTarget([{ startTime: 60, title: 'Intro' }], 0).title, 'Intro');
});
