import { BoardRefusal, isOfOneMessage } from '../refusal.mjs';
import { meaningOfQueued } from '../records.mjs';
import { requestFileName } from './requests.mjs';
import { givenPost, idReused, samePost } from './same-post.mjs';
import { forwarderAskDue, leaseSlice } from './liveness.mjs';

const POLL_MS = 20;
/** How long a submission waits before it tries to reach the board again after a failure. */
const REACH_RETRY_MS = 500;

/** Why a request waits queued: the board has no forwarder to decide it. */
export const NO_FORWARDER = 'no-forwarder';
/** Why a request waits queued: the command's deadline came before the forwarder decided it. */
export const TIME_LIMIT = 'time-limit';
/**
 * Why a request waits queued where its outcome could not be checked once it was written: the board was
 * lost, or it answered and refused every check. The last failure's reason goes beside it, as `why`.
 */
export const UNREACHABLE = 'unreachable';

/**
 * How a member's request reaches the board's forwarder and is answered, the same on every board.
 * An adapter gives the store it keeps requests and records in, as a door:
 *
 * - `held()`: what the board holds that settles the request, or undefined. For a post, the post the
 *   board holds under its id at the address the request gives it.
 * - `posted()`, of a post's door where `held()` looks only at that address: the post the board holds
 *   under its id wherever it is, at least among the posts its sender may read, looked for before the
 *   request is written, since the caller's own id may already be in use for another post.
 * - `refusal(name)`: the refusal the forwarder recorded for the request `name`, or undefined.
 * - `hasForwarder()`: whether the board has a forwarder to decide the request. On a board whose
 *   forwarder runs under a supervisor, whether its record is live; on one whose commands start their
 *   forwarder, whether one is live or could be started now, which takes as long as the start.
 * - `write(name, request)`: puts the request where the forwarder takes it, never replacing a request
 *   already there under that name, and resolves to a `remove()` that takes it back once it is decided
 *   (where the forwarder does not remove it itself), and `existing`, the post that request asks for,
 *   where one was already there: the request under a name is the first one written, so another
 *   attempt under it is either that same post or a different one (`id-reused`).
 *   A refusal it marks with `wroteNothing` says nothing reached the board; any other failure may
 *   leave the request written.
 *   A decided request that `remove()` fails to take back is one the board already holds the outcome
 *   of, which the adapter clears later.
 *
 * Once a request may have been written it is the forwarder's to decide, so from then on nothing but
 * the forwarder's decision answers it. A failure the board reports, while writing or waiting, is
 * met by reaching the board again for as long as it is given (`reachWithin`), which first asks what
 * the board holds for the request and, where the write itself is not known to have landed, writes
 * it again under the same name. Where the board stays out of reach, a request known to be written
 * is queued, and one that may or may not be written is unconfirmed. Each door reports its failures
 * as board refusals.
 *
 * @typedef {{ held: () => Promise<T | undefined>, posted?: () => Promise<T | undefined>, refusal: (name: string) => Promise<BoardRefusal | undefined>,
 *   hasForwarder: () => Promise<boolean>, write: (name: string, request: object) => Promise<{ remove: () => Promise<void>, existing?: object }> }} SubmissionDoor
 * @template T
 */

/**
 * What one look at a request's state means for the waiting command. The state is what the board
 * holds for the request (`held`), the refusal the forwarder recorded for it (`refused`), and whether
 * the board has a forwarder to decide it (`hasForwarder`), which is asked only where the first two
 * are not there. A decision is taken as it is found, so a request decided just as its forwarder goes
 * is delivered; with neither, once the command's deadline has come (`deadlineCome`) it is queued
 * for the forwarder to decide later, whether or not one runs (`TIME_LIMIT`); with neither and no
 * forwarder it is queued, for a forwarder that runs later to decide; otherwise the command waits,
 * however long. Nothing here reads a clock.
 *
 * @template T
 * @param {{ held?: T, refused?: BoardRefusal, hasForwarder: boolean, deadlineCome?: boolean }} state
 * @returns {{ step: 'delivered', held: T } | { step: 'refused', refused: BoardRefusal } | { step: 'queued', why: string } | { step: 'wait' }}
 */
export function nextStep({ held, refused, hasForwarder, deadlineCome = false }) {
  if (held !== undefined) return { step: 'delivered', held };
  if (refused !== undefined) return { step: 'refused', refused };
  if (deadlineCome) return { step: 'queued', why: TIME_LIMIT };
  return hasForwarder ? { step: 'wait' } : { step: 'queued', why: NO_FORWARDER };
}

/**
 * Submits a post: settled at once, writing nothing, where the board already holds a post under its
 * id with everything its sender gives the same, and refused `id-reused`, writing nothing,
 * where it holds a different one. Otherwise written, and answered by what the forwarder decides. It
 * waits as long as the board has a forwarder (`nextStep`); where it has none, or the one it had
 * goes and none takes its place, the request stays on the board for a forwarder that runs later, and
 * the post answers queued.
 *
 * @param {SubmissionDoor<import('../records.mjs').Post>} door
 * @param {{ message: import('../ids.mjs').BoardId }} asked
 * @param {import('./requests.mjs').PostRequest} request
 * @param {{ from: import('../member-id.mjs').MemberId, timing: import('../timing.mjs').Timing, reachWithin: number }} context
 *   the sender; the opened board's timing (`paceOf`), which paces the wait and holds the command's
 *   deadline; and how long it tries to reach the board again after a failure
 * @returns {Promise<{ held: import('../records.mjs').Post } | { queued: string, why?: string }>} the post the board holds for it,
 *   or why it waits queued: `unreachable` where its request is written and the board could not be
 *   reached again to see it decided, or answered and refused every check, with the last failure's
 *   reason as `why`; `time-limit` where the deadline came before its decision
 * @throws {BoardRefusal} `id-reused`; `no-board`, with no id, where the board cannot be reached
 *   before the request is written; `unconfirmed`, with the post's `id`, where the request may or may
 *   not be written and the board stayed out of reach; the door's refusal where it wrote nothing; the
 *   refusal the forwarder recorded
 */
export async function submitPost(door, asked, request, { from, timing, reachWithin }) {
  const given = givenPost(asked.message, from, request);
  const clash = (held) => (samePost(held, given) ? undefined : idReused(asked.message));
  const settled = await submitted(door, asked, request, paceOf(timing, reachWithin), clash);
  if (settled.unconfirmed !== undefined) throw unconfirmed(asked.message, settled.unconfirmed);
  return settled;
}

/**
 * What a post prints: its id and thread once the board holds it, otherwise its id and why it waits
 * queued, with the board's own reason where `submitPost` gave one, and what that means.
 *
 * @param {unknown} id the post's id, as the adapter gives it
 * @param {{ held: import('../records.mjs').Post } | { queued: string, why?: string }} settled what `submitPost` answered
 * @returns {{ id: unknown, thread: unknown } | { id: unknown, queued: string, why?: string, means: string }}
 */
export function answerOfPost(id, settled) {
  const { held, ...waiting } = settled;
  return held === undefined ? { id, ...waiting, means: meaningOfQueued('post', waiting.queued) } : { id, thread: held.thread };
}

/**
 * What a read prints: the message it is of, with why it waits queued where the board does not hold it yet, and what that means.
 *
 * @param {unknown} id the message's id, as the caller gave it
 * @param {{ recorded: boolean, queued?: string, why?: string }} marked what `submitRead` answered
 * @returns {{ read: unknown } | { read: unknown, queued: string, why?: string, means: string }}
 */
export function answerOfRead(id, marked) {
  return answerOfMark({ read: id }, marked, 'read');
}

/**
 * What a move of a post, or a member's word on a thread, prints.
 *
 * @template T
 * @param {T} named what was asked for, as its command names it
 * @param {{ recorded: boolean, queued?: string, why?: string }} marked what `submitRead` answered
 * @returns {T | T & { queued: string, why?: string, means: string }} `named`, with why it waits queued where the board does not hold it yet, and what that means
 */
export function answerOfFact(named, marked) {
  return answerOfMark(named, marked, 'fact');
}

/** What a member's word that a thread is finished prints, `marked` as `answerOfFact` takes it. */
export function answerOfFinish(thread, marked) {
  return answerOfFact({ finished: thread }, marked);
}

/** What a member's word that a thread no longer is finished prints, `marked` as `answerOfFact` takes it. */
export function answerOfReopen(thread, marked) {
  return answerOfFact({ reopened: thread }, marked);
}

function answerOfMark(named, { recorded, ...waiting }, asked) {
  return recorded ? named : { ...named, ...waiting, means: meaningOfQueued(asked, waiting.queued) };
}

/**
 * Submits a read, or a request for a fact that can happen again: recorded at once, writing nothing, where the board holds it; otherwise written,
 * whether or not a forwarder runs, and recorded where a forwarder decides it while the board has
 * one, and answered queued, with why, otherwise. The caller of a read has refused a reader who is
 * not the message's recipient.
 *
 * @param {SubmissionDoor<unknown>} door
 * @param {{ message: import('../ids.mjs').BoardId, fact: string, attempt: import('../ids.mjs').BoardId }} asked
 * @param {object} request
 * @param {{ timing: import('../timing.mjs').Timing, reachWithin: number }} context the opened board's timing (`paceOf`), which
 *   paces the wait and holds the command's deadline, and how long it tries to reach the board again after a failure
 * @returns {Promise<{ recorded: true } | { recorded: false, queued: string, why?: string }>} whether the board holds the read, or
 *   why it waits queued: `unreachable`, with `why`, as `submitPost` answers it; `time-limit` where the deadline came before its decision, the request left on the board for the forwarder
 * @throws {BoardRefusal} the refusal the forwarder recorded, as the door reads it back; the board's failure where the read
 *   may or may not be written and the board stayed out of reach
 */
export async function submitRead(door, asked, request, { timing, reachWithin }) {
  const settled = await submitted(door, asked, request, paceOf(timing, reachWithin), () => undefined);
  if (settled.unconfirmed !== undefined) throw settled.unconfirmed;
  if (settled.held !== undefined) return { recorded: true };
  return { recorded: false, ...settled };
}

/**
 * How a submission waits, all of it from the opened board's timing, so no adapter hands any of it
 * over and none can be left out: the clock it paces itself on; how often it asks whether the board
 * has a forwarder, a slice of the forwarder lease (`leaseSlice`), so a forwarder that stops cleanly
 * is noticed at most that much later; and the command's deadline, `Infinity` where it has none.
 */
function paceOf(timing, reachWithin) {
  return { clock: timing.clock, forwarderAskedEvery: leaseSlice(timing.leases.forwarder), reachWithin, deadline: timing.deadline ?? Infinity };
}

/**
 * @returns {Promise<{ held: unknown } | { queued: string, why?: string } | { unconfirmed: BoardRefusal }>}
 * @throws {BoardRefusal} the one `clash` finds in what the board already holds, or the forwarder's refusal
 */
async function submitted(door, asked, request, pace, clash) {
  const already = await (door.posted?.() ?? door.held());
  if (already !== undefined) {
    const refusal = clash(already);
    if (refusal !== undefined) throw refusal;
    return { held: already };
  }
  const name = requestFileName(asked);
  const decision = await writtenAndDecided(door, name, request, clash, pace);
  if (decision.refused !== undefined) throw decision.refused;
  return decision;
}

/**
 * Writes the request and waits for its decision. From the moment the write is attempted the request
 * may be on the board, so a failure the board reports from then on, the write's own included, is
 * met by reaching the board again, for `reachWithin` from a failure, one try after another. The
 * window starts afresh at the first failure after the write has landed, or after a whole poll
 * round has reached the board, its look and its question whether the board has a forwarder alike; a round in which
 * any step fails does not, and neither does a look that finds nothing before a write that keeps
 * failing, so a board that answers the look and never the check ends the wait as `unreachable`.
 * Each first looks at what the board holds for the request, a delivery or the forwarder's recorded
 * refusal, and then, where the write is not known to have landed, writes it again under the same
 * name, which the forwarder decides once. A refusal the door marked `wroteNothing` is thrown as it
 * is where it is the first write's and no failure came before it; once the request is written, the
 * same mark on a failure of the wait says only that the look did nothing, so it is met as any
 * other failure. A refusal of the one message, as where what the board holds of it cannot be read, is
 * the board's answer and no failure to reach it, so it settles the request at once. A fault that is
 * not the board's is thrown as it is. Reaching the board again also
 * ends at the command's deadline, where that comes first, as every wait of the submission does.
 *
 * @returns {Promise<{ held?: unknown, refused?: BoardRefusal, queued?: string, why?: string, unconfirmed?: BoardRefusal }>}
 *   `unconfirmed` is the failure of a write the board stayed out of reach of, so that it is not known
 *   to have landed; a request known to be written, whose decision could not be seen, is `queued`
 *   as `unreachable`, with why the board was not reached, or as `time-limit` where the deadline came first
 */
async function writtenAndDecided(door, name, request, clash, pace) {
  let written;
  let failed;
  let everFailed = false;
  const reached = () => { failed = undefined; };
  for (;;) {
    try {
      if (written === undefined && everFailed) {
        const looked = await lookedAt(door, name, clash);
        if (looked.held !== undefined || looked.refused !== undefined) return looked;
      }
      if (written === undefined) {
        written = await door.write(name, request);
        reached();
      }
      const clashing = written.existing === undefined ? undefined : clash(written.existing);
      if (clashing !== undefined) return { refused: clashing };
      const decision = await decided(door, name, pace, clash, reached);
      if (decision.queued === undefined) await written.remove().catch(() => {});
      return decision;
    } catch (failure) {
      if (isOfOneMessage(failure)) return { refused: failure };
      const wroteNothingYet = written === undefined && !everFailed && isUnwritten(failure);
      if (!(failure instanceof BoardRefusal) || wroteNothingYet) throw failure;
      everFailed = true;
      failed ??= { at: pace.clock.now() };
      const now = pace.clock.now();
      if (now >= pace.deadline) return written === undefined ? { unconfirmed: failure } : { queued: TIME_LIMIT };
      if (now - failed.at >= pace.reachWithin) return written === undefined ? { unconfirmed: failure } : { queued: UNREACHABLE, why: failure.message };
      await pace.clock.sleep(Math.min(REACH_RETRY_MS, pace.deadline - now));
    }
  }
}

const UNWRITTEN = new WeakSet();

/**
 * Marks a refusal as one of a request that did nothing on the board, such as a full outbox, or a
 * request the server refused to take, so a submission answers a write refused so as it is rather
 * than as a request that may be queued.
 *
 * @param {BoardRefusal} refusal
 * @returns {BoardRefusal} the same refusal
 */
export function wroteNothing(refusal) {
  UNWRITTEN.add(refusal);
  return refusal;
}

function isUnwritten(failure) {
  return UNWRITTEN.has(failure);
}

/**
 * Looks for the request's outcome at each poll, on the clock, until `nextStep` says to stop, and
 * asks whether the board has a forwarder once each `forwarderAskedEvery`, so a forwarder that
 * stops cleanly, removing its record, is noticed by a waiting post at most that much later. `reached()` is called
 * after each round whose steps all reached the board.
 *
 * @returns {Promise<{ held: unknown } | { refused: BoardRefusal } | { queued: string }>}
 */
async function decided(door, name, { clock, forwarderAskedEvery, deadline }, clash, reached) {
  let had;
  let askedAt;
  for (;;) {
    const looked = await lookedAt(door, name, clash);
    const settled = looked.held !== undefined || looked.refused !== undefined;
    if (!settled && clock.now() < deadline && forwarderAskDue({ askedAt, now: clock.now(), every: forwarderAskedEvery })) {
      had = await door.hasForwarder();
      askedAt = clock.now();
    }
    reached();
    const step = nextStep({ ...looked, hasForwarder: settled || had, deadlineCome: clock.now() >= deadline });
    if (step.step === 'delivered') return { held: step.held };
    if (step.step === 'refused') return { refused: step.refused };
    if (step.step === 'queued') return { queued: step.why };
    await clock.sleep(Math.min(POLL_MS, Math.max(0, deadline - clock.now())));
  }
}

/** What the board holds for the request now, or the refusal recorded for it, a post held under its id by another being one. */
async function lookedAt(door, name, clash) {
  const held = await door.held();
  if (held === undefined) return { refused: await door.refusal(name) };
  const clashing = clash(held);
  return clashing === undefined ? { held } : { refused: clashing };
}

function unconfirmed(id, failure) {
  const why = `the board could not be reached to confirm whether the post was written (${failure.message}); post it again with \`--id ${id}\`, which settles it as the one post whether or not the first reached the board, or see whether it was delivered with \`board facts ${id} --as <its sender>\``;
  return new BoardRefusal('unconfirmed', why, { id: id.toString() });
}
