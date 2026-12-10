import { rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ownFoldersOf, writeInOwnFolder } from '../../src/local/board-folders.mjs';
import { acknowledgeRequest, ASKS, postRequest, requestFileName, serialiseRequest } from '../../src/forwarder/requests.mjs';
import { BoardId } from '../../src/ids.mjs';
import { systemTiming } from '../clock.mjs';
import { systemClock } from '../../src/system-clock.mjs';

/** Fresh message ids in the order their names sort, which is the order the board decides them in. */
export const idsInOrder = (count) => Array.from({ length: count }, () => BoardId.fresh(systemClock)).sort((a, b) => a.toString().localeCompare(b.toString()));

/** A post request to `to`, as a member's command writes it. */
export const postTo = (to, text, replyTo) => ({ asked: { message: BoardId.fresh(systemClock) }, text: serialiseRequest(postRequest({ to, text, replyTo })) });

/** An acknowledgement of a message the board does not hold, which only waits. */
export const waitingAcknowledgement = () => ({ asked: { message: BoardId.fresh(systemClock), fact: ASKS.acknowledge, attempt: BoardId.fresh(systemClock) }, text: serialiseRequest(acknowledgeRequest()) });

/**
 * Puts every request in a member's outbox at once, by hand, as a pass between two others finds
 * them. The outbox must not exist yet.
 */
export async function placeInOutbox(folder, member, requests) {
  const outbox = folder.outbox(member);
  const staging = path.join(path.dirname(outbox), '.staging');
  await writeInOwnFolder(await ownFoldersOf(folder, member), path.join(staging, requestFileName(requests[0].asked)), requests[0].text, systemTiming.clock.now);
  for (let start = 1; start < requests.length; start += 500) {
    await Promise.all(requests.slice(start, start + 500).map(({ asked, text }) => writeFile(path.join(staging, requestFileName(asked)), text)));
  }
  await rename(staging, outbox);
}
