import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { stoppedInEveryThread } from './support/values/process-states.mjs';

test('a process is stopped where every one of its threads is', () => {
  assert.equal(stoppedInEveryThread(['T', 'Tl', 'T+']), true);
});

test('a process whose first thread is stopped and another still runs or sleeps is not stopped', () => {
  for (const other of ['R', 'S', 'Sl', 'D']) assert.equal(stoppedInEveryThread(['T', other]), false, other);
});

test('a process with no state reported, as one that has ended, is not stopped', () => {
  assert.equal(stoppedInEveryThread([]), false);
});
