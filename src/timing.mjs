import { shaped } from './shape.mjs';

/**
 * Each lease the board keeps, in milliseconds, and what it tells apart. A lease's length is a
 * setting; a short one costs repeated work, never a lost message.
 */
export const DEFAULT_LEASES = Object.freeze({
  /** A forwarder's record: a forwarder that is making progress from one that is not. */
  forwarder: 10_000,
  /** A board in use from one that is not: the idle length the board gives a forwarder it starts; `board forward --idle` sets one for a run by hand. */
  idle: 300_000,
  /** A member's waiter lease, as its receiver and `board heartbeat` renew it: a member that listens from one that does not. */
  presence: 30_000,
  /** A message handed to a NATS listener: a listener that took it from one that did not. */
  redelivery: 30_000,
  /** A NATS connection: a server that is there from one that is not. */
  connection: 60_000,
  /** A temporary file: a write in progress from one a crashed command left. */
  staleWrite: 60_000,
  /** A batch sent to a trace receiver: a receiver that takes it from one that does not. */
  send: 10_000,
  /**
   * A harness process, watched by a receiver asked to stop: a harness that is ending, which goes within
   * this of signalling its receiver, from one that stopped the receiver and runs on.
   */
  harnessEnd: 1_000,
  /** A member's turn claim, as each event of its turn renews it: a session in a turn from one whose turn's events stopped coming. */
  turn: 600_000,
  /**
   * A message out of reach of every session of its recipient: one that may yet be handed over from one
   * that gets its undeliverable fact. Longer than the gap between a wake and the turn that re-arms its
   * receiver, and long enough that a person answering a held session usually comes first.
   */
  undeliverable: 300_000,
});

/**
 * How long a NATS request waits for its answer before the client asks again. It paces the asking:
 * a request left unanswered in time while its connection is open is asked again, never refused. It
 * is not a lease, and a configuration does not set it.
 */
export const REQUEST_WAIT_MS = 5000;

/** The shape of a configuration's `leases`: each lease an optional whole number of milliseconds. */
const LEASES_SHAPE = Object.freeze(Object.fromEntries(Object.keys(DEFAULT_LEASES).map((name) => [name, 'milliseconds?'])));

const REFUSAL = { code: 'bad-config', what: "the board's leases" };

/**
 * @typedef {Readonly<{ clock: import('./system-clock.mjs').Clock, leases: Readonly<Record<keyof typeof DEFAULT_LEASES, number>>, requestWait: number, deadline: number, signal?: AbortSignal, finishingStop?: AbortSignal }>} Timing
 *   the clock everything reads, the length of each lease, how long a NATS request waits for its
 *   answer before it is asked again (`REQUEST_WAIT_MS`), and the deadline of the command the board
 *   is opened for, on that clock, by which every wait the board makes for it ends: `Infinity` for a
 *   command with no time limit; and the signal that stops that command, where it takes one, which
 *   ends each wait on a NATS server; or, for a command that goes on after its stop to record its end on
 *   the board, `finishingStop`: a wait to reach a NATS server the first time ends with it, as the command has
 *   nothing there to end yet, and once it was reached every wait on that server, past the stop or the deadline,
 *   whichever comes first, goes on until the server has been silent for one `requestWait` (`patienceOf`)
 */

/**
 * @param {Record<string, number> | undefined} settings the lengths a configuration sets, `leases`
 * @param {import('./system-clock.mjs').Clock} clock
 * @param {{ deadline?: number, signal?: AbortSignal, finishingStop?: AbortSignal }} [command] the command's deadline on `clock`, where it has a
 *   time limit, and the signal that stops it, where it takes one, as either of the two
 * @returns {Timing} each lease at its setting, or its default where none is set, the request
 *   wait at `REQUEST_WAIT_MS`, and the command's deadline, `Infinity` where none is given
 * @throws {BoardRefusal} `bad-config` for a lease that is unknown or not a whole number of
 *   milliseconds above 0
 */
export function timingOf(settings, clock, { deadline = Infinity, signal, finishingStop } = {}) {
  return Object.freeze({ clock, leases: Object.freeze({ ...DEFAULT_LEASES, ...checkedLeases(settings) }), requestWait: REQUEST_WAIT_MS, deadline, ...(signal === undefined ? {} : { signal }), ...(finishingStop === undefined ? {} : { finishingStop }) });
}

/**
 * The one place a set of lease lengths is judged, for a configuration as for `timingOf`.
 *
 * @param {Record<string, number> | undefined} settings
 * @returns {Record<string, number>} the lengths set, as given
 * @throws {BoardRefusal} `bad-config` for a lease that is unknown or not a whole number of
 *   milliseconds above 0
 */
export function checkedLeases(settings) {
  return settings === undefined ? {} : shaped(settings, LEASES_SHAPE, REFUSAL);
}

