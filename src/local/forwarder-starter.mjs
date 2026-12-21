import { open, rename, stat, utimes } from 'node:fs/promises';
import { userInfo } from 'node:os';
import path from 'node:path';
import { boardFolder } from './board-folder.mjs';
import { makeBoard } from './board-folders.mjs';
import { removeIfPresent, temporaryNameFor } from './files.mjs';
import { isLive, readForwarderLease } from './forwarder-record.mjs';
import { boardEntryBeside, launchDetached } from './forwarder-launch.mjs';
import { BoardRefusal } from '../refusal.mjs';
import { answerAfterStart, forwarderArgs, mayStartOn, nextLook, outcomeOfStart, startDecision } from './forwarder-starting.mjs';

/** The file in the board folder that holds the output of the latest forwarder a command started. */
export const FORWARDER_LOG = 'forwarder.log';

/** How much of the end of the board's output file the starter reads: enough for the last line a refused forwarder prints. */
const OUTPUT_END_BYTES = 64 * 1024;

/**
 * The part of a local board that has a forwarder running when a command needs one: `ensure()`
 * spawns `board forward --watch <STARTED_WATCH_MS> --idle <the board's idle lease>` in the board
 * folder, detached from the command, in a session of its own, from the `board` entry beside the
 * running command, and the forwarder it spawns claims the board's lease or is refused it
 * (`takeForwarderLease`), so starting one is "spawn one and let the claim decide".
 *
 * Askings that overlap share one attempt. It starts nothing where a forwarder's lease is live, nor
 * where the running user neither owns the board folder nor is making it, since only the owner writes
 * a lease. It waits for the forwarder it started for at most one forwarder lease, the board's own
 * measure of a forwarder that is not making progress, and then answers without it. It never ends the
 * forwarder it started: nothing a claim waits on can be held, so one that has not claimed by then
 * is slow, as on a loaded machine, and goes on to claim the board, delivering what waits, or to be
 * refused and end. Every ask made while a start is waited for shares that start, so a process starts
 * at most one forwarder each forwarder lease and slice however often it asks, and a started forwarder
 * that is stopped before it claims holds back none of its starter's later asks. Where a start
 * gave no live lease, or could not be made, as where the output file
 * or the board folder cannot be written or the `board` entry is not there, it is not tried again for
 * a slice of the forwarder's lease (`leaseSlice`), so a command that keeps asking while a post waits
 * spawns at most one forwarder in each.
 *
 * The forwarder runs with the environment it is given, as the command's own. Its standard output and
 * error go to a file of their own until it is known whether it holds the lease: the winner's becomes
 * the board's `forwarder.log`, written as of that moment on the board's clock, and one that lost to
 * another's lease is removed, so a claimant that loses never replaces the winner's.
 *
 * @param {string} root the board folder
 * @param {object} context
 * @param {import('../timing.mjs').Timing} context.timing the clock it waits on, and the lengths of the leases
 * @param {string} context.running the file of the command that is running, whose folder holds the
 *   `board` entry the forwarder runs from
 * @param {Record<string, string | undefined>} context.env the environment the forwarder inherits
 * @param {number} [context.user] the user id of the running user, whose own board folder it may start
 *   a forwarder on; the process's own by default
 * @returns {{ ensure: () => Promise<boolean> }} `ensure` resolves to whether a forwarder's lease is
 *   live: at once where one is, otherwise once the forwarder it started holds one, has ended, or has
 *   had one forwarder lease to take one; and to false where none may be started or the start could
 *   not be made. It rejects with `ForwarderFailed` where no lease is live and a failure ended the
 *   board's last forwarder within one forwarder lease (`startDecision`), starting none, so whoever
 *   waits on the board is told why rather than wait on forwarders that end as that one did: a
 *   failure the lease records, or a refusal the board's output file ends in, as a forwarder prints
 *   one when it is refused the board before it claims it, such as a forwarders folder it may not
 *   write. The output file is the board's own, so every command of the board's owner tells the same
 *   failure until a forwarder lease has passed since it was written, and the first to ask after that
 *   starts a forwarder again. It rejects with any other error, such as one reading the lease or
 *   keeping the forwarder's output file, rather than answer that none could be had.
 */
export function forwarderStarter(root, { timing, running, env, user = userInfo().uid }) {
  const folder = boardFolder(root);
  const { clock, leases } = timing;
  let failedAt;

  const liveLease = async () => {
    const lease = await readForwarderLease(folder);
    return isLive(lease, clock.now()) ? lease : undefined;
  };

  async function start() {
    const output = path.join(root, temporaryNameFor(FORWARDER_LOG, clock.now()));
    const child = await launchedWhereAllowed(output);
    if (child === undefined) return false;
    const live = await liveOnceLookedEnough(child);
    const outcome = outcomeOfStart({ live, pid: child.pid });
    if (outcome.output === 'remove') await removeIfPresent(output);
    else await keptAsTheBoardsOutput(output);
    return outcome.hasForwarder;
  }

  /** Makes `output` the board's output file, written as of now on the board's clock, so every command reads it at the time this one did. */
  async function keptAsTheBoardsOutput(output) {
    const kept = path.join(root, FORWARDER_LOG);
    await rename(output, kept);
    const nowInSeconds = clock.now() / 1000;
    await utimes(kept, nowInSeconds, nowInSeconds);
  }

  /**
   * The board's output file as it stands (`BoardOutput`), undefined where there is none this user can
   * read, such as one not there or one of another user's it may not open. It is read only to tell a
   * refusal it ends in, so one that cannot be read tells none, and a start goes on to meet what is
   * wrong with it, as keeping its own output there.
   */
  async function boardOutput() {
    try {
      return await outputAsRead(path.join(root, FORWARDER_LOG));
    } catch (error) {
      if (isSystemError(error)) return undefined;
      throw error;
    }
  }

  /** The live lease, once the starter looks no more (`nextLook`); undefined where it is not live then. */
  async function liveOnceLookedEnough(child) {
    const startedAt = clock.now();
    let ended = false;
    child.ended.then(() => { ended = true; });
    let live = await liveLease();
    const waitBeforeNextLook = () => nextLook({ live, ended, startedAt, now: clock.now(), lease: leases.forwarder });
    for (let wait = waitBeforeNextLook(); wait !== undefined; wait = waitBeforeNextLook()) {
      await Promise.race([child.ended, clock.sleep(wait)]);
      live = await liveLease();
    }
    return live;
  }

  /** The forwarder launched with its output in `output`; undefined where none may be started or the launch could not be made. */
  async function launchedWhereAllowed(output) {
    try {
      if (!(await mayStartOnBoard(root, user))) return undefined;
      return await launchDetached({ entry: await boardEntryBeside(running), args: forwarderArgs(leases), env, cwd: root, output });
    } catch (error) {
      if (isSystemError(error)) return undefined;
      throw error;
    }
  }

  /** What the starter observed of the board, as the start decision and the answer after a start take it. */
  async function observed() {
    return { lease: await readForwarderLease(folder), output: await boardOutput(), user, now: clock.now(), length: leases.forwarder };
  }

  async function attempt() {
    const decision = startDecision({ ...(await observed()), failedAt });
    if (typeof decision === 'object') throw new ForwarderFailed(decision.failed);
    if (decision !== 'start') return decision === 'live';
    const started = await start();
    if (!started) failedAt = clock.now();
    const answer = answerAfterStart({ ...(await observed()), started });
    if ('failed' in answer) throw new ForwarderFailed(answer.failed);
    return answer.hasForwarder;
  }

  let asking;
  return { ensure: () => (asking ??= attempt().finally(() => { asking = undefined; })) };
}

/**
 * `board-failed`: the board's last forwarder ended for a failure of its own, such as a record it
 * cannot read, which ends every forwarder started on the board until it is put right. What waits
 * on a forwarder is answered with it, and a request written stays on the board for one that can
 * serve it.
 */
export class ForwarderFailed extends BoardRefusal {
  constructor(why) {
    super('board-failed', `the board's forwarder ended, failing: ${why}. A request waits on the board for a forwarder that can serve it, and one is started again a forwarder lease after that end. Tell whoever runs the board: the forwarder's output says what failed and what to do`);
  }
}

/** The end of the output file `file`, when it was last written, and who owns it (`BoardOutput`). */
async function outputAsRead(file) {
  const handle = await open(file, 'r');
  try {
    const { size, mtimeMs, uid } = await handle.stat();
    const length = Math.min(size, OUTPUT_END_BYTES);
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(length), 0, length, size - length);
    return { text: buffer.subarray(0, bytesRead).toString('utf8'), at: Math.round(mtimeMs), owner: uid };
  } finally {
    await handle.close();
  }
}

/** Whether the running user may start a forwarder on the board folder (`mayStartOn`), which it then makes where it is not there yet. */
async function mayStartOnBoard(root, user) {
  if (!mayStartOn({ owner: await ownerOf(root), user })) return false;
  await makeBoard(root);
  return true;
}

/** The user id that owns the folder, or undefined where it is not there yet. */
async function ownerOf(root) {
  try {
    return (await stat(root)).uid;
  } catch (error) {
    if (error?.code === 'ENOENT') return undefined;
    throw error;
  }
}

/** An error the operating system gave a call on a file, a folder or a process: made while starting the forwarder, it says the start could not be made. */
function isSystemError(error) {
  return typeof error?.syscall === 'string';
}
