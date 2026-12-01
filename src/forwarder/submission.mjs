import { setTimeout as sleep } from 'node:timers/promises';
import { BoardRefusal } from '../refusal.mjs';
import { requestFileName } from './requests.mjs';

/** How long a member's command waits for the forwarder to decide its request before answering that it is queued. */
export const DECISION_BOUND_MS = 5000;
const POLL_MS = 20;

/**
 * How a member's request reaches the board's forwarder and is answered, the same on every board.
 * An adapter gives the store it keeps requests and records in, as a door:
 *
 * - `held()`: what the board holds that settles the request (the post, or the read), or undefined.
 * - `refusal(name)`: the refusal the forwarder recorded for the request `name`, or undefined.
 * - `forwarderLive()`: whether a forwarder's record is live.
 * - `write(name, request)`: puts the request where the forwarder takes it, and resolves to a
 *   `remove()` that takes it back once it is decided (where the forwarder does not remove it itself).
 *   A refusal it marks with `wroteNothing` says nothing reached the board; any other failure may
 *   leave the request written.
 *   A decided request that `remove()` fails to take back is one the board already holds the outcome
 *   of, which the adapter clears later.
 * - `noForwarder`: why a post is refused where no forwarder runs, naming how this board starts one.
 *
 * Once a request may have been written it is the forwarder's to decide, so from then on nothing but
 * the forwarder's decision answers it: a failure the board reports, while writing or waiting,
 * answers the request queued, as the bound does. Each door reports its failures as board refusals.
 *
 * @typedef {{ held: () => Promise<T | undefined>, refusal: (name: string) => Promise<BoardRefusal | undefined>,
 *   forwarderLive: () => Promise<boolean>, write: (name: string, request: object) => Promise<{ remove: () => Promise<void> }>,
 *   noForwarder: string }} SubmissionDoor
 * @template T
 */

/**
 * Submits a post: settled at once, writing nothing, where the board already holds it; refused
 * `no-board` at once, writing nothing, where no forwarder runs; otherwise written, and answered by
 * what the forwarder decides within `DECISION_BOUND_MS`.
 *
 * @param {SubmissionDoor<T>} door
 * @param {{ message: import('../ids.mjs').BoardId }} asked
 * @param {object} request
 * @returns {Promise<T>} what the board holds for it
 * @throws {BoardRefusal} `no-board` with no forwarder, or where the board cannot be reached before
 *   the request is written; the door's refusal where it wrote nothing; `no-board` with the post's `id`
 *   where it may be written and is still queued at the bound, or writing or waiting failed; the
 *   refusal the forwarder recorded
 * @template T
 */
export async function submitPost(door, asked, request) {
  const settled = await door.held();
  if (settled !== undefined) return settled;
  if (!(await door.forwarderLive())) throw new BoardRefusal('no-board', door.noForwarder);
  const name = requestFileName(asked);
  const decision = await writtenAndDecided(door, name, request, () => decisionWithinBound(door, name));
  if (decision.refused !== undefined) throw decision.refused;
  if (decision.held === undefined) throw queued(asked.message, decision.failure);
  return decision.held;
}

/**
 * Submits a read: recorded at once, writing nothing, where the board holds it; otherwise written
 * whether or not a forwarder runs, and recorded where one decides it within `DECISION_BOUND_MS`.
 * The caller has refused a reader who is not the message's recipient.
 *
 * @param {SubmissionDoor<unknown>} door
 * @param {{ message: import('../ids.mjs').BoardId, fact: string, attempt: import('../ids.mjs').BoardId }} asked
 * @param {object} request
 * @returns {Promise<{ recorded: boolean }>} whether the board holds the read, or it waits queued,
 *   as it does where the wait for its outcome failed once it may have been written
 * @throws {BoardRefusal} the refusal the forwarder recorded
 */
export async function submitRead(door, asked, request) {
  if ((await door.held()) !== undefined) return { recorded: true };
  const name = requestFileName(asked);
  const decision = await writtenAndDecided(door, name, request, () => decisionOfAnyForwarder(door, name));
  if (decision.refused !== undefined) throw decision.refused;
  return { recorded: decision.held !== undefined };
}

/**
 * Writes the request and waits for its decision with `decided`. From the moment the write is
 * attempted the request may be on the board, so a failure the board reports from then on, the
 * write's own included, leaves it queued (`failure`), except a refusal the door marked
 * `wroteNothing`. A fault that is not the board's is thrown as it is.
 *
 * @returns {Promise<{ held?: unknown, refused?: BoardRefusal, failure?: BoardRefusal }>}
 */
async function writtenAndDecided(door, name, request, decided) {
  try {
    const written = await door.write(name, request);
    const decision = await decided();
    if (decision.held !== undefined || decision.refused !== undefined) await written.remove().catch(() => {});
    return decision;
  } catch (failure) {
    if (!(failure instanceof BoardRefusal) || isUnwritten(failure)) throw failure;
    return { failure };
  }
}

const UNWRITTEN = new WeakSet();

/**
 * Marks a door's refusal of a write as one made before anything reached the board, such as a full
 * outbox, or a write the server refused to take, so a submission answers it as it is rather than
 * as a request that may be queued.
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

/** A read waits for a forwarder's decision only where one runs; otherwise it stays queued for one. */
async function decisionOfAnyForwarder(door, name) {
  return (await door.forwarderLive()) ? decisionWithinBound(door, name) : {};
}

async function decisionWithinBound(door, name) {
  const deadline = Date.now() + DECISION_BOUND_MS;
  for (;;) {
    const held = await door.held();
    if (held !== undefined) return { held };
    const refused = await door.refusal(name);
    if (refused !== undefined) return { refused };
    if (Date.now() >= deadline) return {};
    await sleep(POLL_MS);
  }
}

function queued(id, failure) {
  const untaken = failure === undefined ? `the forwarder did not decide the request within ${DECISION_BOUND_MS} ms` : `waiting for the forwarder's decision failed (${failure.message})`;
  const why = `${untaken}; the request may be on the board, where the forwarder delivers or refuses it; \`board facts ${id} --as <its sender>\` shows whether it was delivered`;
  return new BoardRefusal('no-board', why, { id: id.toString() });
}
