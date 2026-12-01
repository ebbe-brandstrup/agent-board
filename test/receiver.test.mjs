import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { asPort } from '../src/adapter.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { framed } from '../src/receiver/frame.mjs';
import { HARNESS_ROWS } from '../src/receiver/harness-rows.mjs';
import { HEARTBEAT_TTL_MS, receive } from '../src/receiver/receiver.mjs';
import { SessionId } from '../src/session-id.mjs';

const critic = MemberId.parse('run/critic');
const builder = MemberId.parse('run/builder');
const refusedAs = (code) => (error) => error instanceof BoardRefusal && error.code === code;
const messageSaying = (text) => {
  const id = BoardId.fresh();
  return { id, from: builder, thread: id, text };
};
const frameFor = (message) => framed(message, { reader: critic });
const [session, laterSession] = [SessionId.parse('the-session'), SessionId.parse('a-later-session')];

/**
 * A board in memory holding messages to the critic, none of them read, and its record of what was
 * handed to each session, which a new run of a session starts without, on a clock that a wait with nothing unread moves on by the wait's length.
 * Such a wait also lets the event loop turn, so a receiver that never ends is failed by the test
 * runner's timeout rather than holding the loop. `duringWait` runs inside each wait, as another
 * process would act while the receiver waits. A hand-over of a message in `recordedFirstElsewhere`
 * is recorded by another receiver of the session between this one's wait and its own record. A
 * message in `readWhileRecording` has its read recorded by its session between this receiver's wait
 * and its record of the hand-over, as a prompt that carried it would.
 */
function boardHolding(messages, { duringWait = () => {}, recordedFirstElsewhere = [], readWhileRecording = [], recordFails } = {}) {
  const calls = [];
  const handed = new Set();
  const read = new Set();
  let armed;
  let time = 0;
  const handedKey = (to, id) => `${to}/${id}`;
  const port = asPort({
    post: unused,
    take: unused,
    markRead: unused,
    facts: async (reader, id) => {
      calls.push(['facts', id.toString(), reader.toString()]);
      return read.has(id.toString()) ? { delivered: 'then', read: 'later' } : { delivered: 'then' };
    },
    present: unused,
    posts: unused,
    show: unused,
    heartbeat: async (member, ttl) => {
      calls.push(['heartbeat', member.toString(), ttl, time]);
      return { until: new Date(time + ttl).toISOString() };
    },
    armReceiver: async (member, receiver) => {
      calls.push(['arm', member.toString()]);
      armed = receiver;
    },
    armedReceiver: async () => armed,
    nextUnread: async (member, { session: to, timeout }) => {
      calls.push(['nextUnread', member.toString()]);
      await duringWait({ arm: (receiver) => { armed = receiver; } });
      const next = messages.find(({ id }) => !handed.has(handedKey(to, id)));
      if (next === undefined) {
        time += timeout;
        await setImmediate();
      }
      return next;
    },
    startRun: async (member, to) => {
      calls.push(['startRun', to.toString()]);
      for (const key of handed) if (key.startsWith(`${to}/`)) handed.delete(key);
    },
    recordHandOver: async (member, to, id) => {
      calls.push(['recordHandOver', to.toString(), id.toString()]);
      if (recordFails !== undefined) throw recordFails;
      if (recordedFirstElsewhere.includes(id)) handed.add(handedKey(to, id));
      if (readWhileRecording.includes(id)) read.add(id.toString());
      const first = !handed.has(handedKey(to, id));
      handed.add(handedKey(to, id));
      return first;
    },
  });
  return { port, calls, now: () => time, handedTo: (to) => messages.filter(({ id }) => handed.has(handedKey(to, id))).map(({ id }) => id.toString()) };
}

function unused() {
  throw new Error('the receiver does not use this operation');
}

const stillRunning = { sessionEnded: () => false, stopped: () => false };
const receiveWith = (board, input) => receive({ port: board.port, member: critic, session, receiver: BoardId.fresh(), ...input, effects: { ...stillRunning, now: board.now, ...input.effects } });

test('an exit row records the hand-over of the oldest unread message for its session, hands it over framed, settles nothing, and ends', async () => {
  const message = messageSaying('ready');
  const board = boardHolding([message, messageSaying('later')]);
  const outcome = await receiveWith(board, { harness: HARNESS_ROWS.claude });
  assert.deepEqual(outcome, { handedOver: [message.id.toString()], failed: [], ended: 'handed-over', exit: { stream: 'stderr', status: 2, text: frameFor(message) } });
  assert.deepEqual(board.handedTo(session), [message.id.toString()]);
});

test('a receiver never hands its session a message already handed to it, read or not, and hands the next', async () => {
  const [first, next] = [messageSaying('handed to this session'), messageSaying('after it')];
  const board = boardHolding([first, next]);
  await receiveWith(board, { harness: HARNESS_ROWS.claude });
  const outcome = await receiveWith(board, { harness: HARNESS_ROWS.claude });
  assert.deepEqual([outcome.handedOver, outcome.ended], [[next.id.toString()], 'handed-over']);
  assert.deepEqual(await receiveWith(board, { harness: HARNESS_ROWS.claude, timeout: 1000 }), { handedOver: [], failed: [], ended: 'timeout' });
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
  assert.deepEqual((await receiveWith(board, { harness: HARNESS_ROWS.claude, newRun: true, timeout: 1000 })).handedOver, [message.id.toString()]);
  assert.deepEqual((await receiveWith(board, { harness: HARNESS_ROWS.claude, timeout: 1000 })).handedOver, []);
});

test('a receiver starting a new run arms itself before it starts the run, and starts it before it waits for anything', async () => {
  const board = boardHolding([messageSaying('hi')]);
  await receiveWith(board, { harness: HARNESS_ROWS.claude, newRun: true });
  assert.deepEqual(board.calls.map(([name]) => name), ['arm', 'startRun', 'heartbeat', 'nextUnread', 'recordHandOver', 'facts']);
});

test('a receiver asks whether a message is read as its member, its recipient', async () => {
  const message = messageSaying('mine');
  const board = boardHolding([message]);
  await receiveWith(board, { harness: HARNESS_ROWS.claude });
  assert.deepEqual(board.calls.filter(([name]) => name === 'facts'), [['facts', message.id.toString(), critic.toString()]]);
});

test('a receiver that finds its hand-over already recorded for its session, as another receiver of it made, does not make it', async () => {
  const [taken, next] = [messageSaying('recorded by another receiver'), messageSaying('next')];
  const board = boardHolding([taken, next], { recordedFirstElsewhere: [taken.id] });
  const outcome = await receiveWith(board, { harness: HARNESS_ROWS.claude });
  assert.deepEqual([outcome.handedOver, outcome.ended], [[next.id.toString()], 'handed-over']);
});

test('a receiver does not hand over a message whose read the board holds once its hand-over is recorded, and hands the next', async () => {
  const [readMeanwhile, next] = [messageSaying('read by its session as this receiver took it'), messageSaying('next')];
  const board = boardHolding([readMeanwhile, next], { readWhileRecording: [readMeanwhile.id] });
  const outcome = await receiveWith(board, { harness: HARNESS_ROWS.claude });
  assert.deepEqual([outcome.handedOver, outcome.ended], [[next.id.toString()], 'handed-over']);
});

test('a receiver whose hand-over cannot be recorded hands nothing over', async () => {
  const board = boardHolding([messageSaying('unrecorded')], { recordFails: new Error('disk full') });
  await assert.rejects(receiveWith(board, { harness: HARNESS_ROWS.claude }), /disk full/);
});

test('a receiver arms itself, and keeps its heartbeat, before it waits for anything, and records a hand-over before it makes it', async () => {
  const board = boardHolding([messageSaying('hi')]);
  await receiveWith(board, { harness: HARNESS_ROWS.pi });
  assert.deepEqual(board.calls.map(([name]) => name), ['arm', 'heartbeat', 'nextUnread', 'recordHandOver', 'facts']);
});

test('a receiver whose session has ended before it arms does not arm, so it retires no one', async () => {
  const board = boardHolding([messageSaying('hi')]);
  const outcome = await receiveWith(board, { harness: HARNESS_ROWS.claude, effects: { sessionEnded: () => true } });
  assert.deepEqual(outcome, { handedOver: [], failed: [], ended: 'session-ended' });
  assert.deepEqual(board.calls, []);
});

test('a command row hands each unread message over once, in order, recording each for its session, until its timeout', async () => {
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
  assert.deepEqual(ran, [first, second].map((message) => ['codex', 'queue', '--thread', 'codex-thread', '--message', frameFor(message)]));
  assert.deepEqual(await receiveWith(board, { harness: HARNESS_ROWS.codex, session: codexSession, timeout: 1000, effects: { run } }), { handedOver: [], failed: [], ended: 'timeout' });
  assert.equal(ran.length, 2, 'a receiver started again on the same thread queues nothing again');
  assert.deepEqual(recordedWhenRun, [[first.id.toString()], [first.id.toString(), second.id.toString()]]);
});

test('a hand-over command that does not exit 0 is reported failed, is not tried on that session again, and the receiver goes on to the next', async () => {
  const [stuck, next] = [messageSaying('one'), messageSaying('two')];
  const board = boardHolding([stuck, next]);
  const run = async (argv) => ({ status: argv.at(-1) === frameFor(stuck) ? 'E2BIG' : 0 });
  const outcome = await receiveWith(board, { harness: HARNESS_ROWS.codex, timeout: 1000, effects: { run } });
  assert.deepEqual(outcome, { handedOver: [next.id.toString()], failed: [{ id: stuck.id.toString(), status: 'E2BIG' }], ended: 'timeout' });
});

test("a message larger than its row carries is handed over bounded within the row's limit", async () => {
  const big = messageSaying('x'.repeat(300_000));
  const board = boardHolding([big]);
  const ran = [];
  await receiveWith(board, { harness: HARNESS_ROWS.codex, timeout: 10, effects: { run: async (argv) => { ran.push(argv); return { status: 0 }; } } });
  assert.equal(ran.length, 1);
  assert.equal(ran[0].at(-1), framed(big, { reader: critic, maxBytes: HARNESS_ROWS.codex.maxBytes }));
  assert.ok(Buffer.byteLength(ran[0].at(-1)) <= HARNESS_ROWS.codex.maxBytes);
});

test('a receiver that a newer one displaces while it waits hands nothing over', async () => {
  const board = boardHolding([messageSaying('for the newer one')], { duringWait: ({ arm }) => arm(BoardId.fresh()) });
  assert.deepEqual(await receiveWith(board, { harness: HARNESS_ROWS.claude }), { handedOver: [], failed: [], ended: 'newer-receiver' });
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

test('a receiver with nothing unread keeps its heartbeat while it waits and ends at its timeout', async () => {
  const board = boardHolding([]);
  const outcome = await receiveWith(board, { harness: HARNESS_ROWS.claude, timeout: 3 * HEARTBEAT_TTL_MS });
  assert.deepEqual(outcome, { handedOver: [], failed: [], ended: 'timeout' });
  const beats = board.calls.filter(([name]) => name === 'heartbeat').map(([, , ttl, at]) => ({ ttl, at }));
  assert.ok(beats.every(({ ttl }) => ttl === HEARTBEAT_TTL_MS));
  const gaps = beats.slice(1).map(({ at }, index) => at - beats[index].at);
  assert.ok(beats.length >= 3 && gaps.every((gap) => gap < HEARTBEAT_TTL_MS), JSON.stringify(beats));
});

test('a receiver given no session is refused before anything is armed', async () => {
  const board = boardHolding([]);
  await assert.rejects(receiveWith(board, { harness: HARNESS_ROWS.claude, session: undefined }), refusedAs('bad-record'));
  await assert.rejects(receiveWith(board, { harness: HARNESS_ROWS.claude, session: 'the-session' }), refusedAs('bad-record'));
  assert.deepEqual(board.calls, []);
});
