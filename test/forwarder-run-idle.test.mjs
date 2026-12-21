import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { runForwarding } from '../src/forwarder/run.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { virtualClock } from './support/values/clock.mjs';
import { doorOf, idle, timingOn } from './support/values/forwarder-run.mjs';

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

test('a run with an idle length ends once its passes have been quiet for that long, letting its record go and looking once more', async () => {
  const { door, asked } = idleDoorOf();
  const lines = [];
  const ended = await runForwarding(door, idleOptions({ emit: (line) => lines.push(line) }));
  assert.deepEqual([ended, lines, asked.filter((step) => step !== 'renew')], [{ stopped: 'the-board' }, [{ forwarding: 'the-board' }], ['take', 'open', 'release', 'look', 'release', 'close']]);
});

test('a pass that was not quiet begins the idle length again', async () => {
  const quietOnly = idleDoorOf();
  await runForwarding(quietOnly.door, idleOptions());
  const withARequest = idleDoorOf({ busyAt: [10] });
  await runForwarding(withARequest.door, idleOptions());
  assert.ok(withARequest.run.passes >= quietOnly.run.passes + 9, `${withARequest.run.passes} passes, against ${quietOnly.run.passes} with none`);
});

test('a pass that does not say it was quiet counts as one that was not', async () => {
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
