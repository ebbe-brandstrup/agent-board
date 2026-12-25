import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { jetstream, jetstreamManager } from '@nats-io/jetstream';
import { connect, credsAuthenticator } from '@nats-io/transport-node';
import { runNatsForwarder } from '../src/nats/forwarding.mjs';
import { streams, unreadSources } from '../src/nats/layout.mjs';
import { provisionBoard } from '../src/nats/provision.mjs';
import { SUBJECTS } from '../src/nats/subjects.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { systemTiming } from './support/values/clock.mjs';
import { natsInstallations } from './support/places/nats/installation.mjs';

const installation = natsInstallations();

/** An account with nothing of a board in it: a connection as its own user, its streams' configurations, and one pass of a forwarder on it, as `board forward` makes it. */
async function bareAccount(t) {
  const { server, grants } = await installation(t, { provisioned: false });
  const nc = await connect({ servers: server.url, authenticator: credsAuthenticator(new TextEncoder().encode(server.admin)) });
  t.after(() => nc.close());
  const jsm = await jetstreamManager(nc);
  return {
    nc,
    jsm,
    url: server.url,
    provision: (through = nc) => provisionBoard(through, server.url),
    holds: async () => {
      const held = [];
      for await (const { config } of jsm.streams.list()) held.push(config);
      return held.sort((a, b) => a.name.localeCompare(b.name));
    },
    forwarded: () => runNatsForwarder({ server: server.url, issuer: server.account }, { grants, input: server.signingSeed, emit: () => {}, timing: systemTiming }),
  };
}

/** What a whole board holds, as provisioning a bare account with nothing in its way leaves it. */
async function wholeBoard(t) {
  const account = await bareAccount(t);
  await account.provision();
  const held = await account.holds();
  assert.deepEqual(held.find(({ name }) => name === 'KV_unread').sources.map(({ name }) => name), unreadSources().map(({ name }) => name));
  return held;
}

/** The connection `nc`, with `before(subject, index)` awaited before each request made on it, the first at 1. */
function meetingEachRequest(nc, before) {
  let index = 0;
  return new Proxy(nc, {
    get: (target, name) => {
      const value = Reflect.get(target, name, target);
      if (name !== 'request') return typeof value === 'function' ? value.bind(target) : value;
      return async (subject, ...rest) => {
        index += 1;
        await before(subject, index);
        return target.request(subject, ...rest);
      };
    },
  });
}

class Cut extends Error {}

/** Provisions `account` until `isCut` holds of a request, which is not made, nor any after it. @returns {Promise<string | undefined>} that request's subject; undefined where provisioning ended first */
async function provisionedUntil(account, isCut) {
  let cutAt;
  try {
    await account.provision(meetingEachRequest(account.nc, (subject, index) => {
      if (cutAt === undefined && !isCut(subject, index)) return;
      cutAt ??= subject;
      throw new Cut(`cut at ${subject}`);
    }));
  } catch (error) {
    if (!(error instanceof Cut)) throw error;
  }
  return cutAt;
}

const refusalOfForwarder = (account) => account.forwarded().then(() => undefined, (error) => (error instanceof BoardRefusal ? error : assert.fail(error)));

/** Refused as a board to be provisioned, with the step that does it. */
function isToBeProvisioned(refusal, cutAt) {
  assert.equal(refusal?.code, 'bad-record', `cut at ${cutAt}: ${refusal?.message ?? 'the forwarder served it'}`);
  assert.match(refusal.message, /run `board provision`, which finishes a board/, `cut at ${cutAt}`);
}

test('a board whose provisioning was cut just before its unread bucket is given its sources is refused as its forwarder starts, and provisioning it again makes a whole board its forwarder serves', async (t) => {
  const [whole, account] = [await wholeBoard(t), await bareAccount(t)];
  const cutAt = await provisionedUntil(account, (subject) => subject.endsWith('STREAM.UPDATE.KV_unread'));
  assert.ok(cutAt);
  isToBeProvisioned(await refusalOfForwarder(account), cutAt);
  await account.provision();
  assert.deepEqual(await account.holds(), whole);
  await account.forwarded();
});

test('wherever among its requests provisioning is cut, the forwarder refuses the board, saying to provision it, or the board is whole; and provisioning it again makes it whole', async (t) => {
  const whole = await wholeBoard(t);
  for (let cut = 1; ; cut += 1) {
    const account = await bareAccount(t);
    const cutAt = await provisionedUntil(account, (_, index) => index === cut);
    if (cutAt === undefined) {
      assert.ok(cut > whole.length, `provisioning made ${cut - 1} requests`);
      return;
    }
    const held = await account.holds();
    const refusal = await refusalOfForwarder(account);
    if (refusal === undefined) assert.deepEqual(held, whole, `cut at ${cutAt}, the forwarder served it`);
    else isToBeProvisioned(refusal, cutAt);
    await account.provision();
    assert.deepEqual(await account.holds(), whole, `cut at ${cutAt}`);
    await account.forwarded();
  }
});

test('provisioning that another makes whole before any one of its requests, or several at once, ends without a refusal in one whole board', async (t) => {
  const whole = await wholeBoard(t);
  for (let met = 1, made = Infinity; met <= made; met += 1) {
    const account = await bareAccount(t);
    made = 0;
    await account.provision(meetingEachRequest(account.nc, async (subject, index) => {
      made = index;
      if (index === met) await account.provision();
    })).catch((error) => assert.fail(`met before request ${met}: ${error.stack}`));
    assert.deepEqual(await account.holds(), whole, `met before request ${met}`);
  }
  const account = await bareAccount(t);
  await Promise.all(Array.from({ length: 6 }, () => account.provision()));
  assert.deepEqual(await account.holds(), whole);
  await account.forwarded();
});

for (const [what, form] of [['names no form', undefined], ['names another form', 'another']]) {
  test(`a board that holds records and ${what} is refused as another build's, with nothing on it made or changed`, async (t) => {
    const account = await bareAccount(t);
    const [{ name, subjects }] = streams();
    await account.jsm.streams.add({ name, subjects, allow_direct: true, description: 'as another build configured it' });
    const js = jetstream(account.nc);
    if (form !== undefined) await js.publish(SUBJECTS.form, form);
    await js.publish('board.refused.run/builder.=.x', 'a record');
    const before = await account.holds();
    await assert.rejects(account.provision(), (error) => error instanceof BoardRefusal && error.code === 'bad-record' && /another build made it/.test(error.message));
    assert.deepEqual(await account.holds(), before);
    assert.equal((await account.jsm.streams.info(name)).state.messages, form === undefined ? 1 : 2);
  });
}

test("a record another build writes while a board is provisioned, before its form is named, has the provisioning refused rather than answered as done, and the board is not served", async (t) => {
  const account = await bareAccount(t);
  const provisioning = account.provision(meetingEachRequest(account.nc, async (subject) => {
    if (subject === SUBJECTS.form) await jetstream(account.nc).publish('board.refused.run/builder.=.x', 'a record');
  }));
  await assert.rejects(provisioning, (error) => error instanceof BoardRefusal && error.code === 'bad-record' && /another build made it/.test(error.message));
  isToBeProvisioned(await refusalOfForwarder(account), SUBJECTS.form);
});
