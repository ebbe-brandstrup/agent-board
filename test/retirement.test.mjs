import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { MemberId } from '../src/member-id.mjs';
import { retirementsOf, whereToWriteInstead } from '../src/retirement.mjs';

/** Each retirement written `<member> <successor>`, as one table states them. */
const statedIn = (table, ...pairs) => pairs.map((pair) => {
  const [member, successor] = pair.split(' ');
  return { table, member, successor };
});
/** The retirements of what the tables state, over `a`, `b` and `c` defined, the successors as a plain object. */
const retirementsAmong = (...stated) => {
  const { successors, faults } = retirementsOf(stated.flat(), new Set(['a', 'b', 'c']));
  return { successors: Object.fromEntries(successors), faults };
};
/** Whom each fault says is not retired, in order; a fault that leaves anyone without grants fails the case. */
const notRetired = (faults) => faults.map(({ why, members }) => {
  assert.deepEqual(members, []);
  return /, so (\S+) is not retired and its other grants stand$/.exec(why)?.[1];
}).sort();

test('A50 a member is retired to the successor its entry names, and a chain to the last one', () => {
  assert.deepEqual(retirementsAmong(statedIn('one.json', 'a b', 'b c')), { successors: { a: 'c', b: 'c' }, faults: [] });
});

test('A50 a successor no table defines retires nobody whose chain meets it', () => {
  const { successors, faults } = retirementsAmong(statedIn('one.json', 'a b'), statedIn('two.json', 'b x'));
  assert.deepEqual(successors, {});
  assert.deepEqual(faults, [
    { table: 'one.json', why: 'one.json names b as the successor of a, and two.json names x as the successor of b, but the grants do not define x, so a is not retired and its other grants stand', members: [] },
    { table: 'two.json', why: 'two.json names x as the successor of b, but the grants do not define x, so b is not retired and its other grants stand', members: [] },
  ]);
});

test('A50 a chain that comes back to itself retires nobody on it or leading to it', () => {
  const pair = retirementsAmong(statedIn('one.json', 'a b', 'b a', 'c a'));
  assert.deepEqual(pair.successors, {});
  assert.deepEqual(notRetired(pair.faults), ['a', 'b', 'c']);
  const alone = retirementsAmong(statedIn('one.json', 'a a'));
  assert.deepEqual(alone.successors, {});
  assert.deepEqual(notRetired(alone.faults), ['a']);
  assert.match(alone.faults[0].why, /names a as the successor of a, but the successors of a lead back to it/);
});

test('A50 a chain that meets a member whose tables disagree retires nobody on it', () => {
  const { successors, faults } = retirementsAmong(statedIn('one.json', 'a b', 'b c'), statedIn('two.json', 'b d'));
  assert.deepEqual(successors, {});
  assert.deepEqual(notRetired(faults), ['a', 'b']);
});

test('A50 tables that name different successors for one member retire it by neither, and one fault names both', () => {
  const { successors, faults } = retirementsAmong(statedIn('one.json', 'a b'), statedIn('two.json', 'a c'));
  assert.deepEqual(successors, {});
  assert.deepEqual(faults, [{
    table: 'one.json, two.json',
    why: 'one.json names b as the successor of a and two.json names c as the successor of a, but the tables do not agree on one, so a is not retired and its other grants stand',
    members: [],
  }]);
});

test('A50 tables that name the same successor for one member retire it to that one', () => {
  assert.deepEqual(retirementsAmong(statedIn('one.json', 'a b'), statedIn('two.json', 'a b')), { successors: { a: 'b' }, faults: [] });
});

test('A50 a member no table defines is not retired, whatever a table says of its successor', () => {
  assert.deepEqual(retirementsAmong(statedIn('one.json', 'x a')), { successors: {}, faults: [] });
  const through = retirementsAmong(statedIn('one.json', 'a x', 'x b'));
  assert.deepEqual(through.successors, {});
  assert.deepEqual(notRetired(through.faults), ['a']);
});

test("A51 the advice names the successor's place, and sends only other members to write to it", () => {
  const advice = whereToWriteInstead(MemberId.parse('run/builder'), MemberId.parse('run/lead'));
  assert.equal(advice, 'run/lead takes the place of run/builder: any other member writes to run/lead instead, which takes a grant to address it');
});
