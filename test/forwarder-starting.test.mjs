import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { answerAfterStart, failureAsTold, forwarderArgs, LOOK_MS, mayStartOn, nextLook, oneStartAtATime, recentFailure, refusalOfStart, STARTED_WATCH_MS, startDecision } from '../src/local/forwarder-starting.mjs';
import { forwarderRecord, leaseSlice, releasedRecord } from '../src/forwarder/liveness.mjs';
import { msOfTime } from '../src/time-forms.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { byTheDeadline } from '../src/local/board-waits.mjs';
import { boundedClock, otherWorkFirst } from './support/values/clock.mjs';

const NOW = msOfTime('2026-12-08T10:00:00.000Z');
const LEASE = 4000;
const SLICE = leaseSlice(LEASE);
const live = (pid) => forwarderRecord(`held-by-${pid}`, NOW, LEASE, pid);
const REFUSED = 'the forwarder was refused board-failed: EACCES';
const USER = 501;
const refusedAt = (at, owner = USER) => ({ text: '{"forwarding":"/b"}\n{"refused":"board-failed","why":"EACCES"}\n', at, owner });
const decided = ({ lease, output, failedAt }) => startDecision({ lease, output, failedAt, user: USER, now: NOW, length: LEASE });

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

test("a started forwarder's own refusal, the last line of its output, is told with its code and its reason", () => {
  const output = '{"forwarding":"/b"}\n{"refused":"board-failed","why":"EACCES: permission denied, open \'/b/forwarders/lease\'"}\n';
  assert.equal(refusalOfStart(output), "the forwarder was refused board-failed: EACCES: permission denied, open '/b/forwarders/lease'");
});

test("a started forwarder's output whose last line is no refusal, or a refusal because another forwarder runs, tells no refusal", () => {
  const outputs = ['', '{"forwarding":"/b"}\n{"stopped":"/b"}\n', '{"refused":"forwarder-running","why":"another forwarder runs"}\n', '{"refused":"board-failed","why":"x"}\nnode:internal/a trace of a crash\n', '{"refused":"board-failed"}\n', '["refused"]\n'];
  assert.deepEqual(outputs.map(refusalOfStart), outputs.map(() => undefined));
});

test("the board's output file, where it ends in a refusal and its forwarder ran as the asking user, is told for one forwarder lease from when it was written, after a failure the lease records", () => {
  const told = (lease, output) => recentFailure({ lease, output, user: USER, now: NOW, length: LEASE });
  assert.deepEqual([told(undefined, refusedAt(NOW)), told(undefined, refusedAt(NOW - LEASE + 1)), told(undefined, refusedAt(NOW - LEASE)), told(undefined, undefined), told(undefined, { text: '{"stopped":"/b"}\n', at: NOW, owner: USER })],
    [REFUSED, REFUSED, undefined, undefined, undefined]);
  assert.equal(told(undefined, refusedAt(NOW, USER + 1)), undefined, "another user's forwarder's words are not told");
  assert.equal(told(releasedRecord(live('7'), NOW, 'damaged'), refusedAt(NOW)), 'damaged');
  assert.deepEqual(answerAfterStart({ started: false, lease: undefined, output: refusedAt(NOW), user: USER, now: NOW, length: LEASE }), { failed: REFUSED });
  assert.deepEqual(answerAfterStart({ started: true, lease: live('7'), output: refusedAt(NOW), user: USER, now: NOW, length: LEASE }), { hasForwarder: true });
});

test('a live lease answers that the board has a forwarder, and nothing is started or told, whatever failure was seen lately and even within the slice after a failed start', () => {
  for (const failedAt of [undefined, NOW, NOW - SLICE]) {
    for (const output of [undefined, refusedAt(NOW)]) {
      assert.equal(decided({ lease: live('7'), output, failedAt }), 'live', `${failedAt} ${JSON.stringify(output)}`);
    }
  }
});

test("with no live lease, a failure seen within one forwarder lease is told and nothing is started, whatever the slice: the one the lease records first, then a refusal the board's output file ends in", () => {
  const ended = releasedRecord(live('7'), NOW, 'damaged');
  assert.deepEqual([decided({ lease: ended }), decided({ lease: ended, output: refusedAt(NOW) }), decided({ output: refusedAt(NOW), failedAt: NOW - SLICE }), decided({ output: refusedAt(NOW), failedAt: NOW })],
    [{ failed: 'damaged' }, { failed: 'damaged' }, { failed: REFUSED }, { failed: REFUSED }]);
});

test('with no live lease and no failure seen within one forwarder lease, a forwarder is started, unless a start failed within one slice of it, and once that slice has passed it is started again', () => {
  const asked = (failedAt, output) => decided({ failedAt, output });
  assert.deepEqual([asked(undefined), asked(NOW), asked(NOW - SLICE + 1), asked(NOW - SLICE), asked(NOW - 10 * SLICE), asked(undefined, refusedAt(NOW - LEASE))], ['start', 'waiting', 'waiting', 'start', 'start', 'start']);
});

test('a lease let go without a failure, or one whose expiry has passed, is no live lease, so a forwarder is started', () => {
  assert.deepEqual([decided({ lease: releasedRecord(live('7'), NOW) }), decided({ lease: forwarderRecord('held-by-7', NOW - LEASE, LEASE, '7') })], ['start', 'start']);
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

/** A starter whose one start a case moves on: `launch()` ends its launch, and `answer(value)` its wait for the forwarder it launched. */
function startMovedByHand() {
  const [launch, answer] = [Promise.withResolvers(), Promise.withResolvers()];
  let starts = 0;
  const starter = oneStartAtATime(async (launchIsOver) => {
    starts += 1;
    await launch.promise;
    launchIsOver();
    return answer.promise;
  });
  return { starter, launch: launch.resolve, answer: answer.resolve, starts: () => starts };
}

test('a command that ends while its start of a forwarder still launches waits for that launch, and not for the forwarder to serve', async () => {
  const { starter, launch } = startMovedByHand();
  const clock = boundedClock();
  assert.equal(await byTheDeadline(starter, { clock, deadline: clock.now() }).ensure(), false);
  let isLaunched = false;
  const launched = starter.launched().then(() => { isLaunched = true; });
  await otherWorkFirst();
  assert.equal(isLaunched, false);
  launch();
  await launched;
});

test('no launch is waited for where none is under way: before any ask, once an ask is answered, and once one that launched nothing has failed', async () => {
  const { starter, launch, answer } = startMovedByHand();
  await starter.launched();
  const [first, second] = [starter.ensure(), starter.ensure()];
  launch();
  answer(true);
  assert.deepEqual([await first, await second], [true, true]);
  await starter.launched();
  const failing = oneStartAtATime(async () => { throw new Error('the lease cannot be read'); });
  await assert.rejects(failing.ensure(), /the lease cannot be read/);
  await failing.launched();
});

test('asks that overlap share one start, and one made after it was answered makes another', async () => {
  const { starter, launch, answer, starts } = startMovedByHand();
  const both = [starter.ensure(), starter.ensure()];
  launch();
  answer(true);
  await Promise.all(both);
  assert.equal(starts(), 1);
  await starter.ensure();
  assert.equal(starts(), 2);
});
