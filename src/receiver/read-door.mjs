import { BoardId } from '../ids.mjs';
import { BoardRefusal, isOfOneMessage } from '../refusal.mjs';
import { answeredWalk } from '../walk.mjs';
import { framedIds } from './frame.mjs';
import { GIVEN_UP, READ_ASKS, readStep } from './read-step.mjs';
import { readOf } from './reads.mjs';

/**
 * @typedef {object} KeptReads the reads a member's sessions on this machine were shown and the board
 *   has not answered (`kept-reads.mjs`)
 * @property {() => Promise<string[]>} held each id kept
 * @property {(ids: string[]) => Promise<void>} keep keeps each id, where it is not kept already
 * @property {(ids: string[]) => Promise<void>} letGo lets each id go, where it is kept
 * @property {(now: number) => Promise<void>} letGoStale lets go each read of the board kept for
 *   `KEPT_FOR_MS` by any member (`isStale`)
 */

/**
 * Runs the read step (`readStep`) for the messages a session shows it has: each message framed in
 * what the session's model was shown, read from the event as the harness's row says (`readOf`).
 * Nothing else writes read, so a hand-over that never reached a session leaves it unwritten. The
 * step ends by the row's `readWithin`, or by `timeout` where that comes first. Where what was shown
 * cannot be read, the step still records the turn and asks for the reads kept before, then throws.
 *
 * @param {object} input
 * @param {() => Promise<import('../adapter.mjs').BoardPort>} input.reachPort the board's port, reached
 *   only once an ask needs it, so the ids are kept before anything waits on the board
 * @param {MemberId} input.member the session's member
 * @param {object} input.harness the harness's row
 * @param {string} input.input what the event gave on standard input
 * @param {KeptReads} input.kept the member's kept reads on this board
 * @param {import('../system-clock.mjs').Clock} input.clock the clock the deadline is kept by
 * @param {number} [input.timeout] the door's own time limit, in milliseconds, where it has one
 * @param {() => Promise<{ turnFailed?: string }>} [input.turn] records the turn the event means, where the door records one
 * @param {Set<string>} [input.asking] the ids whose ask is still waiting on the board, which the
 *   door gives where it goes on after the step and must know whether it left an ask behind
 * @param {(path: string) => Promise<string>} [input.readFile] reads the file a row's event names, which only a row that reads a transcript needs
 * @param {(path: string, text: string) => Promise<void>} [input.writeFile] writes a file beside the conversation, which only a row that reads a transcript needs
 * @returns {Promise<ReturnType<typeof import('./read-step.mjs').readStepOutcome>>}
 * @throws {BoardRefusal} `bad-invocation` for input the row's event does not give, once the turn is recorded
 */
export async function readWhatWasShown({ reachPort, member, harness, input, kept, clock, timeout, turn, asking, readFile, writeFile }) {
  const until = clock.now() + Math.min(timeout ?? Infinity, harness.readWithin);
  const walkOf = (shown, told) => answeredWalk(readStep({ shown, until, recordsTurn: turn !== undefined }), readStepAnswers({ reachPort, member, kept, clock, told, turn, asking }), 'the read step');
  let reading;
  try {
    reading = await readOf(harness, input, { readFile, writeFile });
  } catch (error) {
    await walkOf([]);
    throw error;
  }
  return walkOf(framedIds(reading.text).map(String), reading.kept);
}

/**
 * The read step of a receiver, which was shown nothing itself: it asks for each read the member
 * keeps, by `until`, and never asks again for an id whose earlier ask still waits, as `asking` holds
 * them across its steps.
 *
 * @param {{ reachPort: () => Promise<import('../adapter.mjs').BoardPort>, member: MemberId, kept: KeptReads, clock: import('../system-clock.mjs').Clock, until: number, asking?: Set<string> }} input
 * @returns {Promise<ReturnType<typeof import('./read-step.mjs').readStepOutcome>>}
 */
export async function askedForKept({ reachPort, member, kept, clock, until, asking }) {
  return answeredWalk(readStep({ shown: [], until, stillAsked: [...(asking ?? [])] }), readStepAnswers({ reachPort, member, kept, clock, asking }), 'the read step');
}

/**
 * The answers to the read step's asks, each a translation of one effect into the value the walk
 * takes: a failed keep or read of the kept ids is answered `{ failed }`, a wait on the board is given
 * up on at the step's deadline (`byDeadline`), and an ask given up on keeps running and has its later
 * failure handled.
 */
function readStepAnswers({ reachPort, member, kept, clock, told = async () => {}, turn, asking = new Set() }) {
  return {
    [READ_ASKS.time]: () => clock.now(),
    [READ_ASKS.keep]: ({ ids }) => kept.keep(ids).then(() => ({}), (error) => ({ failed: messageOf(error) })),
    [READ_ASKS.told]: () => told(),
    [READ_ASKS.held]: () => kept.held().then((ids) => ({ ids }), (error) => ({ failed: messageOf(error) })),
    [READ_ASKS.turn]: ({ until }) => turnBy(turn, until, clock, asking),
    [READ_ASKS.mark]: ({ id, until }) => markedBy({ reachPort, member, id, until, clock, asking }),
    [READ_ASKS.letGo]: ({ ids }) => kept.letGo(ids).catch(() => {}),
    [READ_ASKS.letGoStale]: () => kept.letGoStale(clock.now()).catch(() => {}),
  };
}

/** What `asking` holds while the turn's record waits on the board; no message's id is this. */
const THE_TURN = 'the turn';

async function turnBy(turn, until, clock, asking) {
  asking.add(THE_TURN);
  try {
    const done = await byDeadline(turn().finally(() => asking.delete(THE_TURN)), until, clock);
    return done.late ? { turnFailed: GIVEN_UP, gaveUp: true } : done.value;
  } catch (error) {
    return { turnFailed: messageOf(error) };
  }
}

async function markedBy({ reachPort, member, id, until, clock, asking }) {
  asking.add(id);
  const asked = answerOfRead(reachPort, member, id).finally(() => asking.delete(id));
  const done = await byDeadline(asked, until, clock);
  return done.late ? { id, unanswered: GIVEN_UP, gaveUp: true } : done.value;
}

/** What asking the board to mark `id` read came to (`ReadAnswer`); it never rejects. */
async function answerOfRead(reachPort, member, id) {
  try {
    const { recorded } = await (await reachPort()).markRead(BoardId.parse(id), member);
    return { id, answered: recorded ? 'read' : 'queued' };
  } catch (error) {
    if (error instanceof BoardRefusal) return { id, refused: error.code, message: error.message, ofTheMessage: isOfOneMessage(error) };
    return { id, failed: messageOf(error) };
  }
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

const messageOf = (error) => error?.message ?? String(error);
