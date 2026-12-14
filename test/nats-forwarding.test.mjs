import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { postRequest, requestFileName, serialiseRequest } from '../src/forwarder/requests.mjs';
import { grantsFrom } from '../src/grants.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { forwarderRecord, serialiseForwarderRecord } from '../src/forwarder/liveness.mjs';
import { decidedUnder, hasForwarder } from '../src/nats/forwarding.mjs';
import { askedAgain } from '../src/nats/board-client.mjs';
import { REQUEST_NAME_HEADER } from '../src/nats/layout.mjs';
import { SUBJECTS } from '../src/nats/subjects.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { TimeoutError } from '@nats-io/nats-core';
import { systemClock } from '../src/system-clock.mjs';
import { msOfTime } from '../src/time-forms.mjs';

const [builder, critic] = ['run/builder', 'run/critic'].map((id) => MemberId.parse(id));
const grants = grantsFrom({ members: { 'run/builder': { address: ['run/critic'] }, 'run/critic': { address: ['run/builder'] } } });
const noneIssued = { since: async () => [] };
const NOW = '2026-12-08T10:00:00.000Z';

/** A request in a slot, as the stream gives it: its name in a header, its text, and its place `seq`. */
const requested = (seq, text) => ({
  seq,
  header: { get: (name) => (name === REQUEST_NAME_HEADER ? requestFileName({ message: BoardId.fresh(systemClock) }) : undefined) },
  string: () => serialiseRequest(postRequest({ to: critic, text })),
});

/**
 * A forwarder's client over a record that holds nothing, whose slots hold `requests` for the
 * builder, and which notes each batch it writes and each request it removes in `events`. Its
 * `batch` is refused as the connection closing, at its `closesAt`th write.
 */
function clientHolding(requests, events, { closesAt = Infinity } = {}) {
  let batches = 0;
  return {
    first: async (stream, filter, seq) => (filter === SUBJECTS.requestsOf(builder) ? requests.find((request) => request.seq >= seq) ?? null : null),
    get: async () => null,
    writeOnce: async () => {},
    batch: async () => {
      batches += 1;
      if (batches >= closesAt) throw new BoardRefusal('no-board', 'the connection closed');
      events.push('recorded');
    },
    jsm: { streams: { deleteMessage: async () => { events.push('removed'); } } },
  };
}

test('a pass reports its progress after each request it decides, once the request\'s outcome is held, and not before', async () => {
  const events = [];
  const client = clientHolding([1, 2, 3].map((seq) => requested(seq, `post ${seq}`)), events);
  const { pass } = await decidedUnder(client, { grants, issued: noneIssued, now: NOW, progressed: async () => { events.push('progressed'); }, stopped: () => false });
  assert.deepEqual(events, ['recorded', 'removed', 'progressed', 'recorded', 'removed', 'progressed', 'recorded', 'removed', 'progressed']);
  assert.equal(pass.recorded, 3);
});

test('a pass the connection\'s closing cuts short has reported progress for the requests it finished and no more', async () => {
  const events = [];
  const client = clientHolding([1, 2, 3].map((seq) => requested(seq, `post ${seq}`)), events, { closesAt: 2 });
  await assert.rejects(decidedUnder(client, { grants, issued: noneIssued, now: NOW, progressed: async () => { events.push('progressed'); }, stopped: () => false }), (error) => error.code === 'no-board');
  assert.deepEqual(events, ['recorded', 'removed', 'progressed']);
});

test('a pass whose progress report throws the run\'s stop ends there, saying what it decided and that it stopped', async () => {
  const events = [];
  const client = clientHolding([1, 2, 3].map((seq) => requested(seq, `post ${seq}`)), events);
  const stop = new AbortController();
  stop.abort();
  const progressed = async () => {
    events.push('progressed');
    stop.signal.throwIfAborted();
  };
  assert.deepEqual(await decidedUnder(client, { grants, issued: noneIssued, now: NOW, progressed, stopped: (error) => error === stop.signal.reason }), { pass: { recorded: 1, acknowledged: 0, refused: 0 }, stopped: true });
  assert.deepEqual(events, ['recorded', 'removed', 'progressed']);
});

test('a pass that throws an abort while the run goes on fails with it, rather than saying it stopped', async () => {
  const client = clientHolding([requested(1, 'post 1')], []);
  const abortedElsewhere = new AbortController();
  abortedElsewhere.abort();
  const progressed = async () => abortedElsewhere.signal.throwIfAborted();
  await assert.rejects(decidedUnder(client, { grants, issued: noneIssued, now: NOW, progressed, stopped: () => false }), (error) => error.name === 'AbortError');
});

test('a pass with no request to decide reports no progress', async () => {
  const events = [];
  await decidedUnder(clientHolding([], events), { grants, issued: noneIssued, now: NOW, progressed: async () => { events.push('progressed'); }, stopped: () => false });
  assert.deepEqual(events, []);
});

/** A client whose lookup of the forwarders' records is left unanswered `unanswered` times, then answers with `records`. */
function clientAskedForRecords(unanswered, records) {
  let asked = 0;
  return {
    asked: () => asked,
    lastMessages: () => askedAgain({ isClosed: () => false }, async () => {
      asked += 1;
      if (asked > 20) assert.fail('asked again without end');
      if (asked <= unanswered) throw new TimeoutError();
      return records.map((record) => ({ data: Buffer.from(record), string: () => record }));
    }),
  };
}

test('whether the board has a forwarder is asked again where the server leaves the question unanswered in time', async () => {
  const now = msOfTime(NOW);
  const live = serialiseForwarderRecord(forwarderRecord('holder', now, 10_000));
  const client = clientAskedForRecords(2, [live]);
  assert.equal(await hasForwarder(client, now), true);
  assert.equal(client.asked(), 3);
});
