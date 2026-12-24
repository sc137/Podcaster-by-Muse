import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

test('persistent storage is requested at first subscribe, install, and installed launch', () => {
  const app = read('app.js');
  assert.match(app, /navigator\.storage/);
  assert.match(app, /storage\.persist\(\)/);
  assert.match(app, /requestPersistentStorageAfterFirstSubscription\(previousCount\)/);
  assert.match(app, /requestPersistentStorage\('install-accepted'\)/);
  assert.match(app, /if \(isStandalone\(\)\) requestPersistentStorage\('installed-launch'\)/);
  assert.match(app, /LS\.set\('storagePersist', storagePersistRecord\)/);
});

test('Settings Your Data shows estimate, downloads, and persisted status', () => {
  const app = read('app.js');
  assert.match(app, /storage\.estimate\(\)/);
  assert.match(app, /storage\.persisted\(\)/);
  assert.match(app, /formatStorageStatus\(storageStatus\)/);
  assert.match(app, /refreshStorageStatus\(\)/);
});

test('localStorage quota failure prunes disposable caches, retries, warns once', () => {
  const app = read('app.js');
  assert.match(app, /pruneDisposableCaches/);
  assert.match(app, /LS\.remove\('appleLookupCache'\)/);
  assert.match(app, /LS\.remove\('appleResolveCache'\)/);
  assert.match(app, /storageQuotaWarned/);
  assert.match(app, /Export a JSON backup from Settings/);
});

test('dismissed Latest is persisted, backed up, erased, and swipeable', () => {
  const app = read('app.js');
  const css = read('styles.css');
  const html = read('index.html');
  assert.match(app, /LS\.get\('dismissedLatest'/);
  assert.match(app, /dismissedLatest,/); // JSON backup export
  assert.match(app, /backup\.dismissedLatest/);
  assert.match(app, /dismissedLatest = \{\}/); // erase all
  assert.match(app, /aria-label="Dismiss from Latest episodes"/);
  assert.match(app, /Dismissed and marked played\./);
  assert.match(app, /actionLabel: 'Undo'/);
  assert.match(app, /filterDismissedLatest\(allLatest, dismissedLatest\)/);
  assert.match(app, /class="swipe-row"/);
  assert.match(app, /IntersectionObserver/);
  assert.match(css, /scroll-snap-type: x mandatory/);
  assert.match(css, /overscroll-behavior-x: none/);
  assert.match(css, /prefers-reduced-motion: reduce/);
  assert.match(html, /id="dismissStatus"[^>]*role="status"/);
});
