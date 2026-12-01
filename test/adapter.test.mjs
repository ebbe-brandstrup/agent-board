import { test } from 'node:test';
import assert from 'node:assert/strict';
import { asPort, listenOnce, postMessage, PORT_OPERATIONS } from '../src/adapter.mjs';
import { MemberId } from '../src/member-id.mjs';
import { BoardRefusal } from '../src/refusal.mjs';

const refusedAs = (code) => (error) => error instanceof BoardRefusal && error.code === code;
const [builder, critic] = ['run/builder', 'run/critic'].map((id) => MemberId.parse(id));

function recordingPort({ present = true, taken } = {}) {
  const calls = [];
  const port = asPort({
    post: async (message) => {
      calls.push(['post', message]);
      return { id: 'm1', thread: 'm1' };
    },
    take: async () => taken,
    markRead: async () => {},
    heartbeat: async () => ({}),
    facts: async () => ({}),
    present: async () => present,
    posts: async () => [],
    nextUnread: async () => undefined,
    startRun: async () => {},
    commitWake: async () => true,
    show: async () => ({}),
    armReceiver: async () => {},
    armedReceiver: async () => undefined,
    unreadCount: async () => 0,
    lastWake: async () => undefined,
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
  assert.deepEqual(calls, [['post', { from: builder, to: critic, text: 'hi', replyTo: undefined }]]);
});

test('a post over the size limit is refused as too-large before the port is reached', async () => {
  const { port, calls } = recordingPort();
  await assert.rejects(postMessage(port, { from: builder, to: critic, text: 'a'.repeat(1024 * 1024 + 1) }), refusedAs('too-large'));
  assert.deepEqual(calls, []);
});

test('a post requiring a listener is refused as no-listener when the recipient is not present, and is not posted', async () => {
  const { port, calls } = recordingPort({ present: false });
  await assert.rejects(postMessage(port, { from: builder, to: critic, text: 'hi', requireListener: true }), refusedAs('no-listener'));
  assert.deepEqual(calls, []);
  const plain = recordingPort({ present: false });
  await postMessage(plain.port, { from: builder, to: critic, text: 'hi' });
  assert.equal(plain.calls.length, 1);
});

test('listening once acknowledges the message it takes, and answers none when the wait ends empty', async () => {
  let acknowledged = false;
  const message = { id: 'm1', from: builder, thread: 'm1', text: 'hi' };
  const { port } = recordingPort({ taken: { message, ack: async () => { acknowledged = true; } } });
  assert.deepEqual(await listenOnce(port, critic, {}), message);
  assert.equal(acknowledged, true);
  assert.deepEqual(await listenOnce(recordingPort().port, critic, { timeout: 0 }), { none: true });
});
