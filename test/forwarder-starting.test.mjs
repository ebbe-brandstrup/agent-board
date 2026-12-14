import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { forwarderArgs, LOOK_MS, mayStartOn, nextLook, outcomeOfStart, STARTED_WATCH_MS, whetherToStart } from '../src/local/forwarder-starting.mjs';
import { forwarderRecord, leaseSlice } from '../src/forwarder/liveness.mjs';
import { msOfTime } from '../src/time-forms.mjs';

const NOW = msOfTime('2026-12-08T10:00:00.000Z');
const LEASE = 4000;
const SLICE = leaseSlice(LEASE);
const live = (pid) => forwarderRecord(`held-by-${pid}`, NOW, LEASE, pid);

test('a live lease answers that the board has a forwarder, and nothing is started, even within the slice after a failed start', () => {
  for (const failedAt of [undefined, NOW, NOW - SLICE]) {
    assert.equal(whetherToStart({ live: [live('7')], failedAt, now: NOW, lease: LEASE }), 'live', String(failedAt));
  }
});

test('with no live lease a forwarder is started, unless a start failed within one slice of the forwarder lease, and once that slice has passed it is started again', () => {
  const asked = (failedAt) => whetherToStart({ live: [], failedAt, now: NOW, lease: LEASE });
  assert.deepEqual([asked(undefined), asked(NOW), asked(NOW - SLICE + 1), asked(NOW - SLICE), asked(NOW - 10 * SLICE)], ['start', 'waiting', 'waiting', 'start', 'start']);
});

test('a forwarder may be started on a board folder the running user owns, or one not there yet for it to make, and never on one another user owns', () => {
  assert.deepEqual([501, undefined, 0].map((owner) => mayStartOn({ owner, user: 501 })), [true, true, false]);
});

test('a started forwarder watches every STARTED_WATCH_MS and ends after the idle lease the board gives', () => {
  assert.equal(STARTED_WATCH_MS, 200);
  for (const idle of [9000, 1234]) assert.deepEqual(forwarderArgs({ idle }), ['forward', '--watch', '200', '--idle', String(idle)]);
});

test('the starter looks at the lease again every LOOK_MS after a start, the last wait cut short at one forwarder lease, and then gives up', () => {
  const look = (now) => nextLook({ live: [], ended: false, startedAt: NOW, now, lease: LEASE });
  assert.deepEqual([look(NOW), look(NOW + LEASE - LOOK_MS), look(NOW + LEASE - 5), look(NOW + LEASE), look(NOW + LEASE + 1)], [LOOK_MS, LOOK_MS, 5, undefined, undefined]);
});

test('the starter stops looking once a lease is live or the forwarder it started has ended, whatever time is left', () => {
  assert.equal(nextLook({ live: [live('7')], ended: false, startedAt: NOW, now: NOW, lease: LEASE }), undefined);
  assert.equal(nextLook({ live: [], ended: true, startedAt: NOW, now: NOW, lease: LEASE }), undefined);
});

test("a started forwarder that holds the lease has its output kept as the board's output file, and the starter answers that a forwarder runs", () => {
  assert.deepEqual(outcomeOfStart({ live: [live('7')], pid: 7 }), { end: false, output: 'keep' });
  assert.deepEqual(outcomeOfStart({ live: [live('8'), live('7')], pid: 7 }), { end: false, output: 'keep' });
});

test("a started forwarder that lost the lease to another's has its output removed, so the winner's is not replaced, and the starter answers that a forwarder runs", () => {
  assert.deepEqual(outcomeOfStart({ live: [live('8')], pid: 7 }), { end: false, output: 'remove' });
});

test('a started forwarder that leaves no live lease is ended, its output kept to say why, and the starter answers that none could be had', () => {
  assert.deepEqual(outcomeOfStart({ live: [], pid: 7 }), { end: true, output: 'keep' });
});
