import { BoardRefusal } from './refusal.mjs';

const SEGMENT = /^[A-Za-z0-9_-]+$/;

/** Held only by this module, so `parse` and `fromSubjectTokens` are the only ways to make an id. */
const CONSTRUCTION = Symbol('MemberId construction');

/**
 * The identity of one member of the board: one or more segments, each `[A-Za-z0-9_-]+`, written
 * joined with `/` (as in `studio/agent-board/critic`). That grammar is what can land everywhere a
 * member id is used: as a NATS subject token per segment and as a folder per segment.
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
  return segments;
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
