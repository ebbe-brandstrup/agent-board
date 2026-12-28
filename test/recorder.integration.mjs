import { afterEach, beforeEach, test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import path from 'node:path';
import { GRANTS, MEMBERS, RECORDER_GRANTS } from './support/values/members.mjs';
import { newLocalBoard } from './support/places/local/board-factory.mjs';
import { recordOnce, viewTables } from './support/places/recorder.mjs';

let board;
beforeEach(async () => {
  board = await newLocalBoard();
  await board.grant(GRANTS);
  await board.grant(RECORDER_GRANTS, 'recorder');
});
afterEach(() => board.close());

test("a recorder given no view keeps it as board.sqlite beside the board's folder, not inside it", async () => {
  await board.start();
  const { value } = await board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'kept beside']);
  const recorded = await recordOnce(board, {});
  const beside = path.join(path.dirname(board.folder), 'board.sqlite');
  assert.deepEqual([recorded.status, recorded.lines[0]], [0, { recording: board.folder, view: beside }]);
  assert.deepEqual(viewTables(beside).messages.map(({ id }) => id), [value.id]);
});
