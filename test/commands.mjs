import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { COMMANDS } from '../scripts/commands.mjs';

/**
 * The folder the suites run the package's commands from: `bin`, the source, unless
 * `BOARD_COMMANDS_FROM=dist` asks for the one-file build. The build is run from a copy in a
 * temporary folder outside the package, holding the commands' files and nothing else, so a suite
 * shows each file works vendored alone, with nothing installed beside it.
 */
const FROM = process.env.BOARD_COMMANDS_FROM ?? 'bin';
if (!['bin', 'dist'].includes(FROM)) throw new Error(`BOARD_COMMANDS_FROM is bin or dist, not ${JSON.stringify(FROM)}`);

const PACKAGE = fileURLToPath(new URL('..', import.meta.url));
const folder = FROM === 'bin' ? path.join(PACKAGE, 'bin') : vendoredCopyOfDist();

/** @param {string} name one of the package's commands @returns {string} the path of that command's file */
export function commandPath(name) {
  if (!COMMANDS.includes(name)) throw new Error(`${JSON.stringify(name)} is not one of the package's commands: ${COMMANDS.join(', ')}`);
  return path.join(folder, `${name}.mjs`);
}

function vendoredCopyOfDist() {
  const copy = mkdtempSync(path.join(tmpdir(), 'board-vendored-'));
  for (const name of COMMANDS) copyFileSync(path.join(PACKAGE, 'dist', `${name}.mjs`), path.join(copy, `${name}.mjs`));
  process.on('exit', () => rmSync(copy, { recursive: true, force: true }));
  return copy;
}
