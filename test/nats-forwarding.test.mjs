import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { acknowledgeRequest, ASKS, postRequest, requestFileName, serialiseRequest } from '../src/forwarder/requests.mjs';
import { grantsFrom } from '../src/grants.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { forwarderRecord, serialiseForwarderRecord } from '../src/forwarder/liveness.mjs';
import { sayingOnce } from '../src/forwarder/faults-said.mjs';
import { decidedAndFollowed, decidedUnder, hasForwarder, stepsAfterRequests } from '../src/nats/forwarding.mjs';
import { askedAgain, NeverAnswered } from '../src/nats/asking-again.mjs';
import { clientOver } from '../src/nats/board-client.mjs';
import { BUCKETS, REQUEST_NAME_HEADER, REQUESTS } from '../src/nats/layout.mjs';
import { publishedKeys } from '../src/nats/published-keys.mjs';
import { settlingEveryRequest } from '../src/nats/settled-requests.mjs';
import { storedMessage } from '../src/nats/stored-messages.mjs';
import { SUBJECTS } from '../src/nats/subjects.mjs';
import { OUTCOME_KINDS } from '../src/outcomes.mjs';
import { newFact, serialiseRecord } from '../src/records.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { JetStreamApiError } from '@nats-io/jetstream';
import { TimeoutError } from '@nats-io/nats-core';
import { systemClock } from '../src/system-clock.mjs';
import { msOfTime, timeText } from '../src/time-forms.mjs';
import { awaitedMessages } from '../src/forwarder/undeliverable-pass.mjs';
import { settledRetirements } from '../src/forwarder/returning.mjs';
import { timingOf } from '../src/timing.mjs';
import { virtualClock } from './support/values/clock.mjs';
import { answeringWhatIsPublished, connectionToUnreadBucket } from './support/values/nats/stub-connection.mjs';

const [builder, critic] = ['run/builder', 'run/critic'].map((id) => MemberId.parse(id));
const grants = grantsFrom({ members: { 'run/builder': { address: ['run/critic'] }, 'run/critic': { address: ['run/builder'] } } });
const noneIssued = { since: async () => [] };
const sayFault = (at, error) => { throw error; };
const NOW = '2026-12-08T10:00:00.000Z';

/**
 * A post request in one of `owner`'s slots, the builder's by default, to the other of the two, as the stream
 * gives it: its name in a header, its text, and its place `seq`.
 */
const requested = (seq, text, { id = BoardId.fresh(systemClock), replyTo, owner = builder } = {}) => ({
  seq,
  subject: SUBJECTS.request(owner, seq),
  headers: { get: (name) => (name === REQUEST_NAME_HEADER ? requestFileName({ message: id }) : undefined) },
  string: () => serialiseRequest(postRequest({ to: owner.equals(critic) ? builder : critic, text, replyTo })),
});

/**
 * A forwarder's client over a record that holds nothing, whose slots hold `requests`, oldest first,
 * and which notes each batch it writes and each request it removes in `events`. Its
 * `batch` is refused as the connection closing, at its `closesAt`th write.
 */
function clientHolding(requests, events, { closesAt = Infinity } = {}) {
  let batches = 0;
  return {
    first: async (stream, filter, seq) => (stream === REQUESTS ? requests.find((request) => request.seq >= seq) ?? null : null),
    last: async () => requests.at(-1) ?? null,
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

/**
 * A client whose builder has asked for a reply to each message `replies` names, for a post under each id
 * `under` names, and after them for one post, over `records`, which gives what a get of each subject gives;
 * `readingSlots` is told each place the waiting requests are read from; `refused` and `whys` collect the code
 * and the reason of each refusal it records.
 */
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
  return { events, refused, whys, client: { ...client, first: async (stream, filter, seq) => { if (stream === REQUESTS) readingSlots(seq); return first(stream, filter, seq); } } };
}

const text = (value) => () => ({ string: () => value });
const failingAsNobodyForesaw = () => { throw new RangeError('a kind nobody listed'); };

/** The records of a message whose post `gettingPost` gives. */
function heldBeyondReading({ from, to }, gettingPost) {
  const id = BoardId.fresh(systemClock);
  const address = SUBJECTS.post({ to, id, from });
  return { id, address, records: [[SUBJECTS.id(id), text(SUBJECTS.address({ to, id, from }))], [address, gettingPost]] };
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

test("a request whose reading fails in a way nobody foresaw is said, and holds up no other member's", async () => {
  const events = [];
  const beyondReading = { ...requested(1, 'never read', { owner: critic }), string: failingAsNobodyForesaw };
  const lines = [];
  const { pass } = await deciding(clientHolding([beyondReading, requested(2, 'a post')], events), lines);
  assert.deepEqual([pass, events, lines.map(({ failed }) => failed?.at)], [{ recorded: 1, acknowledged: 0, refused: 1 }, ['removed', 'recorded', 'removed'], ['a request of run/critic']]);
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

const neverAnswers = () => { throw new NeverAnswered(10_000); };

test('a read of whom credentials were issued to that the server never answers is said and holds up no request of a member the grants define', async () => {
  const { client, events } = clientAskedToReply([], new Map());
  const lines = [];
  assert.deepEqual((await deciding(client, lines, { since: async () => neverAnswers() })).pass, { recorded: 1, acknowledged: 0, refused: 0 });
  assert.deepEqual([events, lines.map(({ failed }) => failed?.at)], [['recorded', 'removed'], ['whom credentials were issued to']]);
});

test('a step of the walk over the waiting requests that the server never answers is said and ends the walk with what it decided, and the next pass walks from the start', async () => {
  const events = [];
  const readFrom = [];
  const holding = clientHolding([requested(1, 'decided'), requested(2, 'never reached')], events);
  const client = { ...holding, first: async (stream, filter, seq) => {
    if (stream !== REQUESTS) return null;
    readFrom.push(seq);
    return seq > 1 ? neverAnswers() : holding.first(stream, filter, seq);
  } };
  const lines = [];
  for (let passes = 0; passes < 2; passes += 1) assert.deepEqual(await deciding(client, lines), { pass: { recorded: 1, acknowledged: 0, refused: 0 } });
  assert.deepEqual([readFrom, lines.map(({ failed }) => failed?.at)], [[1, 2, 1, 2], ['the requests that wait', 'the requests that wait']]);
});

test('a look for the last waiting request that the server never answers is said, and the pass decides none', async () => {
  const events = [];
  const lines = [];
  const client = { ...clientHolding([requested(1, 'a post')], events), last: async () => neverAnswers() };
  assert.deepEqual(await deciding(client, lines), { pass: { recorded: 0, acknowledged: 0, refused: 0 } });
  assert.deepEqual([events, lines.map(({ failed }) => failed?.at)], [[], ['the requests that wait']]);
});

test('A66 a pass asks once for waiting requests where there are none, however many the members', async () => {
  const many = Array.from({ length: 300 }, (_, index) => [`run/member-${index}`, {}]);
  const asked = [];
  const noting = (what) => async (stream, filter) => { asked.push(`${what} ${stream} ${filter}`); return null; };
  await decidedUnder({ first: noting('first'), last: noting('last') }, { grants: grantsFrom({ members: Object.fromEntries(many) }), issued: noneIssued, now: NOW, progressed: async () => {}, stopped: () => false, sayFault });
  assert.deepEqual(asked, ['last REQUESTS req.>']);
});

test('A66 a pass decides every request that waited as it began, oldest first, past any that stay in their slots, and none written since', async () => {
  const id = BoardId.fresh(systemClock);
  const staysInItsSlot = { ...requested(1, ''), headers: { get: () => requestFileName({ message: id, fact: ASKS.acknowledge, attempt: BoardId.fresh(systemClock) }) }, string: () => serialiseRequest(acknowledgeRequest()) };
  const waiting = [staysInItsSlot, requested(3, "the critic's", { owner: critic }), requested(4, "the builder's"), requested(9, "the critic's last", { owner: critic })];
  const slots = [...waiting];
  const recorded = [];
  const client = { ...clientHolding(slots, []), batch: async (records) => {
    recorded.push(JSON.parse(records.at(-1).payload).text);
    if (recorded.length < waiting.length) slots.push(requested(slots.at(-1).seq + 1, 'written since'));
  }, jsm: { streams: { deleteMessage: async (_, seq) => { slots.splice(slots.findIndex((request) => request.seq === seq), 1); } } } };
  const { pass } = await decidedUnder(client, { grants, issued: noneIssued, now: NOW, progressed: async () => {}, stopped: () => false, sayFault });
  assert.deepEqual([recorded, pass.recorded, slots[0]], [["the critic's", "the builder's", "the critic's last"], 3, staysInItsSlot]);
});

test('a request in a slot of no member the grants name and no credential was issued to is passed over and left there', async () => {
  const events = [];
  const strangers = requested(1, 'a post', { owner: MemberId.parse('run/stranger') });
  const { pass } = await decidedUnder(clientHolding([strangers, requested(2, 'a post')], events), { grants, issued: noneIssued, now: NOW, progressed: async () => {}, stopped: () => false, sayFault });
  assert.deepEqual([pass, events], [{ recorded: 1, acknowledged: 0, refused: 0 }, ['recorded', 'removed']]);
});

/**
 * A forwarder's pass that finds no request, over the wire's stand-in, on a board whose one message, from the
 * builder to the critic, a member retired to the builder, is unread and past the undeliverable bound.
 * `failing(subject)` fails each request it throws for; `outcomes()` gives the forwarder's facts the board then holds of it.
 */
async function passWithAnOverdueMessageToARetiredMember({ failing = () => {} } = {}) {
  const timing = timingOf(undefined, virtualClock(msOfTime(NOW)));
  const address = { to: critic, id: BoardId.fresh(systemClock), from: builder };
  const delivered = newFact({ fact: 'delivered', about: address.id, by: builder, at: timeText(msOfTime(NOW) - 2 * timing.leases.undeliverable) });
  const stored = new Map([[SUBJECTS.fact('delivered', address), serialiseRecord(delivered)]]);
  const connection = connectionToUnreadBucket({ entries: [{ subject: `$KV.unread.${SUBJECTS.address(address)}`, seq: 1 }], stored });
  const wire = settlingEveryRequest(answeringWhatIsPublished({ ...connection, request: async (subject, ...asking) => {
    failing(subject);
    return connection.request(subject, ...asking);
  } }), '_INBOX');
  const lines = [];
  const settled = settledRetirements();
  const retired = grantsFrom({ members: { 'run/builder': {}, 'run/critic': { retiredTo: 'run/builder' } } });
  return {
    client: await clientOver(wire, { server: 'nats://stub', inboxPrefix: '_INBOX' }, timing),
    pass: { grants: retired, issued: noneIssued, settled, awaited: awaitedMessages(settled), retirements: publishedKeys(BUCKETS.retired), sayFault: sayingOnce((line) => lines.push(line)), progressed: async () => {}, stopped: () => false },
    timing,
    lines,
    outcomes: () => OUTCOME_KINDS.filter((kind) => stored.has(SUBJECTS.fact(kind, address))),
  };
}

test('a message to a retired member that is due its undeliverable fact too is returned, and has no undeliverable fact', async () => {
  const { client, pass, timing, lines, outcomes } = await passWithAnOverdueMessageToARetiredMember();
  assert.deepEqual(await stepsAfterRequests(client, pass, timing), { recorded: 1 });
  assert.deepEqual([outcomes(), lines], [['returned'], []]);
});

test("a fault of the board's own work in returning is said, and the undeliverable step still runs", async () => {
  const failing = (subject) => { if (subject.startsWith('$JS.API.CONSUMER.CREATE.')) failingAsNobodyForesaw(); };
  const { client, pass, timing, lines, outcomes } = await passWithAnOverdueMessageToARetiredMember({ failing });
  assert.deepEqual(await stepsAfterRequests(client, pass, timing), { recorded: 1 });
  assert.deepEqual([outcomes(), lines.map(({ failed }) => failed?.at)], [['undeliverable'], ['the messages of retired members']]);
});

test('a pass counts a message it returned among what it recorded', async () => {
  const { client, pass, timing } = await passWithAnOverdueMessageToARetiredMember();
  assert.deepEqual(await decidedAndFollowed(client, pass, timing), { pass: { recorded: 1, acknowledged: 0, refused: 0 } });
});

test('a write the server never answers ends the pass, as it may have landed', async () => {
  const { client } = clientAskedToReply([], new Map());
  await assert.rejects(deciding({ ...client, batch: async () => { throw new NeverAnswered(10_000); } }, []), (error) => error instanceof NeverAnswered);
});

test('a request whose headers, which name it, cannot be read is said as unreadable and removed, and the next is decided', async () => {
  const events = [];
  const damaged = storedMessage({ get headers() { return failingAsNobodyForesaw(); }, string: () => 'SECRET' }, { subject: SUBJECTS.request(builder, 0), seq: 1 });
  const lines = [];
  const { pass } = await deciding(clientHolding([damaged, requested(2, 'a post')], events), lines);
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
