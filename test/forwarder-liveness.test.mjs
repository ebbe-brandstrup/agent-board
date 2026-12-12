import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { claimAmong, forwarderRecord, hasLiveForwarder } from '../src/forwarder/liveness.mjs';
import { msOfTime } from '../src/time-forms.mjs';

const NOW = msOfTime('2026-11-27T10:00:00.000Z');
const LEASE_MS = 2000;
/** A record written by `holder` at `writtenAt`, live for `LEASE_MS` after it. */
const recordOf = (holder, writtenAt) => forwarderRecord(holder, writtenAt, LEASE_MS);

test('a board with no forwarder records has no live forwarder', () => {
  assert.equal(hasLiveForwarder([], NOW), false);
});

test("a claim is refused while another forwarder's record is live, whatever lapsed records lie beside it", () => {
  const records = [recordOf('lapsed', NOW - 3000), recordOf('running', NOW - 1000), recordOf('claimant', NOW - 3000)];
  assert.deepEqual(claimAmong(records, 'claimant', NOW), { refused: true });
});

test("a claim where every other forwarder's record has lapsed names each of them for removal, and never the claimant's own", () => {
  const records = [recordOf('first', NOW - 3000), recordOf('claimant', NOW - 1000), recordOf('second', NOW - LEASE_MS)];
  assert.deepEqual(claimAmong(records, 'claimant', NOW), { refused: false, lapsed: ['first', 'second'] });
});

test("a claim whose own record is the only one, live or lapsed, names nothing for removal", () => {
  for (const writtenAt of [NOW - 1000, NOW - 3000]) {
    assert.deepEqual(claimAmong([recordOf('claimant', writtenAt)], 'claimant', NOW), { refused: false, lapsed: [] }, String(writtenAt));
  }
  assert.deepEqual(claimAmong([], 'claimant', NOW), { refused: false, lapsed: [] });
});
