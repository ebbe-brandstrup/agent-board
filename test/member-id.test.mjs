import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MemberId, requireMemberId } from '../src/member-id.mjs';
import { BoardRefusal } from '../src/refusal.mjs';

const refusedAs = (code) => (error) => error instanceof BoardRefusal && error.code === code;

for (const text of ['', 'a.b', 'a b', '*', '>', 'a//b', 'a/', '/a', 'a\\b', 'é', 'a:b', 'a~b', 'a%b']) {
  test(`a member id refuses ${JSON.stringify(text)}, which cannot land everywhere`, () => {
    assert.throws(() => MemberId.parse(text), refusedAs('bad-member'));
  });
}

for (const value of [undefined, null, 42, ['a'], { segments: ['a'] }]) {
  test(`a member id refuses the non-text ${JSON.stringify(value) ?? 'undefined'}`, () => {
    assert.throws(() => MemberId.parse(value), refusedAs('bad-member'));
  });
}

test('a member id accepts upper and lower case letters, digits, "_" and "-" in its segments', () => {
  assert.deepEqual(MemberId.parse('Run_2026/Agent-07/critic').toPath(), ['Run_2026', 'Agent-07', 'critic']);
});

test('a member id cannot be constructed directly, so every id has passed the grammar', () => {
  for (const segments of [['a.b', '*'], [], ['run', 'builder']]) {
    assert.throws(() => new MemberId(segments), refusedAs('bad-member'), JSON.stringify(segments));
  }
});

test('member ids that differ are not deep-equal, and equal ones are', () => {
  assert.notDeepStrictEqual(MemberId.parse('a/b'), MemberId.parse('x'));
  assert.deepStrictEqual(MemberId.parse('a/b'), MemberId.fromSubjectTokens('a.b'));
});

test('a three-segment id maps to subject tokens and back unchanged', () => {
  const critic = MemberId.parse('studio/agent-board/critic');
  assert.equal(critic.toSubjectTokens(), 'studio.agent-board.critic');
  const back = MemberId.fromSubjectTokens(critic.toSubjectTokens());
  assert.equal(back.toString(), 'studio/agent-board/critic');
  assert.ok(back.equals(critic));
});

test('a three-segment id maps to three folder segments', () => {
  assert.deepEqual(MemberId.parse('studio/agent-board/critic').toPath(), ['studio', 'agent-board', 'critic']);
});

test('subject tokens that cannot form a member id are refused', () => {
  for (const tokens of ['', 'a..b', 'a.*', 'a.>', 'a/b']) {
    assert.throws(() => MemberId.fromSubjectTokens(tokens), refusedAs('bad-member'));
  }
});

test('member ids are equal by value and differ by any segment', () => {
  assert.ok(MemberId.parse('run_1/builder').equals(MemberId.parse('run_1/builder')));
  assert.ok(!MemberId.parse('run_1/builder').equals(MemberId.parse('run_1/critic')));
  assert.ok(!MemberId.parse('run_1/builder').equals('run_1/builder'));
});

test('a member id cannot be changed after it is made', () => {
  const builder = MemberId.parse('run/builder');
  assert.throws(() => { builder.segments.push('x'); }, TypeError);
  assert.throws(() => { builder.segments = ['x']; }, TypeError);
  assert.throws(() => { builder.extra = 'x'; }, TypeError);
  builder.toPath().push('x');
  assert.equal(builder.toString(), 'run/builder');
});

test('the core takes a member id value and refuses its text', () => {
  const critic = MemberId.parse('run/critic');
  assert.equal(requireMemberId(critic), critic);
  for (const value of ['run/critic', undefined, { segments: ['run', 'critic'] }]) {
    assert.throws(() => requireMemberId(value), refusedAs('bad-member'), String(value));
  }
});

test('an object made to look like a member id is not one', () => {
  const forged = Object.create(MemberId.prototype, { segments: { value: Object.freeze(['a.b', '*']), enumerable: true } });
  assert.throws(() => requireMemberId(forged), refusedAs('bad-member'));
  assert.equal(MemberId.parse('a/b').equals(forged), false);
  const lookalike = Object.create(MemberId.prototype, { segments: { value: Object.freeze(['a', 'b']), enumerable: true } });
  assert.equal(MemberId.parse('a/b').equals(lookalike), false);
});
