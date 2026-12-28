import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { runForwarding } from '../src/forwarder/run.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { virtualClock } from './support/values/clock.mjs';
import { doorOf, idle, isNoBoard, optionsOf, outOfReach, timingOn } from './support/values/forwarder-run.mjs';

test('a run says where it forwards, then each pass that did something, then that it stopped, and lets its record go saying no failure', async () => {
  const busy = { pass: { recorded: 1, acknowledged: 0, refused: 0 } };
  const { door, asked, releasedFailing } = doorOf({ passes: [idle, busy, idle] });
  const stopping = new AbortController();
  const pass = door.pass;
  let passes = 0;
  door.pass = async (...args) => {
    passes += 1;
    if (passes === 3) stopping.abort();
    return pass(...args);
  };
  const lines = [];
  const ended = await runForwarding(door, optionsOf({ emit: (line) => lines.push(line), signal: stopping.signal }));
  assert.deepEqual([lines, ended], [[{ forwarding: 'the-board' }, busy], { stopped: 'the-board' }]);
  assert.deepEqual(asked.filter((step) => step !== 'renew'), ['take', 'open', 'release', 'close']);
  assert.deepEqual(releasedFailing, [undefined]);
});

test('a run that a failure ends lets its record go saying the failure, whether opening failed or a pass did', async () => {
  const failing = new BoardRefusal('bad-record', 'the record is damaged');
  for (const fails of ['open', 'pass']) {
    const { door, asked, releasedFailing } = doorOf({});
    door[fails] = async () => { throw failing; };
    await assert.rejects(runForwarding(door, optionsOf({ emit: () => {} })), (error) => error === failing);
    assert.deepEqual([asked.at(-2), releasedFailing], ['release', [failing]], fails);
  }
});

test('a run stopped while it opens the store lets its record go saying no failure', async () => {
  const { door, releasedFailing } = doorOf({});
  const stopping = new AbortController();
  door.open = async () => {
    stopping.abort();
    throw stopping.signal.reason;
  };
  assert.deepEqual(await runForwarding(door, optionsOf({ emit: () => {}, signal: stopping.signal })), { stopped: 'the-board' });
  assert.deepEqual(releasedFailing, [undefined]);
});

test("a run says what the board left out of the grants when that first differs from what it last said, and when it clears", async () => {
  const left = [{ table: 'lead.json', why: 'the board refused the grants table lead.json, so it grants nothing: it is not JSON' }];
  const busy = { pass: { recorded: 1, acknowledged: 0, refused: 0 } };
  const passes = [{ ...idle, faults: [] }, { ...busy, faults: left }, { ...idle, faults: left }, { ...idle }, { ...idle, faults: [] }];
  const { door } = doorOf({ passes });
  const stopping = new AbortController();
  const pass = door.pass;
  door.pass = async (...args) => {
    if (passes.length === 1) stopping.abort();
    return pass(...args);
  };
  const lines = [];
  await runForwarding(door, optionsOf({ emit: (line) => lines.push(line), signal: stopping.signal }));
  assert.deepEqual(lines, [{ forwarding: 'the-board' }, { grants: { faults: left } }, busy, { grants: { faults: [] } }]);
});

test('a pass stopped at one of its steps says what it did before the stop, then the run says it stopped', async () => {
  const busy = { pass: { recorded: 2, acknowledged: 0, refused: 1 } };
  const { door } = doorOf({ passes: [busy] });
  const stopping = new AbortController();
  const pass = door.pass;
  door.pass = async (...args) => {
    stopping.abort();
    return pass(...args);
  };
  const lines = [];
  const ended = await runForwarding(door, optionsOf({ emit: (line) => lines.push(line), signal: stopping.signal }));
  assert.deepEqual([lines, ended], [[{ forwarding: 'the-board' }, busy], { stopped: 'the-board' }]);
});

test('a pass that throws at one of its steps while the run goes on fails the run with that error, rather than saying it stopped', async () => {
  const { door, asked } = doorOf();
  const failing = new DOMException('an abort of the store\'s own', 'AbortError');
  door.pass = async (progressed, stopped) => {
    try {
      throw failing;
    } catch (error) {
      if (!stopped(error)) throw error;
      return { ...idle, stopped: true };
    }
  };
  await assert.rejects(runForwarding(door, optionsOf()), failing);
  assert.deepEqual(asked.slice(-2), ['release', 'close']);
});

test('a fault a pass throws once the run is asked to stop fails the run with that fault, rather than saying it stopped', async () => {
  const { door, asked } = doorOf();
  const stopping = new AbortController();
  const fault = new Error('a page holds no whole version');
  door.pass = async (progressed, stopped) => {
    stopping.abort();
    try {
      throw fault;
    } catch (error) {
      if (!stopped(error)) throw error;
      return { ...idle, stopped: true };
    }
  };
  await assert.rejects(runForwarding(door, optionsOf({ signal: stopping.signal })), fault);
  assert.deepEqual(asked.slice(-2), ['release', 'close']);
});

/** The error a wait on `signal` ends with once it aborts, as `node:timers/promises` gives it: an AbortError caused by the signal's reason. */
const waitAbortedBy = (signal) => new DOMException('The operation was aborted', { name: 'AbortError', cause: signal.reason });

test("a pass whose own wait on the run's signal ends as the run is asked to stop ends the run stopped", async () => {
  const { door } = doorOf();
  const stopping = new AbortController();
  door.pass = async (progressed, stopped) => {
    stopping.abort();
    try {
      throw waitAbortedBy(stopping.signal);
    } catch (error) {
      if (!stopped(error)) throw error;
      return { ...idle, stopped: true };
    }
  };
  assert.deepEqual(await runForwarding(door, optionsOf({ signal: stopping.signal })), { stopped: 'the-board' });
});

test('a single pass says what the board left out of the grants before it answers', async () => {
  const left = [{ table: 'lead.json', why: 'refused' }];
  const { door } = doorOf({ passes: [{ ...idle, faults: left }] });
  const lines = [];
  const answered = await runForwarding(door, optionsOf({ watch: undefined, emit: (line) => lines.push(line) }));
  assert.deepEqual([lines, answered], [[{ forwarding: 'the-board' }, { grants: { faults: left } }], idle]);
});
test('a run of one pass that cannot reach its board is refused, rather than answered as a pass that found nothing', async () => {
  const unreached = outOfReach('the server went');
  const { door, asked } = doorOf({ outlives: isNoBoard });
  door.pass = async () => { throw unreached; };
  await assert.rejects(runForwarding(door, optionsOf({ watch: undefined })), unreached);
  assert.deepEqual(asked.slice(-2), ['release', 'close']);
});

test('a pass whose failure the store does not outlive ends the run with it', async () => {
  const refused = new BoardRefusal('not-granted', 'the server refused the credential');
  const { door } = doorOf({ outlives: isNoBoard });
  door.pass = async () => { throw refused; };
  await assert.rejects(runForwarding(door, optionsOf()), refused);
});

test('a run refused its record lets go of whatever taking it left, then the store, and takes no pass', async () => {
  const { door, asked } = doorOf();
  const running = new Error('another forwarder runs');
  door.take = async () => { asked.push('take'); throw running; };
  await assert.rejects(runForwarding(door, optionsOf()), running);
  assert.deepEqual(asked, ['take', 'release', 'close']);
});

test('a run given an idle length and no watch is refused as bad-invocation, and asks nothing of the store', async () => {
  const { door, asked } = doorOf();
  await assert.rejects(runForwarding(door, optionsOf({ watch: undefined, idle: 1000 })), (error) => error instanceof BoardRefusal && error.code === 'bad-invocation');
  assert.deepEqual(asked, []);
});

test('a pass waiting on the store ends with the abort of the stop signal, and the run stops cleanly, letting its record go', async () => {
  const { door, asked } = doorOf();
  const stopping = new AbortController();
  door.pass = async () => {
    stopping.abort();
    throw stopping.signal.reason;
  };
  const lines = [];
  const ended = await runForwarding(door, optionsOf({ emit: (line) => lines.push(line), signal: stopping.signal }));
  assert.deepEqual([lines, ended], [[{ forwarding: 'the-board' }], { stopped: 'the-board' }]);
  assert.deepEqual(asked.filter((step) => step !== 'renew'), ['take', 'open', 'release', 'close']);
});

test('a take waiting for the record that ends with the abort of the stop signal is a stop, what it took and the store let go and no pass taken', async () => {
  const { door, asked } = doorOf();
  const stopping = new AbortController();
  door.take = async () => {
    asked.push('take');
    stopping.abort();
    throw stopping.signal.reason;
  };
  const lines = [];
  const ended = await runForwarding(door, optionsOf({ emit: (line) => lines.push(line), signal: stopping.signal }));
  assert.deepEqual([lines, ended, asked], [[], { stopped: 'the-board' }, ['take', 'release', 'close']]);
});

test('an abort of something other than the stop signal is a failure of the run', async () => {
  const { door } = doorOf();
  const abort = new DOMException('not ours', 'AbortError');
  door.pass = async () => { throw abort; };
  await assert.rejects(runForwarding(door, optionsOf({ signal: new AbortController().signal })), (error) => error === abort);
});

test("a renewal that finds another forwarder's record live ends the run with that refusal, its own record let go, and no pass after", async () => {
  const taken = new BoardRefusal('forwarder-running', 'a successor holds the board');
  let passesWhenRefused;
  let passes = 0;
  const { door, asked } = doorOf({ renew: async () => { passesWhenRefused = passes; throw taken; } });
  door.pass = async (progressed) => {
    passes += 1;
    await progressed();
    return idle;
  };
  await assert.rejects(runForwarding(door, { watch: 20, emit: () => {}, timing: timingOn(virtualClock()) }), (error) => error === taken);
  assert.deepEqual([passes, asked.slice(-2)], [passesWhenRefused, ['release', 'close']]);
});
