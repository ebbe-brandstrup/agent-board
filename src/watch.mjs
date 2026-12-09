/**
 * Waits `watch` milliseconds between two passes of a process that runs until it is stopped.
 *
 * @param {number} watch
 * @param {AbortSignal | undefined} signal aborts once the process is asked to stop
 * @param {import('./system-clock.mjs').Clock} clock the clock the wait is made on
 * @returns {Promise<boolean>} false where it was asked to stop, before or during the wait
 */
export async function sleptUnlessStopped(watch, signal, clock) {
  if (signal?.aborted) return false;
  try {
    await clock.sleep(watch, { signal });
    return true;
  } catch (error) {
    if (error?.name === 'AbortError') return false;
    throw error;
  }
}
