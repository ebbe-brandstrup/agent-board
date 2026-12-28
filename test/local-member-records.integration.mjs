import { describe, test, beforeEach, afterEach, eventually } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { GRANTS, MEMBERS } from './support/values/members.mjs';
import { newLocalBoard } from './support/places/local/board-factory.mjs';
import { boardFiles } from './support/places/local/board-files.mjs';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { runProcess } from './support/places/run-board.mjs';
import { boardFolder } from '../src/local/board-folder.mjs';
import { firstRecordFile, readOwnedRecord } from '../src/local/owned-record.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { memberRecordOf } from './support/places/local/decided-records.mjs';
import { SessionId } from '../src/session-id.mjs';

const critic = MemberId.parse(MEMBERS.critic);
const session = SessionId.parse('the-session');
/** Instants the events carry, taken from no clock. */
const AT_MS = 1_700_000_000_000;
const FAR_AHEAD_MS = 4_102_444_800_000;
const TURN_LEASE_MS = 600_000;

describe("the local board's writes of a member's record and the member's outbox", () => {
  let board;
  beforeEach(async () => {
    board = await newLocalBoard();
    await board.grant(GRANTS);
    await board.start();
  });
  afterEach(() => board.close());

  test("the receiver's and the turn's writes of the record leave the outbox's decided requests alone, and a heartbeat removes them", async ({ signal }) => {
    const files = boardFiles(board.folder, signal);
    const id = (await board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'to acknowledge'])).value.id;
    await (await board.port().take(critic)).ack();
    await eventually(signal, () => files.unacknowledgedTo(critic), (waiting) => !waiting.includes(id), 'the forwarder records the acknowledgement');
    await files.published();
    const decided = await files.outboxFiles(critic);
    assert.notDeepEqual(decided, [], 'the acknowledgement waits in the outbox, decided');

    const port = board.port();
    const receiver = BoardId.parse('01JF0000000000000000000000');
    await port.recordBaseline(critic, { kind: 'waiter-armed', session, at: AT_MS, waiter: receiver, until: FAR_AHEAD_MS });
    await port.recordLayer(critic, { kind: 'turn-started', session, at: AT_MS + 1, turnLease: TURN_LEASE_MS });
    await port.recordLayer(critic, { kind: 'turn-ended', session, at: AT_MS + 2 });
    assert.deepEqual(await files.outboxFiles(critic), decided);

    await port.heartbeat(critic, TURN_LEASE_MS);
    assert.deepEqual(await files.outboxFiles(critic), []);
  });

  test("an event the record leaves out leaves the record at the version it was, unwritten", async ({ signal }) => {
    const port = board.port();
    const receiver = BoardId.parse('01JF0000000000000000000000');
    await port.recordBaseline(critic, { kind: 'waiter-armed', session, at: AT_MS, waiter: receiver, until: FAR_AHEAD_MS });
    await port.recordLayer(critic, { kind: 'turn-started', session, at: AT_MS + 2, turnLease: TURN_LEASE_MS });
    const place = boardFiles(board.folder, signal).folder.memberRecord(critic);
    const before = await readOwnedRecord(place);
    const retired = BoardId.parse('01JF0000000000000000000001');
    await port.recordBaseline(critic, { kind: 'renewed', session, at: AT_MS + 1, waiter: retired, until: FAR_AHEAD_MS + 1 });
    await port.recordLayer(critic, { kind: 'turn-ended', session, at: AT_MS + 1 });
    assert.deepEqual(await readOwnedRecord(place), before);
    assert.equal((await memberRecordOf(board.folder, critic)).turn, 'in');
  });
});

describe("a member's record that is not a file the board wrote", () => {
  let board;
  beforeEach(async () => {
    board = await newLocalBoard();
    await board.grant(GRANTS);
    await board.start();
  });
  afterEach(() => board.close());

  test("a member's record whose version file is a named pipe is read as damaged, and the reading command answers", async () => {
    const pipe = firstRecordFile(boardFolder(board.folder).memberRecord(critic));
    await mkdir(path.dirname(pipe), { recursive: true });
    assert.equal((await runProcess('mkfifo', [pipe], { env: process.env })).status, 0);
    const { status, value } = await board.run(['present', MEMBERS.critic]);
    assert.deepEqual([status, value.present], [0, false], JSON.stringify(value));
  });
});
