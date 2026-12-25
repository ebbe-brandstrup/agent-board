import { describe, test, afterEach, eventually } from '../support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import path from 'node:path';
import { newNatsBoard } from '../support/places/nats/board-factory.mjs';
import { recordWatching, viewTablesIfReadable } from '../support/places/recorder.mjs';
import { scratchFolders } from '../support/places/scratch.mjs';
import { GRANTS, MEMBERS, RECORDER_GRANTS } from '../support/values/members.mjs';

const { builder, critic } = MEMBERS;
const newScratch = scratchFolders('board-outage-');

/** The ids of the messages a view holds; none while it cannot be read whole (`viewTablesIfReadable`). */
const idsIn = (view) => (viewTablesIfReadable(view)?.messages ?? []).map(({ id }) => id);

/** A server outage takes the server a board runs on, so the case runs on a server of its own. */
describe('a server outage, on the NATS board', () => {
  let board;
  afterEach(() => board?.close());

  test('a forwarder and a watching recorder whose server is restarted under them go on once it is back: a post made after it is delivered, handed over and recorded', async ({ signal }) => {
    board = await newNatsBoard();
    await board.grant(GRANTS);
    await board.grant(RECORDER_GRANTS, 'recorder');
    await board.start();
    const view = path.join(await newScratch(), 'board.sqlite');
    const stopRecording = await recordWatching(board, view);
    try {
      const before = await board.run(['post', '--from', builder, '--to', critic, 'before the restart']);
      await eventually(signal, () => idsIn(view), (ids) => ids.includes(before.value.id), 'the recorder records the post made before the restart');
      await board.server.restart();
      const after = await board.run(['post', '--from', builder, '--to', critic, 'after the restart']);
      assert.deepEqual([after.status, Object.keys(after.value).sort()], [0, ['id', 'thread']], JSON.stringify(after.value));
      assert.deepEqual([(await board.run(['listen', '--as', critic])).value.id, (await board.run(['listen', '--as', critic])).value.id], [before.value.id, after.value.id]);
      await eventually(signal, () => idsIn(view), (ids) => ids.includes(after.value.id), 'the recorder records the post made after the restart');
    } finally {
      await stopRecording();
    }
  });
});
