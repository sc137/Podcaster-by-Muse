import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('APP_VERSION in app.js matches package.json version', () => {
  const app = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const match = app.match(/const APP_VERSION = '([^']+)'/);
  assert.ok(match, 'APP_VERSION constant not found in app.js');
  assert.equal(match[1], pkg.version);
});
