import { areReadWhole, isDefined } from '../grants.mjs';
import { harnessLives } from '../harness-process.mjs';
import { outcomeOf } from '../outcomes.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { followedKey, mayBeDue, stillFollowed, undeliverableFacts } from './undeliverable.mjs';

/**
 * @typedef {{ id: import('../ids.mjs').BoardId, to: import('../member-id.mjs').MemberId }} FollowedMessage
 *   a message by its id and recipient, with whatever else its board's store keeps of it
 * @typedef {{ record: object | undefined } | { unreadable: string }} RecordAsRead a record, undefined
 *   where none is held, or why what is held cannot be read
 * @typedef {object} UndeliverableStore what a board answers of the messages its forwarder follows and
 *   their recipients, and where it appends their undeliverable facts
 * @property {(cursor: unknown, progressed: () => Promise<void>) => Promise<{ messages: FollowedMessage[], cursor: unknown }>} postedSince
 *   the messages posted since `cursor`, undefined at first, and the cursor after them, calling
 *   `progressed` after each ask of the board that the messages' number makes grow; a store may leave
 *   out one that holds a fact of `OUTCOME_KINDS` already
 * @property {(message: FollowedMessage) => Promise<{ at: string } | { unreadable: string }>} deliveryOf
 *   when the message was delivered, as its delivered fact says; or why that cannot be read, the board
 *   holding no delivered fact of it or one that is no record
 * @property {(message: FollowedMessage) => Promise<Record<string, unknown>>} outcomeFactsOf the facts of
 *   `OUTCOME_KINDS` held of the message, by kind, whether or not each can be read
 * @property {(member: import('../member-id.mjs').MemberId) => Promise<RecordAsRead>} memberRecordOf
 * @property {(member: import('../member-id.mjs').MemberId) => Promise<RecordAsRead>} wakeRecordOf
 * @property {(decided: { fact: import('../records.mjs').Fact, message: FollowedMessage }[], progressed: () => Promise<void>) => Promise<number>} append
 *   appends each fact at the board's commit boundary only where its message holds neither a read nor an
 *   undeliverable fact there, calling `progressed` after each commit, and answers how many it wrote. A
 *   return recorded since the fact was decided may leave it unwritten or stand beside it, as the board's
 *   commit allows, and is the outcome either way (`outcomeOf`)
 */

/**
 * The messages a forwarder's run follows until each has an outcome, the same on every board: the
 * store gives the messages posted since the last look, and the run follows each until `outcomeOf`
 * finds its outcome among the facts the store holds of it. A run that starts follows every message
 * the store gives it from the start.
 *
 * A message's delivery is read at each look until it has been read once, and its outcome facts only
 * once it may be due its fact (`mayBeDue`), so `due`'s look at a message in its first bound whose
 * delivery was read before reads nothing of it from the store. One whose delivery cannot be read stays
 * followed, its delivery read again at each look, and why is said to `sayFault`.
 *
 * Each look calls `progressed` after each message it reads of the store, so a look's length between
 * two calls does not grow with the number of messages followed.
 *
 * @param {{ posted: (to: import('../member-id.mjs').MemberId) => void, isPartWay: (to: import('../member-id.mjs').MemberId) => boolean }} retirements
 *   the run's `settledRetirements`: `posted` is told the recipient of each message the store gives as posted,
 *   once, as the look that finds it does, since a message posted to a retired member after it was settled is
 *   returned only once that is told; and no message to a member `isPartWay` names is due, as the next pass
 *   goes on returning those
 * @returns {{ due: (store: UndeliverableStore, at: { now: number, bound: number, sayFault: import('./faults-said.mjs').SayFault, progressed: () => Promise<void> }) => Promise<(FollowedMessage & { at: string, facts: Record<string, unknown> })[]>,
 *   settled: (message: FollowedMessage) => void, followedNow: (store: UndeliverableStore, progressed: () => Promise<void>) => Promise<(FollowedMessage & { at: string | undefined, facts: Record<string, unknown> })[]> }}
 *   `due` gives the messages followed that have no outcome and may be due their fact now, each with
 *   its delivery and outcome facts; `settled` stops following one; `followedNow` gives every message
 *   followed, whether or not it may be due, each with its delivery where that was read and the
 *   outcome facts the store holds of it now. Both stop following each message whose facts they read
 *   holds its outcome.
 */
export function awaitedMessages({ posted: toldOf, isPartWay }) {
  let followed = new Map();
  let cursor;
  return {
    due: async (store, { now, bound, sayFault, progressed }) => {
      const posted = await store.postedSince(cursor, progressed);
      for (const { to } of posted.messages) toldOf(to);
      for (const message of posted.messages) if (!followed.has(followedKey(message))) followed.set(followedKey(message), { ...message });
      cursor = posted.cursor;
      for (const message of followed.values()) {
        if (message.at !== undefined) continue;
        message.at = deliveredAt(await store.deliveryOf(message), message, sayFault);
        await progressed();
      }
      const mayBeDueNow = [...followed.values()].filter(({ at, to }) => at !== undefined && !isPartWay(to) && mayBeDue(at, now, bound));
      const read = await factsReadStoppingThoseSettled(store, mayBeDueNow, progressed);
      return read.filter(({ facts }) => outcomeOf(facts) === undefined);
    },
    settled: (message) => {
      followed.delete(followedKey(message));
    },
    followedNow: (store, progressed) => factsReadStoppingThoseSettled(store, [...followed.values()], progressed),
  };

  /** Each of `messages` with the outcome facts the store holds of it now; each found with its outcome is no longer followed (`stillFollowed`). */
  async function factsReadStoppingThoseSettled(store, messages, progressed) {
    const read = [];
    for (const message of messages) {
      read.push({ ...message, facts: await store.outcomeFactsOf(message) });
      await progressed();
    }
    followed = stillFollowed(followed, read);
    return read;
  }
}

/**
 * A forwarder's part in the rule that no message ends in silence, once a pass and the same on every
 * board: it takes the messages followed that may be due their fact (`awaitedMessages`), observes each
 * recipient once, has the core decide which get their undeliverable fact now (`undeliverableFacts`),
 * and has the store append those at its commit boundary.
 *
 * What it observes of a recipient: its record, read as none where it cannot be read; whether the
 * record's harness process lives, as `here` sees it; its wake record, or why that cannot be read; and
 * whether the grants define it, or one of their tables that could not be read may (`areReadWhole`). A member's record or a wake record that cannot be read is said to
 * `sayFault` and decided as the core decides it, so none holds up the decision for another message.
 *
 * @param {UndeliverableStore} store
 * @param {ReturnType<typeof awaitedMessages>} awaited the messages the run follows
 * @param {object} pass
 * @param {() => Promise<import('../grants.mjs').Grants>} pass.grantsNow reads the grants tables, asked only once
 *   messages are found due, so a message posted since the tables came to define its recipient is never
 *   judged by tables that do not define it
 * @param {import('../timing.mjs').Timing} pass.timing its clock gives the pass's time and
 *   `leases.undeliverable` the bound, with `leases.turn`
 * @param {import('../harness-process.mjs').Host} pass.here
 * @param {import('./faults-said.mjs').SayFault} pass.sayFault
 * @param {() => Promise<void>} pass.progressed called after each message and each recipient the pass
 *   reads, and each fact the store appends, so a forwarder renews its lease and honours a stop within
 *   a pass however many messages it follows
 * @returns {Promise<number>} how many facts it wrote
 * @throws what the store raised, and what `progressed` throws
 */
export async function undeliverableDecided(store, awaited, { grantsNow, timing, here, sayFault, progressed }) {
  const { undeliverable: bound, turn: turnLease } = timing.leases;
  const now = timing.clock.now();
  const messages = await awaited.due(store, { now, bound, sayFault, progressed });
  if (messages.length === 0) return 0;
  const observed = await observedRecipients(store, messages, { grants: await grantsNow(), here, sayFault, progressed });
  const facts = undeliverableFacts({ messages, observedOf: (member) => observed.get(member.toString()), now, bound, turnLease });
  const byId = new Map(messages.map((message) => [followedKey(message), message]));
  const decided = facts.map((fact) => ({ fact, message: byId.get(followedKey({ id: fact.about })) }));
  const written = await store.append(decided, progressed);
  for (const { message } of decided) awaited.settled(message);
  return written;
}

/** What the pass observed of each recipient of `messages`, by its id's text. */
async function observedRecipients(store, messages, { grants, here, sayFault, progressed }) {
  const observed = new Map();
  for (const { to } of messages) {
    if (observed.has(to.toString())) continue;
    const memberRecord = said(await store.memberRecordOf(to), `the record of ${to}`, sayFault);
    const wakes = said(await store.wakeRecordOf(to), `the wake record of ${to}`, sayFault);
    const record = 'record' in memberRecord ? memberRecord.record : undefined;
    observed.set(to.toString(), { record, harnessLives: await harnessLives(record?.harness, here), wakes, granted: isDefined(grants, to) || !areReadWhole(grants) });
    await progressed();
  }
  return observed;
}

/** The message's delivery, or undefined where it cannot be read, which is said. */
function deliveredAt(delivery, message, sayFault) {
  return 'at' in delivery ? delivery.at : said(delivery, `the delivered fact of ${message.id}`, sayFault).at;
}

/** `read` as it is, where what could not be read is said first. */
function said(read, at, sayFault) {
  if ('unreadable' in read) sayFault(at, new BoardRefusal('bad-record', read.unreadable));
  return read;
}
