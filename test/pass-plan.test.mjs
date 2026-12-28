import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { RecordUnavailable } from '../src/local/record-hold.mjs';
import { PASS_ASKS, forwardingPass, requestsTaken } from '../src/local/pass-plan.mjs';
import { MAX_SERVED_OUTBOX_ENTRIES, outboxOf } from '../src/local/outbox.mjs';
import { acknowledgeRequest, postRequest, requestFileName, serialiseRequest } from '../src/forwarder/requests.mjs';
import { grantsFrom, grantsFromTables } from '../src/grants.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { notTakenDecision } from '../src/forwarder/decisions.mjs';
import { answeredWalk } from '../src/walk.mjs';
import { countingLookups, recordOf } from './support/values/record-lookup.mjs';

const [builder, critic] = ['run/builder', 'run/critic'].map((id) => MemberId.parse(id));
const grants = grantsFrom({ members: { 'run/builder': { address: ['run/critic'] }, 'run/critic': { address: ['run/builder'] } } });
const now = '2026-12-08T10:00:00.000Z';
const UID = 501;
/** The most lookups in the record a pass makes for one request, whatever its kind, its decision included. */
const LOOKUPS_PER_REQUEST = 8;

/** `count` message ids, in the order their names sort, which is the order the board decides them in. */
const idsOf = (count, prefix = 'P') => Array.from({ length: count }, (_, index) => BoardId.parse(`01JDQ00000000000${prefix}${String(index).padStart(9, '0')}`));
const file = (name) => ({ name, isFile: () => true });
const postFile = (id, to, text = 'hello') => ({ name: requestFileName({ message: id }), text: serialiseRequest(postRequest({ to, text })) });
const acknowledgementFile = (id, attempt) => ({ name: requestFileName({ message: id, fact: 'acknowledged', attempt }), text: serialiseRequest(acknowledgeRequest()) });

/**
 * One pass's walk, its asks answered from values: each member's outbox, as `{ uid, files }` (its
 * files in the order its folder lists them) or `{ uid, entries }` (a listing alone, for an outbox
 * past the bound); `untaken`, the names whose files cannot be taken; `notTaken`, the indexes of the
 * choices whose decisions the record does not take, which the decision call answers through `instead`; `given`, the
 * grants the pass looks by, and `rewritten`, those the tables give from the first outbox listed on, the same where not given. Every ask is logged as
 * `<ask> <member>` or `<ask> <member> <name>`, and every lookup in the record counted.
 */
async function onePass({ outboxes, record = recordOf([]), given = grants, rewritten = given, userIds = new Map(), untaken = [], notTaken = [], walk = forwardingPass, at = now, sayFault = (_, error) => { throw error; } }) {
  const counted = countingLookups(record);
  const asks = [];
  const decisions = [];
  const filesOf = (owner) => outboxes[owner.toString()]?.files ?? [];
  const result = await answeredWalk(walk({ grants: given, userIds, record: counted.record, now: at, sayFault }), {
    [PASS_ASKS.owner]: ({ owner }) => (asks.push(`owner ${owner}`), outboxes[owner.toString()]?.uid),
    [PASS_ASKS.list]: ({ owner }) => {
      asks.push(`list ${owner}`);
      const outbox = outboxes[owner.toString()];
      return outboxOf(outbox.entries ?? outbox.files.map(({ name }) => file(name)));
    },
    [PASS_ASKS.take]: ({ entry, body }) => {
      asks.push(`take ${entry.owner} ${entry.name}`);
      if (untaken.includes(entry.name)) return undefined;
      return body ? { text: filesOf(entry.owner).find(({ name }) => name === entry.name).text } : {};
    },
    [PASS_ASKS.grants]: () => (asks.push('grants'), { grants: rewritten, userIds }),
    [PASS_ASKS.progressed]: () => void asks.push('progressed'),
    [PASS_ASKS.decide]: ({ choices, instead }) => {
      asks.push(`decide ${choices.length}`);
      const decided = choices.map((choose, index) => (notTaken.includes(index) ? instead(index, new Error('the record did not take it')) : choose(counted.record)));
      decisions.push(...decided);
      return decided;
    },
  }, 'a pass');
  return { result, asks, decisions, lookups: counted.lookups() };
}

const decideAsks = (asks) => asks.filter((ask) => ask.startsWith('decide'));
const takesOf = (asks, member) => asks.filter((ask) => ask.startsWith(`take ${member} `));
/** The name of the request a decision is for: a recorded post's, or a refused request's. */
const decidedName = (decision) => (decision.outcome === 'refused' ? decision.name : requestFileName({ message: decision.records[0].id }));
const recordedPosts = (decisions) => decisions.filter(({ outcome }) => outcome === 'recorded').map(({ records }) => records[0]);

test("a pass decides the requests it takes from every member's outbox in one decision call, each outbox oldest first, whatever order its folder lists them in", async () => {
  const builders = idsOf(4).map((id) => postFile(id, critic));
  const critics = idsOf(2, 'C').map((id) => postFile(id, builder));
  const listed = [builders[2], builders[0], builders[3], builders[1]];
  const { asks, decisions, result } = await onePass({ outboxes: { 'run/builder': { uid: UID, files: listed }, 'run/critic': { uid: UID, files: [critics[1], critics[0]] } } });
  assert.deepEqual(decideAsks(asks), [`decide ${builders.length + critics.length}`]);
  assert.deepEqual(recordedPosts(decisions).map(({ id }) => requestFileName({ message: id })), [...builders, ...critics].map(({ name }) => name));
  assert.equal(result.taken, builders.length + critics.length);
});

test("a request whose decision the record does not take is said and refused board-failed, saying that asking again may meet the same and to tell whoever runs the board, while the request beside it is decided, and one nobody waits on is deferred", async () => {
  const [mine, other] = idsOf(2);
  const said = [];
  const files = [postFile(mine, critic), postFile(other, critic)];
  const { decisions } = await onePass({ outboxes: { 'run/builder': { uid: UID, files }, 'run/critic': { uid: UID, files: [] } }, record: recordOf([]), notTaken: [0], sayFault: (at, error) => said.push([at, error.message]) });
  const [refused, recorded] = decisions;
  assert.deepEqual([refused.outcome, refused.name, refused.refusal.code, recorded.outcome], ['refused', postFile(mine, critic).name, 'board-failed', 'recorded']);
  assert.match(refused.refusal.message, /asking again may be refused the same way until the record is put right.*tell whoever runs the board/);
  assert.deepEqual(said, [['a request of run/builder', 'the record did not take it']]);
  const acknowledgement = { owner: builder, name: acknowledgementFile(mine, BoardId.parse('01JDQ0000000000000000000A1')).name };
  assert.deepEqual(notTakenDecision(acknowledgement), { outcome: 'deferred' });
});

test('a pass that takes no request makes no decision call', async () => {
  const { asks, result } = await onePass({ outboxes: { 'run/builder': { uid: UID, files: [] }, 'run/critic': { uid: UID, files: [] } } });
  assert.deepEqual([decideAsks(asks), result.taken], [[], 0]);
});

test("a pass reports its progress once after each member's outbox, its requests taken, and before the next member's", async () => {
  const [mine] = idsOf(1);
  const [theirs] = idsOf(1, 'C');
  const { asks } = await onePass({ outboxes: { 'run/builder': { uid: UID, files: [postFile(mine, critic)] }, 'run/critic': { uid: UID, files: [postFile(theirs, builder)] } } });
  assert.deepEqual(asks, [
    'owner run/builder', 'list run/builder', `take run/builder ${postFile(mine, critic).name}`, 'progressed',
    'owner run/critic', 'list run/critic', `take run/critic ${postFile(theirs, builder).name}`, 'progressed',
    'grants', 'decide 2',
  ]);
});

const [othersPost] = idsOf(1, 'C');
/** The critic's outbox, holding one post to the builder, which goes through in every pass below. */
const criticsOutbox = { uid: UID, files: [postFile(othersPost, builder)] };
const othersPostRecorded = (decisions) => recordedPosts(decisions).some(({ id }) => id.equals(othersPost));
const full = (make) => idsOf(MAX_SERVED_OUTBOX_ENTRIES).map(make);
const attempt = BoardId.parse('01JDQ0000000000000000000A1');

const fullOutboxes = {
  'acknowledgements that would only wait': { files: full((id) => acknowledgementFile(id, attempt)), takesNone: true },
  'acknowledgements whose files are not requests': { files: full((id) => ({ ...acknowledgementFile(id, attempt), text: 'not a request' })), takesNone: true },
  'posts whose files are not requests': { files: full((id) => ({ ...postFile(id, critic), text: 'not a request' })) },
  'posts decided earlier and not yet tidied away': {
    files: full((id) => postFile(id, critic)),
    record: (files) => recordOf([], files.map(({ name }) => ({ owner: builder, name, refusal: new BoardRefusal('bad-record', 'refused earlier') }))),
    takesNone: true,
  },
  'posts queued for delivery': { files: full((id) => postFile(id, critic)) },
};
for (const [what, { files, record, takesNone }] of Object.entries(fullOutboxes)) {
  test(`a full outbox of ${what} costs a pass a bounded number of record lookups, takes and decisions, and another member's post goes through in it`, async () => {
    const pass = await onePass({ outboxes: { 'run/builder': { uid: UID, files }, 'run/critic': criticsOutbox }, record: record?.(files) });
    const requests = MAX_SERVED_OUTBOX_ENTRIES + 1;
    assert.ok(othersPostRecorded(pass.decisions));
    assert.ok(pass.lookups <= LOOKUPS_PER_REQUEST * requests, `${pass.lookups} lookups`);
    assert.ok(pass.decisions.length <= requests, `${pass.decisions.length} decisions`);
    assert.deepEqual(decideAsks(pass.asks), [`decide ${pass.decisions.length}`]);
    if (takesNone) assert.deepEqual(takesOf(pass.asks, builder), []);
  });
}

test("an outbox holding more entries than the forwarder serves costs a pass no lookup, no take and no decision of its member's, and every other member's requests are decided", async () => {
  const entries = idsOf(MAX_SERVED_OUTBOX_ENTRIES + 1).map((id) => file(requestFileName({ message: id })));
  const overfull = await onePass({ outboxes: { 'run/builder': { uid: UID, entries }, 'run/critic': criticsOutbox } });
  const empty = await onePass({ outboxes: { 'run/builder': { uid: UID, files: [] }, 'run/critic': criticsOutbox } });
  assert.deepEqual(takesOf(overfull.asks, builder), []);
  assert.equal(overfull.lookups, empty.lookups, 'no lookup beyond those of a pass whose member has an empty outbox');
  assert.deepEqual([overfull.decisions.length, othersPostRecorded(overfull.decisions)], [1, true]);
});

test('a member whose outbox has no owner the pass can see is passed over: its outbox is not listed, and every other member\'s requests are decided', async () => {
  const { asks, decisions } = await onePass({ outboxes: { 'run/critic': criticsOutbox } });
  assert.deepEqual(asks.filter((ask) => ask.includes('run/builder')), ['owner run/builder']);
  assert.ok(othersPostRecorded(decisions));
});

test("a member whose outbox is not its own is heard only for the requests whose writer waits on their refusal: its acknowledgements are not taken, its posts are refused, and every other member's requests are decided", async () => {
  const named = grantsFrom({ members: { 'run/builder': { address: ['run/critic'], user: 'alice' }, 'run/critic': { address: ['run/builder'] } } });
  const [post, acknowledged] = idsOf(2);
  const files = [postFile(post, critic), acknowledgementFile(acknowledged, attempt)];
  const { asks, decisions } = await onePass({ outboxes: { 'run/builder': { uid: UID + 1, files }, 'run/critic': criticsOutbox }, given: named, userIds: new Map([['alice', UID]]) });
  assert.deepEqual(takesOf(asks, builder), [`take run/builder ${files[0].name}`]);
  const refused = decisions.filter(({ outcome }) => outcome === 'refused');
  assert.deepEqual(refused.map(({ owner, name }) => [owner.toString(), name]), [['run/builder', files[0].name]]);
  assert.ok(othersPostRecorded(decisions));
});

test('a request whose file the pass cannot take is left out of its decision, and the requests beside it are decided', async () => {
  const [untakable, takable] = idsOf(2).map((id) => postFile(id, critic));
  const { decisions } = await onePass({ outboxes: { 'run/builder': { uid: UID, files: [untakable, takable] }, 'run/critic': criticsOutbox }, untaken: [untakable.name] });
  assert.deepEqual(decisions.map(decidedName), [takable.name, postFile(othersPost, builder).name]);
});

test('the last look takes the requests a pass would take, and decides none', async () => {
  const builders = idsOf(2).map((id) => postFile(id, critic));
  const { asks, result } = await onePass({ outboxes: { 'run/builder': { uid: UID, files: builders }, 'run/critic': criticsOutbox }, walk: requestsTaken });
  assert.deepEqual(decideAsks(asks), []);
  assert.deepEqual(result.map(({ owner, name }) => `${owner} ${name}`), [...builders.map(({ name }) => `run/builder ${name}`), `run/critic ${postFile(othersPost, builder).name}`]);
});

test('a pass records its decisions at the time it is given', async () => {
  const [mine] = idsOf(1);
  for (const at of ['2026-12-08T10:00:00.000Z', '2031-01-02T03:04:05.000Z']) {
    const { decisions } = await onePass({ outboxes: { 'run/builder': { uid: UID, files: [postFile(mine, critic)] }, 'run/critic': criticsOutbox }, at });
    assert.deepEqual(decisions.flatMap(({ records }) => records.map((record) => record.at)), [at, at, at, at], at);
  }
});

test("a pass takes and decides every request of an outbox holding as many as the forwarder serves, in its one decision call", async () => {
  const files = full((id) => postFile(id, critic));
  const { asks, decisions } = await onePass({ outboxes: { 'run/builder': { uid: UID, files }, 'run/critic': criticsOutbox } });
  assert.deepEqual(decideAsks(asks), [`decide ${MAX_SERVED_OUTBOX_ENTRIES + 1}`]);
  assert.deepEqual(decisions.map(decidedName), [...files.map(({ name }) => name), postFile(othersPost, builder).name]);
  assert.ok(decisions.every(({ outcome }) => outcome === 'recorded'));
});

/** A record that answers as one holding nothing, but fails as `error` wherever it is asked about the message `id`. */
const failingAbout = (id, error) => {
  const held = recordOf([]);
  return { ...held, addressed: (asked) => { if (asked.equals(id)) throw error; return held.addressed(asked); } };
};

test("a fault of the board's own met in one request is said, refuses that request as board-failed, and holds up no request beside it", async () => {
  const [first, second, third] = idsOf(3);
  const fault = new RangeError('a kind nobody listed');
  const said = [];
  const { decisions } = await onePass({ outboxes: { 'run/builder': { uid: UID, files: [first, second, third].map((id) => postFile(id, critic)) } }, record: failingAbout(second, fault), sayFault: (at, error) => said.push([at, error]) });
  assert.deepEqual(decisions.map(({ outcome, refusal }) => [outcome, refusal?.code]), [['recorded', undefined], ['refused', 'board-failed'], ['recorded', undefined]]);
  assert.ok(said.length > 0 && said.every(([at, error]) => at === 'a request of run/builder' && error === fault), JSON.stringify(said));
});

test("a failure of the record's own ends the pass, as it is of the board and not of one request", async () => {
  const [id] = idsOf(1);
  const held = new RecordUnavailable(new Error('database is locked'));
  await assert.rejects(onePass({ outboxes: { 'run/builder': { uid: UID, files: [postFile(id, critic)] } }, record: failingAbout(id, held), sayFault: () => {} }), (error) => error === held);
});

test('a request whose member the grants tables no longer name once it is taken waits for a pass that finds what they say of it, and those beside it are decided', async () => {
  const outboxes = { 'run/builder': { uid: UID, files: idsOf(1).map((id) => postFile(id, critic)) }, 'run/critic': criticsOutbox };
  const decided = async (rewritten) => (await onePass({ outboxes, rewritten })).decisions.map(({ outcome }) => outcome);
  assert.deepEqual(await decided(grantsFrom({ members: { 'run/critic': { address: ['run/*'] } } })), ['deferred', 'refused']);
  assert.deepEqual(await decided(grantsFromTables([{ name: 'members.json', text: '{ "members": { "run/bui' }])), ['deferred', 'deferred']);
});

test('a request is judged by the grants tables as they stand once it is taken: a post they came to allow since the pass began is recorded, and one they no longer allow is refused', async () => {
  const [post] = idsOf(1).map((id) => postFile(id, critic));
  const outboxes = { 'run/builder': { uid: UID, files: [post] } };
  const addressingNobody = grantsFrom({ members: { 'run/builder': {}, 'run/critic': {} } });
  const outcomeOf = async (given, rewritten) => (await onePass({ outboxes, given, rewritten })).decisions.map(({ outcome, refusal }) => [outcome, refusal?.code]);
  assert.deepEqual(await outcomeOf(addressingNobody, grants), [['recorded', undefined]]);
  assert.deepEqual(await outcomeOf(grants, addressingNobody), [['refused', 'not-granted']]);
});
