import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { EPISODE_PAGE_SIZE, episodePage } from '../util.js';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

test('episode pages cap rendering at 25 and report the remainder', () => {
  assert.equal(EPISODE_PAGE_SIZE, 25);
  assert.deepEqual(episodePage(723, 25), { visible: 25, remaining: 698, nextVisible: 50 });
  assert.deepEqual(episodePage(723, 50), { visible: 50, remaining: 673, nextVisible: 75 });
  assert.deepEqual(episodePage(723, 700), { visible: 700, remaining: 23, nextVisible: 723 });
  assert.deepEqual(episodePage(723, 723), { visible: 723, remaining: 0, nextVisible: 723 });
});

test('episode pages handle short and empty lists', () => {
  assert.deepEqual(episodePage(25, 25), { visible: 25, remaining: 0, nextVisible: 25 });
  assert.deepEqual(episodePage(10, 25), { visible: 10, remaining: 0, nextVisible: 10 });
  assert.deepEqual(episodePage(0, 25), { visible: 0, remaining: 0, nextVisible: 0 });
  assert.deepEqual(episodePage(100, 0), { visible: 25, remaining: 75, nextVisible: 50 });
});

test('show page renders only the visible slice with a remaining-count button', () => {
  const app = read('app.js');
  assert.match(app, /const visibleEpisodes = episodes\.slice\(0, page\.visible\)/);
  assert.match(app, /visibleEpisodes\.map\(\(ep\) => episodeRow\(ep, data\.show\)\)/);
  assert.doesNotMatch(app, /\$\{episodes\.map\(\(ep\) => episodeRow\(ep, data\.show\)\)\.join\(''\)\}/);
  assert.match(app, /Showing \$\{page\.visible\} of \$\{episodes\.length\} episodes/);
  assert.match(app, /data-action="show-more-episodes">Show more episodes \(\$\{page\.remaining\} remaining\)/);
});

test('pagination resets per show and Show Settings stays after the list', () => {
  const app = read('app.js');
  assert.match(app, /if \(showEpisodePage\.feedUrl !== feedUrl\) \{\s+showEpisodePage = \{ feedUrl, visibleCount: EPISODE_PAGE_SIZE \};/);
  const listAt = app.indexOf('visibleEpisodes.map');
  const moreAt = app.indexOf('data-action="show-more-episodes"');
  const settingsAt = app.indexOf('trimDisclosureHtml(show.feedUrl)', listAt);
  assert.ok(listAt >= 0 && moreAt > listAt && settingsAt > moreAt,
    'episode list, then Show more, then Show Settings disclosure');
});

test('expanding focuses the first newly revealed episode', () => {
  const app = read('app.js');
  assert.match(app, /case 'show-more-episodes':/);
  assert.match(app, /const firstNew = episodes\[page\.visible\]/);
  assert.match(app, /showEpisodePage = \{ feedUrl, visibleCount: page\.nextVisible \}/);
  assert.match(app, /\[data-action="open-episode"\]\[data-key="\$\{CSS\.escape\(firstNewKey\)\}"\]/);
});
