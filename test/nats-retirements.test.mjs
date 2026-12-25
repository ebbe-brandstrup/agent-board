import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { sayingOnce } from '../src/forwarder/faults-said.mjs';
import { settledRetirements } from '../src/forwarder/returning.mjs';
import { awaitedMessages } from '../src/forwarder/undeliverable-pass.mjs';
import { grantsFrom } from '../src/grants.mjs';
import { MemberId } from '../src/member-id.mjs';
import { stepsAfterRequests } from '../src/nats/forwarding.mjs';
import { BUCKETS } from '../src/nats/layout.mjs';
import { keysToWrite, publishedKeys } from '../src/nats/published-keys.mjs';
import { publishedSuccessorOf, retirementsGiven } from '../src/nats/retirements.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { timingOf } from '../src/timing.mjs';
import { virtualClock } from './support/values/clock.mjs';

/** The grants of a lead, an owner and `members`, each retired to whom it names, if anyone. */
const retiring = (members) => grantsFrom({ members: { 'run/lead': {}, owner: {}, ...Object.fromEntries(Object.entries(members).map(([id, retiredTo]) => [id, retiredTo === undefined ? {} : { retiredTo }])) } });
const wrongLastSequence = () => Object.assign(new Error('wrong last sequence'), { code: 10071 });

/** A client of a server whose `retired` bucket holds what `entries` lists, a write refused where its key's last entry is another than it names. */
function clientOf(entries) {
  const lastOf = (key) => entries.findLast(({ subject }) => subject === `$KV.retired.${key}`)?.seq ?? 0;
  const put = (key, text) => { entries.push({ subject: `$KV.retired.${key}`, seq: entries.length + 1, string: () => text }); };
  return {
    put,
    first: async (stream, _, from) => (stream === 'KV_retired' ? entries.find(({ seq }) => seq >= from) ?? null : null),
    bucket: async () => ({ put: async (key, text, { previousSeq }) => {
      if (previousSeq !== lastOf(key)) throw wrongLastSequence();
      put(key, text);
    } }),
  };
}

test('what is published is made equal to the tables', () => {
  const grants = retiring({ 'run/new': 'run/lead', 'run/changed': 'owner', 'run/as-it-was': 'run/lead', 'run/again': 'owner', 'run/undone': undefined, 'run/undone-elsewhere': undefined });
  const held = new Map(Object.entries({ 'run.changed': 'run/lead', 'run.as-it-was': 'run/lead', 'run.again': '', 'run.undone': 'run/lead', 'run.undone-elsewhere': '', 'run.cannot-be-read': undefined })
    .map(([key, text], index) => [key, { text, revision: index + 1 }]));
  assert.deepEqual(keysToWrite(retirementsGiven(grants), held), [
    { key: 'run.new', text: 'run/lead', revision: 0 },
    { key: 'run.changed', text: 'owner', revision: 1 },
    { key: 'run.again', text: 'owner', revision: 3 },
    { key: 'run.undone', text: '', revision: 4 },
    { key: 'run.cannot-be-read', text: '', revision: 6 },
  ]);
});

test('a chain is published under each of its members by its last successor', () => {
  assert.deepEqual([...retirementsGiven(retiring({ 'run/a': 'run/b', 'run/b': 'run/lead' }))], [['run.a', 'run/lead'], ['run.b', 'run/lead']]);
});

test('a forwarder that read what is published before another wrote it leaves what that one wrote, and reads it at its next pass', async () => {
  const entries = [];
  const client = clientOf(entries);
  const reports = [];
  const progressed = async () => { reports.push(entries.length); };
  const published = publishedKeys(BUCKETS.retired);
  const under = (grants) => published.publish(client, retirementsGiven(grants), progressed);
  await published.follow(client, progressed);
  client.put('run.a', 'owner');
  await under(retiring({ 'run/a': 'run/lead' }));
  assert.deepEqual([entries.map((entry) => entry.string()), reports], [['owner'], [1]]);
  await published.follow(client, progressed);
  assert.equal(reports.length, 2, 'progress is reported as an entry is read');
  await under(retiring({ 'run/a': 'owner' }));
  await under(retiring({ 'run/a': undefined }));
  assert.deepEqual(entries.map((entry) => entry.string()), ['owner', '']);
});

test("a fault of the board's own work in publishing is said, and the messages are returned", async () => {
  const [builder, critic] = ['run/builder', 'run/critic'];
  const address = `${critic}.01JDQ0000000000000000000P1.run.builder`;
  const written = [];
  const client = {
    bucket: async () => { throw new RangeError('a kind nobody listed'); },
    list: async () => [{ subject: `$KV.unread.${address}`, seq: 1 }],
    writeOnce: async (subject) => { written.push(subject); return { seq: 1 }; },
    removeKey: async () => {},
    first: async () => null,
    get: async () => null,
    page: async () => [],
  };
  const lines = [];
  const settled = settledRetirements();
  const pass = { grants: retiring({ [builder]: undefined, [critic]: 'run/lead' }), settled, awaited: awaitedMessages(settled), retirements: publishedKeys(BUCKETS.retired), sayFault: sayingOnce((line) => lines.push(line)), progressed: async () => {}, stopped: () => false };
  assert.deepEqual(await stepsAfterRequests(client, pass, timingOf(undefined, virtualClock())), { recorded: 1 });
  assert.deepEqual([lines.map(({ failed }) => failed?.at), written], [['the successors of retired members'], [`board.fact.returned.${address}`]]);
});

test('a successor published for a member is read back, an emptied key and none as no retirement, and one that names no member is refused bad-record', async () => {
  const critic = MemberId.parse('run/critic');
  const heldAs = (text) => ({ get: async (stream, subject) => (stream === 'KV_retired' && subject === '$KV.retired.run.critic' && text !== undefined ? { string: () => text } : null) });
  assert.deepEqual([await publishedSuccessorOf(heldAs('run/lead'), critic), await publishedSuccessorOf(heldAs(''), critic), await publishedSuccessorOf(heldAs(), critic)].map((each) => each && String(each)), ['run/lead', undefined, undefined]);
  await assert.rejects(publishedSuccessorOf(heldAs('no member'), critic), (error) => error instanceof BoardRefusal && error.code === 'bad-record');
});
