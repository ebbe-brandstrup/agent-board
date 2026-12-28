import { applyBaseline, applyLayer } from './member-events.mjs';
import { armedReceiverOf, parseMemberRecord } from './member-record.mjs';
import { hasLeft, presenceOf, stateOf } from './member-state.mjs';
import { meaningOfState } from './records.mjs';
import { BoardRefusal } from './refusal.mjs';

/**
 * @typedef {import('./member-record.mjs').MemberRecord} MemberRecord
 * @typedef {(recorded: import('./process-identity.mjs').HarnessProcess | undefined) => Promise<'alive' | 'gone' | 'unknown'>} HarnessCheck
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
 *   write's record; which events then leave it as it is, `member-events.mjs` says. A change resolves
 *   only once its write has landed or been left out, and a write lands only on the record it was made
 *   on, which is what orders the record's events.
 */

/**
 * A member's record and state, the same on every board, over that board's store of records.
 *
 * - `recordBaseline(member, event)` and `recordLayer(member, event)` resolve to the record once the
 *   event is applied to it (`applyBaseline`, `applyLayer`), or undefined where a renewal or a
 *   waiter's end found no record, refusing `bad-record` for an event those refuse and `not-granted`
 *   as the store does. An arming (`waiter-armed`) is let in or left out by the record its write
 *   commits on, so the store's compare-and-set decides which receiver is the member's.
 * - `armedReceiver(member)` resolves to the member's own record's waiter (`armedReceiverOf`), read
 *   by `readOwn`, so a read after an arming sees that arming or a later one; undefined where the
 *   record holds none or there is none the store reads as the member's, refusing as `readOwn`
 *   does.
 * - `memberState(member)` resolves to `{ state, since, means }` at the clock's now, with the recorded
 *   harness process checked through `harnessLives` (`stateOf`); `since` is absent where it is unknown,
 *   and `means` is what the state means (`meaningOfState`).
 * - `present(member)` resolves to `{ present, receiver?, session?, harness? }`, all read from one
 *   record: whether that state is `working` or `listening`, the record's waiter, the session the
 *   record is about and the harness process it names, each absent where the record holds none.
 * - `ownPresence(member)` resolves as `present` does, read by `readOwn`, so it sees the member's
 *   last write, refusing as `readOwn` does; and with `left: true` where the session the record is about has left (`hasLeft`).
 * - `heartbeat(member, ttl)` applies a `heartbeat` event, with the record's harness process checked.
 *   Its lease lasts `ttl` milliseconds from the moment it is made on the record it is written to, so
 *   one made again, or by a process that was paused, gives no lease of an earlier moment. It resolves
 *   to the presence the record written gives at that moment (`presenceOf`), read with the same check
 *   the event was decided by: `{ present: true, until }`, or `{ present: false }` for a lease of no
 *   length.
 *
 * @param {MemberRecordStore} store
 * @param {{ clock: import('./system-clock.mjs').Clock, harnessLives: HarnessCheck, leases: { presence: number, turn: number } }} reading the
 *   clock the state is read at and a heartbeat stamped with, how a recorded harness process is
 *   checked, and the board's leases
 */
export function memberRecordOperations(store, { clock, harnessLives, leases }) {
  const readingOf = async (record, now) => ({ now, harnessLives: await harnessLives(record?.harness) });
  const presenceIn = async (record) => {
    const { present } = presenceOf(record, await readingOf(record, clock.now()));
    return withoutAbsent({ present, receiver: armedReceiverOf(record), session: record?.session, harness: record?.harness });
  };
  const ownPresenceIn = async (record) => {
    const left = hasLeft(record, { now: clock.now(), leases });
    return { ...await presenceIn(record), ...(left ? { left } : {}) };
  };
  const stateNow = async (member) => {
    const record = await store.read(member);
    return stateOf(record, await readingOf(record, clock.now()));
  };
  return {
    recordBaseline: (member, event) => store.change(member, (record) => applyBaseline(record, event)),
    recordLayer: (member, event) => store.change(member, (record) => applyLayer(record, event)),
    armedReceiver: async (member) => armedReceiverOf(await store.readOwn(member)),
    memberState: async (member) => {
      const { state, since } = await stateNow(member);
      return { state, ...(since === undefined ? {} : { since }), means: meaningOfState(state) };
    },
    present: async (member) => presenceIn(await store.read(member)),
    ownPresence: async (member) => ownPresenceIn(await store.readOwn(member)),
    heartbeat: async (member, ttl) => {
      let seen;
      const written = await store.change(member, async (record) => {
        const at = clock.now();
        seen = { record, reading: await readingOf(record, at) };
        return applyBaseline(record, { kind: 'heartbeat', at, until: at + ttl, harnessLives: seen.reading.harnessLives });
      });
      return presenceOf(written, written === seen.record ? seen.reading : await readingOf(written, seen.reading.now));
    },
  };
}

function withoutAbsent(answer) {
  return Object.fromEntries(Object.entries(answer).filter(([, value]) => value !== undefined));
}

/**
 * A member's record as a board holds it, where a record that does not parse is read as none.
 *
 * @param {string | undefined} text the record's text, undefined where the board holds none
 * @returns {MemberRecord | undefined}
 */
export function memberRecordOrNone(text) {
  return memberRecordAsRead(text).record;
}

/**
 * A member's record as a board holds it, or why what is held is no record, for a reader that says
 * damage rather than only reading past it.
 *
 * @param {string | undefined} text the record's text, undefined where the board holds none
 * @returns {{ record: MemberRecord | undefined } | { unreadable: string }} the record, undefined
 *   where none is held; or why the text does not parse
 */
export function memberRecordAsRead(text) {
  if (text === undefined) return { record: undefined };
  try {
    return { record: parseMemberRecord(text) };
  } catch (error) {
    if (error instanceof BoardRefusal) return { unreadable: error.message };
    throw error;
  }
}
