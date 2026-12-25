import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { submitRead } from '../src/forwarder/submission.mjs';
import { BoardRefusal, isOfOneMessage, ofOneMessage } from '../src/refusal.mjs';
import { boundedClock, virtualClock } from './support/values/clock.mjs';
import { SLOW_FORWARDER_STEP, closed, doorAnswering, readAsked, reading } from './support/values/submission-door.mjs';

const TEN_MINUTES = 600_000;

test("a read whose ask for a forwarder is cut off by the command's deadline is answered queued for the time limit, not for want of a forwarder", async () => {
  const clock = virtualClock();
  const deadline = clock.now() + 2000;
  const { door } = doorAnswering({ live: false, clock });
  door.hasForwarder = async () => {
    clock.advance(2000);
    return false;
  };
  const answer = await submitRead(door, readAsked(), { kind: 'read' }, reading(clock, deadline));
  assert.deepEqual(answer, { recorded: false, queued: 'time-limit' });
});

test("a read whose look at the board keeps failing once its request is written ends at the command's deadline, queued for the time limit, not at `reachWithin`", async () => {
  const clock = boundedClock();
  const deadline = clock.now() + 2000;
  const { door, writes } = doorAnswering({ clock, held: async () => { throw closed(); } });
  const answer = await submitRead(door, readAsked(), { kind: 'read' }, reading(clock, deadline));
  assert.deepEqual([answer, writes.length, clock.now() <= deadline], [{ recorded: false, queued: 'time-limit' }, 1, true], `ended ${clock.now() - deadline} ms after the deadline`);
});

test('a read waits however long a live forwarder takes, ten minutes included, and is recorded once the board holds it', async () => {
  const clock = virtualClock();
  const start = clock.now();
  const release = start + TEN_MINUTES + 1;
  const { door, renew } = doorAnswering({ clock, held: async () => { renew(); clock.advance(SLOW_FORWARDER_STEP); return clock.now() >= release ? { read: true } : undefined; } });
  assert.deepEqual(await submitRead(door, readAsked(), { kind: 'read' }, reading(clock)), { recorded: true });
  assert.ok(clock.now() - start > TEN_MINUTES);
});

test('a read with no live forwarder writes its request and answers queued at once', async () => {
  const clock = virtualClock();
  const { door, writes } = doorAnswering({ live: false, clock });
  assert.deepEqual(await submitRead(door, readAsked(), { kind: 'read' }, reading(clock)), { recorded: false, queued: 'no-forwarder' });
  assert.equal(writes.length, 1);
  assert.deepEqual(clock.slept, []);
});

test('a read whose forwarder lapses while it waits answers queued', async () => {
  const clock = virtualClock();
  const { door } = doorAnswering({ clock });
  assert.deepEqual(await submitRead(door, readAsked(), { kind: 'read' }, reading(clock)), { recorded: false, queued: 'no-forwarder' });
});

test('a read the board already holds is recorded, writing nothing', async () => {
  const clock = virtualClock();
  const { door, writes } = doorAnswering({ live: false, clock });
  door.held = async () => ({ read: true });
  assert.deepEqual(await submitRead(door, readAsked(), { kind: 'read' }, reading(clock)), { recorded: true });
  assert.equal(writes.length, 0);
});

test('a read the forwarder refused is refused with the refusal it recorded, for what that is about: the message or the member', async () => {
  const ofTheMessage = ofOneMessage(new BoardRefusal('not-granted', 'sent to someone else'));
  const ofTheMember = new BoardRefusal('not-granted', 'not a member the grants define');
  for (const refusal of [ofTheMessage, ofTheMember]) {
    const { door, clock } = doorAnswering({ refusal: async () => refusal });
    await assert.rejects(submitRead(door, readAsked(), { kind: 'read' }, reading(clock)), (error) => error === refusal);
  }
  assert.deepEqual([isOfOneMessage(ofTheMessage), isOfOneMessage(ofTheMember)], [true, false]);
});

test("a read a board that answers refuses to let be checked, once its request is written, answers queued as unreachable with the board's reason", async () => {
  const clock = boundedClock();
  const { door } = doorAnswering({ clock, held: async () => { throw new BoardRefusal('bad-grants', 'the grants cannot be read'); } });
  assert.deepEqual(await submitRead(door, readAsked(), { kind: 'read' }, reading(clock)), { recorded: false, queued: 'unreachable', why: 'the grants cannot be read' });
});

test('a read whose wait for its outcome fails once its request is written answers queued as unreachable, with the failure as why', async () => {
  const clock = boundedClock();
  const { door } = doorAnswering({ clock, held: async () => { throw closed(); } });
  assert.deepEqual(await submitRead(door, readAsked(), { kind: 'read' }, reading(clock)), { recorded: false, queued: 'unreachable', why: 'the connection to the board closed' });
});

test('a read whose request could not be written, the board staying out of reach, is refused as the board reports it, not answered queued', async () => {
  const clock = boundedClock();
  const { door } = doorAnswering({ clock });
  door.write = async () => { throw closed(); };
  await assert.rejects(submitRead(door, readAsked(), { kind: 'read' }, reading(clock)), (error) => error.code === 'no-board' && error.details.id === undefined);
});
