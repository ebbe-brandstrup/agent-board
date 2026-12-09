import { BoardId, parseRecordId, requireBoardId } from '../ids.mjs';
import { longestMemberId, MemberId, requireMemberId } from '../member-id.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { kinded } from '../shape.mjs';
import { MAX_TEXT_BYTES, requireWithinLimit } from '../text-limit.mjs';

/**
 * The fields of each kind of request a member writes to its outbox on the local board, besides
 * `kind`. A request names no sender and no id: the sender is the member whose outbox holds it, and
 * its file's name says what it asks for (`requestFileName`).
 */
const REQUESTS = {
  post: { to: 'text', text: 'string', replyTo: 'text?' },
  read: {},
  acknowledge: {},
};
const REFUSAL = { code: 'bad-record', what: 'an outbox request' };

/** A board id of the longest form, for measuring what one takes. */
const ANY_ID = '0'.repeat(26);

/**
 * The most bytes a request's file holds: a post request to the longest member id, with a parent,
 * and a text at the limit with each byte of it escaped in the longest form JSON gives one, `\u00XX`.
 */
export const MAX_REQUEST_BYTES = Buffer.byteLength(serialiseRequest(postRequest({ to: longestMemberId(), text: '', replyTo: BoardId.parse(ANY_ID) }))) + 6 * MAX_TEXT_BYTES;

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
export const ASKS = Object.freeze({ post: undefined, read: 'read', acknowledge: 'acknowledged' });
const FILE = '.json';

/**
 * @typedef {Readonly<{ kind: 'post', to: MemberId, text: string, replyTo?: BoardId }>} PostRequest
 * @typedef {Readonly<{ kind: 'read' }>} ReadRequest
 * @typedef {Readonly<{ kind: 'acknowledge' }>} AcknowledgeRequest
 * @typedef {PostRequest | ReadRequest | AcknowledgeRequest} Request
 */

/**
 * @param {{ to: MemberId, text: string, replyTo?: BoardId }} fields
 * @returns {PostRequest}
 * @throws {BoardRefusal} `bad-member` for a `to` that is not a `MemberId`; `too-large` for a text
 *   over the limit; `bad-record` for a `replyTo` that is not a `BoardId`, or any other malformed field
 */
export function postRequest({ to, text, replyTo }) {
  return checkedRequest({ kind: 'post', to: requireMemberId(to).toString(), text, replyTo: replyTo === undefined ? undefined : requireBoardId(replyTo).toString() });
}

/** @returns {ReadRequest} a request that its writer has read the message its file names */
export function readRequest() {
  return checkedRequest({ kind: 'read' });
}

/** @returns {AcknowledgeRequest} a request that its writer has taken the message its file names, so it is not handed over again */
export function acknowledgeRequest() {
  return checkedRequest({ kind: 'acknowledge' });
}

/** @param {Request} request @returns {string} the text of its outbox file */
export function serialiseRequest(request) {
  return JSON.stringify(request);
}

/**
 * Reads an outbox file's text back, refusing anything `postRequest`, `readRequest` or
 * `acknowledgeRequest` would not have made.
 *
 * @param {string} text
 * @returns {Request}
 * @throws {BoardRefusal} `bad-record` for text that is not one request of a known kind with exactly
 *   its fields, a claimed sender included, or a `replyTo` that is not a message id; `bad-member` for
 *   a malformed recipient; `too-large` for a text over the limit. A refusal says which of these the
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
  'bad-member': "names a recipient that is not a member id",
  'too-large': 'holds a text over the limit',
};

function checkedRequest(plain) {
  const fields = kinded(plain, { key: 'kind', kinds: REQUESTS }, REFUSAL);
  if (fields.kind === 'post') {
    fields.to = MemberId.parse(fields.to);
    if (fields.replyTo !== undefined) fields.replyTo = BoardId.parse(fields.replyTo);
    requireWithinLimit(fields.text);
  }
  return Object.freeze(fields);
}

/**
 * The name of an outbox request's file. A post's request is named for the post's id, which is new
 * with each post. A request about a message, that its writer has read it (`read`) or taken it
 * (`acknowledged`), is named for the message, what it asks the board to hold and an attempt id of
 * its own, so a retried request and the refusal of an earlier attempt never share a name.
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
