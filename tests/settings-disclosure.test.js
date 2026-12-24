import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

test('Podcast Index key lives in Advanced disclosure below Your Data', () => {
  const app = read('app.js');
  const settings = app.slice(app.indexOf('function settingsView()'));
  const yourData = settings.indexOf('<h2>Your Data</h2>');
  const disclosure = settings.indexOf('data-disclosure-key="podcast-index-key"');
  const about = settings.indexOf('<h2>About</h2>');
  assert.ok(yourData !== -1, 'Your Data heading (capital D)');
  assert.ok(disclosure > yourData, 'disclosure below Your Data');
  assert.ok(about > disclosure, 'disclosure above About');
  assert.doesNotMatch(settings, /<h2>Your data<\/h2>/);
  assert.match(settings, /<summary>Advanced · Podcast Index API key ·/);
  assert.match(settings, /piConfigured\(\) \? 'configured' : 'not set'/);
  // Collapsed by default: no open attribute on the disclosure.
  assert.doesNotMatch(settings, /data-disclosure-key="podcast-index-key" open/);
  // Key/secret fields and controls remain inside Settings.
  assert.match(settings, /id="piApiKeyInput"/);
  assert.match(settings, /id="piApiSecretInput"/);
  assert.match(settings, /data-action="save-pi"/);
  assert.match(settings, /data-action="clear-pi"/);
  // Copy pointers match the new placement.
  assert.doesNotMatch(app, /disclosure below Topics/);
  assert.match(app, /disclosure below Your Data/);
  assert.doesNotMatch(read('README.md'), /disclosure below Topics/);
});
