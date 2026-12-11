import { rename, stat } from 'node:fs/promises';
import { userInfo } from 'node:os';
import path from 'node:path';
import { leaseSlice } from '../forwarder/liveness.mjs';
import { boardFolder } from './board-folder.mjs';
import { makeBoardFolder } from './board-folders.mjs';
import { removeIfPresent, temporaryNameFor } from './files.mjs';
import { isLive, readForwarderRecords } from './forwarder-record.mjs';
import { boardEntryBeside, launchDetached } from './forwarder-launch.mjs';

/**
 * The pause between passes of a started forwarder: a request waits at most this long to be seen. It
 * is the README's `--watch 200`, short enough that a post is not felt to wait and long enough that
 * a board nobody posts to costs a few reads of its outboxes a second.
 */
export const STARTED_WATCH_MS = 200;
/** How long the starter waits between looks at the lease of the forwarder it started. */
const LOOK_MS = 20;
/** The file in the board folder that holds the output of the latest forwarder a command started. */
export const FORWARDER_LOG = 'forwarder.log';

/**
 * The part of a local board that has a forwarder running when a command needs one: `ensure()`
 * spawns `board forward --watch <STARTED_WATCH_MS> --idle <the board's idle lease>` in the board
 * folder, detached from the command, in a session of its own, from the `board` entry beside the
 * running command, and the forwarder it spawns claims the board's lease or is refused it
 * (`takeForwarderRecord`), so starting one is "spawn one and let the claim decide".
 *
 * Askings that overlap share one attempt. It starts nothing where a forwarder's lease is live, nor
 * where the running user neither owns the board folder nor is making it, since only the owner writes
 * a lease. It waits for the forwarder it started for at most one forwarder lease, the board's own
 * measure of a forwarder that is not making progress; one that has neither a live lease nor ended by
 * then is given up on and killed, so a command that keeps asking does not leave hung forwarders
 * behind, one for each try. It is killed with SIGKILL rather than asked to stop with SIGTERM, which a
 * forwarder whose process is stuck never acts on; one that took the lease in the moment before it
 * was killed leaves a record that lapses after one lease. Where a start gave no live lease, or could
 * not be made, as where the output file or the board folder cannot be written or the `board` entry
 * is not there, it is not tried again for a slice of the forwarder's lease (`leaseSlice`), so a
 * command that keeps asking while a post waits spawns at most one forwarder in each.
 *
 * The forwarder runs with the environment it is given, as the command's own. Its standard output and
 * error go to a file of their own until it is known whether it holds the lease: the winner's becomes
 * the board's `forwarder.log`, and one that lost to another's lease is removed, so a claimant that
 * loses never replaces the winner's.
 *
 * @param {string} root the board folder
 * @param {object} context
 * @param {import('../timing.mjs').Timing} context.timing the clock it waits on, and the lengths of the leases
 * @param {string} context.running the file of the command that is running, whose folder holds the
 *   `board` entry the forwarder runs from
 * @param {Record<string, string | undefined>} context.env the environment the forwarder inherits
 * @returns {{ ensure: () => Promise<boolean> }} `ensure` resolves to whether a forwarder's lease is
 *   live: at once where one is, otherwise once the forwarder it started holds one, has ended, or has
 *   had one forwarder lease to take one; and to false where none may be started or the start could
 *   not be made. It rejects with any other error, such as one reading the lease records or keeping
 *   the forwarder's output file, rather than answer that none could be had.
 */
export function forwarderStarter(root, { timing, running, env }) {
  const folder = boardFolder(root);
  const { clock, leases } = timing;
  const retryAfter = leaseSlice(leases.forwarder);
  let failedAt;

  const liveRecords = async () => (await readForwarderRecords(folder.forwarders)).filter((record) => isLive(record, clock.now()));
  const isCoolingDown = () => failedAt !== undefined && clock.now() - failedAt < retryAfter;

  async function start() {
    const output = path.join(root, temporaryNameFor(FORWARDER_LOG, clock.now()));
    const child = await launchedWhereAllowed(output);
    if (child === undefined) return false;
    const live = await leaseOnceTakenOrGivenUp(child);
    if (live.length === 0) child.end();
    await keepOutputOfWinner(output, child, live);
    return live.length > 0;
  }

  /** The live lease records, once the child or another holds one, the child has ended, or one forwarder lease has passed. */
  async function leaseOnceTakenOrGivenUp(child) {
    const givenUpAt = clock.now() + leases.forwarder;
    let ended = false;
    child.ended.then(() => { ended = true; });
    let live = await liveRecords();
    while (live.length === 0 && !ended && clock.now() < givenUpAt) {
      await Promise.race([child.ended, clock.sleep(Math.min(LOOK_MS, givenUpAt - clock.now()))]);
      live = await liveRecords();
    }
    return live;
  }

  async function keepOutputOfWinner(output, child, live) {
    const lostToAnother = live.length > 0 && !live.some(({ pid }) => pid === String(child.pid));
    if (lostToAnother) await removeIfPresent(output);
    else await rename(output, path.join(root, FORWARDER_LOG));
  }

  /** The forwarder launched with its output in `output`; undefined where none may be started or the launch could not be made. */
  async function launchedWhereAllowed(output) {
    const args = ['forward', '--watch', String(STARTED_WATCH_MS), '--idle', String(leases.idle)];
    try {
      if (!(await mayStartOn(root))) return undefined;
      return await launchDetached({ entry: await boardEntryBeside(running), args, env, cwd: root, output });
    } catch (error) {
      if (isSystemError(error)) return undefined;
      throw error;
    }
  }

  async function attempt() {
    if ((await liveRecords()).length > 0) return true;
    if (isCoolingDown()) return false;
    const started = await start();
    if (!started) failedAt = clock.now();
    return started;
  }

  let asking;
  return { ensure: () => (asking ??= attempt().finally(() => { asking = undefined; })) };
}

/** Whether the running user may start a forwarder on the board folder, which it then makes where it is not there yet. */
async function mayStartOn(root) {
  if (!(await isOwnedByRunningUser(root))) return false;
  await makeBoardFolder(root, root);
  return true;
}

/** Whether the running user owns the folder, or it is not there yet, for the user to make. */
async function isOwnedByRunningUser(root) {
  try {
    return (await stat(root)).uid === userInfo().uid;
  } catch (error) {
    if (error?.code === 'ENOENT') return true;
    throw error;
  }
}

/** An error the operating system gave a call on a file, a folder or a process: made while starting the forwarder, it says the start could not be made. */
function isSystemError(error) {
  return typeof error?.syscall === 'string';
}
