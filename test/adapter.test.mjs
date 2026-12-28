import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { asPort, listenOnce, postMessage, PORT_OPERATIONS } from '../src/adapter.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { BoardRefusal } from '../src/refusal.mjs';

const refusedAs = (code) => (error) => error instanceof BoardRefusal && error.code === code;
const [builder, critic] = ['run/builder', 'run/critic'].map((id) => MemberId.parse(id));

function recordingPort({ taken } = {}) {
  const calls = [];
  const port = asPort({
    post: async (message) => {
      calls.push(['post', message]);
      return { id: 'm1', thread: 'm1' };
    },
    take: async () => taken,
    markRead: async () => {},
    recordInTheLog: async () => undefined,
    threads: async () => ({ threads: [] }),
    thread: async () => [],
    heartbeat: async () => ({}),
    recordBaseline: async () => undefined,
    recordLayer: async () => undefined,
    memberRecord: async () => undefined,
    memberState: async () => ({ state: 'deaf' }),
    successorOf: async () => undefined,
    members: async () => [],
    facts: async () => ({}),
    present: async () => ({ present: true }),
    ownPresence: async () => ({ present: true }),
    posts: async () => [],
    inbox: async () => [],
    nextUnread: async () => undefined,
    startRun: async () => {},
    conversationsUnder: async () => ({ prompted: [], holding: [] }),
    commitWake: async () => true,
    releaseHandOver: async () => {},
    show: async () => ({}),
    armedReceiver: async () => undefined,
    unreadCount: async () => 0,
    lastWake: async () => undefined,
    turn: async () => undefined,
    changeTurn: async () => undefined,
    records: async () => ({ records: [], position: '' }),
    mayPost: async () => true,
  });
  return { port, calls };
}

test('a port is the operations alone, and an implementation missing one is refused', () => {
  const { port } = recordingPort();
  assert.deepEqual(Object.keys(port), [...PORT_OPERATIONS]);
  assert.throws(() => asPort({ post() {} }), TypeError);
});

test('a post goes through to the port and answers with its id and thread', async () => {
  const { port, calls } = recordingPort();
  assert.deepEqual(await postMessage(port, { from: builder, to: critic, text: 'hi' }), { id: 'm1', thread: 'm1' });
  assert.deepEqual(calls, [['post', { from: builder, to: critic, text: 'hi' }]]);
});

test('a post goes through to the port with every field its caller gives, and none it does not', async () => {
  const { port, calls } = recordingPort();
  const given = { from: builder, to: critic, text: 'hi', thread: BoardId.parse('01ARYZ6S41TSV4RRFFQ69G5FAV'), fields: { status: 'done' }, filedBy: 'recorder', recordedBy: critic };
  await postMessage(port, given);
  await postMessage(port, { from: builder, to: critic, text: 'hi' });
  assert.deepEqual(calls, [['post', given], ['post', { from: builder, to: critic, text: 'hi' }]]);
});

test('a post over the size limit is refused as too-large before the port is reached', async () => {
  const { port, calls } = recordingPort();
  await assert.rejects(postMessage(port, { from: builder, to: critic, text: 'a'.repeat(1024 * 1024 + 1) }), refusedAs('too-large'));
  assert.deepEqual(calls, []);
});

test('a post under its caller\'s own id goes through to the port with that id, and answers what the port does, queued included', async () => {
  const { port, calls } = recordingPort();
  const id = BoardId.parse('01ARYZ6S41TSV4RRFFQ69G5FAV');
  await postMessage(port, { from: builder, to: critic, text: 'hi', id });
  assert.deepEqual(calls, [['post', { from: builder, to: critic, text: 'hi', id }]]);
  const waiting = asPort({ ...Object.fromEntries(PORT_OPERATIONS.map((name) => [name, async () => undefined])), post: async () => ({ id: 'm1', queued: 'no-forwarder' }) });
  assert.deepEqual(await postMessage(waiting, { from: builder, to: critic, text: 'hi' }), { id: 'm1', queued: 'no-forwarder' });
});

test('listening once acknowledges the message it takes, and answers none when the wait ends empty', async () => {
  let acknowledged = false;
  const message = { id: 'm1', from: builder, thread: 'm1', text: 'hi' };
  const { port } = recordingPort({ taken: { message, ack: async () => { acknowledged = true; } } });
  assert.deepEqual(await listenOnce(port, critic, {}), message);
  assert.equal(acknowledged, true);
  assert.deepEqual(await listenOnce(recordingPort().port, critic, { timeout: 0 }), { none: true });
});

test('listening once gives the message it takes whatever becomes of its acknowledgement, which the board answers by handing the message again', async () => {
  const message = { id: 'm1', from: builder, thread: 'm1', text: 'hi' };
  for (const ack of [async () => { throw new BoardRefusal('no-board', 'the connection closed'); }, () => { throw new Error('flush failed'); }]) {
    const { port } = recordingPort({ taken: { message, ack } });
    assert.deepEqual(await listenOnce(port, critic, {}), message);
  }
});
