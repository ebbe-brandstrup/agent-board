import { test } from 'node:test';
import assert from 'node:assert/strict';
import { grantsFrom, mayPost, mayRead } from '../src/grants.mjs';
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
  assert.deepEqual([...grants.keys()].sort(), ['run/builder', 'run/critic', 'run/orchestrator']);
  assert.deepEqual(grants.get('run/critic'), { mayAddress: new Set(['run/builder', 'run/orchestrator']), mayRead: new Set(['run/builder']) });
});

test('a member may leave out address or read, and is then granted none of it', () => {
  const sparse = grantsFrom({ members: { 'run/a': {}, 'run/b': { address: ['run/a'] } } });
  assert.deepEqual(sparse.get('run/a'), { mayAddress: new Set(), mayRead: new Set() });
  assert.equal(mayPost(sparse, id('run/b'), id('run/a')), true);
});

test('a table naming a member it does not define is refused as bad-grants', () => {
  assert.throws(() => grantsFrom({ members: { 'run/a': { address: ['run/ghost'], read: [] } } }), refusedAs('bad-grants'));
  assert.throws(() => grantsFrom({ members: { 'run/a': { address: [], read: ['run/ghost'] } } }), refusedAs('bad-grants'));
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
};

test('a grant id that is not one is refused as bad-grants, saying why it is not a member id', () => {
  assert.throws(
    () => grantsFrom({ members: { 'run/a': { address: ['run a'] } } }),
    (error) => refusedAs('bad-grants')(error) && /"run a" is not a member id/.test(error.message),
  );
});

for (const [name, broken] of Object.entries(malformed)) {
  test(`${name} is refused as bad-grants`, () => {
    assert.throws(() => grantsFrom(broken), refusedAs('bad-grants'));
  });
}
