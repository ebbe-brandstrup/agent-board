import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import path from 'node:path';
import { BoardId } from '../src/ids.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { attachedReceiverFile, attachedReceiverIn, parseAttachedReceiver, serialiseAttachedReceiver } from '../src/agy/attached-receiver.mjs';

const VALID_ID = '01JDQ0000000000000000R0001';

test('ATTACH1 attachedReceiverFile and attachedReceiverIn name the scratch file in the conversation folder', () => {
  assert.equal(attachedReceiverFile('/data/brain/conv-1'), '/data/brain/conv-1/scratch/agent-board-attached-receiver.json');
  assert.equal(attachedReceiverIn('/data', 'conv-1'), `${path.join('/data', 'brain', 'conv-1')}/scratch/agent-board-attached-receiver.json`);
});

test('ATTACH1 serialiseAttachedReceiver and parseAttachedReceiver round-trip a valid BoardId instance and ULID string', () => {
  for (const input of [BoardId.parse(VALID_ID), VALID_ID]) {
    const text = serialiseAttachedReceiver(input);
    assert.deepEqual(JSON.parse(text), { receiver: VALID_ID });
    assert.equal(parseAttachedReceiver(text), VALID_ID);
  }
});

test('ATTACH1 serialiseAttachedReceiver refuses an invalid receiver id', () => {
  for (const bad of ['', 'not-a-ulid', null, undefined, 123, {}]) {
    assert.throws(() => serialiseAttachedReceiver(bad), (error) => error instanceof BoardRefusal, String(bad));
  }
});

test('ATTACH1 parseAttachedReceiver returns undefined on corrupt JSON, non-object, missing receiver, or non-ULID receiver', () => {
  for (const bad of ['', 'not json', 'null', '[]', '"str"', '{}', '{"receiver":123}', '{"receiver":""}', '{"receiver":"not-a-ulid"}']) {
    assert.equal(parseAttachedReceiver(bad), undefined, bad);
  }
});
