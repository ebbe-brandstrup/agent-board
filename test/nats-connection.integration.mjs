import { eventually, settles, test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createAccount } from '@nats-io/nkeys';
import { credsAuthenticator } from '@nats-io/transport-node';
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
import { administratorOf, managerOf, patiently } from './support/places/nats/administrator.mjs';
import { newNatsBoard } from './support/places/nats/board-factory.mjs';
import { cuttingProxy, portThrough } from './support/places/nats/cutting-proxy.mjs';
import { listenWaiting } from './support/places/nats/listen-waiting.mjs';
import { natsServerPerFile, startNatsServer } from './support/places/nats/server.mjs';
import { allInTurn } from './support/places/run-board.mjs';

const natsServer = natsServerPerFile();
/** A server that soon gives up waiting for a connection to prove its credential, so a case makes no connection to it that should succeed. */
const impatientServer = natsServerPerFile({ proofWait: 1 });
const isNoBoard = (error) => error instanceof BoardRefusal && error.code === 'no-board';
const seedOfANewAccount = () => new TextDecoder().decode(createAccount().getSeed());

test('a request too large for the server fails as the library refuses to send it, and its connection goes on', async (t) => {
  const server = await natsServer.account();
  const nc = await settling(patiently)({ servers: server.url, authenticator: credsAuthenticator(new TextEncoder().encode(server.admin)) });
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
  const proxy = await cuttingProxy(board.server.url, { prefix: '$JS.API.CONSUMER.MSG.NEXT.', limit: 1, resets: 1 });
  t.after(() => proxy.close());
  const critic = MemberId.parse(MEMBERS.critic);
  const port = await portThrough(t, proxy, board.envOf(MEMBERS.critic));
  await assert.rejects(port.take(critic, {}), isNoBoard);
  await assert.rejects(port.take(critic, {}), isNoBoard);
  assert.deepEqual([proxy.cuts(), proxy.connectsReset()], [1, 1]);
  const posted = await board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'after the resets']);
  assert.equal((await port.take(critic, {})).message.id.toString(), posted.value.id);
});

test('a post whose connection is reset as it writes its request, and again as it connects anew, is answered with its id and delivered once', async (t) => {
  const board = await newNatsBoard({ account: await natsServer.account() });
  t.after(() => board.close());
  await board.grant(GRANTS);
  await board.start();
  const [builder, critic] = [MEMBERS.builder, MEMBERS.critic].map((id) => MemberId.parse(id));
  const proxy = await cuttingProxy(board.server.url, { prefix: 'req.', limit: 1, resets: 1 });
  t.after(() => proxy.close());
  const port = await portThrough(t, proxy, board.envOf(MEMBERS.builder));
  const { id, thread } = await port.post({ from: builder, to: critic, text: 'reset as it is written' });
  assert.deepEqual([proxy.cuts(), proxy.connectsReset(), String(thread)], [1, 1, String(id)]);
  assert.deepEqual((await port.posts(builder, builder)).map((sent) => sent.id.toString()), [String(id)]);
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
  const proxy = await cuttingProxy(board.server.url, { prefix: '$JS.API.DIRECT.GET.KV_forwarders' });
  t.after(() => proxy.close());
  const config = { server: proxy.url, issuer: board.server.account };
  await assert.rejects(runNatsForwarder(config, { grants: board.grantsFolder, input: board.server.signingSeed, emit: () => {}, timing: systemTiming }), isNoBoard);
  assert.equal(proxy.cuts(), 1);
});

test('a request under way when the server revokes its credential is refused not-granted, though the client library says of it only that the connection closed', async (t) => {
  const server = await natsServer.account();
  const admin = await administratorOf(t, server);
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

test("a member's wait whose listener is removed from the server hears a post made after the removal", async (t) => {
  const board = await newNatsBoard({ account: await natsServer.account() });
  t.after(() => board.close());
  await board.grant(GRANTS);
  await board.start();
  const { consumers } = await managerOf(t, board.server);
  const critic = MemberId.parse(MEMBERS.critic);
  const { waits } = await listenWaiting(t, board.server, critic);
  const taking = board.port(MEMBERS.critic).take(critic, {});
  await waits(taking);
  assert.equal(await consumers.delete(STREAM, SUBJECTS.listener(critic)), true);
  const posted = await board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, 'after the listener went']);
  assert.equal((await settles(t.signal, taking, 'the wait hears the post')).message.id.toString(), posted.value.id);
});

test('a watching forwarder whose connection goes and cannot be made again, its authority file gone, says why and keeps running, and says it forwards once the file is back', async (t) => {
  const teardown = [];
  t.after(() => allInTurn(teardown.toReversed()));
  const server = await startNatsServer({ tls: true });
  teardown.push(server.stop);
  const grants = await mkdtemp(path.join(tmpdir(), 'board-grants-'));
  teardown.push(() => rm(grants, { recursive: true, force: true }));
  await writeFile(path.join(grants, 'members.json'), JSON.stringify(GRANTS));
  const config = { server: server.url.replace(/^nats:/, 'tls:'), issuer: server.account, ca: server.ca };
  const lines = [];
  const stopping = new AbortController();
  const running = runNatsForwarder(config, { grants, input: server.signingSeed, watch: 50, emit: (line) => lines.push(line), signal: stopping.signal, timing: systemTiming });
  teardown.push(async () => {
    stopping.abort();
    await running.catch(() => {});
  });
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
