import { requireBoardId } from './ids.mjs';
import { isLive, leaseUntil } from './lease.mjs';
import { harnessProcessOf, isSameProcess, recordOf } from './member-record.mjs';
import { presenceOf } from './member-state.mjs';
import { BoardRefusal } from './refusal.mjs';
import { HEARTBEAT_SESSION, requireSessionId } from './session-id.mjs';
import { shaped } from './shape.mjs';
import { msOfTime, timeText } from './time-forms.mjs';

/**
 * The events that change a member's record (`member-record.mjs`), and how each applies.
 *
 * On a record of its own session, `applyBaseline` changes only the baseline's fields and
 * `applyLayer` only the layer's. An event that starts a record, where there was none, writes its
 * session as well, out of a turn for a baseline event. A waiter armed for another session takes the
 * record, so it replaces both layers. Every change gives a new frozen record and leaves the one it
 * was given as it was.
 *
 * Every event but an arming is applied in the order of its own time, whatever order it arrives in:
 * one whose `at` is earlier than its layer's last change leaves the record as it is, so a late event,
 * or one a store makes again after a newer one, does not undo the newer one. An event at the same
 * time as its layer's last change applies: applied again, every kind gives the record it gave, and
 * two different events of one layer in the same millisecond are applied in the order they arrive.
 * A record without a last change, as one written before these fields, takes any event.
 *
 * An arming (`waiter-armed`) is let in by who made it, not by when: only the arming of the receiver
 * the board holds armed for the member (`armedReceiver`) applies, whatever its time. The board holds
 * one armed receiver per member, so a retired receiver's arming, late or made again, is left out,
 * and the armed receiver's arming is recorded though a clock stepped back.
 *
 * The times come from the clocks of the record's writers, which are one member's receiver and its
 * harness's hooks, processes on one host. The order assumes that host's clock does not step back by
 * more than the gap between two of these events. Where it steps back further, the renewals, waiter
 * ends, harness ends, turn events and heartbeats stamped within the step are left out until the
 * clock passes the last change again, so for no longer than the step the record lags what its
 * writers wrote: a member can read deaf while its receiver listens, or working after its turn
 * ended, until the first event after the step.
 *
 * The order and the armed receiver say whether an event is let in, not which record it is about.
 * Each kind's own rule still decides that: a `renewed` or `waiter-ended` from a waiter a newer one
 * retired, a `harness-ended` of another harness process, and a `heartbeat` while the member is
 * present can each be later than the last change, and are left out by their rule.
 *
 * @typedef {import('./member-record.mjs').MemberRecord} MemberRecord
 * @typedef {import('./member-record.mjs').HarnessProcess} HarnessProcess
 */

const AT = { at: 'milliseconds' };
const AT_UNTIL = { at: 'milliseconds', until: 'milliseconds' };
const AT_TURN_LEASE = { at: 'milliseconds', turnLease: 'milliseconds' };
const HARNESS_LIVES = new Set(['alive', 'gone', 'unknown']);
const EVENT_REFUSAL = { code: 'bad-record', what: "an event of a member's record" };

/**
 * When an event takes a record of another session: always, never, or where the member is not
 * present at the event, as its harness check (`harnessLives`) reads the record's harness process.
 */
const TAKES = {
  always: () => true,
  never: () => false,
  unlessPresent: (record, { at, harnessLives }) => !presenceOf(record, { now: at, harnessLives }).present,
};

/**
 * Which records of its own session an event applies to: any; the one whose waiter is the one the
 * event names; or the one whose harness process is the one the event names,
 * and, where the event names none, the one that names none either and whose waiter is the one the
 * event names, since a harness-less record of the session armed by another waiter is another run's.
 * An event of the session applies to no other record, as one of another session that does not take
 * it.
 */
const APPLIES_TO = {
  any: () => true,
  itsWaiter: (record, { waiter }) => record.waiter === waiter,
  itsHarness: (record, { harness, waiter }) => (harness === undefined ? record.harness === undefined && record.waiter === waiter : isSameProcess(record.harness, harness)),
};

/** What a record the event starts, where there is none, holds besides its session: the event's waiter, or no waiter. */
const STARTS = {
  withItsWaiter: ({ waiter }) => ({ waiter }),
  withNoWaiter: () => ({}),
};

/** What an event must name beyond its times and session, where its kind needs more, and why. */
const NEEDS = {
  nothing: { holds: () => true },
  itsHarnessOrWaiter: { holds: ({ harness, waiter }) => harness !== undefined || waiter !== undefined, what: 'a harness end names the harness process that ended or, where it cannot name one, the waiter that saw it end' },
};

/**
 * Whether an event is let in at all, before its kind's rules about which record it is about: in the
 * order of its time, so one earlier than its layer's last change is left out; for an arming, by
 * being the arming of the receiver the board holds armed for the member, whatever its time; and for
 * a waiter's renewal or end, by both. The board's armed receiver can be newer than the record's
 * waiter, between a newer receiver's arming on the board and the recording of it, so a retired
 * receiver's renewal or end is left out in that window too.
 */
const ADMITS = {
  inTimeOrder: (record, { at }, { changedAt }) => record?.[changedAt] === undefined || at >= msOfTime(record[changedAt]),
  fromTheArmedReceiver: (record, { waiter, armedReceiver }) => armedReceiver !== undefined && waiter === armedReceiver,
  fromTheArmedReceiverInTimeOrder: (record, given, events) => ADMITS.fromTheArmedReceiver(record, given) && ADMITS.inTimeOrder(record, given, events),
};

/**
 * Each event kind as data: the times it needs, the other values it reads from the event (no layer
 * kind reads a waiter or a harness) and which of them it must name (`NEEDS`), whether it is let in
 * (`ADMITS`), when it takes a record of another session (`TAKES`), which records of its session it
 * applies to (`APPLIES_TO`), what a record it starts holds (`STARTS`), its change to a record it
 * applies to, and, for a kind that names no session, the session it is about. Each table names the
 * field its layer's last change is kept in.
 */
const BASELINE = {
  name: "a member's record's baseline",
  changedAt: 'baselineChangedAt',
  kinds: {
    'waiter-armed': { times: AT_UNTIL, reads: ['waiter', 'harness', 'armedReceiver'], needs: NEEDS.nothing, admits: ADMITS.fromTheArmedReceiver, takesTheRecord: TAKES.always, appliesTo: APPLIES_TO.any, starts: STARTS.withItsWaiter, change: withWaiterArmed },
    renewed: { times: AT_UNTIL, reads: ['waiter', 'armedReceiver'], needs: NEEDS.nothing, admits: ADMITS.fromTheArmedReceiverInTimeOrder, takesTheRecord: TAKES.never, appliesTo: APPLIES_TO.itsWaiter, starts: STARTS.withItsWaiter, change: withLeaseRenewed },
    'waiter-ended': { times: AT, reads: ['waiter', 'armedReceiver'], needs: NEEDS.nothing, admits: ADMITS.fromTheArmedReceiverInTimeOrder, takesTheRecord: TAKES.never, appliesTo: APPLIES_TO.itsWaiter, starts: STARTS.withItsWaiter, change: withWaiterEnded },
    'harness-ended': { times: AT, reads: ['harness', 'waiter'], needs: NEEDS.itsHarnessOrWaiter, admits: ADMITS.inTimeOrder, takesTheRecord: TAKES.never, appliesTo: APPLIES_TO.itsHarness, starts: STARTS.withNoWaiter, change: withHarnessEnded },
    heartbeat: { times: AT_UNTIL, reads: ['harnessLives'], needs: NEEDS.nothing, admits: ADMITS.inTimeOrder, takesTheRecord: TAKES.unlessPresent, appliesTo: APPLIES_TO.any, starts: STARTS.withNoWaiter, change: withLeaseRenewed, session: HEARTBEAT_SESSION },
  },
};

const LAYER = {
  name: "a member's record's layer",
  changedAt: 'layerChangedAt',
  kinds: {
    'turn-started': { times: AT_TURN_LEASE, reads: [], needs: NEEDS.nothing, admits: ADMITS.inTimeOrder, takesTheRecord: TAKES.never, appliesTo: APPLIES_TO.any, starts: STARTS.withNoWaiter, change: withTurnStarted },
    'in-turn': { times: AT_TURN_LEASE, reads: [], needs: NEEDS.nothing, admits: ADMITS.inTimeOrder, takesTheRecord: TAKES.never, appliesTo: APPLIES_TO.any, starts: STARTS.withNoWaiter, change: withTurnRenewed },
    'turn-ended': { times: AT, reads: [], needs: NEEDS.nothing, admits: ADMITS.inTimeOrder, takesTheRecord: TAKES.never, appliesTo: APPLIES_TO.any, starts: STARTS.withNoWaiter, change: withTurnEnded },
  },
};

/**
 * The record once a baseline event is applied: `waiter-armed` (a receiver armed, with its lease's
 * end `until` and the harness process it serves), `renewed` (the waiter's lease moved to `until`),
 * `waiter-ended` (the waiter ended while attached, so its lease ends at `at` or at its lapse, the
 * earlier), `harness-ended` (the harness process `harness`, or where it names none, the harness the
 * `waiter` served, ended at `at`) or `heartbeat` (a member with no harness renewed its lease to
 * `until`, as `board heartbeat` does). An event other than an arming that is earlier than the
 * baseline's last change leaves the record as it is; an arming, a renewal or a waiter's end whose
 * waiter is not `armedReceiver`, the receiver the board holds armed when the event is written,
 * leaves it as it is; one that changes the record makes `at` the baseline's last change.
 *
 * An event of a session other than the record's leaves the record as it is, except `waiter-armed`,
 * which takes the record for its session and keeps nothing of the old one. A waiter armed again for
 * the record's own session keeps the turn, and keeps `ended` only where the harness is the same
 * process. A `renewed` or `waiter-ended` from a receiver a newer one retired leaves the record as it
 * is, whether the newer one has recorded its arming yet or not: before, the board's armed receiver
 * is not its waiter; after, the record's waiter is not either.
 * A `harness-ended` that names a harness process applies only to a record whose harness process is
 * that one, whichever waiter it names, so one that arrives after the session was armed for another
 * process leaves the record as it is. One that names none, as a receiver that cannot read its
 * harness's start time writes it, applies only to a record that names none either and whose waiter
 * is the one it names, so one from a receiver a newer one retired leaves the newer one's record as
 * it is. With no record, the event starts one for its session, out of a turn, whose waiter is the
 * one the event names, and a `harness-ended` one holding the harness it names and no waiter; an
 * arming, a renewal or a waiter's end that is not let in starts none, and the answer is then
 * undefined.
 *
 * A `heartbeat` names no session: it is about `HEARTBEAT_SESSION`, which no harness session is. On a
 * record of that session it renews the lease as `renewed` does. It takes a record of any other
 * session where the member is not present at `at` (neither working nor listening, as `stateOf`
 * reads it with the event's `harnessLives`), keeping nothing of it, and leaves one where it is.
 *
 * @param {MemberRecord | undefined} record
 * @param {{ kind: 'waiter-armed' | 'renewed' | 'waiter-ended' | 'harness-ended' | 'heartbeat',
 *   session?: import('./session-id.mjs').SessionId, at: number, waiter?: import('./ids.mjs').BoardId,
 *   until?: number, harness?: HarnessProcess, harnessLives?: string,
 *   armedReceiver?: import('./ids.mjs').BoardId }} event times in milliseconds since the epoch;
 *   `until` is needed by `waiter-armed`, `renewed` and `heartbeat`; `waiter` is the waiter the event
 *   speaks for, needed by a `harness-ended` that names no `harness`; `armedReceiver`, the receiver
 *   the board holds armed for the member, absent where it holds none, is read by `waiter-armed`,
 *   `renewed` and `waiter-ended` (`readsTheArmedReceiver`); `session` is needed by every kind but `heartbeat`;
 *   `harnessLives` (`alive`, `gone` or `unknown`, for the record's harness process) by `heartbeat`
 *   alone
 * @returns {MemberRecord | undefined} undefined only for an arming, a renewal or a waiter's end not
 *   let in, with no record
 * @throws {BoardRefusal} `bad-record` for a kind not named here, a session that is not a
 *   `SessionId` (`HEARTBEAT_SESSION` is not one), a waiter or an armed receiver that is not a
 *   `BoardId`, a time the kind needs that is not a whole number above 0, a harness that is not a
 *   host, a process id above 0 and a start time, a harness check that is not one of its three
 *   answers, or a `harness-ended` that names neither a harness nor a waiter
 */
export function applyBaseline(record, event) {
  return applied(record, event, BASELINE);
}

/**
 * @param {{ kind: string }} event a baseline event
 * @returns {boolean} whether its kind reads the receiver the board holds armed for the member, which
 *   the caller then gives it as `armedReceiver`
 * @throws {BoardRefusal} `bad-record` for a kind `applyBaseline` does not take
 */
export function readsTheArmedReceiver(event) {
  return kindOf(BASELINE, event.kind).reads.includes('armedReceiver');
}

/**
 * The record once a layer event is applied: `turn-started` (a turn starts at `at`), `in-turn` (an
 * event within a turn renews its claim, starting a turn where the record is out of one) or
 * `turn-ended` (the turn ends at `at`). A turn's claim lapses `turnLease` after its last event. An
 * event of a session other than the record's leaves the record as it is. With no record, the event
 * starts one for its session. It reads no waiter or harness from the event, whatever it names. An
 * event earlier than the layer's last change leaves the record as it is; one that changes it makes
 * `at` that last change.
 *
 * @param {MemberRecord | undefined} record
 * @param {{ kind: 'turn-started' | 'in-turn', session: import('./session-id.mjs').SessionId, at: number, turnLease: number }
 *   | { kind: 'turn-ended', session: import('./session-id.mjs').SessionId, at: number }} event `at` in
 *   milliseconds since the epoch, `turnLease` in milliseconds
 * @returns {MemberRecord}
 * @throws {BoardRefusal} `bad-record` for a kind not named here, a session that is not a
 *   `SessionId`, or a time the kind needs that is not a whole number above 0
 */
export function applyLayer(record, event) {
  return applied(record, event, LAYER);
}

function applied(record, event, events) {
  const kind = kindOf(events, event.kind);
  const given = givenOf(event, kind);
  if (!kind.admits(record, given, events) || (record !== undefined && leavesTheRecord(record, given, kind))) return record;
  const base = record?.session === given.session ? record : { session: given.session, ...kind.starts(given), turn: 'out' };
  return recordOf({ ...kind.change(base, given), [events.changedAt]: timeText(given.at) });
}

function kindOf({ name, kinds }, kind) {
  if (typeof kind !== 'string' || !Object.hasOwn(kinds, kind)) {
    throw new BoardRefusal('bad-record', `${name} takes ${listed(Object.keys(kinds))}, not the event ${JSON.stringify(kind) ?? 'nothing'}`);
  }
  return kinds[kind];
}

/**
 * The values the event's kind reads: its session and, where the kind reads them, its waiter and the
 * armed receiver, checked and as text; its harness process, where the kind reads one and the event
 * names one, checked; and the times the kind needs, checked. An event lacking what its kind needs
 * (`NEEDS`) is refused.
 */
function givenOf(event, { times, reads, needs, session }) {
  const timesGiven = Object.fromEntries(Object.keys(times).map((name) => [name, event[name]]));
  const idRead = (name) => (reads.includes(name) && event[name] !== undefined ? requireBoardId(event[name]).toString() : undefined);
  const given = {
    session: session ?? requireSessionId(event.session).toString(),
    waiter: idRead('waiter'),
    armedReceiver: idRead('armedReceiver'),
    harness: reads.includes('harness') && event.harness !== undefined ? harnessProcessOf(event.harness) : undefined,
    harnessLives: reads.includes('harnessLives') ? checkedHarnessLives(event.harnessLives) : undefined,
    ...shaped(timesGiven, times, EVENT_REFUSAL),
  };
  if (!needs.holds(given)) throw new BoardRefusal('bad-record', `${EVENT_REFUSAL.what}: ${needs.what}`);
  return given;
}

function checkedHarnessLives(harnessLives) {
  if (!HARNESS_LIVES.has(harnessLives)) throw new BoardRefusal('bad-record', `${EVENT_REFUSAL.what} checks its harness as alive, gone or unknown, not ${JSON.stringify(harnessLives) ?? 'nothing'}`);
  return harnessLives;
}

function listed(names) {
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

function leavesTheRecord(record, given, { takesTheRecord, appliesTo }) {
  if (record.session !== given.session) return !takesTheRecord(record, given);
  return !appliesTo(record, given);
}

function withWaiterArmed(record, { at, until, waiter, harness }) {
  const ended = isSameProcess(record.harness, harness) ? record.ended : undefined;
  return { ...record, waiter, until: timeText(until), waiterSince: timeText(at), harness, ended };
}

function withLeaseRenewed(record, { at, until }) {
  return { ...record, until: timeText(until), waiterSince: attachedSince(record, at) };
}

function withHarnessEnded(record, { at, harness }) {
  return { ...record, harness, ended: timeText(at) };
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

function earliest(...times) {
  const known = times.filter((time) => time !== undefined);
  return known.length === 0 ? undefined : known.reduce((earlier, time) => (msOfTime(time) < msOfTime(earlier) ? time : earlier));
}
