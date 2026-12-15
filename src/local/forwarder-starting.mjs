import { forwarderAskDue, leaseSlice } from '../forwarder/liveness.mjs';

/**
 * The pause between passes of a started forwarder: a request waits at most this long to be seen. It
 * is the README's `--watch 200`, short enough that a post is not felt to wait and long enough that
 * a board nobody posts to costs a few reads of its outboxes a second.
 */
export const STARTED_WATCH_MS = 200;
/** How long the starter waits between looks at the lease of the forwarder it started. */
export const LOOK_MS = 20;

/**
 * Whether a forwarder is started when one is asked for.
 *
 * @param {{ live: object | undefined, failedAt: number | undefined, now: number, lease: number }} input
 *   the board's forwarder lease where it is live; when the last start that gave no live lease, or
 *   could not be made, was made, if one was; the time; and the forwarder lease's length
 * @returns {'live' | 'waiting' | 'start'} `'live'` where the lease is live; `'waiting'` where a
 *   start failed less than a slice of the forwarder lease ago, as a wait asks (`forwarderAskDue`), so
 *   one is started at most once in each slice however often it is asked for; `'start'` otherwise
 */
export function whetherToStart({ live, failedAt, now, lease }) {
  if (live !== undefined) return 'live';
  if (!forwarderAskDue({ askedAt: failedAt, now, every: leaseSlice(lease) })) return 'waiting';
  return 'start';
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

/**
 * What comes of a start once the starter has stopped looking (`nextLook`). A started forwarder is
 * never ended by its starter: one that has not claimed the board yet is slow, not hung, since nothing
 * a claim waits on can be held, and it goes on to claim the board or to be refused and end.
 *
 * @param {{ live: object | undefined, pid: number | undefined }} input the board's forwarder lease
 *   where it is live, and the process id of the forwarder it started
 * @returns {{ hasForwarder: boolean, output: 'keep' | 'remove' }} `hasForwarder`, what the starter
 *   answers: whether the lease is live; `output`, whether the started forwarder's output becomes the
 *   board's output file or is removed, which it is only where another forwarder holds the live
 *   lease, so a claimant that loses never replaces the winner's
 */
export function outcomeOfStart({ live, pid }) {
  const lostToAnother = live !== undefined && live.pid !== String(pid);
  return { hasForwarder: live !== undefined, output: lostToAnother ? 'remove' : 'keep' };
}
