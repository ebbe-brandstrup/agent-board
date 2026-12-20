import { acknowledgeRequest, ASKS, requestFileName } from '../forwarder/requests.mjs';
import { BoardId } from '../ids.mjs';
import { handedMessage } from '../records.mjs';
import { ownFoldersOf } from './board-folders.mjs';
import { firstFound } from './board-waits.mjs';
import { askedBy, tidyOutbox, writeRequest } from './outbox-requests.mjs';
import { readViews } from './view-reads.mjs';

/**
 * Waits, until `timeout` or the command's deadline, for the oldest post to the member it has not
 * acknowledged, and gives it with the `ack` that asks for its acknowledgement; undefined where none came.
 *
 * @param {import('./board-waits.mjs').Waiting} waiting
 */
export async function take(folder, member, timeout, waiting) {
  const own = await ownFoldersOf(folder, member);
  await tidyOutbox(folder, own, waiting);
  const next = await firstFound(() => firstUnacknowledged(folder, own), timeout, waiting);
  return next === undefined ? undefined : taken(own, next, waiting);
}

/**
 * The first post to the member whose acknowledgement neither the views show nor its outbox asks
 * for. The outbox is listed before the views are read: a request is tidied away only once the views
 * show its outcome, so a request missing from the listing is one the views then answer.
 */
async function firstUnacknowledged(folder, own) {
  const asked = await askedBy(own.outbox, ASKS.acknowledge);
  return readViews(folder, async (views) => {
    const next = (await views.head(own.member)).unacknowledged.find((id) => !asked.has(id));
    return next === undefined ? undefined : (await views.message(BoardId.parse(next), ['post'])).post;
  });
}

function taken(own, post, timing) {
  const { id } = post;
  const ack = async () => {
    const asked = { message: id, fact: ASKS.acknowledge, attempt: BoardId.fresh(timing.clock) };
    await writeRequest(own, requestFileName(asked), acknowledgeRequest(), timing);
  };
  return { message: handedMessage(post), ack };
}
