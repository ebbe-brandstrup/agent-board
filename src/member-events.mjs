import { requireBoardId } from './ids.mjs';
import { isLive, leaseUntil } from './lease.mjs';
import { recordOf } from './member-record.mjs';
import { harnessProcessOf, isSameProcess, mayBeSameProcess } from './process-identity.mjs';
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
 * **The baseline's events are ordered by the record, and no clock decides.** A store commits a change
 * only on the record it read, so the events land one after another, and each is judged by what it
 * names on the record it lands on:
 *
 * - **A receiver's own events** (`waiter-armed`, `renewed`, `waiter-ended`). The record's waiter is
 *   the member's receiver: the one armed last, kept once its lease ends. An arming names the receiver
 *   it found as the waiter (`replaces`, absent where it found none) and is let in where the record
 *   still holds that one or holds none, as where a heartbeat took the record, so of armings made on
 *   one record the first to land is the member's receiver. A renewal or an end applies only to the
 *   record whose waiter it names, until that waiter's end is recorded. So an event of a receiver that
 *   was retired or has ended changes nothing, however late it lands or however often it is made
 *   again. A receiver makes its next event only once the last was recorded or refused, so its own
 *   land in the order it made them, and the lease is always the one its latest renewal gave, even
 *   where that ends earlier, as after the clock stepped back.
 * - **A harness's end** names the process that ended, or the waiter that saw it end. A process ends
 *   once, so it applies to the record of that process until its end is recorded.
 * - **A heartbeat** names nothing, and the one that lands last is the one the member's presence
 *   follows.
 *
 * **The layer's events are ordered by their time.** Each comes from a hook's own process, and nothing
 * says one hook has ended before its harness runs the next. One whose `at` is earlier than the
 * layer's last change leaves the record as it is, so a late event, or one a store makes again after a
 * newer one, does not undo the newer one. One at the same time as that change applies, so two in one
 * millisecond are applied in the order they land, and a record without a last change takes any. This
 * assumes the clock of their host does not step back by more than the gap between two of them: those
 * stamped within a step are left out until the clock passes the last change again.
 *
 * Every kind but an arming applied again to the record it gave gives that record, and an arming made
 * again is left out.
 *
 * @typedef {import('./member-record.mjs').MemberRecord} MemberRecord
 * @typedef {import('./process-identity.mjs').HarnessProcess} HarnessProcess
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
 * event names, while no end of that waiter is recorded; or, while no harness's end is recorded, the
 * one whose harness process is the one the event names, and, where the event names none, the one that
 * names none either and whose waiter is the one the event names, since a harness-less record of the
 * session armed by another waiter is another run's.
 * A turn's end applies to a record out of a turn, or in one claimed by the process the end names, or
 * where either is unknown, so a process that ended its own turn late does not end another's.
 * An event of the session applies to no other record, as one of another session that does not take
 * it.
 */
const APPLIES_TO = {
  any: () => true,
  itsWaiter: (record, { waiter }) => record.waiterEnded === undefined && record.waiter === waiter,
  itsTurnsProcess: (record, { harness }) => record.turn !== 'in' || mayBeSameProcess(harness, record.turnHarness),
  itsHarness: (record, { harness, waiter }) => record.ended === undefined
    && (harness === undefined ? record.harness === undefined && record.waiter === waiter : isSameProcess(record.harness, harness)),
};

/**
 * What a record the event starts, where there is none or it takes one, holds besides its session:
 * the event's waiter, or no waiter; or no record at all, for an event about a waiter no record holds.
 */
const STARTS = {
  withItsWaiter: ({ waiter }) => ({ waiter }),
  withNoWaiter: () => ({}),
  noRecord: () => undefined,
};

/** What an event must name beyond its times and session, where its kind needs more, and why. */
const NEEDS = {
  nothing: { holds: () => true },
  itsHarnessOrWaiter: { holds: ({ harness, waiter }) => harness !== undefined || waiter !== undefined, what: 'a harness end names the harness process that ended or, where it cannot name one, the waiter that saw it end' },
};

/**
 * Whether an event is let in at all, before its kind's rules about which record it is about: an
 * arming in place of the receiver it found as the waiter, or where the record holds none; an event of
 * the layer in the order of its time; any other always.
 */
const ADMITS = {
  always: () => true,
  inPlaceOfTheWaiter: (record, { replaces }) => record?.waiter === undefined || record.waiter === replaces,
  inTimeOrder: (record, { at }) => record?.layerChangedAt === undefined || at >= msOfTime(record.layerChangedAt),
};

/**
 * Each event kind as data: the times it needs, the other values it reads from the event (no layer
 * kind reads a waiter; a turn's claim reads the harness process that made it) and which of them it must name (`NEEDS`), whether it is let in
 * (`ADMITS`), when it takes a record of another session (`TAKES`), which records of its session it
 * applies to (`APPLIES_TO`), what a record it starts holds (`STARTS`), its change to a record it
 * applies to, and, for a kind that names no session, the session it is about.
 */
const BASELINE = {
  name: "a member's record's baseline",
  kinds: {
    'waiter-armed': { times: AT_UNTIL, reads: ['waiter', 'harness', 'replaces'], needs: NEEDS.nothing, admits: ADMITS.inPlaceOfTheWaiter, takesTheRecord: TAKES.always, appliesTo: APPLIES_TO.any, starts: STARTS.withItsWaiter, change: withWaiterArmed },
    renewed: { times: AT_UNTIL, reads: ['waiter'], needs: NEEDS.nothing, admits: ADMITS.always, takesTheRecord: TAKES.never, appliesTo: APPLIES_TO.itsWaiter, starts: STARTS.noRecord, change: withLeaseRenewed },
    'waiter-ended': { times: AT, reads: ['waiter'], needs: NEEDS.nothing, admits: ADMITS.always, takesTheRecord: TAKES.never, appliesTo: APPLIES_TO.itsWaiter, starts: STARTS.noRecord, change: withWaiterEnded },
    'harness-ended': { times: AT, reads: ['harness', 'waiter'], needs: NEEDS.itsHarnessOrWaiter, admits: ADMITS.always, takesTheRecord: TAKES.never, appliesTo: APPLIES_TO.itsHarness, starts: STARTS.withNoWaiter, change: withHarnessEnded },
    heartbeat: { times: AT_UNTIL, reads: ['harnessLives'], needs: NEEDS.nothing, admits: ADMITS.always, takesTheRecord: TAKES.unlessPresent, appliesTo: APPLIES_TO.any, starts: STARTS.withNoWaiter, change: withLeaseRenewed, session: HEARTBEAT_SESSION },
  },
};

const LAYER = {
  name: "a member's record's layer",
  kinds: {
    'turn-started': { times: AT_TURN_LEASE, reads: ['harness'], needs: NEEDS.nothing, admits: ADMITS.inTimeOrder, takesTheRecord: TAKES.never, appliesTo: APPLIES_TO.any, starts: STARTS.withNoWaiter, change: withTurnClaimed },
    'in-turn': { times: AT_TURN_LEASE, reads: ['harness'], needs: NEEDS.nothing, admits: ADMITS.inTimeOrder, takesTheRecord: TAKES.never, appliesTo: APPLIES_TO.any, starts: STARTS.withNoWaiter, change: withTurnClaimed },
    'turn-ended': { times: AT, reads: ['harness'], needs: NEEDS.nothing, admits: ADMITS.inTimeOrder, takesTheRecord: TAKES.never, appliesTo: APPLIES_TO.itsTurnsProcess, starts: STARTS.withNoWaiter, change: withTurnEnded },
  },
};

/**
 * The record once a baseline event is applied: `waiter-armed` (a receiver armed in place of the
 * waiter it found, `replaces`, made the record's waiter, with its lease's end `until` and the
 * harness process it serves), `renewed` (the waiter's lease moved to `until`), `waiter-ended` (the
 * waiter ended at `at`, or at its lease's lapse where that came first, and holds no lease from then,
 * while it stays the record's waiter), `harness-ended` (the harness process `harness`, or where it
 * names none, the harness the `waiter` served, ended at `at`) or `heartbeat` (a member with no harness
 * renewed its lease to `until`, as `board heartbeat` does). The rules above say which events leave the
 * record as it is.
 *
 * An event of a session other than the record's leaves the record as it is, except `waiter-armed`,
 * which takes the record for its session and keeps nothing of the old one. A waiter armed again for
 * the record's own session keeps the turn, and keeps `ended` only where the harness is the same
 * process. A `harness-ended` that names a harness process applies only to a record whose harness process is
 * that one, whichever waiter it names, so one that arrives after the session was armed for another
 * process leaves the record as it is. One that names none, as a receiver that cannot read its
 * harness's start time writes it, applies only to a record that names none either and whose waiter
 * is the one it names, so one from a receiver a newer one retired leaves the newer one's record as
 * it is. With no record, an arming starts one for its session, out of a turn, and a `harness-ended`
 * one holding the harness it names and no waiter; a renewal and a waiter's end start none, and the
 * answer is then undefined.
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
 *   replaces?: import('./ids.mjs').BoardId }} event times in milliseconds since the epoch; `until`
 *   is needed by `waiter-armed`, `renewed` and `heartbeat`; `waiter` is the waiter the event speaks
 *   for, needed by a `harness-ended` that names no `harness`; `replaces`, read by `waiter-armed`
 *   alone, is the waiter the arming found, as `armedReceiver` answered before it; `session` is needed
 *   by every kind but `heartbeat`; `harnessLives` (`alive`, `gone` or `unknown`, for the record's
 *   harness process) by `heartbeat` alone
 * @returns {MemberRecord | undefined} undefined only for a renewal or a waiter's end with no record
 * @throws {BoardRefusal} `bad-record` for a kind not named here, a session that is not a
 *   `SessionId` (`HEARTBEAT_SESSION` is not one), a waiter or a replaced receiver that is not a
 *   `BoardId`, a time the kind needs that is not a whole number above 0, a harness that is not a
 *   host, a process id above 0 and a start time, a harness check that is not one of its three
 *   answers, or a `harness-ended` that names neither a harness nor a waiter
 */
export function applyBaseline(record, event) {
  return applied(record, event, BASELINE);
}

/**
 * The record once a layer event is applied: `turn-started` (a turn starts at `at`), `in-turn` (an
 * event within a turn renews its claim) or `turn-ended` (the turn ends at `at`). A turn's start
 * and an event within a turn each keep the start of a turn whose claim is live at `at`, and start
 * a turn at `at` where the record is out of one or its claim has lapsed. A turn's claim lapses
 * `turnLease` after its last event. An event of a session other than the record's leaves the record
 * as it is. With no record, the event starts one for its session. A turn's start and an event within
 * a turn read the harness process the event names as the turn's (`turnHarness`), and a turn's end
 * drops it, ending only a turn of the process it names, where both are known; no layer event reads a waiter, or changes the record's own harness process. An
 * event earlier than the layer's last change leaves the record as it is; one that changes it makes
 * `at` that last change.
 *
 * @param {MemberRecord | undefined} record
 * @param {{ kind: 'turn-started' | 'in-turn', session: import('./session-id.mjs').SessionId, at: number, turnLease: number, harness?: HarnessProcess }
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
  if (!kind.admits(record, given) || (record !== undefined && leavesTheRecord(record, given, kind))) return record;
  const base = record?.session === given.session ? record : startedRecord(given, kind);
  if (base === undefined) return undefined;
  return recordOf(kind.change(base, given));
}

function startedRecord(given, { starts }) {
  const fields = starts(given);
  return fields === undefined ? undefined : { session: given.session, ...fields, turn: 'out' };
}

function kindOf({ name, kinds }, kind) {
  if (typeof kind !== 'string' || !Object.hasOwn(kinds, kind)) {
    throw new BoardRefusal('bad-record', `${name} takes ${listed(Object.keys(kinds))}, not the event ${JSON.stringify(kind) ?? 'nothing'}`);
  }
  return kinds[kind];
}

/**
 * The values the event's kind reads: its session and, where the kind reads them, its waiter and the
 * receiver it replaces, checked and as text; its harness process, where the kind reads one and the
 * event names one, checked; and the times the kind needs, checked. An event lacking what its kind
 * needs (`NEEDS`) is refused.
 */
function givenOf(event, { times, reads, needs, session }) {
  const timesGiven = Object.fromEntries(Object.keys(times).map((name) => [name, event[name]]));
  const idRead = (name) => (reads.includes(name) && event[name] !== undefined ? requireBoardId(event[name]).toString() : undefined);
  const given = {
    session: session ?? requireSessionId(event.session).toString(),
    waiter: idRead('waiter'),
    replaces: idRead('replaces'),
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
  return { ...record, waiter, until: timeText(until), waiterSince: timeText(at), renewedAt: timeText(at), waiterEnded: undefined, harness, ended };
}

function withLeaseRenewed(record, { at, until }) {
  return { ...record, until: timeText(until), waiterSince: attachedSince(record, at), renewedAt: timeText(at) };
}

function withHarnessEnded(record, { at, harness }) {
  return { ...record, harness, ended: timeText(at) };
}

function withWaiterEnded(record, { at }) {
  return { ...record, until: undefined, waiterSince: undefined, renewedAt: undefined, waiterEnded: earliest(record.until, timeText(at)) };
}

/**
 * A turn's start and an event within a turn both claim the turn from `at`. Where the record holds a
 * turn whose claim is live at `at`, the member has been working since that turn began, so its start
 * is kept: Claude Code runs its prompt event again inside a busy turn when a wake lands there, and
 * agy runs its turn's start before every model call. A turn whose claim lapsed has been read as
 * over, so the event starts a turn from `at`.
 */
function withTurnClaimed(record, { at, turnLease, harness }) {
  const turnSince = isInLiveTurnOf(record, at, harness) ? record.turnSince : timeText(at);
  return { ...record, turn: 'in', turnSince, turnUntil: leaseUntil(at, turnLease), turnHarness: harness, layerChangedAt: timeText(at) };
}

/** Whether the record holds a live turn that `harness` claims as well: one of the same process, or where either is unknown. */
function isInLiveTurnOf(record, at, harness) {
  return record.turn === 'in' && isLive(record.turnUntil, at) && mayBeSameProcess(harness, record.turnHarness);
}

function withTurnEnded(record, { at }) {
  return { ...record, turn: 'out', turnSince: timeText(at), turnUntil: undefined, turnHarness: undefined, layerChangedAt: timeText(at) };
}

/** When the waiter renewed at `at` was attached: kept while its lease is live, `at` where it had lapsed. */
function attachedSince(record, at) {
  return isLive(record.until, at) ? record.waiterSince : timeText(at);
}

function earliest(...times) {
  const known = times.filter((time) => time !== undefined);
  return known.length === 0 ? undefined : known.reduce((earlier, time) => (msOfTime(time) < msOfTime(earlier) ? time : earlier));
}
