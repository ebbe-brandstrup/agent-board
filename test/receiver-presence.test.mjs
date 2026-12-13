import { test } from './watchdog.mjs';
import assert from 'node:assert/strict';
import { BoardId } from '../src/ids.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { HARNESS_ROWS } from '../src/receiver/harness-rows.mjs';
import { systemClock } from '../src/system-clock.mjs';
import { stateOf } from '../src/member-state.mjs';
import { boardHolding, critic, HARNESS, messageSaying, receiveWith, session } from './receiver/memory-board.mjs';

const withdrawals = (board) => board.calls.filter(([name, kind]) => name === 'recordBaseline' && kind === 'waiter-ended');
const withdrawn = (record) => record.waiter === undefined && record.until === record.baselineChangedAt;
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
    assert.equal(withdrawals(board).length, 1, name);
    assert.deepEqual(board.calls.at(-1).slice(0, 2), ['recordBaseline', 'waiter-ended'], name);
    assert.ok(withdrawn(board.record()), `${name}: ${JSON.stringify(board.record())}`);
  }
});

test('a receiver that ends by a thrown error, as its member\'s armed one, withdraws the member\'s presence and throws the error', async () => {
  const refusal = new BoardRefusal('no-board', 'the board refused mid-wait');
  const board = boardHolding([], { duringWait: () => { throw refusal; } });
  await assert.rejects(receiveWith(board, { harness: HARNESS_ROWS.claude }), (error) => error === refusal);
  assert.equal(withdrawals(board).length, 1);
  assert.ok(withdrawn(board.record()), JSON.stringify(board.record()));
});

test('a withdrawal that fails after a thrown error does not hide the error', async () => {
  const refusal = new BoardRefusal('no-board', 'the board refused mid-wait');
  const board = boardHolding([], { duringWait: () => { throw refusal; }, withdrawalFails: new Error('the withdrawal failed too') });
  await assert.rejects(receiveWith(board, { harness: HARNESS_ROWS.claude }), (error) => error === refusal);
  assert.equal(withdrawals(board).length, 1);
});

test("a receiver retired by a newer one changes nothing of the newer one's record, whichever way a retired receiver ends, whether or not the two name their harness processes", async () => {
  const newer = BoardId.fresh(systemClock);
  const refusal = new BoardRefusal('no-board', 'the board refused mid-wait');
  const harnessesOf = {
    'each naming its harness process': { its: HARNESS, newers: { ...HARNESS, pid: HARNESS.pid + 1 } },
    'neither naming one, as where start times cannot be read': { its: undefined, newers: undefined },
  };
  const endings = {
    'once it sees the newer one': { ended: 'newer-receiver' },
    'as its session ends': { effects: { sessionEnded: true }, ended: 'session-ended' },
    'asked to stop': { effects: { stopped: true }, ended: 'stopped' },
    'by a thrown error once its session has ended': { effects: { sessionEnded: true }, throws: refusal },
  };
  for (const [harnessesNamed, { its, newers }] of Object.entries(harnessesOf)) {
    for (const [endingNamed, ending] of Object.entries(endings)) {
      const name = `${harnessesNamed}, ${endingNamed}`;
      let newerArmed = false;
      const newersRecord = [];
      const board = boardHolding([], {
        duringWait: async ({ arm, recordBaseline }) => {
          if (newerArmed) return;
          newerArmed = true;
          arm(newer);
          const at = board.now();
          newersRecord.push(await recordBaseline(critic, { kind: 'waiter-armed', session, waiter: newer, at, until: at + 60_000, harness: newers }));
          if (ending.throws !== undefined) throw ending.throws;
        },
      });
      const seenAfterTheNewerArms = (flag) => () => newerArmed && ending.effects?.[flag] === true;
      const effects = { sessionEnded: seenAfterTheNewerArms('sessionEnded'), stopped: seenAfterTheNewerArms('stopped'), harnessProcess: async () => its };
      const receiving = receiveWith(board, { harness: HARNESS_ROWS.claude, effects });
      if (ending.throws === undefined) assert.equal((await receiving).ended, ending.ended, name);
      else await assert.rejects(receiving, (error) => error === ending.throws, name);
      assert.deepEqual(board.record(), newersRecord[0], name);
    }
  }
});

test("a receiver retired by a newer one that is armed and has not yet recorded its arming leaves the member listening, and the newer one's arming then takes the record", async () => {
  const newer = BoardId.fresh(systemClock);
  let newerArmed = false;
  for (const [name, effects] of Object.entries({ 'once it sees the newer one': {}, 'asked to stop': { stopped: () => newerArmed } })) {
    newerArmed = false;
    const retired = boardHolding([], { duringWait: ({ arm }) => { if (!newerArmed) arm(newer); newerArmed = true; } });
    await receiveWith(retired, { harness: HARNESS_ROWS.claude, effects });
    assert.equal(stateOf(retired.record(), { now: retired.now(), harnessLives: 'alive' }).state, 'listening', `${name}: ${JSON.stringify(retired.record())}`);
    const at = retired.now();
    const newers = await retired.port.recordBaseline(critic, { kind: 'waiter-armed', session, waiter: newer, at, until: at + 60_000, harness: { ...HARNESS, pid: HARNESS.pid + 1 } });
    assert.equal(newers.waiter, newer.toString(), name);
  }
});

test('a receiver that never armed, as its session had ended, withdraws nothing', async () => {
  const board = boardHolding([]);
  await receiveWith(board, { harness: HARNESS_ROWS.claude, effects: { sessionEnded: () => true } });
  assert.deepEqual(board.calls, []);
});
