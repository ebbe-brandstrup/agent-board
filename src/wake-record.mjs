import { BoardId } from './ids.mjs';
import { BoardRefusal } from './refusal.mjs';
import { SessionId } from './session-id.mjs';
import { shaped } from './shape.mjs';
import { msOfTime, timeText } from './time-forms.mjs';

const RECORD = { last: 'time?', runs: 'object' };
const REFUSAL = { code: 'bad-record', what: "a member's wake record" };

/**
 * A member's wake record: when the member's session was last woken, and which messages each of its
 * sessions' current run was handed. It is the one fact a receiver writes about what it hands over,
 * and every board commits it whole, so a wake is recorded entirely or not at all. The interval
 * between wakes is counted from its last wake, and a receiver passes over what its run was handed.
 *
 * A record is a value: every change gives a new record and leaves the one it was given as it was.
 * Every change also drops the messages whose read the board holds, which no receiver asks about
 * again, since a read is never undone, so a record holds only what is handed and unread.
 *
 * @typedef {{ last: number | undefined, runs: Readonly<Record<string, readonly string[]>> }} WakeRecord
 *   `last` in milliseconds since the epoch; `runs` maps a session id to the message ids its run was
 *   handed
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
 * @returns {Set<string>} the ids of the messages handed to the session's current run
 */
export function handedTo(record, session) {
  return new Set(record.runs[session.toString()] ?? []);
}

/** @param {WakeRecord} record @returns {string[]} the ids of every message the record holds as handed, once each */
export function handedIds(record) {
  return [...new Set(Object.values(record.runs).flat())];
}

/**
 * The record once `ids` are handed to the current run of `session` at `at`, which is then the last
 * wake. A renewal is a wake of no messages, under the same rule.
 *
 * A wake follows the last wake its receiver knows of, so where another receiver woke the session
 * since, the wake is refused and the interval is counted from that one. A wake holding a message
 * already handed to the run is refused as well. The second check is the promise itself, that a run is
 * handed each message once. The first refuses every such wake too, except where two wakes are timed
 * at the same millisecond, since a last wake is known only by its time, and the second is kept for
 * that case.
 *
 * @param {WakeRecord} record
 * @param {{ session: SessionId, ids: string[], at: number, follows?: number }} wake `follows` is the
 *   last wake the receiver knows of, undefined where it knows of none
 * @param {Set<string>} read the ids, among those the record holds, whose read the board holds
 * @returns {WakeRecord | undefined} undefined, refusing the wake whole, where the record's last wake
 *   is not `follows` or one of `ids` is handed to the run already
 */
export function withWake(record, { session, ids, at, follows }, read) {
  const remaining = withoutRead(record.runs, read);
  const handed = new Set(remaining[session.toString()] ?? []);
  if (record.last !== follows) return undefined;
  if (ids.some((id) => handed.has(String(id)))) return undefined;
  const run = [...handed, ...ids.map(String)];
  return frozenRecord(at, { ...remaining, ...(run.length > 0 ? { [session.toString()]: run } : {}) });
}

/**
 * The record once a new run of `session` has started, handed nothing yet.
 *
 * @param {WakeRecord} record
 * @param {SessionId} session
 * @param {Set<string>} read as for `withWake`
 * @returns {WakeRecord}
 */
export function withRunStarted(record, session, read) {
  const { [session.toString()]: _started, ...others } = withoutRead(record.runs, read);
  return frozenRecord(record.last, others);
}

/** @param {WakeRecord} record @returns {string} the record's text */
export function serialiseWakeRecord(record) {
  return JSON.stringify({ ...(record.last === undefined ? {} : { last: timeText(record.last) }), runs: record.runs });
}

/**
 * @param {string} text a wake record's text
 * @returns {WakeRecord}
 * @throws {BoardRefusal} `bad-record` for text that is not what `serialiseWakeRecord` writes
 */
export function parseWakeRecord(text) {
  let plain;
  try {
    plain = JSON.parse(text);
  } catch (error) {
    throw new BoardRefusal('bad-record', `a member's wake record is JSON: ${error.message}`);
  }
  const { last, runs } = shaped(plain, RECORD, REFUSAL);
  const parsedRuns = Object.entries(runs).map(([session, ids]) => [asRecorded(() => SessionId.parse(session)).toString(), messageIds(ids)]);
  return frozenRecord(last === undefined ? undefined : msOfTime(last), Object.fromEntries(parsedRuns));
}

function messageIds(ids) {
  if (!Array.isArray(ids)) throw new BoardRefusal('bad-record', "a run in a member's wake record must be a list of message ids");
  return ids.map((id) => asRecorded(() => BoardId.parse(String(id))).toString());
}

/** An id the record holds, where any refusal of it is the record's. */
function asRecorded(parse) {
  try {
    return parse();
  } catch (error) {
    if (error instanceof BoardRefusal) throw new BoardRefusal('bad-record', `a member's wake record holds ${error.message}`);
    throw error;
  }
}

function withoutRead(runs, read) {
  const kept = Object.entries(runs).map(([session, ids]) => [session, ids.filter((id) => !read.has(id))]);
  return Object.fromEntries(kept.filter(([, ids]) => ids.length > 0));
}

function frozenRecord(last, runs) {
  return Object.freeze({ last, runs: Object.freeze(Object.fromEntries(Object.entries(runs).map(([session, ids]) => [session, Object.freeze([...ids])]))) });
}
