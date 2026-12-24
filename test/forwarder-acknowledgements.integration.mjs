import { describe, test, beforeEach, afterEach, eventually } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { chmod } from 'node:fs/promises';
import path from 'node:path';
import { boardFolder } from '../src/local/board-folder.mjs';
import { runForwarder } from '../src/local/forwarding.mjs';
import { publish } from '../src/local/publication.mjs';
import { openRecordForWriting } from '../src/local/record-store.mjs';
import { writeInBoard } from './support/places/local/board-writes.mjs';
import { boardFolderInThisForm } from '../src/local/folder-opening.mjs';
import { acknowledgeRequest, ASKS, requestFileName, serialiseRequest } from '../src/forwarder/requests.mjs';
import { loadSqlite } from '../src/local/sqlite.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { newFact, newPost } from '../src/records.mjs';
import { GRANTS, MEMBERS } from './support/values/members.mjs';
import { newLocalBoard } from './support/places/local/board-factory.mjs';
import { boardFiles } from './support/places/local/board-files.mjs';
import { scratchFolders } from './support/places/scratch.mjs';
import { systemTiming } from './support/values/clock.mjs';
import { systemClock } from '../src/system-clock.mjs';

const newScratch = scratchFolders('board-backlog-');

const [builder, critic] = [MEMBERS.builder, MEMBERS.critic].map((id) => MemberId.parse(id));
const { DatabaseSync } = await loadSqlite();
/** The instant the backlog's posts and its publication's temporaries are stamped with, taken from no clock, as text and in milliseconds. */
const AT = '2026-12-08T10:00:00.000Z';
const AT_MS = 1_796_724_000_000;

describe("a member's acknowledgement, a request in its outbox like any other", () => {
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

  const post = async (text) => (await board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, text])).value.id;
  const acknowledgedByForwarder = () => eventually(signal, async () => (await board.forwarderLines()).reduce((sum, { pass }) => sum + (pass?.acknowledged ?? 0), 0), (count) => count === 1, 'the forwarder reports the acknowledgement recorded');
  const recordedAcknowledged = (id) => eventually(signal, () => files.unacknowledgedTo(critic), (waiting) => !waiting.includes(id), 'the record holds the acknowledgement');

  const listen = (timeout) => board.run(['listen', '--as', MEMBERS.critic, ...(timeout === undefined ? [] : ['--timeout', String(timeout)])]);

  test('an acknowledged message is not handed over again, before the forwarder records the acknowledgement, after it, or by a restarted forwarder', async () => {
    await board.start();
    const id = await post('once');
    const release = await board.holdDelivery();
    assert.equal((await listen()).value.id, id);
    assert.deepEqual((await listen(100)).value, { none: true });
    await release();
    await acknowledgedByForwarder();
    assert.deepEqual((await listen(100)).value, { none: true });
    await board.stop();
    await board.start();
    assert.deepEqual((await listen(300)).value, { none: true });
    assert.equal(typeof (await board.run(['facts', id, '--as', MEMBERS.critic])).value.delivered, 'string', 'the board still holds the message');
  });

  for (const [against, how] of [['IMMEDIATE', 'for writing'], ['EXCLUSIVE', 'for reading and writing']]) {
    test(`made while another connection holds the record ${how}, is written to the record once the record is let go, by the same forwarder`, async () => {
      await board.start();
      const id = await post('held');
      const taken = await board.port().take(critic);
      assert.equal(taken.message.id.toString(), id);
      const release = await board.holdDelivery({ against });
      await taken.ack();
      await release();
      assert.deepEqual(await recordedAcknowledged(id), []);
    });
  }

  test("a misconfigured member's waiting acknowledgements are left unread, while another member's posts are delivered", async () => {
    await board.grant({ members: { ...GRANTS.members, [MEMBERS.critic]: { ...GRANTS.members[MEMBERS.critic], user: 'no-such-user-b2' } } });
    const waiting = { message: BoardId.fresh(systemClock), fact: ASKS.acknowledge, attempt: BoardId.fresh(systemClock) };
    await files.placeInOutbox(critic, waiting, serialiseRequest(acknowledgeRequest()));
    await chmod(path.join(files.folder.outbox(critic), requestFileName(waiting)), 0o000);
    await board.start();
    assert.equal(typeof (await board.run(['facts', await post('past the waiting requests'), '--as', MEMBERS.critic])).value.delivered, 'string');
    await board.afterAPass(MARKER);
    assert.equal(typeof (await board.run(['facts', await post('and still forwarding'), '--as', MEMBERS.critic])).value.delivered, 'string');
    assert.deepEqual((await board.forwarderLines()).filter(({ pass }) => pass?.acknowledged > 0 || pass?.refused > 0), []);
    assert.equal((await files.outboxFiles(critic)).length, 1, 'the waiting acknowledgement is neither decided nor removed');
  });
});

/** A post between members the grants let, neither the critic whose acknowledgements the cases watch. */
const MARKER = { from: MEMBERS.builder, to: MEMBERS.orchestrator };

/** A board named this build's form, whose record holds a backlog of posts to the critic, none acknowledged in the record, decided in one transaction, and whose views show it, as a forwarder's pass leaves them. */
async function boardWithBacklog(count) {
  const folder = boardFolder(path.join(await newScratch(), 'board'));
  await boardFolderInThisForm(folder.root, systemTiming.clock.now);
  await writeInBoard(folder.root, path.join(folder.grants, 'members.json'), JSON.stringify(GRANTS), systemTiming.clock.now);
  const record = openRecordForWriting(folder.record, { clock: systemTiming.clock });
  const ids = Array.from({ length: count }, () => BoardId.fresh(systemClock));
  const at = AT;
  try {
    await record.decideAll(ids.map((id) => () => ({ outcome: 'recorded', records: [newPost({ id, from: builder, to: critic, text: 'waiting', verifiedBy: 'grants-alone', at, threadOf: () => undefined }), newFact({ fact: 'delivered', about: id, by: builder, at })] })));
    await publish(folder, record, { now: () => AT_MS });
  } finally {
    record.close();
  }
  return { folder, ids };
}

/** Replaces the stored text of every post in the record, so any read of a post's text fails. */
function unreadablePostTexts(file) {
  const database = new DatabaseSync(file);
  database.exec("UPDATE posts SET record = 'not a record'");
  database.close();
}

test("an idle forwarder's pass reads no post's text, neither of the backlog waiting for acknowledgement nor of an acknowledgement already recorded, and records each new acknowledgement", async (t) => {
  const { signal } = t;
  const { folder, ids } = await boardWithBacklog(50);
  unreadablePostTexts(folder.record);
  const files = boardFiles(folder.root, signal);
  const acknowledge = (id) => files.writeToOutbox(critic, { message: id, fact: 'acknowledged', attempt: BoardId.fresh(systemClock) }, serialiseRequest(acknowledgeRequest()));
  await acknowledge(ids[0]);
  const lines = [];
  const stopping = new AbortController();
  const running = runForwarder(folder.root, { watch: 20, emit: (line) => lines.push(line), signal: stopping.signal, timing: systemTiming });
  const acknowledgedSoFar = () => lines.reduce((sum, { pass }) => sum + (pass?.acknowledged ?? 0), 0);
  try {
    assert.equal(await eventually(signal, async () => acknowledgedSoFar(), (count) => count === 1), 1);
    await acknowledge(ids[1]);
    assert.equal(await eventually(signal, async () => acknowledgedSoFar(), (count) => count === 2), 2);
  } finally {
    stopping.abort();
  }
  assert.deepEqual(await running, { stopped: folder.root });
});
