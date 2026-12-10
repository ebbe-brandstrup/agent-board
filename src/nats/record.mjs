import { idsDecisionReads, requestOrUndefined } from '../forwarder/decisions.mjs';
import { parseRecord, serialiseRecord } from '../records.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { isWrittenOnce } from './board-client.mjs';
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
 * @param {object} client a forwarder's client
 * @param {{ owner: import('../member-id.mjs').MemberId, name: string, text?: string }} entry
 * @returns {Promise<import('../forwarder/decisions.mjs').RecordLookUp>}
 */
export async function recordFor(client, entry) {
  const messages = new Map();
  for (const id of idsDecisionReads(entry)) messages.set(id.toString(), await messageAt(client, id));
  const refusal = requestOrUndefined(entry.name) === undefined ? undefined : await refusalOf(client, entry.owner, entry.name);
  const read = (id) => {
    if (!messages.has(id.toString())) throw new Error(`a decision read the message ${id}, which was not read ahead of it`);
    return messages.get(id.toString());
  };
  return {
    post: (id) => read(id)?.post,
    addressed: (id) => {
      const post = read(id)?.post;
      return post === undefined ? undefined : { from: post.from, to: post.to, acknowledged: false };
    },
    facts: (id) => read(id)?.facts ?? {},
    refusal: (owner, name) => (owner.equals(entry.owner) && name === entry.name ? refusal : undefined),
  };
}

/** @returns {Promise<{ post: import('../records.mjs').Post, facts: object } | undefined>} a message by its id */
async function messageAt(client, id) {
  const indexed = await client.get(STREAM, SUBJECTS.id(id));
  if (indexed === null) return undefined;
  const address = SUBJECTS.parseAddress(indexed.string());
  const post = parseRecord((await client.get(STREAM, SUBJECTS.post(address))).string());
  const facts = {};
  for (const kind of ['delivered', 'read', 'answered']) {
    const fact = await client.get(STREAM, SUBJECTS.fact(kind, address));
    if (fact !== null) facts[kind] = parseRecord(fact.string()).at;
  }
  return { post, address, facts };
}

async function refusalOf(client, owner, name) {
  const stored = await client.get(STREAM, SUBJECTS.refused(owner, name));
  if (stored === null) return undefined;
  const { code, why } = stored.json();
  return new BoardRefusal(code, why);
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
      for (const fact of records) await client.writeOnce(SUBJECTS.fact(fact.fact, addressOf(record.post(fact.about))), serialiseRecord(fact));
      return true;
    }
    await client.batch(postRecords(record, post, records));
    return true;
  },
  refused: async (client, record, { owner, name, refusal }) => {
    if (requestOrUndefined(name) === undefined) return true;
    await client.writeOnce(SUBJECTS.refused(owner, name), JSON.stringify({ code: refusal.code, why: refusal.message }));
    return true;
  },
  acknowledged: async () => true,
  settled: async () => true,
  deferred: async () => false,
};

function postRecords(record, post, records) {
  const address = addressOf(post);
  const about = (fact) => (fact.about.equals(post.id) ? address : addressOf(record.post(fact.about)));
  const facts = records.filter((one) => one.kind === 'fact').map((fact) => ({ subject: SUBJECTS.fact(fact.fact, about(fact)), payload: serialiseRecord(fact) }));
  return [
    { subject: SUBJECTS.id(post.id), payload: SUBJECTS.post(address).slice('board.post.'.length) },
    ...facts,
    { subject: SUBJECTS.post(address), payload: serialiseRecord(post) },
  ];
}

function addressOf({ to, id, from }) {
  return { to, id, from };
}
