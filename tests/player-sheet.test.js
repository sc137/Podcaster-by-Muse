import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
const app = readFileSync(new URL('../app.js', import.meta.url), 'utf8');

test('per-show trim is in a collapsed Show settings disclosure in the player', () => {
  assert.match(html, /<details class="trim-disclosure sheet-settings"/);
  assert.match(html, /<summary>Show settings · volume <span id="sheetTrimSummary">/);
  assert.doesNotMatch(html, /<label for="sheetTrim">Show volume<\/label>/);
  // Master volume stays visible outside the disclosure.
  assert.match(html, /<label id="volumeWrap">Volume/);
  assert.ok(html.indexOf('id="volumeWrap"') < html.indexOf('sheet-settings'));
});

test('show-page disclosure uses the same Show settings label', () => {
  assert.match(app, /<summary>Show settings · volume /);
  assert.doesNotMatch(app, /<summary>Show volume/);
});

test('transport controls are larger and wider', () => {
  assert.match(css, /\.playbtn\.huge \{ width: 88px; height: 88px;/);
  assert.match(css, /\.skipbtn \{[^}]*flex: 1 1 84px;[^}]*min-height: 56px;/s);
  assert.match(css, /\.mini \.playbtn \{ width: 54px; height: 54px;/);
});
