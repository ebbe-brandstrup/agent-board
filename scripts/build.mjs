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
import { bundleOptions, doorSources } from './bundle.mjs';
import { DOORS, isDoorModule } from './doors.mjs';
import { BOARD_ENTRY } from '../src/local/forwarder-launch.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DIST = path.join(ROOT, 'dist');

/** Each door's folder under `dist`, the folder of its sources, the files of it the door names, its generated files, and the commands built into it. */
const DOOR_FOLDERS = Object.entries(DOORS).map(([harness, { folder, files, generated, commands }]) => ({ built: path.join(DIST, folder), sources: doorSources(ROOT, harness), files, generated, commands }));

const optionsFor = (entryPoints, outdir, outbase) => bundleOptions({ root: ROOT, entryPoints, outdir, outbase });

/** @returns {Promise<Map<string, string>>} the text of each file `dist` holds, by its path, as the source builds it now */
async function builtFiles() {
  const files = new Map();
  const commandsIn = (commands) => commands.map((name) => path.join(ROOT, 'bin', `${name}.mjs`));
  const builds = [optionsFor(commandsIn(COMMANDS), DIST)];
  for (const { sources, built, files: named, generated, commands } of DOOR_FOLDERS) {
    const [modules, copied] = partition(named, isDoorModule);
    builds.push(optionsFor(commandsIn(commands), built));
    if (modules.length > 0) builds.push(optionsFor(modules.map((file) => path.join(sources, file)), built, sources));
    for (const file of copied) files.set(path.join(built, file), await readFile(path.join(sources, file), 'utf8'));
    for (const [file, generate] of Object.entries(generated)) files.set(path.join(built, file), generate());
  }
  for (const options of builds) {
    for (const { path: file, text } of (await build(options)).outputFiles) files.set(file, text);
  }
  return files;
}

function partition(items, holds) {
  return [items.filter(holds), items.filter((item) => !holds(item))];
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
