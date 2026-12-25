import { describe, test, beforeEach, afterEach, eventually, WATCHDOG_MS } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { meaningOfQueued } from '../src/records.mjs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { connect, credsAuthenticator } from '@nats-io/transport-node';
import { jetstreamManager } from '@nats-io/jetstream';
import { newNatsBoard } from './support/places/nats/board-factory.mjs';
import { listenWaiting } from './support/places/nats/listen-waiting.mjs';
import { natsServerPerFile } from './support/places/nats/server.mjs';
import { isRunning, runBoard, valueOf } from './support/places/run-board.mjs';
import { GRANTS, MEMBERS } from './support/values/members.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { SessionId } from '../src/session-id.mjs';
import { SUBJECTS, VIEWS } from '../src/nats/subjects.mjs';
import { REQUESTS, STREAM } from '../src/nats/layout.mjs';
import { systemClock } from '../src/system-clock.mjs';
import { timingOf } from '../src/timing.mjs';

const { orchestrator, builder, critic, outsider } = MEMBERS;
const natsServer = natsServerPerFile();

/** How long a request of the pause case waits for its answer before it is asked again. */
const SHORT_REQUEST_WAIT_MS = 250;

/** A listen's `--timeout` past the watchdog, which fails the case where the listen's process stays for its own timeout rather than ending with its connection. */
const LONGER_THAN_A_CASE_WAITS = String(10 * WATCHDOG_MS);

/** A command's answer with the message id it names written as `<id>`, so answers about two ids compare. */
const answerWithoutId = ({ status, value }, id) => ({ status, value: JSON.parse(JSON.stringify(value).replaceAll(id, '<id>')) });

/** A connection to a board account as the account's own user with no limits, closed once the case ends. */
async function connected(t, { url, admin }) {
  const nc = await connect({ servers: url, authenticator: credsAuthenticator(new TextEncoder().encode(admin)) });
  t.after(() => nc.close());
  return nc;
}

/** How many requests for subjects of `filter` naming `id` the server has passed to `connection`, by subject. */
function requestsCounted(connection, filter, id) {
  const counted = new Map();
  connection.subscribe(filter, { callback: (_, message) => {
    if (message.subject.includes(id)) counted.set(message.subject, (counted.get(message.subject) ?? 0) + 1);
  } });
  return counted;
}

/** A board account's JetStream, reached as the account's own user with no limits, closed once the case ends. */
async function asAdmin(t, server) {
  return jetstreamManager(await connected(t, server));
}

async function consumerNames(jsm) {
  const names = [];
  for await (const stream of jsm.streams.list()) {
    for await (const consumer of jsm.consumers.list(stream.config.name)) names.push(`${stream.config.name}/${consumer.name}`);
  }
  return names.sort();
}

/**
 * The NATS adapter, the door between the board's port and its commands and a NATS server: what it
 * makes on the server, how it answers when the server refuses, goes or cuts a connection, and what
 * a member's credential lets it show. Each case has an account of its own on the file's server,
 * granted `GRANTS` with a forwarder running, but a case that stops or restarts its server, which
 * has a server of its own.
 */
describe('the NATS adapter', () => {
  let board;
  const opened = async (options) => {
    board = await newNatsBoard(options);
    await board.grant(GRANTS);
    await board.start();
    return board;
  };
  const inAnAccount = async () => opened({ account: await natsServer.account() });
  afterEach(() => board?.close());

  test('a listen waiting on the board settles as no-board, exit 1, once its server goes, its process ending long before its own timeout', async (t) => {
    const on = await opened();
    const { waits } = await listenWaiting(t, on.server, critic);
    const listening = runBoard(['listen', '--as', critic, '--timeout', LONGER_THAN_A_CASE_WAITS], on.envOf(critic));
    await waits(listening);
    await on.server.stop();
    const { status, value } = valueOf(await listening);
    assert.deepEqual([status, value.refused], [1, 'no-board']);
  });

  test("a member's request made while its server is paused for longer than a request waits for its answer is asked again, and answered once the server answers again", async (t) => {
    const on = await opened();
    const posted = await on.run(['post', '--from', builder, '--to', critic, 'before the pause']);
    const [reader, id] = [MemberId.parse(critic), BoardId.parse(posted.value.id)];
    const port = on.port(critic, { ...timingOf(undefined, systemClock), requestWait: SHORT_REQUEST_WAIT_MS });
    assert.equal((await port.show(reader, id)).text, 'before the pause');
    const witness = await connected(t, on.server);
    const asked = requestsCounted(witness, '$JS.API.DIRECT.GET.>', posted.value.id);
    await witness.flush();
    const resume = await on.server.pause();
    const showing = port.show(reader, id);
    await assert.rejects(witness.request('witness', '', { timeout: SHORT_REQUEST_WAIT_MS * 4 }), /timeout/i);
    await resume();
    assert.equal((await showing).text, 'before the pause');
    await witness.flush();
    assert.ok(Math.max(...asked.values()) >= 2, JSON.stringify([...asked]));
  });

  test('a receiver waiting with nothing to hand over makes no consumer on the server while it waits', async (t) => {
    const on = await inAnAccount();
    const admin = await asAdmin(t, on.server);
    const port = on.port(critic);
    const seen = new Set(await consumerNames(admin));
    let settled = false;
    const waiting = port.nextUnread(MemberId.parse(critic), { session: SessionId.parse('s'), timeout: 4000 }).finally(() => { settled = true; });
    while (!settled) for (const name of await consumerNames(admin)) seen.add(name);
    assert.equal(await waiting, undefined);
    const viewsOfTheMember = SUBJECTS.views(MemberId.parse(critic));
    const others = [...seen].filter((name) => !viewsOfTheMember.includes(name.slice(name.indexOf('/') + 1)));
    assert.deepEqual(others, [], 'a consumer on the server that is not one of the member\'s own views');
  });

  test("more of a member's waits at once than it has views each settle by their timeout", async () => {
    const on = await inAnAccount();
    const member = MemberId.parse(critic);
    const ports = Array.from({ length: VIEWS + 1 }, () => on.port(critic));
    const waits = await Promise.all(ports.map((port, index) => port.nextUnread(member, { session: SessionId.parse(`s${index}`), timeout: 1000 })));
    assert.deepEqual(waits, Array(VIEWS + 1).fill(undefined));
  });

  test("a member's waits that ended leave every view free, so its next wait finds what is unread", async () => {
    const on = await inAnAccount();
    const member = MemberId.parse(critic);
    for (let index = 0; index < VIEWS; index += 1) {
      const ended = on.openPort(critic);
      await ended.port.nextUnread(member, { session: SessionId.parse(`s${index}`), timeout: 0 });
      await ended.close();
    }
    const posted = await on.run(['post', '--from', builder, '--to', critic, 'waiting for you']);
    const found = await on.port(critic).nextUnread(member, { session: SessionId.parse('next'), timeout: 1000 });
    assert.equal(found?.id.toString(), posted.value.id);
  });

  test('a board named by tls:// is not reached over a connection the server does not encrypt, and says so as no-board', async () => {
    const on = await inAnAccount();
    const env = on.envOf(builder);
    const plain = JSON.parse(await readFile(env.BOARD_CONFIG, 'utf8'));
    const encrypted = path.join(path.dirname(env.BOARD_CONFIG), 'encrypted.json');
    await writeFile(encrypted, JSON.stringify({ ...plain, server: plain.server.replace(/^nats:/, 'tls:') }));
    const listed = await runBoard(['posts', '--as', builder, '--from', builder], { ...env, BOARD_CONFIG: encrypted });
    const { status, value } = valueOf(listed);
    assert.deepEqual([status, value.refused], [1, 'no-board'], JSON.stringify(value));
    assert.match(value.why, /encrypted/);
  });

  test('a request whose outcome the board refuses to store for its limits ends the forwarder with that refusal, stays in its slot, and is recorded once the board takes outcomes again', async (t) => {
    const on = await inAnAccount();
    const jsm = await asAdmin(t, on.server);
    const [forwarder] = on.forwarderPids();
    await jsm.jetstream().publish('board.filler', '');
    const { config, state } = await jsm.streams.info(STREAM);
    await jsm.streams.update(STREAM, { ...config, max_msgs: state.messages });
    const posted = await on.run(['post', '--from', builder, '--to', critic, 'kept']);
    assert.deepEqual([posted.status, posted.value.queued], [0, 'no-forwarder'], JSON.stringify(posted.value));
    await eventually(t.signal, async () => isRunning(forwarder), (running) => !running);
    const last = (await on.forwarderLines()).at(-1);
    assert.deepEqual([last.refused, /maximum messages/.test(last.why)], ['board-failed', true], JSON.stringify(last));
    const request = await jsm.streams.getMessage(REQUESTS, { next_by_subj: SUBJECTS.requestsOf(MemberId.parse(builder)), seq: 1 }).catch(() => null);
    assert.notEqual(request, null, 'the request is still in its slot');
    await on.stop();
    await jsm.streams.update(STREAM, config);
    await on.start();
    const heard = await on.run(['listen', '--as', critic]);
    assert.equal(heard.value.id, posted.value.id);
  });

  test('a post whose connection closes once its request is written reaches the board again, answers with its id, queued where its forwarder is paused, and is delivered once', async (t) => {
    const on = await opened();
    const jsm = await asAdmin(t, on.server);
    const resume = await on.pauseForwarders();
    const posting = on.run(['post', '--from', builder, '--to', critic, 'cut short']);
    await eventually(t.signal, () => jsm.streams.getMessage(REQUESTS, { next_by_subj: SUBJECTS.requestsOf(MemberId.parse(builder)), seq: 1 }).catch(() => null), (request) => request !== null, "the post's request is written to the board");
    await on.server.restart();
    const { status, value } = await posting;
    await resume();
    assert.deepEqual([status, value.refused, typeof value.id], [0, undefined, 'string'], JSON.stringify(value));
    assert.ok(value.queued !== undefined || value.thread !== undefined, JSON.stringify(value));
    assert.equal((await on.run(['listen', '--as', critic])).value.id, value.id);
    const { posts } = (await on.run(['posts', '--as', builder, '--from', builder])).value;
    assert.deepEqual(posts.map(({ id }) => id), [value.id]);
  });
});

/**
 * What a member's credential answers about a message it may not read, on the NATS board, where the
 * server's permissions refuse it. On the local board the same answers are the visibility core's
 * (`test/message-shown.test.mjs`).
 */
describe('board show: one message by its id, under the reader’s grants', () => {
  let board;
  beforeEach(async () => {
    board = await newNatsBoard({ account: await natsServer.account() });
    await board.grant(GRANTS);
    await board.start();
  });
  afterEach(() => board.close());

  test('its recipient, its sender and a reader granted the sender’s traffic are shown the whole message', async () => {
    const { value: posted } = await board.run(['post', '--from', builder, '--to', orchestrator, 'the whole text']);
    for (const reader of [orchestrator, builder, critic]) {
      const { status, value } = await board.run(['show', posted.id, '--as', reader]);
      assert.equal(status, 0, reader);
      assert.deepEqual([value.id, value.from, value.to, value.thread, value.text], [posted.id, builder, orchestrator, posted.thread, 'the whole text'], reader);
    }
  });

  test('a member neither party to the message nor granted its sender’s traffic is answered exactly as for an id the board does not hold', async () => {
    const { value: posted } = await board.run(['post', '--from', critic, '--to', builder, 'between us']);
    const absent = BoardId.fresh(systemClock).toString();
    for (const reader of [outsider, orchestrator.replace('orchestrator', 'nobody')]) {
      const unreadable = await board.run(['show', posted.id, '--as', reader]);
      const missing = await board.run(['show', absent, '--as', reader]);
      assert.equal(unreadable.status, 1, reader);
      assert.equal(unreadable.value.text, undefined, reader);
      assert.deepEqual(answerWithoutId(unreadable, posted.id), answerWithoutId(missing, absent), reader);
    }
    assert.equal((await board.run(['show', posted.id, '--as', outsider])).value.refused, 'unknown-message');
  });
});

describe('A13 delivered and read are facts on the board', () => {
  let board;
  beforeEach(async () => {
    board = await newNatsBoard({ account: await natsServer.account() });
    await board.grant(GRANTS);
    await board.start();
  });
  afterEach(() => board.close());

  test('a read by anyone but its recipient, or of a message the board does not hold, is refused while the board can record nothing', async () => {
    const { id } = (await board.run(['post', '--from', builder, '--to', critic, 'read me later'])).value;
    await board.stop();
    const sender = await board.run(['read', id, '--as', builder]);
    const unknown = await board.run(['read', BoardId.fresh(systemClock).toString(), '--as', critic]);
    assert.deepEqual([sender.status, sender.value.refused, unknown.status, unknown.value.refused], [1, 'not-granted', 1, 'unknown-message']);
    const absent = BoardId.fresh(systemClock).toString();
    const unreadable = await board.run(['read', id, '--as', outsider]);
    const missing = await board.run(['read', absent, '--as', outsider]);
    assert.deepEqual([unreadable.status, unreadable.value.refused], [1, 'unknown-message']);
    assert.deepEqual(answerWithoutId(unreadable, id), answerWithoutId(missing, absent));
    assert.deepEqual(await board.run(['read', id, '--as', critic]), { status: 0, value: { read: id, queued: 'no-forwarder', means: meaningOfQueued('read', 'no-forwarder') } });
  });

  test('the facts of a message its reader may not read are answered exactly as those of a message the board does not hold', async () => {
    const { id } = (await board.run(['post', '--from', orchestrator, '--to', critic, 'between us'])).value;
    await board.run(['read', id, '--as', critic]);
    const absent = BoardId.fresh(systemClock).toString();
    for (const reader of [builder, outsider]) {
      const unreadable = await board.run(['facts', id, '--as', reader]);
      assert.deepEqual(answerWithoutId(unreadable, id), answerWithoutId(await board.run(['facts', absent, '--as', reader]), absent), reader);
    }
    assert.deepEqual(Object.keys((await board.run(['facts', id, '--as', orchestrator])).value).sort(), ['delivered', 'read']);
  });
});
