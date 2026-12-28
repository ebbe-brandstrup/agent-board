import { forwarderAskDue, isLive, leaseSlice } from '../forwarder/liveness.mjs';
import { msOfTime } from '../time-forms.mjs';
import { BoardRefusal } from '../refusal.mjs';

/**
 * The pause between passes of a started forwarder: a request waits at most this long to be seen. It
 * is the README's `--watch 200`, short enough that a post is not felt to wait and long enough that
 * a board nobody posts to costs a few reads of its outboxes a second.
 */
export const STARTED_WATCH_MS = 200;
/** How long the starter waits between looks at the lease of the forwarder it started. */
export const LOOK_MS = 20;

/**
 * What makes a board's starts of a forwarder one at a time: asks that overlap share one, and a start is known
 * by its launch as well as by its answer, since a command may end before the forwarder serves and may not end
 * before it is launched, as nothing launches it once the command's process is gone.
 *
 * @param {(launchIsOver: () => void) => Promise<boolean>} attempt makes one start, and calls `launchIsOver` once it
 *   has launched a forwarder or found that it launches none; one that settles without the call has launched none
 * @returns {{ ensure: () => Promise<boolean>, launched: () => Promise<void> }} `ensure` settles as the start under
 *   way does, making one where none is; `launched` resolves once no launch is under way, at once where none is
 */
export function oneStartAtATime(attempt) {
  let start;
  let launch = Promise.resolve();
  const begun = () => {
    const over = Promise.withResolvers();
    launch = over.promise;
    return attempt(over.resolve).finally(() => {
      over.resolve();
      start = undefined;
    });
  };
  return { ensure: () => (start ??= begun()), launched: () => launch };
}

/**
 * What a command that asks for a forwarder does: the one decision every ask makes, from what the
 * starter observed of the board. A live lease means the board has a forwarder, whatever failed
 * before it. Without one, a failure that ended a forwarder less than one forwarder lease ago
 * (`recentFailure`) is told, starting none, since a failure of the board's own ends the next
 * forwarder as it did that one. Otherwise a forwarder is started, unless a start that gave none
 * was made less than a slice of the forwarder lease ago, as a wait asks (`forwarderAskDue`), so one
 * is started at most once in each slice however often it is asked for.
 *
 * @param {{ lease: import('../forwarder/liveness.mjs').ForwarderRecord | undefined, output?: BoardOutput, user: number, failedAt: number | undefined, now: number, length: number }} input
 *   the board's forwarder lease as read, live or not (`isLive`); the board's output file, where it
 *   is there; the asking user's id; when this starter last made a start that gave no live lease, or
 *   could not make one, if it did; the time; and the forwarder lease's length
 * @returns {'live' | 'waiting' | 'start' | { failed: string }} `'live'` where the board has a
 *   forwarder; `{ failed }`, why one ended lately; `'waiting'` within the slice after a start that
 *   gave none; `'start'` otherwise
 */
export function startDecision({ lease, output, user, failedAt, now, length }) {
  if (isLive(lease, now)) return 'live';
  const failed = recentFailure({ lease, output, user, now, length });
  if (failed !== undefined) return { failed };
  if (!forwarderAskDue({ askedAt: failedAt, now, every: leaseSlice(length) })) return 'waiting';
  return 'start';
}

/**
 * The board's output file as the starter reads it: the end of what the forwarder last kept there
 * wrote, when it was last written, on the machine's clock its forwarder wrote by, and the user id
 * that owns it, the user the forwarder ran as.
 *
 * @typedef {{ text: string, at: number, owner: number }} BoardOutput
 */

/**
 * What the lease keeps of a failure that ended the run, for whoever waits on the board: SQLite's own
 * words for its result code, where the record failed, and otherwise the refusal's code or that the
 * forwarder failed. None of them can carry what the record holds, as a refusal's or a fault's own
 * words may; the forwarder's output says the whole.
 */
export function failureAsTold(failure) {
  if (typeof failure?.errstr === 'string') return `the board's record answered "${failure.errstr}"`;
  if (failure instanceof BoardRefusal) return `the forwarder was refused ${failure.code}`;
  return "the forwarder met a fault of its own";
}

/**
 * What a forwarder a command started refused, read from its own output: the last line it printed,
 * where that is the `{ refused, why }` a command prints as it is refused, told with its code and its
 * reason. A refusal because another forwarder's lease is live is no failure, as that one forwards
 * the board; and output that ends in anything else, such as a crash's trace, tells no refusal, so
 * the forwarder is taken as lost and another is started in time.
 *
 * @param {string} output the started forwarder's standard output and error, as written
 * @returns {string | undefined}
 */
export function refusalOfStart(output) {
  const last = output.split('\n').map((line) => line.trim()).filter(Boolean).at(-1);
  const answer = parsedOrNone(last);
  if (typeof answer?.refused !== 'string' || typeof answer.why !== 'string' || answer.refused === 'forwarder-running') return undefined;
  return `the forwarder was refused ${answer.refused}: ${answer.why}`;
}

function parsedOrNone(line) {
  try {
    return line === undefined ? undefined : JSON.parse(line);
  } catch {
    return undefined;
  }
}

/**
 * Why the board's last forwarder ended, where a failure ended it less than one forwarder lease ago:
 * the failure the lease records, where none holds the lease since; otherwise the refusal the board's
 * output file ends in (`refusalOfStart`), where that was written less than one forwarder lease ago
 * by a forwarder that ran as the asking user. The output file is the board's own, so every command
 * of that user that asks for a forwarder reads the same failure for the same lease, and a forwarder
 * is started again once a lease has passed, to find whether it is still so. A refusal's words are
 * told only to the user its forwarder ran as, the board's owner, as they may carry what the board
 * holds; another member is told what the lease keeps (`failureAsTold`).
 *
 * @param {{ lease: import('../forwarder/liveness.mjs').ForwarderRecord | undefined, output?: BoardOutput, user: number, now: number, length: number }} input
 *   the board's lease as read; the board's output file, where it is there; the asking user's id;
 *   the time; and the forwarder lease's length
 * @returns {string | undefined}
 */
export function recentFailure({ lease, output, user, now, length }) {
  if (lease?.failed !== undefined && lease.released !== undefined && now - msOfTime(lease.released) < length) return lease.failed;
  if (output === undefined || output.owner !== user || now - output.at >= length) return undefined;
  return refusalOfStart(output.text);
}

/**
 * What an ask that started a forwarder answers, from what the starter observed once it stopped
 * looking: whether the start gave a live lease, the lease as read, and the board's output file. A
 * start that gave none, where a failure ended a forwarder lately (`recentFailure`), as where the one
 * it started failed on the record before its lease was seen live, or was refused before it claimed
 * the board, answers that failure, so whoever waits is told why rather than that no forwarder could
 * be had.
 *
 * @param {{ started: boolean, lease: import('../forwarder/liveness.mjs').ForwarderRecord | undefined, output?: BoardOutput, user: number, now: number, length: number }} input
 * @returns {{ hasForwarder: boolean } | { failed: string }}
 */
export function answerAfterStart({ started, lease, output, user, now, length }) {
  const failed = started ? undefined : recentFailure({ lease, output, user, now, length });
  return failed === undefined ? { hasForwarder: started } : { failed };
}

/**
 * @param {{ owner: number | undefined, user: number }} input the user id that owns the board folder,
 *   undefined where it is not there yet, and the running user's
 * @returns {boolean} whether the running user may start a forwarder on it: it owns the folder, or
 *   makes it, since only the owner writes a lease
 */
export function mayStartOn({ owner, user }) {
  return owner === undefined || owner === user;
}

/**
 * @param {{ idle: number }} leases the board's leases
 * @returns {string[]} the arguments of the `board` command a started forwarder runs: it watches every
 *   `STARTED_WATCH_MS` and ends after the board's idle lease
 */
export function forwarderArgs({ idle }) {
  return ['forward', '--watch', String(STARTED_WATCH_MS), '--idle', String(idle)];
}

/**
 * How long the starter waits before it looks again at the lease of the forwarder it started.
 *
 * @param {{ live: object | undefined, ended: boolean, startedAt: number, now: number, lease: number }} input
 *   the board's forwarder lease where it last saw it live, whether the forwarder has ended, when it
 *   was started, the time, and the forwarder lease's length
 * @returns {number | undefined} the milliseconds to wait, `LOOK_MS` or what is left of one forwarder
 *   lease since the start where that is less; undefined where it looks no more, as the lease is live,
 *   the forwarder has ended, or one forwarder lease has passed and the starter answers without it
 */
export function nextLook({ live, ended, startedAt, now, lease }) {
  const givenUpAt = startedAt + lease;
  if (live !== undefined || ended || now >= givenUpAt) return undefined;
  return Math.min(LOOK_MS, givenUpAt - now);
}

