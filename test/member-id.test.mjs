import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { longestMemberId, MAX_MEMBER_ID_LENGTH, MAX_SEGMENT_LENGTH, MemberId, MemberPrefix, requireMemberId } from '../src/member-id.mjs';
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

const segmentOf = (length) => 'a'.repeat(length);
const idOf = (segments, length) => Array.from({ length: segments }, () => segmentOf(length)).join('/');

test('a member id refuses a segment longer than a segment may be, in either written form', () => {
  assert.equal(MemberId.parse(segmentOf(MAX_SEGMENT_LENGTH)).toString().length, MAX_SEGMENT_LENGTH);
  assert.throws(() => MemberId.parse(`run/${segmentOf(MAX_SEGMENT_LENGTH + 1)}`), refusedAs('bad-member'));
  assert.throws(() => MemberId.fromSubjectTokens(`run.${segmentOf(MAX_SEGMENT_LENGTH + 1)}`), refusedAs('bad-member'));
});

test('a member id refuses a whole id longer than an id may be, though each segment is short enough', () => {
  const segments = Math.ceil((MAX_MEMBER_ID_LENGTH + 1) / (MAX_SEGMENT_LENGTH + 1)) + 1;
  const tooLong = idOf(segments, MAX_SEGMENT_LENGTH).slice(0, MAX_MEMBER_ID_LENGTH + 1).replace(/\/$/, 'a');
  assert.equal(tooLong.length, MAX_MEMBER_ID_LENGTH + 1);
  assert.throws(() => MemberId.parse(tooLong), refusedAs('bad-member'));
  assert.throws(() => MemberId.fromSubjectTokens(tooLong.replaceAll('/', '.')), refusedAs('bad-member'));
});

test('A9 the longest member id is as long as an id may be, and reads back unchanged', () => {
  const longest = longestMemberId();
  assert.equal(longest.toString().length, MAX_MEMBER_ID_LENGTH);
  assert.ok(longest.segments.every((segment) => segment.length <= MAX_SEGMENT_LENGTH));
  assert.ok(MemberId.parse(longest.toString()).equals(longest));
});

test('A36: a prefix covers members under it, at any depth, and not itself or a sibling that begins the same', () => {
  const prefix = MemberPrefix.parse('run/team/*');
  const covered = (text) => prefix.covers(MemberId.parse(text));
  assert.deepEqual(['run/team/a', 'run/team/a/b/c'].map(covered), [true, true]);
  assert.deepEqual(['run/team', 'run/teams/a', 'run/team-2/a', 'run', 'other/team/a'].map(covered), [false, false, false, false, false]);
});

test('a prefix reads back as it was written, and is asked with a member id value alone', () => {
  assert.equal(MemberPrefix.parse('run/team/*').toString(), 'run/team/*');
  assert.notDeepStrictEqual(MemberPrefix.parse('run/a/*'), MemberPrefix.parse('run/b/*'));
  assert.throws(() => MemberPrefix.parse('run/*').covers('run/a'), refusedAs('bad-member'));
});

for (const value of ['*', '/*', 'run*', 'run/', 'run', 'run/*/a', 'run/*/*', 'a b/*', undefined, 7]) {
  test(`a prefix refuses ${JSON.stringify(value) ?? 'undefined'}, which is not a member id followed by "/*"`, () => {
    assert.throws(() => MemberPrefix.parse(value), refusedAs('bad-member'));
  });
}
