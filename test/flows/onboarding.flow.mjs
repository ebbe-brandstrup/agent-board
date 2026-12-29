import { describe, test } from '../support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { natsInstallations } from '../support/places/nats/installation.mjs';
import { MEMBERS } from '../support/values/members.mjs';

const { builder, critic } = MEMBERS;
const installation = natsInstallations();

describe('onboarding, on a NATS board', () => {
  test('an operator provisions a bare account and runs its forwarder, issues each member a credential its keeper holds, and the members post, listen and read through their keepers', async (t) => {
    const { server, run, forward, issued, keep } = await installation(t, { provisioned: false });
    assert.deepEqual(await run(['provision'], server.admin), { status: 0, value: { provisioned: server.url } });
    await forward();
    const keeperOf = async (member) => {
      const kept = await keep(await issued(member, server.signingSeed));
      assert.equal(kept.first.keeping, member);
      return { BOARD_KEEPER: kept.first.keeper };
    };
    const [asBuilder, asCritic] = [await keeperOf(builder), await keeperOf(critic)];
    const posted = await run(['post', '--from', builder, '--to', critic, 'welcome aboard'], '', asBuilder);
    assert.deepEqual([posted.status, Object.keys(posted.value).sort()], [0, ['id', 'thread']], JSON.stringify(posted.value));
    const heard = await run(['listen', '--as', critic], '', asCritic);
    assert.deepEqual([heard.value.id, heard.value.from, heard.value.text], [posted.value.id, builder, 'welcome aboard']);
    assert.deepEqual(await run(['read', posted.value.id, '--as', critic], '', asCritic), { status: 0, value: { read: posted.value.id } });
    assert.deepEqual(Object.keys((await run(['facts', posted.value.id, '--as', builder], '', asBuilder)).value).sort(), ['delivered', 'read']);
  });
});
