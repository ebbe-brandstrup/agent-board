import { factAnswer, handedMessage } from './records.mjs';
import { BoardRefusal, isOfOneMessage, ofOneMessage } from './refusal.mjs';

/**
 * What the board says of what it holds and cannot read, the same on every board and to every member:
 * which message or request it is, and nothing that is stored, since what is stored there may be anything.
 */

/**
 * The refusal of a member's request that needs the part of a message the board cannot read. It is of
 * the one message, so whoever asks about many goes on to the next. Only a member that may read the
 * message is told it; any other is answered as of a message the board does not hold.
 *
 * @param {import('./ids.mjs').BoardId | string} id the message's id
 * @returns {BoardRefusal} `bad-record`
 */
export function unreadableMessage(id) {
  return ofOneMessage(new BoardRefusal('bad-record', `the board holds the message ${id} and cannot read its record of it, which its sender may post again under another id`));
}

/**
 * What the board gives in the place of a message, or of a fact about one, that it cannot read,
 * wherever it gives messages one after another: so the rest are given, and which one it was is told.
 *
 * @param {import('./ids.mjs').BoardId} id the message's id
 * @returns {Readonly<{ id: import('./ids.mjs').BoardId, unreadable: string }>} `unreadable`, why, as `unreadableMessage` says it
 */
export function standInFor(id) {
  return Object.freeze({ id, unreadable: unreadableMessage(id).message });
}

/** @returns {boolean} whether `item`, as the board gives one, stands for a message that cannot be read */
export function isStandIn(item) {
  return item.unreadable !== undefined;
}

/** @returns {object} a post as it is handed to its recipient (`handedMessage`), and a stand-in as it is */
export function handedItem(item) {
  return isStandIn(item) ? item : handedMessage(item);
}

/**
 * What `read` gives of the message `id`, or its stand-in where `read` refuses the one message as unreadable.
 *
 * @template T
 * @param {import('./ids.mjs').BoardId} id
 * @param {() => T} read
 * @returns {T | ReturnType<typeof standInFor>}
 * @throws any other error of `read`
 */
export function readOrStandIn(id, read) {
  try {
    return read();
  } catch (error) {
    return standInWhereUnreadable(id)(error);
  }
}

/** @returns {(error: unknown) => ReturnType<typeof standInFor>} what answers a failed read of the message `id` as `readOrStandIn` does, for a read that is waited on */
export function standInWhereUnreadable(id) {
  return (error) => {
    if (error instanceof BoardRefusal && error.code === 'bad-record' && isOfOneMessage(error)) return standInFor(id);
    throw error;
  };
}

/**
 * The refusal of a request the board refused for a reason it recorded and cannot read.
 *
 * @param {{ owner: import('./member-id.mjs').MemberId, name: string }} request
 * @returns {BoardRefusal} `bad-record`
 */
export function unreadableRefusal({ owner, name }) {
  return new BoardRefusal('bad-record', `the board refused ${owner}'s request ${name}, and cannot read the reason it recorded; a new request, such as a post under another id, is decided afresh`);
}

/**
 * A message's facts by their kinds, each answered as `factAnswer` says and read only where it is
 * asked for: a fact the board holds and cannot read is one of the facts held, and refuses whoever asks
 * for its answer.
 *
 * @param {Iterable<[string, () => import('./records.mjs').Fact]>} held each fact the board holds of the
 *   message, by its kind, and what reads it
 * @returns {{ delivered?: string, read?: string, answered?: string, undeliverable?: object }}
 */
export function heldFacts(held) {
  const facts = {};
  for (const [kind, read] of held) Object.defineProperty(facts, kind, { get: () => factAnswer(read()), enumerable: true });
  return facts;
}

/**
 * @param {ReturnType<typeof heldFacts>} facts
 * @returns {ReturnType<typeof heldFacts>} every one of them, read
 * @throws {BoardRefusal} `bad-record` where one of them cannot be read
 */
export const factsRead = (facts) => ({ ...facts });
