import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  shouldShowOnboarding, detectPlatform, installInstructions,
  normalizeTopics, parseTopicInput, PRESET_TOPICS, DEFAULT_ONBOARDING_TOPICS,
} from '../onboarding.js';

test('fresh install shows onboarding', () => {
  assert.equal(shouldShowOnboarding({}, {}), true);
  assert.equal(shouldShowOnboarding({ onboarded: false }, { subscriptions: [], progress: {}, played: [] }), true);
  assert.equal(shouldShowOnboarding(undefined, undefined), true);
});

test('existing user with subscriptions does not see onboarding', () => {
  assert.equal(shouldShowOnboarding({}, { subscriptions: [{ feedUrl: 'https://example.com/feed.xml' }] }), false);
});

test('existing user with a Podcast Index key does not see onboarding', () => {
  assert.equal(shouldShowOnboarding({ piApiKey: 'abc123' }, {}), false);
  // Whitespace-only key is not evidence of prior use.
  assert.equal(shouldShowOnboarding({ piApiKey: '   ' }, {}), true);
});

test('existing user with progress or played episodes does not see onboarding', () => {
  assert.equal(shouldShowOnboarding({}, { progress: { ep1: { pos: 10 } } }), false);
  assert.equal(shouldShowOnboarding({}, { played: ['ep1'] }), false);
  assert.equal(shouldShowOnboarding({}, { played: new Set(['ep1']) }), false);
});

test('onboarded=true never shows, rerun always shows', () => {
  assert.equal(shouldShowOnboarding({ onboarded: true }, {}), false);
  assert.equal(shouldShowOnboarding({ onboarded: true }, { subscriptions: [{}] }, { rerun: true }), true);
  assert.equal(shouldShowOnboarding({}, {}, { rerun: true }), true);
});

test('detectPlatform covers Windows, Android, iOS, macOS, other', () => {
  assert.equal(detectPlatform('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36', 'Win32', 0), 'windows');
  assert.equal(detectPlatform('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36', 'Linux armv8l', 5), 'android');
  assert.equal(detectPlatform('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1', 'iPhone', 5), 'ios');
  // iPadOS masquerades as Macintosh but has touch points.
  assert.equal(detectPlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15', 'MacIntel', 5), 'ios');
  assert.equal(detectPlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15', 'MacIntel', 0), 'macos');
  assert.equal(detectPlatform('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36', 'Linux x86_64', 0), 'other');
  assert.equal(detectPlatform('', '', 0), 'other');
});

test('installInstructions returns steps for every platform, falls back to other', () => {
  for (const platform of ['windows', 'android', 'ios', 'macos', 'other']) {
    const info = installInstructions(platform);
    assert.ok(info.title.length > 0, platform);
    assert.ok(info.steps.length >= 2, platform);
  }
  assert.match(installInstructions('windows').steps.join(' '), /Install this site as an app/);
  assert.match(installInstructions('android').steps.join(' '), /Add to Home screen/);
  assert.match(installInstructions('ios').steps.join(' '), /Add to Home Screen/);
  assert.equal(installInstructions('nonsense'), installInstructions('other'));
});

test('preset topics start with the defaults', () => {
  assert.deepEqual(PRESET_TOPICS.slice(0, DEFAULT_ONBOARDING_TOPICS.length), DEFAULT_ONBOARDING_TOPICS);
  for (const topic of ['news', 'comedy', 'history', 'science', 'true crime', 'sports', 'business', 'music', 'health', 'education']) {
    assert.ok(PRESET_TOPICS.includes(topic), topic);
  }
});

test('normalizeTopics trims, drops empties, dedupes case-insensitively', () => {
  assert.deepEqual(normalizeTopics([' Jazz ', 'jazz', '', '  ', 'Science']), ['Jazz', 'Science']);
  assert.deepEqual(normalizeTopics([]), []);
  assert.deepEqual(normalizeTopics(undefined), []);
});

test('parseTopicInput splits on commas and newlines', () => {
  assert.deepEqual(parseTopicInput('jazz, gardening\nspace ,Jazz'), ['jazz', 'gardening', 'space']);
  assert.deepEqual(parseTopicInput(''), []);
});
