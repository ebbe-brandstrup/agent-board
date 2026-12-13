import { applyBaseline, applyLayer, readsTheArmedReceiver } from './member-events.mjs';
import { parseMemberRecord } from './member-record.mjs';
import { presenceOf, stateOf } from './member-state.mjs';
import { BoardRefusal } from './refusal.mjs';

/**
 * @typedef {import('./member-record.mjs').MemberRecord} MemberRecord
 * @typedef {(recorded: import('./member-record.mjs').HarnessProcess | undefined) => Promise<'alive' | 'gone' | 'unknown'>} HarnessCheck
 * @typedef {object} MemberRecordStore a board's members' records
 * @property {(member: import('./member-id.mjs').MemberId) => Promise<MemberRecord | undefined>} read
 *   the member's record, undefined where it has none, or none that parses, or none the board takes
 *   as the member's own
 * @property {(member: import('./member-id.mjs').MemberId, change: (record: MemberRecord | undefined) => MemberRecord | undefined | Promise<MemberRecord | undefined>) => Promise<MemberRecord | undefined>} change
 *   writes `change` of the record as it is at the write, made again on the record as it then is
 *   where another write came between, and resolves to the record written; where `change` gives
 *   undefined, as it does for an event left out where there is no record, writes nothing and
 *   resolves to undefined. Where `change` gives back the record it was given, a store may leave the
 *   record unwritten where its read is known to be the latest; refuses `not-granted`
 *   for a caller that is not the member, and whatever `change` throws, writing nothing. Where the
 *   answer to a write is lost and another write followed it, a store may apply `change` again to
 *   that write's record. An event other than an arming that is earlier than the last change of its
 *   layer of that record leaves it as it is, and an arming, a renewal and a waiter's end apply only
 *   for the receiver the board then holds armed (`member-events.mjs`), so the retry does not undo a
 *   newer event.
 */

/**
 * A member's record and state, the same on every board, over that board's store of records.
 *
 * - `recordBaseline(member, event)` and `recordLayer(member, event)` resolve to the record once the
 *   event is applied to it (`applyBaseline`, `applyLayer`), or undefined where an arming, a renewal
 *   or a waiter's end that is not let in found no record, refusing `bad-record` for an event those
 *   refuse and `not-granted` as the store does. An event whose kind reads the armed receiver
 *   (`readsTheArmedReceiver`) is given the one `armedReceiver` answers when the change is made, in
 *   place of any it names. The store's compare-and-set covers the record alone, so an arming made
 *   between that read and the commit is not seen by the change.
 * - `memberRecord(member)` resolves to the record, or undefined.
 * - `memberState(member)` resolves to `{ state, since }` at the clock's now, with the recorded harness
 *   process checked through `harnessLives` (`stateOf`); `since` is absent where it is unknown.
 * - `present(member)` resolves to whether that state is `working` or `listening`.
 * - `heartbeat(member, ttl)` applies a `heartbeat` event whose lease lasts `ttl` milliseconds from
 *   now, with the record's harness process checked, and resolves to the presence the record written
 *   gives at that moment (`presenceOf`), read with the same check the event was decided by:
 *   `{ present: true, until }`, or `{ present: false }` for a lease of no length.
 *
 * @param {MemberRecordStore} store
 * @param {{ clock: import('./system-clock.mjs').Clock, harnessLives: HarnessCheck,
 *   armedReceiver: (member: import('./member-id.mjs').MemberId) => Promise<import('./ids.mjs').BoardId | undefined> }} reading
 *   the clock the state is read at and a heartbeat stamped with, how a recorded harness process is
 *   checked, and the receiver the board holds armed for a member
 */
export function memberRecordOperations(store, { clock, harnessLives, armedReceiver }) {
  const withTheArmedReceiver = async (member, event) => (readsTheArmedReceiver(event) ? { ...event, armedReceiver: await armedReceiver(member) } : event);
  const readingOf = async (record, now) => ({ now, harnessLives: await harnessLives(record?.harness) });
  const stateNow = async (member) => {
    const record = await store.read(member);
    return stateOf(record, await readingOf(record, clock.now()));
  };
  return {
    recordBaseline: (member, event) => store.change(member, async (record) => applyBaseline(record, await withTheArmedReceiver(member, event))),
    recordLayer: (member, event) => store.change(member, (record) => applyLayer(record, event)),
    memberRecord: (member) => store.read(member),
    memberState: async (member) => {
      const { state, since } = await stateNow(member);
      return since === undefined ? { state } : { state, since };
    },
    present: async (member) => {
      const record = await store.read(member);
      return presenceOf(record, await readingOf(record, clock.now())).present;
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
