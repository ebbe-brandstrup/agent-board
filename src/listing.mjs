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
