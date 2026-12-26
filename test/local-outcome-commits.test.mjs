import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { inCommits, MOST_IN_A_COMMIT } from '../src/local/outcome-commits.mjs';

test('facts are split into commits of five hundred in their order, the last holding what is left, and none into none', () => {
  assert.equal(MOST_IN_A_COMMIT, 500);
  const facts = Array.from({ length: 1001 }, (_, index) => index);
  assert.deepEqual(inCommits(facts), [facts.slice(0, 500), facts.slice(500, 1000), [1000]]);
  assert.deepEqual(inCommits(facts.slice(0, 1000)).map(({ length }) => length), [500, 500]);
  assert.deepEqual(inCommits([]), []);
});
