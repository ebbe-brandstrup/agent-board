import { describe, test, beforeEach, afterEach } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { rmdir } from 'node:fs/promises';
import { MEMBERS } from './support/values/members.mjs';
import { sessionsForEachTest } from './support/places/contract/sessions.mjs';
import { newLocalBoard } from './support/places/local/board-factory.mjs';
import { wakeOncePerMessage, wakeOncePerRun } from './support/places/local/wakes.mjs';
import { boardFolder } from '../src/local/board-folder.mjs';
import { makeOwnFolder, ownFoldersOf } from '../src/local/board-folders.mjs';
import { MemberId } from '../src/member-id.mjs';

const { builder, critic } = MEMBERS;

wakeOncePerMessage(['no forwarder running', 'the outbox too full to queue a read']);
wakeOncePerRun('no forwarder running');

describe('a receiver whose wake the local board cannot commit', () => {
  const { board, sessions } = sessionsForEachTest({ beforeEach, afterEach }, newLocalBoard);

  test('hands nothing over and fails as a hook does, leaving the message for a receiver that can commit it', async () => {
    const posted = (await board().run(['post', '--from', builder, '--to', critic, 'unrecorded'])).value;
    const own = await ownFoldersOf(boardFolder(board().folder), MemberId.parse(critic));
    const wakeRecord = own.wakes;
    await makeOwnFolder(own, wakeRecord);
    const { status, value } = await sessions().receiver(critic, 'codex', ['--session', 'thread', '--timeout', '2000']).ended;
    assert.deepEqual([status, value.refused], [1, 'board-failed']);
    assert.deepEqual(await sessions().codexCalls(), []);
    await rmdir(wakeRecord);
    assert.deepEqual(await sessions().nextHandedOver(critic), [posted.id]);
  });
});
