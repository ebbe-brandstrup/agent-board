import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { MEMBERS } from './support/values/members.mjs';
import { natsInstallations } from './support/places/nats/installation.mjs';
import { listenWaiting } from './support/places/nats/listen-waiting.mjs';

const { builder, critic } = MEMBERS;
const installation = natsInstallations();

test("an issued credential, kept by `board keep`, lets the member's commands post as that member, and the keeper's socket goes when it stops", async (t) => {
  const { server, run, grants, forward, keep } = await installation(t);
  await forward();
  const issued = await run(['issue', '--as', builder, '--grants', grants], server.signingSeed);
  assert.deepEqual([issued.status, issued.value.member], [0, builder]);
  const kept = await keep(JSON.stringify(issued.value));
  assert.equal(kept.first.keeping, builder);
  const posted = await run(['post', '--from', builder, '--to', critic, 'through the keeper'], '', { BOARD_KEEPER: kept.first.keeper });
  assert.deepEqual([posted.status, Object.keys(posted.value).sort()], [0, ['id', 'thread']]);
  assert.deepEqual(await kept.stop(), { status: 0, last: { stopped: kept.first.keeper } });
  await assert.rejects(stat(path.dirname(kept.first.keeper)), { code: 'ENOENT' });
});

test("revoking a member refuses every credential issued to it until then, and one issued after is honoured", async (t) => {
  const { server, run, grants, keep } = await installation(t);
  const issue = async () => (await run(['issue', '--as', builder, '--grants', grants], server.signingSeed)).value;
  const [first, second] = [await keep(JSON.stringify(await issue())), await keep(JSON.stringify(await issue()))];
  for (const kept of [first, second]) assert.equal((await run(['present', critic], '', { BOARD_KEEPER: kept.first.keeper })).status, 0);
  const keys = JSON.stringify({ signingKey: server.signingSeed, operatorKey: server.operatorSeed, system: server.system });
  const revoked = await run(['revoke', '--as', builder], keys);
  assert.deepEqual([revoked.status, revoked.value.revoked, revoked.value.users.length], [0, builder, 2]);
  for (const kept of [first, second]) {
    const refused = await run(['present', critic], '', { BOARD_KEEPER: kept.first.keeper });
    assert.deepEqual([refused.status, refused.value.refused], [1, 'not-granted']);
    const post = await run(['post', '--from', builder, '--to', critic, 'after revoking'], '', { BOARD_KEEPER: kept.first.keeper });
    assert.deepEqual([post.status, post.value.refused, post.value.id], [1, 'not-granted', undefined]);
  }
  const after = await keep(JSON.stringify(await issue()));
  assert.deepEqual(await run(['present', critic], '', { BOARD_KEEPER: after.first.keeper }), { status: 0, value: { present: false } });
});

test('provision makes the streams and buckets on a bare installation, which issuing needs, and leaves them as they are when run again', async (t) => {
  const { server, run, grants, forward, keep } = await installation(t, { provisioned: false });
  const bare = await run(['issue', '--as', builder, '--grants', grants], server.signingSeed);
  assert.equal(bare.status, 1);
  assert.deepEqual(await run(['provision'], server.admin), { status: 0, value: { provisioned: server.url } });
  await forward();
  const kept = await keep(JSON.stringify((await run(['issue', '--as', builder, '--grants', grants], server.signingSeed)).value));
  const asBuilder = { BOARD_KEEPER: kept.first.keeper };
  const posted = await run(['post', '--from', builder, '--to', critic, 'now'], '', asBuilder);
  assert.equal(posted.status, 0);
  assert.deepEqual(await run(['provision'], server.admin), { status: 0, value: { provisioned: server.url } });
  assert.equal(typeof (await run(['facts', posted.value.id, '--as', builder], '', asBuilder)).value.delivered, 'string');
});

test("a member's listen waiting on the board settles as no-board, exit 1, once the member is revoked", async (t) => {
  const { server, run, grants, keep } = await installation(t);
  const kept = await keep(JSON.stringify((await run(['issue', '--as', critic, '--grants', grants], server.signingSeed)).value));
  const { waits } = await listenWaiting(t, server, critic);
  const listening = run(['listen', '--as', critic, '--timeout', '60000'], '', { BOARD_KEEPER: kept.first.keeper });
  await waits(listening);
  const keys = JSON.stringify({ signingKey: server.signingSeed, operatorKey: server.operatorSeed, system: server.system });
  assert.equal((await run(['revoke', '--as', critic], keys)).status, 0);
  const { status, value } = await listening;
  assert.deepEqual([status, value.refused], [1, 'no-board']);
});
