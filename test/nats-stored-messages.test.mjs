import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { clientOver } from '../src/nats/board-client.mjs';
import { settlingEveryRequest } from '../src/nats/settled-requests.mjs';
import { headerOf, heldUnderTheFirst, lastMessages, textOf } from '../src/nats/stored-messages.mjs';
import { isLive } from '../src/nats/stream-views.mjs';
import { MAX_PAYLOAD_BYTES } from '../src/nats/layout.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { systemClock } from '../src/system-clock.mjs';
import { timingOf } from '../src/timing.mjs';
import { answeringWhatIsPublished, apiReply, connectionToUnreadBucket, notFound } from './support/values/nats/stub-connection.mjs';

const encoded = (text) => new TextEncoder().encode(text);
const MALFORMED = 'NATS/1.0\r\nno name(: at all\r\n\r\n';
/** A message's text and headers as a stream holds them, the headers ones the library refuses to read. */
const unreadable = (message) => ({ ...message, data: encoded('SECRET'), string: () => 'SECRET', get headers() { throw new Error('invalid header'); } });
/** A message as the stream's leader answers with one, its headers beside its place. */
const fromTheLeader = apiReply({ type: 'io.nats.jetstream.api.v1.stream_msg_get_response', message: { subject: 'req.a.0', seq: 7, time: '2026-12-08T10:00:00Z', hdrs: btoa(MALFORMED), data: btoa('SECRET') } });

/** The board's client over a server whose every stored message is under headers nobody can read. */
async function clientOfUnreadable() {
  const bucket = connectionToUnreadBucket({ entries: [{ subject: '$KV.unread.x', seq: 7 }] });
  const answers = [['$JS.API.DIRECT.GET.', unreadable({ subject: '_INBOX.1' })], ['$JS.API.STREAM.MSG.GET.', fromTheLeader], ['$JS.API.CONSUMER.MSG.NEXT.', unreadable({ subject: 'board.post.x', reply: '$JS.ACK.BOARD.l.1.7.1.1765188000000000000.0' })]];
  const nc = answeringWhatIsPublished({
    ...bucket,
    subscribe: (inbox, { callback }) => bucket.subscribe(inbox, { callback: (error, message) => callback(error, unreadable({ subject: message.subject, reply: message.reply })) }),
    request: async (subject, data) => answers.find(([prefix]) => subject.startsWith(prefix))?.[1] ?? bucket.request(subject, data),
    requestMany: async () => Object.assign((async function* replies() { yield unreadable({ subject: '_INBOX.1' }); yield notFound(); }()), { stop: () => {} }),
  });
  return clientOver(settlingEveryRequest(nc, '_INBOX'), { server: 'nats://stub', inboxPrefix: '_INBOX' }, timingOf(undefined, systemClock));
}

/** Every read of stored messages the client offers, each giving one message. */
const READS = {
  'the last on a subject': (client) => client.get('BOARD', 'board.post.x'),
  'the first on a filter': (client) => client.first('REQUESTS', 'req.a.*'),
  'the last on a filter': (client) => client.last('REQUESTS', 'req.>'),
  'a listing': async (client) => (await client.list('KV_unread', '$KV.unread.x'))[0],
  'a follow': async (client) => {
    const given = [];
    const view = await client.follow('KV_unread', '$KV.unread.x', (entry) => given.push(entry), Infinity);
    await view.caughtUp();
    await view.stop();
    return given[0];
  },
  'the last on each subject of a filter': async (client) => (await client.lastMessages('KV_forwarders', '$KV.forwarders.*'))[0],
  'a pull': async (client) => (await client.pullOne('BOARD', 'listener', 100)).message,
};

for (const [what, read] of Object.entries(READS)) {
  test(`${what} gives a message whose headers cannot be read, whose headers and text then refuse bad-record in words that show nothing stored, and fails for no reader`, async () => {
    const message = await read(await clientOfUnreadable());
    for (const ask of [() => message.headers, () => message.string()]) {
      assert.throws(ask, (error) => error instanceof BoardRefusal && error.code === 'bad-record' && !error.message.includes('SECRET'));
    }
    assert.deepEqual([headerOf(message, 'any'), textOf(message), isLive(message)], [undefined, undefined, true]);
  });
}

test("a fault met in reading a message's headers that is no refusal of them is thrown as it is, so no reader takes it for a message that says nothing", () => {
  const fault = new TypeError('a fault of the code');
  const message = { get headers() { throw fault; }, string: () => { throw fault; } };
  for (const ask of [() => headerOf(message, 'any'), () => textOf(message), () => isLive(message)]) assert.throws(ask, (error) => error === fault);
});

test("the last on each subject of a filter is at the subject and place its headers say, not the inbox it arrived on, and at none where they cannot be read", async () => {
  const said = { 'Nats-Subject': '$KV.forwarders.a', 'Nats-Sequence': '7' };
  const answer = { subject: '_INBOX.asker', data: encoded('{}'), string: () => '{}', headers: { code: 0, get: (name) => said[name] } };
  const nc = { requestStored: async () => [answer, unreadable(answer)] };
  const [whole, damaged] = await lastMessages(nc, 'KV_forwarders', '$KV.forwarders.*', { clock: systemClock, within: 1000 });
  assert.deepEqual([whole.subject, whole.seq, damaged.subject, damaged.seq], ['$KV.forwarders.a', 7, undefined, undefined]);
});

test('a look under several filters, one of which fails while the others hold nothing, fails with that error rather than saying nothing is held', async () => {
  const lost = new BoardRefusal('no-board', 'the connection went');
  const look = async (filter) => {
    if (filter === 'b') throw lost;
    return filter === 'a' ? null : undefined;
  };
  await assert.rejects(heldUnderTheFirst(['a', 'b', 'c'], look), (error) => error === lost);
});

test("a listing without text gives each message's size as its header says it, and the most a message holds where the header is not there or is no size, and one with text gives none", async () => {
  const saying = (size) => ({ get: (name) => (name === 'Nats-Msg-Size' ? size : '') });
  const entries = [saying('1048576'), undefined, saying('many')].map((headers, index) => ({ subject: `$KV.unread.${index}`, seq: index + 1, headers }));
  const client = await clientOver(connectionToUnreadBucket({ entries }), { server: 'nats://stub', inboxPrefix: '_INBOX' }, timingOf(undefined, systemClock));
  const sizes = async (options) => (await client.list('KV_unread', '$KV.unread.>', options)).map(({ size }) => size);
  assert.deepEqual(await sizes({ headersOnly: true }), [1048576, MAX_PAYLOAD_BYTES, MAX_PAYLOAD_BYTES]);
  assert.deepEqual(await sizes(), [undefined, undefined, undefined]);
});
