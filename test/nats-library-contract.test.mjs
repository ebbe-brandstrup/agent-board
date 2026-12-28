import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { AuthorizationError, TimeoutError, UserAuthenticationExpiredError } from '@nats-io/nats-core';
import { clientOver } from '../src/nats/board-client.mjs';
import { connectWith } from '../src/nats/connect.mjs';
import { settlingEveryRequest } from '../src/nats/settled-requests.mjs';
import { timingOf } from '../src/timing.mjs';
import { systemClock } from '../src/system-clock.mjs';
import { answeringWhatIsPublished, apiReply, connectionToSlowServer, notFound } from './support/values/nats/stub-connection.mjs';

/**
 * What stands between the board and the library: every request the library makes of the server
 * goes through `request` of the connection it is given, so the one door that asks again an
 * unanswered request catches them all. Each case lets the server leave the first ask of a request
 * unanswered, and fails where the library's call does not come back with its answer, as it would
 * where a library change made that call another way.
 */
const clientToSlowServer = (answer, manyAnswer, timing = timingOf(undefined, systemClock)) => {
  const nc = connectionToSlowServer({ answer, manyAnswer });
  return clientOver(settlingEveryRequest(answeringWhatIsPublished(nc), '_INBOX'), { server: 'nats://stub', inboxPrefix: '_INBOX' }, timing).then((client) => ({ client, nc }));
};

const INFO = { type: 'io.nats.jetstream.api.v1.consumer_info_response', stream_name: 'S', name: 'c', created: '2026-12-08T10:00:00Z', config: {}, delivered: { consumer_seq: 0, stream_seq: 0 }, ack_floor: { consumer_seq: 0, stream_seq: 0 }, num_ack_pending: 0, num_redelivered: 0, num_waiting: 0, num_pending: 7 };

test('a get by subject is asked again where the server leaves it unanswered', async () => {
  const { client, nc } = await clientToSlowServer(() => notFound());
  assert.equal(await client.get('BOARD', 'board.post.x'), null);
  assert.equal(nc.asked.get('$JS.API.DIRECT.GET.BOARD.board.post.x'), 2);
});

test('a get of the next message of a filter is asked again where the server leaves it unanswered', async () => {
  const { client, nc } = await clientToSlowServer(() => apiReply({ type: 'io.nats.jetstream.api.v1.stream_msg_get_response', error: { code: 404, err_code: 10037, description: 'no message found' } }));
  assert.equal(await client.first('REQUESTS', 'req.x.*', 1), null);
  assert.equal(nc.asked.get('$JS.API.STREAM.MSG.GET.REQUESTS'), 2);
});

test('a write is asked again where the server leaves it unanswered, and its answer is the second one', async () => {
  const { client, nc } = await clientToSlowServer(() => apiReply({ stream: 'BOARD', seq: 4 }));
  assert.deepEqual((await client.writeOnce('board.post.x', 'text')).seq, 4);
  assert.equal(nc.asked.get('board.post.x'), 2);
});

test('a consumer lookup and a message removal of the jetstream manager are asked again where the server leaves them unanswered', async () => {
  const { client, nc } = await clientToSlowServer((subject) => apiReply(subject.includes('CONSUMER.INFO') ? INFO : { success: true }));
  assert.equal((await client.jsm.consumers.info('S', 'c')).num_pending, 7);
  assert.equal(await client.jsm.streams.deleteMessage('S', 3, false), true);
  assert.deepEqual([nc.asked.get('$JS.API.CONSUMER.INFO.S.c'), nc.asked.get('$JS.API.STREAM.MSG.DELETE.S')], [2, 2]);
});

test('the last messages of a filter, which the board asks of many replies itself, are asked again where the server leaves them unanswered', async () => {
  const { client, nc } = await clientToSlowServer(() => notFound());
  assert.deepEqual(await client.lastMessages('KV_forwarders', '$KV.forwarders.*'), []);
  assert.equal(nc.asked.get('many $JS.API.DIRECT.GET.KV_forwarders'), 2);
});

test('a key put that is conditional on the key\'s last revision is not asked again where the server leaves it unanswered, since the first ask may have landed', async () => {
  const { client, nc } = await clientToSlowServer(() => apiReply({ stream: 'KV_wakes', seq: 2 }));
  const wakes = await client.bucket('wakes');
  await assert.rejects(wakes.put('critic', 'text', { previousSeq: 1 }), TimeoutError);
  assert.equal(nc.asked.get('$KV.wakes.critic'), 1);
});

test('a client is connected with the connection lease as its connect limit and its ping interval, and without reconnecting', async () => {
  const options = [];
  const nc = connectionToSlowServer({ answer: () => notFound() });
  await connectWith({ server: 'nats://stub' }, 'a credential', timingOf({ connection: 9000 }, systemClock), { transport: async (given) => { options.push(given); return nc; } });
  const { timeout, pingInterval, maxPingOut, reconnect, servers } = options[0];
  assert.deepEqual({ timeout, pingInterval, maxPingOut, reconnect, servers }, { timeout: 9000, pingInterval: 3000, maxPingOut: 2, reconnect: false, servers: 'nats://stub' });
});

test('every request the client makes waits for its answer as long as its timing says, and a pull that long past the pull\'s own wait', async () => {
  const requestWait = 250;
  const answer = (subject) => {
    if (subject.includes('DIRECT.GET')) return notFound();
    return apiReply(subject.includes('CONSUMER.INFO') ? INFO : { stream: 'BOARD', seq: 4 });
  };
  const { client, nc } = await clientToSlowServer(answer, undefined, { ...timingOf(undefined, systemClock), requestWait });
  await client.writeOnce('board.post.x', 'text');
  await client.jsm.consumers.info('S', 'c');
  await client.batch([{ subject: 'board.post.a', payload: '1' }, { subject: 'board.post.b', payload: '2' }]);
  await client.pullOne('S', 'c', 100);
  assert.deepEqual(
    Object.fromEntries(['board.post.x', '$JS.API.CONSUMER.INFO.S.c', 'board.post.b', '$JS.API.CONSUMER.MSG.NEXT.S.c'].map((subject) => [subject, nc.waited.get(subject)])),
    { 'board.post.x': 250, '$JS.API.CONSUMER.INFO.S.c': 250, 'board.post.b': 250, '$JS.API.CONSUMER.MSG.NEXT.S.c': 350 },
  );
});

test("the library gives a credential the server refused and one it gave up waiting for the same class, and a revoked one none, so the server's text is what tells them apart", () => {
  for (const text of ['Authorization Violation', 'Account Authentication Expired', 'Authentication Timeout']) assert.ok(AuthorizationError.parse(text) instanceof AuthorizationError, text);
  assert.deepEqual([AuthorizationError.parse('User Authentication Revoked'), UserAuthenticationExpiredError.parse('User Authentication Revoked')], [null, null]);
});
