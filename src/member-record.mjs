import { BoardId } from './ids.mjs';
import { BoardRefusal } from './refusal.mjs';
import { requireRecordedSession } from './session-id.mjs';
import { harnessProcessOf, mayBeSameProcess } from './process-identity.mjs';
import { holding, kinded, parsedJson } from './shape.mjs';

const BASELINE_FIELDS = { session: 'text', waiter: 'text?', until: 'time?', waiterSince: 'time?', waiterEnded: 'time?', renewedAt: 'time?', harness: 'object?', ended: 'time?', layerChangedAt: 'time?' };
const RECORD = {
  key: 'turn',
  kinds: {
    in: { ...BASELINE_FIELDS, turnSince: 'time', turnUntil: 'time', turnHarness: 'object?' },
    out: { ...BASELINE_FIELDS, turnSince: 'time?' },
  },
};
const REFUSAL = { code: 'bad-record', what: "a member's record" };

/**
 * A member's record: the one current fact about whether its session can be reached, in two layers.
 * The baseline holds the session it is about, its waiter (the member's receiver), that waiter's lease
 * or, once the waiter ended, its end and no lease, the harness process the waiter serves and when
 * that process ended. The layer holds whether the session is in a turn, since when, when the turn
 * claim lapses unless renewed, the harness process that claimed it, where its door could read it, and when the last event that changed the layer happened
 * (`layerChangedAt`), which `member-events.mjs` orders the layer's events by. A record holds no
 * fields but these.
 *
 * A record is a value: frozen, and every record this module gives, from fields or from text, is one
 * `parseMemberRecord` takes. Times are text as `Date#toISOString` writes it.
 *
 * @typedef {import('./process-identity.mjs').HarnessProcess} HarnessProcess
 * @typedef {Readonly<{ session: string, waiter?: string, until?: string, waiterSince?: string,
 *   waiterEnded?: string, renewedAt?: string, harness?: HarnessProcess, ended?: string, layerChangedAt?: string }>} Baseline
 *   `session` is a session id's text, or `HEARTBEAT_SESSION` where `board heartbeat` keeps the
 *   record; `waiter` is the board id of the member's receiver, the one armed last, attached while
 *   its lease is live and kept once its lease ends; `until` when its lease lapses and `waiterSince`
 *   when it was last attached, where known; `renewedAt` when its lease was last taken, by its arming
 *   or a renewal, so the record shows the waiter alive then; `waiterEnded` when it stopped being attached for good,
 *   after which only an arming attaches a waiter again. A record holds a waiter's
 *   end or a lease, never both, so nothing that reads a lease takes an ended waiter for an attached
 *   one; `layerChangedAt` where an event changed the layer
 * @typedef {Baseline & Readonly<{ turn: 'in', turnSince: string, turnUntil: string, turnHarness?: HarnessProcess }>} InTurn
 *   `turnSince` is the turn's start, `turnUntil` when its claim lapses and `turnHarness` the process
 *   whose event claimed it
 * @typedef {Baseline & Readonly<{ turn: 'out', turnSince?: string }>} OutOfTurn `turnSince` is the
 *   last turn's end, where there was one
 * @typedef {InTurn | OutOfTurn} MemberRecord
 */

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

/**
 * A record from plain fields, as an event's change gives them.
 *
 * @param {object} plain
 * @returns {MemberRecord} frozen, its harness process a frozen copy
 * @throws {BoardRefusal} `bad-record` unless the fields are a record `parseMemberRecord` would take
 */
export function recordOf(plain) {
  const fields = kinded(plain, RECORD, REFUSAL);
  refuseHalfALease(fields);
  holding(REFUSAL, () => requireRecordedSession(fields.session));
  if (fields.waiter !== undefined) holding(REFUSAL, () => BoardId.parse(fields.waiter));
  const harness = fields.harness === undefined ? {} : { harness: harnessProcessOf(fields.harness) };
  const turnHarness = fields.turnHarness === undefined ? {} : { turnHarness: harnessProcessOf(fields.turnHarness) };
  return Object.freeze({ ...fields, ...harness, ...turnHarness });
}

/** A lease has an end (`until`), with or without when it was attached; a waiter that ended has its end alone. */
function refuseHalfALease({ waiter, waiterEnded, until, waiterSince }) {
  if (waiterEnded === undefined ? waiterSince === undefined || until !== undefined : waiter !== undefined && until === undefined && waiterSince === undefined) return;
  throw new BoardRefusal(REFUSAL.code, `${REFUSAL.what} holds a lease with the time it lapses, or a waiter with its end and no lease`);
}

/**
 * Whether the record's turn is its own harness process's: a turn is the process's that claimed it,
 * so one claimed by another process than the one the record is armed for is no turn of this
 * record's, as a turn a killed process left claimed once its session is taken up. Where either
 * process is unknown, because a door could not read it or no receiver named one, the turn is taken
 * as the record's, which errs toward `working` for no longer than the turn's claim.
 *
 * @param {MemberRecord} record
 * @returns {boolean}
 */
export function isTurnOfItsProcess(record) {
  return mayBeSameProcess(record.harness, record.turnHarness);
}

/**
 * @param {MemberRecord | undefined} record
 * @returns {BoardId | undefined} the member's armed receiver, the record's waiter, or undefined
 *   where the record holds none, or there is no record
 */
export function armedReceiverOf(record) {
  return record?.waiter === undefined ? undefined : BoardId.parse(record.waiter);
}
