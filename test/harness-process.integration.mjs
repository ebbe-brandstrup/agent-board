import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { hostname } from 'node:os';
import { harnessLives, processIdentity } from '../src/harness-process.mjs';

test('this process, read on this host, is alive, and the same id with another start time is gone', async () => {
  const identity = await processIdentity(process.pid);
  assert.deepEqual([identity.host, identity.pid, typeof identity.startedAt], [hostname(), process.pid, 'string']);
  assert.equal(await harnessLives(identity), 'alive');
  assert.equal(await harnessLives({ ...identity, startedAt: `${identity.startedAt}0` }), 'gone');
});

test('a process id no process holds has no identity, and is gone where it was recorded on this host', async () => {
  const unused = 2 ** 31 - 1;
  assert.equal(await processIdentity(unused), undefined);
  assert.equal(await harnessLives({ host: hostname(), pid: unused, startedAt: 'then' }), 'gone');
});
