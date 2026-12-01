import { setTimeout as sleep } from 'node:timers/promises';

/**
 * Waits `watch` milliseconds between two passes of a process that runs until it is stopped.
 *
 * @param {number} watch
 * @param {AbortSignal} [signal] aborts once the process is asked to stop
 * @returns {Promise<boolean>} false where it was asked to stop, before or during the wait
 */
export async function sleptUnlessStopped(watch, signal) {
  if (signal?.aborted) return false;
  try {
    await sleep(watch, undefined, { signal });
    return true;
  } catch (error) {
    if (error?.name === 'AbortError') return false;
    throw error;
  }
}
