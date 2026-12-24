import { settles, test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { TimeoutError } from '@nats-io/nats-core';
import { askedAgain, NeverAnswered, reasking } from '../src/nats/asking-again.mjs';
import { connectionLimits } from '../src/nats/connect.mjs';
import { isOfTheBoard } from '../src/nats/failures.mjs';
import { boundedClock } from './support/values/clock.mjs';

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
