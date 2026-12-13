#!/usr/bin/env node
/**
 * Builds each command into one file under `dist/` that other tools can vendor, with nothing to
 * install beside it but Node: `node scripts/build.mjs`, and the agy plugin's folder, `dist/agy-plugin/`,
 * from `plugins/agy/` and the builds of the commands its hooks run. With `--check`, writes nothing and exits 1
 * where `dist/` is not what the source builds to now, naming each file that differs, is missing or
 * is not one the build makes, so the files a commit holds are known to be the build of that
 * commit's source.
 */
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { COMMANDS } from './commands.mjs';
import { BOARD_ENTRY } from '../src/local/forwarder-launch.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DIST = path.join(ROOT, 'dist');

/** The agy plugin's folder, written under `dist` as the plugin folder agy loads, and where its sources are. */
const PLUGIN = path.join(DIST, 'agy-plugin');
const PLUGIN_SOURCES = path.join(ROOT, 'plugins', 'agy');
const PLUGIN_FILES = ['plugin.json', 'hooks.json', path.join('rules', 'AGENTS.md')];
/**
 * The commands the plugin's hooks run, built into the plugin's folder as well, so the folder holds everything it runs,
 * and `board`, which a command starts a local board's forwarder from (`board forward`): it is looked for beside the
 * command that runs, so every folder a command is written into holds it.
 */
const PLUGIN_COMMANDS = ['board', 'board-agy-hook', 'board-receive'];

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
  for (const options of [optionsFor(COMMANDS, DIST), optionsFor(PLUGIN_COMMANDS, PLUGIN)]) {
    for (const { path: file, text } of (await build(options)).outputFiles) files.set(file, text);
  }
  for (const file of PLUGIN_FILES) files.set(path.join(PLUGIN, file), await readFile(path.join(PLUGIN_SOURCES, file), 'utf8'));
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
  for (const folder of [DIST, PLUGIN]) {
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
