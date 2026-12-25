import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { TimeoutError } from '@nats-io/nats-core';
import { MemberId } from '../src/member-id.mjs';
import { wakeRecordsOf } from '../src/nats/wake-records.mjs';
import { serialiseWakeRecord } from '../src/wake-record.mjs';
import { msOfTime } from '../src/time-forms.mjs';

const critic = MemberId.parse('run/critic');
const wrongLastSequence = () => Object.assign(new Error('wrong last sequence'), { code: 10071 });
const MOST_PUTS = 10;

/**
 * A wakes bucket holding one key. Its puts are conditional on the revision they name, as the
 * server's are; the first `late` of those that apply are answered too late, with the unanswered
 * request the client gives.
 */
function bucketAnswering({ late }) {
  let held = { seq: 0, text: undefined };
  let lateLeft = late;
  const puts = [];
  const client = {
    bucket: async () => ({
      put: async (key, text, { previousSeq }) => {
        puts.push(previousSeq);
        if (puts.length > MOST_PUTS) assert.fail('put again without end');
        if (previousSeq !== held.seq) throw wrongLastSequence();
        held = { seq: held.seq + 1, text };
        if (lateLeft > 0) {
          lateLeft -= 1;
          throw new TimeoutError();
        }
      },
    }),
    list: async () => (held.text === undefined ? [] : [{ seq: held.seq, data: new TextEncoder().encode(held.text), headers: undefined }]),
  };
  return { client, puts, held: () => held };
}

const wakeOf = (last) => ({ last, runs: {}, holders: {}, newest: {} });

test('a wake commit whose answer came too late, the server having taken it, is committed, not refused as a write another came before', async () => {
  const { client, puts, held } = bucketAnswering({ late: 1 });
  const wakes = wakeRecordsOf(client, critic, async () => new Set());
  assert.equal(await wakes.change(() => wakeOf(msOfTime('2026-12-08T10:00:00Z'))), true);
  assert.deepEqual(puts, [0]);
  assert.equal(held().text, serialiseWakeRecord(wakeOf(msOfTime('2026-12-08T10:00:00Z'))));
});

test('a wake commit whose answer came too late, the server not having taken it, is made again from the record as it stands', async () => {
  const { client, puts } = bucketAnswering({ late: 0 });
  const dropping = client.bucket;
  let dropped = false;
  client.bucket = async () => {
    const bucket = await dropping();
    return { put: async (...args) => { if (!dropped) { dropped = true; throw new TimeoutError(); } return bucket.put(...args); } };
  };
  const wakes = wakeRecordsOf(client, critic, async () => new Set());
  assert.equal(await wakes.change(() => wakeOf(msOfTime('2026-12-08T10:00:00Z'))), true);
  assert.deepEqual(puts, [0]);
});
