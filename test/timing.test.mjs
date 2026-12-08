import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BoardRefusal } from '../src/refusal.mjs';
import { DEFAULT_LEASES, timingOf } from '../src/timing.mjs';
import { virtualClock } from './clock.mjs';

const refusedAs = (code) => (error) => error instanceof BoardRefusal && error.code === code;

test('timing holds the clock it is given and every lease at its default where none is set', () => {
  const clock = virtualClock();
  const timing = timingOf(undefined, clock);
  assert.equal(timing.clock, clock);
  assert.deepEqual(timing.leases, DEFAULT_LEASES);
  assert.deepEqual(Object.keys(timing.leases).sort(), ['connection', 'forwarder', 'presence', 'redelivery', 'send', 'staleWrite']);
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
