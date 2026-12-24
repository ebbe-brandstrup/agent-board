import { rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ownFoldersOf } from '../../../../src/local/board-folders.mjs';
import { writeInOwnFolder } from './board-writes.mjs';
import { requestFileName } from '../../../../src/forwarder/requests.mjs';
import { systemTiming } from '../../values/clock.mjs';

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
