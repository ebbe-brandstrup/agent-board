import { describe, test, afterEach } from '../support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { newLocalBoard } from '../support/places/local/board-factory.mjs';
import { recordLeftByAForwarderKilledMidDecision } from '../support/places/local/killed-mid-decision.mjs';
import { GRANTS, MEMBERS } from '../support/values/members.mjs';

const { builder, critic } = MEMBERS;

describe('crash recovery, on the local board', () => {
  let board;
  afterEach(() => board?.close());

  test('a decision a killed forwarder left in the record makes the commands that read the record refuse no-board, until a forwarder started then rolls it back and they answer as before', async () => {
    board = await newLocalBoard();
    await board.grant(GRANTS);
    await board.start();
    const { value: earlier } = await board.run(['post', '--from', builder, '--to', critic, 'before the crash']);
    await board.stop();
    await recordLeftByAForwarderKilledMidDecision(board.folder);
    const commands = [['facts', earlier.id, '--as', critic], ['posts', '--as', builder, '--from', builder], ['listen', '--as', critic]];
    for (const args of commands) {
      const { status, value } = await board.run(args);
      assert.deepEqual([status, value.refused], [1, 'no-board'], args.join(' '));
    }
    await board.start();
    assert.equal(typeof (await board.run(['facts', earlier.id, '--as', critic])).value.delivered, 'string');
    assert.deepEqual((await board.run(['posts', '--as', builder, '--from', builder])).value.posts.map(({ id }) => id), [earlier.id]);
    assert.equal((await board.run(['listen', '--as', critic])).value.id, earlier.id);
  });
});
