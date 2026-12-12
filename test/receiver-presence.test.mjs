import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { BoardRefusal } from '../src/refusal.mjs';
import { HARNESS_ROWS } from '../src/receiver/harness-rows.mjs';
import { ASKS } from '../src/receiver/receiver-walk.mjs';
import { messageSaying, NEWER, RECEIVER, walked, withdrawals } from './support/values/receiver/walked.mjs';

const asATerminalWritesIt = (text) => Buffer.byteLength(text.replaceAll('\n', '\r\n'));
const refusal = new BoardRefusal('no-board', 'the board refused mid-wait');
const refusingLooks = () => { throw refusal; };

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

test('a receiver that ends as its member\'s armed one withdraws the member\'s presence before it returns, for each way it ends', async () => {
  const endsOnceItLooked = (ending) => (_ask, { looks }) => ({ stopped: false, sessionEnded: false, [ending]: looks > 0 });
  const endings = {
    'an exit row handing over': [{ harness: HARNESS_ROWS.claude }, { unread: [messageSaying('hi')] }],
    'a command row at its timeout': [{ harness: HARNESS_ROWS.codex, timeout: 100 }, {}],
    'a receiver that renews': [{ harness: { ...HARNESS_ROWS.claude, longestWait: 100 } }, {}],
    'a session that ended': [{ harness: HARNESS_ROWS.claude }, { process: endsOnceItLooked('sessionEnded') }],
    'a receiver asked to stop': [{ harness: HARNESS_ROWS.claude }, { process: endsOnceItLooked('stopped') }],
  };
  for (const [name, [input, observations]] of Object.entries(endings)) {
    const asks = [];
    await walked(input, observations, asks);
    assert.equal(withdrawals(asks).length, 1, name);
    assert.deepEqual(asks.slice(-2).map(({ ask }) => ask), [ASKS.armed, ASKS.heartbeat], name);
    assert.equal(asks.at(-1).lease, 0, name);
  }
});

test('A15 a receiver that ends at its timeout withdraws its member\'s presence then, though the lease its last heartbeat wrote has not run out', async () => {
  const presence = 30_000;
  const asks = [];
  const outcome = await walked({ harness: HARNESS_ROWS.codex, timeout: 1000, presence }, {}, asks);
  assert.equal(outcome.ended, 'timeout');
  const beats = asks.filter(({ ask }) => ask === ASKS.heartbeat).map(({ lease, time }) => ({ lease, time }));
  assert.deepEqual(beats, [{ lease: presence, time: 0 }, { lease: 0, time: 1000 }]);
});

test('a receiver that ends by a thrown error, as its member\'s armed one, withdraws the member\'s presence and throws the error', async () => {
  const asks = [];
  await assert.rejects(walked({ harness: HARNESS_ROWS.claude }, { next: refusingLooks }, asks), (error) => error === refusal);
  assert.equal(withdrawals(asks).length, 1);
});

test('a withdrawal that fails after a thrown error does not hide the error', async () => {
  const asks = [];
  const heartbeat = ({ lease }) => {
    if (lease === 0) throw new Error('the withdrawal failed too');
  };
  await assert.rejects(walked({ harness: HARNESS_ROWS.claude }, { next: refusingLooks, heartbeat }, asks), (error) => error === refusal);
  assert.equal(withdrawals(asks).length, 1);
});

test('a receiver a newer one retired, then ended by a thrown error, leaves the member present', async () => {
  const asks = [];
  await assert.rejects(walked({ harness: HARNESS_ROWS.claude }, { next: refusingLooks, armed: (_ask, { looks }) => (looks === 0 ? RECEIVER : NEWER) }, asks), (error) => error === refusal);
  assert.deepEqual(withdrawals(asks), []);
});

test('a receiver that a newer one retired leaves the member present, as the newer one keeps it', async () => {
  const asks = [];
  const outcome = await walked({ harness: HARNESS_ROWS.claude }, { armed: (_ask, { looks }) => (looks === 0 ? RECEIVER : NEWER) }, asks);
  assert.equal(outcome.ended, 'newer-receiver');
  assert.deepEqual(withdrawals(asks), []);
});

test('a receiver that never armed, as its session had ended, withdraws nothing', async () => {
  const asks = [];
  await walked({ harness: HARNESS_ROWS.claude }, { process: () => ({ stopped: false, sessionEnded: true }) }, asks);
  assert.deepEqual(asks.map(({ ask }) => ask), [ASKS.process]);
});
