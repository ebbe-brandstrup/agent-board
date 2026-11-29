import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isMembersFolder, membersFolderRefusal } from '../src/local/folder-owner.mjs';
import { grantsFrom } from '../src/grants.mjs';
import { MemberId } from '../src/member-id.mjs';
import { BoardRefusal } from '../src/refusal.mjs';

const [builder, critic] = ['run/builder', 'run/critic'].map((id) => MemberId.parse(id));
const grants = grantsFrom({ members: { 'run/builder': { user: 'alice' }, 'run/critic': {} } });
const userIds = new Map([['alice', 501]]);
const owned = (member, uid, given = { grants, userIds }) => isMembersFolder({ ...given, member, uid });

test("a member's folder is its own when the user its grants entry names owns it", () => {
  assert.equal(owned(builder, 501), true);
  assert.equal(owned(builder, 502), false);
  assert.equal(membersFolderRefusal({ grants, userIds, member: builder, uid: 502, what: 'the outbox' }).code, 'not-granted');
});

test('a member whose entry names no user owns its folder whoever made it', () => {
  assert.equal(owned(critic, 0), true);
  assert.equal(owned(critic, 777), true);
});

test('a user the machine has no account for owns no folder, and is refused as bad-grants', () => {
  assert.equal(owned(builder, 501, { grants, userIds: new Map() }), false);
  assert.equal(membersFolderRefusal({ grants, userIds: new Map(), member: builder, uid: 501, what: 'the outbox' }).code, 'bad-grants');
});

test('grants that could not be read make no folder anyone\'s, with their own refusal', () => {
  const unreadable = new BoardRefusal('bad-grants', 'a grants table must be a JSON object');
  assert.equal(owned(critic, 501, { grants: unreadable, userIds }), false);
  assert.equal(membersFolderRefusal({ grants: unreadable, userIds, member: critic, uid: 501, what: 'the outbox' }), unreadable);
});
