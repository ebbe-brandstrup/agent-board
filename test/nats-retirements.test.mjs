import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { grantsFrom } from '../src/grants.mjs';
import { MemberId } from '../src/member-id.mjs';
import { BUCKETS } from '../src/nats/layout.mjs';
import { keysToWrite, publishedKeys } from '../src/nats/published-keys.mjs';
import { publishedSuccessorOf, retirementsGiven } from '../src/nats/retirements.mjs';
import { BoardRefusal } from '../src/refusal.mjs';

/** The grants of a lead, an owner and `members`, each retired to whom it names, if anyone. */
const retiring = (members) => grantsFrom({ members: { 'run/lead': {}, owner: {}, ...Object.fromEntries(Object.entries(members).map(([id, retiredTo]) => [id, retiredTo === undefined ? {} : { retiredTo }])) } });
const wrongLastSequence = () => Object.assign(new Error('wrong last sequence'), { code: 10071 });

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

test('a text is written on the revision read of its key, one refused as another forwarder wrote first is left to that one, and the next is written on what that one wrote', async () => {
  const written = [];
  const added = [];
  const progress = { reports: 0 };
  const client = {
    first: async (stream, filter, from) => added.find(({ seq }) => seq >= from) ?? null,
    bucket: async () => ({ put: async (key, text, { previousSeq }) => {
      written.push([key, text, previousSeq]);
      if (previousSeq === 0) throw wrongLastSequence();
    } }),
  };
  const progressed = async () => { progress.reports += 1; };
  const published = publishedKeys(BUCKETS.retired);
  const under = (grants) => published.publish(client, retirementsGiven(grants), progressed);
  await published.follow(client, progressed);
  await under(retiring({ 'run/a': 'run/lead' }));
  assert.deepEqual([written, progress.reports], [[['run.a', 'run/lead', 0]], 1]);
  added.push({ subject: '$KV.retired.run.a', seq: 7, string: () => 'owner' });
  await published.follow(client, progressed);
  assert.equal(progress.reports, 2, 'progress is reported as an entry is read');
  await under(retiring({ 'run/a': 'owner' }));
  await under(retiring({ 'run/a': undefined }));
  assert.deepEqual(written.slice(1), [['run.a', '', 7]]);
});

test('a successor published for a member is read back, an emptied key and none as no retirement, and one that names no member is refused bad-record', async () => {
  const critic = MemberId.parse('run/critic');
  const heldAs = (text) => ({ get: async (stream, subject) => (stream === 'KV_retired' && subject === '$KV.retired.run.critic' && text !== undefined ? { string: () => text } : null) });
  assert.deepEqual([await publishedSuccessorOf(heldAs('run/lead'), critic), await publishedSuccessorOf(heldAs(''), critic), await publishedSuccessorOf(heldAs(), critic)].map((each) => each && String(each)), ['run/lead', undefined, undefined]);
  await assert.rejects(publishedSuccessorOf(heldAs('no member'), critic), (error) => error instanceof BoardRefusal && error.code === 'bad-record');
});
