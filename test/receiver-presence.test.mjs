import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { BoardId } from '../src/ids.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { HARNESS_ROWS } from '../src/receiver/harness-rows.mjs';
import { systemClock } from '../src/system-clock.mjs';
import { boardHolding, critic, messageSaying, receiveWith } from './support/values/receiver/memory-board.mjs';

const withdrawals = (board) => board.calls.filter(([name, , ttl]) => name === 'heartbeat' && ttl === 0);
const succeeding = { run: async () => ({ status: 0 }) };
const asATerminalWritesIt = (text) => Buffer.byteLength(text.replaceAll('\n', '\r\n'));

test("a wake of short lines stays within the agy bound counted with two-byte line ends, however many more wait", async () => {
  const lines = Array.from({ length: 60 }, (_, index) => messageSaying(`${index}\n`.repeat(40)));
  const outcome = await receiveWith(boardHolding(lines), { harness: HARNESS_ROWS.agy });
  assert.equal(outcome.ended, 'handed-over');
  assert.ok(outcome.handedOver.length > 1 && outcome.handedOver.length < lines.length, String(outcome.handedOver.length));
  assert.ok(asATerminalWritesIt(outcome.exit.text) <= HARNESS_ROWS.agy.maxBytes, String(asATerminalWritesIt(outcome.exit.text)));
});

test('a message larger than the agy bound is handed over bounded within it as the terminal writes it', async () => {
  const big = messageSaying('a line\n'.repeat(5000));
  const outcome = await receiveWith(boardHolding([big]), { harness: HARNESS_ROWS.agy });
  assert.deepEqual(outcome.handedOver, [big.id.toString()]);
  assert.ok(asATerminalWritesIt(outcome.exit.text) <= HARNESS_ROWS.agy.maxBytes, String(asATerminalWritesIt(outcome.exit.text)));
  assert.ok(outcome.exit.text.includes(`board show ${big.id}`), outcome.exit.text.slice(-400));
});

test('a receiver that ends as its member\'s armed one withdraws the member\'s presence before it returns, for each way it ends', async () => {
  let ending = false;
  const endings = {
    'an exit row handing over': { harness: HARNESS_ROWS.claude, messages: [messageSaying('hi')] },
    'a command row at its timeout': { harness: HARNESS_ROWS.codex, messages: [], timeout: 100, effects: succeeding },
    'a receiver that renews': { harness: { ...HARNESS_ROWS.claude, longestWait: 100 }, messages: [] },
    'a session that ended': { harness: HARNESS_ROWS.claude, messages: [messageSaying('hi')], wait: () => { ending = true; }, effects: { sessionEnded: () => ending } },
    'a receiver asked to stop': { harness: HARNESS_ROWS.claude, messages: [messageSaying('hi')], wait: () => { ending = true; }, effects: { stopped: () => ending } },
  };
  for (const [name, { messages, wait, ...input }] of Object.entries(endings)) {
    ending = false;
    const board = boardHolding(messages, wait === undefined ? {} : { duringWait: wait });
    await receiveWith(board, input);
    assert.deepEqual(withdrawals(board).map(([, member]) => member), [critic.toString()], name);
    assert.equal(board.calls.at(-1)[0], 'heartbeat', name);
  }
});

test('a receiver that ends by a thrown error, as its member\'s armed one, withdraws the member\'s presence and throws the error', async () => {
  const refusal = new BoardRefusal('no-board', 'the board refused mid-wait');
  const board = boardHolding([], { duringWait: () => { throw refusal; } });
  await assert.rejects(receiveWith(board, { harness: HARNESS_ROWS.claude }), (error) => error === refusal);
  assert.deepEqual(withdrawals(board).map(([, member]) => member), [critic.toString()]);
});

test('a withdrawal that fails after a thrown error does not hide the error', async () => {
  const refusal = new BoardRefusal('no-board', 'the board refused mid-wait');
  const board = boardHolding([], { duringWait: () => { throw refusal; }, withdrawalFails: new Error('the withdrawal failed too') });
  await assert.rejects(receiveWith(board, { harness: HARNESS_ROWS.claude }), (error) => error === refusal);
  assert.equal(withdrawals(board).length, 1);
});

test('a receiver a newer one retired, then ended by a thrown error, leaves the member present', async () => {
  const refusal = new BoardRefusal('no-board', 'the board refused mid-wait');
  const board = boardHolding([], { duringWait: ({ arm }) => { arm(BoardId.fresh(systemClock)); throw refusal; } });
  await assert.rejects(receiveWith(board, { harness: HARNESS_ROWS.claude }), (error) => error === refusal);
  assert.deepEqual(withdrawals(board), []);
});

test('a receiver that a newer one retired leaves the member present, as the newer one keeps it', async () => {
  const board = boardHolding([messageSaying('for the newer one')], { duringWait: ({ arm }) => arm(BoardId.fresh(systemClock)) });
  assert.equal((await receiveWith(board, { harness: HARNESS_ROWS.claude })).ended, 'newer-receiver');
  assert.deepEqual(withdrawals(board), []);
});

test('a receiver that never armed, as its session had ended, withdraws nothing', async () => {
  const board = boardHolding([]);
  await receiveWith(board, { harness: HARNESS_ROWS.claude, effects: { sessionEnded: () => true } });
  assert.deepEqual(board.calls, []);
});
