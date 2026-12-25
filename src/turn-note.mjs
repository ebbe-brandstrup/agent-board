import { withoutFrames } from './receiver/frame.mjs';

/**
 * What a session's agent is told beside a prompt, so that it can say what its reply answers: the id the
 * prompt takes on the board if the owner typed it, the owner's latest asks, and the command that files
 * the reply elsewhere than the board would by itself.
 *
 * @param {import('./turn-record.mjs').TurnRecord} record
 * @param {{ id: string, text: string, member: import('./member-id.mjs').MemberId, owner: import('./member-id.mjs').MemberId }} prompt
 *   the prompt's id and its whole text
 * @returns {string | undefined} undefined where there is nothing to say: the prompt is the board's own and the owner has no ask
 */
export function noteBesidePrompt({ asks }, { id, text, member, owner }) {
  const mayBeTyped = withoutFrames(text) !== '';
  if (!mayBeTyped && asks.length === 0) return undefined;
  return [
    `agent-board keeps ${owner}'s conversations with you as threads, one for each ask, and files this turn when it ends.`,
    ...(mayBeTyped ? [`If ${owner} typed this prompt, its message id is ${id}. It starts a new ask, and your closing reply answers it there, unless you say otherwise.`] : []),
    ...(asks.length === 0 ? [] : [`${owner}'s latest asks, each by its thread:\n${asks.map(({ thread, line }) => `- ${thread} ${JSON.stringify(line)}`).join('\n')}`]),
    `If this turn is for one of those asks, or for more than one, or for none, say so before you end it: board ask <thread|new|none> --as ${member}${mayBeTyped ? ` [--message ${id}]` : ''}. Without --message it says what your closing reply answers; with it, which ask that message belongs to.`,
  ].join('\n');
}
