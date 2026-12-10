import { test } from './watchdog.mjs';
import assert from 'node:assert/strict';
import { userInfo } from 'node:os';
import { userIdCache, userIdsOf } from '../src/local/os-users.mjs';

test("each named operating-system user is found by name, and the running user's id is its own", () => {
  const { username, uid } = userInfo();
  assert.deepEqual(userIdsOf([username, username]), new Map([[username, uid]]));
  assert.deepEqual(userIdsOf(['root']), new Map([['root', 0]]));
});

test('a user no account has is left out', () => {
  assert.deepEqual(userIdsOf(['no-such-user-here-x9', 'root']), new Map([['root', 0]]));
});

test('a cache looks each name up once, a name no user has included', () => {
  const asked = [];
  const lookUp = (name) => {
    asked.push(name);
    return name === 'alice' ? 501 : undefined;
  };
  const userIds = userIdCache(lookUp);
  assert.deepEqual(userIds(['alice', 'nobody']), new Map([['alice', 501]]));
  assert.deepEqual(userIds(['nobody', 'alice', 'bob']), new Map([['alice', 501]]));
  assert.deepEqual(asked, ['alice', 'nobody', 'bob']);
});
