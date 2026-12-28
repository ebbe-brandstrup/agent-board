import { MAX_KEPT } from '../turn-record.mjs';

/** The source agy gives a step a hook added. */
export const BY_A_HOOK = 'SYSTEM_SDK';
/** The type agy gives a step its user typed. */
const TYPED = 'USER_INPUT';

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
 * @param {{ step_index: number, type: string, source?: string }[]} steps the conversation's, as its transcript holds them
 * @returns {number[]} the latest, no more than a turn record keeps the names of
 */
export function withTurnBegun(starts, steps) {
  const start = typedSince(starts, steps)[0]?.step_index ?? (steps.at(-1)?.step_index ?? -1) + 1;
  return [...starts.filter((each) => each < start), start].slice(-MAX_KEPT);
}

/**
 * Whether the turn about to begin was begun by a prompt its user typed, rather than by the end of a background command,
 * whose notice agy adds to its transcript only after it asked its hooks.
 *
 * @param {number[]} starts those kept of the turns before it, oldest first
 * @param {{ step_index: number, type: string, source?: string }[]} steps as for `withTurnBegun`
 * @returns {boolean}
 */
export function begunByAPrompt(starts, steps) {
  return typedSince(starts, steps).length > 0;
}

/** The prompts typed since the last turn began that end the transcript, but for what hooks told the model after them. */
function typedSince(starts, steps) {
  const waits = ({ step_index: index, type, source }) => (type === TYPED || source === BY_A_HOOK) && index > (starts.at(-1) ?? -1);
  return steps.slice(steps.findLastIndex((step) => !waits(step)) + 1).filter(({ type }) => type === TYPED);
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
