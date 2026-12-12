import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGE = fileURLToPath(new URL('..', import.meta.url));

/** A copy of the package's source, scripts and manifest, built once, with the package's own installed modules. */
function builtCopy(t) {
  const copy = mkdtempSync(path.join(tmpdir(), 'board-build-'));
  t.after(() => rmSync(copy, { recursive: true, force: true }));
  for (const part of ['bin', 'src', 'scripts', 'plugins', 'package.json']) cpSync(path.join(PACKAGE, part), path.join(copy, part), { recursive: true });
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

const filesUnder = (folder) => readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => path.relative(folder, path.join(entry.parentPath, entry.name))).sort();

test('the build writes the agy plugin folder: its three source files as they are, and the one-file builds of its hook, its receiver and the `board` entry a forwarder is started from', (t) => {
  const copy = builtCopy(t);
  const plugin = path.join(copy, 'dist', 'agy-plugin');
  assert.deepEqual(filesUnder(plugin), ['board-agy-hook.mjs', 'board-receive.mjs', 'board.mjs', 'hooks.json', 'plugin.json', path.join('rules', 'AGENTS.md')]);
  for (const file of ['plugin.json', 'hooks.json', path.join('rules', 'AGENTS.md')]) {
    assert.equal(readFileSync(path.join(plugin, file), 'utf8'), readFileSync(path.join(PACKAGE, 'plugins', 'agy', file), 'utf8'), file);
  }
  for (const command of ['board', 'board-agy-hook', 'board-receive']) {
    assert.equal(readFileSync(path.join(plugin, `${command}.mjs`), 'utf8'), readFileSync(path.join(copy, 'dist', `${command}.mjs`), 'utf8'), command);
  }
});

test('a plugin file that differs, one that is missing and one the build does not make fail the check by name', (t) => {
  const copy = builtCopy(t);
  const plugin = path.join(copy, 'dist', 'agy-plugin');
  appendFileSync(path.join(plugin, 'hooks.json'), ' ');
  rmSync(path.join(plugin, 'rules'), { recursive: true });
  writeFileSync(path.join(plugin, 'notes.txt'), '');
  const { status, stderr } = build(copy, '--check');
  assert.equal(status, 1);
  for (const named of ['dist/agy-plugin/hooks.json', 'dist/agy-plugin/rules/AGENTS.md', 'dist/agy-plugin/notes.txt']) assert.ok(stderr.includes(named), `${named}: ${stderr}`);
  assert.doesNotMatch(stderr, /agy-plugin\/plugin\.json/);
});

test('a folder of the build that holds a command and no board entry fails the check, saying what the entry is for', (t) => {
  const copy = builtCopy(t);
  for (const folder of [path.join(copy, 'dist'), path.join(copy, 'dist', 'agy-plugin')]) {
    rmSync(path.join(folder, 'board.mjs'));
    const { status, stderr } = build(copy, '--check');
    assert.equal(status, 1);
    assert.match(stderr, new RegExp(`${path.relative(copy, folder)} holds a command and no board.mjs`), stderr);
    assert.equal(build(copy).status, 0);
  }
});

test('a plugin source changed after the build fails the check, and building again passes it', (t) => {
  const copy = builtCopy(t);
  appendFileSync(path.join(copy, 'plugins', 'agy', 'rules', 'AGENTS.md'), '\nA later line.\n');
  assert.equal(build(copy, '--check').status, 1);
  assert.equal(build(copy).status, 0);
  assert.equal(build(copy, '--check').status, 0);
});
