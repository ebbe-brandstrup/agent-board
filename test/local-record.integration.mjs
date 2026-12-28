import { describe, test, beforeEach, afterEach, eventually } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { GRANTS, MEMBERS } from './support/values/members.mjs';
import { LAPSES_ONLY_WHEN_TOLD } from './support/places/case-boards.mjs';
import { newLocalBoard } from './support/places/local/board-factory.mjs';
import { boardFiles } from './support/places/local/board-files.mjs';
import { liveForwarderRecords } from './support/places/local/forwarder-liveness.mjs';
import { isRunning } from './support/places/run-board.mjs';

describe("the local board's record, which only forwarders write", () => {
  let board;
  let files;
  let signal;
  beforeEach(async (t) => {
    signal = t.signal;
    board = await newLocalBoard({ leases: LAPSES_ONLY_WHEN_TOLD });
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
  const delivered = (id) => eventually(signal, async () => (await board.run(['facts', id, '--as', MEMBERS.critic])).value.delivered, (at) => typeof at === 'string', `${id} is delivered`);
  const hasEnded = (pid) => eventually(signal, () => isRunning(pid), (running) => !running, `forwarder ${pid} has ended`);

  test("a forwarder resumed after another took over ends, leaving the successor's record, and the successor hands a post over; killed, its record lapses and a forwarder started after that does too", async () => {
    await board.start();
    const resumeFirst = await board.pauseForwarders();
    await board.lapseForwarderLease();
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
    await hasEnded(second);
    await board.lapseForwarderLease();
    const postedAgain = await post('after the successor was killed, by a command that starts a forwarder where none is live');
    assert.equal(postedAgain.status, 0, JSON.stringify(postedAgain.value));
    await delivered(postedAgain.value.id);
    assert.deepEqual(await heardThenNone(2), { heard: [posted.value.id, postedAgain.value.id], then: { none: true } });
  });
});
