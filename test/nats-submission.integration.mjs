import { test, eventually } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { grantsFrom } from '../src/grants.mjs';
import { MemberId } from '../src/member-id.mjs';
import { openNatsBoard } from '../src/nats/adapter.mjs';
import { credentialFrom, mintUser } from '../src/nats/credential.mjs';
import { keep } from '../src/nats/keeper.mjs';
import { permissionsFor } from '../src/nats/permissions.mjs';
import { GRANTS, MEMBERS } from './support/values/members.mjs';
import { newNatsBoard } from './support/places/nats/board-factory.mjs';
import { cuttingProxy } from './support/places/nats/cutting-proxy.mjs';
import { systemTiming } from './support/values/clock.mjs';
import { timingOf } from '../src/timing.mjs';
import { systemClock } from '../src/system-clock.mjs';

/** Long enough for the server to have stored a request the proxy passed on. */
const STORED_WITHIN_MS = 300;

/** A post made through a proxy in front of the board's server, as a member of the board. */
async function postingThrough(t, board, proxy, { leases, text }) {
  const { BOARD_CONFIG, BOARD_KEEPER } = board.envOf(MEMBERS.builder);
  const config = { ...JSON.parse(await readFile(BOARD_CONFIG, 'utf8')), server: proxy.url };
  const builder = openNatsBoard(config, { BOARD_KEEPER }, timingOf(leases, systemClock));
  t.after(() => builder.close().catch(() => {}));
  return builder.port.post({ from: MemberId.parse(MEMBERS.builder), to: MemberId.parse(MEMBERS.critic), text }).then(
    (posted) => ({ posted }),
    (refused) => ({ refused }),
  );
}

test('a post whose connection closes after its request reached the board, before the board said so, and which cannot reach the board again, is refused unconfirmed with its id, and is delivered once', async (t) => {
  const board = await newNatsBoard();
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
  await eventually(t.signal, () => board.run(['facts', id, '--as', MEMBERS.critic]), (shown) => shown.value.delivered !== undefined);
  const { posts } = (await board.run(['posts', '--as', MEMBERS.builder, '--from', MEMBERS.builder])).value;
  assert.deepEqual(posts.map((one) => one.id), [id]);
});

test('a post whose connection closes after its request reached the board, before the board said so, and which reaches the board again, is answered as the board decides it, once', async (t) => {
  const board = await newNatsBoard();
  t.after(() => board.close());
  await board.grant(GRANTS);
  await board.start();
  const proxy = await cuttingProxy(board.server.url, { prefix: 'req.', afterMs: STORED_WITHIN_MS, limit: 1 });
  t.after(() => proxy.close());
  const answer = await postingThrough(t, board, proxy, { text: 'cut once' });
  assert.equal(proxy.cuts(), 1);
  assert.equal(answer.refused, undefined, String(answer.refused));
  assert.deepEqual([answer.posted.queued, answer.posted.thread === undefined], [undefined, false], JSON.stringify(answer));
  const { posts } = (await board.run(['posts', '--as', MEMBERS.builder, '--from', MEMBERS.builder])).value;
  assert.deepEqual(posts.map((one) => one.id), [String(answer.posted.id)]);
});

test('a post whose request the server refuses to take answers not-granted with the board’s own reason, and no id, since nothing was written', async (t) => {
  const board = await newNatsBoard();
  t.after(() => board.close());
  await board.grant(GRANTS);
  await board.start();
  const builder = MemberId.parse(MEMBERS.builder);
  const granted = permissionsFor(grantsFrom(GRANTS), builder);
  const withoutRequests = { ...granted, pub: { allow: granted.pub.allow.filter((subject) => !subject.startsWith('req.')) } };
  const { credential } = await mintUser({ account: board.server.account, signingSeed: board.server.signingSeed, name: builder.toString(), permissions: withoutRequests });
  const keeper = await keep(await credentialFrom(credential, { account: board.server.account }));
  t.after(() => keeper.close());
  const { BOARD_CONFIG } = board.envOf(MEMBERS.builder);
  const opened = openNatsBoard(JSON.parse(await readFile(BOARD_CONFIG, 'utf8')), { BOARD_KEEPER: keeper.socket }, systemTiming);
  t.after(() => opened.close());
  const refused = await opened.port.post({ from: builder, to: MemberId.parse(MEMBERS.critic), text: 'never taken' }).catch((error) => error);
  assert.deepEqual([refused.code, refused.details?.id], ['not-granted', undefined], String(refused));
  assert.doesNotMatch(refused.message, /Permissions Violation/i);
  assert.equal((await board.run(['posts', '--as', MEMBERS.builder, '--from', MEMBERS.builder])).value.posts.length, 0);
});
