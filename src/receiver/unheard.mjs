import { BoardRefusal } from '../refusal.mjs';
import { handOverCommand } from './harness-rows.mjs';

/**
 * What a receiver that ends by an error nobody hears tells its session: that it ended and why, and
 * that messages to the member wait unread on the board until a session of the member's starts a
 * receiver again.
 *
 * @param {Error} error what ended it, a `BoardRefusal` named by its code
 * @returns {string}
 */
export function endedUnheard(error) {
  const why = error instanceof BoardRefusal ? `${error.code}: ${error.message}` : error.message;
  return `agent-board: the receiver for this session's messages has ended, failing with ${why}. Messages to you now wait unread on the board, and are handed to you once a session of yours starts a receiver again.`;
}

/**
 * Whether whoever started a receiver hears its answer. A receiver not started apart from its hook
 * is heard as any command is, by whoever ran it. One started apart is heard by its starter only
 * until it serves, as the starter then lets go of it, and only while the starter still reads it, as
 * a harness may end the hook first; a write its starter's pipe still takes once it has served is no
 * sign it is heard.
 *
 * @param {{ startedApart: boolean, served: boolean, reading: boolean }} facts
 * @returns {boolean}
 */
export function starterHears({ startedApart, served, reading }) {
  return !startedApart || (!served && reading);
}

/**
 * Who hears a receiver that ends by `error`: whoever started it, while it still hears the
 * receiver (`starterHears`), or else its session, told through the row's hand-over command.
 * Whether that command succeeds changes nothing, as no one else could be told.
 *
 * @param {object} harness the harness's row; one whose receiver can go unheard hands over by a command
 * @param {{ session: SessionId, error: Error, heard: boolean }} end
 * @returns {string[] | undefined} the command that tells the session, or undefined where the starter hears it
 */
export function unheardNotice(harness, { session, error, heard }) {
  return heard ? undefined : handOverCommand(harness, { session, text: endedUnheard(error) });
}
