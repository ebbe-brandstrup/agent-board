import { readOr } from '../forwarder/faults-said.mjs';
import { BoardId } from '../ids.mjs';
import { MemberId } from '../member-id.mjs';
import { isFactKey, parseFactOf, parsePostOf } from '../records.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { unreadableRefusal } from '../unreadable.mjs';

/**
 * The rows of the local board's record, read: what each column is trusted for, and what becomes of a
 * row whose columns hold something else, as a hand or a failing disk may leave them. The columns say
 * which record a row is and who its message is between; the text has to agree with them to be read as
 * that record. Whatever cannot be read is said to `sayFault` and given as a value, so no row fails the
 * rows beside it.
 *
 * @typedef {import('../forwarder/faults-said.mjs').SayFault} SayFault
 */

/** The longest name a file system takes, in bytes, which every request's name was once. */
const LONGEST_FILE_NAME = 255;

/** @returns {boolean} whether the columns name a message and a record it can have, its post or a fact by its key (`isFactKey`), so the row can be given to anyone */
export function isNamed(id, kind, sayFault) {
  return readOr('a message named in the record', () => {
    BoardId.parse(id);
    if (kind !== 'post' && !isFactKey(kind)) throw new BoardRefusal('bad-record', `a record of ${id} is of no kind the board records`);
    return true;
  }, sayFault).value === true;
}

/**
 * @param {{ id: string, sender: unknown, recipient: unknown, record?: unknown }} row a post's, its id one `isNamed` takes
 * @param {SayFault} sayFault
 * @returns {{ sender?: MemberId, recipient?: MemberId, read: { value: import('../records.mjs').Post } | { error: unknown } }}
 *   who it is between, as far as the columns say, and the post; `read` is of use only where the row holds `record`
 */
export function postRow(row, sayFault) {
  const at = `the post ${row.id}`;
  const address = addressIn(row, at, sayFault);
  const post = () => {
    refuseUnnumbered(row);
    return parsePostOf(row.record, { id: BoardId.parse(row.id), from: address.sender, to: address.recipient });
  };
  return { ...address, read: row.record === undefined ? {} : readOr(at, post, sayFault) };
}

/** As `postRow`, of a fact's row, which names its message as `about`. */
export function factRow(row, sayFault) {
  const at = `the ${row.kind} fact of ${row.about}`;
  const fact = () => {
    refuseUnnumbered(row);
    return parseFactOf(row.record, { id: BoardId.parse(row.about), key: row.kind });
  };
  return { ...addressIn(row, at, sayFault), read: readOr(at, fact, sayFault) };
}

/** A row whose commit or place in the record is none the board has (`record-numbers.mjs`) is no record as the board wrote it, whatever its text. */
function refuseUnnumbered({ numbered }) {
  if (numbered !== 1) throw new BoardRefusal('bad-record', 'the commit that recorded it, or its place in the record, is none the board has');
}

/** Says that when a post left its recipient's unread messages, or was acknowledged, cannot be read. That it did is known all the same, and is taken as of the board's first commit. */
export function sayUnknownMarks(row, sayFault) {
  for (const [known, done] of [[row.left_unread_known, "left its recipient's unread messages"], [row.acknowledged_known, 'was acknowledged']]) {
    readOr(`the commit the post ${row.id} ${done} in`, () => {
      if (known !== 1) throw new BoardRefusal('bad-record', 'it is none the board has');
    }, sayFault);
  }
}

/**
 * @param {{ number: unknown, kind: string, tokened: number } | undefined} count as the record holds
 *   it, and the last commit it holds a token for; undefined where the record holds no count
 * @returns {number} the number of the record's last commit
 * @throws {BoardRefusal} `bad-record` where the two differ, or there is no count, as no commit leaves them
 */
export function countedCommits(count) {
  if (count?.kind === 'integer' && count.number === count.tokened) return count.number;
  throw new BoardRefusal('bad-record', "the board's record is damaged: it does not count its commits as it made them. Nothing more can be recorded in it, so put back a copy of the board's record taken before the damage, or start a new board folder");
}

/**
 * A row's places in its sender's and its recipient's histories, as `ordinalIn` gives them: one it
 * cannot have is said and given as none, and the record is then in no page of that history, and is
 * read through its link and its recipient's head alone.
 */
export function placesOf(at, { sender, recipient }, sayFault) {
  const place = (of, ordinal) => readOr(`the place of ${at} in its ${of}'s history`, () => {
    if (ordinal === null) throw new BoardRefusal('bad-record', 'it is no place the record can have there');
    return ordinal;
  }, sayFault).value;
  return { sender: place('sender', sender), recipient: place('recipient', recipient) };
}

/** The sender and recipient a row's columns name, each where it is a member id; a row read without them names neither. */
function addressIn(row, at, sayFault) {
  const member = (column) => (row[column] === undefined ? undefined : readOr(`the ${column} of ${at}`, () => MemberId.parse(row[column]), sayFault).value);
  return { sender: member('sender'), recipient: member('recipient') };
}

/**
 * A refusal as its member is shown it: one whose reason cannot be read says so in its place.
 *
 * @returns {{ owner: MemberId, request: string, code: string, why: string, ofOneMessage: boolean } | undefined}
 *   undefined for one that names no member, or no request a member can have made
 */
export function refusalRow(row, sayFault) {
  const named = readOr('a refusal in the record', () => {
    if (!isFileName(row.request)) throw new BoardRefusal('bad-record', 'it names no file an outbox can hold');
    return { owner: MemberId.parse(row.owner), request: row.request };
  }, sayFault).value;
  if (named === undefined) return undefined;
  const reason = readOr(`the refusal of ${named.owner}'s request ${named.request}`, () => {
    refuseUnnumbered(row);
    if (typeof row.code !== 'string' || typeof row.why !== 'string') throw new BoardRefusal('bad-record', 'its code and its reason are not both text');
    return { code: row.code, why: row.why, ofOneMessage: row.of_one_message === 1 };
  }, sayFault).value;
  if (reason !== undefined) return { ...named, ...reason };
  const { code, message } = unreadableRefusal({ owner: named.owner, name: named.request });
  return { ...named, code, why: message, ofOneMessage: false };
}

const isFileName = (name) => typeof name === 'string' && !['', '.', '..'].includes(name) && !/[/\0]/.test(name) && Buffer.byteLength(name) <= LONGEST_FILE_NAME;
