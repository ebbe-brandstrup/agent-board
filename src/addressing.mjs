import { BoardRefusal } from './refusal.mjs';
import { whereToWriteInstead } from './retirement.mjs';

/**
 * The refusal of a post its sender may not address to its recipient, and its wording, which every
 * board gives alike. Each board decides for itself whether the sender may: the forwarder from its
 * grants, and the NATS board, before it writes a request, from the permissions its credential
 * carries. This refuses on that decision.
 *
 * @param {import('./member-id.mjs').MemberId} from the post's sender
 * @param {import('./member-id.mjs').MemberId} to the post's recipient
 * @param {boolean} mayAddress whether the board lets `from` post to `to`
 * @throws {BoardRefusal} `not-granted`, naming who may not post to whom, where it may not
 */
export function refuseUnlessMayAddress(from, to, mayAddress) {
  if (!mayAddress) throw new BoardRefusal('not-granted', `${from} may not post to ${to}`);
}

/**
 * The refusal of a post its recipient does not take from its sender, judged alike before the post's files are copied and
 * as its request is decided. A sender that may not address the recipient is told that alone, and a post the board
 * already holds is not refused for its recipient's retirement since.
 *
 * @param {object} post
 * @param {import('./member-id.mjs').MemberId} post.from
 * @param {import('./member-id.mjs').MemberId} post.to
 * @param {boolean} post.mayAddress as `refuseUnlessMayAddress` takes it
 * @param {import('./member-id.mjs').MemberId | undefined} post.successor whom `to` is retired to, undefined where it is not retired
 * @param {boolean} post.isHeld whether the board holds a post under the post's id
 * @throws {BoardRefusal} `not-granted`; `retired`, saying where to write instead
 */
export function refuseUnlessTaken({ from, to, mayAddress, successor, isHeld }) {
  refuseUnlessMayAddress(from, to, mayAddress);
  if (!isHeld) refuseWhereRetired(to, successor);
}

/**
 * The refusal of a new post to a retired member, naming its successor.
 *
 * @param {import('./member-id.mjs').MemberId} to the post's recipient
 * @param {import('./member-id.mjs').MemberId | undefined} successor whom `to` is retired to, undefined where it is not retired
 * @throws {BoardRefusal} `retired`, saying where to write instead, where there is a successor
 */
export function refuseWhereRetired(to, successor) {
  if (successor !== undefined) throw new BoardRefusal('retired', `${to} is retired and takes no posts; ${whereToWriteInstead(to, successor)}`);
}
