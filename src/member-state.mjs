import { BoardId, requireBoardId } from './ids.mjs';
import { isLive, leaseUntil } from './lease.mjs';
import { BoardRefusal } from './refusal.mjs';
import { requireSessionId, SessionId } from './session-id.mjs';
import { holding, kinded, parsedJson, shaped } from './shape.mjs';
import { msOfTime, timeText } from './time-forms.mjs';

const BASELINE_FIELDS = { session: 'text', waiter: 'text?', until: 'time?', waiterSince: 'time?', harness: 'object?', ended: 'time?' };
const RECORD = {
  key: 'turn',
  kinds: {
    in: { ...BASELINE_FIELDS, turnSince: 'time', turnUntil: 'time' },
    out: { ...BASELINE_FIELDS, turnSince: 'time?' },
  },
};
const HARNESS = { host: 'text', pid: 'positive-integer', startedAt: 'text' };
const REFUSAL = { code: 'bad-record', what: "a member's record" };
const HARNESS_REFUSAL = { code: 'bad-record', what: "a member's harness process" };
const EVENT_REFUSAL = { code: 'bad-record', what: "an event of a member's record" };

/**
 * A member's record: the one current fact about whether its session can be reached, in two layers.
 * The baseline holds the session it is about, the attached waiter and when its lease lapses, the
 * harness process the waiter serves and when that process ended. The layer holds whether the session
 * is in a turn, since when, and when the turn claim lapses unless renewed. A record holds no fields
 * but these.
 *
 * On a record of its own session, `applyBaseline` changes only the baseline's fields and
 * `applyLayer` only the layer's. An event that starts a record, where there was none, writes its
 * session as well, out of a turn for a baseline event. A waiter armed for another session takes the
 * record, so it replaces both layers.
 *
 * A record is a value: every change gives a new frozen record and leaves the one it was given as it
 * was. Every record this module gives, from a change or from text, is one `parseMemberRecord` takes.
 * Times are text as `Date#toISOString` writes it.
 *
 * @typedef {Readonly<{ host: string, pid: number, startedAt: string }>} HarnessProcess the process
 *   by host, process id and the start time the host reports for it, so a reused id is told apart
 * @typedef {Readonly<{ session: string, waiter?: string, until?: string, waiterSince?: string,
 *   harness?: HarnessProcess, ended?: string }>} Baseline `waiter` is the board id of the attached
 *   waiter; `waiterSince` when its lease was last attached, where known
 * @typedef {Baseline & Readonly<{ turn: 'in', turnSince: string, turnUntil: string }>} InTurn
 *   `turnSince` is the turn's start and `turnUntil` when its claim lapses
 * @typedef {Baseline & Readonly<{ turn: 'out', turnSince?: string }>} OutOfTurn `turnSince` is the
 *   last turn's end, where there was one
 * @typedef {InTurn | OutOfTurn} MemberRecord
 * @typedef {'working' | 'listening' | 'deaf' | 'offline'} MemberStateName
 */

const AT = { at: 'milliseconds' };
const AT_UNTIL = { at: 'milliseconds', until: 'milliseconds' };
const AT_TURN_LEASE = { at: 'milliseconds', turnLease: 'milliseconds' };

/**
 * Each event kind as data: the times it needs, the other values it reads from the event (no layer
 * kind reads a waiter or a harness), whether it takes a record of another session, whether only the
 * record's own waiter may make it, and its change to a record it applies to.
 */
const BASELINE = {
  name: "a member's record's baseline",
  kinds: {
    'waiter-armed': { times: AT_UNTIL, reads: ['waiter', 'harness'], takesTheRecord: true, onlyFromItsWaiter: false, change: withWaiterArmed },
    renewed: { times: AT_UNTIL, reads: ['waiter'], takesTheRecord: false, onlyFromItsWaiter: true, change: withLeaseRenewed },
    'waiter-ended': { times: AT, reads: ['waiter'], takesTheRecord: false, onlyFromItsWaiter: true, change: withWaiterEnded },
    'harness-ended': { times: AT, reads: ['waiter'], takesTheRecord: false, onlyFromItsWaiter: false, change: (record, { at }) => ({ ...record, ended: timeText(at) }) },
  },
};

const LAYER = {
  name: "a member's record's layer",
  kinds: {
    'turn-started': { times: AT_TURN_LEASE, reads: [], takesTheRecord: false, onlyFromItsWaiter: false, change: withTurnStarted },
    'in-turn': { times: AT_TURN_LEASE, reads: [], takesTheRecord: false, onlyFromItsWaiter: false, change: withTurnRenewed },
    'turn-ended': { times: AT, reads: [], takesTheRecord: false, onlyFromItsWaiter: false, change: withTurnEnded },
  },
};

/**
 * The record once a baseline event is applied: `waiter-armed` (a receiver armed, with its lease's
 * end `until` and the harness process it serves), `renewed` (the waiter's lease moved to `until`),
 * `waiter-ended` (the waiter ended while attached, so its lease ends at `at` or at its lapse, the
 * earlier) or `harness-ended` (the harness process ended at `at`).
 *
 * An event of a session other than the record's leaves the record as it is, except `waiter-armed`,
 * which takes the record for its session and keeps nothing of the old one. A waiter armed again for
 * the record's own session keeps the turn, and keeps `ended` only where the harness is the same
 * process. A `renewed` or `waiter-ended` that names a `waiter` other than the record's, as from a
 * receiver a newer one retired, also leaves the record as it is; one that names no waiter applies.
 * A `harness-ended` applies whichever waiter it names, since the harness ended either way.
 * With no record, the event starts one for its session, out of a turn, whose waiter is the one the
 * event names.
 *
 * @param {MemberRecord | undefined} record
 * @param {{ kind: 'waiter-armed' | 'renewed' | 'waiter-ended' | 'harness-ended', session: SessionId,
 *   at: number, waiter?: BoardId, until?: number, harness?: HarnessProcess }} event times in
 *   milliseconds since the epoch; `until` is needed by `waiter-armed` and `renewed`; `waiter` is the
 *   waiter the event speaks for
 * @returns {MemberRecord}
 * @throws {BoardRefusal} `bad-record` for a kind not named here, a session that is not a
 *   `SessionId`, a waiter that is not a `BoardId`, a time the kind needs that is not a whole number
 *   above 0, or a harness that is not a host, a process id above 0 and a start time
 */
export function applyBaseline(record, event) {
  return applied(record, event, BASELINE);
}

/**
 * The record once a layer event is applied: `turn-started` (a turn starts at `at`), `in-turn` (an
 * event within a turn renews its claim, starting a turn where the record is out of one) or
 * `turn-ended` (the turn ends at `at`). A turn's claim lapses `turnLease` after its last event. An
 * event of a session other than the record's leaves the record as it is. With no record, the event
 * starts one for its session. It reads no waiter or harness from the event, whatever it names.
 *
 * @param {MemberRecord | undefined} record
 * @param {{ kind: 'turn-started' | 'in-turn', session: SessionId, at: number, turnLease: number }
 *   | { kind: 'turn-ended', session: SessionId, at: number }} event `at` in milliseconds since the
 *   epoch, `turnLease` in milliseconds
 * @returns {MemberRecord}
 * @throws {BoardRefusal} `bad-record` for a kind not named here, a session that is not a
 *   `SessionId`, or a time the kind needs that is not a whole number above 0
 */
export function applyLayer(record, event) {
  return applied(record, event, LAYER);
}

/**
 * A member's state at `now`, from its record and whether the recorded harness process lives.
 *
 * - `offline` where the harness ended or is `gone`: since it ended, or else since the waiter's
 *   lease lapsed, where it has.
 * - `working` where a turn claim has not lapsed: since the turn started.
 * - `listening` where a waiter is attached: since the later of the last turn's end, or its claim's
 *   lapse, and the waiter's attaching.
 * - `deaf` otherwise: since the later of the waiter's end and the last turn's end or lapse, and with
 *   no since where the record holds neither, as for no record at all.
 *
 * A waiter is attached while its lease is live and its harness process is not known to have ended.
 *
 * @param {MemberRecord | undefined} record undefined where the member has none, or none that parses
 * @param {{ now: number, harnessLives: 'alive' | 'gone' | 'unknown' }} reading `now` in milliseconds
 *   since the epoch; `harnessLives` as a check of the recorded harness process answers, `unknown`
 *   where it cannot be checked
 * @returns {{ state: MemberStateName, since?: string, waiterAttached: boolean }}
 */
export function stateOf(record, { now, harnessLives }) {
  if (record === undefined) return stateAnswer('deaf', undefined, false);
  if (isOffline(record, harnessLives)) return stateAnswer('offline', offlineSince(record, now), false);
  const waiterAttached = isLive(record.until, now);
  if (isInLiveTurn(record, now)) return stateAnswer('working', record.turnSince, waiterAttached);
  if (waiterAttached) return stateAnswer('listening', latest(lastTurnEnd(record), record.waiterSince), true);
  return stateAnswer('deaf', latest(record.until, lastTurnEnd(record)), false);
}

/** @param {MemberRecord} record @returns {string} the record's text */
export function serialiseMemberRecord(record) {
  return JSON.stringify(record);
}

/**
 * @param {string} text a member record's text
 * @returns {MemberRecord}
 * @throws {BoardRefusal} `bad-record` for text that is not what `serialiseMemberRecord` writes
 */
export function parseMemberRecord(text) {
  return recordOf(parsedJson(text, REFUSAL));
}

function applied(record, event, events) {
  const kind = kindOf(events, event.kind);
  const given = givenOf(event, kind);
  if (record !== undefined && leavesTheRecord(record, given, kind)) return record;
  const base = record?.session === given.session ? record : { session: given.session, waiter: given.waiter, turn: 'out' };
  return recordOf(kind.change(base, given));
}

function kindOf({ name, kinds }, kind) {
  if (typeof kind !== 'string' || !Object.hasOwn(kinds, kind)) {
    throw new BoardRefusal('bad-record', `${name} takes ${listed(Object.keys(kinds))}, not the event ${JSON.stringify(kind) ?? 'nothing'}`);
  }
  return kinds[kind];
}

/**
 * The values the event's kind reads: its session and, where the kind reads one, its waiter, both
 * checked and as text; its harness, where the kind reads one, as given, for the record's check; and
 * the times the kind needs, checked.
 */
function givenOf(event, { times, reads }) {
  const timesGiven = Object.fromEntries(Object.keys(times).map((name) => [name, event[name]]));
  const waiter = reads.includes('waiter') && event.waiter !== undefined ? requireBoardId(event.waiter).toString() : undefined;
  return {
    session: requireSessionId(event.session).toString(),
    waiter,
    harness: reads.includes('harness') ? event.harness : undefined,
    ...shaped(timesGiven, times, EVENT_REFUSAL),
  };
}

function listed(names) {
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

function leavesTheRecord(record, { session, waiter }, { takesTheRecord, onlyFromItsWaiter }) {
  if (record.session !== session) return !takesTheRecord;
  return onlyFromItsWaiter && waiter !== undefined && record.waiter !== waiter;
}

/** A record from plain fields, refused unless it is one `parseMemberRecord` would take. */
function recordOf(plain) {
  const fields = kinded(plain, RECORD, REFUSAL);
  holding(REFUSAL, () => SessionId.parse(fields.session));
  if (fields.waiter !== undefined) holding(REFUSAL, () => BoardId.parse(fields.waiter));
  const harness = fields.harness === undefined ? {} : { harness: Object.freeze(shaped(fields.harness, HARNESS, HARNESS_REFUSAL)) };
  return Object.freeze({ ...fields, ...harness });
}

function withWaiterArmed(record, { at, until, waiter, harness }) {
  const ended = isSameProcess(record.harness, harness) ? record.ended : undefined;
  return { ...record, waiter, until: timeText(until), waiterSince: timeText(at), harness, ended };
}

function withLeaseRenewed(record, { at, until }) {
  return { ...record, until: timeText(until), waiterSince: attachedSince(record, at) };
}

function withWaiterEnded(record, { at }) {
  return { ...record, waiter: undefined, waiterSince: undefined, until: earliest(record.until, timeText(at)) };
}

function withTurnStarted(record, { at, turnLease }) {
  return { ...record, turn: 'in', turnSince: timeText(at), turnUntil: leaseUntil(at, turnLease) };
}

function withTurnRenewed(record, { at, turnLease }) {
  const turnSince = record.turn === 'in' ? record.turnSince : timeText(at);
  return { ...record, turn: 'in', turnSince, turnUntil: leaseUntil(at, turnLease) };
}

function withTurnEnded(record, { at }) {
  return { ...record, turn: 'out', turnSince: timeText(at), turnUntil: undefined };
}

/** When the waiter renewed at `at` was attached: kept while its lease is live, `at` where it had lapsed. */
function attachedSince(record, at) {
  return isLive(record.until, at) ? record.waiterSince : timeText(at);
}

function isSameProcess(recorded, harness) {
  return recorded !== undefined && harness !== undefined
    && recorded.host === harness.host && recorded.pid === harness.pid && recorded.startedAt === harness.startedAt;
}

function isOffline(record, harnessLives) {
  return harnessLives === 'gone' || record.ended !== undefined;
}

/** When the harness ended, or else when the waiter's lease lapsed, where it has by `now`. */
function offlineSince(record, now) {
  if (record.ended !== undefined) return record.ended;
  return isLive(record.until, now) ? undefined : record.until;
}

function isInLiveTurn(record, now) {
  return record.turn === 'in' && isLive(record.turnUntil, now);
}

/** The last turn's end: where its claim lapses for a turn still claimed, or when it ended. */
function lastTurnEnd(record) {
  return record.turn === 'in' ? record.turnUntil : record.turnSince;
}

function latest(...times) {
  const known = times.filter((time) => time !== undefined);
  return known.length === 0 ? undefined : known.reduce((later, time) => (msOfTime(time) > msOfTime(later) ? time : later));
}

function earliest(...times) {
  const known = times.filter((time) => time !== undefined);
  return known.length === 0 ? undefined : known.reduce((earlier, time) => (msOfTime(time) < msOfTime(earlier) ? time : earlier));
}

function stateAnswer(state, since, waiterAttached) {
  return since === undefined ? { state, waiterAttached } : { state, since, waiterAttached };
}
