import { RENEWALS_PER_SPAN } from './liveness.mjs';

/**
 * Runs a board's forwarder through its store, the same on every board: it takes a forwarder record
 * of its own, keeps it renewed as its work progresses, says where it forwards, makes a pass every
 * `watch` milliseconds until `signal` aborts (one pass without `watch`), says each pass that did
 * something, and lets its record go when it stops.
 *
 * The record is a lease on the forwarder's progress, not on its process: it is renewed when a pass
 * completes, at each step a long pass reports (`progressed`), and while the run waits between
 * passes, each at most once per `RENEWALS_PER_SPAN`th of the lease, and never from a timer that
 * runs whatever the passes do. A pass that hangs, on a record that stays held or a server that
 * never answers, lets the lease lapse, so waiting posts answer `queued` and another forwarder may
 * take over; the board's records are written once per identity, which makes two running harmless. Where a pass's grants leave out something other than what
 * the run last said, starting from nothing, it says what they leave out, `{ grants: { faults } }`
 * with each fault's table and why, before that pass's own line, so whoever runs the forwarder
 * learns of a refused table or a grant left out, and of their repair.
 *
 * The store is a door:
 * - `where`: the board folder or server, named in the first and last lines.
 * - `take()`: makes what the store needs and takes the record, refusing while another forwarder's
 *   is live. `open()`: readies the store for passes, before the first line.
 * - `pass(progressed)`: one pass, calling `progressed()` after each step of work that shows it is
 *   not hung, and resolving to `{ pass: { recorded, acknowledged, refused }, faults? }`, with
 *   `faults` what the grants it decided by left out (`GrantsFault`), where it read them.
 * - `renew()`, `release()`: renews and removes the record. A renewal that fails ends the run, with its
 *   error, unless the store `outlives` it. `close()`: lets the store go, last,
 *   whether or not the record was taken.
 * - `outlives(error)`: whether a renewal's failure leaves the forwarder running, to renew again at
 *   the next step, as a failure the store recovers from does.
 *
 * @param {object} door
 * @param {{ watch?: number, emit: (value: unknown) => void, signal?: AbortSignal,
 *   timing: Pick<import('../timing.mjs').Timing, 'clock'> & { leases: { forwarder: number } } }} options
 *   `timing` gives the clock and the length of the forwarder's lease
 * @returns {Promise<{ pass: object } | { stopped: string }>} without `watch`, what the one pass did;
 *   with it, `{ stopped: <where> }` once `signal` aborts
 * @throws the refusal `take()` throws; and a renewal's failure the forwarder does not outlive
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
  const progressed = progressRenewing(door, timing);
  const said = { faults: [] };
  try {
    await door.open();
    emit({ forwarding: door.where });
    for (;;) {
      const { faults, ...line } = await door.pass(progressed);
      await progressed();
      sayFaultsWhereChanged(said, faults, emit);
      if (watch === undefined) return line;
      if (didSomething(line)) emit(line);
      if (!(await sleptUnlessStopped(watch, { signal, timing, progressed }))) return { stopped: door.where };
    }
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
 * @returns {() => Promise<void>} renews the record where a `RENEWALS_PER_SPAN`th of the lease has
 *   passed since it was last renewed, and otherwise does nothing; it throws the error of a renewal
 *   that fails, unless the store outlives it, where the renewal is tried again at the next call
 */
function progressRenewing(door, { clock, leases }) {
  const every = Math.floor(leases.forwarder / RENEWALS_PER_SPAN);
  let renewedAt = clock.now();
  return async () => {
    if (clock.now() - renewedAt < every) return;
    try {
      await door.renew();
      renewedAt = clock.now();
    } catch (error) {
      if (!door.outlives(error)) throw error;
    }
  };
}

/**
 * Waits `watch` milliseconds between two passes, renewing the record on the way, in the slices the
 * lease asks for.
 *
 * @returns {Promise<boolean>} false where it was asked to stop, before or during the wait
 */
async function sleptUnlessStopped(watch, { signal, timing: { clock, leases }, progressed }) {
  const slice = Math.floor(leases.forwarder / RENEWALS_PER_SPAN);
  const end = clock.now() + watch;
  try {
    while (clock.now() < end) {
      if (signal?.aborted) return false;
      await clock.sleep(Math.min(slice, end - clock.now()), { signal });
      await progressed();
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
