/**
 * Waits for `work` to settle, or for `deadline` to come on `clock`, whichever is first, so a wait
 * with a deadline is never held past it by work it started along the way. Work still running at the
 * deadline is not waited for, and what it settles to then is not reported here.
 *
 * @param {Promise<T>} work
 * @param {number} deadline milliseconds since the epoch on `clock`; `Infinity` for none, which waits for the work to settle
 * @param {import('./system-clock.mjs').Clock} clock
 * @returns {Promise<T | undefined>} what the work settled to, where it settled first; undefined
 *   where the deadline came first
 * @throws what `work` rejects with, where it settles before the deadline
 * @template T
 */
export async function untilSettledOrDeadline(work, deadline, clock) {
  if (deadline === Infinity) return work;
  const settled = new AbortController();
  const deadlineCome = clock.sleep(Math.max(0, deadline - clock.now()), { signal: settled.signal }).catch(() => {});
  try {
    return await Promise.race([work, deadlineCome]);
  } finally {
    settled.abort();
  }
}
