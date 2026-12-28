import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { byTheDeadline, firstFound, forwarderAskedForEachSlice } from '../src/local/board-waits.mjs';
import { timingOf } from '../src/timing.mjs';
import { boundedClock } from './support/values/clock.mjs';

const FORWARDER_LEASE = 60_000;
/** A starter whose forwarder never claims the board, so a start it was asked for never ends. */
const neverAnswers = { ensure: () => new Promise(() => {}) };
const findsNothing = async () => undefined;

/** What a wait for a message is given on a board whose starter is `starter`, for a command with the deadline `deadline`. */
const waitingOn = (starter, clock, deadline) => {
  const timing = timingOf({ forwarder: FORWARDER_LEASE }, clock, { deadline });
  return { ...timing, askForForwarder: forwarderAskedForEachSlice(starter, timing) };
};

test('a wait for a message ends at its timeout, while the start of the forwarder it asked for still goes on', async () => {
  const clock = boundedClock(FORWARDER_LEASE);
  const start = clock.now();
  assert.equal(await firstFound(findsNothing, 3000, waitingOn(neverAnswers, clock)), undefined);
  assert.equal(clock.now() - start, 3000);
});

test("a wait for a message ends by its command's deadline, though its own timeout comes later, while the start of the forwarder it asked for still goes on", async () => {
  const clock = boundedClock(FORWARDER_LEASE);
  const start = clock.now();
  assert.equal(await firstFound(findsNothing, 30_000, waitingOn(neverAnswers, clock, start + 2000)), undefined);
  assert.equal(clock.now() - start, 2000);
});

test("an ask of the board's starter that has not been answered by the command's deadline answers then that no forwarder could be had", async () => {
  const clock = boundedClock(FORWARDER_LEASE);
  const deadline = clock.now() + 2000;
  assert.equal(await byTheDeadline(neverAnswers, { clock, deadline }).ensure(), false);
  assert.equal(clock.now(), deadline);
});
