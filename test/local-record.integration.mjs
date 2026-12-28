import { describe, test, beforeEach, afterEach, eventually, WATCHDOG_MS } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { GRANTS, MEMBERS } from './support/values/members.mjs';
import { newLocalBoard } from './support/places/local/board-factory.mjs';
import { boardFiles } from './support/places/local/board-files.mjs';
import { liveForwarderRecords } from './support/places/local/forwarder-liveness.mjs';
import { writerInBoard } from '../src/local/board-folders.mjs';
import { parseForwarderRecord, serialiseForwarderRecord } from '../src/local/forwarder-record.mjs';
import { commitOwnedRecord, readOwnedRecord } from '../src/local/owned-record.mjs';
import { systemClock } from '../src/system-clock.mjs';
import { timeText } from '../src/time-forms.mjs';
import { isRunning } from './support/places/run-board.mjs';

/**
 * The lease of a forwarder that is to lapse while it is stopped. Only that forwarder has it, and
 * nothing else runs on the board until it has lapsed, so its length decides nothing.
 */
const SOON_LAPSED_MS = 300;
/** The lease of a forwarder that is to keep the board: no case lasts as long, however slow the machine. */
const NEVER_LAPSED_MS = 10 * WATCHDOG_MS;
/** A time long past, whatever the board's clock says. */
const LONG_AGO_MS = 1_000;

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
  /** Gives every forwarder and command started from now on a forwarder lease of `length`; those already running keep theirs. */
  const setForwarderLease = async (length) => {
    const { BOARD_CONFIG: config } = board.envOf();
    await writeFile(config, JSON.stringify({ ...JSON.parse(await readFile(config, 'utf8')), leases: { forwarder: length } }));
  };
  /** Leaves the lease of a forwarder that has ended as it is once its length has passed. */
  const leaseRunOut = async () => {
    const { folder } = files;
    const { text, version } = await readOwnedRecord(folder.forwarderLease);
    const lapsed = serialiseForwarderRecord({ ...parseForwarderRecord(text), until: timeText(LONG_AGO_MS) });
    assert.equal(await commitOwnedRecord(writerInBoard(folder.root, folder.forwarders), folder.forwarderLease, version, lapsed, systemClock.now), true);
  };

  const delivered = (id) => eventually(signal, async () => (await board.run(['facts', id, '--as', MEMBERS.critic])).value.delivered, (at) => typeof at === 'string', `${id} is delivered`);
  const hasEnded = (pid) => eventually(signal, () => isRunning(pid), (running) => !running, `forwarder ${pid} has ended`);

  test("a forwarder resumed after another took over ends, leaving the successor's record, and the successor hands a post over; killed, its record lapses and a forwarder started after that does too", async () => {
    await setForwarderLease(SOON_LAPSED_MS);
    await board.start();
    const resumeFirst = await board.pauseForwarders();
    await recordExpired();
    await setForwarderLease(NEVER_LAPSED_MS);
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
    await leaseRunOut();
    const postedAgain = await post('after the successor was killed, by a command that starts a forwarder where none is live');
    assert.equal(postedAgain.status, 0, JSON.stringify(postedAgain.value));
    await delivered(postedAgain.value.id);
    assert.deepEqual(await heardThenNone(2), { heard: [posted.value.id, postedAgain.value.id], then: { none: true } });
  });
});
