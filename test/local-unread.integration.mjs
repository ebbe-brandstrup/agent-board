import { describe, test, beforeEach, afterEach } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { GRANTS, MEMBERS } from './support/values/members.mjs';
import { newLocalBoard } from './support/places/local/board-factory.mjs';
import { readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { boardFolder } from '../src/local/board-folder.mjs';
import { makeOwnFolder, ownFoldersOf } from '../src/local/board-folders.mjs';
import { loadSqlite } from '../src/local/sqlite.mjs';
import { MemberId } from '../src/member-id.mjs';
import { SessionId } from '../src/session-id.mjs';

const { DatabaseSync } = await loadSqlite();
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

  test("a wake record the board did not write, or a file in its place that is no database, is refused as bad-record", async () => {
    await port.commitWake(critic, { session, ids: [], at: WAKE_AT_MS });
    const database = new DatabaseSync(boardFolder(board.folder).wakes(critic));
    database.prepare('UPDATE wake_record SET record = ?').run('{"last":"yesterday","runs":{}}');
    database.close();
    await assert.rejects(port.lastWake(critic), (error) => error.code === 'bad-record');
    const builder = MemberId.parse(MEMBERS.builder);
    const own = await ownFoldersOf(boardFolder(board.folder), builder);
    await makeOwnFolder(own, own.state);
    await writeFile(own.wakes, 'not a database, though long enough to have a header to read');
    await assert.rejects(port.lastWake(builder), (error) => error.code === 'bad-record');
  });

  test("commits leave nothing in the member's state folder beside its wake record and SQLite's own log", async () => {
    const posted = await post('one');
    const at = WAKE_AT_MS;
    await port.commitWake(critic, { session, ids: [posted.id], at });
    assert.equal(await port.commitWake(critic, { session: otherSession, ids: [posted.id], at: at + 1, follows: at }), true);
    const state = path.dirname(boardFolder(board.folder).wakes(critic));
    const besideTheRecord = (await readdir(state)).filter((name) => name.startsWith('wakes') && !['wakes.sqlite', 'wakes.sqlite-wal', 'wakes.sqlite-shm'].includes(name));
    assert.deepEqual([besideTheRecord, (await readdir(state)).filter((name) => name.endsWith('.tmp'))], [[], []]);
  });
});
