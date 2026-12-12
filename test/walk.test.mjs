import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { answeredWalk } from '../src/walk.mjs';

test("a walk runs to its end, each ask answered by the answer for its kind, and resolves to the walk's result", async () => {
  const walk = (function* adding() {
    const first = yield { ask: 'number', of: 'first' };
    const second = yield { ask: 'number', of: 'second' };
    return first + second;
  }());
  const asked = [];
  assert.equal(await answeredWalk(walk, { number: async ({ of }) => (asked.push(of), of === 'first' ? 2 : 3) }, 'a sum'), 5);
  assert.deepEqual(asked, ['first', 'second']);
});

test('an answer that fails is thrown into the walk at its ask, so the walk decides what the failure means', async () => {
  const walk = (function* recovering() {
    try {
      yield { ask: 'fails' };
    } catch (error) {
      return `recovered from ${error.message}`;
    }
    return 'not recovered';
  }());
  assert.equal(await answeredWalk(walk, { fails: () => { throw new Error('the answer failed'); } }, 'a walk'), 'recovered from the answer failed');
});

test("a failed answer the walk does not catch is the walk's failure", async () => {
  const walk = (function* plain() { yield { ask: 'fails' }; }());
  await assert.rejects(answeredWalk(walk, { fails: async () => { throw new Error('the answer failed'); } }, 'a walk'), /the answer failed/);
});

test('a walk whose ask has no answer is refused, naming the walk and the ask', async () => {
  const walk = (function* asking() { yield { ask: 'unheard' }; }());
  await assert.rejects(answeredWalk(walk, {}, 'a sum'), /^Error: a sum asked for unheard, which nothing answers$/);
});

test("a walk whose ask has no answer is closed before it is refused, so the walk's finally blocks run", async () => {
  const closed = [];
  const walk = (function* holding() {
    try {
      yield { ask: 'unheard' };
    } finally {
      closed.push('let go');
    }
  }());
  await assert.rejects(answeredWalk(walk, {}, 'a walk'), /a walk asked for unheard, which nothing answers/);
  assert.deepEqual(closed, ['let go']);
});
