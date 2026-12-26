import { settles, test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { TimeoutError } from '@nats-io/nats-core';
import { NeverAnswered } from '../src/nats/asking-again.mjs';
import { clientOver } from '../src/nats/board-client.mjs';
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
