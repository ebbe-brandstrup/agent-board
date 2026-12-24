import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { append, recordFor } from '../src/nats/record.mjs';
import { requestsOf } from '../src/nats/request-slots.mjs';
import { isDecided } from '../src/forwarder/decisions.mjs';
import { ASKS, postRequest, requestFileName, serialiseRequest } from '../src/forwarder/requests.mjs';
import { BoardRefusal, isOfOneMessage, ofOneMessage } from '../src/refusal.mjs';
import { storedMessage } from '../src/nats/stored-messages.mjs';
import { SUBJECTS } from '../src/nats/subjects.mjs';
import { unreadOf } from '../src/nats/unread.mjs';
import { newPost, serialiseRecord } from '../src/records.mjs';
import { EMPTY_WAKE_RECORD } from '../src/wake-record.mjs';
import { boundedClock } from './support/values/clock.mjs';
import { systemClock } from '../src/system-clock.mjs';

const critic = MemberId.parse('run/critic');
const builder = MemberId.parse('run/builder');

/** The member's own client over a board that holds the records written to it, by subject, and nothing else. */
function recordingClient() {
  const stored = new Map();
  const client = {
    member: critic,
    writeOnce: async (subject, text) => { stored.set(subject, text); },
    get: async (_, subject) => (stored.has(subject) ? { string: () => stored.get(subject) } : null),
    first: async (_, filter) => [...stored.keys()].filter((subject) => filter.endsWith('>') && subject.startsWith(filter.slice(0, -1))).map((subject) => ({ subject }))[0] ?? null,
    whileOpen: (work) => work,
  };
  return { client, stored, door: requestsOf({ open: async () => client }, boundedClock(), { held: async () => null }) };
}
/** How a look-up reads a record it can read whole, led to each message by the record of its id. */
const READ_WHOLE = { filters: () => assert.fail('every message is found by its id'), sayFault: () => assert.fail('every record is read') };
const readRequestName = () => requestFileName({ message: BoardId.fresh(systemClock), fact: ASKS.read, attempt: BoardId.fresh(systemClock) });

test("a member's slot that cannot be read holds no request under any name, so a post beside it is written and one queued already is found", async () => {
  const unreadable = storedMessage({ get headers() { throw new Error('no name is read'); }, string: () => 'SECRET' });
  const queued = BoardId.fresh(systemClock);
  const slots = new Map([[SUBJECTS.request(critic, 0), unreadable], [SUBJECTS.request(critic, 1), { headers: { get: () => requestFileName({ message: queued }) }, string: () => serialiseRequest(postRequest({ to: builder, text: 'queued' })) }]]);
  const written = [];
  const client = { member: critic, get: async (_, subject) => slots.get(subject) ?? null, writeOnce: async (subject) => { written.push(subject); return {}; }, whileOpen: (work) => work };
  const door = requestsOf({ open: async () => client }, boundedClock(), { held: async () => null });
  const asking = (id) => door.write(requestFileName({ message: id }), postRequest({ to: builder, text: 'asked' }));
  assert.equal((await asking(queued)).existing.text, 'queued');
  assert.equal((await asking(BoardId.fresh(systemClock))).existing, undefined);
  assert.equal(written.length, 1);
});

test('a refusal the forwarder recorded reads back to the member with its code, its reason and whether it is of the one message, and a later pass finds the request refused', async () => {
  const { client, door } = recordingClient();
  for (const refusal of [ofOneMessage(new BoardRefusal('not-granted', 'sent to someone else')), new BoardRefusal('not-granted', 'not a member the grants define')]) {
    const name = readRequestName();
    assert.equal(isDecided(await recordFor(client, { owner: critic, name }, READ_WHOLE), { owner: critic, name }), false);
    await append(client, undefined, { outcome: 'refused', owner: critic, name, refusal });
    const read = await door.refusal(name);
    assert.deepEqual([read.code, read.message, isOfOneMessage(read)], [refusal.code, refusal.message, isOfOneMessage(refusal)]);
    assert.equal(isDecided(await recordFor(client, { owner: critic, name }, READ_WHOLE), { owner: critic, name }), true);
  }
});

test('a recorded refusal that cannot be read answers its member bad-record, as the refusal of the request, and a later pass finds the request refused', async () => {
  const { client, stored, door } = recordingClient();
  for (const text of ['{"code":', '[]', '{"code":"not-granted","why":"no"}', '{"code":"not-granted","why":"no","ofOneMessage":"yes"}']) {
    const name = readRequestName();
    stored.set(SUBJECTS.refused(critic, name), text);
    const read = await door.refusal(name);
    assert.deepEqual([read instanceof BoardRefusal, read.code, isOfOneMessage(read)], [true, 'bad-record', false], text);
    assert.equal(isDecided(await recordFor(client, { owner: critic, name }, READ_WHOLE), { owner: critic, name }), true);
  }
});

test("a message whose records cannot be read is looked up all the same: who it is between where its post is there, and the reason only where the post or the facts are asked for", async () => {
  const id = BoardId.fresh(systemClock);
  const entry = { owner: critic, name: requestFileName({ message: id, fact: ASKS.read, attempt: BoardId.fresh(systemClock) }) };
  const address = { to: critic, id, from: builder };
  const another = { ...address, id: BoardId.fresh(systemClock) };
  const addressText = (of) => SUBJECTS.post(of).slice('board.post.'.length);
  const post = newPost({ id, from: builder, to: critic, text: 'held', verifiedBy: 'credential', at: '2026-12-08T10:00:00.000Z', threadOf: () => undefined });
  const held = { [SUBJECTS.id(id)]: addressText(address), [SUBJECTS.post(address)]: serialiseRecord(post) };
  const { client, stored } = recordingClient();
  const lookedUp = async (records) => {
    const unread = [];
    stored.clear();
    for (const [subject, text] of Object.entries(records)) if (text !== undefined) stored.set(subject, text);
    const record = await recordFor(client, entry, { filters: () => [SUBJECTS.postsTo(critic)], sayFault: (subject, error) => unread.push([subject, error.code]) });
    const { from, to } = record.addressed(id);
    return { record, unread, between: [from?.toString(), to?.toString()] };
  };
  const refusedAsDamaged = (ask, quoted) => assert.throws(ask, (error) => error.code === 'bad-record' && isOfOneMessage(error) && error.message.includes(id.toString()) && !error.message.includes(quoted));
  const intact = await lookedUp(held);
  assert.deepEqual([intact.record.post(id).text, intact.between, intact.unread], ['held', ['run/builder', 'run/critic'], []]);
  for (const damaged of ['SECRET', '{', serialiseRecord(post).replace('run/builder', 'SECRET member')]) {
    const { record, unread, between } = await lookedUp({ ...held, [SUBJECTS.post(address)]: damaged });
    assert.deepEqual([between, unread], [['run/builder', 'run/critic'], [[SUBJECTS.post(address), unread[0]?.[1]]]], damaged);
    refusedAsDamaged(() => record.post(id), 'SECRET');
  }
  const answered = SUBJECTS.fact('answered', address);
  const { record, unread } = await lookedUp({ ...held, [answered]: '{"kind":"SECRET"}' });
  assert.deepEqual([record.post(id).text, unread], ['held', [[answered, 'bad-record']]]);
  assert.ok('answered' in record.facts(id), 'a fact that cannot be read is held all the same');
  refusedAsDamaged(() => record.facts(id).answered, 'SECRET');
  for (const [what, records] of Object.entries({
    'an address that is none': { ...held, [SUBJECTS.id(id)]: 'SECRET' },
    'the address of another message': { ...held, [SUBJECTS.id(id)]: addressText(another), [SUBJECTS.post(another)]: serialiseRecord(post) },
    'an address that holds no post': { ...held, [SUBJECTS.id(id)]: addressText({ ...address, from: critic }) },
  })) {
    const looked = await lookedUp(records);
    assert.deepEqual([looked.between, looked.record.post(id).text, looked.unread], [['run/builder', 'run/critic'], 'held', [[SUBJECTS.id(id), 'bad-record']]], `${what}: the post is found among those the member may read`);
  }
  for (const [what, records] of Object.entries({ 'no post': {}, "another message's post": { [SUBJECTS.post(another)]: serialiseRecord(post) } })) {
    const looked = await lookedUp({ [SUBJECTS.id(id)]: addressText(address), ...records });
    assert.deepEqual([looked.between, looked.unread.length], [[undefined, undefined], 1], what);
    refusedAsDamaged(() => looked.record.post(id), 'SECRET');
  }
});

/** What `unreadOf` asks of a client whose follow has nothing to report. */
function quietClient(clock) {
  return { clock, follow: async () => ({ caughtUp: async () => {}, stop: async () => {} }) };
}

test('a look for an unread message with nothing to find ends at its deadline on the clock, having waited on it', async () => {
  const clock = boundedClock();
  const unread = unreadOf(quietClient(clock), critic, { read: async () => ({ record: EMPTY_WAKE_RECORD }) });
  const started = clock.now();
  assert.equal(await unread.next({ session: 'session' }, started + 4000, []), undefined);
  assert.deepEqual(clock.slept, [4000]);
});
