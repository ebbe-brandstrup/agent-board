import { test } from './watchdog.mjs';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createAccount, fromPublic } from '@nats-io/nkeys';
import { grantsFrom } from '../src/grants.mjs';
import { MemberId } from '../src/member-id.mjs';
import { credentialFrom, mintCredential } from '../src/nats/credential.mjs';
import { askKeeper, keep } from '../src/nats/keeper.mjs';
import { BoardRefusal } from '../src/refusal.mjs';

const account = createAccount().getPublicKey();
const signingSeed = new TextDecoder().decode(createAccount().getSeed());
const grants = grantsFrom({ members: { 'run/critic': {} } });
const credential = await credentialFrom((await mintCredential({ account, signingSeed, grants, member: MemberId.parse('run/critic') })).credential, { account });

test("a keeper answers with its credential's JWT and a nonce signed by its key, and never with the key", async (t) => {
  const keeper = await keep(credential);
  t.after(keeper.close);
  const answer = await askKeeper(keeper.socket, { nonce: 'the-servers-nonce' });
  assert.deepEqual(Object.keys(answer).sort(), ['jwt', 'nkey', 'sig']);
  assert.equal(answer.jwt, credential.jwt);
  assert.ok(fromPublic(answer.nkey).verify(new TextEncoder().encode('the-servers-nonce'), Buffer.from(answer.sig, 'base64url')));
  assert.ok(!JSON.stringify(answer).includes(new TextDecoder().decode(credential.user.getSeed())));
  assert.deepEqual(Object.keys(await askKeeper(keeper.socket)).sort(), ['jwt', 'nkey']);
});

test("a keeper's folder is its user's alone, and goes with its socket when the keeper is closed", async () => {
  const keeper = await keep(credential);
  const folder = path.dirname(keeper.socket);
  assert.equal((await stat(folder)).mode & 0o777, 0o700);
  await keeper.close();
  await assert.rejects(stat(folder), { code: 'ENOENT' });
  await assert.rejects(askKeeper(keeper.socket), (error) => error instanceof BoardRefusal && error.code === 'no-credential');
});

test('a keeper that cannot make its socket leaves no folder behind', async (t) => {
  const scratch = await mkdtemp(path.join(tmpdir(), 'board-keeper-test-'));
  const longFolder = path.join(scratch, 'a-folder-name-long-enough'.repeat(5));
  await mkdir(longFolder);
  const before = process.env.TMPDIR;
  t.after(async () => {
    process.env.TMPDIR = before;
    await rm(scratch, { recursive: true, force: true });
  });
  process.env.TMPDIR = longFolder;
  await assert.rejects(keep(credential));
  assert.deepEqual(await readdir(longFolder), []);
});

test('a keeper that answers late is answered, not refused, however long it holds the answer', async (t) => {
  const folder = await mkdtemp(path.join(tmpdir(), 'board-slow-keeper-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const socket = path.join(folder, 'slow.sock');
  let accepted;
  const connected = new Promise((resolve) => { accepted = resolve; });
  const server = createServer({ allowHalfOpen: true }, (connection) => {
    connection.on('data', () => {});
    accepted(connection);
  });
  await new Promise((resolve) => server.listen(socket, resolve));
  t.after(() => server.close());
  const asking = askKeeper(socket);
  const connection = await connected;
  let settled = false;
  asking.finally(() => { settled = true; });
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(settled, false);
  connection.end(`${JSON.stringify({ jwt: 'the-jwt', nkey: 'the-nkey' })}\n`);
  assert.deepEqual(await asking, { jwt: 'the-jwt', nkey: 'the-nkey' });
});
