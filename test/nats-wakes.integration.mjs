import { describe, test, beforeEach, afterEach } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { GRANTS, MEMBERS } from './support/values/members.mjs';
import { wakeRecordContract } from './support/places/contract/wake-records.mjs';
import { newNatsBoard } from './support/places/nats/board-factory.mjs';
import { MemberId } from '../src/member-id.mjs';
import { openNatsBoard } from '../src/nats/adapter.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { SessionId } from '../src/session-id.mjs';
import { systemTiming } from './support/values/clock.mjs';

const critic = MemberId.parse(MEMBERS.critic);
const session = SessionId.parse('s');
/** The instant the cases' records are stamped with, taken from no clock. */
const AT_MS = 1_700_000_000_000;

wakeRecordContract(newNatsBoard, async (board, member) => {
  const { BOARD_CONFIG, BOARD_KEEPER } = board.envOf(member);
  return openNatsBoard(JSON.parse(await readFile(BOARD_CONFIG, 'utf8')), { BOARD_KEEPER }, systemTiming);
});

describe("the NATS board's wake record, beyond what every board does", () => {
  let board;
  beforeEach(async () => {
    board = await newNatsBoard();
    await board.grant(GRANTS);
    await board.start();
  });
  afterEach(() => board.close());

  const portOf = async (t, member) => {
    const { BOARD_CONFIG, BOARD_KEEPER } = board.envOf(member);
    const opened = openNatsBoard(JSON.parse(await readFile(BOARD_CONFIG, 'utf8')), { BOARD_KEEPER }, systemTiming);
    t.after(opened.close);
    return opened.port;
  };

  test("a member may not commit another member's wake, nor read its wake record", async (t) => {
    const port = await portOf(t, MEMBERS.builder);
    const refused = (error) => error instanceof BoardRefusal && error.code === 'not-granted';
    await assert.rejects(port.commitWake(critic, { session, ids: [], at: AT_MS }), refused);
    await assert.rejects(port.lastWake(critic), refused);
    assert.equal(await (await portOf(t, MEMBERS.critic)).lastWake(critic), undefined);
  });
});
