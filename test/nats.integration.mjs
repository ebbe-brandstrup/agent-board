import { describe, test, beforeEach, afterEach, eventually, settles } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { a1Sender } from './support/places/contract/a1-sender.mjs';
import { a2Reads } from './support/places/contract/a2-reads.mjs';
import { a3Offline } from './support/places/contract/a3-offline.mjs';
import { a7Presence } from './support/places/contract/a7-presence.mjs';
import { a9Ids } from './support/places/contract/a9-ids.mjs';
import { a13Delivered } from './support/places/contract/a13-delivered.mjs';
import { tooLarge } from './support/places/contract/too-large.mjs';
import { showMessage } from './support/places/contract/show.mjs';
import { forwarders } from './support/places/contract/forwarders.mjs';
import { grantsFaults } from './support/places/contract/grants-faults.mjs';
import { a10Recorder } from './support/places/contract/a10-recorder.mjs';
import { a11Thread } from './support/places/contract/a11-thread.mjs';
import { newNatsBoard } from './support/places/nats/board-factory.mjs';
import { GRANTS, MEMBERS, RECORDER, RECORDER_GRANTS } from './support/values/members.mjs';
import { MemberId } from '../src/member-id.mjs';
import { SessionId } from '../src/session-id.mjs';
import { openNatsBoard } from '../src/nats/adapter.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { once } from 'node:events';
import { commandPath } from './support/places/commands.mjs';
import { connect, credsAuthenticator } from '@nats-io/transport-node';
import { jetstreamManager } from '@nats-io/jetstream';
import { BoardId } from '../src/ids.mjs';
import { newFact, newPost, serialiseRecord } from '../src/records.mjs';
import { SUBJECTS, VIEWS } from '../src/nats/subjects.mjs';
import { REQUESTS, STREAM } from '../src/nats/layout.mjs';
import { runBoard, startSupervised, valueOf } from './support/places/run-board.mjs';
import { latencyProxy } from './support/places/nats/latency-proxy.mjs';
import { recordWatching, viewTables } from './support/places/contract/recorder.mjs';
import { tmpdir } from 'node:os';
import { systemTiming } from './support/values/clock.mjs';
import { systemClock } from '../src/system-clock.mjs';
import { timeText } from '../src/time-forms.mjs';

/** The instant the cases' records and wakes are stamped with, taken from no clock. */
const AT_MS = 1_700_000_000_000;

for (const contractCase of [a1Sender, a2Reads, a3Offline, a7Presence, a9Ids, a13Delivered, tooLarge, showMessage, forwarders, grantsFaults, a10Recorder, a11Thread]) contractCase(newNatsBoard);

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

  test('a message taken and not acknowledged holds back the later ones, and is the one taken next', async (t) => {
    const posted = [];
    for (const text of ['first', 'second']) posted.push((await board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, text])).value.id);
    const critic = await portOf(MEMBERS.critic);
    t.after(critic.close);
    const taken = await critic.port.take(MemberId.parse(MEMBERS.critic), { timeout: 2000 });
    assert.equal(taken.message.id.toString(), posted[0]);
    assert.equal(await critic.port.take(MemberId.parse(MEMBERS.critic), { timeout: 500 }), undefined);
    await taken.ack();
    assert.equal((await critic.port.take(MemberId.parse(MEMBERS.critic), { timeout: 2000 })).message.id.toString(), posted[1]);
  });

  test("a post is unread for its recipient's sessions at once, with no member writing the view", async (t) => {
    const posted = (await board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'unread'])).value;
    const critic = await portOf(MEMBERS.critic);
    t.after(critic.close);
    const next = await critic.port.nextUnread(MemberId.parse(MEMBERS.critic), { session: SessionId.parse('s'), timeout: 2000 });
    assert.deepEqual([next?.id.toString(), next?.text], [posted.id, 'unread']);
  });

  test('the board gives its records only to a member that posts nothing, and refuses one that may post as not-granted', async (t) => {
    await board.grant(RECORDER_GRANTS, 'recorder');
    const posted = (await board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'in the history'])).value;
    const recorder = await portOf(RECORDER);
    t.after(recorder.close);
    const given = await recorder.port.records(MemberId.parse(RECORDER), {});
    assert.ok(given.records.some((record) => record.id?.toString() === posted.id), JSON.stringify(given.records));
    const builder = await portOf(MEMBERS.builder);
    t.after(builder.close);
    await assert.rejects(builder.port.records(MemberId.parse(MEMBERS.builder), {}), (error) => error instanceof BoardRefusal && error.code === 'not-granted');
  });

  test('a port once closed refuses every later operation as no-board, and connects no more', async () => {
    const critic = MemberId.parse(MEMBERS.critic);
    const used = await portOf(MEMBERS.critic);
    assert.equal(await used.port.mayPost(critic), true);
    await used.close();
    const neverUsed = await portOf(MEMBERS.critic);
    await neverUsed.close();
    for (const { port } of [used, neverUsed]) {
      await assert.rejects(port.mayPost(critic), (error) => error instanceof BoardRefusal && error.code === 'no-board');
    }
  });

  test('a listen waiting on the board settles as no-board, exit 1, once its server goes', async () => {
    const listening = runBoard(['listen', '--as', MEMBERS.critic, '--timeout', '60000'], board.envOf(MEMBERS.critic));
    await board.server.stop();
    const { status, value } = valueOf(await listening);
    assert.deepEqual([status, value.refused], [1, 'no-board']);
  });

  test('a receiver waiting on the board settles as no-board, exit 1, once its server goes', async (t) => {
    const { supervisor: receiver } = await startSupervised(process.execPath, [commandPath('board-receive'), '--as', MEMBERS.critic, '--harness', 'pi', '--session', 's', '--timeout', '60000'], { env: board.envOf(MEMBERS.critic), stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    receiver.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
    const closed = once(receiver, 'close');
    await board.server.stop();
    const [status] = await settles(t.signal, closed, 'the receiver ends once its server goes');
    assert.deepEqual([status, JSON.parse(stdout).refused], [1, 'no-board']);
  });

  test("a wait for a member's next unread message settles as no-board once its server goes", async (t) => {
    const critic = await portOf(MEMBERS.critic);
    t.after(() => critic.close().catch(() => {}));
    const waiting = critic.port.nextUnread(MemberId.parse(MEMBERS.critic), { session: SessionId.parse('s'), timeout: 60000 });
    const settled = assert.rejects(waiting, (error) => error instanceof BoardRefusal && error.code === 'no-board');
    await board.server.stop();
    await settled;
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

  test("each look past a backlog already handed to the run costs a listing rather than a request per message", async (t) => {
    const admin = await asAdmin(t);
    const js = admin.jetstream();
    const [critic, builder] = [MemberId.parse(MEMBERS.critic), MemberId.parse(MEMBERS.builder)];
    const session = SessionId.parse('s');
    const ids = Array.from({ length: 1000 }, () => BoardId.fresh(systemClock));
    await Promise.all(ids.map((id) => js.publish(SUBJECTS.post({ to: critic, id, from: builder }), JSON.stringify({ text: 'backlog' }))));
    const handing = await portOf(MEMBERS.critic);
    t.after(() => handing.close());
    await handing.port.commitWake(critic, { session, ids: ids.map(String), at: AT_MS });
    const looking = await proxiedPortOf(t, MEMBERS.critic);
    const requestsOfALook = async () => {
      const before = looking.published();
      assert.equal(await looking.port.nextUnread(critic, { session, timeout: 0 }), undefined);
      return looking.published() - before;
    };
    const looks = [];
    for (let look = 0; look < 4; look += 1) looks.push(await requestsOfALook());
    assert.ok(looks.every((requests) => requests < ids.length / 10), `${looks.join(', ')} requests for the looks, past ${ids.length} messages`);
  });

  /** Posts `count` messages to the critic that the board holds read and its unread bucket still holds. */
  const readAndUnsettled = async (t, count) => {
    const js = (await asAdmin(t)).jetstream();
    const [critic, builder] = [MemberId.parse(MEMBERS.critic), MemberId.parse(MEMBERS.builder)];
    const at = timeText(AT_MS);
    const ids = Array.from({ length: count }, () => BoardId.fresh(systemClock));
    await Promise.all(ids.map((id) => js.publish(SUBJECTS.post({ to: critic, id, from: builder }), serialiseRecord(newPost({ id, from: builder, to: critic, text: 'read', verifiedBy: 'credential', at })))));
    await Promise.all(ids.map((id) => js.publish(SUBJECTS.fact('read', { to: critic, id, from: builder }), serialiseRecord(newFact({ fact: 'read', about: id, by: critic, at })))));
  };

  /**
   * A member's port that reaches the server through a proxy, connected before it is handed over,
   * and a count of the requests it has made; every answer arrives `delayMs` late.
   */
  const proxiedPortOf = async (t, member, delayMs = 0) => {
    const proxy = await latencyProxy(board.server.url, { delayMs });
    t.after(() => proxy.close());
    const { BOARD_CONFIG, BOARD_KEEPER } = board.envOf(member);
    const opened = openNatsBoard({ ...JSON.parse(await readFile(BOARD_CONFIG, 'utf8')), server: proxy.url }, { BOARD_KEEPER }, systemTiming);
    t.after(() => opened.close());
    await opened.port.lastWake(MemberId.parse(member));
    return { port: opened.port, published: proxy.published };
  };

  test("a look past a backlog of messages read and not yet settled overruns its timeout by an entry's work, not by the backlog's", async (t) => {
    const [backlog, answerMs, timeout] = [200, 50, 1000];
    await readAndUnsettled(t, backlog);
    const looking = await proxiedPortOf(t, MEMBERS.critic, answerMs);
    const before = looking.published();
    assert.equal(await looking.port.nextUnread(MemberId.parse(MEMBERS.critic), { session: SessionId.parse('s'), timeout }), undefined);
    const requests = looking.published() - before;
    assert.ok(requests < backlog / 2, `${requests} requests in a ${timeout} ms look past ${backlog} entries each answered ${answerMs} ms late`);
  });

  test('looks with no time to wait each remove what they pass of a backlog of messages read and not yet settled, so one reaches the message behind it', async (t) => {
    const backlog = 40;
    await readAndUnsettled(t, backlog);
    const posted = await board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'ready']);
    const looking = await portOf(MEMBERS.critic);
    t.after(() => looking.close());
    const look = () => looking.port.nextUnread(MemberId.parse(MEMBERS.critic), { session: SessionId.parse('s'), timeout: 0 });
    let found;
    for (let looks = 0; found === undefined && looks <= backlog; looks += 1) found = await look();
    assert.equal(found?.id.toString(), posted.value.id);
  });

  test("a connection's first look, with no time to wait, finds the newest of a backlog of unread messages when the run was handed the rest", async (t) => {
    const js = (await asAdmin(t)).jetstream();
    const [critic, builder] = [MemberId.parse(MEMBERS.critic), MemberId.parse(MEMBERS.builder)];
    const ids = Array.from({ length: 500 }, () => BoardId.fresh(systemClock));
    for (const id of ids) await js.publish(SUBJECTS.post({ to: critic, id, from: builder }), serialiseRecord(newPost({ id, from: builder, to: critic, text: 'backlog', verifiedBy: 'credential', at: timeText(AT_MS) })));
    const session = SessionId.parse('s');
    const handing = await portOf(MEMBERS.critic);
    t.after(() => handing.close());
    await handing.port.commitWake(critic, { session, ids: ids.slice(0, -1).map(String), at: AT_MS });
    const looking = await portOf(MEMBERS.critic);
    t.after(() => looking.close());
    const found = await looking.port.nextUnread(critic, { session, timeout: 0 });
    assert.equal(found?.id.toString(), ids.at(-1).toString());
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

  test("a request found again after the board holds its outcome, as a forwarder stopped before removing it leaves it, is not recorded again", async (t) => {
    const jsm = await asAdmin(t);
    const builder = MemberId.parse(MEMBERS.builder);
    const resume = await board.pauseForwarders();
    const posting = board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'once']);
    const request = await eventually(t.signal, () => jsm.streams.getMessage(REQUESTS, { next_by_subj: SUBJECTS.requestsOf(builder), seq: 1 }).catch(() => null), (found) => found !== null);
    await resume();
    const posted = await posting;
    assert.equal(posted.status, 0, JSON.stringify(posted.value));
    await jsm.jetstream().publish(request.subject, request.data, { headers: request.header });
    await eventually(t.signal, () => jsm.streams.getMessage(REQUESTS, { next_by_subj: SUBJECTS.requestsOf(builder), seq: 1 }).catch(() => null), (found) => found === null);
    const listed = await board.run(['posts', '--as', MEMBERS.builder, '--from', MEMBERS.builder]);
    assert.deepEqual(listed.value.posts.map(({ id }) => id), [posted.value.id]);
    const heard = [];
    for (let next = await board.run(['listen', '--as', MEMBERS.critic, '--timeout', '1500']); !next.value.none; next = await board.run(['listen', '--as', MEMBERS.critic, '--timeout', '1500'])) heard.push(next.value.id);
    assert.deepEqual(heard, [posted.value.id]);
  });
});
