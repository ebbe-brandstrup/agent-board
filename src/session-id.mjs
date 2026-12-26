import { BoardRefusal } from './refusal.mjs';

/**
 * A session's id lands in a file name in the member's folder, in a harness command's argument and
 * in JSON, so its grammar is what all three take: a letter or digit, then letters, digits, `_` and
 * `-`, at most 128 in all. A UUID, as each harness gives its session, is one.
 */
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

/** Held only by this module, so `parse` is the only way to make a session id. */
const CONSTRUCTION = Symbol('SessionId construction');

/**
 * The id of one harness session of a member, as its harness gives it: what a receiver records a
 * hand-over under, so a session is handed a message once. A value type: immutable, compared by
 * value with `equals`, and never made from text outside its grammar.
 */
export class SessionId {
  /** @type {string} the id; an own field, so ids compare structurally */
  text;

  /** Set only by the constructor, so no object built another way passes as a session id. */
  #brand = true;

  /** Not for callers: a session id is made by `parse`. */
  constructor(construction, text) {
    if (construction !== CONSTRUCTION) throw new BoardRefusal('bad-invocation', 'a session id is made by SessionId.parse');
    this.text = text;
    Object.freeze(this);
  }

  /**
   * @param {unknown} text
   * @returns {SessionId}
   * @throws {BoardRefusal} `bad-invocation` for anything outside the grammar
   */
  static parse(text) {
    if (typeof text !== 'string' || !SESSION_ID.test(text)) {
      throw new BoardRefusal('bad-invocation', `a session id is a letter or digit, then letters, digits, "_" and "-", at most 128 in all, not ${JSON.stringify(text) ?? 'nothing'}`);
    }
    return new SessionId(CONSTRUCTION, text);
  }

  /** @param {unknown} value @returns {boolean} whether `value` was made by `parse` */
  static isSessionId(value) {
    return typeof value === 'object' && value !== null && #brand in value;
  }

  toString() {
    return this.text;
  }

  toJSON() {
    return this.text;
  }

  /** @param {unknown} other @returns {boolean} whether `other` is a session id with the same text */
  equals(other) {
    return SessionId.isSessionId(other) && other.toString() === this.text;
  }
}

/**
 * The session a member's record holds where `board heartbeat` keeps it, for a member with no
 * harness. It is text outside the grammar, so `parse` refuses it and no harness session is it, and
 * not a `SessionId`, so `requireSessionId` refuses it as the session an event names.
 */
export const HEARTBEAT_SESSION = '_board-heartbeat';

/**
 * @param {unknown} text a session as a member's record holds it
 * @returns {string} the text, where it is a session id's text or `HEARTBEAT_SESSION`
 * @throws {BoardRefusal} `bad-invocation` for any other text, as `parse` refuses it
 */
export function requireRecordedSession(text) {
  if (text !== HEARTBEAT_SESSION) SessionId.parse(text);
  return text;
}

/**
 * @param {unknown} value
 * @returns {SessionId} the value itself, when it is a session id
 * @throws {BoardRefusal} `bad-record` for anything else, text included: parsing text is a door's job
 */
export function requireSessionId(value) {
  if (!SessionId.isSessionId(value)) throw new BoardRefusal('bad-record', 'a session id value is needed');
  return value;
}
