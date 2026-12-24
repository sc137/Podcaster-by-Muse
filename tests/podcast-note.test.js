import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

test('README carries the "What is a podcast?" note near the top', () => {
  const readme = read('README.md');
  const noteAt = readme.indexOf('## What is a podcast?');
  assert.ok(noteAt > 0, 'note heading missing from README');
  assert.ok(noteAt < readme.indexOf('## Why use it?'), 'note should sit under the intro');
  assert.match(readme, /\[RSS\]\(https:\/\/en\.wikipedia\.org\/wiki\/RSS\)/);
  assert.match(readme, /\[Adam Curry\]\(https:\/\/archive\.org\/details\/the-history-of-podcasting-adam-curry\)/);
  assert.match(readme, /no\s+central podcast authority or required hosting service/);
  assert.doesNotMatch(readme, /Beyond the Headlines/);
});

test('Settings About carries the "What is a podcast?" note', () => {
  const app = read('app.js');
  assert.match(app, /<h3>What is a podcast\?<\/h3>/);
  assert.match(app, /href="https:\/\/en\.wikipedia\.org\/wiki\/RSS" target="_blank" rel="noopener noreferrer">RSS<\/a>/);
  assert.match(app, /href="https:\/\/archive\.org\/details\/the-history-of-podcasting-adam-curry" target="_blank" rel="noopener noreferrer">Adam Curry<\/a> and Dave Winer/);
});
