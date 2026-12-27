import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { framedIds, RENEWAL_NOTE, wakeText } from '../src/receiver/frame.mjs';
import { HARNESS_ROWS } from '../src/receiver/harness-rows.mjs';
import { ASKS, pauseBefore, WAIT_SLICE_MS } from '../src/receiver/receiver-walk.mjs';
import { frameFor, HARNESS, INTERVAL, messageSaying, PRESENCE_MS, recorded, session, walked } from './support/values/receiver/walked.mjs';

const renewed = (stream, status) => ({ handedOver: [], failed: [], ended: 'renewed', exit: { stream, status, text: RENEWAL_NOTE } });
const commits = (asks) => asks.filter(({ ask }) => ask === ASKS.commit);
const wakesAt = (asks) => commits(asks).map(({ at }) => at);

/** Messages of one size, and the bound of a row whose wake holds exactly `fit` of them, however many more wait. */
function backlogOf(count, fit, row = HARNESS_ROWS.claude) {
  const messages = Array.from({ length: count }, (_, index) => messageSaying(`${String(index).padStart(4, '0')} ${'x'.repeat(2000)}`));
  const maxBytes = Buffer.byteLength(wakeText(messages.slice(0, fit).map((message) => frameFor(message)), Number.MAX_SAFE_INTEGER));
  return { messages, harness: { ...row, maxBytes } };
}

/** A claude row whose longest wait is short enough for a case to reach. */
const claudeWaitingAtMost = (longestWait) => ({ ...HARNESS_ROWS.claude, longestWait });

test("a receiver at its row's longest wait commits a wake of no message and hands over the note that renews it, with or without a longer timeout", async () => {
  for (const timeout of [Infinity, 60_000]) {
    const asks = [];
    assert.deepEqual(await walked({ harness: claudeWaitingAtMost(5000), timeout }, {}, asks), renewed('stderr', 2), String(timeout));
    assert.deepEqual(commits(asks).map(({ at, ids, session: to }) => [at, ids, to]), [[5000, [], session]], String(timeout));
  }
});

test("a receiver counts its row's longest wait from its start, before it reads its harness process and arms, as the harness counts the hook's time from the hook's start", async () => {
  const slowToReadItsHarness = (_ask, seen) => {
    seen.time += 4000;
    return HARNESS;
  };
  const asks = [];
  assert.deepEqual(await walked({ harness: claudeWaitingAtMost(5000) }, { harnessProcess: slowToReadItsHarness }, asks), renewed('stderr', 2));
  assert.deepEqual(wakesAt(asks), [5000]);
});

test("a timeout before the row's longest wait ends the receiver quietly, waking nothing, whatever its row", async () => {
  for (const harness of [claudeWaitingAtMost(5000), HARNESS_ROWS.pi, HARNESS_ROWS.codex]) {
    const asks = [];
    assert.deepEqual(await walked({ harness, timeout: 1000 }, {}, asks), { handedOver: [], failed: [], ended: 'timeout' }, harness.handOver.by);
    assert.deepEqual(commits(asks), [], harness.handOver.by);
  }
});

test("a receiver makes no wake before its row's earliest wake, counted from its start: a message that waits is neither committed nor handed over until then", async () => {
  const waiting = messageSaying('waiting as the receiver starts');
  const slowToReadItsHarness = (_ask, seen) => {
    seen.time += 400;
    return HARNESS;
  };
  const asks = [];
  const outcome = await walked({ harness: { ...HARNESS_ROWS.agy, earliestWake: 1500 } }, { unread: [waiting], harnessProcess: slowToReadItsHarness }, asks);
  assert.deepEqual([outcome.ended, outcome.handedOver], ['handed-over', [waiting.id.toString()]]);
  assert.deepEqual(wakesAt(asks), [1500]);
});

test("a message that comes after the row's earliest wake is handed over at once, and an interval that ends later than it still holds a wake back", async () => {
  const harness = { ...HARNESS_ROWS.agy, earliestWake: 1500 };
  const [later, held] = [[], []];
  await walked({ harness }, { unread: [{ ...messageSaying('later'), arrivesAt: 2000 }] }, later);
  await walked({ harness, interval: 4000 }, { unread: [messageSaying('held by the interval')], lastWake: () => 0 }, held);
  assert.deepEqual([wakesAt(later), wakesAt(held)], [[2000], [4000]]);
});

test('a renewal that follows a last wake another receiver has since made is refused, and its receiver ends as displaced, handing nothing over', async () => {
  const asks = [];
  assert.deepEqual(await walked({ harness: claudeWaitingAtMost(500) }, { commit: () => false }, asks), { handedOver: [], failed: [], ended: 'newer-receiver' });
  assert.equal(commits(asks).length, 1);
});

test('a renewal is not held back by the interval, and leaves the message the interval held unread and not handed, for the receiver it arms', async () => {
  const asks = [];
  assert.deepEqual(await walked({ harness: claudeWaitingAtMost(500), interval: 10_000 }, { unread: [messageSaying('held by the interval')], lastWake: () => 0 }, asks), renewed('stderr', 2));
  assert.deepEqual(commits(asks).map(({ at, ids }) => [at, ids]), [[500, []]]);
});

test("CAP2 one wake holds the oldest unread messages that fit within its row's bound, hands each to the session's run, and says how many more wait, leaving those not handed on the board", async () => {
  const { messages, harness } = backlogOf(10, 3);
  const asks = [];
  const outcome = await walked({ harness }, { unread: messages }, asks);
  const held = messages.slice(0, 3).map(({ id }) => id.toString());
  assert.deepEqual([outcome.handedOver, outcome.exit.text], [held, wakeText(messages.slice(0, 3).map((message) => frameFor(message)), 7)]);
  assert.deepEqual(commits(asks).map(({ ids }) => ids), [held]);
});

test('a backlog larger than a wake holds reaches the session in as many wakes as it needs, an interval apart, each within its bound and saying how many more wait', async () => {
  const { messages, harness } = backlogOf(20, 3, HARNESS_ROWS.codex);
  const asks = [];
  await walked({ harness, timeout: 60_000 }, { unread: messages }, asks);
  const wakes = asks.filter(({ ask }) => ask === ASKS.run).map(({ argv }) => argv.at(-1)).map((text) => ({ ids: framedIds(text).map(String), bytes: Buffer.byteLength(text), says: text.match(/\[(\d+) more messages? (?:is|are) waiting/)?.[1] }));
  assert.equal(wakes.length, Math.ceil(20 / 3));
  assert.deepEqual(wakes.flatMap(({ ids }) => ids), messages.map(({ id }) => id.toString()));
  assert.ok(wakes.every(({ bytes }) => bytes <= harness.maxBytes), JSON.stringify(wakes.map(({ bytes }) => bytes)));
  assert.deepEqual(wakes.map(({ says }) => says), ['17', '14', '11', '8', '5', '2', undefined]);
  const at = wakesAt(asks);
  assert.ok(at.length === wakes.length && at.slice(1).every((each, index) => each - at[index] >= INTERVAL), JSON.stringify(at));
});

test('a receiver does not wake its session before the interval since its last wake has passed, whichever receiver made it, and keeps its waiter lease renewed meanwhile', async () => {
  const message = messageSaying('arrived just after a wake');
  const interval = 3 * PRESENCE_MS;
  const asks = [];
  const outcome = await walked({ harness: HARNESS_ROWS.claude, interval }, { unread: [message], lastWake: () => 0 }, asks);
  assert.deepEqual([outcome.handedOver, wakesAt(asks)], [[message.id.toString()], [interval]]);
  const beats = recorded(asks).filter(({ kind }) => ['waiter-armed', 'renewed'].includes(kind)).map(({ at }) => at);
  assert.ok(beats.length >= 3 && beats.slice(1).every((at, index) => at - beats[index] < PRESENCE_MS), JSON.stringify(beats));
});

test('a receiver whose wake follows a last wake another receiver has since made commits nothing, and wakes its session an interval after that one', async () => {
  const message = messageSaying('waiting as another receiver woke the session');
  const [wokenBefore, wokenElsewhereAt] = [0, 600];
  const asks = [];
  const outcome = await walked({ harness: HARNESS_ROWS.claude }, {
    unread: [message],
    commit: (_ask, { commits: before }) => before > 0,
    lastWake: (_ask, { commits: before }) => (before === 0 ? wokenBefore : wokenElsewhereAt),
  }, asks);
  assert.deepEqual([outcome.handedOver, wakesAt(asks)], [[message.id.toString()], [wokenBefore + INTERVAL, wokenElsewhereAt + INTERVAL]]);
  assert.deepEqual(commits(asks).map(({ follows }) => follows), [wokenBefore, wokenElsewhereAt]);
});

test('a last wake recorded later than now holds a wake back for one interval at most', async () => {
  const asks = [];
  await walked({ harness: HARNESS_ROWS.claude }, { unread: [messageSaying('waiting')], lastWake: () => 10 ** 12 }, asks);
  assert.deepEqual(wakesAt(asks), [INTERVAL]);
});

test('CAP2 messages arriving one after another within an interval reach the session in one wake', async () => {
  const first = messageSaying('the first');
  const flood = Array.from({ length: 10 }, (_, index) => ({ ...messageSaying(`flood ${index}`), arrivesAt: 100 * (index + 1) }));
  const asks = [];
  const outcome = await walked({ harness: HARNESS_ROWS.codex, interval: 2000, timeout: 5000 }, { unread: [first, ...flood] }, asks);
  assert.deepEqual(asks.filter(({ ask }) => ask === ASKS.run).map(({ argv }) => framedIds(argv.at(-1)).length), [1, 10]);
  assert.deepEqual(wakesAt(asks), [0, 2000]);
  assert.equal(outcome.handedOver.length, 11);
});

test('a receiver the interval lets wake looks for a slice at most, and no later than its deadline or the next renewal of its waiter lease', () => {
  const now = 10_030;
  const far = now + 10 * WAIT_SLICE_MS;
  const looking = (times) => pauseBefore({ now, deadline: far, renewalDue: far, wakeFrom: now, ...times });
  assert.deepEqual(looking({}), { look: WAIT_SLICE_MS });
  assert.deepEqual(looking({ deadline: now + 130 }), { look: 130 });
  assert.deepEqual(looking({ renewalDue: now + 70 }), { look: 70 });
});

test('a receiver the interval holds back sleeps until the wake is allowed, a slice at most, and no later than its deadline or the next renewal of its waiter lease', () => {
  const now = 10_030;
  const far = now + 10 * WAIT_SLICE_MS;
  const sleeping = (times) => pauseBefore({ now, deadline: far, renewalDue: far, wakeFrom: far, ...times });
  assert.deepEqual(sleeping({ wakeFrom: now + 210 }), { sleep: 210 });
  assert.deepEqual(sleeping({}), { sleep: WAIT_SLICE_MS });
  assert.deepEqual(sleeping({ deadline: now + 130 }), { sleep: 130 });
  assert.deepEqual(sleeping({ renewalDue: now + 70 }), { sleep: 70 });
});

test('a receiver whose renewal or deadline has already passed waits no time, never a negative one', () => {
  const now = 10_030;
  assert.deepEqual([pauseBefore({ now, deadline: now + 1000, renewalDue: now - 40, wakeFrom: now + 500 }), pauseBefore({ now, deadline: now - 40, renewalDue: now + 1000, wakeFrom: now })], [{ sleep: 0 }, { look: 0 }]);
});

test('A54 a message returned after it was gathered is left out of the wake', async () => {
  const [returnedMeanwhile, next] = [messageSaying('returned as this receiver gathered it'), messageSaying('next')];
  const facts = ({ id }) => (id.equals(returnedMeanwhile.id) ? { delivered: 'then', returned: { at: 'later' } } : { delivered: 'then', undeliverable: { at: 'later' } });
  const asks = [];
  const outcome = await walked({ harness: HARNESS_ROWS.claude }, { unread: [returnedMeanwhile, next], facts }, asks);
  assert.deepEqual([outcome.handedOver, outcome.exit.text], [[next.id.toString()], wakeText([frameFor(next)], 0)]);
  assert.deepEqual(commits(asks).map(({ ids }) => ids), [[returnedMeanwhile, next].map(({ id }) => id.toString())]);
});
