import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

test('base type is bumped and rem-based for OS text scaling', () => {
  assert.match(css, /font: 1\.0625rem\/1\.45/);
  assert.match(css, /\.tab \{[^}]*font-size: 0\.8rem/);
  assert.match(css, /\.mini-title \{[^}]*font-size: 1rem/);
  assert.match(html, /<meta name="text-scale" content="scale">/);
  // Guide: never set a root font-size alongside the text-scale opt-in.
  assert.doesNotMatch(css, /(^|\n)\s*(html|:root)\s*\{[^}]*font-size/);
});

test('touch targets reach 44px on coarse pointers', () => {
  assert.match(css, /@media \(pointer: coarse\)/);
  assert.match(css, /\.btn\.small \{ min-height: 44px/);
  assert.match(css, /\.ep-icon \{[^}]*min-width: 44px; min-height: 44px/);
  assert.match(css, /\.iconbtn \{[^}]*min-width: 44px; min-height: 44px/);
});

test('scroll padding clears sticky/fixed bars', () => {
  assert.match(css, /scroll-padding-top:/);
  assert.match(css, /scroll-padding-bottom: calc\(var\(--tabbar-h\) \+ var\(--mini-h\)/);
});

test('funding button label wraps instead of clipping on artwork', () => {
  const block = css.match(/\.fundingbtn \{([^}]*)\}/)[1];
  assert.doesNotMatch(block, /white-space:\s*nowrap/);
  assert.doesNotMatch(block, /text-overflow:\s*ellipsis/);
  assert.match(block, /min-height: 44px/);
  assert.match(block, /left: 8px; right: 8px/);
});
