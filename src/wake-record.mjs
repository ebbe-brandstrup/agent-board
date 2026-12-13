import { BoardId } from './ids.mjs';
import { BoardRefusal } from './refusal.mjs';
import { requireSessionId, SessionId } from './session-id.mjs';
import { holding, parsedJson, shaped } from './shape.mjs';
import { msOfTime, timeText } from './time-forms.mjs';

const RECORD = { last: 'time?', runs: 'object' };
const HAND_OVER = { state: 'text', since: 'time' };
const HAND_OVER_STATES = new Set(['handed', 'released']);
const REFUSAL = { code: 'bad-record', what: "a member's wake record" };

/**
 * A member's wake record: when the member's session was last woken, and, for each of its sessions'
 * current run, each message handed to that run and not yet read. It is the one fact a receiver writes
 * about what it hands over, and every board commits it whole, so a wake is recorded entirely or not
 * at all. The interval between wakes is counted from its last wake.
 *
 * A message handed to a run is `handed`, which the run's receivers pass over, or `released`, where
 * handing it over failed, so the run's receiver hands it again at its next look. Either way the
 * record keeps `since`, the moment of the message's first hand-over to that run, which a release
 * and the retry that follows do not move. A new run of the session starts with nothing handed.
 *
 * A record is a value: every change gives a new record and leaves the one it was given as it was.
 * Every change (`WAKE_RECORD_CHANGES`) first drops the messages whose read the board holds, which no
 * receiver asks about again, since a read is never undone, so a record holds only what is unread.
 *
 * @typedef {Readonly<{ state: 'handed' | 'released', since: number }>} HandOver `since` in
 *   milliseconds since the epoch
 * @typedef {{ last: number | undefined, runs: Readonly<Record<string, Readonly<Record<string, HandOver>>>> }} WakeRecord
 *   `last` in milliseconds since the epoch; `runs` maps a session id to its run's hand-overs by message id
 */

/** @type {WakeRecord} the record of a member never woken */
export const EMPTY_WAKE_RECORD = Object.freeze({ last: undefined, runs: Object.freeze({}) });

/** @param {WakeRecord} record @returns {number | undefined} when the member's session was last woken */
export function lastWakeOf(record) {
  return record.last;
}

/**
 * @param {WakeRecord} record
 * @param {SessionId} session
 * @returns {Set<string>} the ids of the messages the session's current run holds as handed, which its
 *   receivers pass over; a released one is not among them
 */
export function handedTo(record, session) {
  return new Set(Object.entries(runOf(record, session)).filter(([, { state }]) => state === 'handed').map(([id]) => id));
}

/**
 * @param {WakeRecord} record
 * @param {SessionId} session
 * @returns {Map<string, number>} for each message handed to the session's current run, released or
 *   not, the moment of its first hand-over to that run
 */
export function handedAt(record, session) {
  return new Map(Object.entries(runOf(record, session)).map(([id, { since }]) => [id, since]));
}

/** @param {WakeRecord} record @returns {string[]} the ids of every message the record holds for any run, released or not, once each */
export function handedIds(record) {
  return [...new Set(Object.values(record.runs).flatMap((run) => Object.keys(run)))];
}

/**
 * Wraps a change so it is given the record without the messages whose read the board holds, and
 * a hand-over's session and ids checked: every change goes through here, so none skips either.
 */
const change = (apply) => (record, input, read) => apply(withoutRead(record, read), checkedHandOver(input));

/**
 * The record once `ids` are handed to the current run of `session` at `at`, which is then the last
 * wake. A renewal is a wake of no messages, under the same rule. A message released from the run is
 * handed again and keeps the moment of its first hand-over; any other is handed first at `at`.
 *
 * A wake follows the last wake its receiver knows of, so where another receiver woke the session
 * since, the wake is refused and the interval is counted from that one. A wake holding a message the
 * run holds as handed is refused as well. The second check is the promise itself, that a run is
 * handed each message once, unless its hand-over failed. The first refuses every such wake too,
 * except where two wakes are timed at the same millisecond, since a last wake is known only by its
 * time, and the second is kept for that case.
 *
 * @param {WakeRecord} record
 * @param {{ session: SessionId, ids: (string | BoardId)[], at: number, follows?: number }} wake
 *   `follows` is the last wake the receiver knows of, undefined where it knows of none
 * @param {Set<string>} read the ids, among those the record holds, whose read the board holds
 * @returns {WakeRecord | undefined} undefined, refusing the wake whole, where the record's last wake
 *   is not `follows` or one of `ids` is handed to the run already
 * @throws {BoardRefusal} `bad-record` for a session that is not a `SessionId` or an id that is not a board id
 */
export const withWake = change((record, { session, ids, at, follows }) => {
  const run = runOf(record, session);
  if (record.last !== follows) return undefined;
  if (ids.some((id) => run[id]?.state === 'handed')) return undefined;
  const handed = Object.fromEntries(ids.map((id) => [id, { state: 'handed', since: run[id]?.since ?? at }]));
  return frozenRecord(at, { ...record.runs, [session.toString()]: { ...run, ...handed } });
});

/**
 * The record once a new run of `session` has started, handed nothing yet.
 *
 * @param {WakeRecord} record
 * @param {{ session: SessionId }} run
 * @param {Set<string>} read as for `withWake`
 * @returns {WakeRecord}
 * @throws {BoardRefusal} `bad-record` for a session that is not a `SessionId`
 */
export const withRunStarted = change((record, { session }) => {
  const { [session.toString()]: _started, ...others } = record.runs;
  return frozenRecord(record.last, others);
});

/**
 * The record once `ids` are released from the current run of `session`, as where handing them over
 * failed, so the run's receiver hands them again at its next look. Each keeps the moment of its first
 * hand-over to the run; an id the run does not hold is left out. The member's last wake, the run's
 * other hand-overs and the other sessions' runs stay.
 *
 * @param {WakeRecord} record
 * @param {{ session: SessionId, ids: (string | BoardId)[] }} handOver
 * @param {Set<string>} read as for `withWake`
 * @returns {WakeRecord}
 * @throws {BoardRefusal} `bad-record` for a session that is not a `SessionId` or an id that is not a board id
 */
export const withHandOverReleased = change((record, { session, ids }) => {
  const run = runOf(record, session);
  const released = Object.fromEntries(ids.filter((id) => run[id] !== undefined).map((id) => [id, { state: 'released', since: run[id].since }]));
  return frozenRecord(record.last, { ...record.runs, [session.toString()]: { ...run, ...released } });
});

/** Every change of a wake record, by name: each drops the messages whose read the board holds first. */
export const WAKE_RECORD_CHANGES = Object.freeze({ withWake, withRunStarted, withHandOverReleased });

/** @param {WakeRecord} record @returns {string} the record's text */
export function serialiseWakeRecord(record) {
  const runs = Object.fromEntries(Object.entries(record.runs).map(([session, run]) => [session, Object.fromEntries(Object.entries(run).map(([id, { state, since }]) => [id, { state, since: timeText(since) }]))]));
  return JSON.stringify({ ...(record.last === undefined ? {} : { last: timeText(record.last) }), runs });
}

/**
 * A record from its text. A run written as a list of ids, as an earlier board wrote it, is read as
 * each handed, first at the record's last wake, the latest it can have been.
 *
 * @param {string} text a wake record's text
 * @returns {WakeRecord}
 * @throws {BoardRefusal} `bad-record` for text that is not what `serialiseWakeRecord` writes, nor a
 *   list run under a last wake
 */
export function parseWakeRecord(text) {
  const { last, runs } = shaped(parsedJson(text, REFUSAL), RECORD, REFUSAL);
  const lastMs = last === undefined ? undefined : msOfTime(last);
  const parsedRuns = Object.entries(runs).map(([session, run]) => [holding(REFUSAL, () => SessionId.parse(session)).toString(), parsedRun(run, lastMs)]);
  return frozenRecord(lastMs, Object.fromEntries(parsedRuns));
}

function parsedRun(run, last) {
  if (Array.isArray(run)) return listedRun(run, last);
  if (run === null || typeof run !== 'object') throw new BoardRefusal('bad-record', "a run in a member's wake record must map message ids to their hand-overs");
  return Object.fromEntries(Object.entries(run).map(([id, handOver]) => [messageId(id), parsedHandOver(handOver)]));
}

function listedRun(ids, last) {
  if (last === undefined) throw new BoardRefusal('bad-record', "a run listed in a member's wake record needs the record's last wake");
  return Object.fromEntries(ids.map((id) => [messageId(String(id)), { state: 'handed', since: last }]));
}

function parsedHandOver(handOver) {
  const { state, since } = shaped(handOver, HAND_OVER, REFUSAL);
  if (!HAND_OVER_STATES.has(state)) throw new BoardRefusal('bad-record', `a hand-over in a member's wake record is handed or released, not ${JSON.stringify(state)}`);
  return { state, since: msOfTime(since) };
}

function messageId(id) {
  return holding(REFUSAL, () => BoardId.parse(id)).toString();
}

/** A hand-over's session checked, and its ids, where it has them, as board ids' text. */
function checkedHandOver({ session, ids, ...rest }) {
  return { ...rest, session: requireSessionId(session), ...(ids === undefined ? {} : { ids: ids.map((id) => BoardId.parse(String(id)).toString()) }) };
}

function runOf(record, session) {
  return record.runs[session.toString()] ?? {};
}

function withoutRead(record, read) {
  const runs = Object.entries(record.runs).map(([session, run]) => [session, Object.fromEntries(Object.entries(run).filter(([id]) => !read.has(id)))]);
  return { last: record.last, runs: Object.fromEntries(runs) };
}

/** A frozen record, holding no run that holds nothing. */
function frozenRecord(last, runs) {
  const held = Object.entries(runs).filter(([, run]) => Object.keys(run).length > 0);
  return Object.freeze({ last, runs: Object.freeze(Object.fromEntries(held.map(([session, run]) => [session, Object.freeze(Object.fromEntries(Object.entries(run).map(([id, handOver]) => [id, Object.freeze({ ...handOver })])))]))) });
}
