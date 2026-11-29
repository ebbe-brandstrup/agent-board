import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { chmod } from 'node:fs/promises';
import { MEMBERS } from './contract/members.mjs';
import { CASE_MS, sessionsForEachTest } from './contract/sessions.mjs';
import { newLocalBoard } from './local/board-factory.mjs';
import { wakeOncePerMessage, wakeOncePerRun } from './local/wakes.mjs';
import { boardFolder } from '../src/local/board-folder.mjs';
import { makeBoardFolder } from '../src/local/files.mjs';
import { MemberId } from '../src/member-id.mjs';

const { builder, critic } = MEMBERS;

wakeOncePerMessage(['no forwarder running', 'the outbox too full to queue a read']);
wakeOncePerRun('no forwarder running');

describe('a receiver whose hand-over the local board cannot record', () => {
  const { board, sessions } = sessionsForEachTest({ beforeEach, afterEach }, newLocalBoard);

  test('hands nothing over and fails as a hook does, leaving the message for a receiver that can record it', { timeout: CASE_MS }, async () => {
    const posted = (await board().run(['post', '--from', builder, '--to', critic, 'unrecorded'])).value;
    const handOvers = boardFolder(board().folder).handOvers(MemberId.parse(critic));
    await makeBoardFolder(board().folder, handOvers);
    await chmod(handOvers, 0o555);
    const { status, value } = await sessions().receiver(critic, 'codex', ['--session', 'thread', '--timeout', '2000']).ended;
    assert.deepEqual([status, value.refused], [1, 'board-failed']);
    assert.deepEqual(await sessions().codexCalls(), []);
    await chmod(handOvers, 0o755);
    assert.deepEqual(await sessions().nextHandedOver(critic), [posted.id]);
  });
});
