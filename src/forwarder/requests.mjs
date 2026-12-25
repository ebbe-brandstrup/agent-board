import { checkedAttachments, MAX_ATTACHMENTS_BYTES } from '../attachments.mjs';
import { BoardId, parseRecordId, requireBoardId } from '../ids.mjs';
import { longestMemberId, MemberId, requireMemberId } from '../member-id.mjs';
import { MAX_FIELDS_BYTES, postFields } from '../post-fields.mjs';
import { FILED_BY } from '../records.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { kinded } from '../shape.mjs';
import { MAX_TEXT_BYTES, requireWithinLimit } from '../text-limit.mjs';

/**
 * The fields of each kind of request a member writes to its outbox on the local board, besides
 * `kind`. A request names no sender and no id: the sender is the member whose outbox holds it, and
 * its file's name says what it asks for (`requestFileName`).
 */
const REQUESTS = {
  post: { to: 'text', text: 'string', replyTo: 'text?', thread: 'text?', fields: 'object?', attachments: 'list?', filedBy: 'text?', recordFrom: 'text?' },
  read: {},
  acknowledge: {},
  file: { thread: 'text' },
  place: { project: 'line?', effort: 'line?' },
  finish: {},
  reopen: {},
};
const MEMBER_FIELDS = ['to', 'recordFrom'];
const ID_FIELDS = ['replyTo', 'thread'];
const REFUSAL = { code: 'bad-record', what: 'an outbox request' };

/** A board id of the longest form, for measuring what one takes. */
const ANY_ID = '0'.repeat(26);

/** The way of filing a post whose name is longest, for the same. */
const LONGEST_FILING = [...FILED_BY].sort((a, b) => b.length - a.length)[0];

/**
 * The most bytes a request's file holds: a post request between the longest member ids, with every
 * other field its sender may give and the most it may give in its own fields and attachments, and a text at the
 * limit with each byte of it escaped in the longest form JSON gives one, `\u00XX`.
 */
export const MAX_REQUEST_BYTES = Buffer.byteLength(serialiseRequest(postRequest({
  to: longestMemberId(), text: '', replyTo: BoardId.parse(ANY_ID), thread: BoardId.parse(ANY_ID), fields: {}, filedBy: LONGEST_FILING, recordFrom: longestMemberId(),
}))) + MAX_FIELDS_BYTES + MAX_ATTACHMENTS_BYTES + 6 * MAX_TEXT_BYTES;

/**
 * The most requests a member's own commands leave waiting for the forwarder at once, on either
 * adapter: its outbox's entries on the local board, its slots on NATS. An honest member has a
 * handful: a post or a read waits for its decision before its command ends.
 */
export const MAX_OUTBOX_ENTRIES = 128;

/**
 * What the file name of each kind of request says it asks the board to hold about its message,
 * besides its message's id: nothing more for a post, whose name is its own id.
 */
export const ASKS = Object.freeze({ post: undefined, read: 'read', acknowledge: 'acknowledged', file: 'filed', place: 'placed', finish: 'finished', reopen: 'reopened' });
const FILE = '.json';

/**
 * @typedef {Readonly<{ kind: 'post', to: MemberId, text: string, replyTo?: BoardId, thread?: BoardId,
 *   fields?: import('../post-fields.mjs').PostFields, attachments?: readonly string[], filedBy?: string, recordFrom?: MemberId }>} PostRequest
 * @typedef {Readonly<{ kind: 'read' }>} ReadRequest
 * @typedef {Readonly<{ kind: 'acknowledge' }>} AcknowledgeRequest
 * @typedef {Readonly<{ kind: 'file', thread: BoardId }>} FileRequest
 * @typedef {Readonly<{ kind: 'place', project?: string, effort?: string }>} PlaceRequest
 * @typedef {Readonly<{ kind: 'finish' }>} FinishRequest
 * @typedef {Readonly<{ kind: 'reopen' }>} ReopenRequest
 * @typedef {PostRequest | ReadRequest | AcknowledgeRequest | FileRequest | PlaceRequest | FinishRequest | ReopenRequest} Request
 */

/**
 * @param {object} asked
 * @param {MemberId} asked.to
 * @param {string} asked.text
 * @param {BoardId} [asked.replyTo] the post it answers
 * @param {BoardId} [asked.thread] the thread it goes into
 * @param {object} [asked.fields] its sender's own fields, as `postFields` takes them
 * @param {string[]} [asked.attachments] the path of each file sent with it, as its recipient sees it
 * @param {string} [asked.filedBy] how a post made from a turn was filed, one of `FILED_BY`
 * @param {MemberId} [asked.recordFrom] the member the post is from, where its writer records what
 *   that member said to it rather than posting as itself
 * @returns {PostRequest}
 * @throws {BoardRefusal} `bad-member` for a `to` or `recordFrom` that is not a `MemberId`;
 *   `too-large` for a text over the limit; `bad-field` for fields `postFields` refuses; `bad-record`
 *   for a `replyTo` or `thread` that is not a `BoardId`, or any other malformed field
 */
export function postRequest({ to, text, replyTo, thread, fields, attachments, filedBy, recordFrom }) {
  return checkedRequest({
    kind: 'post', to: requireMemberId(to).toString(), text, replyTo: whereGiven(replyTo, requireBoardId), thread: whereGiven(thread, requireBoardId),
    fields, attachments, filedBy, recordFrom: whereGiven(recordFrom, requireMemberId),
  });
}

function whereGiven(value, required) {
  return value === undefined ? undefined : required(value).toString();
}

/** @returns {ReadRequest} a request that its writer has read the message its file names */
export function readRequest() {
  return checkedRequest({ kind: 'read' });
}

/** @returns {AcknowledgeRequest} a request that its writer has taken the message its file names, so it is not handed over again */
export function acknowledgeRequest() {
  return checkedRequest({ kind: 'acknowledge' });
}

/**
 * @param {{ thread: BoardId }} into the thread, the post's own id where it is to head a new one
 * @returns {FileRequest} a request that the post its file names be in that thread from then on
 * @throws {BoardRefusal} `bad-record` for a thread that is not a `BoardId`
 */
export function fileRequest({ thread }) {
  return checkedRequest({ kind: 'file', thread: requireBoardId(thread).toString() });
}

/**
 * @param {{ project?: string, effort?: string }} subject at least one of them, each a short line
 * @returns {PlaceRequest} a request that the thread its file names belong to them from then on
 * @throws {BoardRefusal} `bad-record` for neither, or one that is no short line
 */
export function placeRequest({ project, effort }) {
  return checkedRequest({ kind: 'place', project, effort });
}

/** @returns {FinishRequest} a request that the thread its file names be finished for its writer */
export function finishRequest() {
  return checkedRequest({ kind: 'finish' });
}

/** @returns {ReopenRequest} a request that the thread its file names no longer be finished for its writer */
export function reopenRequest() {
  return checkedRequest({ kind: 'reopen' });
}

/** @param {Request} request @returns {string} the text of its outbox file */
export function serialiseRequest(request) {
  return JSON.stringify(request);
}

/**
 * Reads an outbox file's text back, refusing anything the functions above that make a request would
 * not have made.
 *
 * @param {string} text
 * @returns {Request}
 * @throws {BoardRefusal} `bad-record` for text that is not one request of a known kind with exactly
 *   its fields, a claimed sender included, or a `replyTo` or `thread` that is not a message id;
 *   `bad-member` for a malformed recipient or member recorded from; `bad-field` for fields the board
 *   does not take; `too-large` for a text over the limit. A refusal says which of these the
 *   text is, and quotes nothing of it, since it is shown to whoever wrote the request and the file
 *   may hold what its writer could not otherwise read.
 */
export function parseRequest(text) {
  try {
    return checkedRequest(JSON.parse(text));
  } catch (error) {
    const code = error instanceof SyntaxError ? 'bad-record' : error?.code;
    if (!(error instanceof SyntaxError || error instanceof BoardRefusal)) throw error;
    throw new BoardRefusal(code, `an outbox request ${FILE_REFUSALS[code] ?? FILE_REFUSALS['bad-record']}`);
  }
}

/** What a refusal of a request file says is wrong with it, by the refusal's code. */
const FILE_REFUSALS = {
  'bad-record': 'is one JSON object of a known kind with exactly its fields, and this file is not',
  'bad-member': 'names a member that is not a member id',
  'bad-field': 'gives the post fields the board does not take',
  'too-large': 'holds a text over the limit',
};

function checkedRequest(plain) {
  const fields = kinded(plain, { key: 'kind', kinds: REQUESTS }, REFUSAL);
  for (const name of MEMBER_FIELDS.filter((each) => each in fields)) fields[name] = MemberId.parse(fields[name]);
  for (const name of ID_FIELDS.filter((each) => each in fields)) fields[name] = BoardId.parse(fields[name]);
  if (fields.kind === 'post') checkPostRequest(fields);
  if (fields.kind === 'place' && !('project' in fields) && !('effort' in fields)) throw new BoardRefusal('bad-record', 'a thread is placed in a project, an effort or both');
  return Object.freeze(fields);
}

function checkPostRequest(fields) {
  requireWithinLimit(fields.text);
  if ('filedBy' in fields && !FILED_BY.includes(fields.filedBy)) throw new BoardRefusal('bad-record', `a post is filed by ${FILED_BY.join(', ')}, not ${JSON.stringify(fields.filedBy)}`);
  if ('fields' in fields) fields.fields = postFields(fields.fields);
  if ('attachments' in fields) fields.attachments = checkedAttachments(fields.attachments);
}

/**
 * The name of an outbox request's file. A post's request is named for the post's id, which is new
 * with each post. A request about a message or a thread, such as that its writer has read the message
 * (`read`), is named for the message, or for the thread's first post, what it asks the board to hold
 * and an attempt id of its own, so a retried request and the refusal of an earlier attempt never
 * share a name. Where what it asks for can happen again, the attempt id is the id of the fact.
 *
 * @param {{ message: BoardId, fact?: string, attempt?: BoardId }} asked `fact` and `attempt`
 *   together, or neither for a post
 * @returns {string}
 */
export function requestFileName({ message, fact, attempt }) {
  const name = fact === undefined ? requireBoardId(message).toString() : `${requireBoardId(message).factId(fact)}.${requireBoardId(attempt)}`;
  return `${name}${FILE}`;
}

/**
 * Reads an outbox file's name back.
 *
 * @param {string} name
 * @returns {Readonly<{ message: BoardId, fact?: string, attempt?: BoardId }>}
 *   what `requestFileName` was given, and the id of the record the request asks for: the post's,
 *   or the fact's about its message
 * @throws {BoardRefusal} `bad-record` for a name `requestFileName` does not write
 */
export function parseRequestFileName(name) {
  const parts = typeof name === 'string' && name.endsWith(FILE) ? name.slice(0, -FILE.length).split('.') : [];
  if (parts.length === 1) return Object.freeze({ message: BoardId.parse(parts[0]) });
  if (parts.length === 3) {
    const { message, fact } = parseRecordId(`${parts[0]}.${parts[1]}`);
    return Object.freeze({ message, fact, attempt: BoardId.parse(parts[2]) });
  }
  throw new BoardRefusal('bad-record', `an outbox file is named <message id>.json for a post, or <message id>.<fact>.<attempt id>.json, not ${JSON.stringify(name)}`);
}
