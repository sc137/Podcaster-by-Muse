import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

test('shell code fetches bypass HTTP cache', () => {
  const sw = read('sw.js');
  assert.match(sw, /cache: 'no-store'/);
  assert.match(sw, /cache: 'reload'/); // precache
  assert.match(sw, /podcast-player-shell-v30/);
});

test('registration keeps sw.js out of HTTP cache and polls for updates', () => {
  const app = read('app.js');
  assert.match(app, /register\('sw\.js', \{ updateViaCache: 'none' \}\)/);
  assert.match(app, /addEventListener\('focus', checkForUpdate\)/);
  assert.match(app, /setInterval\(checkForUpdate, 60 \* 60 \* 1000\)/);
  assert.match(app, /window\.__appBooted = true/);
});

test('boot watchdog self-heals once, online only, sparing user data', () => {
  const html = read('index.html');
  assert.match(html, /__appBooted/);
  assert.match(html, /sessionStorage\.getItem\('prp\.bootHeal'\)/);
  assert.match(html, /!navigator\.onLine/);
  assert.match(html, /8000/);
  assert.doesNotMatch(html, /localStorage\.clear|indexedDB\.deleteDatabase/);
});
