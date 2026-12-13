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

test('the full gate runs the flows from the build in dist/, and runs no door file from it', () => {
  const steps = manifest.scripts['full-gate'].split('&&');
  const fromDist = steps.filter((step) => step.includes('BOARD_COMMANDS_FROM=dist'));
  assert.equal(fromDist.length, 1, manifest.scripts['full-gate']);
  assert.match(fromDist[0], /node --test "test\/\*\*\/\*\.flow\.mjs"/);
  assert.doesNotMatch(fromDist[0], /integration/);
});
