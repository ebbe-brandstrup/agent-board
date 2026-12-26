import { BoardId } from '../../../src/ids.mjs';
import { ASKS } from '../../../src/forwarder/requests.mjs';
import { isLive, leaseUntil } from '../../../src/lease.mjs';
import { MemberId } from '../../../src/member-id.mjs';
import { BoardRefusal } from '../../../src/refusal.mjs';
import { systemClock } from '../../../src/system-clock.mjs';
import { timingOf } from '../../../src/timing.mjs';
import { virtualClock } from './clock.mjs';

export const closed = () => new BoardRefusal('no-board', 'the connection to the board closed');
export const FORWARDER_LEASE = 10_000;
export const REACH_WITHIN = 60_000;
/** How far each look of a slow forwarder moves the clock: a forwarder that takes an hour is looked at a few hundred times, not a hundred thousand. */
export const SLOW_FORWARDER_STEP = FORWARDER_LEASE / 2;
export const builder = MemberId.parse('run/builder');
export const critic = MemberId.parse('run/critic');
export const request = Object.freeze({ kind: 'post', to: critic, text: 'hello', replyTo: undefined });
/** The id each case posts under. The post heads its own thread, so what the board holds for it names this id as its thread. */
export const asked = Object.freeze({ message: BoardId.parse('01JDQ0000000000000000000P1') });
export const sentBy = (from, fields = request) => ({ from, to: fields.to, text: fields.text, replyTo: fields.replyTo, thread: asked.message });

/**
 * A submission door whose store answers from `answers`: `held` and `refusal` as the forwarder
 * leaves them, or a failure once the request is written. It counts what was written. Its forwarder
 * is live while its lease is, which `renew()` extends from the clock, as a forwarder's progress does.
 */
export function doorAnswering({ held = async () => undefined, refusal = async () => undefined, live = true, clock = virtualClock() } = {}) {
  const writes = [];
  let until = live ? leaseUntil(clock.now(), FORWARDER_LEASE) : undefined;
  const door = {
    held: async () => (writes.length === 0 ? undefined : held()),
    refusal: async (name) => refusal(name),
    hasForwarder: async () => isLive(until, clock.now()),
    write: async (name) => {
      writes.push(name);
      return { remove: async () => {} };
    },
  };
  return { door, writes, clock, renew: () => { until = leaseUntil(clock.now(), FORWARDER_LEASE); } };
}

/** The opened board's timing a submission paces itself on: the case's clock, the forwarder lease, and a command's deadline where given. */
const timingWith = (clock, deadline) => timingOf({ forwarder: FORWARDER_LEASE }, clock, { deadline });
export const posting = (clock, from = builder, deadline = undefined) => ({ timing: timingWith(clock, deadline), from, reachWithin: REACH_WITHIN });
export const reading = (clock, deadline = undefined) => ({ timing: timingWith(clock, deadline), reachWithin: REACH_WITHIN });

/** What a read asks the board to record, of a message and in an attempt made anew. */
export const readAsked = () => ({ message: BoardId.fresh(systemClock), fact: ASKS.read, attempt: BoardId.fresh(systemClock) });
