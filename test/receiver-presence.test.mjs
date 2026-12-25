import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { BoardRefusal } from '../src/refusal.mjs';
import { HARNESS_ROWS } from '../src/receiver/harness-rows.mjs';
import { ASKS } from '../src/receiver/receiver-walk.mjs';
import { stateOf } from '../src/member-state.mjs';
import { timeText } from '../src/time-forms.mjs';
import { HARNESS, HARNESS_END_MS, keptRecord, messageSaying, NEWER, recorded, recordedKinds, session, SINCE_EPOCH, walked } from './support/values/receiver/walked.mjs';

const asATerminalWritesIt = (text) => Buffer.byteLength(text.replaceAll('\n', '\r\n'));
const refusal = new BoardRefusal('no-board', 'the board refused mid-wait');
const refusingLooks = () => { throw refusal; };
/** Whether the record's waiter has ended, holding no lease, as a receiver's end leaves it. */
const withdrawn = (record) => record.waiterEnded !== undefined && record.until === undefined && record.waiterSince === undefined;
/** The member's state on its kept record at the walk's time `time`, its harness process living. */
const stateAt = (kept, time) => stateOf(kept.current(), { now: SINCE_EPOCH + time, harnessLives: 'alive' }).state;

test("a wake of short lines stays within the agy bound counted with two-byte line ends, however many more wait", async () => {
  const lines = Array.from({ length: 60 }, (_, index) => messageSaying(`${index}\n`.repeat(40)));
  const outcome = await walked({ harness: HARNESS_ROWS.agy }, { unread: lines });
  assert.equal(outcome.ended, 'handed-over');
  assert.ok(outcome.handedOver.length > 1 && outcome.handedOver.length < lines.length, String(outcome.handedOver.length));
  assert.ok(asATerminalWritesIt(outcome.exit.text) <= HARNESS_ROWS.agy.maxBytes, String(asATerminalWritesIt(outcome.exit.text)));
});

test('a message larger than the agy bound is handed over bounded within it as the terminal writes it', async () => {
  const big = messageSaying('a line\n'.repeat(5000));
  const outcome = await walked({ harness: HARNESS_ROWS.agy }, { unread: [big] });
  assert.deepEqual(outcome.handedOver, [big.id.toString()]);
  assert.ok(asATerminalWritesIt(outcome.exit.text) <= HARNESS_ROWS.agy.maxBytes, String(asATerminalWritesIt(outcome.exit.text)));
  assert.ok(outcome.exit.text.includes(`board show ${big.id}`), outcome.exit.text.slice(-400));
});

test("a receiver that ends as its member's armed one records its waiter ended as the last thing it does, for each way it ends, and the member's waiter is no longer attached", async () => {
  const endsOnceItLooked = (ending) => (_ask, { looks }) => ({ stopped: false, sessionEnded: false, [ending]: looks > 0 });
  const endings = {
    'an exit row handing over': [{ harness: HARNESS_ROWS.claude }, { unread: [messageSaying('hi')] }],
    'a command row at its timeout': [{ harness: HARNESS_ROWS.codex, timeout: 100 }, {}],
    'a receiver that renews': [{ harness: { ...HARNESS_ROWS.claude, longestWait: 100 } }, {}],
    'a session that ended': [{ harness: HARNESS_ROWS.claude }, { process: endsOnceItLooked('sessionEnded') }],
    'a receiver asked to stop': [{ harness: HARNESS_ROWS.claude }, { process: endsOnceItLooked('stopped') }],
  };
  for (const [name, [input, observations]] of Object.entries(endings)) {
    const kept = keptRecord();
    const asks = [];
    await walked(input, { ...observations, armed: kept.armed, record: kept.record }, asks);
    assert.deepEqual([asks.at(-1).ask, asks.at(-1).event?.kind], [ASKS.record, 'waiter-ended'], name);
    assert.ok(withdrawn(kept.current()), `${name}: ${JSON.stringify(kept.current())}`);
  }
});

test("A15 a receiver that ends at its timeout ends its member's waiter then, though the lease its arming wrote has not run out, so the member is not present", async () => {
  const presence = 30_000;
  const kept = keptRecord();
  const asks = [];
  const outcome = await walked({ harness: HARNESS_ROWS.codex, timeout: 1000, presence }, { armed: kept.armed, record: kept.record }, asks);
  assert.equal(outcome.ended, 'timeout');
  assert.deepEqual(recorded(asks).map(({ kind, at, until }) => ({ kind, at, until })), [{ kind: 'waiter-armed', at: 0, until: presence }, { kind: 'waiter-ended', at: 1000, until: undefined }]);
  assert.deepEqual([kept.current().waiterEnded, stateAt(kept, 1000)], [timeText(SINCE_EPOCH + 1000), 'deaf']);
});

test("A15 a receiver whose clock steps back while it waits is recorded as ended, its harness too where its session ended, and its member is not present on that clock", async () => {
  const endings = { stopped: 'deaf', sessionEnded: 'offline' };
  for (const [ending, state] of Object.entries(endings)) {
    const kept = keptRecord();
    const asks = [];
    const stepsBackDuringTheLook = (_ask, seen) => { seen.time -= 2000; };
    const process = (_ask, { looks }) => ({ stopped: false, sessionEnded: false, [ending]: looks > 0 });
    await walked({ harness: HARNESS_ROWS.claude }, { next: stepsBackDuringTheLook, process, armed: kept.armed, record: kept.record }, asks);
    assert.equal(asks.at(-1).time, ending === 'stopped' ? -2000 + HARNESS_END_MS : -2000, 'the end is stamped before the arming, a stopped receiver once it has watched its harness process');
    assert.ok(withdrawn(kept.current()), JSON.stringify(kept.current()));
    assert.equal(stateAt(kept, -2000), state);
  }
});

test("a receiver that ends by a thrown error, as its member's armed one, records its waiter ended and throws the error", async () => {
  const kept = keptRecord();
  const asks = [];
  await assert.rejects(walked({ harness: HARNESS_ROWS.claude }, { next: refusingLooks, armed: kept.armed, record: kept.record }, asks), (error) => error === refusal);
  assert.deepEqual(recordedKinds(asks), ['waiter-armed', 'waiter-ended']);
  assert.ok(withdrawn(kept.current()), JSON.stringify(kept.current()));
});

test("a waiter's end that fails to be recorded after a thrown error does not hide the error", async () => {
  const asks = [];
  const record = ({ event }) => {
    if (event.kind === 'waiter-ended') throw new Error('the end failed too');
  };
  await assert.rejects(walked({ harness: HARNESS_ROWS.claude }, { next: refusingLooks, record }, asks), (error) => error === refusal);
  assert.deepEqual(recordedKinds(asks), ['waiter-armed', 'waiter-ended']);
});

test("a receiver retired by a newer one changes nothing of the newer one's record, whichever way the retired receiver ends, whether or not the two name their harness processes", async () => {
  const harnessesOf = {
    'each naming its harness process': { its: HARNESS, newers: { ...HARNESS, pid: HARNESS.pid + 1 } },
    'neither naming one, as where start times cannot be read': { its: undefined, newers: undefined },
  };
  const endings = {
    'once it sees the newer one': { ended: 'newer-receiver' },
    'as its session ends': { sessionEnded: true, ended: 'session-ended' },
    'asked to stop': { stopped: true, ended: 'stopped' },
    'by a thrown error once its session has ended': { sessionEnded: true, throws: refusal },
  };
  for (const [harnessesNamed, { its, newers }] of Object.entries(harnessesOf)) {
    for (const [endingNamed, ending] of Object.entries(endings)) {
      const name = `${harnessesNamed}, ${endingNamed}`;
      const kept = keptRecord();
      let newersRecord;
      const newerArmsDuringTheLook = ({ timeout }, seen) => {
        if (newersRecord === undefined) newersRecord = kept.arm({ kind: 'waiter-armed', session, waiter: NEWER, replaces: kept.armed(), at: seen.time, until: seen.time + 60_000, harness: newers });
        if (ending.throws !== undefined) throw ending.throws;
        seen.time += timeout;
      };
      const process = () => ({ stopped: newersRecord !== undefined && ending.stopped === true, sessionEnded: newersRecord !== undefined && ending.sessionEnded === true });
      const walking = walked({ harness: HARNESS_ROWS.claude }, { next: newerArmsDuringTheLook, process, harnessProcess: () => its, armed: kept.armed, record: kept.record });
      if (ending.throws === undefined) assert.equal((await walking).ended, ending.ended, name);
      else await assert.rejects(walking, (error) => error === ending.throws, name);
      assert.deepEqual(kept.current(), newersRecord, name);
    }
  }
});

test("a receiver retired by a newer one's arming leaves the member listening to the newer one", async () => {
  for (const [name, stopsOnceRetired] of Object.entries({ 'once it sees the newer one': false, 'asked to stop': true })) {
    const kept = keptRecord();
    let newerArmed = false;
    const newerArmsDuringTheLook = ({ timeout }, seen) => {
      if (!newerArmed) kept.arm({ kind: 'waiter-armed', session, waiter: NEWER, replaces: kept.armed(), at: seen.time, until: seen.time + 60_000, harness: HARNESS });
      newerArmed = true;
      seen.time += timeout;
    };
    const process = () => ({ stopped: stopsOnceRetired && newerArmed, sessionEnded: false });
    const asks = [];
    await walked({ harness: HARNESS_ROWS.claude }, { next: newerArmsDuringTheLook, process, armed: kept.armed, record: kept.record }, asks);
    const endedAt = asks.at(-1).time;
    assert.deepEqual([stateAt(kept, endedAt), kept.current().waiter], ['listening', NEWER.toString()], `${name}: ${JSON.stringify(kept.current())}`);
  }
});

test('a receiver that never armed, as its session had ended, records nothing', async () => {
  const asks = [];
  await walked({ harness: HARNESS_ROWS.claude }, { process: () => ({ stopped: false, sessionEnded: true }) }, asks);
  assert.deepEqual(asks.map(({ ask }) => ask), [ASKS.process]);
});

test("a receiver asked to stop watches its harness process for the board's harness-end bound, and where the process goes within it records its harness ended, so its member reads offline", async () => {
  const kept = keptRecord();
  const asks = [];
  let stoppedAt;
  const process = (_ask, { looks, time }) => {
    if (looks > 0) stoppedAt ??= time;
    return { stopped: looks > 0, sessionEnded: stoppedAt !== undefined && time >= stoppedAt + HARNESS_END_MS / 2 };
  };
  const outcome = await walked({ harness: HARNESS_ROWS.agy }, { process, armed: kept.armed, record: kept.record }, asks);
  assert.equal(outcome.ended, 'stopped');
  assert.deepEqual(recordedKinds(asks).filter((kind) => kind !== 'wait').slice(-2), ['harness-ended', 'waiter-ended']);
  assert.equal(stateAt(kept, asks.at(-1).time), 'offline');
});

test("a receiver asked to stop whose harness process lives past the harness-end bound records only its waiter ended, once it has watched for the bound", async () => {
  const kept = keptRecord();
  const asks = [];
  let stoppedAt;
  const process = (_ask, { looks, time }) => {
    if (looks > 0) stoppedAt ??= time;
    return { stopped: looks > 0, sessionEnded: false };
  };
  await walked({ harness: HARNESS_ROWS.agy }, { process, armed: kept.armed, record: kept.record }, asks);
  const ends = recorded(asks).filter(({ kind }) => kind !== 'waiter-armed');
  assert.deepEqual(ends.map(({ kind }) => kind), ['waiter-ended']);
  assert.ok(ends[0].at >= stoppedAt + HARNESS_END_MS, `${ends[0].at} < ${stoppedAt} + ${HARNESS_END_MS}`);
  assert.equal(stateAt(kept, ends[0].at), 'deaf');
});
