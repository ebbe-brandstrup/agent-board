import { MAX_KEPT } from '../turn-record.mjs';

/**
 * Where a conversation's turns begin, by step. agy tells it to a hook alone, as the turn's first model call is
 * about to be made: its transcript holds a prompt typed after a turn was aborted at a tool just as it holds one
 * sent into the turn. So the hook keeps it in the conversation's own folder, where a turn's end finds it.
 */

/**
 * @param {{ artifactDirectoryPath: string }} event a hook's event
 * @returns {string} the file of the conversation's folder its turn starts are kept in, a JSON list
 */
export function turnStartsFile({ artifactDirectoryPath }) {
  return `${artifactDirectoryPath}/scratch/agent-board-turn-starts.json`;
}

/**
 * The starts once one more turn begins. It begins with what was typed since the last start, where that ends the
 * transcript, and otherwise with the next step, as agy adds a wake to its transcript only after it asked its hooks.
 *
 * @param {number[]} starts those kept, oldest first
 * @param {{ step_index: number, type: string }[]} steps the conversation's, as its transcript holds them
 * @returns {number[]} the latest, no more than a turn record keeps the names of
 */
export function withTurnBegun(starts, steps) {
  const since = steps.slice(steps.findLastIndex(({ step_index: index, type }) => type !== 'USER_INPUT' || index <= (starts.at(-1) ?? -1)) + 1);
  const start = since[0]?.step_index ?? (steps.at(-1)?.step_index ?? -1) + 1;
  return [...starts.filter((each) => each < start), start].slice(-MAX_KEPT);
}

/**
 * @param {{ artifactDirectoryPath: string }} event
 * @param {{ readFile: (file: string) => Promise<string> }} io
 * @returns {Promise<number[]>} the starts kept; none where no turn began since the board's hooks run in the conversation
 */
export async function keptTurnStarts(event, { readFile }) {
  try {
    return JSON.parse(await readFile(turnStartsFile(event)));
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw error;
  }
}
