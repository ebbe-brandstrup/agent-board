import { noMessage } from '../forwarder/message-shown.mjs';
import { FACT_KINDS, parseFactOf, parsePostOf } from '../records.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { factTimesOf, readOrStandIn, unreadableMessage } from '../unreadable.mjs';
import { STREAM } from './layout.mjs';
import { postFilters } from './permissions.mjs';
import { SUBJECTS } from './subjects.mjs';

/**
 * What a member's own reads of the board's record find, judged: the one place that says what of a
 * stored message is one of the board's, whose it is, and what a member is told where it cannot be
 * read. A record's subject says which message it is of and who that is between, so that is known of a
 * record whatever it holds, and its content is read only for a member that may read the message.
 */

/**
 * The message `id`, where the member may read it.
 *
 * @param {object} client the member's client, with its `permissions`
 * @param {import('../ids.mjs').BoardId} id
 * @returns {Promise<{ isToTheMember: boolean, subjectOf: (fact: string) => string, post: () => import('../records.mjs').Post,
 *   facts: () => Promise<{ delivered?: string, read?: string, answered?: string }> } | undefined>} undefined
 *   where the board holds none, or one the member may not read, which the member cannot tell apart.
 *   `subjectOf(fact)` matches that fact of it alone. `post()` gives the post and `facts()` the times
 *   of its facts (`factTimesOf`), each refused as it is read, as `unreadableMessage` says, for what is
 *   held and cannot be read, as on every board
 */
export async function readableMessage(client, id) {
  for (const filter of postFilters(client.permissions)) {
    const subject = SUBJECTS.withId(filter, id);
    const post = await recordAt(client, subject, (stored) => postOf(stored, { id }));
    if (post === undefined) continue;
    const subjectOf = (fact) => subject.replace('board.post.', `board.fact.${fact}.`);
    return { isToTheMember: filter === SUBJECTS.postsTo(client.member), subjectOf, post: given(id, post), facts: () => factsAt(client, id, subjectOf) };
  }
  return undefined;
}

/**
 * @returns {Promise<NonNullable<Awaited<ReturnType<typeof readableMessage>>>>} the message `id`
 * @throws {BoardRefusal} `unknown-message` where the board holds no message of that id the member may
 *   read, the same answer whether it holds one the member may not read or none
 */
export async function shownMessage(client, id) {
  const found = await readableMessage(client, id);
  if (found === undefined) throw noMessage(id);
  return found;
}

/** The times of the message's facts, each read as it is asked for, as `factTimesOf` gives them. */
async function factsAt(client, id, subjectOf) {
  const held = [];
  for (const kind of FACT_KINDS) {
    const fact = await recordAt(client, subjectOf(kind), (stored) => parseFactOf(stored.string(), { id, kind }));
    if (fact !== undefined) held.push([kind, () => given(id, fact)().at]);
  }
  return factTimesOf(held);
}

/**
 * @param {{ to: import('../member-id.mjs').MemberId, id: import('../ids.mjs').BoardId, from: import('../member-id.mjs').MemberId }} address
 * @returns {Promise<import('../records.mjs').Post | undefined>} the post at `address`, undefined where the board holds none there
 * @throws {BoardRefusal} as `unreadableMessage` says, for one held there that cannot be read
 */
export async function postAt(client, address) {
  const post = await recordAt(client, SUBJECTS.post(address), (stored) => postOf(stored, address));
  return post === undefined ? undefined : given(address.id, post)();
}

/** @returns {Promise<boolean>} whether the board holds a record at `subject`, one that cannot be read among them: that a message was read is said by the record being there */
export async function isHeldAt(client, subject) {
  return (await recordAt(client, subject, () => true)) !== undefined;
}

/**
 * A stored message of the board's record as a member that may read it is given it, in a listing, a
 * history or a hand-over.
 *
 * @param {Readonly<import('./stored-messages.mjs').StoredMessage>} stored
 * @returns {import('../records.mjs').Post | import('../records.mjs').Fact | ReturnType<typeof import('../unreadable.mjs').standInFor> | undefined}
 *   the record, or the stand-in of the message it is of; undefined for one whose subject names no message
 */
export function itemOf(stored) {
  const named = namedBy(stored.subject);
  if (named === undefined) return undefined;
  return readOrStandIn(named.id, given(named.id, read(() => (named.kind === undefined ? postOf(stored, named) : parseFactOf(stored.string(), named)))));
}

/** What a record's subject says it is: its message's address, and for a fact its kind; undefined where it names no message. */
function namedBy(subject) {
  try {
    return subject.startsWith('board.fact.') ? SUBJECTS.parseFact(subject) : SUBJECTS.parsePost(subject);
  } catch (error) {
    if (error instanceof BoardRefusal) return undefined;
    throw error;
  }
}

const postOf = (stored, held) => parsePostOf(stored.string(), held);

/** The record at `subject` as `read` gives it; undefined where the board holds none. */
async function recordAt(client, subject, parse) {
  const stored = await client.get(STREAM, subject);
  return stored === null ? undefined : read(() => parse(stored));
}

/** What `parse` gives, as a value, or why what is held is no record of the board's; a fault of the code is thrown as it is. */
function read(parse) {
  try {
    return { value: parse() };
  } catch (error) {
    if (error instanceof BoardRefusal) return { refused: error };
    throw error;
  }
}

/** Gives what was read of the message `id`, or refuses as `unreadableMessage` says, never in the reader's words, which may quote what is stored. */
const given = (id, { value, refused }) => () => {
  if (refused !== undefined) throw unreadableMessage(id);
  return value;
};
