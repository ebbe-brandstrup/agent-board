import { eventually, settles, test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { NoRespondersError, PermissionViolationError, ProtocolError, RequestError, TimeoutError } from '@nats-io/nats-core';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { take } from '../src/nats/adapter.mjs';
import { append, recordFor } from '../src/nats/record.mjs';
import { requestsOf } from '../src/nats/request-slots.mjs';
import { isDecided } from '../src/forwarder/decisions.mjs';
import { ASKS, postRequest, requestFileName, serialiseRequest } from '../src/forwarder/requests.mjs';
import { submitPost } from '../src/forwarder/submission.mjs';
import { BoardRefusal, isOfOneMessage, ofOneMessage } from '../src/refusal.mjs';
import { askedAgain, NeverAnswered, reasking } from '../src/nats/asking-again.mjs';
import { clientOver } from '../src/nats/board-client.mjs';
import { connectionLimits } from '../src/nats/connect.mjs';
import { listing } from '../src/nats/stream-views.mjs';
import { storedMessage } from '../src/nats/stored-messages.mjs';
import { atomicBatch } from '../src/nats/stream-writes.mjs';
import { connecting, isOfTheBoard } from '../src/nats/failures.mjs';
import { REQUESTS } from '../src/nats/layout.mjs';
import { SUBJECTS } from '../src/nats/subjects.mjs';
import { unreadOf } from '../src/nats/unread.mjs';
import { newPost, serialiseRecord } from '../src/records.mjs';
import { REQUEST_WAIT_MS, timingOf } from '../src/timing.mjs';
import { EMPTY_WAKE_RECORD } from '../src/wake-record.mjs';
import { boundedClock, otherWorkFirst, steppedClock } from './support/values/clock.mjs';
import { systemClock } from '../src/system-clock.mjs';
import { apiReply, connectionFailing, notFound } from './support/values/nats/stub-connection.mjs';

const critic = MemberId.parse('run/critic');
const builder = MemberId.parse('run/builder');
/** More asks than any case here needs, so a loop that never ends fails by assertion rather than by timing out. */
const MOST_ASKS = 50;

/**
 * A connection whose `request` is left unanswered `unanswered` times, then answers `answer`. It is
 * closed once `closesAfter` requests have been asked, never by default.
 */
function connectionAnswering({ unanswered, answer = 'answered', closesAfter = Infinity }) {
  return new (class Connection {
    /** Private, as the library's connection keeps its own: a method called on anything but the connection itself cannot reach it. */
    #count = 0;
    isClosed() { return this.#count >= closesAfter; }
    async request() {
      this.#count += 1;
      if (this.#count > MOST_ASKS) assert.fail('asked again without end');
      if (this.#count <= unanswered) throw new TimeoutError();
      return answer;
    }
    async flush() { return `flushed after ${this.#count}`; }
    asked() { return this.#count; }
  })();
}

test('work a server leaves unanswered in time while its connection is open is asked again until it is answered', async () => {
  const nc = connectionAnswering({ unanswered: 2 });
  assert.equal(await askedAgain(nc, () => nc.request()), 'answered');
  assert.equal(nc.asked(), 3);
});

test('work a server never answers stops being asked again once its bound has passed, as no-board, and not before', async () => {
  const clock = boundedClock();
  const nc = connectionAnswering({ unanswered: Infinity });
  const asked = askedAgain(nc, async () => { await clock.sleep(1000); return nc.request(); }, { clock, within: 3500 });
  await assert.rejects(asked, (error) => error instanceof NeverAnswered && error.code === 'no-board' && error.message.includes('3500'));
  assert.deepEqual([nc.asked(), clock.slept.length], [4, 4]);
});

test("a run's stop ends an ask under way with the stop's own reason, and work begun after the stop is asked once", async (t) => {
  const stop = new AbortController();
  const reason = new Error('stopped');
  const waiting = askedAgain(connectionAnswering({ unanswered: 0 }), () => new Promise(() => {}), { signal: stop.signal });
  stop.abort(reason);
  await assert.rejects(settles(t.signal, waiting, 'the ask ends with the run'), (error) => error === reason && isOfTheBoard(error));
  assert.equal(await askedAgain(connectionAnswering({ unanswered: 0 }), async () => 'released', { signal: stop.signal }), 'released');
  const silent = connectionAnswering({ unanswered: Infinity });
  await assert.rejects(askedAgain(silent, () => silent.request(), { signal: stop.signal }), (error) => error === reason);
  assert.equal(silent.asked(), 1);
});

test('work stops being asked again once the connection has closed, and fails as the work did', async () => {
  const nc = connectionAnswering({ unanswered: Infinity, closesAfter: 3 });
  await assert.rejects(askedAgain(nc, () => nc.request()), TimeoutError);
  assert.equal(nc.asked(), 3);
});

test('a failure that is not an unanswered request is thrown at once, whatever the connection', async () => {
  const fault = new TypeError('not a function');
  let asked = 0;
  await assert.rejects(askedAgain({ isClosed: () => false }, async () => { asked += 1; throw fault; }), fault);
  assert.equal(asked, 1);
});

test('a request made through a connection asked again is answered after it times out twice, and its other methods are the connection\'s own', async () => {
  const nc = connectionAnswering({ unanswered: 2 });
  const through = reasking(nc);
  assert.equal(await through.request('subject', 'data'), 'answered');
  assert.equal(nc.asked(), 3);
  assert.equal(await through.flush(), 'flushed after 3');
  assert.equal(through.isClosed(), false);
});

test('a connection is limited by its lease alone: the connect takes the lease, and pings every third of it with two left unanswered', () => {
  assert.deepEqual(connectionLimits(60_000), { timeout: 60_000, pingInterval: 20_000, maxPingOut: 2 });
  assert.deepEqual(connectionLimits(1000), { timeout: 1000, pingInterval: 334, maxPingOut: 2 });
});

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
      return true;
    },
    pullOne: async (stream, consumer, wait) => {
      calls.waits.push(wait);
      if (pulls.length === 0) {
        if (calls.pulled > MOST_ASKS) assert.fail('pulled again without end');
        calls.pulled += 1;
        clock.advance(1000);
        return undefined;
      }
      return pulls.shift();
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

test('a wait for a server that answers nothing ends one request wait past its timeout at most, having pulled nothing', async (t) => {
  const clock = boundedClock();
  const { client, asked } = await memberClient({ answer: neverAnswered(clock) }, clock);
  const started = clock.now();
  assert.equal(await settles(t.signal, take(client, critic, { timeout: 3000 }, timingOf(undefined, clock)), 'the wait ends'), undefined);
  assert.ok(clock.now() - started <= 3000 + REQUEST_WAIT_MS, `${clock.now() - started} ms`);
  assert.ok(asked.length > 0 && asked.every(isStatement), JSON.stringify(asked));
});

test('a wait whose last look the server answers as late as it may ends at most 10.25 s past its timeout', async (t) => {
  const clock = boundedClock();
  const late = neverAnswered(clock);
  const { client } = await memberClient({ answer: async (subject, options) => {
    if (!isStatement(subject)) return late(subject, options);
    await clock.sleep(REQUEST_WAIT_MS);
    return apiReply(LISTENER_STATED);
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

test('a wait with no time looks once, giving the server a quarter of a second to hand a message over', async () => {
  const clock = boundedClock();
  const { client, calls } = listenerClient({ clock });
  assert.equal(await take(client, critic, { timeout: 0 }, timingOf(undefined, clock)), undefined);
  assert.deepEqual(calls.waits, [250]);
});

test('a pull ends with no message where the server gives none, where it leaves the pull unanswered in time, and where no listener is there to answer it', async () => {
  const unanswered = async () => { throw new TimeoutError(); };
  const noListener = async () => { throw new RequestError("no responders: 'x'", { cause: new NoRespondersError('x') }); };
  const ended = async () => ({ headers: { code: 409, description: 'Consumer Deleted' } });
  for (const request of [unanswered, noListener, ended]) {
    let asks = 0;
    const nc = connectionFailing({ request: async (subject) => { asks += 1; if (asks > 1) assert.fail('asked again'); return request(subject); } });
    const client = await clientOver(nc, { server: 'nats://stub', inboxPrefix: '_INBOX' }, timingOf(undefined, boundedClock()));
    assert.equal(await client.pullOne('S', 'c', 100), undefined);
  }
});

test('a wait for a message that stays empty ends at its timeout on the clock', async () => {
  const clock = boundedClock();
  const { client, calls } = listenerClient({ clock });
  assert.equal(await take(client, critic, { timeout: 2500 }, timingOf(undefined, clock)), undefined);
  assert.deepEqual(calls.waits, [2500, 1500, 500]);
});

/** The member's own client over a board that holds the records written to it, by subject, and nothing else. */
function recordingClient() {
  const stored = new Map();
  const client = {
    member: critic,
    writeOnce: async (subject, text) => { stored.set(subject, text); },
    get: async (_, subject) => (stored.has(subject) ? { string: () => stored.get(subject) } : null),
    first: async (_, filter) => [...stored.keys()].filter((subject) => filter.endsWith('>') && subject.startsWith(filter.slice(0, -1))).map((subject) => ({ subject }))[0] ?? null,
    whileOpen: (work) => work,
  };
  return { client, stored, door: requestsOf({ open: async () => client }, boundedClock(), { held: async () => null }) };
}
/** How a look-up reads a record it can read whole, led to each message by the record of its id. */
const READ_WHOLE = { filters: () => assert.fail('every message is found by its id'), sayFault: () => assert.fail('every record is read') };
const readRequestName = () => requestFileName({ message: BoardId.fresh(systemClock), fact: ASKS.read, attempt: BoardId.fresh(systemClock) });

test("a member's slot that cannot be read holds no request under any name, so a post beside it is written and one queued already is found", async () => {
  const unreadable = storedMessage({ get headers() { throw new Error('no name is read'); }, string: () => 'SECRET' });
  const queued = BoardId.fresh(systemClock);
  const slots = new Map([[SUBJECTS.request(critic, 0), unreadable], [SUBJECTS.request(critic, 1), { headers: { get: () => requestFileName({ message: queued }) }, string: () => serialiseRequest(postRequest({ to: builder, text: 'queued' })) }]]);
  const written = [];
  const client = { member: critic, get: async (_, subject) => slots.get(subject) ?? null, writeOnce: async (subject) => { written.push(subject); return {}; }, whileOpen: (work) => work };
  const door = requestsOf({ open: async () => client }, boundedClock(), { held: async () => null });
  const asking = (id) => door.write(requestFileName({ message: id }), postRequest({ to: builder, text: 'asked' }));
  assert.equal((await asking(queued)).existing.text, 'queued');
  assert.equal((await asking(BoardId.fresh(systemClock))).existing, undefined);
  assert.equal(written.length, 1);
});

test('a refusal the forwarder recorded reads back to the member with its code, its reason and whether it is of the one message, and a later pass finds the request refused', async () => {
  const { client, door } = recordingClient();
  for (const refusal of [ofOneMessage(new BoardRefusal('not-granted', 'sent to someone else')), new BoardRefusal('not-granted', 'not a member the grants define')]) {
    const name = readRequestName();
    assert.equal(isDecided(await recordFor(client, { owner: critic, name }, READ_WHOLE), { owner: critic, name }), false);
    await append(client, undefined, { outcome: 'refused', owner: critic, name, refusal });
    const read = await door.refusal(name);
    assert.deepEqual([read.code, read.message, isOfOneMessage(read)], [refusal.code, refusal.message, isOfOneMessage(refusal)]);
    assert.equal(isDecided(await recordFor(client, { owner: critic, name }, READ_WHOLE), { owner: critic, name }), true);
  }
});

test('a recorded refusal that cannot be read answers its member bad-record, as the refusal of the request, and a later pass finds the request refused', async () => {
  const { client, stored, door } = recordingClient();
  for (const text of ['{"code":', '[]', '{"code":"not-granted","why":"no"}', '{"code":"not-granted","why":"no","ofOneMessage":"yes"}']) {
    const name = readRequestName();
    stored.set(SUBJECTS.refused(critic, name), text);
    const read = await door.refusal(name);
    assert.deepEqual([read instanceof BoardRefusal, read.code, isOfOneMessage(read)], [true, 'bad-record', false], text);
    assert.equal(isDecided(await recordFor(client, { owner: critic, name }, READ_WHOLE), { owner: critic, name }), true);
  }
});

test("a message whose records cannot be read is looked up all the same: who it is between where its post is there, and the reason only where the post or the facts are asked for", async () => {
  const id = BoardId.fresh(systemClock);
  const entry = { owner: critic, name: requestFileName({ message: id, fact: ASKS.read, attempt: BoardId.fresh(systemClock) }) };
  const address = { to: critic, id, from: builder };
  const another = { ...address, id: BoardId.fresh(systemClock) };
  const addressText = (of) => SUBJECTS.post(of).slice('board.post.'.length);
  const post = newPost({ id, from: builder, to: critic, text: 'held', verifiedBy: 'credential', at: '2026-12-08T10:00:00.000Z', threadOf: () => undefined });
  const held = { [SUBJECTS.id(id)]: addressText(address), [SUBJECTS.post(address)]: serialiseRecord(post) };
  const { client, stored } = recordingClient();
  const lookedUp = async (records) => {
    const unread = [];
    stored.clear();
    for (const [subject, text] of Object.entries(records)) if (text !== undefined) stored.set(subject, text);
    const record = await recordFor(client, entry, { filters: () => [SUBJECTS.postsTo(critic)], sayFault: (subject, error) => unread.push([subject, error.code]) });
    const { from, to } = record.addressed(id);
    return { record, unread, between: [from?.toString(), to?.toString()] };
  };
  const refusedAsDamaged = (ask, quoted) => assert.throws(ask, (error) => error.code === 'bad-record' && isOfOneMessage(error) && error.message.includes(id.toString()) && !error.message.includes(quoted));
  const intact = await lookedUp(held);
  assert.deepEqual([intact.record.post(id).text, intact.between, intact.unread], ['held', ['run/builder', 'run/critic'], []]);
  for (const damaged of ['SECRET', '{', serialiseRecord(post).replace('run/builder', 'SECRET member')]) {
    const { record, unread, between } = await lookedUp({ ...held, [SUBJECTS.post(address)]: damaged });
    assert.deepEqual([between, unread], [['run/builder', 'run/critic'], [[SUBJECTS.post(address), unread[0]?.[1]]]], damaged);
    refusedAsDamaged(() => record.post(id), 'SECRET');
  }
  const answered = SUBJECTS.fact('answered', address);
  const { record, unread } = await lookedUp({ ...held, [answered]: '{"kind":"SECRET"}' });
  assert.deepEqual([record.post(id).text, unread], ['held', [[answered, 'bad-record']]]);
  assert.ok('answered' in record.facts(id), 'a fact that cannot be read is held all the same');
  refusedAsDamaged(() => record.facts(id).answered, 'SECRET');
  for (const [what, records] of Object.entries({
    'an address that is none': { ...held, [SUBJECTS.id(id)]: 'SECRET' },
    'the address of another message': { ...held, [SUBJECTS.id(id)]: addressText(another), [SUBJECTS.post(another)]: serialiseRecord(post) },
    'an address that holds no post': { ...held, [SUBJECTS.id(id)]: addressText({ ...address, from: critic }) },
  })) {
    const looked = await lookedUp(records);
    assert.deepEqual([looked.between, looked.record.post(id).text, looked.unread], [['run/builder', 'run/critic'], 'held', [[SUBJECTS.id(id), 'bad-record']]], `${what}: the post is found among those the member may read`);
  }
  for (const [what, records] of Object.entries({ 'no post': {}, "another message's post": { [SUBJECTS.post(another)]: serialiseRecord(post) } })) {
    const looked = await lookedUp({ [SUBJECTS.id(id)]: addressText(address), ...records });
    assert.deepEqual([looked.between, looked.unread.length], [[undefined, undefined], 1], what);
    refusedAsDamaged(() => looked.record.post(id), 'SECRET');
  }
});

/** What `unreadOf` asks of a client whose follow has nothing to report. */
function quietClient(clock) {
  return { clock, follow: async () => ({ caughtUp: async () => {}, stop: async () => {} }) };
}

test('a look for an unread message with nothing to find ends at its deadline on the clock, having waited on it', async () => {
  const clock = boundedClock();
  const unread = unreadOf(quietClient(clock), critic, { read: async () => ({ record: EMPTY_WAKE_RECORD }) });
  const started = clock.now();
  assert.equal(await unread.next({ session: 'session' }, started + 4000, []), undefined);
  assert.deepEqual(clock.slept, [4000]);
});

test('an atomic batch whose commit the server leaves unanswered is sent again whole, under a batch id of its own', async () => {
  const published = [];
  let commits = 0;
  const nc = {
    isClosed: () => false,
    publish: (subject, payload, { headers }) => published.push(headers.get('Nats-Batch-Id')),
    request: async (subject, payload, { headers }) => {
      commits += 1;
      published.push(headers.get('Nats-Batch-Id'));
      if (commits === 1) throw new TimeoutError();
      return { json: () => ({}) };
    },
  };
  await atomicBatch(nc, [{ subject: 'a', payload: '1' }, { subject: 'b', payload: '2' }], { readLast: async () => null, requestWait: REQUEST_WAIT_MS });
  assert.equal(published.length, 4);
  assert.deepEqual([published[0] === published[1], published[2] === published[3], published[0] === published[2]], [true, true, false]);
});

test('an atomic batch whose commit the server left unanswered, and whose last message the board holds, is not sent again', async () => {
  let sent = 0;
  const nc = {
    isClosed: () => false,
    publish: () => { sent += 1; },
    request: async () => {
      sent += 1;
      if (sent > 4) assert.fail('the batch was sent again');
      throw new TimeoutError();
    },
  };
  await atomicBatch(nc, [{ subject: 'a', payload: '1' }, { subject: 'b', payload: '2' }], { readLast: async (subject) => ({ string: () => (subject === 'b' ? '2' : 'other') }), requestWait: REQUEST_WAIT_MS });
  assert.equal(sent, 2);
});

test("a post whose write the server refuses for the member's permissions, nothing having been written, is refused not-granted with no wait, saying to issue the credential again", async () => {
  const clock = boundedClock();
  const violation = PermissionViolationError.parse(`Permissions Violation for Publish to "$JS.API.DIRECT.GET.${REQUESTS}.${SUBJECTS.request(builder, 0)}"`);
  const nc = connectionFailing({ request: async (subject) => { if (subject.startsWith('req.')) assert.fail('wrote after the server refused a request of the write'); throw violation; } });
  const client = { ...(await clientOver(await connecting('nats://stub', async () => nc), { server: 'nats://stub', inboxPrefix: '_INBOX' }, timingOf(undefined, clock))), member: builder };
  const door = requestsOf({ open: async () => client }, clock, { held: async () => undefined, posted: async () => undefined });
  await assert.rejects(
    submitPost(door, { message: BoardId.fresh(systemClock) }, { to: 'run/critic', text: 'hi' }, { from: builder, timing: timingOf({ forwarder: 4000 }, clock), reachWithin: 60_000 }),
    (error) => error.code === 'not-granted' && /board issue/.test(error.message) && error.details.id === undefined,
  );
  assert.equal(clock.slept.length, 0);
});

test('a post whose connection the server closes for its credential while the write is under way, the write perhaps landed, is not answered as writing nothing: it is found out by reading, as any unknown outcome', async () => {
  const clock = boundedClock();
  let writes = 0;
  const closing = Promise.withResolvers();
  const nc = connectionFailing({
    closed: closing.promise,
    request: async (subject) => {
      if (!subject.startsWith('req.')) return notFound();
      writes += 1;
      closing.resolve(new ProtocolError('User Authentication Revoked'));
      throw new RequestError('connection closed');
    },
  });
  const client = { ...(await clientOver(await connecting('nats://stub', async () => nc), { server: 'nats://stub', inboxPrefix: '_INBOX' }, timingOf(undefined, clock))), member: builder };
  const open = async () => {
    if (writes > 0) throw new BoardRefusal('not-granted', "the board's server refused the credential: Authorization Violation");
    return client;
  };
  const door = requestsOf({ open }, clock, { held: async () => undefined, posted: async () => undefined });
  const message = BoardId.fresh(systemClock);
  await assert.rejects(
    submitPost(door, { message }, { to: 'run/critic', text: 'hi' }, { from: builder, timing: timingOf({ forwarder: 4000 }, clock), reachWithin: 60_000 }),
    (error) => error.code === 'unconfirmed' && error.details.id === String(message),
  );
  assert.equal(writes, 1);
  assert.ok(clock.slept.length > 0, 'it was looked for again');
});

test('a post whose connection cannot be opened for its write, nothing having been written, is refused no-board with no id and no wait', async () => {
  const clock = boundedClock();
  let opened = 0;
  const connection = { open: async () => { opened += 1; if (opened > 1) throw new BoardRefusal('no-board', 'no board at the server'); return { whileOpen: (work) => work }; } };
  const door = requestsOf(connection, clock, { held: async () => undefined, posted: async () => undefined });
  await assert.rejects(
    submitPost(door, { message: BoardId.fresh(systemClock) }, { to: 'run/critic', text: 'hi' }, { from: builder, timing: timingOf({ forwarder: 4000 }, clock), reachWithin: 60_000 }),
    (error) => error.code === 'no-board' && error.details.id === undefined,
  );
  assert.deepEqual([opened, clock.slept.length], [2, 0]);
});
