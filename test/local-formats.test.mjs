import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { heartbeatFor, isPresent, parseHeartbeat, serialiseHeartbeat } from '../src/local/heartbeat.mjs';
import { forwarderRecord, isLive, parseForwarderRecord, serialiseForwarderRecord } from '../src/local/forwarder-record.mjs';
import { isStaleTemporary, temporaryNameFor } from '../src/local/files.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { msOfTime } from '../src/time-forms.mjs';

const refusedAs = (code) => (error) => error instanceof BoardRefusal && error.code === code;
const NOW = msOfTime('2026-11-27T10:00:00.000Z');
const STALE_AFTER_MS = 60_000;

test('a heartbeat keeps its member present until its time to live lapses', () => {
  const beat = parseHeartbeat(serialiseHeartbeat(heartbeatFor(NOW, 1000)));
  assert.equal(beat.until, '2026-11-27T10:00:01.000Z');
  assert.equal(isPresent(beat, NOW + 999), true);
  assert.equal(isPresent(beat, NOW + 1000), false);
  assert.equal(isPresent(undefined, NOW), false);
});

for (const text of ['', '{"until":7}', '{"until":"soon"}', '{"until":"2026-11-27T10:00:01.000Z","pid":1}']) {
  test(`a heartbeat of any other shape is refused as bad-record: ${JSON.stringify(text)}`, () => {
    assert.throws(() => parseHeartbeat(text), refusedAs('bad-record'));
  });
}

test("a forwarder's record is live until its expiry, the length it was written with", () => {
  const record = parseForwarderRecord(serialiseForwarderRecord(forwarderRecord('holder-1', NOW, 3000)));
  assert.deepEqual(record, { holder: 'holder-1', until: '2026-11-27T10:00:03.000Z' });
  assert.equal(isLive(record, NOW + 2999), true);
  assert.equal(isLive(record, NOW + 3000), false);
  assert.equal(isLive(undefined, NOW), false);
  assert.equal(parseForwarderRecord(serialiseForwarderRecord(forwarderRecord('h', NOW, 2000))).until, '2026-11-27T10:00:02.000Z');
});

test("a forwarder's record names the process of its holder where it is given one, and none otherwise", () => {
  const named = parseForwarderRecord(serialiseForwarderRecord(forwarderRecord('h', NOW, 3000, '4')));
  assert.deepEqual(named, { holder: 'h', until: '2026-11-27T10:00:03.000Z', pid: '4' });
  assert.deepEqual(parseForwarderRecord(serialiseForwarderRecord(forwarderRecord('h', NOW, 3000))), { holder: 'h', until: '2026-11-27T10:00:03.000Z' });
});

test("a forwarder's record whose process is not text is refused as bad-record", () => {
  for (const pid of [4, '', null]) {
    assert.throws(() => parseForwarderRecord(JSON.stringify({ holder: 'h', until: '2026-11-27T10:00:03.000Z', pid })), refusedAs('bad-record'), String(pid));
  }
});

test('a temporary file older than the stale age is stale, and a recent one or any other file is not', () => {
  const name = temporaryNameFor('copy.json', NOW);
  assert.ok(name.startsWith('.copy.json.') && name.endsWith('.tmp'), name);
  assert.equal(isStaleTemporary(name, NOW + 59_000, STALE_AFTER_MS), false);
  assert.equal(isStaleTemporary(name, NOW + 61_000, STALE_AFTER_MS), true);
  assert.equal(isStaleTemporary('copy.json', NOW + 61_000, STALE_AFTER_MS), false);
  assert.equal(isStaleTemporary('.copy.json.notatime.tmp', NOW + 61_000, STALE_AFTER_MS), false);
});
