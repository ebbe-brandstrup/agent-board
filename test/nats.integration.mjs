import { describe, test, beforeEach, afterEach, eventually } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { a1Sender } from './support/places/contract/a1-sender.mjs';
import { a2Reads } from './support/places/contract/a2-reads.mjs';
import { a3Offline } from './support/places/contract/a3-offline.mjs';
import { a7Presence } from './support/places/contract/a7-presence.mjs';
import { a9Ids } from './support/places/contract/a9-ids.mjs';
import { a13Delivered, answerWithoutId, readByOneWhoMayNotReadItIsAnsweredAsAnAbsentId } from './support/places/contract/a13-delivered.mjs';
import { freshBoardForEachTest } from './support/places/contract/fresh-board.mjs';
import { tooLarge } from './support/places/contract/too-large.mjs';
import { forwarders } from './support/places/contract/forwarders.mjs';
import { grantsFaults } from './support/places/contract/grants-faults.mjs';
import { a10Recorder } from './support/places/contract/a10-recorder.mjs';
import { a11Thread } from './support/places/contract/a11-thread.mjs';
import { newNatsBoard } from './support/places/nats/board-factory.mjs';
import { GRANTS, MEMBERS, RECORDER_GRANTS } from './support/values/members.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { SessionId } from '../src/session-id.mjs';
import { openNatsBoard } from '../src/nats/adapter.mjs';
import { connect, credsAuthenticator } from '@nats-io/transport-node';
import { jetstreamManager } from '@nats-io/jetstream';
import { SUBJECTS, VIEWS } from '../src/nats/subjects.mjs';
import { REQUESTS, STREAM } from '../src/nats/layout.mjs';
import { runBoard, valueOf } from './support/places/run-board.mjs';
import { recordWatching, viewTables } from './support/places/contract/recorder.mjs';
import { tmpdir } from 'node:os';
import { systemTiming } from './support/values/clock.mjs';
import { systemClock } from '../src/system-clock.mjs';

for (const contractCase of [a1Sender, a2Reads, a3Offline, a7Presence, a9Ids, a13Delivered, tooLarge, forwarders, grantsFaults, a10Recorder, a11Thread]) contractCase(newNatsBoard);

const isRunning = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('the NATS board', () => {
  let board;
  beforeEach(async () => {
    board = await newNatsBoard();
    await board.grant(GRANTS);
    await board.start();
  });
  afterEach(() => board.close());

  const portOf = async (member) => {
    const { BOARD_CONFIG, BOARD_KEEPER } = board.envOf(member);
    return openNatsBoard(JSON.parse(await readFile(BOARD_CONFIG, 'utf8')), { BOARD_KEEPER }, systemTiming);
  };

  test('a listen waiting on the board settles as no-board, exit 1, once its server goes', async () => {
    const listening = runBoard(['listen', '--as', MEMBERS.critic, '--timeout', '60000'], board.envOf(MEMBERS.critic));
    await board.server.stop();
    const { status, value } = valueOf(await listening);
    assert.deepEqual([status, value.refused], [1, 'no-board']);
  });

  const asAdmin = async (t) => {
    const nc = await connect({ servers: board.server.url, authenticator: credsAuthenticator(new TextEncoder().encode(board.server.admin)) });
    t.after(() => nc.close());
    return jetstreamManager(nc);
  };
  const consumerNames = async (jsm) => {
    const names = [];
    for await (const stream of jsm.streams.list()) {
      for await (const consumer of jsm.consumers.list(stream.config.name)) names.push(`${stream.config.name}/${consumer.name}`);
    }
    return names.sort();
  };

  test('a receiver waiting with nothing to hand over makes no consumer on the server while it waits', async (t) => {
    const admin = await asAdmin(t);
    const critic = await portOf(MEMBERS.critic);
    t.after(() => critic.close());
    const seen = new Set(await consumerNames(admin));
    let settled = false;
    const waiting = critic.port.nextUnread(MemberId.parse(MEMBERS.critic), { session: SessionId.parse('s'), timeout: 4000 }).finally(() => { settled = true; });
    while (!settled) for (const name of await consumerNames(admin)) seen.add(name);
    assert.equal(await waiting, undefined);
    const viewsOfTheMember = SUBJECTS.views(MemberId.parse(MEMBERS.critic));
    const others = [...seen].filter((name) => !viewsOfTheMember.includes(name.slice(name.indexOf('/') + 1)));
    assert.deepEqual(others, [], 'a consumer on the server that is not one of the member\'s own views');
  });

  test("more of a member's waits at once than it has views each settle by their timeout", async (t) => {
    const critic = MemberId.parse(MEMBERS.critic);
    const ports = await Promise.all(Array.from({ length: VIEWS + 1 }, () => portOf(MEMBERS.critic)));
    t.after(() => Promise.all(ports.map((one) => one.close())));
    const waits = await Promise.all(ports.map(({ port }, index) => port.nextUnread(critic, { session: SessionId.parse(`s${index}`), timeout: 1000 })));
    assert.deepEqual(waits, Array(VIEWS + 1).fill(undefined));
  });

  test("a member's waits that ended leave every view free, so its next wait finds what is unread", async (t) => {
    const critic = MemberId.parse(MEMBERS.critic);
    for (let index = 0; index < VIEWS; index += 1) {
      const ended = await portOf(MEMBERS.critic);
      await ended.port.nextUnread(critic, { session: SessionId.parse(`s${index}`), timeout: 0 });
      await ended.close();
    }
    const posted = await board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'waiting for you']);
    const next = await portOf(MEMBERS.critic);
    t.after(() => next.close());
    const found = await next.port.nextUnread(critic, { session: SessionId.parse('next'), timeout: 1000 });
    assert.equal(found?.id.toString(), posted.value.id);
  });

  test("a forwarder whose server answers slower than a request may wait goes on forwarding once the server answers again", async () => {
    const [forwarder] = board.forwarderPids();
    const resume = await board.server.pause();
    const posting = board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'while the server is stopped']);
    await resume();
    const posted = await posting;
    assert.equal(posted.status, 0, JSON.stringify(posted.value));
    assert.doesNotThrow(() => process.kill(forwarder, 0), 'the forwarder still runs');
  });

  test('a board named by tls:// is not reached over a connection the server does not encrypt, and says so as no-board', async () => {
    const env = board.envOf(MEMBERS.builder);
    const plain = JSON.parse(await readFile(env.BOARD_CONFIG, 'utf8'));
    const encrypted = path.join(path.dirname(env.BOARD_CONFIG), 'encrypted.json');
    await writeFile(encrypted, JSON.stringify({ ...plain, server: plain.server.replace(/^nats:/, 'tls:') }));
    const listed = await runBoard(['posts', '--as', MEMBERS.builder, '--from', MEMBERS.builder], { ...env, BOARD_CONFIG: encrypted });
    const { status, value } = valueOf(listed);
    assert.deepEqual([status, value.refused], [1, 'no-board'], JSON.stringify(value));
    assert.match(value.why, /encrypted/);
  });

  test("a request whose outcome the board refuses to store for its limits ends the forwarder with that refusal, stays in its slot, and is recorded once the board takes outcomes again", async (t) => {
    const jsm = await asAdmin(t);
    const builder = MemberId.parse(MEMBERS.builder);
    const [forwarder] = board.forwarderPids();
    await jsm.jetstream().publish('board.filler', '');
    const { config, state } = await jsm.streams.info(STREAM);
    await jsm.streams.update(STREAM, { ...config, max_msgs: state.messages });
    const posted = await board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'kept']);
    assert.deepEqual([posted.status, posted.value.queued], [0, 'no-forwarder'], JSON.stringify(posted.value));
    await eventually(t.signal, async () => isRunning(forwarder), (running) => !running);
    const last = (await board.forwarderLines()).at(-1);
    assert.deepEqual([last.refused, /maximum messages/.test(last.why)], ['board-failed', true], JSON.stringify(last));
    const request = await jsm.streams.getMessage(REQUESTS, { next_by_subj: SUBJECTS.requestsOf(builder), seq: 1 }).catch(() => null);
    assert.notEqual(request, null, 'the request is still in its slot');
    await board.stop();
    await jsm.streams.update(STREAM, config);
    await board.start();
    const facts = await eventually(t.signal, () => board.run(['facts', posted.value.id, '--as', MEMBERS.critic]), (shown) => shown.value.delivered !== undefined);
    assert.equal(facts.status, 0);
  });

  test('a forwarder whose server is restarted under it goes on forwarding once the server is back', async (t) => {
    const [forwarder] = board.forwarderPids();
    await board.server.restart();
    const posted = await board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'after the restart']);
    assert.equal(typeof posted.value.id, 'string', JSON.stringify(posted.value));
    await eventually(t.signal, () => board.run(['facts', posted.value.id, '--as', MEMBERS.critic]), (shown) => shown.value.delivered !== undefined);
    assert.ok(isRunning(forwarder), 'the same forwarder still runs');
  });

  test('a watching recorder goes on recording once its server is back', async (t) => {
    await board.grant(RECORDER_GRANTS, 'recorder');
    const folder = await mkdtemp(path.join(tmpdir(), 'board-recorder-'));
    t.after(() => rm(folder, { recursive: true, force: true }));
    const view = path.join(folder, 'board.sqlite');
    const stop = await recordWatching(board, view);
    t.after(stop);
    const before = await board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'before the restart']);
    const ids = () => {
      try {
        return viewTables(view).messages.map(({ id }) => id);
      } catch {
        return [];
      }
    };
    await eventually(t.signal, async () => ids(), (held) => held.includes(before.value.id));
    await board.server.restart();
    const after = await board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'after the restart']);
    assert.equal(after.status, 0, JSON.stringify(after.value));
    await eventually(t.signal, async () => ids(), (held) => held.includes(after.value.id));
  });

  test('a post whose connection closes once its request is written reaches the board again, answers with its id, queued where its forwarder is paused, and is delivered once', async (t) => {
    const jsm = await asAdmin(t);
    const resume = await board.pauseForwarders();
    const posting = board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'cut short']);
    await eventually(t.signal, () => jsm.streams.getMessage(REQUESTS, { next_by_subj: SUBJECTS.requestsOf(MemberId.parse(MEMBERS.builder)), seq: 1 }).catch(() => null), (request) => request !== null, "the post's request is written to the board");
    await board.server.restart();
    const { status, value } = await posting;
    await resume();
    assert.deepEqual([status, value.refused, typeof value.id], [0, undefined, 'string'], JSON.stringify(value));
    assert.ok(value.queued !== undefined || value.thread !== undefined, JSON.stringify(value));
    await eventually(t.signal, () => board.run(['facts', value.id, '--as', MEMBERS.critic]), (shown) => shown.value.delivered !== undefined);
    const { posts } = (await board.run(['posts', '--as', MEMBERS.builder, '--from', MEMBERS.builder])).value;
    assert.deepEqual(posts.map(({ id }) => id), [value.id]);
  });
});

/**
 * What a member's credential answers about a message it may not read, on the NATS board, where the
 * server's permissions refuse it. On the local board the same answers are the visibility core's
 * (`test/message-shown.test.mjs`).
 */
describe('board show: one message by its id, under the reader’s grants', () => {
  const board = freshBoardForEachTest({ beforeEach, afterEach }, newNatsBoard);
  const { orchestrator, builder, critic, outsider } = MEMBERS;

  test('its recipient, its sender and a reader granted the sender’s traffic are shown the whole message', async () => {
    const { value: posted } = await board().run(['post', '--from', builder, '--to', orchestrator, 'the whole text']);
    for (const reader of [orchestrator, builder, critic]) {
      const { status, value } = await board().run(['show', posted.id, '--as', reader]);
      assert.equal(status, 0, reader);
      assert.deepEqual([value.id, value.from, value.to, value.thread, value.text], [posted.id, builder, orchestrator, posted.thread, 'the whole text'], reader);
    }
  });

  test('a member neither party to the message nor granted its sender’s traffic is answered exactly as for an id the board does not hold', async () => {
    const { value: posted } = await board().run(['post', '--from', critic, '--to', builder, 'between us']);
    const absent = BoardId.fresh(systemClock).toString();
    for (const reader of [outsider, orchestrator.replace('orchestrator', 'nobody')]) {
      const unreadable = await board().run(['show', posted.id, '--as', reader]);
      const missing = await board().run(['show', absent, '--as', reader]);
      assert.equal(unreadable.status, 1, reader);
      assert.equal(unreadable.value.text, undefined, reader);
      assert.deepEqual(answerWithoutId(unreadable, posted.id), answerWithoutId(missing, absent), reader);
    }
    assert.equal((await board().run(['show', posted.id, '--as', outsider])).value.refused, 'unknown-message');
  });
});

describe('A13 delivered and read are facts on the board', () => {
  const board = freshBoardForEachTest({ beforeEach, afterEach }, newNatsBoard);
  const { orchestrator, builder, critic, outsider } = MEMBERS;

  test('a read by anyone but its recipient, or of a message the board does not hold, is refused while the board can record nothing', async () => {
    const { id } = (await board().run(['post', '--from', builder, '--to', critic, 'read me later'])).value;
    await board().stop();
    const sender = await board().run(['read', id, '--as', builder]);
    const unknown = await board().run(['read', BoardId.fresh(systemClock).toString(), '--as', critic]);
    assert.deepEqual([sender.status, sender.value.refused, unknown.status, unknown.value.refused], [1, 'not-granted', 1, 'unknown-message']);
    await readByOneWhoMayNotReadItIsAnsweredAsAnAbsentId(board(), id);
    assert.deepEqual(await board().run(['read', id, '--as', critic]), { status: 0, value: { read: id, queued: 'no-forwarder' } });
  });

  test('the facts of a message its reader may not read are answered exactly as those of a message the board does not hold', async () => {
    const { id } = (await board().run(['post', '--from', orchestrator, '--to', critic, 'between us'])).value;
    await board().run(['read', id, '--as', critic]);
    const absent = BoardId.fresh(systemClock).toString();
    for (const reader of [builder, outsider]) {
      const unreadable = await board().run(['facts', id, '--as', reader]);
      assert.deepEqual(answerWithoutId(unreadable, id), answerWithoutId(await board().run(['facts', absent, '--as', reader]), absent), reader);
    }
    assert.deepEqual(Object.keys((await board().run(['facts', id, '--as', orchestrator])).value).sort(), ['delivered', 'read']);
  });
});
