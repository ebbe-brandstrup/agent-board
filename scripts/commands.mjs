import { readFileSync } from 'node:fs';

/**
 * The package's commands, as `bin` in `package.json` names them: the one list the build, the
 * document checks and the suites take them from.
 *
 * @type {readonly string[]}
 */
export const COMMANDS = Object.freeze(Object.keys(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).bin));
