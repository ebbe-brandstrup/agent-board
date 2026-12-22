#!/usr/bin/env node
/**
 * Builds each command into one file under `dist/` that other tools can vendor, with nothing to
 * install beside it but Node: `node scripts/build.mjs`, and each harness's door folder (`DOORS`), from
 * its sources under `plugins/` and the builds of the commands it runs. With `--check`, writes nothing
 * and exits 1 where `dist/` is not what the source builds to now, naming each file that differs, is
 * missing or is not one the build makes, so the files a commit holds are known to be the build of
 * that commit's source.
 */
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { COMMANDS } from './commands.mjs';
import { DOORS } from './doors.mjs';
import { BOARD_ENTRY } from '../src/local/forwarder-launch.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DIST = path.join(ROOT, 'dist');

/** Each door's folder under `dist`, the folder of its sources, and the commands built into it. */
const DOOR_FOLDERS = Object.entries(DOORS).map(([harness, { folder, commands }]) => ({ built: path.join(DIST, folder), sources: path.join(ROOT, 'plugins', harness), commands }));

/**
 * A module written as CommonJS, such as the NATS client's signing library, asks for Node's own
 * modules with `require`, which an ES module bundle does not define; each file defines it first.
 */
const REQUIRE = "import { createRequire as __boardRequire } from 'node:module'; const require = __boardRequire(import.meta.url);";

const optionsFor = (commands, outdir) => ({
  entryPoints: commands.map((name) => path.join(ROOT, 'bin', `${name}.mjs`)),
  outdir,
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  legalComments: 'none',
  banner: { js: REQUIRE },
  logLevel: 'warning',
  write: false,
});

/** @returns {Promise<Map<string, string>>} the text of each file `dist` holds, by its path, as the source builds it now */
async function builtFiles() {
  const files = new Map();
  for (const options of [optionsFor(COMMANDS, DIST), ...DOOR_FOLDERS.map(({ commands, built }) => optionsFor(commands, built))]) {
    for (const { path: file, text } of (await build(options)).outputFiles) files.set(file, text);
  }
  for (const { sources, built } of DOOR_FOLDERS) {
    for (const file of await filesUnder(sources)) files.set(path.join(built, path.relative(sources, file)), await readFile(file, 'utf8'));
  }
  return files;
}

async function filesUnder(folder) {
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
  return (await Promise.all(entries.map((entry) => (entry.isDirectory() ? filesUnder(path.join(folder, entry.name)) : [path.join(folder, entry.name)])))).flat();
}

const built = await builtFiles();
if (process.argv.includes('--check')) {
  const stale = [];
  for (const [file, text] of built) {
    if ((await readFile(file, 'utf8').catch(() => undefined)) !== text) stale.push(path.relative(ROOT, file));
  }
  for (const file of await filesUnder(DIST)) if (!built.has(file)) stale.push(path.relative(ROOT, file));
  const unbuilt = [];
  for (const folder of [DIST, ...DOOR_FOLDERS.map(({ built }) => built)]) {
    const names = (await readdir(folder).catch(() => [])).filter((name) => name.endsWith('.mjs'));
    if (names.length > 0 && !names.includes(BOARD_ENTRY)) unbuilt.push(`${path.relative(ROOT, folder)} holds a command and no ${BOARD_ENTRY}, which a command starts a local board's forwarder from`);
  }
  if (stale.length > 0 || unbuilt.length > 0) {
    console.error(`not the build of the source; run node --run build: ${[...stale, ...unbuilt].join(', ')}`);
    process.exit(1);
  }
} else {
  await rm(DIST, { recursive: true, force: true });
  for (const [file, text] of built) {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, text);
  }
}
