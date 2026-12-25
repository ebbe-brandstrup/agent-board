import { BoardRefusal } from './refusal.mjs';

const SEGMENT_SOURCE = '[A-Za-z0-9_-]+';
const SEGMENT = new RegExp(`^${SEGMENT_SOURCE}$`);

/**
 * The characters of a member id written with `/`, as a regular expression's source, for a pattern
 * that finds member ids inside other text. A match is still made into an id by `MemberId.parse`,
 * which also holds the limits on length.
 */
export const MEMBER_ID_SOURCE = `${SEGMENT_SOURCE}(?:/${SEGMENT_SOURCE})*`;

/**
 * The most characters, each one byte, in one segment of a member id. A segment is one folder name,
 * which a file system takes up to 255 bytes, and one NATS subject token.
 */
export const MAX_SEGMENT_LENGTH = 64;

/**
 * The most characters, each one byte, in a whole member id written with `/`. The id lands in a
 * path under the board folder, which macOS takes up to 1024 bytes, beside the files a member keeps
 * there; this leaves more than half of that path for a deeply placed board folder.
 */
export const MAX_MEMBER_ID_LENGTH = 255;

/** Held only by this module, so `parse` and `fromSubjectTokens` are the only ways to make an id. */
const CONSTRUCTION = Symbol('MemberId construction');

/**
 * The identity of one member of the board: one or more segments, each `[A-Za-z0-9_-]+` and at most
 * `MAX_SEGMENT_LENGTH` characters, written joined with `/` (as in `studio/agent-board/critic`) in at
 * most `MAX_MEMBER_ID_LENGTH` characters. That grammar is what can land everywhere a member id is
 * used: as a NATS subject token per segment, as a folder per segment, and in a path under the board
 * folder.
 *
 * Instances are immutable and compare by value with `equals`. A value that cannot land everywhere
 * is never made: creation refuses it with `bad-member`.
 */
export class MemberId {
  /** @type {readonly string[]} the segments, frozen; an own field, so ids compare structurally */
  segments;

  /** Set only by the constructor, so no object built another way passes as a member id. */
  #brand = true;

  /**
   * Not for callers: an id is made by `parse` or `fromSubjectTokens`.
   *
   * @throws {BoardRefusal} `bad-member` when called from outside this module
   */
  constructor(construction, segments) {
    if (construction !== CONSTRUCTION) {
      throw new BoardRefusal('bad-member', 'a member id is made by MemberId.parse or MemberId.fromSubjectTokens');
    }
    this.segments = Object.freeze([...segments]);
    Object.freeze(this);
  }

  /**
   * @param {unknown} text a member id written with `/` between its segments
   * @returns {MemberId}
   * @throws {BoardRefusal} `bad-member` for anything but such text
   */
  static parse(text) {
    return new MemberId(CONSTRUCTION, segmentsOf(text, '/'));
  }

  /**
   * @param {unknown} text a member id written as subject tokens, with `.` between its segments
   * @returns {MemberId}
   * @throws {BoardRefusal} `bad-member` for anything but such text
   */
  static fromSubjectTokens(text) {
    return new MemberId(CONSTRUCTION, segmentsOf(text, '.'));
  }

  /** @returns {string} the id with `/` between its segments, which `parse` reads back */
  toString() {
    return this.segments.join('/');
  }

  /** @returns {string} the segments joined with `.`, which `fromSubjectTokens` reads back */
  toSubjectTokens() {
    return this.segments.join('.');
  }

  /** @returns {string[]} a fresh array of the segments, one folder name each */
  toPath() {
    return [...this.segments];
  }

  /** @returns {string} the `/` form, so a member id serialises as its text */
  toJSON() {
    return this.toString();
  }

  /** @param {unknown} other @returns {boolean} whether `other` is a member id with the same segments */
  equals(other) {
    return MemberId.isMemberId(other) && other.toString() === this.toString();
  }

  /** @param {unknown} value @returns {boolean} whether `value` was made by `parse` or `fromSubjectTokens` */
  static isMemberId(value) {
    return typeof value === 'object' && value !== null && #brand in value;
  }
}

function segmentsOf(text, separator) {
  if (typeof text !== 'string') {
    throw new BoardRefusal('bad-member', `a member id is text, not ${describe(text)}`);
  }
  const segments = text.split(separator);
  const invalid = segments.find((segment) => !SEGMENT.test(segment));
  if (invalid !== undefined) {
    throw new BoardRefusal(
      'bad-member',
      `${JSON.stringify(text)} is not a member id: each segment between "${separator}" must be one or more of A-Z, a-z, 0-9, "_" and "-"`,
    );
  }
  if (segments.some((segment) => segment.length > MAX_SEGMENT_LENGTH)) {
    throw new BoardRefusal('bad-member', `${JSON.stringify(text)} is not a member id: each segment is at most ${MAX_SEGMENT_LENGTH} characters`);
  }
  if (text.length > MAX_MEMBER_ID_LENGTH) {
    throw new BoardRefusal('bad-member', `a member id is at most ${MAX_MEMBER_ID_LENGTH} characters, and ${JSON.stringify(text)} is ${text.length}`);
  }
  return segments;
}

const UNDER = '/*';

/**
 * Every member whose id is under one id, at any depth, written as that id followed by `/*`: `run/*`
 * covers `run/a` and `run/a/b`, and not `run` itself or `runs/a`. A value type, frozen, so a prefix
 * covers a member defined after it was made as it does one defined before.
 */
export class MemberPrefix {
  /** @type {MemberId} the id it covers the members under; an own field, so prefixes compare structurally */
  under;

  /** Not for callers: a prefix is made by `parse`. */
  constructor(construction, under) {
    if (construction !== CONSTRUCTION) throw new BoardRefusal('bad-member', 'a member prefix is made by MemberPrefix.parse');
    this.under = under;
    Object.freeze(this);
  }

  /**
   * @param {unknown} text
   * @returns {MemberPrefix}
   * @throws {BoardRefusal} `bad-member` for anything but a member id followed by `/*`
   */
  static parse(text) {
    if (!MemberPrefix.isWritten(text)) throw new BoardRefusal('bad-member', `a member prefix is a member id followed by "${UNDER}", not ${JSON.stringify(text) ?? 'nothing'}`);
    return new MemberPrefix(CONSTRUCTION, MemberId.parse(text.slice(0, -UNDER.length)));
  }

  /** @param {unknown} text @returns {boolean} whether `text` is written as a prefix is, so `parse` and not `MemberId.parse` reads it */
  static isWritten(text) {
    return typeof text === 'string' && text.endsWith(UNDER);
  }

  /**
   * @param {MemberId} member
   * @returns {boolean} whether `member` is under this prefix
   * @throws {BoardRefusal} `bad-member` for an argument that is not a `MemberId`
   */
  covers(member) {
    return requireMemberId(member).toString().startsWith(`${this.under}/`);
  }

  /** @returns {string} the prefix as `parse` reads it back */
  toString() {
    return `${this.under}${UNDER}`;
  }
}

/** @returns {MemberId} an id of the most characters the grammar admits, its segments as long as they may be */
export function longestMemberId() {
  const segments = [];
  let length = -1;
  while (length + 1 + MAX_SEGMENT_LENGTH <= MAX_MEMBER_ID_LENGTH) {
    segments.push('a'.repeat(MAX_SEGMENT_LENGTH));
    length += 1 + MAX_SEGMENT_LENGTH;
  }
  if (length < MAX_MEMBER_ID_LENGTH - 1) segments.push('a'.repeat(MAX_MEMBER_ID_LENGTH - length - 1));
  return MemberId.parse(segments.join('/'));
}

function describe(value) {
  if (value === null) return 'null';
  return Array.isArray(value) ? 'an array' : typeof value;
}

/**
 * @param {unknown} value
 * @returns {MemberId} the value itself, when it is a member id
 * @throws {BoardRefusal} `bad-member` for anything else, text included: parsing text is a door's job
 */
export function requireMemberId(value) {
  if (!MemberId.isMemberId(value)) throw new BoardRefusal('bad-member', `a member id value is needed, not ${describe(value)}`);
  return value;
}

