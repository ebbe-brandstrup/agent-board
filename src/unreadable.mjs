import { outcomeOf } from './outcomes.mjs';
import { FACT_KINDS, factAnswer, handedMessage } from './records.mjs';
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
 * The facts a message has once, by their kinds, each answered as `factAnswer` says and read only where
 * it is asked for. Which of them is the message's outcome (`outcomeOf`) is told from the kinds held, so
 * a fact the board holds and cannot read is one of the facts held, and refuses whoever asks for its
 * answer. Given only some of the facts held, it still says which kinds those are, and may take another
 * than the outcome for it.
 *
 * @param {Iterable<[string, () => import('./records.mjs').Fact | import('./records.mjs').RecurringFact]>} held each fact
 *   the board holds of the message, by its key (`factKey`), and what reads it
 * @returns {{ delivered?: string, read?: string, answered?: string, returned?: object, undeliverable?: object }}
 */
export function heldFacts(held) {
  const readers = Object.fromEntries([...held].filter(([key]) => FACT_KINDS.includes(key)));
  const outcome = outcomeOf(readers);
  const facts = {};
  for (const [kind, read] of Object.entries(readers)) Object.defineProperty(facts, kind, { get: () => factAnswer(read(), { isOutcome: kind === outcome }), enumerable: true });
  return facts;
}

/**
 * @param {ReturnType<typeof heldFacts>} facts
 * @returns {ReturnType<typeof heldFacts>} every one of them, read
 * @throws {BoardRefusal} `bad-record` where one of them cannot be read
 */
export const factsRead = (facts) => ({ ...facts });

/**
 * What the board answers of a message's facts: every one it has once, read, and `filed`, where a
 * post was moved: the thread it is in now, who moved it there and when.
 *
 * @param {ReturnType<typeof heldFacts>} facts
 * @param {import('./records.mjs').RecurringFact[]} log
 * @returns {ReturnType<typeof heldFacts> & { filed?: { thread: import('./ids.mjs').BoardId, by: import('./member-id.mjs').MemberId, at: string } }}
 * @throws {BoardRefusal} `bad-record` where one of them cannot be read
 */
export function factsAnswered(facts, log) {
  const filed = log.findLast(({ fact }) => fact === 'filed');
  return { ...factsRead(facts), ...(filed === undefined ? {} : { filed: { thread: filed.thread, by: filed.by, at: filed.at } }) };
}

/**
 * A message's log: the facts about it that can happen again, in the order the board recorded them.
 *
 * @param {Iterable<[string, () => import('./records.mjs').Fact | import('./records.mjs').RecurringFact]>} held as `heldFacts` takes them
 * @returns {import('./records.mjs').RecurringFact[]}
 * @throws {BoardRefusal} what reading one of them throws
 */
export function heldLog(held) {
  return [...held].filter(([key]) => !FACT_KINDS.includes(key)).sort(([one], [other]) => one - other).map(([, read]) => read());
}
