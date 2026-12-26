import { idsDecisionReads, refusedDecision, requestOrUndefined, threadAskedOf } from '../forwarder/decisions.mjs';
import { requestFileName } from '../forwarder/requests.mjs';
import { givenOr, readOr } from '../forwarder/faults-said.mjs';
import { FACT_KINDS, factKey, parseFactOf, parsePostOf, serialiseRecord } from '../records.mjs';
import { BoardRefusal, isOfOneMessage, recordedRefusal } from '../refusal.mjs';
import { parsedJson, shaped } from '../shape.mjs';
import { heldFacts, heldLog, unreadableMessage, unreadableRefusal } from '../unreadable.mjs';
import { isWrittenOnce } from './stream-writes.mjs';
import { STREAM } from './layout.mjs';
import { heldUnderTheFirst } from './stored-messages.mjs';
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
 * It never refuses for a record that cannot be read: it says so to `sayFault`, and the look-up gives the
 * reason only where the decision asks for what the record held, so the decision's own order says who
 * is told. The reason a member is given names the message and quotes nothing stored.
 *
 * @param {object} client a forwarder's client
 * @param {{ owner: import('../member-id.mjs').MemberId, name: string, text?: string }} entry
 * @param {{ filters: () => string[], sayFault: import('../forwarder/faults-said.mjs').SayFault, progressed?: () => Promise<void> }} reading `filters`
 *   gives those of the posts the request's member may read, asked for only where the record of a
 *   message's id does not lead to its post; `sayFault` is told each record that cannot be read, by its subject;
 *   `progressed` is called after each fact read of a message's log, which has no bound
 * @returns {Promise<import('../forwarder/decisions.mjs').RecordLookUp>} whose `refusal` is the stored
 *   message, unread, since a decision asks only whether there is one
 * @throws what the server or the connection raised, and what `progressed` throws, and nothing for what the board holds
 */
export async function recordFor(client, entry, { filters, sayFault, progressed = async () => {} }) {
  const messages = new Map();
  for (const id of idsDecisionReads(entry)) messages.set(id.toString(), await messageAt(client, id, { filters, sayFault, progressed }));
  const refusal = requestOrUndefined(entry.name) === undefined ? undefined : await storedAt(client, SUBJECTS.refused(entry.owner, entry.name), () => true, sayFault);
  const thread = threadAskedOf(entry.name);
  const hadPost = thread !== undefined && await hadPostIn(client, thread, entry.owner);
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
    log: (id) => read(id)?.log() ?? [],
    hadPostIn: (asked, member) => {
      if (thread?.equals(asked) !== true || !member.equals(entry.owner)) throw new Error(`a decision asked whether ${member} had a post in ${asked}, which was not read ahead of it`);
      return hadPost;
    },
    refusal: (owner, name) => (owner.equals(entry.owner) && name === entry.name ? refusal : undefined),
  };
}

/** Whether a post to or from the member was ever in the thread, asked of the stream's leader. */
async function hadPostIn(client, thread, member) {
  for (const filter of SUBJECTS.ofMemberInThread(thread, member)) if (await client.first(STREAM, filter) !== null) return true;
  return false;
}

/**
 * A message by its id: its address, and its post, the facts it has once (`heldFacts`) and its log
 * (`heldLog`), each given where asked
 * for, or thrown why it cannot be. Where the record of its id does not lead to its post, the post is
 * looked for as the request's member finds it itself, by its id among those it may read, so what the
 * member is told of a message is the same whether it asks the board or the forwarder.
 *
 * @returns {Promise<{ address?: object, post: () => import('../records.mjs').Post, facts: () => object, log: () => object[] } | undefined>}
 *   no address for an id the board holds whose post is found neither way; undefined for an id the board does not hold
 */
async function messageAt(client, id, { filters, sayFault, progressed }) {
  const indexed = await storedAt(client, SUBJECTS.id(id), (text) => addressOfMessage(id, text), sayFault);
  if (indexed === undefined) return undefined;
  const found = await postIndexed(client, id, indexed.value, sayFault) ?? await postAmong(client, id, filters(), sayFault);
  if (found === undefined) return { post: () => { throw unreadableMessage(id); }, facts: () => ({}), log: () => [] };
  const given = (read) => givenOr(read, () => unreadableMessage(id));
  const facts = [];
  const added = async (key) => {
    const fact = await storedAt(client, SUBJECTS.fact(key, found.address), (text) => parseFactOf(text, { id, key }), sayFault);
    if (fact !== undefined) facts.push([key, () => given(fact)]);
    return fact !== undefined;
  };
  for (const kind of FACT_KINDS) await added(kind);
  for (let number = 1; await added(String(number)); number += 1) await progressed();
  return { address: found.address, post: () => given(found.post), facts: () => heldFacts(facts), log: () => heldLog(facts) };
}

/** The post at the address the record of its id gives; undefined where that could not be read, or the board holds no post there, which is said. */
async function postIndexed(client, id, address, sayFault) {
  if (address === undefined) return undefined;
  const found = await postAddressed(client, address, sayFault);
  if (found === undefined) sayFault(SUBJECTS.id(id), new BoardRefusal('bad-record', `the board holds no post at the address ${SUBJECTS.id(id)} names`));
  return found;
}

/** The post of the message `id` among those `filters` match, undefined for none. */
async function postAmong(client, id, filters, sayFault) {
  const stored = await heldUnderTheFirst(filters, (filter) => client.first(STREAM, SUBJECTS.withId(filter, id)));
  return stored === undefined ? undefined : postAddressed(client, SUBJECTS.parsePost(stored.subject), sayFault);
}

async function postAddressed(client, address, sayFault) {
  const post = await storedAt(client, SUBJECTS.post(address), (text) => parsePostOf(text, address), sayFault);
  return post === undefined ? undefined : { address, post };
}

function addressOfMessage(id, text) {
  const address = SUBJECTS.parseAddress(text);
  if (!address.id.equals(id)) throw new BoardRefusal('bad-record', `the address is another message's, ${address.id}`);
  return address;
}

/**
 * The record stored at a subject, read by `parse`.
 *
 * @template T
 * @param {object} client
 * @param {string} subject
 * @param {(text: string) => T} parse
 * @param {(at: string, error: unknown) => void} sayFault
 * @returns {Promise<{ value: T } | { error: unknown } | undefined>} as `readOr` reads it; undefined where none is stored
 * @throws what the server or the connection raised
 */
export async function storedAt(client, subject, parse, sayFault) {
  const stored = await client.get(STREAM, subject);
  return stored === null ? undefined : readOr(subject, () => parse(stored.string()), sayFault);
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
  return stored === null ? undefined : readRefusal(stored, { owner, name });
}

const REFUSAL = { code: 'text', why: 'string', ofOneMessage: 'boolean' };

function readRefusal(stored, { owner, name }) {
  const unreadable = { code: 'bad-record', what: 'the recorded refusal' };
  try {
    return recordedRefusal(shaped(parsedJson(stored.string(), unreadable), REFUSAL, unreadable));
  } catch (error) {
    if (!(error instanceof BoardRefusal)) throw error;
    return unreadableRefusal({ owner, name });
  }
}

/**
 * Appends a decision's outcome. A post's records, its facts (its delivered fact and, for a reply, the
 * facts it records about its parent, its answered and read facts), the record of its id and its place in its thread go in one atomic batch, the post
 * last; a read is one record; a fact that can happen again goes in one batch with its request's outcome and, where it
 * files a post into a thread it was never in, the post's place there; a refusal is kept under its request's name, where that is a request's name.
 * Every record is written once: a batch or record another forwarder wrote first is refused by the stream,
 * and the decision is left to be found settled at the next pass. A post refused so for a record the board
 * holds under its id while it holds no message of that id, which no forwarder leaves, would be refused so
 * at every pass, so the request is refused instead.
 *
 * @param {object} client a forwarder's client
 * @param {import('../forwarder/decisions.mjs').RecordLookUp} record what the decision read
 * @param {import('../forwarder/decisions.mjs').Decision} decision
 * @param {import('../forwarder/faults-said.mjs').SayFault} sayFault told of such a record
 * @returns {Promise<string | undefined>} the outcome the request is done with: held, or one that never
 *   will be on this board; undefined where it waits for a later pass
 */
export async function append(client, record, decision, sayFault) {
  const post = decision.records?.find((one) => one.kind === 'post');
  try {
    return await APPEND[decision.outcome](client, record, decision) ? decision.outcome : undefined;
  } catch (error) {
    if (!isWrittenOnce(error)) throw error;
    if (post === undefined || await wasWrittenByAnother(client, record, decision)) return undefined;
  }
  const refusal = unreadableMessage(post.id);
  sayFault(SUBJECTS.id(post.id), new BoardRefusal('bad-record', `the board holds a record of a message ${post.id}, and no message under that id`));
  return append(client, record, refusedDecision({ owner: post.recordedBy ?? post.from, name: requestFileName({ message: post.id }) }, refusal), sayFault);
}

/**
 * Whether another forwarder's decision is why a post's batch was refused: it recorded the same post,
 * whose id it then holds, since a batch is written whole, or a fact the batch records about the
 * parent, its answered or read fact. Asked of the
 * stream's leader, which refused the batch.
 */
async function wasWrittenByAnother(client, record, { records }) {
  const post = records.find((one) => one.kind === 'post');
  const aboutTheParent = records.filter((one) => one.kind === 'fact' && !one.about.equals(post.id)).map((fact) => factSubject(record, fact));
  for (const subject of [SUBJECTS.id(post.id), ...aboutTheParent]) if (await client.first(STREAM, subject) !== null) return true;
  return false;
}

/** The subject of a fact about a message the decision read. */
const factSubject = (record, fact) => SUBJECTS.fact(factKey(fact), addressOf(record, fact.about));

const addressOf = (record, id) => ({ ...record.addressed(id), id });

const APPEND = {
  recorded: async (client, record, { records }) => {
    const post = records.find((one) => one.kind === 'post');
    if (post === undefined) {
      for (const fact of records) await factWritten(client, record, fact);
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

/**
 * Writes a fact no post is recorded with. One a post has once is the same fact whoever wrote it; one
 * in a log is refused where another forwarder wrote the log's next first, and is decided again.
 */
async function factWritten(client, record, fact) {
  if (fact.number === undefined) await client.writeOnce(factSubject(record, fact), serialiseRecord(fact));
  else await client.batch(logRecords(record, fact));
}

function logRecords(record, fact) {
  const request = requestFileName({ message: fact.about, fact: fact.fact, attempt: fact.id });
  return [
    ...(joinsForTheFirstTime(record, fact) ? [inThread(fact.thread, addressOf(record, fact.about))] : []),
    { subject: SUBJECTS.done(fact.by, request), payload: JSON.stringify({ number: fact.number }) },
    { subject: factSubject(record, fact), payload: serialiseRecord(fact) },
  ];
}

/** Whether a fact files its post into a thread it was never in, so the post has no place there yet. */
function joinsForTheFirstTime(record, { fact, about, thread }) {
  return fact === 'filed' && !record.post(about).thread.equals(thread) && !record.log(about).some((earlier) => earlier.fact === 'filed' && earlier.thread.equals(thread));
}

const inThread = (thread, address) => ({ subject: SUBJECTS.inThread(thread, address), payload: SUBJECTS.address(address) });

function postRecords(record, post, records) {
  const address = { to: post.to, id: post.id, from: post.from };
  const subjectOf = (fact) => (fact.about.equals(post.id) ? SUBJECTS.fact(factKey(fact), address) : factSubject(record, fact));
  const facts = records.filter((one) => one.kind === 'fact').map((fact) => ({ subject: subjectOf(fact), payload: serialiseRecord(fact) }));
  return [
    { subject: SUBJECTS.id(post.id), payload: SUBJECTS.address(address) },
    inThread(post.thread, address),
    ...facts,
    { subject: SUBJECTS.post(address), payload: serialiseRecord(post) },
  ];
}
