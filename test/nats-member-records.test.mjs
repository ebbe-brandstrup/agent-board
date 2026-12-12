import { test } from './watchdog.mjs';
import assert from 'node:assert/strict';
import { TimeoutError } from '@nats-io/nats-core';
import { BoardId } from '../src/ids.mjs';
import { memberRecordOperations } from '../src/member-records.mjs';
import { serialiseMemberRecord } from '../src/member-record.mjs';
import { SessionId } from '../src/session-id.mjs';
import { timeText } from '../src/time-forms.mjs';
import { MemberId } from '../src/member-id.mjs';
import { natsMemberRecords } from '../src/nats/member-records.mjs';
import { BoardRefusal } from '../src/refusal.mjs';

const [builder, critic] = ['run/builder', 'run/critic'].map((id) => MemberId.parse(id));
const RECORD = JSON.stringify({ session: 'the-session', turn: 'out' });

/** A client of `member`'s credential whose `presence` bucket holds `held` under every key, and the bucket's calls. */
function clientOf(member, held) {
  const calls = [];
  const bucket = {
    get: async (key) => {
      calls.push(['get', key]);
      return held === undefined ? null : { operation: 'PUT', revision: 3, string: () => held };
    },
    put: async (key, text, options) => {
      calls.push(['put', key, text, options]);
    },
  };
  return { calls, client: { member, bucket: async () => bucket } };
}

/** The store over one client, run as the adapter runs each operation on its client. */
const storeOver = (client) => natsMemberRecords((operation) => (...args) => operation(client, ...args));

test("a change of another member's record is refused not-granted before the bucket is read or written, and the change is not made", async () => {
  const { calls, client } = clientOf(builder, RECORD);
  let changes = 0;
  const change = (record) => {
    changes += 1;
    return record;
  };
  await assert.rejects(storeOver(client).change(critic, change), (error) => error instanceof BoardRefusal && error.code === 'not-granted');
  assert.deepEqual([calls, changes], [[], 0]);
});

test("a change that gives no record, as an arming left out where there is none, writes nothing", async () => {
  const { calls, client } = clientOf(critic, undefined);
  assert.equal(await storeOver(client).change(critic, () => undefined), undefined);
  assert.deepEqual(calls.map(([name]) => name), ['get']);
});

test("a change of the credential's own record is written against the revision it was read at", async () => {
  const { calls, client } = clientOf(critic, RECORD);
  await storeOver(client).change(critic, (record) => record);
  assert.deepEqual(calls.map(([name, , , options]) => [name, options?.previousSeq]), [['get', undefined], ['put', 3]]);
});

/**
 * A bucket holding one key, whose first `put` is taken and its answer lost: before the timeout
 * reaches the writer, `between` is written by another writer.
 */
function bucketLosingAnswer(between) {
  let entry = null;
  let revision = 0;
  let answerLost = false;
  const stored = (text) => {
    revision += 1;
    entry = { operation: 'PUT', revision, string: () => text };
  };
  return {
    held: () => entry && JSON.parse(entry.string()),
    bucket: {
      get: async () => entry,
      put: async (key, text, { previousSeq }) => {
        if (previousSeq !== (entry?.revision ?? 0)) throw Object.assign(new Error('wrong last sequence'), { api_error: { err_code: 10071 } });
        stored(text);
        if (answerLost) return;
        answerLost = true;
        stored(between());
        throw new TimeoutError();
      },
    },
  };
}

test("a harness's end whose answer is lost, made again after a resumed harness armed the session, leaves the member listening", async () => {
  const session = SessionId.parse('the-session');
  const [first, resumed] = [{ host: 'the-host', pid: 4242, startedAt: 'first' }, { host: 'the-host', pid: 4243, startedAt: 'resumed' }];
  const START = 1_797_064_718_000;
  const armedByResumed = { session: session.toString(), waiter: BoardId.parse('01JF0000000000000000000001').toString(), until: timeText(START + 60_000), waiterSince: timeText(START + 1), harness: resumed, turn: 'out' };
  const { bucket, held } = bucketLosingAnswer(() => serialiseMemberRecord(armedByResumed));
  const client = { member: critic, bucket: async () => bucket };
  const ops = memberRecordOperations(storeOver(client), { clock: { now: () => START + 2 }, harnessLives: async () => 'alive', armedReceiver: async () => undefined });
  await ops.recordBaseline(critic, { kind: 'harness-ended', session, at: START, harness: first });
  assert.deepEqual(held(), armedByResumed);
  assert.equal((await ops.memberState(critic)).state, 'listening');
});

test("a receiver's arming whose answer is lost, made again after a newer receiver armed with an earlier time, leaves the newer receiver's record", async () => {
  const START = 1_797_064_718_000;
  const [older, newer] = [BoardId.parse('01JF0000000000000000000000'), BoardId.parse('01JF0000000000000000000001')];
  const steppedBack = START - 5000;
  const newerArming = { session: 'a-newer-session', waiter: newer.toString(), until: timeText(START + 60_000), waiterSince: timeText(steppedBack), harness: { host: 'the-host', pid: 4243, startedAt: 'resumed' }, turn: 'out', baselineChangedAt: timeText(steppedBack) };
  let armedNow = older;
  const { bucket, held } = bucketLosingAnswer(() => {
    armedNow = newer;
    return serialiseMemberRecord(newerArming);
  });
  const client = { member: critic, bucket: async () => bucket };
  const ops = memberRecordOperations(storeOver(client), { clock: { now: () => START + 2 }, harnessLives: async () => 'alive', armedReceiver: async () => armedNow });
  await ops.recordBaseline(critic, { kind: 'waiter-armed', session: SessionId.parse('the-session'), at: START, waiter: older, until: START + 60_000, harness: { host: 'the-host', pid: 4242, startedAt: 'first' } });
  assert.deepEqual(held(), newerArming);
});
