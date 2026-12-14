import { BoardRefusal } from './refusal.mjs';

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
