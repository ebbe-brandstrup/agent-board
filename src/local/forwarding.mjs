import { randomBytes } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import path from 'node:path';
import { setImmediate as otherWorkFirst, setTimeout as sleep } from 'node:timers/promises';
import { BoardRefusal } from '../refusal.mjs';
import { boardFolder } from './board-folder.mjs';
import { clearStaleTemporaries, makeBoardFolder, takeMembersFile, unlessUnreadable } from './files.mjs';
import { forwarderRecord, keepForwarderRecord, releaseForwarderRecord, takeForwarderRecord } from './forwarder-record.mjs';
import { decideRequest, isDecided, namesToDecide, whatToTake } from './forwarder.mjs';
import { readGrants } from './grants-folder.mjs';
import { MemberId } from '../member-id.mjs';
import { userIdCache } from './os-users.mjs';
import { readOutbox } from './outbox.mjs';
import { openRecordForWriting, RecordUnavailable } from './record-store.mjs';
import { MAX_REQUEST_BYTES } from './requests.mjs';

/**
 * Runs the local board's forwarder, the only writer of the board's record.
 *
 * It takes a forwarder record of its own, refusing while another forwarder's is live, keeps it
 * renewed while it runs, and emits `{ forwarding: <board folder> }`. Each pass looks in the outbox of
 * each member the grants define and no other folder, takes a request only from a regular file the
 * outbox's owner owns (`takeMembersFile`), passes over an outbox that holds more than
 * `MAX_SERVED_OUTBOX_ENTRIES` (`readOutbox`), and decides every request whose outcome the record
 * does not hold in one transaction, recording each post and its delivered fact, read,
 * acknowledgement or refusal (`decideRequest`). A request deferred, or met by a record that is not available, waits in
 * its outbox for a later pass. It looks up the user id of each user the grants name once per run, so
 * a user added to the machine later is found after a restart. Records are keyed by the ids they were
 * given and two forwarders' transactions are serialised by the record, so a forwarder stopped at any
 * point and started again, or two
 * forwarders running at once, decide each request once. A pass that finds the record held by
 * another connection beyond its bound stops there, and the next pass carries on. It removes its
 * record when it stops.
 *
 * @param {string} root the board folder
 * @param {{ watch?: number, emit: (value: unknown) => void, clock?: () => number, signal?: AbortSignal,
 *   openRecord?: (file: string) => object }} options
 *   with `watch`, a pass every `watch` milliseconds until `signal` aborts, each pass that did
 *   something emitted as a line; without, one pass. `openRecord` opens the record for writing, and
 *   defaults to the store's own opener; a caller passes another only to observe the store's use.
 * @returns {Promise<{ pass: { recorded: number, acknowledged: number, refused: number } } | { stopped: string }>}
 *   without `watch`, what the one pass did; with it, `{ stopped: <board folder> }` once `signal` aborts
 * @throws {BoardRefusal} `forwarder-running` while another forwarder's record is live; and, after the
 *   pass in progress, the error of a renewal of its record that failed
 */
export async function runForwarder(root, { watch, emit, clock = Date.now, signal, openRecord = openRecordForWriting }) {
  const folder = boardFolder(root);
  await makeForwarderFolders(folder);
  const holder = randomBytes(8).toString('hex');
  await takeForwarderRecord(folder.forwarders, forwarderRecord(holder, clock(), watch), clock());
  const keeping = keepForwarderRecord(folder.forwarders, holder, watch, clock);
  const run = { record: undefined, userIds: userIdCache(), clock };
  try {
    await clearStaleTemporaries([folder.root, folder.forwarders], clock());
    run.record = await recordOnceAvailable(folder, watch ?? 0, openRecord);
    emit({ forwarding: root });
    for (;;) {
      const line = await forwardOnce(folder, run);
      throwIfRenewalFailed(keeping);
      if (watch === undefined) return line;
      if (didSomething(line)) emit(line);
      if (!(await sleptUnlessStopped(watch, signal))) return { stopped: root };
    }
  } finally {
    run.record?.close();
    await keeping.stop();
    await releaseForwarderRecord(folder.forwarders, holder);
  }
}

function throwIfRenewalFailed(keeping) {
  const failure = keeping.failure();
  if (failure !== undefined) throw failure;
}

async function makeForwarderFolders(folder) {
  for (const made of [folder.root, folder.members, folder.grants, folder.forwarders]) await makeBoardFolder(folder.root, made);
}

/**
 * Opens the record for writing, making it where there is none, and waits while another connection
 * holds it. It is opened before the forwarder says it is forwarding, so a forwarder that has said so
 * has nothing left to commit before its first request.
 */
async function recordOnceAvailable(folder, watch, openRecord) {
  for (;;) {
    try {
      return openRecord(folder.record);
    } catch (error) {
      if (!(error instanceof RecordUnavailable)) throw error;
    }
    await sleep(Math.max(watch, 20));
  }
}

/** One pass: decides the undecided requests, stopping where the record is not available now. */
async function forwardOnce(folder, run) {
  const pass = { recorded: 0, acknowledged: 0, refused: 0 };
  try {
    await decideRequests(folder, run, await grantsOrRefusal(folder, run.userIds), pass);
  } catch (error) {
    if (!(error instanceof RecordUnavailable)) throw error;
  }
  return { pass };
}

/**
 * Takes every request this pass decides from the outbox of each member the grants define, letting
 * other work run between one member and the next, and decides them all in one transaction.
 */
async function decideRequests(folder, run, judged, pass) {
  const now = new Date(run.clock()).toISOString();
  const entries = [];
  for (const owner of grantedMembers(judged.grants)) {
    await otherWorkFirst();
    entries.push(...(await takenRequests(folder, run, { ...judged, owner, now })));
  }
  if (entries.length === 0) return;
  const decisions = await run.record.decideAll(entries.map((entry) => (held) => decideRequest({ record: held, grants: judged.grants, userIds: judged.userIds, entry, now })));
  for (const { outcome } of decisions) if (Object.hasOwn(pass, outcome)) pass[outcome] += 1;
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

function grantedMembers(grants) {
  return grants instanceof BoardRefusal ? [] : [...grants.keys()].map((id) => MemberId.parse(id));
}

function didSomething({ pass }) {
  return Object.values(pass).some((count) => count > 0);
}

async function sleptUnlessStopped(watch, signal) {
  if (signal?.aborted) return false;
  try {
    await sleep(watch, undefined, { signal });
    return true;
  } catch (error) {
    if (error?.name === 'AbortError') return false;
    throw error;
  }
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

async function grantsOrRefusal(folder, userIds) {
  try {
    const grants = await readGrants(folder.grants);
    return { grants, userIds: userIds([...grants.values()].map(({ user }) => user).filter((user) => user !== undefined)) };
  } catch (error) {
    if (error instanceof BoardRefusal) return { grants: error, userIds: new Map() };
    throw error;
  }
}
