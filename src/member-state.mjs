import { isLive } from './lease.mjs';
import { isTurnOfItsProcess } from './member-record.mjs';
import { MEANING_OF_ABSENCE } from './records.mjs';
import { meaningOfRetirement } from './retirement.mjs';
import { msOfTime } from './time-forms.mjs';

/**
 * A member's state, read from its record (`member-record.mjs`) at a moment, with what is known of
 * whether its harness process lives. The reading is pure: the moment and the harness check arrive
 * as values.
 *
 * @typedef {import('./member-record.mjs').MemberRecord} MemberRecord
 * @typedef {'working' | 'listening' | 'deaf' | 'offline'} MemberStateName
 */

const PRESENT = new Set(['working', 'listening']);

/**
 * A member's state at `now`, from its record and whether the recorded harness process lives.
 *
 * - `offline` where the harness ended or is `gone`: since it ended, or else since its last sign of life
 *   (`lastSignOfLife`), as an end nobody recorded came no earlier than that.
 * - `working` where a turn claim of the harness process the record is armed for has not lapsed
 *   (`isTurnOfItsProcess`): since the turn started.
 * - `listening` where a waiter is attached: since the later of the last turn's end, or its claim's
 *   lapse, and the waiter's attaching.
 * - `deaf` otherwise: since the later of its last sign of life and the last turn's end or lapse, and
 *   with no since where the record holds none of them, as for no record at all.
 *
 * A waiter is attached while its lease is live and its harness process is not known to have ended. A
 * waiter recorded as ended has no lease, so it is not attached whatever `now` is.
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
  return stateAnswer('deaf', latest(lastSignOfLife(record, now), lastTurnEnd(record)), false);
}

/**
 * Whether a member is present at `now`, working or listening, and until when: the later of its
 * waiter's lease and its turn claim, of those not lapsed, so with no event in between, and its
 * harness living, it stays present until that time.
 *
 * @param {MemberRecord | undefined} record
 * @param {{ now: number, harnessLives: 'alive' | 'gone' | 'unknown' }} reading as `stateOf` takes it
 * @returns {{ present: true, until: string } | { present: false }}
 */
export function presenceOf(record, reading) {
  if (!PRESENT.has(stateOf(record, reading).state)) return { present: false };
  const leases = [record.until, isInLiveTurn(record, reading.now) ? record.turnUntil : undefined].filter((until) => isLive(until, reading.now));
  return { present: true, until: latest(...leases) };
}

/**
 * Whether the session a record is about has left at `now`, so that another conversation of its harness process may serve
 * the member in its place. Between two receivers a session is in a turn, or about to begin one, and has not left.
 *
 * - One whose waiter is attached has not left.
 * - One whose waiter's lease lapsed with no end recorded has: a receiver records its own end, so this one was killed, as
 *   with the conversation it ran in, whatever turn the record still claims.
 * - One whose waiter ended, with no turn's end recorded since, is in the turn a receiver's end begins, or about to begin
 *   it, and has once a turn's lease has passed: that turn's start is on no record where the conversation was prompted while
 *   another served.
 * - Any other has once a presence lease has passed since its last turn's end, or since the claim of the turn it is in lapsed.
 *
 * @param {MemberRecord | undefined} record
 * @param {{ now: number, leases: { presence: number, turn: number } }} reading `now` in milliseconds since the epoch, and
 *   the board's leases
 * @returns {boolean} true too where there is no record
 */
export function hasLeft(record, { now, leases }) {
  if (record === undefined) return true;
  if (isLive(record.until, now)) return false;
  if (record.waiter !== undefined && record.waiterEnded === undefined) return true;
  const turnEnd = lastTurnEnd(record);
  const lastSeen = latest(record.waiterEnded, turnEnd);
  if (lastSeen === undefined) return true;
  return now >= msOfTime(lastSeen) + (lastSeen === turnEnd ? leases.presence : leases.turn);
}

/**
 * What a command prints of a member's presence.
 *
 * @param {{ present: boolean, until?: string }} presence
 * @returns {{ present: true, until?: string } | { present: false, means: string }} an absence with what
 *   it means for a message posted to the member (`MEANING_OF_ABSENCE`)
 */
export function answerOfPresence(presence) {
  return presence.present ? presence : { ...presence, means: MEANING_OF_ABSENCE };
}

/**
 * An answer about what a member is doing, as it is given of a member that may be retired. What the member's
 * session is doing is still given, as it can be running as its member is retired.
 *
 * @template T
 * @param {T} answer with what it means for a message posted to the member in `means`, if it says
 * @param {{ member: import('./member-id.mjs').MemberId, successor?: import('./member-id.mjs').MemberId }} retirement
 *   `successor` undefined for a member that is not retired
 * @returns {T | T & { retiredTo: import('./member-id.mjs').MemberId, means: string }} the answer as it is without
 *   a successor, and otherwise with the successor and what being retired means (`meaningOfRetirement`) in the
 *   place of any `means` it had
 */
export function withRetirement(answer, { member, successor }) {
  return successor === undefined ? answer : { ...answer, retiredTo: successor, means: meaningOfRetirement(member, successor) };
}

function isOffline(record, harnessLives) {
  return harnessLives === 'gone' || record.ended !== undefined;
}

function offlineSince(record, now) {
  return record.ended ?? lastSignOfLife(record, now);
}

/**
 * The last moment the record shows its member alive: the latest of its waiter's arming, last renewal
 * and end or lapse, its turn's start and its layer's last event. A state's since is never earlier, so a turn, a
 * waiter or a hand-over that outlasts the moment the member left in reach does not shorten the bound
 * a message's undeliverable fact counts from that since.
 */
function lastSignOfLife(record, now) {
  return latest(waiterEnd(record, now), record.waiterSince, record.renewedAt, record.turnSince, record.layerChangedAt);
}

/** When the waiter ended, or when its lease lapsed, where it has by `now`. */
function waiterEnd(record, now) {
  if (record.waiterEnded !== undefined) return record.waiterEnded;
  return isLive(record.until, now) ? undefined : record.until;
}

function isInLiveTurn(record, now) {
  return record.turn === 'in' && isLive(record.turnUntil, now) && isTurnOfItsProcess(record);
}

/**
 * The last turn's end: where its claim lapses for a turn still claimed, or when it ended. A turn of
 * another process than the record's ended, as far as this record is concerned, by the time its
 * waiter armed, so it gives no end of its own.
 */
function lastTurnEnd(record) {
  if (record.turn === 'in') return isTurnOfItsProcess(record) ? record.turnUntil : undefined;
  return record.turnSince;
}

function latest(...times) {
  const known = times.filter((time) => time !== undefined);
  return known.length === 0 ? undefined : known.reduce((later, time) => (msOfTime(time) > msOfTime(later) ? time : later));
}

function stateAnswer(state, since, waiterAttached) {
  return since === undefined ? { state, waiterAttached } : { state, since, waiterAttached };
}
