import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

test('app is named Podcaster on user-facing surfaces', () => {
  assert.match(read('app.js'), /Welcome to Podcaster/);
  assert.match(read('index.html'), /<title>Podcaster<\/title>/);
  const manifest = JSON.parse(read('manifest.webmanifest'));
  assert.equal(manifest.name, 'Podcaster');
  assert.equal(manifest.short_name, 'Podcaster');
  assert.match(read('README.md'), /^# Podcaster$/m);
});

test('no user-facing "by Muse" name remains (URL/repo excepted)', () => {
  for (const f of ['app.js', 'index.html', 'manifest.webmanifest', 'README.md', 'onboarding.js']) {
    const withoutUrls = read(f).replaceAll('Podcaster-by-Muse', '');
    assert.doesNotMatch(withoutUrls, /Podcast Player by Muse/, f);
  }
});

test('backup export writes new id, import accepts old and new', () => {
  const app = read('app.js');
  assert.match(app, /app: 'podcaster',/);
  assert.match(app, /\['podcaster', 'podcast-player-by-Muse'\]\.includes\(backup\.app\)/);
});
