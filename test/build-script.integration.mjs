import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DOORS } from '../scripts/doors.mjs';
import { doorPath } from './support/places/commands.mjs';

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

/** A door's source that is a module, which the build makes into one file rather than copying it. */
const isModule = (file) => file.endsWith('.mjs');

const filesUnder = (folder) => readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => path.relative(folder, path.join(entry.parentPath, entry.name))).sort();

/** Each door's folder under `dist`, with the folder of its sources and the files of it the door names. */
const doorFolders = (copy) => Object.entries(DOORS).map(([harness, { folder, commands, files, generated = {} }]) => ({ harness, commands, files: [...files].sort(), generated, built: path.join(copy, 'dist', folder), sources: path.join(PACKAGE, 'plugins', harness) }));

test('the build writes each door\'s folder: every source file the door names that is no module as it is, the one-file build of each module among them, every generated file, and the one-file builds of the commands its harness runs and of the `board` entry a forwarder is started from', (t) => {
  const copy = builtCopy(t);
  assert.deepEqual(Object.keys(DOORS).sort(), ['agy', 'claude', 'codex', 'pi']);
  for (const { harness, commands, files, generated, built, sources } of doorFolders(copy)) {
    assert.ok(commands.includes('board'), harness);
    assert.deepEqual(filesUnder(built), [...files, ...Object.keys(generated), ...commands.map((command) => `${command}.mjs`)].sort(), harness);
    for (const file of files.filter(isModule)) assert.doesNotMatch(readFileSync(path.join(built, file), 'utf8'), /from ["']\.\.?\//, `${harness}: ${file} imports nothing beside it`);
    for (const file of files.filter((name) => !isModule(name))) assert.equal(readFileSync(path.join(built, file), 'utf8'), readFileSync(path.join(sources, file), 'utf8'), `${harness}: ${file}`);
    for (const [file, generate] of Object.entries(generated)) assert.equal(readFileSync(path.join(built, file), 'utf8'), generate(), `${harness}: ${file}`);
    for (const command of commands) assert.equal(readFileSync(path.join(built, `${command}.mjs`), 'utf8'), readFileSync(path.join(copy, 'dist', `${command}.mjs`), 'utf8'), `${harness}: ${command}`);
  }
});

test("in each door, a copied source file that differs, a built command that is missing and a file the build does not make fail the check by name, and a file left as built is not named", (t) => {
  const copy = builtCopy(t);
  for (const { harness, commands, files, built } of doorFolders(copy)) {
    const [changed] = files;
    const removed = `${commands.at(-1)}.mjs`;
    appendFileSync(path.join(built, changed), ' ');
    rmSync(path.join(built, removed));
    writeFileSync(path.join(built, 'notes.txt'), '');
    const { status, stderr } = build(copy, '--check');
    assert.equal(status, 1, harness);
    for (const named of [changed, removed, 'notes.txt']) assert.ok(stderr.includes(path.relative(copy, path.join(built, named))), `${harness} ${named}: ${stderr}`);
    assert.ok(!stderr.includes(path.relative(copy, path.join(built, 'board.mjs'))), `${harness}: ${stderr}`);
    assert.equal(build(copy).status, 0, harness);
  }
});

test('a folder of the build that holds a command and no board entry fails the check, saying what the entry is for', (t) => {
  const copy = builtCopy(t);
  for (const folder of [path.join(copy, 'dist'), ...doorFolders(copy).map(({ built }) => built)]) {
    rmSync(path.join(folder, 'board.mjs'));
    const { status, stderr } = build(copy, '--check');
    assert.equal(status, 1);
    assert.match(stderr, new RegExp(`${path.relative(copy, folder)} holds a command and no board.mjs`), stderr);
    assert.equal(build(copy).status, 0);
  }
});

test('A27 check:dist fails where a door is stale: a door\'s source changed after the build fails the check, and building again passes it', (t) => {
  const copy = builtCopy(t);
  for (const { harness, files } of doorFolders(copy)) {
    const sources = path.join(copy, 'plugins', harness);
    const [changed] = files;
    appendFileSync(path.join(sources, changed), isModule(changed) ? '\nexport const CHANGED = true;\n' : '\n');
    assert.equal(build(copy, '--check').status, 1, harness);
    assert.equal(build(copy).status, 0, harness);
    assert.equal(build(copy, '--check').status, 0, harness);
  }
});

test("a stray file beside a door's sources, as a copy's resource fork or a folder's view settings leave, is neither built nor named by the check", (t) => {
  const copy = builtCopy(t);
  const strays = ['._stray.mjs', '.DS_Store'];
  for (const { harness } of doorFolders(copy)) for (const stray of strays) writeFileSync(path.join(copy, 'plugins', harness, stray), '\u0000\u0005\u0016\u0007 not a source');
  assert.equal(build(copy).status, 0);
  for (const { harness, built } of doorFolders(copy)) assert.deepEqual(filesUnder(built).filter((file) => strays.includes(file)), [], harness);
  assert.deepEqual([build(copy, '--check').status], [0]);
});

test("a door's module, as the suites build it to run their door cases from bin, is the build's file of it, byte for byte", (t) => {
  const copy = builtCopy(t);
  for (const { harness, files, built } of doorFolders(copy)) {
    for (const file of files.filter(isModule)) assert.equal(readFileSync(path.join(doorPath(harness), file), 'utf8'), readFileSync(path.join(built, file), 'utf8'), `${harness}: ${file}`);
  }
});
