import { test } from './watchdog.mjs';
import assert from 'node:assert/strict';
import { BoardId } from '../src/ids.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { wakeRoom, wakeText } from '../src/receiver/frame.mjs';
import { HARNESS_ROWS } from '../src/receiver/harness-rows.mjs';
import { RENEWALS_PER_LEASE } from '../src/receiver/waiter-record.mjs';
import { boardHolding, critic, frameFor, HARNESS, laterSession, messageSaying, PRESENCE_MS, receiveWith, session } from './receiver/memory-board.mjs';
import { SessionId } from '../src/session-id.mjs';
import { stateOf } from '../src/member-state.mjs';
import { systemClock } from '../src/system-clock.mjs';
import { timeText } from '../src/time-forms.mjs';

const refusedAs = (code) => (error) => error instanceof BoardRefusal && error.code === code;

test('an exit row commits one wake handing each unread message to its session, hands them over in it, oldest first, settles nothing, and ends', async () => {
  const [message, later] = [messageSaying('ready'), messageSaying('later')];
  const board = boardHolding([message, later]);
  const outcome = await receiveWith(board, { harness: HARNESS_ROWS.claude });
  assert.deepEqual(outcome, { handedOver: [message.id.toString(), later.id.toString()], failed: [], ended: 'handed-over', exit: { stream: 'stderr', status: 2, text: wakeText([frameFor(message), frameFor(later)], 0) } });
  assert.deepEqual(board.handedTo(session), [message.id.toString(), later.id.toString()]);
});

test('a receiver never hands its session a message already handed to it, read or not, and hands the next', async () => {
  const [first, next] = [messageSaying('handed to this session'), messageSaying('after it')];
  const messages = [first];
  const board = boardHolding(messages);
  await receiveWith(board, { harness: HARNESS_ROWS.claude });
  messages.push(next);
  const outcome = await receiveWith(board, { harness: HARNESS_ROWS.claude });
  assert.deepEqual([outcome.handedOver, outcome.ended], [[next.id.toString()], 'handed-over']);
  assert.deepEqual((await receiveWith(board, { harness: HARNESS_ROWS.claude, timeout: 1000 })).handedOver, []);
});

test('a message handed to a session that ended unread is handed to the next session', async () => {
  const message = messageSaying('never read');
  const board = boardHolding([message]);
  await receiveWith(board, { harness: HARNESS_ROWS.claude });
  const outcome = await receiveWith(board, { harness: HARNESS_ROWS.claude, session: laterSession });
  assert.deepEqual([outcome.handedOver, outcome.ended], [[message.id.toString()], 'handed-over']);
});

test('a receiver that starts a new run of its session is handed again what its earlier run was handed and never read, once', async () => {
  const message = messageSaying('lost with its process');
  const board = boardHolding([message]);
  await receiveWith(board, { harness: HARNESS_ROWS.claude });
  assert.deepEqual((await receiveWith(board, { harness: HARNESS_ROWS.claude, timeout: 1000 })).handedOver, []);
  assert.deepEqual((await receiveWith(board, { harness: HARNESS_ROWS.claude, newRun: true })).handedOver, [message.id.toString()]);
  assert.deepEqual((await receiveWith(board, { harness: HARNESS_ROWS.claude, timeout: 1000 })).handedOver, []);
});

test('a receiver starting a new run arms itself before it starts the run, and starts it before it waits for anything', async () => {
  const board = boardHolding([messageSaying('hi')]);
  await receiveWith(board, { harness: HARNESS_ROWS.claude, newRun: true });
  assert.deepEqual(board.calls.map(([name]) => name), ['arm', 'recordBaseline', 'startRun', 'lastWake', 'nextUnread', 'nextUnread', 'unreadCount', 'commitWake', 'facts', 'recordBaseline']);
});

test('a receiver asks whether a message is read as its member, its recipient', async () => {
  const message = messageSaying('mine');
  const board = boardHolding([message]);
  await receiveWith(board, { harness: HARNESS_ROWS.claude });
  assert.deepEqual(board.calls.filter(([name]) => name === 'facts'), [['facts', message.id.toString(), critic.toString()]]);
});

test('a wake whose commit is refused, as another receiver of the session handed one of its messages first, is not made; the receiver looks again and hands the rest', async () => {
  const [taken, next] = [messageSaying('handed by another receiver'), messageSaying('next')];
  const board = boardHolding([taken, next], { committedFirstElsewhere: [taken.id] });
  const outcome = await receiveWith(board, { harness: HARNESS_ROWS.claude });
  assert.deepEqual([outcome.handedOver, outcome.ended, outcome.exit.text], [[next.id.toString()], 'handed-over', wakeText([frameFor(next)], 0)]);
  assert.deepEqual(board.calls.filter(([name]) => name === 'commitWake').map(([, , ids]) => ids), [[taken.id.toString(), next.id.toString()], [next.id.toString()]]);
});

test('a receiver leaves out of its wake a message whose read the board holds once the wake is committed, and hands the rest', async () => {
  const [readMeanwhile, next] = [messageSaying('read by its session as this receiver took it'), messageSaying('next')];
  const board = boardHolding([readMeanwhile, next], { readWhileCommitting: [readMeanwhile.id] });
  const outcome = await receiveWith(board, { harness: HARNESS_ROWS.claude });
  assert.deepEqual([outcome.handedOver, outcome.ended, outcome.exit.text], [[next.id.toString()], 'handed-over', wakeText([frameFor(next)], 0)]);
});

test('a receiver whose wake cannot be committed hands nothing over, and leaves nothing handed to its session nor any wake recorded', async () => {
  const messages = [messageSaying('one'), messageSaying('two')];
  const board = boardHolding(messages, { commitFails: new Error('disk full') });
  await assert.rejects(receiveWith(board, { harness: HARNESS_ROWS.claude }), /disk full/);
  assert.deepEqual([board.wakes, board.handedTo(session)], [[], []]);
});

test('a receiver whose board fails once its wake is committed still makes the wake, so nothing committed is stranded', async () => {
  const messages = [messageSaying('one'), messageSaying('two')];
  const board = boardHolding(messages, { failsOnceCommitted: new BoardRefusal('no-board', 'the board went away') });
  const outcome = await receiveWith(board, { harness: HARNESS_ROWS.claude });
  assert.deepEqual([outcome.handedOver, outcome.exit.text], [messages.map(({ id }) => id.toString()), wakeText(messages.map((message) => frameFor(message)), 0)]);
});

test("a fault in the receiver's own code while it asks after a committed wake's reads is not taken for the board's failure", async () => {
  const board = boardHolding([messageSaying('one')], { failsOnceCommitted: new TypeError('a fault in the code') });
  await assert.rejects(receiveWith(board, { harness: HARNESS_ROWS.claude }), TypeError);
});

test('a receiver arms itself, and records its arming, before it waits for anything, writes nothing while it gathers a wake, and commits the wake before it makes it', async () => {
  const board = boardHolding([messageSaying('hi')]);
  await receiveWith(board, { harness: HARNESS_ROWS.pi });
  assert.deepEqual(board.calls.map(([name]) => name), ['arm', 'recordBaseline', 'lastWake', 'nextUnread', 'nextUnread', 'unreadCount', 'commitWake', 'facts', 'recordBaseline']);
});

test("a receiver records its arming at once after it arms: itself as the member's waiter, the harness process it serves, and a lease of the board's presence lease", async () => {
  const receiver = BoardId.fresh(systemClock);
  const recorded = [];
  const board = boardHolding([], { duringWait: () => { recorded.push(board.record()); } });
  const armedAt = board.now();
  await receiveWith(board, { harness: HARNESS_ROWS.codex, receiver, timeout: 1000, effects: { run: async () => ({ status: 0 }) } });
  assert.deepEqual(board.calls.slice(0, 2), [['arm', critic.toString()], ['recordBaseline', 'waiter-armed', 0, PRESENCE_MS]]);
  assert.deepEqual(recorded[0], { session: session.toString(), waiter: receiver.toString(), until: timeText(armedAt + PRESENCE_MS), waiterSince: timeText(armedAt), harness: HARNESS, turn: 'out', baselineChangedAt: timeText(armedAt) });
});

test('a receiver whose harness process cannot be read records its arming naming no harness process', async () => {
  const recorded = [];
  const board = boardHolding([], { duringWait: () => { recorded.push(board.record()); } });
  await receiveWith(board, { harness: HARNESS_ROWS.codex, timeout: 1000, effects: { run: async () => ({ status: 0 }), harnessProcess: async () => undefined } });
  assert.deepEqual([recorded[0].waiter !== undefined, 'harness' in recorded[0]], [true, false]);
});

test('a receiver whose session ends records its harness process ended, naming the process its arming recorded', async () => {
  let ended = false;
  const harnesses = [HARNESS, { ...HARNESS, pid: HARNESS.pid + 1 }];
  const board = boardHolding([], { duringWait: () => { ended = true; } });
  const outcome = await receiveWith(board, { harness: HARNESS_ROWS.claude, effects: { sessionEnded: () => ended, harnessProcess: async () => harnesses.shift() } });
  assert.equal(outcome.ended, 'session-ended');
  assert.deepEqual([board.record().harness, board.record().ended], [HARNESS, timeText(board.now())]);
});

test('a receiver whose harness process cannot be read records its harness ended when its session ends, so the member reads offline', async () => {
  let ended = false;
  const board = boardHolding([], { duringWait: () => { ended = true; } });
  const outcome = await receiveWith(board, { harness: HARNESS_ROWS.claude, effects: { sessionEnded: () => ended, harnessProcess: async () => undefined } });
  assert.equal(outcome.ended, 'session-ended');
  assert.deepEqual([board.record().harness, board.record().ended], [undefined, timeText(board.now())]);
  assert.equal(stateOf(board.record(), { now: board.now(), harnessLives: 'unknown' }).state, 'offline');
});

test('a receiver asked to stop in the same wait as its session ends records its harness process ended, as its session has ended whatever it saw first', async () => {
  let ended = false;
  const board = boardHolding([], { duringWait: () => { ended = true; } });
  const outcome = await receiveWith(board, { harness: HARNESS_ROWS.claude, effects: { stopped: () => ended, sessionEnded: () => ended } });
  assert.equal(outcome.ended, 'stopped');
  assert.deepEqual([board.record().harness, board.record().ended], [HARNESS, timeText(board.now())]);
});

test('a receiver ended by a thrown error once its session has ended records its harness process ended, and throws its error', async () => {
  const broken = new BoardRefusal('unreachable', 'the board went away');
  const board = boardHolding([messageSaying('hi')], { commitFails: broken });
  const endsAsTheWakeIsCommitted = { sessionEnded: () => board.calls.some(([operation]) => operation === 'commitWake') };
  await assert.rejects(receiveWith(board, { harness: HARNESS_ROWS.claude, effects: endsAsTheWakeIsCommitted }), (error) => error === broken);
  assert.deepEqual([board.record().harness, board.record().ended], [HARNESS, timeText(board.now())]);
});

test('a receiver whose session has ended before it arms does not arm, so it retires no one', async () => {
  const board = boardHolding([messageSaying('hi')]);
  const outcome = await receiveWith(board, { harness: HARNESS_ROWS.claude, effects: { sessionEnded: () => true } });
  assert.deepEqual(outcome, { handedOver: [], failed: [], ended: 'session-ended' });
  assert.deepEqual(board.calls, []);
});

test('a command row hands the unread messages over in one wake, committed for its session before, goes on until its timeout, and never queues them on that session again', async () => {
  const [first, second] = [messageSaying('one'), messageSaying('two')];
  const board = boardHolding([first, second]);
  const ran = [];
  const recordedWhenRun = [];
  const codexSession = SessionId.parse('codex-thread');
  const run = async (argv) => {
    ran.push(argv);
    recordedWhenRun.push(board.handedTo(codexSession));
    return { status: 0 };
  };
  const outcome = await receiveWith(board, { harness: HARNESS_ROWS.codex, session: codexSession, timeout: 1000, effects: { run } });
  assert.deepEqual(outcome, { handedOver: [first.id.toString(), second.id.toString()], failed: [], ended: 'timeout' });
  assert.deepEqual(ran, [['codex', 'queue', '--thread', 'codex-thread', '--message', wakeText([frameFor(first), frameFor(second)], 0)]]);
  assert.deepEqual(await receiveWith(board, { harness: HARNESS_ROWS.codex, session: codexSession, timeout: 1000, effects: { run } }), { handedOver: [], failed: [], ended: 'timeout' });
  assert.equal(ran.length, 1, 'a receiver started again on the same thread queues nothing again');
  assert.deepEqual(recordedWhenRun, [[first.id.toString(), second.id.toString()]]);
});

test('a codex hand-over that fails is reported failed for each message it held, and is handed again at the next look, with what came meanwhile', async () => {
  const [failedOnce, next] = [messageSaying('one'), messageSaying('two')];
  const messages = [failedOnce];
  const board = boardHolding(messages);
  const ran = [];
  const run = async (argv) => {
    ran.push(argv.at(-1));
    if (ran.length > 1) return { status: 0 };
    messages.push(next);
    return { status: 1 };
  };
  const outcome = await receiveWith(board, { harness: HARNESS_ROWS.codex, timeout: 5000, effects: { run } });
  assert.deepEqual(outcome, { handedOver: [failedOnce.id.toString(), next.id.toString()], failed: [{ id: failedOnce.id.toString(), status: 1 }], ended: 'timeout' });
  assert.deepEqual(ran, [wakeText([frameFor(failedOnce)], 0), wakeText([frameFor(failedOnce), frameFor(next)], 0)]);
  assert.deepEqual(board.handedTo(session), [failedOnce.id.toString(), next.id.toString()]);
});

test("a message larger than its row carries is handed over bounded, within the row's limit", async () => {
  const big = messageSaying('x'.repeat(300_000));
  const board = boardHolding([big]);
  const ran = [];
  await receiveWith(board, { harness: HARNESS_ROWS.codex, timeout: 10, effects: { run: async (argv) => { ran.push(argv); return { status: 0 }; } } });
  assert.equal(ran.length, 1);
  assert.equal(ran[0].at(-1), wakeText([frameFor(big, wakeRoom(HARNESS_ROWS.codex.maxBytes))], 0));
  assert.ok(Buffer.byteLength(ran[0].at(-1)) <= HARNESS_ROWS.codex.maxBytes);
});

test('a receiver that a newer one displaces while it waits hands nothing over', async () => {
  const board = boardHolding([messageSaying('for the newer one')], { duringWait: ({ arm }) => arm(BoardId.fresh(systemClock)) });
  assert.deepEqual(await receiveWith(board, { harness: HARNESS_ROWS.claude }), { handedOver: [], failed: [], ended: 'newer-receiver' });
});

test('a receiver that a newer one displaces while it gathers a wake commits nothing and hands nothing over, so the newer one of the same run hands every message', async () => {
  const [first, second] = [messageSaying('gathered'), messageSaying('left for the newer one')];
  const looks = (calls) => calls.filter(([name]) => name === 'nextUnread').length;
  const board = boardHolding([first, second], { duringWait: ({ arm, calls }) => { if (looks(calls) === 2) arm(BoardId.fresh(systemClock)); } });
  assert.deepEqual(await receiveWith(board, { harness: HARNESS_ROWS.claude }), { handedOver: [], failed: [], ended: 'newer-receiver' });
  assert.deepEqual([board.handedTo(session), board.wakes], [[], []]);
  assert.deepEqual((await receiveWith(board, { harness: HARNESS_ROWS.claude })).handedOver, [first.id.toString(), second.id.toString()]);
});

test('a receiver whose arming the board no longer holds ends as not armed, not as displaced by a newer one', async () => {
  const board = boardHolding([messageSaying('for no one')], { duringWait: ({ arm }) => arm(undefined) });
  assert.deepEqual(await receiveWith(board, { harness: HARNESS_ROWS.claude }), { handedOver: [], failed: [], ended: 'not-armed' });
});

test('a receiver whose session has ended, or that is asked to stop, while it waits hands nothing over', async () => {
  for (const [ending, ended] of [['sessionEnded', 'session-ended'], ['stopped', 'stopped']]) {
    let now = false;
    const board = boardHolding([messageSaying('nobody to see it')], { duringWait: () => { now = true; } });
    const outcome = await receiveWith(board, { harness: HARNESS_ROWS.claude, effects: { [ending]: () => now } });
    assert.deepEqual(outcome, { handedOver: [], failed: [], ended });
  }
});

test("a receiver with nothing unread renews its waiter lease while it waits, for the board's presence lease and a third of it apart from its arming, until its timeout", async () => {
  const board = boardHolding([]);
  const presence = 9000;
  const outcome = await receiveWith(board, { harness: HARNESS_ROWS.codex, presence, timeout: 3 * presence, effects: { run: async () => ({ status: 0 }) } });
  assert.deepEqual(outcome, { handedOver: [], failed: [], ended: 'timeout' });
  const written = board.calls.filter(([name]) => name === 'recordBaseline').map(([, kind, at, lease]) => ({ kind, at, lease }));
  assert.deepEqual([written[0].kind, written.at(-1).kind], ['waiter-armed', 'waiter-ended']);
  const leases = written.slice(0, -1);
  assert.ok(leases.slice(1).every(({ kind }) => kind === 'renewed') && leases.every(({ lease }) => lease === presence), JSON.stringify(written));
  const gaps = leases.slice(1).map(({ at }, index) => at - leases[index].at);
  assert.ok(leases.length >= 3 * RENEWALS_PER_LEASE && gaps.every((gap) => gap === presence / RENEWALS_PER_LEASE), JSON.stringify(written));
});

test('a receiver with nothing unread waits out its whole timeout, and no longer, before it ends', async () => {
  const board = boardHolding([]);
  const started = board.now();
  const outcome = await receiveWith(board, { harness: HARNESS_ROWS.codex, timeout: 45_000, effects: { run: async () => ({ status: 0 }) } });
  assert.deepEqual([outcome.ended, board.now() - started], ['timeout', 45_000]);
});

test('a receiver given no session is refused before anything is armed', async () => {
  const board = boardHolding([]);
  await assert.rejects(receiveWith(board, { harness: HARNESS_ROWS.claude, session: undefined }), refusedAs('bad-record'));
  await assert.rejects(receiveWith(board, { harness: HARNESS_ROWS.claude, session: 'the-session' }), refusedAs('bad-record'));
  assert.deepEqual(board.calls, []);
});
