import { test } from './watchdog.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGE = fileURLToPath(new URL('..', import.meta.url));

/** A copy of the package's source, scripts and manifest, built once, with the package's own installed modules. */
function builtCopy(t) {
  const copy = mkdtempSync(path.join(tmpdir(), 'board-build-'));
  t.after(() => rmSync(copy, { recursive: true, force: true }));
  for (const part of ['bin', 'src', 'scripts', 'package.json']) cpSync(path.join(PACKAGE, part), path.join(copy, part), { recursive: true });
  symlinkSync(path.join(PACKAGE, 'node_modules'), path.join(copy, 'node_modules'));
  assert.equal(build(copy).status, 0);
  return copy;
}

const build = (folder, ...args) => spawnSync(process.execPath, [path.join(folder, 'scripts', 'build.mjs'), ...args], { encoding: 'utf8' });

test('the build of the source passes the check', (t) => {
  assert.deepEqual([build(builtCopy(t), '--check').status], [0]);
});

test('a built file that differs from the build, or a file the build does not make, fails the check by name', (t) => {
  const copy = builtCopy(t);
  appendFileSync(path.join(copy, 'dist', 'board-read.mjs'), 'process.exit(3);\n');
  writeFileSync(path.join(copy, 'dist', 'notes.txt'), '');
  const { status, stderr } = build(copy, '--check');
  assert.equal(status, 1);
  assert.match(stderr, /dist\/board-read\.mjs/);
  assert.match(stderr, /dist\/notes\.txt/);
  assert.doesNotMatch(stderr, /dist\/board\.mjs/);
});

test('a source changed after the build fails the check, and building again passes it', (t) => {
  const copy = builtCopy(t);
  appendFileSync(path.join(copy, 'src', 'refusal.mjs'), '\nexport const BUILT_AGAIN = true;\nconsole.log(BUILT_AGAIN);\n');
  assert.equal(build(copy, '--check').status, 1);
  assert.equal(build(copy).status, 0);
  assert.equal(build(copy, '--check').status, 0);
});
