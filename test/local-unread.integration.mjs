import { describe, test, beforeEach, afterEach, eventually } from './watchdog.mjs';
import assert from 'node:assert/strict';
import { GRANTS, MEMBERS } from './contract/members.mjs';
import { newLocalBoard } from './local/board-factory.mjs';
import { readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { wakeRecordContract } from './contract/wake-records.mjs';
import { openLocalBoard } from '../src/local/adapter.mjs';
import { boardFolder } from '../src/local/board-folder.mjs';
import { makeOwnFolder, ownFoldersOf } from '../src/local/board-folders.mjs';
import { loadSqlite } from '../src/local/sqlite.mjs';
import { MemberId } from '../src/member-id.mjs';
import { SessionId } from '../src/session-id.mjs';
import { systemTiming } from './clock.mjs';

const { DatabaseSync } = await loadSqlite();
/** The instant a wake the cases commit is stamped with, taken from no clock. */
const WAKE_AT_MS = 1_700_000_000_000;
const critic = MemberId.parse(MEMBERS.critic);
const [session, otherSession] = [SessionId.parse('session-one'), SessionId.parse('session-two')];

wakeRecordContract(newLocalBoard, async (board) => ({ port: openLocalBoard(board.folder, systemTiming), close: async () => {} }));

describe("the local board's unread posts to a member", () => {
  let board;
  let port;
  beforeEach(async () => {
    board = await newLocalBoard();
    await board.grant(GRANTS);
    await board.start();
    port = openLocalBoard(board.folder, systemTiming);
  });
  afterEach(() => board.close());
  const post = async (text) => (await board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, text])).value;
  const nextId = async (options) => (await port.nextUnread(critic, { session, timeout: 300, ...options }))?.id.toString();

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

  test('a read the member has asked for while no forwarder runs is answered queued, leaves the message unread until it is recorded, and is recorded once one runs', async ({ signal }) => {
    const posted = await post('read while the board is down');
    await board.stop();
    assert.deepEqual(await board.run(['read', posted.id, '--as', MEMBERS.critic]), { status: 0, value: { read: posted.id, queued: 'no-forwarder' } });
    assert.equal(await nextId(), posted.id);
    await board.start();
    const facts = await eventually(signal, async () => (await board.run(['facts', posted.id, '--as', MEMBERS.critic])).value, ({ read }) => read !== undefined);
    assert.equal(typeof facts.read, 'string');
    assert.equal(await nextId(), undefined);
  });

  test('a read waits for a forwarder that is held while its record is live, and is recorded once it is let go', async (t) => {
    const waiting = await newLocalBoard({ leases: { forwarder: 3_600_000 } });
    try {
      await waiting.grant(GRANTS);
      await waiting.start();
      const posted = (await waiting.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'read while the board is slow'])).value;
      const release = await waiting.holdDelivery();
      const reading = waiting.run(['read', posted.id, '--as', MEMBERS.critic]);
      await eventually(t.signal, () => readdir(boardFolder(waiting.folder).outbox(critic)).catch((error) => (error.code === 'ENOENT' ? [] : Promise.reject(error))), (names) => names.length === 1);
      await release();
      assert.deepEqual(await reading, { status: 0, value: { read: posted.id } });
    } finally {
      await waiting.close();
    }
  });

  test('acknowledging a post through listen does not settle it as read', async () => {
    const posted = await post('listened to');
    assert.equal((await board.run(['listen', '--as', MEMBERS.critic, '--timeout', '2000'])).value.id, posted.id);
    assert.equal(await nextId(), posted.id);
  });

  test('a wait with nothing unread ends with none at its timeout, and a post made during it ends it', async () => {
    assert.equal(await nextId({ timeout: 400 }), undefined);
    const waiting = port.nextUnread(critic, { session, timeout: 20_000 });
    const posted = await post('during the wait');
    assert.equal((await waiting).id.toString(), posted.id);
  });
});
