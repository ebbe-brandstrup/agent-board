import { BoardId, requireBoardId } from './ids.mjs';
import { MemberId, requireMemberId } from './member-id.mjs';
import { BoardRefusal } from './refusal.mjs';
import { kinded } from './shape.mjs';

/** The kinds of fact the board records about a post. */
export const FACT_KINDS = Object.freeze(['delivered', 'read', 'answered']);

/**
 * What the board verified a post's sender by, recorded with the post by the forwarder that decides it:
 * the operating-system user that owns the sender's outbox, which the grants name for it; the sender's
 * credential, the only one the server lets write its requests; or nothing beyond the grants, which
 * take any outbox in the member's folder as the member's.
 */
export const VERIFIED_BY = Object.freeze(['os-user', 'credential', 'grants-alone']);

/** The serialised fields of each kind of record, besides `kind`. */
const RECORDS = {
  post: { id: 'text', from: 'text', to: 'text', text: 'string', verifiedBy: 'text', thread: 'text', at: 'time', replyTo: 'text?' },
  fact: { id: 'text', fact: 'text', about: 'text', by: 'text', at: 'time' },
};
const MEMBER_FIELDS = ['from', 'to', 'by'];
const BOARD_ID_FIELDS = ['id', 'thread', 'replyTo', 'about'];
const REFUSAL = { code: 'bad-record', what: 'a record' };

/**
 * @typedef {Readonly<{ kind: 'post', id: BoardId, from: MemberId, to: MemberId, text: string,
 *   verifiedBy: 'os-user' | 'credential' | 'grants-alone', thread: BoardId, at: string, replyTo?: BoardId }>} Post
 * @typedef {Readonly<{ kind: 'fact', id: string, fact: 'delivered' | 'read' | 'answered',
 *   about: BoardId, by: MemberId, at: string }>} Fact a fact's `id` is `about.factId(fact)`
 */

/**
 * Makes a post. A reply (`replyTo` given) belongs to its parent's thread; any other post starts a
 * thread whose id is its own id.
 *
 * @param {object} input
 * @param {BoardId} input.id the id its sender gave it
 * @param {MemberId} input.from
 * @param {MemberId} input.to
 * @param {string} input.text
 * @param {'os-user' | 'credential' | 'grants-alone'} input.verifiedBy what the board verified its sender by, one of `VERIFIED_BY`
 * @param {BoardId} [input.replyTo] the id of the post this one answers
 * @param {string} input.at the time, as `Date#toISOString` writes it, with a four-digit year
 * @param {(id: BoardId) => BoardId | undefined} input.threadOf the thread of a known post, or
 *   undefined for an id the board does not hold
 * @returns {Post}
 * @throws {BoardRefusal} `bad-member` for a sender or recipient that is not a `MemberId`;
 *   `bad-record` for an id or `replyTo` that is not a `BoardId`, a `verifiedBy` not in `VERIFIED_BY`,
 *   or any other malformed field; `unknown-parent` when `threadOf` does not know a well-formed `replyTo`
 */
export function newPost({ id, from, to, text, verifiedBy, replyTo, at, threadOf }) {
  const post = { kind: 'post', id: boardIdAsText(id), from: memberIdAsText(from), to: memberIdAsText(to), text, verifiedBy, replyTo: replyTo === undefined ? undefined : boardIdAsText(replyTo), at };
  refuseMalformedBeforeParentLookup(post);
  const thread = replyTo === undefined ? id : parentThread(replyTo, threadOf);
  return checkedRecord({ ...post, thread: boardIdAsText(thread) });
}

/**
 * Makes a fact: a record that something happened to a post. Its id is the post's id and the fact's
 * kind, so a post has one fact of each kind however often it is recorded.
 *
 * @param {object} input
 * @param {'delivered' | 'read' | 'answered'} input.fact what happened
 * @param {BoardId} input.about the id of the post it happened to
 * @param {MemberId} input.by the member that brought it about
 * @param {string} input.at the time, as `Date#toISOString` writes it, with a four-digit year
 * @returns {Fact}
 * @throws {BoardRefusal} `bad-member` for a `by` that is not a `MemberId`; `bad-fact` for text
 *   that names no kind in `FACT_KINDS`; `bad-record` for an `about` that is not a `BoardId`, or any
 *   other malformed field, a missing or non-text `fact` included
 */
export function newFact({ fact, about, by, at }) {
  const subject = requireBoardId(about);
  return checkedRecord({ kind: 'fact', id: typeof fact === 'string' ? subject.factId(fact) : undefined, fact, about: subject.toString(), by: memberIdAsText(by), at });
}

/**
 * A post as the board hands it to its recipient: its id, sender, thread and text, and what the board
 * verified its sender by.
 *
 * @param {Post} post
 * @returns {{ id: BoardId, from: MemberId, thread: BoardId, text: string, verifiedBy: string }}
 */
export function handedMessage({ id, from, thread, text, verifiedBy }) {
  return { id, from, thread, text, verifiedBy };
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
 * @throws {BoardRefusal} as `recordFromJson`, and `bad-record` for text that is not JSON
 */
export function parseRecord(line) {
  let plain;
  try {
    plain = JSON.parse(line);
  } catch (error) {
    throw new BoardRefusal('bad-record', `a record is one line of JSON: ${error.message}`);
  }
  return recordFromJson(plain);
}

/**
 * Reads one record from the value its serialised line parses to.
 *
 * @param {unknown} plain
 * @returns {Post | Fact}
 * @throws {BoardRefusal} `bad-record` for anything but one record of a known kind with exactly its
 *   fields, a message id that is not a ULID, or a fact whose id is not its message's id and kind;
 *   `bad-fact` for a `fact` of text that names no kind in `FACT_KINDS`; `bad-member` for a malformed
 *   member id
 */
export function recordFromJson(plain) {
  return checkedRecord(plain);
}

/**
 * Reads the post a board holds as the message `held` names. A whole record that is another message's
 * is no record of this one, so it is refused as any other damage is.
 *
 * @param {string} text
 * @param {{ id: BoardId, from?: MemberId, to?: MemberId }} held whose post it is held as, as far as the board knows it
 * @returns {Post}
 * @throws {BoardRefusal} as `parseRecord`, and `bad-record` for any other record
 */
export function parsePostOf(text, { id, from, to }) {
  const post = parseRecord(text);
  if (post.kind !== 'post' || !post.id.equals(id) || from?.equals(post.from) === false || to?.equals(post.to) === false) {
    throw new BoardRefusal('bad-record', `the record held as the post of ${id} is another's`);
  }
  return post;
}

/**
 * Reads the fact a board holds as `kind` of the message `id`.
 *
 * @param {string} text
 * @param {{ id: BoardId, kind: string }} held
 * @returns {Fact}
 * @throws {BoardRefusal} as `parseRecord`, and `bad-record` for any other record
 */
export function parseFactOf(text, { id, kind }) {
  const fact = parseRecord(text);
  if (fact.kind !== 'fact' || fact.fact !== kind || !fact.about.equals(id)) throw new BoardRefusal('bad-record', `the record held as the ${kind} fact of ${id} is another's`);
  return fact;
}

function checkedRecord(plain) {
  const fields = kinded(plain, { key: 'kind', kinds: RECORDS }, REFUSAL);
  if (fields.kind === 'post' && !VERIFIED_BY.includes(fields.verifiedBy)) {
    throw new BoardRefusal('bad-record', `a post's sender is verified by ${VERIFIED_BY.join(', ')}, not ${JSON.stringify(fields.verifiedBy)}`);
  }
  if (fields.kind === 'fact' && !FACT_KINDS.includes(fields.fact)) {
    throw new BoardRefusal('bad-fact', `a fact is ${FACT_KINDS.join(', ')}, not ${JSON.stringify(fields.fact)}`);
  }
  for (const name of MEMBER_FIELDS.filter((field) => field in fields)) fields[name] = MemberId.parse(fields[name]);
  for (const name of BOARD_ID_FIELDS.filter((field) => field in fields && !(fields.kind === 'fact' && field === 'id'))) fields[name] = BoardId.parse(fields[name]);
  if (fields.kind === 'fact' && fields.id !== fields.about.factId(fields.fact)) {
    throw new BoardRefusal('bad-record', `a fact's id is its message's id and its kind, ${fields.about.factId(fields.fact)}, not ${JSON.stringify(fields.id)}`);
  }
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

function boardIdAsText(value) {
  return requireBoardId(value).toString();
}

function memberIdAsText(value) {
  return requireMemberId(value).toString();
}
