import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { DOORS } from '../scripts/doors.mjs';
import { MemberId } from '../src/member-id.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { frameWording, memberBrief, memberIdentity } from '../src/agy/member-brief.mjs';

const HARNESS_NAME = /\b(?:agy|claude|pi|codex)\b/i;

test('A9 frameWording explains frames, teammate authority, unverified senders, show, post and starting the receiver with no member placeholder and no harness name', () => {
  const frame = frameWording();
  assert.equal(typeof frame, 'string');
  assert.ok(frame.includes('Message <id> on thread <thread> from <member>'), 'shows frame header');
  assert.ok(frame.includes('End of message <id>.'), 'shows frame closing line');
  assert.ok(frame.includes('| '), 'explains sender line prefix');
  assert.ok(/request from that teammate/i.test(frame), 'explains teammate authority');
  assert.ok(/not verified/i.test(frame) && /irreversible/i.test(frame), 'explains unverified-sender guidance');
  assert.ok(/\bshow\b/.test(frame), 'mentions show for truncated messages');
  assert.ok(/\bpost\b/.test(frame), 'mentions post for replies');
  assert.ok(/background/i.test(frame), 'explains starting the receiver in the background');
  assert.equal(frame.includes('<your member>'), false, 'contains no <your member> placeholder');
  assert.equal(HARNESS_NAME.test(frame), false, 'carries no harness name');
});

test('A9 memberIdentity and memberBrief name the member and exact shell-quoted board command with no harness name', () => {
  const defaulted = memberBrief({ member: 'run/critic' });
  assert.equal(defaulted.frame, frameWording());
  assert.ok(defaulted.identity.includes('run/critic'), 'names member');
  assert.ok(defaulted.identity.includes('board post --from run/critic'), 'defaults boardCommand to board for post');
  assert.ok(defaulted.identity.includes('board show --as run/critic <id>'), 'defaults boardCommand to board for show');
  assert.equal(HARNESS_NAME.test(defaulted.identity), false, 'carries no harness name');

  const fromMemberId = memberIdentity({ member: MemberId.parse('run/critic') });
  assert.equal(fromMemberId, defaulted.identity, 'accepts MemberId instance');

  const mjsPath = memberIdentity({ member: 'run/builder', boardCommand: '/home/me/my plugin/board.mjs' });
  assert.ok(mjsPath.includes("node '/home/me/my plugin/board.mjs' post --from run/builder"), 'formats .mjs path as node single-quoted');
  assert.ok(mjsPath.includes("node '/home/me/my plugin/board.mjs' show --as run/builder <id>"), 'formats .mjs show command');
  assert.equal(HARNESS_NAME.test(mjsPath), false, 'carries no harness name');

  const quotedPath = memberIdentity({ member: 'run/builder', boardCommand: "/home/o'reilly/bin/board" });
  assert.ok(quotedPath.includes("'/home/o'\\''reilly/bin/board' post --from run/builder"), 'shell-quotes path with single quote');

  const argvCommand = memberIdentity({ member: 'run/builder', boardCommand: ['node', "/home/o'reilly/my plugin/board.mjs"] });
  assert.ok(argvCommand.includes("node '/home/o'\\''reilly/my plugin/board.mjs' post --from run/builder"), 'shell-quotes argv elements with spaces and quotes');

  const other = memberBrief({ member: 'run/builder', boardCommand: 'board' });
  assert.equal(other.frame, defaulted.frame, 'frame wording does not depend on member');

  for (const badMember of ['bad member', undefined, null, 42, true]) {
    assert.throws(() => memberIdentity({ member: badMember, boardCommand: 'board' }), (e) => e instanceof BoardRefusal && e.code === 'bad-member', String(badMember));
  }
  for (const badCommand of ['', '   ', '\t\n', [], ['node', ''], ['node', '   ']]) {
    assert.throws(() => memberIdentity({ member: 'run/critic', boardCommand: badCommand }), (e) => e instanceof BoardRefusal && e.code === 'bad-invocation', JSON.stringify(badCommand));
  }
});

test('A10 generated agy rules door file contains no <your member> placeholder and equals frameWording()', () => {
  const generated = DOORS.agy.generated['rules/AGENTS.md']();
  assert.equal(generated.includes('<your member>'), false, 'no <your member> placeholder in generated rules');
  assert.equal(generated, frameWording(), 'generated rules equal frameWording()');
});
