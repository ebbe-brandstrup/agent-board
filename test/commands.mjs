import { fileURLToPath } from 'node:url';

/**
 * The folder the suites run the package's commands from: `bin`, the source, unless
 * `BOARD_COMMANDS_FROM=dist` asks for the one-file build, so the same suites prove the files other
 * tools vendor.
 */
const FROM = process.env.BOARD_COMMANDS_FROM ?? 'bin';
if (!['bin', 'dist'].includes(FROM)) throw new Error(`BOARD_COMMANDS_FROM is bin or dist, not ${JSON.stringify(FROM)}`);

/** @param {'board' | 'board-receive' | 'board-read'} name @returns {string} the path of that command's file */
export function commandPath(name) {
  return fileURLToPath(new URL(`../${FROM}/${name}.mjs`, import.meta.url));
}
