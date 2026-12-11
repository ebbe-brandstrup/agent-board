import { rename, stat } from 'node:fs/promises';
import { userInfo } from 'node:os';
import path from 'node:path';
import { leaseSlice } from '../forwarder/liveness.mjs';
import { boardFolder } from './board-folder.mjs';
import { makeBoardFolder } from './board-folders.mjs';
import { removeIfPresent, temporaryNameFor } from './files.mjs';
import { isLive, readForwarderRecords } from './forwarder-record.mjs';
import { boardEntryBeside, launchDetached } from './forwarder-launch.mjs';
import { OUTPUT_LIMIT_VARIABLE } from './forwarder-output.mjs';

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
/** The most bytes a started forwarder keeps in its output file (`keptWithinLimit`). */
export const OUTPUT_LIMIT_BYTES = 64 * 1024;
/** The error codes of a folder the running user may not make or write in. */
const UNWRITABLE = new Set(['EACCES', 'EPERM', 'EROFS', 'ENOTDIR']);

/**
 * The part of a local board that has a forwarder running when a command needs one: `ensure()`
 * spawns `board forward --watch <STARTED_WATCH_MS> --idle <the board's idle lease>` detached from
 * the command, in a session of its own, from the `board` entry beside the running command, and
 * the forwarder it spawns claims the board's lease or is refused it (`takeForwarderRecord`), so
 * starting one is "spawn one and let the claim decide".
 *
 * Askings that overlap share one attempt. It starts nothing where a forwarder's lease is live, nor where the running user neither owns the
 * board folder nor is making it, since only the owner writes a lease. A forwarder it started that
 * ended without a live lease, its folder unwritable or its grants unreadable, is not tried again for
 * a slice of the forwarder's lease (`leaseSlice`), so a command that keeps asking while a post waits
 * spawns at most one forwarder in each.
 *
 * The forwarder runs with the environment it is given, as the command's own, and its output goes to
 * a file of its own until it is known whether it holds the lease: the winner's becomes the board's
 * `forwarder.log`, and one that lost to another's lease is removed, so a claimant that loses never
 * replaces the winner's.
 *
 * @param {string} root the board folder
 * @param {object} context
 * @param {import('../timing.mjs').Timing} context.timing the clock it waits on, and the lengths of the leases
 * @param {string} context.running the file of the command that is running (`process.argv[1]`), whose
 *   folder holds the `board` entry the forwarder runs from
 * @param {Record<string, string | undefined>} context.env the environment the forwarder inherits
 * @param {typeof launchDetached} [context.launch] starts the process, as `launchDetached` does
 * @returns {{ ensure: () => Promise<boolean> }} `ensure` resolves to whether a forwarder's lease is
 *   live: at once where one is, otherwise once the forwarder it started holds one or has ended; and to
 *   false where none may be started
 */
export function forwarderStarter(root, { timing, running, env, launch = launchDetached }) {
  const folder = boardFolder(root);
  const { clock, leases } = timing;
  const retryAfter = leaseSlice(leases.forwarder);
  let failedAt;

  const liveRecords = async () => (await readForwarderRecords(folder.forwarders)).filter((record) => isLive(record, clock.now()));
  const isCoolingDown = () => failedAt !== undefined && clock.now() - failedAt < retryAfter;

  async function start() {
    const output = path.join(root, temporaryNameFor(FORWARDER_LOG, clock.now()));
    const args = ['forward', '--watch', String(STARTED_WATCH_MS), '--idle', String(leases.idle)];
    const forwarderEnv = { ...env, [OUTPUT_LIMIT_VARIABLE]: String(OUTPUT_LIMIT_BYTES) };
    const child = await launch({ entry: await boardEntryBeside(running), args, env: forwarderEnv, output });
    let ended = false;
    child.ended.then(() => { ended = true; });
    let live = await liveRecords();
    while (live.length === 0 && !ended) {
      await Promise.race([child.ended, clock.sleep(LOOK_MS)]);
      live = await liveRecords();
    }
    await keepOutputOfWinner(output, child, live);
    return live.length > 0;
  }

  async function keepOutputOfWinner(output, child, live) {
    const lostToAnother = live.length > 0 && !live.some(({ pid }) => pid === String(child.pid));
    if (lostToAnother) await removeIfPresent(output);
    else await rename(output, path.join(root, FORWARDER_LOG));
  }

  async function attempt() {
    if ((await liveRecords()).length > 0) return true;
    if (isCoolingDown() || !(await mayStartOn(root)) || !(await madeFolder(root))) return false;
    const started = await start();
    if (!started) failedAt = clock.now();
    return started;
  }

  let asking;
  return { ensure: () => (asking ??= attempt().finally(() => { asking = undefined; })) };
}

/** Whether the running user owns the board folder or the folder is not there yet, for the user to make. */
async function mayStartOn(root) {
  try {
    return (await stat(root)).uid === userInfo().uid;
  } catch (error) {
    if (error?.code === 'ENOENT') return true;
    throw error;
  }
}

/** Makes the board folder where it is not there; false where the running user may not make it. */
async function madeFolder(root) {
  try {
    await makeBoardFolder(root, root);
    return true;
  } catch (error) {
    if (UNWRITABLE.has(error?.code)) return false;
    throw error;
  }
}
