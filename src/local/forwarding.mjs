import { randomBytes } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import path from 'node:path';
import { boardFolder } from './board-folder.mjs';
import { clearStaleTemporaries, takeMembersFile, unlessUnreadable } from './files.mjs';
import { makeBoard } from './board-folders.mjs';
import { releaseForwarderRecord, renewForwarderRecord, takeForwarderRecord } from './forwarder-record.mjs';
import { runForwarding } from '../forwarder/run.mjs';
import { decideRequest, isDecided, namesToDecide, whatToTake } from './forwarder.mjs';
import { readGrants } from './grants-folder.mjs';
import { requesters } from '../grants.mjs';
import { userIdCache } from './os-users.mjs';
import { timeText } from '../time-forms.mjs';
import { readOutbox } from './outbox.mjs';
import { openRecordForWriting, RecordUnavailable } from './record-store.mjs';
import { publish } from './publication.mjs';
import { MAX_REQUEST_BYTES } from '../forwarder/requests.mjs';
import { leaseSlice } from '../forwarder/liveness.mjs';

/**
 * Lets the work already queued on the event loop run before the next member's outbox is read. It
 * waits no length of time and reads none, so it is not a use of the clock.
 */
const otherWorkFirst = () => new Promise((resolve) => setImmediate(resolve));

/**
 * Runs the local board's forwarder, the only writer of the board's record.
 *
 * It takes a forwarder record of its own, refusing while another forwarder's is live, keeps it
 * renewed as its passes progress (`runForwarding`), and emits `{ forwarding: <board folder> }`. Its
 * record is written only while holding the board's claim lock and only where no other forwarder's
 * is live (`takeForwarderRecord`, `renewForwarderRecord`), so a renewal that finds a successor's
 * record live ends the run with `forwarder-running`, its own record let go. A renewal makes no
 * folder: one that finds its own record not there, as where the board folder was removed, ends the
 * run with `no-board` rather than make the board again.
 * Each pass looks in the outbox of each member the grants define or a fault in them left out
 * (`requesters`), and no other folder, takes a request only from a regular file the outbox's owner
 * owns (`takeMembersFile`), passes over an outbox that holds more than `MAX_SERVED_OUTBOX_ENTRIES`
 * (`readOutbox`), and decides every request whose outcome the record does not hold in one
 * transaction, waiting for the record while another connection holds it, however long, until
 * `signal` aborts, recording each post and its delivered fact, read, acknowledgement or refusal
 * (`decideRequest`). A request deferred, or met by a record that is not available, waits in its
 * outbox for a later pass. It looks up the user id of each user the grants name once per run, so a
 * user added to the machine later is found after a restart.
 *
 * Records are keyed by the ids they were given and two forwarders' transactions are serialised by
 * the record, so a forwarder stopped at any point and started again, or two forwarders running at
 * once, decide each request once. The forwarder's record is renewed by work completed, never by work
 * begun: after a member's requests have been read from the outbox and the record, not before. A
 * pass whose reads find the record held by another connection ends without deciding, and the next
 * pass carries on; a wait for the record to be free, in a pass or while it is opened, renews the
 * record as each wait ends. A reader holding the record is not a forwarder hung in its own work, so
 * the lease stays live and posts waiting for the forwarder keep waiting; a forwarder hung in its own
 * work lets its lease lapse. It removes its record when it stops.
 *
 * With `idle`, it ends idle as `runForwarding` says. Its last look takes the requests a pass would
 * take, and decides none. A pass that found the record held took nothing and looked at nothing, so
 * it does not count toward the idle length.
 *
 * @param {string} root the board folder
 * @param {{ watch?: number, idle?: number, emit: (value: unknown) => void, timing: import('../timing.mjs').Timing,
 *   signal?: AbortSignal, openRecord?: (file: string, options: object) => object }} options
 *   `timing` gives the clock and the lengths of the forwarder's lease and of the staleness of a
 *   temporary file; with `watch`, a pass every `watch` milliseconds until `signal` aborts or it ends
 *   idle, its lines said as `runForwarding` says them; without `watch`, one pass. `openRecord` opens
 *   the record for writing, and defaults to the store's own opener; a caller passes another only to
 *   observe the store's use.
 * @returns {Promise<{ pass: { recorded: number, acknowledged: number, refused: number } } | { stopped: string }>}
 *   without `watch`, what the one pass did; with it, `{ stopped: <board folder> }` once `signal` aborts
 *   or the idle length has passed
 * @throws {BoardRefusal} `forwarder-running` while another forwarder's record is live; and, after the
 *   pass in progress, the error of a renewal of its record that failed
 */
export async function runForwarder(root, { watch, idle, emit, timing, signal, openRecord = openRecordForWriting }) {
  const folder = boardFolder(root);
  const lease = { holder: randomBytes(8).toString('hex'), length: timing.leases.forwarder, pid: String(process.pid) };
  const { clock, leases } = timing;
  const run = { record: undefined, userIds: userIdCache(), clock };
  return runForwarding({
    where: root,
    take: async () => {
      await makeBoard(root);
      await takeForwarderRecord(folder.forwarders, lease, { clock, signal });
    },
    open: async (progressed) => {
      await clearStaleTemporaries([folder.root, folder.forwarders, folder.views.staging], clock.now(), leases.staleWrite);
      run.record = await recordOnceAvailable(folder, watch ?? 0, openRecord, { clock: renewingWhileItWaits(clock, progressed), signal, lease: lease.length });
    },
    pass: (progressed, stopped) => forwardOnce(folder, run, { progressed, stopped }),
    look: () => lookForRequests(folder, run),
    renew: () => renewForwarderRecord(folder.forwarders, lease, { clock, signal }),
    outlives: () => false,
    release: () => releaseForwarderRecord(folder.forwarders, lease.holder),
    close: async () => run.record?.close(),
  }, { watch, idle, emit, signal, timing });
}

/**
 * The clock the record is waited for on: each wait it makes ends with the forwarder's record
 * renewed where a renewal is due, so a forwarder waiting on a record another connection holds
 * keeps its lease.
 */
function renewingWhileItWaits(clock, progressed) {
  return { ...clock, sleep: async (ms, options) => {
    await clock.sleep(ms, options);
    await progressed();
  } };
}

/**
 * Opens the record for writing, making it where there is none, and waits while another connection
 * holds it. It is opened before the forwarder says it is forwarding, so a forwarder that has said so
 * has nothing left to commit before its first request.
 */
async function recordOnceAvailable(folder, watch, openRecord, { clock, signal, lease }) {
  for (;;) {
    try {
      return openRecord(folder.record, { clock, signal });
    } catch (error) {
      if (!(error instanceof RecordUnavailable)) throw error;
    }
    await clock.sleep(Math.min(Math.max(watch, 20), leaseSlice(lease)), { signal });
  }
}

/**
 * One pass: decides the undecided requests, then publishes the record's views where a commit is
 * not yet published (`publish`), ending without either where the record is not available now, and
 * says what the grants it decided by left out, and whether it took no request (`quiet`): a pass
 * that could not look is not quiet. It reports its progress after each member's outbox it reads,
 * after the decision and after each write of the publication, so a long pass keeps its forwarder's
 * record renewed; a pass stopped at one of those ends there, saying what it decided (`stopped`).
 */
async function forwardOnce(folder, run, { progressed, stopped }) {
  const pass = { recorded: 0, acknowledged: 0, refused: 0 };
  const judged = await grantsAndUsers(folder, run.userIds);
  try {
    const taken = await decideRequests(folder, run, judged, pass, progressed);
    await progressed();
    await publish(folder, run.record, { now: run.clock.now, progressed });
    return { pass, faults: judged.grants.faults, quiet: taken === 0 };
  } catch (error) {
    if (stopped(error)) return { pass, faults: judged.grants.faults, stopped: true };
    if (!(error instanceof RecordUnavailable)) throw error;
    return { pass, faults: judged.grants.faults };
  }
}

/**
 * Whether a request waits to be taken, looked for as a pass does and decided by none: a forwarder
 * ending idle asks after it let its record go. A record that is held cannot be looked in, so
 * that answers as though one waits.
 */
async function lookForRequests(folder, run) {
  try {
    run.record.available();
    const judged = { ...(await grantsAndUsers(folder, run.userIds)), now: timeText(run.clock.now()) };
    return (await requestsInEachOutbox(folder, run, judged, async () => {})).length > 0;
  } catch (error) {
    if (!(error instanceof RecordUnavailable)) throw error;
    return true;
  }
}

/**
 * Decides every request this pass takes, in one transaction, judged at one time.
 *
 * @returns {Promise<number>} how many requests it took
 */
async function decideRequests(folder, run, judged, pass, progressed) {
  const now = timeText(run.clock.now());
  run.record.available();
  const entries = await requestsInEachOutbox(folder, run, { ...judged, now }, progressed);
  if (entries.length === 0) return 0;
  const decisions = await run.record.decideAll(entries.map((entry) => (held) => decideRequest({ record: held, grants: judged.grants, userIds: judged.userIds, entry, now })));
  for (const { outcome } of decisions) if (Object.hasOwn(pass, outcome)) pass[outcome] += 1;
  return entries.length;
}

/**
 * Takes every request waiting at `now` in the outbox of each member the grants define or left out
 * (`requesters`), for a pass to decide or for the last look to count, letting other work run between
 * one member and the next.
 */
async function requestsInEachOutbox(folder, run, judged, progressed) {
  const entries = [];
  for (const owner of requesters(judged.grants)) {
    await otherWorkFirst();
    entries.push(...(await takenRequests(folder, run, { ...judged, owner })));
    await progressed();
  }
  return entries;
}

/**
 * The member's requests this pass decides: those in its outbox, oldest first by their names, whose
 * outcome the record does not hold and that would not only wait, each taken from its file as far as
 * its decision needs. From an outbox that holds more than `MAX_SERVED_OUTBOX_ENTRIES`, which only
 * something other than the member's commands can make, none.
 */
async function takenRequests(folder, { record }, { grants, userIds, owner, now }) {
  const outbox = folder.outbox(owner);
  const uid = await outboxOwner(outbox);
  if (uid === undefined) return [];
  const { names: listed, overfull } = await unlessUnreadable(() => readOutbox(outbox), { names: [], overfull: false });
  if (overfull) return [];
  const taken = [];
  for (const name of namesToDecide({ grants, userIds, owner, uid, names: listed })) {
    if (isDecided(record, { owner, name })) continue;
    const take = whatToTake({ record, grants, userIds, entry: { owner, uid, name }, now });
    if (take === 'nothing') continue;
    const content = await takeMembersFile(path.join(outbox, name), { owner: uid, maxBytes: MAX_REQUEST_BYTES, body: take === 'text' });
    if (content !== undefined) taken.push({ owner, uid, name, ...content });
  }
  return taken;
}

/**
 * The user id that owns a member's outbox, or undefined where there is none, its owner has made it
 * unreachable, or it is not a folder of its own but a symbolic link.
 */
async function outboxOwner(outbox) {
  return unlessUnreadable(async () => {
    try {
      const status = await lstat(outbox);
      return status.isDirectory() ? status.uid : undefined;
    } catch (error) {
      if (error?.code === 'ENOENT') return undefined;
      throw error;
    }
  }, undefined);
}

async function grantsAndUsers(folder, userIds) {
  const grants = await readGrants(folder.grants);
  return { grants, userIds: userIds([...grants.members.values()].map(({ user }) => user).filter((user) => user !== undefined)) };
}
