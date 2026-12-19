import { BoardId, requireBoardId } from './ids.mjs';
import { MemberId, requireMemberId } from './member-id.mjs';
import { postFields } from './post-fields.mjs';
import { BoardRefusal } from './refusal.mjs';
import { kinded } from './shape.mjs';
import { isLineWithin } from './short-line.mjs';

/** The kinds of fact a post has at most once. */
export const FACT_KINDS = Object.freeze(['delivered', 'read', 'answered']);

/**
 * The kinds of fact that can happen to one thing again, each with the fields it takes besides those
 * every fact has. `filed` is about a post and says which thread it is in from then on. The others are
 * about a thread, named by its first post's id: `placed` says which project and effort it belongs to,
 * at least one of them, and `finished` and `reopened` are its member's own word on it.
 */
export const RECURRING_FACTS = Object.freeze({
  filed: Object.freeze({ thread: 'text' }),
  placed: Object.freeze({ project: 'line?', effort: 'line?' }),
  finished: Object.freeze({}),
  reopened: Object.freeze({}),
});

/**
 * What the board verified a post's sender by, recorded with the post by the forwarder that decides it:
 * the operating-system user that owns the sender's outbox, which the grants name for it; the sender's
 * credential, the only one the server lets write its requests; nothing beyond the grants, which
 * take any outbox in the member's folder as the member's; or nothing but the word of the member that
 * recorded the post, which the post names.
 */
export const VERIFIED_BY = Object.freeze(['os-user', 'credential', 'grants-alone', 'recorded']);

/**
 * How a post made from a session's turn came to be in its thread: the agent named the thread, the
 * rule for a turn it said nothing about chose it, or nothing tied the post to any thread.
 */
export const FILED_BY = Object.freeze(['agent', 'default', 'unfiled']);

/** The most characters in the path of one attachment. */
const MAX_PATH_LENGTH = 1024;

/** The serialised fields of each kind of record, besides `kind`, and besides those a recurring fact adds. */
const POST = {
  id: 'text', from: 'text', to: 'text', text: 'string', verifiedBy: 'text', thread: 'text', at: 'time', replyTo: 'text?',
  recordedBy: 'text?', project: 'line?', effort: 'line?', fields: 'object?', attachments: 'list?', filedBy: 'text?',
};
const FACT = { id: 'text', fact: 'text', about: 'text', by: 'text', at: 'time' };
const MEMBER_FIELDS = ['from', 'to', 'by', 'recordedBy'];
const REFUSAL = { code: 'bad-record', what: 'a record' };

/**
 * @typedef {'os-user' | 'credential' | 'grants-alone' | 'recorded'} VerifiedBy
 * @typedef {Readonly<{ kind: 'post', id: BoardId, from: MemberId, to: MemberId, text: string,
 *   verifiedBy: VerifiedBy, thread: BoardId, at: string, replyTo?: BoardId, recordedBy?: MemberId,
 *   project?: string, effort?: string, fields?: import('./post-fields.mjs').PostFields,
 *   attachments?: readonly string[], filedBy?: 'agent' | 'default' | 'unfiled' }>} Post
 * @typedef {Readonly<{ kind: 'fact', id: string, fact: 'delivered' | 'read' | 'answered',
 *   about: BoardId, by: MemberId, at: string }>} Fact a fact's `id` is `about.factId(fact)`
 * @typedef {Readonly<{ kind: 'fact', id: BoardId, fact: 'filed' | 'placed' | 'finished' | 'reopened',
 *   about: BoardId, by: MemberId, at: string, thread?: BoardId, project?: string, effort?: string }>} RecurringFact
 */

/**
 * Makes a post. It belongs to the thread it is given, else to its parent's where it is a reply
 * (`replyTo` given), and otherwise starts a thread whose id is its own id.
 *
 * @param {object} input
 * @param {BoardId} input.id the id its sender gave it
 * @param {MemberId} input.from
 * @param {MemberId} input.to
 * @param {string} input.text
 * @param {VerifiedBy} input.verifiedBy what the board verified its sender by, one of `VERIFIED_BY`
 * @param {MemberId} [input.recordedBy] the member that recorded it for its sender, given exactly
 *   where `verifiedBy` is `recorded`
 * @param {BoardId} [input.thread] the thread it is posted into; whether the board holds it, and
 *   whether the sender may post there, is the caller's to have settled
 * @param {BoardId} [input.replyTo] the id of the post this one answers
 * @param {unknown} [input.fields] the sender's own fields, as `postFields` takes them
 * @param {{ project?: string, effort?: string }} [input.stamp] what the grants say the post is for,
 *   each a short line (`isShortLine`)
 * @param {string[]} [input.attachments] the absolute path of each file sent with it, as its
 *   recipient sees it, at least one
 * @param {'agent' | 'default' | 'unfiled'} [input.filedBy] how a post made from a turn was filed,
 *   one of `FILED_BY`
 * @param {string} input.at the time, as `Date#toISOString` writes it, with a four-digit year
 * @param {(id: BoardId) => BoardId | undefined} input.threadOf the thread of a known post, or
 *   undefined for an id the board does not hold
 * @returns {Post}
 * @throws {BoardRefusal} `bad-member` for a sender, recipient or recorder that is not a `MemberId`;
 *   `bad-field` for fields `postFields` refuses; `bad-record` for an id, `thread` or `replyTo` that is
 *   not a `BoardId`, a `verifiedBy` not in `VERIFIED_BY`, or any other malformed field;
 *   `unknown-parent` when `threadOf` does not know a well-formed `replyTo`, a given thread or not
 */
export function newPost({ id, from, to, text, verifiedBy, recordedBy, thread, replyTo, fields, stamp = {}, attachments, filedBy, at, threadOf }) {
  const post = {
    kind: 'post', id: boardIdAsText(id), from: memberIdAsText(from), to: memberIdAsText(to), text, verifiedBy,
    recordedBy: whereGiven(recordedBy, memberIdAsText), replyTo: whereGiven(replyTo, boardIdAsText),
    project: stamp.project, effort: stamp.effort, fields, attachments, filedBy, at,
  };
  const given = whereGiven(thread, boardIdAsText);
  refuseMalformedBeforeParentLookup(post);
  const inherited = replyTo === undefined ? id : parentThread(replyTo, threadOf);
  return checkedRecord({ ...post, thread: given ?? boardIdAsText(inherited) });
}

/**
 * Makes a fact a post has once: a record that something happened to it. Its id is the post's id and the fact's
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
  refuseOtherKinds(fact, FACT_KINDS);
  return checkedRecord({ kind: 'fact', id: typeof fact === 'string' ? subject.factId(fact) : undefined, fact, about: subject.toString(), by: memberIdAsText(by), at });
}

/**
 * Makes a fact that can happen again, as a post is moved twice. Its id is given, so the same fact
 * sent twice is one fact, and two facts of one kind about one thing are two.
 *
 * @param {object} input
 * @param {BoardId} input.id the fact's own id
 * @param {'filed' | 'placed' | 'finished' | 'reopened'} input.fact what happened, a key of `RECURRING_FACTS`
 * @param {BoardId} input.about the id of the post, or of the thread, it happened to
 * @param {MemberId} input.by the member that brought it about
 * @param {string} input.at the time, as `Date#toISOString` writes it, with a four-digit year
 * @param {BoardId} [input.thread] for `filed`, the thread the post is in from then on
 * @param {string} [input.project] for `placed`, a short line (`isShortLine`)
 * @param {string} [input.effort] for `placed`, a short line
 * @returns {RecurringFact}
 * @throws {BoardRefusal} `bad-member` for a `by` that is not a `MemberId`; `bad-fact` for text that
 *   names no recurring fact; `bad-record` for an id, `about` or `thread` that is not a `BoardId`, a
 *   field its kind does not take or lacks, a `placed` fact with neither project nor effort, or any
 *   other malformed field
 */
export function newRecurringFact({ id, fact, about, by, at, thread, project, effort }) {
  refuseOtherKinds(fact, Object.keys(RECURRING_FACTS));
  return checkedRecord({ kind: 'fact', id: boardIdAsText(id), fact, about: boardIdAsText(about), by: memberIdAsText(by), at, thread: whereGiven(thread, boardIdAsText), project, effort });
}

/**
 * The times at which a post was delivered, read and answered, from the given records alone: each
 * the earliest fact of its kind about the post. A time with no fact is absent, and a recurring fact
 * gives none.
 *
 * @param {Iterable<Post | Fact | RecurringFact>} records
 * @param {BoardId} id the post's id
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
  return record.kind === 'fact' && FACT_KINDS.includes(record.fact) && record.about.equals(id) ? record.fact : undefined;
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
 * @param {Post | Fact | RecurringFact} record
 * @returns {string}
 */
export function serialiseRecord(record) {
  return JSON.stringify(record);
}

/**
 * Reads one serialised record back, refusing anything `newPost`, `newFact` or `newRecurringFact` would not have made.
 *
 * @param {string} line
 * @returns {Post | Fact | RecurringFact}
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
 * @returns {Post | Fact | RecurringFact}
 * @throws {BoardRefusal} `bad-record` for anything but one record of a known kind with exactly its
 *   fields, a message id that is not a ULID, a recorded post that names no recorder or another post
 *   that names one, or a fact a post has once whose id is not its message's id and kind; `bad-fact`
 *   for a `fact` of text that names no kind of fact; `bad-field` for a post's fields that `postFields`
 *   refuses; `bad-member` for a malformed member id
 */
export function recordFromJson(plain) {
  return checkedRecord(plain);
}

function checkedRecord(plain) {
  const fields = kinded(plain, { key: 'kind', kinds: { post: POST, fact: factShape(plain?.fact) } }, REFUSAL);
  for (const name of MEMBER_FIELDS.filter((field) => field in fields)) fields[name] = MemberId.parse(fields[name]);
  return Object.freeze(fields.kind === 'post' ? checkedPost(fields) : checkedFact(fields));
}

function factShape(fact) {
  return isRecurring(fact) ? { ...FACT, ...RECURRING_FACTS[fact] } : FACT;
}

function isRecurring(fact) {
  return typeof fact === 'string' && Object.hasOwn(RECURRING_FACTS, fact);
}

function checkedPost(fields) {
  if (!VERIFIED_BY.includes(fields.verifiedBy)) refuseRecord(`a post's sender is verified by ${VERIFIED_BY.join(', ')}, not ${JSON.stringify(fields.verifiedBy)}`);
  if ((fields.verifiedBy === 'recorded') !== ('recordedBy' in fields)) refuseRecord('a post names the member that recorded it exactly where it is verified by "recorded"');
  if ('filedBy' in fields && !FILED_BY.includes(fields.filedBy)) refuseRecord(`a post is filed by ${FILED_BY.join(', ')}, not ${JSON.stringify(fields.filedBy)}`);
  if ('attachments' in fields) fields.attachments = checkedAttachments(fields.attachments);
  if ('fields' in fields) fields.fields = postFields(fields.fields);
  return withBoardIds(fields, ['id', 'thread', 'replyTo']);
}

function checkedAttachments(paths) {
  if (paths.length === 0 || !paths.every(isAttachmentPath)) refuseRecord(`a post's attachments are absolute paths, at least one, each one line of at most ${MAX_PATH_LENGTH} characters`);
  return Object.freeze([...paths]);
}

function isAttachmentPath(path) {
  return isLineWithin(path, MAX_PATH_LENGTH) && path.startsWith('/');
}

function checkedFact(fields) {
  if (isRecurring(fields.fact)) return checkedRecurringFact(fields);
  refuseOtherKinds(fields.fact, [...FACT_KINDS, ...Object.keys(RECURRING_FACTS)]);
  withBoardIds(fields, ['about']);
  const id = fields.about.factId(fields.fact);
  if (fields.id !== id) refuseRecord(`a fact's id is its message's id and its kind, ${id}, not ${JSON.stringify(fields.id)}`);
  return fields;
}

function checkedRecurringFact(fields) {
  if (fields.fact === 'placed' && !('project' in fields) && !('effort' in fields)) refuseRecord('a thread is placed in a project, an effort or both');
  return withBoardIds(fields, ['id', 'about', 'thread']);
}

/** Refuses text that names none of `kinds`; a kind that is not text is left to the record's shape to refuse. */
function refuseOtherKinds(fact, kinds) {
  if (typeof fact === 'string' && !kinds.includes(fact)) throw new BoardRefusal('bad-fact', `a fact is ${kinds.join(', ')}, not ${JSON.stringify(fact)}`);
}

function withBoardIds(fields, names) {
  for (const name of names.filter((each) => each in fields)) fields[name] = BoardId.parse(fields[name]);
  return fields;
}

function refuseRecord(why) {
  throw new BoardRefusal('bad-record', why);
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

function whereGiven(value, read) {
  return value === undefined ? undefined : read(value);
}
