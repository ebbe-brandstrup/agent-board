import { BoardRefusal } from '../refusal.mjs';
import { endsHarness, eventNameOf, meaningOf, sessionOf } from './harness-rows.mjs';

/**
 * Writes the layer of a member's record (`applyLayer`) from its harness's turn events: what an event
 * means is its row's map (`meaningOf`), so a new harness is a new map, and every door a harness runs
 * on one of those events writes it the same way.
 */

/**
 * The turn event a harness's event makes, by its row: its meaning, for the session the row names.
 *
 * @param {object} harness the harness's row
 * @param {{ input: string, event?: string, session?: string, env?: Record<string, string | undefined> }} given
 *   what the event gave on standard input, `--event`, `--session` and the command's environment
 * @returns {{ kind: 'turn-started' | 'in-turn' | 'turn-ended', session: import('../session-id.mjs').SessionId } | undefined}
 *   undefined for an event the row does not map, or that names itself nowhere the row looks, which
 *   writes nothing and needs no session
 * @throws {BoardRefusal} `bad-invocation` for `--event` given to a row that names its events in the
 *   event, and, for a mapped event, where its session is not where the row says (`sessionOf`)
 */
export function turnOf(harness, given) {
  return turnOfNamed(harness, eventNameOf(harness, { input: given.input, argument: given.event }), given);
}

/**
 * `turnOf` for an event whose name the door has already learned, as `requireEventName` gives it.
 *
 * @param {object} harness the harness's row
 * @param {string | undefined} name the event's name
 * @param {{ input: string, session?: string, env?: Record<string, string | undefined> }} given
 *   what the event gave on standard input, `--session` and the command's environment
 * @returns {ReturnType<typeof turnOf>}
 * @throws {BoardRefusal} `bad-invocation` for a mapped event whose session is not where the row says
 */
export function turnOfNamed(harness, name, { input, session, env }) {
  const kind = meaningOf(harness, name);
  return kind === undefined ? undefined : { kind, session: sessionOf(harness, { input, argument: session, env }) };
}

/**
 * Records a turn event (`turnOf`) on its member's record at `at`, the time its harness made it, and
 * claiming the turn for the board's turn lease. An event with no turn opens no board.
 *
 * A harness may run one event's door beside the next one's, as Claude Code runs a prompt event's
 * receiver beside the turn's end, and the record keeps a turn's events in the order of their times
 * (`applyLayer`). So the time is when the harness made the event, which the door observes once, not
 * when the door got round to opening the board: a door that is slower to start would otherwise
 * stamp an earlier event later than the one after it, and the later one would be dropped.
 *
 * @param {object} input
 * @param {() => Promise<{ port: object, timing: import('../timing.mjs').Timing }>} input.board the
 *   board, opened only where there is a turn event to record
 * @param {import('../member-id.mjs').MemberId} input.member
 * @param {ReturnType<typeof turnOf>} input.turn
 * @param {number} input.at when the harness made the event, in milliseconds since the epoch, on the
 *   board's clock: for a door run once per event, when the process its harness started for it began
 * @param {object | undefined} input.process the harness process that made the event, whose turn it
 *   claims or ends; undefined where the door cannot read it
 * @returns {Promise<import('../member-record.mjs').MemberRecord | undefined>} the record as written, undefined where
 *   there was no turn event to record
 * @throws {BoardRefusal} as the port's `recordLayer` refuses, and as opening the board does
 */
export async function recordTurn({ board, member, turn, at, process }) {
  if (turn === undefined) return undefined;
  const { port, timing } = await board();
  return port.recordLayer(member, { ...turn, at, turnLease: timing.leases.turn, ...(process === undefined ? {} : { harness: process }) });
}

/**
 * Records the turn event a door's event makes (`turnOf`, `recordTurn`) for a door whose own work
 * is not the turn, such as a receiver arming or a read being written. Whatever stops the turn event
 * being recorded, a refusal of what the door was given included, is reported, never thrown, so it
 * stops nothing else the door does.
 *
 * @param {object} input
 * @param {() => Promise<{ port: object, timing: import('../timing.mjs').Timing }>} input.board as `recordTurn` takes it
 * @param {import('../member-id.mjs').MemberId} input.member
 * @param {object} [input.harness] the harness's row (used with `given` when `turn` is not supplied)
 * @param {{ input: string, event?: string, session?: string, env?: Record<string, string | undefined> }} [input.given] as `turnOf` takes it
 * @param {ReturnType<typeof turnOf> | (() => ReturnType<typeof turnOf>)} [input.turn] a pre-resolved turn or thunk returning one
 * @param {number} input.at when the harness made the event, as `recordTurn` takes it
 * @param {object | undefined} input.process the harness process that made the event, as `recordTurn` takes it
 * @returns {Promise<{ written?: import('../member-record.mjs').MemberRecord, turnFailed?: string }>} the record as
 *   written, where a turn event was recorded; why it was not recorded, where that failed
 */
export async function recordTurnBeside(input) {
  const { board, member, harness, given, turn, at, process } = input;
  try {
    const resolved = Object.hasOwn(input, 'turn') ? (typeof turn === 'function' ? turn() : turn) : turnOf(harness, given);
    const written = await recordTurn({ board, member, turn: resolved, at, process });
    return written === undefined ? {} : { written };
  } catch (error) {
    return { turnFailed: error.message };
  }
}

/**
 * The end of its harness process an event means, by its row (`endsHarness`), for the session the
 * row names.
 *
 * @param {object} harness the harness's row
 * @param {string | undefined} name the event's name
 * @param {{ input: string, session?: string, env?: Record<string, string | undefined> }} given
 *   what the event gave on standard input, `--session` and the command's environment
 * @returns {{ session: import('../session-id.mjs').SessionId } | undefined} undefined for an event
 *   that does not end the harness process
 * @throws {BoardRefusal} `bad-invocation` for an end whose session is not where the row says
 */
export function harnessEndOf(harness, name, { input, session, env }) {
  return endsHarness(harness, name, input) ? { session: sessionOf(harness, { input, argument: session, env }) } : undefined;
}

/**
 * Records a harness's end (`harnessEndOf`) on its member's record as the end of the harness process
 * the door runs in, its parent, stamped with the board's clock. The record takes it only where it
 * names that process (`applyBaseline`), so an end that comes after the member was armed from
 * another process changes nothing. No end, or a harness process the door cannot read, opens no
 * board and records nothing; the receiver's own watch of its harness process then stays the record's
 * only way to learn the end.
 *
 * @param {object} input
 * @param {() => Promise<{ port: object, timing: import('../timing.mjs').Timing }>} input.board
 * @param {import('../member-id.mjs').MemberId} input.member
 * @param {ReturnType<typeof harnessEndOf>} input.end
 * @param {() => Promise<object | undefined>} input.harnessProcess the door's harness process, undefined where it cannot be read
 * @returns {Promise<void>}
 * @throws {BoardRefusal} as the port's `recordBaseline` refuses, and as opening the board does
 */
export async function recordHarnessEnd({ board, member, end, harnessProcess }) {
  if (end === undefined) return;
  const harness = await harnessProcess();
  if (harness === undefined) return;
  const { port, timing } = await board();
  await port.recordBaseline(member, { kind: 'harness-ended', session: end.session, at: timing.clock.now(), harness });
}

/**
 * Whether a harness's event ends the session's turn, by its row's map (`meaningOf`), wherever the row
 * names its events; it reads no session.
 *
 * @param {object} harness the harness's row
 * @param {{ input: string, event?: string }} given what the event gave on standard input, and `--event`
 * @returns {boolean}
 * @throws {BoardRefusal} `bad-invocation` for `--event` given to a row that names its events in the event
 */
export function endsTurn(harness, given) {
  return meaningOf(harness, eventNameOf(harness, { input: given.input, argument: given.event })) === 'turn-ended';
}

/**
 * Releases the messages `ids` from the current run of the session its harness's event names, as where
 * the harness took them back from the conversation unshown, so the run's receiver hands each still
 * unread again at its next look. A release names no holder, so it reads the session's run whole.
 *
 * @param {object} input
 * @param {() => Promise<{ port: object }>} input.board
 * @param {import('../member-id.mjs').MemberId} input.member
 * @param {object} input.harness the harness's row
 * @param {{ input: string, session?: string, env?: Record<string, string | undefined> }} input.given
 *   what the event gave on standard input, `--session` and the command's environment
 * @param {import('../ids.mjs').BoardId[] | undefined} input.ids
 * @returns {Promise<{ released: string[], refusal?: BoardRefusal } | {}>} nothing where no ids were
 *   given; otherwise the ids released, or none with the board's refusal, which leaves them to be asked
 *   for again
 * @throws what the board throws that is no `BoardRefusal`, as a fault is not the board's answer
 */
export async function releasedFor({ board, member, harness, given, ids }) {
  if (ids === undefined) return {};
  try {
    const { port } = await board();
    await port.releaseHandOver(member, { session: sessionOf(harness, { input: given.input, argument: given.session, env: given.env }), ids });
    return { released: ids.map(String) };
  } catch (error) {
    if (!(error instanceof BoardRefusal)) throw error;
    return { released: [], refusal: error };
  }
}
