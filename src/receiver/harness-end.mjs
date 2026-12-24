/**
 * Whether a receiver, as it ends, takes its harness process as ended, and so records it ended.
 *
 * A harness can signal its receiver before it goes itself: agy killed outright hangs up the terminal
 * it runs its background commands in, so the receiver has SIGHUP while agy is still its parent, and
 * agy is gone a fraction of a second later. So a receiver
 * asked to stop watches its harness process for a bound, the board's `harnessEnd` lease, before it
 * takes the process as living. A receiver that ends for any other reason, while its harness process
 * runs, takes it as living at once.
 *
 * @param {{ stopped: boolean, sessionEnded: boolean }} process whether the receiver is asked to stop,
 *   and whether its session, its harness process, has ended, as it reads them now
 * @param {{ watched: number, bound: number }} watch how many milliseconds the receiver has watched
 *   its harness process since it began ending, and the bound it watches it for
 * @returns {'ended' | 'watch' | 'lives'} `ended` where the session has ended; `watch` where the
 *   receiver is asked to stop and has watched for less than the bound, so it looks again; `lives`
 *   otherwise
 */
export function harnessEndWatch({ stopped, sessionEnded }, { watched, bound }) {
  if (sessionEnded) return 'ended';
  return stopped && watched < bound ? 'watch' : 'lives';
}

/**
 * The signals that ask a receiver to stop. SIGHUP is among them: an agy killed outright hangs up its
 * background command's terminal, and a receiver whose terminal closed has no session left to wake.
 */
export const RECEIVER_STOPS = Object.freeze(['SIGTERM', 'SIGINT', 'SIGHUP']);

/**
 * What a receiver reads of its process, as its walk asks it (`ASKS.process`): whether it is asked to
 * stop, and whether its session has ended. A session ends only on evidence about the harness
 * process, and what counts as evidence depends on what stands between the two (`between`):
 *
 * - `nothing`: the receiver's parent is the harness, so its parent changing is the end.
 * - `wrappers`: wrapper shells stand between them, so the harness process's own identity no longer
 *   living is the end. A wrapper shell gone, whose child the receiver is, is a stop, which the
 *   receiver watches its harness process after (`harnessEnded`), as it does after a signal.
 * - `detached`: the receiver is a copy its hook started apart from itself, for a harness that waits
 *   on its hooks, so its parent changes as it starts and says nothing; the harness process's own
 *   identity no longer living is the end.
 *
 * @param {object} observed
 * @param {boolean} observed.signalled whether a signal asked the receiver to stop
 * @param {boolean} observed.parentChanged whether the receiver's parent is no longer the process that started it
 * @param {'nothing' | 'wrappers' | 'detached'} observed.between what stands between the receiver and its harness process
 * @param {'alive' | 'gone' | 'unknown'} observed.harness whether the harness process's recorded identity lives, as `harnessLives` reads it
 * @returns {{ stopped: boolean, sessionEnded: boolean }}
 */
export function processReading({ between, ...observed }) {
  return READINGS[between](observed);
}

const READINGS = {
  nothing: ({ signalled, parentChanged }) => ({ stopped: signalled, sessionEnded: parentChanged }),
  wrappers: ({ signalled, parentChanged, harness }) => ({ stopped: signalled || parentChanged, sessionEnded: harness === 'gone' }),
  detached: ({ signalled, harness }) => ({ stopped: signalled, sessionEnded: harness === 'gone' }),
};

/** How many times a receiver asked to stop looks at its harness process within the bound it watches it for. */
export const HARNESS_END_LOOKS = 10;

/**
 * Asks, as a receiver's walk asks them (`receiverWalk`), whether its harness process has ended: it
 * looks at its process and, while `harnessEndWatch` says to watch, waits a tenth of the bound and
 * looks again.
 *
 * @param {number} bound the milliseconds to watch for, the board's `harnessEnd` lease
 * @param {{ process: string, wait: string }} asks the walk's kinds of ask for its process and for a wait
 * @returns {Generator<object, boolean, unknown>} whose result is whether the harness process ended
 */
export function* harnessEnded(bound, asks) {
  const look = bound / HARNESS_END_LOOKS;
  for (let watched = 0; ; watched += look) {
    const verdict = harnessEndWatch(yield { ask: asks.process }, { watched, bound });
    if (verdict !== 'watch') return verdict === 'ended';
    yield { ask: asks.wait, ms: look };
  }
}
