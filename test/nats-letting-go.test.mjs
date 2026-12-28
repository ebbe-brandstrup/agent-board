import { eventually, settles, test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { RequestError, TimeoutError } from '@nats-io/nats-core';
import { clientOver } from '../src/nats/board-client.mjs';
import { openNatsBoard } from '../src/nats/adapter.mjs';
import { connectWith } from '../src/nats/connect.mjs';
import { heldRecordOf } from '../src/nats/forwarding.mjs';
import { patienceOf } from '../src/nats/letting-go.mjs';
import { MemberId } from '../src/member-id.mjs';
import { REQUEST_WAIT_MS, timingOf } from '../src/timing.mjs';
import { otherWorkFirst, steppedClock } from './support/values/clock.mjs';
import { apiReply, connectionToUnreadBucket } from './support/values/nats/stub-connection.mjs';

const VIEWS = ['view_a', 'view_b'];
const never = () => new Promise(() => {});
const heldByAnother = () => apiReply({ type: 'io.nats.jetstream.api.v1.consumer_create_response', error: { code: 400, err_code: 10148, description: 'consumer already exists' } });

/**
 * A server that keeps each view made under its name until it is removed, and a client over it whose run `stop`
 * stops. It does what it is asked at once, and its answer to a request arrives where `answers(kind, count)` says so,
 * `kind` the request's verb and `count` how many of that verb it was asked. `held` maps each name to the inbox its
 * view was made for, and `closed` says what was held as the connection closed.
 */
async function stoppable({ answers = () => true, held = new Map() } = {}) {
  const clock = steppedClock();
  const run = new AbortController();
  const wire = connectionToUnreadBucket({ entries: [] });
  const [counts, closed] = [{}, []];
  const request = async (subject, data) => {
    const [, , , verb, , name] = subject.split('.');
    counts[verb] = (counts[verb] ?? 0) + 1;
    const isAnswered = answers(verb, counts[verb]);
    if (verb === 'CREATE') {
      const { config } = JSON.parse(new TextDecoder().decode(data));
      if ((held.get(config.name) ?? config.deliver_subject) !== config.deliver_subject) return heldByAnother();
      held.set(config.name, config.deliver_subject);
    }
    if (verb === 'DELETE') held.delete(name);
    return isAnswered ? wire.request(subject, data) : never();
  };
  const nc = { ...wire, request, close: async () => { closed.push([...held.keys()]); } };
  const timing = timingOf(undefined, clock, { signal: run.signal });
  const client = await clientOver(nc, { server: 'nats://stub', inboxPrefix: '_INBOX', views: () => VIEWS }, timing);
  const listing = client.list('KV_unread', 'filter');
  listing.catch(() => {});
  return { client, clock, held, counts, closed, listing, stop: () => run.abort(), isTheStop: (error) => error === run.signal.reason };
}

/** The point a listing is stopped at, by the first request of the kind left unanswered. */
const STOPPED_AT = { 'the making of its view': 'CREATE', 'the look whether its view has caught up': 'INFO', 'the removal of its view': 'DELETE' };
for (const [what, verb] of Object.entries(STOPPED_AT)) {
  test(`a listing stopped while ${what} is unanswered ends with the stop's reason, and its view is let go before the connection closes`, async (t) => {
    const { client, held, counts, closed, listing, stop, isTheStop } = await stoppable({ answers: (kind, count) => kind !== verb || count > 1 });
    await eventually(t.signal, () => counts[verb], (count) => count === 1, `the server is asked for ${verb}`);
    stop();
    await assert.rejects(settles(t.signal, listing, 'the listing ends'), isTheStop);
    await settles(t.signal, client.close(), 'the connection closes');
    assert.deepEqual([[...held.keys()], closed], [[], [[]]]);
  });
}

test("a listing begun after the stop makes no view, and ends with the stop's reason", async (t) => {
  const { client, held, counts, listing, stop, isTheStop } = await stoppable();
  await listing;
  stop();
  const { CREATE: made } = counts;
  await assert.rejects(settles(t.signal, client.list('KV_unread', 'filter'), 'the listing ends'), isTheStop);
  assert.deepEqual([counts.CREATE, held.size], [made, 0]);
});

test("a listing stopped while it waits for a view name that is free ends with the stop's reason, asks for none after it, and lets go of no other's view", async (t) => {
  const others = new Map(VIEWS.map((name) => [name, 'another inbox']));
  const { client, clock, held, counts, listing, stop, isTheStop } = await stoppable({ held: others });
  await eventually(t.signal, clock.sleeping, (sleeping) => sleeping > 0, 'the listing waits for a name');
  const { CREATE: asked } = counts;
  stop();
  await assert.rejects(settles(t.signal, listing, 'the listing ends'), isTheStop);
  await client.close();
  assert.deepEqual([counts.CREATE, counts.DELETE, clock.sleeping(), held.size], [asked, undefined, 0, VIEWS.length]);
});

test('a stopped connection to a server that answers nothing more closes one request wait after the stop, whatever it holds', async (t) => {
  const { client, clock, counts, closed, listing, stop } = await stoppable({ answers: (kind) => kind !== 'CREATE' });
  await eventually(t.signal, () => counts.CREATE, (count) => count === 1, 'the view is asked for');
  stop();
  await assert.rejects(settles(t.signal, listing, 'the listing ends'));
  const closing = client.close();
  await eventually(t.signal, clock.sleeping, (sleeping) => sleeping > 0, 'the closing waits for the view');
  clock.advance(REQUEST_WAIT_MS - 1);
  assert.equal(closed.length, 0);
  clock.advance(1);
  await settles(t.signal, closing, 'the connection closes');
  assert.equal(closed.length, 1);
});

/** A forwarder's record over a connection whose bucket notes what it is asked, its `put` answered as `putting` says. */
function recordHeld({ putting = async () => {}, removing = async () => {} } = {}) {
  const clock = steppedClock();
  const run = new AbortController();
  const patience = patienceOf(timingOf(undefined, clock, { signal: run.signal }));
  const asked = [];
  const bucket = { put: (key) => { asked.push(`put ${key}`); return patience.asking(putting); }, delete: (key) => { asked.push(`delete ${key}`); return patience.asking(removing); } };
  const on = (work) => work({ bucket: async () => bucket });
  const record = heldRecordOf({ whileOpen: on, lettingGo: on }, 'holder', timingOf(undefined, clock), patience);
  return { record, asked, clock, stop: () => run.abort() };
}

test("a forwarder's record that was put, or whose putting was cut off, is let go, and one never asked for is not looked for", async () => {
  const cutOff = recordHeld({ putting: async () => { throw new Error('the stop'); } });
  await assert.rejects(cutOff.record.put());
  await cutOff.record.letGo();
  assert.deepEqual(cutOff.asked, ['put holder', 'delete holder']);
  const unasked = recordHeld();
  await unasked.record.letGo();
  assert.deepEqual(unasked.asked, []);
});

test('letting a stopped forwarder\'s record go is given up once the server has left it unanswered for one request wait, however long after the stop it is asked', async (t) => {
  const { record, clock, stop } = recordHeld({ removing: never });
  await record.put();
  stop();
  clock.advance(60_000);
  let isOver = false;
  const letting = record.letGo().then(() => { isOver = true; });
  await eventually(t.signal, clock.sleeping, (sleeping) => sleeping > 0, 'the letting go is bounded');
  clock.advance(REQUEST_WAIT_MS - 1);
  await otherWorkFirst();
  assert.equal(isOver, false);
  clock.advance(1);
  await settles(t.signal, letting, 'the letting go is given up');
});

/** A stopped run's patience, and what asks a server that leaves an ask unanswered for `ms`, or answers it after `ms`. */
function stoppedRun() {
  const clock = steppedClock();
  const run = new AbortController();
  const patience = patienceOf(timingOf(undefined, clock, { signal: run.signal }));
  run.abort();
  const unansweredFor = (ms) => patience.asking(async () => { await clock.sleep(ms); throw new TimeoutError(); });
  const answeredAfter = (ms) => patience.asking(async () => { await clock.sleep(ms); return 'answered'; });
  /** Moves the clock on by `ms`, and lets what then runs run. */
  const passes = async (ms) => { clock.advance(ms); await otherWorkFirst(); };
  return { clock, patience, unansweredFor, answeredAfter, passes };
}

/** What `work` given a run's patience came to so far: `under way`, `given up` or what it settled as. */
function outcomeOf({ within }, work) {
  const outcome = { is: 'under way' };
  within(work).then((value) => { outcome.is = value ?? 'given up'; }, (error) => { outcome.is = error; });
  return outcome;
}

test('time in which a stopped run asks the server nothing is no silence of the server\'s, and what it then leaves unanswered is', async () => {
  const { clock, patience, passes } = stoppedRun();
  const outcome = outcomeOf(patience, clock.sleep(60_000).then(() => patience.asking(never)));
  await passes(60_000);
  assert.equal(outcome.is, 'under way');
  await passes(REQUEST_WAIT_MS - 1);
  assert.equal(outcome.is, 'under way');
  await passes(1);
  assert.equal(outcome.is, 'given up');
});

test('a server that answers each request of a stopped run in time is waited for however many it is asked, and one silent after an answer for one request wait from it', async () => {
  const { patience, answeredAfter, passes } = stoppedRun();
  const outcome = outcomeOf(patience, (async () => {
    for (let asks = 0; asks < 3; asks += 1) await answeredAfter(REQUEST_WAIT_MS - 1);
    return patience.asking(never);
  })());
  for (let asks = 0; asks < 3; asks += 1) await passes(REQUEST_WAIT_MS - 1);
  await passes(REQUEST_WAIT_MS - 1);
  assert.equal(outcome.is, 'under way');
  await passes(1);
  assert.equal(outcome.is, 'given up');
});

test('requests a server leaves unanswered one after another share one request wait, and work that asks it again later has none', async () => {
  const { clock, patience, unansweredFor, passes } = stoppedRun();
  const outcome = outcomeOf(patience, unansweredFor(3000).catch(() => clock.sleep(1000)).then(() => patience.asking(never)));
  await passes(3000);
  await passes(1000);
  await passes(REQUEST_WAIT_MS - 3000 - 1);
  assert.equal(outcome.is, 'under way');
  await passes(1);
  assert.equal(outcome.is, 'given up');
  const later = outcomeOf(patience, patience.asking(never));
  await otherWorkFirst();
  assert.equal(later.is, 'given up');
});

test('a request a server left unanswered starts anew its time once another is answered, and a server heard again is waited for again', async () => {
  const { patience, answeredAfter, passes } = stoppedRun();
  const outcome = outcomeOf(patience, patience.asking(never));
  answeredAfter(3000);
  await passes(3000);
  await passes(REQUEST_WAIT_MS - 1);
  assert.equal(outcome.is, 'under way');
  await passes(1);
  assert.equal(outcome.is, 'given up');
  const heardAgain = outcomeOf(patience, patience.asking(async () => 'answered'));
  await otherWorkFirst();
  const later = outcomeOf(patience, patience.asking(never));
  await passes(REQUEST_WAIT_MS - 1);
  assert.deepEqual([heardAgain.is, later.is], ['given up', 'under way']);
});

test('a request under way as its run is stopped is waited for one request wait from the stop, and a run that has not ended has no bound', async () => {
  const clock = steppedClock();
  const run = new AbortController();
  const patience = patienceOf(timingOf(undefined, clock, { signal: run.signal }));
  const outcome = outcomeOf(patience, patience.asking(never));
  clock.advance(60_000);
  await otherWorkFirst();
  assert.equal(clock.sleeping(), 0);
  run.abort();
  clock.advance(REQUEST_WAIT_MS - 1);
  await otherWorkFirst();
  assert.equal(outcome.is, 'under way');
  clock.advance(1);
  await otherWorkFirst();
  assert.equal(outcome.is, 'given up');
});

test('a request over a connection made for a run counts in the patience of that run', async () => {
  const clock = steppedClock();
  const run = new AbortController();
  const timing = timingOf(undefined, clock, { signal: run.signal });
  const patience = patienceOf(timing);
  const nc = { ...connectionToUnreadBucket({ entries: [] }), request: never };
  const client = await connectWith({ server: 'nats://stub' }, 'a credential', timing, { patience, transport: async () => nc });
  run.abort();
  const outcome = outcomeOf(patience, client.get('BOARD', 'a.subject'));
  await otherWorkFirst();
  clock.advance(REQUEST_WAIT_MS);
  await otherWorkFirst();
  assert.equal(outcome.is, 'given up');
});

test('the connections a run makes leave nothing of their own registered on its stop', async () => {
  const run = new AbortController();
  const timing = timingOf(undefined, steppedClock(), { signal: run.signal });
  const patience = patienceOf(timing);
  const registered = getEventListeners(run.signal, 'abort').length;
  for (let made = 0; made < 3; made += 1) await clientOver(connectionToUnreadBucket({ entries: [] }), { server: 'nats://stub', inboxPrefix: '_INBOX' }, timing, patience);
  assert.equal(getEventListeners(run.signal, 'abort').length, registered);
});

const critic = MemberId.parse('run/critic');
const LIMIT_MS = 60_000;

/**
 * The port of a command that records its end, its limit `LIMIT_MS` off, over a connection that was reached and
 * answers each request after `answersAfter` milliseconds, or none where that is undefined. `lose()` closes the
 * connection, which fails what it left unanswered, and one made after it is never answered.
 */
function reachedAnswering(answersAfter) {
  const clock = steppedClock();
  const command = new AbortController();
  const wire = connectionToUnreadBucket({ entries: [] });
  const lost = Promise.withResolvers();
  const untilLost = () => lost.promise.then(() => { throw new RequestError('connection closed'); });
  let isLost = false;
  let connects = 0;
  let requests = 0;
  const request = async (subject, data) => {
    requests += 1;
    await (answersAfter === undefined ? untilLost() : clock.sleep(answersAfter));
    return wire.request(subject, data);
  };
  const nc = { ...wire, request, isClosed: () => isLost, closed: () => lost.promise, close: () => (answersAfter === undefined ? never() : wire.close()) };
  const connect = async (config, keeper, timing, patience) => {
    connects += 1;
    if (connects > 1) return never();
    return { ...(await clientOver(nc, { server: 'nats://stub', inboxPrefix: '_INBOX' }, timing, patience)), member: critic };
  };
  const timing = timingOf(undefined, clock, { deadline: clock.now() + LIMIT_MS, finishingStop: command.signal });
  const opened = openNatsBoard({ server: 'nats://stub' }, {}, timing, { connect });
  return { ...opened, clock, stop: () => command.abort(), lose: () => { isLost = true; lost.resolve(); }, requests: () => requests };
}

const isUnanswered = (error) => error?.code === 'no-board' && /past its stop or its time limit/.test(error.message);

/** What ends a command that records its end, and what it waits on then: a silent server, and a connection it lost being made again. */
const ENDS = { stop: ({ stop }) => stop(), limit: ({ clock }) => clock.advance(LIMIT_MS) };
const WAITS_ON = { 'a server gone silent': () => {}, 'a lost connection being made again': ({ lose }) => lose() };
for (const [what, before] of Object.entries(WAITS_ON)) {
  for (const [end, endedBy] of Object.entries(ENDS)) {
    test(`past its ${end} a command that records its end has one request wait in all for ${what}, its closing included`, async (t) => {
      const reached = reachedAnswering(undefined);
      const { port, clock, close } = reached;
      const first = port.memberState(critic).catch((error) => error);
      await eventually(t.signal, reached.requests, (requests) => requests === 1, 'the board is reached');
      before(reached);
      let refusal;
      const recording = port.memberState(critic).catch((error) => { refusal = error; });
      await otherWorkFirst();
      endedBy(reached);
      clock.advance(REQUEST_WAIT_MS - 1);
      await otherWorkFirst();
      assert.equal(refusal, undefined);
      clock.advance(1);
      await settles(t.signal, recording, 'the recording is given up');
      assert.ok(isUnanswered(refusal), String(refusal));
      assert.equal((await settles(t.signal, first, 'the look under way ends')).code, 'no-board');
      assert.ok(isUnanswered(await settles(t.signal, port.memberState(critic).catch((error) => error), 'work begun after it is given no more')));
      await settles(t.signal, close().catch((error) => error), 'the closing is given no more');
    });
  }
}

for (const [end, endedBy] of Object.entries(ENDS)) {
  test(`past its ${end} a command that records its end does so on a server that answers slowly, however long it was busy with work of its own before it asked`, async (t) => {
    const reached = reachedAnswering(REQUEST_WAIT_MS - 1);
    const { port, clock, close } = reached;
    const recorded = async () => {
      const recording = port.memberState(critic);
      let isOver = false;
      recording.finally(() => { isOver = true; }).catch(() => {});
      for (let answers = 0; !isOver; answers += 1) {
        assert.ok(answers < 10, 'the server is asked again without end');
        await eventually(t.signal, () => clock.sleeping() > 0 || isOver, (isWaiting) => isWaiting, 'the server is asked');
        clock.advance(REQUEST_WAIT_MS - 1);
        await otherWorkFirst();
      }
      return recording;
    };
    const before = await recorded();
    endedBy(reached);
    clock.advance(60_000);
    assert.deepEqual(await recorded(), before);
    assert.deepEqual(await recorded(), before);
    await settles(t.signal, close(), 'the connection closes');
  });
}

test('a command that gave up on the board lets go of it without waiting for the server', async (t) => {
  const { port, close, requests } = reachedAnswering(undefined);
  port.memberState(critic).catch(() => {});
  await eventually(t.signal, requests, (count) => count === 1, 'the board is reached');
  await settles(t.signal, close({ gaveUp: true }), 'letting go of it waits for nothing');
});
