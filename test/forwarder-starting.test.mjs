import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { answerAfterStart, failureAsTold, forwarderArgs, LOOK_MS, mayStartOn, nextLook, outcomeOfStart, recentFailure, STARTED_WATCH_MS, whetherToStart } from '../src/local/forwarder-starting.mjs';
import { forwarderRecord, leaseSlice, releasedRecord } from '../src/forwarder/liveness.mjs';
import { msOfTime } from '../src/time-forms.mjs';
import { BoardRefusal } from '../src/refusal.mjs';

const NOW = msOfTime('2026-12-08T10:00:00.000Z');
const LEASE = 4000;
const SLICE = leaseSlice(LEASE);
const live = (pid) => forwarderRecord(`held-by-${pid}`, NOW, LEASE, pid);

test("what a failure that ended a forwarder is told as carries no words of the failure's own but SQLite's for its result code", () => {
  const sqliteFailure = Object.assign(new Error('SECRET in the message'), { code: 'ERR_SQLITE_ERROR', errcode: 26, errstr: 'file is not a database' });
  const told = [sqliteFailure, new BoardRefusal('bad-record', 'SECRET in a refusal'), new TypeError('SECRET in a fault')].map(failureAsTold);
  assert.deepEqual(told, ['the board\'s record answered "file is not a database"', 'the forwarder was refused bad-record', 'the forwarder met a fault of its own']);
});

test("a failure that ended the board's last forwarder is told for one forwarder lease from its end, and not once a lease has passed, nor for a lease let go without one or never let go", () => {
  const endedAt = (at, failed) => releasedRecord(live('7'), at, failed);
  const told = (lease) => recentFailure({ lease, now: NOW, length: LEASE });
  assert.deepEqual([told(endedAt(NOW, 'damaged')), told(endedAt(NOW - LEASE + 1, 'damaged')), told(endedAt(NOW - LEASE, 'damaged'))], ['damaged', 'damaged', undefined]);
  assert.deepEqual([told(endedAt(NOW)), told({ ...live('7'), failed: 'damaged' }), told(undefined)], [undefined, undefined, undefined]);
});

test('a start that gave no forwarder answers the failure the lease records from one lease back, and otherwise that it gave none; a start that gave one answers so', () => {
  const failedAt = (at) => releasedRecord(live('7'), at, 'the record is damaged');
  const after = (started, lease) => answerAfterStart({ started, lease, now: NOW, length: LEASE });
  assert.deepEqual([after(false, failedAt(NOW)), after(false, failedAt(NOW - LEASE)), after(false, releasedRecord(live('7'), NOW)), after(false, undefined)],
    [{ failed: 'the record is damaged' }, { hasForwarder: false }, { hasForwarder: false }, { hasForwarder: false }]);
  assert.deepEqual([after(true, live('7')), after(true, failedAt(NOW))], [{ hasForwarder: true }, { hasForwarder: true }]);
});

test('a live lease answers that the board has a forwarder, and nothing is started, even within the slice after a failed start', () => {
  for (const failedAt of [undefined, NOW, NOW - SLICE]) {
    assert.equal(whetherToStart({ live: live('7'), failedAt, now: NOW, lease: LEASE }), 'live', String(failedAt));
  }
});

test('with no live lease a forwarder is started, unless a start failed within one slice of the forwarder lease, and once that slice has passed it is started again', () => {
  const asked = (failedAt) => whetherToStart({ live: undefined, failedAt, now: NOW, lease: LEASE });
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
  const look = (now) => nextLook({ live: undefined, ended: false, startedAt: NOW, now, lease: LEASE });
  assert.deepEqual([look(NOW), look(NOW + LEASE - LOOK_MS), look(NOW + LEASE - 5), look(NOW + LEASE), look(NOW + LEASE + 1)], [LOOK_MS, LOOK_MS, 5, undefined, undefined]);
});

test('the starter stops looking once a lease is live or the forwarder it started has ended, whatever time is left', () => {
  assert.equal(nextLook({ live: live('7'), ended: false, startedAt: NOW, now: NOW, lease: LEASE }), undefined);
  assert.equal(nextLook({ live: undefined, ended: true, startedAt: NOW, now: NOW, lease: LEASE }), undefined);
});

test("a started forwarder that holds the lease has its output kept as the board's output file, and the starter answers that a forwarder runs", () => {
  assert.deepEqual(outcomeOfStart({ live: live('7'), pid: 7 }), { hasForwarder: true, output: 'keep' });
});

test("a started forwarder that lost the lease to another's has its output removed, so the winner's is not replaced, and the starter answers that a forwarder runs", () => {
  assert.deepEqual(outcomeOfStart({ live: live('8'), pid: 7 }), { hasForwarder: true, output: 'remove' });
});

test('a start with no live lease after one forwarder lease is answered none, its output kept, to say why or what its forwarder went on to forward', () => {
  assert.deepEqual(outcomeOfStart({ live: undefined, pid: 7 }), { hasForwarder: false, output: 'keep' });
});
