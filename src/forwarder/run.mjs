import { setTimeout as sleep } from 'node:timers/promises';
import { livenessSpan, RENEWALS_PER_SPAN } from './liveness.mjs';

/**
 * Runs a board's forwarder through its store, the same on every board: it takes a forwarder record
 * of its own, keeps it renewed while it runs, says where it forwards, makes a pass every `watch`
 * milliseconds until `signal` aborts (one pass without `watch`), says each pass that did something,
 * and lets its record go when it stops. Where a pass's grants leave out something other than what
 * the run last said, starting from nothing, it says what they leave out, `{ grants: { faults } }`
 * with each fault's table and why, before that pass's own line, so whoever runs the forwarder
 * learns of a refused table or a grant left out, and of their repair.
 *
 * The store is a door:
 * - `where`: the board folder or server, named in the first and last lines.
 * - `take()`: makes what the store needs and takes the record, refusing while another forwarder's
 *   is live. `open()`: readies the store for passes, before the first line.
 * - `pass()`: one pass, resolving to `{ pass: { recorded, acknowledged, refused }, faults? }`, with
 *   `faults` what the grants it decided by left out (`GrantsFault`), where it read them.
 * - `renew()`, `release()`: renews and removes the record. `close()`: lets the store go, last,
 *   whether or not the record was taken.
 * - `outlives(error)`: whether a renewal's failure leaves the forwarder running, to renew again at
 *   the next renewal, as a failure the store recovers from does.
 *
 * @param {object} door
 * @param {{ watch?: number, emit: (value: unknown) => void, signal?: AbortSignal }} options
 * @returns {Promise<{ pass: object } | { stopped: string }>} without `watch`, what the one pass did;
 *   with it, `{ stopped: <where> }` once `signal` aborts
 * @throws the refusal `take()` throws; and, after the pass in progress, a renewal's failure the
 *   forwarder does not outlive
 */
export async function runForwarding(door, { watch, emit, signal }) {
  try {
    await door.take();
    return await forwardWhileHeld(door, { watch, emit, signal });
  } finally {
    await door.close();
  }
}

async function forwardWhileHeld(door, { watch, emit, signal }) {
  const keeping = keepRenewed(door, watch);
  const said = { faults: [] };
  try {
    await door.open();
    emit({ forwarding: door.where });
    for (;;) {
      const { faults, ...line } = await door.pass();
      keeping.throwIfFailed();
      sayFaultsWhereChanged(said, faults, emit);
      if (watch === undefined) return line;
      if (didSomething(line)) emit(line);
      if (!(await sleptUnlessStopped(watch, signal))) return { stopped: door.where };
    }
  } finally {
    await keeping.stop();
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

function keepRenewed(door, watch) {
  let failed;
  let renewing = Promise.resolve();
  const timer = setInterval(() => {
    renewing = renewing.then(() => door.renew()).catch((error) => {
      if (!door.outlives(error)) failed ??= error;
    });
  }, Math.floor(livenessSpan(watch) / RENEWALS_PER_SPAN));
  return {
    throwIfFailed: () => {
      if (failed !== undefined) throw failed;
    },
    stop: async () => {
      clearInterval(timer);
      await renewing;
    },
  };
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
