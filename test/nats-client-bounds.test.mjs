import { settles, test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { TimeoutError } from '@nats-io/nats-core';
import { askedAgain, NeverAnswered } from '../src/nats/asking-again.mjs';
import { boundedConnection, clientOver } from '../src/nats/board-client.mjs';
import { reconnecting } from '../src/nats/reconnecting.mjs';
import { settlingEveryRequest } from '../src/nats/settled-requests.mjs';
import { timingOf } from '../src/timing.mjs';
import { boundedClock } from './support/values/clock.mjs';
import { answeringWhatIsPublished, connectionFailing } from './support/values/nats/stub-connection.mjs';

/** Every read the client asks of the server again, and every write. */
const READS = {
  'a get by subject': (client) => client.get('BOARD', 'board.post.x'),
  'a get of the first on a filter': (client) => client.first('REQUESTS', 'req.x.*'),
  'a get of the last on a filter': (client) => client.last('REQUESTS', 'req.>'),
  "a lookup of a filter's last messages": (client) => client.lastMessages('KV_forwarders', '$KV.forwarders.*'),
  'a listing': (client) => client.list('BOARD', 'board.post.x'),
};
const WRITES = {
  'a write once': (client) => client.writeOnce('board.post.x', 'text'),
  'a batch': (client) => client.batch([{ subject: 'board.post.x', payload: 'text' }]),
};

/** The client over a server that answers nothing: each ask fails as `unanswered` fails it. */
async function clientOfSilence(unanswered, timing) {
  const nc = { ...connectionFailing({ request: unanswered, replies: async function* none() { await unanswered(); } }), subscribe: () => ({ unsubscribe: () => {} }) };
  return clientOver(settlingEveryRequest(answeringWhatIsPublished(nc), '_INBOX'), { server: 'nats://stub', inboxPrefix: '_INBOX' }, timing);
}

for (const [what, ask] of Object.entries(READS)) {
  test(`${what} the server never answers fails once the connection lease has passed, and not before`, async () => {
    const clock = boundedClock();
    const client = await clientOfSilence(async () => { await clock.sleep(1000); throw new TimeoutError(); }, timingOf({ connection: 9000 }, clock));
    const started = clock.now();
    await assert.rejects(ask(client), (error) => error instanceof NeverAnswered);
    assert.ok(clock.now() - started >= 9000, `${clock.now() - started} ms`);
  });
}

for (const [what, ask] of Object.entries({ ...READS, ...WRITES })) {
  test(`${what} the server has yet to answer ends with the run it is for, as the run's stop`, async (t) => {
    const stop = new AbortController();
    const asked = Promise.withResolvers();
    const client = await clientOfSilence(() => { asked.resolve(); return new Promise(() => {}); }, { ...timingOf(undefined, boundedClock()), signal: stop.signal });
    const waiting = ask(client);
    waiting.catch(() => {});
    await settles(t.signal, asked.promise, 'the server is asked');
    stop.abort();
    await assert.rejects(settles(t.signal, waiting, 'the ask ends with the run'), (error) => error === stop.signal.reason);
  });
}

test('A76: boundedConnection clamps both request timeout and requestStored within by deadline and rejects past deadline', async () => {
  const clock = boundedClock();
  const seen = [];
  const raw = {
    isClosed: () => false,
    request: async (_s, _d, opts) => { seen.push(['request', Object.fromEntries(Object.entries(opts))]); return 'ok'; },
    requestStored: async (_s, _d, opts) => { seen.push(['stored', opts.within]); return []; },
  };
  const bounded = boundedConnection(raw, { clock, deadline: clock.now() + 250, requestWait: 5000 });
  await bounded.request('a', undefined, { timeout: 5000 });
  await bounded.requestStored('b', undefined, { within: 5000 });
  assert.deepEqual(seen, [['request', { timeout: 250 }], ['stored', 250]]);
  await clock.sleep(250);
  await assert.rejects(() => bounded.request('a', undefined, { timeout: 5000 }), TimeoutError);
  await assert.rejects(() => bounded.requestStored('b', undefined, { within: 5000 }), TimeoutError);
});

test('A76: askedAgain fails fast past an absolute deadline without issuing another request', async () => {
  const clock = boundedClock();
  const deadline = clock.now() + 100;
  await clock.sleep(100);
  let calls = 0;
  await assert.rejects(askedAgain({ isClosed: () => false }, async () => { calls += 1; return 'ok'; }, { clock, deadline }), NeverAnswered);
  assert.equal(calls, 0);
});

test('A76: reconnecting with boundReconnects bounds reconnect open() and close() without rejecting an already-open connection', async () => {
  const clock = boundedClock();
  let isClosed = false;
  let connects = 0;
  const conn = reconnecting(async () => {
    connects += 1;
    if (connects === 1) return { isClosed: () => isClosed, close: async () => {}, whileOpen: (p) => p };
    return new Promise(() => {});
  }, 'nats://stub', { untilReached: { deadline: clock.now() + 100, clock }, boundReconnects: true });
  await conn.open();
  await clock.sleep(100);
  await conn.open(); // already-open connection succeeds even at deadline
  isClosed = true;
  await assert.rejects(conn.open(), (error) => error.code === 'no-board');
  await conn.close(); // does not hang waiting for abandoned reconnect
});
