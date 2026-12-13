import { describe, test, beforeEach, afterEach } from './watchdog.mjs';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { connect, credsAuthenticator } from '@nats-io/transport-node';
import { jetstream } from '@nats-io/jetstream';
import { Kvm } from '@nats-io/kv';
import { GRANTS, MEMBERS } from './contract/members.mjs';
import { wakeRecordContract } from './contract/wake-records.mjs';
import { newNatsBoard } from './nats/board-factory.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { openNatsBoard } from '../src/nats/adapter.mjs';
import { BUCKETS } from '../src/nats/layout.mjs';
import { SUBJECTS } from '../src/nats/subjects.mjs';
import { newFact, newPost, serialiseRecord } from '../src/records.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { SessionId } from '../src/session-id.mjs';
import { systemTiming } from './clock.mjs';
import { systemClock } from '../src/system-clock.mjs';
import { timeText } from '../src/time-forms.mjs';

const [critic, builder] = [MemberId.parse(MEMBERS.critic), MemberId.parse(MEMBERS.builder)];
const session = SessionId.parse('s');
/** Far longer than a look past a few hundred entries takes, so a look given it ends by finding, not by its deadline. */
const FINDS_WITHIN_MS = 60000;
/** The instant the cases' records are stamped with, taken from no clock. */
const AT_MS = 1_700_000_000_000;

wakeRecordContract(newNatsBoard, async (board, member) => {
  const { BOARD_CONFIG, BOARD_KEEPER } = board.envOf(member);
  return openNatsBoard(JSON.parse(await readFile(BOARD_CONFIG, 'utf8')), { BOARD_KEEPER }, systemTiming);
});

describe("the NATS board's wake record and looks, beyond what every board does", () => {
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
  const asAdmin = async (t) => {
    const nc = await connect({ servers: board.server.url, authenticator: credsAuthenticator(new TextEncoder().encode(board.server.admin)) });
    t.after(() => nc.close());
    return { nc, js: jetstream(nc) };
  };
  const post = async (text) => (await board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, text])).value;

  test("a member may not commit another member's wake, release its hand-overs, nor read its wake record", async (t) => {
    const port = await portOf(t, MEMBERS.builder);
    const criticsPort = await portOf(t, MEMBERS.critic);
    const handed = await post('handed to the critic');
    assert.equal(await criticsPort.commitWake(critic, { session, ids: [handed.id], at: AT_MS }), true);
    const refused = (error) => error instanceof BoardRefusal && error.code === 'not-granted';
    await assert.rejects(port.commitWake(critic, { session, ids: [], at: AT_MS + 1, follows: AT_MS }), refused);
    await assert.rejects(port.releaseHandOver(critic, { session, ids: [handed.id] }), refused);
    await assert.rejects(port.lastWake(critic), refused);
    assert.equal(await criticsPort.lastWake(critic), AT_MS);
    assert.equal(await criticsPort.nextUnread(critic, { session, timeout: 0 }), undefined, 'the hand-over stays');
  });

  test('a look that finds a message to hand over has removed every read message it passed over', async (t) => {
    const { nc, js } = await asAdmin(t);
    const at = timeText(AT_MS);
    const ids = Array.from({ length: 200 }, () => BoardId.fresh(systemClock));
    await Promise.all(ids.map((id) => js.publish(SUBJECTS.post({ to: critic, id, from: builder }), serialiseRecord(newPost({ id, from: builder, to: critic, text: 'read', verifiedBy: 'credential', at })))));
    await Promise.all(ids.map((id) => js.publish(SUBJECTS.fact('read', { to: critic, id, from: builder }), serialiseRecord(newFact({ fact: 'read', about: id, by: critic, at })))));
    const ready = await post('ready');
    const unreadEntries = async () => {
      const kv = await new Kvm(nc).open(BUCKETS.unread);
      let count = 0;
      for await (const key of await kv.keys(SUBJECTS.unreadOf(critic))) count += key === undefined ? 0 : 1;
      return count;
    };
    assert.equal(await unreadEntries(), 201);
    const found = await (await portOf(t, MEMBERS.critic)).nextUnread(critic, { session, timeout: FINDS_WITHIN_MS });
    assert.equal(found?.id.toString(), ready.id);
    assert.equal(await unreadEntries(), 1, 'only the message handed over keeps its entry');
  });
});
