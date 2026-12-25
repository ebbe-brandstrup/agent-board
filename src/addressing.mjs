import { BoardRefusal } from './refusal.mjs';
import { whereToWriteInstead } from './retirement.mjs';

/**
 * The refusal of a post its recipient does not take from its sender, and its wording, which every board
 * gives alike, before the post's files are copied and as its request is decided. A sender that may not
 * address the recipient is told that alone, and a post the board already holds is not refused for its
 * recipient's retirement since.
 *
 * @param {object} post
 * @param {import('./member-id.mjs').MemberId} post.from
 * @param {import('./member-id.mjs').MemberId} post.to
 * @param {boolean} post.mayAddress whether the board lets `from` post to `to`, which each caller decides for
 *   itself: the forwarder from its grants, and a sender's command from the list of whom it may address
 * @param {import('./member-id.mjs').MemberId | undefined} post.successor whom `to` is retired to, undefined
 *   where it is not retired
 * @param {boolean} post.isHeld whether the board holds the post already, so that it is asked for again
 * @throws {BoardRefusal} `not-granted`, naming who may not post to whom; `retired`, saying where to write instead
 */
export function refuseUnlessTaken({ from, to, mayAddress, successor, isHeld }) {
  if (!mayAddress) throw new BoardRefusal('not-granted', `${from} may not post to ${to}`);
  if (successor !== undefined && !isHeld) throw new BoardRefusal('retired', `${to} is retired and takes no posts; ${whereToWriteInstead(to, successor)}`);
}
