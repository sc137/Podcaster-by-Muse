import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
const app = readFileSync(new URL('../app.js', import.meta.url), 'utf8');

test('per-show trim is in a collapsed Show Settings disclosure in the player', () => {
  assert.match(html, /<details class="trim-disclosure sheet-settings"/);
  assert.match(html, /<summary>Show Settings<\/summary>/);
  assert.doesNotMatch(html, /sheetTrimSummary|Show Settings · volume/);
  assert.doesNotMatch(html, /<label for="sheetTrim">Show volume<\/label>/);
  // Master volume stays visible outside the disclosure.
  assert.match(html, /<div id="volumeWrap" class="volume-control">/);
  assert.match(html, /<label for="volume">Volume<\/label>/);
  assert.match(html, /<output id="volumeValue" for="volume">100%<\/output>/);
  assert.ok(html.indexOf('id="volumeWrap"') < html.indexOf('sheet-settings'));
});

test('show-page disclosure uses the same Show Settings label', () => {
  assert.match(app, /<summary>Show Settings<\/summary>/);
  assert.doesNotMatch(app, /data-trim-summary-value|Show Settings · volume|<summary>Show volume/);
});

test('transport controls are larger and wider', () => {
  assert.match(css, /\.playbtn\.huge \{ width: 88px; height: 88px;/);
  assert.match(css, /\.skipbtn \{[^}]*max-width: 104px;[^}]*min-height: 56px;/s);
  assert.match(css, /\.mini \.playbtn \{ width: 54px; height: 54px;/);
});

test('transport row is a symmetric grid so play stays centered', () => {
  assert.match(css, /\.controls \{\s*display: grid; grid-template-columns: 44px 1fr auto 1fr 44px;/);
  assert.match(css, /\.controls #backBtn2 \{ justify-self: end; \}/);
  assert.match(css, /\.controls #fwdBtn2 \{ justify-self: start; \}/);
  assert.match(css, /\.controls \.iconbtn\.big \{[^}]*width: 44px; height: 44px;/s);
});


test('master volume is a wide fader slider with a large cap thumb', () => {
  assert.match(html, /<input id="volume" class="fader-slider volume-slider" type="range"/);
  assert.match(html, /aria-valuetext="100 percent"/);
  assert.match(css, /\.volume-control \{\s*flex: 1 0 100%; width: 100%; max-width: 520px;/);
  assert.match(css, /input\.fader-slider, input\.seek-slider \{[^}]*--slider-track-size: 10px;[^}]*--slider-thumb-inline: 30px;[^}]*--slider-thumb-block: 38px;[^}]*block-size: 48px;/s);
  assert.match(css, /input\.fader-slider::-webkit-slider-thumb/);
  assert.match(css, /margin-block-start: calc\(\(var\(--slider-track-size\) - var\(--slider-thumb-block\)\) \/ 2\)/);
  assert.match(css, /input\.fader-slider::-moz-range-thumb/);
  assert.match(css, /input\.fader-slider::-moz-range-progress/);
  assert.match(css, /input\.fader-slider:focus-visible/);
  assert.match(app, /function syncSliderProgress\(slider\)/);
  assert.match(app, /slider\.style\.setProperty\('--slider-progress'/);
  assert.match(app, /function syncVolumeUi\(\)/);
  assert.match(app, /setAttribute\('aria-valuetext', `\$\{pct\} percent`\)/);
});

test('trim uses the fader styling and seek keeps a slimmer larger thumb', () => {
  assert.match(html, /<input id="sheetTrim" class="fader-slider trim-slider"/);
  assert.match(app, /<input id="showTrim" class="fader-slider trim-slider"/);
  assert.match(css, /input\.trim-slider \{\s*--slider-thumb-inline: 28px;\s*--slider-thumb-block: 36px;/);
  assert.match(css, /\.trimrow \.trim-slider \{ order: 2; flex: 1 0 100%; \}/);
  assert.match(html, /<input id="seek" class="seek-slider"/);
  assert.match(css, /input\.seek-slider \{\s*--slider-track-size: 8px;\s*--slider-thumb-inline: 24px;\s*--slider-thumb-block: 30px;[^}]*block-size: 44px;/s);
  assert.match(app, /seek\.style\.setProperty\('--seek-buffered'/);
});

test('prev/next navigate chapters when present, else restart/queue', () => {
  assert.match(html, /id="prevBtn"[^>]*aria-label="Restart episode"/);
  assert.match(app, /function loadChaptersForEpisode\(ep\)/);
  assert.match(app, /loadChaptersForEpisode\(current\.ep\)/);
  assert.match(app, /previousChapterTarget\(chaptersForCurrent\(\), audio\.currentTime \|\| 0\)/);
  assert.match(app, /nextChapterTarget\(chapters, audio\.currentTime \|\| 0\)/);
  assert.match(app, /toast\('Last chapter'\)/);
  assert.match(app, /hasChapters \? 'Previous chapter' : 'Restart episode'/);
  assert.match(app, /hasChapters \? 'Next chapter' : 'Next in queue'/);
  assert.match(app, /\$\('#nextBtn'\)\.addEventListener\('click', playNext\)/);
  assert.match(app, /\$\('#prevBtn'\)\.addEventListener\('click', playPrevious\)/);
  // Media Session: car-skip on keeps timed skips; off mirrors ⏮/⏭.
  assert.match(app, /previoustrack: \(\) => \(settings\.carSkip \? seekBy\(-settings\.skipBack\) : playPrevious\(\)\)/);
  assert.match(app, /nexttrack: \(\) => \(settings\.carSkip \? seekBy\(settings\.skipForward\) : playNext\(\)\)/);
  // Chapters file fetched directly, never with credentials/referrer.
  assert.match(app, /fetch\(url, \{ credentials: 'omit', referrerPolicy: 'no-referrer' \}\)/);
});

test('transport icons are inline SVG, not emoji-prone glyphs', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const app = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
  assert.doesNotMatch(html, /&#9198;|&#9197;|&#9881;/);
  assert.match(html, /id="prevBtn"[^>]*>\s*<svg class="transport-icon"/);
  assert.match(html, /id="nextBtn"[^>]*>\s*<svg class="transport-icon"/);
  assert.match(html, /id="playBtn"[^>]*>\s*<svg class="play-icon"/);
  assert.match(app, /PAUSE_ICON/);
  assert.doesNotMatch(app, /⬇/);
});

test('player sheet locks page scroll while open', () => {
  const app = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
  assert.match(app, /classList\.toggle\('sheet-open', open\)/);
  assert.match(css, /html\.sheet-open, body\.sheet-open \{ overflow: hidden; \}/);
  assert.match(css, /\.sheet \{[^}]*overscroll-behavior: contain;/s);
});
