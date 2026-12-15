import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { TimeoutError } from '@nats-io/nats-core';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { take } from '../src/nats/adapter.mjs';
import { requestsOf } from '../src/nats/request-slots.mjs';
import { submitPost } from '../src/forwarder/submission.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { askedAgain, atomicBatch, connectionLimits, listing, reasking } from '../src/nats/board-client.mjs';
import { REQUESTS } from '../src/nats/layout.mjs';
import { SUBJECTS } from '../src/nats/subjects.mjs';
import { unreadOf } from '../src/nats/unread.mjs';
import { newPost, serialiseRecord } from '../src/records.mjs';
import { REQUEST_WAIT_MS, timingOf } from '../src/timing.mjs';
import { EMPTY_WAKE_RECORD } from '../src/wake-record.mjs';
import { boundedClock } from './support/values/clock.mjs';
import { systemClock } from '../src/system-clock.mjs';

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
  const calls = { made: [], published: [], flushed: 0, pulled: 0, waits: [] };
  const client = {
    member: critic,
    jsm: {
      consumers: {
        addOrUpdate: async (stream, config) => { calls.made.push(config); },
      },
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
    nc: { publish: (subject, data) => calls.published.push([subject, data]), flush: async () => { calls.flushed += 1; } },
  };
  return { client, calls };
}

const pulledPost = () => ({
  reply: '$JS.ACK.board.listener.1.1.1.1.0',
  string: () => serialiseRecord(newPost({ id: BoardId.fresh(systemClock), from: builder, to: critic, text: 'hello', verifiedBy: 'credential', at: '2026-12-08T10:00:00.000Z', threadOf: () => undefined })),
});

test('a listener is made or updated redelivering after the redelivery lease, in nanoseconds', async () => {
  const clock = boundedClock();
  const { client, calls } = listenerClient({ clock, pulls: [pulledPost()] });
  await take(client, critic, {}, timingOf({ redelivery: 9000 }, clock));
  assert.deepEqual(calls.made.map((config) => config.ack_wait), [9_000_000_000]);
});

test('a failure to make the listener is thrown', async () => {
  const clock = boundedClock();
  const { client } = listenerClient({ clock });
  const fault = new Error('stream not found');
  client.jsm.consumers.addOrUpdate = async () => { throw fault; };
  await assert.rejects(take(client, critic, {}, timingOf(undefined, clock)), fault);
});

test('a message taken is acknowledged by publishing the acknowledgement and flushing it, not by a request that waits for an answer', async () => {
  const clock = boundedClock();
  const pulled = pulledPost();
  const { client, calls } = listenerClient({ clock, pulls: [pulled] });
  client.nc.request = () => assert.fail('the acknowledgement waited for an answer');
  const taken = await take(client, critic, {}, timingOf(undefined, clock));
  assert.equal(taken.message.text, 'hello');
  await taken.ack();
  assert.deepEqual([calls.published, calls.flushed], [[[pulled.reply, '+ACK']], 1]);
});

test('a wait for a message that stays empty ends at its timeout on the clock', async () => {
  const clock = boundedClock();
  const { client, calls } = listenerClient({ clock });
  assert.equal(await take(client, critic, { timeout: 2500 }, timingOf(undefined, clock)), undefined);
  assert.deepEqual(calls.waits, [2500, 1500, 500]);
});

/** What `unreadOf` asks of a client whose follow has nothing to report. */
function quietClient() {
  return { follow: async () => ({ caughtUp: async () => {}, stop: async () => {} }) };
}

test('a look for an unread message with nothing to find ends at its deadline on the clock, having waited on it', async () => {
  const clock = boundedClock();
  const unread = unreadOf(quietClient(), critic, { read: async () => ({ record: EMPTY_WAKE_RECORD }) }, clock);
  const started = clock.now();
  assert.equal(await unread.next('session', started + 4000, []), undefined);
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
  await atomicBatch(nc, [{ subject: 'a', payload: '1' }, { subject: 'b', payload: '2' }], async () => null, REQUEST_WAIT_MS);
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
  await atomicBatch(nc, [{ subject: 'a', payload: '1' }, { subject: 'b', payload: '2' }], async (subject) => ({ string: () => (subject === 'b' ? '2' : 'other') }), REQUEST_WAIT_MS);
  assert.equal(sent, 2);
});

test("a post whose write the server refuses for the member's permissions, nothing having been written, is refused not-granted with no wait, saying to issue the credential again", async () => {
  const clock = boundedClock();
  const violation = new Error(`Permissions Violation for Publish to "$JS.API.DIRECT.GET.${REQUESTS}.${SUBJECTS.request(builder, 0)}"`);
  const client = { member: builder, whileOpen: (work) => work, get: async () => { throw violation; }, writeOnce: async () => assert.fail('wrote after the server refused a request of the write') };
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
  const client = { member: builder, whileOpen: (work) => work, get: async () => null, writeOnce: async () => { writes += 1; throw new Error('Authorization Violation'); } };
  const door = requestsOf({ open: async () => client }, clock, { held: async () => undefined, posted: async () => undefined });
  const message = BoardId.fresh(systemClock);
  await assert.rejects(
    submitPost(door, { message }, { to: 'run/critic', text: 'hi' }, { from: builder, timing: timingOf({ forwarder: 4000 }, clock), reachWithin: 60_000 }),
    (error) => error.code === 'unconfirmed' && error.details.id === String(message),
  );
  assert.ok(writes > 1, 'the write was asked again');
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
