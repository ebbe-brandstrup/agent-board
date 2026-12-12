import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

test('the package is the MIT-licensed board command for Node 24', () => {
  assert.equal(manifest.name, '@ebbe-brandstrup/agent-board');
  assert.equal(manifest.license, 'MIT');
  assert.equal(manifest.type, 'module');
  assert.equal(manifest.engines.node, '>=24');
  assert.equal(manifest.bin.board, 'bin/board.mjs');
});

test('the package declares a quick gate and a full gate', () => {
  assert.equal(typeof manifest.scripts['quick-gate'], 'string');
  assert.equal(typeof manifest.scripts['full-gate'], 'string');
});
