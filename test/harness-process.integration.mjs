import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { harnessLives, processIdentity, THIS_HOST } from '../src/harness-process.mjs';

test('this process, read on this host, is alive', async () => {
  const identity = await processIdentity(process.pid);
  assert.deepEqual([identity.host, identity.pid, typeof identity.startedAt], [THIS_HOST.host, process.pid, 'string']);
  assert.equal(await harnessLives(identity), 'alive');
});

test('a process id no process holds has no identity, and is gone where it was recorded on this host', async () => {
  const unused = 2 ** 31 - 1;
  assert.equal(await processIdentity(unused), undefined);
  assert.equal(await harnessLives({ host: THIS_HOST.host, pid: unused, startedAt: 'then' }), 'gone');
});
