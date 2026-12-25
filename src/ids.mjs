import { randomBytes } from 'node:crypto';
import { BoardRefusal } from './refusal.mjs';

/** Crockford's base32, the alphabet a ULID is written in. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const TIME_CHARACTERS = 10;
const RANDOM_BYTES = 10;
const LATEST_TIME = 2 ** 48 - 1;
/**
 * A canonical ULID as a regular expression's source, for a pattern that finds board ids inside other
 * text. A 48-bit time in ten characters of five bits leaves the first at most 7.
 */
export const ULID_SOURCE = '[0-7][0-9A-HJKMNP-TV-Z]{25}';
const BOARD_ID = new RegExp(`^${ULID_SOURCE}$`);
const RECORD_ID = new RegExp(`^(?<message>${ULID_SOURCE})(?:\\.(?<fact>[a-z]+))?$`);

/** Held only by this module, so `parse` and `fresh` are the only ways to make a board id. */
const CONSTRUCTION = Symbol('BoardId construction');

/**
 * @param {number} time milliseconds since the epoch, a whole number from 0 to 2^48 - 1
 * @param {Uint8Array} random ten bytes
 * @returns {string} a ULID: twenty-six characters of Crockford's base32, the first ten writing the
 *   time and the last sixteen the random source, so ids made at later milliseconds order later as text
 * @throws {RangeError} for a time or a random source outside those bounds
 */
export function ulid(time, random) {
  if (!Number.isInteger(time) || time < 0 || time > LATEST_TIME) throw new RangeError(`a ULID's time is a whole number of milliseconds from 0 to 2^48 - 1, not ${time}`);
  if (random?.length !== RANDOM_BYTES) throw new RangeError(`a ULID's random source is ${RANDOM_BYTES} bytes`);
  return timeCharacters(time) + randomCharacters(random);
}

/**
 * The board-wide id of a message, a value type: a ULID in its canonical form, given by the
 * message's sender. A fact a message has once takes its id from the message's id and the fact's kind
 * (`factId`), and a fact that can recur is given a board id of its own by the member that makes it,
 * so every record on the board has exactly one id whoever records it.
 *
 * Instances are immutable and compare by value with `equals`. Text that is not a canonical ULID is
 * never made into one: creation refuses it with `bad-record`.
 */
export class BoardId {
  /** @type {string} the ULID; an own field, so ids compare structurally */
  text;

  /** Set only by the constructor, so no object built another way passes as a board id. */
  #brand = true;

  /** Not for callers: an id is made by `parse` or `fresh`. */
  constructor(construction, text) {
    if (construction !== CONSTRUCTION) throw new BoardRefusal('bad-record', 'a board id is made by BoardId.parse or BoardId.fresh');
    this.text = text;
    Object.freeze(this);
  }

  /**
   * @param {unknown} text
   * @returns {BoardId}
   * @throws {BoardRefusal} `bad-record` for anything but a canonical ULID
   */
  static parse(text) {
    if (typeof text !== 'string' || !BOARD_ID.test(text)) throw new BoardRefusal('bad-record', `a message id is a ULID in capitals, not ${JSON.stringify(text) ?? 'nothing'}`);
    return new BoardId(CONSTRUCTION, text);
  }

  /**
   * @param {import('./system-clock.mjs').Clock} clock the clock whose time the id is stamped with
   * @returns {BoardId} an id for the clock's time and fresh random bytes
   */
  static fresh(clock) {
    return new BoardId(CONSTRUCTION, ulid(clock.now(), randomBytes(RANDOM_BYTES)));
  }

  /** @param {unknown} value @returns {boolean} whether `value` was made by `parse` or `fresh` */
  static isBoardId(value) {
    return typeof value === 'object' && value !== null && #brand in value;
  }

  /** @returns {string} the ULID */
  toString() {
    return this.text;
  }

  /** @returns {string} the ULID, so a board id serialises as its text */
  toJSON() {
    return this.text;
  }

  /** @param {unknown} other @returns {boolean} whether `other` is a board id with the same text */
  equals(other) {
    return BoardId.isBoardId(other) && other.toString() === this.text;
  }

  /** @returns {string} the id's 128 bits as 32 lower-case hexadecimal digits, the time's 48 first */
  hex() {
    let bits = 0n;
    for (const character of this.text) bits = (bits << 5n) | BigInt(ALPHABET.indexOf(character));
    return bits.toString(16).padStart(32, '0');
  }

  /**
   * @param {string} kind a fact's kind, lower-case letters
   * @returns {string} the id of the fact of that kind about this message, which `parseRecordId` reads back
   */
  factId(kind) {
    return `${this.text}.${kind}`;
  }
}

/**
 * @param {unknown} value
 * @returns {BoardId} the value itself, when it is a board id
 * @throws {BoardRefusal} `bad-record` for anything else, text included: parsing text is a door's job
 */
export function requireBoardId(value) {
  if (!BoardId.isBoardId(value)) throw new BoardRefusal('bad-record', 'a board id value is needed');
  return value;
}

/**
 * Reads the id of any record on the board: a post's is its board id, a fact's is what `factId` writes.
 *
 * @param {unknown} text
 * @returns {{ message: BoardId, fact?: string }} the message the record is or is about, and the
 *   fact's kind for a fact
 * @throws {BoardRefusal} `bad-record` for text of neither form
 */
export function parseRecordId(text) {
  const match = typeof text === 'string' ? RECORD_ID.exec(text) : null;
  if (match === null) throw new BoardRefusal('bad-record', `a record id is a message id, or a message id and a fact's kind joined by ".", not ${JSON.stringify(text)}`);
  const { message, fact } = match.groups;
  return Object.freeze({ message: BoardId.parse(message), ...(fact === undefined ? {} : { fact }) });
}

function timeCharacters(time) {
  let remaining = time;
  let written = '';
  for (let index = 0; index < TIME_CHARACTERS; index += 1) {
    written = ALPHABET[remaining % 32] + written;
    remaining = Math.floor(remaining / 32);
  }
  return written;
}

function randomCharacters(random) {
  let bits = 0n;
  for (const byte of random) bits = (bits << 8n) | BigInt(byte);
  let written = '';
  for (let index = 0; index < (RANDOM_BYTES * 8) / 5; index += 1) {
    written = ALPHABET[Number(bits & 31n)] + written;
    bits >>= 5n;
  }
  return written;
}
