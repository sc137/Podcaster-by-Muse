import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');

test('episode rows lead with artwork + play/pause badge, not a plain circle', () => {
  // Artwork fallback: episode, show, subscription record, then app icon (see artwork.test.js).
  assert.match(app, /const art = episodeArtwork\(ep, show\);/);
  // Decorative, lazy, broken-image fallback to the app icon.
  assert.match(app, /<img class="ep-art" src="\$\{esc\(art\)\}" alt="" loading="lazy"/);
  // Broken-image fallback via capture-phase listener (no inline handler; CSP).
  assert.match(app, /img\.classList\.contains\('ep-art'\)/);
  assert.doesNotMatch(app, /onerror=/);
  // Badge swaps play/pause SVG with playing state; aria-label matches.
  assert.match(app, /ep-art-badge" aria-hidden="true">\$\{isPlaying \? PAUSE_ICON : PLAY_ICON\}/);
  assert.match(app, /aria-label="\$\{isPlaying \? 'Pause' : 'Play'\} \$\{esc\(ep\.title\)\}"/);
  // Same play-episode action as before (tap artwork plays/pauses).
  assert.match(app, /class="ep-play \$\{isPlaying \? 'playing' : ''\}" data-action="play-episode"/);
});

test('artwork button used by episode rows and Downloads', () => {
  assert.match(app, /\$\{episodeArtButton\(ep, show, key, isPlaying\)\}/);
  assert.match(app, /\$\{episodeArtButton\(d\.ep, d\.show, d\.key,/);
  // No leftover plain pink-circle play buttons.
  assert.doesNotMatch(app, /class="ep-play"[^>]*>▶<\/button>/);
});

test('artwork is a 56px rounded square with badge and playing ring', () => {
  assert.match(css, /\.ep-play \{[^}]*width: 56px; height: 56px/);
  assert.match(css, /\.ep-play \.ep-art \{[^}]*width: 56px; height: 56px; border-radius: 10px; object-fit: cover/);
  assert.match(css, /\.ep-art-badge \{[^}]*position: absolute; right: -4px; bottom: -4px;[^}]*border-radius: 50%/);
  assert.match(css, /\.ep-play\.playing \.ep-art \{ box-shadow: 0 0 0 2px var\(--bg\), 0 0 0 4px var\(--accent\); \}/);
  assert.match(css, /\.ep-play:focus-visible \{ outline: 3px solid var\(--accent\)/);
});
