import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { grantsFrom, grantsFromTables } from '../src/grants.mjs';
import { MemberId } from '../src/member-id.mjs';
import { memberListOf, parseMemberList, serialiseMemberList, statesSaid, withStates } from '../src/member-list.mjs';
import { listsGiven } from '../src/nats/member-lists.mjs';
import { keysToWrite } from '../src/nats/published-keys.mjs';
import { meaningOfState } from '../src/records.mjs';
import { BoardRefusal } from '../src/refusal.mjs';

const owner = MemberId.parse('owner');
const refusedAs = (code) => (error) => error instanceof BoardRefusal && error.code === code;
const plain = (list) => JSON.parse(JSON.stringify(list));

test('A45: a member is listed whom it may address and nobody else, each with the fields and files folder its entry gives, one with none included', () => {
  const grants = grantsFrom({ members: {
    owner: { address: ['run/*', 'lead'] },
    lead: { role: 'coordinator' },
    'run/b': {},
    'run/a': { address: ['owner'], project: 'agent-board', effort: 'threads', role: 'builder', files: { at: '/in/a', seen: '/seen/a' }, user: 'somebody' },
    other: { project: 'elsewhere' },
  } });
  assert.deepEqual(plain(memberListOf(grants, owner)), [
    { id: 'lead', role: 'coordinator' },
    { id: 'run/a', project: 'agent-board', effort: 'threads', role: 'builder', files: { at: '/in/a', seen: '/seen/a' } },
    { id: 'run/b' },
  ]);
  assert.deepEqual(plain(memberListOf(grants, MemberId.parse('run/b'))), []);
});

test("a member whose messages the reader may record is listed as recorded, so a session's door learns who types to it", () => {
  const grants = grantsFrom({ members: { 'run/a': { address: ['owner', 'run/b'], record: ['owner'] }, owner: {}, 'run/b': {} } });
  const list = memberListOf(grants, MemberId.parse('run/a'));
  assert.deepEqual(plain(list), [{ id: 'owner', recorded: true }, { id: 'run/b' }]);
  assert.deepEqual(parseMemberList(serialiseMemberList(list)), list);
});

test('a member its own prefix covers is listed among those it may address', () => {
  const grants = grantsFrom({ members: { 'run/lead': { address: ['run/*'] }, 'run/a': {} } });
  assert.deepEqual(plain(memberListOf(grants, MemberId.parse('run/lead'))), [{ id: 'run/a' }, { id: 'run/lead' }]);
});

test('A45: a member two tables give different fields is listed for nobody, and listing for it is refused with what the tables disagree on', () => {
  const grants = grantsFromTables([
    { name: 'one.json', text: JSON.stringify({ members: { owner: { address: ['run/*'] }, 'run/a': { effort: 'threads' } } }) },
    { name: 'two.json', text: JSON.stringify({ members: { 'run/a': { effort: 'inbox' } } }) },
  ]);
  assert.deepEqual(plain(memberListOf(grants, owner)), []);
  assert.throws(() => memberListOf(grants, MemberId.parse('run/a')), (error) => refusedAs('not-granted')(error) && /contradict each other on the effort of run\/a/.test(error.message));
});

test('a stored list reads back as it was written, and anything else is refused bad-record', () => {
  const grants = grantsFrom({ members: { owner: { address: ['run/*'] }, 'run/a': { project: 'agent-board', files: { at: '/in/a' } }, 'run/b': {} } });
  const list = memberListOf(grants, owner);
  assert.equal(serialiseMemberList(list), '{"members":[{"id":"run/a","project":"agent-board","files":{"at":"/in/a","seen":"/in/a"}},{"id":"run/b"}]}');
  assert.deepEqual(parseMemberList(serialiseMemberList(list)), list);
  for (const text of ['', '[]', '{"members":[{"id":"no member"}]}', '{"members":[{"project":"x"}]}', '{"members":[{"id":"run/a","files":{"at":"in"}}]}', '{"members":[{"id":"run/a","seen":1}]}']) assert.throws(() => parseMemberList(text), refusedAs('bad-record'), text);
});

test("each listed member is given its state and since when, which is left out where it is unknown, and each state among them is explained once", async () => {
  const list = parseMemberList('{"members":[{"id":"run/a","role":"builder"},{"id":"run/b"},{"id":"run/c"}]}');
  const states = { 'run/a': { state: 'working', since: '2026-12-08T10:00:00.000Z', means: 'not given here' }, 'run/b': { state: 'offline', means: '' }, 'run/c': { state: 'offline', means: '' } };
  const listed = await withStates(list, { memberState: async (member) => states[member], successorOf: async () => undefined });
  assert.deepEqual(plain(listed), [{ id: 'run/a', role: 'builder', state: 'working', since: '2026-12-08T10:00:00.000Z' }, { id: 'run/b', state: 'offline' }, { id: 'run/c', state: 'offline' }]);
  assert.deepEqual(statesSaid(listed), { working: meaningOfState('working'), offline: meaningOfState('offline') });
});

test('A55 a retired member is listed with its successor, and what its state means is not said for it', async () => {
  const list = parseMemberList('{"members":[{"id":"run/a"},{"id":"run/b"},{"id":"run/c"}]}');
  const states = { 'run/a': { state: 'working' }, 'run/b': { state: 'deaf' }, 'run/c': { state: 'offline' } };
  const successors = { 'run/a': MemberId.parse('run/b'), 'run/c': owner };
  const listed = await withStates(list, { memberState: async (member) => states[member], successorOf: async (member) => successors[member] });
  assert.deepEqual(plain(listed), [{ id: 'run/a', state: 'working', retiredTo: 'run/b' }, { id: 'run/b', state: 'deaf' }, { id: 'run/c', state: 'offline', retiredTo: 'owner' }]);
  const { retired, ...others } = statesSaid(listed);
  assert.deepEqual(others, { deaf: meaningOfState('deaf') });
  assert.match(retired, /`retiredTo` is retired: a message posted to it is refused.*; the successor in `retiredTo` takes the place of that member: any other member writes to the successor in `retiredTo` instead, which takes a grant to address it\.$/);
});

test("the lists the forwarder writes are those that differ from what is held, each on the revision it was read at, with an empty one for a member the grants no longer define", () => {
  const grants = grantsFrom({ members: { owner: { address: ['run/*'] }, 'run/a': {}, 'run/b': { address: ['owner'] } } });
  const held = new Map([
    ['owner', { text: '{"members":[{"id":"run/a"}]}', revision: 4 }],
    ['run.a', { text: '{"members":[]}', revision: 5 }],
    ['run.gone', { text: '{"members":[{"id":"owner"}]}', revision: 6 }],
    ['run.gone.before', { text: '', revision: 7 }],
  ]);
  assert.deepEqual(keysToWrite(listsGiven(grants), held), [
    { key: 'owner', text: '{"members":[{"id":"run/a"},{"id":"run/b"}]}', revision: 4 },
    { key: 'run.b', text: '{"members":[{"id":"owner"}]}', revision: 0 },
    { key: 'run.gone', text: '', revision: 6 },
  ]);
});
