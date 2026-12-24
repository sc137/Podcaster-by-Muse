import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

test('Podcast Index key lives in Advanced disclosure below Topics', () => {
  const app = read('app.js');
  const settings = app.slice(app.indexOf('function settingsView()'));
  const topics = settings.indexOf('id="topicsInput"');
  const disclosure = settings.indexOf('data-disclosure-key="podcast-index-key"');
  const playback = settings.indexOf('<h2>Playback</h2>');
  assert.ok(topics !== -1 && disclosure > topics, 'disclosure below Topics');
  assert.ok(playback > disclosure, 'disclosure above Playback');
  assert.match(settings, /<summary>Advanced · Podcast Index API key ·/);
  assert.match(settings, /piConfigured\(\) \? 'configured' : 'not set'/);
  // Collapsed by default: no open attribute on the disclosure.
  assert.doesNotMatch(settings, /data-disclosure-key="podcast-index-key" open/);
  // Key/secret fields and controls remain inside Settings.
  assert.match(settings, /id="piApiKeyInput"/);
  assert.match(settings, /id="piApiSecretInput"/);
  assert.match(settings, /data-action="save-pi"/);
  assert.match(settings, /data-action="clear-pi"/);
});
