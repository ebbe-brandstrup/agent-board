import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { GRANTS, MEMBERS } from './contract/members.mjs';
import { eventually, newLocalBoard } from './local/board-factory.mjs';
import { readdir } from 'node:fs/promises';
import { openLocalBoard } from '../src/local/adapter.mjs';
import { boardFolder } from '../src/local/board-folder.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { SessionId } from '../src/session-id.mjs';

const critic = MemberId.parse(MEMBERS.critic);
const [session, otherSession] = [SessionId.parse('session-one'), SessionId.parse('session-two')];

describe("the local board's unread posts to a member", () => {
  let board;
  let port;
  beforeEach(async () => {
    board = await newLocalBoard();
    await board.grant(GRANTS);
    await board.start();
    port = openLocalBoard(board.folder);
  });
  afterEach(() => board.close());
  const post = async (text) => (await board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, text])).value;
  const nextId = async (options) => (await port.nextUnread(critic, { session, timeout: 300, ...options }))?.id.toString();
  const handOver = (id, to = session) => port.recordHandOver(critic, to, BoardId.parse(id));
  const handOversFolder = () => boardFolder(board.folder).handOvers(critic);
  const recordedHandOvers = async () => (await readdir(handOversFolder()).catch(() => [])).sort();
  const recordsOf = (pairs) => pairs.map(([id, to]) => `${id}.${to}`).sort();

  test('the next unread is the oldest post to the member that is not read, and it stays next until it is', async () => {
    const [first, second] = [await post('one'), await post('two')];
    assert.equal(await nextId(), first.id);
    assert.equal(await nextId(), first.id);
    await board.run(['read', first.id, '--as', MEMBERS.critic]);
    assert.equal(await nextId(), second.id);
    const message = await port.nextUnread(critic, { session, timeout: 300 });
    assert.deepEqual([message.from.toString(), message.thread.toString(), message.text], [MEMBERS.builder, second.thread, 'two']);
  });

  test('a post handed over to a session is left out for that session alone, read or not', async () => {
    const [first, second] = [await post('one'), await post('two')];
    assert.equal(await handOver(first.id), true);
    assert.equal(await nextId(), second.id);
    assert.equal(await nextId({ session: otherSession }), first.id);
    assert.equal(await handOver(second.id), true);
    assert.equal(await nextId(), undefined);
  });

  test('a hand-over is recorded once for each session and message: recording it again answers that it was already made', async () => {
    const posted = await post('once');
    assert.deepEqual([await handOver(posted.id), await handOver(posted.id)], [true, false]);
    assert.deepEqual([await handOver(posted.id, otherSession), await handOver(posted.id, otherSession)], [true, false]);
    const racing = await Promise.all(Array.from({ length: 8 }, () => handOver(posted.id, SessionId.parse('racing'))));
    assert.deepEqual(racing.filter(Boolean), [true]);
  });

  test("arming a receiver removes the member's hand-over records of the messages it has read, and keeps the rest", async () => {
    const [read, unread] = [await post('read'), await post('unread')];
    for (const id of [read.id, unread.id]) for (const to of [session, otherSession]) await handOver(id, to);
    await board.run(['read', read.id, '--as', MEMBERS.critic]);
    assert.equal((await recordedHandOvers()).length, 4, 'a read leaves its records for the next arm');
    await port.armReceiver(critic, BoardId.fresh());
    assert.deepEqual(await recordedHandOvers(), recordsOf([[unread.id, session], [unread.id, otherSession]]));
    assert.equal(await nextId(), undefined);
  });

  test('arming keeps the records of a message whose read the record does not hold, as one posted after the receiver looked at the record', async () => {
    const [unread, notYetInTheRecord] = [(await post('unread')).id, BoardId.fresh().toString()];
    for (const id of [unread, notYetInTheRecord]) await handOver(id);
    await port.armReceiver(critic, BoardId.fresh());
    assert.deepEqual(await recordedHandOvers(), recordsOf([[unread, session], [notYetInTheRecord, session]]));
  });

  test('arming removes the records of a message whose read was queued and has since been recorded', async () => {
    const posted = await post('read while the board is down');
    await handOver(posted.id);
    await board.stop();
    assert.deepEqual((await board.run(['read', posted.id, '--as', MEMBERS.critic])).value, { read: posted.id, queued: true });
    assert.deepEqual(await recordedHandOvers(), recordsOf([[posted.id, session]]));
    await board.start();
    await eventually(AbortSignal.timeout(20_000), async () => (await board.run(['facts', posted.id, '--as', MEMBERS.critic])).value, ({ read }) => read !== undefined);
    await port.armReceiver(critic, BoardId.fresh());
    assert.deepEqual(await recordedHandOvers(), []);
  });

  test("arming never fails because a receiver records a hand-over of a read message while that message's records are removed", async () => {
    const posted = await post('read, and still being recorded');
    await board.run(['read', posted.id, '--as', MEMBERS.critic]);
    for (let round = 0; round < 100; round += 1) {
      for (let n = 0; n < 50; n += 1) await handOver(posted.id, SessionId.parse(`earlier-${round}-${n}`));
      await Promise.all([port.armReceiver(critic, BoardId.fresh()), handOver(posted.id, SessionId.parse(`racing-${round}`))]);
    }
  });

  test("a new run of a session starts with none of the session's hand-overs, so it is handed again what it never read, and other sessions keep theirs", async () => {
    const [first, second] = [await post('one'), await post('two')];
    for (const to of [session, otherSession]) await handOver(first.id, to);
    await handOver(second.id);
    await port.startRun(critic, session);
    assert.equal(await nextId(), first.id);
    assert.equal(await handOver(first.id), true);
    assert.equal(await nextId(), second.id);
    assert.equal(await nextId({ session: otherSession }), second.id);
  });

  test('a new run of a session with no hand-overs recorded, on a board that has none, starts with none', async () => {
    await port.startRun(critic, session);
    const posted = await post('after the start');
    assert.equal(await nextId(), posted.id);
  });

  test('a read the member has asked for while no forwarder runs is answered queued, leaves the message unread until it is recorded, and is recorded once one runs', async () => {
    const posted = await post('read while the board is down');
    await board.stop();
    const started = Date.now();
    assert.deepEqual(await board.run(['read', posted.id, '--as', MEMBERS.critic]), { status: 0, value: { read: posted.id, queued: true } });
    assert.ok(Date.now() - started < 3000, `${Date.now() - started} ms`);
    assert.equal(await nextId(), posted.id);
    await board.start();
    const facts = await eventually(AbortSignal.timeout(20_000), async () => (await board.run(['facts', posted.id, '--as', MEMBERS.critic])).value, ({ read }) => read !== undefined);
    assert.equal(typeof facts.read, 'string');
    assert.equal(await nextId(), undefined);
  });

  test('a read the forwarder has not decided within its bound is answered queued', async () => {
    const posted = await post('read while the board is slow');
    const release = await board.holdDelivery();
    try {
      assert.deepEqual(await board.run(['read', posted.id, '--as', MEMBERS.critic]), { status: 0, value: { read: posted.id, queued: true } });
    } finally {
      await release();
    }
  });

  test('acknowledging a post through listen does not settle it as read', async () => {
    const posted = await post('listened to');
    assert.equal((await board.run(['listen', '--as', MEMBERS.critic, '--timeout', '2000'])).value.id, posted.id);
    assert.equal(await nextId(), posted.id);
  });

  test('a wait with nothing unread ends with none at its timeout, and a post made during it ends it', async () => {
    const started = Date.now();
    assert.equal(await nextId({ timeout: 400 }), undefined);
    assert.ok(Date.now() - started >= 400);
    const waiting = port.nextUnread(critic, { session, timeout: 20_000 });
    const posted = await post('during the wait');
    assert.equal((await waiting).id.toString(), posted.id);
  });
});
