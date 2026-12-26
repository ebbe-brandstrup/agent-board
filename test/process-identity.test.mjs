import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { harnessProcessOf, isSameProcess, mayBeSameProcess } from '../src/process-identity.mjs';
import { BoardRefusal } from '../src/refusal.mjs';

const processOf = (pid, startedAt = '1798059838.207102', host = 'a-host') => ({ host, pid, startedAt });

test('two harness processes are the same where host, process id and start time are all the same', () => {
  assert.equal(isSameProcess(processOf(41), processOf(41)), true);
  for (const another of [processOf(42), processOf(41, '1798059999.000001'), processOf(41, undefined, 'another-host'), undefined]) assert.equal(isSameProcess(processOf(41), another), false);
  assert.equal(isSameProcess(undefined, undefined), false);
});

test('two harness processes may be the same where they are, or where either is unknown', () => {
  assert.deepEqual([mayBeSameProcess(processOf(41), processOf(41)), mayBeSameProcess(undefined, processOf(41)), mayBeSameProcess(processOf(41), undefined), mayBeSameProcess(processOf(41), processOf(42))], [true, true, true, false]);
});

test('a harness process is a host, a process id above 0 and a start time, frozen, and anything else is refused as bad-record', () => {
  assert.ok(Object.isFrozen(harnessProcessOf(processOf(41))));
  for (const value of [processOf(0), processOf('41'), { host: 'a-host', pid: 41 }, { ...processOf(41), extra: 1 }, null]) {
    assert.throws(() => harnessProcessOf(value), (error) => error instanceof BoardRefusal && error.code === 'bad-record', JSON.stringify(value));
  }
});
