import { BoardRefusal } from '../refusal.mjs';
import { leaseSlice } from './liveness.mjs';

/**
 * Runs a board's forwarder through its store, the same on every board: it takes a forwarder record
 * of its own, keeps it renewed as its work progresses, says where it forwards, makes a pass every
 * `watch` milliseconds until `signal` aborts (one pass without `watch`), says each pass that did
 * something unless it has an idle length, and lets its record go when it stops.
 *
 * Where a pass's grants leave out something other than what the run last said, starting from
 * nothing, it says what they leave out, `{ grants: { faults } }` with each fault's table and why,
 * before that pass's own line where it says one, so whoever runs the forwarder learns of a refused table or a grant
 * left out, and of their repair.
 *
 * A run with `watch` goes on past a pass or a renewal whose failure the store `outlives`, since the
 * next may reach the board. It says why it does not reach it, `{ refused, why }`, when that starts
 * and whenever the reason changes, and `{ forwarding }` again once it does, so a forwarder that is up
 * and forwards nothing is told from one that forwards.
 *
 * The record is a lease on the forwarder's progress, not on its process. It is renewed at each step
 * a pass reports (`progressed`), when a pass finishes, and while the run waits after a pass that
 * finished, each at most once per `RENEWALS_PER_LEASE`th of the lease, and never from a timer that
 * runs whatever the passes do. A pass that hangs, or passes that keep failing to reach
 * the board, lets the lease lapse: waiting posts answer `queued` and another forwarder may take
 * over, which the board's records, written once per identity, make harmless.
 *
 * A stop asked for by `signal` ends the run at the next step a pass reports, or in its wait between
 * passes; a step already begun, such as a commit, is finished first, and the pass ends there and
 * says what it did, its line said as any pass's is. So a long pass does not hold a stop off until it
 * is done, what it did is said, and what it left undone the next forwarder's pass does.
 *
 * With `idle`, the run ends once its passes have been quiet for that long (`quiet` passes, as the
 * store judges them, measured from the last pass that was not, or the start): it lets its record go,
 * has the store look for work once more (`look()`), and where that look finds any
 * takes its record again and carries on, ending where the take is refused because another
 * forwarder's is live. So a request written as the forwarder ends, or a member retired then, is met by
 * it or by the forwarder that holds the record, not left unseen. Without `idle` the run ends only as `signal`
 * aborts.
 *
 * A run with `idle` says no line for a pass: one that ends by itself is one nobody watches, such
 * as a forwarder a command started, whose output is kept in a file. What it says is where it
 * forwards and what the grants leave out, each said again only where it changed, so its output
 * stays as short as that.
 *
 * The store is a door:
 * - `where`: the board folder or server, named in the first and last lines.
 * - `take()`: makes what the store needs and takes the record, refusing while another forwarder's
 *   is live, and waiting where the store makes it wait, until `signal` aborts. `open(progressed)`: readies the store for passes, before the first line, and calls
 *   `progressed()` while it waits on something another connection holds.
 * - `pass(progressed, stopped)`: one pass, calling `progressed()` after each step of work that shows it is
 *   not hung, and resolving to `{ pass: { recorded, acknowledged, refused }, faults?,
 *   stopped?, quiet? }`, with `faults` what the grants it decided by left out (`GrantsFault`), where
 *   it read them, `stopped` where it ended at a step because the run was asked to stop, which it tells by
 *   `stopped(error)` of what it caught: only the run's own abort is a stop, as `progressed()` throws
 *   it once the run is asked to stop, or as a wait of the pass's own on the run's signal ends with it
 *   (`isTheRunsAbort`); any other error is thrown on, whenever it is thrown. And `quiet`
 *   where it looked everywhere and left the forwarder nothing to do: it took no request for a
 *   decision, and no message the run follows waits for an outcome the forwarder writes (`isQuietPass`).
 * - `look()`: only for a run with `idle`: whether a pass would find work, looked for without doing
 *   any: a request waiting to be taken, or a member retired whose messages the run has not returned.
 * - `renew()`, `release(failure)`: renews and removes the record, or whatever a `take()` that failed or was
 *   stopped may have left of one, and does nothing where nothing was taken, `failure` being what ended the run,
 *   where a failure did and not the run's own stop, for a store that tells it to whoever waits on the
 *   board. A renewal that fails ends the run, with
 *   its error, unless the store `outlives` it; a store whose renewal finds another forwarder's
 *   record live fails it with `forwarder-running`, which ends the run, the forwarder's own record
 *   let go by `release()`. `close()`: lets the store go, last, whether or not the record was taken.
 * - `outlives(error)`: whether the failure of a pass or a renewal leaves a watching forwarder
 *   running, to try again at the next, as a failure the store recovers from does. Such an error is a
 *   `BoardRefusal`.
 *
 * @param {object} door
 * @param {{ watch?: number, idle?: number, emit: (value: unknown) => void, signal?: AbortSignal,
 *   timing: Pick<import('../timing.mjs').Timing, 'clock'> & { leases: { forwarder: number } } }} options
 *   `timing` gives the clock and the length of the forwarder's lease; `idle` is the milliseconds of
 *   quiet after which the run ends, and needs `watch`
 * @returns {Promise<{ pass: object } | { stopped: string }>} without `watch`, what the one pass did;
 *   with it, `{ stopped: <where> }` once `signal` aborts or it ends idle
 * @throws {BoardRefusal} `bad-invocation` for `idle` without `watch`, before anything is asked of
 *   the store. The refusal `take()` throws; the failure of a pass or a renewal the forwarder does not
 *   outlive; and, without `watch`, any failure of the pass.
 *   The abort of `signal` ending a wait inside `take()`, `open()` or a pass is a stop, not a failure;
 *   another error thrown as the run stops is still a failure.
 */
export async function runForwarding(door, { watch, idle, emit, signal, timing }) {
  if (idle !== undefined && watch === undefined) throw new BoardRefusal('bad-invocation', 'an idle length ends a forwarder between the passes it watches for, so it needs a watch interval');
  let failure;
  try {
    await door.take();
    return await forwardWhileHeld(door, { watch, idle, emit, signal, timing });
  } catch (error) {
    if (isTheRunsAbort(error, signal)) return { stopped: door.where };
    failure = error;
    throw error;
  } finally {
    try {
      await door.release(failure);
    } finally {
      await door.close();
    }
  }
}

async function forwardWhileHeld(door, { watch, idle, emit, signal, timing }) {
  const renewal = renewalOf(door, timing, signal);
  const said = { faults: [], unreached: undefined };
  const { clock } = timing;
  let busyAt = clock.now();
  await door.open(renewal.progressed);
  emit({ forwarding: door.where });
  for (;;) {
    const { faults, unreached, stopped, quiet, ...line } = await passOutlived(door, { watch, renewal, signal });
    if (unreached === undefined && !stopped) await renewal.progressed();
    if (watch !== undefined) sayReachWhereChanged(said, unreached ?? renewal.unreached(), { where: door.where, emit });
    sayFaultsWhereChanged(said, faults, emit);
    if (watch === undefined) return stopped ? { stopped: door.where } : line;
    if (idle === undefined && didSomething(line)) emit(line);
    if (stopped) return { stopped: door.where };
    if (quiet !== true) busyAt = clock.now();
    if (idle !== undefined && clock.now() - busyAt >= idle) {
      if (!(await carriedOnAfterLastLook(door))) return { stopped: door.where };
      busyAt = clock.now();
    }
    if (!(await waitBetweenPasses(watch, { signal, clock: timing.clock, renewal, renewing: unreached === undefined }))) return { stopped: door.where };
  }
}

const NOTHING_DECIDED = Object.freeze({ recorded: 0, acknowledged: 0, refused: 0 });

/** A pass as the store makes it, or, for a run that makes another, the failure the store outlives as `unreached`. */
async function passOutlived(door, { watch, renewal, signal }) {
  try {
    return await door.pass(renewal.stepDone, (error) => isTheRunsAbort(error, signal));
  } catch (error) {
    if (watch === undefined || !door.outlives(error)) throw error;
    return { pass: NOTHING_DECIDED, unreached: error };
  }
}

/**
 * Lets the record go and looks once more for work, as a forwarder that has been idle ends: a
 * request written while it ended is then seen, and the record is taken again to decide it.
 *
 * @returns {Promise<boolean>} whether the run carries on: there is work and the record was
 *   taken again; false where there is none, or another forwarder's record is live and meets it
 */
async function carriedOnAfterLastLook(door) {
  await door.release();
  if (!(await door.look())) return false;
  try {
    await door.take();
  } catch (error) {
    if (error instanceof BoardRefusal && error.code === 'forwarder-running') return false;
    throw error;
  }
  return true;
}

function sayFaultsWhereChanged(said, faults, emit) {
  if (faults === undefined) return;
  const reported = faults.map(({ table, why }) => ({ table, why }));
  if (JSON.stringify(reported) === JSON.stringify(said.faults)) return;
  said.faults = reported;
  emit({ grants: { faults: reported } });
}

function sayReachWhereChanged(said, unreached, { where, emit }) {
  if (unreached?.message === said.unreached?.message) return;
  said.unreached = unreached;
  emit(unreached === undefined ? { forwarding: where } : { refused: unreached.code, why: unreached.message });
}

/**
 * @returns {{ every: number, progressed: () => Promise<void>, stepDone: () => Promise<void>, unreached: () => BoardRefusal | undefined }} `every`,
 *   the milliseconds between renewals, a `RENEWALS_PER_LEASE`th of the lease and at least 1;
 *   `progressed`, which renews the record where `every` has passed since it was last renewed and
 *   otherwise does nothing, throwing the error of a renewal that fails, unless the store outlives
 *   it, where the renewal is tried again at the next call; and `stepDone`, what a pass reports a step
 *   with, which throws the abort once `signal` has aborted, so a forwarder asked to stop ends at the
 *   next step of its pass rather than once the pass is done, and otherwise is `progressed`; and
 *   `unreached`, the failure the store outlived where the last renewal tried failed.
 */
function renewalOf(door, { clock, leases }, signal) {
  const every = leaseSlice(leases.forwarder);
  let renewedAt = clock.now();
  let failed;
  const progressed = async () => {
    if (clock.now() - renewedAt < every) return;
    try {
      await door.renew();
      renewedAt = clock.now();
      failed = undefined;
    } catch (error) {
      if (!door.outlives(error)) throw error;
      failed = error;
    }
  };
  const stepDone = async () => {
    signal?.throwIfAborted();
    await progressed();
  };
  return { every, progressed, stepDone, unreached: () => failed };
}

/**
 * Waits `watch` milliseconds between two passes, in slices of the renewal's length, renewing the
 * record at each where `renewing`: after a pass that did not reach the board it does not, so a forwarder that
 * only waits on an unavailable store lets its lease lapse.
 *
 * @returns {Promise<boolean>} false where it was asked to stop, before or during the wait
 */
async function waitBetweenPasses(watch, { signal, clock, renewal, renewing }) {
  const end = clock.now() + watch;
  try {
    while (clock.now() < end) {
      if (signal?.aborted) return false;
      await clock.sleep(Math.min(renewal.every, end - clock.now()), { signal });
      if (renewing) await renewal.progressed();
    }
    return !signal?.aborted;
  } catch (error) {
    if (isTheRunsAbort(error, signal)) return false;
    throw error;
  }
}

/**
 * Whether `error` is the abort of the run's `signal`: its reason, as `throwIfAborted` throws it, or
 * the abort error a wait on the signal ends with, which carries the reason as its cause. An error
 * thrown at the moment of the stop for another reason is not, so a fault is never taken for a stop.
 */
function isTheRunsAbort(error, signal) {
  if (signal?.aborted !== true) return false;
  return error === signal.reason || error?.cause === signal.reason;
}

function didSomething({ pass }) {
  return Object.values(pass).some((count) => count > 0);
}
