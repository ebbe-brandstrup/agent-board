import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { nextStep, submitPost, wroteNothing } from '../src/forwarder/submission.mjs';
import { BoardId } from '../src/ids.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { boundedClock, virtualClock } from './support/values/clock.mjs';
import { FORWARDER_LEASE, REACH_WITHIN, SLOW_FORWARDER_STEP, builder, closed, critic, doorAnswering, posting, request, sentBy } from './support/values/submission-door.mjs';
import { systemClock } from '../src/system-clock.mjs';

const HOUR = 3_600_000;

test('the next step is delivered once the board holds the post, refused once the forwarder refused it, and checked for a live forwarder only after those', () => {
  const held = { thread: 'T' };
  const refused = new BoardRefusal('not-granted', 'no');
  assert.deepEqual(nextStep({ held, hasForwarder: false }), { step: 'delivered', held });
  assert.deepEqual(nextStep({ refused, hasForwarder: false }), { step: 'refused', refused });
  assert.deepEqual(nextStep({ hasForwarder: false }), { step: 'queued', why: 'no-forwarder' });
  assert.deepEqual(nextStep({ hasForwarder: true }), { step: 'wait' });
});

test("the command's deadline, once come, queues a request the forwarder has not decided, whether or not one runs, and a decision found by then still wins", () => {
  const held = { thread: 'T' };
  const refused = new BoardRefusal('not-granted', 'no');
  for (const hasForwarder of [true, false]) assert.deepEqual(nextStep({ hasForwarder, deadlineCome: true }), { step: 'queued', why: 'time-limit' }, String(hasForwarder));
  assert.deepEqual(nextStep({ held, hasForwarder: true, deadlineCome: true }), { step: 'delivered', held });
  assert.deepEqual(nextStep({ refused, hasForwarder: true, deadlineCome: true }), { step: 'refused', refused });
});

test('a post waits however long a live forwarder takes, an hour past the old five seconds included, and answers delivered once the board holds it', async () => {
  const clock = virtualClock();
  const start = clock.now();
  const release = start + HOUR + 1;
  const { door, renew } = doorAnswering({ clock, held: async () => { renew(); clock.advance(SLOW_FORWARDER_STEP); return clock.now() >= release ? sentBy(builder) : undefined; } });
  const settled = await submitPost(door, { message: BoardId.fresh(systemClock) }, request, posting(clock));
  assert.deepEqual(settled, { held: sentBy(builder) });
  assert.ok(clock.now() - start > HOUR);
});

test('a post with no live forwarder writes its request and answers queued at once, without waiting', async () => {
  const clock = virtualClock();
  const { door, writes } = doorAnswering({ live: false, clock });
  const asked = { message: BoardId.fresh(systemClock) };
  assert.deepEqual(await submitPost(door, asked, request, posting(clock)), { queued: 'no-forwarder' });
  assert.equal(writes.length, 1);
  assert.deepEqual(clock.slept, []);
});

test('a post whose forwarder lapses while it waits answers queued, the request left for the next forwarder', async () => {
  const clock = virtualClock();
  const { door, writes } = doorAnswering({ clock });
  assert.deepEqual(await submitPost(door, { message: BoardId.fresh(systemClock) }, request, posting(clock)), { queued: 'no-forwarder' });
  assert.equal(writes.length, 1);
  assert.ok(clock.slept.reduce((total, ms) => total + ms, 0) >= FORWARDER_LEASE);
});

test('a post the board already holds settles as that post, writing nothing, whether or not a forwarder is live', async () => {
  const clock = virtualClock();
  const { door, writes } = doorAnswering({ live: false, clock });
  door.held = async () => sentBy(builder);
  assert.deepEqual(await submitPost(door, { message: BoardId.fresh(systemClock) }, request, posting(clock)), { held: sentBy(builder) });
  assert.equal(writes.length, 0);
});

for (const [what, held] of [
  ['another sender', sentBy(critic)],
  ['another recipient', sentBy(builder, { ...request, to: builder })],
  ['another text', sentBy(builder, { ...request, text: 'goodbye' })],
  ['another parent', sentBy(builder, { ...request, replyTo: BoardId.fresh(systemClock) })],
]) {
  test(`a post under an id the board holds for ${what} is refused id-reused, writing nothing`, async () => {
    const clock = virtualClock();
    const { door, writes } = doorAnswering({ clock });
    door.held = async () => held;
    await assert.rejects(submitPost(door, { message: BoardId.fresh(systemClock) }, request, posting(clock)), (error) => {
      assert.deepEqual([error.code, error.details.id, writes.length], ['id-reused', undefined, 0]);
      return true;
    });
  });
}

test('a post looks for its id wherever the board holds it before writing, where the door can, and refuses another sender\'s post under it', async () => {
  const clock = virtualClock();
  const { door, writes } = doorAnswering({ clock });
  door.posted = async () => sentBy(critic);
  await assert.rejects(submitPost(door, { message: BoardId.fresh(systemClock) }, request, posting(clock)), (error) => {
    assert.deepEqual([error.code, writes.length], ['id-reused', 0]);
    return true;
  });
});

test('a post whose id another post took while it waited is refused id-reused, not answered delivered', async () => {
  const clock = virtualClock();
  const { door } = doorAnswering({ clock, held: async () => sentBy(builder, { ...request, text: 'goodbye' }) });
  await assert.rejects(submitPost(door, { message: BoardId.fresh(systemClock) }, request, posting(clock)), (error) => error.code === 'id-reused');
});

test("a post whose write keeps failing ends at the command's deadline, unconfirmed, not at `reachWithin`", async () => {
  const clock = boundedClock();
  const deadline = clock.now() + 2000;
  const { door } = doorAnswering({ clock });
  door.write = async () => { throw closed(); };
  await assert.rejects(submitPost(door, { message: BoardId.fresh(systemClock) }, request, posting(clock, builder, deadline)), (error) => error.code === 'unconfirmed');
  assert.ok(clock.now() <= deadline, `ended ${clock.now() - deadline} ms after the deadline`);
});

test('a post whose wait for its outcome fails once its request is written, the board staying out of reach for the whole of `reachWithin`, answers queued as unreachable, never writing it twice', async () => {
  const clock = boundedClock();
  const { door, writes } = doorAnswering({ clock, held: async () => { throw closed(); } });
  assert.deepEqual(await submitPost(door, { message: BoardId.fresh(systemClock) }, request, posting(clock)), { queued: 'unreachable', why: 'the connection to the board closed' });
  assert.equal(writes.length, 1);
  assert.ok(clock.slept.reduce((total, ms) => total + ms, 0) >= REACH_WITHIN);
});

test('a post whose look at the board answers while the check for a live forwarder keeps failing, once its request is written, answers queued as unreachable after `reachWithin`, not never', async () => {
  const clock = boundedClock();
  const { door, writes } = doorAnswering({ clock });
  door.hasForwarder = async () => { throw closed(); };
  assert.deepEqual(await submitPost(door, { message: BoardId.fresh(systemClock) }, request, posting(clock)), { queued: 'unreachable', why: 'the connection to the board closed' });
  assert.equal(writes.length, 1);
  assert.ok(clock.slept.reduce((total, ms) => total + ms, 0) >= REACH_WITHIN);
});

test('a post whose wait for its outcome fails once its request is written, and which reaches the board again, is delivered as it is decided', async () => {
  const clock = boundedClock();
  let looks = 0;
  const { door, writes } = doorAnswering({ clock, held: async () => {
    looks += 1;
    if (looks === 2) throw closed();
    return looks > 5 ? sentBy(builder) : undefined;
  } });
  assert.deepEqual(await submitPost(door, { message: BoardId.fresh(systemClock) }, request, posting(clock)), { held: sentBy(builder) });
  assert.equal(writes.length, 1);
});

test('a post the forwarder refuses answers that refusal, not queued', async () => {
  const refused = new BoardRefusal('not-granted', 'run/builder may not post to run/lead');
  const clock = virtualClock();
  const { door } = doorAnswering({ refusal: async () => refused, clock });
  await assert.rejects(submitPost(door, { message: BoardId.fresh(systemClock) }, request, posting(clock)), (error) => error === refused);
});

test('a post whose board cannot be reached before its request is written answers that failure, with no id', async () => {
  const clock = virtualClock();
  const { door, writes } = doorAnswering({ clock });
  door.held = async () => { throw closed(); };
  await assert.rejects(submitPost(door, { message: BoardId.fresh(systemClock) }, request, posting(clock)), (error) => {
    assert.deepEqual([error.code, error.details.id, writes.length], ['no-board', undefined, 0]);
    return true;
  });
});

test('a post whose write fails as the board reports, the board staying out of reach for the whole of `reachWithin`, is refused unconfirmed with its id and the way to settle it', async () => {
  const asked = { message: BoardId.fresh(systemClock) };
  const clock = boundedClock();
  const { door, writes } = doorAnswering({ clock });
  door.write = async () => { throw closed(); };
  await assert.rejects(submitPost(door, asked, request, posting(clock)), (error) => {
    assert.deepEqual([error.code, error.details.id, writes.length], ['unconfirmed', asked.message.toString(), 0]);
    assert.match(error.message, new RegExp(`--id ${asked.message}`));
    assert.match(error.message, /connection to the board closed/);
    return true;
  });
  assert.ok(clock.slept.reduce((total, ms) => total + ms, 0) >= REACH_WITHIN);
});

test('a post whose write failed, and whose board is reached again holding the post, is delivered without writing it again', async () => {
  const clock = boundedClock();
  const { door, writes } = doorAnswering({ clock });
  let attempts = 0;
  door.write = async () => { attempts += 1; throw closed(); };
  let looks = 0;
  door.held = async () => (++looks > 1 ? sentBy(builder) : undefined);
  assert.deepEqual(await submitPost(door, { message: BoardId.fresh(systemClock) }, request, posting(clock)), { held: sentBy(builder) });
  assert.deepEqual([attempts, writes.length], [1, 0]);
});

test('a post whose write failed, and whose board is reached again holding the forwarder\'s refusal of it, is refused as the forwarder did', async () => {
  const refused = new BoardRefusal('not-granted', 'run/builder may not post to run/lead');
  const clock = boundedClock();
  const { door } = doorAnswering({ clock });
  door.write = async () => { throw closed(); };
  let looks = 0;
  door.refusal = async () => (++looks > 2 ? refused : undefined);
  await assert.rejects(submitPost(door, { message: BoardId.fresh(systemClock) }, request, posting(clock)), (error) => error === refused);
});

test('a post whose write failed, and whose board is reached again holding nothing, is written again under the same name and decided once', async () => {
  const clock = boundedClock();
  const { door, writes } = doorAnswering({ clock, held: async () => sentBy(builder) });
  const write = door.write;
  let attempts = 0;
  const names = [];
  door.write = async (name, written) => {
    names.push(name);
    attempts += 1;
    if (attempts < 3) throw closed();
    return write(name, written);
  };
  assert.deepEqual(await submitPost(door, { message: BoardId.fresh(systemClock) }, request, posting(clock)), { held: sentBy(builder) });
  assert.deepEqual([attempts, writes.length, new Set(names).size], [3, 1, 1]);
});

test('a post whose write failed is not answered as a write that wrote nothing where the board refuses the write again, since the first may have landed', async () => {
  const clock = boundedClock();
  const { door } = doorAnswering({ clock });
  let attempts = 0;
  door.write = async () => {
    attempts += 1;
    throw attempts === 1 ? closed() : wroteNothing(new BoardRefusal('outbox-full', 'every slot is taken'));
  };
  await assert.rejects(submitPost(door, { message: BoardId.fresh(systemClock) }, request, posting(clock)), (error) => error.code === 'unconfirmed');
});

test('a post whose write the door refused having written nothing answers that refusal, with no id', async () => {
  const clock = virtualClock();
  const { door } = doorAnswering({ clock });
  const full = wroteNothing(new BoardRefusal('outbox-full', 'the outbox is full, so nothing was written'));
  door.write = async () => { throw full; };
  await assert.rejects(submitPost(door, { message: BoardId.fresh(systemClock) }, request, posting(clock)), (error) => error === full);
});

test('a post whose look at the board, once its request is written, is refused as a request that did nothing is not refused for it: the request is on the board, so the post reaches the board again and is delivered', async () => {
  const clock = boundedClock();
  let looks = 0;
  const { door, writes } = doorAnswering({ clock, held: async () => {
    looks += 1;
    if (looks === 1) throw wroteNothing(new BoardRefusal('not-granted', 'the server refused the look'));
    return sentBy(builder);
  } });
  assert.deepEqual(await submitPost(door, { message: BoardId.fresh(systemClock) }, request, posting(clock)), { held: sentBy(builder) });
  assert.equal(writes.length, 1);
});

test('a fault in the code while waiting for a written request is not taken for a queued post', async () => {
  const fault = new TypeError('not a function');
  const clock = virtualClock();
  const { door } = doorAnswering({ clock, held: async () => { throw fault; } });
  await assert.rejects(submitPost(door, { message: BoardId.fresh(systemClock) }, request, posting(clock)), (error) => error === fault);
});

test('a waiting post asks whether a forwarder is live once a quarter of the lease, not at each poll', async () => {
  const clock = virtualClock();
  const release = clock.now() + 100_000;
  const { door, renew } = doorAnswering({ clock, held: async () => { renew(); return clock.now() >= release ? sentBy(builder) : undefined; } });
  let asked = 0;
  const hasForwarder = door.hasForwarder;
  door.hasForwarder = async () => { asked += 1; return hasForwarder(); };
  await submitPost(door, { message: BoardId.fresh(systemClock) }, request, posting(clock));
  assert.ok(asked >= 40 && asked <= 42, `${asked} looks`);
});

test('a post whose request is already on the board under its id, with other content, is refused id-reused, and with the same content waits as that post', async () => {
  const clock = virtualClock();
  const { door, writes } = doorAnswering({ clock });
  door.write = async (name, written) => {
    writes.push(name);
    return { remove: async () => {}, existing: { ...sentBy(builder), text: `${written.text} before` } };
  };
  await assert.rejects(submitPost(door, { message: BoardId.fresh(systemClock) }, request, posting(clock)), (error) => error.code === 'id-reused');
  door.write = async (name, written) => ({ remove: async () => {}, existing: sentBy(builder, written) });
  assert.deepEqual(await submitPost(door, { message: BoardId.fresh(systemClock) }, request, posting(clock)), { queued: 'no-forwarder' });
});

test('a post whose board is cut off once, reached again and waited on for an hour, and cut off again, has a window of its own to reach the board in, and is delivered', async () => {
  const clock = boundedClock(2 * HOUR);
  const release = clock.now() + HOUR;
  let blips = 0;
  const { door, renew } = doorAnswering({ clock, held: async () => {
    renew();
    clock.advance(SLOW_FORWARDER_STEP);
    const first = blips === 0;
    const second = blips === 1 && clock.now() >= release - SLOW_FORWARDER_STEP;
    if (first || second) {
      blips += 1;
      throw closed();
    }
    return clock.now() >= release ? sentBy(builder) : undefined;
  } });
  assert.deepEqual(await submitPost(door, { message: BoardId.fresh(systemClock) }, request, posting(clock)), { held: sentBy(builder) });
  assert.equal(blips, 2);
});

test('a post whose connect fails before it writes anything is refused no-board with no id, where the door says it wrote nothing', async () => {
  const clock = boundedClock();
  const { door, writes } = doorAnswering({ clock });
  door.write = async () => { throw wroteNothing(closed()); };
  await assert.rejects(submitPost(door, { message: BoardId.fresh(systemClock) }, request, posting(clock)), (error) => {
    assert.deepEqual([error.code, error.details.id, writes.length, clock.slept.length], ['no-board', undefined, 0, 0]);
    return true;
  });
});
