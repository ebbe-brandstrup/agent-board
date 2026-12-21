import { test } from './support/values/watchdog.mjs';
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
  const restoreTmpdir = tmpdirSetTo(longFolder);
  t.after(async () => {
    restoreTmpdir();
    await rm(scratch, { recursive: true, force: true });
  });
  await assert.rejects(keep(credential));
  assert.deepEqual(await readdir(longFolder), []);
});

/**
 * Sets `TMPDIR`, which `tmpdir()` reads, to `folder`. Returns what puts it back as it was, unset
 * where it was unset: an environment variable given `undefined` holds the text "undefined".
 */
function tmpdirSetTo(folder) {
  const had = Object.hasOwn(process.env, 'TMPDIR');
  const before = process.env.TMPDIR;
  process.env.TMPDIR = folder;
  return () => {
    if (had) process.env.TMPDIR = before;
    else delete process.env.TMPDIR;
  };
}

/**
 * A keeper at `socket` that holds each connection open and gives it to the case once the asker's
 * whole request line has reached it. `close` ends the connections it still holds as well, so a case
 * that fails before it answers leaves nothing open.
 */
async function keeperHoldingItsAnswer(socket) {
  let asked;
  const request = new Promise((resolve) => { asked = resolve; });
  const held = new Set();
  const server = createServer({ allowHalfOpen: true }, (connection) => {
    held.add(connection);
    connection.on('close', () => held.delete(connection));
    let text = '';
    connection.setEncoding('utf8');
    connection.on('data', (chunk) => {
      text += chunk;
      if (text.endsWith('\n')) asked({ connection, line: text });
    });
  });
  await new Promise((resolve) => server.listen(socket, resolve));
  const close = () => new Promise((resolve) => {
    server.close(resolve);
    for (const connection of held) connection.destroy();
  });
  return { request, close };
}

test("a keeper that holds its answer past the asker's request is answered once it ends, not refused while it holds it", async (t) => {
  const folder = await mkdtemp(path.join(tmpdir(), 'board-slow-keeper-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const keeper = await keeperHoldingItsAnswer(path.join(folder, 'slow.sock'));
  t.after(keeper.close);
  let settled = false;
  const asking = askKeeper(path.join(folder, 'slow.sock'), { nonce: 'the-nonce' });
  asking.then(() => { settled = true; }, () => { settled = true; });
  const { connection, line } = await keeper.request;
  assert.deepEqual([JSON.parse(line), settled], [{ nonce: 'the-nonce' }, false]);
  connection.end(`${JSON.stringify({ jwt: 'the-jwt', nkey: 'the-nkey' })}\n`);
  assert.deepEqual(await asking, { jwt: 'the-jwt', nkey: 'the-nkey' });
});
