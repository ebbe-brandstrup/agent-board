import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { addressable, filesOf, grantsFrom, grantsFromTables, mayPost, mayPostAny, mayRead, mayReadInbox, mayRecord, mayShow, memberFields, refuseUnlessDefined, requesters, retiredMembers, stampFor, successorOf, userOf } from '../src/grants.mjs';
import { MemberId } from '../src/member-id.mjs';
import { BoardRefusal } from '../src/refusal.mjs';

const refusedAs = (code) => (error) => error instanceof BoardRefusal && error.code === code;

const table = {
  members: {
    'run/orchestrator': { address: ['run/builder', 'run/critic'], read: ['run/builder', 'run/critic'] },
    'run/builder': { address: ['run/critic', 'run/orchestrator'], read: [] },
    'run/critic': { address: ['run/builder', 'run/orchestrator'], read: ['run/builder'] },
  },
};
const grants = grantsFrom(table);
const id = (text) => MemberId.parse(text);

test('the builder may address the critic', () => {
  assert.equal(mayPost(grants, id('run/builder'), id('run/critic')), true);
});

test("the builder may not read the orchestrator's traffic", () => {
  assert.equal(mayRead(grants, id('run/builder'), id('run/orchestrator')), false);
});

test("the critic may read the builder's traffic and not the orchestrator's", () => {
  assert.equal(mayRead(grants, id('run/critic'), id('run/builder')), true);
  assert.equal(mayRead(grants, id('run/critic'), id('run/orchestrator')), false);
});

test('a member always reads its own traffic', () => {
  assert.equal(mayRead(grants, id('run/builder'), id('run/builder')), true);
});

test('a member may post only to the members it is granted to address', () => {
  const closed = grantsFrom({ members: { 'run/a': { address: [], read: [] }, 'run/b': { address: ['run/a'], read: [] } } });
  assert.equal(mayPost(closed, id('run/a'), id('run/b')), false);
  assert.equal(mayPost(closed, id('run/a'), id('run/a')), false);
  assert.equal(mayPost(closed, id('run/b'), id('run/a')), true);
});

test('a member not in the table may post to nobody and read no one else', () => {
  for (const to of ['run/builder', 'run/critic', 'run/orchestrator', 'run/stranger']) {
    assert.equal(mayPost(grants, id('run/stranger'), id(to)), false, to);
  }
  assert.equal(mayRead(grants, id('run/stranger'), id('run/builder')), false);
});

test('no member may post to a member not in the table', () => {
  assert.equal(mayPost(grants, id('run/orchestrator'), id('run/stranger')), false);
});

test('grants are asked with member id values; text is refused as bad-member', () => {
  assert.throws(() => mayPost(grants, 'run/builder', id('run/critic')), refusedAs('bad-member'));
  assert.throws(() => mayPost(grants, id('run/builder'), 'run/critic'), refusedAs('bad-member'));
  assert.throws(() => mayRead(grants, 'run/critic', id('run/builder')), refusedAs('bad-member'));
  assert.throws(() => mayRead(grants, id('run/critic'), 'run/builder'), refusedAs('bad-member'));
});

test('a member not in the table reads nothing, its own traffic included', () => {
  assert.equal(mayRead(grants, id('run/stranger'), id('run/stranger')), false);
});

test("each member's permissions are listed by its member id's text", () => {
  assert.deepEqual([...grants.members.keys()].sort(), ['run/builder', 'run/critic', 'run/orchestrator']);
  assert.deepEqual(grants.members.get('run/critic'), { mayAddress: new Set(['run/builder', 'run/orchestrator']), mayRead: new Set(['run/builder']), mayRecord: new Set(), mayReadInbox: new Set(), isPoster: true });
});

test('a member may leave out address or read, and is then granted none of it', () => {
  const sparse = grantsFrom({ members: { 'run/a': {}, 'run/b': { address: ['run/a'] } } });
  assert.deepEqual(sparse.members.get('run/a'), { mayAddress: new Set(), mayRead: new Set(), mayRecord: new Set(), mayReadInbox: new Set(), isPoster: false });
  assert.equal(mayPost(sparse, id('run/b'), id('run/a')), true);
});

test('a grant naming a member no table defines grants nothing, is reported against its table, and leaves the rest of its table in force', () => {
  const dangling = grantsFromTables([{ name: 'team.json', text: JSON.stringify({ members: { 'run/a': { address: ['run/ghost', 'run/b'], read: ['run/ghost'] }, 'run/b': {} } }) }]);
  assert.equal(mayPost(dangling, id('run/a'), id('run/ghost')), false);
  assert.equal(mayRead(dangling, id('run/a'), id('run/ghost')), false);
  assert.equal(mayPost(dangling, id('run/a'), id('run/b')), true);
  assert.deepEqual(dangling.faults.map(({ table, why }) => [table, why]), [
    ['team.json', 'the address grants of run/a in team.json name run/ghost, which no grants table defines, so that grant grants nothing'],
    ['team.json', 'the read grants of run/a in team.json name run/ghost, which no grants table defines, so that grant grants nothing'],
  ]);
});

const malformed = {
  'a table that is not an object': null,
  'a table whose members are a list': { members: [] },
  'a member entry that is not an object': { members: { 'run/a': ['run/a'] } },
  'a table without members': {},
  'a table with an unknown key': { members: {}, groups: {} },
  'a member id that is not one': { members: { 'run.a': {} } },
  'a member entry with an unknown key': { members: { 'run/a': { write: [] } } },
  'a grant list that is not a list': { members: { 'run/a': { address: 'run/a' } } },
  'a grant id that is not one': { members: { 'run/a': { address: ['run a'] } } },
  'a prefix in read': { members: { 'run/a': { read: ['run/*'] } } },
  'a prefix in record': { members: { 'run/a': { record: ['run/*'] } } },
  'a prefix in inbox': { members: { 'run/a': { inbox: ['run/*'] } } },
  'a prefix with nothing before its star': { members: { 'run/a': { address: ['*'] } } },
  'a project that is empty': { members: { 'run/a': { project: '' } } },
  'an effort of two lines': { members: { 'run/a': { effort: 'a\nb' } } },
  'a role that is a number': { members: { 'run/a': { role: 7 } } },
  'a files folder that is a path alone': { members: { 'run/a': { files: '/inbox' } } },
  'a files folder that is not an absolute path': { members: { 'run/a': { files: { at: 'inbox' } } } },
  'a files folder seen at a path that is not absolute': { members: { 'run/a': { files: { at: '/inbox', seen: 'inbox' } } } },
  'a files folder that only says where it is seen': { members: { 'run/a': { files: { seen: '/inbox' } } } },
};

const team = { name: 'team.json', text: JSON.stringify({ members: { 'run/builder': { address: ['run/critic'] }, 'run/critic': { address: ['run/builder'] } } }) };

for (const [name, broken] of Object.entries(malformed)) {
  test(`${name} is refused whole, grants nothing, and is reported by its name, while every other table stays in force`, () => {
    const grants = grantsFromTables([team, { name: 'broken.json', text: JSON.stringify(broken) }]);
    assert.equal(mayPost(grants, id('run/builder'), id('run/critic')), true);
    assert.equal(mayPost(grants, id('run/a'), id('run/a')), false);
    assert.equal(grants.faults.length, 1);
    assert.equal(grants.faults[0].table, 'broken.json');
    assert.match(grants.faults[0].why, /^the board refused the grants table broken\.json, so it grants nothing: /);
  });
}

test('a refused table says why in its own words', () => {
  const { faults } = grantsFromTables([{ name: 'broken.json', text: JSON.stringify({ members: { 'run/a': { address: ['run a'] } } }) }]);
  assert.match(faults[0].why, /"run a" is not a member id/);
  const { faults: notJson } = grantsFromTables([{ name: 'cut.json', text: '{ "members": ' }]);
  assert.match(notJson[0].why, /^the board refused the grants table cut\.json, so it grants nothing: it is not JSON: /);
});

test("a member of a refused table is refused as not-granted with a reason naming that table, and so is any member where a refused table's members cannot be read", () => {
  const lead = { name: 'lead.json', text: JSON.stringify({ members: { 'run/lead': { address: ['run/builder'], write: [] } } }) };
  const grants = grantsFromTables([team, lead]);
  assert.throws(() => refuseUnlessDefined(grants, id('run/lead')), (error) => refusedAs('not-granted')(error) && /lead\.json/.test(error.message));
  assert.throws(() => refuseUnlessDefined(grants, id('run/stranger')), (error) => refusedAs('not-granted')(error) && !/lead\.json/.test(error.message));
  refuseUnlessDefined(grants, id('run/builder'));
  const unreadable = grantsFromTables([team, { name: 'cut.json', text: '{' }]);
  assert.throws(() => refuseUnlessDefined(unreadable, id('run/stranger')), (error) => refusedAs('not-granted')(error) && /cut\.json/.test(error.message));
});

test("the members whose requests a forwarder decides are those the grants define and those a refused table names, so the latter's requests are refused with its reason", () => {
  const lead = { name: 'lead.json', text: JSON.stringify({ members: { 'run/lead': { write: [] } } }) };
  assert.deepEqual(requesters(grantsFromTables([team, lead])).map(String).sort(), ['run/builder', 'run/critic', 'run/lead']);
});

test('the grants of several tables are their union', () => {
  const grants = grantsFromTables([
    { name: 'a.json', text: JSON.stringify({ members: { 'run/builder': { address: ['run/critic'] }, 'run/critic': {} } }) },
    { name: 'b.json', text: JSON.stringify({ members: { 'run/critic': { address: ['run/builder'] }, 'other/lead': { address: ['run/critic'] } } }) },
  ]);
  const [builder, critic, lead] = ['run/builder', 'run/critic', 'other/lead'].map((each) => MemberId.parse(each));
  assert.equal(mayPost(grants, builder, critic), true);
  assert.equal(mayPost(grants, critic, builder), true);
  assert.equal(mayPost(grants, lead, critic), true);
  assert.equal(mayPost(grants, lead, builder), false);
  assert.deepEqual(grants.faults, []);
});

test('a union with no tables grants nothing and reports nothing', () => {
  const none = grantsFromTables([]);
  assert.equal(mayPost(none, id('run/builder'), id('run/critic')), false);
  assert.deepEqual(none.faults, []);
});

test('a member granted something in one table and redefined in another keeps the grants of both', () => {
  const united = grantsFromTables([
    { name: 'a.json', text: JSON.stringify({ members: { 'run/builder': { address: ['run/critic'], read: ['run/critic'] }, 'run/critic': {}, 'run/lead': {} } }) },
    { name: 'b.json', text: JSON.stringify({ members: { 'run/builder': { address: ['run/lead'] }, 'run/lead': {} } }) },
  ]);
  const [builder, critic, lead] = ['run/builder', 'run/critic', 'run/lead'].map((each) => MemberId.parse(each));
  assert.equal(mayPost(united, builder, critic), true);
  assert.equal(mayPost(united, builder, lead), true);
  assert.equal(mayRead(united, builder, critic), true);
});

test("a member's entry may name the operating-system user it runs as, and an entry without one names none", () => {
  const named = grantsFrom({ members: { 'run/a': { user: 'alice' }, 'run/b': { address: ['run/a'] } } });
  assert.equal(userOf(named, MemberId.parse('run/a')), 'alice');
  assert.equal(userOf(named, MemberId.parse('run/b')), undefined);
  assert.equal(userOf(named, MemberId.parse('run/stranger')), undefined);
});

for (const user of ['', 7, ['alice']]) {
  test(`a table giving a user that is not non-empty text is refused whole: ${JSON.stringify(user)}`, () => {
    const grants = grantsFrom({ members: { 'run/a': { user } } });
    assert.equal(grants.members.size, 0);
    assert.match(grants.faults[0].why, /user must be non-empty text/);
  });
}

test('a member two tables give different users is left without grants, reported against both tables, and the same user twice is taken', () => {
  const a = { name: 'a.json', text: JSON.stringify({ members: { 'run/a': { user: 'alice' }, 'run/b': { address: ['run/a'] } } }) };
  const conflicting = grantsFromTables([a, { name: 'c.json', text: JSON.stringify({ members: { 'run/a': { user: 'bob' } } }) }]);
  assert.throws(() => refuseUnlessDefined(conflicting, id('run/a')), (error) => refusedAs('not-granted')(error) && /a\.json/.test(error.message) && /c\.json/.test(error.message) && /alice/.test(error.message) && /bob/.test(error.message));
  assert.equal(mayPost(conflicting, id('run/b'), id('run/a')), false);
  refuseUnlessDefined(conflicting, id('run/b'));
  assert.equal(userOf(grantsFromTables([a, { name: 'd.json', text: JSON.stringify({ members: { 'run/a': {} } }) }, { ...a, name: 'e.json' }]), MemberId.parse('run/a')), 'alice');
});

test('a message is shown to its recipient, its sender and a reader granted its sender’s traffic, and to no one else', () => {
  const message = { from: id('run/builder'), to: id('run/orchestrator') };
  assert.deepEqual(['run/orchestrator', 'run/builder', 'run/critic'].map((reader) => mayShow(grants, id(reader), message)), [true, true, true]);
  const between = { from: id('run/critic'), to: id('run/builder') };
  assert.equal(mayShow(grants, id('run/orchestrator'), between), true);
  assert.equal(mayShow(grants, id('run/builder'), { from: id('run/orchestrator'), to: id('run/critic') }), false);
  assert.equal(mayShow(grants, id('run/stranger'), message), false);
});

test('a member granted to address anyone may post, and one granted only to read, or not defined, may not', () => {
  const grants = grantsFrom({ members: { 'run/builder': { address: ['run/recorder'] }, 'run/recorder': { read: ['run/builder'] } } });
  const [builder, recorder, stranger] = ['run/builder', 'run/recorder', 'run/stranger'].map((id) => MemberId.parse(id));
  assert.deepEqual([mayPostAny(grants, builder), mayPostAny(grants, recorder), mayPostAny(grants, stranger)], [true, false, false]);
});

test('a member granted a prefix that covers no member yet may post, so it is never taken for one that only reads', () => {
  const grants = grantsFrom({ members: { owner: { address: ['run/*'] } } });
  assert.equal(mayPostAny(grants, id('owner')), true);
});

test('A36: a member granted a prefix may address every defined member under it, at any depth, and none outside it', () => {
  const grants = grantsFrom({ members: { owner: { address: ['run/*'] }, run: {}, 'run/a': {}, 'run/a/b': {}, 'runs/a': {} } });
  const addressed = ['run/a', 'run/a/b', 'run', 'runs/a', 'run/ghost'].map((to) => mayPost(grants, id('owner'), id(to)));
  assert.deepEqual(addressed, [true, true, false, false, false]);
  assert.deepEqual(grants.faults, []);
});

test('A36: a prefix grants to a member another table defines, and one that covers no member yet is no fault', () => {
  const owner = { name: 'owner.json', text: JSON.stringify({ members: { owner: { address: ['run/*'] } } }) };
  assert.deepEqual(grantsFromTables([owner]).faults, []);
  const later = grantsFromTables([owner, { name: 'run.json', text: JSON.stringify({ members: { 'run/new': {} } }) }]);
  assert.equal(mayPost(later, id('owner'), id('run/new')), true);
});

test('A37: a member may record only for the members its record grants name, and only where it is defined itself', () => {
  const grants = grantsFrom({ members: { owner: { address: ['run/a'] }, 'run/a': { address: ['owner'], record: ['owner'] }, 'run/b': { address: ['owner'] } } });
  assert.deepEqual([['run/a', 'owner'], ['run/a', 'run/b'], ['run/a', 'run/a'], ['run/b', 'owner'], ['run/stranger', 'owner']].map(([recorder, from]) => mayRecord(grants, id(recorder), id(from))), [true, false, false, false, false]);
  assert.throws(() => mayRecord(grants, id('run/a'), 'owner'), refusedAs('bad-member'));
});

test('a record grant naming a member no table defines grants nothing and is reported', () => {
  const grants = grantsFrom({ members: { 'run/a': { record: ['owner'] } } }, 'team.json');
  assert.equal(mayRecord(grants, id('run/a'), id('owner')), false);
  assert.deepEqual(grants.faults.map(({ why }) => why), ['the record grants of run/a in team.json name owner, which no grants table defines, so that grant grants nothing']);
});

const who = { project: 'agent-board', effort: 'owner-threads', role: 'builder' };

test("A45: a member's entry says its project, effort and role, each of them optional, and a member not defined has none", () => {
  const grants = grantsFrom({ members: { 'run/a': who, 'run/b': { project: 'agent-board' }, owner: { user: 'alice' } } });
  assert.deepEqual(['run/a', 'run/b', 'owner', 'run/stranger'].map((member) => memberFields(grants, id(member))), [who, { project: 'agent-board' }, {}, {}]);
});

test('a files folder is where its senders reach it, and is seen there too unless the entry says otherwise', () => {
  const grants = grantsFrom({ members: { 'run/a': { files: { at: '/host/inbox', seen: '/inbox' } }, 'run/b': { files: { at: '/host/inbox' } }, 'run/c': {} } });
  assert.deepEqual(['run/a', 'run/b', 'run/c', 'run/stranger'].map((member) => filesOf(grants, id(member))), [{ at: '/host/inbox', seen: '/inbox' }, { at: '/host/inbox', seen: '/host/inbox' }, undefined, undefined]);
});

const differing = { project: ['x', 'y'], effort: ['x', 'y'], role: ['x', 'y'], files: [{ at: '/x' }, { at: '/y' }] };
for (const [field, [one, other]] of Object.entries(differing)) {
  test(`A45: two tables giving a member a different ${field} define it in neither, and the fault names both`, () => {
    const tables = [{ name: 'a.json', text: JSON.stringify({ members: { 'run/a': { [field]: one }, 'run/b': { address: ['run/a'] } } }) }, { name: 'b.json', text: JSON.stringify({ members: { 'run/a': { [field]: other } } }) }];
    const grants = grantsFromTables(tables);
    assert.equal(mayPost(grants, id('run/b'), id('run/a')), false);
    assert.throws(() => refuseUnlessDefined(grants, id('run/a')), (error) => refusedAs('not-granted')(error) && ['a.json', 'b.json', field].every((named) => error.message.includes(named)));
    assert.equal(grantsFromTables([tables[0], { ...tables[0], name: 'c.json' }]).members.has('run/a'), true);
  });
}

test('the entries of one member in several tables give it the fields of each', () => {
  const grants = grantsFromTables([{ name: 'a.json', text: JSON.stringify({ members: { 'run/a': { project: 'p' } } }) }, { name: 'b.json', text: JSON.stringify({ members: { 'run/a': { effort: 'e' } } }) }]);
  assert.deepEqual(memberFields(grants, id('run/a')), { project: 'p', effort: 'e' });
});

test('A45: a post is stamped from its sender, and from its recipient where its sender has no project or effort', () => {
  const grants = grantsFrom({ members: { owner: { role: 'owner' }, 'run/a': who, 'run/lead': { project: 'other' }, 'run/late': { effort: 'late' } } });
  const stamp = (from, to) => stampFor(grants, id(from), id(to));
  assert.deepEqual(stamp('run/a', 'owner'), { project: 'agent-board', effort: 'owner-threads' });
  assert.deepEqual(stamp('owner', 'run/a'), { project: 'agent-board', effort: 'owner-threads' });
  assert.deepEqual(stamp('run/lead', 'run/a'), { project: 'other' });
  assert.deepEqual(stamp('run/late', 'run/a'), { effort: 'late' });
  assert.deepEqual(stamp('owner', 'owner'), {});
});

test('A45: addressable lists defined members alone, in id order, those a prefix covers among them', () => {
  const grants = grantsFrom({ members: { owner: { address: ['run/*', 'lead', 'ghost'] }, 'run/b': {}, 'run/a': { address: ['owner'] }, lead: {}, other: {} } });
  assert.deepEqual(addressable(grants, id('owner')).map(String), ['lead', 'run/a', 'run/b']);
  assert.deepEqual(addressable(grants, id('run/b')), []);
  assert.deepEqual(addressable(grants, id('run/stranger')), []);
});

/** A table of a name, defining the members given. */
const tableOf = (name, members) => ({ name, text: JSON.stringify({ members }) });
/** Each retired member and its successor, as text. */
const retiredIn = (grants) => retiredMembers(grants).map(({ member, successor }) => [member.toString(), successor.toString()]);

test('A50 a retired member is listed with its last successor, and one that is not retired or not defined has none', () => {
  const grants = grantsFrom({ members: { 'run/a': { retiredTo: 'run/b' }, 'run/b': { retiredTo: 'run/lead' }, 'run/lead': {} } });
  assert.deepEqual(retiredIn(grants), [['run/a', 'run/lead'], ['run/b', 'run/lead']]);
  assert.deepEqual(['run/a', 'run/b', 'run/lead', 'run/stranger'].map((member) => successorOf(grants, id(member))?.toString()), ['run/lead', 'run/lead', undefined, undefined]);
  assert.throws(() => successorOf(grants, 'run/a'), refusedAs('bad-member'));
});

test("A50 a faulty retirement leaves the member's address, read and inbox as they were", () => {
  const lists = { address: ['run/b'], read: ['run/b'], inbox: ['run/b'] };
  const [faulty, before] = [{ ...lists, retiredTo: 'run/ghost' }, lists].map((entry) => grantsFrom({ members: { 'run/a': entry, 'run/b': {} } }));
  assert.deepEqual(faulty.members, before.members);
  assert.deepEqual(['run/a', 'run/b'].map((member) => mayPost(faulty, id('run/a'), id(member))), [false, true]);
  assert.deepEqual(retiredIn(faulty), []);
  assert.equal(faulty.faults.length, 1);
  assert.match(faulty.faults[0].why, /run\/ghost/);
});

test('a member several tables define has the union of its inbox lists', () => {
  const grants = grantsFromTables([tableOf('a.json', { 'run/lead': { inbox: ['run/a'] }, 'run/a': {} }), tableOf('b.json', { 'run/lead': { inbox: ['run/b'] }, 'run/b': {}, 'run/c': {} })]);
  assert.deepEqual(['run/a', 'run/b', 'run/c'].map((whose) => mayReadInbox(grants, id('run/lead'), id(whose))), [true, true, false]);
});

test('an inbox grant naming a member no table defines is a fault', () => {
  const grants = grantsFrom({ members: { 'run/lead': { inbox: ['run/ghost'] } } }, 'team.json');
  assert.equal(mayReadInbox(grants, id('run/lead'), id('run/ghost')), false);
  assert.deepEqual(grants.faults.map(({ why }) => why), ['the inbox grants of run/lead in team.json name run/ghost, which no grants table defines, so that grant grants nothing']);
});

test('A56 a member reads its own inbox without a grant, another\'s only under one, and an undefined member reads none', () => {
  const grants = grantsFrom({ members: { 'run/lead': { inbox: ['run/a'] }, 'run/a': { read: ['run/lead'] } } });
  const asked = [['run/a', 'run/a'], ['run/lead', 'run/a'], ['run/a', 'run/lead'], ['run/stranger', 'run/stranger'], ['run/stranger', 'run/a']];
  assert.deepEqual(asked.map(([reader, whose]) => mayReadInbox(grants, id(reader), id(whose))), [true, true, false, false, false]);
  assert.throws(() => mayReadInbox(grants, 'run/a', id('run/a')), refusedAs('bad-member'));
  assert.throws(() => mayReadInbox(grants, id('run/a'), 'run/a'), refusedAs('bad-member'));
});

for (const retiredTo of ['run lead', 'run/*']) {
  test(`a retiredTo that is not a member id refuses its table: ${JSON.stringify(retiredTo)}`, () => {
    const grants = grantsFromTables([team, tableOf('broken.json', { 'run/a': { retiredTo } })]);
    assert.deepEqual([...grants.members.keys()], ['run/builder', 'run/critic']);
    assert.deepEqual(grants.faults.map(({ table, members }) => [table, members]), [['broken.json', ['run/a']]]);
  });
}

test('A50 a member whose tables give it different users is not retired', () => {
  const grants = grantsFromTables([tableOf('a.json', { 'run/a': { user: 'alice', retiredTo: 'run/lead' }, 'run/lead': {} }), tableOf('b.json', { 'run/a': { user: 'bob' } })]);
  assert.deepEqual(retiredIn(grants), []);
  assert.deepEqual(grants.faults.map(({ members }) => members), [['run/a']]);
});

test("A50 a table refused whole states no retirement, and another's stands", () => {
  const grants = grantsFromTables([tableOf('a.json', { 'run/a': { retiredTo: 'run/b' }, 'run/b': {}, 'run/lead': {} }), tableOf('broken.json', { 'run/b': { retiredTo: 'run/lead', write: [] } })]);
  assert.deepEqual(retiredIn(grants), [['run/a', 'run/b']]);
  assert.deepEqual(grants.faults.map(({ table }) => table), ['broken.json']);
});

test('A50 a chain is followed across tables, and a fault in a later table names that one', () => {
  const grants = grantsFromTables([tableOf('a.json', { 'run/a': { retiredTo: 'run/b' }, 'run/b': {}, 'run/lead': {} }), tableOf('b.json', { 'run/b': { retiredTo: 'run/lead' }, 'run/c': { retiredTo: 'run/ghost' } })]);
  assert.deepEqual(retiredIn(grants), [['run/a', 'run/lead'], ['run/b', 'run/lead']]);
  assert.deepEqual(grants.faults.map(({ table }) => table), ['b.json']);
});
