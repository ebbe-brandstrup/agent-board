import { BoardId } from './ids.mjs';
import { deepFrozen } from './deep-frozen.mjs';
import { harnessProcessOf, isSameProcess, mayBeSameProcess } from './process-identity.mjs';
import { BoardRefusal } from './refusal.mjs';
import { requireSessionId, SessionId } from './session-id.mjs';
import { holding, parsedJson, shaped } from './shape.mjs';
import { msOfTime, timeText } from './time-forms.mjs';

const RECORD = { last: 'time?', runs: 'object', holders: 'object?', prompted: 'object?' };
const PROMPTED = { process: 'object', conversations: 'list' };
const HAND_OVER = { state: 'text', since: 'time' };
const HAND_OVER_STATES = new Set(['handed', 'released']);
const REFUSAL = { code: 'bad-record', what: "a member's wake record" };

/**
 * The most conversations a wake record orders. Past it the one prompted longest ago goes, and is then as one never recorded
 * as prompted: it comes before every conversation the record orders, and has no order to another that went.
 */
export const MOST_PROMPTED = 32;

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
 * @typedef {{ last: number | undefined, runs: Readonly<Record<string, Readonly<Record<string, HandOver>>>>, holders: Readonly<Record<string, Holder>>, prompted: Readonly<{ process: Holder, conversations: readonly string[] }> | undefined }} WakeRecord
 *   `last` in milliseconds since the epoch; `runs` maps a session id to its run's hand-overs by
 *   message id; `holders` maps a session id whose run holds something to the process holding that run, where its wake named one;
 *   `prompted` is the conversations of the harness process that one was last prompted under, in the order they were last
 *   prompted, at most `MOST_PROMPTED`, of which the last serves the member first (`placeOf`)
 */

/** @type {WakeRecord} the record of a member never woken */
export const EMPTY_WAKE_RECORD = Object.freeze({ last: undefined, runs: Object.freeze({}), holders: Object.freeze({}), prompted: undefined });

/** @param {WakeRecord} record @returns {number | undefined} when the member's session was last woken */
export function lastWakeOf(record) {
  return record.last;
}

/**
 * @param {WakeRecord} record
 * @param {SessionId} session
 * @param {Holder} [process] the harness process asking, where its row keeps a run for its process
 * @returns {Set<string>} the ids of the messages the session's current run holds as handed, as
 *   `process` holds it (`runAsHeldBy`), and of those another conversation the same process holds was handed, which may
 *   still read them (`takenBack`): the session's receivers pass over both; a released one is not among them
 */
export function handedTo(record, session, process) {
  const others = runsUnder(record, process).filter(([id]) => id !== session.toString()).map(([, run]) => run);
  return new Set([runAsHeldBy(record, session, process), ...others].flatMap(idsHanded));
}

/** The run of each conversation that `process` holds; none where no process is named. */
const runsUnder = (record, process) => Object.entries(record.runs).filter(([id]) => isSameProcess(record.holders[id], process));

const handedIn = (run) => Object.entries(run).filter(([, { state }]) => state === 'handed');
const idsHanded = (run) => handedIn(run).map(([id]) => id);

/**
 * What the record says of the conversations the harness process `process` holds.
 *
 * @param {WakeRecord} record
 * @param {Holder} [process]
 * @returns {{ prompted: readonly string[], holding: { session: string, since: number }[] }} `prompted`, those recorded as
 *   prompted, in the order they last were; `holding`, those handed messages the record still holds, each with the moment of
 *   its last hand-over, in milliseconds since the epoch. Both are empty where no process is named
 */
export function conversationsUnder(record, process) {
  return {
    prompted: isSameProcess(record.prompted?.process, process) ? record.prompted.conversations : [],
    holding: runsUnder(record, process)
      .map(([session, run]) => ({ session, moments: handedIn(run).map(([, { since }]) => since) }))
      .filter(({ moments }) => moments.length > 0)
      .map(({ session, moments }) => ({ session, since: Math.max(...moments) })),
  };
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

/**
 * Which of a process's conversations a message was handed to: another than `session` that `process` holds, where its run
 * holds the message as handed, as a receiver of `session` passes it over then (`handedTo`), and otherwise `session` itself,
 * where its run holds the message, released or not.
 *
 * @param {WakeRecord} record
 * @param {{ id: string, session: SessionId | string, process?: Holder }} message its id's text, the session that serves and the
 *   harness process holding it
 * @returns {{ since: number, toAnother: boolean } | undefined} the moment of its first hand-over to that run, and whether the
 *   run is another conversation's; undefined where it was handed to none of them
 */
export function handOverUnder(record, { id, session, process }) {
  const others = runsUnder(record, process).filter(([of]) => of !== session.toString());
  const toAnother = others.map(([, run]) => run[id]).find((handOver) => handOver?.state === 'handed');
  if (toAnother !== undefined) return { since: toAnother.since, toAnother: true };
  const since = handedAt(record, session, process).get(id);
  return since === undefined ? undefined : { since, toAnother: false };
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
 * @param {{ session: SessionId, ids: (string | BoardId)[], at: number, follows?: number, holder?: Holder }} wake
 *   `follows` is the last wake the receiver knows of, undefined where it knows of none; `holder` is
 *   named only where the row keeps a run for its harness process
 * @param {Set<string>} noLongerUnread the ids, among those the record holds, of messages the board holds
 *   as no longer unread
 * @returns {WakeRecord | undefined} undefined, refusing the wake whole, where the record's last wake
 *   is not `follows` or one of `ids` is handed already, to the run or to another conversation of its process
 * @throws {BoardRefusal} `bad-record` for a session that is not a `SessionId` or an id that is not a board id
 */
export const withWake = change((record, { session, ids, at, follows, holder }) => {
  const run = runAsHeldBy(record, session, holder);
  if (record.last !== follows) return undefined;
  const passedOver = handedTo(record, session, holder);
  if (ids.some((id) => passedOver.has(id))) return undefined;
  const handed = Object.fromEntries(ids.map((id) => [id, { state: 'handed', since: run[id]?.since ?? at }]));
  const holders = holder === undefined ? record.holders : { ...record.holders, [session.toString()]: holder };
  return frozenRecord(at, { ...record.runs, [session.toString()]: { ...run, ...handed } }, holders, record.prompted);
});

/**
 * The record once a new run of `session` has started, handed nothing yet, which leaves nothing of the
 * session in the record; or, where the run is `keptForItsHolder` and `holder` is the process holding
 * it, the record as it was. Where the session was `prompted`, it becomes the last of the conversations prompted under
 * `holder`, and those of another process go, as one process at a time serves the member; any other start leaves their order
 * as it is, as a receiver's start says nothing of what its user prompted.
 *
 * @param {WakeRecord} record
 * @param {{ session: SessionId, holder?: Holder, keptForItsHolder?: boolean, prompted?: boolean }} run `holder` is
 *   required where `keptForItsHolder` or `prompted`
 * @param {Set<string>} noLongerUnread as for `withWake`
 * @returns {WakeRecord}
 * @throws {BoardRefusal} `bad-record` for a session that is not a `SessionId`, and for a run kept for
 *   its holder, or prompted under it, that names none
 */
export const withRunStarted = change((record, { session, holder, keptForItsHolder = false, prompted = false }) => {
  if (keptForItsHolder && holder === undefined) throw new BoardRefusal('bad-record', 'a run kept for the harness process holding it names that process');
  if (prompted && holder === undefined) throw new BoardRefusal('bad-record', 'a conversation prompted under a harness process names that process');
  const order = prompted ? withLastPrompted(record, session, holder) : record.prompted;
  if (keptForItsHolder && isRunOf(record, session, holder)) return frozenRecord(record.last, record.runs, record.holders, order);
  const { [session.toString()]: _started, ...others } = record.runs;
  return frozenRecord(record.last, others, record.holders, order);
});

function withLastPrompted(record, session, holder) {
  const before = conversationsUnder(record, holder).prompted.filter((each) => each !== session.toString());
  return { process: harnessProcessOf(holder), conversations: [...before, session.toString()].slice(-MOST_PROMPTED) };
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
  return frozenRecord(record.last, { ...record.runs, [session.toString()]: { ...runOf(record, session), ...released } }, record.holders, record.prompted);
});

/** Every change of a wake record, by name: each drops the messages that are no longer unread first. */
export const WAKE_RECORD_CHANGES = Object.freeze({ withWake, withRunStarted, withHandOverReleased });

/** @param {WakeRecord} record @returns {string} the record's text */
export function serialiseWakeRecord(record) {
  const runs = Object.fromEntries(Object.entries(record.runs).map(([session, run]) => [session, Object.fromEntries(Object.entries(run).map(([id, { state, since }]) => [id, { state, since: timeText(since) }]))]));
  const holders = Object.keys(record.holders).length === 0 ? {} : { holders: record.holders };
  const prompted = record.prompted === undefined ? {} : { prompted: record.prompted };
  return JSON.stringify({ ...(record.last === undefined ? {} : { last: timeText(record.last) }), runs, ...holders, ...prompted });
}

/**
 * A record from its text.
 *
 * @param {string} text a wake record's text
 * @returns {WakeRecord}
 * @throws {BoardRefusal} `bad-record` for text that is not what `serialiseWakeRecord` writes
 */
export function parseWakeRecord(text) {
  const { last, runs, holders = {}, prompted } = shaped(parsedJson(text, REFUSAL), RECORD, REFUSAL);
  const lastMs = last === undefined ? undefined : msOfTime(last);
  const parsedRuns = Object.entries(runs).map(([session, run]) => [sessionKey(session), parsedRun(run)]);
  const parsedHolders = Object.entries(holders).map(([session, holder]) => [sessionKey(session), harnessProcessOf(holder)]);
  return frozenRecord(lastMs, Object.fromEntries(parsedRuns), Object.fromEntries(parsedHolders), prompted === undefined ? undefined : parsedPrompted(prompted));
}

function parsedPrompted(prompted) {
  const { process, conversations } = shaped(prompted, PROMPTED, REFUSAL);
  return { process: harnessProcessOf(process), conversations: conversations.map(sessionKey) };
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
  return { last: record.last, runs: Object.fromEntries(runs), holders: record.holders, prompted: record.prompted };
}

/** A frozen record, holding no run that holds nothing, and no holder of a run it does not hold. */
function frozenRecord(last, runs, holders, prompted) {
  const heldRuns = Object.fromEntries(Object.entries(runs).filter(([, run]) => Object.keys(run).length > 0));
  const holdersOfHeldRuns = Object.fromEntries(Object.entries(holders).filter(([session]) => Object.hasOwn(heldRuns, session)));
  return deepFrozen({ last, runs: heldRuns, holders: holdersOfHeldRuns, prompted });
}
