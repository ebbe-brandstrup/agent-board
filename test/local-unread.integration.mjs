import { describe, test, beforeEach, afterEach } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { GRANTS, MEMBERS } from './support/values/members.mjs';
import { newLocalBoard } from './support/places/local/board-factory.mjs';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { boardFolder } from '../src/local/board-folder.mjs';
import { firstRecordFile } from '../src/local/owned-record.mjs';
import { MemberId } from '../src/member-id.mjs';
import { SessionId } from '../src/session-id.mjs';

/** The instant a wake the cases commit is stamped with, taken from no clock. */
const WAKE_AT_MS = 1_700_000_000_000;
const critic = MemberId.parse(MEMBERS.critic);
const [session, otherSession] = [SessionId.parse('session-one'), SessionId.parse('session-two')];

describe("the local board's unread posts to a member", () => {
  let board;
  let port;
  beforeEach(async () => {
    board = await newLocalBoard();
    await board.grant(GRANTS);
    await board.start();
    port = board.port();
  });
  afterEach(() => board.close());
  const post = async (text) => (await board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, text])).value;

  test("a wake record the board did not write, or a place holding no whole version of it, is refused as bad-record", async () => {
    const folder = boardFolder(board.folder);
    const unwritten = firstRecordFile(folder.wakes(critic));
    await mkdir(path.dirname(unwritten), { recursive: true });
    await writeFile(unwritten, '{"last":"yesterday","runs":{}}');
    await assert.rejects(port.lastWake(critic), (error) => error.code === 'bad-record');
    const builder = MemberId.parse(MEMBERS.builder);
    await mkdir(path.join(folder.wakes(builder), '3'), { recursive: true });
    await assert.rejects(port.lastWake(builder), (error) => error.code === 'bad-record');
  });

  test("commits leave nothing in the member's state folder beside its wake record's place", async () => {
    const posted = await post('one');
    const at = WAKE_AT_MS;
    await port.commitWake(critic, { session, ids: [posted.id], at });
    assert.equal(await port.commitWake(critic, { session: otherSession, ids: [posted.id], at: at + 1, follows: at }), true);
    const state = path.dirname(boardFolder(board.folder).wakes(critic));
    const besideTheRecord = (await readdir(state)).filter((name) => name.includes('wakes') && name !== 'wakes');
    assert.deepEqual(besideTheRecord, []);
  });
});
