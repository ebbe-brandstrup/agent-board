import { commandPath } from '../commands.mjs';
import { startSupervised } from '../run-board.mjs';

const STOP_WHILE_READING = new URL('./stop-while-reading.mjs', import.meta.url).href;

/**
 * Starts the `board` command with `args` on the board, as a member's command, in a process that
 * stops itself inside its first whole read of a file under the board's views (`stop-while-reading.mjs`).
 *
 * @param {{ folder: string, envOf: () => Record<string, string> }} board as `newLocalBoard` gives it
 * @param {string[]} args
 * @returns {ReturnType<typeof startSupervised>} the command's process, which the case resumes
 *   (`kill('SIGCONT')`) and ends (`stop()`)
 */
export function startStoppedReader(board, args) {
  const env = { ...board.envOf(), BOARD_STOP_READING_UNDER: board.folder, NODE_OPTIONS: `--import=${STOP_WHILE_READING}` };
  return startSupervised(process.execPath, [commandPath('board'), ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
}

const STOP_BEFORE_MARK = new URL('./stop-before-mark.mjs', import.meta.url).href;

/**
 * Starts `board forward --watch 20` on the board in a process that stops itself as it is about to
 * move the publication mark the first time (`stop-before-mark.mjs`), so its first publication is
 * held with every other view written. The board must allow forwarders (`allowForwarders`).
 *
 * @param {{ folder: string, envOf: () => Record<string, string> }} board as `newLocalBoard` gives it
 * @returns {ReturnType<typeof startSupervised>} the forwarder's process, which the case resumes
 *   (`kill('SIGCONT')`) and ends (`stop()`)
 */
export function startForwarderStoppingBeforeTheMark(board) {
  const env = { ...board.envOf(), BOARD_STOP_BEFORE_MARK_UNDER: board.folder, NODE_OPTIONS: `--import=${STOP_BEFORE_MARK}` };
  return startSupervised(process.execPath, [commandPath('board'), 'forward', '--watch', '20'], { env, stdio: ['ignore', 'ignore', 'ignore'] });
}
