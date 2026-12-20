import { idsDecisionReads, requestOrUndefined } from '../forwarder/decisions.mjs';
import { parseRecord, serialiseRecord } from '../records.mjs';
import { BoardRefusal, isOfOneMessage, ofOneMessage, recordedRefusal } from '../refusal.mjs';
import { parsedJson, shaped } from '../shape.mjs';
import { isWrittenOnce } from './stream-writes.mjs';
import { isOfTheBoard } from './failures.mjs';
import { STREAM } from './layout.mjs';
import { SUBJECTS } from './subjects.mjs';

/**
 * The NATS board's record as its forwarder reads and writes it: what a decision needs, read ahead
 * of it, and each decision's outcome, appended at the subjects its records' identities give them.
 */

/**
 * What the record holds about the messages a request's decision reads (`idsDecisionReads`), read
 * now, as the shared decision reads a record (`RecordLookUp`). Asked about any other message, it
 * throws, since a decision that reads one would be deciding on what was not read.
 *
 * It never refuses for a record that cannot be read: it says so to `unread`, and the look-up gives the
 * reason only where the decision asks for what the record held, so the decision's own order says who
 * is told. An id whose address cannot be read, or has no post of that id, is held and nobody's
 * (`addressed`). The reason a member is given names the message and quotes nothing stored.
 *
 * @param {object} client a forwarder's client
 * @param {{ owner: import('../member-id.mjs').MemberId, name: string, text?: string }} entry
 * @param {(at: string, error: unknown) => void} unread told each record that cannot be read, by its
 *   subject, with what reading it threw (`readOr`)
 * @returns {Promise<import('../forwarder/decisions.mjs').RecordLookUp>} whose `refusal` is the stored
 *   message, unread, since a decision asks only whether there is one
 * @throws what the server or the connection raised, and nothing for what the board holds
 */
export async function recordFor(client, entry, unread) {
  const messages = new Map();
  for (const id of idsDecisionReads(entry)) messages.set(id.toString(), await messageAt(client, id, unread));
  const refusal = requestOrUndefined(entry.name) === undefined ? undefined : await storedAt(client, SUBJECTS.refused(entry.owner, entry.name), () => true, unread);
  const read = (id) => {
    if (!messages.has(id.toString())) throw new Error(`a decision read the message ${id}, which was not read ahead of it`);
    return messages.get(id.toString());
  };
  return {
    post: (id) => read(id)?.post(),
    addressed: (id) => {
      const message = read(id);
      return message === undefined ? undefined : { from: message.address?.from, to: message.address?.to, acknowledged: false };
    },
    facts: (id) => read(id)?.facts() ?? {},
    refusal: (owner, name) => (owner.equals(entry.owner) && name === entry.name ? refusal : undefined),
  };
}

/**
 * A message by its id: its address, and its post and the times of its facts, each given where asked
 * for, or thrown why it cannot be.
 *
 * @returns {Promise<{ address?: object, post: () => import('../records.mjs').Post, facts: () => object } | undefined>}
 *   no address where the id's cannot be read, or names no post of that id; undefined for an id the board does not hold
 */
async function messageAt(client, id, unread) {
  const indexed = await storedAt(client, SUBJECTS.id(id), (text) => addressOfMessage(id, text), unread);
  if (indexed === undefined) return undefined;
  const given = ({ value, error }) => {
    if (error === undefined) return value;
    throw error instanceof BoardRefusal ? unreadableMessage(id) : error;
  };
  if (indexed.error !== undefined) return { post: () => given(indexed), facts: () => given(indexed) };
  const address = indexed.value;
  const post = await storedAt(client, SUBJECTS.post(address), parseRecord, unread);
  if (post === undefined) {
    const error = new BoardRefusal('bad-record', `the board holds no post at the address ${SUBJECTS.id(id)} names`);
    unread(SUBJECTS.id(id), error);
    return { post: () => given({ error }), facts: () => given({ error }) };
  }
  const facts = [];
  for (const kind of ['delivered', 'read', 'answered']) {
    const fact = await storedAt(client, SUBJECTS.fact(kind, address), (text) => parseRecord(text).at, unread);
    if (fact !== undefined) facts.push([kind, fact]);
  }
  return { address, post: () => given(post), facts: () => Object.fromEntries(facts.map(([kind, fact]) => [kind, given(fact)])) };
}

function addressOfMessage(id, text) {
  const address = SUBJECTS.parseAddress(text);
  if (!address.id.equals(id)) throw new BoardRefusal('bad-record', `the address is another message's, ${address.id}`);
  return address;
}

function unreadableMessage(id) {
  return ofOneMessage(new BoardRefusal('bad-record', `the board cannot read its record of the message ${id}; the output of its forwarder says why`));
}

/**
 * The record stored at a subject, read by `parse`.
 *
 * @template T
 * @param {object} client
 * @param {string} subject
 * @param {(text: string) => T} parse
 * @param {(at: string, error: unknown) => void} unread
 * @returns {Promise<{ value: T } | { error: unknown } | undefined>} as `readOr` reads it; undefined where none is stored
 * @throws what the server or the connection raised
 */
async function storedAt(client, subject, parse, unread) {
  let stored;
  try {
    stored = await client.get(STREAM, subject);
  } catch (error) {
    if (isOfTheBoard(error)) throw error;
    return readOr(subject, () => { throw error; }, unread);
  }
  return stored === null ? undefined : readOr(subject, () => parse(stored.string()), unread);
}

/**
 * Reads something the board holds, giving whatever reading it throws as a value, and saying it: what
 * is held may be anything, so a reading may fail in a way nobody foresaw.
 *
 * @template T
 * @param {string} at where the board holds it
 * @param {() => T} read refuses, as a `BoardRefusal`, what is not in its form; anything else it throws is a fault of its own
 * @param {(at: string, error: unknown) => void} unread
 * @returns {{ value: T } | { error: unknown }}
 */
export function readOr(at, read, unread) {
  try {
    return { value: read() };
  } catch (error) {
    unread(at, error);
    return { error };
  }
}

/**
 * The refusal recorded for a member's request, marked as of one message where it was recorded so. A
 * refusal whose record cannot be read is one all the same, so its member is told that its request was
 * refused and why the reason is not known.
 *
 * @param {object} client the member's own client
 * @param {import('../member-id.mjs').MemberId} owner
 * @param {string} name the request's name
 * @returns {Promise<BoardRefusal | undefined>} undefined where none is recorded; `bad-record` for one that cannot be read
 */
export async function refusalOf(client, owner, name) {
  const stored = await client.get(STREAM, SUBJECTS.refused(owner, name));
  return stored === null ? undefined : readRefusal(stored.string(), { owner, name });
}

const REFUSAL = { code: 'text', why: 'string', ofOneMessage: 'boolean' };

function readRefusal(text, { owner, name }) {
  const unreadable = { code: 'bad-record', what: 'the recorded refusal' };
  try {
    return recordedRefusal(shaped(parsedJson(text, unreadable), REFUSAL, unreadable));
  } catch (error) {
    if (!(error instanceof BoardRefusal)) throw error;
    return new BoardRefusal('bad-record', `the board refused ${owner}'s request ${name}, and cannot read the reason it recorded (${error.message}); a new request, such as a post under another id, is decided afresh`);
  }
}

/**
 * Appends a decision's outcome. A post's records, its facts (its delivered fact and, for a reply
 * that answers its parent, the parent's answered fact) and the record of its id go in one atomic
 * batch, the post last;
 * a read is one record; a refusal is kept under its request's name, where that is a request's name.
 * Every record is written once: a batch or record another forwarder wrote first is refused by the
 * stream, and the decision is left to be found settled at the next pass.
 *
 * @param {object} client a forwarder's client
 * @param {import('../forwarder/decisions.mjs').RecordLookUp} record what the decision read
 * @param {import('../forwarder/decisions.mjs').Decision} decision
 * @returns {Promise<boolean>} whether the request is done with: its outcome is held, or it never
 *   will be on this board; false where it waits for a later pass
 */
export async function append(client, record, decision) {
  try {
    return await APPEND[decision.outcome](client, record, decision);
  } catch (error) {
    if (isWrittenOnce(error)) return false;
    throw error;
  }
}

const APPEND = {
  recorded: async (client, record, { records }) => {
    const post = records.find((one) => one.kind === 'post');
    if (post === undefined) {
      for (const fact of records) await client.writeOnce(SUBJECTS.fact(fact.fact, { ...record.addressed(fact.about), id: fact.about }), serialiseRecord(fact));
      return true;
    }
    await client.batch(postRecords(record, post, records));
    return true;
  },
  refused: async (client, record, { owner, name, refusal }) => {
    if (requestOrUndefined(name) === undefined) return true;
    await client.writeOnce(SUBJECTS.refused(owner, name), JSON.stringify({ code: refusal.code, why: refusal.message, ofOneMessage: isOfOneMessage(refusal) }));
    return true;
  },
  acknowledged: async () => true,
  settled: async () => true,
  deferred: async () => false,
};

function postRecords(record, post, records) {
  const address = { to: post.to, id: post.id, from: post.from };
  const about = (fact) => (fact.about.equals(post.id) ? address : { ...record.addressed(fact.about), id: fact.about });
  const facts = records.filter((one) => one.kind === 'fact').map((fact) => ({ subject: SUBJECTS.fact(fact.fact, about(fact)), payload: serialiseRecord(fact) }));
  return [
    { subject: SUBJECTS.id(post.id), payload: SUBJECTS.post(address).slice('board.post.'.length) },
    ...facts,
    { subject: SUBJECTS.post(address), payload: serialiseRecord(post) },
  ];
}
