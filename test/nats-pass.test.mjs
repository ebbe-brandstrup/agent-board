import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { sayingOnce } from '../src/forwarder/faults-said.mjs';
import { settledRetirements } from '../src/forwarder/returning.mjs';
import { awaitedMessages } from '../src/forwarder/undeliverable-pass.mjs';
import { grantsFrom, mayPost } from '../src/grants.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { applyBaseline } from '../src/member-events.mjs';
import { serialiseMemberRecord } from '../src/member-record.mjs';
import { forwardOnce, listsPublished } from '../src/nats/forwarding.mjs';
import { BUCKETS, STREAM } from '../src/nats/layout.mjs';
import { PASS_ASKS, forwardingPass } from '../src/nats/pass-plan.mjs';
import { passInSteps, sideBySide } from '../src/nats/pass-steps.mjs';
import { publishedKeys } from '../src/nats/published-keys.mjs';
import { SUBJECTS } from '../src/nats/subjects.mjs';
import { newFact, serialiseRecord } from '../src/records.mjs';
import { msOfTime, timeText } from '../src/time-forms.mjs';
import { timingOf } from '../src/timing.mjs';
import { answeredWalk } from '../src/walk.mjs';
import { otherWorkFirst, virtualClock } from './support/values/clock.mjs';

const NOW = '2026-12-08T10:00:00.000Z';
const [builder, critic] = ['run/builder', 'run/critic'].map((id) => MemberId.parse(id));
/** A message from the builder to the critic, by its place among them. */
const addressOf = (index) => ({ to: critic, id: BoardId.parse(`01JF${String(index).padStart(22, '0')}`), from: builder });
const [first, second] = [addressOf(1), addressOf(2)];
const CRITIC_RETIRED = grantsFrom({ members: { 'run/builder': {}, 'run/critic': { retiredTo: 'run/builder' } } });
const failingAsNobodyForesaw = async () => { throw new RangeError('a kind nobody listed'); };

/**
 * A forwarder's pass on a board where no request waits and `unread` are messages delivered longer ago than the
 * undeliverable bound. Every answer is as given here throughout, whatever the pass writes: `held` are the facts
 * found of the messages, by subject, `memberRecord` is the text of every member's record, and `client` answers in place of these answers. `asked` is each write and each look for
 * a fact, in order; `opened` is what the forwarder does before its first pass, on the same answers; `puts` each write of a key, on the revision it names.
 */
function aPass({ unread = [], held = [], memberRecord, client = {}, ...given }) {
  const timing = timingOf(undefined, virtualClock(msOfTime(NOW)));
  const at = timeText(msOfTime(NOW) - 2 * timing.leases.undeliverable);
  const delivered = new Map(unread.map((address) => [SUBJECTS.fact('delivered', address), serialiseRecord(newFact({ fact: 'delivered', about: address.id, by: builder, at }))]));
  const entries = unread.map((address, index) => ({ subject: `$KV.unread.${SUBJECTS.address(address)}`, seq: index + 1 }));
  const [asked, puts, lines] = [[], [], []];
  const answering = {
    first: async (stream, filter, from = 1) => (stream === 'KV_unread' ? entries.find(({ seq }) => seq >= from) ?? null : null),
    last: async () => null,
    list: async (stream, filters, { most }) => entries.slice(0, most),
    page: async () => [],
    get: async (stream, subject) => {
      if (stream === `KV_${BUCKETS.presence}`) return memberRecord === undefined ? null : { string: () => memberRecord };
      if (stream === STREAM && !delivered.has(subject)) asked.push(`look ${subject}`);
      const text = delivered.get(subject) ?? (held.includes(subject) ? 'held' : undefined);
      return text === undefined ? null : { string: () => text };
    },
    writeOnce: async (subject) => { asked.push(`write ${subject}`); return { seq: 1 }; },
    writeAfter: async () => 1,
    removeKey: async () => {},
    bucket: async (bucket) => ({ put: async (key, text, { previousSeq }) => { puts.push({ bucket, key, text, on: previousSeq }); } }),
    ...client,
  };
  const settled = settledRetirements();
  const run = {
    grantsNow: async () => CRITIC_RETIRED, issued: { since: async () => [] }, settled, awaited: awaitedMessages(settled), lists: publishedKeys(BUCKETS.addressable), retirements: publishedKeys(BUCKETS.retired),
    sayFault: sayingOnce((line) => lines.push(line)), progressed: async () => {}, stopped: () => false, ...given,
  };
  return { made: () => forwardOnce(answering, run, timing), opened: () => listsPublished(answering, run), asked, puts, saidAt: () => lines.map(({ failed }) => failed?.at) };
}

const RETURNED = { pass: { recorded: 1, acknowledged: 0, refused: 0 }, faults: [] };

test('a pass writes the return of a message before it looks what a message due its undeliverable fact holds, and counts it, writing no undeliverable fact of one it finds returned', async () => {
  const returnedAt = SUBJECTS.fact('returned', first);
  const { made, asked, saidAt } = aPass({ unread: [first], held: [returnedAt] });
  assert.deepEqual(await made(), RETURNED);
  assert.deepEqual([asked.filter((one) => !one.includes('.read.')), saidAt()], [[`write ${returnedAt}`, `look ${returnedAt}`, `look ${SUBJECTS.fact('undeliverable', first)}`], []]);
});

test('a pass that returns a part of the messages to a retired member writes no undeliverable fact of the rest', async () => {
  const { made, asked } = aPass({ unread: [first, second], held: [SUBJECTS.fact('returned', first)], mostReturned: 1 });
  assert.deepEqual(await made(), RETURNED);
  assert.deepEqual(asked, [`write ${SUBJECTS.fact('returned', first)}`]);
});

test('a pass judges whom a due message can reach by the grants read once it is found due, so one to a listening member dropped while the pass ran is written undeliverable', async () => {
  const [longBefore, longAfter] = [-1, 1].map((days) => msOfTime(NOW) + days * 86_400_000);
  const listening = serialiseMemberRecord(applyBaseline(undefined, { kind: 'heartbeat', at: longBefore, until: longAfter, harnessLives: 'unknown' }));
  const [defined, dropped] = [{ 'run/builder': {}, 'run/critic': {} }, { 'run/builder': {} }].map((members) => grantsFrom({ members }));
  const undeliverableAt = SUBJECTS.fact('undeliverable', first);
  const writtenWhere = async (onceDue) => {
    const pass = aPass({ unread: [first], memberRecord: listening, grantsNow: async () => (pass.asked.includes(`look ${undeliverableAt}`) ? onceDue : defined) });
    await pass.made();
    assert.deepEqual(pass.saidAt(), []);
    return pass.asked.filter((one) => one.startsWith('write'));
  };
  assert.deepEqual([await writtenWhere(defined), await writtenWhere(dropped)], [[], [`write ${undeliverableAt}`]]);
});

test("a fault of the board's own work in returning is said, and the undeliverable step still runs", async () => {
  const { made, asked, saidAt } = aPass({ unread: [first], client: { list: failingAsNobodyForesaw } });
  assert.deepEqual(await made(), RETURNED);
  assert.deepEqual([asked.filter((one) => one.startsWith('write')), saidAt()], [[`write ${SUBJECTS.fact('undeliverable', first)}`], ['the messages of retired members']]);
});

test("a fault of the board's own work in publishing is said, and the messages are returned", async () => {
  const { made, asked, saidAt } = aPass({ unread: [first], held: [SUBJECTS.fact('returned', first)], client: { bucket: failingAsNobodyForesaw } });
  assert.deepEqual(await made(), RETURNED);
  assert.deepEqual([asked.filter((one) => one.startsWith('write')), saidAt()], [[`write ${SUBJECTS.fact('returned', first)}`], ['the lists of whom each member may address', 'the successors of retired members']]);
});

/** A pass whose bucket gains a list and a retirement from another forwarder as this one reads the tables. */
function passBesideAnother() {
  const published = [{ key: 'run.critic', seq: 4 }];
  return aPass({
    client: { first: async (stream, filter, from = 1) => {
      const bucket = [BUCKETS.addressable, BUCKETS.retired].find((one) => stream === `KV_${one}`);
      const next = bucket && published.find(({ seq }) => seq >= from);
      return next ? { subject: `$KV.${bucket}.${next.key}`, seq: next.seq, string: () => 'from other tables' } : null;
    } },
    grantsNow: async () => {
      published.push({ key: 'run.builder', seq: 5 }, { key: 'run.critic', seq: 6 });
      return CRITIC_RETIRED;
    },
  });
}
const putsMade = (puts) => puts.map(({ bucket, key, on }) => [bucket, key, on]);

test('a pass writes the list and the retirement its tables give on what was published as it began, and not on what another forwarder published as it read them', async () => {
  const { made, puts } = passBesideAnother();
  await made();
  assert.deepEqual(putsMade(puts), [['addressable', 'run.builder', 0], ['addressable', 'run.critic', 4], ['retired', 'run.critic', 4]]);
});

test('a forwarder that opens writes the lists its tables give on what was published before it read them, and nothing else', async () => {
  const { opened, puts, asked } = passBesideAnother();
  await opened();
  assert.deepEqual([putsMade(puts), asked], [[['addressable', 'run.builder', 0], ['addressable', 'run.critic', 4]], []]);
});

test("a fault of the board's own work in publishing the lists as a forwarder opens is said and does not end it", async () => {
  const { opened, saidAt } = aPass({ client: { bucket: failingAsNobodyForesaw } });
  await opened();
  assert.deepEqual(saidAt(), ['the lists of whom each member may address']);
});

/**
 * What becomes, in one pass's walk, of a post from the builder to the critic made just before the pass's ask of place
 * `madeAt`, right after the grants tables came to allow it: `left` to the next pass where it is not among those decided.
 */
async function becomesOfAPostMadeAt(madeAt) {
  let [tables, waiting, asked, became] = [grantsFrom({ members: { 'run/builder': {}, 'run/critic': {} } }), null, 0, undefined];
  const answers = {
    [PASS_ASKS.lastWaiting]: () => waiting,
    [PASS_ASKS.grants]: () => tables,
    [PASS_ASKS.decide]: ({ grants, last }) => { became = last === null ? 'left' : mayPost(grants, builder, critic) ? 'recorded' : 'refused'; },
  };
  const answer = (ask) => {
    if (asked === madeAt) [tables, waiting] = [grantsFrom({ members: { 'run/builder': { address: ['run/critic'] }, 'run/critic': {} } }), { seq: 1 }];
    asked += 1;
    return answers[ask.ask]?.(ask);
  };
  await answeredWalk(forwardingPass(), Object.fromEntries(Object.values(PASS_ASKS).map((kind) => [kind, answer])), 'a pass');
  return became;
}

test('a post the grants tables came to allow just before it was made is recorded or left to the next pass, whenever in a pass that was, and never refused', async () => {
  const became = [];
  for (let madeAt = 0; madeAt < Object.keys(PASS_ASKS).length; madeAt += 1) became.push(await becomesOfAPostMadeAt(madeAt));
  assert.deepEqual([...new Set(became)], ['recorded', 'left'], JSON.stringify(became));
});

/** Steps of one pass whose progress reports throw `failure`, where it is given, and what each step that ran did. */
function stepsOfAPass({ failure, stopped = () => false } = {}) {
  const [ran, said] = [[], []];
  const steps = passInSteps({ sayFault: (at) => said.push(at), stopped, progressed: async () => { if (failure !== undefined) throw failure; } });
  return { ran, said, steps, writing: (count) => async () => { ran.push(count); return count; } };
}

test("a pass ends at the step the run's stop reaches: the steps after it do nothing, and what those before it did is counted", async () => {
  const stop = new Error('stopped');
  const { ran, said, steps, writing } = stepsOfAPass({ failure: stop, stopped: (error) => error === stop });
  await steps.decided(async () => ({ pass: { recorded: 2, acknowledged: 1, refused: 1 } }));
  await steps.step('one', writing(3));
  await steps.step('two', (progressed) => progressed());
  await steps.step('three', writing(5));
  await steps.decided(async () => ({ pass: { recorded: await writing(7)() } }));
  assert.deepEqual([steps.done(), ran, said], [{ pass: { recorded: 5, acknowledged: 1, refused: 1 }, stopped: true }, [3], []]);
});

test("a pass whose requests' step the run's stop ended makes no step after it", async () => {
  const { ran, steps, writing } = stepsOfAPass();
  await steps.decided(async () => ({ pass: { recorded: 1, acknowledged: 0, refused: 0 }, stopped: true }));
  await steps.step('one', writing(3));
  assert.deepEqual([steps.done(), ran], [{ pass: { recorded: 1, acknowledged: 0, refused: 0 }, stopped: true }, []]);
});

test('a report of progress that fails in a step ends the pass, and is not said as a fault of the step', async () => {
  const failure = new RangeError('the renewal failed');
  const { said, steps } = stepsOfAPass({ failure });
  await assert.rejects(steps.step('one', (progressed) => progressed()), failure);
  assert.deepEqual(said, []);
});

test('work side by side that fails for one lets the rest of its group end before it fails, and begins no later group', async () => {
  const failure = new Error('one failed');
  const ended = [];
  const work = async (item) => {
    if (item === 0) throw failure;
    await otherWorkFirst();
    ended.push(item);
  };
  await assert.rejects(sideBySide(Array.from({ length: 60 }, (_, index) => index), work, async () => assert.fail('no group ended whole')), failure);
  assert.deepEqual(ended, Array.from({ length: 49 }, (_, index) => index + 1));
});
