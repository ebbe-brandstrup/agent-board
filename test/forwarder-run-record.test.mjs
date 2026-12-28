import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { runForwarding } from '../src/forwarder/run.mjs';
import { RENEWALS_PER_LEASE } from '../src/forwarder/liveness.mjs';
import { leaseUntil, isLive } from '../src/lease.mjs';
import { otherWorkFirst, virtualClock } from './support/values/clock.mjs';
import { doorOf, idle, isNoBoard, LEASE_MS, optionsOf, outOfReach, RENEWAL_MS, timingOn } from './support/values/forwarder-run.mjs';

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

test('a run stopped, or failed, while it takes its record lets go of whatever that took', async () => {
  const stopping = new AbortController();
  const stopped = doorOf({});
  stopped.door.take = async () => { stopping.abort(); throw stopping.signal.reason; };
  assert.deepEqual(await runForwarding(stopped.door, optionsOf({ signal: stopping.signal })), { stopped: 'the-board' });
  assert.deepEqual([stopped.asked, stopped.releasedFailing], [['release', 'close'], [undefined]]);
  const failing = outOfReach('the server went');
  const failed = doorOf({});
  failed.door.take = async () => { throw failing; };
  await assert.rejects(runForwarding(failed.door, optionsOf()), failing);
  assert.deepEqual([failed.asked, failed.releasedFailing], [['release', 'close'], [failing]]);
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

