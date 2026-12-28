import { randomBytes } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import path from 'node:path';
import { boardFolder } from './board-folder.mjs';
import { clearStaleTemporaries, takeMembersFile, unlessUnreadable } from './files.mjs';
import { makeBoard } from './board-folders.mjs';
import { boardFolderInThisForm } from './folder-opening.mjs';
import { readForwarderLease, takeForwarderLease } from './forwarder-record.mjs';
import { keptOnClaim, keptOnEndBeforeClaim } from './start-output-files.mjs';
import { runForwarding } from '../forwarder/run.mjs';
import { sayingOnce } from '../forwarder/faults-said.mjs';
import { PASS_ASKS, forwardingPass, requestsTaken } from './pass-plan.mjs';
import { answeredWalk } from '../walk.mjs';
import { readGrants } from './grants-folder.mjs';
import { userIdCache } from './os-users.mjs';
import { timeText } from '../time-forms.mjs';
import { readOutbox } from './outbox.mjs';
import { RecordUnavailable } from './record-hold.mjs';
import { failureAsTold } from './forwarder-starting.mjs';
import { openRecordForWriting } from './record-store.mjs';
import { checkNext, publish, recordMadeWhereThereIsNone, viewsLeftByOthersRemoved } from './publication.mjs';
import { MAX_REQUEST_BYTES } from '../forwarder/requests.mjs';
import { holderDecision, leaseSlice, stillCarried } from '../forwarder/liveness.mjs';
import { THIS_HOST } from '../harness-process.mjs';
import { isSameHost } from '../host-identity.mjs';
import { retiredMembers } from '../grants.mjs';
import { returnedToSenders, settledRetirements } from '../forwarder/returning.mjs';
import { awaitedMessages, undeliverableDecided } from '../forwarder/undeliverable-pass.mjs';
import { isQuietPass } from '../forwarder/quiet.mjs';
import { localReturnStore } from './returning.mjs';
import { localUndeliverableStore } from './undeliverable.mjs';

/**
 * Lets the work already queued on the event loop run before the next member's outbox is read. It
 * waits no length of time and reads none, so it is not a use of the clock.
 */
const otherWorkFirst = () => new Promise((resolve) => setImmediate(resolve));

/**
 * Runs the local board's forwarder, the only writer of the board's record.
 *
 * Before it reads or writes anything in the board folder it opens the folder in this build's form
 * (`boardFolderInThisForm`), naming the form of a new one, and is refused a folder of any other.
 *
 * It claims the board's forwarder lease, refused while another forwarder's is live, keeps it
 * renewed as its passes progress (`runForwarding`), and emits `{ forwarding: <board folder> }`. Each
 * claim and renewal is a commit on the lease's version it last read or landed
 * (`takeForwarderLease`), so a renewal that finds its version passed over, as by a successor's
 * claim once its lease lapsed, ends the run with `forwarder-running`. A renewal makes no folder: one
 * that finds the lease's place not there, as where the board folder was removed, ends the run with
 * `no-board` rather than make the board again.
 * Each pass looks in the outbox of each member the grants define or a fault in them left out
 * (`requesters`), and no other folder, takes a request only from a regular file the outbox's owner
 * owns (`takeMembersFile`), passes over an outbox that holds more than `MAX_SERVED_OUTBOX_ENTRIES`
 * (`readOutbox`), and decides every request whose outcome the record does not hold in one
 * transaction, waiting for the record while another connection holds it, however long, until
 * `signal` aborts, recording each post and its delivered fact, read, acknowledgement or refusal
 * (`decideRequest`). A request deferred, or met by a record that is not available, waits in its
 * outbox for a later pass. Each pass then returns the unread messages of each retired member it has not
 * settled (`returnedToSenders`), and writes the undeliverable fact of each message no session of
 * its recipient was in reach to read for the board's bound (`undeliverableDecided`). It looks up the
 * user id of each user the grants name once per run, so a user added to the machine later is found
 * after a restart.
 *
 * Records are keyed by the ids they were given and two forwarders' transactions are serialised by
 * the record, so a forwarder stopped at any point and started again, or two forwarders running at
 * once, decide each request once. The forwarder's record is renewed by work completed, never by work
 * begun: after a member's requests have been read from the outbox and the record, not before. A
 * pass whose reads find the record held by another connection ends without deciding, and the next
 * pass carries on; a wait for the record to be free, in a pass or while it is opened, renews the
 * record as each wait ends. Where the record is held, every earlier forwarder the lease carries that
 * still runs as the process recorded, as one stopped in a commit or while it writes views, is ended
 * (`earlierHoldersEnded`), so a stopped forwarder holds back the board only until its lease lapses,
 * however many forwarders hold the lease after it before one finds the record held. Any other holder
 * of the record is not a forwarder hung in its own work and is never ended, so the lease stays live
 * and posts waiting for the forwarder keep waiting; a forwarder hung in its own work lets its lease
 * lapse. When it stops it releases the lease, so the next forwarder may claim it at once.
 *
 * Its output is the board's from its claim on: the first thing it does once it holds the lease is to
 * make its own start output the board's output file and remove every other start's (`keptOnClaim`),
 * and one that ends before it claims keeps or removes its own (`keptOnEndBeforeClaim`), so a
 * failure that ends it at any later step is told in that file.
 *
 * Where the board has no record it makes one, published before it is there
 * (`recordMadeWhereThereIsNone`). It writes views only while it holds the record (`publication.mjs`),
 * so a forwarder whose lease has lapsed never writes over its successor's: stopped with the record
 * held, it keeps its successor from writing until it goes on or is ended; stopped without it, it
 * writes nothing until it holds the record again, and then from the record as it is. One that cannot
 * be ended, as it is unnamed, makes its successor wait and writes no wrong view. What remains is a
 * forwarder left with the old record open while its file is replaced (`TECH_DEBT.md`).
 *
 * After each pass's publication it checks the views of one commit the mark covers against the record
 * and makes them equal to it (`checkNext`), going on from the commit the lease says was checked last,
 * whichever forwarder checked it, so every commit below the mark is checked within as many passes as
 * the mark has commits, however long each forwarder runs.
 *
 * What the record holds and it cannot read it says on its output, once each (`sayingOnce`), and goes on:
 * such a row reaches only the members and the requests it concerns.
 *
 * With `idle`, it ends idle as `runForwarding` says, counting a pass quiet only where it took no
 * request and no message on the board waits on it for an outcome (`isQuietPass`),
 * whichever forwarder delivered it, so it stays until each has one. Its last look takes the
 * requests a pass would take, and decides none, and looks for a retirement it has not settled. A pass
 * that found the record held took nothing and looked at nothing, so it does not count toward the idle
 * length.
 *
 * @param {string} root the board folder
 * @param {{ watch?: number, idle?: number, emit: (value: unknown) => void, timing: import('../timing.mjs').Timing,
 *   signal?: AbortSignal, openRecord?: (file: string, options: object) => object, here?: import('../harness-process.mjs').Host }} options
 *   `timing` gives the clock and the lengths of the forwarder's lease and of the staleness of a
 *   temporary file; with `watch`, a pass every `watch` milliseconds until `signal` aborts or it ends
 *   idle, its lines said as `runForwarding` says them; without `watch`, one pass. `openRecord` opens
 *   the record for writing, and defaults to the store's own opener; a caller passes another only to
 *   observe the store's use. `here` is the host whose processes the forwarder names and looks at, this
 *   one by default.
 * @returns {Promise<{ pass: { recorded: number, acknowledged: number, refused: number } } | { stopped: string }>}
 *   without `watch`, what the one pass did; with it, `{ stopped: <board folder> }` once `signal` aborts
 *   or the idle length has passed
 * @throws {BoardRefusal} `bad-record` or `no-board` for a board folder `boardFolderInThisForm`
 *   refuses; `forwarder-running` while another forwarder's record is live; and, after the
 *   pass in progress, the error of a renewal of its record that failed
 */
export async function runForwarder(root, { watch, idle, emit, timing, signal, openRecord = openRecordForWriting, here = THIS_HOST }) {
  const folder = boardFolder(root);
  const lease = { holder: randomBytes(8).toString('hex'), length: timing.leases.forwarder, pid: String(process.pid) };
  const { clock, leases } = timing;
  const run = { record: undefined, awaited: undefined, settled: undefined, userIds: userIdCache(), clock, timing, here, lease, sayFault: sayingOnce(emit), endEarlierHolders: () => earlierHoldersEnded(lease, here) };
  let held;
  return runForwarding({
    where: root,
    take: async () => {
      try {
        await boardFolderInThisForm(root, clock.now);
        await makeBoard(root);
        held = await takeForwarderLease(folder, lease, { clock });
      } catch (error) {
        await keptOnEndBeforeClaim(root, { ended: error, stopped: signal?.aborted === true, readLease: () => readForwarderLease(folder), now: clock.now, sayFault: run.sayFault });
        throw error;
      }
      await keptOnClaim(root, run.sayFault);
    },
    open: async (progressed) => {
      await readiedBeforeItHoldsTheRecord(lease, held, here);
      await clearStaleTemporaries([folder.root, folder.forwarders, folder.views.staging], clock.now(), leases.staleWrite);
      run.record = await recordOnceAvailable(folder, watch ?? 0, openRecord, { progressed, clock: waitingOnTheRecord(clock, { progressed, run }), signal, lease: lease.length, sayFault: run.sayFault });
      run.settled = settledRetirements();
      run.awaited = awaitedMessages(run.settled);
    },
    pass: (progressed, stopped) => forwardOnce(folder, run, { progressed, stopped }),
    look: () => lookForWork(folder, run),
    renew: async () => {
      await held.renew();
      await namedWhereItCanBe(lease, here);
    },
    outlives: () => false,
    release: async (failure) => held?.release(failure === undefined ? undefined : failureAsTold(failure)),
    close: async () => run.record?.close(),
  }, { watch, idle, emit, signal, timing });
}

/**
 * Readies the lease before the forwarder opens the record: it carries on only the earlier holders
 * not seen gone (`stillCarried`), so the list stays bounded by the forwarders that may still hold the
 * record, and it names this forwarder's process where it can (`namedWhereItCanBe`), then commits the
 * lease. The claim is made before, as a look at the system's processes can be slow on a loaded
 * machine, and a forwarder holds nothing between its claim and this renewal.
 */
async function readiedBeforeItHoldsTheRecord(lease, held, here) {
  lease.predecessors = stillCarried(lease.predecessors ?? [], await decisionsOn(lease.predecessors ?? [], here));
  await namedWhereItCanBe(lease, here);
  await held.renew();
}

/**
 * Names this forwarder's process in its lease, by host, id and start time, so a later forwarder can
 * end it should it be stopped holding the record, where this host reads the start time now. It is
 * looked at once before the record is opened and again after each renewal until it is read, so the
 * name lands with the next renewal and no look delays one. It is never waited for: the forwarder
 * works unnamed meanwhile, as one that cannot be ended while unnamed (`TECH_DEBT.md`), and a host
 * that reads no start times, or cannot read its own name, does not name it then.
 */
async function namedWhereItCanBe(lease, here) {
  if (lease.identity !== undefined || !here.readsStartTimes) return;
  const observed = await here.observe(process.pid);
  const { host } = here;
  if ('startedAt' in observed && host !== undefined) lease.identity = { host, startedAt: observed.startedAt };
}

/**
 * What to do about each earlier holder (`holderDecision`), from a look at its process on this host;
 * one on another host, or that is this process, is not looked at.
 */
async function decisionsOn(predecessors, here) {
  const decisions = [];
  for (const earlier of predecessors) {
    const looked = isSameHost(earlier.host, here.host) && earlier.pid !== process.pid;
    decisions.push(holderDecision(earlier, { host: here.host, pid: process.pid, observed: looked ? await here.observe(earlier.pid) : NOT_LOOKED_AT }));
  }
  return decisions;
}

/** What a holder that is not looked at reads as; `holderDecision` decides such a holder before reading it. */
const NOT_LOOKED_AT = Object.freeze({ unreadable: 'not looked at' });

/**
 * What a forwarder does each time it finds the record held: it looks at each earlier holder its lease
 * carries (`inheritedFrom`), ends one that still runs on this host as the process recorded, as a
 * forwarder stopped in a commit or while it writes views does, so the operating system lets the
 * record go (`holderDecision`), and carries on the rest but those seen gone (`stillCarried`); its next
 * lease commit writes what it still carries. A holder that is not one of these, such as another
 * program with the record open, is never ended, and the forwarder waits for it to let go.
 *
 * The look and the signal are separate steps, and Node offers no way to signal a process by a
 * handle that outlives its id, as Linux's pidfds do, so a holder that exits between them, its id
 * given at once to another process, would leave that process signalled (`TECH_DEBT.md`).
 */
async function earlierHoldersEnded(lease, here) {
  const predecessors = lease.predecessors ?? [];
  const decisions = await decisionsOn(predecessors, here);
  predecessors.forEach((earlier, index) => {
    if (decisions[index] === 'end') endedNow(earlier.pid);
  });
  lease.predecessors = stillCarried(predecessors, decisions);
}

function endedNow(pid) {
  try {
    process.kill(pid, 'SIGKILL');
  } catch (error) {
    if (error?.code !== 'ESRCH') throw error;
  }
}

/**
 * The clock the record is waited on: each wait first ends the earlier holders that may hold it
 * (`earlierHoldersEnded`), and ends with the forwarder's record renewed
 * where a renewal is due, so a forwarder waiting on a record another connection holds keeps its lease.
 */
function waitingOnTheRecord(clock, { progressed, run }) {
  return { ...clock, sleep: async (ms, options) => {
    await run.endEarlierHolders();
    await clock.sleep(ms, options);
    await progressed();
  } };
}

/**
 * Opens the record for writing, making it where there is none (`recordMadeWhereThereIsNone`), and
 * waits while another connection holds it, as a forwarder stopped while it made it does. It is opened
 * before the forwarder says it is forwarding, so a forwarder that has said so has nothing left to
 * commit before its first request.
 */
async function recordOnceAvailable(folder, watch, openRecord, { progressed, clock, signal, lease, sayFault }) {
  for (;;) {
    try {
      await recordMadeWhereThereIsNone(folder, { clock, progressed });
      return openRecord(folder.record, { clock, signal, sayFault });
    } catch (error) {
      if (!(error instanceof RecordUnavailable)) throw error;
    }
    await clock.sleep(Math.min(Math.max(watch, 20), leaseSlice(lease)), { signal });
  }
}

/**
 * One pass: removes, in a run's first, what an earlier forwarder left of the views it was making
 * (`viewsLeftByOthersRemoved`), decides the undecided requests and publishes the record's views where a commit is not yet
 * published (`publish`). It then returns the unread messages of the members retired since
 * (`returnedToSenders`), before it writes the undeliverable facts that are due (`undeliverableDecided`),
 * as a message returned waits for none. What either writes is counted among what the pass recorded, and
 * is published in the same pass, so a forwarder that ends after it leaves the outcomes readable.
 *
 * It ends without any of these where the record is not available now. It says what the grants tables left
 * out as it last read them, and whether it was quiet (`isQuietPass`): it took no request and no message the run
 * follows waits on the forwarder. A pass that could not look is not quiet. It reports its progress after
 * each member's outbox it reads, after the decision and after each write of the publication, so a long
 * pass keeps its forwarder's record renewed; a pass stopped at one of those ends there, saying what it
 * decided (`stopped`).
 */
async function forwardOnce(folder, run, { progressed, stopped }) {
  const { sayFault, record } = run;
  const pass = { recorded: 0, acknowledged: 0, refused: 0 };
  let tables;
  const tablesNow = async () => {
    tables = await grantsAndUsers(folder, run.userIds);
    return tables;
  };
  const grantsNow = async () => (await tablesNow()).grants;
  const lookedBy = await tablesNow();
  try {
    if (!run.leftRemoved) await viewsLeftByOthersRemoved(folder, record, { progressed });
    run.leftRemoved = true;
    const taken = await decideRequests(folder, run, { lookedBy, tablesNow }, pass, progressed);
    await progressed();
    await publish(folder, record, { now: run.clock.now, progressed });
    const outcomes = localUndeliverableStore({ folder, record, sayFault });
    const appendsOutcomes = [
      () => returnedToSenders(localReturnStore({ record, sayFault }), { grants: tables.grants, grantsNow, settled: run.settled, now: timeText(run.clock.now()), progressed }),
      () => undeliverableDecided(outcomes, run.awaited, { grantsNow, timing: run.timing, here: run.here, sayFault, progressed }),
    ];
    const recordedForRequests = pass.recorded;
    for (const append of appendsOutcomes) pass.recorded += await append();
    await progressed();
    if (pass.recorded > recordedForRequests) await publish(folder, record, { now: run.clock.now, progressed });
    run.lease.checked = await checkNext(folder, record, run.lease.checked, { now: run.clock.now, progressed });
    return { pass, faults: tables.grants.faults, quiet: isQuietPass({ taken, followed: await run.awaited.followedNow(outcomes, progressed) }) };
  } catch (error) {
    if (stopped(error)) return { pass, faults: tables.grants.faults, stopped: true };
    if (!(error instanceof RecordUnavailable)) throw error;
    await run.endEarlierHolders();
    return { pass, faults: tables.grants.faults };
  }
}

/**
 * Whether a pass would find work: a request that waits to be taken, looked for as a pass does and
 * decided by none, or a member the grants retire that the run has not settled (`settledRetirements`). A
 * forwarder ending idle asks after it let its record go. A record that is held cannot be looked in, so
 * that answers as though one waits.
 */
async function lookForWork(folder, run) {
  try {
    await run.record.available();
    const judged = await grantsAndUsers(folder, run.userIds);
    const taken = await answeredWalk(requestsTaken({ ...judged, record: run.record, sayFault: run.sayFault }), answersOf(folder, run, async () => {}), "a forwarder's last look");
    return taken.length > 0 || run.settled.toLookAt(retiredMembers(judged.grants)).length > 0;
  } catch (error) {
    if (!(error instanceof RecordUnavailable)) throw error;
    await run.endEarlierHolders();
    return true;
  }
}

/**
 * Makes one pass (`forwardingPass`), its requests decided in one transaction, judged at one time.
 *
 * @returns {Promise<number>} how many requests it took
 */
async function decideRequests(folder, run, { lookedBy, tablesNow }, pass, progressed) {
  const now = timeText(run.clock.now());
  await run.record.available();
  const answers = { ...answersOf(folder, run, progressed), [PASS_ASKS.grants]: tablesNow };
  const { taken, decisions } = await answeredWalk(forwardingPass({ ...lookedBy, record: run.record, now, sayFault: run.sayFault }), answers, "a forwarder's pass");
  for (const { outcome } of decisions) if (Object.hasOwn(pass, outcome)) pass[outcome] += 1;
  return taken;
}

/**
 * The board folder and the record, as a pass's asks reach them: it lets other work run before each
 * member's outbox is looked at, and takes a request only from a regular file the outbox's owner owns
 * (`takeMembersFile`). An outbox that cannot be read holds nothing.
 */
function answersOf(folder, run, progressed) {
  return {
    [PASS_ASKS.owner]: async ({ owner }) => {
      await otherWorkFirst();
      return outboxOwner(folder.outbox(owner));
    },
    [PASS_ASKS.list]: ({ owner }) => unlessUnreadable(() => readOutbox(folder.outbox(owner)), { names: [], overfull: false }),
    [PASS_ASKS.take]: ({ entry: { owner, uid, name }, body }) => takeMembersFile(path.join(folder.outbox(owner), name), { owner: uid, maxBytes: MAX_REQUEST_BYTES, body }),
    [PASS_ASKS.progressed]: () => progressed(),
    [PASS_ASKS.decide]: ({ choices, instead }) => run.record.decideAll(choices, { instead }),
  };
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
