import { describe, test, beforeEach, afterEach, eventually } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { a1Sender } from './support/places/contract/a1-sender.mjs';
import { a2Reads } from './support/places/contract/a2-reads.mjs';
import { a3Offline } from './support/places/contract/a3-offline.mjs';
import { a7Presence } from './support/places/contract/a7-presence.mjs';
import { a9Ids } from './support/places/contract/a9-ids.mjs';
import { a13Delivered } from './support/places/contract/a13-delivered.mjs';
import { tooLarge } from './support/places/contract/too-large.mjs';
import { showMessage } from './support/places/contract/show.mjs';
import { forwarders } from './support/places/contract/forwarders.mjs';
import { grantsFaults } from './support/places/contract/grants-faults.mjs';
import { a10Recorder } from './support/places/contract/a10-recorder.mjs';
import { a11Thread } from './support/places/contract/a11-thread.mjs';
import { GRANTS, MEMBERS, RECORDER, RECORDER_GRANTS } from './support/values/members.mjs';
import { newLocalBoard } from './support/places/local/board-factory.mjs';
import { boardFiles } from './support/places/local/board-files.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { recordOnce, viewTables } from './support/places/contract/recorder.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { systemClock } from '../src/system-clock.mjs';

for (const contractCase of [a1Sender, a2Reads, a3Offline, a7Presence, a9Ids, a13Delivered, tooLarge, showMessage, forwarders, grantsFaults, a10Recorder, a11Thread]) contractCase(newLocalBoard);

const builder = MemberId.parse(MEMBERS.builder);

describe('the local board', () => {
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

  const post = (text) => board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, text]);
  const listen = (timeout) => board.run(['listen', '--as', MEMBERS.critic, '--timeout', String(timeout)]);

  test('the forwarder prints the board folder it forwards for first, then one line per pass', async () => {
    await board.allowForwarders();
    const { status, stdout } = await board.runText(['forward']);
    assert.equal(status, 0);
    const lines = stdout.trimEnd().split('\n').map((line) => JSON.parse(line));
    assert.deepEqual(lines[0], { forwarding: board.folder });
    assert.equal(lines.length, 2);
  });

  test('a post on a board with no forwarder running is delivered, by the forwarder the post starts', async () => {
    await board.allowForwarders();
    const { status, value } = await post('nothing runs yet');
    assert.deepEqual([status, typeof value.id, typeof value.thread, value.queued], [0, 'string', 'string', undefined]);
    assert.equal((await board.forwarderPids()).length, 1);
  });

  test('each command reading or writing the record prints one JSON value and nothing on standard error', async () => {
    await board.start();
    const posted = await board.runText(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'quiet']);
    const { id } = JSON.parse(posted.stdout);
    for (const args of [['facts', id, '--as', MEMBERS.critic], ['listen', '--as', MEMBERS.critic, '--timeout', '500'], ['read', id, '--as', MEMBERS.critic], ['posts', '--as', MEMBERS.builder, '--from', MEMBERS.builder]]) {
      const { status, stdout, stderr } = await board.runText(args);
      assert.deepEqual([status, stdout.trimEnd().split('\n').length, stderr], [0, 1, ''], args.join(' '));
    }
    assert.deepEqual([posted.status, posted.stderr], [0, '']);
  });

  test('a post with no forwarder running answers queued with its id, exit 0, leaving its request in the outbox, and is delivered once a forwarder runs', async () => {
    const { status, value } = await post('anyone?');
    assert.deepEqual([status, value.queued, typeof value.id, value.thread], [0, 'no-forwarder', 'string', undefined]);
    assert.equal((await files.outboxFiles(builder)).length, 1);
    await board.start();
    const heard = await listen(2000);
    assert.deepEqual([heard.value.id, heard.value.text], [value.id, 'anyone?']);
    assert.equal(typeof (await board.run(['facts', value.id, '--as', MEMBERS.critic])).value.delivered, 'string');
  });

  test('a post waits for a forwarder that is held, and is delivered once it is let go', async () => {
    const waiting = await newLocalBoard({ leases: { forwarder: 3_600_000 } });
    try {
      await waiting.grant(GRANTS);
      await waiting.start();
      const release = await waiting.holdDelivery();
      const posting = waiting.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'queued']);
      await eventually(signal, () => boardFiles(waiting.folder, signal).outboxFiles(builder), (names) => names.length === 1);
      await release();
      const { status, value } = await posting;
      assert.deepEqual([status, value.queued, typeof value.thread], [0, undefined, 'string']);
    } finally {
      await waiting.close();
    }
  });

  test('an acknowledged message is not handed over again, before the forwarder records the acknowledgement, after it, or by a restarted forwarder', async () => {
    await board.start();
    const { value } = await post('once');
    const release = await board.holdDelivery();
    assert.equal((await listen(2000)).value.id, value.id);
    assert.deepEqual((await listen(100)).value, { none: true });
    await release();
    const lines = await eventually(signal, () => board.forwarderLines(), (all) => all.some(({ pass }) => pass?.acknowledged > 0));
    assert.ok(lines.some(({ pass }) => pass?.acknowledged > 0), JSON.stringify(lines));
    assert.deepEqual((await listen(100)).value, { none: true });
    await board.stop();
    await board.start();
    assert.deepEqual((await listen(300)).value, { none: true });
    assert.deepEqual((await files.recordedPosts()).map(({ id }) => id.toString()), [value.id]);
  });

  test('folders are made with the modes that let the file system refuse one member writing as another (modes asserted; one OS user cannot exercise the refusal)', async () => {
    await board.start();
    await post('modes');
    await listen(2000);
    await board.run(['heartbeat', '--as', MEMBERS.critic]);
    const modeAt = async (...parts) => (await stat(path.join(files.folder.root, ...parts))).mode & 0o7777;
    assert.equal(await modeAt(), 0o755);
    for (const parts of [['members'], ['members', 'run'], ['members', 'run', 'builder']]) assert.equal(await modeAt(...parts), 0o1777, parts.join('/'));
    for (const parts of [['members', 'run', 'builder', '.outbox'], ['members', 'run', 'critic', '.outbox'], ['members', 'run', 'critic', '.state']]) {
      assert.equal(await modeAt(...parts), 0o755, parts.join('/'));
    }
    assert.equal(await modeAt('record.sqlite') & 0o444, 0o444, 'the record is readable by every user');
  });

  test('a watching forwarder prints a line only for a pass that did something', async () => {
    await board.start();
    assert.deepEqual(await board.forwarderLines(), [{ forwarding: board.folder }]);
    await post('work');
    const lines = await eventually(signal, () => board.forwarderLines(), (all) => all.length > 1);
    assert.ok(lines.slice(1).every(({ pass }) => Object.values(pass).some((count) => count > 0)), JSON.stringify(lines));
  });

  test("the forwarder takes the sender from the outbox's location: a request claiming another sender is refused and nothing is recorded", async () => {
    const asked = { message: BoardId.fresh(systemClock) };
    await files.writeToOutbox(builder, asked, JSON.stringify({ kind: 'post', from: MEMBERS.critic, to: MEMBERS.builder, text: 'as the critic' }));
    await board.start();
    assert.equal((await files.refusalOf(builder, asked))?.code, 'bad-record');
    assert.deepEqual(await files.recordedPosts(), []);
  });

  test("the board gives its records only to a member that posts nothing, and refuses one that may post as not-granted", async () => {
    await board.grant(RECORDER_GRANTS, 'recorder');
    await board.start();
    const { value } = await post('in the history');
    const port = board.port();
    const given = await port.records(MemberId.parse(RECORDER), {});
    assert.ok(given.records.some((record) => record.id?.toString() === value.id), JSON.stringify(given.records));
    await assert.rejects(port.records(MemberId.parse(MEMBERS.builder), {}), (error) => error instanceof BoardRefusal && error.code === 'not-granted');
  });

  test("a recorder given no view keeps it as board.sqlite beside the board's folder, not inside it", async () => {
    await board.grant(RECORDER_GRANTS, 'recorder');
    await board.start();
    const { value } = await post('kept beside');
    const recorded = await recordOnce(board, {});
    const beside = path.join(path.dirname(board.folder), 'board.sqlite');
    assert.deepEqual([recorded.status, recorded.lines[0]], [0, { recording: board.folder, view: beside }]);
    assert.deepEqual(viewTables(beside).messages.map(({ id }) => id), [value.id]);
  });

  test('the forwarder refuses a request over the size limit before recording it', async () => {
    const asked = { message: BoardId.fresh(systemClock) };
    await files.writeToOutbox(builder, asked, JSON.stringify({ kind: 'post', to: MEMBERS.critic, text: 'a'.repeat(1024 * 1024 + 1) }));
    await board.start();
    assert.equal((await files.refusalOf(builder, asked))?.code, 'too-large');
    assert.deepEqual(await files.recordedPosts(), []);
  });
});
