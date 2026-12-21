import { BoardRefusal } from '../refusal.mjs';
import { forwarderRecord, inheritedFrom, isLive, parseForwarderRecord, releasedRecord, serialiseForwarderRecord } from '../forwarder/liveness.mjs';
import { writerInBoard } from './board-folders.mjs';
import { isPresent } from './files.mjs';
import { commitOwnedRecord, readWholeOwnedRecord } from './owned-record.mjs';

/**
 * @typedef {{ holder: string, length: number, pid?: string, identity?: { host: string, startedAt: string },
 *   predecessors?: import('../forwarder/liveness.mjs').ForwarderProcess[], checked?: number }} ForwarderLease
 *   a forwarder's token, how long its record stays live, the id of its process, and the host it runs
 *   on with the start time that host reports for it; and what it carries: the earlier holders that may
 *   still hold the record, and the commit whose views it checked last. The
 *   forwarder changes these,
 *   and each commit of its lease writes them as they then are.
 */

export { forwarderRecord, isLive, parseForwarderRecord, serialiseForwarderRecord } from '../forwarder/liveness.mjs';

/**
 * The local board's forwarder lease: one record (`liveness.mjs`'s `ForwarderRecord`) in the board's
 * forwarders folder, kept as `owned-record.mjs` keeps a record, written by the board's owner and read
 * by every process. A claim, a renewal and a release are each a commit on the version last read or
 * last landed, so of claims made at once on one version one lands, and a holder whose lease another
 * claimed since its last renewal finds its version passed over. Nothing a claim, a renewal or a
 * release does holds anything another process waits on, so a forwarder stopped at any point of one
 * holds back no other forwarder: its lease lapses, and the next claim takes it.
 */

/**
 * @param {ReturnType<typeof import('./board-folder.mjs').boardFolder>} folder the board's folder
 * @returns {Promise<import('../forwarder/liveness.mjs').ForwarderRecord | undefined>} the lease,
 *   live or lapsed; undefined where none was ever claimed, or the place holds text that is no lease
 * @throws {BoardRefusal} `bad-record`, naming the lease's place, where it holds no whole version or
 *   this process may not read it: the board's own record, which every process may read, is damaged
 *   then, and is not taken for no forwarder
 */
export async function readForwarderLease(folder) {
  return recordOrNone((await leaseRead(folder.forwarderLease)).text);
}

function leaseRead(place) {
  const refused = (what) => new BoardRefusal('bad-record', `the board's forwarder lease cannot be read: ${what}`);
  return readWholeOwnedRecord(place, { damaged: refused, unreadable: refused });
}

/**
 * Claims the board's forwarder lease for a forwarder: refused while another's lease is live,
 * otherwise committed on the version read, and read and judged again where another commit landed
 * first.
 *
 * @param {ReturnType<typeof import('./board-folder.mjs').boardFolder>} folder the board's folder,
 *   whose forwarders folder is there (`makeBoard`)
 * @param {ForwarderLease} lease the claiming forwarder's
 * @param {{ clock: import('../system-clock.mjs').Clock }} options the clock the lease is stamped on
 * @returns {Promise<{ renew: () => Promise<void>, release: (failed?: string) => Promise<void> }>} the claim held.
 *   The claim sets on `lease` what it takes over from the lease it read (`inheritedFrom`), so the
 *   claim's own commit already carries it. `renew` commits the lease again on the version this
 *   forwarder last landed, refused `forwarder-running` where that version was passed over, as by a
 *   successor's claim, and `no-board` where the lease's place is not there, as where the board folder
 *   was removed, writing nothing and making no folder; `release` commits the lease released, with why
 *   the run ended where a failure ended it (`failed`), where it is still this forwarder's and its place
 *   is there, likewise making no folder
 * @throws {BoardRefusal} `forwarder-running` while another forwarder's lease is live, writing
 *   nothing; `bad-record` as `readForwarderLease` refuses
 */
export async function takeForwarderLease(folder, lease, { clock }) {
  const place = folder.forwarderLease;
  const writer = writerInBoard(folder.root, folder.forwarders);
  const commit = (version, record) => commitOwnedRecord(writer, place, version, serialiseForwarderRecord(record), clock.now);
  const stamped = () => forwarderRecord(lease.holder, clock.now(), lease.length, lease.pid, lease);
  const takingOver = (version, read) => {
    Object.assign(lease, inheritedFrom(read));
    return commit(version, stamped());
  };
  let landed = await claimed(place, takingOver, clock);
  return {
    renew: async () => {
      if (!(await isPresent(place))) throw goneRefusal(folder.forwarders);
      if (!(await commit(landed, stamped()))) throw runningRefusal(folder.forwarders);
      landed += 1;
    },
    release: async (failed) => {
      if (!(await isPresent(place))) return;
      if (await commit(landed, releasedRecord(stamped(), clock.now(), failed))) landed += 1;
    },
  };
}

/** The version the claim landed as, once a commit on the version read, given the lease read, lands with no live lease read. */
async function claimed(place, commitOn, clock) {
  for (;;) {
    const { text, version } = await leaseRead(place);
    const read = recordOrNone(text);
    if (isLive(read, clock.now())) throw runningRefusal(place);
    if (await commitOn(version, read)) return version + 1;
  }
}

function recordOrNone(text) {
  if (text === undefined) return undefined;
  try {
    return parseForwarderRecord(text);
  } catch (error) {
    if (error instanceof BoardRefusal) return undefined;
    throw error;
  }
}

function runningRefusal(where) {
  return new BoardRefusal('forwarder-running', `a forwarder already runs for this board; its lease in ${where} is live`);
}

function goneRefusal(where) {
  return new BoardRefusal('no-board', `this forwarder's lease in ${where} is not there, as where the board folder was removed, so it ends rather than make the board again`);
}
