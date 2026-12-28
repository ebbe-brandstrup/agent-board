import { BoardId } from './ids.mjs';
import { deepFrozen } from './deep-frozen.mjs';
import { harnessProcessOf, isSameProcess, mayBeSameProcess } from './process-identity.mjs';
import { BoardRefusal } from './refusal.mjs';
import { requireSessionId, SessionId } from './session-id.mjs';
import { holding, parsedJson, shaped } from './shape.mjs';
import { msOfTime, timeText } from './time-forms.mjs';

const RECORD = { last: 'time?', runs: 'object', holders: 'object?', newest: 'object?' };
const HAND_OVER = { state: 'text', since: 'time' };
const HAND_OVER_STATES = new Set(['handed', 'released']);
const REFUSAL = { code: 'bad-record', what: "a member's wake record" };

/**
 * A member's wake record: when the member's session was last woken, and, for each of its sessions'
 * current run, each message handed to that run and still unread. It is the one fact a receiver writes
 * about what it hands over, and every board commits it whole, so a wake is recorded entirely or not
 * at all. The interval between wakes is counted from its last wake.
 *
 * A message handed to a run is `handed`, which the run's receivers pass over, or `released`, where
 * handing it over failed, so the run's receiver hands it again at its next look. Either way the
 * record keeps `since`, the moment of the message's first hand-over to that run, which a release
 * and the retry that follows do not move. A new run of the session starts with nothing handed.
 *
 * A run whose row keeps it for its harness process also names that process, its `holder`, as the
 * receiver whose wake handed the run something read it. The holder is part of the run: it is written
 * by a wake and goes when the run holds nothing more, so the record holds nothing of a session with
 * nothing handed and unread. Such a run goes on for as long as the same process starts its receivers,
 * and starts anew where another does, which the record, written with the hand-overs, decides without
 * reading anything a later session may have written since.
 *
 * Every reader and change asks one question of a run, `runAsHeldBy`: what the session's run was
 * handed, as the process asking holds it. A run another process holds was handed nothing as this
 * one holds it, so a receiver of the process that took the session up is handed what a receiver of
 * the earlier one committed late, and the board counts it as handed to no run that process's waiter
 * serves. A run that names no holder is of a row that does not keep a run for its process, since a
 * receiver of one that does commits nothing where its process cannot be read; every asker reads it
 * whole, as it reads any run for a question that names no process.
 *
 * A record is a value: every change gives a new record and leaves the one it was given as it was.
 * Every change (`WAKE_RECORD_CHANGES`) first drops the messages the board holds as no longer unread,
 * read or returned, which no receiver asks about again, since neither is ever undone, so a record holds
 * only what is unread.
 *
 * @typedef {Readonly<{ state: 'handed' | 'released', since: number }>} HandOver `since` in
 *   milliseconds since the epoch
 * @typedef {import('./process-identity.mjs').HarnessProcess} Holder
 * @typedef {{ last: number | undefined, runs: Readonly<Record<string, Readonly<Record<string, HandOver>>>>, holders: Readonly<Record<string, Holder>>, newest: Readonly<Record<string, string>> }} WakeRecord
 *   `last` in milliseconds since the epoch; `runs` maps a session id to its run's hand-overs by
 *   message id; `holders` maps a session id whose run holds something to the process holding that run, where its wake named one;
 *   `newest` maps a process key to the conversation last prompted under that process, which serves the member first (`placeOf`)
 */

/** @type {WakeRecord} the record of a member never woken */
export const EMPTY_WAKE_RECORD = Object.freeze({ last: undefined, runs: Object.freeze({}), holders: Object.freeze({}), newest: Object.freeze({}) });

/** @param {WakeRecord} record @returns {number | undefined} when the member's session was last woken */
export function lastWakeOf(record) {
  return record.last;
}

/**
 * @param {WakeRecord} record
 * @param {SessionId} session
 * @param {Holder} [process] the harness process asking, where its row keeps a run for its process
 * @param {number} [heldElsewhereFrom] the moment before which a message handed to another conversation counts as one that
 *   conversation never read, a turn's lease ago (`heldElsewhereFrom`)
 * @returns {Set<string>} the ids of the messages the session's current run holds as handed, as
 *   `process` holds it (`runAsHeldBy`), and of those handed since then to another conversation the same process holds,
 *   which may still read them: the session's receivers pass over both; a released one is not among them
 */
export function handedTo(record, session, process, heldElsewhereFrom = -Infinity) {
  return new Set([...idsHanded(runAsHeldBy(record, session, process)), ...handedToAnother(record, session, process, heldElsewhereFrom)]);
}

/**
 * @param {Pick<import('./timing.mjs').Timing, 'clock' | 'leases'>} timing the board's
 * @returns {number} the moment `handedTo` and `withWake` count another conversation's hand-overs from: one whose turn a
 *   message began reads it within that turn, so a turn's lease later it has gone or its turn was aborted
 */
export function heldElsewhereFrom({ clock, leases }) {
  return clock.now() - leases.turn;
}

const idsHanded = (run, from = -Infinity) => Object.entries(run).filter(([, { state, since }]) => state === 'handed' && since >= from).map(([id]) => id);

/** The ids of the messages handed from `from` on to another conversation that `process` holds; none where no process is named. */
function handedToAnother(record, session, process, from) {
  const others = Object.keys(record.runs).filter((id) => id !== session.toString() && isSameProcess(record.holders[id], process));
  return others.flatMap((id) => idsHanded(record.runs[id], from));
}

/**
 * @param {WakeRecord} record
 * @param {SessionId} session
 * @param {Holder} [process] as for `handedTo`
 * @returns {Map<string, number>} for each message handed to the session's current run as `process`
 *   holds it, released or not, the moment of its first hand-over to that run
 */
export function handedAt(record, session, process) {
  return new Map(Object.entries(runAsHeldBy(record, session, process)).map(([id, { since }]) => [id, since]));
}

/** @param {WakeRecord} record @returns {string[]} the ids of every message the record holds for any run, released or not, once each */
export function handedIds(record) {
  return [...new Set(Object.values(record.runs).flatMap((run) => Object.keys(run)))];
}

/**
 * Wraps a change so it is given the record without the messages that are no longer unread, and
 * a hand-over's session and ids checked: every change goes through here, so none skips either.
 */
const change = (apply) => (record, input, noLongerUnread) => apply(stillUnread(record, noLongerUnread), checkedHandOver(input));

/**
 * The record once `ids` are handed to the current run of `session` at `at`, which is then the last
 * wake. A renewal is a wake of no messages, under the same rule. A message released from the run is
 * handed again and keeps the moment of its first hand-over; any other is handed first at `at`.
 * A wake naming its harness process, `holder`, hands into the run as that process holds it
 * (`runAsHeldBy`): where another process holds the run, the run starts anew first.
 *
 * A wake follows the last wake its receiver knows of, so where another receiver woke the session
 * since, the wake is refused and the interval is counted from that one. A wake holding a message its
 * receiver passes over (`handedTo`) is refused as well. The second check is the promise itself, that a run is
 * handed each message once, unless its hand-over failed. The first refuses every such wake too,
 * except where two wakes are timed at the same millisecond, since a last wake is known only by its
 * time, and the second is kept for that case.
 *
 * @param {WakeRecord} record
 * @param {{ session: SessionId, ids: (string | BoardId)[], at: number, follows?: number, holder?: Holder, heldElsewhereFrom?: number }} wake
 *   `follows` is the last wake the receiver knows of, undefined where it knows of none; `holder` is
 *   named only where the row keeps a run for its harness process; `heldElsewhereFrom` is as for `handedTo`
 * @param {Set<string>} noLongerUnread the ids, among those the record holds, of messages the board holds
 *   as no longer unread
 * @returns {WakeRecord | undefined} undefined, refusing the wake whole, where the record's last wake
 *   is not `follows` or one of `ids` is handed already, to the run or to another conversation of its process
 * @throws {BoardRefusal} `bad-record` for a session that is not a `SessionId` or an id that is not a board id
 */
export const withWake = change((record, { session, ids, at, follows, holder, heldElsewhereFrom: from }) => {
  const run = runAsHeldBy(record, session, holder);
  if (record.last !== follows) return undefined;
  const passedOver = handedTo(record, session, holder, from);
  if (ids.some((id) => passedOver.has(id))) return undefined;
  const handed = Object.fromEntries(ids.map((id) => [id, { state: 'handed', since: run[id]?.since ?? at }]));
  const holders = holder === undefined ? record.holders : { ...record.holders, [session.toString()]: holder };
  return frozenRecord(at, { ...record.runs, [session.toString()]: { ...run, ...handed } }, holders, record.newest);
});

/**
 * The record once a new run of `session` has started, handed nothing yet, which leaves nothing of the
 * session in the record; or, where the run is `keptForItsHolder` and `holder` is the process holding
 * it, the record as it was. Where it is the `newestOfItsProcess`, `newest` records `session` as the newest
 * conversation of the process `holder`, the one its user is in; any other start leaves `newest` as it is, as a receiver's
 * start says nothing of which conversation that is.
 *
 * @param {WakeRecord} record
 * @param {{ session: SessionId, holder?: Holder, keptForItsHolder?: boolean, newestOfItsProcess?: boolean }} run `holder` is
 *   required where `keptForItsHolder` or `newestOfItsProcess`
 * @param {Set<string>} noLongerUnread as for `withWake`
 * @returns {WakeRecord}
 * @throws {BoardRefusal} `bad-record` for a session that is not a `SessionId`, and for a run kept for
 *   its holder, or the newest of it, that names none
 */
export const withRunStarted = change((record, { session, holder, keptForItsHolder = false, newestOfItsProcess = false }) => {
  if (keptForItsHolder && holder === undefined) throw new BoardRefusal('bad-record', 'a run kept for the harness process holding it names that process');
  if (newestOfItsProcess && holder === undefined) throw new BoardRefusal('bad-record', 'the newest conversation of a harness process names that process');
  const newest = !newestOfItsProcess ? record.newest : { ...record.newest, [processKeyOf(holder)]: session.toString() };
  if (keptForItsHolder && isRunOf(record, session, holder)) return frozenRecord(record.last, record.runs, record.holders, newest);
  const { [session.toString()]: _started, ...others } = record.runs;
  return frozenRecord(record.last, others, record.holders, newest);
});

/**
 * @param {WakeRecord} record
 * @param {Holder} [holder]
 * @returns {string | undefined} the newest conversation of the process `holder`, the one last prompted there; undefined
 *   where none is said to be, or no process is named
 */
export function newestUnder(record, holder) {
  return holder === undefined ? undefined : record.newest[processKeyOf(holder)];
}

function processKeyOf(holder) {
  return `${holder.host}\u0000${holder.pid}\u0000${holder.startedAt}`;
}

/** Whether the session's run is held by `holder`: both name the same process. */
function isRunOf(record, session, holder) {
  return isSameProcess(record.holders[session.toString()], holder);
}

/**
 * The one question every reader and change asks of a run: what the session's run was handed, as
 * `process` holds it. A run another process holds is none of this process's. A run of a row that
 * keeps runs for their process always names its holder, since its receiver arms and wakes only with
 * its process read, so a run that names none is a row's that keeps no run per process, which every
 * asker reads whole, as does a question that names no process.
 */
function runAsHeldBy(record, session, process) {
  return mayBeSameProcess(record.holders[session.toString()], process) ? runOf(record, session) : {};
}

/**
 * The record once `ids` are released from the current run of `session`, as where handing them over
 * failed, so the run's receiver hands them again at its next look. Each keeps the moment of its first
 * hand-over to the run; an id the run, as `holder` holds it (`runAsHeldBy`), does not hold is left
 * out. The member's last wake, the run's other hand-overs and the other sessions' runs stay.
 *
 * @param {WakeRecord} record
 * @param {{ session: SessionId, ids: (string | BoardId)[], holder?: Holder }} handOver
 * @param {Set<string>} noLongerUnread as for `withWake`
 * @returns {WakeRecord}
 * @throws {BoardRefusal} `bad-record` for a session that is not a `SessionId` or an id that is not a board id
 */
export const withHandOverReleased = change((record, { session, ids, holder }) => {
  const run = runAsHeldBy(record, session, holder);
  const released = Object.fromEntries(ids.filter((id) => run[id] !== undefined).map((id) => [id, { state: 'released', since: run[id].since }]));
  return frozenRecord(record.last, { ...record.runs, [session.toString()]: { ...runOf(record, session), ...released } }, record.holders, record.newest);
});

/** Every change of a wake record, by name: each drops the messages that are no longer unread first. */
export const WAKE_RECORD_CHANGES = Object.freeze({ withWake, withRunStarted, withHandOverReleased });

/** @param {WakeRecord} record @returns {string} the record's text */
export function serialiseWakeRecord(record) {
  const runs = Object.fromEntries(Object.entries(record.runs).map(([session, run]) => [session, Object.fromEntries(Object.entries(run).map(([id, { state, since }]) => [id, { state, since: timeText(since) }]))]));
  const holders = Object.keys(record.holders).length === 0 ? {} : { holders: record.holders };
  const newest = Object.keys(record.newest).length === 0 ? {} : { newest: record.newest };
  return JSON.stringify({ ...(record.last === undefined ? {} : { last: timeText(record.last) }), runs, ...holders, ...newest });
}

/**
 * A record from its text.
 *
 * @param {string} text a wake record's text
 * @returns {WakeRecord}
 * @throws {BoardRefusal} `bad-record` for text that is not what `serialiseWakeRecord` writes
 */
export function parseWakeRecord(text) {
  const { last, runs, holders = {}, newest = {} } = shaped(parsedJson(text, REFUSAL), RECORD, REFUSAL);
  const lastMs = last === undefined ? undefined : msOfTime(last);
  const parsedRuns = Object.entries(runs).map(([session, run]) => [sessionKey(session), parsedRun(run)]);
  const parsedHolders = Object.entries(holders).map(([session, holder]) => [sessionKey(session), harnessProcessOf(holder)]);
  const parsedNewest = Object.entries(newest).map(([key, session]) => {
    if (key.length === 0) throw new BoardRefusal('bad-record', "a process key in a member's wake record must be non-empty");
    return [key, sessionKey(session)];
  });
  return frozenRecord(lastMs, Object.fromEntries(parsedRuns), Object.fromEntries(parsedHolders), Object.fromEntries(parsedNewest));
}

const sessionKey = (session) => holding(REFUSAL, () => SessionId.parse(session)).toString();

function parsedRun(run) {
  if (run === null || typeof run !== 'object' || Array.isArray(run)) throw new BoardRefusal('bad-record', "a run in a member's wake record must map message ids to their hand-overs");
  return Object.fromEntries(Object.entries(run).map(([id, handOver]) => [messageId(id), parsedHandOver(handOver)]));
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

function stillUnread(record, noLongerUnread) {
  const runs = Object.entries(record.runs).map(([session, run]) => [session, Object.fromEntries(Object.entries(run).filter(([id]) => !noLongerUnread.has(id)))]);
  return { last: record.last, runs: Object.fromEntries(runs), holders: record.holders, newest: record.newest };
}

/** A frozen record, holding no run that holds nothing, and no holder of a run it does not hold. */
function frozenRecord(last, runs, holders, newest = {}) {
  const heldRuns = Object.fromEntries(Object.entries(runs).filter(([, run]) => Object.keys(run).length > 0));
  const holdersOfHeldRuns = Object.fromEntries(Object.entries(holders).filter(([session]) => Object.hasOwn(heldRuns, session)));
  return deepFrozen({ last, runs: heldRuns, holders: holdersOfHeldRuns, newest });
}
