import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { BoardRefusal } from '../src/refusal.mjs';
import { DEFAULT_LEASES, timingOf } from '../src/timing.mjs';
import { virtualClock } from './support/values/clock.mjs';

const refusedAs = (code) => (error) => error instanceof BoardRefusal && error.code === code;

test('timing holds the clock it is given and every lease at its default where none is set', () => {
  const clock = virtualClock();
  const timing = timingOf(undefined, clock);
  assert.equal(timing.clock, clock);
  assert.deepEqual(timing.leases, { forwarder: 10_000, idle: 300_000, presence: 30_000, redelivery: 30_000, connection: 60_000, staleWrite: 60_000, send: 10_000, harnessEnd: 1_000, turn: 600_000, undeliverable: 300_000 });
  assert.ok(Object.isFrozen(timing) && Object.isFrozen(timing.leases));
});

test('a lease that is set takes its length, and the others stay at their defaults', () => {
  const { leases } = timingOf({ forwarder: 300, presence: 1 }, virtualClock());
  assert.deepEqual(leases, { ...DEFAULT_LEASES, forwarder: 300, presence: 1 });
});

for (const [name, settings] of Object.entries({
  'a length of 0': { forwarder: 0 },
  'a negative length': { presence: -1 },
  'a length with a fraction of a millisecond': { forwarder: 1.5 },
  'a length that is text': { staleWrite: '60s' },
  'a lease it does not have': { patience: 5 },
})) {
  test(`${name} is refused as bad-config`, () => {
    assert.throws(() => timingOf(settings, virtualClock()), refusedAs('bad-config'));
  });
}
