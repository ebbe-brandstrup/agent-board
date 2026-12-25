import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { postRequest, requestFileName, serialiseRequest } from '../src/forwarder/requests.mjs';
import { grantsFrom } from '../src/grants.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { forwarderRecord, serialiseForwarderRecord } from '../src/forwarder/liveness.mjs';
import { sayingOnce } from '../src/forwarder/faults-said.mjs';
import { decidedUnder, hasForwarder } from '../src/nats/forwarding.mjs';
import { askedAgain, NeverAnswered } from '../src/nats/asking-again.mjs';
import { REQUEST_NAME_HEADER } from '../src/nats/layout.mjs';
import { storedMessage } from '../src/nats/stored-messages.mjs';
import { SUBJECTS } from '../src/nats/subjects.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { JetStreamApiError } from '@nats-io/jetstream';
import { TimeoutError } from '@nats-io/nats-core';
import { systemClock } from '../src/system-clock.mjs';
import { msOfTime } from '../src/time-forms.mjs';

const [builder, critic] = ['run/builder', 'run/critic'].map((id) => MemberId.parse(id));
const grants = grantsFrom({ members: { 'run/builder': { address: ['run/critic'] }, 'run/critic': { address: ['run/builder'] } } });
const noneIssued = { since: async () => [] };
const sayFault = (at, error) => { throw error; };
const NOW = '2026-12-08T10:00:00.000Z';

/** A request in a slot, as the stream gives it: its name in a header, its text, and its place `seq`. */
const requested = (seq, text, { id = BoardId.fresh(systemClock), replyTo } = {}) => ({
  seq,
  headers: { get: (name) => (name === REQUEST_NAME_HEADER ? requestFileName({ message: id }) : undefined) },
  string: () => serialiseRequest(postRequest({ to: critic, text, replyTo })),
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
  const { pass } = await decidedUnder(client, { grants, issued: noneIssued, now: NOW, progressed: async () => { events.push('progressed'); }, stopped: () => false, sayFault });
  assert.deepEqual(events, ['recorded', 'removed', 'progressed', 'recorded', 'removed', 'progressed', 'recorded', 'removed', 'progressed']);
  assert.equal(pass.recorded, 3);
});

test('a pass the connection\'s closing cuts short has reported progress for the requests it finished and no more', async () => {
  const events = [];
  const client = clientHolding([1, 2, 3].map((seq) => requested(seq, `post ${seq}`)), events, { closesAt: 2 });
  await assert.rejects(decidedUnder(client, { grants, issued: noneIssued, now: NOW, progressed: async () => { events.push('progressed'); }, stopped: () => false, sayFault }), (error) => error.code === 'no-board');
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
  assert.deepEqual(await decidedUnder(client, { grants, issued: noneIssued, now: NOW, progressed, stopped: (error) => error === stop.signal.reason, sayFault }), { pass: { recorded: 1, acknowledged: 0, refused: 0 }, stopped: true });
  assert.deepEqual(events, ['recorded', 'removed', 'progressed']);
});

test('a pass that throws an abort while the run goes on fails with it, rather than saying it stopped', async () => {
  const client = clientHolding([requested(1, 'post 1')], []);
  const abortedElsewhere = new AbortController();
  abortedElsewhere.abort();
  const progressed = async () => abortedElsewhere.signal.throwIfAborted();
  await assert.rejects(decidedUnder(client, { grants, issued: noneIssued, now: NOW, progressed, stopped: () => false, sayFault }), (error) => error.name === 'AbortError');
});

test('a pass with no request to decide reports no progress', async () => {
  const events = [];
  await decidedUnder(clientHolding([], events), { grants, issued: noneIssued, now: NOW, progressed: async () => { events.push('progressed'); }, stopped: () => false, sayFault });
  assert.deepEqual(events, []);
});

/** A client whose builder has asked for a reply to each message `replies` names, for a post under each id `under` names, and after them for one post, over `records`, which gives what a get of each subject gives; `refused` and `whys` collect the code and the reason of each refusal it records. */
function clientAskedToReply(replies, records, { under = [], readingSlots = () => {} } = {}) {
  const events = [];
  const [refused, whys] = [[], []];
  const asks = [...replies.map((replyTo) => ({ text: 'a reply', replyTo })), ...under.map((id) => ({ text: 'under an id', id })), { text: 'a post' }];
  const requests = asks.map(({ id, ...post }, index) => requested(index + 1, post.text, { id, replyTo: post.replyTo }));
  const client = {
    ...clientHolding(requests, events),
    get: async (_, subject) => records.get(subject)?.() ?? null,
    writeOnce: async (subject, text) => {
      const { code, why } = JSON.parse(text);
      refused.push(code);
      whys.push(why);
    },
  };
  const { first } = client;
  return { events, refused, whys, client: { ...client, first: async (stream, filter, seq) => { readingSlots(filter); return first(stream, filter, seq); } } };
}

const text = (value) => () => ({ string: () => value });
const failingAsNobodyForesaw = () => { throw new RangeError('a kind nobody listed'); };

/** The records of a message whose post `gettingPost` gives. */
function heldBeyondReading({ from, to }, gettingPost) {
  const id = BoardId.fresh(systemClock);
  const address = SUBJECTS.post({ to, id, from });
  return { id, address, records: [[SUBJECTS.id(id), text(address.slice('board.post.'.length))], [address, gettingPost]] };
}

const deciding = (client, lines, issued = noneIssued) => decidedUnder(client, { grants, issued, now: NOW, progressed: async () => {}, stopped: () => false, sayFault: sayingOnce((line) => lines.push(line)) });

test('a record whose reading fails in a way nobody foresaw is said as a failure of the forwarder, refuses only the request of a member that may know of it, as board-failed, and holds up nothing else', async () => {
  const lead = MemberId.parse('run/lead');
  const beyondReading = () => ({ string: failingAsNobodyForesaw });
  const [mine, others] = [heldBeyondReading({ from: critic, to: builder }, beyondReading), heldBeyondReading({ from: critic, to: lead }, beyondReading)];
  const { client, events, refused } = clientAskedToReply([mine.id, others.id], new Map([...mine.records, ...others.records, [others.address.replace('board.post.', 'board.fact.delivered.'), beyondReading]]), { under: [others.id] });
  const lines = [];
  assert.deepEqual(await deciding(client, lines), { pass: { recorded: 1, acknowledged: 0, refused: 3 } });
  assert.deepEqual([refused, events], [['board-failed', 'unknown-parent', 'id-reused'], ['removed', 'removed', 'removed', 'recorded', 'removed']]);
  assert.deepEqual(lines.map(({ failed }) => failed?.at).slice(0, 1), [mine.address]);
  assert.ok(lines.every(({ failed }) => failed?.why.includes('a kind nobody listed')), JSON.stringify(lines));
});

test("a damaged record is said as one, in its reader's words, once however often it is read", async () => {
  const { id, address, records } = heldBeyondReading({ from: critic, to: builder }, text('not a record'));
  const { client, refused } = clientAskedToReply([id, id], new Map(records));
  const lines = [];
  await deciding(client, lines);
  assert.deepEqual([refused, lines.map(({ unreadable }) => unreadable?.record)], [['bad-record', 'bad-record'], [address]]);
  assert.match(lines[0].unreadable.why, /not a record/);
});

test("a member's requests that cannot be read are said and hold up no other member's", async () => {
  const { client, events } = clientAskedToReply([], new Map(), { readingSlots: (filter) => { if (filter === SUBJECTS.requestsOf(critic)) failingAsNobodyForesaw(); } });
  const lines = [];
  const before = { since: async () => [critic] };
  const onlyTheBuilder = grantsFrom({ members: { 'run/critic': { address: ['run/builder'] }, 'run/builder': { address: ['run/critic'] } } });
  await decidedUnder(client, { grants: onlyTheBuilder, issued: before, now: NOW, progressed: async () => {}, stopped: () => false, sayFault: sayingOnce((line) => lines.push(line)) });
  assert.deepEqual([events, lines.length, lines[0].failed.at], [['recorded', 'removed'], 1, 'the requests of run/critic']);
});

test('a read the server never answers refuses the one request whose decision needs it, as board-failed saying the server did not answer, and is said as what failed and not as a damaged record', async () => {
  const unanswered = heldBeyondReading({ from: critic, to: builder }, () => { throw new NeverAnswered(10_000); });
  const { client, events, refused, whys } = clientAskedToReply([unanswered.id], new Map(unanswered.records));
  const lines = [];
  assert.deepEqual(await deciding(client, lines), { pass: { recorded: 1, acknowledged: 0, refused: 1 } });
  assert.deepEqual([refused, events], [['board-failed'], ['removed', 'recorded', 'removed']]);
  assert.match(whys[0], /server did not answer/);
  assert.deepEqual(lines, [{ failed: { at: 'a request of run/builder', why: new NeverAnswered(10_000).message } }]);
});

test("a read of whom credentials were issued to, or of a member's slots, that the server never answers is said and holds up no request that can be read", async () => {
  const neverAnswers = () => { throw new NeverAnswered(10_000); };
  const { client, events } = clientAskedToReply([], new Map(), { readingSlots: (filter) => { if (filter === SUBJECTS.requestsOf(critic)) neverAnswers(); } });
  const lines = [];
  assert.deepEqual((await deciding(client, lines, { since: async () => neverAnswers() })).pass, { recorded: 1, acknowledged: 0, refused: 0 });
  assert.deepEqual([events, lines.map(({ failed }) => failed?.at)], [['recorded', 'removed'], ['whom credentials were issued to', 'the requests of run/critic']]);
});

test('a write the server never answers ends the pass, as it may have landed', async () => {
  const { client } = clientAskedToReply([], new Map());
  await assert.rejects(deciding({ ...client, batch: async () => { throw new NeverAnswered(10_000); } }, []), (error) => error instanceof NeverAnswered);
});

test('a request whose headers, which name it, cannot be read is said as unreadable and removed, and the next is decided', async () => {
  const { client, events } = clientAskedToReply([], new Map());
  const { first } = client;
  let given = false;
  const damaged = storedMessage({ get headers() { return failingAsNobodyForesaw(); }, string: () => 'SECRET' }, { seq: 0 });
  const lines = [];
  const damagedFirst = async (stream, filter, seq) => {
    if (given || filter !== SUBJECTS.requestsOf(builder)) return first(stream, filter, seq);
    given = true;
    return damaged;
  };
  const { pass } = await deciding({ ...client, first: damagedFirst }, lines);
  assert.deepEqual([pass.recorded, events, lines.map(({ unreadable }) => unreadable?.record)], [1, ['removed', 'recorded', 'removed'], ['a request of run/builder']]);
});

test("the server's refusal of a write ends the pass, as it is of the board and not of one request", async () => {
  const { client } = clientAskedToReply([], new Map());
  const full = new JetStreamApiError({ code: 503, err_code: 10077, description: 'maximum bytes exceeded' });
  await assert.rejects(deciding({ ...client, batch: async () => { throw full; } }, []), (error) => error === full);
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
