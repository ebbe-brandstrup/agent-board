import { describe, test, afterEach } from '../support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { newLocalBoard } from '../support/places/local/board-factory.mjs';
import { recordLeftByAForwarderKilledMidDecision } from '../support/places/local/killed-mid-decision.mjs';
import { GRANTS, MEMBERS } from '../support/values/members.mjs';

const { builder, critic } = MEMBERS;

describe('crash recovery, on the local board', () => {
  let board;
  afterEach(() => board?.close());

  test('a decision a killed forwarder left in the record holds back no read: the commands that read the board answer from what it last published, with no forwarder to be had, and as before once a forwarder started then rolls the decision back', async () => {
    board = await newLocalBoard();
    await board.grant(GRANTS);
    await board.start();
    const { value: earlier } = await board.run(['post', '--from', builder, '--to', critic, 'before the crash']);
    await board.stop();
    await recordLeftByAForwarderKilledMidDecision(board.folder);
    const answers = async () => {
      const { status, value: facts } = await board.run(['facts', earlier.id, '--as', critic]);
      const sent = (await board.run(['posts', '--as', builder, '--from', builder])).value.posts.map(({ id }) => id);
      return [status, typeof facts.delivered, sent];
    };
    assert.deepEqual(await answers(), [0, 'string', [earlier.id]], 'while the decision is left in the record');
    await board.start();
    assert.deepEqual(await answers(), [0, 'string', [earlier.id]], 'once a forwarder has rolled it back');
    assert.equal((await board.run(['listen', '--as', critic])).value.id, earlier.id);
  });
});
