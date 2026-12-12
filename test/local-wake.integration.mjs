import { describe, test, beforeEach, afterEach, eventually } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { readFile, rmdir } from 'node:fs/promises';
import { MEMBERS } from './support/values/members.mjs';
import { sessionsForEachTest } from './support/places/contract/sessions.mjs';
import { newLocalBoard } from './support/places/local/board-factory.mjs';
import { boardFolder } from '../src/local/board-folder.mjs';
import { makeOwnFolder, ownFoldersOf } from '../src/local/board-folders.mjs';
import { MemberId } from '../src/member-id.mjs';
import { HEARTBEATS_PER_LEASE } from '../src/receiver/receiver-walk.mjs';
import { DEFAULT_LEASES } from '../src/timing.mjs';
import { msOfTime } from '../src/time-forms.mjs';

const { builder, critic } = MEMBERS;

describe('a session is handed a message in one wake, though its read cannot be recorded', () => {
  const { board, sessions, signal } = sessionsForEachTest({ beforeEach, afterEach }, newLocalBoard);
  const heartbeatUntil = async () => {
    const text = await readFile(boardFolder(board().folder).heartbeat(MemberId.parse(critic)), 'utf8').catch(() => undefined);
    return text === undefined ? undefined : msOfTime(JSON.parse(text).until);
  };
  /**
   * Waits until the member's receiver has waited a whole heartbeat interval since the call, as the
   * board's own times show it: a waiting receiver renews the member's heartbeat once an interval, a
   * presence lease over `HEARTBEATS_PER_LEASE`, each renewal lasting from the time it was written, so a
   * heartbeat lasting two intervals beyond the one there at the call was written at least an interval
   * after the call. A receiver that handed a message back would wake the session many times within it.
   */
  const aReceiverWaitsAWholeInterval = async () => {
    const interval = DEFAULT_LEASES.presence / HEARTBEATS_PER_LEASE;
    const atTheCall = await eventually(signal(), heartbeatUntil, (until) => until !== undefined, "the member's heartbeat is written");
    await eventually(signal(), heartbeatUntil, (until) => until >= atTheCall + 2 * interval, "the member's heartbeat is renewed a whole interval after the call");
  };

  test('1 unread, with no forwarder running', async () => {
    const posted = (await board().run(['post', '--from', builder, '--to', critic, 'one unread'])).value;
    await board().stop();
    const session = sessions().claude(critic);
    await session.event('prompt');
    await session.type();
    await session.event('typed');
    await session.compact();
    await session.event('compacted');
    await aReceiverWaitsAWholeInterval();
    const prompts = (await session.events()).filter(({ event }) => event === 'prompt');
    assert.deepEqual(prompts.map(({ prompt }) => prompt.includes(`Message ${posted.id} `)), [true]);
  });
});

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
