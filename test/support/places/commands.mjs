import { copyFileSync, cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { COMMANDS } from '../../../scripts/commands.mjs';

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

/** The files of the agy plugin's folder that its sources hold; the commands it runs are built or, from `bin`, imported. */
const AGY_PLUGIN_COMMANDS = ['board', 'board-agy-hook', 'board-receive'];

let agyPlugin;

/**
 * @returns {string} the agy plugin's folder, as the suites run it: from `dist`, the build's
 *   `agy-plugin` folder copied to a temporary folder outside the package with nothing beside it;
 *   from `bin`, a folder holding the plugin's sources, whose commands run the files of `bin`
 */
export function agyPluginPath() {
  agyPlugin ??= FROM === 'dist' ? vendoredAgyPlugin() : agyPluginOverBin();
  return agyPlugin;
}

function vendoredAgyPlugin() {
  const copy = mkdtempSync(path.join(tmpdir(), 'board-agy-plugin-'));
  cpSync(path.join(PACKAGE, 'dist', 'agy-plugin'), copy, { recursive: true });
  process.on('exit', () => rmSync(copy, { recursive: true, force: true }));
  return copy;
}

function agyPluginOverBin() {
  const copy = mkdtempSync(path.join(tmpdir(), 'board-agy-plugin-'));
  cpSync(path.join(PACKAGE, 'plugins', 'agy'), copy, { recursive: true });
  for (const name of AGY_PLUGIN_COMMANDS) writeFileSync(path.join(copy, `${name}.mjs`), `import ${JSON.stringify(pathToFileURL(commandPath(name)).href)};\n`);
  process.on('exit', () => rmSync(copy, { recursive: true, force: true }));
  return copy;
}

function vendoredCopyOfDist() {
  const copy = mkdtempSync(path.join(tmpdir(), 'board-vendored-'));
  for (const name of COMMANDS) copyFileSync(path.join(PACKAGE, 'dist', `${name}.mjs`), path.join(copy, `${name}.mjs`));
  process.on('exit', () => rmSync(copy, { recursive: true, force: true }));
  return copy;
}
