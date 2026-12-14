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

test('the full gate runs the quick gate, the document checks and the check that dist/ is current, then the door files from bin/, then the flows from the build in dist/', () => {
  const [, command] = manifest.scripts['full-gate'].match(/^node scripts\/timed\.mjs full -- '(.*)'$/);
  assert.deepEqual(command.split('&&').map((step) => step.trim()), [
    'node --run quick-gate',
    'node --run check:docs',
    'node --run check:dist',
    'node --test "test/**/*.integration.mjs"',
    'BOARD_COMMANDS_FROM=dist node --test "test/**/*.flow.mjs"',
  ]);
});
