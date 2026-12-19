import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { whileBusy } from '../src/busy.mjs';
import { boundedClock, virtualClock } from './support/values/clock.mjs';

const busy = new Error('busy');
const isBusy = (error) => error === busy;
const FIVE_MINUTES = 300_000;

test('work that finds the file busy is tried again on the clock, however long, and answers once it is free', async () => {
  const clock = boundedClock();
  const free = clock.now() + FIVE_MINUTES;
  const answer = await whileBusy(() => {
    if (clock.now() < free) throw busy;
    return 'done';
  }, { clock, isBusy });
  assert.equal(answer, 'done');
  assert.ok(clock.now() >= free);
});

test('each wait is the retry length, a turn for other work between tries', async () => {
  const clock = virtualClock();
  let tries = 0;
  await whileBusy(() => {
    tries += 1;
    if (tries < 50) throw busy;
  }, { clock, isBusy });
  assert.equal(tries, 50);
  assert.deepEqual([...new Set(clock.slept)], [5]);
});

test('a failure that is not busy ends the wait at once', async () => {
  const clock = virtualClock();
  const other = new Error('other');
  let tries = 0;
  await assert.rejects(whileBusy(() => { tries += 1; throw tries > 1 ? new Error('tried again') : other; }, { clock, isBusy }), (error) => error === other);
  assert.deepEqual(clock.slept, []);
});

test('the signal ends the wait with its abort, however busy the file stays', async () => {
  const clock = virtualClock();
  const stop = new AbortController();
  let tries = 0;
  await assert.rejects(whileBusy(() => {
    tries += 1;
    if (tries === 20) stop.abort();
    if (tries > 100) throw new Error('went on after the abort');
    throw busy;
  }, { clock, isBusy, signal: stop.signal }), (error) => error.name === 'AbortError');
  assert.equal(tries, 20);
});

test('what onBusy throws ends the wait', async () => {
  const clock = virtualClock();
  const enough = new Error('enough');
  let looks = 0;
  await assert.rejects(whileBusy(() => { throw busy; }, { clock, isBusy, onBusy: () => { looks += 1; if (looks === 3) throw enough; } }), (error) => error === enough);
});
