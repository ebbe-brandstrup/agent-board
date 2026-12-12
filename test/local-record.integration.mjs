import { describe, test, beforeEach, afterEach, eventually } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { GRANTS, MEMBERS } from './support/values/members.mjs';
import { newLocalBoard } from './support/places/local/board-factory.mjs';
import { boardFiles } from './support/places/local/board-files.mjs';
import { liveForwarderRecords } from './support/places/local/forwarder-liveness.mjs';
import { loadSqlite } from '../src/local/sqlite.mjs';
import { postRequest, serialiseRequest } from '../src/forwarder/requests.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { systemClock } from '../src/system-clock.mjs';
import { runProcess } from './support/places/run-board.mjs';

const builder = MemberId.parse(MEMBERS.builder);
const critic = MemberId.parse(MEMBERS.critic);
/** A forwarder lease short enough to lapse while a case's forwarder is stopped. */
const SHORT_FORWARDER_LEASE_MS = 1000;
const STORE = new URL('../src/local/record-store.mjs', import.meta.url).href;
const RECORDS = new URL('../src/records.mjs', import.meta.url).href;
const IDS = new URL('../src/ids.mjs', import.meta.url).href;
const MEMBER_IDS = new URL('../src/member-id.mjs', import.meta.url).href;
const SYSTEM_CLOCK = new URL('../src/system-clock.mjs', import.meta.url).href;
/** The instant the posts a case records in a process of its own are stamped with, taken from no clock. */
const AT = '2026-12-08T10:00:00.000Z';

/**
 * Starts a decision in a process of its own that records more than the connection's page cache
 * holds, so SQLite writes pages into the record before the commit and its rollback journal is hot,
 * and kills that process by SIGKILL before the decision commits.
 */
function killedMidDecision(file) {
  const script = `
    const { openRecordForWriting } = await import(${JSON.stringify(STORE)});
    const { newPost } = await import(${JSON.stringify(RECORDS)});
    const { BoardId } = await import(${JSON.stringify(IDS)});
    const { MemberId } = await import(${JSON.stringify(MEMBER_IDS)});
    const { systemClock } = await import(${JSON.stringify(SYSTEM_CLOCK)});
    const [from, to, at] = [MemberId.parse('run/builder'), MemberId.parse('run/critic'), ${JSON.stringify(AT)}];
    function* records() {
      for (let index = 0; index < 8; index += 1) yield newPost({ id: BoardId.fresh(systemClock), from, to, text: 'x'.repeat(1024 * 1024), verifiedBy: 'grants-alone', at, threadOf: () => undefined });
      process.kill(process.pid, 'SIGKILL');
    }
    await openRecordForWriting(${JSON.stringify(file)}, { clock: systemClock }).decide(() => ({ outcome: 'recorded', records: records() }));
  `;
  return spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' });
}

/** The extended result code a plain read-only open of the record ends with, or `'read'` where it reads. */
async function readOnlyOpenOf(file) {
  const { DatabaseSync } = await loadSqlite();
  try {
    const database = new DatabaseSync(file, { readOnly: true });
    database.prepare('SELECT count(*) FROM posts').get();
    database.close();
    return 'read';
  } catch (error) {
    return error.errcode;
  }
}

/** Makes the record where there is none and records one post in it, in a process of its own; resolves to its exit code and standard error. */
function decidedInOwnProcess(file, id) {
  const script = `
    const { mkdirSync } = await import('node:fs');
    const path = await import('node:path');
    mkdirSync(path.dirname(${JSON.stringify(file)}), { recursive: true });
    const { openRecordForWriting, RecordUnavailable } = await import(${JSON.stringify(STORE)});
    const { newFact, newPost } = await import(${JSON.stringify(RECORDS)});
    const { BoardId } = await import(${JSON.stringify(IDS)});
    const { MemberId } = await import(${JSON.stringify(MEMBER_IDS)});
    const { systemClock } = await import(${JSON.stringify(SYSTEM_CLOCK)});
    const [id, from, to, at] = [BoardId.parse(${JSON.stringify(id.toString())}), MemberId.parse('run/builder'), MemberId.parse('run/critic'), ${JSON.stringify(AT)}];
    const decision = () => ({ outcome: 'recorded', records: [newPost({ id, from, to, text: 'at once', verifiedBy: 'grants-alone', at, threadOf: () => undefined }), newFact({ fact: 'delivered', about: id, by: from, at })] });
    for (;;) {
      try {
        const record = openRecordForWriting(${JSON.stringify(file)}, { clock: systemClock });
        await record.decide(decision);
        record.close();
        break;
      } catch (error) {
        if (!(error instanceof RecordUnavailable)) throw error;
      }
    }
  `;
  return runProcess(process.execPath, ['--input-type=module', '-e', script], { env: process.env }).then(({ status, stderr }) => ({ code: status, stderr }));
}

describe("the local board's record, which only forwarders write", () => {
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
  const listenAll = async () => {
    const heard = [];
    for (;;) {
      const { value } = await board.run(['listen', '--as', MEMBERS.critic, '--timeout', '1500']);
      if (value.none) return heard;
      heard.push(value);
    }
  };
  /** The number of live forwarder records, once it is `count`. */
  const liveRecords = (count) => eventually(signal, async () => (await liveForwarderRecords(files.folder.forwarders)).length, (live) => live === count, `${count} forwarder records are live`);
  const recordExpired = () => eventually(signal, () => liveForwarderRecords(files.folder.forwarders), (live) => live.length === 0, 'no forwarder record is live');
  /** Replaces the case's board with one whose forwarders' leases lapse soon once they are stopped; the cases using it accept a post answered `queued`. */
  const replaceBoardWithShortLeases = async () => {
    await board.close();
    board = await newLocalBoard({ leases: { forwarder: SHORT_FORWARDER_LEASE_MS } });
    files = boardFiles(board.folder, signal);
    await board.grant(GRANTS);
  };
  const queuePost = (id, text) => files.writeToOutbox(builder, { message: id }, serialiseRequest(postRequest({ to: critic, text })));

  test('a decision a killed forwarder left in the record makes every command refuse no-board, until a forwarder started then rolls it back and the commands answer', async () => {
    await board.start();
    const { value: earlier } = await post('before the crash');
    await board.stop();
    const killed = killedMidDecision(files.folder.record);
    assert.equal(killed.signal, 'SIGKILL', killed.stderr);
    assert.equal(await readOnlyOpenOf(files.folder.record), 776, 'the rollback journal the decision left is hot');
    const commands = [['facts', earlier.id, '--as', MEMBERS.critic], ['posts', '--as', MEMBERS.builder, '--from', MEMBERS.builder], ['listen', '--as', MEMBERS.critic, '--timeout', '1000']];
    for (const args of commands) {
      const { status, value } = await board.run(args);
      assert.deepEqual([status, value.refused], [1, 'no-board'], args.join(' '));
    }
    await board.start();
    assert.equal(typeof (await board.run(['facts', earlier.id, '--as', MEMBERS.critic])).value.delivered, 'string');
    assert.deepEqual((await board.run(['posts', '--as', MEMBERS.builder, '--from', MEMBERS.builder])).value.posts.map(({ id }) => id), [earlier.id]);
    assert.deepEqual((await listenAll()).map(({ id }) => id), [earlier.id]);
  });

  for (let trial = 1; trial <= 5; trial += 1) {
    test(`two writers making a fresh record at once both decide, and each decision is kept (trial ${trial})`, async () => {
      const ids = [BoardId.fresh(systemClock), BoardId.fresh(systemClock)];
      const outcomes = await Promise.all(ids.map((id) => decidedInOwnProcess(files.folder.record, id)));
      assert.deepEqual(outcomes.map(({ code, stderr }) => [code, stderr]), [[0, ''], [0, '']]);
      assert.deepEqual((await files.recordedPosts()).map(({ id }) => id.toString()).sort(), ids.map(String).sort());
    });
  }

  const isRunning = (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      if (error.code === 'ESRCH') return false;
      throw error;
    }
  };
  const hasEnded = (pid) => eventually(signal, () => isRunning(pid), (running) => !running, `forwarder ${pid} has ended`);

  test("a forwarder resumed after another took over ends, leaving the successor's record, and the successor hands a post over; killed, its record lapses and a forwarder started then does too", async () => {
    await replaceBoardWithShortLeases();
    await board.start();
    const resumeFirst = await board.pauseForwarders();
    await recordExpired();
    await board.start();
    await resumeFirst();
    const [first, second] = await board.forwarderPids();
    await hasEnded(first);
    assert.equal(await liveRecords(1), 1, "the successor's record is live and the first's is gone");
    const posted = await post('after the first ended');
    assert.equal(posted.status, 0, JSON.stringify(posted.value));
    assert.equal(isRunning(second), true);
    process.kill(second, 'SIGKILL');
    await recordExpired();
    await board.start();
    const postedAgain = await post('after the successor was killed');
    assert.equal(postedAgain.status, 0, JSON.stringify(postedAgain.value));
    assert.deepEqual((await listenAll()).map(({ id }) => id), [posted.value.id, postedAgain.value.id]);
  });

  test('a forwarder resumed after another took over ends, and the successor hands each post over once, the board showing each delivered', async () => {
    await replaceBoardWithShortLeases();
    await board.start();
    const resumeFirst = await board.pauseForwarders();
    await recordExpired();
    await board.start();
    const release = await board.holdDelivery();
    await resumeFirst();
    const ids = Array.from({ length: 12 }, () => BoardId.fresh(systemClock)).sort((a, b) => a.toString().localeCompare(b.toString()));
    for (const id of ids) await queuePost(id, `post ${id}`);
    await release();
    const [first, second] = await board.forwarderPids();
    await hasEnded(first);
    assert.equal(await liveRecords(1), 1);
    const posted = await post('after the first ended');
    assert.equal(posted.status, 0, JSON.stringify(posted.value));
    const heard = (await listenAll()).map(({ id }) => id);
    assert.deepEqual([...heard].sort(), [...ids.map(String), posted.value.id].sort());
    assert.equal(heard.length, new Set(heard).size);
    for (const id of heard) assert.equal(typeof (await board.run(['facts', id, '--as', MEMBERS.critic])).value.delivered, 'string', id);
    assert.equal(isRunning(second), true, `forwarder ${second} still runs`);
  });

  test('a forwarder that finds the record held by another connection keeps running and keeps its lease, so a post waits for it and is not answered queued, and everything is delivered once the record is let go', async () => {
    const held = await newLocalBoard({ leases: { forwarder: SHORT_FORWARDER_LEASE_MS } });
    const heldFiles = boardFiles(held.folder, signal);
    const { DatabaseSync } = await loadSqlite();
    let holder;
    try {
      await held.grant(GRANTS);
      await held.start();
      holder = new DatabaseSync(heldFiles.folder.record);
      holder.exec('BEGIN EXCLUSIVE');
      const id = BoardId.fresh(systemClock);
      await heldFiles.writeToOutbox(builder, { message: id }, serialiseRequest(postRequest({ to: critic, text: 'held back' })));
      const expiries = [];
      await eventually(signal, async () => {
        const [live] = await liveForwarderRecords(heldFiles.folder.forwarders);
        if (live !== undefined && !expiries.includes(live.until)) expiries.push(live.until);
        return expiries.length;
      }, (renewals) => renewals >= 3, "the forwarder's record is renewed while the board's record is held");
      for (const pid of await held.forwarderPids()) assert.doesNotThrow(() => process.kill(pid, 0), `forwarder ${pid} still runs`);
      const posting = held.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'made while it is held']);
      holder.exec('COMMIT');
      const posted = await posting;
      assert.deepEqual([posted.status, posted.value.queued, typeof posted.value.id], [0, undefined, 'string']);
      for (const delivered of [id.toString(), posted.value.id]) {
        assert.equal(typeof (await eventually(signal, async () => (await held.run(['facts', delivered, '--as', MEMBERS.critic])).value, (facts) => facts.delivered !== undefined)).delivered, 'string');
      }
    } finally {
      if (holder?.isTransaction) holder.exec('ROLLBACK');
      holder?.close();
      await held.close();
    }
  });
});
