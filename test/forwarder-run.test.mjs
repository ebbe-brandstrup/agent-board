import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { runForwarding } from '../src/forwarder/run.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { RENEWALS_PER_LEASE } from '../src/forwarder/liveness.mjs';
import { leaseUntil, isLive } from '../src/lease.mjs';
import { timingOf } from '../src/timing.mjs';
import { otherWorkFirst, virtualClock } from './support/values/clock.mjs';

const LEASE_MS = 1000;
const RENEWAL_MS = LEASE_MS / RENEWALS_PER_LEASE;
/** The clock and the forwarder lease a run is given. */
const timingOn = (clock) => timingOf({ forwarder: LEASE_MS }, clock);
/** A run's options on a clock of its own, with `watch` of 20 ms unless given. */
const optionsOf = ({ emit = () => {}, ...more } = {}) => ({ watch: 20, emit, timing: timingOn(virtualClock()), ...more });
const outOfReach = (why) => new BoardRefusal('no-board', why);
const isNoBoard = (error) => error instanceof BoardRefusal && error.code === 'no-board';
const idle = { pass: { recorded: 0, acknowledged: 0, refused: 0 } };

/** A store that records what the run asks of it, its passes answered from `passes` in turn and then idle. */
function doorOf({ passes = [], renew = async () => {}, outlives = () => false } = {}) {
  const asked = [];
  const releasedFailing = [];
  const door = {
    where: 'the-board',
    take: async () => asked.push('take'),
    open: async () => asked.push('open'),
    pass: async (progressed, stopped) => {
      const line = passes.shift() ?? idle;
      try {
        await progressed();
      } catch (error) {
        if (!stopped(error)) throw error;
        return { ...line, stopped: true };
      }
      return line;
    },
    renew: async () => {
      asked.push('renew');
      await renew();
    },
    outlives,
    release: async (failure) => {
      asked.push('release');
      releasedFailing.push(failure);
    },
    close: async () => asked.push('close'),
  };
  return { door, asked, releasedFailing };
}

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

/** A store whose record is a lease it writes at each renewal, and whose renewals are counted. */
function leasedDoor(timing) {
  const record = { until: leaseUntil(timing.clock.now(), LEASE_MS), renewals: 0 };
  const { door, asked } = doorOf({
    renew: async () => {
      record.until = leaseUntil(timing.clock.now(), LEASE_MS);
      record.renewals += 1;
    },
  });
  return { door, asked, record, live: () => isLive(record.until, timing.clock.now()) };
}

test("a forwarder's record lapses at its lease and is renewed four times within it by a pass that makes progress, never after the run", async () => {
  const clock = virtualClock();
  const timing = timingOn(clock);
  const { door, record, live } = leasedDoor(timing);
  const stopping = new AbortController();
  const stepsPerLease = 20;
  const steps = 4 * stepsPerLease;
  door.pass = async (progressed) => {
    for (let step = 0; step < steps; step += 1) {
      clock.advance(LEASE_MS / stepsPerLease);
      await progressed();
      assert.equal(live(), true, `step ${step}`);
    }
    stopping.abort();
    return idle;
  };
  await runForwarding(door, { watch: 20, emit: () => {}, signal: stopping.signal, timing });
  assert.ok(Math.abs(record.renewals - 4 * RENEWALS_PER_LEASE) <= 1, `${record.renewals} renewals in 4 leases`);
  const renewals = record.renewals;
  clock.advance(10 * LEASE_MS);
  await otherWorkFirst();
  assert.equal(record.renewals, renewals);
  assert.equal(live(), false);
});

test('a pass that never finishes lets the record lapse, however far the clock runs, and the record is live again once a pass completes', async () => {
  const clock = virtualClock();
  const timing = timingOn(clock);
  const { door, record, live } = leasedDoor(timing);
  const stopping = new AbortController();
  let finishHungPass;
  const hung = new Promise((resolve) => { finishHungPass = resolve; });
  let passes = 0;
  door.pass = async (progressed) => {
    passes += 1;
    if (passes === 1) await hung;
    await progressed();
    stopping.abort();
    return idle;
  };
  const running = runForwarding(door, { watch: 20, emit: () => {}, signal: stopping.signal, timing });
  for (let turn = 0; turn < 50; turn += 1) {
    clock.advance(LEASE_MS);
    await otherWorkFirst();
  }
  assert.deepEqual([record.renewals, live()], [0, false]);
  finishHungPass();
  await running;
  assert.equal(record.renewals, 1);
});

test('a pass that completes renews the record at once where a renewal is due, before anything else is done', async () => {
  const clock = virtualClock();
  const timing = timingOn(clock);
  const { door, record } = leasedDoor(timing);
  door.pass = async () => {
    clock.advance(RENEWAL_MS * 2);
    return idle;
  };
  await runForwarding(door, { emit: () => {}, timing });
  assert.equal(record.renewals, 1);
});

test('passes the store outlives the failure of, as on a server that does not answer, let the record lapse, however many are made', async () => {
  const clock = virtualClock();
  const timing = timingOn(clock);
  const { door, record, live } = leasedDoor(timing);
  const stopping = new AbortController();
  let passes = 0;
  door.outlives = isNoBoard;
  door.pass = async () => {
    passes += 1;
    if (passes === 50) stopping.abort();
    throw outOfReach('the server does not answer');
  };
  await runForwarding(door, { watch: LEASE_MS / 2, emit: () => {}, signal: stopping.signal, timing });
  assert.deepEqual([record.renewals, live()], [0, false]);
});

test('a pass that ends out of reach of the board but made progress meanwhile keeps the record live through those steps', async () => {
  const clock = virtualClock();
  const timing = timingOn(clock);
  const { door, record } = leasedDoor(timing);
  door.pass = async (progressed) => {
    clock.advance(RENEWAL_MS);
    await progressed();
    stopping.abort();
    throw outOfReach('the server went');
  };
  door.outlives = isNoBoard;
  const stopping = new AbortController();
  await runForwarding(door, { watch: 20, emit: () => {}, signal: stopping.signal, timing });
  assert.equal(record.renewals, 1);
});

test('a forwarder waiting between passes, longer than its lease, keeps its record live', async () => {
  const clock = virtualClock();
  const timing = timingOn(clock);
  const { door, live } = leasedDoor(timing);
  const stopping = new AbortController();
  const liveAtEachPass = [];
  door.pass = async () => {
    liveAtEachPass.push(live());
    if (liveAtEachPass.length === 4) stopping.abort();
    return idle;
  };
  await runForwarding(door, { watch: 5 * LEASE_MS, emit: () => {}, signal: stopping.signal, timing });
  assert.deepEqual(liveAtEachPass, [true, true, true, true]);
});

test('a renewal that fails ends the run after the pass in progress, with its error, unless the store outlives it', async () => {
  const failing = new Error('the record cannot be written');
  const { door, asked } = doorOf({ renew: async () => { throw failing; } });
  await assert.rejects(runForwarding(door, optionsOf()), failing);
  assert.deepEqual(asked.slice(-2), ['release', 'close']);
  const stopping = new AbortController();
  const outlived = doorOf({
    renew: async () => {
      if (outlived.asked.filter((step) => step === 'renew').length === 2) stopping.abort();
      throw failing;
    },
    outlives: (error) => error === failing,
  });
  assert.deepEqual(await runForwarding(outlived.door, optionsOf({ signal: stopping.signal })), { stopped: 'the-board' });
  assert.ok(outlived.asked.filter((step) => step === 'renew').length >= 2);
});

test('a watching run says why it cannot reach its board when that starts and when it changes, and that it forwards once it reaches it again', async () => {
  const busy = { pass: { recorded: 1, acknowledged: 0, refused: 0 } };
  const answers = [idle, outOfReach('reset'), outOfReach('refused'), outOfReach('refused'), outOfReach('no authority file'), busy, idle, outOfReach('refused'), idle];
  const { door } = doorOf({ outlives: isNoBoard });
  const stopping = new AbortController();
  door.pass = async () => {
    const answer = answers.shift();
    if (answers.length === 0) stopping.abort();
    if (answer instanceof Error) throw answer;
    return answer;
  };
  const lines = [];
  await runForwarding(door, optionsOf({ emit: (line) => lines.push(line), signal: stopping.signal }));
  const unreached = (why) => ({ refused: 'no-board', why });
  const forwarding = { forwarding: 'the-board' };
  assert.deepEqual(lines, [forwarding, unreached('reset'), unreached('refused'), unreached('no authority file'), forwarding, busy, unreached('refused'), forwarding]);
});

test('a watching run whose passes go through while its renewals fail says why its record is not renewed, once', async () => {
  const { door, asked } = doorOf({ outlives: isNoBoard, renew: async () => { throw outOfReach('the bucket is gone'); } });
  const stopping = new AbortController();
  const renew = door.renew;
  door.renew = async () => {
    if (asked.filter((step) => step === 'renew').length === 5) stopping.abort();
    return renew();
  };
  const lines = [];
  await runForwarding(door, optionsOf({ emit: (line) => lines.push(line), signal: stopping.signal }));
  assert.deepEqual(lines, [{ forwarding: 'the-board' }, { refused: 'no-board', why: 'the bucket is gone' }]);
});

test('a run of one pass whose renewal alone fails says no line of it: what the pass did is its answer', async () => {
  const { door } = doorOf({ outlives: isNoBoard, renew: async () => { throw outOfReach('the bucket is gone'); } });
  const clock = virtualClock();
  const { pass } = door;
  door.pass = async (...args) => {
    clock.advance(LEASE_MS);
    return pass(...args);
  };
  const lines = [];
  const answer = await runForwarding(door, optionsOf({ watch: undefined, timing: timingOn(clock), emit: (line) => lines.push(line) }));
  assert.deepEqual([lines, typeof answer.pass], [[{ forwarding: 'the-board' }], 'object']);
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

test('a run refused its record lets the store go and takes no pass', async () => {
  const { door, asked } = doorOf();
  const running = new Error('another forwarder runs');
  door.take = async () => { asked.push('take'); throw running; };
  await assert.rejects(runForwarding(door, optionsOf()), running);
  assert.deepEqual(asked, ['take', 'close']);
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

test('a take waiting for the record that ends with the abort of the stop signal is a stop, the store let go and no pass taken', async () => {
  const { door, asked } = doorOf();
  const stopping = new AbortController();
  door.take = async () => {
    asked.push('take');
    stopping.abort();
    throw stopping.signal.reason;
  };
  const lines = [];
  const ended = await runForwarding(door, optionsOf({ emit: (line) => lines.push(line), signal: stopping.signal }));
  assert.deepEqual([lines, ended, asked], [[], { stopped: 'the-board' }, ['take', 'close']]);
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

const IDLE_MS = 1000;
const quietPass = { ...idle, quiet: true };

/** A store whose passes are quiet unless `busyAt` names the pass, counted from 1, that took a request; it asks `look` and `take` of the test. */
function idleDoorOf({ busyAt = [], looks = false, takes = async () => {} } = {}) {
  const { door, asked } = doorOf();
  const run = { passes: 0, takes: 0 };
  door.pass = async () => {
    run.passes += 1;
    return busyAt.includes(run.passes) ? idle : quietPass;
  };
  door.look = async () => { asked.push('look'); return looks; };
  door.take = async () => {
    run.takes += 1;
    asked.push('take');
    if (run.takes > 1) await takes(run);
  };
  return { door, asked, run };
}

const idleOptions = (more = {}) => ({ watch: 20, idle: IDLE_MS, emit: () => {}, timing: timingOn(virtualClock()), ...more });

test('a run with an idle length ends once its passes have taken no request for that long, letting its record go and looking once more', async () => {
  const { door, asked } = idleDoorOf();
  const lines = [];
  const ended = await runForwarding(door, idleOptions({ emit: (line) => lines.push(line) }));
  assert.deepEqual([ended, lines, asked.filter((step) => step !== 'renew')], [{ stopped: 'the-board' }, [{ forwarding: 'the-board' }], ['take', 'open', 'release', 'look', 'release', 'close']]);
});

test('a pass that took a request begins the idle length again', async () => {
  const quietOnly = idleDoorOf();
  await runForwarding(quietOnly.door, idleOptions());
  const withARequest = idleDoorOf({ busyAt: [10] });
  await runForwarding(withARequest.door, idleOptions());
  assert.ok(withARequest.run.passes >= quietOnly.run.passes + 9, `${withARequest.run.passes} passes, against ${quietOnly.run.passes} with none`);
});

test('a pass that does not say it was quiet counts as one that took a request', async () => {
  const { door, run } = idleDoorOf({ busyAt: Array.from({ length: 200 }, (_, index) => index + 1) });
  const stopping = new AbortController();
  const pass = door.pass;
  door.pass = async (...args) => {
    if (run.passes === 150) stopping.abort();
    return pass(...args);
  };
  assert.deepEqual(await runForwarding(door, idleOptions({ signal: stopping.signal })), { stopped: 'the-board' });
  assert.equal(run.passes, 151);
});

test('a run without an idle length never ends by itself, however many quiet passes it makes', async () => {
  const { door, asked, run } = idleDoorOf();
  const stopping = new AbortController();
  const pass = door.pass;
  door.pass = async (...args) => {
    if (run.passes === 500) stopping.abort();
    return pass(...args);
  };
  await runForwarding(door, idleOptions({ idle: undefined, signal: stopping.signal }));
  assert.deepEqual([run.passes, asked.includes('look')], [501, false]);
});

test('a run that finds a request in its last look takes its record again and carries on', async () => {
  const stopping = new AbortController();
  let passesBeforeRetake;
  const { door, asked, run } = idleDoorOf({ looks: true, takes: async ({ passes }) => { passesBeforeRetake = passes; } });
  const pass = door.pass;
  door.pass = async (...args) => {
    if (passesBeforeRetake !== undefined) stopping.abort();
    return pass(...args);
  };
  const ended = await runForwarding(door, idleOptions({ signal: stopping.signal }));
  assert.deepEqual([ended, asked.filter((step) => step !== 'renew')], [{ stopped: 'the-board' }, ['take', 'open', 'release', 'look', 'take', 'release', 'close']]);
  assert.equal(run.passes, passesBeforeRetake + 1, 'a pass after the record was taken again');
});

test('a run that finds a request in its last look and is refused its record, as another forwarder holds it, ends', async () => {
  const refused = new BoardRefusal('forwarder-running', 'another forwarder runs');
  const { door, asked } = idleDoorOf({ looks: true, takes: async () => { throw refused; } });
  const ended = await runForwarding(door, idleOptions());
  assert.deepEqual([ended, asked.filter((step) => step !== 'renew')], [{ stopped: 'the-board' }, ['take', 'open', 'release', 'look', 'take', 'release', 'close']]);
});

test('a run whose last look fails for another reason than a held board ends with that failure', async () => {
  const failing = new Error('the record cannot be written');
  const { door } = idleDoorOf({ looks: true, takes: async () => { throw failing; } });
  await assert.rejects(runForwarding(door, idleOptions()), failing);
});

test('a run with an idle length says where it forwards, what the grants leave out and that it stopped, and no line for a pass', async () => {
  const left = [{ table: 'lead.json', why: 'the board refused the grants table lead.json, so it grants nothing: it is not JSON' }];
  const busy = { pass: { recorded: 1, acknowledged: 0, refused: 0 } };
  const { door } = idleDoorOf({ busyAt: [1, 2, 3] });
  const pass = door.pass;
  door.pass = async (...args) => ({ ...(await pass(...args)), ...busy, faults: left });
  const lines = [];
  const ended = await runForwarding(door, idleOptions({ emit: (line) => lines.push(line) }));
  assert.deepEqual([ended, lines], [{ stopped: 'the-board' }, [{ forwarding: 'the-board' }, { grants: { faults: left } }]]);
});
