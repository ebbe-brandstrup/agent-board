import { isSameProcess } from '../process-identity.mjs';

/**
 * What a receiver that does not serve its member does next, where one harness process holds several conversations, each
 * with a receiver of its own, as agy does after `/new`, `/fork` and `/btw`.
 *
 * The newest conversation, the one last prompted, serves once its receiver runs. Until then, or once the conversation
 * that serves has left (`hasLeft`), another whose receiver runs does. A receiver that does not serve stands by: it hands
 * nothing over and does not end, since agy begins a turn in a conversation whose background command ends, and since agy
 * runs no hook as a conversation is dismissed or deleted, which leaves a running receiver alone to see it.
 *
 * Where no conversation is said to be the newest, as where no hook of the board's runs, the one whose receiver started
 * last serves.
 *
 * A receiver of the same conversation armed later, or of another process, displaces this one for good.
 *
 * @param {object} input
 * @param {{ receiver?: import('../ids.mjs').BoardId, session?: string, harness?: import('../process-identity.mjs').HarnessProcess, left?: boolean }} input.serving
 *   what the member's record holds, as the board's `ownPresence` reads it
 * @param {{ session: string, harness: import('../process-identity.mjs').HarnessProcess }} input.own this receiver's
 *   conversation and the process that holds it
 * @param {string | undefined} input.newest the newest conversation of that process, undefined where none is said to be
 * @param {boolean} input.starting whether this is the receiver's first look, made before it ever armed
 * @returns {'takes' | 'stands-by' | 'newer-receiver' | 'not-armed'} `takes` where it is to arm in place of
 *   the receiver that `serving` names; the last two where it is to end
 */
export function placeOf({ serving, own, newest, starting }) {
  if (isAnotherConversation(serving, own)) {
    const comesFirst = newest === own.session || (starting && newest === undefined);
    return comesFirst || serving.left === true ? 'takes' : 'stands-by';
  }
  if (starting) return 'takes';
  return serving.receiver === undefined ? 'not-armed' : 'newer-receiver';
}

/** Whether `serving` is of another conversation than `own`, held by the same harness process. */
export function isAnotherConversation(serving, own) {
  return serving.session !== undefined && serving.session !== own.session && isSameProcess(serving.harness, own.harness);
}
