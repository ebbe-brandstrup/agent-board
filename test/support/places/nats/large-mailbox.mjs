import { BoardId } from '../../../../src/ids.mjs';
import { newFact, newPost } from '../../../../src/records.mjs';
import { MAX_PAYLOAD_BYTES } from '../../../../src/nats/layout.mjs';
import { systemClock } from '../../../../src/system-clock.mjs';
import { MAX_TEXT_BYTES } from '../../../../src/text-limit.mjs';
import { appendedAsDecided, asAForwarder } from './decided-records.mjs';

/**
 * The most the server of a case with a large mailbox keeps waiting for one connection (`pending` of
 * `natsServerPerFile`), rather than the 64 MiB a server keeps by default: a server writes to a connection while it is
 * still handing it messages, so one asked for a little more than it keeps may never have that much waiting.
 */
export const KEPT_WAITING_BYTES = 2 * MAX_PAYLOAD_BYTES;
/** How many posts of the longest text a mailbox holds: three times what the server keeps waiting. */
const POSTS = (3 * KEPT_WAITING_BYTES) / MAX_TEXT_BYTES;
const AT = '2026-12-25T10:00:00.000Z';

/**
 * Records more unread posts from `from` to `to` than a server started with `KEPT_WAITING_BYTES` keeps waiting for
 * one connection, as the board's forwarder records them.
 *
 * @param {{ url: string, ca?: string, account: string, signingSeed: string }} server as `newNatsBoard` gives it
 * @param {{ from: import('../../../../src/member-id.mjs').MemberId, to: import('../../../../src/member-id.mjs').MemberId }} between
 * @returns {Promise<BoardId[]>} the posts' ids, oldest first
 */
export async function largeMailbox(server, { from, to }) {
  const ids = Array.from({ length: POSTS }, () => BoardId.fresh(systemClock));
  const text = 'x'.repeat(MAX_TEXT_BYTES);
  await asAForwarder(server, async (client) => {
    for (const id of ids) {
      const post = newPost({ id, from, to, text, verifiedBy: 'credential', at: AT, threadOf: () => undefined });
      await appendedAsDecided(client, [post, newFact({ fact: 'delivered', about: id, by: from, at: AT })], { from, to });
    }
  });
  return ids;
}
