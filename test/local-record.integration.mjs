import { describe, test, beforeEach, afterEach, eventually } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { GRANTS, MEMBERS } from './support/values/members.mjs';
import { newLocalBoard } from './support/places/local/board-factory.mjs';
import { boardFiles } from './support/places/local/board-files.mjs';
import { liveForwarderRecords } from './support/places/local/forwarder-liveness.mjs';
import { BoardId } from '../src/ids.mjs';
import { systemClock } from '../src/system-clock.mjs';
import { isRunning, runProcess } from './support/places/run-board.mjs';

/**
 * A forwarder lease short enough to lapse while a case's forwarder is stopped, and long enough for a
 * running forwarder to keep on a loaded machine while a command runs: a command that finds the lease
 * lapsed starts another forwarder, which takes the board over.
 */
const SHORT_FORWARDER_LEASE_MS = 5000;
const STORE = new URL('../src/local/record-store.mjs', import.meta.url).href;
const HOLD = new URL('../src/local/record-hold.mjs', import.meta.url).href;
const RECORDS = new URL('../src/records.mjs', import.meta.url).href;
const IDS = new URL('../src/ids.mjs', import.meta.url).href;
const MEMBER_IDS = new URL('../src/member-id.mjs', import.meta.url).href;
const SYSTEM_CLOCK = new URL('../src/system-clock.mjs', import.meta.url).href;
/** The instant the posts a case records in a process of its own are stamped with, taken from no clock. */
const AT = '2026-12-08T10:00:00.000Z';

/** Makes the record where there is none and records one post in it, in a process of its own; resolves to its exit code and standard error. */
function decidedInOwnProcess(file, id) {
  const script = `
    const { mkdirSync } = await import('node:fs');
    const path = await import('node:path');
    mkdirSync(path.dirname(${JSON.stringify(file)}), { recursive: true });
    const { openRecordForWriting } = await import(${JSON.stringify(STORE)});
    const { RecordUnavailable } = await import(${JSON.stringify(HOLD)});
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
  /** The ids of the next `count` messages the critic is handed, each waited for, and then what a listen with a time limit answers. */
  const heardThenNone = async (count) => {
    const heard = [];
    while (heard.length < count) heard.push((await board.run(['listen', '--as', MEMBERS.critic])).value.id);
    return { heard, then: (await board.run(['listen', '--as', MEMBERS.critic, '--timeout', '1500'])).value };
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

  for (let trial = 1; trial <= 5; trial += 1) {
    test(`two writers making a fresh record at once both decide, and the record keeps each decision (trial ${trial})`, async () => {
      const ids = [BoardId.fresh(systemClock), BoardId.fresh(systemClock)];
      const outcomes = await Promise.all(ids.map((id) => decidedInOwnProcess(files.folder.record, id)));
      assert.deepEqual(outcomes.map(({ code, stderr }) => [code, stderr]), [[0, ''], [0, '']]);
      assert.deepEqual((await files.recordedPosts()).map(({ id }) => id.toString()).sort(), ids.map(String).sort());
    });
  }

  const delivered = (id) => eventually(signal, async () => (await board.run(['facts', id, '--as', MEMBERS.critic])).value.delivered, (at) => typeof at === 'string', `${id} is delivered`);
  const hasEnded = (pid) => eventually(signal, () => isRunning(pid), (running) => !running, `forwarder ${pid} has ended`);

  test("a forwarder resumed after another took over ends, leaving the successor's record, and the successor hands a post over; killed, its record lapses and a forwarder started after that does too", async () => {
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
    assert.equal(await isRunning(second), true);
    await delivered(posted.value.id);
    process.kill(second, 'SIGKILL');
    await eventually(signal, () => liveForwarderRecords(files.folder.forwarders), (live) => live.every(({ pid }) => pid !== String(second)), "the killed successor's record is not live");
    const postedAgain = await post('after the successor was killed, by a command that starts a forwarder where none is live');
    assert.equal(postedAgain.status, 0, JSON.stringify(postedAgain.value));
    await delivered(postedAgain.value.id);
    assert.deepEqual(await heardThenNone(2), { heard: [posted.value.id, postedAgain.value.id], then: { none: true } });
  });
});
