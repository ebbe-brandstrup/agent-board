import { copyFileSync, cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { COMMANDS } from '../../../scripts/commands.mjs';
import { buildSync } from 'esbuild';
import { bundleOptions, doorSources } from '../../../scripts/bundle.mjs';
import { DOORS, isDoorModule } from '../../../scripts/doors.mjs';

/**
 * The folder the suites run the package's commands from: `bin`, the source, unless
 * `BOARD_COMMANDS_FROM=dist` asks for the one-file build. The build is run from a copy in a
 * temporary folder outside the package, holding the commands' files and nothing else, so a suite
 * shows each file works vendored alone, with nothing installed beside it.
 */
const FROM = process.env.BOARD_COMMANDS_FROM ?? 'bin';
if (!['bin', 'dist'].includes(FROM)) throw new Error(`BOARD_COMMANDS_FROM is bin or dist, not ${JSON.stringify(FROM)}`);

const PACKAGE = fileURLToPath(new URL('../../..', import.meta.url));
const folder = FROM === 'bin' ? path.join(PACKAGE, 'bin') : vendoredCopyOfDist();

/** @param {string} name one of the package's commands @returns {string} the path of that command's file */
export function commandPath(name) {
  if (!COMMANDS.includes(name)) throw new Error(`${JSON.stringify(name)} is not one of the package's commands: ${COMMANDS.join(', ')}`);
  return path.join(folder, `${name}.mjs`);
}

const doors = new Map();

/**
 * @param {string} harness a harness whose door is a folder (`DOORS`)
 * @returns {string} that door's folder, as the suites run it: from `dist`, the build's folder of the
 *   door copied to a temporary folder outside the package with nothing beside it; from `bin`, a
 *   folder holding the door's sources, each module among them built into one file as the build
 *   makes it, whose commands run the files of `bin`
 */
export function doorPath(harness) {
  if (!Object.hasOwn(DOORS, harness)) throw new Error(`${JSON.stringify(harness)} has no door folder: ${Object.keys(DOORS).join(', ')}`);
  if (!doors.has(harness)) doors.set(harness, FROM === 'dist' ? vendoredDoor(DOORS[harness]) : doorOverBin(harness, DOORS[harness]));
  return doors.get(harness);
}

function vendoredDoor({ folder }) {
  const copy = mkdtempSync(path.join(tmpdir(), `board-${folder}-`));
  cpSync(path.join(PACKAGE, 'dist', folder), copy, { recursive: true });
  process.on('exit', () => rmSync(copy, { recursive: true, force: true }));
  return copy;
}

function doorOverBin(harness, { folder, files, generated, commands }) {
  const copy = mkdtempSync(path.join(tmpdir(), `board-${folder}-`));
  const sources = doorSources(PACKAGE, harness);
  for (const file of files.filter((name) => !isDoorModule(name))) {
    mkdirSync(path.dirname(path.join(copy, file)), { recursive: true });
    copyFileSync(path.join(sources, file), path.join(copy, file));
  }
  for (const [file, generate] of Object.entries(generated ?? {})) {
    mkdirSync(path.dirname(path.join(copy, file)), { recursive: true });
    writeFileSync(path.join(copy, file), generate());
  }
  const modules = files.filter(isDoorModule).map((file) => path.join(sources, file));
  if (modules.length > 0) for (const { path: file, text } of buildSync(bundleOptions({ root: PACKAGE, entryPoints: modules, outdir: copy, outbase: sources })).outputFiles) writeFileSync(file, text);
  for (const name of commands) writeFileSync(path.join(copy, `${name}.mjs`), `import ${JSON.stringify(pathToFileURL(commandPath(name)).href)};\n`);
  process.on('exit', () => rmSync(copy, { recursive: true, force: true }));
  return copy;
}

function vendoredCopyOfDist() {
  const copy = mkdtempSync(path.join(tmpdir(), 'board-vendored-'));
  for (const name of COMMANDS) copyFileSync(path.join(PACKAGE, 'dist', `${name}.mjs`), path.join(copy, `${name}.mjs`));
  process.on('exit', () => rmSync(copy, { recursive: true, force: true }));
  return copy;
}
