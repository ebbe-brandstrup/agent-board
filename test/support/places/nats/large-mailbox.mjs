import { BoardId } from '../../../../src/ids.mjs';
import { newFact, newPost } from '../../../../src/records.mjs';
import { systemClock } from '../../../../src/system-clock.mjs';
import { MAX_TEXT_BYTES } from '../../../../src/text-limit.mjs';
import { appendedAsDecided, asAForwarder } from './decided-records.mjs';

/** How many posts of the longest text a mailbox holds: more than the 64 MiB a server keeps waiting for one connection before it closes it. */
const POSTS = 80;
const AT = '2026-12-25T10:00:00.000Z';

/**
 * Records more unread posts from `from` to `to` than a server keeps waiting for one connection, as the
 * board's forwarder records them.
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
