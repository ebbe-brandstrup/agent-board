import { describe, test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { a1Sender } from './contract/a1-sender.mjs';
import { a2Reads } from './contract/a2-reads.mjs';
import { a3Offline } from './contract/a3-offline.mjs';
import { a7Presence } from './contract/a7-presence.mjs';
import { a9Ids } from './contract/a9-ids.mjs';
import { a13Delivered } from './contract/a13-delivered.mjs';
import { tooLarge } from './contract/too-large.mjs';
import { showMessage } from './contract/show.mjs';
import { forwarders } from './contract/forwarders.mjs';
import { grantsFaults } from './contract/grants-faults.mjs';
import { a10Recorder } from './contract/a10-recorder.mjs';
import { a11Thread } from './contract/a11-thread.mjs';
import { newNatsBoard } from './nats/board-factory.mjs';
import { GRANTS, MEMBERS } from './contract/members.mjs';
import { MemberId } from '../src/member-id.mjs';
import { SessionId } from '../src/session-id.mjs';
import { openNatsBoard } from '../src/nats/adapter.mjs';
import { eventually } from './local/board-factory.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { setTimeout as sleep } from 'node:timers/promises';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { commandPath } from './commands.mjs';
import { connect, credsAuthenticator } from '@nats-io/transport-node';
import { jetstreamManager } from '@nats-io/jetstream';
import { BoardId } from '../src/ids.mjs';
import { newFact, newPost, serialiseRecord } from '../src/records.mjs';
import { SUBJECTS, VIEWS } from '../src/nats/subjects.mjs';
import { REQUESTS, STREAM } from '../src/nats/layout.mjs';
import { runBoard, valueOf } from './run-board.mjs';
import { latencyProxy } from './nats/latency-proxy.mjs';
import { RECORDER, RECORDER_GRANTS, recordWatching, viewTables } from './contract/recorder.mjs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { systemTiming } from './clock.mjs';
import { systemClock } from '../src/system-clock.mjs';

/** Long enough for a command to have reached the server and begun its wait. */
const WAITING_MS = 1500;
/** Far below every wait's own timeout, so a wait that ends within it ended because its connection did. */
const SETTLED_WITHIN_MS = 5000;
/** About five times what a look past a thousand handed messages takes, and well under a request per message. */
const LOOK_BOUND_MS = 2500;
/** How long a client waits for the server's answer to one request. */
const REQUEST_TIMEOUT_MS = 5000;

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
    await sleep(WAITING_MS);
    const stopped = Date.now();
    await board.server.stop();
    const { status, value } = valueOf(await listening);
    assert.deepEqual([status, value.refused], [1, 'no-board']);
    assert.ok(Date.now() - stopped < SETTLED_WITHIN_MS, `${Date.now() - stopped} ms`);
  });

  test('a receiver waiting on the board settles as no-board, exit 1, once its server goes', async () => {
    const receiver = spawn(process.execPath, [commandPath('board-receive'), '--as', MEMBERS.critic, '--harness', 'pi', '--session', 's', '--timeout', '60000'], { env: board.envOf(MEMBERS.critic), stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    receiver.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
    const closed = once(receiver, 'close');
    await sleep(WAITING_MS);
    const stopped = Date.now();
    await board.server.stop();
    const [status] = await closed;
    assert.deepEqual([status, JSON.parse(stdout).refused], [1, 'no-board']);
    assert.ok(Date.now() - stopped < SETTLED_WITHIN_MS, `${Date.now() - stopped} ms`);
  });

  test("a wait for a member's next unread message settles as no-board once its server goes", async (t) => {
    const critic = await portOf(MEMBERS.critic);
    t.after(() => critic.close().catch(() => {}));
    const waiting = critic.port.nextUnread(MemberId.parse(MEMBERS.critic), { session: SessionId.parse('s'), timeout: 60000 });
    const settled = assert.rejects(waiting, (error) => error instanceof BoardRefusal && error.code === 'no-board');
    await sleep(WAITING_MS);
    const stopped = Date.now();
    await board.server.stop();
    await settled;
    assert.ok(Date.now() - stopped < SETTLED_WITHIN_MS, `${Date.now() - stopped} ms`);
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
    const waiting = critic.port.nextUnread(MemberId.parse(MEMBERS.critic), { session: SessionId.parse('s'), timeout: 4000 });
    await sleep(WAITING_MS);
    const first = await consumerNames(admin);
    const seen = new Set(first);
    for (let sample = 0; sample < 5; sample += 1) {
      await sleep(400);
      for (const name of await consumerNames(admin)) seen.add(name);
    }
    assert.equal(await waiting, undefined);
    assert.deepEqual([...seen].sort(), first);
  });

  /** Well past a one-second wait's timeout, and well inside the lapse of a view its maker left behind. */
  const SETTLES_AFTER_ONE_SECOND_WITHIN_MS = 2500;

  test("more of a member's waits at once than it has views each settle by their timeout", async (t) => {
    const critic = MemberId.parse(MEMBERS.critic);
    const ports = await Promise.all(Array.from({ length: VIEWS + 1 }, () => portOf(MEMBERS.critic)));
    t.after(() => Promise.all(ports.map((one) => one.close())));
    const started = Date.now();
    const waits = await Promise.all(ports.map(async ({ port }, index) => {
      assert.equal(await port.nextUnread(critic, { session: SessionId.parse(`s${index}`), timeout: 1000 }), undefined);
      return Date.now() - started;
    }));
    assert.ok(Math.max(...waits) < SETTLES_AFTER_ONE_SECOND_WITHIN_MS, `${waits.join(', ')} ms`);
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
    await handing.port.commitWake(critic, { session, ids: ids.map(String), at: Date.now() });
    const looking = await portOf(MEMBERS.critic);
    t.after(() => looking.close());
    const timedLook = async () => {
      const started = Date.now();
      assert.equal(await looking.port.nextUnread(critic, { session, timeout: 0 }), undefined);
      return Date.now() - started;
    };
    const looks = [];
    for (let look = 0; look < 4; look += 1) looks.push(await timedLook());
    assert.ok(looks.every((took) => took < LOOK_BOUND_MS), `${looks.join(', ')} ms for the looks`);
  });

  /** Posts `count` messages to the critic that the board holds read and its unread bucket still holds. */
  const readAndUnsettled = async (t, count) => {
    const js = (await asAdmin(t)).jetstream();
    const [critic, builder] = [MemberId.parse(MEMBERS.critic), MemberId.parse(MEMBERS.builder)];
    const at = new Date().toISOString();
    const ids = Array.from({ length: count }, () => BoardId.fresh(systemClock));
    await Promise.all(ids.map((id) => js.publish(SUBJECTS.post({ to: critic, id, from: builder }), serialiseRecord(newPost({ id, from: builder, to: critic, text: 'read', verifiedBy: 'credential', at })))));
    await Promise.all(ids.map((id) => js.publish(SUBJECTS.fact('read', { to: critic, id, from: builder }), serialiseRecord(newFact({ fact: 'read', about: id, by: critic, at })))));
  };

  /** A member's port whose every answer from the server arrives `delayMs` late, connected before it is handed over. */
  const slowPortOf = async (t, member, delayMs) => {
    const proxy = await latencyProxy(board.server.url, { delayMs });
    t.after(() => proxy.close());
    const { BOARD_CONFIG, BOARD_KEEPER } = board.envOf(member);
    const opened = openNatsBoard({ ...JSON.parse(await readFile(BOARD_CONFIG, 'utf8')), server: proxy.url }, { BOARD_KEEPER }, systemTiming);
    t.after(() => opened.close());
    await opened.port.lastWake(MemberId.parse(member));
    return opened.port;
  };

  test("a look past a backlog of messages read and not yet settled overruns its timeout by an entry's work, not by the backlog's", async (t) => {
    const [backlog, answerMs, timeout] = [200, 50, 1000];
    const passingTheBacklogMs = backlog * answerMs;
    await readAndUnsettled(t, backlog);
    const looking = await slowPortOf(t, MEMBERS.critic, answerMs);
    const started = Date.now();
    assert.equal(await looking.nextUnread(MemberId.parse(MEMBERS.critic), { session: SessionId.parse('s'), timeout }), undefined);
    const took = Date.now() - started;
    assert.ok(took < timeout + passingTheBacklogMs / 4, `${took} ms for a ${timeout} ms look past ${backlog} entries each answered ${answerMs} ms late`);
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
    for (const id of ids) await js.publish(SUBJECTS.post({ to: critic, id, from: builder }), serialiseRecord(newPost({ id, from: builder, to: critic, text: 'backlog', verifiedBy: 'credential', at: new Date().toISOString() })));
    const session = SessionId.parse('s');
    const handing = await portOf(MEMBERS.critic);
    t.after(() => handing.close());
    await handing.port.commitWake(critic, { session, ids: ids.slice(0, -1).map(String), at: Date.now() });
    const looking = await portOf(MEMBERS.critic);
    t.after(() => looking.close());
    const found = await looking.port.nextUnread(critic, { session, timeout: 0 });
    assert.equal(found?.id.toString(), ids.at(-1).toString());
  });

  test("a forwarder whose server answers slower than a request may wait goes on forwarding once the server answers again", async () => {
    const [forwarder] = board.forwarderPids();
    const resume = await board.server.pause();
    await sleep(REQUEST_TIMEOUT_MS + 1500);
    await resume();
    assert.doesNotThrow(() => process.kill(forwarder, 0), 'the forwarder still runs');
    const posted = await board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'after the stops']);
    assert.equal(posted.status, 0, JSON.stringify(posted.value));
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
    const stop = recordWatching(board, view);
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
    const resume = await board.pauseForwarders();
    const posting = board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'cut short']);
    await sleep(WAITING_MS);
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
