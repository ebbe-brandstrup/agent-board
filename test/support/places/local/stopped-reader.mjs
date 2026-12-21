import { commandPath } from '../commands.mjs';
import { startWatched } from '../run-board.mjs';
import { envOver } from '../../values/command-env.mjs';

const STOP_WHILE_READING = new URL('./stop-while-reading.mjs', import.meta.url).href;

/**
 * Starts the `board` command with `args` on the board, as a member's command, in a process that
 * stops itself inside its first whole read of a file under the board's views (`stop-while-reading.mjs`).
 *
 * @param {{ folder: string, envOf: () => Record<string, string> }} board as `newLocalBoard` gives it
 * @param {string[]} args
 * @returns {ReturnType<typeof startWatched>} the command's process, which the case resumes
 *   (`kill('SIGCONT')`) and ends (`stop()`)
 */
export function startStoppedReader(board, args) {
  const env = envOver(board.envOf(), { BOARD_STOP_READING_UNDER: board.folder, NODE_OPTIONS: `--import=${STOP_WHILE_READING}` });
  return startWatched(process.execPath, [commandPath('board'), ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
}

const STOP_BEFORE_MARK = new URL('./stop-before-mark.mjs', import.meta.url).href;

/**
 * Starts `board forward --watch 20` on the board in a process that stops itself as it is about to
 * move the publication mark the first time (`stop-before-mark.mjs`), so its first publication is
 * held with every other view written. The board must allow forwarders (`allowForwarders`).
 *
 * @param {{ folder: string, envOf: () => Record<string, string> }} board as `newLocalBoard` gives it
 * @returns {ReturnType<typeof startWatched>} the forwarder's process, which the case resumes
 *   (`kill('SIGCONT')`) and ends (`stop()`)
 */
export function startForwarderStoppingBeforeTheMark(board) {
  const env = envOver(board.envOf(), { BOARD_STOP_BEFORE_MARK_UNDER: board.folder, NODE_OPTIONS: `--import=${STOP_BEFORE_MARK}` });
  return startWatched(process.execPath, [commandPath('board'), 'forward', '--watch', '20'], { env, stdio: ['ignore', 'ignore', 'ignore'] });
}

const STOP_AT_NO_FORM = new URL('./stop-at-no-form.mjs', import.meta.url).href;

/**
 * Starts the `board` command with `args` on the board folder `folder`, reached with `env`, in a
 * process that stops itself once its first read of the folder's `form` finds none
 * (`stop-at-no-form.mjs`).
 *
 * @param {string} folder the board folder
 * @param {Record<string, string>} env the environment that reaches the board
 * @param {string[]} args
 * @returns {ReturnType<typeof startWatched>} the command's process, which the case resumes
 *   (`kill('SIGCONT')`) and ends (`stop()`)
 */
export function startStoppedAtNoForm(folder, env, args) {
  return startWatched(process.execPath, [commandPath('board'), ...args], { env: envOver(env, { BOARD_STOP_AT_NO_FORM_IN: folder, NODE_OPTIONS: `--import=${STOP_AT_NO_FORM}` }), stdio: ['ignore', 'pipe', 'pipe'] });
}
