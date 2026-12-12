import { mkdir, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { boardFolder } from '../../../../src/local/board-folder.mjs';
import { ownFoldersOf, writeInOwnFolder } from '../../../../src/local/board-folders.mjs';
import { openRecordForReading, openRecordForWriting, RecordUnavailable } from '../../../../src/local/record-store.mjs';
import { requestFileName } from '../../../../src/forwarder/requests.mjs';
import { MemberId } from '../../../../src/member-id.mjs';
import { MEMBERS } from '../../values/members.mjs';
import { eventually } from '../../values/watchdog.mjs';
import { systemTiming } from '../../values/clock.mjs';

/**
 * What a local integration case reads and writes in a board's folder directly, beside the `board`
 * command: what a member's outbox holds, and what the board's record holds, read through the
 * record's own reader. Each read or write of the record waits while another connection holds it,
 * without a limit of its own, until the test's signal aborts. A request is named by what it asks for, `{ message, fact?, attempt? }`, as
 * `requestFileName` takes it, and written as a member's command writes one, atomically.
 *
 * @param {string} root the board folder
 * @param {AbortSignal} signal the test's signal, which ends every wait
 */
export function boardFiles(root, signal) {
  if (!(signal instanceof AbortSignal)) throw new TypeError("boardFiles takes the test's signal, so the test's end stops its waits");
  const folder = boardFolder(root);
  const jsonIn = async (where) => (await readdir(where).catch(() => [])).filter((name) => name.endsWith('.json')).sort();
  const fromRecord = (query, absent) => onceAvailable(signal, () => queryOnce(query, absent));
  const queryOnce = (query, absent) => {
    const record = openRecordForReading(folder.record);
    if (record === undefined) return absent;
    try {
      return query(record);
    } finally {
      record.close();
    }
  };
  const refusalNow = (owner, asked) => fromRecord((record) => record.refusal(owner, requestFileName(asked)), undefined);
  return {
    folder,
    writeToOutbox: async (owner, asked, text) => {
      const own = await ownFoldersOf(folder, owner);
      await writeInOwnFolder(own, path.join(own.outbox, requestFileName(asked)), text, systemTiming.clock.now);
    },
    /** Puts a request in the owner's outbox as a file this user makes, which the board's own writes refuse where the owner's grants name another user. */
    placeInOutbox: async (owner, asked, text) => {
      await mkdir(folder.outbox(owner), { recursive: true });
      await writeFile(path.join(folder.outbox(owner), requestFileName(asked)), text);
    },
    outboxFiles: (owner) => jsonIn(folder.outbox(owner)),
    unacknowledgedTo: async (member) => fromRecord((record) => [...record.unacknowledgedTo(member)].map(({ id }) => id.toString()), []),
    recordedPosts: () => fromRecord((record) => Object.values(MEMBERS).flatMap((member) => record.postsFrom(MemberId.parse(member))), []),
    refusalOf: (owner, asked) => eventually(signal, () => refusalNow(owner, asked), (refusal) => refusal !== undefined),
    refusalNow,
    recordRefusal: (owner, asked, refusal) => onceAvailable(signal, async () => {
      const record = openRecordForWriting(folder.record, { clock: systemTiming.clock });
      try {
        await record.decide(() => ({ outcome: 'refused', owner, name: requestFileName(asked), refusal }));
      } finally {
        record.close();
      }
    }),
  };
}

/** What `work` gives once another connection no longer holds the record, as `eventually` waits for it. */
async function onceAvailable(signal, work) {
  const { value } = await eventually(signal, () => attempted(work), ({ available }) => available, 'the record is available, with no other connection holding it');
  return value;
}

/** @returns {Promise<{ available: true, value: unknown } | { available: false }>} what `work` gave, or that another connection held the record */
async function attempted(work) {
  try {
    return { available: true, value: await work() };
  } catch (error) {
    if (!(error instanceof RecordUnavailable)) throw error;
    return { available: false };
  }
}
