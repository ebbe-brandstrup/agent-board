/**
 * The longest, in milliseconds, any step a session's hook runs waits on the board, on every harness:
 * a read step, the turn event it records, the state door's record, and all an agy hook does. The one
 * exception is a hook that starts its receiver apart and waits for it to arm, as Codex's session
 * start does, up to that hook's own time limit: once the hook lets go, only the receiver could tell
 * the session why it failed, and a hook that stopped reading at a bound could miss a failure the
 * receiver took as heard. The reads a step was shown are
 * kept before anything waits and asked for again at the member's next read step on this machine, and a
 * turn event lost to it is made good by the turn's next event or lapses with the turn's claim, so a
 * longer wait buys nothing, while a harness's user waits on the step at every prompt and tool call. It
 * is under the `timeout` of every hook whose command waits on the board, and above what an ordinary
 * step takes, a command's start of the board's forwarder included.
 */
export const STEP_WAIT_MS = 5_000;

/** What a wait given up on at the step's deadline was answered: what it asked may still be done. */
export const GIVEN_UP = 'the board did not answer by the deadline';

/**
 * What is left of a command's own time limit, for a part of its work that starts later than the command did.
 *
 * @param {import('../system-clock.mjs').Clock} clock
 * @param {number} [timeout] the command's time limit from now, in milliseconds
 * @returns {() => number | undefined} the milliseconds left whenever it is asked, 0 once none are; undefined where there is no limit
 */
export function timeLeftOf(clock, timeout) {
  const end = clock.now() + (timeout ?? Infinity);
  return () => (timeout === undefined ? undefined : Math.max(0, end - clock.now()));
}

/**
 * When a step started now ends: `STEP_WAIT_MS` on, or `timeout` on where a door was given a shorter one.
 *
 * @param {import('../system-clock.mjs').Clock} clock
 * @param {number} [timeout] the door's own time limit, in milliseconds
 * @returns {number} milliseconds since the epoch
 */
export function stepDeadline(clock, timeout) {
  return clock.now() + Math.min(timeout ?? Infinity, STEP_WAIT_MS);
}

/**
 * `work`'s value, or `{ late: true }` where `until` comes first. Work given up on goes on, and a
 * failure it meets later is handled by the race it lost, so it never ends the process that gave up on it.
 *
 * @template T
 * @param {Promise<T>} work
 * @param {number} until milliseconds since the epoch
 * @param {import('../system-clock.mjs').Clock} clock
 * @returns {Promise<{ value: T } | { late: true }>}
 * @throws what `work` throws before `until`
 */
export async function byDeadline(work, until, clock) {
  const timer = new AbortController();
  const late = clock.sleep(Math.max(0, until - clock.now()), { signal: timer.signal }).then(() => LATE, () => LATE);
  try {
    return await Promise.race([work.then((value) => ({ value })), late]);
  } finally {
    timer.abort();
  }
}

const LATE = Object.freeze({ late: true });

/**
 * What recording a turn event came to by `until` (`recordTurnBeside`): its answer, or that it was
 * given up on, so a hook that records a turn and nothing else waits no longer than a read step.
 *
 * @param {() => Promise<{ written?: import('../member-record.mjs').MemberRecord, turnFailed?: string }>} turn records the turn, reporting rather than throwing why it could not
 * @param {number} until milliseconds since the epoch
 * @param {import('../system-clock.mjs').Clock} clock
 * @returns {Promise<{ written?: import('../member-record.mjs').MemberRecord, turnFailed?: string, gaveUp?: true }>}
 */
export async function turnRecordedBy(turn, until, clock) {
  const done = await byDeadline(turn(), until, clock);
  return done.late ? { turnFailed: GIVEN_UP, gaveUp: true } : done.value;
}
