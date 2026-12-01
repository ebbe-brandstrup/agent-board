import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { runForwarding } from '../src/forwarder/run.mjs';
import { livenessSpan, RENEWALS_PER_SPAN } from '../src/forwarder/liveness.mjs';

const RENEWAL_MS = livenessSpan(20) / RENEWALS_PER_SPAN;
const idle = { pass: { recorded: 0, acknowledged: 0, refused: 0 } };

/** A store that records what the run asks of it, its passes answered from `passes` in turn and then idle. */
function doorOf({ passes = [], renew = async () => {}, outlives = () => false } = {}) {
  const asked = [];
  const door = {
    where: 'the-board',
    take: async () => asked.push('take'),
    open: async () => asked.push('open'),
    pass: async () => passes.shift() ?? idle,
    renew: async () => {
      asked.push('renew');
      await renew();
    },
    outlives,
    release: async () => asked.push('release'),
    close: async () => asked.push('close'),
  };
  return { door, asked };
}

test('a run says where it forwards, then each pass that did something, then that it stopped, and lets its record go', async () => {
  const busy = { pass: { recorded: 1, acknowledged: 0, refused: 0 } };
  const { door, asked } = doorOf({ passes: [idle, busy, idle] });
  const stopping = new AbortController();
  const pass = door.pass;
  let passes = 0;
  door.pass = async () => {
    passes += 1;
    if (passes === 3) stopping.abort();
    return pass();
  };
  const lines = [];
  const ended = await runForwarding(door, { watch: 20, emit: (line) => lines.push(line), signal: stopping.signal });
  assert.deepEqual([lines, ended], [[{ forwarding: 'the-board' }, busy], { stopped: 'the-board' }]);
  assert.deepEqual(asked.filter((step) => step !== 'renew'), ['take', 'open', 'release', 'close']);
});

test("a run says what the board left out of the grants when that first differs from what it last said, and when it clears", async () => {
  const left = [{ table: 'lead.json', why: 'the board refused the grants table lead.json, so it grants nothing: it is not JSON' }];
  const busy = { pass: { recorded: 1, acknowledged: 0, refused: 0 } };
  const passes = [{ ...idle, faults: [] }, { ...busy, faults: left }, { ...idle, faults: left }, { ...idle }, { ...idle, faults: [] }];
  const { door } = doorOf({ passes });
  const stopping = new AbortController();
  const pass = door.pass;
  door.pass = async () => {
    if (passes.length === 1) stopping.abort();
    return pass();
  };
  const lines = [];
  await runForwarding(door, { watch: 20, emit: (line) => lines.push(line), signal: stopping.signal });
  assert.deepEqual(lines, [{ forwarding: 'the-board' }, { grants: { faults: left } }, busy, { grants: { faults: [] } }]);
});

test('a single pass says what the board left out of the grants before it answers', async () => {
  const left = [{ table: 'lead.json', why: 'refused' }];
  const { door } = doorOf({ passes: [{ ...idle, faults: left }] });
  const lines = [];
  const answered = await runForwarding(door, { emit: (line) => lines.push(line) });
  assert.deepEqual([lines, answered], [[{ forwarding: 'the-board' }, { grants: { faults: left } }], idle]);
});

test("a running forwarder's record is renewed on a timer of its own, during a pass and no longer once the run ends", async () => {
  const stopping = new AbortController();
  const renewalsSoFar = () => asked.filter((step) => step === 'renew').length;
  let secondRenewal;
  const renewedTwice = new Promise((resolve) => { secondRenewal = resolve; });
  const { door, asked } = doorOf({ renew: async () => { if (renewalsSoFar() === 2) secondRenewal(); } });
  door.pass = async () => {
    await Promise.race([renewedTwice, sleep(RENEWAL_MS * 10)]);
    asked.push(`pass ended after ${renewalsSoFar()} renewals`);
    stopping.abort();
    return idle;
  };
  await runForwarding(door, { watch: 20, emit: () => {}, signal: stopping.signal });
  assert.ok(asked.includes('pass ended after 2 renewals'), asked.join(', '));
  const renewals = renewalsSoFar();
  await sleep(RENEWAL_MS * 1.5);
  assert.equal(asked.filter((step) => step === 'renew').length, renewals);
});

test('a renewal that fails ends the run after the pass in progress, with its error, unless the store outlives it', async () => {
  const failing = new Error('the record cannot be written');
  const { door, asked } = doorOf({ renew: async () => { throw failing; } });
  await assert.rejects(runForwarding(door, { watch: 20, emit: () => {} }), failing);
  assert.deepEqual(asked.slice(-2), ['release', 'close']);
  const stopping = new AbortController();
  const outlived = doorOf({
    renew: async () => {
      if (outlived.asked.filter((step) => step === 'renew').length === 2) stopping.abort();
      throw failing;
    },
    outlives: (error) => error === failing,
  });
  assert.deepEqual(await runForwarding(outlived.door, { watch: 20, emit: () => {}, signal: stopping.signal }), { stopped: 'the-board' });
  assert.ok(outlived.asked.filter((step) => step === 'renew').length >= 2);
});

test('a run refused its record lets the store go and takes no pass', async () => {
  const { door, asked } = doorOf();
  const running = new Error('another forwarder runs');
  door.take = async () => { asked.push('take'); throw running; };
  await assert.rejects(runForwarding(door, { watch: 20, emit: () => {} }), running);
  assert.deepEqual(asked, ['take', 'close']);
});
