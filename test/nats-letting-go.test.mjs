import { eventually, settles, test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { clientOver } from '../src/nats/board-client.mjs';
import { openNatsBoard } from '../src/nats/adapter.mjs';
import { heldRecordOf } from '../src/nats/forwarding.mjs';
import { lettingGoBy } from '../src/nats/letting-go.mjs';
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
  const asked = [];
  const bucket = { put: (key) => { asked.push(`put ${key}`); return putting(); }, delete: (key) => { asked.push(`delete ${key}`); return removing(); } };
  const on = (work) => work({ bucket: async () => bucket });
  const timing = timingOf(undefined, clock, { signal: run.signal });
  const record = heldRecordOf({ whileOpen: on, lettingGo: on }, 'holder', timing);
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

test('letting a stopped forwarder\'s record go is given up one request wait after the stop, where the server answers nothing', async (t) => {
  const { record, clock, stop } = recordHeld({ removing: never });
  await record.put();
  stop();
  const letting = record.letGo();
  await eventually(t.signal, clock.sleeping, (sleeping) => sleeping > 0, 'the letting go is bounded');
  clock.advance(REQUEST_WAIT_MS);
  await settles(t.signal, letting, 'the letting go is given up');
});

test('a connection that has closed leaves nothing registered on the stop of its run', async () => {
  const run = new AbortController();
  const closing = new AbortController();
  lettingGoBy(timingOf(undefined, steppedClock(), { signal: run.signal }), closing.signal);
  assert.equal(getEventListeners(run.signal, 'abort').length, 1);
  closing.abort();
  assert.equal(getEventListeners(run.signal, 'abort').length, 0);
});

test('one request wait from the stop is shared by all a run lets go of, and work of a run not stopped has none', async () => {
  const clock = steppedClock();
  const run = new AbortController();
  const within = lettingGoBy(timingOf(undefined, clock, { signal: run.signal }));
  assert.equal(await within(Promise.resolve('done')), 'done');
  run.abort();
  clock.advance(REQUEST_WAIT_MS);
  const late = within(never());
  clock.advance(0);
  assert.equal(await late, undefined);
  assert.equal(await lettingGoBy(timingOf(undefined, clock))(Promise.resolve('done')), 'done');
});

test('work under way as its run is stopped has one request wait from the stop, and nothing stays registered on the stop once it settled', async (t) => {
  const clock = steppedClock();
  const run = new AbortController();
  const within = lettingGoBy(timingOf(undefined, clock, { signal: run.signal }));
  await within(Promise.resolve('done'));
  assert.equal(getEventListeners(run.signal, 'abort').length, 1);
  let isOver = false;
  const letting = within(never()).then(() => { isOver = true; });
  clock.advance(60_000);
  run.abort();
  clock.advance(REQUEST_WAIT_MS - 1);
  await otherWorkFirst();
  assert.equal(isOver, false);
  clock.advance(1);
  await settles(t.signal, letting, 'the work is given up');
});

const critic = MemberId.parse('run/critic');
const LIMIT_MS = 60_000;

/**
 * The port of a command that records its end, its limit `LIMIT_MS` off, over a connection that was reached and
 * answers nothing more. `lose()` closes the connection, and one made after it is never answered.
 */
function reachedThenSilent() {
  const clock = steppedClock();
  const command = new AbortController();
  let isLost = false;
  let connects = 0;
  const made = { member: critic, clock, isClosed: () => isLost, close: never, whileOpen: (work) => { work.catch(() => {}); return never(); } };
  const timing = timingOf(undefined, clock, { deadline: clock.now() + LIMIT_MS, finishingStop: command.signal });
  const opened = openNatsBoard({ server: 'nats://stub' }, {}, timing, { connect: async () => { connects += 1; return connects === 1 ? made : never(); } });
  return { ...opened, clock, stop: () => command.abort(), lose: () => { isLost = true; }, connects: () => connects };
}

const isUnanswered = (error) => error.code === 'no-board' && /past its stop or its time limit/.test(error.message);

/** What a command that was reached waits on: a silent server, and a connection it lost being made again. */
const WAITS_ON = { 'a server gone silent': () => {}, 'a lost connection being made again': ({ lose }) => lose() };
for (const [what, before] of Object.entries(WAITS_ON)) {
  for (const [end, endedBy] of Object.entries({ stop: ({ stop }) => stop(), limit: ({ clock }) => clock.advance(LIMIT_MS) })) {
    test(`past its ${end} a command that records its end has one request wait in all for ${what}, its closing included`, async (t) => {
      const reached = reachedThenSilent();
      const { port, clock, close } = reached;
      const first = port.nextUnread(critic, { session: 's' }).catch((error) => error);
      await eventually(t.signal, reached.connects, (connects) => connects === 1, 'the board is reached');
      await otherWorkFirst();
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
      assert.ok(isUnanswered(await settles(t.signal, first, 'the look is given up')));
      const later = port.memberState(critic).catch((error) => error);
      const closing = close().catch((error) => error);
      clock.advance(0);
      assert.ok(isUnanswered(await settles(t.signal, later, 'work begun after it is given no more')));
      await settles(t.signal, closing, 'the closing is given no more');
    });
  }
}
