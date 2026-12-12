import { describe, test, beforeEach, afterEach } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { GRANTS, MEMBERS } from './support/values/members.mjs';
import { newLocalBoard } from './support/places/local/board-factory.mjs';
import { boardFiles } from './support/places/local/board-files.mjs';
import { waitingAcknowledgement } from './support/values/local/outbox-requests.mjs';
import { placeInOutbox } from './support/places/local/outbox-files.mjs';
import { MAX_OUTBOX_ENTRIES } from '../src/local/outbox.mjs';
import { MemberId } from '../src/member-id.mjs';

const builder = MemberId.parse(MEMBERS.builder);

describe("a member's outbox holds at most a bounded number of requests", () => {
  let board;
  let files;
  let signal;
  beforeEach(async (t) => {
    signal = t.signal;
    board = await newLocalBoard();
    files = boardFiles(board.folder, signal);
    await board.grant(GRANTS);
  });
  afterEach(() => board.close());

  test("a member's command is refused outbox-full, writing nothing, while its outbox holds the most it may, and writes once there is room", async () => {
    await board.start();
    await placeInOutbox(files.folder, builder, Array.from({ length: MAX_OUTBOX_ENTRIES }, waitingAcknowledgement));
    const outbox = files.folder.outbox(builder);
    const refused = await board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'no room']);
    assert.deepEqual([refused.status, refused.value.refused], [1, 'outbox-full']);
    assert.equal((await readdir(outbox)).length, MAX_OUTBOX_ENTRIES);
    await rm(path.join(outbox, (await readdir(outbox))[0]));
    const posted = await board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'room again']);
    assert.equal(typeof (await board.run(['facts', posted.value.id, '--as', MEMBERS.critic])).value.delivered, 'string');
  });
});
