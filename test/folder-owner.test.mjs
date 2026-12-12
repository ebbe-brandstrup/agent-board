import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { isMembersFolder, makingRefusal, membersFolderRefusal } from '../src/local/folder-owner.mjs';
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


const making = (member, maker, existing, given = { grants, userIds }) => makingRefusal({ ...given, member, maker, existing });

test("a member's folders are made by the user its entry names, and by no other", () => {
  assert.equal(making(builder, 501, undefined), undefined);
  assert.equal(making(builder, 502, undefined).code, 'not-granted');
  assert.match(making(builder, 502, undefined).message, /"alice"/);
});

test("a folder of the member's there already, owned by another user, is refused, naming it, though its own user makes the next", () => {
  const refusal = making(builder, 501, { uid: 502, what: 'the outbox' });
  assert.equal(refusal.code, 'not-granted');
  assert.match(refusal.message, /the outbox of run\/builder is owned by the user with id 502/);
  assert.equal(making(builder, 501, { uid: 501, what: 'the outbox' }), undefined);
});

test('where the entry names no user, any user makes the member\'s folders and any owner\'s there already is taken', () => {
  assert.equal(making(critic, 777, undefined), undefined);
  assert.equal(making(critic, 777, { uid: 0, what: 'the state folder' }), undefined);
});

test('a user the machine has no account for makes no folder of the member, and is refused as bad-grants', () => {
  assert.equal(making(builder, 501, undefined, { grants, userIds: new Map() }).code, 'bad-grants');
});
