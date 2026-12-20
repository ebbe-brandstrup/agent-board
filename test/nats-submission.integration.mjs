import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { MemberId } from '../src/member-id.mjs';
import { GRANTS, MEMBERS } from './support/values/members.mjs';
import { newNatsBoard } from './support/places/nats/board-factory.mjs';
import { cuttingProxy, portThrough } from './support/places/nats/cutting-proxy.mjs';
import { natsServerPerFile } from './support/places/nats/server.mjs';

const natsServer = natsServerPerFile();

/** Long enough for the server to have stored a request the proxy passed on. */
const STORED_WITHIN_MS = 300;

/** A post made through a proxy in front of the board's server, as a member of the board. */
async function postingThrough(t, board, proxy, { leases, text }) {
  const port = await portThrough(t, proxy, board.envOf(MEMBERS.builder), leases);
  return port.post({ from: MemberId.parse(MEMBERS.builder), to: MemberId.parse(MEMBERS.critic), text }).then(
    (posted) => ({ posted }),
    (refused) => ({ refused }),
  );
}

test('a post whose connection closes after its request reached the board, before the board said so, and which cannot reach the board again, is refused unconfirmed with its id, and is delivered once', async (t) => {
  const board = await newNatsBoard({ account: await natsServer.account() });
  t.after(() => board.close());
  await board.grant(GRANTS);
  await board.start();
  const proxy = await cuttingProxy(board.server.url, { prefix: 'req.', afterMs: STORED_WITHIN_MS, refuseAfter: 1 });
  t.after(() => proxy.close());
  const resume = await board.pauseForwarders();
  const answer = await postingThrough(t, board, proxy, { leases: { connection: 1500 }, text: 'cut before the answer' });
  await resume();
  assert.equal(proxy.cuts(), 1);
  assert.deepEqual([answer.refused?.code, typeof answer.refused?.details?.id], ['unconfirmed', 'string'], String(answer.refused ?? JSON.stringify(answer)));
  const { id } = answer.refused.details;
  assert.match(answer.refused.message, new RegExp(`--id ${id}`));
  assert.equal((await board.run(['listen', '--as', MEMBERS.critic])).value.id, id);
  const { posts } = (await board.run(['posts', '--as', MEMBERS.builder, '--from', MEMBERS.builder])).value;
  assert.deepEqual(posts.map((one) => one.id), [id]);
});

test('a post whose connection is reset after its request reached the board, and again as it connects anew, reaches the board once more and answers with its id, delivered once', async (t) => {
  const board = await newNatsBoard({ account: await natsServer.account() });
  t.after(() => board.close());
  await board.grant(GRANTS);
  await board.start();
  const proxy = await cuttingProxy(board.server.url, { prefix: 'req.', afterMs: STORED_WITHIN_MS, limit: 1, resets: 1 });
  t.after(() => proxy.close());
  const { posted, refused } = await postingThrough(t, board, proxy, { text: 'reset before the answer' });
  assert.deepEqual([proxy.cuts(), proxy.connectsReset()], [1, 1]);
  assert.equal(typeof posted?.id, 'string', String(refused));
  assert.equal((await board.run(['listen', '--as', MEMBERS.critic])).value.id, posted.id);
  const { posts } = (await board.run(['posts', '--as', MEMBERS.builder, '--from', MEMBERS.builder])).value;
  assert.deepEqual(posts.map((one) => one.id), [posted.id]);
});
