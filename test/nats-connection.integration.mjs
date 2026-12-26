import { eventually, settles, test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { jetstreamManager } from '@nats-io/jetstream';
import { createAccount } from '@nats-io/nkeys';
import { connect, credsAuthenticator } from '@nats-io/transport-node';
import { grantsFrom } from '../src/grants.mjs';
import { MemberId } from '../src/member-id.mjs';
import { openNatsBoard } from '../src/nats/adapter.mjs';
import { connectWith } from '../src/nats/connect.mjs';
import { credentialFrom, mintCredential, mintUser } from '../src/nats/credential.mjs';
import { runNatsForwarder } from '../src/nats/forwarding.mjs';
import { revoke } from '../src/nats/installation.mjs';
import { keep } from '../src/nats/keeper.mjs';
import { MAX_CREDENTIAL_BYTES, STREAM } from '../src/nats/layout.mjs';
import { settling } from '../src/nats/settled-requests.mjs';
import { SUBJECTS } from '../src/nats/subjects.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { GRANTS, MEMBERS } from './support/values/members.mjs';
import { systemTiming } from './support/values/clock.mjs';
import { newNatsBoard } from './support/places/nats/board-factory.mjs';
import { cuttingProxy, portThrough } from './support/places/nats/cutting-proxy.mjs';
import { delayingProxy } from './support/places/nats/delaying-proxy.mjs';
import { listenWaiting } from './support/places/nats/listen-waiting.mjs';
import { natsServerPerFile, startNatsServer } from './support/places/nats/server.mjs';

const natsServer = natsServerPerFile();
/** A server that soon gives up waiting for a connection to prove its credential, so a case makes no connection to it that should succeed. */
const impatientServer = natsServerPerFile({ proofWait: 1 });
const isNoBoard = (error) => error instanceof BoardRefusal && error.code === 'no-board';
const seedOfANewAccount = () => new TextDecoder().decode(createAccount().getSeed());

test('a request too large for the server fails as the library refuses to send it, and its connection goes on', async (t) => {
  const server = await natsServer.account();
  const nc = await settling(connect)({ servers: server.url, authenticator: credsAuthenticator(new TextEncoder().encode(server.admin)) });
  t.after(() => nc.close());
  const unheard = [];
  const heard = (reason) => unheard.push(reason);
  process.on('unhandledRejection', heard);
  t.after(() => process.off('unhandledRejection', heard));
  const tooLarge = 'x'.repeat(nc.info.max_payload + 1);
  await assert.rejects(settles(t.signal, nc.request('board.post.x', tooLarge), 'the request is refused'), /max_payload/);
  await nc.flush();
  assert.deepEqual(unheard, []);
});

test("a member's wait whose connection is reset settles as no-board, as does one whose connection is reset while it is made, and the next reaches the board", async (t) => {
  const board = await newNatsBoard({ account: await natsServer.account() });
  t.after(() => board.close());
  await board.grant(GRANTS);
  await board.start();
  const proxy = await cuttingProxy(board.server.url, { prefix: '$JS.API.CONSUMER.MSG.NEXT.', afterMs: 0, limit: 1, resets: 1 });
  t.after(() => proxy.close());
  const critic = MemberId.parse(MEMBERS.critic);
  const port = await portThrough(t, proxy, board.envOf(MEMBERS.critic));
  await assert.rejects(port.take(critic, {}), isNoBoard);
  await assert.rejects(port.take(critic, {}), isNoBoard);
  assert.deepEqual([proxy.cuts(), proxy.connectsReset()], [1, 1]);
  const posted = await board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'after the resets']);
  assert.equal((await port.take(critic, {})).message.id.toString(), posted.value.id);
});

/** A credential of the account whose JWT is within 1 KiB of the longest the issuer mints, for a user that may publish to as many subjects as that takes. */
async function longestCredential({ account, signingSeed }) {
  const NEAR = 1024;
  const mintedWith = (subjects) => mintUser({ account, signingSeed, name: 'longest', permissions: { pub: { allow: Array.from({ length: subjects }, (_, index) => `a.subject.of.its.own.${String(index).padStart(6, '0')}`) } } });
  const none = (await mintedWith(0)).bytes;
  const each = ((await mintedWith(1000)).bytes - none) / 1000;
  const longest = await mintedWith(Math.floor((MAX_CREDENTIAL_BYTES - NEAR / 2 - none) / each));
  assert.ok(longest.bytes > MAX_CREDENTIAL_BYTES - NEAR, `${longest.bytes} bytes`);
  return longest.credential;
}

test('A62 the server takes a credential as long as the issuer mints', async () => {
  const server = await natsServer.account();
  const client = await connectWith({ server: server.url }, await longestCredential(server), systemTiming);
  assert.equal(client.isClosed(), false);
  await client.close();
});

/** A keeper that gives a credential's JWT, and holds every request to sign a server's nonce unanswered. */
async function keeperNeverSigning(t, { jwt, user }) {
  const folder = await mkdtemp(path.join(tmpdir(), 'board-never-signing-'));
  const held = new Set();
  const server = createServer({ allowHalfOpen: true }, (connection) => {
    held.add(connection);
    connection.on('error', () => {});
    connection.on('close', () => held.delete(connection));
    let text = '';
    connection.setEncoding('utf8');
    connection.on('data', (chunk) => {
      text += chunk;
      if (text.endsWith('\n') && JSON.parse(text).nonce === undefined) connection.end(`${JSON.stringify({ jwt, nkey: user.getPublicKey() })}\n`);
    });
  });
  const own = path.join(folder, 'keeper.sock');
  await new Promise((resolve) => server.listen(own, resolve));
  t.after(async () => {
    for (const connection of held) connection.destroy();
    await new Promise((resolve) => server.close(resolve));
    await rm(folder, { recursive: true, force: true });
  });
  return own;
}

test('a credential whose proof the server gave up waiting for is not refused as one it judged: the operation settles as no-board', async (t) => {
  const account = createAccount().getPublicKey();
  const critic = MemberId.parse(MEMBERS.critic);
  const { credential } = await mintCredential({ account, signingSeed: seedOfANewAccount(), grants: grantsFrom(GRANTS), member: critic });
  const keeper = await keeperNeverSigning(t, await credentialFrom(credential, { account }));
  const opened = openNatsBoard({ server: await impatientServer.url(), issuer: account }, { BOARD_KEEPER: keeper }, systemTiming);
  t.after(opened.close);
  await assert.rejects(opened.port.take(critic, {}), (error) => {
    assert.match(error.message, /Authentication Timeout/i);
    return isNoBoard(error);
  });
});

test('a credential the server judged and refused, as one signed by a key the account does not name, is refused not-granted', async (t) => {
  const board = await newNatsBoard({ account: await natsServer.account() });
  t.after(() => board.close());
  await board.grant(GRANTS);
  const { credential } = await mintCredential({ account: board.server.account, signingSeed: seedOfANewAccount(), grants: grantsFrom(GRANTS), member: MemberId.parse(MEMBERS.critic) });
  const keeper = await keep(await credentialFrom(credential, { account: board.server.account }));
  t.after(keeper.close);
  const port = board.port(MEMBERS.critic, undefined, keeper.socket);
  await assert.rejects(port.take(MemberId.parse(MEMBERS.critic), {}), (error) => error instanceof BoardRefusal && error.code === 'not-granted');
});

test('a forwarder whose connection is reset as it looks for another one running is refused no-board', async (t) => {
  const board = await newNatsBoard({ account: await natsServer.account() });
  t.after(() => board.close());
  await board.grant(GRANTS);
  const proxy = await cuttingProxy(board.server.url, { prefix: '$JS.API.DIRECT.GET.KV_forwarders', afterMs: 0, resets: 0 });
  t.after(() => proxy.close());
  const config = { server: proxy.url, issuer: board.server.account };
  await assert.rejects(runNatsForwarder(config, { grants: board.grantsFolder, input: board.server.signingSeed, emit: () => {}, timing: systemTiming }), isNoBoard);
  assert.equal(proxy.cuts(), 1);
});

/** A connection as the board account's own user, for what a case watches or changes on the server itself. */
async function adminOf(t, { url, admin }) {
  const nc = await connect({ servers: url, authenticator: credsAuthenticator(new TextEncoder().encode(admin)) });
  t.after(() => nc.close());
  return nc;
}

test('a request under way when the server revokes its credential is refused not-granted, though the client library says of it only that the connection closed', async (t) => {
  const server = await natsServer.account();
  const admin = await adminOf(t, server);
  const asked = new Promise((resolve) => { admin.subscribe('never.answered', { callback: () => resolve() }); });
  await admin.flush();
  const { credential, user } = await mintUser({ account: server.account, signingSeed: server.signingSeed, name: 'one', permissions: {} });
  const config = { server: server.url, issuer: server.account };
  const client = await connectWith(config, credential, systemTiming);
  t.after(() => client.close());
  const asking = client.whileOpen(client.writeOnce('never.answered', ''));
  asking.catch(() => {});
  await settles(t.signal, asked, 'the request reaches the server');
  const keys = JSON.stringify({ signingKey: server.signingSeed, operatorKey: server.operatorSeed, system: server.system });
  await revoke(config, { member: MemberId.parse(MEMBERS.critic), input: keys }, systemTiming, { usersOf: async () => [user] });
  await assert.rejects(asking, (error) => {
    assert.match(error.message, /User Authentication Revoked/);
    return error instanceof BoardRefusal && error.code === 'not-granted';
  });
});

for (const [where, watched] of [['', false], [", on a server where another user watches the listeners' pulls, so one with no listener is left unanswered", true]]) {
  test(`a member's wait whose listener is removed from the server ends at its timeout, and hears a post made after the removal${where}`, async (t) => {
    const board = await newNatsBoard({ account: await natsServer.account() });
    t.after(() => board.close());
    await board.grant(GRANTS);
    await board.start();
    const admin = await adminOf(t, board.server);
    if (watched) admin.subscribe('$JS.API.CONSUMER.MSG.NEXT.>', { callback: () => {} });
    await admin.flush();
    const consumers = (await jetstreamManager(admin)).consumers;
    const critic = MemberId.parse(MEMBERS.critic);
    const removeListener = () => consumers.delete(STREAM, SUBJECTS.listener(critic));
    const port = board.port(MEMBERS.critic);

    const takenWithoutItsListener = async (wait, meanwhile = async () => {}) => {
      const { waits } = await listenWaiting(t, board.server, critic);
      const taking = port.take(critic, wait);
      await waits(taking);
      await removeListener();
      await meanwhile();
      return taking;
    };
    assert.equal(await takenWithoutItsListener({ timeout: 3000 }), undefined);
    let posted;
    const heard = await takenWithoutItsListener({}, async () => { posted = await board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'after the listener went']); });
    assert.equal(heard.message.id.toString(), posted.value.id);
  });
}

test('a wait the server answers at once, over and over, as a listener with as many pulls waiting as it takes, asks at a pace and ends at its timeout', async (t) => {
  const MOST_WAITING = 512;
  const board = await newNatsBoard({ account: await natsServer.account() });
  t.after(() => board.close());
  await board.grant(GRANTS);
  const critic = MemberId.parse(MEMBERS.critic);
  const port = board.port(MEMBERS.critic);
  const admin = await adminOf(t, board.server);
  await (await jetstreamManager(admin)).consumers.add(STREAM, { durable_name: SUBJECTS.listener(critic), filter_subject: SUBJECTS.postsTo(critic), ack_policy: 'explicit', max_ack_pending: 1, deliver_policy: 'all' });
  const pulls = `$JS.API.CONSUMER.MSG.NEXT.${STREAM}.${SUBJECTS.listener(critic)}`;
  const statuses = [];
  admin.subscribe('filling', { callback: () => {} });
  for (let one = 0; one < MOST_WAITING; one += 1) admin.publish(pulls, JSON.stringify({ batch: 1, expires: 600_000_000_000 }), { reply: 'filling' });
  await admin.flush();
  admin.subscribe(`${SUBJECTS.inboxPrefix(critic)}.>`, { callback: (_, message) => { if (message.headers?.code === 409) statuses.push(message.headers.description); } });
  await admin.flush();
  assert.equal(await port.take(critic, { timeout: 3000 }), undefined);
  await admin.flush();
  assert.ok(statuses.length >= 2 && statuses.length <= 8, `${statuses.length} answers: ${statuses[0]}`);
});

for (const { eachWay, timeout } of [{ eachWay: 250, timeout: 100 }, { eachWay: 70, timeout: 0 }]) {
  test(`a message waiting when a listen starts is heard over a link ${eachWay} ms each way, though the listen waits ${timeout} ms`, async (t) => {
    const board = await newNatsBoard({ account: await natsServer.account() });
    t.after(() => board.close());
    await board.grant(GRANTS);
    await board.start();
    const proxy = await delayingProxy(board.server.url, eachWay);
    t.after(() => proxy.close());
    const posted = await board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'already waiting']);
    const port = await portThrough(t, proxy, board.envOf(MEMBERS.critic));
    const heard = await port.take(MemberId.parse(MEMBERS.critic), { timeout });
    assert.equal(heard?.message.id.toString(), posted.value.id);
  });
}

test('a watching forwarder whose connection goes and cannot be made again, its authority file gone, says why and keeps running, and says it forwards once the file is back', async (t) => {
  const server = await startNatsServer({ tls: true });
  t.after(() => server.stop());
  const grants = await mkdtemp(path.join(tmpdir(), 'board-grants-'));
  t.after(() => rm(grants, { recursive: true, force: true }));
  await writeFile(path.join(grants, 'members.json'), JSON.stringify(GRANTS));
  const config = { server: server.url.replace(/^nats:/, 'tls:'), issuer: server.account, ca: server.ca };
  const lines = [];
  const stopping = new AbortController();
  const running = runNatsForwarder(config, { grants, input: server.signingSeed, watch: 50, emit: (line) => lines.push(line), signal: stopping.signal, timing: systemTiming });
  running.catch(() => {});
  const says = (isSaid, what) => settles(t.signal, Promise.race([eventually(t.signal, () => lines, (said) => said.some(isSaid), what), running.then((ended) => assert.fail(`it ended: ${JSON.stringify(ended)}`))]), what);
  await says((line) => line.forwarding !== undefined, 'it forwards');
  await rename(server.ca, `${server.ca}.gone`);
  await server.restart();
  await says((line) => line.refused === 'no-board' && /doesn't exist/.test(line.why), 'it says its authority file is gone');
  const before = lines.length;
  await rename(`${server.ca}.gone`, server.ca);
  await says((line) => lines.indexOf(line) >= before && line.forwarding !== undefined, 'it forwards again');
  stopping.abort();
  assert.deepEqual(await running, { stopped: config.server });
  const refusals = lines.map((line) => line.why);
  assert.ok(refusals.every((why, at) => why === undefined || why !== refusals[at - 1]), JSON.stringify(lines));
});
