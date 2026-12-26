import { BoardRefusal } from './refusal.mjs';

/**
 * The refusals of a listing, and their wording, which every board gives alike. Each board decides
 * for itself whether a reader may list, from its grants or from the permissions its credential
 * carries; these refuse on that decision.
 */

/**
 * A reader lists the posts a member sent only where the board lets it read that member's traffic.
 *
 * @param {import('./member-id.mjs').MemberId} reader
 * @param {import('./member-id.mjs').MemberId | string} from
 * @param {boolean} mayRead whether the board lets `reader` read the traffic of `from`
 * @throws {BoardRefusal} `not-granted`, naming whose posts the reader may not read, where it may not
 */
export function refuseUnlessMayListPosts(reader, from, mayRead) {
  if (!mayRead) throw new BoardRefusal('not-granted', `${reader} may not read the posts of ${from}`);
}

/** What is done where a grant was made and the board still refuses it, as a sentence's end. */
export const A_GRANT_TAKES_A_NEW_CREDENTIAL = "a NATS board's credential carries the grants it was issued under, so a grant made since takes a new one: issue the member's credential again with `board issue`, start a keeper on it with `board keep`, and give the command that keeper's socket in BOARD_KEEPER, or start the session again under it";

/**
 * A reader lists the messages sent to a member only where the board lets it read that member's inbox.
 *
 * @param {import('./member-id.mjs').MemberId} reader
 * @param {import('./member-id.mjs').MemberId} whose
 * @param {boolean} mayRead whether the board lets `reader` read the inbox of `whose`
 * @param {string} [remedy] what the reader does where the board could not see a grant that was made
 * @throws {BoardRefusal} `not-granted`, naming whose inbox the reader may not read, and the `remedy` where one is given
 */
export function refuseUnlessMayListInbox(reader, whose, mayRead, remedy) {
  if (!mayRead) throw new BoardRefusal('not-granted', `${reader} may not read the inbox of ${whose}${remedy === undefined ? '' : `; ${remedy}`}`);
}

/**
 * The board's records, every post and fact a reader may read, go only to a member that posts nothing,
 * so a reader of them cannot add to what it reads.
 *
 * @param {import('./member-id.mjs').MemberId} reader
 * @param {boolean} mayPost whether the board lets `reader` post to any member
 * @throws {BoardRefusal} `not-granted` where it may post
 */
export function refuseRecordsToAPoster(reader, mayPost) {
  if (mayPost) throw new BoardRefusal('not-granted', `${reader} may post, and the board gives its records only to a member that posts nothing`);
}

/**
 * A record as the board's `records` gives it: a post with its place in the board's order of posts,
 * and a fact or a message's stand-in as it is.
 *
 * @param {import('./records.mjs').Post | import('./records.mjs').Fact | Readonly<{ id: object, unreadable: string }>} item
 * @param {number} place where the board stored the record, as a whole number, greater for a record
 *   stored later and the same every time it is read; a post is given it as its `place` (`ListedPost`)
 * @returns {import('./adapter.mjs').ListedPost | import('./records.mjs').Fact | Readonly<{ id: object, unreadable: string }>}
 */
export function listedRecord(item, place) {
  return item.kind === 'post' ? Object.freeze({ ...item, place }) : item;
}
