import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { userIdCache } from '../src/local/os-users.mjs';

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
