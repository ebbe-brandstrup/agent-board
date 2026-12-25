import { mayShow } from '../grants.mjs';
import { BoardRefusal, ofOneMessage } from '../refusal.mjs';

/**
 * Who may know of a message, by the grants and whom the message is between, and what anyone else is
 * told of it: exactly what they are told of an id the board does not hold. Every board's readers and
 * the forwarder's decisions answer through these.
 *
 * @typedef {import('../member-id.mjs').MemberId} MemberId
 */

/**
 * The rule for what a member learns of a message by its id: the message, where the grants let it
 * read it, and otherwise exactly what it learns of an id the board does not hold, so a member cannot
 * tell a message it may not read from no message at all.
 *
 * @param {Map<string, object>} grants
 * @param {MemberId} reader
 * @param {{ from: MemberId, to: MemberId } | undefined} post the message, or undefined where the board does not hold it
 * @param {import('../ids.mjs').BoardId} id the message's id
 * @returns {{ from: MemberId, to: MemberId }} the message
 * @throws {BoardRefusal} `unknown-message` where the board does not hold it or the reader may not read it
 */
export function messageShownTo(grants, reader, post, id) {
  if (!isShownTo(grants, reader, post)) throw noMessage(id);
  return post;
}

/**
 * Whether the board holds a message and the reader may read it: its recipient or sender, or
 * granted its recipient's inbox or its sender's traffic; one the board cannot say
 * who it is between is shown to no one. Every answer about a message by its id, a reply's parent included, is given as for no message where this is false.
 *
 * @param {Map<string, object>} grants
 * @param {MemberId} reader
 * @param {{ from: MemberId, to: MemberId } | undefined} post
 * @returns {boolean}
 */
export function isShownTo(grants, reader, post) {
  return post !== undefined && mayShow(grants, reader, post);
}

/**
 * The facts of a message as a reader is shown them: its facts, where the grants let the reader read
 * it, and otherwise none, exactly as for a message the board does not hold.
 *
 * @param {Map<string, object>} grants
 * @param {MemberId} reader
 * @param {import('./decisions.mjs').RecordLookUp} record
 * @param {import('../ids.mjs').BoardId} id the message's id
 * @returns {import('./decisions.mjs').MessageView['facts']}
 */
export function factsShownTo(grants, reader, record, id) {
  return isShownTo(grants, reader, record.addressed(id)) ? record.facts(id) : {};
}

/** The answer about an id the board does not hold, or one the asker may not read. */
export function noMessage(id) {
  return ofOneMessage(new BoardRefusal('unknown-message', `the board holds no message ${id}`));
}

/**
 * The rule for who may mark a message read, or acknowledge it: its recipient alone.
 *
 * @param {{ to?: MemberId } | undefined} post the message as the reader is shown it (`messageShownTo`),
 *   or undefined where the board does not hold it
 * @param {MemberId} reader
 * @param {import('../ids.mjs').BoardId} id the message's id
 * @throws {BoardRefusal} `unknown-message` where there is no message; `not-granted` where the reader
 *   may read it and it was sent to someone else
 */
export function refuseUnlessRecipient(post, reader, id) {
  if (post === undefined) throw noMessage(id);
  if (post.to?.equals(reader) !== true) throw ofOneMessage(new BoardRefusal('not-granted', `${id} is not a message the board delivered to ${reader}`));
}

/**
 * The rule for who may mark a message read, or acknowledge it, under the grants: its recipient
 * alone, where the grants show it the message (`messageShownTo`).
 *
 * @param {Map<string, object>} grants
 * @param {MemberId} reader
 * @param {{ from: MemberId, to: MemberId } | undefined} post the message, or undefined where the board does not hold it
 * @param {import('../ids.mjs').BoardId} id the message's id
 * @throws {BoardRefusal} `unknown-message` where the board does not hold it or the reader may not
 *   read it; `not-granted` where the reader may read it and it was sent to someone else
 */
export function refuseMarkUnlessRecipient(grants, reader, post, id) {
  refuseUnlessRecipient(messageShownTo(grants, reader, post, id), reader, id);
}
