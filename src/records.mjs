import { MemberId, requireMemberId } from './member-id.mjs';
import { BoardRefusal } from './refusal.mjs';
import { kinded } from './shape.mjs';

/** The kinds of fact the board records about a post. */
export const FACT_KINDS = Object.freeze(['delivered', 'read', 'answered']);

/** The serialised fields of each kind of record, besides `kind`. */
const RECORDS = {
  post: { id: 'text', from: 'text', to: 'text', text: 'string', thread: 'text', at: 'text', replyTo: 'text?' },
  fact: { id: 'text', fact: 'text', about: 'text', by: 'text', at: 'text' },
};
const MEMBER_FIELDS = ['from', 'to', 'by'];
const REFUSAL = { code: 'bad-record', what: 'a record' };

/** UTC as `Date#toISOString` writes it for a year of four digits, the form that orders as text. */
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/**
 * @typedef {Readonly<{ kind: 'post', id: string, from: MemberId, to: MemberId, text: string,
 *   thread: string, at: string, replyTo?: string }>} Post
 * @typedef {Readonly<{ kind: 'fact', id: string, fact: 'delivered' | 'read' | 'answered',
 *   about: string, by: MemberId, at: string }>} Fact
 */

/**
 * Makes a post. A reply (`replyTo` given) belongs to its parent's thread; any other post starts a
 * thread whose id is its own id.
 *
 * @param {object} input
 * @param {string} input.id the post's board-wide id
 * @param {MemberId} input.from
 * @param {MemberId} input.to
 * @param {string} input.text
 * @param {string} [input.replyTo] the id of the post this one answers
 * @param {string} input.at the time, as `Date#toISOString` writes it, with a four-digit year
 * @param {(id: string) => string | undefined} input.threadOf the thread of a known post, or
 *   undefined for an id the board does not hold
 * @returns {Post}
 * @throws {BoardRefusal} `bad-member` for a sender or recipient that is not a `MemberId`;
 *   `bad-record` for any other malformed field; `unknown-parent` when `threadOf` does not know a
 *   well-formed `replyTo`
 */
export function newPost({ id, from, to, text, replyTo, at, threadOf }) {
  const post = { kind: 'post', id, from: memberIdAsText(from), to: memberIdAsText(to), text, replyTo, at };
  refuseMalformedBeforeParentLookup(post);
  const thread = replyTo === undefined ? id : parentThread(replyTo, threadOf);
  return checkedRecord({ ...post, thread });
}

/**
 * Makes a fact: a record that something happened to a post.
 *
 * @param {object} input
 * @param {string} input.id the fact's own board-wide id
 * @param {'delivered' | 'read' | 'answered'} input.fact what happened
 * @param {string} input.about the id of the post it happened to
 * @param {MemberId} input.by the member that brought it about
 * @param {string} input.at the time, as `Date#toISOString` writes it, with a four-digit year
 * @returns {Fact}
 * @throws {BoardRefusal} `bad-member` for a `by` that is not a `MemberId`; `bad-fact` for text
 *   that names no kind in `FACT_KINDS`; `bad-record` for any other malformed field, a missing or
 *   non-text `fact` included
 */
export function newFact({ id, fact, about, by, at }) {
  return checkedRecord({ kind: 'fact', id, fact, about, by: memberIdAsText(by), at });
}

/**
 * The times at which a post was delivered, read and answered, from the given records alone. Each
 * time is the earliest record of it. A post is answered by an `answered` fact about it or by a
 * post replying to it, whichever is earlier. A time with no record is absent.
 *
 * @param {Iterable<Post | Fact>} records
 * @param {string} id the post's id
 * @returns {{ delivered?: string, read?: string, answered?: string }}
 */
export function facts(records, id) {
  const times = {};
  for (const record of records) {
    const kind = factKindAbout(record, id);
    if (kind !== undefined && isEarlier(record.at, times[kind])) times[kind] = record.at;
  }
  return times;
}

/** Times are compared as text, which orders them because every record's time has one form. */
function isEarlier(time, than) {
  return than === undefined || time < than;
}

function factKindAbout(record, id) {
  if (record.kind === 'fact' && record.about === id) return record.fact;
  if (record.kind === 'post' && record.replyTo === id) return 'answered';
  return undefined;
}

/**
 * The serialised form of a record that adapters store and exchange: one line of JSON, member ids
 * written as text.
 *
 * @param {Post | Fact} record
 * @returns {string}
 */
export function serialiseRecord(record) {
  return JSON.stringify(record);
}

/**
 * Reads one serialised record back, refusing anything `newPost` or `newFact` would not have made.
 *
 * @param {string} line
 * @returns {Post | Fact}
 * @throws {BoardRefusal} `bad-record` for text that is not one record of a known kind with exactly
 *   its fields; `bad-fact` for a `fact` of text that names no kind in `FACT_KINDS`; `bad-member` for a
 *   malformed member id
 */
export function parseRecord(line) {
  let plain;
  try {
    plain = JSON.parse(line);
  } catch (error) {
    throw new BoardRefusal('bad-record', `a record is one line of JSON: ${error.message}`);
  }
  return checkedRecord(plain);
}

function checkedRecord(plain) {
  const fields = kinded(plain, { key: 'kind', kinds: RECORDS }, REFUSAL);
  if (fields.kind === 'fact' && !FACT_KINDS.includes(fields.fact)) {
    throw new BoardRefusal('bad-fact', `a fact is ${FACT_KINDS.join(', ')}, not ${JSON.stringify(fields.fact)}`);
  }
  requireTime(fields.at);
  for (const name of MEMBER_FIELDS.filter((field) => field in fields)) fields[name] = MemberId.parse(fields[name]);
  return Object.freeze(fields);
}

function parentThread(replyTo, threadOf) {
  const thread = threadOf(replyTo);
  if (thread === undefined) {
    throw new BoardRefusal('unknown-parent', `the post ${JSON.stringify(replyTo)} this replies to is not on the board`);
  }
  return thread;
}

function refuseMalformedBeforeParentLookup(post) {
  checkedRecord({ ...post, thread: post.id });
}

function memberIdAsText(value) {
  return requireMemberId(value).toString();
}

function requireTime(value) {
  if (!TIME.test(value) || new Date(value).toISOString() !== value) {
    throw new BoardRefusal('bad-record', `a record's time is UTC as Date#toISOString writes it, not ${JSON.stringify(value)}`);
  }
}
