/** How long a command that finds a file held by another connection waits before trying again. */
export const BUSY_RETRY_MS = 5;

/**
 * Does `work` once the file it needs is free of the connection that holds it: where `work` fails
 * because the file is busy, as `isBusy` says, it waits `BUSY_RETRY_MS` on the clock and tries again.
 * There is no deadline: only `signal` ends the wait, with the abort it carries. The wait lets other
 * work run between the tries, which `node:sqlite`'s own busy wait does not (it holds the event loop
 * and counts the sleeps it asks for rather than the time that passes), so every connection to a
 * file is opened with its own busy wait at 0 and waits here, on the clock it is given.
 *
 * @param {() => T | Promise<T>} work
 * @param {object} options
 * @param {import('./system-clock.mjs').Clock} options.clock
 * @param {(error: unknown) => boolean} options.isBusy whether `work` failed for want of the file
 * @param {AbortSignal} [options.signal] ends the wait
 * @param {(error: unknown) => void | Promise<void>} [options.onBusy] called with each busy failure
 *   before waiting; whatever it throws ends the wait with that
 * @returns {Promise<T>}
 * @throws what `work` throws that is not busy; what `onBusy` throws; an `AbortError` once `signal` aborts
 * @template T
 */
export async function whileBusy(work, { clock, isBusy, signal, onBusy }) {
  for (;;) {
    try {
      return await work();
    } catch (error) {
      if (!isBusy(error)) throw error;
      await onBusy?.(error);
    }
    await clock.sleep(BUSY_RETRY_MS, { signal });
  }
}
