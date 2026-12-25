import { withoutFrames } from './receiver/frame.mjs';
import { startOf } from './turn-record.mjs';

/** @param {string} text a prompt @returns {boolean} whether it holds anything beside the board's own messages, which a person may have typed */
export const holdsWords = (text) => withoutFrames(text) !== '';

/**
 * What a session's agent is told beside a prompt, so that it can say what its reply answers: the id each
 * prompt takes on the board if the owner typed it, the owner's latest asks, and the command that files
 * the reply elsewhere than the board would by itself.
 *
 * @param {import('./turn-record.mjs').TurnRecord} record
 * @param {{ prompts: { id: string, text: string }[], member: import('./member-id.mjs').MemberId, owner: import('./member-id.mjs').MemberId, board: string }} given
 *   `prompts` those that hold words of someone's (`holdsWords`), each with its id; `board` how a shell line of the agent's runs the board
 * @returns {string | undefined} undefined where there is nothing to say: the prompt is the board's own and the owner has no ask
 */
export function noteBesidePrompt({ asks }, { prompts, member, owner, board }) {
  if (prompts.length === 0 && asks.length === 0) return undefined;
  return [
    `agent-board keeps ${owner}'s conversations with you as threads, one for each ask, and files this turn when it ends.`,
    ...(prompts.length === 1 ? [`If ${owner} typed this prompt, its message id is ${prompts[0].id}. It starts a new ask, and your closing reply answers it there, unless you say otherwise.`] : []),
    ...(prompts.length > 1 ? [`If ${owner} typed these prompts, they start one new ask, and your closing reply answers it there, unless you say otherwise. Their message ids:\n${prompts.map(({ id, text }) => `- ${id} ${JSON.stringify(startOf(withoutFrames(text)))}`).join('\n')}`] : []),
    ...(asks.length === 0 ? [] : [`${owner}'s latest asks, each by its thread:\n${asks.map(({ thread, line }) => `- ${thread} ${JSON.stringify(line)}`).join('\n')}`]),
    `If this turn is for one of those asks, or for more than one, or for none, say so before you end it: ${board} ask --as ${member} <thread|new|none>${prompts.length === 0 ? '' : ` [--message ${prompts.length === 1 ? prompts[0].id : '<message id>'}]`}. Without --message it says what your closing reply answers; with it, which ask that message belongs to.`,
  ].join('\n');
}
