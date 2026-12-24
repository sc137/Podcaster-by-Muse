import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatTime, formatDuration, parseTimecode, splitTimecodes, formatBytes, isHlsStream } from '../util.js';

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
