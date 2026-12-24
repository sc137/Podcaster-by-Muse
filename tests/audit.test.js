// MWG lockdown audit (v1.12.2) regression guards: safe link URLs,
// CSP + boot-script hash sync, dialog/focus/labels, manifest.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { safeHttpUrl } from '../util.js';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const app = read('app.js');
const index = read('index.html');
const css = read('styles.css');

test('safeHttpUrl only allows http(s)', () => {
  assert.equal(safeHttpUrl('https://example.com/x'), 'https://example.com/x');
  assert.equal(safeHttpUrl('http://example.com'), 'http://example.com/');
  for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'vbscript:x',
    '//example.com', '/relative', '', null, undefined, 'not a url']) {
    assert.equal(safeHttpUrl(bad), '', String(bad));
  }
});

test('feed-supplied hrefs are scheme-checked', () => {
  assert.match(app, /safeHttpUrl\(show\.funding\?\.url\)/);
  assert.match(app, /safeHttpUrl\(show\?\.funding\?\.url\)/);
  assert.match(app, /safeHttpUrl\(show\.link\)/);
  assert.match(app, /safeHttpUrl\(ep\.link\)/);
  assert.match(app, /safeHttpUrl\(p\.href\)/);
  assert.doesNotMatch(app, /onerror=/);
});

test('sanitizer drops active/foreign content with contents', () => {
  assert.match(app, /DROP_TAGS/);
  for (const tag of ['SCRIPT', 'IFRAME', 'SVG', 'MATH', 'FORM', 'TEMPLATE']) {
    assert.match(app, new RegExp(`'${tag}'`));
  }
  assert.match(app, /child\.referrerPolicy = 'no-referrer'/);
});

test('CSP meta present and boot-script hash matches', () => {
  const csp = index.match(/Content-Security-Policy" content="([^"]+)"/)[1];
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /object-src 'none'/);
  assert.match(csp, /frame-src 'none'/);
  assert.match(csp, /media-src[^;]*https:/);
  assert.match(csp, /connect-src[^;]*https:/);
  const boot = index.match(/<script>\n([\s\S]*?)<\/script>/)[1];
  const hash = createHash('sha256').update(`\n${boot}`).digest('base64');
  assert.ok(csp.includes(`'sha256-${hash}'`), 'boot watchdog hash in CSP');
  assert.match(index, /name="referrer" content="strict-origin-when-cross-origin"/);
});

test('a11y: skip link, dialog sheet, focus, labels, titles', () => {
  assert.match(index, /class="skip-link" href="#view"/);
  assert.match(index, /<main id="view" tabindex="-1">/);
  assert.doesNotMatch(index, /<main[^>]*aria-live/);
  assert.match(index, /role="dialog" aria-modal="true" aria-labelledby="sheetTitle"/);
  assert.match(css, /:focus-visible \{ outline: 3px/);
  assert.match(app, /e\.key === 'Escape'/);
  assert.match(app, /sheetReturnFocus/);
  assert.match(app, /aria-current', 'page'/);
  assert.match(app, /document\.title =/);
  assert.match(app, /<label class="sr-only" for="searchInput">/);
  assert.match(app, /<label for="skipBackInput">/);
  assert.match(app, /<label for="skipForwardInput">/);
});

test('manifest complete with screenshots', () => {
  const m = JSON.parse(read('manifest.webmanifest'));
  assert.equal(m.id, './');
  assert.equal(m.scope, './');
  assert.equal(m.lang, 'en');
  assert.ok(m.categories.length >= 1);
  assert.ok(m.icons.some((i) => i.purpose === 'maskable'));
  assert.ok(m.screenshots.length >= 1);
  for (const shot of m.screenshots) {
    assert.match(shot.sizes, /^\d+x\d+$/);
    assert.ok(shot.label);
  }
});
