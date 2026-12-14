import { applyBaseline, applyLayer } from './member-events.mjs';
import { armedReceiverOf, parseMemberRecord } from './member-record.mjs';
import { presenceOf, stateOf } from './member-state.mjs';
import { BoardRefusal } from './refusal.mjs';

/**
 * @typedef {import('./member-record.mjs').MemberRecord} MemberRecord
 * @typedef {(recorded: import('./member-record.mjs').HarnessProcess | undefined) => Promise<'alive' | 'gone' | 'unknown'>} HarnessCheck
 * @typedef {object} MemberRecordStore a board's members' records
 * @property {(member: import('./member-id.mjs').MemberId) => Promise<MemberRecord | undefined>} read
 *   the member's record, undefined where it has none, or none that parses, or none the board takes
 *   as the member's own
 * @property {(member: import('./member-id.mjs').MemberId) => Promise<MemberRecord | undefined>} readOwn
 *   the caller's own record as `read` reads it, as it stands after every write that completed before
 *   the read; a store may refuse `not-granted` for a caller that is not the member
 * @property {(member: import('./member-id.mjs').MemberId, change: (record: MemberRecord | undefined) => MemberRecord | undefined | Promise<MemberRecord | undefined>) => Promise<MemberRecord | undefined>} change
 *   writes `change` of the record as it is at the write, made again on the record as it then is
 *   where another write came between, and resolves to the record written; where `change` gives
 *   undefined, as it does for an event left out where there is no record, writes nothing and
 *   resolves to undefined. Where `change` gives back the record it was given, a store may leave the
 *   record unwritten where its read is known to be the latest. It refuses `not-granted` for a
 *   caller that is not the member, and whatever `change` throws, writing nothing. Where the answer
 *   to a write is lost and another write followed it, a store may apply `change` again to that
 *   write's record. An event other than an arming that is earlier than the last change of its layer
 *   of that record leaves it as it is, an arming applies only in place of the waiter it found or
 *   where there is none, and a renewal and a waiter's end only to the record whose waiter they name
 *   (`member-events.mjs`), so the retry does not undo a newer event.
 */

/**
 * A member's record and state, the same on every board, over that board's store of records.
 *
 * - `recordBaseline(member, event)` and `recordLayer(member, event)` resolve to the record once the
 *   event is applied to it (`applyBaseline`, `applyLayer`), or undefined where a renewal or a
 *   waiter's end found no record, refusing `bad-record` for an event those refuse and `not-granted`
 *   as the store does. An arming (`waiter-armed`) is let in or left out by the record its write
 *   commits on, so the store's compare-and-set decides which receiver is the member's.
 * - `memberRecord(member)` resolves to the record, or undefined.
 * - `armedReceiver(member)` resolves to the member's own record's waiter (`armedReceiverOf`), read
 *   by `readOwn`, so a read after an arming sees that arming or a later one; undefined where the
 *   record holds none or there is none the store reads as the member's, refusing as `readOwn`
 *   does.
 * - `memberState(member)` resolves to `{ state, since }` at the clock's now, with the recorded harness
 *   process checked through `harnessLives` (`stateOf`); `since` is absent where it is unknown.
 * - `present(member)` resolves to `{ present, receiver? }`, both read from one record: whether that
 *   state is `working` or `listening`, and the record's waiter, absent where it holds none.
 * - `heartbeat(member, ttl)` applies a `heartbeat` event whose lease lasts `ttl` milliseconds from
 *   now, with the record's harness process checked, and resolves to the presence the record written
 *   gives at that moment (`presenceOf`), read with the same check the event was decided by:
 *   `{ present: true, until }`, or `{ present: false }` for a lease of no length.
 *
 * @param {MemberRecordStore} store
 * @param {{ clock: import('./system-clock.mjs').Clock, harnessLives: HarnessCheck }} reading the
 *   clock the state is read at and a heartbeat stamped with, and how a recorded harness process is
 *   checked
 */
export function memberRecordOperations(store, { clock, harnessLives }) {
  const readingOf = async (record, now) => ({ now, harnessLives: await harnessLives(record?.harness) });
  const stateNow = async (member) => {
    const record = await store.read(member);
    return stateOf(record, await readingOf(record, clock.now()));
  };
  return {
    recordBaseline: (member, event) => store.change(member, (record) => applyBaseline(record, event)),
    recordLayer: (member, event) => store.change(member, (record) => applyLayer(record, event)),
    memberRecord: (member) => store.read(member),
    armedReceiver: async (member) => armedReceiverOf(await store.readOwn(member)),
    memberState: async (member) => {
      const { state, since } = await stateNow(member);
      return since === undefined ? { state } : { state, since };
    },
    present: async (member) => {
      const record = await store.read(member);
      const { present } = presenceOf(record, await readingOf(record, clock.now()));
      const receiver = armedReceiverOf(record);
      return receiver === undefined ? { present } : { present, receiver };
    },
    heartbeat: async (member, ttl) => {
      const at = clock.now();
      let seen;
      const written = await store.change(member, async (record) => {
        seen = { record, reading: await readingOf(record, at) };
        return applyBaseline(record, { kind: 'heartbeat', at, until: at + ttl, harnessLives: seen.reading.harnessLives });
      });
      return presenceOf(written, written === seen.record ? seen.reading : await readingOf(written, at));
    },
  };
}

/**
 * A member's record as a board holds it, where a record that does not parse is read as none.
 *
 * @param {string | undefined} text the record's text, undefined where the board holds none
 * @returns {MemberRecord | undefined}
 */
export function memberRecordOrNone(text) {
  if (text === undefined) return undefined;
  try {
    return parseMemberRecord(text);
  } catch (error) {
    if (error instanceof BoardRefusal) return undefined;
    throw error;
  }
}
