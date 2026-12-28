import { afterEach, beforeEach, test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import path from 'node:path';
import { MemberId } from '../src/member-id.mjs';
import { recordBoard } from '../src/recorder/recording.mjs';
import { systemTiming } from './support/values/clock.mjs';
import { GRANTS, MEMBERS, RECORDER, RECORDER_GRANTS } from './support/values/members.mjs';
import { newLocalBoard } from './support/places/local/board-factory.mjs';
import { recordOnce, viewTables } from './support/places/recorder.mjs';
import { scratchFolders } from './support/places/scratch.mjs';

const newScratch = scratchFolders('board-recorder-');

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

test('a recorder started again reads the board on from the position its view keeps, and sends again no span that went through', async () => {
  await board.start();
  const { value } = await board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'recorded once']);
  assert.equal(typeof value.thread, 'string', JSON.stringify(value));
  const file = path.join(await newScratch(), 'board.sqlite');
  const port = board.port();
  const recordedFrom = async () => {
    const positions = [];
    const noting = { ...port, records: (member, { after }) => { positions.push(after); return port.records(member, { after }); } };
    const { pass } = await recordBoard({ port: noting, member: MemberId.parse(RECORDER), file, where: board.folder, send: async () => {}, emit: () => {}, clock: systemTiming.clock });
    return { pass, positions };
  };
  const first = await recordedFrom();
  assert.deepEqual([first.pass, first.positions[0]], [{ recorded: 2, sent: 2 }, undefined]);
  const reached = first.positions.at(-1);
  assert.equal(typeof reached, 'string');
  assert.deepEqual(await recordedFrom(), { pass: { recorded: 0, sent: 0 }, positions: [reached] });
});
