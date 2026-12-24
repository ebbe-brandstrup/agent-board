import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { RECEIVER_STOPS, harnessEndWatch, processReading } from '../src/receiver/harness-end.mjs';

const BOUND = 1000;
const watch = (process, watched) => harnessEndWatch(process, { watched, bound: BOUND });

test("a receiver's session that has ended is its harness's end, however long it was watched and whether or not it was asked to stop", () => {
  for (const stopped of [false, true]) for (const watched of [0, BOUND, BOUND * 2]) assert.equal(watch({ stopped, sessionEnded: true }, watched), 'ended', JSON.stringify({ stopped, watched }));
});

test('a receiver asked to stop watches its harness process for the bound, and from the bound on takes it as living', () => {
  assert.equal(watch({ stopped: true, sessionEnded: false }, 0), 'watch');
  assert.equal(watch({ stopped: true, sessionEnded: false }, BOUND - 1), 'watch');
  assert.equal(watch({ stopped: true, sessionEnded: false }, BOUND), 'lives');
});

test('a receiver that ends without being asked to stop takes a harness process it sees running as living, at once', () => {
  assert.equal(watch({ stopped: false, sessionEnded: false }, 0), 'lives');
});

const signalled = false;

test("a receiver whose parent is its harness process, and has changed, reads its session ended at once, as no wrapper shell stands between them", () => {
  assert.deepEqual(processReading({ signalled, parentChanged: true, between: 'nothing', harness: 'unknown' }), { stopped: false, sessionEnded: true });
});

test("a wrapper shell gone while the harness process lives is a stop, never the harness's end", () => {
  assert.deepEqual(processReading({ signalled, parentChanged: true, between: 'wrappers', harness: 'alive' }), { stopped: true, sessionEnded: false });
  assert.deepEqual(processReading({ signalled, parentChanged: true, between: 'wrappers', harness: 'unknown' }), { stopped: true, sessionEnded: false });
});

test("the harness process above a wrapper shell, gone by its own identity, is the session's end, whether or not the wrapper went first", () => {
  for (const parentChanged of [false, true]) assert.deepEqual(processReading({ signalled, parentChanged, between: 'wrappers', harness: 'gone' }), { stopped: parentChanged, sessionEnded: true }, String(parentChanged));
});

test('a receiver asked to stop by a signal is stopped, and a running session with its wrapper in place reads neither', () => {
  assert.deepEqual(processReading({ signalled: true, parentChanged: false, between: 'wrappers', harness: 'alive' }), { stopped: true, sessionEnded: false });
  assert.deepEqual(processReading({ signalled, parentChanged: false, between: 'wrappers', harness: 'alive' }), { stopped: false, sessionEnded: false });
  assert.deepEqual(processReading({ signalled, parentChanged: false, between: 'nothing', harness: 'unknown' }), { stopped: false, sessionEnded: false });
});

test("a receiver detached from its hook, its parent changed as it was started, reads its session ended only once its harness process is gone by its own identity", () => {
  for (const parentChanged of [false, true]) {
    assert.deepEqual(processReading({ signalled, parentChanged, between: 'detached', harness: 'alive' }), { stopped: false, sessionEnded: false }, String(parentChanged));
    assert.deepEqual(processReading({ signalled, parentChanged, between: 'detached', harness: 'gone' }), { stopped: false, sessionEnded: true }, String(parentChanged));
  }
});

test('a receiver detached from its hook is stopped by a signal alone', () => {
  assert.deepEqual(processReading({ signalled: true, parentChanged: true, between: 'detached', harness: 'alive' }), { stopped: true, sessionEnded: false });
});

test('a receiver is asked to stop by SIGTERM, SIGINT and SIGHUP, the last being what agy sends its background commands as it ends and what a closed terminal sends', () => {
  assert.deepEqual([...RECEIVER_STOPS].sort(), ['SIGHUP', 'SIGINT', 'SIGTERM']);
});
