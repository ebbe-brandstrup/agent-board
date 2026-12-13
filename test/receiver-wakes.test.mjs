import { test } from './watchdog.mjs';
import assert from 'node:assert/strict';
import { framedIds, RENEWAL_NOTE, wakeText } from '../src/receiver/frame.mjs';
import { HARNESS_ROWS } from '../src/receiver/harness-rows.mjs';
import { boardHolding, frameFor, HARNESS, INTERVAL, messageSaying, PRESENCE_MS, receiveWith, session } from './receiver/memory-board.mjs';

const renewed = (stream, status) => ({ handedOver: [], failed: [], ended: 'renewed', exit: { stream, status, text: RENEWAL_NOTE } });

/** Messages of one size, and the bound of a row whose wake holds exactly `fit` of them, however many more wait. */
function backlogOf(count, fit) {
  const messages = Array.from({ length: count }, (_, index) => messageSaying(`${String(index).padStart(4, '0')} ${'x'.repeat(2000)}`));
  const maxBytes = Buffer.byteLength(wakeText(messages.slice(0, fit).map((message) => frameFor(message)), Number.MAX_SAFE_INTEGER));
  return { messages, harness: { ...HARNESS_ROWS.claude, maxBytes } };
}

/** A claude row whose longest wait is short enough for a case to reach. */
const claudeWaitingAtMost = (longestWait) => ({ ...HARNESS_ROWS.claude, longestWait });

test("a receiver at its row's longest wait commits a wake of no message and hands over the note that renews it, with or without a longer timeout", async () => {
  for (const timeout of [Infinity, 60_000]) {
    const board = boardHolding([]);
    assert.deepEqual(await receiveWith(board, { harness: claudeWaitingAtMost(5000), timeout }), renewed('stderr', 2), String(timeout));
    assert.deepEqual([board.wakes, board.handedTo(session)], [[5000], []], String(timeout));
  }
});

test("a receiver counts its row's longest wait from its start, before it reads its harness process and arms, as the harness counts the hook's time from the hook's start", async () => {
  const board = boardHolding([]);
  const slowToReadItsHarness = { harnessProcess: async () => { await board.sleep(4000); return HARNESS; } };
  assert.deepEqual(await receiveWith(board, { harness: claudeWaitingAtMost(5000), effects: slowToReadItsHarness }), renewed('stderr', 2));
  assert.deepEqual(board.wakes, [5000]);
});

test("a timeout before the row's longest wait ends the receiver quietly, waking nothing, whatever its row", async () => {
  for (const harness of [claudeWaitingAtMost(5000), HARNESS_ROWS.pi, HARNESS_ROWS.codex]) {
    const board = boardHolding([]);
    assert.deepEqual(await receiveWith(board, { harness, timeout: 1000, effects: { run: async () => ({ status: 0 }) } }), { handedOver: [], failed: [], ended: 'timeout' }, harness.handOver.by);
    assert.deepEqual(board.wakes, [], harness.handOver.by);
  }
});

test("no timeout makes a receiver wake its session more often than the interval: a run of receivers each given a short timeout wakes it never", async () => {
  const board = boardHolding([]);
  for (let receivers = 0; receivers < 5; receivers += 1) await receiveWith(board, { harness: claudeWaitingAtMost(5000), timeout: 1, interval: 10_000 });
  assert.deepEqual(board.wakes, []);
});

test('a renewal that follows a last wake another receiver has since made is refused, and its receiver ends as displaced, handing nothing over', async () => {
  const board = boardHolding([], { committedFirstElsewhere: [] });
  assert.deepEqual(await receiveWith(board, { harness: claudeWaitingAtMost(500) }), { handedOver: [], failed: [], ended: 'newer-receiver' });
  assert.equal(board.wakes.length, 1);
});

test('a renewal is not held back by the interval, and leaves the message the interval held unread and not handed, for the receiver it arms', async () => {
  const held = messageSaying('held by the interval');
  const board = boardHolding([held], { wokenAt: 0 });
  assert.deepEqual(await receiveWith(board, { harness: claudeWaitingAtMost(500), interval: 10_000 }), renewed('stderr', 2));
  assert.deepEqual([board.wakes, board.handedTo(session)], [[500], []]);
});

test("one wake holds the oldest unread messages that fit within its row's bound, hands each to the session's run, and says how many more wait, leaving those not handed on the board", async () => {
  const { messages, harness } = backlogOf(10, 3);
  const board = boardHolding(messages);
  const outcome = await receiveWith(board, { harness });
  const ids = messages.slice(0, 3).map(({ id }) => id.toString());
  assert.deepEqual([outcome.handedOver, outcome.exit.text], [ids, wakeText(messages.slice(0, 3).map((message) => frameFor(message)), 7)]);
  assert.deepEqual(board.handedTo(session), ids);
});

test('a backlog larger than a wake holds reaches the session in as many wakes as it needs, an interval apart, each within its bound and saying how many more wait', async () => {
  const { messages, harness } = backlogOf(20, 3);
  const board = boardHolding(messages);
  const wakes = [];
  for (;;) {
    const { handedOver, exit } = await receiveWith(board, { harness, timeout: 60_000 });
    if (exit === undefined) break;
    if (handedOver.length === 0) break;
    wakes.push({ ids: framedIds(exit.text).map(String), bytes: Buffer.byteLength(exit.text), says: exit.text.match(/\[(\d+) more messages? (?:is|are) waiting/)?.[1] });
  }
  assert.equal(wakes.length, Math.ceil(20 / 3));
  assert.deepEqual(wakes.flatMap(({ ids }) => ids), messages.map(({ id }) => id.toString()));
  assert.ok(wakes.every(({ bytes }) => bytes <= harness.maxBytes), JSON.stringify(wakes.map(({ bytes }) => bytes)));
  assert.deepEqual(wakes.map(({ says }) => says), ['17', '14', '11', '8', '5', '2', undefined]);
  const apart = board.wakes.slice(1, wakes.length).map((at, index) => at - board.wakes[index]);
  assert.ok(apart.every((gap) => gap >= INTERVAL), JSON.stringify(board.wakes));
});

test('a receiver does not wake its session before the interval since its last wake has passed, whichever receiver made it, and keeps its waiter lease renewed meanwhile', async () => {
  const message = messageSaying('arrived just after a wake');
  const board = boardHolding([message], { wokenAt: 0 });
  const interval = 3 * PRESENCE_MS;
  const outcome = await receiveWith(board, { harness: HARNESS_ROWS.claude, interval });
  assert.deepEqual(outcome.handedOver, [message.id.toString()]);
  assert.deepEqual(board.wakes, [interval]);
  const beats = board.calls.filter(([name, kind]) => name === 'recordBaseline' && ['waiter-armed', 'renewed'].includes(kind)).map(([, , at]) => at);
  assert.ok(beats.length >= 3 && beats.slice(1).every((at, index) => at - beats[index] < PRESENCE_MS), JSON.stringify(beats));
});

test('a receiver whose wake follows a last wake another receiver has since made commits nothing, and wakes its session an interval after that one', async () => {
  const message = messageSaying('waiting as another receiver woke the session');
  const board = boardHolding([message], { committedFirstElsewhere: [] });
  const outcome = await receiveWith(board, { harness: HARNESS_ROWS.claude });
  assert.deepEqual([outcome.handedOver, board.wakes], [[message.id.toString()], [0, INTERVAL]]);
});

test('a last wake recorded later than now holds a wake back for one interval at most', async () => {
  const board = boardHolding([messageSaying('waiting')], { wokenAt: 10 ** 12 });
  await receiveWith(board, { harness: HARNESS_ROWS.claude });
  assert.deepEqual(board.wakes, [INTERVAL]);
});

test('messages arriving one after another within an interval reach the session in one wake', async () => {
  const first = messageSaying('the first');
  const flood = Array.from({ length: 10 }, (_, index) => ({ ...messageSaying(`flood ${index}`), arrivesAt: 100 * (index + 1) }));
  const board = boardHolding([first, ...flood]);
  const ran = [];
  const outcome = await receiveWith(board, { harness: HARNESS_ROWS.codex, interval: 2000, timeout: 5000, effects: { run: async (argv) => { ran.push(argv.at(-1)); return { status: 0 }; } } });
  assert.deepEqual(ran.map((text) => framedIds(text).length), [1, 10]);
  assert.deepEqual(board.wakes, [0, 2000]);
  assert.equal(outcome.handedOver.length, 11);
});
