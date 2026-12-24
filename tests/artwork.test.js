import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { upgradeArtworkUrl, pickArtwork } from '../util.js';

const app = fs.readFileSync(new URL('../app.js', import.meta.url), 'utf8');

test('http artwork upgrades to https for CSP img-src', () => {
  assert.equal(
    upgradeArtworkUrl('http://twit.cachefly.net/coverart/sn/sn144audio.jpg'),
    'https://twit.cachefly.net/coverart/sn/sn144audio.jpg',
  );
  assert.equal(upgradeArtworkUrl('https://example.com/a.jpg'), 'https://example.com/a.jpg');
  assert.equal(upgradeArtworkUrl(''), '');
  assert.equal(upgradeArtworkUrl(null), '');
  assert.equal(upgradeArtworkUrl('icon.svg'), 'icon.svg');
});

test('pickArtwork takes first usable candidate, upgraded', () => {
  assert.equal(pickArtwork('', null, 'http://x.test/a.jpg'), 'https://x.test/a.jpg');
  assert.equal(pickArtwork('https://x.test/ep.jpg', 'https://x.test/show.jpg'), 'https://x.test/ep.jpg');
  assert.equal(pickArtwork('', undefined), '');
});

test('loadShow persists show metadata to subscription on every path', () => {
  assert.match(app, /function persistShowMetadata\(merged, feedUrl, \{ deferSave = false \} = \{\}\)/);
  const calls = app.match(/persistShowMetadata\(merged, feedUrl\);/g) || [];
  assert.ok(calls.length >= 4, `expected >=4 persist calls, got ${calls.length}`);
});

test('episode artwork falls back ep -> show -> subscription record', () => {
  assert.match(app, /function episodeArtwork\(ep, show\)/);
  assert.match(app, /pickArtwork\(ep\?\.image, show\?\.image, sub\?\.image\)/);
  assert.match(app, /const art = episodeArtwork\(ep, show\);/);
});

test('refreshLatest backfills latest episode image from show', () => {
  assert.match(app, /if \(!latest\.image && data\.show\?\.image\) latest\.image = data\.show\.image;/);
});

test('hscroll clears floated heading buttons (live carousel width)', () => {
  const css = fs.readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.hscroll \{[^}]*clear: both;/);
});
