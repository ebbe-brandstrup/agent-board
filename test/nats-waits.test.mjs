import { eventually, settles, test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { NoRespondersError, RequestError, TimeoutError } from '@nats-io/nats-core';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { openNatsBoard, take } from '../src/nats/adapter.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { clientOver } from '../src/nats/board-client.mjs';
import { listing } from '../src/nats/stream-views.mjs';
import { SUBJECTS } from '../src/nats/subjects.mjs';
import { newPost, serialiseRecord } from '../src/records.mjs';
import { REQUEST_WAIT_MS, timingOf } from '../src/timing.mjs';
import { boundedClock, otherWorkFirst, steppedClock } from './support/values/clock.mjs';
import { systemClock } from '../src/system-clock.mjs';
import { apiReply, connectionFailing } from './support/values/nats/stub-connection.mjs';

const critic = MemberId.parse('run/critic');
const builder = MemberId.parse('run/builder');
/** More asks than any case here needs, so a loop that never ends fails by assertion rather than by timing out. */
const MOST_ASKS = 50;

const consumerHeld = () => Object.assign(new Error('consumer already exists'), { code: 10148 });

/** A connection whose view names are all held for the first `held` tries, and free after. */
function viewsHeldFor(held, clock) {
  let tries = 0;
  const subscriptions = [];
  return {
    tries: () => tries,
    subscriptions,
    connection: {
      clock,
      inboxPrefix: '_INBOX',
      views: () => ['view_a', 'view_b'],
      nc: { subscribe: () => { const subscription = { unsubscribed: false, unsubscribe() { this.unsubscribed = true; } }; subscriptions.push(subscription); return subscription; } },
      jsm: {
        consumers: {
          add: async () => {
            tries += 1;
            if (tries <= held) throw consumerHeld();
          },
          info: async () => ({ num_pending: 0, delivered: { consumer_seq: 0 } }),
          delete: async () => {},
        },
      },
    },
  };
}

test('a listing whose views are all held waits for one, however long, and lists once one is free', async () => {
  const clock = boundedClock();
  const { connection, tries } = viewsHeldFor(6000, clock);
  assert.deepEqual(await listing(connection, 'S', 'filter'), []);
  assert.ok(tries() > 6000);
  assert.ok(clock.slept.reduce((total, ms) => total + ms, 0) > 100_000, 'far past the old five seconds');
});

/** The member's own client for a listener, whose pulls answer from `pulls`. */
function listenerClient({ pulls = [], clock }) {
  const calls = { made: [], pulled: 0, waits: [] };
  const client = {
    member: critic,
    clock,
    stateConsumer: async (stream, config) => {
      calls.made.push(config);
      return { stated: true };
    },
    pullOne: async (stream, consumer, wait) => {
      calls.waits.push(wait);
      if (pulls.length === 0) {
        if (calls.pulled > MOST_ASKS) assert.fail('pulled again without end');
        calls.pulled += 1;
        clock.advance(1000);
        return { answered: true };
      }
      return { answered: true, message: pulls.shift() };
    },
  };
  return { client, calls };
}

const pulledPost = () => {
  const id = BoardId.fresh(systemClock);
  return {
    subject: SUBJECTS.post({ to: critic, id, from: builder }),
    reply: '$JS.ACK.board.listener.1.1.1.1.0',
    string: () => serialiseRecord(newPost({ id, from: builder, to: critic, text: 'hello', verifiedBy: 'credential', at: '2026-12-08T10:00:00.000Z', threadOf: () => undefined })),
  };
};

test('a listener is made or updated redelivering after the redelivery lease, in nanoseconds', async () => {
  const clock = boundedClock();
  const { client, calls } = listenerClient({ clock, pulls: [pulledPost()] });
  await take(client, critic, {}, timingOf({ redelivery: 9000 }, clock));
  assert.deepEqual(calls.made.map((config) => config.ack_wait), [9_000_000_000]);
});

test('a message taken is acknowledged by publishing the acknowledgement and flushing it, not by a request that waits for an answer', async () => {
  const timing = timingOf(undefined, boundedClock());
  const pulled = pulledPost();
  const sent = [];
  const wire = connectionFailing({ request: () => assert.fail('the acknowledgement waited for an answer'), flush: async () => { sent.push('flushed'); } });
  wire.publish = (subject, data) => sent.push([subject, data]);
  const { acknowledge } = await clientOver(wire, { server: 'nats://stub', inboxPrefix: '_INBOX' }, timing);
  const { client } = listenerClient({ clock: timing.clock, pulls: [pulled] });
  const taken = await take({ ...client, acknowledge }, critic, {}, timing);
  assert.equal(taken.message.text, 'hello');
  await taken.ack();
  assert.deepEqual(sent, [[pulled.reply, '+ACK'], 'flushed']);
});

test('a wait states its listener before each pull, so one removed while it waits is made again', async () => {
  const clock = boundedClock();
  const { client, calls } = listenerClient({ clock, pulls: [undefined, pulledPost()] });
  await take(client, critic, {}, timingOf(undefined, clock));
  assert.equal(calls.made.length, 2);
});

test('a message pulled from a subject that names no message is acknowledged, so it is given no more, and the next is handed over', async () => {
  const clock = boundedClock();
  const unnamed = { ...pulledPost(), subject: 'board.post.no/member.=.x.y', reply: '$JS.ACK.board.listener.1.1.1.1.1' };
  const { client } = listenerClient({ clock, pulls: [unnamed, pulledPost()] });
  const acknowledged = [];
  const taken = await take({ ...client, acknowledge: async (reply) => { acknowledged.push(reply); } }, critic, {}, timingOf(undefined, clock));
  assert.deepEqual([taken.message.text, acknowledged], ['hello', [unnamed.reply]]);
});

test('a wait whose pulls are answered at once with no message pauses before each next one', async () => {
  const clock = boundedClock();
  const { client } = listenerClient({ clock, pulls: [undefined, undefined, undefined, pulledPost()] });
  await take(client, critic, {}, timingOf(undefined, clock));
  assert.deepEqual(clock.slept, [500, 500, 500]);
});

const LISTENER_STATED = { type: 'io.nats.jetstream.api.v1.consumer_create_response', stream_name: 'BOARD', name: 'listener', config: {}, delivered: {}, ack_floor: {} };
const isStatement = (subject) => subject.startsWith('$JS.API.CONSUMER.CREATE.');
const pullEnded = () => ({ headers: { code: 408, description: 'Request Timeout' } });

/** The member's own client over a connection whose server answers each request as `answer(subject, options)` says. */
async function memberClient({ answer, closed }, clock) {
  const asked = [];
  const nc = connectionFailing({ closed, request: async (subject, _, options) => {
    if (asked.length > MOST_ASKS) assert.fail('asked again without end');
    asked.push(subject);
    return answer(subject, options);
  } });
  const client = await clientOver(nc, { server: 'nats://stub', inboxPrefix: '_INBOX' }, timingOf(undefined, clock));
  return { client: { ...client, member: critic }, asked };
}

const refusedWith = (code) => (error) => error instanceof BoardRefusal && error.code === code;

/** An answer the server never gives: the request fails once the time it waits for one has passed. */
const neverAnswered = (clock) => async (subject, { timeout }) => {
  await clock.sleep(timeout);
  throw new TimeoutError();
};

test('a wait whose connection closes settles and leaves nothing sleeping on its clock', async (t) => {
  const clock = steppedClock();
  let close;
  const closed = new Promise((resolve) => { close = resolve; });
  const { client } = await memberClient({ closed, answer: (subject) => (isStatement(subject) ? apiReply(LISTENER_STATED) : pullEnded()) }, clock);
  const waiting = client.whileOpen(take(client, critic, { timeout: 25_000 }, timingOf(undefined, clock)));
  waiting.catch(() => {});
  await eventually(t.signal, clock.sleeping, (sleeping) => sleeping > 0, 'the wait pauses between two pulls');
  close();
  await assert.rejects(settles(t.signal, waiting, 'the wait ends with its connection'), (error) => error instanceof BoardRefusal && error.code === 'no-board');
  await otherWorkFirst();
  assert.equal(clock.sleeping(), 0);
});

test('a wait for a server that answers nothing ends one request wait past its timeout at most, having pulled nothing, and is refused no-board', async (t) => {
  const clock = boundedClock();
  const { client, asked } = await memberClient({ answer: neverAnswered(clock) }, clock);
  const started = clock.now();
  await assert.rejects(settles(t.signal, take(client, critic, { timeout: 3000 }, timingOf(undefined, clock)), 'the wait ends'), refusedWith('no-board'));
  assert.ok(clock.now() - started <= 3000 + REQUEST_WAIT_MS, `${clock.now() - started} ms`);
  assert.ok(asked.length > 0 && asked.every(isStatement), JSON.stringify(asked));
});

test('a wait whose last look the server answers as late as it may ends at most 10.25 s past its timeout', async (t) => {
  const clock = boundedClock();
  const { client } = await memberClient({ answer: async (subject, { timeout }) => {
    await clock.sleep(timeout);
    return isStatement(subject) ? apiReply(LISTENER_STATED) : pullEnded();
  } }, clock);
  const started = clock.now();
  assert.equal(await settles(t.signal, take(client, critic, { timeout: 100 }, timingOf(undefined, clock)), 'the wait ends'), undefined);
  assert.ok(clock.now() - started <= 100 + 10_250, `${clock.now() - started} ms`);
});

test('a wait whose time passes while the server has yet to answer asks nothing more of it once the wait has answered', async () => {
  const clock = steppedClock();
  const asked = [];
  let answered = false;
  const { client } = await memberClient({ answer: async (subject) => {
    asked.push({ subject, answered });
    await clock.sleep(1000);
    return isStatement(subject) ? apiReply(LISTENER_STATED) : pullEnded();
  } }, clock);
  const taking = take(client, critic, { timeout: 100 }, timingOf(undefined, clock)).then(() => { answered = true; });
  for (let step = 0; step < 20; step += 1) {
    clock.advance(250);
    await otherWorkFirst();
  }
  await taking;
  assert.deepEqual(asked.map((one) => [isStatement(one.subject), one.answered]), [[true, false], [false, false]]);
});

test('a wait whose listener the server refuses to make fails with its refusal', async () => {
  const clock = boundedClock();
  const { client, asked } = await memberClient({ answer: () => apiReply({ type: LISTENER_STATED.type, error: { code: 404, err_code: 10059, description: 'stream not found' } }) }, clock);
  await assert.rejects(take(client, critic, {}, timingOf(undefined, clock)), /stream not found/);
  assert.equal(asked.length, 1);
});

test('a wait whose listener the server left unstated states it again, and hears the message waiting', async () => {
  const clock = boundedClock();
  const late = neverAnswered(clock);
  const post = pulledPost();
  let statements = 0;
  const { client } = await memberClient({ answer: (subject, options) => {
    if (!isStatement(subject)) return post;
    statements += 1;
    return statements === 1 ? late(subject, options) : apiReply(LISTENER_STATED);
  } }, clock);
  assert.equal((await take(client, critic, {}, timingOf(undefined, clock))).message.text, 'hello');
});

const listenerFailedAt = () => apiReply({ type: LISTENER_STATED.type, error: { code: 500, err_code: 10012, description: 'error creating store for consumer' } });

/** A listener's wait of `timeout` on a server that fails to make the listener at the statements `fails(count)` says, by how many it was asked: the text it hears or the failure it ends in, and how long it took. */
async function waitWhereMakingFails(fails, timeout) {
  const clock = boundedClock();
  const post = pulledPost();
  let statements = 0;
  const { client } = await memberClient({ answer: (subject) => {
    if (!isStatement(subject)) return post;
    statements += 1;
    return fails(statements) ? listenerFailedAt() : apiReply(LISTENER_STATED);
  } }, clock);
  const started = clock.now();
  const ended = await take(client, critic, { timeout }, timingOf({ connection: 4000 }, clock)).then(({ message }) => message.text, (error) => error.message);
  return { ended, took: clock.now() - started };
}

test('a wait whose listener the server fails to make, as while it removes the last one, states it again and hears the message waiting', async () => {
  assert.deepEqual(await waitWhereMakingFails((count) => count <= 2), { ended: 'hello', took: 1000 });
});

test("a wait whose listener the server goes on failing to make ends with the server's failure, once that has lasted the connection lease or the wait's time is over", async () => {
  const always = () => true;
  const failure = 'error creating store for consumer';
  assert.deepEqual([await waitWhereMakingFails(always), await waitWhereMakingFails(always, 1500)], [{ ended: failure, took: 4000 }, { ended: failure, took: 1500 }]);
});

test('a wait with no time looks once, giving the server a quarter of a second to hand a message over', async () => {
  const clock = boundedClock();
  const { client, calls } = listenerClient({ clock });
  assert.equal(await take(client, critic, { timeout: 0 }, timingOf(undefined, clock)), undefined);
  assert.deepEqual(calls.waits, [250]);
});

test('a pull ends with no message where the server gives none, where no listener is there to answer it, and where the server leaves it unanswered in time, which alone it says was no answer', async () => {
  const unanswered = async () => { throw new TimeoutError(); };
  const noListener = async () => { throw new RequestError("no responders: 'x'", { cause: new NoRespondersError('x') }); };
  const ended = async () => ({ headers: { code: 409, description: 'Consumer Deleted' } });
  for (const [request, answered] of [[unanswered, false], [noListener, true], [ended, true]]) {
    let asks = 0;
    const nc = connectionFailing({ request: async (subject) => { asks += 1; if (asks > 1) assert.fail('asked again'); return request(subject); } });
    const client = await clientOver(nc, { server: 'nats://stub', inboxPrefix: '_INBOX' }, timingOf(undefined, boundedClock()));
    const pulled = await client.pullOne('S', 'c', 100);
    assert.deepEqual([pulled.answered, pulled.message], [answered, undefined]);
  }
});

test('a wait for a message that stays empty ends at its timeout on the clock', async () => {
  const clock = boundedClock();
  const { client, calls } = listenerClient({ clock });
  assert.equal(await take(client, critic, { timeout: 2500 }, timingOf(undefined, clock)), undefined);
  assert.deepEqual(calls.waits, [2500, 1500, 500]);
});

test("a wait ends at its command's deadline, where that comes before the time it was given is over", async () => {
  const clock = boundedClock();
  const { client, calls } = listenerClient({ clock });
  const start = clock.now();
  assert.equal(await take(client, critic, { timeout: 2500 }, timingOf(undefined, clock, { deadline: start + 1500 })), undefined);
  assert.deepEqual([calls.waits, clock.now()], [[1500, 500], start + 2000]);
});

test('a listen sets out to reach the board past the deadline of its command, however long it was given, and nothing else does', async () => {
  const clock = steppedClock();
  const { port, close } = openNatsBoard({ server: 'nats://127.0.0.1:9' }, { BOARD_KEEPER: '/no/keeper/here' }, timingOf(undefined, clock, { deadline: clock.now() }));
  for (const timeout of [0, 1, 1500]) await assert.rejects(port.take(critic, { timeout }), refusedWith('no-credential'), 'it asked the keeper, which is the first step to the server');
  await assert.rejects(port.facts(critic, BoardId.fresh(systemClock)), refusedWith('no-board'));
  await close();
});

/** How long a listen whose limit is `limit` waits to reach a server that never answers its connect, in milliseconds. */
async function longestReach(signal, limit) {
  const clock = steppedClock();
  const { port, close } = openNatsBoard({ server: 'nats://127.0.0.1:9' }, {}, timingOf(undefined, clock, { deadline: clock.now() + limit }), { connect: () => new Promise(() => {}) });
  const listening = port.take(critic, { timeout: limit }).catch((error) => error);
  await eventually(signal, clock.sleeping, (sleeping) => sleeping > 0, 'the listen waits for the server');
  const longest = clock.longest();
  clock.advance(longest);
  assert.equal((await settles(signal, listening, 'the listen ends')).code, 'no-board');
  await close();
  return longest;
}

test('a listen has one request wait to reach the board, or its own limit where that is longer', async (t) => {
  const reaches = [];
  for (const limit of [0, 1, REQUEST_WAIT_MS + 1000]) reaches.push(await longestReach(t.signal, limit));
  assert.deepEqual(reaches, [REQUEST_WAIT_MS, REQUEST_WAIT_MS, REQUEST_WAIT_MS + 1000]);
});

/** A listener's wait of `timeout` on a server that answers the requests `isAnswered(count)` says, by how many it was asked, and how many that was. */
async function waitAnswered(isAnswered, timeout) {
  const clock = boundedClock();
  const late = neverAnswered(clock);
  let asks = 0;
  const { client } = await memberClient({ answer: async (subject, options) => {
    asks += 1;
    if (!isAnswered(asks)) return late(subject, options);
    return isStatement(subject) ? apiReply(LISTENER_STATED) : pullEnded();
  } }, clock);
  const ended = await take(client, critic, { timeout }, timingOf(undefined, clock)).then(() => 'none', (error) => error.code);
  return { ended, asks };
}

test('a wait whose last look the server left unanswered is refused no-board, though it answered the looks before it', async () => {
  const { ended, asks } = await waitAnswered((count) => count <= 2, 3000);
  assert.equal(ended, 'no-board');
  assert.ok(asks > 2, `${asks} asks`);
});

test('a wait whose last look the server answered ends with none, though it left the looks before it unanswered', async () => {
  const { ended, asks } = await waitAnswered((count) => count > 2, 12_000);
  assert.equal(ended, 'none');
  assert.ok(asks > 2, `${asks} asks`);
});

test('a wait whose listener is stated and whose pulls are never answered is refused no-board', async () => {
  const clock = boundedClock();
  const late = neverAnswered(clock);
  const { client } = await memberClient({ answer: async (subject, options) => (isStatement(subject) ? apiReply(LISTENER_STATED) : late(subject, options)) }, clock);
  await assert.rejects(take(client, critic, { timeout: 3000 }, timingOf(undefined, clock)), refusedWith('no-board'));
});
