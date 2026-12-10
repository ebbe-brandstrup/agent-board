import { leaseSlice } from './liveness.mjs';

/**
 * Runs a board's forwarder through its store, the same on every board: it takes a forwarder record
 * of its own, keeps it renewed as its work progresses, says where it forwards, makes a pass every
 * `watch` milliseconds until `signal` aborts (one pass without `watch`), says each pass that did
 * something, and lets its record go when it stops.
 *
 * Where a pass's grants leave out something other than what the run last said, starting from
 * nothing, it says what they leave out, `{ grants: { faults } }` with each fault's table and why,
 * before that pass's own line, so whoever runs the forwarder learns of a refused table or a grant
 * left out, and of their repair.
 *
 * The record is a lease on the forwarder's progress, not on its process. It is renewed at each step
 * a pass reports (`progressed`), when a pass finishes, and while the run waits after a pass that
 * finished, each at most once per `RENEWALS_PER_LEASE`th of the lease, and never from a timer that
 * runs whatever the passes do. A pass that hangs, or that keeps stopping short on a record that stays
 * held or a server that never answers, lets the lease lapse: waiting posts answer `queued` and
 * another forwarder may take over, which the board's records, written once per identity, make
 * harmless.
 *
 * The store is a door:
 * - `where`: the board folder or server, named in the first and last lines.
 * - `take()`: makes what the store needs and takes the record, refusing while another forwarder's
 *   is live. `open()`: readies the store for passes, before the first line.
 * - `pass(progressed)`: one pass, calling `progressed()` after each step of work that shows it is
 *   not hung, and resolving to `{ pass: { recorded, acknowledged, refused }, faults?, stoppedShort? }`,
 *   with `faults` what the grants it decided by left out (`GrantsFault`), where it read them, and
 *   `stoppedShort` where it ended before it was done, as the record or the server was not available.
 * - `renew()`, `release()`: renews and removes the record. A renewal that fails ends the run, with
 *   its error, unless the store `outlives` it. `close()`: lets the store go, last, whether or not
 *   the record was taken.
 * - `outlives(error)`: whether a renewal's failure leaves the forwarder running, to renew again at
 *   the next step, as a failure the store recovers from does.
 *
 * @param {object} door
 * @param {{ watch?: number, emit: (value: unknown) => void, signal?: AbortSignal,
 *   timing: Pick<import('../timing.mjs').Timing, 'clock'> & { leases: { forwarder: number } } }} options
 *   `timing` gives the clock and the length of the forwarder's lease
 * @returns {Promise<{ pass: object } | { stopped: string }>} without `watch`, what the one pass did;
 *   with it, `{ stopped: <where> }` once `signal` aborts
 * @throws the refusal `take()` throws; and a renewal's failure the forwarder does not outlive. The
 *   abort of `signal` ending a wait inside `open()` or a pass is a stop, not a failure.
 */
export async function runForwarding(door, { watch, emit, signal, timing }) {
  try {
    await door.take();
    return await forwardWhileHeld(door, { watch, emit, signal, timing });
  } finally {
    await door.close();
  }
}

async function forwardWhileHeld(door, { watch, emit, signal, timing }) {
  const renewal = renewalOf(door, timing);
  const said = { faults: [] };
  try {
    await door.open();
    emit({ forwarding: door.where });
    for (;;) {
      const { faults, stoppedShort, ...line } = await door.pass(renewal.progressed);
      if (!stoppedShort) await renewal.progressed();
      sayFaultsWhereChanged(said, faults, emit);
      if (watch === undefined) return line;
      if (didSomething(line)) emit(line);
      if (!(await waitBetweenPasses(watch, { signal, clock: timing.clock, renewal, renewing: !stoppedShort }))) return { stopped: door.where };
    }
  } catch (error) {
    if (signal?.aborted && error?.name === 'AbortError') return { stopped: door.where };
    throw error;
  } finally {
    await door.release();
  }
}

function sayFaultsWhereChanged(said, faults, emit) {
  if (faults === undefined) return;
  const reported = faults.map(({ table, why }) => ({ table, why }));
  if (JSON.stringify(reported) === JSON.stringify(said.faults)) return;
  said.faults = reported;
  emit({ grants: { faults: reported } });
}

/**
 * @returns {{ every: number, progressed: () => Promise<void> }} `every`, the milliseconds between
 *   renewals, a `RENEWALS_PER_LEASE`th of the lease and at least 1; and `progressed`, which renews the
 *   record where `every` has passed since it was last renewed and otherwise does nothing. It throws
 *   the error of a renewal that fails, unless the store outlives it, where the renewal is tried again
 *   at the next call.
 */
function renewalOf(door, { clock, leases }) {
  const every = leaseSlice(leases.forwarder);
  let renewedAt = clock.now();
  const progressed = async () => {
    if (clock.now() - renewedAt < every) return;
    try {
      await door.renew();
      renewedAt = clock.now();
    } catch (error) {
      if (!door.outlives(error)) throw error;
    }
  };
  return { every, progressed };
}

/**
 * Waits `watch` milliseconds between two passes, in slices of the renewal's length, renewing the
 * record at each where `renewing`: after a pass that stopped short it does not, so a forwarder that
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
    if (error?.name === 'AbortError') return false;
    throw error;
  }
}

function didSomething({ pass }) {
  return Object.values(pass).some((count) => count > 0);
}
